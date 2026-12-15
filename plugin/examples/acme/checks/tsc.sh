#!/bin/bash
# gate: tsc on the web app; its errors are the finding.
set -uo pipefail
command -v node >/dev/null || { echo "node is not installed: set node_bin, or put node on PATH"; exit 3; }
[[ -f node_modules/typescript/bin/tsc ]] || { echo "node_modules missing: run npm ci in web/"; exit 3; }
node node_modules/typescript/bin/tsc --noEmit
