//go:build darwin || linux

package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// jiraFlow is a Jira workflow as twg's stand-in plays it (standIn): the statuses of its path, from the
// first, todo, to the merged one, and the staged one past it, and the ids of its transitions.
type jiraFlow struct {
	todo, progress, review, merged, staged string
	ids                                    flowIDs
}

// flowIDs are the transitions of a jiraFlow: forward along the path, on to staged and to Done; back
// from progress to todo, from review to progress and from merged to review; and to Won't Do.
type flowIDs struct {
	start, review, merge, stage, done, reopen, unreview, unmerge, wontDo string
}

// exampleFlow is the example profile's workflow (examples/profile), its transitions numbered along it.
var exampleFlow = jiraFlow{"To Do", "In Progress", "In Review", "Ready to Ship", "Released",
	flowIDs{"10", "20", "30", "40", "50", "60", "70", "80", "90"}}

// standInWorkflow is twg's stand-in playing exampleFlow, the workflow of the tests that move tickets
// through the board's lanes, the status route and the refresh, here and in ticketmerge_test.go.
var standInWorkflow = exampleFlow.standIn()

// standIn is a stand-in for twg playing the workflow f. It logs each call's arguments (one per line,
// then ----) and keeps each issue's status in status-<KEY> in the env's root, todo while there is none.
// A read of an issue prints its status and the status's category: new for todo, done for Done and
// Won't Do, else indeterminate, staged included, as Done still follows it, unless category-<KEY> holds
// another. A list of an issue's transitions prints those of its status as twg 1.3.3 does, data a list
// of {id, name, toName}: todo's Won't Do and progress; progress's Won't Do, review and todo; review's
// Won't Do, progress and merged; merged's Won't Do, review and staged; staged's Done; none for any
// other status. A transition made moves the issue to the status it is named after, unless bounce-<KEY>
// exists, which leaves it where it was. Files in the env's root take transitions away or make a call
// fail while they exist: no-review takes review away from progress, no-merge merged away from review,
// and fail-get, fail-list and fail-move fail the reads, the lists and the transitions. after-list-<KEY>
// and after-get-<KEY> move the issue to the status they hold once a list of its transitions, or a read
// of it, has answered, as a teammate or an automation could meanwhile, and go. hold-list holds the
// lists while it exists. Its placeholders @LOG@ and @TMP@ are the log and the env's root.
func (f jiraFlow) standIn() string {
	return strings.NewReplacer("@TODO@", dashQuote(f.todo), "@PROGRESS@", dashQuote(f.progress), "@REVIEW@", dashQuote(f.review),
		"@MERGED@", dashQuote(f.merged), "@STAGED@", dashQuote(f.staged), "@START@", f.ids.start, "@TOREVIEW@", f.ids.review,
		"@MERGE@", f.ids.merge, "@STAGE@", f.ids.stage, "@DONE@", f.ids.done, "@REOPEN@", f.ids.reopen, "@UNREVIEW@", f.ids.unreview,
		"@UNMERGE@", f.ids.unmerge, "@WONTDO@", f.ids.wontDo).Replace(`#!/bin/sh
log=@LOG@ tmp=@TMP@
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
refuse() { printf 'ok: false\nerror:\n  code: "TWG_TOOL_EXECUTION_FAILED"\n  message: "%s"\noutput_files:\n  stdout: "/nonexistent.json"\n' "$1"; exit 1; }
status() { cat "$tmp/status-$1" 2>/dev/null || echo @TODO@; }
category() {
	if [ -e "$tmp/category-$1" ]; then cat "$tmp/category-$1"; return; fi
	case "$(status "$1")" in
	@TODO@) echo new ;;
	Done|"Won't Do") echo done ;;
	*) echo indeterminate ;;
	esac
}
offers() {
	case "$1" in
	@TODO@) echo "@WONTDO@ Won't Do"; echo @START@ @PROGRESS@ ;;
	@PROGRESS@) echo "@WONTDO@ Won't Do"; [ -e "$tmp/no-review" ] || echo @TOREVIEW@ @REVIEW@; echo @REOPEN@ @TODO@ ;;
	@REVIEW@) echo "@WONTDO@ Won't Do"; echo @UNREVIEW@ @PROGRESS@; [ -e "$tmp/no-merge" ] || echo @MERGE@ @MERGED@ ;;
	@MERGED@) echo "@WONTDO@ Won't Do"; echo @UNMERGE@ @REVIEW@; echo @STAGE@ @STAGED@ ;;
	@STAGED@) echo '@DONE@ Done' ;;
	esac
}
meanwhile() { if [ -e "$tmp/$1-$2" ]; then cat "$tmp/$1-$2" > "$tmp/status-$2"; rm -f "$tmp/$1-$2"; fi; }
case "$1 $2 $3" in
'jira workitem get')
	if [ -e "$tmp/fail-get" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	printf '{"data":[{"key":"%s","status":{"name":"%s","statusCategory":{"key":"%s"}}}]}\n' "$4" "$(status "$4")" "$(category "$4")"
	meanwhile after-get "$4" ;;
'jira workitem transition')
	if [ "$6" = --transition-id ]; then
		if [ -e "$tmp/fail-move" ]; then refuse 'The transition is not valid for the issue.'; fi
		to=$(offers "$(status "$5")" | sed -n "s/^$7 //p")
		if [ -z "$to" ]; then refuse "Transition $7 is not valid for $5."; fi
		[ -e "$tmp/bounce-$5" ] || printf '%s\n' "$to" > "$tmp/status-$5"
		echo "moved $5 by $7"
		exit
	fi
	while [ -e "$tmp/hold-list" ]; do sleep 0.05; done
	if [ -e "$tmp/fail-list" ]; then refuse 'The issue cannot be read right now.'; fi
	list= sep=
	while read -r id name; do
		[ -n "$id" ] || continue
		list="$list$sep{\"id\":\"$id\",\"name\":\"$name\",\"toName\":\"$name\"}" sep=,
	done <<EOF
$(offers "$(status "$5")")
EOF
	printf '{"data":[%s]}\n' "$list"
	meanwhile after-list "$5" ;;
*) echo "twg: unknown command $*" >&2; exit 1 ;;
esac
`)
}

// config is the jira_workflow block of the workflow f.
func (f jiraFlow) config() *jiraWorkflowConfig {
	return &jiraWorkflowConfig{StartStatus: f.progress, ReopenStatuses: []string{f.todo}, Path: []string{f.todo, f.progress, f.review, f.merged},
		ReviewStatus: f.review, MergedStatus: f.merged, PastMerged: []string{f.staged}, StagedStatus: f.staged}
}

// workflow is the workflow f as the config gives it, Jira on.
func (f jiraFlow) workflow() workflow {
	return (&config{TwgCLI: defaultTwgCLI, JiraWorkflow: f.config()}).jiraWorkflow()
}

// movesBack reports a twg call making a transition of f that takes an issue back, review's to
// progress, merged's to review or progress's to todo, or to Won't Do.
func (f jiraFlow) movesBack(key string) func(call string) bool {
	return func(call string) bool {
		return slices.ContainsFunc([]string{f.ids.unreview, f.ids.unmerge, f.ids.reopen, f.ids.wontDo}, func(id string) bool { return call == mergeMove(key, id) })
	}
}

// newFlowEnv is a ticket env whose Jira workflow is f, played by twg's stand-in, and whose To Do lane is
// fetched only when a test asks.
func newFlowEnv(t *testing.T, f jiraFlow) (e *ticketEnv, twgLog string) {
	t.Helper()
	e = newTicketEnv(t)
	twgLog = filepath.Join(e.root, "twg.log")
	writeScript(t, filepath.Join(e.bin, "twg"), f.standIn(), "@LOG@", twgLog, "@TMP@", e.root)
	e.srv.cfg.TwgCLI = "twg"
	e.srv.cfg.JiraWorkflow = f.config()
	jiraOpsOf(e.srv).autoFetch = false
	return e, twgLog
}

// newMergeEnv is a ticket env of the lanes' workflow, exampleFlow (newFlowEnv).
func newMergeEnv(t *testing.T) (e *ticketEnv, twgLog string) {
	t.Helper()
	return newFlowEnv(t, exampleFlow)
}

// inJira puts an issue in a status of the stand-in's workflow.
func (e *ticketEnv) inJira(t *testing.T, key, status string) {
	t.Helper()
	writeFile(t, filepath.Join(e.root, "status-"+key), status+"\n")
}

// jiraStatus is an issue's status in the stand-in's workflow, exampleFlow's first while it has none.
func (e *ticketEnv) jiraStatus(t *testing.T, key string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(e.root, "status-"+key))
	if errors.Is(err, fs.ErrNotExist) {
		return exampleFlow.todo
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(data))
}

// mergeEntry writes a ledger entry of a ticket in status, with jira_sync as the ticket tool's board
// --refresh last read its issue: in jiraStatus, checked at checked.
func (e *ticketEnv) mergeEntry(t *testing.T, key, status, jiraStatus string, checked time.Time) {
	t.Helper()
	writeFile(t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Ship it", "status": %q, "completed": null, "repos": {}, "sessions": {}, `+
		`"jira_sync": {"status": %q, "category": "indeterminate", "summary": "Ship it", "checked": %q}}`, key, status, jiraStatus, rfc3339(checked)))
}

// The twg calls of a walk.
func mergeRead(key string) string {
	return "jira workitem get " + key + " --fields " + mergeFields + " -o json"
}

func mergeList(key string) string { return "jira workitem transition --id " + key + " -o json" }

func mergeMove(key, id string) string {
	return "jira workitem transition --id " + key + " --transition-id " + id
}

// Moving a ticket to the merged lane takes its issue to the workflow's merged status from what Jira
// says of it then: one on its way walks forward a transition at a time, each step listing the
// transitions, then reading the issue and going by the status read; one there already, or past it,
// is left as it is; and one in a status off the way, or that Jira offers no way forward from, fails
// the step, which says what it moved before. Won't Do is never taken, nor a transition back, even
// when the issue moves on in Jira as it walks: a step never goes by a status read before its list.
func TestJiraToMergedStatus(t *testing.T) {
	key := "PROJ-1003"
	read, list := "twg "+mergeRead(key), "twg "+mergeList(key)
	walked := func(statuses ...string) []string { return statuses }
	looked := []string{mergeList(key), mergeRead(key)} // a step's list and read
	steps := func(moves ...string) []string {
		var calls []string
		for _, id := range moves {
			calls = append(calls, mergeList(key), mergeRead(key), mergeMove(key, id))
		}
		return append(calls, looked...)
	}
	for _, c := range []struct {
		name   string
		status string            // the issue's, before
		files  map[string]string // what the stand-in finds in the env's root
		step   cliStep
		walked []string
		twg    []string
		after  string // its status in Jira after
	}{
		{"In Progress, in two steps", "In Progress", nil,
			cliStep{Cmd: read, Output: key + ": In Progress → In Review → Ready to Ship"}, walked("In Progress", "In Review", "Ready to Ship"),
			steps("20", "30"), "Ready to Ship"},
		{"In Review, in one", "In Review", nil,
			cliStep{Cmd: read, Output: key + ": In Review → Ready to Ship"}, walked("In Review", "Ready to Ship"), steps("30"), "Ready to Ship"},
		{"To Do, in the path's steps", "To Do", nil,
			cliStep{Cmd: read, Output: key + ": To Do → In Progress → In Review → Ready to Ship"}, walked("To Do", "In Progress", "In Review", "Ready to Ship"),
			steps("10", "20", "30"), "Ready to Ship"},
		{"Ready to Ship already", "Ready to Ship", nil,
			cliStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		{"Ready to Ship in the done category", "Ready to Ship", map[string]string{"category-" + key: "done"},
			cliStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		{"Ready to Ship in another case", "ready to SHIP", nil,
			cliStep{Cmd: read, Output: key + " is ready to SHIP in Jira already; left as it is"}, walked("ready to SHIP"), looked, "ready to SHIP"},
		// In progress by its category, past the merged status by its name.
		{"Released", "Released", nil,
			cliStep{Cmd: read, Output: key + " is Released in Jira, past Ready to Ship; left as it is"}, walked("Released"), looked, "Released"},
		{"Done", "Done", nil,
			cliStep{Cmd: read, Output: key + " is Done in Jira, past Ready to Ship; left as it is"}, walked("Done"), looked, "Done"},
		{"Won't Do", "Won't Do", nil,
			cliStep{Cmd: read, Output: key + " is Won't Do in Jira, past Ready to Ship; left as it is"}, walked("Won't Do"), looked, "Won't Do"},
		{"a status off the way", "Blocked", nil,
			cliStep{Cmd: read, ExitCode: 1, Output: key + " is Blocked in Jira, not on the way to Ready to Ship"}, walked("Blocked"), looked, "Blocked"},
		// In Progress then offers Won't Do and To Do alone: back, and off the way.
		{"no way forward", "In Progress", map[string]string{"no-review": ""},
			cliStep{Cmd: list, ExitCode: 1, Output: "no transition toward Ready to Ship from In Progress (it offers Won't Do, To Do)"}, walked("In Progress"),
			looked, "In Progress"},
		{"stuck after a step", "In Progress", map[string]string{"no-merge": ""},
			cliStep{Cmd: list, ExitCode: 1, Output: "moved it to In Review; then no transition toward Ready to Ship from In Review (it offers Won't Do, In Progress)"},
			walked("In Progress", "In Review"), steps("20"), "In Review"},
		// Each transition leaves the issue where it was, as an automation moving it back would.
		{"the path's steps", "In Progress", map[string]string{"bounce-" + key: ""},
			cliStep{Cmd: read, ExitCode: 1, Output: "moved it to In Progress, In Progress and In Progress; then it is still In Progress, short of Ready to Ship after 3 transitions"},
			walked("In Progress", "In Progress", "In Progress", "In Progress"), steps("20", "20", "20"), "In Progress"},
		// An automation takes it to the merged status as its PR merges: after the list, it is there already.
		{"moved on as it is listed", "In Progress", map[string]string{"after-list-" + key: "Ready to Ship\n"},
			cliStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		// After the read, the transition chosen from In Progress's list is not Jira's to make from
		// Ready to Ship: the step fails, and moving the ticket again finds the issue there.
		{"moved on as it is read", "In Progress", map[string]string{"after-get-" + key: "Ready to Ship\n"},
			cliStep{Cmd: "twg " + mergeMove(key, "20"), ExitCode: 1, Output: "twg jira workitem transition: Transition 20 is not valid for " + key + "."},
			walked("In Progress"), []string{mergeList(key), mergeRead(key), mergeMove(key, "20")}, "Ready to Ship"},
		{"twg fails at the read", "In Progress", map[string]string{"fail-get": ""},
			cliStep{Cmd: read, ExitCode: 1, Output: "twg jira workitem get: twg: the token expired"}, walked(), looked, "In Progress"},
		{"twg fails at the list", "In Progress", map[string]string{"fail-list": ""},
			cliStep{Cmd: list, ExitCode: 1, Output: "twg jira workitem transition: The issue cannot be read right now."}, walked("In Progress"),
			looked, "In Progress"},
		{"twg fails at the list of an issue left as it is", "Ready to Ship", map[string]string{"fail-list": ""},
			cliStep{Cmd: read, Output: key + " is Ready to Ship in Jira already; left as it is"}, walked("Ready to Ship"), looked, "Ready to Ship"},
		{"twg fails at the move", "In Review", map[string]string{"fail-move": ""},
			cliStep{Cmd: "twg " + mergeMove(key, "30"), ExitCode: 1, Output: "twg jira workitem transition: The transition is not valid for the issue."},
			walked("In Review"), []string{mergeList(key), mergeRead(key), mergeMove(key, "30")}, "In Review"},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := newFlowEnv(t, exampleFlow)
			e.inJira(t, key, c.status)
			for name, content := range c.files {
				writeFile(t, filepath.Join(e.root, name), content)
			}
			got := jiraOpsOf(e.srv).toMergedStatus(context.Background(), key)
			if got.cliStep != c.step || !slices.Equal(got.Statuses, c.walked) {
				t.Errorf("step %+v\nwant %+v %q", got, c.step, c.walked)
			}
			if calls := joined(invocations(t, twgLog)); !slices.Equal(calls, c.twg) {
				t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(c.twg, "\n"))
			}
			if calls := joined(invocations(t, twgLog)); slices.ContainsFunc(calls, exampleFlow.movesBack(key)) {
				t.Error("it moved the issue back, or to Won't Do")
			}
			if after := e.jiraStatus(t, key); after != c.after {
				t.Errorf("Jira has it %s after", after)
			}
		})
	}

	off := newTicketEnv(t)
	off.srv.cfg.JiraWorkflow = exampleFlow.config()
	got := jiraOpsOf(off.srv).toMergedStatus(context.Background(), key)
	if got.cliStep != (cliStep{Cmd: read, ExitCode: 1, Output: errJiraOff.Error()}) || len(got.Statuses) != 0 {
		t.Errorf("without twg: %+v", got)
	}
}

// A walk follows the workflow configured: its path, its merged status and the steps the path takes, a
// longer path walked in more of them; a workflow of no merged status walks nothing.
func TestJiraWalkFollowsTheWorkflow(t *testing.T) {
	const key = "PROJ-1003"
	e, twgLog := newFlowEnv(t, exampleFlow)
	e.inJira(t, key, "In Progress")
	e.srv.cfg.JiraWorkflow.Path = []string{"Backlog", "To Do", "In Progress", "In Review", "Ready to Ship"}
	writeFile(t, filepath.Join(e.root, "bounce-"+key), "")
	if got := jiraOpsOf(e.srv).toMergedStatus(context.Background(), key); got.ok() || len(got.Statuses) != 5 ||
		!strings.HasSuffix(got.Output, "short of Ready to Ship after 4 transitions") {
		t.Errorf("a path of five statuses: %+v", got)
	}

	e.srv.cfg.JiraWorkflow = &jiraWorkflowConfig{StartStatus: "In Progress", ReopenStatuses: []string{"To Do"}}
	before := len(invocations(t, twgLog))
	for _, walk := range []func(context.Context, string) mergeStep{jiraOpsOf(e.srv).toMergedStatus, jiraOpsOf(e.srv).toReviewStatus} {
		if got := walk(context.Background(), key); got.ok() || !strings.HasPrefix(got.Output, "Jira follows no move to ") || len(got.Statuses) != 0 {
			t.Errorf("no merged or review status: %+v", got)
		}
	}
	if n := len(invocations(t, twgLog)) - before; n != 0 {
		t.Errorf("twg ran %d times", n)
	}
}

func TestPickTowardMerged(t *testing.T) {
	w := exampleFlow.workflow()
	tr := func(id, name, to string) twgTransition { return twgTransition{ID: id, Name: name, ToName: to} }
	wontDo, todo := tr("90", "Won't Do", "Won't Do"), tr("60", "To Do", "To Do")
	for _, c := range []struct {
		name, from string
		list       []twgTransition
		want       string // the chosen id, "" for none
	}{
		{"In Progress to In Review", "In Progress", []twgTransition{wontDo, tr("20", "In Review", "In Review"), todo}, "20"},
		{"In Review to Ready to Ship", "In Review", []twgTransition{wontDo, tr("70", "In Progress", "In Progress"), tr("30", "Ready to Ship", "Ready to Ship")}, "30"},
		{"the furthest along", "To Do", []twgTransition{tr("10", "In Progress", "In Progress"), tr("20", "In Review", "In Review")}, "20"},
		{"a merged status, any case", "In Progress", []twgTransition{tr("20", "In Review", "In Review"), tr("9", "Ship", " ready to SHIP ")}, "9"},
		{"by its name where Jira names no target", "In Progress", []twgTransition{wontDo, {ID: "20", Name: "In Review"}}, "20"},
		{"by its target before its name", "In Progress", []twgTransition{tr("9", "Ready to Ship", "Won't Do")}, ""},
		{"REST's target", "In Review", []twgTransition{{ID: "30", Name: "Ship", To: &struct {
			Name string `json:"name"`
		}{"Ready to Ship"}}}, "30"},
		{"never back, nor off the way", "In Review", []twgTransition{wontDo, tr("70", "In Progress", "In Progress"), todo}, ""},
		{"nothing further from Ready to Ship", "Ready to Ship", []twgTransition{wontDo, tr("80", "In Review", "In Review"), tr("40", "Released", "Released")}, ""},
		{"from a status off the way", "Blocked", []twgTransition{tr("30", "Ready to Ship", "Ready to Ship")}, ""},
		{"no id", "In Review", []twgTransition{tr("", "Ready to Ship", "Ready to Ship")}, ""},
	} {
		got, ok := pickToward(w, c.list, c.from, w.merged)
		if ok != (c.want != "") || got.ID != c.want {
			t.Errorf("%s: %+v %v, want %q", c.name, got, ok, c.want)
		}
	}
}

// mergeAnswer is POST /api/tickets/status's answer for a move to merged, either way.
type mergeAnswer struct {
	OK     bool
	Output string
	Key    string
	Error  string
	Jira   *mergeStep
}

// Moving a Jira ticket to merged moves its issue to the merged status first, then runs the ticket
// tool's set; when Jira cannot, the ticket stays where it was and the answer, a 502, says why, unless
// leaveJira asked to leave Jira as it is. An nt- key, or another status, never runs twg, and while
// Jira is off (no twg) the move runs only the set.
func TestTicketsStatusMerged(t *testing.T) {
	f := exampleFlow
	e, twgLog := newMergeEnv(t)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	e.mergeEntry(t, "PROJ-1003", "in-review", f.progress, checked)
	e.mergeEntry(t, "PROJ-1034", "in-review", "Blocked", checked)
	e.mergeEntry(t, "PROJ-12", "implementing", f.progress, checked)
	writeFile(t, filepath.Join(e.tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "status": "in-review"}`)
	e.inJira(t, "PROJ-1003", f.progress)
	e.inJira(t, "PROJ-1034", "Blocked")
	move := func(body map[string]any) (int, mergeAnswer, []string) {
		t.Helper()
		before := len(invocations(t, twgLog))
		rec := call(t, e.mux, "POST", "/api/tickets/status", body)
		return rec.Code, decode[mergeAnswer](t, rec), joined(invocations(t, twgLog)[before:])
	}

	code, got, calls := move(map[string]any{"key": "PROJ-1003", "status": "merged"})
	want := mergeStep{cliStep: cliStep{Cmd: "twg " + mergeRead("PROJ-1003"), Output: "PROJ-1003: " + f.progress + " → " + f.review + " → " + f.merged},
		Statuses: []string{f.progress, f.review, f.merged}}
	if code != http.StatusOK || !got.OK || got.Output != "PROJ-1003: status=merged" || got.Jira == nil || got.Jira.cliStep != want.cliStep ||
		!slices.Equal(got.Jira.Statuses, want.Statuses) {
		t.Errorf("merged: %d %+v, jira %+v", code, got, got.Jira)
	}
	if len(calls) != 8 {
		t.Errorf("twg calls: %q", calls)
	}
	if len(jiraOpsOf(e.srv).kick) != 1 {
		t.Error("no To Do fetch was asked for")
	}

	code, got, calls = move(map[string]any{"key": "PROJ-1034", "status": "merged"})
	if code != http.StatusBadGateway || got.Key != "PROJ-1034" || got.Jira == nil || got.Jira.ExitCode != 1 ||
		got.Error != "could not move PROJ-1034 to "+f.merged+": PROJ-1034 is Blocked in Jira, not on the way to "+f.merged+"; the ticket was not moved" ||
		got.Jira.Output != "PROJ-1034 is Blocked in Jira, not on the way to "+f.merged || !slices.Equal(calls, []string{mergeList("PROJ-1034"), mergeRead("PROJ-1034")}) {
		t.Errorf("Jira refused: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["PROJ-1034"].Status != "in-review" {
		t.Errorf("the ticket moved: %s", tickets["PROJ-1034"].Status)
	}

	// Moved anyway: Jira left as it is.
	for _, body := range []map[string]any{
		{"key": "PROJ-1034", "status": "merged", "leaveJira": true},
		{"key": "nt-fix-login", "status": "merged"},
		{"key": "PROJ-12", "status": "parked"},
	} {
		if code, got, calls := move(body); code != http.StatusOK || !got.OK || got.Jira != nil || len(calls) != 0 {
			t.Errorf("%v: %d %+v, twg calls %q", body, code, got, calls)
		}
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-12", "status": "merged", "leaveJira": "maybe"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad leaveJira: %d %s", rec.Code, rec.Body)
	}
	wantCLI := []string{"set PROJ-1003 status merged", "set PROJ-1034 status merged", "set nt-fix-login status merged", "set PROJ-12 status parked"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls: %q", calls)
	}

	off := newTicketEnv(t)
	off.srv.cfg.JiraWorkflow = f.config()
	off.mergeEntry(t, "PROJ-1003", "in-review", f.progress, checked)
	rec := call(t, off.mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1003", "status": "merged"})
	if got := decode[mergeAnswer](t, rec); rec.Code != http.StatusOK || !got.OK || got.Jira != nil {
		t.Errorf("without twg: %d %s", rec.Code, rec.Body)
	}
	if calls := joined(invocations(t, off.cliLog)); !slices.Equal(calls, []string{"set PROJ-1003 status merged"}) {
		t.Errorf("without twg, the ticket tool ran %q", calls)
	}
}

// A move to the merged lane holds the CLI lock from before its walk in Jira until its ticket set, so
// that a move of the ticket asked meanwhile waits for it: one to another lane lands last, as it would
// have without Jira, and a second move to the merged lane finds the issue in the merged status rather
// than walking it alongside the first, which could take it back.
func TestTicketsStatusMergedInTurn(t *testing.T) {
	f := exampleFlow
	key := "PROJ-1003"
	walk := []string{mergeList(key), mergeRead(key), mergeMove(key, f.ids.review), mergeList(key), mergeRead(key), mergeMove(key, f.ids.merge), mergeList(key), mergeRead(key)}
	for _, c := range []struct {
		then   string   // the status of the move asked while the first walks
		cli    []string // the ticket calls, in order
		jira   string   // what the second move's answer says was done in Jira; "" for nothing
		twg    []string
		status string // the ledger's after both
	}{
		{statusParked, []string{"set PROJ-1003 status merged", "set PROJ-1003 status parked"}, "", walk, statusParked},
		{statusMerged, []string{"set PROJ-1003 status merged", "set PROJ-1003 status merged"}, key + " is " + f.merged + " in Jira already; left as it is",
			append(slices.Clone(walk), mergeList(key), mergeRead(key)), statusMerged},
	} {
		t.Run("then "+c.then, func(t *testing.T) {
			e, twgLog := newMergeEnv(t)
			e.mergeEntry(t, key, "in-review", f.progress, time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC))
			e.inJira(t, key, f.progress)
			hold := filepath.Join(e.root, "hold-list")
			writeFile(t, hold, "")
			move := func(status string) <-chan *httptest.ResponseRecorder {
				answer := make(chan *httptest.ResponseRecorder, 1)
				go func() {
					answer <- call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": key, "status": status})
				}()
				return answer
			}
			first := move(statusMerged)
			if !eventually(10*time.Second, func() bool { return slices.Contains(joined(invocations(t, twgLog)), mergeList(key)) }) {
				t.Fatal("the walk never listed the transitions")
			}
			select {
			case e.o.cli <- struct{}{}:
				<-e.o.cli
				t.Error("the CLI lock is free while Jira walks")
			default:
			}
			second := move(c.then)
			if err := os.Remove(hold); err != nil {
				t.Fatal(err)
			}
			a, b := <-first, <-second
			if got := decode[mergeAnswer](t, a); a.Code != http.StatusOK || !got.OK || got.Jira == nil ||
				!slices.Equal(got.Jira.Statuses, []string{f.progress, f.review, f.merged}) {
				t.Errorf("the first move: %d %s", a.Code, a.Body)
			}
			if got := decode[mergeAnswer](t, b); b.Code != http.StatusOK || !got.OK || (got.Jira == nil) != (c.jira == "") || got.Jira != nil && got.Jira.Output != c.jira {
				t.Errorf("the move to %s: %d %s", c.then, b.Code, b.Body)
			}
			if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, c.cli) {
				t.Errorf("ticket calls: %q, want %q", calls, c.cli)
			}
			if calls := joined(invocations(t, twgLog)); !slices.Equal(calls, c.twg) || slices.ContainsFunc(calls, f.movesBack(key)) {
				t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(c.twg, "\n"))
			}
			if _, tickets := ticketEnvDashboard(e, t); tickets[key].Status != c.status {
				t.Errorf("the ledger has it %s", tickets[key].Status)
			}
		})
	}
}

// The board shows the Jira status a move to the merged lane read at once, in place of the ledger's
// older one, so that a ticket moved to the merged lane does not show as out of step with Jira; once
// the ledger reads Jira after it, the ledger's shows again.
func TestDashboardShowsTheStatusAMoveRead(t *testing.T) {
	f := exampleFlow
	e, _ := newMergeEnv(t)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	moved := checked.Add(time.Hour)
	jiraOpsOf(e.srv).now = func() time.Time { return moved }
	for _, key := range []string{"PROJ-1003", "PROJ-1004"} {
		e.mergeEntry(t, key, "in-review", f.progress, checked)
		e.inJira(t, key, f.progress)
	}
	for _, body := range []map[string]any{{"key": "PROJ-1003", "status": "merged"}, {"key": "PROJ-1004", "status": "merged", "leaveJira": true}} {
		if rec := call(t, e.mux, "POST", "/api/tickets/status", body); rec.Code != http.StatusOK {
			t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
		}
	}
	_, tickets := ticketEnvDashboard(e, t)
	if got := tickets["PROJ-1003"]; got.Status != statusMerged || got.Jira == nil ||
		*got.Jira != (jiraSync{Status: f.merged, Category: categoryInProgress, Summary: "Ship it", Checked: rfc3339(moved)}) ||
		got.Mismatch != "" || slices.Contains(got.Flags, "jira-mismatch") {
		t.Errorf("moved through Jira: %+v, jira %+v", got, got.Jira)
	}
	if got := tickets["PROJ-1004"]; got.Jira == nil || got.Jira.Status != f.progress || got.Mismatch != "board merged, Jira still "+f.progress {
		t.Errorf("moved leaving Jira as it is: %+v, jira %+v", got, got.Jira)
	}

	// The ticket tool's board --refresh reads Jira again.
	e.mergeEntry(t, "PROJ-1003", statusMerged, f.staged, moved.Add(time.Minute))
	_, tickets = ticketEnvDashboard(e, t)
	if got := tickets["PROJ-1003"].Jira; got == nil || got.Status != f.staged || got.Checked != rfc3339(moved.Add(time.Minute)) {
		t.Errorf("after the ledger read Jira: %+v", got)
	}
	if got := tickets["PROJ-1003"]; got.Column != columnStaging || got.Mismatch != "" || slices.Contains(got.Flags, "jira-mismatch") {
		t.Errorf("on staging: column %q, mismatch %q, flags %v", got.Column, got.Mismatch, got.Flags)
	}
	jiraOpsOf(e.srv).mu.Lock()
	reads := len(jiraOpsOf(e.srv).reads)
	jiraOpsOf(e.srv).mu.Unlock()
	if reads != 0 {
		t.Errorf("%d reads kept", reads)
	}
}
