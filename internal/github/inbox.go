//go:build darwin || linux

package github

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

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

const (
	InboxTTL       = 5 * time.Minute  // a result is fetched again after this
	InboxErrTTL    = 30 * time.Second // and after a failure, this
	inboxFreshGap  = 20 * time.Second // ?fresh=1 fetches again only once the last fetch started this long ago
	inboxFirstWait = 12 * time.Second // how long a request with nothing kept waits for a fetch
	inboxFreshWait = 15 * time.Second // how long a ?fresh=1 request waits for one
	InboxTimeout   = 30 * time.Second // one gh call
	inboxLookback  = 8                // days of activity the recent search reads
	inboxRateFloor = 500              // with fewer points left, nothing fetches until GitHub's budget resets
	InboxCacheName = "inbox.json"
	InboxTimeShape = "2006-01-02T15:04:05-07:00" // the lookback, as the recent search takes it
)

// InboxQuery is the one read-only query a fetch runs; the search strings go as typed fields.
const InboxQuery = `fragment Row on PullRequest {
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
	inboxWhyChecksRunning = "checks-running"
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
	InboxOpened   = "opened"
	InboxMerged   = "merged"
	inboxClosed   = "closed"
	InboxReviewed = "reviewed"
)

// GitHub's words for review states, merge states, check rollups, actors and timeline items.
const (
	inboxDismissed   = "DISMISSED"
	inboxConflicting = "CONFLICTING"
	inboxDirty       = "DIRTY"
	inboxBehindHead  = "BEHIND"
	inboxPRMerged    = "MERGED"
	inboxPROpen      = "OPEN"
	inboxReadyEvent  = "ReadyForReviewEvent"
	inboxChecksNone  = "none"
)

// inboxMergeable are the merge states in which an approved PR with green checks is ready to merge.
var inboxMergeable = []string{"CLEAN", "HAS_HOOKS", "UNSTABLE"}

// InboxPayload is GET /api/inbox, and what inbox.json keeps.
type InboxPayload struct {
	Login      string       `json:"login"`
	Orgs       []string     `json:"orgs"`
	FetchedAt  string       `json:"fetchedAt"` // the last successful fetch; "" before one
	Refreshing bool         `json:"refreshing"`
	Error      string       `json:"error"`
	Rate       InboxRate    `json:"rate"`
	Lookback   string       `json:"lookback"` // the recent search's updated:>= value
	Mine       []InboxRow   `json:"mine"`
	Requested  []InboxRow   `json:"requested"`
	Replied    []InboxRow   `json:"replied"`
	Quiet      []InboxRow   `json:"quiet"`
	Activity   []InboxEvent `json:"activity"`
	Total      InboxCounts  `json:"total"`
	More       inboxMore    `json:"more"`
}

// InboxRate is GitHub's budget as the last response reported it.
type InboxRate struct {
	Cost      int    `json:"cost"`
	Remaining int    `json:"remaining"`
	ResetAt   string `json:"resetAt"`
	Low       bool   `json:"low"` // below inboxRateFloor until resetAt: nothing fetches
}

// InboxRow is a PR of the inbox. Every field is always there; checks and mergeState only for your
// own PRs.
type InboxRow struct {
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

// InboxEvent is a PR you opened, merged or closed, or reviewed, within the lookback.
type InboxEvent struct {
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

// InboxCounts are how many PRs each search found, beyond the page read too.
type InboxCounts struct {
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

// InboxEmpty is the payload before anything was fetched.
func InboxEmpty() InboxPayload {
	return InboxPayload{Orgs: []string{}, Mine: []InboxRow{}, Requested: []InboxRow{}, Replied: []InboxRow{}, Quiet: []InboxRow{}, Activity: []InboxEvent{}}
}

// ---- the route

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerInbox) }

// registerInbox adds GET /api/inbox where the terminals are: gh runs through the login shell, as
// for the ticket routes. It registers before them, so it finds their slots when it fetches.
func registerInbox(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	ib := InboxNewOps(s)
	InboxBySrv.Store(s, ib)
	mux.HandleFunc("GET /api/inbox", TaskHandle(ib.handleGet))
}

// InboxOps fetches a server's inbox and keeps the last result.
type InboxOps struct {
	s         *serverpkg.Server
	Now       func() time.Time                                                            `json:"-"`
	Loc       *time.Location                                                              `json:"-"`
	Run       func(ctx context.Context, argv []string) (stdout, stderr []byte, err error) `json:"-"` // runs gh; nil for the ticket routes' login shell
	slots     chan struct{}                                                               // held while gh runs, without the ticket routes' slots
	cachePath string                                                                      // "" keeps the inbox in memory only
	ttl       time.Duration
	errTTL    time.Duration
	freshGap  time.Duration
	firstWait time.Duration
	FreshWait time.Duration `json:"-"`
	timeout   time.Duration

	LoadOnce sync.Once `json:"-"`
	ledgerMu sync.Mutex
	ledger   ledgerpkg.Ledger

	Mu      sync.Mutex    `json:"-"`
	Held    *InboxPayload `json:"-"` // the last good result; nil before one
	err     string        // why the last fetch failed; "" after a success
	ok      bool          // the last fetch, or the cache read, succeeded
	started time.Time     // when the last fetch started
	ended   time.Time     // when it ended
	Rate    InboxRate     `json:"-"`
	Running *InboxFetch   `json:"-"`
	again   bool          // a change on GitHub came while running ran: another fetch follows it (inboxAfterChange)
}

func InboxNewOps(s *serverpkg.Server) *InboxOps {
	ib := &InboxOps{s: s, Now: time.Now, Loc: time.Local, slots: make(chan struct{}, InboxWorkers), ttl: InboxTTL, errTTL: InboxErrTTL,
		freshGap: inboxFreshGap, firstWait: inboxFirstWait, FreshWait: inboxFreshWait, timeout: InboxTimeout}
	if s.Cfg.Path != "" {
		ib.cachePath = filepath.Join(filepath.Dir(config.TodoCachePath(os.Getenv)), InboxCacheName)
	}
	return ib
}

// handleGet is GET /api/inbox[?fresh=1].
func (ib *InboxOps) handleGet(w http.ResponseWriter, r *http.Request) {
	fresh, err := textx.BoolValue(r.URL.Query(), "fresh")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if !ib.s.Cfg.GithubOn() {
		httpx.WriteJSON(w, InboxEmpty())
		return
	}
	ib.LoadOnce.Do(ib.loadCache)
	ib.Mu.Lock()
	now := ib.Now()
	f := ib.Running
	var wait time.Duration
	switch {
	case fresh:
		if f == nil && !InboxWithin(now, ib.started, ib.freshGap) && !ib.RateLow(now) {
			f = ib.Start(now)
		}
		if f != nil {
			wait = ib.FreshWait
		}
	default:
		if f == nil && ib.stale(now) && !ib.RateLow(now) {
			f = ib.Start(now)
		}
		if f != nil && ib.Held == nil {
			wait = ib.firstWait
		}
	}
	ib.Mu.Unlock()
	if wait > 0 {
		timer := time.NewTimer(wait)
		select {
		case <-f.Done:
		case <-timer.C:
		case <-r.Context().Done():
		}
		timer.Stop()
	}
	httpx.WriteJSON(w, ib.answer())
}

// answer is what the inbox holds now: the last good result, or the empty payload, with how the last
// fetch went and GitHub's budget.
func (ib *InboxOps) answer() InboxPayload {
	ib.Mu.Lock()
	defer ib.Mu.Unlock()
	p := InboxEmpty()
	if ib.Held != nil {
		p = *ib.Held
	}
	p.Refreshing, p.Error = ib.Running != nil, ib.err
	p.Rate = ib.Rate
	p.Rate.Low = ib.RateLow(ib.Now())
	return p
}

// InboxMine is your open PRs as the inbox fetched them last, for POST /api/tickets/track to look
// through: only while that fetch is within InboxTTL and its page holds every one the search found;
// false otherwise, and on a server without the inbox (HistoryInboxOf).
func InboxMine(s *serverpkg.Server) ([]InboxRow, bool) {
	ib := HistoryInboxOf(s)
	if ib == nil {
		return nil, false
	}
	ib.LoadOnce.Do(ib.loadCache)
	ib.Mu.Lock()
	defer ib.Mu.Unlock()
	p := ib.Held
	if p == nil || !InboxWithin(ib.Now(), timex.ParseRFC3339(p.FetchedAt), ib.ttl) || p.Total.Mine > len(p.Mine) {
		return nil, false
	}
	return slices.Clone(p.Mine), true
}

// inboxMineKept is your open PRs as the inbox fetched them last, however long ago, for a workspace's
// PRs (prfeedback.go), whose state their own queries read; nil on a server without the inbox
// (HistoryInboxOf), and before its first fetch.
func inboxMineKept(s *serverpkg.Server) []InboxRow {
	ib := HistoryInboxOf(s)
	if ib == nil {
		return nil
	}
	ib.LoadOnce.Do(ib.loadCache)
	ib.Mu.Lock()
	defer ib.Mu.Unlock()
	if ib.Held == nil {
		return nil
	}
	return slices.Clone(ib.Held.Mine)
}

// stale reports whether what is kept should be fetched again: never fetched, InboxErrTTL after a
// failure, or InboxTTL after the last success. The caller holds ib.mu.
func (ib *InboxOps) stale(now time.Time) bool {
	if !ib.ok && !ib.ended.IsZero() {
		return !InboxWithin(now, ib.ended, ib.errTTL)
	}
	return ib.Held == nil || !InboxWithin(now, timex.ParseRFC3339(ib.Held.FetchedAt), ib.ttl)
}

// RateLow reports whether GitHub's budget is below inboxRateFloor until it resets. The caller holds
// ib.mu.
func (ib *InboxOps) RateLow(now time.Time) bool { return ib.Rate.LowAt(now) }

// LowAt reports whether a budget is below inboxRateFloor at now, before it resets.
func (r InboxRate) LowAt(now time.Time) bool {
	return r.ResetAt != "" && r.Remaining < inboxRateFloor && now.Before(timex.ParseRFC3339(r.ResetAt))
}

// Start starts a fetch in the background. The caller holds ib.mu.
func (ib *InboxOps) Start(now time.Time) *InboxFetch {
	f := &InboxFetch{Done: make(chan struct{})}
	ib.Running, ib.started = f, now
	go ib.fetch(f)
	return f
}

// fetch runs a query and keeps its result, or its error beside the last good result; it outlives
// the request that started it.
func (ib *InboxOps) fetch(f *InboxFetch) {
	p, rate, failure := ib.query()
	ib.Mu.Lock()
	ib.ended = ib.Now()
	if rate != nil {
		ib.Rate = *rate
	}
	ib.ok, ib.err = failure == "", failure
	var cached *InboxPayload
	if ib.ok {
		ib.Held = p
		kept := *p
		kept.Rate = ib.Rate
		kept.Rate.Low = ib.RateLow(ib.ended)
		cached = &kept
	}
	ib.Running = nil
	if ib.again {
		ib.again = false
		if !ib.RateLow(ib.ended) {
			ib.Start(ib.ended)
		}
	}
	ib.Mu.Unlock()
	if cached != nil {
		ib.saveCache(*cached)
	}
	close(f.Done)
}

// inboxAfterChange has a server's inbox read GitHub again after Workbench changed something there (a
// card's write, ghwrite.go): at once, or, while a fetch begun before the change runs, once it ends;
// never while GitHub's budget is low.
func inboxAfterChange(s *serverpkg.Server) {
	ib := HistoryInboxOf(s)
	if ib == nil {
		return
	}
	ib.LoadOnce.Do(ib.loadCache)
	ib.Mu.Lock()
	defer ib.Mu.Unlock()
	switch now := ib.Now(); {
	case ib.RateLow(now):
	case ib.Running != nil:
		ib.again = true
	default:
		ib.Start(now)
	}
}

// query asks GitHub once, in a gh slot.
func (ib *InboxOps) query() (*InboxPayload, *InboxRate, string) {
	now := ib.Now()
	idx := ib.ledgerIndex()
	lookback := now.In(ib.Loc).AddDate(0, 0, -inboxLookback)
	searches := inboxSearches(idx.Orgs, lookback.Format(InboxTimeShape))
	slots, run := ib.Runner()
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
		p.Lookback, p.FetchedAt = lookback.Format(InboxTimeShape), timex.RFC3339(ib.Now())
		return &p, rate, ""
	}
	return nil, rate, GHFailure(InboxHost, gqlErr, stderr, err)
}

// Runner is what runs gh and the slots it takes: the ticket routes' login shell and PR slots, so the
// drawer and the inbox never run more than prWorkers gh calls together; without the ticket routes,
// gh itself and slots of its own.
func (ib *InboxOps) Runner() (chan struct{}, func(ctx context.Context, argv []string) ([]byte, []byte, error)) {
	slots, run := ib.slots, ib.Run
	if ops := tickettool.TicketToolOf(ib.s); ops != nil {
		slots = PROpsOf(ib.s).Slots
		if run == nil {
			run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
				return InboxOutput(ops.Command(ctx, argv...))
			}
		}
	}
	if run == nil {
		run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
			return InboxOutput(exec.CommandContext(ctx, argv[0], argv[1:]...))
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
	return []string{"gh", "api", "graphql", "-f", "query=" + InboxQuery, "-f", "requested=" + s.requested, "-f", "mine=" + s.mine,
		"-f", "reviewing=" + s.reviewing, "-f", "recent=" + s.recent}
}

// ---- the cache

// loadCache reads the result inbox.json kept, once, before the first request is answered.
func (ib *InboxOps) loadCache() {
	if ib.cachePath == "" {
		return
	}
	data, err := os.ReadFile(ib.cachePath)
	if err != nil {
		return
	}
	p, err := httpx.DecodeLoose[InboxPayload](data)
	if err != nil || p.FetchedAt == "" {
		slog.Warn("ignoring a broken inbox cache", "path", ib.cachePath, "error", err)
		return
	}
	p.Refreshing, p.Error = false, ""
	inboxNormalize(&p)
	ib.Mu.Lock()
	defer ib.Mu.Unlock()
	if ib.Held == nil {
		ib.Held, ib.ok, ib.Rate = &p, true, p.Rate
		ib.Rate.Low = false
	}
}

// saveCache writes a result to inbox.json, through a temporary file.
func (ib *InboxOps) saveCache(p InboxPayload) {
	if ib.cachePath == "" {
		return
	}
	data, err := json.Marshal(p)
	if err == nil {
		err = fsx.WriteFileAtomic(ib.cachePath, data)
	}
	if err != nil {
		slog.Warn("cannot cache the inbox", "path", ib.cachePath, "error", err)
	}
}

// inboxNormalize gives a payload read from disk the empty lists the route always answers.
func inboxNormalize(p *InboxPayload) {
	p.Orgs, p.Mine, p.Requested, p.Replied, p.Quiet, p.Activity = textx.OrEmpty(p.Orgs), textx.OrEmpty(p.Mine), textx.OrEmpty(p.Requested),
		textx.OrEmpty(p.Replied), textx.OrEmpty(p.Quiet), textx.OrEmpty(p.Activity)
	for _, rows := range [][]InboxRow{p.Mine, p.Requested, p.Replied, p.Quiet} {
		for i := range rows {
			rows[i].Reasons = textx.OrEmpty(rows[i].Reasons)
		}
	}
}

// ---- the ledger

// inboxLedger is what the ledger tells the inbox: the ticket of each PR it records, by its address
// in lower case, the keys it knows, and the owners of its GitHub PRs, the most frequent first.
type inboxLedger struct {
	ByURL map[string]string `json:"-"`
	keys  map[string]bool
	Orgs  []string `json:"-"`
}

// ledgerIndex reads the ledger with the inbox's own cache of it.
func (ib *InboxOps) ledgerIndex() inboxLedger {
	ib.ledgerMu.Lock()
	tickets := ib.ledger.Read(ib.s.Cfg.EffectiveTicketsDir())
	ib.ledger.Sweep()
	ib.ledgerMu.Unlock()
	return InboxIndex(tickets)
}

func InboxIndex(tickets []ledgerpkg.LedgerTicket) inboxLedger {
	idx := inboxLedger{ByURL: map[string]string{}, keys: map[string]bool{}, Orgs: []string{}}
	counts := map[string]int{}
	for _, t := range tickets {
		idx.keys[t.Key] = true
		for _, r := range t.Repos {
			if !keyspkg.ValidPRURL(r.PR) {
				continue
			}
			idx.ByURL[strings.ToLower(r.PR)] = t.Key
			if host, owner, _, _ := keyspkg.PRParts(r.PR); host == InboxHost {
				counts[owner]++
			}
		}
	}
	for owner := range counts {
		idx.Orgs = append(idx.Orgs, owner)
	}
	slices.SortFunc(idx.Orgs, func(a, b string) int { return cmp.Or(counts[b]-counts[a], strings.Compare(a, b)) })
	return idx
}

// join names a row's ticket: the ledger's for its address, else, for your own PRs, the first key in
// its branch, then in its title. Another's PR never takes a ticket from its title, which only names
// titleKey.
func (idx inboxLedger) join(row *InboxRow, branch string, own bool) {
	row.TitleKey = keyspkg.DashKeyRe.FindString(row.Title)
	row.Ticket = idx.ByURL[strings.ToLower(row.URL)]
	if row.Ticket == "" && own {
		row.Ticket = cmp.Or(keyspkg.DashKeyRe.FindString(branch), InboxBranchNT(branch), row.TitleKey)
	}
	row.OnBoard = row.Ticket != "" && idx.keys[row.Ticket]
}

// ---- what gh printed

// inboxResponse is what gh api graphql prints for InboxQuery.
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
	Author         *GHActor `json:"author"`
	Repository     struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
	ViewerLatestReview *struct {
		State       string       `json:"state"`
		SubmittedAt string       `json:"submittedAt"`
		Commit      *InboxCommit `json:"commit"`
	} `json:"viewerLatestReview"`
	ViewerLatestReviewRequest *struct {
		AsCodeOwner       bool           `json:"asCodeOwner"`
		RequestedReviewer *InboxReviewer `json:"requestedReviewer"`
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
			Author      *GHActor     `json:"author"`
			Commit      *InboxCommit `json:"commit"`
		} `json:"nodes"`
	} `json:"latestReviews"`
	ReviewRequests struct {
		Nodes []struct {
			RequestedReviewer *InboxReviewer `json:"requestedReviewer"`
		} `json:"nodes"`
	} `json:"reviewRequests"`
	TimelineItems struct {
		Nodes []struct {
			Typename          string         `json:"__typename"`
			CreatedAt         string         `json:"createdAt"`
			RequestedReviewer *InboxReviewer `json:"requestedReviewer"`
		} `json:"nodes"`
	} `json:"timelineItems"`
}

type inboxComment struct {
	CreatedAt       string   `json:"createdAt"`
	ViewerDidAuthor bool     `json:"viewerDidAuthor"`
	Author          *GHActor `json:"author"`
}

// inboxParse finds the result in gh's output, GitHub's budget, or the error GitHub gave instead. gh
// prints the response also when it exits 1 for errors that came with data; the data then counts.
func inboxParse(out []byte) (*inboxData, *InboxRate, error) {
	res, err := httpx.DecodeLoose[inboxResponse](bytes.TrimSpace(out))
	if err != nil {
		return nil, nil, ErrNoGHAnswer
	}
	var rate *InboxRate
	if res.Data != nil && res.Data.RateLimit != nil {
		rl := res.Data.RateLimit
		rate = &InboxRate{Cost: rl.Cost, Remaining: rl.Remaining, ResetAt: rl.ResetAt}
	}
	if res.Data != nil && res.Data.Viewer.Login != "" {
		return res.Data, rate, nil
	}
	if len(res.Errors) > 0 && res.Errors[0].Message != "" {
		return nil, rate, errors.New(res.Errors[0].Message)
	}
	return nil, rate, ErrNoGHAnswer
}

// ---- sorting the PRs

// inboxClassify sorts what a fetch found into the inbox's lists: requested first, so that a PR also
// in the reviewing search stays there. The three searches of open PRs keep only the PRs that read
// open: GitHub's search finds a PR some time after it merged or closed (C5: a merged PR's "Merge …"
// ask stood until the inbox's next read, minutes later).
func inboxClassify(d *inboxData, idx inboxLedger, searches inboxSearchSet, lookback time.Time) InboxPayload {
	me := d.Viewer.Login
	p := InboxEmpty()
	p.Login, p.Orgs = me, slices.Clone(idx.Orgs)
	requested := map[string]bool{}
	for _, n := range d.Requested.Nodes {
		if inboxShut(n) {
			continue
		}
		if row, ok := inboxRequestedRow(n, me); ok {
			idx.join(&row, n.HeadRefName, false)
			p.Requested = append(p.Requested, row)
			requested[n.URL] = true
		}
	}
	slices.SortStableFunc(p.Requested, func(a, b InboxRow) int {
		return cmp.Or(inboxRank(b, inboxWhyReRequested)-inboxRank(a, inboxWhyReRequested), timex.ParseRFC3339(a.Since).Compare(timex.ParseRFC3339(b.Since)))
	})
	for _, n := range d.Mine.Nodes {
		if n == nil || n.URL == "" || inboxShut(n) {
			continue
		}
		row := inboxMineRow(n, me)
		idx.join(&row, n.HeadRefName, true)
		p.Mine = append(p.Mine, row)
	}
	for _, n := range d.Reviewing.Nodes {
		if n == nil || n.URL == "" || requested[n.URL] || n.ViewerLatestReviewRequest != nil || inboxShut(n) {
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
	p.Total = InboxCounts{Requested: d.Requested.IssueCount, Mine: d.Mine.IssueCount, Reviewing: d.Reviewing.IssueCount, Recent: d.Recent.IssueCount}
	p.More = inboxMore{Requested: inboxMoreOf(d.Requested, searches.requested), Mine: inboxMoreOf(d.Mine, searches.mine),
		Reviewing: inboxMoreOf(d.Reviewing, searches.reviewing), Recent: inboxMoreOf(d.Recent, searches.recent)}
	return p
}

// inboxRank is 1 for a row with the reason code, 0 without.
// inboxShut is a PR an open search found that reads merged or closed.
func inboxShut(n *inboxNode) bool { return n != nil && n.State != "" && n.State != inboxPROpen }

func inboxRank(row InboxRow, code string) int {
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
	return InboxPullsURL + url.QueryEscape(search)
}

// inboxRowOf is the fields of a row a PR's own data fill in.
func inboxRowOf(n *inboxNode) InboxRow {
	author := ActorOf(n.Author)
	row := InboxRow{URL: n.URL, Repo: n.Repository.NameWithOwner, Number: n.Number, Title: n.Title, Branch: n.HeadRefName, Author: author.Login, AuthorBot: author.Bot,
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
		if !ActorOf(comments[i].Author).Bot {
			return &comments[i]
		}
	}
	return nil
}

// inboxMineComment reports whether the viewer wrote a comment.
func inboxMineComment(c inboxComment, me string) bool {
	return c.ViewerDidAuthor || InboxIsMe(ActorOf(c.Author).Login, me)
}

// inboxSince is since when a row of your turn is in your court: the earliest time of its reasons,
// else when it was last updated.
func inboxSince(row InboxRow) string {
	since := ""
	for _, r := range row.Reasons {
		since = inboxEarlier(since, r.At)
	}
	return cmp.Or(since, row.UpdatedAt)
}

// inboxMineRow is one of your open PRs and what it waits for: you, when it has unanswered threads,
// changes requested, a new comment, red checks, a conflict, a base it is behind, an approval of an
// older commit, or when it is ready to merge; its CI, approved with checks still running; its
// reviewers otherwise.
func inboxMineRow(n *inboxNode, me string) InboxRow {
	row := inboxRowOf(n)
	add := func(r inboxReason) { row.Reasons = append(row.Reasons, r) }
	unanswered := inboxReason{Code: inboxWhyUnanswered}
	for _, t := range n.ReviewThreads.Nodes {
		if last := inboxLastHuman(t.Comments.Nodes); !t.IsResolved && last != nil && !inboxMineComment(*last, me) {
			unanswered.N++
			unanswered.Who = appendNew(unanswered.Who, ActorOf(last.Author).Login)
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
		who := ActorOf(rv.Author).Login
		switch rv.State {
		case InboxChanges:
			changes.Who = appendNew(changes.Who, who)
			changes.At = inboxEarlier(changes.At, rv.SubmittedAt)
		case InboxApproved:
			approvals++
			latestApproval = InboxLater(latestApproval, rv.SubmittedAt)
			if rv.Commit != nil && rv.Commit.Oid != n.HeadRefOid {
				stale.Who = appendNew(stale.Who, who)
			}
		}
	}
	if n.ReviewDecision == InboxChanges {
		add(changes)
	}
	if last := inboxLastHuman(n.Comments.Nodes); last != nil && !inboxMineComment(*last, me) {
		add(inboxReason{Code: inboxWhyComment, Who: []string{ActorOf(last.Author).Login}, At: last.CreatedAt})
	}
	rollup := ""
	if cs := n.Commits.Nodes; len(cs) > 0 && cs[len(cs)-1].Commit.StatusCheckRollup != nil {
		rollup = cs[len(cs)-1].Commit.StatusCheckRollup.State
	}
	row.Checks, row.MergeState = ChecksOf(rollup), n.MergeStateStatus
	if row.Checks == InboxChecksFailed {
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
	row.Approved = n.ReviewDecision == InboxApproved || n.ReviewDecision == "" && approvals > 0
	ready := row.Approved && (row.Checks == InboxChecksGreen || row.Checks == inboxChecksNone) && slices.Contains(inboxMergeable, n.MergeStateStatus)
	switch {
	case len(row.Reasons) > 0:
	case ready && n.IsDraft:
		// an approved draft is not ready to merge: marking it ready is all that is left, yours (draft below)
	case ready:
		add(inboxReason{Code: inboxWhyReady, At: latestApproval})
	case row.Approved && row.Checks == inboxChecksRunning:
		add(inboxReason{Code: inboxWhyChecksRunning})
	default:
		add(inboxReason{Code: inboxWhyWaiting, Who: inboxReviewersAsked(n)})
	}
	yours := !slices.ContainsFunc(row.Reasons, func(r inboxReason) bool { return r.Code == inboxWhyWaiting || r.Code == inboxWhyChecksRunning })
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
func inboxRequestedRow(n *inboxNode, me string) (InboxRow, bool) {
	if n == nil || n.URL == "" || n.ViewerLatestReviewRequest == nil || InboxIsMe(ActorOf(n.Author).Login, me) {
		return InboxRow{}, false
	}
	row := inboxRowOf(n)
	req := n.ViewerLatestReviewRequest
	via := inboxViaDirect
	switch {
	case req.RequestedReviewer != nil && req.RequestedReviewer.Typename == InboxTeam:
		via = inboxViaTeam
	case req.AsCodeOwner:
		via = inboxViaCodeOwner
	}
	asked, ready := "", ""
	for _, ev := range n.TimelineItems.Nodes {
		switch rr := ev.RequestedReviewer; {
		case ev.Typename == inboxReadyEvent:
			ready = InboxLater(ready, ev.CreatedAt)
		case ev.Typename == InboxRequestEvent && rr != nil && (rr.Typename == InboxTeam || InboxIsMe(rr.Login, me)):
			asked = InboxLater(asked, ev.CreatedAt)
		}
	}
	row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyRequested, Via: via, At: asked})
	if v := n.ViewerLatestReview; v != nil && asked != "" && timex.ParseRFC3339(asked).After(timex.ParseRFC3339(v.SubmittedAt)) {
		row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyReRequested, At: asked})
	}
	row.Turn = inboxTurnYou
	if n.IsDraft {
		row.Reasons = append(row.Reasons, inboxReason{Code: inboxWhyDraft})
		row.Turn = inboxTurnFYI
	}
	row.Since = cmp.Or(InboxLater(asked, ready), n.UpdatedAt)
	return row, true
}

// inboxReviewingRow is a PR you reviewed or commented on whose author answered since: threads of
// yours with replies newer than your last comment there, a comment of the author's newer than your
// last word, or your approval dismissed (replied, your turn); else new commits since your review
// (quiet). false for a PR with nothing new for you.
func inboxReviewingRow(n *inboxNode, me string) (row InboxRow, quiet, ok bool) {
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
				myLast = InboxLater(myLast, c.CreatedAt)
			}
		}
		mine = InboxLater(mine, myLast)
		last := inboxLastHuman(t.Comments.Nodes)
		if t.IsResolved || myLast == "" || last == nil || inboxMineComment(*last, me) || !timex.ParseRFC3339(last.CreatedAt).After(timex.ParseRFC3339(myLast)) {
			continue
		}
		replied.N++
		for _, c := range t.Comments.Nodes {
			if who := ActorOf(c.Author); !inboxMineComment(c, me) && !who.Bot && timex.ParseRFC3339(c.CreatedAt).After(timex.ParseRFC3339(myLast)) {
				replied.Who = appendNew(replied.Who, who.Login)
				replied.At = inboxEarlier(replied.At, c.CreatedAt)
			}
		}
	}
	for _, c := range n.Comments.Nodes {
		if inboxMineComment(c, me) {
			mine = InboxLater(mine, c.CreatedAt)
		}
	}
	if replied.N > 0 {
		row.Reasons = append(row.Reasons, replied)
	}
	author := ActorOf(n.Author)
	commented := inboxReason{Code: inboxWhyCommented}
	for _, c := range n.Comments.Nodes {
		if who := ActorOf(c.Author); !who.Bot && who.Login == author.Login && !inboxMineComment(c, me) && timex.ParseRFC3339(c.CreatedAt).After(timex.ParseRFC3339(mine)) {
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
func inboxActivity(nodes []*inboxNode, me string, lookback time.Time, idx inboxLedger) []InboxEvent {
	out := []InboxEvent{}
	within := func(at string) bool { t := timex.ParseRFC3339(at); return !t.IsZero() && !t.Before(lookback) }
	for _, n := range nodes {
		if n == nil || n.URL == "" {
			continue
		}
		row := inboxRowOf(n)
		own := InboxIsMe(row.Author, me)
		idx.join(&row, n.HeadRefName, own)
		ev := InboxEvent{URL: row.URL, Repo: row.Repo, Number: row.Number, Title: row.Title, Author: row.Author, Ticket: row.Ticket, OnBoard: row.OnBoard}
		event := func(kind, at, state string) {
			e := ev
			e.Kind, e.At, e.State = kind, at, state
			out = append(out, e)
		}
		switch v := n.ViewerLatestReview; {
		case own:
			if within(n.CreatedAt) {
				event(InboxOpened, n.CreatedAt, "")
			}
			if within(n.MergedAt) {
				event(InboxMerged, n.MergedAt, "")
			} else if within(n.ClosedAt) && n.State != inboxPRMerged {
				event(inboxClosed, n.ClosedAt, "")
			}
		case v != nil && within(v.SubmittedAt):
			event(InboxReviewed, v.SubmittedAt, v.State)
		}
	}
	slices.SortStableFunc(out, func(a, b InboxEvent) int { return timex.ParseRFC3339(b.At).Compare(timex.ParseRFC3339(a.At)) })
	return out
}

// HistoryInboxOf is the server's inbox, nil where it does not answer, or while GitHub is off.
func HistoryInboxOf(s *serverpkg.Server) *InboxOps {
	if v, ok := InboxBySrv.Load(s); ok && s.Cfg.GithubOn() {
		return v.(*InboxOps)
	}
	return nil
}

// InboxBranchNT is the no-ticket key a branch is named after, its last segment; "" for none.
func InboxBranchNT(branch string) string {
	if key := branch[strings.LastIndex(branch, "/")+1:]; keyspkg.IsNoTicketKey(key) {
		return key
	}
	return ""
}

// InboxIsMe reports whether a login is the viewer's.
func InboxIsMe(login, me string) bool { return login != "" && strings.EqualFold(login, me) }

// InboxLater is the later of two times, either "" for none.
func InboxLater(a, b string) string {
	if a == "" || b != "" && timex.ParseRFC3339(b).After(timex.ParseRFC3339(a)) {
		return b
	}
	return a
}

func InboxOutput(cmd *exec.Cmd) ([]byte, []byte, error) {
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

// InboxWithin reports whether t is no more than d before now, and not after it.
func InboxWithin(now, t time.Time, d time.Duration) bool {
	return !t.IsZero() && !now.Before(t) && now.Sub(t) < d
}

// TaskHandle refuses cross-origin requests that change something.
func TaskHandle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

type InboxCommit struct {
	Oid string `json:"oid"`
}

// InboxFetch is a fetch running: done closes when it ends.
type InboxFetch struct {
	Done chan struct{} `json:"-"`
}

// InboxReviewer is a reviewer asked for: a user or a bot by login, a team by slug.
type InboxReviewer struct {
	Typename     string `json:"__typename"`
	Login        string `json:"login"`
	Slug         string `json:"slug"`
	Organization *struct {
		Login string `json:"login"`
	} `json:"organization"`
}

const InboxApproved = "APPROVED"

const InboxChanges = "CHANGES_REQUESTED"

const InboxChecksFailed = "red"

const InboxChecksGreen = "green" // ChecksOf's words

const inboxChecksRunning = "running"

const InboxPullsURL = "https://github.com/pulls?q="

const InboxRequestEvent = "ReviewRequestedEvent"

const InboxTeam = "Team"

const InboxWorkers = 4 // gh calls at once without the ticket routes' slots
