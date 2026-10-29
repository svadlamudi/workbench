#!/bin/sh
# A stand-in for gh in askspace_test.go: it logs its arguments, and answers gh pr view <link> --json
# <fields> with the pull request @DIR@/pr-<n>.json holds, else fails as gh does for one it cannot
# find. Any other command fails.
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> @LOG@; rm -f "$rec"
[ "$1" = pr ] && [ "$2" = view ] || { echo "gh stand-in: unknown command: $*" >&2; exit 1; }
n=${3##*/}
case "$n" in ''|*[!0-9]*) echo "gh stand-in: no pull request link: $3" >&2; exit 1 ;; esac
[ -f @DIR@/pr-"$n".json ] || { echo "GraphQL: Could not resolve to a PullRequest with the number of $n. (repository.pullRequest)" >&2; exit 1; }
cat @DIR@/pr-"$n".json
