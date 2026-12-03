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
	"io"
	"log/slog"
	"maps"
	"net/http"
	"os"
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
	o       *ticketTool
	jira    *jiraOps    // where readyTicket walks a ticket's issue forward, and the titles of tickets
	merges  *mergeNotes // the ticket routes' notes, which readyTicket forgets as it moves a ticket
	reviews *mergeNotes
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

// prOpsOf is the server's PR state, nil without the ticket routes.
func prOpsOf(s *server) *prOps {
	if o, ok := ticketsBySrv.Load(s); ok {
		return o.(interface{ prState() *prOps }).prState()
	}
	return nil
}

func newPROps(o *ticketTool) *prOps {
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

// recordsPR reports whether the ledger records pull request prURL for ticket t, in any repo.
func recordsPR(t ledgerTicket, prURL string) bool {
	for _, r := range t.Repos {
		if r.PR != "" && strings.EqualFold(r.PR, prURL) {
			return true
		}
	}
	return false
}

// reviewTarget is a review space's PR as the GitHub writes name one: on github.com, of OWNER/NAME.
func reviewTarget(pr askspaceReviewPR) (ghTarget, error) {
	if !validPRURL(pr.URL) {
		return ghTarget{}, fmt.Errorf("%.200q is not a pull request's address", pr.URL)
	}
	host, owner, repo, number := prParts(pr.URL)
	if host != inboxHost {
		return ghTarget{}, fmt.Errorf("%s is not on %s: Workbench posts reviews there alone", pr.URL, inboxHost)
	}
	t := ghTarget{repo: owner + "/" + repo, number: int64(number)}
	if _, err := ghRepo(t.repo); err != nil {
		return ghTarget{}, err
	}
	return t, nil
}

// shortSHA is a commit's id as people read it, its first 7 characters.
func shortSHA(sha string) string { return sha[:min(len(sha), 7)] }

// draftsOf is the open PRs of ticket t, other than marked, that are drafts as GET /api/prs reads them,
// kept, else read now, and those it cannot read, which may be, named OWNER/REPO#N in order.
func (p *prOps) draftsOf(ctx context.Context, t ledgerTicket, marked string) []string {
	var drafts []string
	for _, r := range t.Repos {
		if r.PR == "" || strings.EqualFold(r.PR, marked) || r.State != "" && r.State != "OPEN" {
			continue
		}
		if row := p.get(ctx, r.PR, false); row.Error != "" || row.State == "OPEN" && row.Draft {
			drafts = append(drafts, fmt.Sprintf("%s#%d", prRowOf(r.PR).Repo, prRowOf(r.PR).Number))
		}
	}
	slices.Sort(drafts)
	return drafts
}

// ghRead runs a read-only gh command in a PR slot, through the PR routes' runner and timeout, and
// answers what it printed, or why it failed in gh's words.
func (p *prOps) ghRead(args ...string) ([]byte, error) {
	p.slots <- struct{}{}
	defer func() { <-p.slots }()
	ctx, cancel := context.WithTimeout(context.Background(), p.timeout)
	defer cancel()
	stdout, stderr, err := p.run(ctx, append([]string{"gh"}, args...))
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Errorf("gh timed out after %s", p.timeout)
	case err != nil:
		return nil, errors.New(ghFailure(inboxHost, errNoGHAnswer, stderr, err))
	}
	return stdout, nil
}

// planReview reads what GitHub has of a PR of a review space and plans its review with drafts: its
// row (whose it is), its head and state (REST pulls/{n}), and, for drafts to place, its files'
// patches (pulls/{n}/files), each draft inline on a hunk of its side (placeLine) or folded.
func planReview(ctx context.Context, p *prOps, pr askspaceReviewPR, drafts []spaceDraft) githubPRPlan {
	slices.SortFunc(drafts, func(a, b spaceDraft) int { return byPlace(a.c, b.c) })
	plan := githubPRPlan{URL: pr.URL, Repo: pr.Repo, Number: pr.Number, Title: pr.Title, Dir: pr.Dir, Head: pr.Head, Inline: []string{}, Folded: []string{}, pr: pr}
	for _, d := range drafts {
		plan.drafts = append(plan.drafts, d.c)
	}
	target, err := reviewTarget(pr)
	if err != nil {
		plan.Error = err.Error()
		return plan
	}
	plan.Repo = target.repo
	if row := p.get(ctx, pr.URL, false); row.Error == "" {
		plan.Own, plan.Title = row.ViewerDidAuthor, cmp.Or(pr.Title, row.Title)
	}
	head, state, err := p.prHead(target)
	switch {
	case err != nil:
		plan.Error = fmt.Sprintf("%s could not be read from GitHub: %s", target.name(), err)
		return plan
	case state != "open":
		plan.Error = fmt.Sprintf("%s is %s: only an open pull request takes a review", target.name(), state)
		return plan
	case pr.Head == "":
		plan.Error = fmt.Sprintf("the space records no head of %s: open the review space again", target.name())
		return plan
	case !strings.EqualFold(head, pr.Head):
		plan.Moved = head
	}
	if len(drafts) == 0 {
		return plan
	}
	files, err := prPatches(p, target)
	if err != nil {
		plan.Error = fmt.Sprintf("the diff of %s could not be read from GitHub: %s", target.name(), err)
		return plan
	}
	for _, d := range drafts {
		if line, ok := placeLine(d.c, d.inRepo, files); ok {
			plan.lines, plan.Inline = append(plan.lines, line), append(plan.Inline, d.c.ID)
			continue
		}
		f := d.c
		f.File = d.inRepo
		plan.folds, plan.Folded = append(plan.folds, f), append(plan.Folded, d.c.ID)
	}
	return plan
}

// planReviews plans the reviews of prs, each with its drafts of byPR (planReview), all at once, in
// their order.
func planReviews(ctx context.Context, p *prOps, prs []askspaceReviewPR, byPR map[string][]spaceDraft) []githubPRPlan {
	out := make([]githubPRPlan, len(prs))
	var wg sync.WaitGroup
	for i, pr := range prs {
		wg.Go(func() { out[i] = planReview(ctx, p, pr, byPR[pr.URL]) })
	}
	wg.Wait()
	return out
}

// postReview posts a PR's review as planned, with ask's event and body: refused for a PR that cannot
// take it (its plan's error, a head moved), for the user's own PR an approval or a request for
// changes, and for a review that comments or requests changes with neither a body nor a comment;
// else through the write gate (prOps.write), answering its review's address.
func postReview(ctx context.Context, p *prOps, plan githubPRPlan, ask githubReviewAsk) githubPosted {
	res := githubPosted{URL: plan.URL, Event: ask.Event, Posted: len(plan.lines), Folded: len(plan.folds)}
	fail := func(err string) githubPosted { res.Error, res.Posted, res.Folded = err, 0, 0; return res }
	target, err := reviewTarget(plan.pr)
	if err != nil {
		return fail(err.Error())
	}
	body := foldedBody(ask.Body, plan.folds)
	switch words := ghReviewWords[ask.Event]; {
	case plan.Error != "":
		return fail(plan.Error)
	case plan.Moved != "":
		return fail(fmt.Sprintf("%s's head moved since the space took it (%s, now %s): the space must be brought up to date first; open the review space again",
			target.name(), shortSHA(plan.Head), shortSHA(plan.Moved)))
	case plan.Own && words.own != "":
		return fail(fmt.Sprintf("GitHub does not let you %s your own pull request", words.own))
	case ask.Event != "approve" && body == "" && len(plan.lines) == 0:
		return fail("write the review's body: a review that comments or requests changes needs words or comments")
	case len(body) > maxGitHubText:
		return fail(fmt.Sprintf("the review's body is %d bytes with the drafts folded into it, at most %d: post fewer at once", len(body), maxGitHubText))
	}
	post := ghReviewPost{CommitID: plan.Head, Event: ghReviewEvents[ask.Event], Body: body, Comments: orEmpty(plan.lines)}
	data, err := json.Marshal(post)
	if err != nil {
		return fail(err.Error())
	}
	args := []string{"api", "--method", "POST", "repos/" + target.repo + "/pulls/" + strconv.FormatInt(target.number, 10) + "/reviews", "--input", "-"}
	out, failed := p.write(ctx, "review", target.repo, plan.URL, args, string(data))
	if failed != nil {
		return fail(failed.text)
	}
	res.OK, res.ReviewURL = true, plan.URL
	var a struct {
		HTMLURL string `json:"html_url"`
	}
	if json.Unmarshal(out.stdout, &a) == nil && strings.HasPrefix(a.HTMLURL, "https://") {
		res.ReviewURL = a.HTMLURL
	}
	return res
}

// prHead reads a PR's head commit and state from GitHub: open, closed or merged.
func (p *prOps) prHead(pr ghTarget) (head, state string, err error) {
	out, err := p.ghRead("api", "repos/"+pr.repo+"/pulls/"+strconv.FormatInt(pr.number, 10))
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

// prPatches reads a PR's files from GitHub, every page, and the hunks of each file's patch, by its
// path; a file GitHub gives no patch of (a binary, a patch too large) has none.
func prPatches(p *prOps, pr ghTarget) (map[string]fileHunks, error) {
	out, err := p.ghRead("api", "--paginate", "repos/"+pr.repo+"/pulls/"+strconv.FormatInt(pr.number, 10)+"/files?per_page=100")
	if err != nil {
		return nil, err
	}
	files := map[string]fileHunks{}
	dec := json.NewDecoder(strings.NewReader(string(out)))
	for {
		var page []struct {
			Filename string `json:"filename"`
			Patch    string `json:"patch"`
		}
		if err := dec.Decode(&page); errors.Is(err, io.EOF) {
			return files, nil
		} else if err != nil {
			return nil, fmt.Errorf("GitHub's list of files does not parse: %w", err)
		}
		for _, f := range page {
			files[f.Filename] = patchHunks(f.Patch)
		}
	}
}

// readyTicket follows a pull request marked ready for review on the board and in Jira. The ticket of
// the ledger that records it, once none of its other open PRs is a draft, as GET /api/prs reads them,
// moves from pr-open to in-review (the ticket tool's set KEY status in-review, as the refresh would),
// which forgets its notes; then a Jira ticket in review has its issue walked forward to the workflow's
// review status (toReviewStatus), unless the user chose to leave it as it is, noting that Jira reached
// it, or, when it failed, a try for the refresh to make again; a workflow of no review status, or
// Jira off, leaves the issue as it is. One with another draft, or a PR that cannot be read, moves
// nothing yet: the refresh moves it once GitHub has them ready. It holds the CLI lock as a move does,
// going by the ledger entry read again under it, within o.timeout. nil for a pull request no ticket
// records, and without a ticket tool, which moves the tickets.
func (p *prOps) readyTicket(ctx context.Context, prURL string) *readyMove {
	o := p.o
	if o.s.cfg.ticketCLI() == "" {
		return nil
	}
	tickets := p.ledgerTickets()
	i := slices.IndexFunc(tickets, func(t ledgerTicket) bool { return recordsPR(t, prURL) })
	if i < 0 {
		return nil
	}
	m := &readyMove{Key: tickets[i].Key, Status: tickets[i].Status}
	defer func() { m.Text = m.words() }()
	if m.Drafts = p.draftsOf(ctx, tickets[i], prURL); len(m.Drafts) > 0 {
		return m
	}
	ctx, cancel := context.WithTimeout(ctx, o.timeout)
	defer cancel()
	if o.lockCLI(ctx) != nil {
		m.Error = "gave up waiting for another ticket command; the next refresh moves it"
		return m
	}
	defer o.unlockCLI()
	t, _, err := o.ledgerEntry(m.Key)
	if err != nil {
		m.Error = err.Error()
		return m
	}
	m.Status = t.Status
	if t.Status == statusPROpen {
		if st := o.runCLI(ctx, "set", t.Key, "status", statusInReview); !st.ok() {
			m.Error = "could not move it to " + statusInReview + ": " + headLine(st.Output)
			return m
		}
		m.Status = statusInReview
		o.setNote(t.Key, "")
		p.merges.forget(t.Key)
		p.reviews.forget(t.Key)
	}
	review := o.s.cfg.jiraWorkflow().review
	if m.Status != statusInReview || !jiraKeyRe.MatchString(t.Key) || !p.jira.enabled() || review == "" {
		return m
	}
	if m.Leave = p.reviews.note(t.Key).Leave; m.Leave {
		return m
	}
	step := p.jira.toReviewStatus(ctx, t.Key)
	p.jira.changed(t.Key)
	m.Jira, m.goal = &step, review
	if step.ok() {
		p.reviews.reached(t.Key)
	} else {
		p.reviews.failed(t.Key, step.Output)
	}
	return m
}

// githubPosted is how a PR's review went.
type githubPosted struct {
	URL       string `json:"url"`
	OK        bool   `json:"ok"`
	ReviewURL string `json:"review_url,omitempty"`
	Event     string `json:"event"`
	Posted    int    `json:"posted"` // drafts posted inline
	Folded    int    `json:"folded"` // drafts folded into the body
	Error     string `json:"error,omitempty"`
}

// githubReviewAsk is the review a post asks for a PR: its event and body.
type githubReviewAsk struct {
	URL   string `json:"url"`
	Event string `json:"event"`
	Body  string `json:"body"`
}

// mergeNotes keeps the merge notes by ticket key, in memory and, on a server configured from a file,
// in path: replaced whole through a temporary file, so that a reader never sees half of it, and read
// again whenever it changed since it was read or written last. A file that cannot be read or does not
// parse leaves the notes as they were, the last good ones, and a change the file does not take stays
// in memory.
type mergeNotes struct {
	path string // "" keeps the notes in memory alone
	now  func() time.Time

	mu    sync.Mutex
	notes map[string]mergeNote
	size  int64     // the file's, as read or written last
	mtime time.Time // likewise
}

// all is the notes as of now, a copy.
func (m *mergeNotes) all() map[string]mergeNote {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.read()
}

// note is a ticket's note; the zero one when it has none.
func (m *mergeNotes) note(key string) mergeNote { return m.all()[key] }

// leave notes that the user moved a ticket to a lane Jira follows leaving its issue as it is in Jira.
func (m *mergeNotes) leave(key string) {
	m.change(func(notes map[string]mergeNote) { notes[key] = mergeNote{Leave: true, At: rfc3339(m.now())} })
}

// reached notes that Jira has the issues of tickets, by keys, at their lane's status or past it.
func (m *mergeNotes) reached(keys ...string) {
	m.change(func(notes map[string]mergeNote) {
		for _, key := range keys {
			notes[key] = mergeNote{Reached: true, At: rfc3339(m.now())}
		}
	})
}

// failed counts a refresh's try at a ticket's issue that failed, and why it did.
func (m *mergeNotes) failed(key, why string) {
	m.change(func(notes map[string]mergeNote) {
		notes[key] = mergeNote{Tries: notes[key].Tries + 1, Error: why, At: rfc3339(m.now())}
	})
}

// forget forgets the notes of keys.
func (m *mergeNotes) forget(keys ...string) {
	m.change(func(notes map[string]mergeNote) {
		for _, key := range keys {
			delete(notes, key)
		}
	})
}

// leftMerged forgets the note of a ticket that left merged at at, unless the note was written since:
// it was of a merge that is over.
func (m *mergeNotes) leftMerged(key string, at time.Time) {
	m.change(func(notes map[string]mergeNote) {
		if n, ok := notes[key]; ok && parseRFC3339(n.At).Before(at) {
			delete(notes, key)
		}
	})
}

// change applies f to a copy of the notes and keeps the copy when f changed it, logging a file that
// does not take it.
func (m *mergeNotes) change(f func(notes map[string]mergeNote)) {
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
		slog.Warn("cannot save the merge notes", "path", m.path, "error", err)
	}
}

// read is the notes as of now, a copy for the caller, who holds mu.
func (m *mergeNotes) read() map[string]mergeNote {
	if m.path != "" {
		m.reload()
	}
	if m.notes == nil {
		return map[string]mergeNote{}
	}
	return maps.Clone(m.notes)
}

// reload reads the file again when it changed since it was read or written last, keeping the notes
// as they were when it cannot be read or does not parse.
func (m *mergeNotes) reload() {
	fi, err := os.Stat(m.path)
	if err != nil || fi.Size() == m.size && fi.ModTime().Equal(m.mtime) {
		return
	}
	m.size, m.mtime = fi.Size(), fi.ModTime()
	data, err := os.ReadFile(m.path)
	if err == nil {
		var notes map[string]mergeNote
		if notes, err = decodeLoose[map[string]mergeNote](data); err == nil {
			m.notes = notes
			return
		}
	}
	slog.Warn("keeping the merge notes read last", "path", m.path, "error", err)
}

// save writes the notes to the file, the caller holding mu.
func (m *mergeNotes) save() error {
	if m.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(m.notes, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(m.path, append(data, '\n')); err != nil {
		return err
	}
	if fi, err := os.Stat(m.path); err == nil {
		m.size, m.mtime = fi.Size(), fi.ModTime()
	}
	return nil
}

// GitHub's events of a review, by the words the review routes take for them (ghReviewFlags).
var ghReviewEvents = map[string]string{"comment": "COMMENT", "approve": "APPROVE", "request_changes": "REQUEST_CHANGES"}
