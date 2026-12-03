//go:build darwin || linux

package main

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
	"sync/atomic"
	"testing"
	"time"
)

// standInEpicTwg plays twg against testdata/jira/epics: the To Do lane's query; a get of the keys it
// has a file of, issue-<KEY>.json, leaving out the others as twg leaves out what it cannot read; an
// epic's children queries, open-<KEY>.json and done-<KEY>.json, an epic without them having none;
// and your account, a-1. It logs each call as standInTwg does. Files in the env's root change it: with
// no-parent Jira refuses parent = EPIC and takes "Epic Link" = EPIC, which it refuses otherwise;
// fail-children fails every children query and fail-get every get.
const standInEpicTwg = `#!/bin/sh
data=@DATA@ log=@LOG@ tmp=@TMP@ todo=@TODO@
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
if [ "$1 $2 $3" = 'whoami -o json' ]; then echo '{"apiVersion":"v2","command":"user.get","data":{"accountId":"a-1","name":"Ada Example"}}'; exit 0; fi
case "$1 $2 $3" in
'jira workitem query')
	jql=$5
	if [ "$jql" = "$todo" ]; then cat "$data/todo.json"; exit 0; fi
	if [ -e "$tmp/fail-children" ]; then echo 'twg: Jira is down' >&2; exit 1; fi
	case "$jql" in
	'parent = '*) if [ -e "$tmp/no-parent" ]; then printf 'ok: false\nerror:\n  code: "TWG_TOOL_EXECUTION_FAILED"\n  message: "The parent field takes no epics here."\n'; exit 1; fi ;;
	*) if [ ! -e "$tmp/no-parent" ]; then echo 'twg: the Epic Link field does not exist' >&2; exit 1; fi ;;
	esac
	epic=$(printf '%s\n' "$jql" | sed -e 's/^parent = //' -e 's/^"Epic Link" = //' -e 's/ .*//')
	case "$jql" in
	*' != Done ORDER BY Rank') f=$data/open-$epic.json ;;
	*) f=$data/done-$epic.json ;;
	esac
	if [ -f "$f" ]; then cat "$f"; else echo '{"data":{"issues":[]}}'; fi ;;
'jira workitem get')
	if [ -e "$tmp/fail-get" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	shift 3
	printf '{"data":['
	sep=
	while [ $# -gt 0 ] && [ "$1" != --fields ]; do
		if [ -f "$data/issue-$1.json" ]; then printf '%s' "$sep"; cat "$data/issue-$1.json"; sep=,; fi
		shift
	done
	echo ']}' ;;
*) echo "twg: unknown command $*" >&2; exit 1 ;;
esac
`

// newEpicEnv is a ticket env whose twg is standInEpicTwg, and whose ledger has, beside T-1 to T-5,
// DEMO-30, a story of the epic DEMO-1, DEMO-31, a sub-task of DEMO-1's story DEMO-32, DEMO-40, of the
// epic DEMO-9 by its Epic Link, and nt-notes, a no-ticket item, its Jira settings the example
// profile's (exampleJira). Its To Do lane holds DEMO-11, a story of DEMO-1, DEMO-13, another sub-task
// of DEMO-32, DEMO-2, an epic, and DEMO-12. The To Do lane and the epics are cached under its root,
// and fetched only when a test asks.
func newEpicEnv(t *testing.T) (e *ticketEnv, twgLog string) {
	t.Helper()
	e = newTicketEnv(t)
	e.exampleJira()
	data, err := filepath.Abs(filepath.Join("testdata", "jira", "epics"))
	if err != nil {
		t.Fatal(err)
	}
	twgLog = filepath.Join(e.root, "twg.log")
	writeScript(t, filepath.Join(e.bin, "twg"), standInEpicTwg, "@DATA@", data, "@LOG@", twgLog, "@TMP@", e.root, "@TODO@", e.srv.cfg.jiraTodoJQL())
	e.srv.cfg.TwgCLI = "twg"
	jiraOpsOf(e.srv).autoFetch = false
	jiraOpsOf(e.srv).cachePath, jiraOpsOf(e.srv).treePath = filepath.Join(e.root, "cache", "todo.json"), filepath.Join(e.root, "cache", "epics.json")
	for key, status := range map[string]string{"DEMO-30": "implementing", "DEMO-31": "research", "DEMO-40": "in-review", "nt-notes": "parked"} {
		writeFile(t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "status": %q, "updated": "2026-10-15T09:00:00Z"}`, key, status))
	}
	return e, twgLog
}

type boardEpics struct {
	Tickets []*dashTicket `json:"tickets"`
	Todo    *jiraTodo     `json:"todo"`
	Epics   []*dashEpic   `json:"epics"`
}

// epicsView reads GET /api/dashboard's tickets, every one included, To Do lane and epics.
func (e *ticketEnv) epicsView(t *testing.T) boardEpics {
	t.Helper()
	rec := call(t, e.mux, "GET", "/api/dashboard?days=3650", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	return decode[boardEpics](t, rec)
}

func (v boardEpics) parents() map[string]*issueParent {
	out := map[string]*issueParent{}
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

// jiraWarnings are a refresh's warnings of the epics.
func jiraWarnings(r *ticketRefresh) []string {
	return slices.DeleteFunc(slices.Clone(r.Warnings), func(w string) bool { return !strings.HasPrefix(w, "Jira ") })
}

func ticketEnvRefreshNow(e *ticketEnv, t *testing.T) *ticketRefresh {
	t.Helper()
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	r := ticketEnvWaitRefresh(e, t)
	if !r.OK {
		t.Fatalf("refresh = %+v", r)
	}
	return r
}

var (
	widgets  = &issueParent{Key: "DEMO-1", Summary: "Widgets", Type: "Epic"}
	widgetUI = &issueParent{Key: "DEMO-32", Summary: "Widget UI", Type: "Story", Epic: &epicRef{Key: "DEMO-1", Summary: "Widgets"}}
	reports  = &issueParent{Key: "DEMO-9", Summary: "Legacy reports", Type: "Epic"}
)

const exampleBrowse = "https://example.atlassian.net/browse/"

// wantEpics are the epics of newEpicEnv's board as fetched at clock, each child marked yours or not
// as mine has it, and left unmarked where mine has no word of it.
func wantEpics(clock string, mine map[string]bool) []*dashEpic {
	exports := &issueParent{Key: "DEMO-2", Summary: "Exports", Type: "Epic"}
	child := func(key, summary, status, category, typ, assignee, account string, onBoard bool, parent *issueParent) epicChild {
		c := epicChild{Key: key, Summary: summary, Status: status, Category: category, Type: typ, Assignee: assignee, Account: account,
			URL: exampleBrowse + key, OnBoard: onBoard, Parent: parent}
		if m, ok := mine[key]; ok {
			c.Mine = &m
		}
		return c
	}
	return []*dashEpic{
		{Key: "DEMO-1", Summary: "Widgets", Status: "In Progress", Category: "indeterminate", URL: exampleBrowse + "DEMO-1", Children: []epicChild{
			child("DEMO-30", "Widget API", "In Progress", "indeterminate", "Story", "Ada Example", "a-1", true, widgets),
			child("DEMO-11", "Add the widget", "Open", "new", "Story", "Ada Example", "a-1", false, widgets),
			child("DEMO-32", "Widget UI", "To Do", "new", "Story", "", "", false, widgets),
			child("DEMO-33", "Widget metrics", "In Progress", "indeterminate", "Task", "Grace Example", "a-2", false, widgets),
		}, Total: 6, Done: 2, Fetched: clock},
		{Key: "DEMO-2", Summary: "Exports", Status: "To Do", Category: "new", URL: exampleBrowse + "DEMO-2", Children: []epicChild{
			child("DEMO-50", "CSV export", "To Do", "new", "Story", "", "", false, exports),
		}, Total: 1, Fetched: clock},
		{Key: "DEMO-9", Summary: "Legacy reports", Status: "In Progress", Category: "indeterminate", URL: exampleBrowse + "DEMO-9", Children: []epicChild{
			child("DEMO-40", "Export the legacy report", "In Review", "indeterminate", "Story", "Ada Example", "", true, reports),
			child("DEMO-42", "Report filters", "To Do", "new", "Story", "", "", false, reports),
		}, Total: 3, Done: 1, Fetched: clock},
	}
}

// The children nobody has, which are no one's whether your account is known or not.
var unassignedChildren = map[string]bool{"DEMO-32": false, "DEMO-50": false, "DEMO-42": false}

// fixtureIssues reads issues of testdata/jira/epics as a get of them prints them.
func fixtureIssues(t *testing.T, keys ...string) []twgIssue {
	t.Helper()
	var parts []string
	for _, k := range keys {
		data, err := os.ReadFile(filepath.Join("testdata", "jira", "epics", "issue-"+k+".json"))
		if err != nil {
			t.Fatal(err)
		}
		parts = append(parts, string(data))
	}
	found, err := twgIssues([]byte(`{"data":[` + strings.Join(parts, ",") + `]}`))
	if err != nil || len(found) != len(keys) {
		t.Fatalf("%v: %d issues, %v", keys, len(found), err)
	}
	return found
}

func TestLearnHierarchy(t *testing.T) {
	tr := &jiraTree{Nodes: map[string]*jiraNode{}}
	for _, i := range fixtureIssues(t, "DEMO-30", "DEMO-31", "DEMO-40") {
		learn(tr.Nodes, i, exampleEpicLinkField)
	}
	// An epic's child has the epic for its parent; the epic is known by what the child tells of it.
	if got := tr.parentOf("DEMO-30"); !reflect.DeepEqual(got, widgets) {
		t.Errorf("a story of an epic: %+v", got)
	}
	if n := tr.Nodes["DEMO-1"]; n == nil || !n.Epic || n.Read || n.Status != "In Progress" || n.Category != "indeterminate" || n.URL != exampleBrowse+"DEMO-1" {
		t.Errorf("the epic, by its child: %+v", n)
	}
	// A sub-task has its story, whose epic shows once the story was read.
	if got := tr.parentOf("DEMO-31"); !reflect.DeepEqual(got, &issueParent{Key: "DEMO-32", Summary: "Widget UI", Type: "Story"}) {
		t.Errorf("a sub-task, its story unread: %+v", got)
	}
	// An Epic Link names the epic by its key alone, until it was read.
	if got := tr.parentOf("DEMO-40"); !reflect.DeepEqual(got, &issueParent{Key: "DEMO-9", Type: "Epic"}) || !tr.isEpic("DEMO-9") {
		t.Errorf("an Epic Link: %+v", got)
	}
	roots := []string{"DEMO-30", "DEMO-31", "DEMO-40"}
	if up := above(tr.Nodes, roots, false, map[string]bool{}); !slices.Equal(up, []string{"DEMO-32", "DEMO-9"}) {
		t.Errorf("to read for the epics: %v", up)
	}
	for _, i := range fixtureIssues(t, "DEMO-32", "DEMO-9") {
		learn(tr.Nodes, i, exampleEpicLinkField)
	}
	if got := tr.parentOf("DEMO-31"); !reflect.DeepEqual(got, widgetUI) {
		t.Errorf("a sub-task of a story of an epic: %+v", got)
	}
	if got := tr.parentOf("DEMO-40"); !reflect.DeepEqual(got, reports) {
		t.Errorf("an Epic Link, the epic read: %+v", got)
	}
	if up := above(tr.Nodes, roots, false, map[string]bool{}); len(up) != 0 {
		t.Errorf("read twice: %v", up)
	}
	if up := above(tr.Nodes, roots, true, map[string]bool{}); !slices.Equal(up, []string{"DEMO-32"}) {
		t.Errorf("a refresh reads the stories again: %v", up)
	}
	if got := tr.epicKey(tr.parentOf("DEMO-31")); got != "DEMO-1" {
		t.Errorf("the sub-task's epic: %q", got)
	}

	// An epic is told by its level in the hierarchy, whatever its type is named, and by its name only
	// where the level is left out; an Epic Link is a key, or an object with one.
	one, zero := 1, 0
	for _, tc := range []struct {
		typ  *twgType
		epic bool
	}{
		{&twgType{Name: "Feature", HierarchyLevel: &one}, true},
		{&twgType{Name: "Epic", HierarchyLevel: &zero}, false},
		{&twgType{Name: " epic "}, true},
		{&twgType{Name: "Story"}, false},
		{nil, false},
	} {
		if got := tc.typ.epic(); got != tc.epic {
			t.Errorf("%+v: epic %v", tc.typ, got)
		}
	}
	for raw, want := range map[string]string{`"DEMO-9"`: "DEMO-9", `{"key":"DEMO-9","id":"9"}`: "DEMO-9", `null`: "", ``: "", `"not a key"`: "", `7`: ""} {
		if got := epicLink([]byte(raw)); got != want {
			t.Errorf("epicLink(%s) = %q, want %q", raw, got, want)
		}
	}
}

func TestEpicJQL(t *testing.T) {
	open, done := epicJQL("DEMO-1", false)
	if open != "parent = DEMO-1 AND statusCategory != Done ORDER BY Rank" || done != "parent = DEMO-1 AND statusCategory = Done" {
		t.Errorf("by parent: %q, %q", open, done)
	}
	open, done = epicJQL("DEMO-9", true)
	if open != `"Epic Link" = DEMO-9 AND statusCategory != Done ORDER BY Rank` || done != `"Epic Link" = DEMO-9 AND statusCategory = Done` {
		t.Errorf("by Epic Link: %q, %q", open, done)
	}
}

// At most maxEpics epics have their children fetched: those assigned to you (To Do issues and
// tickets that are epics), then those of the tickets at work, then the To Do lane's, then the parked
// and finished tickets', each by key.
func TestEpicsOfCapsAndOrders(t *testing.T) {
	tr := &jiraTree{Nodes: map[string]*jiraNode{}}
	var tickets []ledgerTicket
	var todo []string
	for n := 1; n <= 15; n++ {
		epic, issue := fmt.Sprintf("E-%d", n), fmt.Sprintf("S-%d", n)
		tr.Nodes[issue] = &jiraNode{Key: issue, Parent: epic, Read: true}
		tr.Nodes[epic] = &jiraNode{Key: epic, Epic: true}
		switch {
		case n <= 4:
			tickets = append(tickets, ledgerTicket{Key: issue, Status: "implementing"})
		case n <= 8:
			todo = append(todo, issue)
		case n <= 10:
			tickets = append(tickets, ledgerTicket{Key: issue, Status: "parked"})
		default:
			tickets = append(tickets, ledgerTicket{Key: issue, Status: "done"})
		}
	}
	tr.Nodes["X-1"] = &jiraNode{Key: "X-1", Epic: true, Read: true} // a ticket at work that is an epic
	tickets = append(tickets, ledgerTicket{Key: "X-1", Status: "verifying"})
	tr.Nodes["Y-1"] = &jiraNode{Key: "Y-1", Epic: true, Read: true} // a To Do issue that is an epic: yours
	todo = append(todo, "Y-1")
	tickets = append(tickets, ledgerTicket{Key: "S-1", Status: "done"}) // the better tier wins
	want := []string{"X-1", "Y-1", "E-1", "E-2", "E-3", "E-4", "E-5", "E-6", "E-7", "E-8", "E-9", "E-10"}
	if got := tr.epicsOf(tickets, todo); !slices.Equal(got, want) {
		t.Errorf("epics = %v\nwant %v", got, want)
	}
	for _, tc := range [][2]string{{"DEMO-9", "DEMO-10"}, {"AB-10", "B-1"}, {"A-2", "AB-1"}} {
		if compareKeys(tc[0], tc[1]) >= 0 || compareKeys(tc[1], tc[0]) <= 0 {
			t.Errorf("%s does not come before %s", tc[0], tc[1])
		}
	}
}

// A refresh reads the places of the ledger's Jira keys, then the stories of sub-tasks and the epics
// of Epic Links, then the children of each epic, then your account: GET /api/dashboard gives each
// ticket and To Do issue its parent, and lists their epics, each child marked yours or not by its
// assignee's account. The board itself never runs twg, and the epics survive a restart in the
// cache, their children marked again once your account is read again.
func TestEpics(t *testing.T) {
	e, twgLog := newEpicEnv(t)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	jiraOpsOf(e.srv).now = func() time.Time { return clock }
	if got := e.epicsView(t); got.Epics != nil || got.types()["DEMO-30"] != "" {
		t.Fatalf("epics before the first read = %+v, types %v", got.Epics, got.types())
	}
	if calls := invocations(t, twgLog); len(calls) != 0 {
		t.Fatalf("the dashboard ran twg: %q", joined(calls))
	}

	if warns := jiraWarnings(ticketEnvRefreshNow(e, t)); len(warns) != 0 {
		t.Errorf("warnings: %q", warns)
	}
	calls := joined(invocations(t, twgLog))
	link := "," + exampleEpicLinkField
	wantCalls := []string{
		"jira workitem query --jql " + exampleJiraTodoJQL + " --fields " + todoFields + link + " -n 100 -o json",
		"jira workitem get DEMO-30 DEMO-31 DEMO-40 --fields " + treeFields + link + " -o json", // T-1 is no Jira key
		"jira workitem get DEMO-32 DEMO-9 --fields " + treeFields + link + " -o json",
	}
	var wantQueries []string
	for _, key := range []string{"DEMO-1", "DEMO-2", "DEMO-9"} {
		open, done := epicJQL(key, false)
		wantQueries = append(wantQueries, "jira workitem query --jql "+open+" --fields "+childFields+link+" -n 50 -o json",
			"jira workitem query --jql "+done+" --fields status -n 100 -o json")
	}
	if len(calls) != len(wantCalls)+len(wantQueries)+1 || !slices.Equal(calls[:len(wantCalls)], wantCalls) || calls[len(calls)-1] != whoamiCall {
		t.Fatalf("twg calls:\n%s\nwant first:\n%s\nand last %s", strings.Join(calls, "\n"), strings.Join(wantCalls, "\n"), whoamiCall)
	}
	queries := slices.Sorted(slices.Values(calls[len(wantCalls) : len(calls)-1]))
	slices.Sort(wantQueries)
	if !slices.Equal(queries, wantQueries) {
		t.Errorf("children queries:\n%s\nwant:\n%s", strings.Join(queries, "\n"), strings.Join(wantQueries, "\n"))
	}

	got := e.epicsView(t)
	wantParents := map[string]*issueParent{
		"DEMO-30": widgets, "DEMO-31": widgetUI, "DEMO-40": reports, "T-1": nil, "T-2": nil, "T-3": nil, "T-4": nil, "T-5": nil, "nt-notes": nil,
		"todo DEMO-11": widgets, "todo DEMO-13": widgetUI, "todo DEMO-2": nil, "todo DEMO-12": nil,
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
	if n := len(invocations(t, twgLog)); n != len(calls) {
		t.Errorf("the dashboard ran twg: %d calls", n-len(calls))
	}

	// The board's raw JSON names what the frontend reads.
	raw := call(t, e.mux, "GET", "/api/dashboard?days=3650", nil).Body.String()
	for _, part := range []string{`"parent":{"key":"DEMO-32","summary":"Widget UI","type":"Story","epic":{"key":"DEMO-1","summary":"Widgets"}},"type":"Subtask"`,
		`"parent":{"key":"DEMO-1","summary":"Widgets","type":"Epic","epic":null},"type":"Story"`, `"assignee":"Grace Example","account":"a-2","mine":false`,
		`"assignee":"Ada Example","account":"a-1","mine":true`, `"onBoard":true`,
		`"total":6,"done":2,"fetched":"2026-10-15T12:00:00Z"`, `"parent":null,"type":""`} {
		if !strings.Contains(raw, part) {
			t.Errorf("the payload lacks %s", part)
		}
	}

	// The cache keeps them for a restart, which reads them without twg.
	if fi, err := os.Stat(jiraOpsOf(e.srv).treePath); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("cache file: %v, %v", fi, err)
	}
	o := newTicketOps(e.srv)
	o.jira.cachePath, o.jira.treePath, o.jira.autoFetch = jiraOpsOf(e.srv).cachePath, jiraOpsOf(e.srv).treePath, false
	o.jira.start()
	var l ledger
	board := []*dashTicket{{Key: "DEMO-30"}, {Key: "DEMO-31"}, {Key: "DEMO-40"}}
	want = wantEpics("2026-10-15T12:00:00Z", unassignedChildren)
	if cached := o.jira.epicsFor(l.read(e.tickets), board, o.jira.todoWithout(nil)); !reflect.DeepEqual(cached, want) ||
		!reflect.DeepEqual(board[1].Parent, widgetUI) || board[1].Type != "Subtask" {
		t.Errorf("from the cache:\n%s\nDEMO-31 a %q", epicsString(cached), board[1].Type)
	}
	if n := len(invocations(t, twgLog)); n != len(calls) {
		t.Errorf("the restart ran twg: %d calls", n-len(calls))
	}
}

// Where Jira refuses parent = EPIC, an epic's children are those whose Epic Link names it, and the
// epics fetched after go by Epic Link at once.
func TestEpicsByEpicLink(t *testing.T) {
	e, twgLog := newEpicEnv(t)
	writeFile(t, filepath.Join(e.root, "no-parent"), "")
	var byLink atomic.Bool
	got, err := jiraOpsOf(e.srv).fetchEpic(context.Background(), "DEMO-9", &byLink)
	if err != nil || !byLink.Load() || got.Done != 1 || len(got.Children) != 2 || got.Children[1] != (epicChild{Key: "DEMO-42", Summary: "Report filters",
		Status: "To Do", Category: "new", Type: "Story", URL: exampleBrowse + "DEMO-42"}) {
		t.Fatalf("DEMO-9 = %+v, %v; by Epic Link %v", got, err, byLink.Load())
	}
	open, _ := epicJQL("DEMO-9", false)
	lopen, ldone := epicJQL("DEMO-9", true)
	want := []string{"--jql " + open, "--jql " + lopen, "--jql " + ldone}
	if _, err := jiraOpsOf(e.srv).fetchEpic(context.Background(), "DEMO-1", &byLink); err != nil {
		t.Fatal(err)
	}
	open1, done1 := epicJQL("DEMO-1", true)
	want = append(want, "--jql "+open1, "--jql "+done1)
	var jqls []string
	for _, c := range invocations(t, twgLog) {
		jqls = append(jqls, strings.Join(c[3:5], " "))
	}
	if !slices.Equal(jqls, want) {
		t.Errorf("queries:\n%s\nwant:\n%s", strings.Join(jqls, "\n"), strings.Join(want, "\n"))
	}

	// When both fail, the error is the parent query's.
	writeFile(t, filepath.Join(e.root, "fail-children"), "")
	if _, err := jiraOpsOf(e.srv).fetchEpic(context.Background(), "DEMO-2", new(atomic.Bool)); err == nil || err.Error() != "twg jira workitem query: twg: Jira is down" {
		t.Errorf("both failing: %v", err)
	}
}

// Without jira_fields.epic_link an issue's epic is its parent alone: no read asks for an Epic Link
// field, and an issue whose epic only its Epic Link names has none.
func TestEpicsWithoutEpicLink(t *testing.T) {
	e, twgLog := newEpicEnv(t)
	e.srv.cfg.JiraFields = &jiraFieldsConfig{Team: exampleTeamField}
	ticketEnvRefreshNow(e, t)
	for _, c := range invocations(t, twgLog) {
		if slices.ContainsFunc(c, func(arg string) bool { return strings.Contains(arg, "customfield_") }) {
			t.Errorf("a read asks for a custom field: %q", c)
		}
	}
	got := e.epicsView(t)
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
	tr := &jiraTree{Nodes: map[string]*jiraNode{}}
	for _, i := range fixtureIssues(t, "DEMO-40") {
		learn(tr.Nodes, i, "")
	}
	if p := tr.parentOf("DEMO-40"); p != nil || len(tr.Nodes) != 1 {
		t.Errorf("learned without an Epic Link field: %s, %d nodes", parentString(p), len(tr.Nodes))
	}
}

// An epic lists at most maxEpicChildren open children, the first in rank order, and counts every done
// one twg returns.
func TestEpicsCapChildren(t *testing.T) {
	e, twgLog := newEpicEnv(t)
	data := t.TempDir()
	issues := func(n int, status, category string) string {
		var parts []string
		for i := range n {
			parts = append(parts, fmt.Sprintf(`{"key":"BIG-%d","summary":"Part %d","issuetype":{"name":"Task"},"status":{"name":%q,"statusCategory":{"key":%q}}}`, 100+i, i, status, category))
		}
		return `{"data":{"issues":[` + strings.Join(parts, ",") + `]}}`
	}
	writeFile(t, filepath.Join(data, "open-BIG-1.json"), issues(maxEpicChildren+10, "To Do", "new"))
	writeFile(t, filepath.Join(data, "done-BIG-1.json"), issues(maxEpicDone+20, "Done", "done"))
	writeScript(t, filepath.Join(e.bin, "twg"), standInEpicTwg, "@DATA@", data, "@LOG@", twgLog, "@TMP@", e.root, "@TODO@", e.srv.cfg.jiraTodoJQL())
	got, err := jiraOpsOf(e.srv).fetchEpic(context.Background(), "BIG-1", new(atomic.Bool))
	if err != nil || len(got.Children) != maxEpicChildren || got.Children[0].Key != "BIG-100" || got.Children[maxEpicChildren-1].Key != "BIG-149" || got.Done != maxEpicDone+20 {
		t.Fatalf("BIG-1: %d children, %d done, %v", len(got.Children), got.Done, err)
	}
	for _, c := range invocations(t, twgLog) {
		if n := c[len(c)-3]; n != "50" && n != "100" {
			t.Errorf("a query asks for %s issues: %q", n, c)
		}
	}
}

// What twg cannot read becomes a warning of the refresh, and the board keeps what it read before.
func TestEpicsFailuresAreWarnings(t *testing.T) {
	e, _ := newEpicEnv(t)
	ticketEnvRefreshNow(e, t)
	before := e.epicsView(t)

	writeFile(t, filepath.Join(e.root, "fail-children"), "")
	r := ticketEnvRefreshNow(e, t)
	down := "twg jira workitem query: twg: Jira is down"
	if warns := jiraWarnings(r); !slices.Equal(warns, []string{"Jira children of DEMO-2: " + down, "Jira children of DEMO-1: " + down, "Jira children of DEMO-9: " + down}) {
		t.Errorf("warnings: %q", warns)
	}
	got := e.epicsView(t)
	for i, ep := range got.Epics {
		if was := before.Epics[i]; ep.Error != down || !reflect.DeepEqual(ep.Children, was.Children) || ep.Fetched != was.Fetched || ep.Total != was.Total {
			t.Errorf("%s after a failed fetch: %+v", ep.Key, ep)
		}
	}

	if err := os.Remove(filepath.Join(e.root, "fail-children")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.root, "fail-get"), "")
	r = ticketEnvRefreshNow(e, t)
	if warns := jiraWarnings(r); !slices.Equal(warns, []string{"Jira parents: twg jira workitem get: twg: the token expired"}) {
		t.Errorf("warnings: %q", warns)
	}
	if got := e.epicsView(t); !reflect.DeepEqual(got.parents(), before.parents()) || got.Epics[0].Error != "" {
		t.Errorf("after a failed read:\n%s", parentsString(got.parents()))
	}
}

// A ticket the board shows before its place was read takes the epic it is a child of, and its type
// as that child, and is read in the background, once: the build runs no twg itself.
func TestEpicsShownKey(t *testing.T) {
	e, twgLog := newEpicEnv(t)
	ticketEnvRefreshNow(e, t)
	select {
	case <-jiraOpsOf(e.srv).treeKick:
	default:
	}
	writeFile(t, filepath.Join(e.tickets, "DEMO-33.json"), `{"key": "DEMO-33", "status": "research"}`)
	before := len(invocations(t, twgLog))
	got := e.epicsView(t)
	if p := got.parents()["DEMO-33"]; !reflect.DeepEqual(p, widgets) || !got.Epics[0].Children[3].OnBoard || got.types()["DEMO-33"] != "Task" {
		t.Errorf("DEMO-33 before it was read: %+v, a %q; DEMO-1's children %+v", p, got.types()["DEMO-33"], got.Epics[0].Children)
	}
	if n := len(invocations(t, twgLog)); n != before {
		t.Fatalf("the dashboard ran twg: %d calls", n-before)
	}
	if len(jiraOpsOf(e.srv).treeKick) != 1 || !reflect.DeepEqual(jiraOpsOf(e.srv).pending, map[string]bool{"DEMO-33": true}) {
		t.Fatalf("not handed to the background fetcher: %v", jiraOpsOf(e.srv).pending)
	}
	<-jiraOpsOf(e.srv).treeKick
	if warns := jiraOpsOf(e.srv).fetchTree(context.Background(), treeShown); len(warns) != 0 {
		t.Errorf("warnings: %q", warns)
	}
	if calls := joined(invocations(t, twgLog)[before:]); !slices.Equal(calls, []string{"jira workitem get DEMO-33 --fields " + treeFields + "," + exampleEpicLinkField + " -o json"}) {
		t.Errorf("twg calls: %q", calls)
	}
	e.epicsView(t)
	if len(jiraOpsOf(e.srv).treeKick) != 0 {
		t.Error("a key read was handed over again")
	}
	if warns := jiraOpsOf(e.srv).fetchTree(context.Background(), treeShown); len(warns) != 0 || len(invocations(t, twgLog)) != before+1 {
		t.Errorf("nothing to read ran twg: %q", warns)
	}
}

func parentsString(m map[string]*issueParent) string {
	var lines []string
	for _, k := range slices.Sorted(maps.Keys(m)) {
		lines = append(lines, fmt.Sprintf("%s: %s", k, parentString(m[k])))
	}
	return strings.Join(lines, "\n")
}

func parentString(p *issueParent) string {
	if p == nil {
		return "nil"
	}
	if p.Epic == nil {
		return fmt.Sprintf("%+v", *p)
	}
	return fmt.Sprintf("{%s %s %s epic %+v}", p.Key, p.Summary, p.Type, *p.Epic)
}

func epicsString(epics []*dashEpic) string {
	var lines []string
	for _, ep := range epics {
		lines = append(lines, fmt.Sprintf("%s %q %s/%s %s total %d done %d fetched %s error %q", ep.Key, ep.Summary, ep.Status, ep.Category, ep.URL, ep.Total, ep.Done, ep.Fetched, ep.Error))
		for _, c := range ep.Children {
			lines = append(lines, fmt.Sprintf("  %s %q %s/%s %s %q (%s) mine %s %s onBoard %v parent %s", c.Key, c.Summary, c.Status, c.Category, c.Type, c.Assignee,
				c.Account, mineMark(c.Mine), c.URL, c.OnBoard, parentString(c.Parent)))
		}
	}
	return strings.Join(lines, "\n")
}
