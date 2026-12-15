#!/bin/bash
# lint: gofmt -l on the changed Go files; a file it lists needs formatting.
# shellcheck disable=SC2153 # FILES comes from ticket-check
set -uo pipefail
command -v gofmt >/dev/null || { echo "gofmt is not installed: it comes with Go"; exit 3; }
files=()
while IFS= read -r f; do [[ -n $f ]] && files+=("$f"); done <<<"$FILES"
[[ ${#files[@]} -gt 0 ]] || exit 0
out=$(gofmt -l "${files[@]}" 2>&1)
[[ -z $out ]] && exit 0
printf '%s\n' "$out"
exit 1
