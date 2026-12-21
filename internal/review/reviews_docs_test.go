//go:build darwin || linux

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/tour"
)

// Comments on a ticket's docs in its review: what they keep and refuse, how they are found again as
// their docs change, the rounds and approvals that carry them, and the feedback file's sections and
// the prompts for them.

// The feedback file's words for comments on docs, as a ticket's session reads them.
const (
	planIntroWords        = "These comments are on the plan, not on code. Each names the plan and the lines of the passage it is on, the headings the passage sits under, the plan's path, the words the reviewer selected when they selected some, and the passage. Revise the plan in place where a comment asks for a change, adding each change to its Revisions section, and change and QA the work the revision changes; a comment on the brief goes into the plan, or for an item without a plan file into the hand-off, the brief staying as written. Answer each comment by the plan's name and lines in the hand-off's Review round section, or in your report of the round while there is no hand-off."
	planOutdatedWords     = "The passages these comments were left on have changed since, or their plan is gone: each quotes the passage as the reviewer read it. Check whether each comment still applies."
	reportsIntroWords     = "These comments are on the QA reports and the hand-off, not on code. Each names the document and the lines of the passage it is on, the headings the passage sits under, the document's path, the words the reviewer selected when they selected some, and the passage. Never edit a QA report: recheck what a comment doubts in this round's QA run, whose report answers each under Review comments. Correct the hand-off where a comment shows it wrong. Answer each comment by the document's name and lines in the hand-off's Review round section, or in your report of the round while there is no hand-off."
	reportsOutdatedWords  = "The passages these comments were left on have changed since, their document is gone, or a later QA run has reported since: each quotes the passage as the reviewer read it. Check whether each comment still applies; a later run's Review comments may answer it."
	codeLeftOutEarlyWords = "The reviewer is still reviewing the code: change what these comments need, and name the files you changed where you answer the comments: the hand-off's Review round section, or your report of the round while there is no hand-off."
	mediaIntroEarlyWords  = "These comments are on QA captures, not on lines of code. Each names the capture, the spot the reviewer marked in pixels from its top left, and an annotated copy, the whole capture with that spot drawn in pink: open the annotated copy with Read. Change the code each comment needs, capture that state's after evidence again under the same name on the redeployed build, and answer each comment by capture name in the hand-off's Review round section, or in your report of the round while there is no hand-off."
)

// planLines are lines a-b (1-based) of DemoPlan, joined: a passage's anchor.
func planLines(a, b int) string { return strings.Join(textLines(testkit.DemoPlan)[a-1:b], "\n") }

// A comment on a doc keeps its doc by key and name, its role and run, where its name was found, the
// headings its passage sits under and the words selected, beside its lines and their text, which a
// request without an anchor takes from the doc; its file and side are empty. A comment on lines has
// no doc in its JSON.
func TestDocCommentCreate(t *testing.T) {
	e := NewReviewEnv(t)
	planPath := e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	qaPath := e.qaReport(t, 2, testkit.ArtifactsAt)
	handoffPath := e.handoff(t)

	c := e.Comment(t, e.docBody(map[string]any{"quote": "  keep `fmt`\n out  "}, 12, 14, "  Keep fmt for the tests.  "))
	want := reviewDoc{Key: "DEMO-7", Name: testkit.DemoPlanName, Role: jira.DocPlan, Path: planPath, Heading: "Approach › Where the log goes", Quote: "keep `fmt` out"}
	if c.Kind != commentDoc || c.File != "" || c.Side != "" || c.Start != 12 || c.End != 14 || c.Anchor != planLines(12, 14) || c.Hunk != "" ||
		c.Status != ReviewDraft || c.Round != 0 || c.Body != "Keep fmt for the tests." || len(c.ID) != 8 || c.Created.IsZero() || c.Doc != want {
		t.Errorf("on the plan: %+v\nwant the doc %+v", c, want)
	}
	row := strings.Split(testkit.AsDemo(t, "PROJ-1024-qa-2.md"), "\n")[24]
	qa := e.Comment(t, e.docBody(map[string]any{"name": "DEMO-7-qa-2.md", "quote": "CSV by unit test"}, 25, 25, "Export a CSV on dev?"))
	if qa.Anchor != row || qa.Doc != (reviewDoc{Key: "DEMO-7", Name: "DEMO-7-qa-2.md", Role: jira.DocQA, Run: 2, Path: qaPath, Heading: "Criteria › R-04", Quote: "CSV by unit test"}) {
		t.Errorf("on QA 2's R-04 row: %+v", qa)
	}
	sent := e.docBody(map[string]any{"name": "DEMO-7-review.md"}, 39, 39, "Which account?")
	sent["anchor"] = "1. Open an account: a Billing Summary card shows above Find Files with four rows.\n"
	if h := e.Comment(t, sent); h.Anchor != "1. Open an account: a Billing Summary card shows above Find Files with four rows." || h.End != 39 ||
		h.Doc != (reviewDoc{Key: "DEMO-7", Name: "DEMO-7-review.md", Role: jira.DocHandoff, Path: handoffPath, Heading: "How to see it on dev"}) {
		t.Errorf("on the hand-off: %+v", h)
	}

	brief := filepath.Join(e.docsDir, "nt-fix-login-brief.md")
	testkit.WriteFile(t, brief, testkit.ReadText(t, filepath.Join("testdata", "local", "nt-fix-login-brief.md")))
	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "title": "Fix the login redirect", "status": "awaiting-review"}`+"\n")
	item := filepath.Join(e.Spaces, "nt-fix-login")
	if err := os.MkdirAll(item, 0o755); err != nil {
		t.Fatal(err)
	}
	b := e.Comment(t, map[string]any{"workspace": item, "kind": commentDoc, "doc": map[string]any{"key": "nt-fix-login", "name": "nt-fix-login-brief.md"},
		"start": 7, "end": 7, "body": "And from a deep link?"})
	if b.Anchor != "- R-01: A sign-in returns to the page it started from" ||
		b.Doc != (reviewDoc{Key: "nt-fix-login", Name: "nt-fix-login-brief.md", Role: jira.DocBrief, Path: brief, Heading: "Acceptance criteria"}) {
		t.Errorf("on an nt- item's brief: %+v", b)
	}

	if got := CommentOf(t, e.Get(t, e.WS), c.ID); got != c {
		t.Errorf("the review lists %+v", got)
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments", map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"doc"`) {
		t.Errorf("a comment on lines: %d %s", rec.Code, rec.Body)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/reviews?workspace="+e.WS, nil); !strings.Contains(rec.Body.String(),
		`"anchor":"`+strings.ReplaceAll(strings.ReplaceAll(row, `"`, `\"`), "\n", `\n`)+`","doc":{"key":"DEMO-7","name":"DEMO-7-qa-2.md","role":"qa","run":2,`) {
		t.Errorf("the JSON of a comment on a QA report: %s", rec.Body)
	}
}

// A comment's doc is the one its name finds, the space's first: one in docs_dir alone is found there.
// A passage the doc has elsewhere now than where the page showed it is taken where it is, its text
// there; one sent near the end of a doc shortened since is found where it went, its lines no longer
// checked against the doc's.
func TestDocCommentFindsItsDoc(t *testing.T) {
	e := NewReviewEnv(t)
	old := e.oldDoc(t, "DEMO-7-old-plan.md", testkit.DemoPlan)
	if c := e.Comment(t, e.docBody(map[string]any{"name": "DEMO-7-old-plan.md"}, 19, 19, "Why?")); c.Doc.Path != old || c.Anchor != "2. Replace the Println." {
		t.Errorf("a plan in docs_dir alone: %+v", c)
	}
	e.oldDoc(t, testkit.DemoPlanName, testkit.DemoPlan)
	space := e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	if c := e.Comment(t, e.docBody(nil, 19, 19, "Why?")); c.Doc.Path != space {
		t.Errorf("a plan in both folders: %+v", c)
	}

	e.Plan(t, testkit.DemoPlanName, "# DEMO-7 — Log in with slog\n\nTwo lines\nadded.\n"+strings.TrimPrefix(testkit.DemoPlan, "# DEMO-7 — Log in with slog\n"))
	moved := e.docBody(map[string]any{"heading": "Somewhere else"}, 12, 14, "Moved since?")
	moved["anchor"] = planLines(12, 14)
	if c := e.Comment(t, moved); c.Start != 15 || c.End != 17 || c.Anchor != planLines(12, 14) || c.Status != ReviewDraft ||
		c.Doc.Heading != "Approach › Where the log goes" || c.Doc.Gone != "" {
		t.Errorf("a passage moved since the page showed it: %+v", c)
	}

	e.Plan(t, testkit.DemoPlanName, "## Known gaps\n\n- None.\n")
	late := e.docBody(nil, 31, 31, "Really none?")
	late["anchor"] = "- None."
	if c := e.Comment(t, late); c.Start != 3 || c.End != 3 || c.Status != ReviewDraft || c.Doc.Heading != "Known gaps" {
		t.Errorf("a passage near the end of a doc shortened: %+v", c)
	}
}

// A passage the doc no longer has, the agent having rewritten it while the reviewer wrote, is kept,
// outdated, on the lines and text the page sent, under the headings it sent: a comment never sent,
// it makes a round on its own, takes the round's number and is listed among the outdated comments on
// the plan; the next round lists it as still open from that round, and it alone makes none.
func TestDocCommentSavedOutdated(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	gone := e.docBody(map[string]any{"heading": "  Approach ›\tWhere the log goes ", "quote": "fmt.Println"}, 12, 13, "Keep this?")
	gone["anchor"] = "Log the start in `main.go` with `fmt.Println`,\nas it does now."
	c := e.Comment(t, gone)
	if c.Status != ReviewOutdated || c.Round != 0 || c.Start != 12 || c.End != 13 || c.Anchor != "Log the start in `main.go` with `fmt.Println`,\nas it does now." ||
		c.Doc.Gone != passageChanged || c.Doc.Heading != "Approach › Where the log goes" || c.Doc.Quote != "fmt.Println" {
		t.Fatalf("a passage the plan no longer has: %+v", c)
	}
	if s := e.Rv.Summary(e.WS); s == nil || s.Outdated != 1 || s.Drafts != 0 {
		t.Errorf("the card's summary: %+v", s)
	}

	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	md := testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-1.md"))
	wantPart := "## Outdated comments on the plan\n\n" + planOutdatedWords + "\n\n### DEMO-7-login-plan.md:12-13\n" +
		"_Under Approach › Where the log goes. The plan changed after this comment._\n- Plan: `" + filepath.Join(e.Docs, testkit.DemoPlanName) + "`\n" +
		"- Selected: `fmt.Println`\n\n```markdown\nLog the start in `main.go` with `fmt.Println`,\nas it does now.\n```\n\nKeep this?\n"
	if !res.OK || res.Round != 1 || !strings.HasSuffix(md, wantPart) || strings.Contains(md, "## Comments on the plan") {
		t.Errorf("round 1 = %+v, its file:\n%s\nwant it to end:\n%s", res, md, wantPart)
	}
	v := e.Get(t, e.WS)
	if got := CommentOf(t, v, c.ID); got.Status != ReviewOutdated || got.Round != 1 {
		t.Errorf("after round 1: %+v", got)
	}
	if r := RoundOf(t, v, 1); !slices.Equal(r.Comments, []string{c.ID}) {
		t.Errorf("round 1 sent %q", r.Comments)
	}

	clock.Add(31 * time.Second)
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.WS, "verdict": "changes"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a round of an outdated comment sent before: %d %s", rec.Code, rec.Body)
	}
	e.lineComment(t, "Log once.")
	res = e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	md = testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-2.md"))
	if !res.OK || res.Round != 2 || !strings.Contains(md, "_Under Approach › Where the log goes. Still open from round 1. The plan changed after this comment._\n") {
		t.Errorf("round 2 = %+v, its file:\n%s", res, md)
	}
	if r := RoundOf(t, e.Get(t, e.WS), 2); slices.Contains(r.Comments, c.ID) {
		t.Errorf("round 2 sent the outdated comment again as new: %q", r.Comments)
	}
}

// A comment on a doc is refused, nothing kept, unless its workspace is its ticket's, its doc is one
// of the ticket's plans, its brief, QA reports or hand-off as a regular file of at most 2 MiB, its
// lines are lines of the doc, and its body, the words selected and the headings are text that fits.
func TestDocCommentRefused(t *testing.T) {
	e := NewReviewEnv(t)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	e.Plan(t, "DEMO-7-feedback-1.md", "# Review feedback, round 1 — DEMO-7\n")
	e.Plan(t, "DEMO-7-approval-2.md", "# DEMO-7 approval, round 2\n")
	e.Plan(t, "DEMO-7-big-plan.md", strings.Repeat("x", jira.MaxPlanDoc+1))
	elsewhere := filepath.Join(e.Root, "elsewhere.md")
	testkit.WriteFile(t, elsewhere, testkit.DemoPlan)
	testkit.Symlink(t, elsewhere, filepath.Join(e.Docs, "DEMO-7-link-plan.md"))
	with := func(body map[string]any, k string, v any) map[string]any {
		body[k] = v
		if v == nil {
			delete(body, k)
		}
		return body
	}
	const textWords = "the %s must be text of at most 1024 bytes"
	for _, tc := range []struct {
		name string
		body map[string]any
		code int
		says string
	}{
		{"a workspace of no ticket", with(e.docBody(nil, 5, 5, "x"), "workspace", e.Proj), http.StatusBadRequest,
			"comments on documents go in a ticket's workspace: " + e.Proj + " is none"},
		{"no doc", with(e.docBody(nil, 5, 5, "x"), "doc", nil), http.StatusBadRequest, "a comment on a document names it: doc {key, name}"},
		{"a bad key", e.docBody(map[string]any{"key": "x_y"}, 5, 5, "x"), http.StatusBadRequest, `bad ticket key "x_y"`},
		{"another ticket's key", e.docBody(map[string]any{"key": "DEMO-8", "name": "DEMO-8-plan.md"}, 5, 5, "x"), http.StatusBadRequest,
			"DEMO-8's documents cannot be commented on in DEMO-7's review"},
		{"a feedback file", e.docBody(map[string]any{"name": "DEMO-7-feedback-1.md"}, 1, 1, "x"), http.StatusBadRequest,
			"DEMO-7-feedback-1.md is none of DEMO-7's research, plans, QA reports or hand-off"},
		{"an approval file", e.docBody(map[string]any{"name": "DEMO-7-approval-2.md"}, 1, 1, "x"), http.StatusBadRequest,
			"DEMO-7-approval-2.md is none of DEMO-7's research, plans, QA reports or hand-off"},
		{"a name with a slash", e.docBody(map[string]any{"name": "DEMO-7-a/b.md"}, 1, 1, "x"), http.StatusBadRequest,
			"DEMO-7-a/b.md is none of DEMO-7's research, plans, QA reports or hand-off"},
		{"another key's name", e.docBody(map[string]any{"name": "DEMO-8-plan.md"}, 1, 1, "x"), http.StatusBadRequest,
			"DEMO-8-plan.md is none of DEMO-7's research, plans, QA reports or hand-off"},
		{"a name too long", e.docBody(map[string]any{"name": "DEMO-7-" + strings.Repeat("x", 250) + ".md"}, 1, 1, "x"), http.StatusBadRequest, "DEMO-7-xxx"},
		{"a name that is no doc", e.docBody(map[string]any{"name": "DEMO-7-nothing-plan.md"}, 1, 1, "x"), http.StatusNotFound,
			"DEMO-7 has no document DEMO-7-nothing-plan.md"},
		{"a link", e.docBody(map[string]any{"name": "DEMO-7-link-plan.md"}, 1, 1, "x"), http.StatusNotFound, "DEMO-7 has no document DEMO-7-link-plan.md"},
		{"a doc over 2 MiB", e.docBody(map[string]any{"name": "DEMO-7-big-plan.md"}, 1, 1, "x"), http.StatusBadRequest,
			"DEMO-7-big-plan.md is larger than 2 MiB, more than Workbench reads to comment on"},
		{"no start", with(e.docBody(nil, 5, 5, "x"), "start", nil), http.StatusBadRequest, "start and end are required"},
		{"line 0", e.docBody(nil, 0, 1, "x"), http.StatusBadRequest, "bad lines 0-1: want 1 <= start <= end"},
		{"lines past its end without an anchor", e.docBody(nil, 31, 32, "x"), http.StatusBadRequest, "bad lines 31-32: DEMO-7-login-plan.md has 31"},
		{"an empty body", e.docBody(nil, 5, 5, " \n "), http.StatusBadRequest, "the comment is empty"},
		{"a quote of 1025 bytes", e.docBody(map[string]any{"quote": strings.Repeat("q", 1025)}, 5, 5, "x"), http.StatusBadRequest, fmt.Sprintf(textWords, "selected words")},
		{"a quote with a control character", e.docBody(map[string]any{"quote": "a\x07b"}, 5, 5, "x"), http.StatusBadRequest, fmt.Sprintf(textWords, "selected words")},
		{"a heading of 1025 bytes", e.docBody(map[string]any{"heading": strings.Repeat("h", 1025)}, 5, 5, "x"), http.StatusBadRequest, fmt.Sprintf(textWords, "headings")},
		{"a heading with a control character", e.docBody(map[string]any{"heading": "A\x00B"}, 5, 5, "x"), http.StatusBadRequest, fmt.Sprintf(textWords, "headings")},
		{"a line too long to keep", with(e.docBody(nil, 5, 5, "x"), "anchor", strings.Repeat("y", reviewMaxAnchor+1)), http.StatusBadRequest,
			"line 5 is longer than 65536 bytes"},
	} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments", tc.body)
		if rec.Code != tc.code || !strings.HasPrefix(strings.TrimSpace(rec.Body.String()), tc.says) {
			t.Errorf("%s: %d %q, want %d %q", tc.name, rec.Code, rec.Body, tc.code, tc.says)
		}
	}
	if v := e.Get(t, e.WS); len(v.Comments) != 0 {
		t.Errorf("a refused comment was kept: %+v", v.Comments)
	}
	if c := e.Comment(t, e.docBody(map[string]any{"quote": strings.Repeat("q", 1024), "heading": strings.Repeat("h", 1024)}, 31, 31, "x")); len(c.Doc.Quote) != 1024 {
		t.Errorf("a quote of 1024 bytes: %+v", c)
	}
}

// docLocate finds a passage again on the cases web/doccommentsutil.js is held to as well: an item
// renumbered, a task ticked, a paragraph re-wrapped, a passage pushed past reach, repeated lines under
// their own headings, a passage reworded, and more.
func TestDocLocate(t *testing.T) {
	var cases []struct {
		Label   string   `json:"label"`
		Lines   []string `json:"lines"`
		Start   int      `json:"start"`
		Anchor  string   `json:"anchor"`
		Heading string   `json:"heading"`
		Want    []int    `json:"want"`
	}
	if err := json.Unmarshal([]byte(testkit.ReadText(t, filepath.Join("testdata", "reviews", "doc-anchors.json"))), &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 30 {
		t.Fatalf("%d cases", len(cases))
	}
	for _, tc := range cases {
		at, end, text, ok := docLocate(tc.Lines, tc.Start, tc.Anchor, tc.Heading)
		var got []int
		if ok {
			got = []int{at, end}
		}
		if !slices.Equal(got, tc.Want) || (tc.Want == nil) == ok {
			t.Errorf("%s: %v, want %v", tc.Label, got, tc.Want)
			continue
		}
		if ok && text != strings.Join(tc.Lines[at-1:end], "\n") {
			t.Errorf("%s: the text there %q", tc.Label, text)
		}
	}
	for l, want := range map[string]string{"  - [x] Write it": "Write it", "> > 12. Step  two": "Step two", "* item": "item", "+ [ ] task": "task", "1) one": "one",
		"plain   words ": "plain words", "-not a marker": "-not a marker", "-": "-", "- ": "", "1234567890. big": "1234567890. big", "\u00a0- one": "one"} {
		if got := normLine(l); got != want {
			t.Errorf("normLine(%q) = %q, want %q", l, got, want)
		}
	}
}

// docHeading names the headings a line sits under, a criterion's or finding's row by its ID.
func TestDocHeading(t *testing.T) {
	qa := textLines(testkit.ReadText(t, filepath.Join("testdata", "artifacts", "PROJ-1024-qa-2.md")))
	handoff := textLines(testkit.ReadText(t, filepath.Join("testdata", "artifacts", "PROJ-1024-review.md")))
	fence := "```"
	plan := []string{"# DEMO-1 — Export the widget report", "", "## Goal", "", "Export it.", "", "## Loose list", "", "- First item, loose.", "",
		"- Second item, with a code block:", "", "  " + fence + "go", "  func export() error {", "  ## not a heading", "  }", "  " + fence, "",
		"## Table", "", "| Step | Owner |", "|---|---|", "| route | api |", "", "Setext title", "------------", "", "After it."}
	for _, tc := range []struct {
		doc   string
		lines []string
		line  int
		want  string
	}{
		{"QA 2", qa, 4, ""}, {"QA 2", qa, 13, "Build and deploy"}, {"QA 2", qa, 22, "Criteria › R-01"}, {"QA 2", qa, 25, "Criteria › R-04"},
		{"QA 2", qa, 31, "Testing notes"}, {"QA 2", qa, 37, "Findings"}, {"QA 2", qa, 18, "Criteria"}, {"QA 2", qa, 21, "Criteria"},
		{"the hand-off", handoff, 8, "Changes (web)"}, {"the hand-off", handoff, 15, "Acceptance criteria › R-01"},
		{"the hand-off", handoff, 39, "How to see it on dev"}, {"the hand-off", handoff, 53, "Review round 1"},
		{"the plan, in a fence in a list item", plan, 15, "Loose list"}, {"the plan, past a fence", plan, 18, "Loose list"},
		{"the plan, a table without an ID column", plan, 23, "Table"}, {"the plan, a setext heading", plan, 28, "Table"},
		{"the plan, a heading's own line", plan, 19, "Table"}, {"the plan, its title", plan, 1, ""},
		{"past the end", plan, 40, ""}, {"before the start", plan, 0, ""},
	} {
		if got := docHeading(tc.lines, tc.line); got != tc.want {
			t.Errorf("%s, line %d: %q, want %q", tc.doc, tc.line, got, tc.want)
		}
	}
	nested := []string{"# T", "## A", "### A1", "#### deep", "## B", "### B1", "#### B1a", "### B2", "#### ", "##"}
	if got := headingsAt(nested); !slices.Equal(got, []string{"", "A", "A › A1", "A › A1 › deep", "B", "B › B1", "B › B1 › B1a", "B › B2", "B › B2", ""}) {
		t.Errorf("nested levels: %q", got)
	}
	findings := []string{"## Findings", "", "| **ID** | Severity | Finding |", "|:--|---|---|", "| **F-2** | low | One. |", "| `F-3` | nit | Two. |",
		"| 9-x | nit | No ID. |", "", "| a | b |"}
	if got := headingsAt(findings); !slices.Equal(got, []string{"Findings", "Findings", "Findings", "Findings", "Findings › F-2", "Findings › F-3", "Findings",
		"Findings", "Findings"}) {
		t.Errorf("a findings table: %q", got)
	}
	if got := docHeading([]string{"## " + strings.Repeat("é", 600)}, 1); len(got) != 1024 || got != strings.Repeat("é", 512) {
		t.Errorf("a heading cut at 1 KiB: %d bytes", len(got))
	}
	if got := docHeading([]string{"## Notes ##", "", "## Spaced \t  out  ", "x"}, 4); got != "Spaced out" {
		t.Errorf("a heading's closing marks and white space: %q", got)
	}
}

// Two versions of a comment on a doc are in the same place only on the same lines and text, their
// doc found at the same path, under the same headings, outdated for the same reason, with the same
// status: reanchor leaves alone a comment a request changed meanwhile.
func TestSamePlaceDoc(t *testing.T) {
	base := ReviewComment{Kind: commentDoc, Start: 3, End: 4, Anchor: "a\nb", Status: ReviewDraft,
		Doc: reviewDoc{Key: "DEMO-7", Name: testkit.DemoPlanName, Role: jira.DocPlan, Path: "/a/" + testkit.DemoPlanName, Heading: "Steps"}}
	if !samePlace(base, base) {
		t.Error("a comment is not in its own place")
	}
	same := base
	same.Doc.Quote, same.Body = "other words", "another body"
	if !samePlace(base, same) {
		t.Error("the words selected and the body are no place")
	}
	for name, change := range map[string]func(*ReviewComment){
		"path": func(c *ReviewComment) { c.Doc.Path = "/b/" + testkit.DemoPlanName }, "heading": func(c *ReviewComment) { c.Doc.Heading = "Notes" },
		"reason": func(c *ReviewComment) { c.Doc.Gone = passageChanged }, "lines": func(c *ReviewComment) { c.Start, c.End = 4, 5 },
		"text": func(c *ReviewComment) { c.Anchor = "a\nc" }, "status": func(c *ReviewComment) { c.Status = ReviewOutdated },
	} {
		c := base
		change(&c)
		if samePlace(base, c) || samePlace(c, base) {
			t.Errorf("a comment whose %s changed is in the same place", name)
		}
	}
}

// A comment on a doc follows its passage: lines added above, even past reach while it is the only
// copy, its lines indented, its item renumbered, under another heading; reworded, it is outdated, its
// lines and text those the reviewer read, until the text is back, a draft a draft again and one sent
// submitted.
func TestDocCommentMovesWithItsPassage(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	para := e.Comment(t, e.docBody(nil, 12, 14, "Which logger?"))
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "scope": map[string]any{"plan": true}}); !res.OK || res.Round != 1 {
		t.Fatalf("round 1 = %+v", res)
	}
	step := e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	check := func(of string, c ReviewComment, start, end int, anchor, status, gone, heading string) {
		t.Helper()
		got := CommentOf(t, e.Get(t, e.WS), c.ID)
		if got.Start != start || got.End != end || got.Anchor != anchor || got.Status != status || got.Doc.Gone != gone || got.Doc.Heading != heading {
			t.Errorf("%s: %d-%d %q %s %q under %q, want %d-%d %q %s %q under %q", of, got.Start, got.End, got.Anchor, got.Status, got.Doc.Gone, got.Doc.Heading,
				start, end, anchor, status, gone, heading)
		}
	}
	title, rest := "# DEMO-7 — Log in with slog\n", strings.TrimPrefix(testkit.DemoPlan, "# DEMO-7 — Log in with slog\n")
	e.Plan(t, testkit.DemoPlanName, title+"\nAdded.\nAnd added.\n"+rest)
	check("lines added above", para, 15, 17, planLines(12, 14), ReviewSubmitted, "", "Approach › Where the log goes")
	check("lines added above", step, 22, 22, "2. Replace the Println.", ReviewDraft, "", "Steps")
	e.Plan(t, testkit.DemoPlanName, title+strings.Repeat("\nA line of context.", 60)+"\n"+rest)
	check("60 lines added above", para, 73, 75, planLines(12, 14), ReviewSubmitted, "", "Approach › Where the log goes")
	e.Plan(t, testkit.DemoPlanName, strings.Replace(testkit.DemoPlan, "\n2. Replace the Println.", "\n   2. Replace the Println.", 1))
	check("its item indented", step, 19, 19, "   2. Replace the Println.", ReviewDraft, "", "Steps")
	e.Plan(t, testkit.DemoPlanName, strings.Replace(testkit.DemoPlan, "1. Add the slog import.\n2. Replace the Println.\n3. Run", "1. Add the slog import.\n2. Read the config.\n3. Replace the Println.\n4. Run", 1))
	check("its item renumbered", step, 20, 20, "3. Replace the Println.", ReviewDraft, "", "Steps")

	reworded := strings.Replace(strings.Replace(testkit.DemoPlan, "2. Replace the Println.", "2. Drop the Println.", 1), "keep `fmt` out of the", "keep `fmt` in the", 1)
	e.Plan(t, testkit.DemoPlanName, reworded)
	check("its paragraph reworded", para, 12, 14, planLines(12, 14), ReviewOutdated, passageChanged, "Approach › Where the log goes")
	check("its item reworded", step, 20, 20, "3. Replace the Println.", ReviewOutdated, passageChanged, "Steps")
	if s := e.Rv.Summary(e.WS); s == nil || s.Outdated != 2 || s.Open != 0 {
		t.Errorf("the card's summary: %+v", s)
	}
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	check("its paragraph back", para, 12, 14, planLines(12, 14), ReviewSubmitted, "", "Approach › Where the log goes")
	check("its item back", step, 19, 19, "2. Replace the Println.", ReviewDraft, "", "Steps")

	under := strings.Replace(testkit.DemoPlan, "\n"+planLines(12, 14)+"\n", "\n", 1) + "\n" + planLines(12, 14) + "\n"
	e.Plan(t, testkit.DemoPlanName, under)
	check("its paragraph moved under another heading", para, 30, 32, planLines(12, 14), ReviewSubmitted, "", "Known gaps")
}

// A comment on a doc follows the doc its name finds: one deleted is outdated (missing) until a doc of
// that name is back; one moved from docs_dir to the space is that copy from then on, its path
// following; a copy in the space without its passage outdates it (changed).
func TestDocCommentFollowsItsName(t *testing.T) {
	e := NewReviewEnv(t)
	old := e.oldDoc(t, testkit.DemoPlanName, testkit.DemoPlan)
	c := e.Comment(t, e.docBody(nil, 19, 19, "Why?"))
	check := func(of, status, gone, path string) {
		t.Helper()
		if got := CommentOf(t, e.Get(t, e.WS), c.ID); got.Status != status || got.Doc.Gone != gone || got.Doc.Path != path {
			t.Errorf("%s: %s %q at %s, want %s %q at %s", of, got.Status, got.Doc.Gone, got.Doc.Path, status, gone, path)
		}
	}
	check("in docs_dir", ReviewDraft, "", old)
	if err := os.Remove(old); err != nil {
		t.Fatal(err)
	}
	check("deleted", ReviewOutdated, docMissing, old)
	testkit.WriteFile(t, old, testkit.DemoPlan)
	check("back", ReviewDraft, "", old)
	space := e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	check("moved into the space", ReviewDraft, "", space)
	if err := os.Remove(old); err != nil {
		t.Fatal(err)
	}
	check("its copy in docs_dir gone", ReviewDraft, "", space)
	e.Plan(t, testkit.DemoPlanName, "# DEMO-7 — another plan\n")
	check("a copy in the space without its passage", ReviewOutdated, passageChanged, space)
	if err := os.Remove(space); err != nil {
		t.Fatal(err)
	}
	testkit.Symlink(t, old, space)
	testkit.WriteFile(t, old, testkit.DemoPlan)
	check("a link in the space, the plan in docs_dir", ReviewDraft, "", old)
}

// A comment sent on a QA report goes outdated, superseded, once a later run's report is written after
// its round reached the agent, and is open again once that report is gone; a report written before
// the delivery never saw the comment and supersedes nothing, nor does a later run supersede a draft.
// The next round lists it among the outdated comments, saying so.
func TestDocCommentSuperseded(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.qaReport(t, 2, testkit.ArtifactsAt)
	c := e.Comment(t, e.docBody(map[string]any{"name": "DEMO-7-qa-2.md"}, 25, 25, "A unit test?"))
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.OK || res.Delivered != tickettool.SubmitTyped {
		t.Fatalf("round 1 = %+v", res)
	}
	delivered := RoundOf(t, e.Get(t, e.WS), 1).DeliveredAt
	status := func(id string) ReviewComment { t.Helper(); return CommentOf(t, e.Get(t, e.WS), id) }
	qa3 := e.qaReport(t, 3, delivered.Add(-time.Minute))
	if got := status(c.ID); got.Status != ReviewSubmitted || got.Doc.Gone != "" {
		t.Errorf("QA 3 written before the delivery: %+v", got)
	}
	e.qaReport(t, 3, delivered.Add(10*time.Second))
	if got := status(c.ID); got.Status != ReviewOutdated || got.Doc.Gone != reportSuperseded || got.Start != 25 || got.Doc.Path != filepath.Join(e.Docs, "DEMO-7-qa-2.md") {
		t.Errorf("QA 3 written after the delivery: %+v", got)
	}
	draft := e.Comment(t, e.docBody(map[string]any{"name": "DEMO-7-qa-2.md"}, 33, 33, "No invoice at all?"))
	if got := status(draft.ID); got.Status != ReviewDraft {
		t.Errorf("a draft on QA 2 with QA 3 there: %+v", got)
	}

	clock.Add(31 * time.Second)
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.OK || res.Round != 2 {
		t.Fatalf("round 2 = %+v", res)
	}
	md := testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-2.md"))
	for _, s := range []string{"## Comments on the QA reports and the hand-off\n\n" + reportsIntroWords + "\n\n### DEMO-7-qa-2.md:33-33\n_Under Testing notes. QA 3 is the latest run._\n",
		"## Outdated comments on the QA reports and the hand-off\n\n" + reportsOutdatedWords + "\n\n### DEMO-7-qa-2.md:25-25\n" +
			"_Under Criteria › R-04. Still open from round 1. QA 3 ran after this comment was sent._\n- QA report: `" + filepath.Join(e.Docs, "DEMO-7-qa-2.md") + "`\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("round 2's file lacks %q:\n%s", s, md)
		}
	}
	if got := status(draft.ID); got.Status != ReviewSubmitted || got.Doc.Gone != "" {
		t.Errorf("sent with round 2, QA 3 written before it reached the agent: %+v", got)
	}
	if err := os.Remove(qa3); err != nil {
		t.Fatal(err)
	}
	if got := status(c.ID); got.Status != ReviewSubmitted || got.Doc.Gone != "" || got.Round != 1 {
		t.Errorf("QA 3 gone: %+v", got)
	}
}

// A comment on a doc changes its body and status as any comment does, never its passage or a spot.
func TestDocCommentUpdate(t *testing.T) {
	e := NewReviewEnv(t)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	c := e.Comment(t, e.docBody(nil, 19, 19, "Why?"))
	if got := e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "body": "Why not slog?"}); got.Body != "Why not slog?" || got.Doc != c.Doc || got.Start != 19 {
		t.Errorf("a body edit: %+v", got)
	}
	for _, tc := range []struct {
		name string
		body map[string]any
		says string
	}{
		{"lines", map[string]any{"start": 18, "end": 18}, "a comment on a document keeps its passage: comment on the passage anew"},
		{"an anchor", map[string]any{"anchor": "1. Add the slog import."}, "a comment on a document keeps its passage: comment on the passage anew"},
		{"a spot", map[string]any{"media": map[string]any{"shape": shapePoint, "x": 0.5, "y": 0.5}}, "a comment on a document has no spot"},
	} {
		tc.body["workspace"], tc.body["id"] = e.WS, c.ID
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/update", tc.body)
		if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != tc.says {
			t.Errorf("%s: %d %q, want %q", tc.name, rec.Code, rec.Body, tc.says)
		}
	}
	if got := e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "status": "resolved"}); got.Status != ReviewResolved {
		t.Errorf("resolved: %+v", got)
	}
	if got := e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "status": "open"}); got.Status != ReviewDraft || got.Doc != c.Doc {
		t.Errorf("reopened: %+v", got)
	}
}

// The feedback file's sections for comments on docs, each comment by its doc's name and lines with its
// headings, path, the words selected and its passage; the outdated ones apart, saying why.
func TestFeedbackMarkdownDocs(t *testing.T) {
	const ws, dir = "/Users/me/code/spaces/PROJ-1024", "/Users/me/code/spaces/PROJ-1024/ticket-docs/"
	plan := reviewDoc{Key: "PROJ-1024", Name: "PROJ-1024-drawer-plan.md", Role: jira.DocPlan, Path: dir + "PROJ-1024-drawer-plan.md"}
	on := func(d reviewDoc, heading, quote, gone string) reviewDoc {
		d.Heading, d.Quote, d.Gone = heading, quote, gone
		return d
	}
	qa := func(run int) reviewDoc {
		return reviewDoc{Key: "PROJ-1024", Name: fmt.Sprintf("PROJ-1024-qa-%d.md", run), Role: jira.DocQA, Run: run, Path: fmt.Sprintf("%sPROJ-1024-qa-%d.md", dir, run)}
	}
	doc := feedbackDoc{Round: 3, Title: "PROJ-1024", Workspace: ws, Summary: "Close. The card's place first.", LatestQA: 3,
		Plan: []ReviewComment{{Kind: commentDoc, Start: 31, End: 33, Round: 3, Body: "Put it under the Reports card: the account's name should stay first.",
			Anchor: "Render `BillingSummarySection` in `ReportsPage.tsx` above the Reports\ncard, as `ReportsSettingsSection` sits above Find Files\n(`ReportsPage.tsx:212`).",
			Doc:    on(plan, "Approach › Where the card goes", "above the Reports card", "")}},
		Open: []ReviewComment{{File: "web/src/reports/BillingSummarySection.tsx", Side: github.SideNew, Start: 40, End: 40, Round: 3,
			Anchor: `<Row label="Currency" value="US dollar (USD)" />`, Body: "Read the currency from the account."}},
		Media: []ReviewComment{{Kind: commentMedia, Round: 3, Body: `Use sentence case, "Billing summary".`, Media: reviewMedia{Name: "proj-1024_after_reports_overview.png",
			Path: dir + "qa/proj-1024_after_reports_overview.png", Type: "image/png", Width: 664, Height: 1504, Shape: shapeBox, X: 0.02711, Y: 0.55785, W: 0.94277,
			H: 0.04654, Annotated: dir + "attachments/2026-10-21/5d0e9a51c2f3a7b4e8d1c6f09a2b3c4d.png"}}},
		Reports: []ReviewComment{
			{Kind: commentDoc, Start: 25, End: 25, Round: 3, Body: "A unit test isn't evidence of the screen. Can QA export a CSV on dev?",
				Anchor: `| R-04 | Tax never "None" before the first invoice; same on CSV export screen | PASS (CSV by unit test) | "Waiting for the first invoice" before an invoice, "None" after one with no rate. | proj-1024_before_account_no_invoice.png, proj-1024_after_account_no_invoice.png, proj-1024_after_account_with_invoice.png |`,
				Doc:    on(qa(2), "Criteria › R-04", "CSV by unit test", "")},
			{Kind: commentDoc, Start: 39, End: 39, Round: 2, Body: "Which account? One without a period shows a dash.",
				Anchor: "1. Open an account: a Billing Summary card shows above Find Files with four rows.",
				Doc:    reviewDoc{Key: "PROJ-1024", Name: "PROJ-1024-review.md", Role: jira.DocHandoff, Path: dir + "PROJ-1024-review.md", Heading: "How to see it on dev"}},
		},
		PlanOutdated: []ReviewComment{
			{Kind: commentDoc, Start: 12, End: 12, Round: 2, Body: "Fixed for now, but say where it will come from.", Anchor: "- R-03: Currency shows a fixed value.",
				Doc: on(plan, "Requirements", "", passageChanged)},
			{Kind: commentDoc, Start: 5, End: 5, Round: 1, Body: "Not in this ticket.", Anchor: "Export the drawer's facts as CSV too.",
				Doc: reviewDoc{Key: "PROJ-1024", Name: "PROJ-1024-export-plan.md", Role: jira.DocPlan, Path: "/Users/me/notes/docs/PROJ-1024-export-plan.md", Gone: docMissing}},
		},
		ReportsOutdated: []ReviewComment{{Kind: commentDoc, Start: 23, End: 23, Round: 1, Body: "Simulated how?",
			Anchor: `| R-02 | Period reads from the account | PASS (simulated statuses) | "5 weeks" for the sample account. | proj-1024_after_reports_overview_loading.png |`,
			Doc:    on(qa(1), "Criteria › R-02", "", reportSuperseded)}},
	}
	if got, want := feedbackMarkdown(doc), testkit.ReadText(t, filepath.Join("testdata", "reviews", "feedback-docs.md")); got != want {
		t.Errorf("feedback:\n%s\nwant:\n%s", got, want)
	}
	early := feedbackMarkdown(feedbackDoc{Round: 1, Title: "DEMO-7", Workspace: "/w", Covers: "the plan", CodeLeftOut: true, Early: true, Summary: "S."})
	if early != "# Review feedback, round 1 — DEMO-7\n\nWorkspace: `/w`; the paths below are relative to it.\n\nThis round covers: the plan.\n\n"+codeLeftOutEarlyWords+"\n\nS.\n" {
		t.Errorf("a round before the hand-off leaving the code out:\n%s", early)
	}
	fences := feedbackDocComment(ReviewComment{Kind: commentDoc, Start: 1, End: 3, Anchor: "```sh\nmake\n```", Body: "## Why\nSo.",
		Doc: reviewDoc{Name: "DEMO-7-x-plan.md", Role: jira.DocPlan, Path: "/p/a`b.md", Quote: "make"}}, 1, 0)
	if want := []string{"### DEMO-7-x-plan.md:1-3\n- Plan: `` /p/a`b.md ``\n- Selected: `make`", "````markdown\n```sh\nmake\n```\n````", "### Why\nSo."}; !slices.Equal(fences, want) {
		t.Errorf("a passage of fenced code: %q", fences)
	}
}

// The feedback file's words for comments on docs are those a ticket's session reads.
func TestDocWords(t *testing.T) {
	for got, want := range map[string]string{planIntro: planIntroWords, planOutdatedIntro: planOutdatedWords, reportsIntro: reportsIntroWords,
		reportsOutdatedIntro: reportsOutdatedWords, codeLeftOutEarlyLine: codeLeftOutEarlyWords, mediaOnlyLine: mediaOnlyWords, mediaIntroEarly: mediaIntroEarlyWords} {
		if got != want {
			t.Errorf("%q\nwant %q", got, want)
		}
	}
	if !reflect.DeepEqual(docLabels, map[string]string{jira.DocPlan: "Plan", jira.DocBrief: "Brief", jira.DocQA: "QA report", jira.DocHandoff: "Hand-off", jira.DocResearch: "Research"}) ||
		!reflect.DeepEqual(docWords, map[string]string{jira.DocPlan: "The plan", jira.DocBrief: "The brief", jira.DocQA: "The QA report", jira.DocHandoff: "The hand-off", jira.DocResearch: "The research"}) {
		t.Errorf("docLabels %q, docWords %q", docLabels, docWords)
	}
}

// A round of everything sends the comments of every kind, each in its section in the feedback file's
// order, and its prompt names what it carries.
func TestSubmitEverythingSendsDocs(t *testing.T) {
	e := NewReviewEnv(t)
	e.mediaCaptures(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	e.qaReport(t, 2, testkit.ArtifactsAt)
	onPlan := e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	line := e.lineComment(t, "Log once.")
	capture := e.Comment(t, e.mediaBody(nil, "Use sentence case."))
	onQA := e.Comment(t, e.docBody(map[string]any{"name": "DEMO-7-qa-2.md"}, 25, 25, "A unit test?"))
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	want := "DEMO-7 review feedback, round 1: read " + path + ", with comments on the plan, code, the screenshots and videos and QA 2, and address every comment " +
		"(research, implement, QA as /ticket does), keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section " +
		"answering each comment and set the ticket awaiting-review again."
	if !res.OK || res.Round != 1 || res.Prompt != want {
		t.Fatalf("round 1 = %+v\nwant the prompt %q", res, want)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q", got[0])
	}
	md := testkit.ReadText(t, path)
	at := -1
	for _, s := range []string{"## Comments on the plan\n\n" + planIntroWords + "\n\n### DEMO-7-login-plan.md:19-19\n_Under Steps._\n",
		"## Comments\n\n### web/main.go:6-6\n", "## Comments on screenshots and videos\n", "## Comments on the QA reports and the hand-off\n\n" +
			reportsIntroWords + "\n\n### DEMO-7-qa-2.md:25-25\n_Under Criteria › R-04._\n"} {
		i := strings.Index(md, s)
		if i <= at {
			t.Errorf("the feedback lacks %q after the section before it:\n%s", s, md)
		}
		at = i
	}
	v := e.Get(t, e.WS)
	for _, id := range []string{onPlan.ID, line.ID, capture.ID, onQA.ID} {
		if c := CommentOf(t, v, id); c.Status != ReviewSubmitted || c.Round != 1 {
			t.Errorf("after round 1: %+v", c)
		}
	}
	if r := RoundOf(t, v, 1); r.Scope != nil || r.Ask == nil || *r.Ask != (configpkg.FeedbackAsk{Carries: "the plan, code, the screenshots and videos and QA 2"}) {
		t.Errorf("round 1 = %+v, ask %+v", r, r.Ask)
	}
}

// A round of the plan sends its comments alone, the other kinds' drafts and the reviewer's edits left
// for a round of their own; its file says it covers the plan and that the code is still being
// reviewed, and its prompt names what it covers and carries nothing more.
func TestSubmitPlanScope(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	onPlan := e.Comment(t, e.docBody(map[string]any{"quote": "Println"}, 19, 19, "Println where?"))
	line := e.lineComment(t, "Log once.")
	e.Save(t, "demo-7", filepath.Join(e.WS, "web", "main.go"), testkit.ReviewNewGo+"// reviewed\n")
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "scope": map[string]any{"plan": true}})
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	want := "DEMO-7 review feedback, round 1 (covers the plan): read " + path + " and address every comment (research, implement, QA as /ticket does), " +
		"keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section answering each comment and set the ticket awaiting-review again."
	if !res.OK || res.Round != 1 || res.Prompt != want {
		t.Fatalf("round 1 = %+v\nwant the prompt %q", res, want)
	}
	wantMD := "# Review feedback, round 1 — DEMO-7\n\nWorkspace: `" + e.WS + "`; the paths below are relative to it.\n\nThis round covers: the plan.\n\n" +
		mediaOnlyWords + "\n\n## Comments on the plan\n\n" + planIntroWords + "\n\n### DEMO-7-login-plan.md:19-19\n_Under Steps._\n- Plan: `" +
		filepath.Join(e.Docs, testkit.DemoPlanName) + "`\n- Selected: `Println`\n\n```markdown\n2. Replace the Println.\n```\n\nPrintln where?\n"
	if md := testkit.ReadText(t, path); md != wantMD {
		t.Errorf("the feedback:\n%s\nwant:\n%s", md, wantMD)
	}
	v := e.Get(t, e.WS)
	if c := CommentOf(t, v, onPlan.ID); c.Status != ReviewSubmitted || c.Round != 1 {
		t.Errorf("the comment on the plan: %+v", c)
	}
	if c := CommentOf(t, v, line.ID); c.Status != ReviewDraft {
		t.Errorf("the comment on code stays a draft: %+v", c)
	}
	if r := RoundOf(t, v, 1); !slices.Equal(v.Edited, []string{"web/main.go"}) || !reflect.DeepEqual(r.Scope, &reviewScope{Plan: true}) ||
		*r.Ask != (configpkg.FeedbackAsk{Covers: "the plan"}) {
		t.Errorf("the edits %q, round 1 = %+v", v.Edited, r)
	}
}

// A round of the code and the captures leaves the plan's and the reports' drafts for later; it covers
// every file, so no file is still being reviewed.
func TestSubmitKindsLeftOut(t *testing.T) {
	e := NewReviewEnv(t)
	e.workerRepo(t)
	e.mediaCaptures(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	e.handoff(t)
	onPlan := e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	onHandoff := e.Comment(t, e.docBody(map[string]any{"name": "DEMO-7-review.md"}, 39, 39, "Which account?"))
	line := e.lineComment(t, "Log once.")
	capture := e.Comment(t, e.mediaBody(nil, "Use sentence case."))
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "scope": map[string]any{"code": true, "media": true}})
	if !res.OK || !strings.HasPrefix(res.Prompt, "DEMO-7 review feedback, round 1 (covers the code and the screenshots and videos): read ") ||
		strings.Contains(res.Prompt, "still reviewing") || strings.Contains(res.Prompt, "with comments on") {
		t.Fatalf("round 1 = %+v", res)
	}
	md := testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-1.md"))
	if !strings.Contains(md, "This round covers: the code and the screenshots and videos.\n") || strings.Contains(md, "Still being reviewed") ||
		strings.Contains(md, mediaOnlyWords) || strings.Contains(md, "on the plan") || strings.Contains(md, "Which account?") {
		t.Errorf("the feedback:\n%s", md)
	}
	v := e.Get(t, e.WS)
	for id, want := range map[string]string{onPlan.ID: ReviewDraft, onHandoff.ID: ReviewDraft, line.ID: ReviewSubmitted, capture.ID: ReviewSubmitted} {
		if c := CommentOf(t, v, id); c.Status != want {
			t.Errorf("after round 1: %+v, want %s", c, want)
		}
	}
}

// A round of a repo and the plan sends that repo's comments and the plan's, and names the other
// repos' changed files as still being reviewed.
func TestSubmitRepoAndPlanScope(t *testing.T) {
	e := NewReviewEnv(t)
	e.workerRepo(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	onPlan := e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	web := e.lineComment(t, "Log once.")
	worker := e.Comment(t, map[string]any{"workspace": e.WS, "file": "worker/api.go", "side": "new", "start": 3, "end": 3, "body": "Serve what?"})
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "scope": map[string]any{"repos": []string{"web"}, "plan": true}})
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	want := "DEMO-7 review feedback, round 1 (covers the plan and web): read " + path + " and address every comment (research, implement, QA as " +
		"/ticket does), keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section answering each comment and set " +
		"the ticket awaiting-review again; the reviewer is still reviewing worker (2 files): leave those files alone unless a fix here needs them, and say so in the hand-off."
	if !res.OK || res.Prompt != want {
		t.Fatalf("round 1 = %+v\nwant the prompt %q", res, want)
	}
	md := testkit.ReadText(t, path)
	for _, s := range []string{"This round covers: the plan and web (2 files).\n", "### DEMO-7-login-plan.md:19-19\n", "### web/main.go:6-6\n",
		"## Still being reviewed\n", "- worker/api.go\n- worker/store.go\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("the feedback lacks %q:\n%s", s, md)
		}
	}
	v := e.Get(t, e.WS)
	for id, want := range map[string]string{onPlan.ID: ReviewSubmitted, web.ID: ReviewSubmitted, worker.ID: ReviewDraft} {
		if c := CommentOf(t, v, id); c.Status != want {
			t.Errorf("after round 1: %+v, want %s", c, want)
		}
	}
}

// The scope's kinds: every kind is everything, all of the code names no repo or file, and a round
// covers a comment by its kind.
func TestScopeOfKinds(t *testing.T) {
	ws := t.TempDir()
	for _, tc := range []struct {
		in, want *reviewScope
	}{
		{&reviewScope{Code: true, Media: true, Plan: true, Reports: true}, nil},
		{&reviewScope{Code: true, Media: true, Plan: true, Reports: true, Repos: []string{"a"}}, nil},
		{&reviewScope{}, nil},
		{&reviewScope{Code: true, Repos: []string{"a"}, Files: []string{"x.go"}}, &reviewScope{Code: true}},
		{&reviewScope{Code: true, Plan: true, Repos: []string{"../bad"}}, &reviewScope{Code: true, Plan: true}},
		{&reviewScope{Plan: true, Repos: []string{"b", "a"}}, &reviewScope{Repos: []string{"a", "b"}, Plan: true}},
		{&reviewScope{Reports: true}, &reviewScope{Reports: true}},
	} {
		if got, err := scopeOf(ws, tc.in); err != nil || !reflect.DeepEqual(got, tc.want) {
			t.Errorf("scopeOf(%+v) = %+v, %v; want %+v", tc.in, got, err, tc.want)
		}
	}
	for name, change := range map[string]func(*reviewScope){"code": func(sc *reviewScope) { sc.Code = true }, "media": func(sc *reviewScope) { sc.Media = true },
		"plan": func(sc *reviewScope) { sc.Plan = true }, "reports": func(sc *reviewScope) { sc.Reports = true }} {
		sc := &reviewScope{Repos: []string{"a"}}
		change(sc)
		if sameScope(sc, &reviewScope{Repos: []string{"a"}}) || !sameScope(sc, sc) {
			t.Errorf("sameScope does not tell %s", name)
		}
	}
	set := &changeSet{repos: []string{"", "web"}, files: map[string]string{"web/main.go": "web"}}
	onCode, onCapture := ReviewComment{File: "web/main.go"}, ReviewComment{Kind: commentMedia}
	on := func(role string) ReviewComment { return ReviewComment{Kind: commentDoc, Doc: reviewDoc{Role: role}} }
	plan, code, all := &reviewScope{Plan: true}, &reviewScope{Code: true}, (*reviewScope)(nil)
	reports, repo := &reviewScope{Reports: true}, &reviewScope{Repos: []string{"web"}}
	root := &reviewScope{Repos: []string{""}}
	for _, tc := range []struct {
		scope   *reviewScope
		c       ReviewComment
		covered bool
	}{
		{all, on(jira.DocPlan), true}, {all, on(jira.DocQA), true}, {all, onCode, true},
		{plan, on(jira.DocPlan), true}, {plan, on(jira.DocBrief), true}, {plan, on(jira.DocQA), false}, {plan, on(jira.DocHandoff), false}, {plan, onCode, false}, {plan, onCapture, false},
		{reports, on(jira.DocQA), true}, {reports, on(jira.DocHandoff), true}, {reports, on(jira.DocPlan), false},
		{code, onCode, true}, {code, on(jira.DocPlan), false}, {code, onCapture, false},
		{repo, onCode, true}, {repo, on(jira.DocPlan), false}, {root, on(jira.DocPlan), false}, {root, on(jira.DocHandoff), false},
		{&reviewScope{Repos: []string{"web"}, Plan: true}, on(jira.DocPlan), true},
	} {
		if got := tc.scope.coversComment(tc.c, set.repoOf); got != tc.covered {
			t.Errorf("%+v covers %+v: %v", tc.scope, tc.c, got)
		}
	}
	for _, tc := range []struct {
		scope *reviewScope
		brief string
	}{
		{plan, "the plan"}, {code, "the code"}, {&reviewScope{Code: true, Media: true}, "the code and the screenshots and videos"},
		{&reviewScope{Repos: []string{"web"}, Plan: true}, "the plan and web"}, {&reviewScope{Plan: true, Media: true, Reports: true},
			"the plan, the screenshots and videos and the QA reports and the hand-off"},
		{&reviewScope{Plan: true, Files: []string{"a", "b", "c", "d"}}, "the plan and 4 files"},
	} {
		if got := coverage(tc.scope, set, true); got != tc.brief {
			t.Errorf("coverage(%+v) = %q, want %q", tc.scope, got, tc.brief)
		}
	}
	if !plan.leavesCode() || code.leavesCode() || repo.leavesCode() || all.leavesCode() || !(&reviewScope{Media: true}).mediaAlone() ||
		(&reviewScope{Media: true, Plan: true}).mediaAlone() {
		t.Error("leavesCode and mediaAlone")
	}
	r := &Review{Rounds: []ReviewRound{
		{N: 1, Verdict: journal.VerdictChanges, Scope: &reviewScope{Files: []string{"worker/api.go"}}},
		{N: 2, Verdict: journal.VerdictChanges, Scope: &reviewScope{Code: true}},
		{N: 3, Verdict: journal.VerdictChanges, Scope: &reviewScope{Plan: true}},
	}}
	wide := &changeSet{repos: []string{"", "worker", "web"}, files: map[string]string{"worker/api.go": "worker", "web/main.go": "web"}}
	if got := r.rest(&reviewScope{Repos: []string{"web"}}, wide); !slices.Equal(got, []string{"worker/api.go"}) {
		t.Errorf("rest stops at a round of all the code: %q", got)
	}
}

// An approval commits files: a scope naming a kind is refused, nothing recorded.
func TestApproveDocScopesRefused(t *testing.T) {
	e := NewReviewEnv(t)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	c := e.Comment(t, e.docBody(nil, 19, 19, "Fine."))
	const docs = "an approval commits files: approve everything, or pick repos or files; comments on the plan, the QA reports and the hand-off go with a round asking for changes"
	for _, tc := range []struct {
		scope map[string]any
		says  string
	}{
		{map[string]any{"plan": true}, docs}, {map[string]any{"reports": true}, docs}, {map[string]any{"plan": true, "repos": []string{"web"}}, docs},
		{map[string]any{"reports": true, "files": []string{"web/main.go"}}, docs},
		{map[string]any{"code": true}, "an approval of all the code is an approval of everything: send it without a scope"},
		{map[string]any{"code": true, "repos": []string{"web"}}, "an approval of all the code is an approval of everything: send it without a scope"},
		{map[string]any{"media": true, "plan": true}, "an approval commits files: approve everything, or pick repos or files; comments on captures go with a round asking for changes"},
	} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.WS, "verdict": "approve", "scope": tc.scope})
		if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != tc.says {
			t.Errorf("approving %v: %d %s", tc.scope, rec.Code, rec.Body)
		}
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 || CommentOf(t, v, c.ID).Status != ReviewDraft {
		t.Errorf("a refused approval was recorded: %+v", v)
	}
	if names := fsx.DirNames(e.Docs); !slices.Equal(names, []string{testkit.DemoPlanName}) {
		t.Errorf("a refused approval wrote %q", names)
	}
}

// An approval commits the work and opens draft PRs: a ticket in research, or implementing without its
// hand-off, is refused it, nothing recorded; implementing with its hand-off, after a partial approval,
// or awaiting review, it is taken. GET /api/reviews says which.
func TestApproveRefusedBeforeHandoff(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	for _, c := range []struct {
		status string
		says   string
	}{
		{keys.StatusResearch, "an approval commits the work and opens draft PRs: DEMO-7 is still being planned; to approve the plan, answer its session's gate in the terminal"},
		{keys.StatusImplementing, "an approval commits the work and opens draft PRs: DEMO-7 has no hand-off yet; approve once the work is handed off for review"},
		{keys.StatusVerifying, "an approval commits the work and opens draft PRs: DEMO-7 has no hand-off yet; approve once the work is handed off for review"},
		{keys.StatusTodo, "an approval commits the work and opens draft PRs: DEMO-7 has no hand-off yet; approve once the work is handed off for review"},
		{keys.StatusParked, "an approval commits the work and opens draft PRs: DEMO-7 has no hand-off yet; approve once the work is handed off for review"},
	} {
		e.status(t, c.status)
		if v := e.Get(t, e.WS); !v.BeforeHandoff {
			t.Errorf("%s: GET says it is handed off", c.status)
		}
		for _, scope := range []map[string]any{nil, {"repos": []string{"web"}}} {
			rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.WS, "verdict": "approve", "scope": scope})
			if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != c.says {
				t.Errorf("approving %v while %s: %d %s", scope, c.status, rec.Code, rec.Body)
			}
		}
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 {
		t.Fatalf("a refused approval was recorded: %+v", v.Rounds)
	}
	e.handoff(t)
	for _, s := range []string{keys.StatusVerifying, keys.StatusParked} {
		e.status(t, s)
		if v := e.Get(t, e.WS); v.BeforeHandoff {
			t.Errorf("%s with its hand-off: GET says it is not handed off", s)
		}
	}
	e.status(t, keys.StatusResearch)
	if v := e.Get(t, e.WS); !v.BeforeHandoff {
		t.Error("in research with a hand-off: GET says it is handed off")
	}
	e.status(t, keys.StatusImplementing)
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}}); !res.OK || res.Round != 1 {
		t.Fatalf("approving web with its hand-off = %+v", res)
	}
	if err := os.Remove(filepath.Join(e.Docs, "DEMO-7-review.md")); err != nil {
		t.Fatal(err)
	}
	e.status(t, keys.StatusAwaitingReview)
	clock.Add(31 * time.Second)
	if v := e.Get(t, e.WS); v.BeforeHandoff {
		t.Error("awaiting review: GET says it is not handed off")
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/reviews?workspace="+e.WS, nil); strings.Contains(rec.Body.String(), "beforeHandoff") {
		t.Errorf("a ticket handed off names beforeHandoff: %s", rec.Body)
	}
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve"}); !res.OK || res.Round != 2 || res.Status != "pr-open" {
		t.Errorf("approving everything awaiting review = %+v", res)
	}
}

// Work handed off stays handed off once a round reaching its session sets it implementing, its folders
// holding no hand-off: the next round's prompt is today's and an approval is taken, also once the
// review is read again. A round reaching it before the hand-off does not hand it off, and in research
// it is being planned whatever went before.
func TestHandedOffStaysHandedOff(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	e.workerRepo(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.status(t, keys.StatusImplementing)
	e.lineComment(t, "Log once.")
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !strings.Contains(res.Prompt, "for a round before the hand-off") || res.Status != "implementing" {
		t.Fatalf("round 1 before the hand-off = %+v", res)
	}
	if v := e.Get(t, e.WS); !v.BeforeHandoff {
		t.Error("a round reached the session before the hand-off: GET says it is handed off")
	}
	e.status(t, keys.StatusAwaitingReview)
	clock.Add(31 * time.Second)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "worker/api.go", "side": "new", "start": 3, "end": 3, "body": "Serve what?"})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); strings.Contains(res.Prompt, "before the hand-off") || res.Status != "implementing" {
		t.Fatalf("round 2 awaiting review = %+v", res)
	}
	if got := testkit.ReadText(t, filepath.Join(e.Tickets, "DEMO-7.json")); !strings.Contains(got, `"status": "implementing"`) {
		t.Fatalf("the ledger: %s", got)
	}
	e.Rv.Mu.Lock()
	delete(e.Rv.byWS, e.WS) // read the review's file again
	e.Rv.Mu.Unlock()
	if v := e.Get(t, e.WS); v.BeforeHandoff {
		t.Error("implementing after round 2 reached the session handed off: GET says it is not handed off")
	}
	clock.Add(31 * time.Second)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "worker/store.go", "side": "new", "start": 3, "end": 3, "body": "Keep what?"})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); strings.Contains(res.Prompt, "before the hand-off") {
		t.Errorf("round 3 of work handed off, worded as before the hand-off: %s", res.Prompt)
	}
	clock.Add(31 * time.Second)
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}}); !res.OK || res.Round != 4 {
		t.Errorf("approving web = %+v", res)
	}
	e.status(t, keys.StatusResearch)
	if v := e.Get(t, e.WS); !v.BeforeHandoff {
		t.Error("in research: GET says it is handed off")
	}
}

// An approval of everything resolves the comments on docs, drafts and sent ones; approving the root
// repo of a workspace that is one repo leaves them open, their empty file being in no repo. (That
// workspace is a git checkout, so its ticket's docs are docs_dir's.)
func TestApproveEverythingResolvesDocs(t *testing.T) {
	e := NewReviewEnv(t)
	ws := e.oneRepoTicket(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-8-claude", "DEMO-8", ws, terminal.ClaudeIdle)
	e.Rv.quiet = 0
	testkit.WriteFile(t, filepath.Join(e.docsDir, "DEMO-8-plan.md"), testkit.DemoPlan)
	awaiting := func() {
		testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-8.json"), `{"key": "DEMO-8", "title": "One repo", "status": "awaiting-review"}`+"\n")
	}
	add := func(line int) ReviewComment {
		return e.Comment(t, map[string]any{"workspace": ws, "kind": commentDoc, "doc": map[string]any{"key": "DEMO-8", "name": "DEMO-8-plan.md"},
			"start": line, "end": line, "body": fmt.Sprint("On ", line)})
	}
	sent := add(19)
	if res := e.Submit(t, map[string]any{"workspace": ws, "verdict": "changes", "scope": map[string]any{"plan": true}}); !res.OK || res.Round != 1 {
		t.Fatalf("round 1 = %+v", res)
	}
	draft := add(20)
	awaiting()
	if res := e.Submit(t, map[string]any{"workspace": ws, "verdict": "approve", "scope": map[string]any{"repos": []string{""}}}); !res.OK || res.Round != 2 {
		t.Fatalf("approving the root repo = %+v", res)
	}
	v := e.Get(t, ws)
	for id, want := range map[string]string{sent.ID: ReviewSubmitted, draft.ID: ReviewDraft} {
		if c := CommentOf(t, v, id); c.Status != want {
			t.Errorf("after approving the root repo: %+v, want %s", c, want)
		}
	}
	if r := RoundOf(t, v, 2); len(r.Comments) != 0 {
		t.Errorf("round 2 resolved %q", r.Comments)
	}
	awaiting()
	if res := e.Submit(t, map[string]any{"workspace": ws, "verdict": "approve"}); !res.OK || res.Round != 3 {
		t.Fatalf("approving everything = %+v", res)
	}
	v = e.Get(t, ws)
	for _, id := range []string{sent.ID, draft.ID} {
		if c := CommentOf(t, v, id); c.Status != ReviewResolved {
			t.Errorf("after approving everything: %+v", c)
		}
	}
	if r := RoundOf(t, v, 3); !slices.Equal(r.Comments, []string{sent.ID, draft.ID}) {
		t.Errorf("round 3 resolved %q", r.Comments)
	}
}

// A round of everything holding a comment on a doc that reached no agent goes again with nothing new;
// a new draft on a doc, or a comment saved outdated and never sent, makes a new round; the comments
// on docs a queued round sent go with it, not again with the next.
func TestDocCommentsAgainAndQueued(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	first := e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	if !res.Queued || res.Round != 1 {
		t.Fatalf("round 1 to a busy claude = %+v", res)
	}
	if again := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); again.Round != 1 || !again.Queued {
		t.Errorf("sent again with nothing new = %+v", again)
	}
	second := e.Comment(t, e.docBody(nil, 18, 18, "Which import?"))
	if next := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); next.Round != 2 || !slices.Equal(next.Ahead, []int{1}) {
		t.Errorf("a new draft on the plan = %+v", next)
	}
	gone := e.docBody(nil, 12, 12, "Gone already?")
	gone["anchor"] = "A passage the plan no longer has."
	outdated := e.Comment(t, gone)
	if next := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); next.Round != 3 {
		t.Errorf("a comment saved outdated = %+v", next)
	}
	v := e.Get(t, e.WS)
	for n, want := range map[int][]string{1: {first.ID}, 2: {second.ID}, 3: {outdated.ID}} {
		if r := RoundOf(t, v, n); !slices.Equal(r.Comments, want) {
			t.Errorf("round %d sent %q, want %q", n, r.Comments, want)
		}
	}
	if md := testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-2.md")); strings.Contains(md, "Println where?") {
		t.Errorf("round 2 sent round 1's comment again:\n%s", md)
	}
	e.Register(t, pid, terminal.ClaudeIdle)
	e.Rv.quiet = 0
	for range 3 {
		e.Rv.dispatchOnce(context.Background())
	}
	if got := testkit.TypedLines(t, typed, 3); !strings.Contains(got[2], "round 3") {
		t.Errorf("claude got %q", got)
	}
}

// A comment on code outdated before any round sent it is new feedback: it makes a round of its own,
// takes the round's number and is listed among the outdated comments, and an undelivered round is not
// sent again in its place.
func TestOutdatedDraftIsNew(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	e.lineComment(t, "Log once.")
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued || res.Round != 1 {
		t.Fatalf("round 1 to a busy claude = %+v", res)
	}
	c := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Bye?"})
	testkit.WriteFile(t, filepath.Join(e.WS, "web", "main.go"), strings.Replace(testkit.ReviewNewGo, "\tslog.Info(\"bye\")\n", "", 1))
	if got := CommentOf(t, e.Get(t, e.WS), c.ID); got.Status != ReviewOutdated || got.Round != 0 {
		t.Fatalf("a draft whose line went: %+v", got)
	}
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	if res.Round != 2 || !slices.Equal(res.Ahead, []int{1}) {
		t.Fatalf("a round of the outdated draft = %+v", res)
	}
	md := testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-2.md"))
	if !strings.Contains(md, "## Outdated comments\n\nThe lines these comments were left on have changed since: check whether they still apply.\n\n### web/main.go:7-7\n") ||
		strings.Contains(md, "Log once.") {
		t.Errorf("round 2's file:\n%s", md)
	}
	v := e.Get(t, e.WS)
	if got := CommentOf(t, v, c.ID); got.Status != ReviewOutdated || got.Round != 2 {
		t.Errorf("after round 2: %+v", got)
	}
	if r := RoundOf(t, v, 2); !slices.Equal(r.Comments, []string{c.ID}) {
		t.Errorf("round 2 sent %q", r.Comments)
	}
}

// A review kept by an older Workbench, whose rounds listed the outdated comments they covered without
// numbering them: a comment outdated as a draft that such a round listed takes that round's number as
// it loads, so it is no new feedback (a submit with nothing new sends nothing, and an undelivered round
// goes again in its place); one outdated after the last such round, or one no such round covered,
// stays new.
func TestReviewOldStoreListedOutdated(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	old := func(rounds string, comments ...string) {
		t.Helper()
		testkit.WriteFile(t, e.Rv.File(e.WS), `{"workspace": "`+e.WS+`", "round": 3, "edited": [], "updated": "2026-10-02T10:00:00Z", "comments": [`+strings.Join(comments, ",")+`],
 "rounds": [`+rounds+`]}`)
		e.Rv.Mu.Lock()
		delete(e.Rv.byWS, e.WS) // read the file again
		e.Rv.Mu.Unlock()
	}
	comment := func(id, made, extra string) string {
		return `{"id": "` + id + `", "file": "web/main.go", "side": "new", "start": 7, "end": 7, "anchor": "\tslog.Info(\"gone\")", "body": "Bye?",
   "status": "outdated", "round": 0, "created": "` + made + `", "updated": "` + made + `"` + extra + `}`
	}
	round := func(n int, at, delivered, scope string) string {
		return fmt.Sprintf(`{"n": %d, "verdict": "changes", "submitted": %q, "summary": "Look again.", "comments": [], "feedback": "/x/DEMO-7-feedback-%d.md", "prompt": "p"%s%s}`,
			n, at, n, delivered, scope)
	}
	typed := `, "delivered": "typed", "deliveredAt": "2026-10-01T10:00:00Z"`
	old(round(1, "2026-10-01T10:00:00Z", typed, "")+","+round(2, "2026-10-01T12:00:00Z", typed, `, "scope": {"repos": ["worker"]}`),
		comment("listed01", "2026-10-01T09:00:00Z", ""),
		comment("later002", "2026-10-01T11:00:00Z", ""),
		comment("capture3", "2026-10-01T09:00:00Z", `, "kind": "media", "file": "", "side": "", "media": {"key": "DEMO-7", "name": "demo-7_after_x.png", "shape": "point", "x": 1, "y": 1}`))
	v := e.Get(t, e.WS)
	for id, want := range map[string]int{"listed01": 1, "later002": 0} {
		if got := CommentOf(t, v, id); got.Status != ReviewOutdated || got.Round != want {
			t.Errorf("%s as it loads: %+v, want round %d", id, got, want)
		}
	}
	if got := CommentOf(t, v, "capture3"); got.Round != 1 {
		t.Errorf("a capture's comment round 1 of everything listed: %+v", got)
	}

	old(round(1, "2026-10-01T10:00:00Z", typed, ""), comment("listed01", "2026-10-01T09:00:00Z", ""))
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.WS, "verdict": "changes"})
	if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != "nothing to send: leave a comment or write a summary" {
		t.Errorf("a submit with nothing new: %d %s", rec.Code, rec.Body)
	}
	old(round(1, "2026-10-01T10:00:00Z", typed, "")+","+round(2, "2026-10-01T11:00:00Z", `, "queuedAt": "2026-10-01T11:00:00Z"`, ""),
		comment("listed01", "2026-10-01T09:00:00Z", ""))
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); res.Round != 2 || !res.Queued {
		t.Errorf("a submit with nothing new while round 2 waits: %+v, want round 2 again", res)
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 2 {
		t.Errorf("a round recorded in round 2's place: %+v", v.Rounds)
	}
}

// A comment on lines of the space's docs, its walkthroughs' records among them, is refused, pointing to
// the views that take them; a file of a repo still takes one.
func TestLineCommentsOnSpaceDocsRefused(t *testing.T) {
	e := NewReviewEnv(t)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	testkit.WriteFile(t, filepath.Join(e.Docs, tour.SpaceWalkFolder, tour.WalkChangesFile), "{}\n")
	docs := e.Srv.Cfg.EffectiveSpaceDocsFolder()
	for _, file := range []string{docs + "/" + testkit.DemoPlanName, docs + "/" + tour.SpaceWalkFolder + "/" + tour.WalkChangesFile} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments", map[string]any{"workspace": e.WS, "file": file, "side": "new", "start": 1, "end": 1, "body": "x"})
		if says := file + " is among the ticket's documents: comment on the plan in the Plan tab, and on the QA reports and the hand-off in the Artifacts tab's Report"; rec.Code != http.StatusBadRequest ||
			strings.TrimSpace(rec.Body.String()) != says {
			t.Errorf("a line comment on %s: %d %s", file, rec.Code, rec.Body)
		}
	}
	if c := e.lineComment(t, "Hmm."); c.File != "web/main.go" {
		t.Errorf("a line comment on code: %+v", c)
	}
	testkit.WriteFile(t, filepath.Join(e.Proj, docs, "x.md"), "one\n")
	if c := e.Comment(t, map[string]any{"workspace": e.Proj, "file": docs + "/x.md", "side": "new", "start": 1, "end": 1, "body": "x"}); c.File != docs+"/x.md" {
		t.Errorf("a folder of a project of no ticket named as the docs folder: %+v", c)
	}
}

// A round of everything names what it carries when it holds a comment on a doc, or comments of two
// kinds; one of a single kind on no doc, a round with a scope and a workspace of no ticket have the
// prompt they always had.
func TestFeedbackPromptCarries(t *testing.T) {
	on := func(role, name string, run int) ReviewComment {
		return ReviewComment{Kind: commentDoc, Doc: reviewDoc{Role: role, Name: name, Run: run}}
	}
	code, capture := ReviewComment{File: "a.go"}, ReviewComment{Kind: commentMedia}
	for _, tc := range []struct {
		comments []ReviewComment
		want     string
	}{
		{[]ReviewComment{on(jira.DocPlan, "p.md", 0), code}, "the plan and code"},
		{[]ReviewComment{code, code}, ""},
		{[]ReviewComment{capture}, ""},
		{[]ReviewComment{capture, code}, "code and the screenshots and videos"},
		{[]ReviewComment{on(jira.DocPlan, "a.md", 0), on(jira.DocPlan, "b.md", 0), on(jira.DocPlan, "a.md", 0)}, "the plans"},
		{[]ReviewComment{on(jira.DocHandoff, "r.md", 0), on(jira.DocQA, "q2.md", 2), on(jira.DocQA, "q1.md", 1), on(jira.DocBrief, "b.md", 0), capture, code, on(jira.DocPlan, "p.md", 0)},
			"the plan, the brief, code, the screenshots and videos, QA 1, QA 2 and the hand-off"},
		{[]ReviewComment{on(jira.DocBrief, "b.md", 0)}, "the brief"},
		{nil, ""},
	} {
		if got := carriesOf(tc.comments); got != tc.want {
			t.Errorf("carriesOf(%+v) = %q, want %q", tc.comments, got, tc.want)
		}
	}
	const path = "/w/ticket-docs/DEMO-7-feedback-3.md"
	cfg := configpkg.ExampleConfig(t)
	today := "DEMO-7 review feedback, round 3: read " + path + " and address every comment (research, implement, QA as /ticket:ticket does), " +
		"keep the reviewer's own edits, then update the hand-off with a \"Review round 3\" section answering each comment and set the ticket awaiting-review again."
	for _, tc := range []struct {
		key  string
		ask  configpkg.FeedbackAsk
		want string
	}{
		{"DEMO-7", configpkg.FeedbackAsk{}, today},
		{"DEMO-7", configpkg.FeedbackAsk{Carries: "the plan and code"}, strings.Replace(today, path+" and", path+", with comments on the plan and code, and", 1)},
		{"DEMO-7", configpkg.FeedbackAsk{Covers: "the plan"}, strings.Replace(today, "round 3:", "round 3 (covers the plan):", 1)},
		{"", configpkg.FeedbackAsk{}, "proj review feedback, round 3: read " + path + " and address every comment, keep the reviewer's own edits, then answer each comment."},
		{"", configpkg.FeedbackAsk{Covers: "a.go", Rest: "the workspace root (1 file)"}, "proj review feedback, round 3 (covers a.go): read " + path +
			" and address every comment, keep the reviewer's own edits, then answer each comment; the reviewer is still reviewing the workspace root (1 file): " +
			"leave those files alone unless a fix here needs them, and say so in your answer."},
	} {
		if got, err := feedbackPrompt(cfg, tc.key, "proj", 3, path, tc.ask); err != nil || got != tc.want {
			t.Errorf("feedbackPrompt(%q, %+v) =\n%q, %v\nwant\n%q", tc.key, tc.ask, got, err, tc.want)
		}
	}
}

// The prompts of a round and of an approval, as the review_round and approve operations word them under
// the example profile and with no profile, render as their goldens: a ticket's round after the hand-off
// and before it, with what it covers, carries and leaves to the reviewer; a workspace of no ticket's
// round, which no operation words; an approval of everything, with a file and without, and of part of
// the work.
func TestReviewPromptGoldens(t *testing.T) {
	file := func(c *configpkg.Config, name string) string {
		return filepath.Join(c.EffectiveSpacesDir(), "DEMO-7", c.EffectiveSpaceDocsFolder(), name)
	}
	rounds := func(c *configpkg.Config, key, stem, path string, asks ...configpkg.FeedbackAsk) []testkit.PromptCase {
		var out []testkit.PromptCase
		for _, ask := range asks {
			what := fmt.Sprintf("covers %q, rest %q, carries %q, before the hand-off %v", ask.Covers, ask.Rest, ask.Carries, ask.Early)
			out = append(out, testkit.PromptCase{What: what, Render: func() (string, error) { return feedbackPrompt(c, key, stem, 2, path, ask) }})
		}
		return out
	}
	configpkg.CheckPromptGoldens(t, "review_round", func(c *configpkg.Config) []testkit.PromptCase {
		return rounds(c, "DEMO-7", "DEMO-7", file(c, "DEMO-7-feedback-2.md"), configpkg.FeedbackAsk{}, configpkg.FeedbackAsk{Covers: "web", Rest: "worker (2 files)"},
			configpkg.FeedbackAsk{Carries: "the plan and code"}, configpkg.FeedbackAsk{Early: true}, configpkg.FeedbackAsk{Covers: "the plan", Rest: "web and worker", Early: true})
	})
	configpkg.CheckPromptGoldens(t, "review_round_workspace", func(c *configpkg.Config) []testkit.PromptCase {
		return rounds(c, "", "proj", filepath.Join(c.EffectiveDocsDir(), "proj-feedback-2.md"), configpkg.FeedbackAsk{},
			configpkg.FeedbackAsk{Covers: "a.go", Rest: "the workspace root (1 file)"}, configpkg.FeedbackAsk{Carries: "the notes"})
	})
	configpkg.CheckPromptGoldens(t, "approve", func(c *configpkg.Config) []testkit.PromptCase {
		set := &changeSet{repos: []string{"web", "worker"}, files: map[string]string{"web/main.go": "web", "web/extra.go": "web", "worker/api.go": "worker"}}
		path := file(c, "DEMO-7-approval-3.md")
		return []testkit.PromptCase{
			{What: "everything, no approval file", Render: func() (string, error) { return approvalPrompt(c, "DEMO-7", 0, "", nil, nil) }},
			{What: "everything, round 3's approval file", Render: func() (string, error) { return approvalPrompt(c, "DEMO-7", 3, path, nil, set) }},
			{What: "in part, round 3", Render: func() (string, error) {
				return approvalPrompt(c, "DEMO-7", 3, path, &reviewScope{Repos: []string{"web"}, Files: []string{"worker/api.go"}}, set)
			}},
			{What: "everything, a no-ticket item", Render: func() (string, error) { return approvalPrompt(c, "nt-fix-export", 0, "", nil, nil) }},
		}
	})
}

// A round of a ticket not handed off yet tells its session to answer as /ticket's Review
// rounds say for one, in the hand-off if there is one by then, else in its report of the round, and
// its file's line that the code is still being reviewed says the same; once the work is handed off,
// today's prompt. The round keeps the prompt typed.
func TestFeedbackPromptBeforeHandoff(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	e.workerRepo(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	early := func(n int, read, rest string) string {
		return fmt.Sprintf("%s and address every comment as /ticket's Review rounds say for a round before the hand-off (in Phase 1: revise the plan "+
			"and build nothing before the gate), keep the reviewer's own edits, then answer each comment in the hand-off's \"Review round %d\" section if it is "+
			"written by then, else in your report of the round, and set the status as those Review rounds say%s.", read, n, rest)
	}
	e.status(t, keys.StatusResearch)
	e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	want := early(1, "DEMO-7 review feedback, round 1: read "+path+", with comments on the plan,", "")
	if !res.OK || res.Prompt != want || res.Status != "" {
		t.Fatalf("round 1 in research = %+v\nwant the prompt %q", res, want)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q", got[0])
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Prompt != want {
		t.Errorf("round 1 keeps %q", r.Prompt)
	}

	e.status(t, keys.StatusImplementing)
	e.Comment(t, e.docBody(nil, 18, 18, "Which import?"))
	clock.Add(31 * time.Second)
	res = e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "scope": map[string]any{"plan": true}})
	path = filepath.Join(e.Docs, "DEMO-7-feedback-2.md")
	if want := early(2, "DEMO-7 review feedback, round 2 (covers the plan): read "+path, ""); !res.OK || res.Prompt != want {
		t.Errorf("round 2, implementing without a hand-off = %+v\nwant the prompt %q", res, want)
	}
	if md := testkit.ReadText(t, path); !strings.Contains(md, "This round covers: the plan.\n\n"+codeLeftOutEarlyWords+"\n") {
		t.Errorf("round 2's file:\n%s", md)
	}

	e.status(t, keys.StatusImplementing)
	e.lineComment(t, "Log once.")
	clock.Add(31 * time.Second)
	res = e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "scope": map[string]any{"repos": []string{"web"}}})
	path = filepath.Join(e.Docs, "DEMO-7-feedback-3.md")
	if want := early(3, "DEMO-7 review feedback, round 3 (covers web): read "+path, "; the reviewer is still reviewing worker (2 files): "+
		"leave those files alone unless a fix here needs them, and say so where you answer the comments"); !res.OK || res.Prompt != want {
		t.Errorf("round 3 of web = %+v\nwant the prompt %q", res, want)
	}

	e.status(t, keys.StatusAwaitingReview)
	e.Comment(t, e.docBody(nil, 20, 20, "Which tests?"))
	clock.Add(31 * time.Second)
	res = e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "scope": map[string]any{"plan": true}})
	if !strings.HasSuffix(res.Prompt, "update the hand-off with a \"Review round 4\" section answering each comment and set the ticket awaiting-review again.") {
		t.Errorf("round 4, awaiting review = %+v", res)
	}
	if md := testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-4.md")); !strings.Contains(md, mediaOnlyWords) {
		t.Errorf("round 4's file:\n%s", md)
	}
}

// A round submitted while the session waits for an answer at the gate waits in the queue with the
// prompt of a round before the hand-off; once the work is handed off and the session is idle, the
// dispatcher words it again, types today's prompt and keeps it in the round, and the ticket is
// implementing with its next step.
func TestRoundQueuedAtGateGoesAfterHandoff(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc, _ := e.partialTerminals(t)
	pid, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeWaiting)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	e.status(t, keys.StatusResearch)
	e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	if !res.Queued || res.Conflict == nil || res.Conflict.Reason != "waiting" || !strings.Contains(res.Prompt, "for a round before the hand-off") {
		t.Fatalf("a round while the gate asks = %+v", res)
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Prompt != res.Prompt || r.Ask == nil {
		t.Errorf("round 1 queued: %+v", r)
	}
	e.handoff(t)
	e.status(t, keys.StatusAwaitingReview)
	e.Register(t, pid, terminal.ClaudeIdle)
	clock.Add(time.Minute)
	e.Rv.dispatchOnce(context.Background())
	want := "DEMO-7 review feedback, round 1: read " + filepath.Join(e.Docs, "DEMO-7-feedback-1.md") + ", with comments on the plan, and address every comment " +
		"(research, implement, QA as /ticket does), keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section " +
		"answering each comment and set the ticket awaiting-review again."
	if got := testkit.TypedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q\nwant %q", got[0], want)
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Prompt != want || r.Delivered != tickettool.SubmitTyped {
		t.Errorf("round 1 sent: %+v", r)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing", "set DEMO-7 next address review round 1"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A round reaching a ticket in research sets only its next step, so that Phase 1 stays Phase 1; one
// reaching a ticket awaiting review sets it implementing too.
func TestAdvanceKeepsResearch(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	e.status(t, keys.StatusResearch)
	e.Comment(t, e.docBody(nil, 19, 19, "Println where?"))
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.OK || res.Status != "" || res.Output != "" {
		t.Fatalf("round 1 in research = %+v", res)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"set DEMO-7 next address review round 1"}) {
		t.Errorf("ticket calls in research: %q", calls)
	}
	if got := testkit.ReadText(t, filepath.Join(e.Tickets, "DEMO-7.json")); !strings.Contains(got, `"status": "research"`) {
		t.Errorf("the ledger: %s", got)
	}
	e.status(t, keys.StatusAwaitingReview)
	e.lineComment(t, "Log once.")
	clock.Add(31 * time.Second)
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.OK || res.Status != "implementing" {
		t.Fatalf("round 2 awaiting review = %+v", res)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls[1:], []string{"set DEMO-7 status implementing", "set DEMO-7 next address review round 2"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A comment on a doc and a round's ask are kept in the review's file and read back; a review kept
// before either loads as it did, its rounds going out with the prompts they were recorded with.
func TestReviewStoreKeepsDocComments(t *testing.T) {
	e := NewReviewEnv(t)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	c := e.Comment(t, e.docBody(map[string]any{"quote": "Println"}, 19, 19, "Println where?"))
	e.lineComment(t, "Log once.")
	if _, _, _, err := e.Rv.recordChanges(e.WS, "DEMO-7", false, "", "", &reviewScope{Plan: true}, nil); err != nil {
		t.Fatal(err)
	}
	data := testkit.ReadText(t, e.Rv.File(e.WS))
	for _, s := range []string{`"kind": "doc"`, `"doc": {` + "\n" + `        "key": "DEMO-7",` + "\n" + `        "name": "DEMO-7-login-plan.md",`, `"quote": "Println"`,
		`"ask": {` + "\n" + `        "covers": "the plan"` + "\n" + `      }`} {
		if !strings.Contains(data, s) {
			t.Errorf("the review's file lacks %q:\n%s", s, data)
		}
	}
	back := newReviews(e.Srv).view(e.WS)
	if got := CommentOf(t, back, c.ID); got.Doc != c.Doc || got.Kind != commentDoc {
		t.Errorf("read back: %+v", got)
	}
	if r := RoundOf(t, back, 1); r.Ask == nil || *r.Ask != (configpkg.FeedbackAsk{Covers: "the plan"}) {
		t.Errorf("round 1 read back: %+v", r)
	}

	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	testkit.WriteFile(t, e.Rv.File(e.WS), `{"workspace": "`+e.WS+`", "round": 2, "edited": [], "updated": "2026-10-02T10:00:00Z", "comments": [
  {"id": "0a0b0c0d", "file": "web/main.go", "side": "new", "start": 6, "end": 6, "anchor": "\tslog.Info(\"hi\")", "body": "Old.", "status": "submitted", "round": 1,
   "created": "2026-10-01T10:00:00Z", "updated": "2026-10-01T10:00:00Z"}],
 "rounds": [{"n": 1, "verdict": "changes", "submitted": "2026-10-01T10:00:00Z", "summary": "", "comments": ["0a0b0c0d"], "feedback": "/x/DEMO-7-feedback-1.md",
  "prompt": "the prompt of before", "queuedAt": "2026-10-01T10:00:00Z"}]}`)
	e.Rv.Mu.Lock()
	delete(e.Rv.byWS, e.WS) // read the file again
	e.Rv.Queued[e.WS] = true
	e.Rv.Mu.Unlock()
	old := e.Rv.view(e.WS)
	if r := RoundOf(t, old, 1); r.Ask != nil || r.Prompt != "the prompt of before" || CommentOf(t, old, "0a0b0c0d").Doc != (reviewDoc{}) {
		t.Fatalf("an old review: %+v", old)
	}
	e.status(t, keys.StatusResearch)
	e.Rv.dispatchOnce(context.Background())
	if got := testkit.TypedLines(t, typed, 1); got[0] != "the prompt of before" {
		t.Errorf("claude got %q", got[0])
	}
}

// A ticket's QA reports are those of both its folders, the space's hiding docs_dir's of the same
// name, a longer key's left out; the latest run is the highest.
func TestQAReports(t *testing.T) {
	e := NewReviewEnv(t)
	e.qaReport(t, 2, testkit.ArtifactsAt)
	e.oldDoc(t, "DEMO-7-qa-2.md", "# older copy\n")
	e.oldDoc(t, "DEMO-7-qa-1.md", "# DEMO-7 QA 1\n")
	e.oldDoc(t, "DEMO-7-qa-x.md", "# not a run\n")
	e.oldDoc(t, "DEMO-70-qa-9.md", "# another ticket's\n")
	got := qaReports(e.Srv.Cfg, "DEMO-7")
	slices.SortFunc(got, func(a, b qaReport) int { return a.run - b.run })
	if len(got) != 2 || got[0].run != 1 || got[1].run != 2 || !got[1].modified.Equal(testkit.ArtifactsAt) || latestQARun(got) != 2 {
		t.Errorf("DEMO-7's QA reports: %+v", got)
	}
	testkit.WriteFile(t, filepath.Join(e.docsDir, "nt-fix-brief.md"), "# Fix\n")
	testkit.WriteFile(t, filepath.Join(e.docsDir, "nt-fix-login-brief.md"), "# Fix the login\n")
	testkit.WriteFile(t, filepath.Join(e.docsDir, "nt-fix-qa-1.md"), "# nt-fix QA 1\n")
	testkit.WriteFile(t, filepath.Join(e.docsDir, "nt-fix-login-qa-4.md"), "# nt-fix-login QA 4\n")
	if got := latestQARun(qaReports(e.Srv.Cfg, "nt-fix")); got != 1 {
		t.Errorf("nt-fix's latest run: %d", got)
	}
	if got := latestQARun(qaReports(e.Srv.Cfg, "DEMO-9")); got != 0 {
		t.Errorf("a ticket without QA reports: %d", got)
	}
}
