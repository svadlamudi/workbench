//go:build darwin || linux

package main

// inbox.go: GET /api/inbox, the Today page's GitHub inbox: your open PRs and what they wait for,
// the reviews requested from you, the PRs whose authors answered your reviews, and eight days of
// activity (PRs you opened, merged or closed, and the reviews you gave). One read-only `gh api
// graphql` call runs four searches; the search only finds candidates, and each PR's own fields
// decide where it goes. The ledger names the orgs searched (the owners of its PRs) and the tickets
// the PRs belong to.
//
// The last result is kept in memory and in <cache dir>/workbench/inbox.json, read on first use. A
// request answers at once with what is kept and starts a fetch in the background once it is older
// than inboxTTL (inboxErrTTL after a failure); only a request with nothing kept waits for it, up to
// inboxFirstWait. ?fresh=1 joins the fetch running, or starts one unless the last started within
// inboxFreshGap, and waits up to inboxFreshWait. A failure keeps the last good rows beside its
// error. With fewer than inboxRateFloor points of GitHub's budget left, nothing fetches until it
// resets. gh runs through the login shell, as the ticket routes run it, in one of their PR slots.
// While GitHub is off the inbox is empty, and nothing fetches.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	inboxTTL       = 5 * time.Minute  // a result is fetched again after this
	inboxErrTTL    = 30 * time.Second // and after a failure, this
	inboxFreshGap  = 20 * time.Second // ?fresh=1 fetches again only once the last fetch started this long ago
	inboxFirstWait = 12 * time.Second // how long a request with nothing kept waits for a fetch
	inboxFreshWait = 15 * time.Second // how long a ?fresh=1 request waits for one
	inboxTimeout   = 30 * time.Second // one gh call
	inboxLookback  = 8                // days of activity the recent search reads
	inboxRateFloor = 500              // with fewer points left, nothing fetches until GitHub's budget resets
	inboxCacheName = "inbox.json"
	inboxTimeShape = "2006-01-02T15:04:05-07:00" // the lookback, as the recent search takes it
)

// inboxQuery is the one read-only query a fetch runs; the search strings go as typed fields.
const inboxQuery = `fragment Row on PullRequest {
  url number title state isDraft createdAt updatedAt mergedAt closedAt reviewDecision additions deletions headRefOid headRefName
  repository { nameWithOwner }
  author { __typename login }
  viewerLatestReview { state submittedAt commit { oid } }
  viewerLatestReviewRequest { asCodeOwner requestedReviewer { __typename ... on Team { slug organization { login } } } }
}
fragment Talk on PullRequest {
  reviewThreads(last: 30) { totalCount nodes { isResolved isOutdated comments(last: 10) { totalCount nodes { createdAt viewerDidAuthor author { __typename login } } } } }
  comments(last: 10) { totalCount nodes { createdAt viewerDidAuthor author { __typename login } } }
}
query($requested: String!, $mine: String!, $reviewing: String!, $recent: String!) {
  viewer { login }
  rateLimit { cost remaining resetAt }
  requested: search(type: ISSUE, query: $requested, first: 20) {
    issueCount
    nodes { ... on PullRequest { ...Row
      timelineItems(last: 10, itemTypes: [REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT]) { nodes { __typename
        ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } ... on Team { slug } } }
        ... on ReadyForReviewEvent { createdAt } } }
    } }
  }
  mine: search(type: ISSUE, query: $mine, first: 10) {
    issueCount
    nodes { ... on PullRequest { ...Row ...Talk mergeable mergeStateStatus
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      latestReviews(first: 10) { nodes { state submittedAt author { __typename login } commit { oid } } }
      reviewRequests(first: 10) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Team { slug organization { login } } } } }
    } }
  }
  reviewing: search(type: ISSUE, query: $reviewing, first: 15) {
    issueCount
    nodes { ... on PullRequest { ...Row ...Talk } }
  }
  recent: search(type: ISSUE, query: $recent, first: 100) {
    issueCount
    nodes { ... on PullRequest { ...Row } }
  }
}`

// Why a PR is in the inbox: a row's reasons' codes.
const (
	inboxWhyUnanswered    = "unanswered"
	inboxWhyChanges       = "changes-requested"
	inboxWhyComment       = "new-comment"
	inboxWhyChecksRed     = "checks-red"
	inboxWhyConflict      = "conflict"
	inboxWhyBehind        = "behind"
	inboxWhyStaleApproval = "stale-approval"
	inboxWhyReady         = "ready-to-merge"
	inboxWhyWaiting       = "waiting-review"
	inboxWhyDraft         = "draft"
	inboxWhyRequested     = "requested"
	inboxWhyReRequested   = "re-requested"
	inboxWhyReplied       = "author-replied"
	inboxWhyCommented     = "author-commented"
	inboxWhyDismissed     = "approval-dismissed"
	inboxWhyNewCommits    = "new-commits"
)

// Whose turn a row is.
const (
	inboxTurnYou  = "you"
	inboxTurnThem = "them"
	inboxTurnFYI  = "fyi"
)

// How a review was requested from you.
const (
	inboxViaTeam      = "team"
	inboxViaCodeOwner = "codeowner"
	inboxViaDirect    = "direct"
)

// The kinds of activity events.
const (
	inboxOpened   = "opened"
	inboxMerged   = "merged"
	inboxClosed   = "closed"
	inboxReviewed = "reviewed"
)

// GitHub's words for review states, merge states, check rollups, actors and timeline items.
const (
	inboxDismissed   = "DISMISSED"
	inboxConflicting = "CONFLICTING"
	inboxDirty       = "DIRTY"
	inboxBehindHead  = "BEHIND"
	inboxPRMerged    = "MERGED"
	inboxReadyEvent  = "ReadyForReviewEvent"
	inboxChecksNone  = "none"
)

// inboxMergeable are the merge states in which an approved PR with green checks is ready to merge.
var inboxMergeable = []string{"CLEAN", "HAS_HOOKS", "UNSTABLE"}

// inboxPayload is GET /api/inbox, and what inbox.json keeps.
type inboxPayload struct {
	Login      string       `json:"login"`
	Orgs       []string     `json:"orgs"`
	FetchedAt  string       `json:"fetchedAt"` // the last successful fetch; "" before one
	Refreshing bool         `json:"refreshing"`
	Error      string       `json:"error"`
	Rate       inboxRate    `json:"rate"`
	Lookback   string       `json:"lookback"` // the recent search's updated:>= value
	Mine       []inboxRow   `json:"mine"`
	Requested  []inboxRow   `json:"requested"`
	Replied    []inboxRow   `json:"replied"`
	Quiet      []inboxRow   `json:"quiet"`
	Activity   []inboxEvent `json:"activity"`
	Total      inboxCounts  `json:"total"`
	More       inboxMore    `json:"more"`
}

// inboxRate is GitHub's budget as the last response reported it.
type inboxRate struct {
	Cost      int    `json:"cost"`
	Remaining int    `json:"remaining"`
	ResetAt   string `json:"resetAt"`
	Low       bool   `json:"low"` // below inboxRateFloor until resetAt: nothing fetches
}

// inboxRow is a PR of the inbox. Every field is always there; checks and mergeState only for your
// own PRs.
type inboxRow struct {
	URL            string         `json:"url"`
	Repo           string         `json:"repo"`
	Number         int            `json:"number"`
	Title          string         `json:"title"`
	Branch         string         `json:"branch"` // its head branch
	Author         string         `json:"author"`
	AuthorBot      bool           `json:"authorBot"`
	Draft          bool           `json:"draft"`
	State          string         `json:"state"`
	ReviewDecision string         `json:"reviewDecision"`
	Approved       bool           `json:"approved"` // yours, approved: by its review decision, or by an approval where its repo requires none
	Checks         string         `json:"checks"`
	MergeState     string         `json:"mergeState"`
	Additions      int            `json:"additions"`
	Deletions      int            `json:"deletions"`
	CreatedAt      string         `json:"createdAt"`
	UpdatedAt      string         `json:"updatedAt"`
	Ticket         string         `json:"ticket"`
	OnBoard        bool           `json:"onBoard"`
	TitleKey       string         `json:"titleKey"` // the first key in its title, whoever wrote it
	Turn           string         `json:"turn"`     // you, them or fyi
	Since          string         `json:"since"`    // since when it is in your court, else when it was last updated
	Reasons        []inboxReason  `json:"reasons"`
	MyReview       *inboxMyReview `json:"myReview"`
}

// inboxReason is why a row is where it is: its code, and how many threads, by whom, since when, or
// how a review was requested, as the code has them.
type inboxReason struct {
	Code string   `json:"code"`
	N    int      `json:"n,omitempty"`
	Who  []string `json:"who,omitempty"`
	At   string   `json:"at,omitempty"`
	Via  string   `json:"via,omitempty"`
}

// inboxMyReview is your latest review of a PR, and whether it is of its head commit.
type inboxMyReview struct {
	State  string `json:"state"`
	At     string `json:"at"`
	OnHead bool   `json:"onHead"`
}

// inboxEvent is a PR you opened, merged or closed, or reviewed, within the lookback.
type inboxEvent struct {
	At      string `json:"at"`
	Kind    string `json:"kind"`
	State   string `json:"state"` // the review's, for reviewed
	URL     string `json:"url"`
	Repo    string `json:"repo"`
	Number  int    `json:"number"`
	Title   string `json:"title"`
	Author  string `json:"author"`
	Ticket  string `json:"ticket"`
	OnBoard bool   `json:"onBoard"`
}

// inboxCounts are how many PRs each search found, beyond the page read too.
type inboxCounts struct {
	Requested int `json:"requested"`
	Mine      int `json:"mine"`
	Reviewing int `json:"reviewing"`
	Recent    int `json:"recent"`
}

// inboxMore links each search on GitHub when it found more than a page; "" when it did not.
type inboxMore struct {
	Requested string `json:"requested"`
	Mine      string `json:"mine"`
	Reviewing string `json:"reviewing"`
	Recent    string `json:"recent"`
}

// inboxEmpty is the payload before anything was fetched.
func inboxEmpty() inboxPayload {
	return inboxPayload{Orgs: []string{}, Mine: []inboxRow{}, Requested: []inboxRow{}, Replied: []inboxRow{}, Quiet: []inboxRow{}, Activity: []inboxEvent{}}
}

// ---- the route

func init() { routeRegistrars = append(routeRegistrars, registerInbox) }

// registerInbox adds GET /api/inbox where the terminals are: gh runs through the login shell, as
// for the ticket routes. It registers before them, so it finds their slots when it fetches.
func registerInbox(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	ib := inboxNewOps(s)
	inboxBySrv.Store(s, ib)
	mux.HandleFunc("GET /api/inbox", taskHandle(ib.handleGet))
}

// inboxOps fetches a server's inbox and keeps the last result.
type inboxOps struct {
	s         *server
	now       func() time.Time
	loc       *time.Location
	run       func(ctx context.Context, argv []string) (stdout, stderr []byte, err error) // runs gh; nil for the ticket routes' login shell
	slots     chan struct{}                                                               // held while gh runs, without the ticket routes' slots
	cachePath string                                                                      // "" keeps the inbox in memory only
	ttl       time.Duration
	errTTL    time.Duration
	freshGap  time.Duration
	firstWait time.Duration
	freshWait time.Duration
	timeout   time.Duration

	loadOnce sync.Once
	ledgerMu sync.Mutex
	ledger   ledger

	mu      sync.Mutex
	held    *inboxPayload // the last good result; nil before one
	err     string        // why the last fetch failed; "" after a success
	ok      bool          // the last fetch, or the cache read, succeeded
	started time.Time     // when the last fetch started
	ended   time.Time     // when it ended
	rate    inboxRate
	running *inboxFetch
	again   bool // a change on GitHub came while running ran: another fetch follows it (inboxAfterChange)
}

func inboxNewOps(s *server) *inboxOps {
	ib := &inboxOps{s: s, now: time.Now, loc: time.Local, slots: make(chan struct{}, inboxWorkers), ttl: inboxTTL, errTTL: inboxErrTTL,
		freshGap: inboxFreshGap, firstWait: inboxFirstWait, freshWait: inboxFreshWait, timeout: inboxTimeout}
	if s.cfg.path != "" {
		ib.cachePath = filepath.Join(filepath.Dir(todoCachePath(os.Getenv)), inboxCacheName)
	}
	return ib
}

// handleGet is GET /api/inbox[?fresh=1].
func (ib *inboxOps) handleGet(w http.ResponseWriter, r *http.Request) {
	fresh, err := boolValue(r.URL.Query(), "fresh")
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if !ib.s.cfg.githubOn() {
		writeJSON(w, inboxEmpty())
		return
	}
	ib.loadOnce.Do(ib.loadCache)
	ib.mu.Lock()
	now := ib.now()
	f := ib.running
	var wait time.Duration
	switch {
	case fresh:
		if f == nil && !inboxWithin(now, ib.started, ib.freshGap) && !ib.rateLow(now) {
			f = ib.start(now)
		}
		if f != nil {
			wait = ib.freshWait
		}
	default:
		if f == nil && ib.stale(now) && !ib.rateLow(now) {
			f = ib.start(now)
		}
		if f != nil && ib.held == nil {
			wait = ib.firstWait
		}
	}
	ib.mu.Unlock()
	if wait > 0 {
		timer := time.NewTimer(wait)
		select {
		case <-f.done:
		case <-timer.C:
		case <-r.Context().Done():
		}
		timer.Stop()
	}
	writeJSON(w, ib.answer())
}

// answer is what the inbox holds now: the last good result, or the empty payload, with how the last
// fetch went and GitHub's budget.
func (ib *inboxOps) answer() inboxPayload {
	ib.mu.Lock()
	defer ib.mu.Unlock()
	p := inboxEmpty()
	if ib.held != nil {
		p = *ib.held
	}
	p.Refreshing, p.Error = ib.running != nil, ib.err
	p.Rate = ib.rate
	p.Rate.Low = ib.rateLow(ib.now())
	return p
}

// inboxMine is your open PRs as the inbox fetched them last, for POST /api/tickets/track to look
// through: only while that fetch is within inboxTTL and its page holds every one the search found;
// false otherwise, and on a server without the inbox (historyInboxOf).
func inboxMine(s *server) ([]inboxRow, bool) {
	ib := historyInboxOf(s)
	if ib == nil {
		return nil, false
	}
	ib.loadOnce.Do(ib.loadCache)
	ib.mu.Lock()
	defer ib.mu.Unlock()
	p := ib.held
	if p == nil || !inboxWithin(ib.now(), parseRFC3339(p.FetchedAt), ib.ttl) || p.Total.Mine > len(p.Mine) {
		return nil, false
	}
	return slices.Clone(p.Mine), true
}

// inboxMineKept is your open PRs as the inbox fetched them last, however long ago, for a workspace's
// PRs (prfeedback.go), whose state their own queries read; nil on a server without the inbox
// (historyInboxOf), and before its first fetch.
func inboxMineKept(s *server) []inboxRow {
	ib := historyInboxOf(s)
	if ib == nil {
		return nil
	}
	ib.loadOnce.Do(ib.loadCache)
	ib.mu.Lock()
	defer ib.mu.Unlock()
	if ib.held == nil {
		return nil
	}
	return slices.Clone(ib.held.Mine)
}

// stale reports whether what is kept should be fetched again: never fetched, inboxErrTTL after a
// failure, or inboxTTL after the last success. The caller holds ib.mu.
func (ib *inboxOps) stale(now time.Time) bool {
	if !ib.ok && !ib.ended.IsZero() {
		return !inboxWithin(now, ib.ended, ib.errTTL)
	}
	return ib.held == nil || !inboxWithin(now, parseRFC3339(ib.held.FetchedAt), ib.ttl)
}

// rateLow reports whether GitHub's budget is below inboxRateFloor until it resets. The caller holds
// ib.mu.
func (ib *inboxOps) rateLow(now time.Time) bool { return ib.rate.lowAt(now) }

// lowAt reports whether a budget is below inboxRateFloor at now, before it resets.
func (r inboxRate) lowAt(now time.Time) bool {
	return r.ResetAt != "" && r.Remaining < inboxRateFloor && now.Before(parseRFC3339(r.ResetAt))
}

// start starts a fetch in the background. The caller holds ib.mu.
func (ib *inboxOps) start(now time.Time) *inboxFetch {
	f := &inboxFetch{done: make(chan struct{})}
	ib.running, ib.started = f, now
	go ib.fetch(f)
	return f
}

// fetch runs a query and keeps its result, or its error beside the last good result; it outlives
// the request that started it.
func (ib *inboxOps) fetch(f *inboxFetch) {
	p, rate, failure := ib.query()
	ib.mu.Lock()
	ib.ended = ib.now()
	if rate != nil {
		ib.rate = *rate
	}
	ib.ok, ib.err = failure == "", failure
	var cached *inboxPayload
	if ib.ok {
		ib.held = p
		kept := *p
		kept.Rate = ib.rate
		kept.Rate.Low = ib.rateLow(ib.ended)
		cached = &kept
	}
	ib.running = nil
	if ib.again {
		ib.again = false
		if !ib.rateLow(ib.ended) {
			ib.start(ib.ended)
		}
	}
	ib.mu.Unlock()
	if cached != nil {
		ib.saveCache(*cached)
	}
	close(f.done)
}

// inboxAfterChange has a server's inbox read GitHub again after Workbench changed something there (a
// card's write, ghwrite.go): at once, or, while a fetch begun before the change runs, once it ends;
// never while GitHub's budget is low.
func inboxAfterChange(s *server) {
	ib := historyInboxOf(s)
	if ib == nil {
		return
	}
	ib.loadOnce.Do(ib.loadCache)
	ib.mu.Lock()
	defer ib.mu.Unlock()
	switch now := ib.now(); {
	case ib.rateLow(now):
	case ib.running != nil:
		ib.again = true
	default:
		ib.start(now)
	}
}

// query asks GitHub once, in a gh slot.
func (ib *inboxOps) query() (*inboxPayload, *inboxRate, string) {
	now := ib.now()
	idx := ib.ledgerIndex()
	lookback := now.In(ib.loc).AddDate(0, 0, -inboxLookback)
	searches := inboxSearches(idx.orgs, lookback.Format(inboxTimeShape))
	slots, run := ib.runner()
	slots <- struct{}{}
	defer func() { <-slots }()
	ctx, cancel := context.WithTimeout(context.Background(), ib.timeout)
	defer cancel()
	stdout, stderr, err := run(ctx, inboxArgs(searches))
	data, rate, gqlErr := inboxParse(stdout)
	switch {
	case ctx.Err() != nil:
		return nil, rate, fmt.Sprintf("gh timed out after %s", ib.timeout)
	case data != nil:
		p := inboxClassify(data, idx, searches, lookback)
		p.Lookback, p.FetchedAt = lookback.Format(inboxTimeShape), rfc3339(ib.now())
		return &p, rate, ""
	}
	return nil, rate, ghFailure(inboxHost, gqlErr, stderr, err)
}

// runner is what runs gh and the slots it takes: the ticket routes' login shell and PR slots, so the
// drawer and the inbox never run more than prWorkers gh calls together; without the ticket routes,
// gh itself and slots of its own.
func (ib *inboxOps) runner() (chan struct{}, func(ctx context.Context, argv []string) ([]byte, []byte, error)) {
	slots, run := ib.slots, ib.run
	if ops := ticketToolOf(ib.s); ops != nil {
		slots = prOpsOf(ib.s).slots
		if run == nil {
			run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
				return inboxOutput(ops.command(ctx, argv...))
			}
		}
	}
	if run == nil {
		run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
			return inboxOutput(exec.CommandContext(ctx, argv[0], argv[1:]...))
		}
	}
	return slots, run
}

// inboxSearchSet is the four search strings of a fetch.
type inboxSearchSet struct {
	requested, mine, reviewing, recent string
}

// inboxSearches are the searches of a fetch, in the orgs given (none for a ledger without PRs),
// sorted by update so that a cut page drops the oldest. GitHub's search ORs repeated org:
// qualifiers; it would find nothing with OR or brackets.
func inboxSearches(orgs []string, lookback string) inboxSearchSet {
	var orgq strings.Builder
	for _, o := range orgs {
		orgq.WriteString(" org:" + o)
	}
	in := orgq.String()
	return inboxSearchSet{
		requested: "is:pr is:open archived:false review-requested:@me" + in + " sort:updated-desc",
		mine:      "is:pr is:open archived:false author:@me" + in + " sort:updated-desc",
		reviewing: "is:pr is:open archived:false involves:@me -author:@me" + in + " sort:updated-desc",
		recent:    "is:pr involves:@me" + in + " updated:>=" + lookback + " sort:updated-desc",
	}
}

// inboxArgs is the gh call of a fetch: the query and the searches as typed fields, never in the query.
func inboxArgs(s inboxSearchSet) []string {
	return []string{"gh", "api", "graphql", "-f", "query=" + inboxQuery, "-f", "requested=" + s.requested, "-f", "mine=" + s.mine,
		"-f", "reviewing=" + s.reviewing, "-f", "recent=" + s.recent}
}

// ---- the cache

// loadCache reads the result inbox.json kept, once, before the first request is answered.
func (ib *inboxOps) loadCache() {
	if ib.cachePath == "" {
		return
	}
	data, err := os.ReadFile(ib.cachePath)
	if err != nil {
		return
	}
	p, err := decodeLoose[inboxPayload](data)
	if err != nil || p.FetchedAt == "" {
		slog.Warn("ignoring a broken inbox cache", "path", ib.cachePath, "error", err)
		return
	}
	p.Refreshing, p.Error = false, ""
	inboxNormalize(&p)
	ib.mu.Lock()
	defer ib.mu.Unlock()
	if ib.held == nil {
		ib.held, ib.ok, ib.rate = &p, true, p.Rate
		ib.rate.Low = false
	}
}

// saveCache writes a result to inbox.json, through a temporary file.
func (ib *inboxOps) saveCache(p inboxPayload) {
	if ib.cachePath == "" {
		return
	}
	data, err := json.Marshal(p)
	if err == nil {
		err = writeFileAtomic(ib.cachePath, data)
	}
	if err != nil {
		slog.Warn("cannot cache the inbox", "path", ib.cachePath, "error", err)
	}
}

// inboxNormalize gives a payload read from disk the empty lists the route always answers.
func inboxNormalize(p *inboxPayload) {
	p.Orgs, p.Mine, p.Requested, p.Replied, p.Quiet, p.Activity = orEmpty(p.Orgs), orEmpty(p.Mine), orEmpty(p.Requested),
		orEmpty(p.Replied), orEmpty(p.Quiet), orEmpty(p.Activity)
	for _, rows := range [][]inboxRow{p.Mine, p.Requested, p.Replied, p.Quiet} {
		for i := range rows {
			rows[i].Reasons = orEmpty(rows[i].Reasons)
		}
	}
}

// ---- the ledger

// inboxLedger is what the ledger tells the inbox: the ticket of each PR it records, by its address
// in lower case, the keys it knows, and the owners of its GitHub PRs, the most frequent first.
type inboxLedger struct {
	byURL map[string]string
	keys  map[string]bool
	orgs  []string
}

// ledgerIndex reads the ledger with the inbox's own cache of it.
func (ib *inboxOps) ledgerIndex() inboxLedger {
	ib.ledgerMu.Lock()
	tickets := ib.ledger.read(ib.s.cfg.ticketsDir())
	ib.ledger.sweep()
	ib.ledgerMu.Unlock()
	return inboxIndex(tickets)
}

func inboxIndex(tickets []ledgerTicket) inboxLedger {
	idx := inboxLedger{byURL: map[string]string{}, keys: map[string]bool{}, orgs: []string{}}
	counts := map[string]int{}
	for _, t := range tickets {
		idx.keys[t.Key] = true
		for _, r := range t.Repos {
			if !validPRURL(r.PR) {
				continue
			}
			idx.byURL[strings.ToLower(r.PR)] = t.Key
			if host, owner, _, _ := prParts(r.PR); host == inboxHost {
				counts[owner]++
			}
		}
	}
	for owner := range counts {
		idx.orgs = append(idx.orgs, owner)
	}
	slices.SortFunc(idx.orgs, func(a, b string) int { return cmp.Or(counts[b]-counts[a], strings.Compare(a, b)) })
	return idx
}

// join names a row's ticket: the ledger's for its address, else, for your own PRs, the first key in
// its branch, then in its title. Another's PR never takes a ticket from its title, which only names
// titleKey.
func (idx inboxLedger) join(row *inboxRow, branch string, own bool) {
	row.TitleKey = dashKeyRe.FindString(row.Title)
	row.Ticket = idx.byURL[strings.ToLower(row.URL)]
	if row.Ticket == "" && own {
		row.Ticket = cmp.Or(dashKeyRe.FindString(branch), inboxBranchNT(branch), row.TitleKey)
	}
	row.OnBoard = row.Ticket != "" && idx.keys[row.Ticket]
}

// ---- what gh printed

// inboxResponse is what gh api graphql prints for inboxQuery.
type inboxResponse struct {
	Data   *inboxData `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

type inboxData struct {
	Viewer struct {
		Login string `json:"login"`
	} `json:"viewer"`
	RateLimit *struct {
		Cost      int    `json:"cost"`
		Remaining int    `json:"remaining"`
		ResetAt   string `json:"resetAt"`
	} `json:"rateLimit"`
	Requested inboxSearchResult `json:"requested"`
	Mine      inboxSearchResult `json:"mine"`
	Reviewing inboxSearchResult `json:"reviewing"`
	Recent    inboxSearchResult `json:"recent"`
}

type inboxSearchResult struct {
	IssueCount int          `json:"issueCount"`
	Nodes      []*inboxNode `json:"nodes"`
}

// inboxNode is a PR as the query reads it; a search's other results are empty objects.
type inboxNode struct {
	URL            string   `json:"url"`
	Number         int      `json:"number"`
	Title          string   `json:"title"`
	State          string   `json:"state"`
	IsDraft        bool     `json:"isDraft"`
	CreatedAt      string   `json:"createdAt"`
	UpdatedAt      string   `json:"updatedAt"`
	MergedAt       string   `json:"mergedAt"`
	ClosedAt       string   `json:"closedAt"`
	ReviewDecision string   `json:"reviewDecision"`
	Additions      int      `json:"additions"`
	Deletions      int      `json:"deletions"`
	HeadRefOid     string   `json:"headRefOid"`
	HeadRefName    string   `json:"headRefName"`
	Author         *ghActor `json:"author"`
	Repository     struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
	ViewerLatestReview *struct {
		State       string       `json:"state"`
		SubmittedAt string       `json:"submittedAt"`
		Commit      *inboxCommit `json:"commit"`
	} `json:"viewerLatestReview"`
	ViewerLatestReviewRequest *struct {
		AsCodeOwner       bool           `json:"asCodeOwner"`
		RequestedReviewer *inboxReviewer `json:"requestedReviewer"`
	} `json:"viewerLatestReviewRequest"`
	ReviewThreads struct {
		TotalCount int `json:"totalCount"`
		Nodes      []struct {
			IsResolved bool `json:"isResolved"`
			IsOutdated bool `json:"isOutdated"`
			Comments   struct {
				TotalCount int            `json:"totalCount"`
				Nodes      []inboxComment `json:"nodes"`
			} `json:"comments"`
		} `json:"nodes"`
	} `json:"reviewThreads"`
	Comments struct {
		TotalCount int            `json:"totalCount"`
		Nodes      []inboxComment `json:"nodes"`
	} `json:"comments"`
	Mergeable        string `json:"mergeable"`
	MergeStateStatus string `json:"mergeStateStatus"`
	Commits          struct {
		Nodes []struct {
			Commit struct {
				StatusCheckRollup *struct {
					State string `json:"state"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
	LatestReviews struct {
		Nodes []struct {
			State       string       `json:"state"`
			SubmittedAt string       `json:"submittedAt"`
			Author      *ghActor     `json:"author"`
			Commit      *inboxCommit `json:"commit"`
		} `json:"nodes"`
	} `json:"latestReviews"`
	ReviewRequests struct {
		Nodes []struct {
			RequestedReviewer *inboxReviewer `json:"requestedReviewer"`
		} `json:"nodes"`
	} `json:"reviewRequests"`
	TimelineItems struct {
		Nodes []struct {
			Typename          string         `json:"__typename"`
			CreatedAt         string         `json:"createdAt"`
			RequestedReviewer *inboxReviewer `json:"requestedReviewer"`
		} `json:"nodes"`
	} `json:"timelineItems"`
}

type inboxComment struct {
	CreatedAt       string   `json:"createdAt"`
	ViewerDidAuthor bool     `json:"viewerDidAuthor"`
	Author          *ghActor `json:"author"`
}

// inboxParse finds the result in gh's output, GitHub's budget, or the error GitHub gave instead. gh
// prints the response also when it exits 1 for errors that came with data; the data then counts.
func inboxParse(out []byte) (*inboxData, *inboxRate, error) {
	res, err := decodeLoose[inboxResponse](bytes.TrimSpace(out))
	if err != nil {
		return nil, nil, errNoGHAnswer
	}
	var rate *inboxRate
	if res.Data != nil && res.Data.RateLimit != nil {
		rl := res.Data.RateLimit
		rate = &inboxRate{Cost: rl.Cost, Remaining: rl.Remaining, ResetAt: rl.ResetAt}
	}
	if res.Data != nil && res.Data.Viewer.Login != "" {
		return res.Data, rate, nil
	}
	if len(res.Errors) > 0 && res.Errors[0].Message != "" {
		return nil, rate, errors.New(res.Errors[0].Message)
	}
	return nil, rate, errNoGHAnswer
}

// ---- sorting the PRs

// inboxClassify sorts what a fetch found into the inbox's lists: requested first, so that a PR also
// in the reviewing search stays there.
func inboxClassify(d *inboxData, idx inboxLedger, searches inboxSearchSet, lookback time.Time) inboxPayload {
	me := d.Viewer.Login
	p := inboxEmpty()
	p.Login, p.Orgs = me, slices.Clone(idx.orgs)
	requested := map[string]bool{}
	for _, n := range d.Requested.Nodes {
		if row, ok := inboxRequestedRow(n, me); ok {
			idx.join(&row, n.HeadRefName, false)
			p.Requested = append(p.Requested, row)
			requested[n.URL] = true
		}
	}
	slices.SortStableFunc(p.Requested, func(a, b inboxRow) int {
		return cmp.Or(inboxRank(b, inboxWhyReRequested)-inboxRank(a, inboxWhyReRequested), parseRFC3339(a.Since).Compare(parseRFC3339(b.Since)))
	})
	for _, n := range d.Mine.Nodes {
		if n == nil || n.URL == "" {
			continue
		}
		row := inboxMineRow(n, me)
		idx.join(&row, n.HeadRefName, true)
		p.Mine = append(p.Mine, row)
	}
	for _, n := range d.Reviewing.Nodes {
		if n == nil || n.URL == "" || requested[n.URL] || n.ViewerLatestReviewRequest != nil {
			continue
		}
		row, quiet, ok := inboxReviewingRow(n, me)
		if !ok {
			continue
		}
		idx.join(&row, n.HeadRefName, false)
		if quiet {
			p.Quiet = append(p.Quiet, row)
		} else {
			p.Replied = append(p.Replied, row)
		}
	}
	p.Activity = inboxActivity(d.Recent.Nodes, me, lookback, idx)
	p.Total = inboxCounts{Requested: d.Requested.IssueCount, Mine: d.Mine.IssueCount, Reviewing: d.Reviewing.IssueCount, Recent: d.Recent.IssueCount}
	p.More = inboxMore{Requested: inboxMoreOf(d.Requested, searches.requested), Mine: inboxMoreOf(d.Mine, searches.mine),
		Reviewing: inboxMoreOf(d.Reviewing, searches.reviewing), Recent: inboxMoreOf(d.Recent, searches.recent)}
	return p
}

// inboxRank is 1 for a row with the reason code, 0 without.
func inboxRank(row inboxRow, code string) int {
	if slices.ContainsFunc(row.Reasons, func(r inboxReason) bool { return r.Code == code }) {
		return 1
	}
	return 0
}

// inboxMoreOf links a search on GitHub when it found more than the page read.
func inboxMoreOf(s inboxSearchResult, search string) string {
	if s.IssueCount <= len(s.Nodes) {
		return ""
	}
	return inboxPullsURL + url.QueryEscape(search)
}

// inboxRowOf is the fields of a row a PR's own data fill in.
func inboxRowOf(n *inboxNode) inboxRow {
	author := actorOf(n.Author)
	row := inboxRow{URL: n.URL, Repo: n.Repository.NameWithOwner, Number: n.Number, Title: n.Title, Branch: n.HeadRefName, Author: author.Login, AuthorBot: author.Bot,
		Draft: n.IsDraft, State: n.State, ReviewDecision: n.ReviewDecision, Additions: n.Additions, Deletions: n.Deletions,
		CreatedAt: n.CreatedAt, UpdatedAt: n.UpdatedAt, Since: n.UpdatedAt, Reasons: []inboxReason{}}
	if v := n.ViewerLatestReview; v != nil {
		row.MyReview = &inboxMyReview{State: v.State, At: v.SubmittedAt, OnHead: v.Commit != nil && v.Commit.Oid == n.HeadRefOid}
	}
	return row
}

// inboxLastHuman is the last comment of a list a person wrote; bots never count.
func inboxLastHuman(comments []inboxComment) *inboxComment {
	for i := len(comments) - 1; i >= 0; i-- {
		if !actorOf(comments[i].Author).Bot {
			return &comments[i]
		}
	}
	return nil
}

// inboxMineComment reports whether the viewer wrote a comment.
func inboxMineComment(c inboxComment, me string) bool {
	return c.ViewerDidAuthor || inboxIsMe(actorOf(c.Author).Login, me)
}

// inboxSince is since when a row of your turn is in your court: the earliest time of its reasons,
// else when it was last updated.
func inboxSince(row inboxRow) string {
	since := ""
	for _, r := range row.Reasons {
		since = inboxEarlier(since, r.At)
	}
	return cmp.Or(since, row.UpdatedAt)
}

// inboxMineRow is one of your open PRs and what it waits for: you, when it has unanswered threads,
// changes requested, a new comment, red checks, a conflict, a base it is behind, an approval of an
// older commit, or when it is ready to merge; its reviewers otherwise.
func inboxMineRow(n *inboxNode, me string) inboxRow {
	row := inboxRowOf(n)
	add := func(r inboxReason) { row.Reasons = append(row.Reasons, r) }
	unanswered := inboxReason{Code: inboxWhyUnanswered}
	for _, t := range n.ReviewThreads.Nodes {
		if last := inboxLastHuman(t.Comments.Nodes); !t.IsResolved && last != nil && !inboxMineComment(*last, me) {
			unanswered.N++
			unanswered.Who = appendNew(unanswered.Who, actorOf(last.Author).Login)
			unanswered.At = inboxEarlier(unanswered.At, last.CreatedAt)
		}
	}
	if unanswered.N > 0 {
		add(unanswered)
	}
	approvals, latestApproval := 0, ""
	changes := inboxReason{Code: inboxWhyChanges}
	stale := inboxReason{Code: inboxWhyStaleApproval}
	for _, rv := range n.LatestReviews.Nodes {
		who := actorOf(rv.Author).Login
		switch rv.State {
		case inboxChanges:
			changes.Who = appendNew(changes.Who, who)
			changes.At = inboxEarlier(changes.At, rv.SubmittedAt)
		case inboxApproved:
			approvals++
			latestApproval = inboxLater(latestApproval, rv.SubmittedAt)
			if rv.Commit != nil && rv.Commit.Oid != n.HeadRefOid {
				stale.Who = appendNew(stale.Who, who)
			}
		}
	}
	if n.ReviewDecision == inboxChanges {
		add(changes)
	}
	if last := inboxLastHuman(n.Comments.Nodes); last != nil && !inboxMineComment(*last, me) {
		add(inboxReason{Code: inboxWhyComment, Who: []string{actorOf(last.Author).Login}, At: last.CreatedAt})
	}
	rollup := ""
	if cs := n.Commits.Nodes; len(cs) > 0 && cs[len(cs)-1].Commit.StatusCheckRollup != nil {
		rollup = cs[len(cs)-1].Commit.StatusCheckRollup.State
	}
	row.Checks, row.MergeState = checksOf(rollup), n.MergeStateStatus
	if row.Checks == inboxChecksFailed {
		add(inboxReason{Code: inboxWhyChecksRed})
	}
	if n.Mergeable == inboxConflicting || n.MergeStateStatus == inboxDirty {
		add(inboxReason{Code: inboxWhyConflict})
	}
	if n.MergeStateStatus == inboxBehindHead {
		add(inboxReason{Code: inboxWhyBehind})
	}
	if len(stale.Who) > 0 {
		add(stale)
	}
	row.Approved = n.ReviewDecision == inboxApproved || n.ReviewDecision == "" && approvals > 0
	switch {
	case len(row.Reasons) > 0:
	case row.Approved && (row.Checks == inboxChecksGreen || row.Checks == inboxChecksNone) && slices.Contains(inboxMergeable, n.MergeStateStatus):
		add(inboxReason{Code: inboxWhyReady, At: latestApproval})
	default:
		add(inboxReason{Code: inboxWhyWaiting, Who: inboxReviewersAsked(n)})
	}
	yours := !slices.ContainsFunc(row.Reasons, func(r inboxReason) bool { return r.Code == inboxWhyWaiting })
	if n.IsDraft {
		add(inboxReason{Code: inboxWhyDraft})
	}
	switch {
	case yours:
		row.Turn, row.Since = inboxTurnYou, inboxSince(row)
	case n.IsDraft:
		row.Turn = inboxTurnFYI
	default:
		row.Turn = inboxTurnThem
	}
	return row
}

// inboxReviewersAsked names the reviewers a PR asks for: logins, and @org/team for teams.
func inboxReviewersAsked(n *inboxNode) []string {
	var who []string
	for _, r := range n.ReviewRequests.Nodes {
		switch rr := r.RequestedReviewer; {
		case rr == nil:
		case rr.Login != "":
			who = appendNew(who, rr.Login)
		case rr.Slug != "" && rr.Organization != nil:
			who = appendNew(who, "@"+rr.Organization.Login+"/"+rr.Slug)
		case rr.Slug != "":
			who = appendNew(who, "@"+rr.Slug)
		}
	}
	return who
}

// inboxRequestedRow is a PR whose author asks you, or a team of yours, for a review; false for a PR
// the search found without a request standing, or of your own. Re-requested says the request came
// after your last review.
func inboxRequestedRow(n *inboxNode, me string) (inboxRow, bool) {
	if n == nil || n.URL == "" || n.ViewerLatestReviewRequest == nil || inboxIsMe(actorOf(n.Author).Login, me) {
		return inboxRow{}, false
	}
	row := inboxRowOf(n)
	req := n.ViewerLatestReviewRequest
	via := inboxViaDirect
	switch {
	case req.RequestedReviewer != nil && req.RequestedReviewer.Typename == inboxTeam:
		via = inboxViaTeam
	case req.AsCodeOwner:
		via = inboxViaCodeOwner
	}
	asked, ready := "", ""
	for _, ev := range n.TimelineItems.Nodes {
		switch rr := ev.RequestedReviewer; {
		case ev.Typename == inboxReadyEvent:
			ready = inboxLater(ready, ev.CreatedAt)
		case ev.Typename == inboxRequestEvent && rr != nil && (rr.Typename == inboxTeam || inboxIsMe(rr.Login, me)):
			asked = inboxLater(asked, ev.CreatedAt)
		}
	}
	row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyRequested, Via: via, At: asked})
	if v := n.ViewerLatestReview; v != nil && asked != "" && parseRFC3339(asked).After(parseRFC3339(v.SubmittedAt)) {
		row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyReRequested, At: asked})
	}
	row.Turn = inboxTurnYou
	if n.IsDraft {
		row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyDraft})
		row.Turn = inboxTurnFYI
	}
	row.Since = cmp.Or(inboxLater(asked, ready), n.UpdatedAt)
	return row, true
}

// inboxReviewingRow is a PR you reviewed or commented on whose author answered since: threads of
// yours with replies newer than your last comment there, a comment of the author's newer than your
// last word, or your approval dismissed (replied, your turn); else new commits since your review
// (quiet). false for a PR with nothing new for you.
func inboxReviewingRow(n *inboxNode, me string) (row inboxRow, quiet, ok bool) {
	row = inboxRowOf(n)
	mine := ""
	if v := n.ViewerLatestReview; v != nil {
		mine = v.SubmittedAt
	}
	replied := inboxReason{Code: inboxWhyReplied}
	for _, t := range n.ReviewThreads.Nodes {
		myLast := ""
		for _, c := range t.Comments.Nodes {
			if inboxMineComment(c, me) {
				myLast = inboxLater(myLast, c.CreatedAt)
			}
		}
		mine = inboxLater(mine, myLast)
		last := inboxLastHuman(t.Comments.Nodes)
		if t.IsResolved || myLast == "" || last == nil || inboxMineComment(*last, me) || !parseRFC3339(last.CreatedAt).After(parseRFC3339(myLast)) {
			continue
		}
		replied.N++
		for _, c := range t.Comments.Nodes {
			if who := actorOf(c.Author); !inboxMineComment(c, me) && !who.Bot && parseRFC3339(c.CreatedAt).After(parseRFC3339(myLast)) {
				replied.Who = appendNew(replied.Who, who.Login)
				replied.At = inboxEarlier(replied.At, c.CreatedAt)
			}
		}
	}
	for _, c := range n.Comments.Nodes {
		if inboxMineComment(c, me) {
			mine = inboxLater(mine, c.CreatedAt)
		}
	}
	if replied.N > 0 {
		row.Reasons = append(row.Reasons, replied)
	}
	author := actorOf(n.Author)
	commented := inboxReason{Code: inboxWhyCommented}
	for _, c := range n.Comments.Nodes {
		if who := actorOf(c.Author); !who.Bot && who.Login == author.Login && !inboxMineComment(c, me) && parseRFC3339(c.CreatedAt).After(parseRFC3339(mine)) {
			commented.Who = []string{who.Login}
			commented.At = inboxEarlier(commented.At, c.CreatedAt)
		}
	}
	if commented.At != "" {
		row.Reasons = append(row.Reasons, commented)
	}
	v := n.ViewerLatestReview
	if v != nil && v.State == inboxDismissed {
		row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyDismissed})
	}
	switch {
	case len(row.Reasons) > 0:
		row.Turn, row.Since = inboxTurnYou, inboxSince(row)
		return row, false, true
	case v != nil && v.Commit != nil && v.Commit.Oid != n.HeadRefOid:
		row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyNewCommits})
		row.Turn = inboxTurnFYI
		return row, true, true
	}
	return row, false, false
}

// inboxActivity is what you did within the lookback, newest first: your PRs opened, merged and
// closed, and your latest review of each of the others'.
func inboxActivity(nodes []*inboxNode, me string, lookback time.Time, idx inboxLedger) []inboxEvent {
	out := []inboxEvent{}
	within := func(at string) bool { t := parseRFC3339(at); return !t.IsZero() && !t.Before(lookback) }
	for _, n := range nodes {
		if n == nil || n.URL == "" {
			continue
		}
		row := inboxRowOf(n)
		own := inboxIsMe(row.Author, me)
		idx.join(&row, n.HeadRefName, own)
		ev := inboxEvent{URL: row.URL, Repo: row.Repo, Number: row.Number, Title: row.Title, Author: row.Author, Ticket: row.Ticket, OnBoard: row.OnBoard}
		event := func(kind, at, state string) {
			e := ev
			e.Kind, e.At, e.State = kind, at, state
			out = append(out, e)
		}
		switch v := n.ViewerLatestReview; {
		case own:
			if within(n.CreatedAt) {
				event(inboxOpened, n.CreatedAt, "")
			}
			if within(n.MergedAt) {
				event(inboxMerged, n.MergedAt, "")
			} else if within(n.ClosedAt) && n.State != inboxPRMerged {
				event(inboxClosed, n.ClosedAt, "")
			}
		case v != nil && within(v.SubmittedAt):
			event(inboxReviewed, v.SubmittedAt, v.State)
		}
	}
	slices.SortStableFunc(out, func(a, b inboxEvent) int { return parseRFC3339(b.At).Compare(parseRFC3339(a.At)) })
	return out
}

// historyInboxOf is the server's inbox, nil where it does not answer, or while GitHub is off.
func historyInboxOf(s *server) *inboxOps {
	if v, ok := inboxBySrv.Load(s); ok && s.cfg.githubOn() {
		return v.(*inboxOps)
	}
	return nil
}

// inboxBranchNT is the no-ticket key a branch is named after, its last segment; "" for none.
func inboxBranchNT(branch string) string {
	if key := branch[strings.LastIndex(branch, "/")+1:]; isNoTicketKey(key) {
		return key
	}
	return ""
}

// inboxIsMe reports whether a login is the viewer's.
func inboxIsMe(login, me string) bool { return login != "" && strings.EqualFold(login, me) }

// inboxLater is the later of two times, either "" for none.
func inboxLater(a, b string) string {
	if a == "" || b != "" && parseRFC3339(b).After(parseRFC3339(a)) {
		return b
	}
	return a
}

func inboxOutput(cmd *exec.Cmd) ([]byte, []byte, error) {
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

// inboxWithin reports whether t is no more than d before now, and not after it.
func inboxWithin(now, t time.Time, d time.Duration) bool {
	return !t.IsZero() && !now.Before(t) && now.Sub(t) < d
}

// taskHandle refuses cross-origin requests that change something.
func taskHandle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

type inboxCommit struct {
	Oid string `json:"oid"`
}

// inboxFetch is a fetch running: done closes when it ends.
type inboxFetch struct{ done chan struct{} }

// inboxReviewer is a reviewer asked for: a user or a bot by login, a team by slug.
type inboxReviewer struct {
	Typename     string `json:"__typename"`
	Login        string `json:"login"`
	Slug         string `json:"slug"`
	Organization *struct {
		Login string `json:"login"`
	} `json:"organization"`
}

const inboxApproved = "APPROVED"

const inboxChanges = "CHANGES_REQUESTED"

const inboxChecksFailed = "red"

const inboxChecksGreen = "green" // checksOf's words

const inboxPullsURL = "https://github.com/pulls?q="

const inboxRequestEvent = "ReviewRequestedEvent"

const inboxTeam = "Team"

const inboxWorkers = 4 // gh calls at once without the ticket routes' slots
