//go:build darwin || linux

package main

// prs.go: GET /api/prs, the state of pull requests on GitHub for the ticket drawer, the session
// panel and a workspace's PRs tool: title, state, reviews and each reviewer's latest, comments,
// review threads, checks and the failing ones, whether it merges, and size. Each PR takes one `gh
// api graphql` query, run through the login shell as the ticket routes run gh. What a query found
// is kept for prTTL, a failure for prErrTTL; requests for a PR being fetched wait for that query,
// and at most prWorkers queries run at once. The PRs' review feedback (prfeedback.go) is read and
// kept alike. While GitHub is off (githubOn: the start found no gh on the login PATH), nothing runs
// gh, and the routes that read GitHub answer 503 (errGitHubOff).

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	prTTL     = 2 * time.Minute  // a PR's state is fetched again after this
	prErrTTL  = 15 * time.Second // and after a failure, this
	prTimeout = 30 * time.Second // one gh query
	prWorkers = 4                // gh queries at once
	maxPRs    = 20               // PRs a request names
	prNodes   = "30"             // reviews and review requests read per PR
	prChecks  = "100"            // checks of its head commit read per PR
)

var errNoGHAnswer = errors.New("gh printed no answer")

// prQuery reads what a PR row shows. The first 100 comments and review threads give the authors and
// the unresolved count; totalCount counts them all.
const prQuery = `query($owner: String!, $repo: String!, $number: Int!) {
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

// prStatus is a row of GET /api/prs.
type prStatus struct {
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

// prOps fetches PRs for a server's ticket routes and keeps what it fetched.
type prOps struct {
	o       *ticketOps
	run     func(ctx context.Context, argv []string) (stdout, stderr []byte, err error) // runs gh
	now     func() time.Time
	ttl     time.Duration
	errTTL  time.Duration
	timeout time.Duration
	slots   chan struct{} // held while gh runs

	statuses *prCache[prStatus]   // GET /api/prs's rows
	feedback *prCache[prFeedback] // the PRs' review feedback
	found    *prCache[prFound]    // the searches for tickets' PRs (prfind.go), by findKey

	mu        sync.Mutex
	rate      inboxRate          // GitHub's budget, as the last feedback query reported it
	lastFound map[string]prFound // what the last search that worked found, by findKey
	readying  map[string]bool    // the PRs the PRs tab's Ready for review is marking, by address in lower case

	ledgerMu sync.Mutex
	ledger   ledger
}

func newPROps(o *ticketOps) *prOps {
	p := &prOps{o: o, now: time.Now, ttl: prTTL, errTTL: prErrTTL, timeout: prTimeout, slots: make(chan struct{}, prWorkers), readying: map[string]bool{}, lastFound: map[string]prFound{}}
	p.run = p.runGH
	p.statuses = newPRCache(p, p.query, func(pr prStatus) bool { return pr.Error != "" }, func(url string, err error) prStatus {
		pr := prRowOf(url)
		pr.Error, pr.FetchedAt = "gave up waiting for gh: "+err.Error(), rfc3339(p.now())
		return pr
	})
	p.feedback = newPRCache(p, p.queryFeedback, func(f prFeedback) bool { return f.Error != "" }, func(url string, err error) prFeedback {
		f := feedbackRowOf(url)
		f.Error, f.FetchedAt = "gave up waiting for gh: "+err.Error(), rfc3339(p.now())
		return f
	})
	p.found = newPRCache(p, p.queryFound, func(f prFound) bool { return f.Error != "" }, func(_ string, err error) prFound {
		return prFound{Error: "gave up waiting for gh: " + err.Error()}
	})
	return p
}

func (p *prOps) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/prs", p.o.handle(p.gh(p.handlePRs)))
	mux.HandleFunc("GET /api/prs/workspace", p.o.handle(p.handleWorkspace))
	mux.HandleFunc("GET /api/prs/feedback", p.o.handle(p.gh(p.handleFeedback)))
	mux.HandleFunc("POST /api/prs/ready", p.o.handle(p.handleReady))
	p.writeRoutes(mux)
}

// gh answers a route that reads GitHub 503 while GitHub is off.
func (p *prOps) gh(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !p.o.s.cfg.githubOn() {
			httpErr(w, http.StatusServiceUnavailable, errGitHubOff)
			return
		}
		h(w, r)
	}
}

// handlePRs is GET /api/prs?url=…&url=…&fresh=1: the rows of up to maxPRs pull requests, each named
// by its web address, in the order asked. fresh fetches them again whatever was kept. A PR that
// could not be fetched is a row with its error.
func (p *prOps) handlePRs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if len(q["url"]) == 0 || len(q["url"]) > maxPRs {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("name 1 to %d pull requests: url=https://github.com/OWNER/REPO/pull/N", maxPRs))
		return
	}
	var urls []string
	for _, u := range q["url"] {
		if !validPRURL(u) {
			httpErr(w, http.StatusBadRequest, fmt.Errorf("not a pull request link: %q", u))
			return
		}
		if !slices.Contains(urls, u) {
			urls = append(urls, u)
		}
	}
	fresh, err := boolValue(q, "fresh")
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	out := make([]prStatus, len(urls))
	var wg sync.WaitGroup
	for i, u := range urls {
		wg.Go(func() { out[i] = p.get(r.Context(), u, fresh) })
	}
	wg.Wait()
	writeJSON(w, out)
}

// get returns a PR's row: the one kept unless fresh or too old, else the one a query, running or
// started now, finds.
func (p *prOps) get(ctx context.Context, url string, fresh bool) prStatus {
	return p.statuses.get(ctx, url, fresh)
}

// prCache keeps what the queries of pull requests found, by address: a result for the PR routes'
// ttl, a failure for their errTTL. A request for a PR being fetched waits for that query, which
// outlives the request that started it.
type prCache[T any] struct {
	p      *prOps
	query  func(url string) T            // asks GitHub, in a PR slot
	failed func(T) bool                  // a failure, kept errTTL
	gaveUp func(url string, err error) T // the answer of a request that left before its query ended

	mu      sync.Mutex
	kept    map[string]prKept[T]
	fetches map[string]*prFetch[T] // the queries running, by URL
}

type prKept[T any] struct {
	at time.Time
	v  T
}

// prFetch is a query that requests for its PR wait for: done closes once v is set.
type prFetch[T any] struct {
	done chan struct{}
	v    T
}

func newPRCache[T any](p *prOps, query func(string) T, failed func(T) bool, gaveUp func(string, error) T) *prCache[T] {
	return &prCache[T]{p: p, query: query, failed: failed, gaveUp: gaveUp, kept: map[string]prKept[T]{}, fetches: map[string]*prFetch[T]{}}
}

// get returns what is kept of a PR unless fresh or too old, else what a query, running or started
// now, finds.
func (c *prCache[T]) get(ctx context.Context, url string, fresh bool) T {
	c.mu.Lock()
	if k, ok := c.kept[url]; ok && !fresh && c.current(k, c.p.now()) {
		c.mu.Unlock()
		return k.v
	}
	f, ok := c.fetches[url]
	if !ok {
		f = &prFetch[T]{done: make(chan struct{})}
		c.fetches[url] = f
		go c.fetch(url, f)
	}
	c.mu.Unlock()
	select {
	case <-f.done:
		return f.v
	case <-ctx.Done():
		return c.gaveUp(url, ctx.Err())
	}
}

// current reports whether what is kept is still good at now: ttl for a result, errTTL for a
// failure.
func (c *prCache[T]) current(k prKept[T], now time.Time) bool {
	ttl := c.p.ttl
	if c.failed(k.v) {
		ttl = c.p.errTTL
	}
	return now.Sub(k.at) < ttl && !now.Before(k.at)
}

// fetch runs a PR's query, keeps what it found unless the PR was forgotten meanwhile (forget), forgets
// what is past its time and hands the result to the requests waiting for it.
func (c *prCache[T]) fetch(url string, f *prFetch[T]) {
	v := c.query(url)
	c.mu.Lock()
	now := c.p.now()
	for u, k := range c.kept {
		if !c.current(k, now) {
			delete(c.kept, u)
		}
	}
	if c.fetches[url] == f {
		c.kept[url] = prKept[T]{at: now, v: v}
		delete(c.fetches, url)
	}
	f.v = v
	c.mu.Unlock()
	close(f.done)
}

// forget drops what is kept of a PR, its address in any case, after Workbench changed it on GitHub:
// the next request asks GitHub again, and a query begun before the change still hands its answer to
// the requests waiting for it, but keeps nothing.
func (c *prCache[T]) forget(url string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	maps.DeleteFunc(c.kept, func(u string, _ prKept[T]) bool { return strings.EqualFold(u, url) })
	maps.DeleteFunc(c.fetches, func(u string, _ *prFetch[T]) bool { return strings.EqualFold(u, url) })
}

// query asks GitHub for a PR with one gh api graphql call, once a slot is free.
func (p *prOps) query(url string) prStatus {
	pr := prRowOf(url)
	host, owner, repo, number := prParts(url)
	p.slots <- struct{}{}
	defer func() { <-p.slots }()
	ctx, cancel := context.WithTimeout(context.Background(), p.timeout)
	defer cancel()
	stdout, stderr, err := p.run(ctx, ghGraphQLArgs(host, owner, repo, number))
	node, gqlErr := parsePRResponse(stdout)
	switch {
	case ctx.Err() != nil:
		pr.Error = fmt.Sprintf("gh timed out after %s", p.timeout)
	case node != nil:
		pr = prStatusOf(node, pr)
	default:
		pr.Error = ghFailure(host, gqlErr, stderr, err)
	}
	pr.FetchedAt = rfc3339(p.now())
	return pr
}

// runGH runs gh, argv, through the ticket routes' login shell; while GitHub is off it runs nothing.
func (p *prOps) runGH(ctx context.Context, argv []string) ([]byte, []byte, error) {
	if !p.o.s.cfg.githubOn() {
		return nil, nil, errGitHubOff
	}
	var stdout, stderr bytes.Buffer
	cmd := p.o.command(ctx, argv...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

// ghGraphQLArgs is the gh call querying a PR; the values go as typed fields, never into the query.
func ghGraphQLArgs(host, owner, repo string, number int) []string {
	return ghQueryArgs(prQuery, host, owner, repo, number)
}

// ghQueryArgs is the gh call of a query about a PR, --hostname naming a host other than github.com.
func ghQueryArgs(query, host, owner, repo string, number int) []string {
	args := []string{"gh", "api", "graphql"}
	if host != "github.com" {
		args = append(args, "--hostname", host)
	}
	return append(args, "-f", "query="+query, "-f", "owner="+owner, "-f", "repo="+repo, "-F", "number="+strconv.Itoa(number))
}

// prParts takes a PR address validPRURL accepted apart.
func prParts(raw string) (host, owner, repo string, number int) {
	u, _ := url.Parse(raw)
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	number, _ = strconv.Atoi(parts[3])
	return strings.ToLower(u.Hostname()), parts[0], parts[1], number
}

// prRowOf is a row naming the PR only, which a fetch fills in.
func prRowOf(url string) prStatus {
	_, owner, repo, number := prParts(url)
	return prStatus{URL: url, Repo: owner + "/" + repo, Number: number, ApprovedBy: []string{}, ChangesRequestedBy: []string{},
		ReviewRequested: []string{}, Reviewers: []prReviewer{}, Comments: prComments{Authors: []prPerson{}}, Threads: prThreads{Authors: []prPerson{}},
		Failing: []prCheck{}}
}

// ghPRResponse is what gh api graphql prints for prQuery.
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

type ghActor struct {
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
	Author           *ghActor `json:"author"`
	LatestReviews    struct {
		Nodes []struct {
			State       string   `json:"state"`
			SubmittedAt string   `json:"submittedAt"`
			Author      *ghActor `json:"author"`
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
			Author *ghActor `json:"author"`
		} `json:"nodes"`
	} `json:"comments"`
	ReviewThreads struct {
		TotalCount int `json:"totalCount"`
		Nodes      []struct {
			IsResolved bool `json:"isResolved"`
			Comments   struct {
				Nodes []struct {
					Author *ghActor `json:"author"`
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
		return nil, errNoGHAnswer
	}
	switch {
	case res.Data != nil && res.Data.Repository != nil && res.Data.Repository.PullRequest != nil:
		return res.Data.Repository.PullRequest, nil
	case len(res.Errors) > 0 && res.Errors[0].Message != "":
		return nil, errors.New(res.Errors[0].Message)
	case res.Data == nil:
		return nil, errNoGHAnswer
	}
	return nil, errors.New("GitHub has no such pull request")
}

// prStatusOf fills a row in from the PR GitHub described.
func prStatusOf(n *ghPRNode, pr prStatus) prStatus {
	pr.Title, pr.State, pr.Draft, pr.MergedAt, pr.UpdatedAt = n.Title, n.State, n.IsDraft, n.MergedAt, n.UpdatedAt
	pr.ReviewDecision, pr.Additions, pr.Deletions = n.ReviewDecision, n.Additions, n.Deletions
	pr.Mergeable, pr.MergeState, pr.ViewerDidAuthor = n.Mergeable, n.MergeStateStatus, n.ViewerDidAuthor
	if n.Author != nil {
		pr.Author = n.Author.Login
	}
	for _, r := range n.LatestReviews.Nodes {
		who := actorOf(r.Author)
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
		pr.Comments.Authors = appendPerson(pr.Comments.Authors, actorOf(c.Author))
	}
	pr.Threads.Total = n.ReviewThreads.TotalCount
	for _, t := range n.ReviewThreads.Nodes {
		if t.IsResolved {
			continue
		}
		pr.Threads.Unresolved++
		if len(t.Comments.Nodes) > 0 {
			pr.Threads.Authors = appendPerson(pr.Threads.Authors, actorOf(t.Comments.Nodes[0].Author))
		}
	}
	pr.Checks = "none"
	if cs := n.Commits.Nodes; len(cs) > 0 && cs[len(cs)-1].Commit.StatusCheckRollup != nil {
		rollup := cs[len(cs)-1].Commit.StatusCheckRollup
		pr.Checks, pr.Failing = checksOf(rollup.State), failingChecks(rollup.Contexts.Nodes)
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
			out = append(out, prCheck{Name: c.Name, URL: cmp.Or(safeURL(c.DetailsURL), safeURL(c.URL))})
		case c.Typename == "StatusContext" && slices.Contains(failedStatuses, c.State):
			out = append(out, prCheck{Name: c.Context, URL: safeURL(c.TargetURL)})
		}
	}
	return out
}

// checksOf words a commit's check rollup as the ledger does: green, red, running or none.
func checksOf(state string) string {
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

// actorOf is who wrote something; a deleted account is GitHub's ghost.
func actorOf(a *ghActor) prPerson {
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

// ghFailure words why gh could not fetch a PR: GitHub's own error, else what gh said, with the
// common causes, gh not logged in (or its token refused) or not installed, spelled out.
func ghFailure(host string, gqlErr error, stderr []byte, err error) string {
	msg := strings.TrimSpace(string(stderr))
	switch {
	case strings.Contains(msg, "gh auth login") || strings.Contains(msg, "HTTP 401"):
		return "gh is not logged in to " + host + ", or its token expired: run gh auth login"
	case strings.Contains(msg, "command not found") || strings.Contains(msg, "not found: gh"):
		return "gh is not installed"
	case err == nil || !errors.Is(gqlErr, errNoGHAnswer):
		return textSnippet(gqlErr.Error())
	}
	return textSnippet(cmp.Or(headLine(msg), err.Error()))
}
