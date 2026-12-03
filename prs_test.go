//go:build darwin || linux

package main

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const prOpen = "https://github.com/example/web/pull/12"
const prMerged = "https://github.com/example/api/pull/7"
const prDraftGHE = "https://ghe.example.com/team/app/pull/3"

func prFixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "prs", name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// mappedPR is the row prStatusOf makes of a fixture's PR.
func mappedPR(t *testing.T, fixture, url string) prStatus {
	t.Helper()
	node, err := parsePRResponse(prFixture(t, fixture))
	if err != nil {
		t.Fatalf("%s: %v", fixture, err)
	}
	return prStatusOf(node, prRowOf(url))
}

func TestPRStatusOf(t *testing.T) {
	want := prStatus{URL: prOpen, Repo: "example/web", Number: 12, Title: "DEMO-1: Fix the export button", State: "OPEN",
		Author: "me", ReviewDecision: "CHANGES_REQUESTED", ApprovedBy: []string{"alice"}, ChangesRequestedBy: []string{"bob"},
		ReviewRequested: []string{"dave", "@example/web"},
		Reviewers: []prReviewer{{"alice", false, "APPROVED", "2026-10-14T10:00:00Z"}, {"bob", false, "CHANGES_REQUESTED", "2026-10-15T09:00:00Z"},
			{"copilot-pull-request-reviewer", true, "COMMENTED", "2026-10-15T09:10:00Z"}, {"carol", false, "DISMISSED", "2026-10-13T08:00:00Z"}},
		Comments: prComments{Count: 5, Authors: []prPerson{{"github-actions", true}, {"alice", false}, {"ghost", false}, {"renovate[bot]", true}}},
		Threads:  prThreads{Unresolved: 3, Total: 4, Authors: []prPerson{{"bob", false}, {"copilot-pull-request-reviewer", true}}},
		Checks:   "red",
		Failing: []prCheck{{"build", "https://github.com/example/web/actions/runs/11/job/21"}, {"ci/circleci: test", "https://circleci.com/gh/example/web/31"},
			{"e2e", "https://github.com/example/web/runs/23"}, {"evil", ""}},
		Mergeable: "CONFLICTING", MergeState: "DIRTY", Additions: 120, Deletions: 34, UpdatedAt: "2026-10-15T09:30:00Z"}
	if got := mappedPR(t, "open.json", prOpen); !reflect.DeepEqual(got, want) {
		t.Errorf("open:\n%+v\nwant:\n%+v", got, want)
	}
	merged := mappedPR(t, "merged.json", prMerged)
	if merged.State != "MERGED" || merged.MergedAt != "2026-10-14T17:41:08Z" || merged.Checks != "none" || !slices.Equal(merged.ApprovedBy, []string{"alice"}) ||
		merged.Comments.Count != 0 || merged.Comments.Authors == nil || merged.Threads.Authors == nil || len(merged.ReviewRequested) != 0 ||
		merged.Failing == nil || len(merged.Failing) != 0 || !reflect.DeepEqual(merged.Reviewers, []prReviewer{{Login: "alice", State: "APPROVED"}}) || merged.MergeState != "" {
		t.Errorf("merged: %+v", merged)
	}
	// GitHub's errors come with the PR when the token may not read a field: the PR counts.
	draft := mappedPR(t, "draft.json", prDraftGHE)
	if !draft.Draft || draft.State != "OPEN" || draft.Repo != "team/app" || draft.Author != "" || draft.Checks != "running" ||
		draft.ReviewDecision != "REVIEW_REQUIRED" || !slices.Equal(draft.ReviewRequested, []string{"@team/core"}) {
		t.Errorf("draft: %+v", draft)
	}
	if _, err := parsePRResponse(prFixture(t, "notfound.json")); err == nil || err.Error() != "Could not resolve to a PullRequest with the number of 5." {
		t.Errorf("not found: %v", err)
	}
	if _, err := parsePRResponse([]byte("")); !errors.Is(err, errNoGHAnswer) {
		t.Errorf("no output: %v", err)
	}
	if _, err := parsePRResponse([]byte(`{"message":"Bad credentials","documentation_url":"https://docs.github.com/graphql","status":"401"}`)); !errors.Is(err, errNoGHAnswer) {
		t.Errorf("an HTTP error's body, which gh prints on stdout: %v", err)
	}
	for state, want := range map[string]string{"SUCCESS": "green", "FAILURE": "red", "ERROR": "red", "PENDING": "running", "EXPECTED": "running", "": "none"} {
		if got := checksOf(state); got != want {
			t.Errorf("checks %q = %q, want %q", state, got, want)
		}
	}
}

func TestGHFailure(t *testing.T) {
	exit := errors.New("exit status 1")
	_, notFound := parsePRResponse(prFixture(t, "notfound.json"))
	for _, tc := range []struct {
		name   string
		gqlErr error
		stderr string
		err    error
		want   string
	}{
		{"logged out", errNoGHAnswer, "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable.", exit,
			"gh is not logged in to github.com, or its token expired: run gh auth login"},
		{"bad token", errNoGHAnswer, "HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login", exit,
			"gh is not logged in to github.com, or its token expired: run gh auth login"},
		{"a token refused", errNoGHAnswer, "gh: Bad credentials (HTTP 401)", exit, "gh is not logged in to github.com, or its token expired: run gh auth login"},
		{"no gh", errNoGHAnswer, "sh: gh: command not found", errors.New("exit status 127"), "gh is not installed"},
		{"GitHub's error", notFound, "gh: Could not resolve to a PullRequest with the number of 5.", exit, "Could not resolve to a PullRequest with the number of 5."},
		{"offline", errNoGHAnswer, "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com", exit, "error connecting to api.github.com"},
		{"silent", errNoGHAnswer, "", exit, "exit status 1"},
	} {
		if got := ghFailure("github.com", tc.gqlErr, []byte(tc.stderr), tc.err); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestGHGraphQLArgs(t *testing.T) {
	args := ghGraphQLArgs("github.com", "example", "123", 12)
	want := []string{"gh", "api", "graphql", "-f", "query=" + prQuery, "-f", "owner=example", "-f", "repo=123", "-F", "number=12"}
	if !slices.Equal(args, want) {
		t.Errorf("args %q", args)
	}
	if args := ghGraphQLArgs("ghe.example.com", "team", "app", 3); !slices.Equal(args[3:5], []string{"--hostname", "ghe.example.com"}) {
		t.Errorf("GHE args %q", args)
	}
	if host, owner, repo, n := prParts("https://GHE.example.com/team/app/pull/3"); host != "ghe.example.com" || owner != "team" || repo != "app" || n != 3 {
		t.Errorf("parts %s %s %s %d", host, owner, repo, n)
	}
}

// prServer serves the ticket routes, its PRs fetched by fake, which gets each query's PR address.
func prServer(t *testing.T, listen string, allow bool, fake func(ctx context.Context, url string) ([]byte, []byte, error)) (*http.ServeMux, *prOps) {
	t.Helper()
	s := serverWith(&config{Listen: listen, AllowRemoteTerminals: allow, TmuxSocket: "cbt-names-" + randomHex(6), TicketsDir: t.TempDir()})
	mux := http.NewServeMux()
	s.routes(mux, http.NotFoundHandler())
	if ticketToolOf(s) == nil {
		registerLowTickets(s, mux)
	}
	p := prOpsOf(s)
	if p == nil {
		return mux, nil
	}
	p.run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
		u := "https://github.com/"
		for i, a := range argv {
			switch {
			case a == "--hostname":
				u = "https://" + argv[i+1] + "/"
			case strings.HasPrefix(a, "owner="):
				u += strings.TrimPrefix(a, "owner=") + "/"
			case strings.HasPrefix(a, "repo="):
				u += strings.TrimPrefix(a, "repo=") + "/pull/"
			case strings.HasPrefix(a, "number="):
				u += strings.TrimPrefix(a, "number=")
			}
		}
		return fake(ctx, u)
	}
	return mux, p
}

func prQueryOf(urls ...string) string { return "/api/prs?" + url.Values{"url": urls}.Encode() }

func TestPRsRoute(t *testing.T) {
	fixtures := map[string]string{prOpen: "open.json", prMerged: "merged.json"}
	mux, _ := prServer(t, "127.0.0.1:7878", false, func(_ context.Context, url string) ([]byte, []byte, error) {
		if f, ok := fixtures[url]; ok {
			return prFixture(t, f), nil, nil
		}
		return nil, []byte("error connecting to api.github.com"), errors.New("exit status 1")
	})
	const offline = "https://github.com/example/docs/pull/9"
	rec := call(t, mux, "GET", prQueryOf(prMerged, prOpen, offline, prMerged), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	rows := decode[[]prStatus](t, rec)
	if len(rows) != 3 || rows[0].URL != prMerged || rows[0].State != "MERGED" || rows[1].Title != "DEMO-1: Fix the export button" || rows[1].FetchedAt == "" {
		t.Fatalf("rows %+v", rows)
	}
	if r := rows[2]; r.Error != "error connecting to api.github.com" || r.Repo != "example/docs" || r.Number != 9 || r.Title != "" || r.ApprovedBy == nil {
		t.Errorf("a PR gh could not fetch: %+v", r)
	}

	tooMany := make([]string, maxPRs+1)
	for i := range tooMany {
		tooMany[i] = prOpen
	}
	for _, target := range []string{
		"/api/prs",
		prQueryOf(tooMany...),
		prQueryOf("http://github.com/example/web/pull/12"),
		prQueryOf(prOpen + "?w=1"),
		prQueryOf(prOpen + "#discussion"),
		prQueryOf("https://github.com/example/web/issues/12"),
		prQueryOf("https://user@github.com/example/web/pull/12"),
		prQueryOf(prOpen) + "&fresh=maybe",
	} {
		if rec := call(t, mux, "GET", target, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", target, rec.Code, rec.Body)
		}
	}
	remote, p := prServer(t, "0.0.0.0:7878", false, nil)
	if rec := call(t, remote, "GET", prQueryOf(prOpen), nil); rec.Code != http.StatusNotFound || p != nil {
		t.Errorf("beyond loopback without remote terminals: %d", rec.Code)
	}
}

// While GitHub is off, as a start that finds no gh on the login PATH leaves it, GET /api/prs and GET
// /api/prs/feedback answer 503 saying so, and gh runs for nothing; once gh is found, the rows come.
func TestPRsGitHubOff(t *testing.T) {
	var calls atomic.Int32
	mux, p := prServer(t, "127.0.0.1:7878", false, func(context.Context, string) ([]byte, []byte, error) {
		calls.Add(1)
		return prFixture(t, "open.json"), nil, nil
	})
	p.o.s.cfg.tools = &toolsFound{twg: true}
	for _, target := range []string{prQueryOf(prOpen), "/api/prs/feedback?" + url.Values{"ws": {t.TempDir()}}.Encode()} {
		if rec := call(t, mux, "GET", target, nil); rec.Code != http.StatusServiceUnavailable || strings.TrimSpace(rec.Body.String()) != errGitHubOff.Error() {
			t.Errorf("%s: %d %s", target, rec.Code, rec.Body)
		}
	}
	if stdout, stderr, err := p.runGH(context.Background(), []string{"gh", "--version"}); !errors.Is(err, errGitHubOff) || stdout != nil || stderr != nil {
		t.Errorf("runGH: %q %q %v", stdout, stderr, err)
	}
	if n := calls.Load(); n != 0 {
		t.Errorf("gh ran %d times", n)
	}
	p.o.s.cfg.tools.gh = true
	if rec := call(t, mux, "GET", prQueryOf(prOpen), nil); rec.Code != http.StatusOK || calls.Load() != 1 {
		t.Errorf("GitHub on: %d %s, %d gh calls", rec.Code, rec.Body, calls.Load())
	}
}

func TestPRsCache(t *testing.T) {
	clock := time.Date(2026, 10, 16, 12, 0, 0, 0, time.UTC)
	var calls atomic.Int32
	failing := false
	_, p := prServer(t, "127.0.0.1:7878", false, func(context.Context, string) ([]byte, []byte, error) {
		calls.Add(1)
		if failing {
			return nil, []byte("error connecting to api.github.com"), errors.New("exit status 1")
		}
		return prFixture(t, "open.json"), nil, nil
	})
	p.now = func() time.Time { return clock }
	ctx := context.Background()
	if pr := p.get(ctx, prOpen, false); pr.Title == "" || calls.Load() != 1 || pr.FetchedAt != rfc3339(clock) {
		t.Fatalf("first: %+v, %d calls", pr, calls.Load())
	}
	clock = clock.Add(prTTL - time.Second)
	if p.get(ctx, prOpen, false); calls.Load() != 1 {
		t.Errorf("within %s: %d calls", prTTL, calls.Load())
	}
	clock = clock.Add(time.Second)
	if p.get(ctx, prOpen, false); calls.Load() != 2 {
		t.Errorf("after %s: %d calls", prTTL, calls.Load())
	}
	if p.get(ctx, prOpen, true); calls.Load() != 3 {
		t.Errorf("fresh: %d calls", calls.Load())
	}
	failing = true
	if pr := p.get(ctx, prMerged, false); pr.Error == "" || calls.Load() != 4 {
		t.Errorf("failing: %+v", pr)
	}
	clock = clock.Add(prErrTTL - time.Second)
	if p.get(ctx, prMerged, false); calls.Load() != 4 {
		t.Errorf("a failure within %s: %d calls", prErrTTL, calls.Load())
	}
	clock = clock.Add(time.Second)
	if p.get(ctx, prMerged, false); calls.Load() != 5 {
		t.Errorf("a failure after %s: %d calls", prErrTTL, calls.Load())
	}
	clock = clock.Add(prTTL)
	if p.get(ctx, prMerged, false); calls.Load() != 6 {
		t.Errorf("a failure long after: %d calls", calls.Load())
	}
	if _, ok := p.statuses.kept[prOpen]; ok || len(p.statuses.kept) != 1 {
		t.Errorf("a row past its time is kept: %v", p.statuses.kept)
	}
}

// A request for a PR being fetched waits for that query instead of starting another, fresh or not.
func TestPRsShareARunningQuery(t *testing.T) {
	var calls atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	_, p := prServer(t, "127.0.0.1:7878", false, func(context.Context, string) ([]byte, []byte, error) {
		calls.Add(1)
		started <- struct{}{}
		<-release
		return prFixture(t, "open.json"), nil, nil
	})
	var first prStatus
	var wg sync.WaitGroup
	wg.Go(func() { first = p.get(context.Background(), prOpen, true) })
	<-started
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if pr := p.get(gone, prOpen, true); !strings.HasPrefix(pr.Error, "gave up waiting") || calls.Load() != 1 {
		t.Errorf("a request while the query runs started another: %d calls, %+v", calls.Load(), pr)
	}
	close(release)
	wg.Wait()
	if first.Title == "" || calls.Load() != 1 {
		t.Errorf("first %+v, %d calls", first, calls.Load())
	}
}

func TestPRsRunFourQueriesAtOnce(t *testing.T) {
	var running, most atomic.Int32
	started, release := make(chan string, 10), make(chan struct{})
	_, p := prServer(t, "127.0.0.1:7878", false, func(_ context.Context, url string) ([]byte, []byte, error) {
		n := running.Add(1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		started <- url
		<-release
		running.Add(-1)
		return prFixture(t, "open.json"), nil, nil
	})
	var wg sync.WaitGroup
	for i := range 10 {
		wg.Go(func() {
			p.get(context.Background(), "https://github.com/example/web/pull/"+strconv.Itoa(i+1), false)
		})
	}
	for range prWorkers {
		<-started
	}
	select {
	case u := <-started: // the others wait for a slot, so none can start now
		t.Errorf("a fifth query started: %s", u)
	default:
	}
	close(release)
	wg.Wait()
	if most.Load() != prWorkers {
		t.Errorf("%d queries ran at once, want %d", most.Load(), prWorkers)
	}
}

// standInGraphQL plays gh api graphql: it logs each call's arguments to a file of its own, and
// prints a fixture by the PR's number.
const standInGraphQL = `#!/bin/sh
{ printf '%s\n' "$@"; echo ----; } > @LOGS@/$$.log
n=
for a in "$@"; do case "$a" in number=*) n=${a#number=} ;; esac; done
case "$n" in
12) cat @FIXTURES@/open.json ;;
3) cat @FIXTURES@/draft.json; echo 'gh: Your token has not been granted the required scopes to execute this query.' >&2; exit 1 ;;
4) echo 'To get started with GitHub CLI, please run:  gh auth login' >&2; exit 4 ;;
5) cat @FIXTURES@/notfound.json; echo 'gh: Could not resolve to a PullRequest with the number of 5.' >&2; exit 1 ;;
*) echo 'error connecting to api.github.com' >&2; exit 1 ;;
esac
`

// The queries run gh through the login shell, the values as arguments.
func TestPRsThroughTheLoginShell(t *testing.T) {
	root := realTempDir(t)
	bin, logs := filepath.Join(root, "bin"), filepath.Join(root, "logs")
	if err := os.MkdirAll(logs, 0o755); err != nil {
		t.Fatal(err)
	}
	fixtures, err := filepath.Abs(filepath.Join("testdata", "prs"))
	if err != nil {
		t.Fatal(err)
	}
	writeScript(t, filepath.Join(bin, "gh"), standInGraphQL, "@LOGS@", logs, "@FIXTURES@", fixtures)
	s := serverWith(&config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-names-" + randomHex(6), TicketsDir: filepath.Join(root, "tickets")})
	mux := http.NewServeMux()
	s.routes(mux, http.NotFoundHandler())
	o := ticketExtrasOf(s).(*ticketOps)
	o.login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	o.env = []string{"PATH=" + bin + ":/usr/bin:/bin", "HOME=" + root}

	loggedOut, notFound := "https://github.com/example/web/pull/4", "https://github.com/example/web/pull/5"
	rec := call(t, mux, "GET", prQueryOf(prOpen, prDraftGHE, loggedOut, notFound), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	rows := decode[[]prStatus](t, rec)
	if len(rows) != 4 || rows[0].Checks != "red" || !rows[1].Draft || rows[1].Error != "" {
		t.Fatalf("rows %+v", rows)
	}
	if rows[2].Error != "gh is not logged in to github.com, or its token expired: run gh auth login" || rows[3].Error != "Could not resolve to a PullRequest with the number of 5." {
		t.Errorf("errors %q, %q", rows[2].Error, rows[3].Error)
	}
	ents, err := os.ReadDir(logs)
	if err != nil || len(ents) != 4 {
		t.Fatalf("%d gh calls, %v", len(ents), err)
	}
	var ghe []string
	for _, ent := range ents {
		calls := invocations(t, filepath.Join(logs, ent.Name()))
		if len(calls) != 1 || !slices.Equal(calls[0][:2], []string{"api", "graphql"}) || !slices.Contains(calls[0], "-F") {
			t.Errorf("gh called with %q", calls)
		}
		if slices.Contains(calls[0], "--hostname") {
			ghe = calls[0]
		}
	}
	if i := slices.Index(ghe, "--hostname"); i < 0 || ghe[i+1] != "ghe.example.com" || !slices.Contains(ghe, "owner=team") || !slices.Contains(ghe, "number=3") {
		t.Errorf("the GHE call: %q", ghe)
	}
}
