//go:build darwin || linux

package review

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// draft is a draft comment on lines start-end of a file of the space, on side.
func rvDraft(id, file, side string, start, end int, body string) ReviewComment {
	now := time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)
	return ReviewComment{ID: id, File: file, Side: side, Start: start, End: end, Anchor: "x", Body: body, Status: ReviewDraft, Created: now, Updated: now}
}

// drafts gives the space's review these comments, as kept.
func ghReviewEnvDrafts(e *github.GHReviewEnv, cs ...ReviewComment) {
	server.ReviewsOf(e.Srv).(*Reviews).Mu.Lock()
	defer server.ReviewsOf(e.Srv).(*Reviews).Mu.Unlock()
	server.ReviewsOf(e.Srv).(*Reviews).byWS[e.Space] = &Review{Workspace: e.Space, Round: 1, Comments: cs, Rounds: []ReviewRound{}, Edited: []string{}}
}

// comment is a comment of the space's review as kept now.
func ghReviewEnvComment(e *github.GHReviewEnv, t *testing.T, id string) ReviewComment {
	t.Helper()
	c, ok := server.ReviewsOf(e.Srv).(*Reviews).find(e.Space, id)
	if !ok {
		t.Fatalf("no comment %s", id)
	}
	return c
}

// post posts to GitHub, answering the route's answer and the gh writes it made.
func ghReviewEnvPost(e *github.GHReviewEnv, t *testing.T, body map[string]any) (int, githubPostAnswer, string, []testkit.StandInCall) {
	t.Helper()
	before := len(testkit.StandInCalls(t, e.Log))
	if _, ok := body["workspace"]; !ok {
		body["workspace"] = e.Space
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/github", body)
	var a githubPostAnswer
	if rec.Code == http.StatusOK {
		a = testkit.Decode[githubPostAnswer](t, rec)
	}
	return rec.Code, a, rec.Body.String(), testkit.StandInCalls(t, e.Log)[before:]
}

// reviewOf is the review a gh write posted, from its stdin.
func reviewOf(t *testing.T, c testkit.StandInCall) ghReviewPost {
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
		{"a line on the right", "pkg/x.go", github.SideNew, 12, 12, ghReviewLine{Path: "pkg/x.go", Line: 12, Side: "RIGHT"}, true, 0},
		{"a range on the right", "pkg/x.go", github.SideNew, 10, 17, ghReviewLine{Path: "pkg/x.go", Line: 17, Side: "RIGHT", StartLine: 10, StartSide: "RIGHT"}, true, 0},
		{"a line on the left", "pkg/x.go", github.SideOld, 40, 40, ghReviewLine{Path: "pkg/x.go", Line: 40, Side: "LEFT"}, true, 0},
		{"a range on the left", "pkg/x.go", github.SideOld, 11, 13, ghReviewLine{Path: "pkg/x.go", Line: 13, Side: "LEFT", StartLine: 11, StartSide: "LEFT"}, true, 0},
		{"a range starting before its hunk", "pkg/x.go", github.SideNew, 5, 12, ghReviewLine{Path: "pkg/x.go", Line: 12, Side: "RIGHT", StartLine: 10, StartSide: "RIGHT"}, true, 0},
		{"a range ending past its hunk", "pkg/x.go", github.SideNew, 16, 30, ghReviewLine{Path: "pkg/x.go", Line: 17, Side: "RIGHT", StartLine: 16, StartSide: "RIGHT"}, true, 0},
		{"a range across two hunks", "pkg/x.go", github.SideNew, 15, 42, ghReviewLine{Path: "pkg/x.go", Line: 42, Side: "RIGHT"}, true, 0},
		{"lines between the hunks", "pkg/x.go", github.SideNew, 20, 30, ghReviewLine{}, false, 0},
		{"a line on the right, numbered as the left has it", "pkg/x.go", github.SideOld, 43, 43, ghReviewLine{}, false, 0},
		{"the old side of a new file", "pkg/new.go", github.SideOld, 1, 1, ghReviewLine{}, false, 0},
		{"a file the diff lacks", "README.md", github.SideNew, 1, 1, ghReviewLine{}, false, 0},
		{"a file without a patch", "logo.png", github.SideNew, 1, 1, ghReviewLine{}, false, 0},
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
	folds := []ReviewComment{
		rvDraft("a", "pkg/x.go", github.SideNew, 40, 41, "Far away.\nTwo lines."),
		rvDraft("b", "README.md", github.SideOld, 3, 3, "Old words."),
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
	e := github.NewGHReviewEnv(t)
	ghReviewEnvDrafts(e,
		rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why new()?"),
		rvDraft("d2", "svc-175/pkg/x.go", github.SideOld, 10, 11, "The old way was fine."),
		rvDraft("d3", "svc-175/pkg/x.go", github.SideNew, 40, 41, "Far away."),
		rvDraft("d4", "svc-175/pkg/x.go", github.SideNew, 8, 12, "Partly outside."),
		rvDraft("d5", "svc-175/README.md", github.SideNew, 1, 1, "Not in the diff."),
		rvDraft("d9", "svc-175/pkg/x.go", github.SideNew, 13, 13, "Not picked."),
	)
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1", "d2", "d3", "d4", "d5"},
		"reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "request_changes", "body": "Please look."}}})
	if code != http.StatusOK {
		t.Fatalf("post: %d %s", code, body)
	}
	want := github.GithubPosted{URL: testkit.RvSvc175, OK: true, ReviewURL: testkit.RvSvc175 + "#pullrequestreview-77", Event: "request_changes", Posted: 3, Folded: 2}
	if len(a.Results) != 1 || a.Results[0] != want {
		t.Fatalf("results %+v\nwant %+v", a.Results, want)
	}
	if len(calls) != 1 || !slices.Equal(calls[0].Args, []string{"api", "--method", "POST", "repos/acme/svc/pulls/175/reviews", "--input", "-"}) {
		t.Fatalf("gh writes %q", testkit.ArgsOf(calls))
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
	if got := testkit.ReadText(t, filepath.Join(e.Root, "gh-env")); got != "1" {
		t.Errorf("gh ran with GH_PROMPT_DISABLED %q", got)
	}
	for _, id := range []string{"d1", "d2", "d3", "d4", "d5"} {
		if c := ghReviewEnvComment(e, t, id); c.Status != ReviewResolved || c.GitHub != want.ReviewURL || c.Round != 0 {
			t.Errorf("%s after the post: %s %q round %d", id, c.Status, c.GitHub, c.Round)
		}
	}
	if c := ghReviewEnvComment(e, t, "d9"); c.Status != ReviewDraft || c.GitHub != "" {
		t.Errorf("the draft not picked: %+v", c)
	}
	if n := server.ReviewsOf(e.Srv).(*Reviews).Count(e.Space); n == nil || n.Drafts != 1 {
		t.Errorf("the review's count %+v, want the one draft left", n)
	}
	if row, feedback := github.TicketEnvKept(e.TicketEnv, testkit.RvSvc175); row || feedback {
		t.Errorf("after the review the row is kept %v, the feedback %v", row, feedback)
	}

	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/update", map[string]any{"workspace": e.Space, "id": "d1", "status": "open"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "posted to GitHub") {
		t.Errorf("opening a posted comment again: %d %s", rec.Code, rec.Body)
	}
	server.ReviewsOf(e.Srv).(*Reviews).Mu.Lock()
	server.ReviewsOf(e.Srv).(*Reviews).byWS[e.Space].Comments = slices.DeleteFunc(server.ReviewsOf(e.Srv).(*Reviews).byWS[e.Space].Comments, func(c ReviewComment) bool { return c.ID == "d9" })
	server.ReviewsOf(e.Srv).(*Reviews).Mu.Unlock()
	if _, _, code, err := server.ReviewsOf(e.Srv).(*Reviews).recordChanges(e.Space, "", false, "", "", nil, nil); code != http.StatusBadRequest || err == nil || !strings.Contains(err.Error(), "nothing to send") {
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
	e := github.NewGHReviewEnv(t)
	own := github.PRRowOf(testkit.RvSvc178)
	own.Title, own.State, own.ViewerDidAuthor = "Mine", "OPEN", true
	github.TicketEnvKeepRow(e.TicketEnv, own)
	e.Reads.Set("api repos/acme/web/pulls/9", testkit.PRHeadAnswer("bbbb0090000", "open"))
	ghReviewEnvDrafts(e,
		rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why new()?"),
		rvDraft("d6", "svc-178/a.go", github.SideNew, 2, 2, "Nice."),
		rvDraft("d7", "web-9/b.go", github.SideNew, 2, 2, "Moved."),
	)
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-fails-on"), "pulls/175\n")
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d7", "d6", "d1"},
		"reviews": []map[string]any{{"url": testkit.RvSvc178, "event": "approve"}, {"url": testkit.RvWeb9, "event": "comment", "body": "Some notes."}}})
	if code != http.StatusOK || len(a.Results) != 3 {
		t.Fatalf("post: %d %s", code, body)
	}
	byURL := map[string]github.GithubPosted{}
	for _, r := range a.Results {
		byURL[r.URL] = r
	}
	if !slices.Equal([]string{a.Results[0].URL, a.Results[1].URL, a.Results[2].URL}, []string{testkit.RvSvc175, testkit.RvSvc178, testkit.RvWeb9}) {
		t.Errorf("results not in the space's order: %+v", a.Results)
	}
	for u, want := range map[string]string{
		testkit.RvSvc175: "gh: Unprocessable Entity (HTTP 422)",
		testkit.RvSvc178: "GitHub does not let you approve your own pull request",
		testkit.RvWeb9:   "acme/web#9's head moved since the space took it (aaaa009, now bbbb009): the space must be brought up to date first",
	} {
		if r := byURL[u]; r.OK || !strings.Contains(r.Error, want) || r.Posted != 0 || r.Folded != 0 {
			t.Errorf("%s: %+v, want it refused with %q", u, r, want)
		}
	}
	if len(calls) != 1 || calls[0].Args[3] != "repos/acme/svc/pulls/175/reviews" {
		t.Errorf("gh writes %q, want acme/svc#175's alone", testkit.ArgsOf(calls))
	}
	for _, id := range []string{"d1", "d6", "d7"} {
		if c := ghReviewEnvComment(e, t, id); c.Status != ReviewDraft || c.GitHub != "" {
			t.Errorf("%s of a PR refused: %s %q", id, c.Status, c.GitHub)
		}
	}

	if err := os.Remove(filepath.Join(e.Root, "gh-fails-on")); err != nil {
		t.Fatal(err)
	}
	code, a, body, calls = ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d6"}, "reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "approve"}}})
	if code != http.StatusOK || len(a.Results) != 2 || !a.Results[0].OK || !a.Results[1].OK || a.Results[1].Event != "comment" || a.Results[1].Posted != 1 {
		t.Fatalf("an approval without drafts, and a comment on your own: %d %s", code, body)
	}
	if len(calls) != 2 {
		t.Fatalf("gh writes %q", testkit.ArgsOf(calls))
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
	e := github.NewGHReviewEnv(t)
	e.Reads.Set("api repos/acme/web/pulls/9", testkit.PRHeadAnswer("aaaa0090000", "closed"))
	e.Reads.Set("api repos/acme/svc/pulls/178", "!gh: Not Found (HTTP 404)")
	ghReviewEnvDrafts(e, rvDraft("d3", "svc-175/pkg/x.go", github.SideNew, 40, 41, "Far away."), rvDraft("d7", "web-9/b.go", github.SideNew, 2, 2, "Closed."))
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d3", "d7"}, "reviews": []map[string]any{{"url": testkit.RvSvc178, "event": "request_changes"}}})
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

	e.Reads.Set("api repos/acme/svc/pulls/178", testkit.PRHeadAnswer("aaaa1780000", "open"))
	code, a, body, calls = ghReviewEnvPost(e, t, map[string]any{"reviews": []map[string]any{{"url": testkit.RvSvc178, "event": "comment", "body": "  "}}})
	if code != http.StatusOK || len(a.Results) != 1 || a.Results[0].OK || !strings.Contains(a.Results[0].Error, "needs words or comments") || len(calls) != 0 {
		t.Errorf("an empty review: %d %s, gh writes %d", code, body, len(calls))
	}
}

// An empty summary is no summary (w127a, the owner's ask): a comment with drafts inline and an
// approval with drafts post with no body at all on gh's stdin, the comments and the event alone, no
// review comment of white space or of nothing; a request for changes without the reviewer's words is
// refused before gh runs, as GitHub needs them, its drafts left drafts.
func TestReviewGitHubEmptySummary(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	ghReviewEnvDrafts(e,
		rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why new()?"),
		rvDraft("d6", "svc-178/a.go", github.SideNew, 2, 2, "Nice."),
	)
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1", "d6"},
		"reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "comment", "body": " \n "}, {"url": testkit.RvSvc178, "event": "approve", "body": ""}}})
	if code != http.StatusOK || len(a.Results) != 2 || !a.Results[0].OK || !a.Results[1].OK || len(calls) != 2 {
		t.Fatalf("post: %d %s, gh writes %d", code, body, len(calls))
	}
	for i, want := range []struct{ event, path string }{{"COMMENT", "pkg/x.go"}, {"APPROVE", "a.go"}} {
		var sent map[string]json.RawMessage
		if err := json.Unmarshal([]byte(calls[i].Stdin), &sent); err != nil {
			t.Fatalf("the review posted is no JSON: %q", calls[i].Stdin)
		}
		got := reviewOf(t, calls[i])
		if _, has := sent["body"]; has || got.Event != want.event || len(got.Comments) != 1 || got.Comments[0].Path != want.path {
			t.Errorf("review %d sent %s, want %s with its comment on %s and no body", i, calls[i].Stdin, want.event, want.path)
		}
	}

	ghReviewEnvDrafts(e, rvDraft("d2", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Blocking: new() drops the context."))
	code, a, body, calls = ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d2"}, "reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "request_changes", "body": "  "}}})
	if code != http.StatusOK || len(a.Results) != 1 || a.Results[0].OK || !strings.Contains(a.Results[0].Error, "request changes needs a summary on GitHub") || len(calls) != 0 {
		t.Errorf("a request for changes without words: %d %s, gh writes %d", code, body, len(calls))
	}
	if c := ghReviewEnvComment(e, t, "d2"); c.Status != ReviewDraft || c.GitHub != "" {
		t.Errorf("the draft of a request refused: %s %q", c.Status, c.GitHub)
	}
}

// The post checks what it is sent before GitHub is read (400): a review space, drafts or a review,
// each draft one on code of a PR of the space and named once, a review of a PR of the space, once,
// of an event GitHub has. While the space's drafts are being posted another post waits (409), and
// while GitHub is off it answers 503.
func TestReviewGitHubRefusals(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	doc := rvDraft("doc", "", "", 1, 1, "On the plan.")
	doc.Kind, doc.Doc = commentDoc, reviewDoc{Key: "ABC-12", Name: "plan.md"}
	ghReviewEnvDrafts(e, rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why?"), rvDraft("root", "notes.md", github.SideNew, 1, 1, "Root."), doc)
	ticketSpace := filepath.Join(e.Spaces, "T-1")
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
		{map[string]any{"ids": []string{"d1"}, "reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "merge"}}}, "event \"merge\""},
		{map[string]any{"ids": []string{"d1"}, "reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "approve"}, {"url": strings.ToUpper(testkit.RvSvc175[:8]) + testkit.RvSvc175[8:], "event": "comment"}}}, "twice"},
	} {
		code, _, body, calls := ghReviewEnvPost(e, t, c.body)
		if code != http.StatusBadRequest || !strings.Contains(body, c.want) || len(calls) != 0 {
			t.Errorf("%v: %d %s, gh writes %d; want 400 naming %q", c.body, code, body, len(calls), c.want)
		}
	}
	if len(e.Reads.Calls) != 0 {
		t.Errorf("GitHub was read: %q", e.Reads.Calls)
	}

	server.ReviewsOf(e.Srv).(*Reviews).claim(e.Space)
	if code, _, body, _ := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1"}}); code != http.StatusConflict {
		t.Errorf("a post while one runs: %d %s", code, body)
	}
	server.ReviewsOf(e.Srv).(*Reviews).release(e.Space)

	e.Srv.Cfg.Tools = &config.ToolsFound{Twg: true}
	if code, _, body, _ := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1"}}); code != http.StatusServiceUnavailable || !strings.Contains(body, github.ErrGitHubOff.Error()) {
		t.Errorf("GitHub off: %d %s", code, body)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/github?"+url.Values{"workspace": {e.Space}}.Encode(), nil); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("the plan with GitHub off: %d %s", rec.Code, rec.Body)
	}
}

// The plan tells Submit to GitHub… what a post would do, writing nothing: each PR with drafts in the
// space's order, whether it is the user's own, its head and GitHub's when it moved, and which drafts go
// inline and which are folded; a PR without drafts is left out.
func TestReviewGitHubPlan(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	own := github.PRRowOf(testkit.RvSvc178)
	own.State, own.ViewerDidAuthor = "OPEN", true
	github.TicketEnvKeepRow(e.TicketEnv, own)
	e.Reads.Set("api repos/acme/svc/pulls/178", testkit.PRHeadAnswer("cccc1780000", "open"))
	ghReviewEnvDrafts(e,
		rvDraft("d6", "svc-178/a.go", github.SideNew, 2, 2, "Nice."),
		rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why new()?"),
		rvDraft("d3", "svc-175/pkg/x.go", github.SideNew, 40, 41, "Far away."),
	)
	rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/github?"+url.Values{"workspace": {e.Space}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("plan: %d %s", rec.Code, rec.Body)
	}
	got := testkit.Decode[githubPlanView](t, rec)
	if got.Key != "ABC-12" || len(got.PRs) != 2 {
		t.Fatalf("plan %+v", got)
	}
	a, b := got.PRs[0], got.PRs[1]
	if a.URL != testkit.RvSvc175 || a.Dir != "svc-175" || a.Own || a.Moved != "" || a.Error != "" || !slices.Equal(a.Inline, []string{"d1"}) || !slices.Equal(a.Folded, []string{"d3"}) {
		t.Errorf("acme/svc#175's plan %+v", a)
	}
	if b.URL != testkit.RvSvc178 || !b.Own || b.Head != "aaaa1780000" || b.Moved != "cccc1780000" || !slices.Equal(b.Inline, []string{"d6"}) {
		t.Errorf("acme/svc#178's plan %+v", b)
	}
	if calls := testkit.StandInCalls(t, e.Log); len(calls) != 0 {
		t.Errorf("the plan wrote %q", testkit.ArgsOf(calls))
	}
}

// An agent's drafts, the reviewer's that Run Reviewer leaves, go to GitHub as the user's do: the plan
// lists them, a post sends their bodies as they are beside the user's, and each posted is resolved
// with the review's address; one not picked stays a draft.
func TestReviewGitHubPostsAgentDrafts(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	byReviewer := func(c ReviewComment) ReviewComment { c.Author = config.ReviewCmdAuthor; return c }
	ghReviewEnvDrafts(e,
		byReviewer(rvDraft("r1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Blocking: new() drops the context.")),
		rvDraft("u1", "svc-175/pkg/x.go", github.SideNew, 13, 13, "Mine."),
		byReviewer(rvDraft("r2", "svc-175/README.md", github.SideNew, 1, 1, "Say how to run it.")),
		byReviewer(rvDraft("r3", "web-9/b.go", github.SideNew, 2, 2, "Not picked.")),
	)
	rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/github?"+url.Values{"workspace": {e.Space}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("plan: %d %s", rec.Code, rec.Body)
	}
	if plan := testkit.Decode[githubPlanView](t, rec); len(plan.PRs) != 2 || !slices.Equal(plan.PRs[0].Inline, []string{"r1", "u1"}) ||
		!slices.Equal(plan.PRs[0].Folded, []string{"r2"}) || !slices.Equal(plan.PRs[1].Inline, []string{"r3"}) {
		t.Fatalf("plan %+v", plan)
	}
	code, a, body, calls := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"r1", "u1", "r2"}})
	if code != http.StatusOK || len(a.Results) != 1 || !a.Results[0].OK || a.Results[0].Posted != 2 || a.Results[0].Folded != 1 || len(calls) != 1 {
		t.Fatalf("post: %d %s %q", code, body, testkit.ArgsOf(calls))
	}
	got := reviewOf(t, calls[0])
	if len(got.Comments) != 2 || got.Comments[0].Body != "Blocking: new() drops the context." || got.Comments[1].Body != "Mine." ||
		!strings.Contains(got.Body, "> Say how to run it.") {
		t.Errorf("the review posted %+v", got)
	}
	for _, id := range []string{"r1", "u1", "r2"} {
		if c := ghReviewEnvComment(e, t, id); c.Status != ReviewResolved || c.GitHub != a.Results[0].ReviewURL {
			t.Errorf("%s after the post: %+v", id, c)
		}
	}
	if c := ghReviewEnvComment(e, t, "r3"); c.Status != ReviewDraft || c.Author != config.ReviewCmdAuthor || c.GitHub != "" {
		t.Errorf("the reviewer's draft not picked: %+v", c)
	}
}

// A review space's PRs tab lists the PRs of its marker, its ticket its key, and their threads are
// placed on each PR's worktree.
func TestPRWorkspaceOfAReviewSpace(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	rec := testkit.Call(t, e.Mux, "GET", "/api/prs/workspace?"+url.Values{"ws": {e.Space}}.Encode(), nil)
	got := testkit.Decode[github.PRWorkspace](t, rec)
	if got.Kind != github.PRWorkspaceReview || got.Key != "ABC-12" || !slices.Equal(got.PRs, []string{testkit.RvSvc175, testkit.RvSvc178, testkit.RvWeb9}) {
		t.Fatalf("a review space: %+v", got)
	}
	w, _ := github.PROpsOf(e.Srv).WorkspaceOf(e.Space)
	if c := github.PRCheckout(e.Space, w.Repos, testkit.RvSvc178); c != filepath.Join(e.Space, "svc-178") {
		t.Errorf("acme/svc#178's checkout %s", c)
	}
	if repos := github.PROpsOf(e.Srv).WorkspaceRepos(context.Background(), e.Space); !slices.Contains(repos, "acme/svc") || !slices.Contains(repos, "acme/web") {
		t.Errorf("the space's repos %q", repos)
	}
}
