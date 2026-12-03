//go:build darwin || linux

package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// prReadyWorker is the PR T-8's ledger entry records (newReadyEnv), which its space's PRs tab lists,
// of a repo Workbench knows; the GitHub write env's stand-in plays gh pr ready (newGitHubWriteEnv).
const prReadyWorker = "https://github.com/example/worker/pull/8"

// newReadyEnv is the GitHub write env with T-8 in review, whose ledger entry records prReadyWorker, and
// the path of T-8's space.
func newReadyEnv(t *testing.T) (e *ticketEnv, log, ws string) {
	t.Helper()
	e, log = newGitHubWriteEnv(t)
	writeFile(t, filepath.Join(e.tickets, "T-8.json"), `{"key": "T-8", "title": "In review", "status": "in-review", "started": "2026-10-05", `+
		`"updated": "2026-10-14T09:00:00Z", "completed": null, "repos": {"worker": {"branch": "me/T-8", "pr": "`+prReadyWorker+`", `+
		`"state": "OPEN", "ci": "green"}}, "sessions": {}, "deploy": {}}`)
	return e, log, filepath.Join(e.spaces, "T-8")
}

// readyRow is example/worker#8's row as GitHub has it, in state, a draft or not.
func readyRow(state string, draft bool) prStatus {
	row := prRowOf(prReadyWorker)
	row.Title, row.State, row.Draft = "Serve the export", state, draft
	return row
}

// prsReady posts the PRs tab's Ready for review, and returns the route's answer and the gh calls it
// made, gh api's aside.
func (e *ticketEnv) prsReady(t *testing.T, log string, body any) (*httptest.ResponseRecorder, []standInCall) {
	t.Helper()
	before := len(standInCalls(t, log))
	rec := call(t, e.mux, "POST", "/api/prs/ready", body)
	return rec, standInCalls(t, log)[before:]
}

// kept reports whether Workbench keeps a PR's row and its feedback.
func ticketEnvKept(e *ticketEnv, url string) (row, feedback bool) {
	p := prOpsOf(e.srv)
	p.statuses.mu.Lock()
	_, row = p.statuses.kept[url]
	p.statuses.mu.Unlock()
	p.feedback.mu.Lock()
	_, feedback = p.feedback.kept[url]
	p.feedback.mu.Unlock()
	return row, feedback
}

// Ready for review marks a draft its workspace lists ready for review as the agent's card does: gh pr
// ready with exec arguments, the repo by -R, nothing on stdin and no prompt. It answers as the card's
// route does and records no card's outcome; Workbench forgets what it kept of the PR, its row and its
// feedback, and the inbox reads GitHub again, while the other PRs' rows stay. gh finding the PR ready
// already, as its row was behind, the answer says so.
func TestPRsReady(t *testing.T) {
	e, log, ws := newReadyEnv(t)
	const other = "https://github.com/example/worker/pull/6"
	ticketEnvKeepRow(e, readyRow("OPEN", true))
	ticketEnvKeepRow(e, prRowOf(other))
	p := prOpsOf(e.srv)
	p.feedback.mu.Lock()
	p.feedback.kept[prReadyWorker] = prKept[prFeedback]{at: time.Now(), v: feedbackRowOf(prReadyWorker)}
	p.feedback.mu.Unlock()

	rec, calls := e.prsReady(t, log, map[string]any{"ws": ws, "repo": "example/worker", "number": 8})
	if want := `{"url":"https://github.com/example/worker/pull/8","repo":"example/worker","number":8,"ticket":{"key":"T-8","status":"in-review"}}`; rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != want {
		t.Fatalf("ready: %d %s\nwant %s", rec.Code, rec.Body, want)
	}
	if want := []string{"pr", "ready", "8", "-R", "example/worker"}; len(calls) != 1 || !slices.Equal(calls[0].Args, want) || calls[0].Stdin != "" {
		t.Errorf("gh calls %+v\nwant %q, nothing on stdin", calls, want)
	}
	if got := readText(t, filepath.Join(e.root, "gh-env")); got != "1" {
		t.Errorf("gh ran with GH_PROMPT_DISABLED %q", got)
	}
	if row, feedback := ticketEnvKept(e, prReadyWorker); row || feedback {
		t.Errorf("after it the row is kept %v, the feedback %v", row, feedback)
	}
	if row, _ := ticketEnvKept(e, other); !row {
		t.Error("the other PR's row was forgotten")
	}
	inboxReads := func() int { data, _ := os.ReadFile(log + ".api"); return strings.Count(string(data), "\x1e") }
	if !eventually(10*time.Second, func() bool { return inboxReads() == 1 }) {
		t.Errorf("the inbox read GitHub %d times after it", inboxReads())
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "" {
		t.Errorf("a card's outcome: %q", got)
	}

	ticketEnvKeepRow(e, readyRow("OPEN", true))
	writeFile(t, filepath.Join(e.root, "gh-ready-already"), "")
	rec, calls = e.prsReady(t, log, map[string]any{"ws": ws, "repo": "Example/Worker", "number": 8})
	if want := `{"url":"https://github.com/Example/Worker/pull/8","repo":"Example/Worker","number":8,"already":true,"ticket":{"key":"T-8","status":"in-review"}}`; rec.Code != http.StatusOK ||
		strings.TrimSpace(rec.Body.String()) != want || len(calls) != 1 {
		t.Errorf("ready already, the repo in another case: %d %s, gh calls %d\nwant %s", rec.Code, rec.Body, len(calls), want)
	}
}

// Ready for review checks what it is sent before gh runs, refusing it whole (400): a JSON object of a
// workspace, a repo and a number alone, the workspace an absolute path, the repo and the number as the
// card's route takes them, of a repo Workbench knows, a PR the workspace lists and that GitHub has as an
// open draft: a closed draft, which GitHub keeps a draft, is refused as closed. A request from another
// site is refused (403). The card's route still applies a card alone.
func TestPRsReadyRefusals(t *testing.T) {
	e, log, ws := newReadyEnv(t)
	ticketEnvKeepRow(e, readyRow("OPEN", true))
	ready := func(change map[string]any) map[string]any {
		body := map[string]any{"ws": ws, "repo": "example/worker", "number": 8}
		for k, v := range change {
			if v == nil {
				delete(body, k)
			} else {
				body[k] = v
			}
		}
		return body
	}
	for _, c := range []struct {
		body  map[string]any
		error string
	}{
		{ready(map[string]any{"ws": nil}), "ws must be a workspace's absolute path"},
		{ready(map[string]any{"ws": "ws/T-8"}), "ws must be a workspace's absolute path"},
		{ready(map[string]any{"ws": ws + "\n"}), "ws must be a workspace's absolute path"},
		{ready(map[string]any{"repo": nil}), "repo"},
		{ready(map[string]any{"repo": "worker"}), "repo"},
		{ready(map[string]any{"repo": "example/worker/extra"}), "repo"},
		{ready(map[string]any{"repo": "-example/worker"}), "repo"},
		{ready(map[string]any{"repo": "https://github.com/example/worker"}), "repo"},
		{ready(map[string]any{"number": nil}), "number"},
		{ready(map[string]any{"number": 0}), "number"},
		{ready(map[string]any{"number": -5}), "number"},
		{ready(map[string]any{"number": 1 << 31}), "number"},
		{ready(map[string]any{"number": 5.5}), "bad JSON"},
		{ready(map[string]any{"number": "5"}), "bad JSON"},
		{ready(map[string]any{"body": "x"}), "unknown field"},
		{ready(map[string]any{"action": "gh_pr_comment"}), "gh_pr_comment"},
		{ready(map[string]any{"repo": "evil/repo"}), "Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; evil/repo is neither"},
		{ready(map[string]any{"repo": "example/infra", "number": 175}), "example/infra#175 is not one of this workspace's pull requests"},
		{ready(map[string]any{"ws": filepath.Join(e.spaces, "T-1")}), "example/worker#8 is not one of this workspace's pull requests"},
		{ready(map[string]any{"ws": filepath.Join(e.o.srcDir, "infra")}), "example/worker#8 is not one of this workspace's pull requests"},
	} {
		rec, calls := e.prsReady(t, log, c.body)
		got := decode[map[string]any](t, rec)
		if msg, _ := got["error"].(string); rec.Code != http.StatusBadRequest || !strings.Contains(msg, c.error) || len(calls) != 0 {
			t.Errorf("%v: %d %s, gh calls %q; want 400 naming %q", c.body, rec.Code, rec.Body, argsOf(calls), c.error)
		}
	}
	for _, c := range []struct {
		state string
		draft bool
		error string
	}{
		{"OPEN", false, "example/worker#8 is not a draft: it is ready for review already"},
		{"MERGED", false, "example/worker#8 is merged: only an open draft can be marked ready for review"},
		{"CLOSED", false, "example/worker#8 is closed: only an open draft can be marked ready for review"},
		{"CLOSED", true, "example/worker#8 is closed: only an open draft can be marked ready for review"},
	} {
		ticketEnvKeepRow(e, readyRow(c.state, c.draft))
		rec, calls := e.prsReady(t, log, ready(nil))
		if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != c.error || len(calls) != 0 {
			t.Errorf("%s, a draft %v: %d %s, gh calls %q\nwant %q", c.state, c.draft, rec.Code, rec.Body, argsOf(calls), c.error)
		}
	}
	ticketEnvKeepRow(e, readyRow("OPEN", true))
	for _, c := range []struct {
		contentType, site string
		code              int
	}{
		{"text/plain", "", http.StatusBadRequest},
		{"application/x-www-form-urlencoded", "", http.StatusBadRequest},
		{"application/json", "cross-site", http.StatusForbidden},
	} {
		req := httptest.NewRequest("POST", "/api/prs/ready", strings.NewReader(`{"ws":"`+ws+`","repo":"example/worker","number":8}`))
		req.Header.Set("Content-Type", c.contentType)
		if c.site != "" {
			req.Header.Set("Sec-Fetch-Site", c.site)
		}
		rec := httptest.NewRecorder()
		e.mux.ServeHTTP(rec, req)
		if rec.Code != c.code {
			t.Errorf("%s from %q: %d %s, want %d", c.contentType, c.site, rec.Code, rec.Body, c.code)
		}
	}
	rec := call(t, e.mux, "POST", "/api/github/pr/ready", map[string]any{"repo": "example/worker", "number": 8})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != "name the card the write applies: ?conv=<conversation>&ref=<proposal>" {
		t.Errorf("the card's route without a card: %d %s", rec.Code, rec.Body)
	}
	if calls := standInCalls(t, log); len(calls) != 0 {
		t.Errorf("gh ran: %q", argsOf(calls))
	}
}

// While GitHub is off, Ready for review answers 503 saying so, and gh runs for nothing.
func TestPRsReadyGitHubOff(t *testing.T) {
	e, log, ws := newReadyEnv(t)
	ticketEnvKeepRow(e, readyRow("OPEN", true))
	e.srv.cfg.tools = &toolsFound{twg: true}
	rec, calls := e.prsReady(t, log, map[string]any{"ws": ws, "repo": "example/worker", "number": 8})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusServiceUnavailable || got["error"] != errGitHubOff.Error() || len(calls) != 0 {
		t.Errorf("GitHub off: %d %s, gh calls %q", rec.Code, rec.Body, argsOf(calls))
	}
}

// gh refusing answers its own words (502), a login missing in words that say what to do, and changes
// nothing Workbench keeps; a PR whose row cannot be read is not marked, the answer saying why.
func TestPRsReadyFails(t *testing.T) {
	e, log, ws := newReadyEnv(t)
	ready := map[string]any{"ws": ws, "repo": "example/worker", "number": 8}
	rec, calls := e.prsReady(t, log, ready)
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway ||
		got["error"] != "example/worker#8 could not be read from GitHub: gh: the stand-in reads nothing from GitHub" || len(calls) != 0 {
		t.Errorf("a row gh cannot read: %d %s, gh calls %q", rec.Code, rec.Body, argsOf(calls))
	}

	ticketEnvKeepRow(e, readyRow("OPEN", true))
	writeFile(t, filepath.Join(e.root, "gh-fails"), "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)\n")
	rec, calls = e.prsReady(t, log, ready)
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway ||
		got["error"] != "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)" || len(calls) != 1 {
		t.Errorf("gh refusing: %d %s, gh calls %d", rec.Code, rec.Body, len(calls))
	}
	if row, _ := ticketEnvKept(e, prReadyWorker); !row {
		t.Error("a failed write forgot the PR's row")
	}
	if err := os.Remove(filepath.Join(e.root, "gh-fails")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.root, "gh-logged-out"), "")
	rec, _ = e.prsReady(t, log, ready)
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "gh is not logged in to github.com, or its token expired: run gh auth login" {
		t.Errorf("gh logged out: %d %s", rec.Code, rec.Body)
	}
}

// A double click marks a PR once: a request while one runs is refused (409) before gh runs, and one
// after it finds the PR no draft, as GitHub has it once its row is read again.
func TestPRsReadyOnce(t *testing.T) {
	e, log, ws := newReadyEnv(t)
	ready := map[string]any{"ws": ws, "repo": "example/worker", "number": 8}
	ticketEnvKeepRow(e, readyRow("OPEN", true))
	gate := filepath.Join(e.root, "gh-gate")
	writeFile(t, gate, "")
	first := make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- call(t, e.mux, "POST", "/api/prs/ready", ready) }()
	if !eventually(10*time.Second, func() bool { return len(standInCalls(t, log)) == 1 }) {
		t.Fatal("gh pr ready did not run")
	}
	rec, calls := e.prsReady(t, log, ready)
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusConflict || got["error"] != "example/worker#8 is being marked ready for review already" || len(calls) != 0 {
		t.Errorf("a second click while the first runs: %d %s, gh calls %q", rec.Code, rec.Body, argsOf(calls))
	}
	if err := os.Remove(gate); err != nil {
		t.Fatal(err)
	}
	if rec := <-first; rec.Code != http.StatusOK {
		t.Fatalf("the first click: %d %s", rec.Code, rec.Body)
	}
	ticketEnvKeepRow(e, readyRow("OPEN", false))
	rec, calls = e.prsReady(t, log, ready)
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != "example/worker#8 is not a draft: it is ready for review already" || len(calls) != 0 {
		t.Errorf("a click after it: %d %s, gh calls %q", rec.Code, rec.Body, argsOf(calls))
	}
	if n := len(standInCalls(t, log)); n != 1 {
		t.Errorf("gh pr ready ran %d times", n)
	}
}
