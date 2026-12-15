#!/bin/bash
# test: vitest on the tests related to the changed files.
# shellcheck disable=SC2153 # FILES comes from ticket-check
set -uo pipefail
files=()
while IFS= read -r f; do [[ -n $f ]] && files+=("$f"); done <<<"$FILES"
[[ -x node_modules/.bin/vitest ]] || { echo "node_modules missing: run npm ci in web/"; exit 3; }
node_modules/.bin/vitest related --run --passWithNoTests --reporter=dot "${files[@]}"
