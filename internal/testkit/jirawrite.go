//go:build darwin || linux

package testkit

import (
	"errors"
	"io/fs"
	"os"
	"strings"
	"testing"
)

// StandInTwgWrites plays twg 1.3.8 for the Jira writes of the agent's cards, against DEMO-11 to DEMO-14
// and the issues it creates. It logs each call's arguments, each ended by \037, then \035, what it
// read on stdin, and \036, so that an argument of many lines reads back whole (StandInCalls). It reads
// the options of a write as Workbench gives them, --name=value (twgOpt), and no other way. An issue is
// Open unless status-<KEY> names its status, and its links are links-<KEY>'s. A create makes
// next-key's key, DEMO-21 without it, and answers it as twg's create does; create-answers-nothing
// makes it answer no key, the issue made all the same. The To Do lane lists DEMO-11 and the DEMO
// issues created. A transition offers Start Progress (21, to In Progress), Ready for review (31, to In
// Review) and Done (41), and makes the issue's status the one it goes to. A project is visible to
// twg jira space get while space-<PROJECT> exists. twg user get names any account Alice Example, twg
// teams get any team Widgets team, and create-metadata gives Story points and Component, its values
// Backend and Frontend. Files in the env's root make a call fail while they exist: fail-create,
// fail-update, fail-transition, fail-comment, fail-link, fail-get, fail-query, fail-space and
// fail-user; slow-<command>, create or comment, holds that command until the file goes.
const StandInTwgWrites = `#!/bin/sh
log=@LOG@ tmp=@TMP@
rec=$(mktemp "$tmp/rec.XXXXXX")
{ for a in "$@"; do printf '%s\037' "$a"; done; printf '\035'; cat; printf '\036'; } > "$rec"
cat "$rec" >> "$log"; rm -f "$rec"
refuse() { printf 'ok: false\nerror:\n  code: "TWG_TOOL_EXECUTION_FAILED"\n  message: "%s"\noutput_files:\n  stdout: "/nonexistent.json"\n' "$1"; exit 1; }
opt() { name=$1; shift; for a in "$@"; do case "$a" in "--$name="*) printf '%s' "${a#*=}"; return 0 ;; esac; done; return 1; }
hold() { while [ -e "$tmp/slow-$1" ]; do sleep 0.05; done; }
known() { case "$1" in DEMO-1[1-4]) return 0 ;; esac; [ -e "$tmp/created-$1" ]; }
unknown() { refuse "Issue $1 does not exist or you do not have permission to see it."; }
status() { if [ -f "$tmp/status-$1" ]; then cat "$tmp/status-$1"; else echo Open; fi; }
category() { case "$1" in Done) echo done ;; Open) echo new ;; *) echo indeterminate ;; esac; }
issue() {
	st=$(status "$1") links='[]'
	if [ -f "$tmp/links-$1" ]; then links=$(cat "$tmp/links-$1"); fi
	printf '{"key":"%s","summary":"Ship %s","status":{"name":"%s","statusCategory":{"key":"%s"}},"priority":{"name":"Medium"},"issuetype":{"name":"Task"},"issuelinks":%s,"self":"https://api.atlassian.com/ex/jira/c1/rest/api/3/issue/1","url":"https://example.atlassian.net/browse/%s"}' \
		"$1" "$1" "$st" "$(category "$st")" "$links" "$1"
}
case "$1 $2 $3" in
'jira space get')
	if [ -e "$tmp/fail-space" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	if [ ! -e "$tmp/space-$4" ]; then refuse "No project could be found with key '$4'."; fi
	printf '{"apiVersion":"v2","command":"jira.space.get","data":{"id":"10100","key":"%s","name":"Project %s"}}\n' "$4" "$4" ;;
'jira workitem query')
	if [ -e "$tmp/fail-query" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	printf '{"data":{"issues":['
	issue DEMO-11
	for f in "$tmp"/created-DEMO-*; do [ -e "$f" ] || continue; printf ','; issue "${f##*/created-}"; done
	printf ']}}\n' ;;
'jira workitem get')
	if [ -e "$tmp/fail-get" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	known "$4" || unknown "$4"
	printf '{"data":['; issue "$4"; printf ']}\n' ;;
'jira workitem create')
	hold create
	if [ -e "$tmp/fail-create" ]; then refuse "Issue type 'Taks' does not exist."; fi
	key=DEMO-21
	if [ -f "$tmp/next-key" ]; then key=$(cat "$tmp/next-key"); fi
	touch "$tmp/created-$key"
	if [ -e "$tmp/create-answers-nothing" ]; then echo '{"apiVersion":"v2","command":"jira.workitem.create","data":{}}'; exit; fi
	printf '{"apiVersion":"v2","command":"jira.workitem.create","data":{"id":"121","key":"%s","self":"https://api.atlassian.com/ex/jira/c1/rest/api/3/issue/121"}}\n' "$key" ;;
'jira workitem update')
	id=$(opt id "$@")
	known "$id" || unknown "$id"
	if [ -e "$tmp/fail-update" ]; then refuse 'The team does not exist.'; fi
	echo "updated $id" ;;
'jira workitem transition')
	id=$(opt id "$@")
	known "$id" || unknown "$id"
	if tid=$(opt transition-id "$@"); then
		if [ -e "$tmp/fail-transition" ]; then refuse 'The transition is not valid for the issue.'; fi
		case "$tid" in 21) to='In Progress' ;; 31) to='In Review' ;; 41) to=Done ;; *) refuse "Transition $tid is not valid." ;; esac
		echo "$to" > "$tmp/status-$id"
		echo "moved $id by $tid"
		exit
	fi
	echo '{"data":{"transitions":[{"id":"21","name":"Start Progress","toName":"In Progress"},{"id":"31","name":"Ready for review","toName":"In Review"},{"id":"41","name":"Done","toName":"Done"}]}}' ;;
'jira workitem comment')
	hold comment
	id=$(opt issue-id "$@")
	known "$id" || unknown "$id"
	if [ -e "$tmp/fail-comment" ]; then refuse 'Comment body can not be empty!'; fi
	echo '{"apiVersion":"v2","command":"jira.workitem.comment.create","data":{"id":"10001"}}' ;;
'jira workitem link')
	id=$(opt id "$@") target=$(opt target-id "$@") type=$(opt link-type-id "$@")
	known "$id" || unknown "$id"
	known "$target" || unknown "$target"
	if [ -e "$tmp/fail-link" ]; then refuse "No issue link type with name '$type' found."; fi
	case "$type" in Blocks) out=blocks in='is blocked by' ;; *) out='relates to' in='relates to' ;; esac
	printf '[{"type":{"name":"%s","inward":"%s","outward":"%s"},"outwardIssue":{"key":"%s","fields":{"summary":"Ship %s","status":{"name":"Open"}}}}]' "$type" "$in" "$out" "$target" "$target" > "$tmp/links-$id"
	echo linked ;;
'user get '*)
	id=$(opt account-id "$@")
	if [ -e "$tmp/fail-user" ]; then refuse "No user with account ID $id."; fi
	printf '{"apiVersion":"v2","command":"user.get","data":{"accountId":"%s","name":"Alice Example","email":"alice@example.com"}}\n' "$id" ;;
'teams get '*)
	printf '{"apiVersion":"v2","command":"teams.get","data":{"id":"%s","displayName":"Widgets team"}}\n' "$3" ;;
'jira workitem field')
	printf '{"apiVersion":"v2","data":{"fields":[{"fieldId":"customfield_12345","name":"Story points","required":false},{"fieldId":"customfield_10050","name":"Component","allowedValues":[{"id":"10001","value":"Backend"},{"id":"10002","value":"Frontend"}]}]}}\n' ;;
*) echo "twg: unknown command $*" >&2; exit 1 ;;
esac
`

// StandInCall is a call a stand-in logged: its arguments, and what it read on stdin.
type StandInCall struct {
	Args  []string
	Stdin string
}

// StandInCalls reads the log of a stand-in that ends each argument with \037, then logs \035, its
// stdin and \036.
func StandInCalls(t *testing.T, path string) []StandInCall {
	t.Helper()
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var calls []StandInCall
	for rec := range strings.SplitSeq(strings.TrimSuffix(string(data), "\x1e"), "\x1e") {
		if rec == "" {
			continue
		}
		args, stdin, _ := strings.Cut(rec, "\x1d")
		calls = append(calls, StandInCall{Args: strings.Split(strings.TrimSuffix(args, "\x1f"), "\x1f"), Stdin: stdin})
	}
	return calls
}

// ArgsOf are the arguments of calls.
func ArgsOf(calls []StandInCall) [][]string {
	out := [][]string{}
	for _, c := range calls {
		out = append(out, c.Args)
	}
	return out
}

// WriteCard is a card of a write: its conversation and its ref.
type WriteCard struct {
	Conv, Ref string `json:"-"`
}

func TwgArgs(s string, more ...string) []string { return append(strings.Fields(s), more...) }
