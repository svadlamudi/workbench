#!/bin/sh
# A stand-in for claude -p --output-format stream-json, for the Slack turns' tests (reviewslack_test.go).
# It logs its directory, ENABLE_CLAUDEAI_MCP_SERVERS and its arguments to $AG_LOG as
# testdata/reword/claude.sh does (fields end in \037, calls in \036), then plays the canned stream of
# its turn next to it: a react turn's (its tools add a reaction) that SL_REACT names, done (the
# default) or refused; a read turn's that SL_READ names, message (the default), nopr, unread or
# notools; a list such as notools,message plays its Nth for the Nth read, the last for those after
# (the reads counted in $AG_LOG.reads).
here=$(dirname "$0")
{ printf 'cwd=%s\037' "$PWD"; printf 'connectors=%s\037' "${ENABLE_CLAUDEAI_MCP_SERVERS-unset}"; printf '%s\037' "$@"; printf '\036'; } >> "$AG_LOG"
case "$*" in
*add_reaction*) cat "$here/react-${SL_REACT:-done}.jsonl" ;;
*) echo >> "$AG_LOG.reads"
	n=$(wc -l < "$AG_LOG.reads")
	pick=$(printf '%s' "${SL_READ:-message}" | awk -F, -v n="$n" '{ print (n <= NF) ? $n : $NF }')
	cat "$here/read-$pick.jsonl" ;;
esac
