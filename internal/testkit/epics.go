//go:build darwin || linux

package testkit

// StandInEpicTwg plays twg against testdata/jira/epics: the To Do lane's query; a get of the keys it
// has a file of, issue-<KEY>.json, leaving out the others as twg leaves out what it cannot read; an
// epic's children queries, open-<KEY>.json and done-<KEY>.json, an epic without them having none;
// and your account, a-1. It logs each call as StandInTwg does. Files in the env's root change it: with
// no-parent Jira refuses parent = EPIC and takes "Epic Link" = EPIC, which it refuses otherwise;
// fail-children fails every children query and fail-get every get.
const StandInEpicTwg = `#!/bin/sh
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

const ExampleBrowse = "https://example.atlassian.net/browse/"
