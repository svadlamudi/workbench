//go:build darwin || linux

package jira

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

func TestLearnHierarchy(t *testing.T) {
	tr := &JiraTree{Nodes: map[string]*JiraNode{}}
	for _, i := range FixtureIssues(t, "DEMO-30", "DEMO-31", "DEMO-40") {
		Learn(tr.Nodes, i, testkit.ExampleEpicLinkField)
	}
	// An epic's child has the epic for its parent; the epic is known by what the child tells of it.
	if got := tr.ParentOf("DEMO-30"); !reflect.DeepEqual(got, board.Widgets) {
		t.Errorf("a story of an epic: %+v", got)
	}
	if n := tr.Nodes["DEMO-1"]; n == nil || !n.Epic || n.Read || n.Status != "In Progress" || n.Category != "indeterminate" || n.URL != testkit.ExampleBrowse+"DEMO-1" {
		t.Errorf("the epic, by its child: %+v", n)
	}
	// A sub-task has its story, whose epic shows once the story was read.
	if got := tr.ParentOf("DEMO-31"); !reflect.DeepEqual(got, &board.IssueParent{Key: "DEMO-32", Summary: "Widget UI", Type: "Story"}) {
		t.Errorf("a sub-task, its story unread: %+v", got)
	}
	// An Epic Link names the epic by its key alone, until it was read.
	if got := tr.ParentOf("DEMO-40"); !reflect.DeepEqual(got, &board.IssueParent{Key: "DEMO-9", Type: "Epic"}) || !tr.isEpic("DEMO-9") {
		t.Errorf("an Epic Link: %+v", got)
	}
	roots := []string{"DEMO-30", "DEMO-31", "DEMO-40"}
	if up := above(tr.Nodes, roots, false, map[string]bool{}); !slices.Equal(up, []string{"DEMO-32", "DEMO-9"}) {
		t.Errorf("to read for the epics: %v", up)
	}
	for _, i := range FixtureIssues(t, "DEMO-32", "DEMO-9") {
		Learn(tr.Nodes, i, testkit.ExampleEpicLinkField)
	}
	if got := tr.ParentOf("DEMO-31"); !reflect.DeepEqual(got, board.WidgetUI) {
		t.Errorf("a sub-task of a story of an epic: %+v", got)
	}
	if got := tr.ParentOf("DEMO-40"); !reflect.DeepEqual(got, board.Reports) {
		t.Errorf("an Epic Link, the epic read: %+v", got)
	}
	if up := above(tr.Nodes, roots, false, map[string]bool{}); len(up) != 0 {
		t.Errorf("read twice: %v", up)
	}
	if up := above(tr.Nodes, roots, true, map[string]bool{}); !slices.Equal(up, []string{"DEMO-32"}) {
		t.Errorf("a refresh reads the stories again: %v", up)
	}
	if got := tr.epicKey(tr.ParentOf("DEMO-31")); got != "DEMO-1" {
		t.Errorf("the sub-task's epic: %q", got)
	}

	// An epic is told by its level in the hierarchy, whatever its type is named, and by its name only
	// where the level is left out; an Epic Link is a key, or an object with one.
	one, zero := 1, 0
	for _, tc := range []struct {
		typ  *TwgType
		epic bool
	}{
		{&TwgType{Name: "Feature", HierarchyLevel: &one}, true},
		{&TwgType{Name: "Epic", HierarchyLevel: &zero}, false},
		{&TwgType{Name: " epic "}, true},
		{&TwgType{Name: "Story"}, false},
		{nil, false},
	} {
		if got := tc.typ.Epic(); got != tc.epic {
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
	open, done := EpicJQL("DEMO-1", false)
	if open != "parent = DEMO-1 AND statusCategory != Done ORDER BY Rank" || done != "parent = DEMO-1 AND statusCategory = Done" {
		t.Errorf("by parent: %q, %q", open, done)
	}
	open, done = EpicJQL("DEMO-9", true)
	if open != `"Epic Link" = DEMO-9 AND statusCategory != Done ORDER BY Rank` || done != `"Epic Link" = DEMO-9 AND statusCategory = Done` {
		t.Errorf("by Epic Link: %q, %q", open, done)
	}
}

// At most maxEpics epics have their children fetched: those assigned to you (To Do issues and
// tickets that are epics), then those of the tickets at work, then the To Do lane's, then the parked
// and finished tickets', each by key.
func TestEpicsOfCapsAndOrders(t *testing.T) {
	tr := &JiraTree{Nodes: map[string]*JiraNode{}}
	var tickets []ledger.LedgerTicket
	var todo []string
	for n := 1; n <= 15; n++ {
		epic, issue := fmt.Sprintf("E-%d", n), fmt.Sprintf("S-%d", n)
		tr.Nodes[issue] = &JiraNode{Key: issue, Parent: epic, Read: true}
		tr.Nodes[epic] = &JiraNode{Key: epic, Epic: true}
		switch {
		case n <= 4:
			tickets = append(tickets, ledger.LedgerTicket{Key: issue, Status: "implementing"})
		case n <= 8:
			todo = append(todo, issue)
		case n <= 10:
			tickets = append(tickets, ledger.LedgerTicket{Key: issue, Status: "parked"})
		default:
			tickets = append(tickets, ledger.LedgerTicket{Key: issue, Status: "done"})
		}
	}
	tr.Nodes["X-1"] = &JiraNode{Key: "X-1", Epic: true, Read: true} // a ticket at work that is an epic
	tickets = append(tickets, ledger.LedgerTicket{Key: "X-1", Status: "verifying"})
	tr.Nodes["Y-1"] = &JiraNode{Key: "Y-1", Epic: true, Read: true} // a To Do issue that is an epic: yours
	todo = append(todo, "Y-1")
	tickets = append(tickets, ledger.LedgerTicket{Key: "S-1", Status: "done"}) // the better tier wins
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

// Where Jira refuses parent = EPIC, an epic's children are those whose Epic Link names it, and the
// epics fetched after go by Epic Link at once.
func TestEpicsByEpicLink(t *testing.T) {
	e, twgLog := NewEpicEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Root, "no-parent"), "")
	var byLink atomic.Bool
	got, err := JiraOpsOf(e.Srv).fetchEpic(context.Background(), "DEMO-9", &byLink)
	if err != nil || !byLink.Load() || got.Done != 1 || len(got.Children) != 2 || got.Children[1] != (EpicChild{Key: "DEMO-42", Summary: "Report filters",
		Status: "To Do", Category: "new", Type: "Story", URL: testkit.ExampleBrowse + "DEMO-42"}) {
		t.Fatalf("DEMO-9 = %+v, %v; by Epic Link %v", got, err, byLink.Load())
	}
	open, _ := EpicJQL("DEMO-9", false)
	lopen, ldone := EpicJQL("DEMO-9", true)
	want := []string{"--jql " + open, "--jql " + lopen, "--jql " + ldone}
	if _, err := JiraOpsOf(e.Srv).fetchEpic(context.Background(), "DEMO-1", &byLink); err != nil {
		t.Fatal(err)
	}
	open1, done1 := EpicJQL("DEMO-1", true)
	want = append(want, "--jql "+open1, "--jql "+done1)
	var jqls []string
	for _, c := range testkit.Invocations(t, twgLog) {
		jqls = append(jqls, strings.Join(c[3:5], " "))
	}
	if !slices.Equal(jqls, want) {
		t.Errorf("queries:\n%s\nwant:\n%s", strings.Join(jqls, "\n"), strings.Join(want, "\n"))
	}

	// When both fail, the error is the parent query's.
	testkit.WriteFile(t, filepath.Join(e.Root, "fail-children"), "")
	if _, err := JiraOpsOf(e.Srv).fetchEpic(context.Background(), "DEMO-2", new(atomic.Bool)); err == nil || err.Error() != "twg jira workitem query: twg: Jira is down" {
		t.Errorf("both failing: %v", err)
	}
}

// An epic lists at most maxEpicChildren open children, the first in rank order, and counts every done
// one twg returns.
func TestEpicsCapChildren(t *testing.T) {
	e, twgLog := NewEpicEnv(t)
	data := t.TempDir()
	issues := func(n int, status, category string) string {
		var parts []string
		for i := range n {
			parts = append(parts, fmt.Sprintf(`{"key":"BIG-%d","summary":"Part %d","issuetype":{"name":"Task"},"status":{"name":%q,"statusCategory":{"key":%q}}}`, 100+i, i, status, category))
		}
		return `{"data":{"issues":[` + strings.Join(parts, ",") + `]}}`
	}
	testkit.WriteFile(t, filepath.Join(data, "open-BIG-1.json"), issues(maxEpicChildren+10, "To Do", "new"))
	testkit.WriteFile(t, filepath.Join(data, "done-BIG-1.json"), issues(maxEpicDone+20, "Done", "done"))
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), testkit.StandInEpicTwg, "@DATA@", data, "@LOG@", twgLog, "@TMP@", e.Root, "@TODO@", e.Srv.Cfg.EffectiveJiraTodoJQL())
	got, err := JiraOpsOf(e.Srv).fetchEpic(context.Background(), "BIG-1", new(atomic.Bool))
	if err != nil || len(got.Children) != maxEpicChildren || got.Children[0].Key != "BIG-100" || got.Children[maxEpicChildren-1].Key != "BIG-149" || got.Done != maxEpicDone+20 {
		t.Fatalf("BIG-1: %d children, %d done, %v", len(got.Children), got.Done, err)
	}
	for _, c := range testkit.Invocations(t, twgLog) {
		if n := c[len(c)-3]; n != "50" && n != "100" {
			t.Errorf("a query asks for %s issues: %q", n, c)
		}
	}
}
