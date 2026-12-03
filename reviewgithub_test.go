//go:build darwin || linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// standInGHReviews plays gh for the PRs tab's thread writes and Submit to GitHub's reviews. It logs
// each write's arguments, each ended by \037, then \035, what it read on stdin, and \036 (standInCalls);
// any other gh api call, the inbox's, it logs to <log>.api alone and fails, as it reads nothing.
// gh-fails-on holds a word: a write whose arguments hold it fails as GitHub refusing it.
const standInGHReviews = `#!/bin/sh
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

// The review space of newGHReviewEnv: ABC-12's, with a worktree folder for each of its PRs, whose
// heads the space took.
const (
	rvSvc175 = "https://github.com/acme/svc/pull/175"
	rvSvc178 = "https://github.com/acme/svc/pull/178"
	rvWeb9   = "https://github.com/acme/web/pull/9"
)

const rvSpaceMarker = `{"kind": "review", "key": "ABC-12", "title": "Export links", "prs": [
  {"url": "` + rvSvc175 + `", "repo": "acme/svc", "number": 175, "title": "Serve the export", "state": "OPEN", "base": "origin/main", "fork": "f175", "dir": "svc-175", "head": "aaaa1750000"},
  {"url": "` + rvSvc178 + `", "repo": "acme/svc", "number": 178, "title": "Link the export", "state": "OPEN", "base": "origin/main", "fork": "f178", "dir": "svc-178", "head": "aaaa1780000"},
  {"url": "` + rvWeb9 + `", "repo": "acme/web", "number": 9, "title": "Show the export", "state": "OPEN", "base": "origin/main", "fork": "f9", "dir": "web-9", "head": "aaaa0090000"}],
 "trees": [], "created": "2026-11-01T09:00:00Z"}`

// ghReads answers the PR routes' read-only gh calls (prOps.run) from a map keyed by their arguments
// after gh; an answer starting with ! fails with the rest on stderr, a call it has no answer for
// fails too. It counts each call.
type ghReads struct {
	mu      sync.Mutex
	answers map[string]string
	calls   []string
}

func (g *ghReads) run(_ context.Context, argv []string) ([]byte, []byte, error) {
	key := strings.Join(argv[1:], " ")
	g.mu.Lock()
	defer g.mu.Unlock()
	g.calls = append(g.calls, key)
	a, ok := g.answers[key]
	switch {
	case !ok:
		return nil, []byte("gh: no answer for " + key), errors.New("exit status 1")
	case strings.HasPrefix(a, "!"):
		return nil, []byte(a[1:]), errors.New("exit status 1")
	}
	return []byte(a), nil, nil
}

func (g *ghReads) set(key, answer string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.answers[key] = answer
}

// prHeadAnswer is GitHub's REST answer for a PR, its head and state.
func prHeadAnswer(head, state string) string {
	return `{"number": 1, "state": "` + state + `", "merged": false, "head": {"sha": "` + head + `", "ref": "x"}, "user": {"login": "alice"}}`
}

// The files of acme/svc#175 as GitHub's REST API gives them, in two pages: pkg/x.go changed in the
// hunk of lines 10-15 before and 10-17 after, pkg/new.go added.
const rvSvc175Files = `[{"filename": "pkg/x.go", "status": "modified", "patch": "@@ -10,6 +10,8 @@ func serve() {\n ctx := ctx\n-old()\n+new()\n+more()\n+again()\n x := 1\n y := 2\n z := 3"}]
[{"filename": "pkg/new.go", "status": "added", "patch": "@@ -0,0 +1,3 @@\n+package pkg\n+\n+func New() {}"}, {"filename": "logo.png", "status": "added"}]`

type ghReviewEnv struct {
	*ticketEnv
	log, space string
	reads      *ghReads
}

// newGHReviewEnv is a ticket env with ABC-12's review space (rvSpaceMarker) whose gh is
// standInGHReviews, logging to gh-writes.log, and whose PR routes read GitHub from reads: each PR's
// head as the space took it, acme/svc#175's files. It waits for the inbox's fetches before it goes.
func newGHReviewEnv(t *testing.T) *ghReviewEnv {
	t.Helper()
	e := &ghReviewEnv{ticketEnv: newTicketEnv(t)}
	e.log = filepath.Join(e.root, "gh-writes.log")
	writeScript(t, filepath.Join(e.bin, "gh"), standInGHReviews, "@LOG@", e.log, "@TMP@", e.root)
	e.space = filepath.Join(e.spaces, "review-abc-12")
	for _, dir := range []string{"svc-175", "svc-178", "web-9"} {
		if err := os.MkdirAll(filepath.Join(e.space, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFile(t, filepath.Join(e.space, askspaceMarker), rvSpaceMarker)
	e.reads = &ghReads{answers: map[string]string{
		"api repos/acme/svc/pulls/175":                               prHeadAnswer("aaaa1750000", "open"),
		"api repos/acme/svc/pulls/178":                               prHeadAnswer("aaaa1780000", "open"),
		"api repos/acme/web/pulls/9":                                 prHeadAnswer("aaaa0090000", "open"),
		"api --paginate repos/acme/svc/pulls/175/files?per_page=100": rvSvc175Files,
		"api --paginate repos/acme/svc/pulls/178/files?per_page=100": `[{"filename": "a.go", "patch": "@@ -1,4 +1,5 @@\n a\n+b\n c\n d\n e"}]`,
		"api --paginate repos/acme/web/pulls/9/files?per_page=100":   `[{"filename": "b.go", "patch": "@@ -1,2 +1,3 @@\n a\n+b\n c"}]`,
	}}
	prOpsOf(e.srv).run = e.reads.run
	for _, u := range []string{rvSvc175, rvSvc178, rvWeb9} {
		row := prRowOf(u)
		row.Title, row.State, row.Author = "PR", "OPEN", "alice"
		ticketEnvKeepRow(e.ticketEnv, row)
	}
	if rv, ok := reviewsOf(e.srv).(interface{ stopDispatch() }); ok {
		rv.stopDispatch()
	}
	ib := historyInboxOf(e.srv)
	t.Cleanup(func() {
		if !eventually(30*time.Second, func() bool { ib.mu.Lock(); defer ib.mu.Unlock(); return ib.running == nil }) {
			t.Error("the inbox's fetch did not end")
		}
	})
	return e
}

// draft is a draft comment on lines start-end of a file of the space, on side.
func rvDraft(id, file, side string, start, end int, body string) reviewComment {
	now := time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)
	return reviewComment{ID: id, File: file, Side: side, Start: start, End: end, Anchor: "x", Body: body, Status: reviewDraft, Created: now, Updated: now}
}

// drafts gives the space's review these comments, as kept.
func ghReviewEnvDrafts(e *ghReviewEnv, cs ...reviewComment) {
	reviewsOf(e.srv).(*reviews).mu.Lock()
	defer reviewsOf(e.srv).(*reviews).mu.Unlock()
	reviewsOf(e.srv).(*reviews).byWS[e.space] = &review{Workspace: e.space, Round: 1, Comments: cs, Rounds: []reviewRound{}, Edited: []string{}}
}

// comment is a comment of the space's review as kept now.
func ghReviewEnvComment(e *ghReviewEnv, t *testing.T, id string) reviewComment {
	t.Helper()
	c, ok := reviewsOf(e.srv).(*reviews).find(e.space, id)
	if !ok {
		t.Fatalf("no comment %s", id)
	}
	return c
}

// post posts to GitHub, answering the route's answer and the gh writes it made.
func ghReviewEnvPost(e *ghReviewEnv, t *testing.T, body map[string]any) (int, githubPostAnswer, string, []standInCall) {
	t.Helper()
	before := len(standInCalls(t, e.log))
	if _, ok := body["workspace"]; !ok {
		body["workspace"] = e.space
	}
	rec := call(t, e.mux, "POST", "/api/reviews/github", body)
	var a githubPostAnswer
	if rec.Code == http.StatusOK {
		a = decode[githubPostAnswer](t, rec)
	}
	return rec.Code, a, rec.Body.String(), standInCalls(t, e.log)[before:]
}

// reviewOf is the review a gh write posted, from its stdin.
func reviewOf(t *testing.T, c standInCall) ghReviewPost {
	t.Helper()
	var p ghReviewPost
	if err := json.Unmarshal([]byte(c.Stdin), &p); err != nil {
		t.Fatalf("the review posted is no JSON: %q", c.Stdin)
	}
	return p
}

// A draft's lines go inline where GitHub's diff of its file shows them on its side, new on the right
// and old on the left, a range in one hunk with its start; a range running past the hunk holding its
// last line is cut to that hunk's first line, one whose first line alone is in a hunk to its last;
// lines no hunk holds, a file the diff lacks or one without a patch are folded.
func TestReviewGitHubPlacesDrafts(t *testing.T) {
	files := map[string]fileHunks{
		"pkg/x.go":   patchHunks("@@ -10,6 +10,8 @@ func serve() {\n ctx\n-old()\n+new()\n@@ -40 +42,2 @@\n-gone\n+here\n+there"),
		"pkg/new.go": patchHunks("@@ -0,0 +1,3 @@\n+a\n+b\n+c"),
		"logo.png":   patchHunks(""),
	}
	if got := files["pkg/x.go"]; !slices.Equal(got.old, []diffSpan{{10, 15}, {40, 40}}) || !slices.Equal(got.new, []diffSpan{{10, 17}, {42, 43}}) {
		t.Fatalf("the hunks of pkg/x.go: %+v", got)
	}
	if got := files["pkg/new.go"]; len(got.old) != 0 || !slices.Equal(got.new, []diffSpan{{1, 3}}) {
		t.Fatalf("the hunks of a new file: %+v", got)
	}
	for _, c := range []struct {
		name      string
		file      string
		side      string
		start     int
		end       int
		want      ghReviewLine
		inline    bool
		wantStart int
	}{
		{"a line on the right", "pkg/x.go", sideNew, 12, 12, ghReviewLine{Path: "pkg/x.go", Line: 12, Side: "RIGHT"}, true, 0},
		{"a range on the right", "pkg/x.go", sideNew, 10, 17, ghReviewLine{Path: "pkg/x.go", Line: 17, Side: "RIGHT", StartLine: 10, StartSide: "RIGHT"}, true, 0},
		{"a line on the left", "pkg/x.go", sideOld, 40, 40, ghReviewLine{Path: "pkg/x.go", Line: 40, Side: "LEFT"}, true, 0},
		{"a range on the left", "pkg/x.go", sideOld, 11, 13, ghReviewLine{Path: "pkg/x.go", Line: 13, Side: "LEFT", StartLine: 11, StartSide: "LEFT"}, true, 0},
		{"a range starting before its hunk", "pkg/x.go", sideNew, 5, 12, ghReviewLine{Path: "pkg/x.go", Line: 12, Side: "RIGHT", StartLine: 10, StartSide: "RIGHT"}, true, 0},
		{"a range ending past its hunk", "pkg/x.go", sideNew, 16, 30, ghReviewLine{Path: "pkg/x.go", Line: 17, Side: "RIGHT", StartLine: 16, StartSide: "RIGHT"}, true, 0},
		{"a range across two hunks", "pkg/x.go", sideNew, 15, 42, ghReviewLine{Path: "pkg/x.go", Line: 42, Side: "RIGHT"}, true, 0},
		{"lines between the hunks", "pkg/x.go", sideNew, 20, 30, ghReviewLine{}, false, 0},
		{"a line on the right, numbered as the left has it", "pkg/x.go", sideOld, 43, 43, ghReviewLine{}, false, 0},
		{"the old side of a new file", "pkg/new.go", sideOld, 1, 1, ghReviewLine{}, false, 0},
		{"a file the diff lacks", "README.md", sideNew, 1, 1, ghReviewLine{}, false, 0},
		{"a file without a patch", "logo.png", sideNew, 1, 1, ghReviewLine{}, false, 0},
	} {
		got, ok := placeLine(rvDraft("d", "svc-175/"+c.file, c.side, c.start, c.end, "Body"), c.file, files)
		c.want.Body = "Body"
		if !c.inline {
			c.want = ghReviewLine{}
		}
		if ok != c.inline || got != c.want {
			t.Errorf("%s: %+v %v, want %+v %v", c.name, got, ok, c.want, c.inline)
		}
	}
}

// The drafts folded go into the review's body under the reviewer's words, each a quoted `path:line`
// item, a range as from-to, the old side said; without words the items alone.
func TestReviewGitHubFoldedBody(t *testing.T) {
	folds := []reviewComment{
		rvDraft("a", "pkg/x.go", sideNew, 40, 41, "Far away.\nTwo lines."),
		rvDraft("b", "README.md", sideOld, 3, 3, "Old words."),
	}
	want := "Please look.\n\n**On lines outside this pull request's diff:**\n\n- `pkg/x.go:40-41`\n\n  > Far away.\n  > Two lines.\n\n" +
		"- `README.md:3` (before the change)\n\n  > Old words."
	if got := foldedBody("Please look.", folds); got != want {
		t.Errorf("folded:\n%s\nwant\n%s", got, want)
	}
	if got := foldedBody("", folds[1:]); got != "**On lines outside this pull request's diff:**\n\n- `README.md:3` (before the change)\n\n  > Old words." {
		t.Errorf("folded without words: %q", got)
	}
	if got := foldedBody("Just this.", nil); got != "Just this." {
		t.Errorf("nothing folded: %q", got)
	}
}

// Submit to GitHub posts the drafts picked of a PR as one review, through REST with the tree's head,
// the event and the body asked, a comment per draft its diff shows and the others folded into the
// body; the review's JSON goes on gh's stdin, never in an argument, with no prompt. Each draft posted
// is resolved with the review's address, leaving the drafts, the round's and the dashboard's, while a
// draft not picked stays one; one posted cannot be opened again, and no round sends it.
func TestReviewGitHubPosts(t *testing.T) {
	e := newGHReviewEnv(t)
	ghReviewEnvDrafts(e,
		rvDraft("d1", "svc-175/pkg/x.go", sideNew, 12, 12, "Why new()?"),
		rvDraft("d2", "svc-175/pkg/x.go", sideOld, 10, 11, "The old way was fine."),
		rvDraft("d3", "svc-175/pkg/x.go", sideNew, 40, 41, "Far away."),
		rvDraft("d4", "svc-175/pkg/x.go", sideNew, 8, 12, "Partly outside."),
		rvDraft("d5", "svc-175/README.md", sideNew, 1, 1, "Not in the diff."),
		rvDraft("d9", "svc-175/pkg/x.go", sideNew, 13, 13, "Not picked."),
	)
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1", "d2", "d3", "d4", "d5"},
		"reviews": []map[string]any{{"url": rvSvc175, "event": "request_changes", "body": "Please look."}}})
	if code != http.StatusOK {
		t.Fatalf("post: %d %s", code, body)
	}
	want := githubPosted{URL: rvSvc175, OK: true, ReviewURL: rvSvc175 + "#pullrequestreview-77", Event: "request_changes", Posted: 3, Folded: 2}
	if len(a.Results) != 1 || a.Results[0] != want {
		t.Fatalf("results %+v\nwant %+v", a.Results, want)
	}
	if len(calls) != 1 || !slices.Equal(calls[0].Args, []string{"api", "--method", "POST", "repos/acme/svc/pulls/175/reviews", "--input", "-"}) {
		t.Fatalf("gh writes %q", argsOf(calls))
	}
	got := reviewOf(t, calls[0])
	wantLines := []ghReviewLine{
		{Path: "pkg/x.go", Line: 12, Side: "RIGHT", StartLine: 10, StartSide: "RIGHT", Body: "Partly outside."},
		{Path: "pkg/x.go", Line: 12, Side: "RIGHT", Body: "Why new()?"},
		{Path: "pkg/x.go", Line: 11, Side: "LEFT", StartLine: 10, StartSide: "LEFT", Body: "The old way was fine."},
	}
	wantBody := "Please look.\n\n**On lines outside this pull request's diff:**\n\n- `README.md:1`\n\n  > Not in the diff.\n\n- `pkg/x.go:40-41`\n\n  > Far away."
	if got.CommitID != "aaaa1750000" || got.Event != "REQUEST_CHANGES" || got.Body != wantBody || !slices.Equal(got.Comments, wantLines) {
		t.Errorf("the review posted %+v\nwant comments %+v\nbody %q", got, wantLines, wantBody)
	}
	if strings.Contains(strings.Join(calls[0].Args, " "), "Please look") {
		t.Error("the review's words went in an argument")
	}
	if got := readText(t, filepath.Join(e.root, "gh-env")); got != "1" {
		t.Errorf("gh ran with GH_PROMPT_DISABLED %q", got)
	}
	for _, id := range []string{"d1", "d2", "d3", "d4", "d5"} {
		if c := ghReviewEnvComment(e, t, id); c.Status != reviewResolved || c.GitHub != want.ReviewURL || c.Round != 0 {
			t.Errorf("%s after the post: %s %q round %d", id, c.Status, c.GitHub, c.Round)
		}
	}
	if c := ghReviewEnvComment(e, t, "d9"); c.Status != reviewDraft || c.GitHub != "" {
		t.Errorf("the draft not picked: %+v", c)
	}
	if n := reviewsOf(e.srv).(*reviews).count(e.space); n == nil || n.drafts != 1 {
		t.Errorf("the review's count %+v, want the one draft left", n)
	}
	if row, feedback := ticketEnvKept(e.ticketEnv, rvSvc175); row || feedback {
		t.Errorf("after the review the row is kept %v, the feedback %v", row, feedback)
	}

	rec := call(t, e.mux, "POST", "/api/reviews/comments/update", map[string]any{"workspace": e.space, "id": "d1", "status": "open"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "posted to GitHub") {
		t.Errorf("opening a posted comment again: %d %s", rec.Code, rec.Body)
	}
	reviewsOf(e.srv).(*reviews).mu.Lock()
	reviewsOf(e.srv).(*reviews).byWS[e.space].Comments = slices.DeleteFunc(reviewsOf(e.srv).(*reviews).byWS[e.space].Comments, func(c reviewComment) bool { return c.ID == "d9" })
	reviewsOf(e.srv).(*reviews).mu.Unlock()
	if _, _, code, err := reviewsOf(e.srv).(*reviews).recordChanges(e.space, "", false, "", "", nil, nil); code != http.StatusBadRequest || err == nil || !strings.Contains(err.Error(), "nothing to send") {
		t.Errorf("a round of the posted comments alone: %d %v", code, err)
	}

	code, _, body, calls = ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1"}})
	if code != http.StatusBadRequest || !strings.Contains(body, "no draft of this space any more") || len(calls) != 0 {
		t.Errorf("posting a posted draft again: %d %s, gh writes %d", code, body, len(calls))
	}
}

// Each PR goes on its own: an approval of the user's own PR is refused as GitHub refuses it, a PR whose
// head moved since the space took it is refused until the space is brought up to date, and gh failing
// for one says so in gh's words, while the others go; the drafts of a PR refused stay drafts. A
// review may go without drafts, an approval with no words, and the user's own PR takes a comment.
func TestReviewGitHubEachPROnItsOwn(t *testing.T) {
	e := newGHReviewEnv(t)
	own := prRowOf(rvSvc178)
	own.Title, own.State, own.ViewerDidAuthor = "Mine", "OPEN", true
	ticketEnvKeepRow(e.ticketEnv, own)
	e.reads.set("api repos/acme/web/pulls/9", prHeadAnswer("bbbb0090000", "open"))
	ghReviewEnvDrafts(e,
		rvDraft("d1", "svc-175/pkg/x.go", sideNew, 12, 12, "Why new()?"),
		rvDraft("d6", "svc-178/a.go", sideNew, 2, 2, "Nice."),
		rvDraft("d7", "web-9/b.go", sideNew, 2, 2, "Moved."),
	)
	writeFile(t, filepath.Join(e.root, "gh-fails-on"), "pulls/175\n")
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d7", "d6", "d1"},
		"reviews": []map[string]any{{"url": rvSvc178, "event": "approve"}, {"url": rvWeb9, "event": "comment", "body": "Some notes."}}})
	if code != http.StatusOK || len(a.Results) != 3 {
		t.Fatalf("post: %d %s", code, body)
	}
	byURL := map[string]githubPosted{}
	for _, r := range a.Results {
		byURL[r.URL] = r
	}
	if !slices.Equal([]string{a.Results[0].URL, a.Results[1].URL, a.Results[2].URL}, []string{rvSvc175, rvSvc178, rvWeb9}) {
		t.Errorf("results not in the space's order: %+v", a.Results)
	}
	for u, want := range map[string]string{
		rvSvc175: "gh: Unprocessable Entity (HTTP 422)",
		rvSvc178: "GitHub does not let you approve your own pull request",
		rvWeb9:   "acme/web#9's head moved since the space took it (aaaa009, now bbbb009): the space must be brought up to date first",
	} {
		if r := byURL[u]; r.OK || !strings.Contains(r.Error, want) || r.Posted != 0 || r.Folded != 0 {
			t.Errorf("%s: %+v, want it refused with %q", u, r, want)
		}
	}
	if len(calls) != 1 || calls[0].Args[3] != "repos/acme/svc/pulls/175/reviews" {
		t.Errorf("gh writes %q, want acme/svc#175's alone", argsOf(calls))
	}
	for _, id := range []string{"d1", "d6", "d7"} {
		if c := ghReviewEnvComment(e, t, id); c.Status != reviewDraft || c.GitHub != "" {
			t.Errorf("%s of a PR refused: %s %q", id, c.Status, c.GitHub)
		}
	}

	if err := os.Remove(filepath.Join(e.root, "gh-fails-on")); err != nil {
		t.Fatal(err)
	}
	code, a, body, calls = ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d6"}, "reviews": []map[string]any{{"url": rvSvc175, "event": "approve"}}})
	if code != http.StatusOK || len(a.Results) != 2 || !a.Results[0].OK || !a.Results[1].OK || a.Results[1].Event != "comment" || a.Results[1].Posted != 1 {
		t.Fatalf("an approval without drafts, and a comment on your own: %d %s", code, body)
	}
	if len(calls) != 2 {
		t.Fatalf("gh writes %q", argsOf(calls))
	}
	if got := reviewOf(t, calls[0]); got.Event != "APPROVE" || got.Body != "" || len(got.Comments) != 0 || got.CommitID != "aaaa1750000" {
		t.Errorf("the approval posted %+v", got)
	}
	if got := reviewOf(t, calls[1]); got.Event != "COMMENT" || len(got.Comments) != 1 || got.Comments[0].Path != "a.go" || got.CommitID != "aaaa1780000" {
		t.Errorf("the comment posted %+v", got)
	}
	if !strings.Contains(calls[0].Stdin, `"comments":[]`) {
		t.Errorf("an approval without drafts sends %s, want an empty comments list", calls[0].Stdin)
	}
}

// A review that comments or requests changes needs words or a comment inline: one of drafts all
// folded goes, its body theirs; one of nothing is refused before gh runs. A closed PR takes no
// review, and one GitHub cannot be read of says why.
func TestReviewGitHubRefusesEmptyAndClosed(t *testing.T) {
	e := newGHReviewEnv(t)
	e.reads.set("api repos/acme/web/pulls/9", prHeadAnswer("aaaa0090000", "closed"))
	e.reads.set("api repos/acme/svc/pulls/178", "!gh: Not Found (HTTP 404)")
	ghReviewEnvDrafts(e, rvDraft("d3", "svc-175/pkg/x.go", sideNew, 40, 41, "Far away."), rvDraft("d7", "web-9/b.go", sideNew, 2, 2, "Closed."))
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d3", "d7"}, "reviews": []map[string]any{{"url": rvSvc178, "event": "request_changes"}}})
	if code != http.StatusOK || len(a.Results) != 3 {
		t.Fatalf("post: %d %s", code, body)
	}
	if r := a.Results[0]; !r.OK || r.Posted != 0 || r.Folded != 1 {
		t.Errorf("drafts all folded: %+v", r)
	}
	if r := a.Results[1]; r.OK || !strings.Contains(r.Error, "could not be read from GitHub: gh: Not Found (HTTP 404)") {
		t.Errorf("a PR not read: %+v", r)
	}
	if r := a.Results[2]; r.OK || !strings.Contains(r.Error, "acme/web#9 is closed") {
		t.Errorf("a closed PR: %+v", r)
	}
	if len(calls) != 1 || !strings.HasPrefix(reviewOf(t, calls[0]).Body, "**On lines outside") {
		t.Errorf("gh writes %+v", calls)
	}

	e.reads.set("api repos/acme/svc/pulls/178", prHeadAnswer("aaaa1780000", "open"))
	code, a, body, calls = ghReviewEnvPost(e, t, map[string]any{"reviews": []map[string]any{{"url": rvSvc178, "event": "comment", "body": "  "}}})
	if code != http.StatusOK || len(a.Results) != 1 || a.Results[0].OK || !strings.Contains(a.Results[0].Error, "needs words or comments") || len(calls) != 0 {
		t.Errorf("an empty review: %d %s, gh writes %d", code, body, len(calls))
	}
}

// The post checks what it is sent before GitHub is read (400): a review space, drafts or a review,
// each draft one on code of a PR of the space and named once, a review of a PR of the space, once,
// of an event GitHub has. While the space's drafts are being posted another post waits (409), and
// while GitHub is off it answers 503.
func TestReviewGitHubRefusals(t *testing.T) {
	e := newGHReviewEnv(t)
	doc := rvDraft("doc", "", "", 1, 1, "On the plan.")
	doc.Kind, doc.Doc = commentDoc, reviewDoc{Key: "ABC-12", Name: "plan.md"}
	ghReviewEnvDrafts(e, rvDraft("d1", "svc-175/pkg/x.go", sideNew, 12, 12, "Why?"), rvDraft("root", "notes.md", sideNew, 1, 1, "Root."), doc)
	ticketSpace := filepath.Join(e.spaces, "T-1")
	for _, c := range []struct {
		body map[string]any
		want string
	}{
		{map[string]any{"workspace": ticketSpace, "ids": []string{"d1"}}, "is no review space"},
		{map[string]any{}, "pick the drafts to post"},
		{map[string]any{"ids": []string{"nope"}}, "no draft of this space any more"},
		{map[string]any{"ids": []string{"doc"}}, "only comments on code go to GitHub"},
		{map[string]any{"ids": []string{"root"}}, "in no pull request's tree of this space"},
		{map[string]any{"ids": []string{"d1", "d1"}}, "picked twice"},
		{map[string]any{"ids": []string{"d1"}, "reviews": []map[string]any{{"url": "https://github.com/acme/svc/pull/999", "event": "comment"}}}, "not a pull request of this space"},
		{map[string]any{"ids": []string{"d1"}, "reviews": []map[string]any{{"url": rvSvc175, "event": "merge"}}}, "event \"merge\""},
		{map[string]any{"ids": []string{"d1"}, "reviews": []map[string]any{{"url": rvSvc175, "event": "approve"}, {"url": strings.ToUpper(rvSvc175[:8]) + rvSvc175[8:], "event": "comment"}}}, "twice"},
	} {
		code, _, body, calls := ghReviewEnvPost(e, t, c.body)
		if code != http.StatusBadRequest || !strings.Contains(body, c.want) || len(calls) != 0 {
			t.Errorf("%v: %d %s, gh writes %d; want 400 naming %q", c.body, code, body, len(calls), c.want)
		}
	}
	if len(e.reads.calls) != 0 {
		t.Errorf("GitHub was read: %q", e.reads.calls)
	}

	reviewsOf(e.srv).(*reviews).claim(e.space)
	if code, _, body, _ := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1"}}); code != http.StatusConflict {
		t.Errorf("a post while one runs: %d %s", code, body)
	}
	reviewsOf(e.srv).(*reviews).release(e.space)

	e.srv.cfg.tools = &toolsFound{twg: true}
	if code, _, body, _ := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1"}}); code != http.StatusServiceUnavailable || !strings.Contains(body, errGitHubOff.Error()) {
		t.Errorf("GitHub off: %d %s", code, body)
	}
	if rec := call(t, e.mux, "GET", "/api/reviews/github?"+url.Values{"workspace": {e.space}}.Encode(), nil); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("the plan with GitHub off: %d %s", rec.Code, rec.Body)
	}
}

// The plan tells Submit to GitHub… what a post would do, writing nothing: each PR with drafts in the
// space's order, whether it is the user's own, its head and GitHub's when it moved, and which drafts go
// inline and which are folded; a PR without drafts is left out.
func TestReviewGitHubPlan(t *testing.T) {
	e := newGHReviewEnv(t)
	own := prRowOf(rvSvc178)
	own.State, own.ViewerDidAuthor = "OPEN", true
	ticketEnvKeepRow(e.ticketEnv, own)
	e.reads.set("api repos/acme/svc/pulls/178", prHeadAnswer("cccc1780000", "open"))
	ghReviewEnvDrafts(e,
		rvDraft("d6", "svc-178/a.go", sideNew, 2, 2, "Nice."),
		rvDraft("d1", "svc-175/pkg/x.go", sideNew, 12, 12, "Why new()?"),
		rvDraft("d3", "svc-175/pkg/x.go", sideNew, 40, 41, "Far away."),
	)
	rec := call(t, e.mux, "GET", "/api/reviews/github?"+url.Values{"workspace": {e.space}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("plan: %d %s", rec.Code, rec.Body)
	}
	got := decode[githubPlanView](t, rec)
	if got.Key != "ABC-12" || len(got.PRs) != 2 {
		t.Fatalf("plan %+v", got)
	}
	a, b := got.PRs[0], got.PRs[1]
	if a.URL != rvSvc175 || a.Dir != "svc-175" || a.Own || a.Moved != "" || a.Error != "" || !slices.Equal(a.Inline, []string{"d1"}) || !slices.Equal(a.Folded, []string{"d3"}) {
		t.Errorf("acme/svc#175's plan %+v", a)
	}
	if b.URL != rvSvc178 || !b.Own || b.Head != "aaaa1780000" || b.Moved != "cccc1780000" || !slices.Equal(b.Inline, []string{"d6"}) {
		t.Errorf("acme/svc#178's plan %+v", b)
	}
	if calls := standInCalls(t, e.log); len(calls) != 0 {
		t.Errorf("the plan wrote %q", argsOf(calls))
	}
}

// An agent's drafts, the reviewer's that Run Reviewer leaves, go to GitHub as the user's do: the plan
// lists them, a post sends their bodies as they are beside the user's, and each posted is resolved
// with the review's address; one not picked stays a draft.
func TestReviewGitHubPostsAgentDrafts(t *testing.T) {
	e := newGHReviewEnv(t)
	byReviewer := func(c reviewComment) reviewComment { c.Author = reviewCmdAuthor; return c }
	ghReviewEnvDrafts(e,
		byReviewer(rvDraft("r1", "svc-175/pkg/x.go", sideNew, 12, 12, "Blocking: new() drops the context.")),
		rvDraft("u1", "svc-175/pkg/x.go", sideNew, 13, 13, "Mine."),
		byReviewer(rvDraft("r2", "svc-175/README.md", sideNew, 1, 1, "Say how to run it.")),
		byReviewer(rvDraft("r3", "web-9/b.go", sideNew, 2, 2, "Not picked.")),
	)
	rec := call(t, e.mux, "GET", "/api/reviews/github?"+url.Values{"workspace": {e.space}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("plan: %d %s", rec.Code, rec.Body)
	}
	if plan := decode[githubPlanView](t, rec); len(plan.PRs) != 2 || !slices.Equal(plan.PRs[0].Inline, []string{"r1", "u1"}) ||
		!slices.Equal(plan.PRs[0].Folded, []string{"r2"}) || !slices.Equal(plan.PRs[1].Inline, []string{"r3"}) {
		t.Fatalf("plan %+v", plan)
	}
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"r1", "u1", "r2"}})
	if code != http.StatusOK || len(a.Results) != 1 || !a.Results[0].OK || a.Results[0].Posted != 2 || a.Results[0].Folded != 1 || len(calls) != 1 {
		t.Fatalf("post: %d %s %q", code, body, argsOf(calls))
	}
	got := reviewOf(t, calls[0])
	if len(got.Comments) != 2 || got.Comments[0].Body != "Blocking: new() drops the context." || got.Comments[1].Body != "Mine." ||
		!strings.Contains(got.Body, "> Say how to run it.") {
		t.Errorf("the review posted %+v", got)
	}
	for _, id := range []string{"r1", "u1", "r2"} {
		if c := ghReviewEnvComment(e, t, id); c.Status != reviewResolved || c.GitHub != a.Results[0].ReviewURL {
			t.Errorf("%s after the post: %+v", id, c)
		}
	}
	if c := ghReviewEnvComment(e, t, "r3"); c.Status != reviewDraft || c.Author != reviewCmdAuthor || c.GitHub != "" {
		t.Errorf("the reviewer's draft not picked: %+v", c)
	}
}

// A review space's PRs tab lists the PRs of its marker, its ticket its key, and their threads are
// placed on each PR's worktree.
func TestPRWorkspaceOfAReviewSpace(t *testing.T) {
	e := newGHReviewEnv(t)
	rec := call(t, e.mux, "GET", "/api/prs/workspace?"+url.Values{"ws": {e.space}}.Encode(), nil)
	got := decode[prWorkspace](t, rec)
	if got.Kind != prWorkspaceReview || got.Key != "ABC-12" || !slices.Equal(got.PRs, []string{rvSvc175, rvSvc178, rvWeb9}) {
		t.Fatalf("a review space: %+v", got)
	}
	w, _ := prOpsOf(e.srv).workspaceOf(e.space)
	if c := prCheckout(e.space, w.repos, rvSvc178); c != filepath.Join(e.space, "svc-178") {
		t.Errorf("acme/svc#178's checkout %s", c)
	}
	if repos := prOpsOf(e.srv).workspaceRepos(context.Background(), e.space); !slices.Contains(repos, "acme/svc") || !slices.Contains(repos, "acme/web") {
		t.Errorf("the space's repos %q", repos)
	}
}
