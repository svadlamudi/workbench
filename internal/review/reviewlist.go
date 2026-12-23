//go:build darwin || linux

package review

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

const (
	reviewsTTL         = 5 * time.Minute
	reviewsErrTTL      = 30 * time.Second
	reviewsFreshGap    = 20 * time.Second
	reviewsFirstWait   = 12 * time.Second
	reviewsFreshWait   = 30 * time.Second // pages and Jira's reads take longer than the inbox's one call
	reviewsTimeout     = 30 * time.Second // one gh call
	reviewsMaxPRs      = 500              // of the orgs' search, the most a fetch reads
	reviewsMaxPages    = 20               // calls of the orgs' search a fetch makes at most
	reviewsPageSize    = 100              // PRs a page of the orgs' search, before a retry halves it
	reviewsMinPageSize = 25
	reviewsRetries     = 2  // times a call GitHub failed on for a while is made again
	reviewsDetailBatch = 25 // PRs whose size and checks one call reads
	reviewsTeamTTL     = time.Hour
	reviewsJiraBatch   = 50
	reviewsCacheName   = "reviewlist.json"
	reviewsNoTeam      = "No team"
	reviewsYourTeam    = "Your team" // jira_team's name when Jira names it nowhere
	reviewsIssueBase   = "summary,status,issuetype,parent"
	reviewsNamedTeam   = "team:" // the ID of a review_teams team named by no Jira team, before its name in lower case
	reviewsMergedDays  = 14      // how far back the merged list reaches; the first call reads 50 of them at most
)

// How a PR got its team, its teamBy: its ticket's Team field, or its author's team in review_teams.
const (
	reviewsByTicket = "ticket"
	reviewsByAuthor = "author"
)

// The sections of the list, a PR's section, which place it on the Board's Review mode.
const (
	reviewsMine     = "mine"
	reviewsApproved = "approved"
	reviewsWaiting  = "waiting"
	reviewsNeeds    = "needs"
	reviewsTeam     = "team"
	reviewsOther    = "other"
	reviewsMerged   = "merged" // a row of the merged list, never of prs
)

// A PR's checks, as the view words them.
const (
	reviewsCIPass    = "pass"
	reviewsCIFail    = "fail"
	reviewsCIPending = "pending"
)

// The review states a PR's myReview keeps; others (pending, dismissed) count as none.
var reviewsMyStates = []string{github.InboxApproved, github.InboxChanges, "COMMENTED"}

// reviewsFragment is what a search reads of each PR: what GitHub answers fast.
const reviewsFragment = `fragment PR on PullRequest {
  id url number title isDraft createdAt updatedAt mergedAt closedAt reviewDecision headRefName headRefOid baseRefName
  repository { nameWithOwner }
  author { __typename login }
  labels(first: 20) { nodes { name } }
  viewerLatestReview { state submittedAt commit { oid } }
  viewerLatestReviewRequest { asCodeOwner }
}`

// reviewsDetailQuery reads what GitHub is slow to answer of PRs, by their node IDs: their size and
// their head commit's checks, which it computes from git, and each reviewer's latest review.
const reviewsDetailQuery = `query($ids: [ID!]!) {
  viewer { login }
  rateLimit { cost remaining resetAt }
  nodes(ids: $ids) { ... on PullRequest { id additions deletions changedFiles
    commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }
    latestReviews(first: 20) { nodes { state submittedAt author { __typename login } } } } }
}`

// reviewsNextIDs asks GitHub for its node IDs of now, rather than the legacy ones of PRs made long
// ago, which it answers with a warning.
const reviewsNextIDs = "X-Github-Next-Global-ID: 1"

// reviewsFirstPart is what only a fetch's first call reads: the PRs asking for your review, with the
// requests' times, the PRs you commented on, and the latest 50 PRs you reviewed that merged lately.
const reviewsFirstPart = `
  requested: search(type: ISSUE, query: $requested, first: 100) {
    nodes { ... on PullRequest { ...PR
      timelineItems(last: 10, itemTypes: [REVIEW_REQUESTED_EVENT]) { nodes { __typename
        ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } ... on Team { slug } } } } }
    } }
  }
  commented: search(type: ISSUE, query: $commented, first: 100) { nodes { ... on PullRequest { url } } }
  merged: search(type: ISSUE, query: $merged, first: 50) { nodes { ... on PullRequest { ...PR } } }`

// reviewsAllPart is a page of the orgs' open PRs.
const reviewsAllPart = `
  all: search(type: ISSUE, query: $all, first: $size, after: $after) {
    issueCount pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ...PR } }
  }`

// reviewsQuery is the query of a fetch's call: the first reads the requests and the comments, and
// with orgs to search, each reads a page of their PRs. GitHub refuses a variable a query declares
// and does not use, so each declares only its own.
func reviewsQuery(first, all bool) string {
	var vars, parts []string
	if first {
		vars, parts = append(vars, "$requested: String!", "$commented: String!", "$merged: String!"), append(parts, reviewsFirstPart)
	}
	if all {
		vars, parts = append(vars, "$all: String!", "$size: Int!", "$after: String"), append(parts, reviewsAllPart)
	}
	return reviewsFragment + "\nquery(" + strings.Join(vars, ", ") + ") {\n  viewer { login }\n  rateLimit { cost remaining resetAt }" +
		strings.Join(parts, "") + "\n}"
}

// reviewsSearchSet is the search strings of a fetch.
type reviewsSearchSet struct {
	all, requested, commented, merged string
}

// reviewsSearches are the searches of a fetch at now: the orgs' open PRs (none without orgs, rather
// than all of GitHub's), the latest updated first so that a cut list drops the quietest; the PRs
// asking for your review and those you commented on, in any org; and the PRs of others you reviewed
// that merged since the day reviewsMergedDays back, in UTC, in any org. Your own PRs stay out of the
// merged search, as a review of your own is a comment on your own work.
func reviewsSearches(orgs []string, now time.Time) reviewsSearchSet {
	since := now.UTC().AddDate(0, 0, -reviewsMergedDays).Format(time.DateOnly)
	s := reviewsSearchSet{requested: "is:pr is:open archived:false review-requested:@me sort:updated-desc",
		commented: "is:pr is:open archived:false commenter:@me sort:updated-desc",
		merged:    "is:pr is:merged reviewed-by:@me -author:@me merged:>=" + since + " sort:updated-desc"}
	if len(orgs) > 0 {
		var in strings.Builder
		for _, o := range orgs {
			in.WriteString(" org:" + o)
		}
		s.all = "is:pr is:open archived:false" + in.String() + " sort:updated-desc"
	}
	return s
}

// reviewsArgs is the gh call of a fetch's call: the first, or the page after cursor, of size PRs; the
// searches as typed fields, never in the query.
func reviewsArgs(s reviewsSearchSet, first bool, cursor string, size int) []string {
	argv := []string{"gh", "api", "graphql", "-H", reviewsNextIDs, "-f", "query=" + reviewsQuery(first, s.all != "")}
	if first {
		argv = append(argv, "-f", "requested="+s.requested, "-f", "commented="+s.commented, "-f", "merged="+s.merged)
	}
	if s.all != "" {
		argv = append(argv, "-f", "all="+s.all, "-F", fmt.Sprintf("size=%d", size))
		if cursor != "" {
			argv = append(argv, "-f", "after="+cursor)
		}
	}
	return argv
}

// reviewsDetailArgs is the gh call that reads the size and checks of PRs, by their node IDs, each a
// typed field of the ids list.
func reviewsDetailArgs(ids []string) []string {
	argv := []string{"gh", "api", "graphql", "-H", reviewsNextIDs, "-f", "query=" + reviewsDetailQuery}
	for _, id := range ids {
		argv = append(argv, "-f", "ids[]="+id)
	}
	return argv
}

// ---- the answer

// ReviewsPayload is GET /api/prs/reviews, and what reviewlist.json keeps.
type ReviewsPayload struct {
	Me         string             `json:"me"`
	MyTeam     *reviewsTeamRef    `json:"myTeam"` // jira_team's; null without it, or without Jira's teams
	Teams      []reviewsTeamCount `json:"teams"`  // every team the PRs are of, yours first, then No team
	Fetched    string             `json:"fetched"`
	Stale      bool               `json:"stale"`      // nothing fetched, the last fetch failed, or older than reviewsTTL
	Refreshing bool               `json:"refreshing"` // a fetch is running
	Error      string             `json:"error"`      // why the last fetch failed; the rows are the last good fetch's, or with partial, partly
	Partial    bool               `json:"partial"`    // the last fetch read part of the list, the rest kept from the answer before
	Jira       bool               `json:"jira"`       // the teams were read: Jira on, with jira_fields.team
	JiraError  string             `json:"jiraError"`  // why Jira's reads stopped, the teams not read then kept from before
	Orgs       []string           `json:"orgs"`
	More       string             `json:"more"` // the orgs' search on GitHub when it found more than the pages read
	Rate       github.InboxRate   `json:"rate"`
	PRs        []ReviewsPR        `json:"prs"`
	Merged     []ReviewsPR        `json:"merged"` // the PRs of others you reviewed merged within reviewsMergedDays, the latest merged first
}

// reviewsTeamRef is a Jira team: its ID, without the ARI's prefix, and its name; "" for none.
type reviewsTeamRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// reviewsTeamCount is a team and how many of the PRs are of it.
type reviewsTeamCount struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// reviewsTicket is what Jira says of a PR's ticket: its summary, status and type, the issue above it
// (a sub-task's story, a story's epic) and its epic (its parent, or its parent's parent), each null
// for none or unknown.
type reviewsTicket struct {
	Summary string           `json:"summary"`
	Status  string           `json:"status"`
	Type    string           `json:"type"`
	Parent  *reviewsIssueRef `json:"parent"`
	Epic    *reviewsIssueRef `json:"epic"`
}

// reviewsIssueRef is an issue above a ticket: its key, summary and type, and whether it is an epic.
type reviewsIssueRef struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
	Type    string `json:"type"`
	Epic    bool   `json:"epic"`
}

// reviewsRefOf is a node as an issue above a ticket; nil for none.
func reviewsRefOf(n *jira.JiraNode) *reviewsIssueRef {
	if n == nil {
		return nil
	}
	return &reviewsIssueRef{Key: n.Key, Summary: n.Summary, Type: n.Type, Epic: n.Epic}
}

// ReviewsPR is a PR of the view. Every field is always there.
type ReviewsPR struct {
	URL                 string         `json:"url"`
	Repo                string         `json:"repo"`
	Number              int            `json:"number"`
	Title               string         `json:"title"`
	Author              string         `json:"author"`
	AuthorBot           bool           `json:"authorBot"`
	Created             string         `json:"created"`
	Updated             string         `json:"updated"`
	Additions           int            `json:"additions"`
	Deletions           int            `json:"deletions"`
	Files               int            `json:"files"`
	Draft               bool           `json:"draft"`
	Head                string         `json:"head"`
	Base                string         `json:"base"`
	CI                  string         `json:"ci"`       // pass, fail, pending, or "" for no checks
	Decision            string         `json:"decision"` // GitHub's review decision
	Labels              []string       `json:"labels"`
	Key                 string         `json:"key"`
	Ticket              *reviewsTicket `json:"ticket"`
	Team                reviewsTeamRef `json:"team"`
	TeamBy              string         `json:"teamBy"`      // reviewsByTicket, reviewsByAuthor, or "" for no team
	Requested           bool           `json:"requested"`   // a request for your review stands, of you or a team of yours
	ReRequested         bool           `json:"reRequested"` // and came after your latest review
	Mine                bool           `json:"mine"`
	MyReview            string         `json:"myReview"`
	MyReviewAt          string         `json:"myReviewAt"`
	MyReviewHead        string         `json:"myReviewHead"` // the commit your latest review was of, "" when GitHub names none
	PushedSinceMyReview bool           `json:"pushedSinceMyReview"`
	Participating       bool           `json:"participating"`
	Section             string         `json:"section"`
	Merged              string         `json:"merged"`  // when it merged, "" while open
	Closed              string         `json:"closed"`  // when it closed without merging, "" otherwise
	Reviews             []reviewsBy    `json:"reviews"` // the latest review of each other reviewer, the oldest first
}

// reviewsBy is a reviewer's latest review of a PR: who (a bot marked), approved, asked for changes or
// commented, and when.
type reviewsBy struct {
	Login string `json:"login"`
	Bot   bool   `json:"bot"`
	State string `json:"state"`
	At    string `json:"at"`
}

// reviewsEmpty is the answer before anything was fetched.
func reviewsEmpty() ReviewsPayload {
	return ReviewsPayload{Teams: []reviewsTeamCount{}, Orgs: []string{}, PRs: []ReviewsPR{}, Merged: []ReviewsPR{}}
}

// ---- the route

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerReviewList) }

// registerReviewList adds GET /api/prs/reviews and GET /api/prs/reviews/extra (reviewextra.go) where
// the terminals are, as the inbox is added.
func registerReviewList(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	rl := reviewListNewOps(s)
	ReviewListsBySrv.Store(s, rl)
	mux.HandleFunc("GET /api/prs/reviews", github.TaskHandle(rl.handleGet))
	mux.HandleFunc("GET /api/prs/reviews/extra", github.TaskHandle(rl.handleExtra))
}

// ReviewListOps fetches a server's list of PRs to review and keeps the last answer and Jira's issues.
type ReviewListOps struct {
	S         *serverpkg.Server `json:"-"`
	now       func() time.Time
	run       func(ctx context.Context, argv []string) (stdout, stderr []byte, err error) // runs gh; nil for the ticket routes' login shell
	jql       func(ctx context.Context, jql, fields string, limit int) ([]byte, error)    // runs a JQL query through twg; nil for the ticket routes' Jira
	teamName  func(ctx context.Context, id string) (string, error)                        // a team's name; nil for the ticket routes' Jira
	slots     chan struct{}
	cachePath string
	ttl       time.Duration
	errTTL    time.Duration
	freshGap  time.Duration
	firstWait time.Duration
	freshWait time.Duration
	timeout   time.Duration
	backoff   []time.Duration // the pauses before a failed call is made again, reviewsRetries of them

	loadOnce sync.Once
	ledgerMu sync.Mutex
	ledger   ledgerpkg.Ledger

	issuesMu sync.Mutex
	issues   map[string]reviewsIssue // by key: what Jira said of it, or that it has no such issue

	extra *reviewsExtraOps // what GET /api/prs/reviews/extra read

	mu      sync.Mutex
	Held    *ReviewsPayload `json:"-"`
	err     string
	ok      bool
	partial bool
	started time.Time
	ended   time.Time
	rate    github.InboxRate
	running *github.InboxFetch
}

// reviewsIssue is what a read of a key found, and when: its ticket, team and place in Jira (its type,
// and the issue above it as the issue told of it), or no issue.
type reviewsIssue struct {
	at     time.Time
	found  bool
	ticket reviewsTicket
	team   reviewsTeamRef
	node   *jira.JiraNode
	parent *jira.JiraNode
}

func reviewListNewOps(s *serverpkg.Server) *ReviewListOps {
	rl := &ReviewListOps{S: s, now: time.Now, slots: make(chan struct{}, github.InboxWorkers), ttl: reviewsTTL, errTTL: reviewsErrTTL,
		freshGap: reviewsFreshGap, firstWait: reviewsFirstWait, freshWait: reviewsFreshWait, timeout: reviewsTimeout,
		backoff: []time.Duration{2 * time.Second, 5 * time.Second},
		issues:  map[string]reviewsIssue{}, extra: &reviewsExtraOps{keys: map[string]reviewsExtraKept{}, urls: map[string]reviewsExtraKept{}}}
	if s.Cfg.Path != "" {
		rl.cachePath = filepath.Join(filepath.Dir(config.TodoCachePath(os.Getenv)), reviewsCacheName)
	}
	return rl
}

// handleGet is GET /api/prs/reviews[?fresh=1].
func (rl *ReviewListOps) handleGet(w http.ResponseWriter, r *http.Request) {
	fresh, err := textx.BoolValue(r.URL.Query(), "fresh")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if !rl.S.Cfg.GithubOn() {
		httpx.WriteJSON(w, reviewsEmpty())
		return
	}
	rl.loadOnce.Do(rl.loadCache)
	rl.mu.Lock()
	now := rl.now()
	f := rl.running
	var wait time.Duration
	switch {
	case fresh:
		if f == nil && !github.InboxWithin(now, rl.started, rl.freshGap) && !rl.rate.LowAt(now) {
			f = rl.start(now)
		}
		if f != nil {
			wait = rl.freshWait
		}
	default:
		if f == nil && rl.stale(now) && !rl.rate.LowAt(now) {
			f = rl.start(now)
		}
		if f != nil && rl.Held == nil {
			wait = rl.firstWait
		}
	}
	rl.mu.Unlock()
	if wait > 0 {
		timer := time.NewTimer(wait)
		select {
		case <-f.Done:
		case <-timer.C:
		case <-r.Context().Done():
		}
		timer.Stop()
	}
	httpx.WriteJSONTagged(w, r, rl.answer())
}

// ReviewListsBySrv holds each server's review list, whose authors the review spaces' listing reads.
var ReviewListsBySrv serverpkg.PerServer // *server -> *ReviewListOps

// ReviewListAuthors are the authors of the PRs the review list of s holds, open and merged, by
// ReviewsPRKey: what its last fetch read, or its cache kept, never fetched for. None without the
// review list's routes or anything held.
func ReviewListAuthors(s *serverpkg.Server) map[string]string {
	v, ok := ReviewListsBySrv.Load(s)
	if !ok {
		return map[string]string{}
	}
	rl := v.(*ReviewListOps)
	rl.loadOnce.Do(rl.loadCache)
	rl.mu.Lock()
	defer rl.mu.Unlock()
	out := map[string]string{}
	if rl.Held == nil {
		return out
	}
	for _, pr := range slices.Concat(rl.Held.PRs, rl.Held.Merged) {
		if pr.Author != "" {
			out[ReviewsPRKey(pr.Repo, pr.Number)] = pr.Author
		}
	}
	return out
}

// ReviewsPRKey names a pull request across the review list and the review spaces: its repo as gh
// names it, in lower case, '#' and its number.
func ReviewsPRKey(repo string, n int) string { return fmt.Sprintf("%s#%d", strings.ToLower(repo), n) }

// answer is what is held now, with how the last fetch went.
func (rl *ReviewListOps) answer() ReviewsPayload {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	p := reviewsEmpty()
	if rl.Held != nil {
		p = *rl.Held
	}
	now := rl.now()
	p.Refreshing, p.Error, p.Partial = rl.running != nil, rl.err, rl.partial
	p.Stale = rl.err != "" || rl.Held == nil || !github.InboxWithin(now, timex.ParseRFC3339(rl.Held.Fetched), rl.ttl)
	p.Rate = rl.rate
	p.Rate.Low = rl.rate.LowAt(now)
	return p
}

// stale reports whether what is held should be fetched again. The caller holds rl.mu.
func (rl *ReviewListOps) stale(now time.Time) bool {
	if !rl.ok && !rl.ended.IsZero() {
		return !github.InboxWithin(now, rl.ended, rl.errTTL)
	}
	return rl.Held == nil || !github.InboxWithin(now, timex.ParseRFC3339(rl.Held.Fetched), rl.ttl)
}

// start starts a fetch in the background. The caller holds rl.mu.
func (rl *ReviewListOps) start(now time.Time) *github.InboxFetch {
	f := &github.InboxFetch{Done: make(chan struct{})}
	rl.running, rl.started = f, now
	go rl.fetch(f)
	return f
}

// fetch runs a fetch and keeps its answer, or its error beside the last good answer.
func (rl *ReviewListOps) fetch(f *github.InboxFetch) {
	p, rate, failure := rl.query()
	if failure != "" {
		slog.Warn("fetching the reviews failed", "partial", p != nil, "error", failure)
	}
	rl.mu.Lock()
	rl.ended = rl.now()
	if rate != nil {
		rl.rate = *rate
	}
	rl.ok, rl.err, rl.partial = failure == "", failure, failure != "" && p != nil
	var kept *ReviewsPayload
	if p != nil {
		rl.Held = p
		c := *p
		c.Rate = rl.rate
		kept = &c
	}
	rl.running = nil
	rl.mu.Unlock()
	if kept != nil {
		rl.saveCache(*kept)
	}
	close(f.Done)
}

// query asks GitHub, page by page, each page's sizes and checks read while the next page is, then
// Jira for the tickets' teams. It answers nil with why when the first call fails, the last answer
// kept whole; an answer with why when GitHub failed it past that, a partial one.
func (rl *ReviewListOps) query() (*ReviewsPayload, *github.InboxRate, string) {
	orgs := rl.orgs()
	searches := reviewsSearches(orgs, rl.now())
	var (
		rate      *github.InboxRate
		me        string
		requested []*reviewsNode
		merged    []*reviewsNode
		commented = map[string]bool{}
		all       []*reviewsNode
		found     int
		cursor    string
		pageFail  string
		pages     int
		size      = reviewsPageSize
		sent      = map[string]bool{} // the node IDs whose details are on their way
		reading   sync.WaitGroup
		readMu    sync.Mutex
		readRate  *github.InboxRate
		readFail  string
	)
	read := func(nodes []*reviewsNode) {
		nodes = slices.DeleteFunc(slices.Clone(nodes), func(n *reviewsNode) bool { return n == nil || sent[n.ID] })
		for _, n := range nodes {
			sent[n.ID] = true
		}
		reading.Go(func() {
			r, f := rl.details(nodes)
			readMu.Lock()
			defer readMu.Unlock()
			readRate, readFail = reviewsLower(readRate, r), cmp.Or(readFail, f)
		})
	}
	for ; pages < reviewsMaxPages && len(all) < reviewsMaxPRs; pages++ {
		first := pages == 0
		data, r, failure, used := rl.page(searches, first, cursor, size)
		size = used
		if r != nil {
			rate = r
		}
		if failure != "" && first {
			return nil, rate, failure
		}
		if failure != "" {
			pageFail = failure
			break
		}
		if first {
			me, requested, merged = data.Viewer.Login, data.Requested.Nodes, data.Merged.Nodes
			for _, n := range data.Commented.Nodes {
				if n != nil && n.URL != "" {
					commented[n.URL] = true
				}
			}
			read(requested)
			read(merged)
		}
		if data.All == nil {
			break
		}
		all, found = append(all, data.All.Nodes...), data.All.IssueCount
		read(data.All.Nodes)
		if !data.All.PageInfo.HasNextPage || data.All.PageInfo.EndCursor == "" || (rate != nil && rate.LowAt(rl.now())) {
			break
		}
		cursor = data.All.PageInfo.EndCursor
	}
	reading.Wait()
	rate = reviewsLower(rate, readRate)
	held := rl.lastAnswer()
	p := reviewsEmpty()
	p.Me, p.Orgs = me, textx.OrEmpty(slices.Clone(orgs))
	p.PRs, p.Merged = reviewsRows(me, slices.Concat(requested, all), commented), reviewsMergedRows(me, merged, commented)
	var failures []string
	if pageFail != "" {
		p.PRs = reviewsCarry(p.PRs, held, all)
		failures = append(failures, fmt.Sprintf("GitHub failed on page %d of the open PRs (%s), so the PRs past it are from the fetch before", pages+1, pageFail))
	}
	if n := reviewsKeepDetails(&p, slices.Concat(requested, all, merged), held); n > 0 && readFail != "" {
		failures = append(failures, fmt.Sprintf("GitHub failed to read the size, checks and reviews of %d %s (%s), so theirs are from the fetch before", n, textx.Plural(n, "PR", "PRs"), readFail))
	}
	if searches.all != "" && found > len(all) {
		p.More = github.InboxPullsURL + url.QueryEscape(searches.all)
	}
	rl.withTeams(&p)
	p.Fetched = timex.RFC3339(rl.now())
	return &p, rate, strings.Join(failures, "; ")
}

// lastAnswer is the answer held, nil for none.
func (rl *ReviewListOps) lastAnswer() *ReviewsPayload {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	return rl.Held
}

// reviewsCarry are the rows of a fetch whose orgs' search stopped at a page GitHub failed, with
// those held of the PRs it did not reach: the search runs the latest updated first, so the ones
// updated no later than the last PR read. The oldest first, as reviewsRows sorts them.
func reviewsCarry(rows []ReviewsPR, held *ReviewsPayload, all []*reviewsNode) []ReviewsPR {
	if held == nil || len(all) == 0 {
		return rows
	}
	cut := time.Time{}
	for _, n := range all {
		if t := timex.ParseRFC3339(n.UpdatedAt); n.URL != "" && (cut.IsZero() || t.Before(cut)) {
			cut = t
		}
	}
	seen := map[string]bool{}
	for _, r := range rows {
		seen[r.URL] = true
	}
	for _, r := range held.PRs {
		if !seen[r.URL] && !timex.ParseRFC3339(r.Updated).After(cut) {
			rows = append(rows, r)
		}
	}
	slices.SortStableFunc(rows, func(a, b ReviewsPR) int {
		return cmp.Or(timex.ParseRFC3339(a.Created).Compare(timex.ParseRFC3339(b.Created)), strings.Compare(a.URL, b.URL))
	})
	return rows
}

// reviewsKeepDetails gives each row whose node's details GitHub did not answer the size, checks and
// reviews held for its PR, if any were; it answers how many rows went without.
func reviewsKeepDetails(p *ReviewsPayload, nodes []*reviewsNode, held *ReviewsPayload) int {
	without := map[string]bool{}
	for _, n := range nodes {
		if n != nil && n.URL != "" && !n.detailed {
			without[n.URL] = true
		}
	}
	if len(without) == 0 {
		return 0
	}
	before := map[string]ReviewsPR{}
	if held != nil {
		for _, r := range slices.Concat(held.PRs, held.Merged) {
			before[r.URL] = r
		}
	}
	for _, rows := range [][]ReviewsPR{p.PRs, p.Merged} {
		for i := range rows {
			if b, ok := before[rows[i].URL]; ok && without[rows[i].URL] {
				rows[i].Additions, rows[i].Deletions, rows[i].Files, rows[i].CI, rows[i].Reviews = b.Additions, b.Deletions, b.Files, b.CI, b.Reviews
			}
		}
	}
	return len(without)
}

// details reads the size and checks of each PR, reviewsDetailBatch a call, the calls in the gh
// slots at once, and gives them to its nodes, marked detailed. A call that fails is tried again in
// halves; a half that fails too leaves its nodes without, and says why.
func (rl *ReviewListOps) details(nodes []*reviewsNode) (*github.InboxRate, string) {
	byID := map[string][]*reviewsNode{}
	var ids []string
	for _, n := range nodes {
		if n == nil || n.ID == "" {
			continue
		}
		if _, ok := byID[n.ID]; !ok {
			ids = append(ids, n.ID)
		}
		byID[n.ID] = append(byID[n.ID], n)
	}
	var (
		mu      sync.Mutex
		wg      sync.WaitGroup
		rate    *github.InboxRate
		failure string
		found   []*reviewsNode
	)
	read := func(batch []string) string {
		data, r, failure := rl.call(reviewsDetailArgs(batch))
		mu.Lock()
		defer mu.Unlock()
		rate = reviewsLower(rate, r)
		if data != nil {
			found = append(found, data.Nodes...)
		}
		return failure
	}
	for batch := range slices.Chunk(ids, reviewsDetailBatch) {
		wg.Go(func() {
			f := read(batch)
			if f != "" && len(batch) > 1 {
				half := (len(batch) + 1) / 2
				f = cmp.Or(read(batch[:half]), read(batch[half:]))
			}
			if f != "" {
				mu.Lock()
				failure = cmp.Or(failure, f)
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	for _, d := range found {
		if d == nil {
			continue
		}
		for _, n := range byID[d.ID] {
			n.Additions, n.Deletions, n.ChangedFiles, n.Commits, n.LatestReviews = d.Additions, d.Deletions, d.ChangedFiles, d.Commits, d.LatestReviews
			n.detailed = true
		}
	}
	return rate, failure
}

// reviewsLower is the budget with fewer points left, as calls running at once report it; either nil
// for none.
func reviewsLower(a, b *github.InboxRate) *github.InboxRate {
	if a == nil || b != nil && b.Remaining < a.Remaining {
		return b
	}
	return a
}

// reviewsTransientRe matches how gh words a failure that passes: GitHub's gateway or its query timing
// out, or the call ours.
var reviewsTransientRe = regexp.MustCompile(`(?i)\b50[0234]\b|bad gateway|service unavailable|gateway time-?out|something went wrong while executing your query|timed out|connection reset|unexpected EOF`)

// retry reports whether a call that failed so is made again, after try's pause: while GitHub fails it
// for a while, reviewsRetries times at most, ctx not done.
func (rl *ReviewListOps) retry(ctx context.Context, try int, failure string) bool {
	if failure == "" || try >= len(rl.backoff) || !reviewsTransientRe.MatchString(failure) {
		return false
	}
	t := time.NewTimer(rl.backoff[try])
	defer t.Stop()
	select {
	case <-t.C:
		return true
	case <-ctx.Done():
		return false
	}
}

// page reads a page of size PRs of the orgs' search, the first call's with it; made again after a
// failure that passes, half as big, down to reviewsMinPageSize. It answers the size it last asked.
func (rl *ReviewListOps) page(s reviewsSearchSet, first bool, cursor string, size int) (*reviewsData, *github.InboxRate, string, int) {
	for try := 0; ; try++ {
		data, rate, failure := rl.callOnce(reviewsArgs(s, first, cursor, size))
		if !rl.retry(context.Background(), try, failure) {
			return data, rate, failure, size
		}
		size = max(reviewsMinPageSize, size/2)
	}
}

// call runs one gh call in a gh slot, again after a failure that passes.
func (rl *ReviewListOps) call(argv []string) (*reviewsData, *github.InboxRate, string) {
	for try := 0; ; try++ {
		data, rate, failure := rl.callOnce(argv)
		if !rl.retry(context.Background(), try, failure) {
			return data, rate, failure
		}
	}
}

// callOnce runs one gh call in a gh slot.
func (rl *ReviewListOps) callOnce(argv []string) (*reviewsData, *github.InboxRate, string) {
	slots, run := rl.runner()
	slots <- struct{}{}
	defer func() { <-slots }()
	ctx, cancel := context.WithTimeout(context.Background(), rl.timeout)
	defer cancel()
	stdout, stderr, err := run(ctx, argv)
	data, rate, gqlErr := reviewsParse(stdout)
	switch {
	case ctx.Err() != nil:
		return nil, rate, fmt.Sprintf("gh timed out after %s", rl.timeout)
	case data != nil:
		return data, rate, ""
	}
	return nil, rate, github.GHFailure(github.InboxHost, gqlErr, stderr, err)
}

// runner is what runs gh and the slots it takes: the ticket routes' login shell and PR slots, as the
// inbox takes them; without the ticket routes, gh itself and slots of its own.
func (rl *ReviewListOps) runner() (chan struct{}, func(ctx context.Context, argv []string) ([]byte, []byte, error)) {
	slots, run := rl.slots, rl.run
	if o := rl.tickets(); o != nil {
		slots = github.PROpsOf(rl.S).Slots
		if run == nil {
			run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
				return github.InboxOutput(o.Command(ctx, argv...))
			}
		}
	}
	if run == nil {
		run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
			return github.InboxOutput(exec.CommandContext(ctx, argv[0], argv[1:]...))
		}
	}
	return slots, run
}

// tickets is the server's ticket routes, nil without them.
func (rl *ReviewListOps) tickets() *tickettool.TicketTool { return tickettool.TicketToolOf(rl.S) }

// orgs are the orgs searched: review_orgs, else the owners of the ledger's PRs, the most frequent
// first.
func (rl *ReviewListOps) orgs() []string {
	if orgs := rl.S.Cfg.EffectiveReviewOrgs(); len(orgs) > 0 {
		return orgs
	}
	rl.ledgerMu.Lock()
	defer rl.ledgerMu.Unlock()
	tickets := rl.ledger.Read(rl.S.Cfg.EffectiveTicketsDir())
	rl.ledger.Sweep()
	return github.InboxIndex(tickets).Orgs
}

// ---- the cache

// loadCache reads the answer reviewlist.json kept, once, before the first request is answered.
func (rl *ReviewListOps) loadCache() {
	if rl.cachePath == "" {
		return
	}
	data, err := os.ReadFile(rl.cachePath)
	if err != nil {
		return
	}
	p, err := httpx.DecodeLoose[ReviewsPayload](data)
	if err != nil || p.Fetched == "" {
		slog.Warn("ignoring a broken reviews cache", "path", rl.cachePath, "error", err)
		return
	}
	reviewsNormalize(&p)
	rl.mu.Lock()
	defer rl.mu.Unlock()
	if rl.Held == nil {
		rl.Held, rl.ok, rl.rate = &p, true, p.Rate
	}
}

// saveCache writes an answer to reviewlist.json, through a temporary file.
func (rl *ReviewListOps) saveCache(p ReviewsPayload) {
	if rl.cachePath == "" {
		return
	}
	p.Refreshing, p.Error, p.Stale = false, "", false
	data, err := json.Marshal(p)
	if err == nil {
		err = fsx.WriteFileAtomic(rl.cachePath, data)
	}
	if err != nil {
		slog.Warn("cannot cache the reviews", "path", rl.cachePath, "error", err)
	}
}

// reviewsNormalize gives an answer read from disk the empty lists the route always answers.
func reviewsNormalize(p *ReviewsPayload) {
	p.Teams, p.Orgs, p.PRs, p.Merged = textx.OrEmpty(p.Teams), textx.OrEmpty(p.Orgs), textx.OrEmpty(p.PRs), textx.OrEmpty(p.Merged)
	for _, rows := range [][]ReviewsPR{p.PRs, p.Merged} {
		for i := range rows {
			rows[i].Labels, rows[i].Reviews = textx.OrEmpty(rows[i].Labels), textx.OrEmpty(rows[i].Reviews)
		}
	}
}

// ---- what gh printed

type reviewsResponse struct {
	Data   *reviewsData `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

type reviewsData struct {
	Viewer struct {
		Login string `json:"login"`
	} `json:"viewer"`
	RateLimit *struct {
		Cost      int    `json:"cost"`
		Remaining int    `json:"remaining"`
		ResetAt   string `json:"resetAt"`
	} `json:"rateLimit"`
	Requested struct {
		Nodes []*reviewsNode `json:"nodes"`
	} `json:"requested"`
	Commented struct {
		Nodes []*reviewsNode `json:"nodes"`
	} `json:"commented"`
	Merged struct {
		Nodes []*reviewsNode `json:"nodes"`
	} `json:"merged"`
	Nodes []*reviewsNode `json:"nodes"` // a detail call's
	All   *struct {
		IssueCount int `json:"issueCount"`
		PageInfo   struct {
			HasNextPage bool   `json:"hasNextPage"`
			EndCursor   string `json:"endCursor"`
		} `json:"pageInfo"`
		Nodes []*reviewsNode `json:"nodes"`
	} `json:"all"`
}

// reviewsNode is a PR as a fetch reads it; a search's other results are empty objects.
type reviewsNode struct {
	ID             string          `json:"id"`
	URL            string          `json:"url"`
	Number         int             `json:"number"`
	Title          string          `json:"title"`
	IsDraft        bool            `json:"isDraft"`
	CreatedAt      string          `json:"createdAt"`
	UpdatedAt      string          `json:"updatedAt"`
	MergedAt       string          `json:"mergedAt"`
	ClosedAt       string          `json:"closedAt"`
	ReviewDecision string          `json:"reviewDecision"`
	Additions      int             `json:"additions"`
	Deletions      int             `json:"deletions"`
	ChangedFiles   int             `json:"changedFiles"`
	HeadRefName    string          `json:"headRefName"`
	HeadRefOid     string          `json:"headRefOid"`
	BaseRefName    string          `json:"baseRefName"`
	Author         *github.GHActor `json:"author"`
	Repository     struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
	Labels struct {
		Nodes []struct {
			Name string `json:"name"`
		} `json:"nodes"`
	} `json:"labels"`
	ViewerLatestReview *struct {
		State       string              `json:"state"`
		SubmittedAt string              `json:"submittedAt"`
		Commit      *github.InboxCommit `json:"commit"`
	} `json:"viewerLatestReview"`
	ViewerLatestReviewRequest *struct {
		AsCodeOwner bool `json:"asCodeOwner"`
	} `json:"viewerLatestReviewRequest"`
	Commits struct {
		Nodes []struct {
			Commit struct {
				CommittedDate     string `json:"committedDate"`
				StatusCheckRollup *struct {
					State string `json:"state"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
	LatestReviews struct {
		Nodes []struct {
			State       string          `json:"state"`
			SubmittedAt string          `json:"submittedAt"`
			Author      *github.GHActor `json:"author"`
		} `json:"nodes"`
	} `json:"latestReviews"`
	detailed      bool // the details GitHub answered of it (reviewsDetailQuery's) are in
	TimelineItems struct {
		Nodes []struct {
			Typename          string                `json:"__typename"`
			CreatedAt         string                `json:"createdAt"`
			RequestedReviewer *github.InboxReviewer `json:"requestedReviewer"`
		} `json:"nodes"`
	} `json:"timelineItems"`
}

// reviewsParse finds the answer in gh's output, GitHub's budget, or the error GitHub gave instead;
// data that came with errors counts, as for the inbox.
func reviewsParse(out []byte) (*reviewsData, *github.InboxRate, error) {
	res, err := httpx.DecodeLoose[reviewsResponse](bytes.TrimSpace(out))
	if err != nil {
		return nil, nil, github.ErrNoGHAnswer
	}
	var rate *github.InboxRate
	if res.Data != nil && res.Data.RateLimit != nil {
		rl := res.Data.RateLimit
		rate = &github.InboxRate{Cost: rl.Cost, Remaining: rl.Remaining, ResetAt: rl.ResetAt}
	}
	if res.Data != nil && res.Data.Viewer.Login != "" {
		return res.Data, rate, nil
	}
	if len(res.Errors) > 0 && res.Errors[0].Message != "" {
		return nil, rate, errors.New(res.Errors[0].Message)
	}
	return nil, rate, github.ErrNoGHAnswer
}

// ---- the rows

// reviewsRows are the PRs a fetch found, oldest first, each once: as the search for those asking
// for your review found it, which carries the requests' times, else as the orgs' search did; their
// sections wait for the teams.
func reviewsRows(me string, nodes []*reviewsNode, commented map[string]bool) []ReviewsPR {
	rows, seen := []ReviewsPR{}, map[string]bool{}
	for _, n := range nodes {
		if n == nil || n.URL == "" || seen[n.URL] {
			continue
		}
		seen[n.URL] = true
		row := reviewsRowOf(n, me)
		row.Participating = row.Participating || commented[n.URL]
		rows = append(rows, row)
	}
	slices.SortStableFunc(rows, func(a, b ReviewsPR) int {
		return cmp.Or(timex.ParseRFC3339(a.Created).Compare(timex.ParseRFC3339(b.Created)), strings.Compare(a.URL, b.URL))
	})
	return rows
}

// reviewsMergedRows are the merged PRs a fetch found, each once, the latest merged first; their
// sections wait for the teams too.
func reviewsMergedRows(me string, nodes []*reviewsNode, commented map[string]bool) []ReviewsPR {
	rows := reviewsRows(me, nodes, commented)
	slices.SortStableFunc(rows, func(a, b ReviewsPR) int {
		return cmp.Or(timex.ParseRFC3339(b.Merged).Compare(timex.ParseRFC3339(a.Merged)), strings.Compare(a.URL, b.URL))
	})
	return rows
}

// reviewsRowOf is the row of a PR, as its own fields fill it in.
func reviewsRowOf(n *reviewsNode, me string) ReviewsPR {
	author := github.ActorOf(n.Author)
	row := ReviewsPR{URL: n.URL, Repo: n.Repository.NameWithOwner, Number: n.Number, Title: n.Title, Author: author.Login, AuthorBot: author.Bot,
		Created: n.CreatedAt, Updated: n.UpdatedAt, Merged: n.MergedAt, Reviews: reviewsByOf(n, me), Additions: n.Additions, Deletions: n.Deletions, Files: n.ChangedFiles, Draft: n.IsDraft,
		Head: n.HeadRefName, Base: n.BaseRefName, Decision: n.ReviewDecision, Labels: []string{}, Key: reviewsKeyOf(n.Title, n.HeadRefName),
		Mine: github.InboxIsMe(author.Login, me)}
	if n.MergedAt == "" {
		row.Closed = n.ClosedAt
	}
	for _, l := range n.Labels.Nodes {
		if l.Name != "" {
			row.Labels = append(row.Labels, l.Name)
		}
	}
	headAt := ""
	if cs := n.Commits.Nodes; len(cs) > 0 {
		c := cs[len(cs)-1].Commit
		headAt = c.CommittedDate
		if c.StatusCheckRollup != nil {
			row.CI = reviewsCI(c.StatusCheckRollup.State)
		}
	}
	if v := n.ViewerLatestReview; v != nil {
		row.Participating = true
		if slices.Contains(reviewsMyStates, v.State) {
			row.MyReview, row.MyReviewAt = v.State, v.SubmittedAt
			if v.Commit != nil && v.Commit.Oid != "" {
				row.MyReviewHead = v.Commit.Oid
				row.PushedSinceMyReview = v.Commit.Oid != n.HeadRefOid
			} else {
				row.PushedSinceMyReview = headAt != "" && timex.ParseRFC3339(headAt).After(timex.ParseRFC3339(v.SubmittedAt))
			}
		}
	}
	row.Requested = !row.Mine && n.ViewerLatestReviewRequest != nil
	if row.Requested && row.MyReview != "" {
		asked := ""
		for _, ev := range n.TimelineItems.Nodes {
			if ev.Typename == github.InboxRequestEvent && ev.RequestedReviewer != nil &&
				(ev.RequestedReviewer.Typename == github.InboxTeam || github.InboxIsMe(ev.RequestedReviewer.Login, me)) {
				asked = github.InboxLater(asked, ev.CreatedAt)
			}
		}
		row.ReRequested = asked != "" && timex.ParseRFC3339(asked).After(timex.ParseRFC3339(row.MyReviewAt))
	}
	return row
}

// reviewsByOf is the latest review of each reviewer of a PR but you and its author: approved, changes
// asked or commented (pending and dismissed ones left out), the oldest first.
func reviewsByOf(n *reviewsNode, me string) []reviewsBy {
	out := []reviewsBy{}
	author := github.ActorOf(n.Author).Login
	for _, r := range n.LatestReviews.Nodes {
		who := github.ActorOf(r.Author)
		if !slices.Contains(reviewsMyStates, r.State) || github.InboxIsMe(who.Login, me) || strings.EqualFold(who.Login, author) {
			continue
		}
		out = append(out, reviewsBy{Login: who.Login, Bot: who.Bot, State: r.State, At: r.SubmittedAt})
	}
	slices.SortStableFunc(out, func(a, b reviewsBy) int { return timex.ParseRFC3339(a.At).Compare(timex.ParseRFC3339(b.At)) })
	return out
}

// reviewsKeyOf is a PR's ticket: the first Jira key in its title, else in its head branch.
func reviewsKeyOf(title, branch string) string {
	return cmp.Or(keyspkg.DashKeyRe.FindString(title), keyspkg.DashKeyRe.FindString(branch))
}

// reviewsCI words a check rollup: pass, fail, pending, or "" for none.
func reviewsCI(state string) string {
	switch github.ChecksOf(state) {
	case github.InboxChecksGreen:
		return reviewsCIPass
	case github.InboxChecksFailed:
		return reviewsCIFail
	case "running":
		return reviewsCIPending
	}
	return ""
}

// reviewsSection is where a PR goes: yours; else approved by you, or reviewed by you and waiting on
// its author, while nothing was pushed nor asked of you again since; else asking for your review;
// else your team's; else another's.
func reviewsSection(pr ReviewsPR, myTeam string) string {
	settled := pr.MyReview != "" && !pr.PushedSinceMyReview && !pr.ReRequested
	switch {
	case pr.Mine:
		return reviewsMine
	case settled && pr.MyReview == github.InboxApproved:
		return reviewsApproved
	case settled:
		return reviewsWaiting
	case pr.Requested:
		return reviewsNeeds
	case myTeam != "" && pr.Team.ID == myTeam:
		return reviewsTeam
	}
	return reviewsOther
}

// ---- the teams

// jiraReady reports whether the teams can be read: Jira on, with a Team field, and a way to run twg.
func (rl *ReviewListOps) jiraReady() bool {
	return rl.S.Cfg.JiraOn() && rl.S.Cfg.EffectiveJiraFields().Team != "" && (rl.jql != nil || rl.tickets() != nil)
}

// withTeams gives each row its ticket and its ticket's team, as Jira says; then a row whose author
// review_teams lists the team of theirs (authorTeams): its ticket's when that is one of theirs, else
// their first. Then each row's section, and the answer's teams. Your team is jira_team's, while Jira's
// teams are read, else the first of review_teams to list you. The merged rows get their tickets and
// teams alike, but their section is reviewsMerged and the teams' counts are of the open PRs alone.
func (rl *ReviewListOps) withTeams(p *ReviewsPayload) {
	p.Jira = rl.jiraReady()
	mine := ""
	names := map[string]string{"": reviewsNoTeam}
	every := func(do func(pr *ReviewsPR)) {
		for _, rows := range [][]ReviewsPR{p.PRs, p.Merged} {
			for i := range rows {
				do(&rows[i])
			}
		}
	}
	if p.Jira {
		var keys []string
		every(func(pr *ReviewsPR) {
			if pr.Key != "" && !slices.Contains(keys, pr.Key) {
				keys = append(keys, pr.Key)
			}
		})
		issues, err := rl.readIssues(context.Background(), keys)
		if perr := rl.readParents(context.Background(), issues, err == nil); err == nil {
			err = perr
		}
		if err != nil {
			p.JiraError = textx.TextSnippet(err.Error())
		}
		every(func(pr *ReviewsPR) {
			if is, ok := issues[pr.Key]; ok && is.found {
				t := is.ticket
				t.Parent, t.Epic = reviewsPlace(is, issues)
				pr.Ticket, pr.Team = &t, is.team
				if is.team.ID != "" {
					pr.TeamBy = reviewsByTicket
					if names[is.team.ID] == "" {
						names[is.team.ID] = is.team.Name
					}
				}
			}
		})
		if mine = config.ReviewsTeamID(rl.S.Cfg.EffectiveJiraTeam()); mine != "" && names[mine] == "" {
			names[mine] = rl.nameOfTeam(mine)
		}
	}
	byLogin := rl.authorTeams(names, mine)
	if mine == "" {
		if ts := byLogin[strings.ToLower(p.Me)]; p.Me != "" && len(ts) > 0 {
			mine = ts[0].ID
		}
	}
	every(func(pr *ReviewsPR) {
		ts := byLogin[strings.ToLower(pr.Author)]
		if len(ts) > 0 && !slices.ContainsFunc(ts, func(t reviewsTeamRef) bool { return t.ID == pr.Team.ID }) {
			i := slices.IndexFunc(ts, func(t reviewsTeamRef) bool { return t.ID == mine })
			pr.Team, pr.TeamBy = ts[max(i, 0)], reviewsByAuthor
		}
	})
	counts := map[string]int{}
	for i := range p.PRs {
		p.PRs[i].Section = reviewsSection(p.PRs[i], mine)
		counts[p.PRs[i].Team.ID]++
	}
	for i := range p.Merged {
		p.Merged[i].Section = reviewsMerged
	}
	if mine != "" {
		p.MyTeam = &reviewsTeamRef{ID: mine, Name: names[mine]}
	}
	p.Teams = reviewsTeamsOf(counts, names, mine)
}

// authorTeams are review_teams' teams of each login, in lower case, in review_teams' order. A team
// keyed by a Jira team's ID is that team, named as names has it, else as Jira names it; one keyed
// by a name is the Jira team of that name in names, ignoring case, else a team of its own,
// reviewsNamedTeam and the name. names gains the teams' names.
func (rl *ReviewListOps) authorTeams(names map[string]string, mine string) map[string][]reviewsTeamRef {
	out := map[string][]reviewsTeamRef{}
	for _, t := range rl.S.Cfg.EffectiveReviewTeams() {
		ref := reviewsTeamRef{ID: t.ID}
		if ref.ID != "" {
			if names[ref.ID] == "" {
				names[ref.ID] = cmp.Or(rl.jiraTeamName(ref.ID), ref.ID)
			}
		} else {
			var named []string
			for id, name := range names {
				if id != "" && strings.EqualFold(name, t.Key) {
					named = append(named, id)
				}
			}
			slices.Sort(named)
			if slices.Contains(named, mine) {
				ref.ID = mine
			} else if len(named) > 0 {
				ref.ID = named[0]
			} else {
				ref.ID = reviewsNamedTeam + strings.ToLower(t.Key)
				names[ref.ID] = t.Key
			}
		}
		ref.Name = names[ref.ID]
		for _, l := range t.Logins {
			l = strings.ToLower(l)
			if !slices.Contains(out[l], ref) {
				out[l] = append(out[l], ref)
			}
		}
	}
	return out
}

// nameOfTeam is a team's name as Jira gives it, else reviewsYourTeam.
func (rl *ReviewListOps) nameOfTeam(id string) string {
	return cmp.Or(rl.jiraTeamName(id), reviewsYourTeam)
}

// jiraTeamName is a team's name as Jira gives it (kept an hour, jiranames.go), else "", as while
// Jira's teams are not read.
func (rl *ReviewListOps) jiraTeamName(id string) string {
	if !rl.jiraReady() {
		return ""
	}
	named := rl.teamName
	if named == nil {
		j := jira.JiraOpsOf(rl.S)
		if j == nil {
			return ""
		}
		named = func(ctx context.Context, id string) (string, error) { return j.NameOf(ctx, jira.JiraNameTeam, id) }
	}
	name, err := named(context.Background(), id)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(name)
}

// reviewsTeamsOf lists the teams: yours first, the others with PRs by name, then No team, always
// there.
func reviewsTeamsOf(counts map[string]int, names map[string]string, mine string) []reviewsTeamCount {
	out := []reviewsTeamCount{}
	for id, name := range names {
		if id != "" && id != mine && counts[id] > 0 {
			out = append(out, reviewsTeamCount{ID: id, Name: cmp.Or(name, id), Count: counts[id]})
		}
	}
	slices.SortFunc(out, func(a, b reviewsTeamCount) int {
		return cmp.Or(strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), strings.Compare(a.ID, b.ID))
	})
	if mine != "" {
		out = slices.Insert(out, 0, reviewsTeamCount{ID: mine, Name: names[mine], Count: counts[mine]})
	}
	return append(out, reviewsTeamCount{ID: "", Name: reviewsNoTeam, Count: counts[""]})
}

// reviewsTeamOf reads an issue's Team field: an object with the team's id and its name or title, or
// the bare ID; none for anything else.
func reviewsTeamOf(raw json.RawMessage) reviewsTeamRef {
	var id string
	if json.Unmarshal(raw, &id) == nil {
		return reviewsTeamRef{ID: config.ReviewsTeamID(id)}
	}
	t, err := httpx.DecodeLoose[struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		Title       string `json:"title"`
		DisplayName string `json:"displayName"`
	}](raw)
	if err != nil || config.ReviewsTeamID(t.ID) == "" {
		return reviewsTeamRef{}
	}
	return reviewsTeamRef{ID: config.ReviewsTeamID(t.ID), Name: strings.TrimSpace(cmp.Or(t.Name, t.Title, t.DisplayName))}
}

// readIssues is what Jira says of each key: kept within reviewsTeamTTL, else read in batches. A
// failure stops the reads; the keys not read then answer what was read of them last, if anything.
func (rl *ReviewListOps) readIssues(ctx context.Context, keys []string) (map[string]reviewsIssue, error) {
	now := rl.now()
	out := map[string]reviewsIssue{}
	var due []string
	rl.issuesMu.Lock()
	maps.DeleteFunc(rl.issues, func(key string, is reviewsIssue) bool {
		return !slices.Contains(keys, key) && !github.InboxWithin(now, is.at, reviewsTeamTTL)
	})
	for _, key := range keys {
		is, ok := rl.issues[key]
		if ok {
			out[key] = is
		}
		if !ok || !github.InboxWithin(now, is.at, reviewsTeamTTL) {
			due = append(due, key)
		}
	}
	rl.issuesMu.Unlock()
	slices.Sort(due)
	var err error
	for batch := range slices.Chunk(due, reviewsJiraBatch) {
		if err = rl.readBatch(ctx, batch, now); err != nil {
			break
		}
	}
	rl.issuesMu.Lock()
	defer rl.issuesMu.Unlock()
	for _, key := range due {
		if is, ok := rl.issues[key]; ok {
			out[key] = is
		}
	}
	return out, err
}

// readParents reads the parents of issues that are no epic (a sub-task's story), whose own parent is
// the ticket's epic, and adds them to issues; without query (Jira failed already) only what was read
// of them before.
func (rl *ReviewListOps) readParents(ctx context.Context, issues map[string]reviewsIssue, query bool) error {
	var keys []string
	for _, is := range issues {
		if p := is.parent; p != nil && !p.Epic && !slices.Contains(keys, p.Key) {
			keys = append(keys, p.Key)
		}
	}
	if len(keys) == 0 {
		return nil
	}
	slices.Sort(keys)
	if !query {
		rl.issuesMu.Lock()
		defer rl.issuesMu.Unlock()
		for _, key := range keys {
			if is, ok := rl.issues[key]; ok && issues[key].at.IsZero() {
				issues[key] = is
			}
		}
		return nil
	}
	read, err := rl.readIssues(ctx, keys)
	for key, is := range read {
		if _, ok := issues[key]; !ok {
			issues[key] = is
		}
	}
	return err
}

// reviewsPlace is a ticket's parent and epic: its parent as it told of it, and the parent itself
// when that is an epic, else the parent's own parent when that one is.
func reviewsPlace(is reviewsIssue, issues map[string]reviewsIssue) (parent, epic *reviewsIssueRef) {
	if is.parent == nil {
		return nil, nil
	}
	parent = reviewsRefOf(is.parent)
	if is.parent.Epic {
		return parent, parent
	}
	if up, ok := issues[is.parent.Key]; ok && up.found && up.parent != nil && up.parent.Epic {
		epic = reviewsRefOf(up.parent)
	}
	return parent, epic
}

// jqlUnknownKeyRe finds where Jira refuses a query for a key: one it has no issue for, or that you
// may not see ("An issue with key 'ABC-12' does not exist for field 'key'."), or one it does not
// take ("The issue key 'X-1' for field 'key' is invalid.").
var jqlUnknownKeyRe = regexp.MustCompile(`for (the )?field 'key'`)

// jqlNamedKeyRe finds the keys such an error names.
var jqlNamedKeyRe = regexp.MustCompile(`'([A-Z][A-Z0-9_]*-[0-9]+)'`)

// readBatch reads a batch of keys with one query and keeps what it found, a key not found as no
// issue. A query Jira refuses for keys it does not know is read again without the keys it names,
// else in halves, a single key then being no issue; any other failure is returned.
func (rl *ReviewListOps) readBatch(ctx context.Context, keys []string, now time.Time) error {
	raw, err := rl.jiraQuery(ctx, keys)
	if err == nil {
		issues, perr := jira.TwgIssues(raw)
		if perr != nil {
			return fmt.Errorf("twg jira workitem query: %w", perr)
		}
		rl.keepIssues(keys, issues, now)
		return nil
	}
	if !jqlUnknownKeyRe.MatchString(err.Error()) {
		return err
	}
	var named, rest []string
	for _, m := range jqlNamedKeyRe.FindAllStringSubmatch(err.Error(), -1) {
		if slices.Contains(keys, m[1]) && !slices.Contains(named, m[1]) {
			named = append(named, m[1])
		}
	}
	for _, k := range keys {
		if !slices.Contains(named, k) {
			rest = append(rest, k)
		}
	}
	switch {
	case len(named) > 0:
		rl.keepIssues(named, nil, now)
		if len(rest) == 0 {
			return nil
		}
		return rl.readBatch(ctx, rest, now)
	case len(keys) == 1:
		rl.keepIssues(keys, nil, now)
		return nil
	}
	half := len(keys) / 2
	if err := rl.readBatch(ctx, keys[:half], now); err != nil {
		return err
	}
	return rl.readBatch(ctx, keys[half:], now)
}

// jiraQuery runs the JQL query of a batch of keys for their summary, status, type, parent, team and
// Epic Link.
func (rl *ReviewListOps) jiraQuery(ctx context.Context, keys []string) ([]byte, error) {
	run := rl.jql
	if run == nil {
		j := jira.JiraOpsOf(rl.S)
		if j == nil {
			return nil, jira.ErrJiraOff
		}
		run = j.Query
	}
	f := rl.S.Cfg.EffectiveJiraFields()
	return run(ctx, reviewsJQL(keys), jira.WithField(jira.WithField(reviewsIssueBase, f.Team), f.EpicLink), len(keys))
}

// reviewsJQL is the query of a batch of keys, which JiraKeyRe holds to letters, digits and a dash.
func reviewsJQL(keys []string) string {
	return "key in (" + strings.Join(keys, ", ") + ")"
}

// keepIssues keeps what a read found of keys: each issue's ticket, team and place in Jira (learn, as
// the board reads it), every key it did not find being no issue. A single key answered with one issue
// of another key, an issue moved to another project, is that issue.
func (rl *ReviewListOps) keepIssues(keys []string, issues []jira.TwgIssue, now time.Time) {
	f := rl.S.Cfg.EffectiveJiraFields()
	field := f.Team
	byKey := map[string]jira.TwgIssue{}
	for _, i := range issues {
		byKey[strings.ToUpper(i.Key)] = i
	}
	if len(keys) == 1 && len(issues) == 1 {
		byKey[keys[0]] = issues[0]
	}
	rl.issuesMu.Lock()
	defer rl.issuesMu.Unlock()
	for _, key := range keys {
		is := reviewsIssue{at: now}
		if i, ok := byKey[key]; ok {
			nodes := map[string]*jira.JiraNode{}
			jira.Learn(nodes, i, f.EpicLink)
			is.found = true
			is.ticket = reviewsTicket{Summary: i.Summary, Status: i.Status.Label(), Type: i.IssueType.Label()}
			is.team = reviewsTeamOf(i.Field(field))
			if n := nodes[i.Key]; n != nil {
				is.node, is.parent = n, nodes[n.Parent]
			}
		}
		rl.issues[key] = is
	}
}
