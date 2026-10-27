#!/bin/sh
# A stand-in for claude -p --output-format stream-json, for the task tidier's tests. It logs its
# directory and arguments to $AG_LOG as testdata/agent/claude.sh does (fields end in \037, calls in
# \036), then plays the canned stream next to it that TP_STREAM names: answer (the default), prose
# or error; slow waits longer than a test lets it.
here=$(dirname "$0")
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf '\036'; } >> "$AG_LOG"
stream=${TP_STREAM:-answer}
if [ "$stream" = slow ]; then
	exec sleep 30
fi
cat "$here/$stream.jsonl"
