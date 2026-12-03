//go:build darwin || linux

package testkit

import (
	"context"
	"errors"
	"strings"
	"sync"
)

// StandInGHReviews plays gh for the PRs tab's thread writes and Submit to GitHub's reviews. It logs
// each write's arguments, each ended by \037, then \035, what it read on stdin, and \036 (StandInCalls);
// any other gh api call, the inbox's, it logs to <log>.api alone and fails, as it reads nothing.
// gh-fails-on holds a word: a write whose arguments hold it fails as GitHub refusing it.
const StandInGHReviews = `#!/bin/sh
log=@LOG@ tmp=@TMP@
case "$*" in
*ReviewThread*|*"--method POST"*) ;;
*) printf '%s\036' "$*" >> "$log.api"; echo 'gh: the stand-in reads nothing from GitHub' >&2; exit 1 ;;
esac
rec=$(mktemp "$tmp/rec.XXXXXX")
{ for a in "$@"; do printf '%s\037' "$a"; done; printf '\035'; cat; printf '\036'; } > "$rec"
cat "$rec" >> "$log"; rm -f "$rec"
printf '%s' "${GH_PROMPT_DISABLED-unset}" > "$tmp/gh-env"
if [ -f "$tmp/gh-fails-on" ]; then
	read -r on < "$tmp/gh-fails-on"
	case "$*" in *"$on"*) echo 'gh: Unprocessable Entity (HTTP 422)' >&2; exit 1 ;; esac
fi
case "$*" in
*addPullRequestReviewThreadReply*) echo '{"data":{"addPullRequestReviewThreadReply":{"comment":{"id":"PRRC_9","url":"https://github.com/acme/svc/pull/175#discussion_r9"}}}}' ;;
*unresolveReviewThread*) echo '{"data":{"unresolveReviewThread":{"thread":{"id":"PRRT_1","isResolved":false}}}}' ;;
*resolveReviewThread*) echo '{"data":{"resolveReviewThread":{"thread":{"id":"PRRT_1","isResolved":true}}}}' ;;
*) pr=$(printf '%s' "$*" | sed -n 's#.*repos/\([^ ]*\)/pulls/\([0-9]*\)/reviews.*#\1/pull/\2#p')
	echo "{\"id\":77,\"html_url\":\"https://github.com/$pr#pullrequestreview-77\"}" ;;
esac
`

// The review space of NewGHReviewEnv: ABC-12's, with a worktree folder for each of its PRs, whose
// heads the space took.
const (
	RvSvc175 = "https://github.com/acme/svc/pull/175"
	RvSvc178 = "https://github.com/acme/svc/pull/178"
	RvWeb9   = "https://github.com/acme/web/pull/9"
)

const RvSpaceMarker = `{"kind": "review", "key": "ABC-12", "title": "Export links", "prs": [
  {"url": "` + RvSvc175 + `", "repo": "acme/svc", "number": 175, "title": "Serve the export", "state": "OPEN", "base": "origin/main", "fork": "f175", "dir": "svc-175", "head": "aaaa1750000"},
  {"url": "` + RvSvc178 + `", "repo": "acme/svc", "number": 178, "title": "Link the export", "state": "OPEN", "base": "origin/main", "fork": "f178", "dir": "svc-178", "head": "aaaa1780000"},
  {"url": "` + RvWeb9 + `", "repo": "acme/web", "number": 9, "title": "Show the export", "state": "OPEN", "base": "origin/main", "fork": "f9", "dir": "web-9", "head": "aaaa0090000"}],
 "trees": [], "created": "2026-11-01T09:00:00Z"}`

// GHReads answers the PR routes' read-only gh calls (PROps.run) from a map keyed by their arguments
// after gh; an answer starting with ! fails with the rest on stderr, a call it has no answer for
// fails too. It counts each call.
type GHReads struct {
	mu      sync.Mutex
	Answers map[string]string `json:"-"`
	Calls   []string          `json:"-"`
}

func (g *GHReads) Run(_ context.Context, argv []string) ([]byte, []byte, error) {
	key := strings.Join(argv[1:], " ")
	g.mu.Lock()
	defer g.mu.Unlock()
	g.Calls = append(g.Calls, key)
	a, ok := g.Answers[key]
	switch {
	case !ok:
		return nil, []byte("gh: no answer for " + key), errors.New("exit status 1")
	case strings.HasPrefix(a, "!"):
		return nil, []byte(a[1:]), errors.New("exit status 1")
	}
	return []byte(a), nil, nil
}

func (g *GHReads) Set(key, answer string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.Answers[key] = answer
}

// PRHeadAnswer is GitHub's REST answer for a PR, its head and state.
func PRHeadAnswer(head, state string) string {
	return `{"number": 1, "state": "` + state + `", "merged": false, "head": {"sha": "` + head + `", "ref": "x"}, "user": {"login": "alice"}}`
}

// The files of acme/svc#175 as GitHub's REST API gives them, in two pages: pkg/x.go changed in the
// hunk of lines 10-15 before and 10-17 after, pkg/new.go added.
const RvSvc175Files = `[{"filename": "pkg/x.go", "status": "modified", "patch": "@@ -10,6 +10,8 @@ func serve() {\n ctx := ctx\n-old()\n+new()\n+more()\n+again()\n x := 1\n y := 2\n z := 3"}]
[{"filename": "pkg/new.go", "status": "added", "patch": "@@ -0,0 +1,3 @@\n+package pkg\n+\n+func New() {}"}, {"filename": "logo.png", "status": "added"}]`
