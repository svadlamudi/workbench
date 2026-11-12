#!/bin/sh
# A stand-in for claude -p --output-format stream-json, for the rewording of review comments' tests.
# It logs its directory and arguments to $AG_LOG as testdata/agent/claude.sh does (fields end in
# \037, calls in \036), then plays the canned stream next to it that RW_STREAM names: answer (the
# default), fenced, empty or error.
here=$(dirname "$0")
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf '\036'; } >> "$AG_LOG"
cat "$here/${RW_STREAM:-answer}.jsonl"
