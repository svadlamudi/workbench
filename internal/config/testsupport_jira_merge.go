//go:build darwin || linux

package config

import (
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// JiraFlow is a Jira workflow as twg's stand-in plays it (standIn): the statuses of its path, from the
// first, todo, to the merged one, and the staged one past it, and the ids of its transitions.
type JiraFlow struct {
	Todo, Progress, Review, Merged, Staged string          `json:"-"`
	Ids                                    testkit.FlowIDs `json:"-"`
}

// ExampleFlow is the example profile's workflow (examples/profile), its transitions numbered along it.
var ExampleFlow = JiraFlow{"To Do", "In Progress", "In Review", "Ready to Ship", "Released",
	testkit.FlowIDs{Start: "10", Review: "20", Merge: "30", Stage: "40", Done: "50", Reopen: "60", Unreview: "70", Unmerge: "80", WontDo: "90"}}

// StandInWorkflow is twg's stand-in playing ExampleFlow, the workflow of the tests that move tickets
// through the board's lanes, the status route and the refresh, here and in ticketmerge_test.go.
var StandInWorkflow = ExampleFlow.StandIn()

// StandIn is a stand-in for twg playing the workflow f. It logs each call's arguments (one per line,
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
func (f JiraFlow) StandIn() string {
	return strings.NewReplacer("@TODO@", textx.DashQuote(f.Todo), "@PROGRESS@", textx.DashQuote(f.Progress), "@REVIEW@", textx.DashQuote(f.Review),
		"@MERGED@", textx.DashQuote(f.Merged), "@STAGED@", textx.DashQuote(f.Staged), "@START@", f.Ids.Start, "@TOREVIEW@", f.Ids.Review,
		"@MERGE@", f.Ids.Merge, "@STAGE@", f.Ids.Stage, "@DONE@", f.Ids.Done, "@REOPEN@", f.Ids.Reopen, "@UNREVIEW@", f.Ids.Unreview,
		"@UNMERGE@", f.Ids.Unmerge, "@WONTDO@", f.Ids.WontDo).Replace(`#!/bin/sh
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

// Config is the jira_workflow block of the workflow f.
func (f JiraFlow) Config() *JiraWorkflowConfig {
	return &JiraWorkflowConfig{StartStatus: f.Progress, ReopenStatuses: []string{f.Todo}, Path: []string{f.Todo, f.Progress, f.Review, f.Merged},
		ReviewStatus: f.Review, MergedStatus: f.Merged, PastMerged: []string{f.Staged}, StagedStatus: f.Staged}
}

// Workflow is the workflow f as the config gives it, Jira on.
func (f JiraFlow) Workflow() Workflow {
	return (&Config{TwgCLI: defaultTwgCLI, JiraWorkflow: f.Config()}).EffectiveJiraWorkflow()
}

// MovesBack reports a twg call making a transition of f that takes an issue back, review's to
// progress, merged's to review or progress's to todo, or to Won't Do.
func (f JiraFlow) MovesBack(key string) func(call string) bool {
	return func(call string) bool {
		return slices.ContainsFunc([]string{f.Ids.Unreview, f.Ids.Unmerge, f.Ids.Reopen, f.Ids.WontDo}, func(id string) bool { return call == testkit.MergeMove(key, id) })
	}
}
