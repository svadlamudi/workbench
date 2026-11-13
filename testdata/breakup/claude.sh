#!/bin/sh
# A stand-in for claude -p --output-format stream-json, for the break-up proposal's tests. It logs its
# directory and arguments to $AG_LOG as testdata/reword/claude.sh does (fields end in \037, calls in
# \036), then plays the canned stream next to it that BK_STREAM names: answer (the default) or error.
here=$(dirname "$0")
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf '\036'; } >> "$AG_LOG"
cat "$here/${BK_STREAM:-answer}.jsonl"
