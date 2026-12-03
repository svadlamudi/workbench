//go:build darwin || linux

package testkit

// StandInGHWrites plays gh for the GitHub writes of the agent's cards. It logs each call's arguments,
// each ended by \037, then \035, what it read on stdin, and \036 (StandInCalls), and the value of
// GH_PROMPT_DISABLED in gh-env; gh api, which the inbox and the PR rows read GitHub with, it logs to
// <log>.api alone and fails, as it reads nothing. Its answers are gh's: a comment's address, an
// edited PR's, and the others' words on stderr; gh-ready-already has gh pr ready find the PR ready for
// review already, as gh says it. gh-logged-out makes it answer as gh does without a login, and gh-fails
// as gh does with that file's words. gh-gate holds a write, logged, until the file goes.
const StandInGHWrites = `#!/bin/sh
log=@LOG@ tmp=@TMP@
if [ "$1" = api ]; then
	printf '%s\036' "$*" >> "$log.api"
	echo 'gh: the stand-in reads nothing from GitHub' >&2
	exit 1
fi
rec=$(mktemp "$tmp/rec.XXXXXX")
{ for a in "$@"; do printf '%s\037' "$a"; done; printf '\035'; cat; printf '\036'; } > "$rec"
cat "$rec" >> "$log"; rm -f "$rec"
printf '%s' "${GH_PROMPT_DISABLED-unset}" > "$tmp/gh-env"
while [ -e "$tmp/gh-gate" ]; do sleep 0.05; done
if [ -e "$tmp/gh-logged-out" ]; then
	printf 'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n' >&2
	exit 4
fi
if [ -f "$tmp/gh-fails" ]; then cat "$tmp/gh-fails" >&2; exit 1; fi
case "$1 $2" in
'pr comment') echo "https://github.com/$5/pull/$3#issuecomment-1001" ;;
'pr ready')
	if [ -e "$tmp/gh-ready-already" ]; then echo "! Pull request $5#$3 is already \"ready for review\"" >&2
	else echo "✓ Pull request $5#$3 is marked as \"ready for review\"" >&2; fi ;;
'pr edit') echo "https://github.com/$5/pull/$3" ;;
'pr review') echo "✓ Reviewed pull request $5#$3" >&2 ;;
'run rerun') echo "✓ Requested rerun (failed jobs) of run $3" >&2 ;;
*) echo "unknown command \"$1\" for \"gh\"" >&2; exit 1 ;;
esac
`

// The PRs the inbox and the history hold in NewGitHubWriteEnv, which make their repos known.
const (
	KnownInboxPR   = "https://github.com/acme/api/pull/188"
	KnownHistoryPR = "https://github.com/acme/web/pull/255"
)

// HeldPRs stands in for the history, holding these pull requests.
type HeldPRs []string

func (h HeldPRs) HeldPRURLs() []string { return h }
