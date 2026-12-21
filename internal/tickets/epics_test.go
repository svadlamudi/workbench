//go:build darwin || linux

package tickets

import (
	"context"
	"fmt"
	"maps"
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
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// jiraWarnings are a refresh's warnings of the epics.
func jiraWarnings(r *TicketRefresh) []string {
	return slices.DeleteFunc(slices.Clone(r.Warnings), func(w string) bool { return !strings.HasPrefix(w, "Jira ") })
}

func ticketEnvRefreshNow(e *jira.TicketEnv, t *testing.T) *TicketRefresh {
	t.Helper()
	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	r := ticketEnvWaitRefresh(e, t)
	if !r.OK {
		t.Fatalf("refresh = %+v", r)
	}
	return r
}

// wantEpics are the epics of NewEpicEnv's board as fetched at clock, each child marked yours or not
// as mine has it, and left unmarked where mine has no word of it.
func wantEpics(clock string, mine map[string]bool) []*jira.DashEpic {
	exports := &boardpkg.IssueParent{Key: "DEMO-2", Summary: "Exports", Type: "Epic"}
	child := func(key, summary, status, category, typ, assignee, account string, onBoard bool, parent *boardpkg.IssueParent) jira.EpicChild {
		c := jira.EpicChild{Key: key, Summary: summary, Status: status, Category: category, Type: typ, Assignee: assignee, Account: account,
			URL: testkit.ExampleBrowse + key, OnBoard: onBoard, Parent: parent}
		if m, ok := mine[key]; ok {
			c.Mine = &m
		}
		return c
	}
	return []*jira.DashEpic{
		{Key: "DEMO-1", Summary: "Widgets", Status: "In Progress", Category: "indeterminate", URL: testkit.ExampleBrowse + "DEMO-1", Children: []jira.EpicChild{
			child("DEMO-30", "Widget API", "In Progress", "indeterminate", "Story", "Ada Example", "a-1", true, boardpkg.Widgets),
			child("DEMO-11", "Add the widget", "Open", "new", "Story", "Ada Example", "a-1", false, boardpkg.Widgets),
			child("DEMO-32", "Widget UI", "To Do", "new", "Story", "", "", false, boardpkg.Widgets),
			child("DEMO-33", "Widget metrics", "In Progress", "indeterminate", "Task", "Grace Example", "a-2", false, boardpkg.Widgets),
		}, Total: 6, Done: 2, Fetched: clock},
		{Key: "DEMO-2", Summary: "Exports", Status: "To Do", Category: "new", URL: testkit.ExampleBrowse + "DEMO-2", Children: []jira.EpicChild{
			child("DEMO-50", "CSV export", "To Do", "new", "Story", "", "", false, exports),
		}, Total: 1, Fetched: clock},
		{Key: "DEMO-9", Summary: "Legacy reports", Status: "In Progress", Category: "indeterminate", URL: testkit.ExampleBrowse + "DEMO-9", Children: []jira.EpicChild{
			child("DEMO-40", "Export the legacy report", "In Review", "indeterminate", "Story", "Ada Example", "", true, boardpkg.Reports),
			child("DEMO-42", "Report filters", "To Do", "new", "Story", "", "", false, boardpkg.Reports),
		}, Total: 3, Done: 1, Fetched: clock},
	}
}

// The children nobody has, which are no one's whether your account is known or not.
var unassignedChildren = map[string]bool{"DEMO-32": false, "DEMO-50": false, "DEMO-42": false}

// A refresh reads the places of the ledger's Jira keys, then the stories of sub-tasks and the epics
// of Epic Links, then the children of each epic, then your account: GET /api/dashboard gives each
// ticket and To Do issue its parent, and lists their epics, each child marked yours or not by its
// assignee's account. The board itself never runs twg, and the epics survive a restart in the
// cache, their children marked again once your account is read again.
func TestEpics(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewEpicEnv(t)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	jira.JiraOpsOf(e.Srv).Now = func() time.Time { return clock }
	if got := epicsView(e, t); got.Epics != nil || got.types()["DEMO-30"] != "" {
		t.Fatalf("epics before the first read = %+v, types %v", got.Epics, got.types())
	}
	if calls := testkit.Invocations(t, twgLog); len(calls) != 0 {
		t.Fatalf("the dashboard ran twg: %q", testkit.Joined(calls))
	}

	if warns := jiraWarnings(ticketEnvRefreshNow(e, t)); len(warns) != 0 {
		t.Errorf("warnings: %q", warns)
	}
	calls := testkit.Joined(testkit.Invocations(t, twgLog))
	link := "," + testkit.ExampleEpicLinkField
	wantCalls := []string{
		"jira workitem query --jql " + testkit.ExampleJiraTodoJQL + " --fields " + jira.TodoFields + link + " -n 100 -o json",
		"jira workitem get DEMO-30 DEMO-31 DEMO-40 --fields " + jira.TreeFields + link + " -o json", // T-1 is no Jira key
		"jira workitem get DEMO-32 DEMO-9 --fields " + jira.TreeFields + link + " -o json",
	}
	var wantQueries []string
	for _, key := range []string{"DEMO-1", "DEMO-2", "DEMO-9"} {
		open, done := jira.EpicJQL(key, false)
		wantQueries = append(wantQueries, "jira workitem query --jql "+open+" --fields "+jira.ChildFields+link+" -n 50 -o json",
			"jira workitem query --jql "+done+" --fields status -n 100 -o json")
	}
	if len(calls) != len(wantCalls)+len(wantQueries)+1 || !slices.Equal(calls[:len(wantCalls)], wantCalls) || calls[len(calls)-1] != testkit.WhoamiCall {
		t.Fatalf("twg calls:\n%s\nwant first:\n%s\nand last %s", strings.Join(calls, "\n"), strings.Join(wantCalls, "\n"), testkit.WhoamiCall)
	}
	queries := slices.Sorted(slices.Values(calls[len(wantCalls) : len(calls)-1]))
	slices.Sort(wantQueries)
	if !slices.Equal(queries, wantQueries) {
		t.Errorf("children queries:\n%s\nwant:\n%s", strings.Join(queries, "\n"), strings.Join(wantQueries, "\n"))
	}

	got := epicsView(e, t)
	wantParents := map[string]*boardpkg.IssueParent{
		"DEMO-30": boardpkg.Widgets, "DEMO-31": boardpkg.WidgetUI, "DEMO-40": boardpkg.Reports, "T-1": nil, "T-2": nil, "T-3": nil, "T-4": nil, "T-5": nil, "nt-notes": nil,
		"todo DEMO-11": boardpkg.Widgets, "todo DEMO-13": boardpkg.WidgetUI, "todo DEMO-2": nil, "todo DEMO-12": nil,
	}
	if parents := got.parents(); !reflect.DeepEqual(parents, wantParents) {
		t.Errorf("parents:\n%s\nwant:\n%s", parentsString(parents), parentsString(wantParents))
	}
	// Each ticket's own type, which the read of its parent brings; none for keys Jira has not.
	wantTypes := map[string]string{"DEMO-30": "Story", "DEMO-31": "Subtask", "DEMO-40": "Story", "T-1": "", "T-2": "", "T-3": "", "T-4": "", "T-5": "", "nt-notes": ""}
	if types := got.types(); !reflect.DeepEqual(types, wantTypes) {
		t.Errorf("types = %v\nwant %v", types, wantTypes)
	}
	yourChildren := maps.Clone(unassignedChildren)
	maps.Copy(yourChildren, map[string]bool{"DEMO-30": true, "DEMO-11": true, "DEMO-33": false}) // DEMO-40's assignee has no account to tell by
	want := wantEpics("2026-10-15T12:00:00Z", yourChildren)
	if !reflect.DeepEqual(got.Epics, want) {
		t.Errorf("epics:\n%s\nwant:\n%s", epicsString(got.Epics), epicsString(want))
	}
	if n := len(testkit.Invocations(t, twgLog)); n != len(calls) {
		t.Errorf("the dashboard ran twg: %d calls", n-len(calls))
	}

	// The board's raw JSON names what the frontend reads.
	raw := testkit.Call(t, e.Mux, "GET", "/api/dashboard?days=3650", nil).Body.String()
	for _, part := range []string{`"parent":{"key":"DEMO-32","summary":"Widget UI","type":"Story","epic":{"key":"DEMO-1","summary":"Widgets"}},"type":"Subtask"`,
		`"parent":{"key":"DEMO-1","summary":"Widgets","type":"Epic","epic":null},"type":"Story"`, `"assignee":"Grace Example","account":"a-2","mine":false`,
		`"assignee":"Ada Example","account":"a-1","mine":true`, `"onBoard":true`,
		`"total":6,"done":2,"fetched":"2026-10-15T12:00:00Z"`, `"parent":null,"type":""`} {
		if !strings.Contains(raw, part) {
			t.Errorf("the payload lacks %s", part)
		}
	}

	// The cache keeps them for a restart, which reads them without twg.
	if fi, err := os.Stat(jira.JiraOpsOf(e.Srv).TreePath); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("cache file: %v, %v", fi, err)
	}
	o := newTicketOps(e.Srv)
	o.Jira.CachePath, o.Jira.TreePath, o.Jira.AutoFetch = jira.JiraOpsOf(e.Srv).CachePath, jira.JiraOpsOf(e.Srv).TreePath, false
	o.Jira.Start()
	var l ledgerpkg.Ledger
	board := []*boardpkg.DashTicket{{Key: "DEMO-30"}, {Key: "DEMO-31"}, {Key: "DEMO-40"}}
	want = wantEpics("2026-10-15T12:00:00Z", unassignedChildren)
	if cached := o.Jira.EpicsFor(l.Read(e.Tickets), board, o.Jira.TodoWithout(nil)); !reflect.DeepEqual(cached, want) ||
		!reflect.DeepEqual(board[1].Parent, boardpkg.WidgetUI) || board[1].Type != "Subtask" {
		t.Errorf("from the cache:\n%s\nDEMO-31 a %q", epicsString(cached), board[1].Type)
	}
	if n := len(testkit.Invocations(t, twgLog)); n != len(calls) {
		t.Errorf("the restart ran twg: %d calls", n-len(calls))
	}
}

// Without jira_fields.epic_link an issue's epic is its parent alone: no read asks for an Epic Link
// field, and an issue whose epic only its Epic Link names has none.
func TestEpicsWithoutEpicLink(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewEpicEnv(t)
	e.Srv.Cfg.JiraFields = &config.JiraFieldsConfig{Team: testkit.ExampleTeamField}
	ticketEnvRefreshNow(e, t)
	for _, c := range testkit.Invocations(t, twgLog) {
		if slices.ContainsFunc(c, func(arg string) bool { return strings.Contains(arg, "customfield_") }) {
			t.Errorf("a read asks for a custom field: %q", c)
		}
	}
	got := epicsView(e, t)
	if p := got.parents()["DEMO-40"]; p != nil {
		t.Errorf("DEMO-40, of an epic by its Epic Link alone: %s", parentString(p))
	}
	var keys []string
	for _, ep := range got.Epics {
		keys = append(keys, ep.Key)
	}
	if !slices.Equal(keys, []string{"DEMO-1", "DEMO-2"}) {
		t.Errorf("epics %q", keys)
	}
	tr := &jira.JiraTree{Nodes: map[string]*jira.JiraNode{}}
	for _, i := range jira.FixtureIssues(t, "DEMO-40") {
		jira.Learn(tr.Nodes, i, "")
	}
	if p := tr.ParentOf("DEMO-40"); p != nil || len(tr.Nodes) != 1 {
		t.Errorf("learned without an Epic Link field: %s, %d nodes", parentString(p), len(tr.Nodes))
	}
}

// What twg cannot read becomes a warning of the refresh, and the board keeps what it read before.
func TestEpicsFailuresAreWarnings(t *testing.T) {
	t.Parallel()
	e, _ := jira.NewEpicEnv(t)
	ticketEnvRefreshNow(e, t)
	before := epicsView(e, t)

	testkit.WriteFile(t, filepath.Join(e.Root, "fail-children"), "")
	r := ticketEnvRefreshNow(e, t)
	down := "twg jira workitem query: twg: Jira is down"
	if warns := jiraWarnings(r); !slices.Equal(warns, []string{"Jira children of DEMO-2: " + down, "Jira children of DEMO-1: " + down, "Jira children of DEMO-9: " + down}) {
		t.Errorf("warnings: %q", warns)
	}
	got := epicsView(e, t)
	for i, ep := range got.Epics {
		if was := before.Epics[i]; ep.Error != down || !reflect.DeepEqual(ep.Children, was.Children) || ep.Fetched != was.Fetched || ep.Total != was.Total {
			t.Errorf("%s after a failed fetch: %+v", ep.Key, ep)
		}
	}

	if err := os.Remove(filepath.Join(e.Root, "fail-children")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "fail-get"), "")
	r = ticketEnvRefreshNow(e, t)
	if warns := jiraWarnings(r); !slices.Equal(warns, []string{"Jira parents: twg jira workitem get: twg: the token expired"}) {
		t.Errorf("warnings: %q", warns)
	}
	if got := epicsView(e, t); !reflect.DeepEqual(got.parents(), before.parents()) || got.Epics[0].Error != "" {
		t.Errorf("after a failed read:\n%s", parentsString(got.parents()))
	}
}

// A ticket the board shows before its place was read takes the epic it is a child of, and its type
// as that child, and is read in the background, once: the build runs no twg itself.
func TestEpicsShownKey(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewEpicEnv(t)
	ticketEnvRefreshNow(e, t)
	select {
	case <-jira.JiraOpsOf(e.Srv).TreeKick:
	default:
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-33.json"), `{"key": "DEMO-33", "status": "research"}`)
	before := len(testkit.Invocations(t, twgLog))
	got := epicsView(e, t)
	if p := got.parents()["DEMO-33"]; !reflect.DeepEqual(p, boardpkg.Widgets) || !got.Epics[0].Children[3].OnBoard || got.types()["DEMO-33"] != "Task" {
		t.Errorf("DEMO-33 before it was read: %+v, a %q; DEMO-1's children %+v", p, got.types()["DEMO-33"], got.Epics[0].Children)
	}
	if n := len(testkit.Invocations(t, twgLog)); n != before {
		t.Fatalf("the dashboard ran twg: %d calls", n-before)
	}
	if len(jira.JiraOpsOf(e.Srv).TreeKick) != 1 || !reflect.DeepEqual(jira.JiraOpsOf(e.Srv).Pending, map[string]bool{"DEMO-33": true}) {
		t.Fatalf("not handed to the background fetcher: %v", jira.JiraOpsOf(e.Srv).Pending)
	}
	<-jira.JiraOpsOf(e.Srv).TreeKick
	if warns := jira.JiraOpsOf(e.Srv).FetchTree(context.Background(), jira.TreeShown); len(warns) != 0 {
		t.Errorf("warnings: %q", warns)
	}
	if calls := testkit.Joined(testkit.Invocations(t, twgLog)[before:]); !slices.Equal(calls, []string{"jira workitem get DEMO-33 --fields " + jira.TreeFields + "," + testkit.ExampleEpicLinkField + " -o json"}) {
		t.Errorf("twg calls: %q", calls)
	}
	epicsView(e, t)
	if len(jira.JiraOpsOf(e.Srv).TreeKick) != 0 {
		t.Error("a key read was handed over again")
	}
	if warns := jira.JiraOpsOf(e.Srv).FetchTree(context.Background(), jira.TreeShown); len(warns) != 0 || len(testkit.Invocations(t, twgLog)) != before+1 {
		t.Errorf("nothing to read ran twg: %q", warns)
	}
}

func parentsString(m map[string]*boardpkg.IssueParent) string {
	var lines []string
	for _, k := range slices.Sorted(maps.Keys(m)) {
		lines = append(lines, fmt.Sprintf("%s: %s", k, parentString(m[k])))
	}
	return strings.Join(lines, "\n")
}

func parentString(p *boardpkg.IssueParent) string {
	if p == nil {
		return "nil"
	}
	if p.Epic == nil {
		return fmt.Sprintf("%+v", *p)
	}
	return fmt.Sprintf("{%s %s %s epic %+v}", p.Key, p.Summary, p.Type, *p.Epic)
}

func epicsString(epics []*jira.DashEpic) string {
	var lines []string
	for _, ep := range epics {
		lines = append(lines, fmt.Sprintf("%s %q %s/%s %s total %d done %d fetched %s error %q", ep.Key, ep.Summary, ep.Status, ep.Category, ep.URL, ep.Total, ep.Done, ep.Fetched, ep.Error))
		for _, c := range ep.Children {
			lines = append(lines, fmt.Sprintf("  %s %q %s/%s %s %q (%s) mine %s %s onBoard %v parent %s", c.Key, c.Summary, c.Status, c.Category, c.Type, c.Assignee,
				c.Account, testkit.MineMark(c.Mine), c.URL, c.OnBoard, parentString(c.Parent)))
		}
	}
	return strings.Join(lines, "\n")
}

type boardEpics struct {
	Tickets []*boardpkg.DashTicket `json:"tickets"`
	Todo    *jira.JiraTodo         `json:"todo"`
	Epics   []*jira.DashEpic       `json:"epics"`
}

// EpicsView reads GET /api/dashboard's tickets, every one included, To Do lane and epics.
func epicsView(e *jira.TicketEnv, t *testing.T) boardEpics {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard?days=3650", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	return testkit.Decode[boardEpics](t, rec)
}

func (v boardEpics) parents() map[string]*boardpkg.IssueParent {
	out := map[string]*boardpkg.IssueParent{}
	for _, tk := range v.Tickets {
		out[tk.Key] = tk.Parent
	}
	for _, i := range v.Todo.Issues {
		out["todo "+i.Key] = i.Parent
	}
	return out
}

func (v boardEpics) types() map[string]string {
	out := map[string]string{}
	for _, tk := range v.Tickets {
		out[tk.Key] = tk.Type
	}
	return out
}
