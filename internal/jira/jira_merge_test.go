//go:build darwin || linux

package jira

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/writes"
)

// Moving a ticket to the merged lane takes its issue to the workflow's merged status from what Jira
// says of it then: one on its way walks forward a transition at a time, each step listing the
// transitions, then reading the issue and going by the status read; one there already, or past it,
// is left as it is; and one in a status off the way, or that Jira offers no way forward from, fails
// the step, which says what it moved before. Won't Do is never taken, nor a transition back, even
// when the issue moves on in Jira as it walks: a step never goes by a status read before its list.
func TestJiraToMergedStatus(t *testing.T) {
	key := "PROJ-1003"
	read, list := "twg "+MergeRead(key), "twg "+testkit.MergeList(key)
	walked := func(statuses ...string) []string { return statuses }
	looked := []string{testkit.MergeList(key), MergeRead(key)} // a step's list and read
	steps := func(moves ...string) []string {
		var calls []string
		for _, id := range moves {
			calls = append(calls, testkit.MergeList(key), MergeRead(key), testkit.MergeMove(key, id))
		}
		return append(calls, looked...)
	}
	for _, c := range []struct {
		name   string
		status string            // the issue's, before
		files  map[string]string // what the stand-in finds in the env's root
		step   writes.CLIStep
		walked []string
		twg    []string
		after  string // its status in Jira after
	}{
		{"In Progress, in two steps", "In Progress", nil,
			writes.CLIStep{Cmd: read, Output: key + ": In Progress → In Review → Ready to Ship"}, walked("In Progress", "In Review", "Ready to Ship"),
			steps("20", "30"), "Ready to Ship"},
		{"In Review, in one", "In Review", nil,
			writes.CLIStep{Cmd: read, Output: key + ": In Review → Ready to Ship"}, walked("In Review", "Ready to Ship"), steps("30"), "Ready to Ship"},
		{"To Do, in the path's steps", "To Do", nil,
			writes.CLIStep{Cmd: read, Output: key + ": To Do → In Progress → In Review → Ready to Ship"}, walked("To Do", "In Progress", "In Review", "Ready to Ship"),
			steps("10", "20", "30"), "Ready to Ship"},
		{"Ready to Ship already", "Ready to Ship", nil,
			writes.CLIStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		{"Ready to Ship in the done category", "Ready to Ship", map[string]string{"category-" + key: "done"},
			writes.CLIStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		{"Ready to Ship in another case", "ready to SHIP", nil,
			writes.CLIStep{Cmd: read, Output: key + " is ready to SHIP in Jira already; left as it is"}, walked("ready to SHIP"), looked, "ready to SHIP"},
		// In progress by its category, past the merged status by its name.
		{"Released", "Released", nil,
			writes.CLIStep{Cmd: read, Output: key + " is Released in Jira, past Ready to Ship; left as it is"}, walked("Released"), looked, "Released"},
		{"Done", "Done", nil,
			writes.CLIStep{Cmd: read, Output: key + " is Done in Jira, past Ready to Ship; left as it is"}, walked("Done"), looked, "Done"},
		{"Won't Do", "Won't Do", nil,
			writes.CLIStep{Cmd: read, Output: key + " is Won't Do in Jira, past Ready to Ship; left as it is"}, walked("Won't Do"), looked, "Won't Do"},
		{"a status off the way", "Blocked", nil,
			writes.CLIStep{Cmd: read, ExitCode: 1, Output: key + " is Blocked in Jira, not on the way to Ready to Ship"}, walked("Blocked"), looked, "Blocked"},
		// In Progress then offers Won't Do and To Do alone: back, and off the way.
		{"no way forward", "In Progress", map[string]string{"no-review": ""},
			writes.CLIStep{Cmd: list, ExitCode: 1, Output: "no transition toward Ready to Ship from In Progress (it offers Won't Do, To Do)"}, walked("In Progress"),
			looked, "In Progress"},
		{"stuck after a step", "In Progress", map[string]string{"no-merge": ""},
			writes.CLIStep{Cmd: list, ExitCode: 1, Output: "moved it to In Review; then no transition toward Ready to Ship from In Review (it offers Won't Do, In Progress)"},
			walked("In Progress", "In Review"), steps("20"), "In Review"},
		// Each transition leaves the issue where it was, as an automation moving it back would.
		{"the path's steps", "In Progress", map[string]string{"bounce-" + key: ""},
			writes.CLIStep{Cmd: read, ExitCode: 1, Output: "moved it to In Progress, In Progress and In Progress; then it is still In Progress, short of Ready to Ship after 3 transitions"},
			walked("In Progress", "In Progress", "In Progress", "In Progress"), steps("20", "20", "20"), "In Progress"},
		// An automation takes it to the merged status as its PR merges: after the list, it is there already.
		{"moved on as it is listed", "In Progress", map[string]string{"after-list-" + key: "Ready to Ship\n"},
			writes.CLIStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		// After the read, the transition chosen from In Progress's list is not Jira's to make from
		// Ready to Ship: the step fails, and moving the ticket again finds the issue there.
		{"moved on as it is read", "In Progress", map[string]string{"after-get-" + key: "Ready to Ship\n"},
			writes.CLIStep{Cmd: "twg " + testkit.MergeMove(key, "20"), ExitCode: 1, Output: "twg jira workitem transition: Transition 20 is not valid for " + key + "."},
			walked("In Progress"), []string{testkit.MergeList(key), MergeRead(key), testkit.MergeMove(key, "20")}, "Ready to Ship"},
		{"twg fails at the read", "In Progress", map[string]string{"fail-get": ""},
			writes.CLIStep{Cmd: read, ExitCode: 1, Output: "twg jira workitem get: twg: the token expired"}, walked(), looked, "In Progress"},
		{"twg fails at the list", "In Progress", map[string]string{"fail-list": ""},
			writes.CLIStep{Cmd: list, ExitCode: 1, Output: "twg jira workitem transition: The issue cannot be read right now."}, walked("In Progress"),
			looked, "In Progress"},
		{"twg fails at the list of an issue left as it is", "Ready to Ship", map[string]string{"fail-list": ""},
			writes.CLIStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		{"twg fails at the move", "In Review", map[string]string{"fail-move": ""},
			writes.CLIStep{Cmd: "twg " + testkit.MergeMove(key, "30"), ExitCode: 1, Output: "twg jira workitem transition: The transition is not valid for the issue."},
			walked("In Review"), []string{testkit.MergeList(key), MergeRead(key), testkit.MergeMove(key, "30")}, "In Review"},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := NewFlowEnv(t, config.ExampleFlow)
			e.InJira(t, key, c.status)
			for name, content := range c.files {
				testkit.WriteFile(t, filepath.Join(e.Root, name), content)
			}
			got := JiraOpsOf(e.Srv).toMergedStatus(context.Background(), key)
			if got.CLIStep != c.step || !slices.Equal(got.Statuses, c.walked) {
				t.Errorf("step %+v\nwant %+v %q", got, c.step, c.walked)
			}
			if calls := testkit.Joined(testkit.Invocations(t, twgLog)); !slices.Equal(calls, c.twg) {
				t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(c.twg, "\n"))
			}
			if calls := testkit.Joined(testkit.Invocations(t, twgLog)); slices.ContainsFunc(calls, config.ExampleFlow.MovesBack(key)) {
				t.Error("it moved the issue back, or to Won't Do")
			}
			if after := e.JiraStatus(t, key); after != c.after {
				t.Errorf("Jira has it %s after", after)
			}
		})
	}

	off := NewTicketEnv(t)
	off.Srv.Cfg.JiraWorkflow = config.ExampleFlow.Config()
	got := JiraOpsOf(off.Srv).toMergedStatus(context.Background(), key)
	if got.CLIStep != (writes.CLIStep{Cmd: read, ExitCode: 1, Output: ErrJiraOff.Error()}) || len(got.Statuses) != 0 {
		t.Errorf("without twg: %+v", got)
	}
}

// A walk follows the workflow configured: its path, its merged status and the steps the path takes, a
// longer path walked in more of them; a workflow of no merged status walks nothing.
func TestJiraWalkFollowsTheWorkflow(t *testing.T) {
	const key = "PROJ-1003"
	e, twgLog := NewFlowEnv(t, config.ExampleFlow)
	e.InJira(t, key, "In Progress")
	e.Srv.Cfg.JiraWorkflow.Path = []string{"Backlog", "To Do", "In Progress", "In Review", "Ready to Ship"}
	testkit.WriteFile(t, filepath.Join(e.Root, "bounce-"+key), "")
	if got := JiraOpsOf(e.Srv).toMergedStatus(context.Background(), key); got.OK() || len(got.Statuses) != 5 ||
		!strings.HasSuffix(got.Output, "short of Ready to Ship after 4 transitions") {
		t.Errorf("a path of five statuses: %+v", got)
	}

	e.Srv.Cfg.JiraWorkflow = &config.JiraWorkflowConfig{StartStatus: "In Progress", ReopenStatuses: []string{"To Do"}}
	before := len(testkit.Invocations(t, twgLog))
	for _, walk := range []func(context.Context, string) writes.MergeStep{JiraOpsOf(e.Srv).toMergedStatus, JiraOpsOf(e.Srv).ToReviewStatus} {
		if got := walk(context.Background(), key); got.OK() || !strings.HasPrefix(got.Output, "Jira follows no move to ") || len(got.Statuses) != 0 {
			t.Errorf("no merged or review status: %+v", got)
		}
	}
	if n := len(testkit.Invocations(t, twgLog)) - before; n != 0 {
		t.Errorf("twg ran %d times", n)
	}
}

func TestPickTowardMerged(t *testing.T) {
	w := config.ExampleFlow.Workflow()
	tr := func(id, name, to string) TwgTransition { return TwgTransition{ID: id, Name: name, ToName: to} }
	wontDo, todo := tr("90", "Won't Do", "Won't Do"), tr("60", "To Do", "To Do")
	for _, c := range []struct {
		name, from string
		list       []TwgTransition
		want       string // the chosen id, "" for none
	}{
		{"In Progress to In Review", "In Progress", []TwgTransition{wontDo, tr("20", "In Review", "In Review"), todo}, "20"},
		{"In Review to Ready to Ship", "In Review", []TwgTransition{wontDo, tr("70", "In Progress", "In Progress"), tr("30", "Ready to Ship", "Ready to Ship")}, "30"},
		{"the furthest along", "To Do", []TwgTransition{tr("10", "In Progress", "In Progress"), tr("20", "In Review", "In Review")}, "20"},
		{"a merged status, any case", "In Progress", []TwgTransition{tr("20", "In Review", "In Review"), tr("9", "Ship", " ready to SHIP ")}, "9"},
		{"by its name where Jira names no target", "In Progress", []TwgTransition{wontDo, {ID: "20", Name: "In Review"}}, "20"},
		{"by its target before its name", "In Progress", []TwgTransition{tr("9", "Ready to Ship", "Won't Do")}, ""},
		{"REST's target", "In Review", []TwgTransition{{ID: "30", Name: "Ship", To: &struct {
			Name string `json:"name"`
		}{"Ready to Ship"}}}, "30"},
		{"never back, nor off the way", "In Review", []TwgTransition{wontDo, tr("70", "In Progress", "In Progress"), todo}, ""},
		{"nothing further from Ready to Ship", "Ready to Ship", []TwgTransition{wontDo, tr("80", "In Review", "In Review"), tr("40", "Released", "Released")}, ""},
		{"from a status off the way", "Blocked", []TwgTransition{tr("30", "Ready to Ship", "Ready to Ship")}, ""},
		{"no id", "In Review", []TwgTransition{tr("", "Ready to Ship", "Ready to Ship")}, ""},
	} {
		got, ok := PickToward(w, c.list, c.from, w.Merged)
		if ok != (c.want != "") || got.ID != c.want {
			t.Errorf("%s: %+v %v, want %q", c.name, got, ok, c.want)
		}
	}
}
