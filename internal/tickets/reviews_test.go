//go:build darwin || linux

package tickets

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	boardpkg "github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

func TestReviewSubmitChangesTyped(t *testing.T) {
	e := review.NewReviewEnv(t)
	tc, _ := e.Terminals(t)
	_, typed := e.Reader(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	c := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 7, "body": "Log once."})
	old := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "old", "start": 6, "end": 6, "body": "Keep Println?"})
	e.Update(t, map[string]any{"workspace": e.WS, "id": old.ID, "status": "resolved"})
	e.Save(t, "demo-7", filepath.Join(e.WS, "web", "main.go"), testkit.ReviewNewGo+"// reviewed\n")

	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "summary": "One thing.", "cols": 100, "rows": 30})
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	want := github.ReviewSent{OK: true, Round: 1, Feedback: path, Delivered: tickettool.SubmitTyped, Session: "DEMO-7-claude", Status: "implementing",
		Prompt: "DEMO-7 review feedback, round 1: read " + path + " and address every comment (research, implement, QA as /ticket does), " +
			"keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section answering each comment and set the ticket awaiting-review again."}
	if !reflect.DeepEqual(res, want) {
		t.Fatalf("submit = %+v\nwant %+v", res, want)
	}
	if got := testkit.TypedText(t, typed); got != want.Prompt {
		t.Errorf("claude got %q", got)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing", "set DEMO-7 next address review round 1"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	md := testkit.ReadText(t, path)
	for _, s := range []string{"# Review feedback, round 1 — DEMO-7\n", "Workspace: `" + e.WS + "`", "One thing.", "### web/main.go:6-7\n",
		"```go\n\tslog.Info(\"hi\")\n\tslog.Info(\"bye\")\n```\n\nLog once.", "## Reviewer edits", "- web/main.go\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("the feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, "Keep Println?") {
		t.Errorf("the feedback has a resolved comment:\n%s", md)
	}

	v := e.Get(t, e.WS)
	if got := review.CommentOf(t, v, c.ID); got.Status != review.ReviewSubmitted || got.Round != 1 {
		t.Errorf("the comment sent: %+v", got)
	}
	if v.Round != 2 || len(v.Edited) != 0 || len(v.Rounds) != 1 {
		t.Fatalf("after the round: %+v", v)
	}
	if r := v.Rounds[0]; r.N != 1 || r.Verdict != journal.VerdictChanges || r.Summary != "One thing." || !slices.Equal(r.Comments, []string{c.ID}) ||
		r.Feedback != path || r.Delivered != tickettool.SubmitTyped || r.Submitted.IsZero() {
		t.Errorf("round = %+v", r)
	}

	// The round keeps the code as it went out, and what changed after it reads against the work tree.
	if snap := v.Rounds[0].Snapshots["web"]; snap == "" || testkit.GitOut(t, filepath.Join(e.WS, "web"), "show", snap+":main.go") != strings.TrimSpace(testkit.ReviewNewGo+"// reviewed\n") {
		t.Fatalf("round 1's snapshots: %v", v.Rounds[0].Snapshots)
	}
	testkit.WriteFile(t, filepath.Join(e.WS, "web", "main.go"), testkit.ReviewNewGo)
	changes := testkit.Decode[review.RoundChanges](t, testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.WS}, "from": {"1"}, "to": {"now"}}.Encode(), nil))
	if changes.From != 1 || changes.To != 0 || len(changes.Repos) != 1 || changes.Repos[0].Repo != "web" || len(changes.Repos[0].Files) != 1 ||
		changes.Repos[0].Files[0].Rel != "web/main.go" || changes.Repos[0].Files[0].Dels != 1 {
		t.Errorf("round 1's changes: %+v", changes)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.WS}, "from": {"9"}}.Encode(), nil); rec.Code != http.StatusNotFound {
		t.Errorf("a round that is not there answers %d", rec.Code)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.WS}}.Encode(), nil); rec.Code != http.StatusBadRequest {
		t.Errorf("the base to now answers %d", rec.Code)
	}
	// a batch: each round's changes as asked alone, up to the next round (none here: now), and a round
	// that is not there says so in its place
	batch := testkit.Decode[review.RoundBatch](t, testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.WS}, "rounds": {"1,9"}}.Encode(), nil))
	if len(batch.Changes) != 2 || !reflect.DeepEqual(batch.Changes[0], changes) || batch.Changes[1].From != 9 || batch.Changes[1].Error != "no round 9" {
		t.Errorf("the batch of rounds 1 and 9: %+v", batch)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.WS}, "rounds": {"2-1"}}.Encode(), nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad batch answers %d", rec.Code)
	}
	// round 1 from the base: the reviewed file as round 1 had it, against the branch it forked from
	base := testkit.Decode[review.RoundChanges](t, testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.WS}, "from": {"base"}, "to": {"1"}}.Encode(), nil))
	if len(base.Repos) != 1 || base.Repos[0].Error != "" || len(base.Repos[0].Files) != 1 || base.Repos[0].Files[0].Rel != "web/main.go" {
		t.Errorf("round 1 from the base: %+v", base)
	}
	// the file as round 1 had it, and as the base has it, read as GET /api/file/base answers
	file := func(round string) server.FileBaseResp {
		return testkit.Decode[server.FileBaseResp](t, testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/file?"+url.Values{"workspace": {e.WS}, "round": {round}, "path": {filepath.Join(e.WS, "web", "main.go")}}.Encode(), nil))
	}
	if f := file("1"); !f.Exists || f.Content != testkit.ReviewNewGo+"// reviewed\n" || f.Label != "Round 1" || !f.Working || f.Repo == nil || *f.Repo != "web" {
		t.Errorf("main.go at round 1: %+v", f)
	}
	if f := file("base"); !f.Exists || f.Content != testkit.ReviewBaseGo || f.Label != "Base" {
		t.Errorf("main.go at the base: %+v", f)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/reviews/rounds/file?"+url.Values{"workspace": {e.WS}, "round": {"1"}, "path": {"/etc/passwd"}}.Encode(), nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a file outside the workspace answers %d", rec.Code)
	}
	if refs := v.Rounds[0].SnapRefs; len(refs) != 1 || !strings.HasPrefix(refs[0].Ref, review.RoundRefPrefix) || !filepath.IsAbs(refs[0].Git) {
		t.Errorf("round 1's snapshot refs: %+v", refs)
	}
	if _, err := os.Stat(review.RoundCacheFile(e.Rv.RoundCache(e.WS), 1, 0, "web")); err != nil {
		t.Errorf("round 1's changes are not cached: %v", err)
	}

	// The board sums the review up on the ticket's card.
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard?days=3650", nil)
	board := testkit.Decode[struct {
		Tickets []*boardpkg.DashTicket `json:"tickets"`
	}](t, rec)
	var card *boardpkg.DashTicket
	for _, tk := range board.Tickets {
		if tk.Key == "DEMO-7" {
			card = tk
		}
	}
	if card == nil || card.Status != "implementing" || card.Review == nil ||
		!reflect.DeepEqual(*card.Review, boardpkg.ReviewSummary{Round: 2, Sent: 1, Open: 1, Going: 1, LastOpen: 1, Verdict: journal.VerdictChanges, Submitted: timex.RFC3339(v.Rounds[0].Submitted)}) {
		t.Errorf("the card: %+v, review %+v", card, card.Review)
	}

	// A clean forgets the review, and with it the refs keeping its snapshots and its cache of changes.
	repo := filepath.Join(e.WS, "web")
	out := TicketOpsOf(e.Srv).endReview(ticketEnds{key: "DEMO-7", space: e.WS}, nil)
	if len(out) != 1 || !strings.HasSuffix(out[0].Note, "; 1 code snapshot of its rounds deleted") {
		t.Errorf("the clean's review: %+v", out)
	}
	if refs := testkit.GitOut(t, repo, "for-each-ref", "--format=%(refname)", strings.TrimSuffix(review.RoundRefPrefix, "/")); refs != "" {
		t.Errorf("snapshot refs left: %q", refs)
	}
	if _, err := os.Stat(e.Rv.RoundCache(e.WS)); !os.IsNotExist(err) {
		t.Errorf("the cache of changes is left: %v", err)
	}
}
