//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/journal"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	reviewpkg "github.com/svadlamudi/workbench/internal/review"
	terminalpkg "github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

// setAside is the review Back to To Do set aside in path.
func setAside(t *testing.T, path string) reviewpkg.Review {
	t.Helper()
	var r reviewpkg.Review
	if err := json.Unmarshal([]byte(testkit.ReadString(t, path)), &r); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return r
}

func todoLine(key string) string {
	return `{"at":"2026-10-19T12:00:00Z","kind":"ticket","key":"` + key + `","to":"todo"}`
}

// A Jira ticket goes back to To Do: the dry run shows what the cleanup removes, its terminals and
// what Jira says of its issue, changing nothing; the run moves the issue back to To Do, kills its
// terminals, cleans up with --reset and archives it, after which Open lists its issue again, the
// review of its space is forgotten and the journal tells it went back to To Do.
func TestTicketsTodoJira(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	reopened := e.Reopened(t)
	e.Entry(t, "DEMO-11", keyspkg.StatusImplementing, `{"web": {"branch": "me/DEMO-11", "worktree": "/x"}}`)
	space := e.Space(t, "DEMO-11")
	testkit.WriteFile(t, filepath.Join(e.Root, "progress-DEMO-11"), "")
	e.Shell(t, "DEMO-11-sh-1", "DEMO-11", filepath.Base(testkit.TestShell(t)[0]))
	e.Review(t, space)
	if err := jira.JiraOpsOf(e.Srv).FetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	if keys := jira.TodoKeys(todoOf(e.TicketEnv, t)); slices.Contains(keys, "DEMO-11") {
		t.Fatalf("DEMO-11 is on To Do while it is in the ledger: %v", keys)
	}
	fetched := len(testkit.Invocations(t, e.TwgLog))
	plan := "DEMO-11 clean --reset would:\n  web: remove " + space + "/web (git worktree remove)\n  web: delete branch me/DEMO-11"
	dry := writes.CLIStep{Cmd: "ticket clean DEMO-11 --reset --dry-run", Output: plan}

	rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-11", "dryRun": true})
	terminal := tickettool.Belonging{Kind: EndTerminals, What: "1 terminal", Names: []string{"DEMO-11-sh-1"}, Goes: true, Live: true}
	review := tickettool.Belonging{Kind: EndReview, What: "a review of 1 comment and 1 round (1 queued)", Goes: true, Note: "set aside in the ticket tool's backups first"}
	wantPreview := TodoPreview{CleanPreview: CleanPreview{OK: true, Steps: []writes.CLIStep{dry}, Sessions: []string{"DEMO-11-sh-1"}, Belongings: []tickettool.Belonging{terminal, review}},
		InSpace: []string{}, Busy: []string{}, Jira: &jira.JiraBack{Status: "In Progress", Category: "indeterminate", Moves: true}}
	if got := testkit.Decode[TodoPreview](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, wantPreview) {
		t.Errorf("dry run: %d %#v\nwant %#v", rec.Code, got, wantPreview)
	}
	if calls := e.TwgCalls(t)[fetched:]; !slices.Equal(calls, []string{testkit.StatusCall("DEMO-11")}) || !fsx.IsDir(space) || !slices.Equal(e.SessionNames(t), []string{"DEMO-11-sh-1"}) {
		t.Errorf("the dry run changed things: twg %q, space %v, sessions %v", calls, fsx.IsDir(space), e.SessionNames(t))
	}

	rec = PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-11"})
	kill := "tmux -L " + e.Tc.Socket + " kill-session -t ="
	aside := filepath.Join(e.Tickets, ticketBackups, "DEMO-11-review-20261019-120000.json")
	want := TodoResult{CleanResult: tickettool.CleanResult{OK: true, Killed: []string{"DEMO-11-sh-1"}, Steps: []writes.CLIStep{
		dry,
		{Cmd: "twg " + testkit.MoveBackCall("DEMO-11"), Output: "DEMO-11: In Progress → " + reopened + ", by Stop Progress"},
		{Cmd: kill + "DEMO-11-sh-1"},
		{Cmd: "ticket clean DEMO-11 --reset", Output: strings.Replace(plan, "clean --reset would:", "cleaned:", 1)},
		{Cmd: "ticket archive DEMO-11", Output: "DEMO-11 archived to " + filepath.Join(e.Tickets, "archive", "DEMO-11.json")},
	}, Ended: []tickettool.Belonging{{Kind: EndTerminals, What: "1 terminal", Names: []string{"DEMO-11-sh-1"}, Goes: true, Live: true, Note: "killed"},
		{Kind: EndReview, What: review.What, Goes: true, Note: e.O.Tilde("set aside in " + aside)}}},
		Notes: []string{e.O.Tilde("The review of " + space + " is set aside in " + aside)}, Warnings: []string{}}
	if got := testkit.Decode[TodoResult](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Errorf("run: %d %+v\nwant %+v", rec.Code, got, want)
	}
	wantCLI := []string{"clean DEMO-11 --reset --dry-run", "clean DEMO-11 --reset --dry-run", "clean DEMO-11 --reset", "archive DEMO-11"}
	if calls := e.CLICalls(t); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(wantCLI, "\n"))
	}
	wantTwg := []string{testkit.StatusCall("DEMO-11"), testkit.StatusCall("DEMO-11"), testkit.TransitionsCall("DEMO-11"), testkit.MoveBackCall("DEMO-11")}
	if calls := e.TwgCalls(t)[fetched:]; !slices.Equal(calls, wantTwg) {
		t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(wantTwg, "\n"))
	}
	if _, err := os.Stat(filepath.Join(e.Root, "progress-DEMO-11")); err == nil {
		t.Error("DEMO-11 is still In Progress in Jira")
	}
	if fsx.IsDir(space) || len(e.SessionNames(t)) != 0 {
		t.Errorf("left behind: space %v, sessions %v", fsx.IsDir(space), e.SessionNames(t))
	}
	if !e.Forgotten(space) {
		t.Error("the review of its space is kept")
	}
	if kept := setAside(t, aside); kept.Workspace != space || len(kept.Comments) != 1 || kept.Comments[0].Body != "why?" || len(kept.Rounds) != 1 {
		t.Errorf("the review set aside: %+v", kept)
	}
	if lines := e.Journal(t); !slices.Equal(lines, []string{todoLine("DEMO-11")}) {
		t.Errorf("journal %q", lines)
	}
	if len(jira.JiraOpsOf(e.Srv).Kick) != 1 {
		t.Error("no To Do fetch was asked for")
	}
	if keys := jira.TodoKeys(todoOf(e.TicketEnv, t)); !slices.Contains(keys, "DEMO-11") {
		t.Errorf("To Do lacks DEMO-11: %v", keys)
	}
	if held, free := e.O.ClaimSubmit("DEMO-11", "a submit"); !free {
		t.Errorf("the run kept DEMO-11's submit slot: %s", held)
	}
}

// With Jira off, a Jira ticket goes back to To Do all the same, its issue left as it is: no Jira step
// in the dry run or the run, and no twg run.
func TestTicketsTodoJiraOff(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Srv.Cfg.TwgCLI, e.Srv.Cfg.Tools = "", &config.ToolsFound{GH: true}
	if e.Srv.Cfg.JiraOn() {
		t.Fatal("Jira is on")
	}
	e.Entry(t, "DEMO-13", keyspkg.StatusImplementing, `{}`)
	space := e.Space(t, "DEMO-13")
	e.Shell(t, "DEMO-13-sh-1", "DEMO-13", filepath.Base(testkit.TestShell(t)[0]))
	twgRuns := len(testkit.Invocations(t, e.TwgLog))

	rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-13", "dryRun": true})
	if p := testkit.Decode[TodoPreview](t, rec); rec.Code != http.StatusOK || !p.OK || p.Jira != nil || !slices.Equal(p.Sessions, []string{"DEMO-13-sh-1"}) {
		t.Errorf("dry run: %d %+v", rec.Code, p)
	}
	rec = PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-13"})
	got := testkit.Decode[TodoResult](t, rec)
	var cmds []string
	for _, st := range got.Steps {
		cmds = append(cmds, st.Cmd)
	}
	kill := "tmux -L " + e.Tc.Socket + " kill-session -t =DEMO-13-sh-1"
	want := []string{"ticket clean DEMO-13 --reset --dry-run", kill, "ticket clean DEMO-13 --reset", "ticket archive DEMO-13"}
	if rec.Code != http.StatusOK || !got.OK || !slices.Equal(cmds, want) {
		t.Errorf("run: %d %+v\nwant the steps %q", rec.Code, got, want)
	}
	if fsx.IsDir(space) || len(e.SessionNames(t)) != 0 || len(testkit.Invocations(t, e.TwgLog)) != twgRuns {
		t.Errorf("left behind: space %v, sessions %v; twg ran %d times", fsx.IsDir(space), e.SessionNames(t), len(testkit.Invocations(t, e.TwgLog))-twgRuns)
	}
}

// A no-ticket item has no Jira issue: it goes back to To Do as status todo, staying in the ledger
// with its brief, and Jira is left alone.
func TestTicketsTodoNoTicket(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	brief := filepath.Join(e.Srv.Cfg.DocsDir, "nt-fix-login-brief.md")
	testkit.WriteFile(t, brief, "# Fix login\n")
	e.Entry(t, "nt-fix-login", keyspkg.StatusAwaitingReview, `{"web": {"branch": "me/nt-fix-login", "worktree": "/x", "state": "CLOSED"}}`)
	space := e.Space(t, "nt-fix-login")

	rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-fix-login", "dryRun": true})
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusOK || got["ok"] != true || got["sessions"] == nil || got["busy"] == nil {
		t.Errorf("dry run: %d %s", rec.Code, rec.Body)
	} else if _, ok := got["jira"]; ok {
		t.Errorf("an nt- item's dry run reads Jira: %s", rec.Body)
	}

	rec = PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-fix-login", "force": true}) // nothing blocks it: no --force
	got := testkit.Decode[TodoResult](t, rec)
	if cmds := stepCmds(got.Steps); rec.Code != http.StatusOK || !got.OK || len(got.Killed) != 0 || len(got.Notes) != 0 || len(got.Warnings) != 0 ||
		!slices.Equal(cmds, []string{"ticket clean nt-fix-login --reset --dry-run", "ticket clean nt-fix-login --reset", "ticket set nt-fix-login status todo"}) {
		t.Errorf("run: %d %+v", rec.Code, got)
	}
	if calls := e.TwgCalls(t); len(calls) != 0 || len(jira.JiraOpsOf(e.Srv).Kick) != 0 {
		t.Errorf("Jira was asked: %q, %d kicks", calls, len(jira.JiraOpsOf(e.Srv).Kick))
	}
	_, tickets := ticketEnvDashboard(e.TicketEnv, t)
	if tk := tickets["nt-fix-login"]; tk == nil || tk.Status != keyspkg.StatusTodo || tk.Column != keyspkg.StatusTodo || !tk.NoTicket {
		t.Errorf("dashboard ticket %+v", tk)
	}
	if fsx.IsDir(space) || testkit.ReadString(t, brief) != "# Fix login\n" {
		t.Errorf("space %v; the brief must stay", fsx.IsDir(space))
	}
	if lines := e.Journal(t); !slices.Equal(lines, []string{todoLine("nt-fix-login")}) {
		t.Errorf("journal %q", lines)
	}
}

func stepCmds(steps []writes.CLIStep) []string {
	var out []string
	for _, s := range steps {
		out = append(out, s.Cmd)
	}
	return out
}

// A ticket in To Do already, finished or with a PR that may be open stays as it is, and so does one
// whose key is neither a Jira key nor an nt- key; nothing runs for any of them, and a refusal does not
// wait for another ticket command to end. A PR recorded but not refreshed yet may be open, as the
// draft PRs of a partial approval are, and so may those of a partial approval not recorded yet; a
// status that says PRs are open counts until the ledger records their states, all ended.
func TestTicketsTodoRefusals(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "DEMO-11", keyspkg.StatusTodo, `{}`)
	e.Entry(t, "DEMO-12", keyspkg.StatusMerged, `{}`)
	e.Entry(t, "DEMO-13", keyspkg.StatusDone, `{}`)
	e.Entry(t, "nt-partial", keyspkg.StatusAwaitingReview, `{"api": {"branch": "b", "state": "MERGED"}, "web": {"branch": "b", "pr": "https://github.com/example/web/pull/7", "state": "OPEN"}}`)
	e.Entry(t, "nt-fresh", keyspkg.StatusAwaitingReview, `{"web": {"branch": "b", "pr": "https://github.com/example/web/pull/8"}}`)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-half.json"), `{"key": "nt-half", "status": "awaiting-review", "review": "partial", "repos": {"web": {"branch": "b"}}}`)
	e.Entry(t, "nt-drafts", keyspkg.StatusPROpen, `{}`)
	e.Entry(t, "nt-review", keyspkg.StatusInReview, `{"web": {"branch": "b", "pr": "https://github.com/example/web/pull/9"}}`)
	e.Entry(t, "nt-ended", keyspkg.StatusInReview, `{"web": {"branch": "b", "pr": "https://github.com/example/web/pull/10", "state": "CLOSED"}}`)
	e.Entry(t, "T-9", keyspkg.StatusImplementing, `{}`)
	for _, c := range []struct {
		body   map[string]any
		code   int
		reason string
		detail string
	}{
		{map[string]any{"key": "DEMO-11"}, http.StatusConflict, todoAlready, "DEMO-11 is in To Do already"},
		{map[string]any{"key": "DEMO-12", "dryRun": true}, http.StatusConflict, todoFinished, "DEMO-12 is merged"},
		{map[string]any{"key": "DEMO-13"}, http.StatusConflict, todoFinished, "DEMO-13 is done"},
		{map[string]any{"key": "nt-partial", "force": true}, http.StatusConflict, todoOpenPRs, "nt-partial has open PRs: https://github.com/example/web/pull/7; close them first"},
		{map[string]any{"key": "nt-fresh"}, http.StatusConflict, todoOpenPRs, "nt-fresh has open PRs: https://github.com/example/web/pull/8 (not refreshed yet); close them first"},
		{map[string]any{"key": "nt-half", "dryRun": true}, http.StatusConflict, todoOpenPRs,
			"nt-half was partly approved, and the draft PRs that opens are not recorded yet; refresh once they are"},
		{map[string]any{"key": "nt-drafts"}, http.StatusConflict, todoOpenPRs, "nt-drafts is pr-open with no PR state recorded; refresh, or move it out of In Review first"},
		{map[string]any{"key": "nt-review", "dryRun": true}, http.StatusConflict, todoOpenPRs,
			"nt-review has open PRs: https://github.com/example/web/pull/9 (not refreshed yet); close them first"},
		{map[string]any{"key": "nt-ended", "dryRun": true}, http.StatusOK, "", ""}, // its PRs closed: in review only by its status
		{map[string]any{"key": "T-9"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "DEMO-99"}, http.StatusNotFound, "", ""},
		{map[string]any{"key": "nt-nope"}, http.StatusNotFound, "", ""},
		{map[string]any{"key": "../DEMO-11"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "nt-drafts", "dryRun": "maybe"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "nt-drafts", "force": "maybe"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "nt-drafts", "stopBusy": "maybe"}, http.StatusBadRequest, "", ""},
	} {
		rec := PostTodo(e.TicketEnv, t, c.body)
		if rec.Code != c.code {
			t.Errorf("%v: %d %s, want %d", c.body, rec.Code, rec.Body, c.code)
			continue
		}
		if c.reason != "" {
			if got := testkit.Decode[TodoRefusal](t, rec); got != (TodoRefusal{Reason: c.reason, Detail: c.detail}) {
				t.Errorf("%v: %+v", c.body, got)
			}
		}
	}
	cross := httptest.NewRequest("POST", "/api/tickets/todo?key=nt-fix", nil)
	cross.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, cross)
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-site: %d", rec.Code)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/tickets/todo?key=DEMO-11", nil); rec.Code != http.StatusNotFound { // the static files' GET /
		t.Errorf("GET: %d", rec.Code)
	}

	if err := e.O.LockCLI(context.Background()); err != nil { // as a refresh running holds it
		t.Fatal(err)
	}
	left, cancel := context.WithCancel(context.Background())
	cancel()
	for key, code := range map[string]int{"DEMO-11": http.StatusConflict, "nt-drafts": http.StatusConflict, "T-9": http.StatusBadRequest} {
		req := httptest.NewRequest("POST", "/api/tickets/todo?key="+key, nil).WithContext(left)
		rec := httptest.NewRecorder()
		e.Mux.ServeHTTP(rec, req)
		if rec.Code != code {
			t.Errorf("%s while another command runs: %d %s, want %d", key, rec.Code, rec.Body, code)
		}
	}
	e.Entry(t, "nt-free", keyspkg.StatusImplementing, `{}`)
	req := httptest.NewRequest("POST", "/api/tickets/todo?key=nt-free", nil).WithContext(left)
	rec = httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("a ticket that can go, from a client that left while another command runs: %d %s", rec.Code, rec.Body)
	}
	e.O.UnlockCLI()
	if calls, twg := e.CLICalls(t), e.TwgCalls(t); !slices.Equal(calls, []string{"clean nt-ended --reset --dry-run"}) || len(twg) != 0 {
		t.Errorf("ran: ticket %q, twg %q", calls, twg)
	}
}

// A cleanup the dry run finds blocked is refused without force, changing nothing; with force the
// cleanup runs with --force.
func TestTicketsTodoBlocked(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "DEMO-13", keyspkg.StatusVerifying, `{}`)
	space := e.Space(t, "DEMO-13")
	testkit.WriteFile(t, filepath.Join(e.Root, "progress-DEMO-13"), "")
	blocking := "  web: uncommitted changes in " + space + "/web\n"
	testkit.WriteFile(t, filepath.Join(e.Tickets, ".refuse-DEMO-13"), blocking)

	preview := testkit.Decode[TodoPreview](t, PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-13", "dryRun": true}))
	output := "DEMO-13 clean --reset would:\n  web: remove " + space + "/web (git worktree remove)\n  web: delete branch me/DEMO-13\n" + cleanBlockedBy + "\n" +
		strings.TrimSuffix(blocking, "\n")
	if !preview.OK || len(preview.Steps) != 1 || preview.Steps[0].Output != output {
		t.Fatalf("dry run %+v", preview)
	}
	rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-13"})
	if got := testkit.Decode[TodoRefusal](t, rec); rec.Code != http.StatusConflict || got != (TodoRefusal{Reason: todoBlocked, Detail: output}) {
		t.Errorf("without force: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(e.Root, "progress-DEMO-13")); err != nil || !fsx.IsDir(space) || len(e.TwgCalls(t)) != 1 {
		t.Errorf("a refused run changed things: progress %v, space %v, twg %q", err, fsx.IsDir(space), e.TwgCalls(t))
	}

	rec = PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-13", "force": true})
	got := testkit.Decode[TodoResult](t, rec)
	if cmds := stepCmds(got.Steps); !got.OK || !slices.Equal(cmds, []string{"ticket clean DEMO-13 --reset --dry-run", "twg " + testkit.MoveBackCall("DEMO-13"),
		"ticket clean DEMO-13 --reset --force", "ticket archive DEMO-13"}) || !strings.HasSuffix(got.Steps[2].Output, "backed up in /b/DEMO-13") {
		t.Errorf("forced: %+v", got)
	}
	want := []string{"clean DEMO-13 --reset --dry-run", "clean DEMO-13 --reset --dry-run", "clean DEMO-13 --reset --dry-run", "clean DEMO-13 --reset --force",
		"archive DEMO-13"}
	if calls := e.CLICalls(t); !slices.Equal(calls, want) {
		t.Errorf("ticket calls %q", calls)
	}
}

// A terminal at work is killed only with stopBusy: without, the run is refused, saying what runs, and
// changes nothing. The dry run names it among the busy ones.
func TestTicketsTodoBusy(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "nt-busy", keyspkg.StatusImplementing, `{}`)
	e.Shell(t, "nt-busy-sh-1", "nt-busy", filepath.Base(testkit.TestShell(t)[0]))
	e.Shell(t, "nt-busy-sh-2", "nt-busy", "sleep", testkit.Sleeper...)

	preview := testkit.Decode[TodoPreview](t, PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-busy", "dryRun": true}))
	if !slices.Equal(preview.Sessions, []string{"nt-busy-sh-1", "nt-busy-sh-2"}) || !slices.Equal(preview.Busy, []string{"nt-busy-sh-2"}) || preview.Jira != nil {
		t.Errorf("dry run %+v", preview)
	}
	rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-busy"})
	if got := testkit.Decode[TodoRefusal](t, rec); rec.Code != http.StatusConflict || got != (TodoRefusal{Reason: TodoBusy, Detail: "nt-busy-sh-2 is running sleep"}) {
		t.Errorf("without stopBusy: %d %s", rec.Code, rec.Body)
	}
	if names := e.SessionNames(t); len(names) != 2 {
		t.Errorf("a refused run killed terminals: %v", names)
	}

	rec = PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-busy", "stopBusy": true})
	if got := testkit.Decode[TodoResult](t, rec); !got.OK || !slices.Equal(got.Killed, []string{"nt-busy-sh-1", "nt-busy-sh-2"}) {
		t.Errorf("with stopBusy: %+v", got)
	}
	if names := e.SessionNames(t); len(names) != 0 {
		t.Errorf("terminals left: %v", names)
	}
}

// A step that fails stops the run there, the ticket staying on the board; running again takes up
// where it failed: Jira finds the issue Open already and the cleanup runs.
func TestTicketsTodoAgain(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "DEMO-13", keyspkg.StatusImplementing, `{}`)
	space := e.Space(t, "DEMO-13")
	e.Review(t, space)
	testkit.WriteFile(t, filepath.Join(e.Root, "progress-DEMO-13"), "")
	testkit.WriteFile(t, filepath.Join(e.Tickets, ".fail-DEMO-13"), "ticket: wtg delete DEMO-13 did not finish\n")

	got := testkit.Decode[TodoResult](t, PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-13"}))
	last := got.Steps[len(got.Steps)-1]
	if got.OK || len(got.Steps) != 3 || last != (writes.CLIStep{Cmd: "ticket clean DEMO-13 --reset", ExitCode: 1, Output: "ticket: wtg delete DEMO-13 did not finish"}) {
		t.Fatalf("first run %+v", got)
	}
	if _, err := os.Stat(filepath.Join(e.Tickets, "DEMO-13.json")); err != nil || e.Forgotten(space) || len(e.Journal(t)) != 0 {
		t.Errorf("a failed run went on: entry %v, review forgotten %v, journal %q", err, e.Forgotten(space), e.Journal(t))
	}
	if len(jira.JiraOpsOf(e.Srv).Kick) != 1 {
		t.Error("the issue moved in Jira, but no To Do fetch was asked for")
	}

	if err := os.Remove(filepath.Join(e.Tickets, ".fail-DEMO-13")); err != nil {
		t.Fatal(err)
	}
	reopened := e.Reopened(t)
	before := len(testkit.Invocations(t, e.TwgLog))
	got = testkit.Decode[TodoResult](t, PostTodo(e.TicketEnv, t, map[string]any{"key": "DEMO-13"}))
	if !got.OK || len(got.Steps) != 4 || got.Steps[1] != (writes.CLIStep{Cmd: "twg " + testkit.StatusCall("DEMO-13"), Output: "DEMO-13 is " + reopened + " in Jira already; left as it is"}) {
		t.Errorf("second run %+v", got)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.TwgLog)[before:]); !slices.Equal(calls, []string{testkit.StatusCall("DEMO-13")}) {
		t.Errorf("second run's twg calls %q", calls)
	}
	if !e.Forgotten(space) || !slices.Equal(e.Journal(t), []string{todoLine("DEMO-13")}) {
		t.Errorf("after the second run: review forgotten %v, journal %q", e.Forgotten(space), e.Journal(t))
	}
	if kept := setAside(t, filepath.Join(e.Tickets, ticketBackups, "DEMO-13-review-20261019-120000.json")); len(kept.Comments) != 1 || len(got.Notes) != 1 {
		t.Errorf("the review set aside %+v, notes %q", kept, got.Notes)
	}
}

// When Jira will not move the issue back to the workflow's reopen status (twg's stand-in's own), the
// run stops there: its terminals, space and ledger entry stay. The dry run tells why ahead.
func TestTicketsTodoJiraRefuses(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name, key, file string
		why             string
		preview         jira.JiraBack
	}{
		{"done in Jira", "DEMO-13", "done-DEMO-13", "DEMO-13 is Done in Jira; not moving it back",
			jira.JiraBack{Status: "Done", Category: config.CategoryDone, Error: "DEMO-13 is Done in Jira; not moving it back"}},
		{"no transition back", "DEMO-14", "progress-DEMO-14", "no transition back to %s for DEMO-14; it offers Won't Do, Done",
			jira.JiraBack{Status: "In Progress", Category: "indeterminate", Moves: true}},
		{"unknown in Jira", "DEMO-15", "", "twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it.",
			jira.JiraBack{Error: "twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it."}},
	} {
		t.Run(c.name, func(t *testing.T) {
			e := reviewpkg.NewTodoEnv(t)
			why := c.why
			if strings.Contains(why, "%s") {
				reopened := e.Reopened(t)
				e.Srv.Cfg.JiraWorkflow.ReopenStatuses = []string{reopened}
				why = fmt.Sprintf(why, reopened)
			}
			e.Entry(t, c.key, keyspkg.StatusResearch, `{}`)
			space := e.Space(t, c.key)
			if c.file != "" {
				testkit.WriteFile(t, filepath.Join(e.Root, c.file), "")
			}
			e.Shell(t, c.key+"-sh-1", c.key, filepath.Base(testkit.TestShell(t)[0]))
			if got := testkit.Decode[TodoPreview](t, PostTodo(e.TicketEnv, t, map[string]any{"key": c.key, "dryRun": true})); got.Jira == nil || *got.Jira != c.preview {
				t.Errorf("dry run's jira %+v, want %+v", got.Jira, c.preview)
			}
			got := testkit.Decode[TodoResult](t, PostTodo(e.TicketEnv, t, map[string]any{"key": c.key}))
			if got.OK || len(got.Steps) != 2 || got.Steps[1].ExitCode != 1 || got.Steps[1].Output != why || len(got.Killed) != 0 {
				t.Errorf("run %+v", got)
			}
			if _, err := os.Stat(filepath.Join(e.Tickets, c.key+".json")); err != nil || !fsx.IsDir(space) || len(e.SessionNames(t)) != 1 {
				t.Errorf("left: entry %v, space %v, sessions %v", err, fsx.IsDir(space), e.SessionNames(t))
			}
			if calls := e.CLICalls(t); !slices.Equal(calls, []string{"clean " + c.key + " --reset --dry-run", "clean " + c.key + " --reset --dry-run"}) {
				t.Errorf("ticket calls %q", calls)
			}
		})
	}
}

// A run holds the ticket's submit slot: it is refused while a submit, review round or close-out holds
// it, and a submit meanwhile is turned away. A dry run takes no slot.
func TestTicketsTodoHoldsTheSubmitSlot(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "nt-slot", keyspkg.StatusImplementing, `{}`)
	if held, free := e.O.ClaimSubmit("nt-slot", "a submit of nt-slot is running"); !free {
		t.Fatalf("held: %s", held)
	}
	rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-slot"})
	if got := testkit.Decode[TodoRefusal](t, rec); rec.Code != http.StatusConflict || got != (TodoRefusal{Reason: todoSubmitting, Detail: "a submit of nt-slot is running"}) {
		t.Errorf("while a submit runs: %d %s", rec.Code, rec.Body)
	}
	if rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-slot", "dryRun": true}); rec.Code != http.StatusOK {
		t.Errorf("a dry run while a submit runs: %d %s", rec.Code, rec.Body)
	}
	e.O.ReleaseSubmit("nt-slot")

	let := testkit.HoldCLI(t, e.Tickets, "clean nt-slot --reset --dry-run")
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		data, _ := json.Marshal(map[string]any{"key": "nt-slot"})
		req := httptest.NewRequest("POST", "/api/tickets/todo", strings.NewReader(string(data)))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.Mux.ServeHTTP(rec, req)
		done <- rec
	}()
	if !testkit.Eventually(30*time.Second, func() bool { return len(e.CLICalls(t)) == 2 }) {
		t.Fatal("the run never started")
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/tickets/submit", map[string]any{"key": "nt-slot", "fresh": true})
	if got := testkit.Decode[tickettool.SubmitConflict](t, rec); rec.Code != http.StatusConflict || got.Reason != "submitting" || got.Detail != "nt-slot is going back to To Do" {
		t.Errorf("a submit during the run: %d %s", rec.Code, rec.Body)
	}
	let("clean nt-slot --reset --dry-run")
	select {
	case rec := <-done:
		if got := testkit.Decode[TodoResult](t, rec); !got.OK {
			t.Errorf("run %+v", got)
		}
	case <-time.After(time.Minute):
		t.Fatal("the run did not end")
	}
	if held, free := e.O.ClaimSubmit("nt-slot", "a submit"); !free {
		t.Errorf("the run kept the submit slot: %s", held)
	}
}

// What fails once the ticket is back in To Do fails nothing: the answer notes it.
func TestTicketsTodoNotes(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "nt-notes", keyspkg.StatusResearch, `{}`)
	space := filepath.Join(e.Spaces, "nt-notes")
	testkit.WriteFile(t, filepath.Join(e.Rv.File(space), "x"), "") // a directory where the review's file goes
	testkit.WriteFile(t, filepath.Join(e.Root, "cfg", journal.JournalDirName), "")
	got := testkit.Decode[TodoResult](t, PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-notes"}))
	if !got.OK || len(got.Warnings) != 2 || !strings.HasPrefix(got.Warnings[0], "cannot forget the review of ~/ws/nt-notes: ") ||
		!strings.HasPrefix(got.Warnings[1], "cannot write to the journal: ") {
		t.Errorf("run %+v", got)
	}
	if _, tickets := ticketEnvDashboard(e.TicketEnv, t); tickets["nt-notes"] == nil || tickets["nt-notes"].Status != keyspkg.StatusTodo {
		t.Errorf("nt-notes is %+v", tickets["nt-notes"])
	}
}

// A terminal that is not the ticket's but works in its space, such as one of another workspace that
// moved into it, ends with the space too, and like the ticket's own only with stopBusy while at work:
// the dry run names it among the terminals, as working in the space, and among the busy ones.
func TestTicketsTodoInSpace(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "nt-moved", keyspkg.StatusImplementing, `{}`)
	space := e.Space(t, "nt-moved")
	tags := [][2]string{{"@cb_ticket", "nt-other"}, {"@cb_kind", keyspkg.SessionShell}, {"@cb_workspace", filepath.Join(e.Spaces, "nt-other")}}
	if err := e.Tc.NewSession(terminalpkg.NewSessionCmd{Name: "nt-other-sh-1", Dir: filepath.Join(space, "web"), Cols: 80, Rows: 24, Argv: testkit.Sleeper, Tags: tags, KeepDead: true}); err != nil {
		t.Fatal(err)
	}
	if !testkit.Eventually(10*time.Second, func() bool {
		out, _ := e.Tc.Run([]string{"display-message", "-p", "-t", terminalpkg.TargetPane("nt-other-sh-1"), "#{pane_current_command}"})
		return strings.TrimSpace(out) == "sleep"
	}) {
		t.Fatal("nt-other-sh-1 never ran sleep")
	}

	preview := testkit.Decode[TodoPreview](t, PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-moved", "dryRun": true}))
	if one := []string{"nt-other-sh-1"}; !slices.Equal(preview.Sessions, one) || !slices.Equal(preview.InSpace, one) || !slices.Equal(preview.Busy, one) {
		t.Errorf("dry run %+v", preview)
	}
	rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-moved"})
	if got := testkit.Decode[TodoRefusal](t, rec); rec.Code != http.StatusConflict || got != (TodoRefusal{Reason: TodoBusy, Detail: "nt-other-sh-1 is running sleep"}) {
		t.Errorf("without stopBusy: %d %s", rec.Code, rec.Body)
	}
	rec = PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-moved", "stopBusy": true})
	if got := testkit.Decode[TodoResult](t, rec); !got.OK || !slices.Equal(got.Killed, []string{"nt-other-sh-1"}) || fsx.IsDir(space) {
		t.Errorf("with stopBusy: %+v, space %v", got, fsx.IsDir(space))
	}
}

// forget sets aside a review that holds comments or rounds, drafts never sent too, and the file of
// one that does not parse, before it drops it; an empty one just goes, and one it cannot set aside
// stays as it is.
func TestReviewsForget(t *testing.T) {
	t.Parallel()
	e := reviewpkg.NewTodoEnv(t)
	drafted, empty, broken, stuck := filepath.Join(e.Spaces, "nt-a"), filepath.Join(e.Spaces, "nt-b"), filepath.Join(e.Spaces, "nt-c"), filepath.Join(e.Spaces, "nt-d")
	put := func(ws string, comments []reviewpkg.ReviewComment) {
		e.Rv.Mu.Lock()
		defer e.Rv.Mu.Unlock()
		r := e.Rv.Fresh(ws)
		r.Comments = comments
		if err := e.Rv.Put(r); err != nil {
			t.Fatal(err)
		}
	}
	draft := []reviewpkg.ReviewComment{{ID: "d1", File: "web/README", Side: github.SideNew, Start: 1, End: 1, Anchor: "x", Body: "not sent yet", Status: reviewpkg.ReviewDraft}}
	put(drafted, draft)
	put(empty, nil)
	put(stuck, draft)
	testkit.WriteFile(t, e.Rv.File(broken), "{not json")
	aside := func(name string) string { return filepath.Join(e.Root, "aside", name+".json") }

	if kept, err := e.Rv.Forget(drafted, aside("a")); err != nil || !kept || setAside(t, aside("a")).Comments[0].Body != "not sent yet" || !e.Forgotten(drafted) {
		t.Errorf("drafts: kept %v, %v", kept, err)
	}
	if kept, err := e.Rv.Forget(empty, aside("b")); err != nil || kept || !e.Forgotten(empty) {
		t.Errorf("empty: kept %v, %v", kept, err)
	}
	if _, err := os.Stat(aside("b")); !os.IsNotExist(err) {
		t.Errorf("an empty review was set aside: %v", err)
	}
	if kept, err := e.Rv.Forget(broken, aside("c")); err != nil || !kept || testkit.ReadString(t, aside("c")) != "{not json" || !e.Forgotten(broken) {
		t.Errorf("broken: kept %v, %v", kept, err)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "blocked"), "a file where the folder goes")
	if kept, err := e.Rv.Forget(stuck, filepath.Join(e.Root, "blocked", "d.json")); err == nil || kept || e.Forgotten(stuck) {
		t.Errorf("unwritable: kept %v, %v; the review must stay", kept, err)
	}
}
