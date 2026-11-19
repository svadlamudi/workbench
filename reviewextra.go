//go:build darwin || linux

package main

// reviewextra.go: GET /api/prs/reviews/extra, what the Board's Review mode asks after beside the list
// of GET /api/prs/reviews (reviewlist.go): the merged PRs of its cards' tickets, whoever reviewed
// them, and the PRs its review and PR spaces hold that the list has no more (merged, closed, or past
// its cut), each a row of the list with its size, checks and reviews.
//
// The keys are searched for in the orgs the list searches, reviewsExtraKeysPerSearch keys a search
// (GitHub's search takes five ORs), a key in quotes so that it is matched whole, the merged PRs only,
// and a PR found counts for a key when the key is its ticket (its title's first key, else its
// branch's). The held PRs are looked up by their links (resource(url:)). Several searches and links go
// in one GraphQL call, each by a typed variable, never in the query; the calls take the gh slots, and
// the details come as the list's do. What each key and link answered is kept reviewsExtraTTL, so the
// board asking again within it costs nothing; a call that fails answers what was kept, with its error.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	reviewsExtraTTL           = 5 * time.Minute
	reviewsExtraKeys          = 80               // keys an ask takes, the rest left out
	reviewsExtraURLs          = 40               // links an ask takes
	reviewsExtraKeysPerSearch = 6                // keys a search ORs together
	reviewsExtraSearches      = 8                // searches a call makes
	reviewsExtraLinks         = 20               // links a call looks up
	reviewsExtraPerSearch     = 40               // merged PRs a search answers
	reviewsExtraWait          = 30 * time.Second // how long an ask waits for GitHub
)

// reviewsPRURLRe is a pull request's link on GitHub.
var reviewsPRURLRe = regexp.MustCompile(`^https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+$`)

// reviewsExtraAnswer is GET /api/prs/reviews/extra: the rows found for the keys and links asked
// after, each once, and why the last read failed, if it did.
type reviewsExtraAnswer struct {
	PRs   []reviewsPR `json:"prs"`
	Error string      `json:"error"`
}

// reviewsExtraKept is what a key or a link answered, and when.
type reviewsExtraKept struct {
	at   time.Time
	rows []reviewsPR
}

// reviewsExtraOps keeps the answers of the keys and links, and lets one read run at a time.
type reviewsExtraOps struct {
	reading sync.Mutex
	mu      sync.Mutex
	keys    map[string]reviewsExtraKept
	urls    map[string]reviewsExtraKept
}

// handleExtra answers GET /api/prs/reviews/extra?keys=K1,K2&urls=U1,U2: from what is kept, reading
// from GitHub first the keys and links not read within reviewsExtraTTL.
func (rl *reviewListOps) handleExtra(w http.ResponseWriter, r *http.Request) {
	keys, urls, err := reviewsExtraAsk(r.URL.Query().Get("keys"), r.URL.Query().Get("urls"))
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if !rl.s.cfg.githubOn() || (len(keys) == 0 && len(urls) == 0) {
		writeJSON(w, reviewsExtraAnswer{PRs: []reviewsPR{}})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), reviewsExtraWait)
	defer cancel()
	failure := rl.readExtra(ctx, keys, urls)
	writeJSON(w, reviewsExtraAnswer{PRs: rl.extraRows(keys, urls), Error: failure})
}

// reviewsExtraAsk reads an ask's keys (Jira keys, in upper case) and links (pull requests on
// GitHub), each once, up to reviewsExtraKeys and reviewsExtraURLs; anything else is refused.
func reviewsExtraAsk(keyList, urlList string) ([]string, []string, error) {
	var keys, urls []string
	for k := range strings.SplitSeq(keyList, ",") {
		k = strings.ToUpper(strings.TrimSpace(k))
		switch {
		case k == "" || slices.Contains(keys, k):
		case !jiraKeyRe.MatchString(k):
			return nil, nil, fmt.Errorf("not a Jira key: %q", k)
		default:
			keys = append(keys, k)
		}
	}
	for u := range strings.SplitSeq(urlList, ",") {
		u = strings.TrimSuffix(strings.TrimSpace(u), "/")
		switch {
		case u == "" || slices.Contains(urls, u):
		case !reviewsPRURLRe.MatchString(u):
			return nil, nil, fmt.Errorf("not a pull request's link on GitHub: %q", u)
		default:
			urls = append(urls, u)
		}
	}
	return keys[:min(len(keys), reviewsExtraKeys)], urls[:min(len(urls), reviewsExtraURLs)], nil
}

// readExtra reads from GitHub the keys and links not read within reviewsExtraTTL, one read at a time,
// and keeps what they answered; it answers why a call failed, "" when none did. Without orgs to
// search, a key has no merged PRs to find.
func (rl *reviewListOps) readExtra(ctx context.Context, keys, urls []string) string {
	x := rl.extra
	x.reading.Lock()
	defer x.reading.Unlock()
	now := rl.now()
	due := func(kept map[string]reviewsExtraKept, ids []string) []string {
		x.mu.Lock()
		defer x.mu.Unlock()
		return slices.DeleteFunc(slices.Clone(ids), func(id string) bool { k, ok := kept[id]; return ok && inboxWithin(now, k.at, reviewsExtraTTL) })
	}
	keys, urls = due(x.keys, keys), due(x.urls, urls)
	orgs := rl.orgs()
	if len(orgs) == 0 {
		rl.keepExtra(keys, nil, nil, nil, now)
		keys = nil
	}
	var chunks [][]string
	for c := range slices.Chunk(keys, reviewsExtraKeysPerSearch) {
		chunks = append(chunks, c)
	}
	var (
		wg      sync.WaitGroup
		failure string
		mu      sync.Mutex
	)
	for len(chunks) > 0 || len(urls) > 0 {
		cs, us := chunks[:min(len(chunks), reviewsExtraSearches)], urls[:min(len(urls), reviewsExtraLinks)]
		chunks, urls = chunks[len(cs):], urls[len(us):]
		wg.Go(func() {
			if f := rl.readExtraCall(ctx, orgs, cs, us, now); f != "" {
				mu.Lock()
				failure = cmp.Or(failure, f)
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	return failure
}

// readExtraCall makes one GraphQL call of searches (a chunk of keys each) and links, reads the
// details of what it found, and keeps it by key and by link.
func (rl *reviewListOps) readExtraCall(ctx context.Context, orgs []string, chunks [][]string, urls []string, now time.Time) string {
	argv := reviewsExtraArgs(orgs, chunks, urls)
	stdout, failure := rl.callRaw(ctx, argv)
	if failure != "" {
		return failure
	}
	me, searches, links, err := reviewsExtraParse(stdout, len(chunks), len(urls))
	if err != nil {
		return err.Error()
	}
	var nodes []*reviewsNode
	for _, s := range searches {
		nodes = append(nodes, s...)
	}
	nodes = append(nodes, links...)
	if _, f := rl.details(nodes); f != "" {
		return f
	}
	byKey := map[string][]reviewsPR{}
	for i, found := range searches {
		for _, n := range found {
			if n == nil || n.URL == "" || n.MergedAt == "" {
				continue
			}
			row := rl.extraRow(n, me)
			if slices.Contains(chunks[i], row.Key) && !slices.ContainsFunc(byKey[row.Key], func(p reviewsPR) bool { return p.URL == row.URL }) {
				byKey[row.Key] = append(byKey[row.Key], row)
			}
		}
	}
	byURL := map[string][]reviewsPR{}
	for i, n := range links {
		if n != nil && n.URL != "" {
			byURL[urls[i]] = []reviewsPR{rl.extraRow(n, me)}
		}
	}
	var keys []string
	for _, c := range chunks {
		keys = append(keys, c...)
	}
	rl.keepExtra(keys, byKey, urls, byURL, now)
	return ""
}

// keepExtra keeps what keys and links answered, a key or link with no row too.
func (rl *reviewListOps) keepExtra(keys []string, byKey map[string][]reviewsPR, urls []string, byURL map[string][]reviewsPR, now time.Time) {
	x := rl.extra
	x.mu.Lock()
	defer x.mu.Unlock()
	for _, k := range keys {
		x.keys[k] = reviewsExtraKept{at: now, rows: byKey[k]}
	}
	for _, u := range urls {
		x.urls[u] = reviewsExtraKept{at: now, rows: byURL[u]}
	}
}

// extraRows are the rows kept for keys and links, each once.
func (rl *reviewListOps) extraRows(keys, urls []string) []reviewsPR {
	x := rl.extra
	x.mu.Lock()
	defer x.mu.Unlock()
	out := []reviewsPR{}
	add := func(rows []reviewsPR) {
		for _, r := range rows {
			if !slices.ContainsFunc(out, func(p reviewsPR) bool { return p.URL == r.URL }) {
				out = append(out, r)
			}
		}
	}
	for _, k := range keys {
		add(x.keys[k].rows)
	}
	for _, u := range urls {
		add(x.urls[u].rows)
	}
	return out
}

// extraRow is a row of a PR found, its section merged once it is no longer open (else as the list
// would place it), its ticket and team as Jira last said of its key, if it did.
func (rl *reviewListOps) extraRow(n *reviewsNode, me string) reviewsPR {
	row := reviewsRowOf(n, me)
	rl.issuesMu.Lock()
	if is, ok := rl.issues[row.Key]; ok && is.found {
		t := is.ticket
		t.Parent, t.Epic = reviewsPlace(is, rl.issues)
		row.Ticket, row.Team = &t, is.team
		if is.team.ID != "" {
			row.TeamBy = reviewsByTicket
		}
	}
	rl.issuesMu.Unlock()
	row.Section = reviewsMerged
	if row.Merged == "" && row.Closed == "" {
		mine := ""
		rl.mu.Lock()
		if rl.held != nil && rl.held.MyTeam != nil {
			mine = rl.held.MyTeam.ID
		}
		rl.mu.Unlock()
		row.Section = reviewsSection(row, mine)
	}
	return row
}

// reviewsExtraArgs is the gh call of searches (a chunk of keys each, the merged PRs of the orgs that
// name one of them) and links, each a typed variable.
func reviewsExtraArgs(orgs []string, chunks [][]string, urls []string) []string {
	var vars, parts, fields []string
	in := ""
	for _, o := range orgs {
		in += " org:" + o
	}
	for i, c := range chunks {
		quoted := make([]string, len(c))
		for j, k := range c {
			quoted[j] = `"` + k + `"`
		}
		vars = append(vars, fmt.Sprintf("$s%d: String!", i))
		parts = append(parts, fmt.Sprintf("  s%d: search(type: ISSUE, query: $s%d, first: %d) { nodes { ... on PullRequest { ...PR } } }", i, i, reviewsExtraPerSearch))
		fields = append(fields, "-f", fmt.Sprintf("s%d=is:pr is:merged%s %s", i, in, strings.Join(quoted, " OR ")))
	}
	for i, u := range urls {
		vars = append(vars, fmt.Sprintf("$u%d: URI!", i))
		parts = append(parts, fmt.Sprintf("  u%d: resource(url: $u%d) { ... on PullRequest { ...PR } }", i, i))
		fields = append(fields, "-f", fmt.Sprintf("u%d=%s", i, u))
	}
	query := reviewsFragment + "\nquery(" + strings.Join(vars, ", ") + ") {\n  viewer { login }\n  rateLimit { cost remaining resetAt }\n" + strings.Join(parts, "\n") + "\n}"
	return append([]string{"gh", "api", "graphql", "-H", reviewsNextIDs, "-f", "query=" + query}, fields...)
}

// reviewsExtraParse reads a call's answer: the viewer, each search's PRs and each link's PR (nil for
// none), or the error GitHub gave instead.
func reviewsExtraParse(out []byte, searches, links int) (string, [][]*reviewsNode, []*reviewsNode, error) {
	res, err := decodeLoose[struct {
		Data   map[string]json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}](out)
	if err != nil || res.Data == nil {
		if len(res.Errors) > 0 && res.Errors[0].Message != "" {
			return "", nil, nil, errors.New(res.Errors[0].Message)
		}
		return "", nil, nil, errNoGHAnswer
	}
	var viewer struct {
		Login string `json:"login"`
	}
	_ = json.Unmarshal(res.Data["viewer"], &viewer)
	found := make([][]*reviewsNode, searches)
	for i := range searches {
		s, _ := decodeLoose[struct {
			Nodes []*reviewsNode `json:"nodes"`
		}](res.Data[fmt.Sprintf("s%d", i)])
		found[i] = s.Nodes
	}
	prs := make([]*reviewsNode, links)
	for i := range links {
		if raw := res.Data[fmt.Sprintf("u%d", i)]; len(raw) > 0 && string(raw) != "null" {
			if n, err := decodeLoose[reviewsNode](raw); err == nil && n.URL != "" {
				prs[i] = &n
			}
		}
	}
	return viewer.Login, found, prs, nil
}

// callRaw runs one gh call in a gh slot and answers what it printed, or why it failed; again after
// a failure that passes, while ctx lasts.
func (rl *reviewListOps) callRaw(ctx context.Context, argv []string) ([]byte, string) {
	for try := 0; ; try++ {
		out, failure := rl.callRawOnce(ctx, argv)
		if !rl.retry(ctx, try, failure) {
			return out, failure
		}
	}
}

// callRawOnce runs one gh call in a gh slot.
func (rl *reviewListOps) callRawOnce(ctx context.Context, argv []string) ([]byte, string) {
	slots, run := rl.runner()
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		return nil, "gh slots busy: " + ctx.Err().Error()
	}
	defer func() { <-slots }()
	ctx, cancel := context.WithTimeout(ctx, rl.timeout)
	defer cancel()
	stdout, stderr, err := run(ctx, argv)
	if ctx.Err() != nil {
		return nil, fmt.Sprintf("gh timed out after %s", rl.timeout)
	}
	if err != nil {
		_, _, gqlErr := reviewsParse(stdout)
		return nil, ghFailure(inboxHost, gqlErr, stderr, err)
	}
	return stdout, ""
}
