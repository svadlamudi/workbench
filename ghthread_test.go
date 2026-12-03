//go:build darwin || linux

package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// keepThreads keeps a PR's feedback as GitHub had it: a review thread of each id.
func (e *ghReviewEnv) keepThreads(url string, ids ...string) {
	f := feedbackRowOf(url)
	f.Title, f.State, f.FetchedAt = "PR", "OPEN", rfc3339(time.Now())
	for _, id := range ids {
		f.Items = append(f.Items, prItem{ID: id, Kind: prItemThread, Author: "alice", Path: "pkg/x.go", Line: 12, Body: "Why?"})
	}
	f.Items = append(f.Items, prItem{ID: "IC_1", Kind: prItemComment, Author: "bob", Body: "Nice."})
	p := prOpsOf(e.srv)
	p.feedback.mu.Lock()
	defer p.feedback.mu.Unlock()
	p.feedback.kept[url] = prKept[prFeedback]{at: time.Now(), v: f}
}

// thread posts a thread write of the PRs tab, answering the route's answer and the gh writes it made.
func (e *ghReviewEnv) thread(t *testing.T, route string, body any) (*httptest.ResponseRecorder, []standInCall) {
	t.Helper()
	before := len(standInCalls(t, e.log))
	rec := call(t, e.mux, "POST", "/api/github/pr/thread/"+route, body)
	return rec, standInCalls(t, e.log)[before:]
}

// The PRs tab replies to a review thread with GitHub's GraphQL mutation, the thread's id a typed field
// and the reply's words on gh's stdin, never in an argument, with no prompt; it resolves the thread and
// unresolves it alike. Each answers the PR and the thread, the reply's address or the thread's state,
// and Workbench forgets what it kept of the PR, so that the tab's next read shows it.
func TestPRThreadWrites(t *testing.T) {
	e := newGHReviewEnv(t)
	e.keepThreads(rvSvc175, "PRRT_1")
	reply := "Fixed in the next push.\n\n- `--body` stays text\n- $(not run)\n"
	rec, calls := e.thread(t, "reply", map[string]any{"ws": e.space, "url": rvSvc175, "thread": "PRRT_1", "body": reply})
	if want := `{"url":"https://github.com/acme/svc/pull/175","repo":"acme/svc","number":175,"thread":"PRRT_1","reply":"https://github.com/acme/svc/pull/175#discussion_r9"}`; rec.Code != http.StatusOK ||
		strings.TrimSpace(rec.Body.String()) != want {
		t.Fatalf("reply: %d %s\nwant %s", rec.Code, rec.Body, want)
	}
	if want := []string{"api", "graphql", "-f", "query=" + ghThreadReplyMutation, "-f", "thread=PRRT_1", "-F", "body=@-"}; len(calls) != 1 || !slices.Equal(calls[0].Args, want) || calls[0].Stdin != reply {
		t.Errorf("gh writes %+v\nwant %q on %q", calls, want, reply)
	}
	if got := readText(t, filepath.Join(e.root, "gh-env")); got != "1" {
		t.Errorf("gh ran with GH_PROMPT_DISABLED %q", got)
	}
	if row, feedback := ticketEnvKept(e.ticketEnv, rvSvc175); row || feedback {
		t.Errorf("after the reply the row is kept %v, the feedback %v", row, feedback)
	}

	for _, c := range []struct {
		resolved bool
		mutation string
		answer   string
	}{
		{true, ghThreadResolveMutation, `{"url":"https://github.com/acme/svc/pull/175","repo":"acme/svc","number":175,"thread":"PRRT_1","resolved":true}`},
		{false, ghThreadUnresolveMutation, `{"url":"https://github.com/acme/svc/pull/175","repo":"acme/svc","number":175,"thread":"PRRT_1","resolved":false}`},
	} {
		e.keepThreads(rvSvc175, "PRRT_1")
		rec, calls := e.thread(t, "resolve", map[string]any{"ws": e.space, "url": rvSvc175, "thread": "PRRT_1", "resolved": c.resolved})
		if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != c.answer {
			t.Errorf("resolved %v: %d %s\nwant %s", c.resolved, rec.Code, rec.Body, c.answer)
		}
		if want := []string{"api", "graphql", "-f", "query=" + c.mutation, "-f", "thread=PRRT_1"}; len(calls) != 1 || !slices.Equal(calls[0].Args, want) || calls[0].Stdin != "" {
			t.Errorf("resolved %v, gh writes %+v", c.resolved, calls)
		}
	}
}

// A ticket's space answers the threads of the PRs its tab lists as a review space does.
func TestPRThreadWritesOfATicket(t *testing.T) {
	e := newGHReviewEnv(t)
	const pr = "https://github.com/example/worker/pull/9"
	writeFile(t, filepath.Join(e.tickets, "T-9.json"), `{"key": "T-9", "title": "In review", "status": "in-review", "started": "2026-10-05", `+
		`"updated": "2026-10-14T09:00:00Z", "completed": null, "repos": {"worker": {"branch": "me/T-9", "pr": "`+pr+`", `+
		`"state": "OPEN", "ci": "green"}}, "sessions": {}, "deploy": {}}`)
	e.keepThreads(pr, "PRRT_w")
	rec, calls := e.thread(t, "resolve", map[string]any{"ws": filepath.Join(e.spaces, "T-9"), "url": pr, "thread": "PRRT_w", "resolved": true})
	if rec.Code != http.StatusOK || len(calls) != 1 || !slices.Contains(calls[0].Args, "thread=PRRT_w") {
		t.Errorf("a ticket's thread: %d %s, gh writes %q", rec.Code, rec.Body, argsOf(calls))
	}
}

// A thread write checks what it is sent before gh runs, refusing it whole (400): a JSON object of its
// fields alone, a workspace's absolute path, a PR on github.com its PRs tab lists, a thread's id of
// GitHub's shape that the PR's feedback holds as a thread, a reply's text, a resolve's state and no
// mix of the two. Feedback that cannot be read refuses it 502, gh failing says so in gh's words
// (502, the feedback kept), and while GitHub is off it answers 503.
func TestPRThreadRefusals(t *testing.T) {
	e := newGHReviewEnv(t)
	e.keepThreads(rvSvc175, "PRRT_1")
	body := func(more map[string]any) map[string]any {
		b := map[string]any{"ws": e.space, "url": rvSvc175, "thread": "PRRT_1"}
		for k, v := range more {
			b[k] = v
		}
		return b
	}
	for _, c := range []struct {
		route string
		body  map[string]any
		want  string
	}{
		{"reply", body(map[string]any{"ws": "review-abc-12", "body": "x"}), "absolute path"},
		{"reply", body(map[string]any{"url": "https://github.com/acme/svc/pull/999", "body": "x"}), "not one of this workspace's pull requests"},
		{"reply", body(map[string]any{"url": "https://ghe.example.com/acme/svc/pull/175", "body": "x"}), "is not on github.com"},
		{"reply", body(map[string]any{"url": "not a link", "body": "x"}), "not a pull request's address"},
		{"reply", body(map[string]any{"thread": "PRRT 1", "body": "x"}), "not a review thread's id"},
		{"reply", body(map[string]any{"thread": "PRRT_2", "body": "x"}), "has no review thread PRRT_2"},
		{"reply", body(map[string]any{"thread": "IC_1", "body": "x"}), "has no review thread IC_1"},
		{"reply", body(map[string]any{"body": " \n"}), "body is empty"},
		{"reply", body(map[string]any{"body": strings.Repeat("x", maxGitHubText+1)}), "body is"},
		{"reply", body(map[string]any{"body": "x", "resolved": true}), "a reply has no resolved"},
		{"reply", body(map[string]any{"body": "x", "extra": 1}), "unknown field"},
		{"resolve", body(nil), "resolved must be true or false"},
		{"resolve", body(map[string]any{"resolved": true, "body": "x"}), "sends no body"},
		{"resolve", body(map[string]any{"resolved": true, "action": "gh_pr_comment"}), "gh_pr_comment"},
	} {
		rec, calls := e.thread(t, c.route, c.body)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), c.want) || len(calls) != 0 {
			t.Errorf("%s %v: %d %s, gh writes %d; want 400 naming %q", c.route, c.body, rec.Code, rec.Body, len(calls), c.want)
		}
	}
	req := httptest.NewRequest("POST", "/api/github/pr/thread/reply", strings.NewReader(`{}`))
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "JSON") {
		t.Errorf("a form post: %d %s", rec.Code, rec.Body)
	}

	prOpsOf(e.srv).feedback.forget(rvSvc178)
	rec, calls := e.thread(t, "resolve", body(map[string]any{"url": rvSvc178, "resolved": true}))
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "could not be read from GitHub") || len(calls) != 0 {
		t.Errorf("feedback not read: %d %s, gh writes %d", rec.Code, rec.Body, len(calls))
	}

	writeFile(t, filepath.Join(e.root, "gh-fails-on"), "thread=PRRT_1\n")
	rec, calls = e.thread(t, "resolve", body(map[string]any{"resolved": true}))
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "gh: Unprocessable Entity (HTTP 422)" || len(calls) != 1 {
		t.Errorf("gh failing: %d %s, gh writes %d", rec.Code, rec.Body, len(calls))
	}
	if _, feedback := ticketEnvKept(e.ticketEnv, rvSvc175); !feedback {
		t.Error("a failed write forgot the feedback")
	}
	if err := os.Remove(filepath.Join(e.root, "gh-fails-on")); err != nil {
		t.Fatal(err)
	}

	e.srv.cfg.tools = &toolsFound{twg: true}
	for _, route := range []string{"reply", "resolve"} {
		rec, calls := e.thread(t, route, body(map[string]any{"body": "x"}))
		if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), errGitHubOff.Error()) || len(calls) != 0 {
			t.Errorf("%s while GitHub is off: %d %s", route, rec.Code, rec.Body)
		}
	}
}

// From a workspace's PRs tab Workbench writes to the repos it knows and to the workspace's own: a
// review space's PRs' repos too, which nothing else makes known; any other repo is refused in words
// that say so.
func TestPRTabWritesTo(t *testing.T) {
	e := newGHReviewEnv(t)
	p, ctx := prOpsOf(e.srv), context.Background()
	tab := writeScope{root: e.space, tab: true}
	if p.writesTo(ctx, writeScope{}, "acme/svc") {
		t.Error("the board writes to a review space's repo")
	}
	for repo, want := range map[string]bool{"acme/svc": true, "ACME/Web": true, "example/web": true, "evil/repo": false} {
		if got := p.writesTo(ctx, tab, repo); got != want {
			t.Errorf("the tab writes to %s: %v, want %v", repo, got, want)
		}
	}
	done := p.checkRepo(context.WithValue(ctx, writeScopeKey{}, tab), "evil/repo")
	if done == nil || done.code != http.StatusBadRequest || !strings.Contains(done.text, "of this workspace; evil/repo is none of them") {
		t.Errorf("a repo of none: %+v", done)
	}
}
