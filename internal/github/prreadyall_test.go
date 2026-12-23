//go:build darwin || linux

package github

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// readyAllBody is Ready for review for all's request for T-7's two drafts, in the tab's order.
func readyAllBody(ws string) map[string]any {
	return map[string]any{"ws": ws, "prs": []map[string]any{{"repo": "example/worker", "number": 7}, {"repo": "example/api", "number": 12}}}
}

// Ready for review for all marks each draft in the order sent, as Ready for review does one, and goes
// on past one that fails: 200 when all are ready, one GitHub has ready already counted done with gh
// not run for it; else the worst failure's status, the error saying how many were marked and why each
// other was not (one reason when none was, for one reason alike), each PR's own answer in prs.
func TestPRsReadyAll(t *testing.T) {
	type row struct {
		state string
		draft bool
		gone  bool // not kept: the stand-in reads nothing from GitHub
	}
	cases := []struct {
		name          string
		worker, api   row
		ghFails       string
		code          int
		calls         []string
		already, errs []bool
		error         string
	}{
		{name: "both drafts", worker: row{"OPEN", true, false}, api: row{"OPEN", true, false}, code: http.StatusOK,
			calls: []string{"pr ready 7 -R example/worker", "pr ready 12 -R example/api"}, already: []bool{false, false}, errs: []bool{false, false}},
		{name: "one ready already", worker: row{"OPEN", false, false}, api: row{"OPEN", true, false}, code: http.StatusOK,
			calls: []string{"pr ready 12 -R example/api"}, already: []bool{true, false}, errs: []bool{false, false}},
		{name: "one not read, the other still marked", worker: row{gone: true}, api: row{"OPEN", true, false}, code: http.StatusBadGateway,
			calls: []string{"pr ready 12 -R example/api"}, already: []bool{false, false}, errs: []bool{true, false},
			error: "1 of 2 marked · worker#7: could not be read from GitHub: gh: the stand-in reads nothing from GitHub"},
		{name: "one closed", worker: row{"OPEN", true, false}, api: row{"CLOSED", true, false}, code: http.StatusBadRequest,
			calls: []string{"pr ready 7 -R example/worker"}, already: []bool{false, false}, errs: []bool{false, true},
			error: "1 of 2 marked · api#12: closed"},
		{name: "both fail apart, the worst status, each named", worker: row{"MERGED", false, false}, api: row{gone: true}, code: http.StatusBadGateway,
			calls: []string{}, already: []bool{false, false}, errs: []bool{true, true},
			error: "0 of 2 marked · worker#7: merged · api#12: could not be read from GitHub: gh: the stand-in reads nothing from GitHub"},
		{name: "both fail alike, one reason", worker: row{"OPEN", true, false}, api: row{"OPEN", true, false}, code: http.StatusBadGateway,
			ghFails: "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)\n",
			calls:   []string{"pr ready 7 -R example/worker", "pr ready 12 -R example/api"}, already: []bool{false, false}, errs: []bool{true, true},
			error: "0 of 2 marked · GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e, log, ws := NewReadyAllEnv(t)
			for url, r := range map[string]row{ReadyAllWorker: c.worker, ReadyAllAPI: c.api} {
				if !r.gone {
					TicketEnvKeepRow(e, RowOf(url, r.state, r.draft))
				}
			}
			if c.ghFails != "" {
				testkit.WriteFile(t, filepath.Join(e.Root, "gh-fails"), c.ghFails)
			}
			rec, calls := PrsReadyAll(e, t, log, readyAllBody(ws))
			got := testkit.Decode[prReadyAllAnswer](t, rec)
			args := []string{}
			for _, call := range calls {
				args = append(args, strings.Join(call.Args, " "))
			}
			var urls []string
			var already, errs []bool
			for _, p := range got.PRs {
				urls, already, errs = append(urls, p.URL), append(already, p.Already), append(errs, p.Error != "")
			}
			if rec.Code != c.code || got.Error != c.error || !slices.Equal(args, c.calls) || !slices.Equal(urls, []string{ReadyAllWorker, ReadyAllAPI}) ||
				!slices.Equal(already, c.already) || !slices.Equal(errs, c.errs) {
				t.Errorf("%d %s\ngh %q\nwant %d %q, gh %q, already %v, errors %v", rec.Code, rec.Body, args, c.code, c.error, c.calls, c.already, c.errs)
			}
		})
	}
}

// One draft through Ready for review for all fails in its why alone, no count: its hold's lead says
// "Not marked ready" and its words name the PR.
func TestPRsReadyAllOne(t *testing.T) {
	cases := []struct {
		name  string
		state string
		gone  bool
		code  int
		error string
	}{
		{name: "a draft", state: "OPEN", code: http.StatusOK},
		{name: "closed", state: "CLOSED", code: http.StatusBadRequest, error: "closed"},
		{name: "not read", gone: true, code: http.StatusBadGateway, error: "could not be read from GitHub: gh: the stand-in reads nothing from GitHub"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e, log, ws := NewReadyAllEnv(t)
			if !c.gone {
				TicketEnvKeepRow(e, RowOf(ReadyAllAPI, c.state, true))
			}
			rec, _ := PrsReadyAll(e, t, log, map[string]any{"ws": ws, "prs": []map[string]any{{"repo": "example/api", "number": 12}}})
			if got := testkit.Decode[prReadyAllAnswer](t, rec); rec.Code != c.code || got.Error != c.error {
				t.Errorf("%d %q, want %d %q", rec.Code, got.Error, c.code, c.error)
			}
		})
	}
}

// Ready for review for all checks the whole request before gh runs, refusing it whole (400): a JSON
// object of a workspace and 1 to maxPRs pull requests, each as Ready for review checks one, of a repo
// Workbench knows, one the workspace lists, named once. While GitHub is off it answers 503.
func TestPRsReadyAllRefusals(t *testing.T) {
	e, log, ws := NewReadyAllEnv(t)
	TicketEnvKeepRow(e, RowOf(ReadyAllWorker, "OPEN", true))
	TicketEnvKeepRow(e, RowOf(ReadyAllAPI, "OPEN", true))
	with := func(change map[string]any) map[string]any {
		body := readyAllBody(ws)
		for k, v := range change {
			if v == nil {
				delete(body, k)
			} else {
				body[k] = v
			}
		}
		return body
	}
	pr := func(repo string, number any) map[string]any { return map[string]any{"repo": repo, "number": number} }
	many := []map[string]any{}
	for i := 1; i <= maxPRs+1; i++ {
		many = append(many, pr("example/worker", i))
	}
	for _, c := range []struct {
		name  string
		body  map[string]any
		code  int
		error string
	}{
		{"no workspace", with(map[string]any{"ws": nil}), 400, "ws must be a workspace's absolute path"},
		{"a relative workspace", with(map[string]any{"ws": "ws/T-7"}), 400, "ws must be a workspace's absolute path"},
		{"no pull requests", with(map[string]any{"prs": []map[string]any{}}), 400, "name 1 to 20 pull requests"},
		{"none named", with(map[string]any{"prs": nil}), 400, "name 1 to 20 pull requests"},
		{"too many", with(map[string]any{"prs": many}), 400, "name 1 to 20 pull requests"},
		{"a repo not a repo", with(map[string]any{"prs": []map[string]any{pr("worker", 7)}}), 400, "repo"},
		{"a number not a number", with(map[string]any{"prs": []map[string]any{pr("example/worker", 0)}}), 400, "number 0 is not a pull request's number"},
		{"a number as text", with(map[string]any{"prs": []map[string]any{pr("example/worker", "7")}}), 400, "bad JSON"},
		{"a field it does not take", with(map[string]any{"body": "x"}), 400, "unknown field"},
		{"another action", with(map[string]any{"action": "gh_pr_ready"}), 400, "this route makes gh_pr_ready_all, not gh_pr_ready"},
		{"a repo Workbench does not know", with(map[string]any{"prs": []map[string]any{pr("example/worker", 7), pr("evil/repo", 1)}}), 400,
			"Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; evil/repo is neither"},
		{"one the workspace does not list", with(map[string]any{"prs": []map[string]any{pr("example/worker", 7), pr("example/infra", 175)}}), 400,
			"example/infra#175 is not one of this workspace's pull requests"},
		{"another workspace's", with(map[string]any{"ws": filepath.Join(e.Spaces, "T-8")}), 400, "example/worker#7 is not one of this workspace's pull requests"},
		{"one named twice", with(map[string]any{"prs": []map[string]any{pr("example/worker", 7), pr("Example/Worker", 7)}}), 400, "Example/Worker#7 is named twice"},
	} {
		rec, calls := PrsReadyAll(e, t, log, c.body)
		got := testkit.Decode[map[string]any](t, rec)
		if msg, _ := got["error"].(string); rec.Code != c.code || !strings.Contains(msg, c.error) || len(calls) != 0 {
			t.Errorf("%s: %d %s, gh calls %q; want %d naming %q", c.name, rec.Code, rec.Body, testkit.ArgsOf(calls), c.code, c.error)
		}
	}
	e.Srv.Cfg.Tools = &config.ToolsFound{Twg: true}
	rec, calls := PrsReadyAll(e, t, log, readyAllBody(ws))
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusServiceUnavailable || got["error"] != ErrGitHubOff.Error() || len(calls) != 0 {
		t.Errorf("GitHub off: %d %s, gh calls %q", rec.Code, rec.Body, testkit.ArgsOf(calls))
	}
}

// A PR Ready for review is marking already is not marked twice: Ready for review for all answers 409
// for it, naming it, and marks the others.
func TestPRsReadyAllOnce(t *testing.T) {
	e, log, ws := NewReadyAllEnv(t)
	TicketEnvKeepRow(e, RowOf(ReadyAllWorker, "OPEN", true))
	TicketEnvKeepRow(e, RowOf(ReadyAllAPI, "OPEN", true))
	gate := filepath.Join(e.Root, "gh-gate")
	testkit.WriteFile(t, gate, "")
	first := make(chan int, 1)
	go func() {
		first <- testkit.Call(t, e.Mux, "POST", "/api/prs/ready", map[string]any{"ws": ws, "repo": "example/worker", "number": 7}).Code
	}()
	if !testkit.Eventually(10*time.Second, func() bool { return len(testkit.StandInCalls(t, log)) == 1 }) {
		t.Fatal("gh pr ready did not run")
	}
	done := make(chan []any, 1)
	go func() {
		rec, calls := PrsReadyAll(e, t, log, readyAllBody(ws))
		done <- []any{rec.Code, testkit.Decode[prReadyAllAnswer](t, rec).Error, len(calls)}
	}()
	if !testkit.Eventually(10*time.Second, func() bool { return len(testkit.StandInCalls(t, log)) == 2 }) {
		t.Fatal("Ready for review for all did not mark the other")
	}
	if err := os.Remove(gate); err != nil {
		t.Fatal(err)
	}
	want := []any{http.StatusConflict, "1 of 2 marked · worker#7: being marked ready already", 1}
	if got := <-done; !slices.Equal(got, want) {
		t.Errorf("all, while one is being marked: %v\nwant %v", got, want)
	}
	if code := <-first; code != http.StatusOK {
		t.Errorf("the one: %d", code)
	}
}
