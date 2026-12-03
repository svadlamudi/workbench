//go:build darwin || linux

package github

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// Ready for review checks what it is sent before gh runs, refusing it whole (400): a JSON object of a
// workspace, a repo and a number alone, the workspace an absolute path, the repo and the number as the
// card's route takes them, of a repo Workbench knows, a PR the workspace lists and that GitHub has as an
// open draft: a closed draft, which GitHub keeps a draft, is refused as closed. A request from another
// site is refused (403). The card's route still applies a card alone.
func TestPRsReadyRefusals(t *testing.T) {
	e, log, ws := NewReadyEnv(t)
	TicketEnvKeepRow(e, ReadyRow("OPEN", true))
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
		{ready(map[string]any{"ws": filepath.Join(e.Spaces, "T-1")}), "example/worker#8 is not one of this workspace's pull requests"},
		{ready(map[string]any{"ws": filepath.Join(e.O.SrcDir, "infra")}), "example/worker#8 is not one of this workspace's pull requests"},
	} {
		rec, calls := PrsReady(e, t, log, c.body)
		got := testkit.Decode[map[string]any](t, rec)
		if msg, _ := got["error"].(string); rec.Code != http.StatusBadRequest || !strings.Contains(msg, c.error) || len(calls) != 0 {
			t.Errorf("%v: %d %s, gh calls %q; want 400 naming %q", c.body, rec.Code, rec.Body, testkit.ArgsOf(calls), c.error)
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
		TicketEnvKeepRow(e, ReadyRow(c.state, c.draft))
		rec, calls := PrsReady(e, t, log, ready(nil))
		if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != c.error || len(calls) != 0 {
			t.Errorf("%s, a draft %v: %d %s, gh calls %q\nwant %q", c.state, c.draft, rec.Code, rec.Body, testkit.ArgsOf(calls), c.error)
		}
	}
	TicketEnvKeepRow(e, ReadyRow("OPEN", true))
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
		e.Mux.ServeHTTP(rec, req)
		if rec.Code != c.code {
			t.Errorf("%s from %q: %d %s, want %d", c.contentType, c.site, rec.Code, rec.Body, c.code)
		}
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/github/pr/ready", map[string]any{"repo": "example/worker", "number": 8})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusServiceUnavailable || !strings.Contains(got["error"], "the Agent tab is off") {
		t.Errorf("the card's route without the agent: %d %s", rec.Code, rec.Body)
	}
	if calls := testkit.StandInCalls(t, log); len(calls) != 0 {
		t.Errorf("gh ran: %q", testkit.ArgsOf(calls))
	}
}

// While GitHub is off, Ready for review answers 503 saying so, and gh runs for nothing.
func TestPRsReadyGitHubOff(t *testing.T) {
	e, log, ws := NewReadyEnv(t)
	TicketEnvKeepRow(e, ReadyRow("OPEN", true))
	e.Srv.Cfg.Tools = &config.ToolsFound{Twg: true}
	rec, calls := PrsReady(e, t, log, map[string]any{"ws": ws, "repo": "example/worker", "number": 8})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusServiceUnavailable || got["error"] != ErrGitHubOff.Error() || len(calls) != 0 {
		t.Errorf("GitHub off: %d %s, gh calls %q", rec.Code, rec.Body, testkit.ArgsOf(calls))
	}
}

// gh refusing answers its own words (502), a login missing in words that say what to do, and changes
// nothing Workbench keeps; a PR whose row cannot be read is not marked, the answer saying why.
func TestPRsReadyFails(t *testing.T) {
	e, log, ws := NewReadyEnv(t)
	ready := map[string]any{"ws": ws, "repo": "example/worker", "number": 8}
	rec, calls := PrsReady(e, t, log, ready)
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway ||
		got["error"] != "example/worker#8 could not be read from GitHub: gh: the stand-in reads nothing from GitHub" || len(calls) != 0 {
		t.Errorf("a row gh cannot read: %d %s, gh calls %q", rec.Code, rec.Body, testkit.ArgsOf(calls))
	}

	TicketEnvKeepRow(e, ReadyRow("OPEN", true))
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-fails"), "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)\n")
	rec, calls = PrsReady(e, t, log, ready)
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway ||
		got["error"] != "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)" || len(calls) != 1 {
		t.Errorf("gh refusing: %d %s, gh calls %d", rec.Code, rec.Body, len(calls))
	}
	if row, _ := TicketEnvKept(e, testkit.PRReadyWorker); !row {
		t.Error("a failed write forgot the PR's row")
	}
	if err := os.Remove(filepath.Join(e.Root, "gh-fails")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-logged-out"), "")
	rec, _ = PrsReady(e, t, log, ready)
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "gh is not logged in to github.com, or its token expired: run gh auth login" {
		t.Errorf("gh logged out: %d %s", rec.Code, rec.Body)
	}
}

// A double click marks a PR once: a request while one runs is refused (409) before gh runs, and one
// after it finds the PR no draft, as GitHub has it once its row is read again.
func TestPRsReadyOnce(t *testing.T) {
	e, log, ws := NewReadyEnv(t)
	ready := map[string]any{"ws": ws, "repo": "example/worker", "number": 8}
	TicketEnvKeepRow(e, ReadyRow("OPEN", true))
	gate := filepath.Join(e.Root, "gh-gate")
	testkit.WriteFile(t, gate, "")
	first := make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- testkit.Call(t, e.Mux, "POST", "/api/prs/ready", ready) }()
	if !testkit.Eventually(10*time.Second, func() bool { return len(testkit.StandInCalls(t, log)) == 1 }) {
		t.Fatal("gh pr ready did not run")
	}
	rec, calls := PrsReady(e, t, log, ready)
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict || got["error"] != "example/worker#8 is being marked ready for review already" || len(calls) != 0 {
		t.Errorf("a second click while the first runs: %d %s, gh calls %q", rec.Code, rec.Body, testkit.ArgsOf(calls))
	}
	if err := os.Remove(gate); err != nil {
		t.Fatal(err)
	}
	if rec := <-first; rec.Code != http.StatusOK {
		t.Fatalf("the first click: %d %s", rec.Code, rec.Body)
	}
	TicketEnvKeepRow(e, ReadyRow("OPEN", false))
	rec, calls = PrsReady(e, t, log, ready)
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != "example/worker#8 is not a draft: it is ready for review already" || len(calls) != 0 {
		t.Errorf("a click after it: %d %s, gh calls %q", rec.Code, rec.Body, testkit.ArgsOf(calls))
	}
	if n := len(testkit.StandInCalls(t, log)); n != 1 {
		t.Errorf("gh pr ready ran %d times", n)
	}
}
