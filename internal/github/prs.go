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
	"maps"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	jirapkg "github.com/svadlamudi/workbench/internal/jira"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/memo"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/writes"
)

const (
	PRTTL     = 2 * time.Minute  // a PR's state is fetched again after this
	prErrTTL  = 15 * time.Second // and after a failure, this
	prStale   = 24 * time.Hour   // a PR's state fetched this recently answers GET /api/prs?stale=1 at once, past PRTTL
	prTimeout = 30 * time.Second // one gh query
	prWorkers = 4                // gh queries at once
	maxPRs    = 20               // PRs a request names
	prNodes   = "30"             // reviews and review requests read per PR
	prChecks  = "100"            // checks of its head commit read per PR
)

var ErrNoGHAnswer = errors.New("gh printed no answer")

// PRQuery reads what a PR row shows. The first 100 comments and review threads give the authors and
// the unresolved count; totalCount counts them all.
const PRQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      url number title state isDraft mergedAt updatedAt additions deletions reviewDecision mergeable mergeStateStatus viewerDidAuthor
      author { __typename login }
      latestReviews(first: ` + prNodes + `) { nodes { state submittedAt author { __typename login } } }
      reviewRequests(first: ` + prNodes + `) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug organization { login } } } } }
      comments(first: 100) { totalCount nodes { author { __typename login } } }
      reviewThreads(first: 100) { totalCount nodes { isResolved comments(first: 1) { nodes { author { __typename login } } } } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: ` + prChecks + `) { nodes { __typename
        ... on CheckRun { name conclusion detailsUrl url } ... on StatusContext { context state targetUrl } } } } } } }
    }
  }
}`

// The conclusions of a check run, and the states of a commit status, that fail a PR's checks.
var (
	failedConclusions = []string{"FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED"}
	failedStatuses    = []string{"FAILURE", "ERROR"}
)

// PRStatus is a row of GET /api/prs.
type PRStatus struct {
	URL                string       `json:"url"`
	Repo               string       `json:"repo"` // OWNER/NAME
	Number             int          `json:"number"`
	Title              string       `json:"title,omitempty"`
	State              string       `json:"state,omitempty"` // OPEN, MERGED or CLOSED
	Draft              bool         `json:"draft"`
	MergedAt           string       `json:"mergedAt,omitempty"`
	Author             string       `json:"author,omitempty"`
	ViewerDidAuthor    bool         `json:"viewerDidAuthor"`          // the user opened it, so that GitHub refuses their approval of it
	ReviewDecision     string       `json:"reviewDecision,omitempty"` // APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED; "" when the repo requires no review
	ApprovedBy         []string     `json:"approvedBy"`
	ChangesRequestedBy []string     `json:"changesRequestedBy"`
	ReviewRequested    []string     `json:"reviewRequested"` // logins, and @org/team for teams
	Reviewers          []prReviewer `json:"reviewers"`       // each reviewer's latest review
	Comments           prComments   `json:"comments"`
	Threads            prThreads    `json:"threads"`
	Checks             string       `json:"checks,omitempty"`     // green, red, running or none
	Failing            []prCheck    `json:"failing"`              // the head commit's checks that failed
	Mergeable          string       `json:"mergeable,omitempty"`  // MERGEABLE, CONFLICTING or UNKNOWN
	MergeState         string       `json:"mergeState,omitempty"` // GitHub's mergeStateStatus: BEHIND its base, DIRTY with a conflict, CLEAN, BLOCKED, …
	Additions          int          `json:"additions"`
	Deletions          int          `json:"deletions"`
	UpdatedAt          string       `json:"updatedAt,omitempty"`
	FetchedAt          string       `json:"fetchedAt"`
	Error              string       `json:"error,omitempty"` // why it could not be fetched; the fields above but url, repo and number are then empty
	Stale              bool         `json:"stale,omitempty"` // kept from a fetch past PRTTL, answered at once while GitHub is asked again (GET /api/prs?stale=1)
}

// prComments are a PR's conversation comments: how many, and who wrote them.
type prComments struct {
	Count   int        `json:"count"`
	Authors []prPerson `json:"authors"`
}

// prThreads are a PR's review threads: how many are unresolved, of how many, and who started the
// unresolved ones.
type prThreads struct {
	Unresolved int        `json:"unresolved"`
	Total      int        `json:"total"`
	Authors    []prPerson `json:"authors"`
}

type prPerson struct {
	Login string `json:"login"`
	Bot   bool   `json:"bot,omitempty"`
}

// prReviewer is a reviewer's latest review of a PR: APPROVED, CHANGES_REQUESTED, COMMENTED or
// DISMISSED, and when it was submitted.
type prReviewer struct {
	Login string `json:"login"`
	Bot   bool   `json:"bot,omitempty"`
	State string `json:"state"`
	At    string `json:"at,omitempty"`
}

// prCheck is a check that failed, and its run's page; "" when GitHub gave no web address.
type prCheck struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

// PROps fetches PRs for a server's ticket routes and keeps what it fetched.
type PROps struct {
	o       *tickettool.TicketTool
	Jira    *jirapkg.JiraOps                                                            `json:"-"` // where ReadyTicket walks a ticket's issue forward, and the titles of tickets
	Merges  *MergeNotes                                                                 `json:"-"` // the ticket routes' notes, which ReadyTicket forgets as it moves a ticket
	Reviews *MergeNotes                                                                 `json:"-"`
	Run     func(ctx context.Context, argv []string) (stdout, stderr []byte, err error) `json:"-"` // runs gh
	Now     func() time.Time                                                            `json:"-"`
	ttl     time.Duration
	errTTL  time.Duration
	Timeout time.Duration `json:"-"`
	Slots   chan struct{} `json:"-"` // held while gh runs

	Statuses *PRCache[PRStatus]   `json:"-"` // GET /api/prs's rows
	Feedback *PRCache[PRFeedback] `json:"-"` // the PRs' review feedback
	found    *PRCache[prFound]    // the searches for tickets' PRs (prfind.go), by findKey

	workspaces memo.Memo[PRWorkspace] // GET /api/prs/workspace's answers, by workspace and find

	mu        sync.Mutex
	rate      InboxRate          // GitHub's budget, as the last feedback query reported it
	lastFound map[string]prFound // what the last search that worked found, by findKey
	readying  map[string]bool    // the PRs the PRs tab's Ready for review is marking, by address in lower case

	ledgerMu sync.Mutex
	ledger   ledgerpkg.Ledger
}

// PROpsOf is the server's PR state, nil without the ticket routes.
func PROpsOf(s *serverpkg.Server) *PROps {
	if o, ok := tickettool.TicketsBySrv.Load(s); ok {
		if o, ok := o.(interface{ PRState() *PROps }); ok {
			return o.PRState()
		}
	}
	return nil
}

func NewPROps(o *tickettool.TicketTool) *PROps {
	p := &PROps{o: o, Now: time.Now, ttl: PRTTL, errTTL: prErrTTL, Timeout: prTimeout, Slots: make(chan struct{}, prWorkers), readying: map[string]bool{}, lastFound: map[string]prFound{},
		workspaces: memo.Memo[PRWorkspace]{TTL: prWorkspaceTTL, Max: 64}}
	p.workspaces.Now = func() time.Time { return p.Now() }
	p.Run = p.runGH
	p.Statuses = NewPRCache(p, p.query, func(pr PRStatus) bool { return pr.Error != "" }, func(url string, err error) PRStatus {
		pr := PRRowOf(url)
		pr.Error, pr.FetchedAt = "gave up waiting for gh: "+err.Error(), timex.RFC3339(p.Now())
		return pr
	})
	p.Feedback = NewPRCache(p, p.queryFeedback, func(f PRFeedback) bool { return f.Error != "" }, func(url string, err error) PRFeedback {
		f := FeedbackRowOf(url)
		f.Error, f.FetchedAt = "gave up waiting for gh: "+err.Error(), timex.RFC3339(p.Now())
		return f
	})
	p.found = NewPRCache(p, p.queryFound, func(f prFound) bool { return f.Error != "" }, func(_ string, err error) prFound {
		return prFound{Error: "gave up waiting for gh: " + err.Error()}
	})
	return p
}

func (p *PROps) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/prs", p.o.Handle(p.gh(p.handlePRs)))
	mux.HandleFunc("GET /api/prs/workspace", p.o.Handle(p.handleWorkspace))
	mux.HandleFunc("GET /api/prs/feedback", p.o.Handle(p.gh(p.handleFeedback)))
	mux.HandleFunc("POST /api/prs/ready", p.o.Handle(p.handleReady))
	mux.HandleFunc("POST /api/prs/ready-all", p.o.Handle(p.handleReadyAll))
	p.writeRoutes(mux)
}

// gh answers a route that reads GitHub 503 while GitHub is off.
func (p *PROps) gh(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !p.o.S.Cfg.GithubOn() {
			httpx.HTTPErr(w, http.StatusServiceUnavailable, ErrGitHubOff)
			return
		}
		h(w, r)
	}
}

// handlePRs is GET /api/prs?url=…&url=…&fresh=1&stale=1: the rows of up to maxPRs pull requests, each
// named by its web address, in the order asked. fresh fetches them again whatever was kept. stale
// answers a row kept past PRTTL at once, marked stale, and fetches it again behind it, which a request
// without stale then waits for (PRCache.GetStale). A PR that could not be fetched is a row with its
// error.
func (p *PROps) handlePRs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if len(q["url"]) == 0 || len(q["url"]) > maxPRs {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("name 1 to %d pull requests: url=https://github.com/OWNER/REPO/pull/N", maxPRs))
		return
	}
	var urls []string
	for _, u := range q["url"] {
		if !keyspkg.ValidPRURL(u) {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("not a pull request link: %q", u))
			return
		}
		if !slices.Contains(urls, u) {
			urls = append(urls, u)
		}
	}
	fresh, err := textx.BoolValue(q, "fresh")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	stale, err := textx.BoolValue(q, "stale")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	out := make([]PRStatus, len(urls))
	var wg sync.WaitGroup
	for i, u := range urls {
		wg.Go(func() {
			if stale && !fresh {
				out[i], out[i].Stale = p.Statuses.GetStale(r.Context(), u)
				return
			}
			out[i] = p.Get(r.Context(), u, fresh)
		})
	}
	wg.Wait()
	httpx.WriteJSON(w, out)
}

// Get returns a PR's row: the one kept unless fresh or too old, else the one a query, running or
// started now, finds.
func (p *PROps) Get(ctx context.Context, url string, fresh bool) PRStatus {
	return p.Statuses.Get(ctx, url, fresh)
}

// PRCache keeps what the queries of pull requests found, by address: a result for the PR routes'
// ttl, a failure for their errTTL. A request for a PR being fetched waits for that query, which
// outlives the request that started it.
type PRCache[T any] struct {
	p      *PROps
	query  func(url string) T            // asks GitHub, in a PR slot
	failed func(T) bool                  // a failure, kept errTTL
	gaveUp func(url string, err error) T // the answer of a request that left before its query ended

	Mu      sync.Mutex             `json:"-"`
	Kept    map[string]PRKept[T]   `json:"-"`
	fetches map[string]*prFetch[T] // the queries running, by URL
}

type PRKept[T any] struct {
	At time.Time `json:"-"`
	V  T         `json:"-"`
}

// prFetch is a query that requests for its PR wait for: done closes once v is set.
type prFetch[T any] struct {
	done chan struct{}
	v    T
}

func NewPRCache[T any](p *PROps, query func(string) T, failed func(T) bool, gaveUp func(string, error) T) *PRCache[T] {
	return &PRCache[T]{p: p, query: query, failed: failed, gaveUp: gaveUp, Kept: map[string]PRKept[T]{}, fetches: map[string]*prFetch[T]{}}
}

// Get returns what is kept of a PR unless fresh or too old, else what a query, running or started
// now, finds.
func (c *PRCache[T]) Get(ctx context.Context, url string, fresh bool) T {
	c.Mu.Lock()
	if k, ok := c.Kept[url]; ok && !fresh && c.current(k, c.p.Now()) {
		c.Mu.Unlock()
		return k.V
	}
	f, ok := c.fetches[url]
	if !ok {
		f = &prFetch[T]{done: make(chan struct{})}
		c.fetches[url] = f
		go c.fetch(url, f)
	}
	c.Mu.Unlock()
	select {
	case <-f.done:
		return f.v
	case <-ctx.Done():
		return c.gaveUp(url, ctx.Err())
	}
}

// GetStale is Get answering at once, stale, what is kept of a PR past the routes' ttl but within
// prStale, while a query, started now unless one is out, fetches it again behind; a failure kept is
// not answered so. A later Get waits for that query.
func (c *PRCache[T]) GetStale(ctx context.Context, url string) (T, bool) {
	c.Mu.Lock()
	now := c.p.Now()
	if k, ok := c.Kept[url]; ok && !c.current(k, now) && c.stale(k, now) {
		if _, out := c.fetches[url]; !out {
			f := &prFetch[T]{done: make(chan struct{})}
			c.fetches[url] = f
			go c.fetch(url, f)
		}
		c.Mu.Unlock()
		return k.V, true
	}
	c.Mu.Unlock()
	return c.Get(ctx, url, false), false
}

// stale reports whether what is kept, a result and not a failure, may still answer GetStale at now.
func (c *PRCache[T]) stale(k PRKept[T], now time.Time) bool {
	return !c.failed(k.V) && now.Sub(k.At) < prStale && !now.Before(k.At)
}

// Peek returns what is kept of a PR, however old, and asks GitHub nothing: for a reader that shows
// what was last read beside other things (the board's rows), where a query per PR would be too much.
func (c *PRCache[T]) Peek(url string) (T, bool) {
	c.Mu.Lock()
	defer c.Mu.Unlock()
	k, ok := c.Kept[url]
	return k.V, ok
}

// current reports whether what is kept is still good at now: ttl for a result, errTTL for a
// failure.
func (c *PRCache[T]) current(k PRKept[T], now time.Time) bool {
	ttl := c.p.ttl
	if c.failed(k.V) {
		ttl = c.p.errTTL
	}
	return now.Sub(k.At) < ttl && !now.Before(k.At)
}

// fetch runs a PR's query, keeps what it found unless the PR was forgotten meanwhile (forget), forgets
// what is past its time, and past prStale for GetStale, and hands the result to the requests waiting
// for it.
func (c *PRCache[T]) fetch(url string, f *prFetch[T]) {
	v := c.query(url)
	c.Mu.Lock()
	now := c.p.Now()
	for u, k := range c.Kept {
		if !c.current(k, now) && !c.stale(k, now) {
			delete(c.Kept, u)
		}
	}
	if c.fetches[url] == f {
		c.Kept[url] = PRKept[T]{At: now, V: v}
		delete(c.fetches, url)
	}
	f.v = v
	c.Mu.Unlock()
	close(f.done)
}

// forget drops what is kept of a PR, its address in any case, after Workbench changed it on GitHub:
// the next request asks GitHub again, and a query begun before the change still hands its answer to
// the requests waiting for it, but keeps nothing.
func (c *PRCache[T]) forget(url string) {
	c.Mu.Lock()
	defer c.Mu.Unlock()
	maps.DeleteFunc(c.Kept, func(u string, _ PRKept[T]) bool { return strings.EqualFold(u, url) })
	maps.DeleteFunc(c.fetches, func(u string, _ *prFetch[T]) bool { return strings.EqualFold(u, url) })
}

// query asks GitHub for a PR with one gh api graphql call, once a slot is free.
func (p *PROps) query(url string) PRStatus {
	pr := PRRowOf(url)
	host, owner, repo, number := keyspkg.PRParts(url)
	p.Slots <- struct{}{}
	defer func() { <-p.Slots }()
	ctx, cancel := context.WithTimeout(context.Background(), p.Timeout)
	defer cancel()
	stdout, stderr, err := p.Run(ctx, ghGraphQLArgs(host, owner, repo, number))
	node, gqlErr := parsePRResponse(stdout)
	switch {
	case ctx.Err() != nil:
		pr.Error = fmt.Sprintf("gh timed out after %s", p.Timeout)
	case node != nil:
		pr = prStatusOf(node, pr)
	default:
		pr.Error = GHFailure(host, gqlErr, stderr, err)
	}
	pr.FetchedAt = timex.RFC3339(p.Now())
	return pr
}

// runGH runs gh, argv, through the ticket routes' login shell; while GitHub is off it runs nothing.
func (p *PROps) runGH(ctx context.Context, argv []string) ([]byte, []byte, error) {
	if !p.o.S.Cfg.GithubOn() {
		return nil, nil, ErrGitHubOff
	}
	var stdout, stderr bytes.Buffer
	cmd := p.o.Command(ctx, argv...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

// ghGraphQLArgs is the gh call querying a PR; the values go as typed fields, never into the query.
func ghGraphQLArgs(host, owner, repo string, number int) []string {
	return ghQueryArgs(PRQuery, host, owner, repo, number)
}

// ghQueryArgs is the gh call of a query about a PR, --hostname naming a host other than github.com.
func ghQueryArgs(query, host, owner, repo string, number int) []string {
	args := []string{"gh", "api", "graphql"}
	if host != "github.com" {
		args = append(args, "--hostname", host)
	}
	return append(args, "-f", "query="+query, "-f", "owner="+owner, "-f", "repo="+repo, "-F", "number="+strconv.Itoa(number))
}

// PRRowOf is a row naming the PR only, which a fetch fills in.
func PRRowOf(url string) PRStatus {
	_, owner, repo, number := keyspkg.PRParts(url)
	return PRStatus{URL: url, Repo: owner + "/" + repo, Number: number, ApprovedBy: []string{}, ChangesRequestedBy: []string{},
		ReviewRequested: []string{}, Reviewers: []prReviewer{}, Comments: prComments{Authors: []prPerson{}}, Threads: prThreads{Authors: []prPerson{}},
		Failing: []prCheck{}}
}

// ghPRResponse is what gh api graphql prints for PRQuery.
type ghPRResponse struct {
	Data *struct {
		Repository *struct {
			PullRequest *ghPRNode `json:"pullRequest"`
		} `json:"repository"`
	} `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

type GHActor struct {
	Typename string `json:"__typename"`
	Login    string `json:"login"`
}

type ghPRNode struct {
	URL              string   `json:"url"`
	Number           int      `json:"number"`
	Title            string   `json:"title"`
	State            string   `json:"state"`
	IsDraft          bool     `json:"isDraft"`
	MergedAt         string   `json:"mergedAt"`
	UpdatedAt        string   `json:"updatedAt"`
	Additions        int      `json:"additions"`
	Deletions        int      `json:"deletions"`
	ReviewDecision   string   `json:"reviewDecision"`
	Mergeable        string   `json:"mergeable"`
	MergeStateStatus string   `json:"mergeStateStatus"`
	ViewerDidAuthor  bool     `json:"viewerDidAuthor"`
	Author           *GHActor `json:"author"`
	LatestReviews    struct {
		Nodes []struct {
			State       string   `json:"state"`
			SubmittedAt string   `json:"submittedAt"`
			Author      *GHActor `json:"author"`
		} `json:"nodes"`
	} `json:"latestReviews"`
	ReviewRequests struct {
		Nodes []struct {
			RequestedReviewer *struct {
				Login        string `json:"login"`
				Slug         string `json:"slug"`
				Organization *struct {
					Login string `json:"login"`
				} `json:"organization"`
			} `json:"requestedReviewer"`
		} `json:"nodes"`
	} `json:"reviewRequests"`
	Comments struct {
		TotalCount int `json:"totalCount"`
		Nodes      []struct {
			Author *GHActor `json:"author"`
		} `json:"nodes"`
	} `json:"comments"`
	ReviewThreads struct {
		TotalCount int `json:"totalCount"`
		Nodes      []struct {
			IsResolved bool `json:"isResolved"`
			Comments   struct {
				Nodes []struct {
					Author *GHActor `json:"author"`
				} `json:"nodes"`
			} `json:"comments"`
		} `json:"nodes"`
	} `json:"reviewThreads"`
	Commits struct {
		Nodes []struct {
			Commit struct {
				StatusCheckRollup *struct {
					State    string `json:"state"`
					Contexts struct {
						Nodes []ghCheckContext `json:"nodes"`
					} `json:"contexts"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
}

// ghCheckContext is a check of a commit: a check run (name, conclusion, its pages) or a commit
// status (context, state, target).
type ghCheckContext struct {
	Typename   string `json:"__typename"`
	Name       string `json:"name"`
	Conclusion string `json:"conclusion"`
	DetailsURL string `json:"detailsUrl"`
	URL        string `json:"url"`
	Context    string `json:"context"`
	State      string `json:"state"`
	TargetURL  string `json:"targetUrl"`
}

// parsePRResponse finds the PR in gh's output, or the error GitHub gave instead. gh prints the
// response also when it exits 1 for errors, which can come with the PR (a field the token may not
// read); the PR then counts. Output with neither data nor errors, the body of an HTTP error
// ({message}) gh prints when GitHub refused the query (a bad token, a secondary rate limit), is no
// answer: gh's stderr says why.
func parsePRResponse(out []byte) (*ghPRNode, error) {
	var res ghPRResponse
	if err := json.Unmarshal(bytes.TrimSpace(out), &res); err != nil {
		return nil, ErrNoGHAnswer
	}
	switch {
	case res.Data != nil && res.Data.Repository != nil && res.Data.Repository.PullRequest != nil:
		return res.Data.Repository.PullRequest, nil
	case len(res.Errors) > 0 && res.Errors[0].Message != "":
		return nil, errors.New(res.Errors[0].Message)
	case res.Data == nil:
		return nil, ErrNoGHAnswer
	}
	return nil, errors.New("GitHub has no such pull request")
}

// prStatusOf fills a row in from the PR GitHub described.
func prStatusOf(n *ghPRNode, pr PRStatus) PRStatus {
	pr.Title, pr.State, pr.Draft, pr.MergedAt, pr.UpdatedAt = n.Title, n.State, n.IsDraft, n.MergedAt, n.UpdatedAt
	pr.ReviewDecision, pr.Additions, pr.Deletions = n.ReviewDecision, n.Additions, n.Deletions
	pr.Mergeable, pr.MergeState, pr.ViewerDidAuthor = n.Mergeable, n.MergeStateStatus, n.ViewerDidAuthor
	if n.Author != nil {
		pr.Author = n.Author.Login
	}
	for _, r := range n.LatestReviews.Nodes {
		who := ActorOf(r.Author)
		switch r.State {
		case "APPROVED":
			pr.ApprovedBy = appendNew(pr.ApprovedBy, who.Login)
		case "CHANGES_REQUESTED":
			pr.ChangesRequestedBy = appendNew(pr.ChangesRequestedBy, who.Login)
		}
		pr.Reviewers = append(pr.Reviewers, prReviewer{Login: who.Login, Bot: who.Bot, State: r.State, At: r.SubmittedAt})
	}
	for _, r := range n.ReviewRequests.Nodes {
		switch rr := r.RequestedReviewer; {
		case rr == nil:
		case rr.Login != "":
			pr.ReviewRequested = appendNew(pr.ReviewRequested, rr.Login)
		case rr.Slug != "" && rr.Organization != nil:
			pr.ReviewRequested = appendNew(pr.ReviewRequested, "@"+rr.Organization.Login+"/"+rr.Slug)
		case rr.Slug != "":
			pr.ReviewRequested = appendNew(pr.ReviewRequested, "@"+rr.Slug)
		}
	}
	pr.Comments.Count = n.Comments.TotalCount
	for _, c := range n.Comments.Nodes {
		pr.Comments.Authors = appendPerson(pr.Comments.Authors, ActorOf(c.Author))
	}
	pr.Threads.Total = n.ReviewThreads.TotalCount
	for _, t := range n.ReviewThreads.Nodes {
		if t.IsResolved {
			continue
		}
		pr.Threads.Unresolved++
		if len(t.Comments.Nodes) > 0 {
			pr.Threads.Authors = appendPerson(pr.Threads.Authors, ActorOf(t.Comments.Nodes[0].Author))
		}
	}
	pr.Checks = "none"
	if cs := n.Commits.Nodes; len(cs) > 0 && cs[len(cs)-1].Commit.StatusCheckRollup != nil {
		rollup := cs[len(cs)-1].Commit.StatusCheckRollup
		pr.Checks, pr.Failing = ChecksOf(rollup.State), failingChecks(rollup.Contexts.Nodes)
	}
	return pr
}

// failingChecks are the checks that failed, in GitHub's order, each with its run's page: a check
// run's details, else its own page, a commit status's target.
func failingChecks(contexts []ghCheckContext) []prCheck {
	out := []prCheck{}
	for _, c := range contexts {
		switch {
		case c.Typename == "CheckRun" && slices.Contains(failedConclusions, c.Conclusion):
			out = append(out, prCheck{Name: c.Name, URL: cmp.Or(writes.SafeURL(c.DetailsURL), writes.SafeURL(c.URL))})
		case c.Typename == "StatusContext" && slices.Contains(failedStatuses, c.State):
			out = append(out, prCheck{Name: c.Context, URL: writes.SafeURL(c.TargetURL)})
		}
	}
	return out
}

// ChecksOf words a commit's check rollup as the ledger does: green, red, running or none.
func ChecksOf(state string) string {
	switch state {
	case "SUCCESS":
		return "green"
	case "FAILURE", "ERROR":
		return "red"
	case "PENDING", "EXPECTED":
		return "running"
	}
	return "none"
}

// ActorOf is who wrote something; a deleted account is GitHub's ghost.
func ActorOf(a *GHActor) prPerson {
	if a == nil || a.Login == "" {
		return prPerson{Login: "ghost"}
	}
	return prPerson{Login: a.Login, Bot: a.Typename == "Bot" || strings.HasSuffix(a.Login, "[bot]")}
}

func appendNew(list []string, s string) []string {
	if slices.Contains(list, s) {
		return list
	}
	return append(list, s)
}

func appendPerson(list []prPerson, p prPerson) []prPerson {
	if slices.ContainsFunc(list, func(x prPerson) bool { return x.Login == p.Login }) {
		return list
	}
	return append(list, p)
}

// GHFailure words why gh could not fetch a PR: GitHub's own error, else what gh said, with the
// common causes, gh not logged in (or its token refused) or not installed, spelled out.
func GHFailure(host string, gqlErr error, stderr []byte, err error) string {
	msg := strings.TrimSpace(string(stderr))
	switch {
	case strings.Contains(msg, "gh auth login") || strings.Contains(msg, "HTTP 401"):
		return "gh is not logged in to " + host + ", or its token expired: run gh auth login"
	case strings.Contains(msg, "command not found") || strings.Contains(msg, "not found: gh"):
		return "gh is not installed"
	case err == nil || !errors.Is(gqlErr, ErrNoGHAnswer):
		return textx.TextSnippet(gqlErr.Error())
	}
	return textx.TextSnippet(cmp.Or(textx.HeadLine(msg), err.Error()))
}

// recordsPR reports whether the ledger records pull request prURL for ticket t, in any repo.
func recordsPR(t ledgerpkg.LedgerTicket, prURL string) bool {
	for _, r := range t.Repos {
		if r.PR != "" && strings.EqualFold(r.PR, prURL) {
			return true
		}
	}
	return false
}

// ReviewTarget is a review space's PR as the GitHub writes name one: on github.com, of OWNER/NAME.
func ReviewTarget(pr config.AskspaceReviewPR) (GHTarget, error) {
	if !keyspkg.ValidPRURL(pr.URL) {
		return GHTarget{}, fmt.Errorf("%.200q is not a pull request's address", pr.URL)
	}
	host, owner, repo, number := keyspkg.PRParts(pr.URL)
	if host != InboxHost {
		return GHTarget{}, fmt.Errorf("%s is not on %s: Workbench posts reviews there alone", pr.URL, InboxHost)
	}
	t := GHTarget{Repo: owner + "/" + repo, Number: int64(number)}
	if _, err := keyspkg.GHRepo(t.Repo); err != nil {
		return GHTarget{}, err
	}
	return t, nil
}

// ShortSHA is a commit's id as people read it, its first 7 characters.
func ShortSHA(sha string) string { return sha[:min(len(sha), 7)] }

// draftsOf is the open PRs of ticket t, other than marked, that are drafts as GET /api/prs reads them,
// kept, else read now, and those it cannot read, which may be, named OWNER/REPO#N in order.
func (p *PROps) draftsOf(ctx context.Context, t ledgerpkg.LedgerTicket, marked string) []string {
	var drafts []string
	for _, r := range t.Repos {
		if r.PR == "" || strings.EqualFold(r.PR, marked) || r.State != "" && r.State != "OPEN" {
			continue
		}
		if row := p.Get(ctx, r.PR, false); row.Error != "" || row.State == "OPEN" && row.Draft {
			drafts = append(drafts, fmt.Sprintf("%s#%d", PRRowOf(r.PR).Repo, PRRowOf(r.PR).Number))
		}
	}
	slices.Sort(drafts)
	return drafts
}

// GHRead runs a read-only gh command in a PR slot, through the PR routes' runner and timeout, and
// answers what it printed, or why it failed in gh's words.
func (p *PROps) GHRead(args ...string) ([]byte, error) {
	p.Slots <- struct{}{}
	defer func() { <-p.Slots }()
	ctx, cancel := context.WithTimeout(context.Background(), p.Timeout)
	defer cancel()
	stdout, stderr, err := p.Run(ctx, append([]string{"gh"}, args...))
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Errorf("gh timed out after %s", p.Timeout)
	case err != nil:
		return nil, errors.New(GHFailure(InboxHost, ErrNoGHAnswer, stderr, err))
	}
	return stdout, nil
}

// PRHead reads a PR's head commit and state from GitHub: open, closed or merged.
func (p *PROps) PRHead(pr GHTarget) (head, state string, err error) {
	out, err := p.GHRead("api", "repos/"+pr.Repo+"/pulls/"+strconv.FormatInt(pr.Number, 10))
	if err != nil {
		return "", "", err
	}
	var a struct {
		State  string `json:"state"`
		Merged bool   `json:"merged"`
		Head   struct {
			SHA string `json:"sha"`
		} `json:"head"`
	}
	if err := json.Unmarshal(out, &a); err != nil || a.Head.SHA == "" {
		return "", "", errors.New("GitHub's answer names no head")
	}
	state = strings.ToLower(a.State)
	if a.Merged {
		state = "merged"
	}
	return a.Head.SHA, state, nil
}

// ReadyTicket follows a pull request marked ready for review on the board and in Jira. The ticket of
// the ledger that records it, once none of its other open PRs is a draft, as GET /api/prs reads them,
// moves from pr-open to in-review (the ticket tool's set KEY status in-review, as the refresh would),
// which forgets its notes; then a Jira ticket in review has its issue walked forward to the workflow's
// review status (ToReviewStatus), unless the user chose to leave it as it is, noting that Jira reached
// it, or, when it failed, a try for the refresh to make again; a workflow of no review status, or
// Jira off, leaves the issue as it is. One with another draft, or a PR that cannot be read, moves
// nothing yet: the refresh moves it once GitHub has them ready. It holds the CLI lock as a move does,
// going by the ledger entry read again under it, within o.timeout. nil for a pull request no ticket
// records, and without a ticket tool, which moves the tickets.
func (p *PROps) ReadyTicket(ctx context.Context, prURL string) *ReadyMove {
	o := p.o
	if o.S.Cfg.EffectiveTicketCLI() == "" {
		return nil
	}
	tickets := p.ledgerTickets()
	i := slices.IndexFunc(tickets, func(t ledgerpkg.LedgerTicket) bool { return recordsPR(t, prURL) })
	if i < 0 {
		return nil
	}
	m := &ReadyMove{Key: tickets[i].Key, Status: tickets[i].Status}
	defer func() { m.Text = m.words() }()
	if m.Drafts = p.draftsOf(ctx, tickets[i], prURL); len(m.Drafts) > 0 {
		return m
	}
	ctx, cancel := context.WithTimeout(ctx, o.Timeout)
	defer cancel()
	if o.LockCLI(ctx) != nil {
		m.Error = "gave up waiting for another ticket command; the next refresh moves it"
		return m
	}
	defer o.UnlockCLI()
	t, _, err := o.LedgerEntry(m.Key)
	if err != nil {
		m.Error = err.Error()
		return m
	}
	m.Status = t.Status
	if t.Status == keyspkg.StatusPROpen {
		if st := o.RunCLI(ctx, "set", t.Key, "status", keyspkg.StatusInReview); !st.OK() {
			m.Error = "could not move it to " + keyspkg.StatusInReview + ": " + textx.HeadLine(st.Output)
			return m
		}
		m.Status = keyspkg.StatusInReview
		o.SetNote(t.Key, "")
		p.Merges.Forget(t.Key)
		p.Reviews.Forget(t.Key)
	}
	review := o.S.Cfg.EffectiveJiraWorkflow().Review
	if m.Status != keyspkg.StatusInReview || !keyspkg.JiraKeyRe.MatchString(t.Key) || !p.Jira.Enabled() || review == "" {
		return m
	}
	if m.Leave = p.Reviews.Note(t.Key).Leave; m.Leave {
		return m
	}
	step := p.Jira.ToReviewStatus(ctx, t.Key)
	p.Jira.Changed(t.Key)
	m.Jira, m.goal = &step, review
	if step.OK() {
		p.Reviews.Reached(t.Key)
	} else {
		p.Reviews.Failed(t.Key, step.Output)
	}
	return m
}

// GithubPosted is how a PR's review went.
type GithubPosted struct {
	URL       string `json:"url"`
	OK        bool   `json:"ok"`
	ReviewURL string `json:"review_url,omitempty"`
	Event     string `json:"event"`
	Posted    int    `json:"posted"` // drafts posted inline
	Folded    int    `json:"folded"` // drafts folded into the body
	Error     string `json:"error,omitempty"`
}

// GithubReviewAsk is the review a post asks for a PR: its event and body.
type GithubReviewAsk struct {
	URL   string `json:"url"`
	Event string `json:"event"`
	Body  string `json:"body"`
}

// MergeNotes keeps the merge notes by ticket key, in memory and, on a server configured from a file,
// in path: replaced whole through a temporary file, so that a reader never sees half of it, and read
// again whenever it changed since it was read or written last. A file that cannot be read or does not
// parse leaves the notes as they were, the last good ones, and a change the file does not take stays
// in memory.
type MergeNotes struct {
	Path string           `json:"-"` // "" keeps the notes in memory alone
	Now  func() time.Time `json:"-"`

	mu    sync.Mutex
	notes map[string]config.MergeNote
	size  int64     // the file's, as read or written last
	mtime time.Time // likewise
}

// All is the notes as of now, a copy.
func (m *MergeNotes) All() map[string]config.MergeNote {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.read()
}

// Note is a ticket's note; the zero one when it has none.
func (m *MergeNotes) Note(key string) config.MergeNote { return m.All()[key] }

// Leave notes that the user moved a ticket to a lane Jira follows leaving its issue as it is in Jira.
func (m *MergeNotes) Leave(key string) {
	m.change(func(notes map[string]config.MergeNote) {
		notes[key] = config.MergeNote{Leave: true, At: timex.RFC3339(m.Now())}
	})
}

// Reached notes that Jira has the issues of tickets, by keys, at their lane's status or past it.
func (m *MergeNotes) Reached(keys ...string) {
	m.change(func(notes map[string]config.MergeNote) {
		for _, key := range keys {
			notes[key] = config.MergeNote{Reached: true, At: timex.RFC3339(m.Now())}
		}
	})
}

// Failed counts a refresh's try at a ticket's issue that failed, and why it did.
func (m *MergeNotes) Failed(key, why string) {
	m.change(func(notes map[string]config.MergeNote) {
		notes[key] = config.MergeNote{Tries: notes[key].Tries + 1, Error: why, At: timex.RFC3339(m.Now())}
	})
}

// Forget forgets the notes of keys.
func (m *MergeNotes) Forget(keys ...string) {
	m.change(func(notes map[string]config.MergeNote) {
		for _, key := range keys {
			delete(notes, key)
		}
	})
}

// LeftMerged forgets the note of a ticket that left merged at at, unless the note was written since:
// it was of a merge that is over.
func (m *MergeNotes) LeftMerged(key string, at time.Time) {
	m.change(func(notes map[string]config.MergeNote) {
		if n, ok := notes[key]; ok && timex.ParseRFC3339(n.At).Before(at) {
			delete(notes, key)
		}
	})
}

// change applies f to a copy of the notes and keeps the copy when f changed it, logging a file that
// does not take it.
func (m *MergeNotes) change(f func(notes map[string]config.MergeNote)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	notes := m.read()
	was := maps.Clone(notes)
	f(notes)
	if maps.Equal(notes, was) {
		return
	}
	m.notes = notes
	if err := m.save(); err != nil {
		slog.Warn("cannot save the merge notes", "path", m.Path, "error", err)
	}
}

// read is the notes as of now, a copy for the caller, who holds mu.
func (m *MergeNotes) read() map[string]config.MergeNote {
	if m.Path != "" {
		m.reload()
	}
	if m.notes == nil {
		return map[string]config.MergeNote{}
	}
	return maps.Clone(m.notes)
}

// reload reads the file again when it changed since it was read or written last, keeping the notes
// as they were when it cannot be read or does not parse.
func (m *MergeNotes) reload() {
	fi, err := os.Stat(m.Path)
	if err != nil || fi.Size() == m.size && fi.ModTime().Equal(m.mtime) {
		return
	}
	m.size, m.mtime = fi.Size(), fi.ModTime()
	data, err := os.ReadFile(m.Path)
	if err == nil {
		var notes map[string]config.MergeNote
		if notes, err = httpx.DecodeLoose[map[string]config.MergeNote](data); err == nil {
			m.notes = notes
			return
		}
	}
	slog.Warn("keeping the merge notes read last", "path", m.Path, "error", err)
}

// save writes the notes to the file, the caller holding mu.
func (m *MergeNotes) save() error {
	if m.Path == "" {
		return nil
	}
	data, err := json.MarshalIndent(m.notes, "", "  ")
	if err != nil {
		return err
	}
	if err := fsx.WriteFileAtomic(m.Path, append(data, '\n')); err != nil {
		return err
	}
	if fi, err := os.Stat(m.Path); err == nil {
		m.size, m.mtime = fi.Size(), fi.ModTime()
	}
	return nil
}

// GitHub's events of a review, by the words the review routes take for them (ghReviewFlags).
var GHReviewEvents = map[string]string{"comment": "COMMENT", "approve": "APPROVE", "request_changes": "REQUEST_CHANGES"}
