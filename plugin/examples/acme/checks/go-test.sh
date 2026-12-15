#!/bin/bash
# test: go test on the packages of the changed Go files, failure lines only.
set -uo pipefail
command -v go >/dev/null || { echo "go is not installed"; exit 3; }
pkgs=$(while IFS= read -r f; do [[ -n $f ]] && dirname "$f"; done <<<"$FILES" | sort -u | sed 's#^#./#')
[[ -n $pkgs ]] || exit 0
# shellcheck disable=SC2086 # one package a word
out=$(go test $pkgs 2>&1) && exit 0
grep -E '^(--- FAIL|FAIL|panic:|.*_test\.go:[0-9]+: )' <<<"$out" || printf '%s\n' "$out"
exit 1
