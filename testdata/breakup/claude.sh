#!/bin/sh
# A stand-in for claude -p --output-format stream-json, for the break-up proposal's tests. It logs its
# directory, arguments, stdin, the patches its directory holds and api/README.patch to $AG_LOG (fields end in \037, calls
# in \036), then plays the canned stream next to it that BK_STREAM names: answer (the default), error,
# tools (reads and searches before the answer: @SCRATCH@ is its directory, @REPO@ the first --add-dir),
# or hold, which starts an answer and stays at it until the run is stopped.
here=$(dirname "$0")
{ printf 'cwd=%s\037' "$PWD"; printf '%s\037' "$@"; printf 'stdin=%s\037' "$(cat)"; printf 'patches=%s\037' "$(find . -name '*.patch' | sort | tr '\n' ' ')"; printf 'readme=%s\037' "$(cat api/README.patch 2>/dev/null)"; printf '\036'; } >> "$AG_LOG"
repo=""; prev=""
for a in "$@"; do [ "$prev" = "--add-dir" ] && [ -z "$repo" ] && repo=$a; prev=$a; done
sed -e "s|@SCRATCH@|$PWD|g" -e "s|@REPO@|$repo|g" "$here/${BK_STREAM:-answer}.jsonl"
[ "$BK_STREAM" = hold ] && exec sleep 60
exit 0
