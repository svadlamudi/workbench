#!/bin/bash
# lint: golangci-lint, only the issues the branch adds since its merge base.
set -uo pipefail
command -v golangci-lint >/dev/null || { echo "golangci-lint is not installed; see https://golangci-lint.run"; exit 3; }
golangci-lint run --new-from-rev="$BASE" ./... 2>&1 | tail -80
exit "${PIPESTATUS[0]}"
