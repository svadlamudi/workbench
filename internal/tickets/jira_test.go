//go:build darwin || linux

package tickets

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	boardpkg "github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// lanes reads GET /api/dashboard's To Do lane and untracked work, from one poll.
func ticketEnvLanes(e *jira.TicketEnv, t *testing.T) (*jira.JiraTodo, *untrackedWork) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	body := testkit.Decode[struct {
		Todo      *jira.JiraTodo `json:"todo"`
		Untracked *untrackedWork `json:"untracked"`
	}](t, rec)
	return body.Todo, body.Untracked
}

// The untracked work the board's chip lists comes from the To Do lane's fetch the lane comes from: the
// lane's issues Jira has in progress, so none in the ledger or on the board, with the fetch's time,
// each of them on the lane as well. A failed fetch keeps them as the lane keeps its issues, and the
// ticket tool's own .jira-untracked.json is never read.
func TestJiraUntrackedSharesTheTodoFetch(t *testing.T) {
	t.Parallel()
	e, _ := jira.NewExampleJiraEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-10.json"), `{"key": "DEMO-10", "status": "research"}`)
	testkit.WriteFile(t, filepath.Join(e.Tickets, ".jira-untracked.json"),
		`{"checked": "2026-10-15T11:59:30Z", "issues": [{"key": "DEMO-50", "status": "In Progress", "updated": "2026-10-14", "summary": "Only the CLI saw it"}]}`)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	jira.JiraOpsOf(e.Srv).Now = func() time.Time { return clock }
	if todo, untracked := ticketEnvLanes(e, t); todo != nil || untracked != nil {
		t.Fatalf("before the first fetch: todo %+v, untracked %+v", todo, untracked)
	}

	if err := jira.JiraOpsOf(e.Srv).FetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := &untrackedWork{Checked: "2026-10-15T12:00:00Z", Issues: []jira.TodoIssue{{Key: "DEMO-12", Summary: "Fix the button", Status: "In Progress",
		Category: jira.CategoryInProgress, Priority: "Medium", Type: "Bug", Updated: "2026-10-13T08:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-12"}}}
	todo, untracked := ticketEnvLanes(e, t)
	if !reflect.DeepEqual(untracked, want) { // DEMO-10, in progress too, is in the ledger; DEMO-11 and DEMO-13 are Open
		t.Fatalf("untracked:\n%+v\nwant:\n%+v", untracked, want)
	}
	for _, i := range untracked.Issues {
		if !slices.ContainsFunc(todo.Issues, func(l jira.TodoIssue) bool { return reflect.DeepEqual(l, i) }) || todo.Checked != untracked.Checked {
			t.Errorf("%s is untracked as of %s, but the lane as of %s is %v", i.Key, untracked.Checked, todo.Checked, jira.TodoKeys(todo))
		}
	}
	onBoard := untrackedIn(TicketOpsOf(e.Srv).todo(nil, []*boardpkg.DashTicket{{Key: "DEMO-12"}}), nil, e.Srv.Cfg.EffectiveJiraWorkflow())
	if slices.ContainsFunc(onBoard.Issues, func(i jira.TodoIssue) bool { return i.Key == "DEMO-12" }) {
		t.Errorf("DEMO-12 on the board is untracked: %+v", onBoard.Issues)
	}

	testkit.WriteFile(t, filepath.Join(e.Root, "fail-query"), "")
	clock = clock.Add(time.Hour)
	if err := jira.JiraOpsOf(e.Srv).FetchTodo(context.Background()); err == nil {
		t.Fatal("the failed fetch reported no error")
	}
	if _, kept := ticketEnvLanes(e, t); !reflect.DeepEqual(kept, want) {
		t.Errorf("after a failed fetch:\n%+v\nwant:\n%+v", kept, want)
	}
}

func TestJiraTodo(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewExampleJiraEnv(t)
	jira.JiraOpsOf(e.Srv).CachePath = filepath.Join(e.Root, "cache", "todo.json")
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-10.json"), `{"key": "DEMO-10", "status": "research"}`)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	jira.JiraOpsOf(e.Srv).Now = func() time.Time { return clock }
	if todo := todoOf(e, t); todo != nil {
		t.Fatalf("todo before the first fetch = %+v", todo)
	}

	if err := jira.JiraOpsOf(e.Srv).FetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	wantCall := "jira workitem query --jql " + testkit.ExampleJiraTodoJQL + " --fields " + jira.TodoFields + "," + testkit.ExampleEpicLinkField + " -n 100 -o json"
	if calls := testkit.Joined(testkit.Invocations(t, twgLog)); !slices.Equal(calls, []string{wantCall}) {
		t.Errorf("twg calls: %q", calls)
	}
	want := &jira.JiraTodo{Checked: "2026-10-15T12:00:00Z", OK: true, Issues: []jira.TodoIssue{
		{Key: "DEMO-11", Summary: "Add the widget", Status: "Open", Category: "new", Priority: "High", Type: "Story",
			Created: "2026-09-28T14:15:00Z", Updated: "2026-10-14T14:27:13Z", URL: "https://example.atlassian.net/browse/DEMO-11"},
		{Key: "DEMO-12", Summary: "Fix the button", Status: "In Progress", Category: "indeterminate", Priority: "Medium", Type: "Bug",
			Updated: "2026-10-13T08:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-12"},
		{Key: "DEMO-13", Summary: "Write the docs", Status: "Open", Category: "new", Priority: "Low", Type: "Subtask",
			Updated: "2026-03-10T11:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-13"},
	}}
	if got := todoOf(e, t); !reflect.DeepEqual(got, want) { // DEMO-10 is in the ledger
		t.Fatalf("todo:\n%+v\nwant:\n%+v", got, want)
	}
	board := TicketOpsOf(e.Srv).todo(nil, []*boardpkg.DashTicket{{Key: "DEMO-12"}})
	if keys := jira.TodoKeys(board); !slices.Equal(keys, []string{"DEMO-11", "DEMO-10", "DEMO-13"}) {
		t.Errorf("without the board's tickets: %v", keys)
	}

	// A failed fetch keeps the last good issues, marked with the error.
	testkit.WriteFile(t, filepath.Join(e.Root, "fail-query"), "")
	clock = clock.Add(time.Hour)
	if err := jira.JiraOpsOf(e.Srv).FetchTodo(context.Background()); err == nil {
		t.Fatal("the failed fetch reported no error")
	}
	failed := todoOf(e, t)
	if failed.OK || failed.Error != "twg jira workitem query: twg: the token expired" || failed.Checked != want.Checked ||
		!reflect.DeepEqual(failed.Issues, want.Issues) {
		t.Errorf("after a failed fetch: %+v", failed)
	}

	// The last good list survives a restart in the cache file.
	o := newTicketOps(e.Srv)
	o.Jira.CachePath, o.Jira.AutoFetch = jira.JiraOpsOf(e.Srv).CachePath, false
	o.Jira.Start()
	cached := o.Jira.TodoWithout(nil)
	if cached == nil || !cached.OK || cached.Checked != want.Checked || len(cached.Issues) != 4 {
		t.Errorf("from the cache: %+v", cached)
	}
	if fi, err := os.Stat(o.Jira.CachePath); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("cache file: %v, %v", fi, err)
	}
}

func TestJiraTodoOnRefresh(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewExampleJiraEnv(t)
	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if got := ticketEnvWaitRefresh(e, t); !got.OK {
		t.Errorf("refresh = %+v", got)
	}
	if calls := testkit.Invocations(t, twgLog); len(calls) != 1 || !slices.Contains(calls[0], "query") {
		t.Errorf("twg calls: %q", testkit.Joined(calls))
	}
	if todo := todoOf(e, t); todo == nil || !todo.OK || len(todo.Issues) != 4 {
		t.Errorf("todo after the refresh: %+v", todo)
	}
}

// A server built in a test, without twg_cli, never runs twg: not for the To Do lane, a refresh, an
// issue, a search or Assign to me, which answer 503.
func TestJiraNeedsTwg(t *testing.T) {
	t.Parallel()
	e := jira.NewTicketEnv(t)
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), "#!/bin/sh\ntouch "+textx.DashQuote(filepath.Join(e.Root, "ran"))+"\n")
	if todo := todoOf(e, t); todo != nil {
		t.Errorf("todo = %+v", todo)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	ticketEnvWaitRefresh(e, t)
	rec := testkit.Call(t, e.Mux, "GET", "/api/jira/issue?key=DEMO-11", nil)
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "twg_cli") {
		t.Errorf("issue: %d %s", rec.Code, rec.Body)
	}
	for _, req := range []struct {
		method, target string
		body           any
	}{{"GET", testkit.SearchFor("widget"), nil}, {"POST", "/api/jira/assign", map[string]any{"key": "DEMO-11"}}} {
		if rec := testkit.Call(t, e.Mux, req.method, req.target, req.body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "twg_cli") {
			t.Errorf("%s %s: %d %s", req.method, req.target, rec.Code, rec.Body)
		}
	}
	if _, err := os.Stat(filepath.Join(e.Root, "ran")); err == nil {
		t.Error("twg ran")
	}
}

// A server configured from a file whose start found no twg on the login PATH has Jira off: it starts
// no fetch of the To Do lane, its refresh reads no Jira, and the Jira routes answer as Jira off, naming
// the fix, twg never run.
func TestJiraOffWhereTwgIsMissing(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewExampleJiraEnv(t)
	e.Srv.Cfg.TwgCLI = ""
	terminal.SetConfig(t, e.Srv, func(c *config.Config) {
		c.Path, c.Tools = filepath.Join(e.Root, "cfg", "config.json"), &config.ToolsFound{GH: true}
	})
	jira.JiraOpsOf(e.Srv).AutoFetch = true
	if todo := todoOf(e, t); todo != nil {
		t.Errorf("todo = %+v", todo)
	}
	started := true
	jira.JiraOpsOf(e.Srv).Once.Do(func() { started = false })
	if started {
		t.Error("the To Do lane's fetches started")
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	ticketEnvWaitRefresh(e, t)
	for _, req := range []struct {
		method, target string
		body           any
		code           int
	}{
		{"GET", testkit.SearchFor("widget"), nil, http.StatusServiceUnavailable},
		{"POST", "/api/jira/assign", map[string]any{"key": "DEMO-11"}, http.StatusServiceUnavailable},
		{"GET", "/api/jira/issue?key=DEMO-11", nil, http.StatusBadGateway},
	} {
		if rec := testkit.Call(t, e.Mux, req.method, req.target, req.body); rec.Code != req.code || strings.TrimSpace(rec.Body.String()) != jira.ErrJiraOff.Error() {
			t.Errorf("%s %s: %d %s", req.method, req.target, rec.Code, rec.Body)
		}
	}
	if calls := testkit.Invocations(t, twgLog); len(calls) != 0 {
		t.Errorf("twg ran: %q", testkit.Joined(calls))
	}
}

// GET /api/dashboard tells the start dialog whether Move to In Progress sets a team.
func TestDashboardJiraTeam(t *testing.T) {
	t.Parallel()
	e := jira.NewTicketEnv(t)
	team := func() bool {
		return testkit.Decode[struct {
			JiraTeam bool `json:"jiraTeam"`
		}](t, testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil)).JiraTeam
	}
	if team() {
		t.Error("jiraTeam without jira_team")
	}
	e.Srv.Cfg.JiraTeam = "00000000-0000-4000-8000-000000000001"
	if !team() {
		t.Error("no jiraTeam with jira_team set")
	}
}

// todoOf is the To Do lane GET /api/dashboard shows.
func todoOf(e *jira.TicketEnv, t *testing.T) *jira.JiraTodo {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	return testkit.Decode[struct {
		Todo *jira.JiraTodo `json:"todo"`
	}](t, rec).Todo
}
