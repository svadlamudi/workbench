//go:build darwin || linux

package review

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// keptFeedback keeps a PR's threads as GitHub had them, for the re-review to join.
func keptFeedback(e *github.GHReviewEnv, url string, items ...github.PRItem) {
	f := github.FeedbackRowOf(url)
	f.Title, f.State, f.FetchedAt, f.Items = "PR", "OPEN", time.Now().UTC().Format(time.RFC3339), items
	p := github.PROpsOf(e.Srv)
	p.Feedback.Mu.Lock()
	defer p.Feedback.Mu.Unlock()
	p.Feedback.Kept[url] = github.PRKept[github.PRFeedback]{At: time.Now(), V: f}
}

func rereviewOf(e *github.GHReviewEnv, t *testing.T) rereviewView {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/rereview?workspace="+e.Space, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("rereview: %d %s", rec.Code, rec.Body)
	}
	return testkit.Decode[rereviewView](t, rec)
}

func publishedOf(e *github.GHReviewEnv) []PublishRecord {
	rv := server.ReviewsOf(e.Srv).(*Reviews)
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	return slices.Clone(rv.byWS[e.Space].Published)
}

// A publish keeps the PR's head and the drafts it carried, inline and folded; the re-review joins
// each with its thread, the author's replies since, a push since, the agent's check and yours.
func TestRereviewJoinsPublishedDrafts(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	ghReviewEnvDrafts(e,
		rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why new()?"),
		rvDraft("d5", "svc-175/README.md", github.SideNew, 1, 1, "Not in the diff."),
	)
	code, _, body, _ := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1", "d5"},
		"reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "request_changes", "body": "Please look."}}})
	if code != http.StatusOK {
		t.Fatalf("post: %d %s", code, body)
	}
	recs := publishedOf(e)
	if len(recs) != 1 || recs[0].Head != "aaaa1750000" || recs[0].Event != "request_changes" || !slices.Equal(recs[0].Inline, []string{"d1"}) || !slices.Equal(recs[0].Folded, []string{"d5"}) {
		t.Fatalf("published %+v", recs)
	}

	later := time.Now().UTC().Add(time.Hour).Format(time.RFC3339)
	keptFeedback(e, testkit.RvSvc175, github.PRItem{ID: "T1", Kind: "thread", Mine: true, Path: "pkg/x.go", Line: 12, Body: "Why new()?", Resolved: true,
		Replies: []github.PRReply{{Author: "alice", At: later, Body: "Fixed in abc."}, {Author: "me", Mine: true, At: later, Body: "ok"}}})
	e.Reads.Answers["api repos/acme/svc/pulls/175"] = testkit.PRHeadAnswer("bbbb1750000", "open")

	v := rereviewOf(e, t)
	var pr rereviewPR
	for _, p := range v.PRs {
		if p.URL == testkit.RvSvc175 {
			pr = p
		}
	}
	if !pr.Pushed || pr.Now != "bbbb1750000" || pr.Event != "request_changes" {
		t.Errorf("the PR since: %+v", pr)
	}
	if len(v.Threads) != 2 {
		t.Fatalf("threads %+v", v.Threads)
	}
	d1, d5 := v.Threads[0], v.Threads[1]
	if d1.Thread != "T1" || !d1.Resolved || len(d1.Replies) != 1 || d1.Replies[0].Body != "Fixed in abc." || d1.Folded {
		t.Errorf("d1 joined %+v", d1)
	}
	if !d5.Folded || d5.Thread != "" {
		t.Errorf("d5, folded, joined %+v", d5)
	}

	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/checks", map[string]any{"workspace": e.Space, "author": "reviewer",
		"checks": []map[string]any{{"id": "d1", "verdict": "fixed", "note": "new() now bounded"}}})
	if rec.Code != http.StatusOK {
		t.Fatalf("checks: %d %s", rec.Code, rec.Body)
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/checked", map[string]any{"workspace": e.Space, "id": "d5", "checked": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("checked: %d %s", rec.Code, rec.Body)
	}
	v = rereviewOf(e, t)
	if v.Threads[0].AgentCheck != "fixed" || v.Threads[0].AgentNote != "new() now bounded" || v.Threads[0].MyCheck || !v.Threads[1].MyCheck {
		t.Errorf("checks joined %+v", v.Threads)
	}

	for _, bad := range []map[string]any{
		{"workspace": e.Space, "checks": []map[string]any{{"id": "d1", "verdict": "great"}}},
		{"workspace": e.Space, "checks": []map[string]any{{"id": "nope", "verdict": "fixed"}}},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/checks", bad); rec.Code != http.StatusBadRequest {
			t.Errorf("bad checks %v: %d", bad, rec.Code)
		}
	}
}

// An outdated draft gets a suggested new line, and a move anchors it there, a draft again; a draft
// that is not outdated cannot be moved.
func TestMoveOutdatedDraft(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	file := filepath.Join(e.Space, "svc-175", "pkg", "x.go")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, file, "package x\n\nfunc a() {}\nif r.Reason != o.Reason && both(r, o) {\n}\n")
	d := rvDraft("o1", "svc-175/pkg/x.go", github.SideNew, 3, 3, "Reasons merge to unknown")
	d.Anchor, d.Status = "if r.Reason != o.Reason {", ReviewOutdated
	ghReviewEnvDrafts(e, d, rvDraft("d2", "svc-175/pkg/x.go", github.SideNew, 1, 1, "Fine."))

	rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/outdated?workspace="+e.Space, nil)
	moves := testkit.Decode[struct{ Moves []outdatedMove }](t, rec).Moves
	if len(moves) != 1 || moves[0].ID != "o1" || moves[0].Was != 3 || moves[0].Line != 4 {
		t.Fatalf("moves %+v", moves)
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/move", map[string]any{"workspace": e.Space, "id": "o1", "line": 4})
	if rec.Code != http.StatusOK {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	c := ghReviewEnvComment(e, t, "o1")
	if c.Status != ReviewDraft || c.Start != 4 || c.End != 4 || c.Anchor != "if r.Reason != o.Reason && both(r, o) {" {
		t.Errorf("moved %+v", c)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/move", map[string]any{"workspace": e.Space, "id": "d2", "line": 2}); rec.Code != http.StatusConflict {
		t.Errorf("moving a draft not outdated: %d", rec.Code)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/move", map[string]any{"workspace": e.Space, "id": "o1", "line": 99}); rec.Code != http.StatusConflict && rec.Code != http.StatusBadRequest {
		t.Errorf("moving past the file: %d", rec.Code)
	}
}

// The reviewer's suggested verdict and summary per PR are kept and shown with the review; a PR of no
// space or an event GitHub lacks is refused.
func TestReviewVerdictsSuggested(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	ghReviewEnvDrafts(e)
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/verdicts", map[string]any{"workspace": e.Space, "author": "reviewer",
		"verdicts": []map[string]any{{"url": testkit.RvSvc175, "event": "request_changes", "body": " One blocker. "}}})
	if rec.Code != http.StatusOK {
		t.Fatalf("verdicts: %d %s", rec.Code, rec.Body)
	}
	v := testkit.Decode[ReviewView](t, testkit.Call(t, e.Mux, "GET", "/api/reviews?workspace="+e.Space, nil))
	if got := v.Verdicts[testkit.RvSvc175]; got.Event != "request_changes" || got.Body != "One blocker." || got.By != "reviewer" {
		t.Errorf("the verdict kept %+v", got)
	}
	for _, bad := range []map[string]any{
		{"url": "https://github.com/acme/other/pull/1", "event": "comment"},
		{"url": testkit.RvWeb9, "event": "merge"},
	} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/verdicts", map[string]any{"workspace": e.Space, "verdicts": []map[string]any{bad}})
		if rec.Code != http.StatusBadRequest {
			t.Errorf("verdict %v: %d", bad, rec.Code)
		}
	}
}

// The reviewer's re-review note is kept with the last review posted, and GET /api/reviews answers it
// with the reviews published; a space that posted none refuses it.
func TestRereviewNoteKeptWithTheLastReview(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	ghReviewEnvDrafts(e, rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why new()?"))
	note := map[string]any{"workspace": e.Space, "author": "reviewer", "text": " 1 of 1 **addressed**. "}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rereview/note", note); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "no review was posted") {
		t.Fatalf("a note before any review: %d %s", rec.Code, rec.Body)
	}
	if code, _, body, _ := ghReviewEnvPost(e, t, map[string]any{"ids": []string{"d1"},
		"reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "request_changes", "body": "Please look."}}}); code != http.StatusOK {
		t.Fatalf("post: %d %s", code, body)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rereview/note", note); rec.Code != http.StatusOK {
		t.Fatalf("note: %d %s", rec.Code, rec.Body)
	}
	v := testkit.Decode[ReviewView](t, testkit.Call(t, e.Mux, "GET", "/api/reviews?workspace="+e.Space, nil))
	if len(v.Published) != 1 || v.Published[0].Note == nil {
		t.Fatalf("the view's published %+v", v.Published)
	}
	if got := v.Published[0].Note; got.Text != "1 of 1 **addressed**." || got.By != "reviewer" || got.At.IsZero() {
		t.Errorf("the note kept %+v", got)
	}
	headed := map[string]any{"workspace": e.Space, "author": "reviewer", "text": "---\nsummary: 1 of 1 addressed\ncheck: go test | pass | 12 passed\ncommits: 1a2b3c4..5d6e7f8\n---\nThe constructor is gone."}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rereview/note", headed); rec.Code != http.StatusOK {
		t.Fatalf("a note with a head: %d %s", rec.Code, rec.Body)
	}
	v = testkit.Decode[ReviewView](t, testkit.Call(t, e.Mux, "GET", "/api/reviews?workspace="+e.Space, nil))
	if got := v.Published[0].Note; got.Text != "The constructor is gone." || got.Summary != "1 of 1 addressed" || got.Commits != "1a2b3c4..5d6e7f8" || len(got.Results) != 1 || got.Results[0].State != "pass" {
		t.Errorf("the note's head kept %+v", got)
	}
	for _, bad := range []map[string]any{
		{"workspace": e.Space, "text": "  "},
		{"workspace": e.Space, "text": "x", "url": "https://github.com/acme/other/pull/1"},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rereview/note", bad); rec.Code != http.StatusBadRequest {
			t.Errorf("note %v: %d", bad, rec.Code)
		}
	}
}

// A PR's head read for the re-review serves the next visits for prHeadTTL; fresh=1 (after a write to
// GitHub) reads it again.
func TestRereviewKeepsPRHeads(t *testing.T) {
	cases := []struct {
		name  string
		query string
		head  string // the head the second read answers
		reads int    // GitHub reads of the PR, both calls
	}{
		{"visited again", "", "aaaa1750000", 1},
		{"fresh after a write", "&fresh=1", "bbbb1750000", 2},
	}
	const key = "api repos/acme/svc/pulls/175"
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := github.NewGHReviewEnv(t)
			e.Reads.Answers[key] = testkit.PRHeadAnswer("aaaa1750000", "open")
			headOf := func(v rereviewView) string {
				for _, p := range v.PRs {
					if p.URL == testkit.RvSvc175 {
						return p.Now
					}
				}
				return ""
			}
			if h := headOf(rereviewOf(e, t)); h != "aaaa1750000" {
				t.Fatalf("first read: %q", h)
			}
			e.Reads.Answers[key] = testkit.PRHeadAnswer("bbbb1750000", "open")
			rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/rereview?workspace="+e.Space+tc.query, nil)
			if rec.Code != http.StatusOK {
				t.Fatalf("rereview: %d %s", rec.Code, rec.Body)
			}
			reads := 0
			for _, c := range e.Reads.Calls {
				if c == key {
					reads++
				}
			}
			if h := headOf(testkit.Decode[rereviewView](t, rec)); h != tc.head || reads != tc.reads {
				t.Fatalf("head %q after %d reads, want %q after %d", h, reads, tc.head, tc.reads)
			}
		})
	}
}
