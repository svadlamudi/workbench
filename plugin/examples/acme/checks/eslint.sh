#!/bin/bash
# lint: eslint on the changed TypeScript files, warnings counted.
# shellcheck disable=SC2153 # FILES comes from ticket-check
set -uo pipefail
files=()
while IFS= read -r f; do [[ -n $f ]] && files+=("$f"); done <<<"$FILES"
[[ -x node_modules/.bin/eslint ]] || { echo "node_modules missing: run npm ci in web/"; exit 3; }
node_modules/.bin/eslint --max-warnings=0 "${files[@]}"
