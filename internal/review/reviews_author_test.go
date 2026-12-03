//go:build darwin || linux

package review

import (
	"maps"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// withAuthor is a request body with an author set over it.
func withAuthor(body map[string]any, author string) map[string]any {
	b := maps.Clone(body)
	b["author"] = author
	return b
}

// An agent names itself on a comment of every kind, its name checked: a bad one is refused for each
// kind before anything else is. The comment keeps its author through an update, which the user may
// make to any comment and an agent to its own alone, as with a delete.
func TestReviewCommentAuthor(t *testing.T) {
	e := NewReviewEnv(t)
	e.mediaCaptures(t)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	line := map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 7, "body": "Log once."}
	for _, bad := range []string{"Reviewer", "1st", "-x", "re viewer", strings.Repeat("a", 33), "ünï"} {
		for kind, body := range map[string]map[string]any{"line": line, "media": e.mediaBody(nil, "Hm."), "doc": e.docBody(nil, 3, 3, "Hm.")} {
			if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments", withAuthor(body, bad)); rec.Code != http.StatusBadRequest ||
				!strings.Contains(rec.Body.String(), "bad author") {
				t.Errorf("%s by %q: %d %s", kind, bad, rec.Code, rec.Body)
			}
		}
	}
	if v := e.Get(t, e.WS); len(v.Comments) != 0 {
		t.Fatalf("a refused comment was kept: %+v", v.Comments)
	}

	mine := e.Comment(t, withAuthor(line, "reviewer"))
	media := e.Comment(t, withAuthor(e.mediaBody(nil, "Cut off."), "reviewer"))
	doc := e.Comment(t, withAuthor(e.docBody(nil, 3, 3, "Why?"), "security-bot"))
	users := e.Comment(t, line)
	for _, c := range []struct {
		got  ReviewComment
		want string
	}{{mine, "reviewer"}, {media, "reviewer"}, {doc, "security-bot"}, {users, ""}} {
		if c.got.Author != c.want || c.got.Status != ReviewDraft {
			t.Errorf("comment %s: author %q, status %s; want %q", c.got.ID, c.got.Author, c.got.Status, c.want)
		}
	}

	// The user edits and resolves an agent's comment; it stays the agent's.
	if got := e.Update(t, map[string]any{"workspace": e.WS, "id": mine.ID, "body": "Log once, please."}); got.Author != "reviewer" || got.Body != "Log once, please." {
		t.Errorf("the user's edit: %+v", got)
	}
	if got := e.Update(t, map[string]any{"workspace": e.WS, "id": doc.ID, "status": "resolved", "author": "security-bot"}); got.Author != "security-bot" ||
		got.Status != ReviewResolved {
		t.Errorf("the agent resolving its own: %+v", got)
	}
	// An agent touches no comment but its own.
	for _, tc := range []struct {
		route string
		body  map[string]any
		says  string
	}{
		{"update", map[string]any{"workspace": e.WS, "id": users.ID, "status": "resolved", "author": "reviewer"}, "is the user's, not reviewer's"},
		{"update", map[string]any{"workspace": e.WS, "id": doc.ID, "status": "open", "author": "reviewer"}, "is security-bot's, not reviewer's"},
		{"delete", map[string]any{"workspace": e.WS, "id": users.ID, "author": "reviewer"}, "is the user's"},
		{"delete", map[string]any{"workspace": e.WS, "id": mine.ID, "author": "security-bot"}, "is reviewer's"},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/"+tc.route, tc.body); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), tc.says) {
			t.Errorf("%s %v: %d %s", tc.route, tc.body, rec.Code, rec.Body)
		}
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/delete", map[string]any{"workspace": e.WS, "id": media.ID, "author": "reviewer"}); rec.Code != http.StatusOK {
		t.Errorf("the agent deleting its own: %d %s", rec.Code, rec.Body)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/delete", map[string]any{"workspace": e.WS, "id": mine.ID}); rec.Code != http.StatusOK {
		t.Errorf("the user deleting the agent's: %d %s", rec.Code, rec.Body)
	}
	if v := e.Get(t, e.WS); len(v.Comments) != 2 || CommentOf(t, v, users.ID).Status != ReviewDraft || CommentOf(t, v, doc.ID).Status != ReviewResolved {
		t.Errorf("after the refusals: %+v", v.Comments)
	}
}

// An agent's round carries its own comments alone: the user's drafts, open comments and edits wait
// for the user's round, which carries every author's, each agent's comment named. An agent never
// approves, and has nothing to send without comments of its own.
func TestReviewAgentRound(t *testing.T) {
	e := NewReviewEnv(t)
	users := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "The user's point."})
	e.Save(t, "demo-7", filepath.Join(e.WS, "web", "main.go"), testkit.ReviewNewGo+"// reviewed\n")

	for _, tc := range []struct {
		name string
		body map[string]any
		says string
	}{
		{"approve", map[string]any{"workspace": e.WS, "verdict": "approve", "author": "reviewer"}, "approving is the user's"},
		{"bad author", map[string]any{"workspace": e.WS, "verdict": "changes", "author": "Reviewer", "summary": "x"}, "bad author"},
		{"none of its own", map[string]any{"workspace": e.WS, "verdict": "changes", "author": "reviewer"}, "nothing to send"},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/submit", tc.body); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), tc.says) {
			t.Errorf("%s: %d %s", tc.name, rec.Code, rec.Body)
		}
	}

	agents := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "The agent's point.", "author": "reviewer"})
	others := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Another agent's.", "author": "linter"})
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "author": "reviewer", "summary": "Two things."})
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	if res.Round != 1 || res.Feedback != path {
		t.Fatalf("the agent's round: %+v", res)
	}
	md := testkit.ReadText(t, path)
	for _, s := range []string{"# Review feedback, round 1 — DEMO-7\n", "Reviewer: reviewer (agent).", "Two things.", "## Comments\n",
		"### web/main.go:7-7\n\n_By reviewer (agent)._\n", "The agent's point."} {
		if !strings.Contains(md, s) {
			t.Errorf("the agent's feedback lacks %q:\n%s", s, md)
		}
	}
	for _, s := range []string{"The user's point.", "Another agent's.", "## Reviewer edits"} {
		if strings.Contains(md, s) {
			t.Errorf("the agent's feedback has %q:\n%s", s, md)
		}
	}
	v := e.Get(t, e.WS)
	if rd := RoundOf(t, v, 1); rd.Author != "reviewer" || rd.Verdict != journal.VerdictChanges || !slices.Equal(rd.Comments, []string{agents.ID}) {
		t.Errorf("the round: %+v", rd)
	}
	if got := CommentOf(t, v, users.ID); got.Status != ReviewDraft || got.Round != 0 {
		t.Errorf("the user's draft: %+v", got)
	}
	if got := CommentOf(t, v, others.ID); got.Status != ReviewDraft {
		t.Errorf("the other agent's draft: %+v", got)
	}
	if !slices.Equal(v.Edited, []string{"web/main.go"}) {
		t.Errorf("the user's edits: %q", v.Edited)
	}

	// The user's round carries the user's draft and edits, the other agent's draft and the agent's
	// comment still open, each agent's named, and the user's own unnamed.
	res = e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	md = testkit.ReadText(t, res.Feedback)
	if res.Round != 2 {
		t.Fatalf("the user's round: %+v", res)
	}
	for _, s := range []string{"The user's point.", "_By linter (agent)._\n", "Another agent's.", "_By reviewer (agent). Still open from round 1._\n",
		"The agent's point.", "## Reviewer edits"} {
		if !strings.Contains(md, s) {
			t.Errorf("the user's feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, "Reviewer: ") {
		t.Errorf("the user's round names an agent reviewer:\n%s", md)
	}
	if v := e.Get(t, e.WS); RoundOf(t, v, 2).Author != "" || len(v.Edited) != 0 {
		t.Errorf("after the user's round: %+v", v)
	}
}

// An agent's round that has not reached the agent holds an approval of everything back as the
// user's would; the user's Submit never sends it again in place of a round of the user's own.
func TestReviewAgentRoundQueued(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.Terminals(t)
	e.Reader(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm.", "author": "reviewer"})
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "author": "reviewer"})
	if !res.Queued || res.Round != 1 || res.Conflict == nil || res.Conflict.Reason != "busy" {
		t.Fatalf("the agent's round to a busy claude: %+v", res)
	}
	res = e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve"})
	if res.OK || res.Conflict == nil || res.Conflict.Reason != "undelivered" || !slices.Equal(res.Pending, []int{1}) {
		t.Errorf("an approval behind the agent's round: %+v", res)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.WS, "verdict": "changes"}); rec.Code != http.StatusBadRequest {
		t.Errorf("the user's Submit with nothing of the user's: %d %s", rec.Code, rec.Body)
	}
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Mine."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); res.Round != 2 || !res.Queued || !slices.Equal(res.Ahead, []int{1}) {
		t.Errorf("the user's round behind the agent's: %+v", res)
	}
}

// The files still being reviewed pass over an agent's rounds, as over the rounds of PR feedback: they
// cover none of the user's review, nor end it.
func TestReviewRestPassesOverAgentRounds(t *testing.T) {
	set := &changeSet{repos: []string{"api", "web"}, files: map[string]string{"api/a.go": "api", "web/b.go": "web", "web/c.go": "web"}}
	r := &Review{Rounds: []ReviewRound{
		{N: 1, Verdict: journal.VerdictChanges, Scope: &reviewScope{Repos: []string{"api"}}},
		{N: 2, Verdict: journal.VerdictChanges, Author: "reviewer"},
		{N: 3, Verdict: journal.VerdictChanges, Author: "reviewer", Scope: &reviewScope{Files: []string{"web/c.go"}}},
	}}
	if got := r.rest(&reviewScope{Files: []string{"web/b.go"}}, set); !slices.Equal(got, []string{"web/c.go"}) {
		t.Errorf("rest = %q", got)
	}
}

// Each comment an agent wrote is named under its heading, of every kind, the heading kept as it was;
// an agent's round names the agent under the workspace.
func TestFeedbackMarkdownAuthors(t *testing.T) {
	doc := feedbackDoc{Round: 3, Title: "DEMO-7", Workspace: "/w", Author: "reviewer",
		Open: []ReviewComment{{File: "a.go", Side: github.SideNew, Start: 1, End: 2, Anchor: "x", Body: "Line.", Author: "reviewer", Round: 3}},
		Media: []ReviewComment{{Kind: commentMedia, Body: "Spot.", Author: "reviewer", Round: 2,
			Media: reviewMedia{Name: "demo-7_after.png", Path: "/q/demo-7_after.png", Annotated: "/a.png", Width: 10, Height: 10, Shape: shapePoint, X: 0.5, Y: 0.5}}},
		Plan: []ReviewComment{{Kind: commentDoc, Start: 4, End: 4, Anchor: "p", Body: "Doc.", Author: "reviewer", Round: 3,
			Doc: reviewDoc{Key: "DEMO-7", Name: "DEMO-7-plan.md", Role: jira.DocPlan, Path: "/d/DEMO-7-plan.md", Heading: "Goal"}}},
	}
	md := feedbackMarkdown(doc)
	for _, s := range []string{"Workspace: `/w`; the paths below are relative to it.\n\nReviewer: reviewer (agent). These comments are an agent's review, not the user's.\n",
		"### a.go:1-2\n\n_By reviewer (agent)._\n", "### demo-7_after.png: point at 5,5\n_By reviewer (agent). 10×10 PNG. Still open from round 2._\n",
		"### DEMO-7-plan.md:4-4\n_By reviewer (agent). Under Goal._\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("lacks %q:\n%s", s, md)
		}
	}
	doc.Author, doc.Open[0].Author = "", ""
	if md := feedbackMarkdown(doc); strings.Contains(md, "Reviewer:") || strings.Contains(md, "### a.go:1-2\n_") {
		t.Errorf("the user's round and comment:\n%s", md)
	}
}
