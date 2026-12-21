//go:build darwin || linux

package cli

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// reviewCmdRun is how a run of `workbench review` went: its exit code, what it printed on stdout,
// read as its JSON, and on stderr.
type reviewCmdRun struct {
	code   int
	out    reviewCmdOut
	raw    string
	errOut string
}

// reviewCmd runs `workbench review args…` as an agent does, its config the env's, stdin the text given;
// it never prints the password, and always prints one JSON object.
func reviewCmdIn(e *review.ReviewEnv, t *testing.T, stdin string, args ...string) reviewCmdRun {
	t.Helper()
	var out, errOut strings.Builder
	env := map[string]string{configpkg.AgentConfigEnv: e.Srv.Cfg.Path, "HOME": e.Root}
	c := reviewCmd{getenv: func(k string) string { return env[k] }, in: strings.NewReader(stdin), out: &out, errOut: &errOut}
	r := reviewCmdRun{code: c.run(args), raw: out.String(), errOut: errOut.String()}
	if strings.Contains(r.raw+r.errOut, testkit.ReviewCmdPassword) {
		t.Errorf("it printed the password: %+v", r)
	}
	if err := json.Unmarshal([]byte(r.raw), &r.out); err != nil {
		t.Fatalf("stdout is no JSON object: %v\n%s", err, r.raw)
	}
	return r
}

// The command posts an agent's comments of every kind and sends them as the agent's round, named by
// the ticket's key or a path in its workspace; the round's file names the agent.
func TestReviewCmdCommentsAndSubmit(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	e.Plan(t, testkit.DemoPlanName, testkit.DemoPlan)
	users := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "The user's point."})
	comments := `[{"file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Log once."},
		{"kind": "doc", "doc": {"key": "DEMO-7", "name": "` + testkit.DemoPlanName + `"}, "start": 3, "end": 3, "body": "Why?", "author": "reviewer"}]`
	r := reviewCmdIn(e, t, comments, filepath.Join(e.WS, "web"), "--comments", "-", "--submit", "--summary", "Two things.")
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	if r.code != reviewExitOK || r.out.Workspace != e.WS || r.out.Key != "DEMO-7" || r.out.Author != "reviewer" || len(r.out.Created) != 2 ||
		r.out.Round != 1 || r.out.Feedback != path || r.out.Delivered == "" || r.out.Error != "" {
		t.Fatalf("a run: %+v\n%s", r, r.raw)
	}
	md := testkit.ReadText(t, path)
	for _, s := range []string{"Reviewer: reviewer (agent).", "Two things.", "Log once.", "Why?", "_By reviewer (agent)._"} {
		if !strings.Contains(md, s) {
			t.Errorf("the feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, "The user's point.") {
		t.Errorf("the agent's round carried the user's draft:\n%s", md)
	}
	v := e.Get(t, e.WS)
	if rd := review.RoundOf(t, v, 1); rd.Author != "reviewer" || !slices.Equal(rd.Comments, r.out.Created) {
		t.Errorf("the round: %+v", rd)
	}
	if got := review.CommentOf(t, v, users.ID); got.Status != review.ReviewDraft {
		t.Errorf("the user's draft: %+v", got)
	}

	// Nothing of the agent's left to send: --submit is refused, nothing sent.
	if r := reviewCmdIn(e, t, "", "DEMO-7", "--submit"); r.code != reviewExitRefused || !strings.Contains(r.out.Error, "reviewer has no draft comments") || r.out.Round != 0 {
		t.Errorf("--submit without drafts: %+v", r)
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 1 {
		t.Errorf("rounds: %+v", v.Rounds)
	}
}

// A comment refused deletes those the run posted before it, and nothing is sent: the run says which
// element, and Workbench's reason.
func TestReviewCmdRollsBack(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	file := filepath.Join(e.Root, "comments.json")
	testkit.WriteFile(t, file, `[{"file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Fine."},
		{"file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Fine too."},
		{"file": "web/main.go", "side": "sideways", "start": 1, "end": 1, "body": "Refused."}]`)
	r := reviewCmdIn(e, t, "", "DEMO-7", "--comments", file, "--submit")
	if r.code != reviewExitRefused || r.out.Index == nil || *r.out.Index != 2 || !strings.Contains(r.out.Error, `bad side "sideways"`) ||
		len(r.out.Created) != 0 || r.out.Round != 0 || !strings.Contains(r.errOut, "--comments element 2") {
		t.Fatalf("a refused comment: %+v\n%s", r, r.raw)
	}
	if v := e.Get(t, e.WS); len(v.Comments) != 0 || len(v.Rounds) != 0 {
		t.Errorf("left behind: %+v", v)
	}

	for _, tc := range []struct{ name, comments, says string }{
		{"no array", `{"file": "a"}`, "no JSON array"},
		{"no object", `[1]`, "element 0 is no JSON object"},
		{"another author", `[{"body": "x", "author": "linter"}]`, "--author sets it"},
		{"a workspace", `[{"body": "x", "workspace": "/elsewhere"}]`, "names a workspace"},
	} {
		if r := reviewCmdIn(e, t, tc.comments, "DEMO-7", "--comments", "-"); r.code != reviewExitRefused || !strings.Contains(r.out.Error, tc.says) {
			t.Errorf("%s: %+v", tc.name, r)
		}
	}
}

// --open lists the comments not resolved, every author's; --resolve resolves the author's own alone,
// refusing all of them when it names another's.
func TestReviewCmdOpenAndResolve(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	users := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "The user's."})
	linter := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "The linter's.", "author": "linter"})
	mine := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "old", "start": 6, "end": 6, "body": "Mine.", "author": "reviewer"})
	gone := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 1, "end": 1, "body": "Done.", "author": "reviewer"})
	e.Update(t, map[string]any{"workspace": e.WS, "id": gone.ID, "status": "resolved"})

	r := reviewCmdIn(e, t, "", "DEMO-7", "--open")
	if r.code != reviewExitOK || r.out.Open == nil {
		t.Fatalf("--open: %+v", r)
	}
	byID := map[string]reviewCmdComment{}
	for _, c := range *r.out.Open {
		byID[c.ID] = c
	}
	if len(byID) != 3 || byID[users.ID].Author != "" || byID[linter.ID].Author != "linter" || byID[mine.ID] != (reviewCmdComment{ID: mine.ID,
		Author: "reviewer", Kind: "line", File: "web/main.go", Side: github.SideOld, Start: 6, End: 6, Status: review.ReviewDraft, Body: "Mine."}) {
		t.Errorf("open: %+v", *r.out.Open)
	}
	if !strings.Contains(r.raw, `"author": ""`) {
		t.Errorf("the user's comment names no author: %s", r.raw)
	}

	for _, ids := range []string{mine.ID + "," + users.ID, linter.ID, "nope"} {
		if r := reviewCmdIn(e, t, "", "DEMO-7", "--resolve", ids); r.code != reviewExitRefused || len(r.out.Resolved) != 0 {
			t.Errorf("--resolve %s: %+v", ids, r)
		}
	}
	if v := e.Get(t, e.WS); review.CommentOf(t, v, mine.ID).Status != review.ReviewDraft || review.CommentOf(t, v, users.ID).Status != review.ReviewDraft {
		t.Errorf("resolved although refused: %+v", v.Comments)
	}
	if r := reviewCmdIn(e, t, "", "DEMO-7", "--resolve="+mine.ID, "--author", "reviewer"); r.code != reviewExitOK || !slices.Equal(r.out.Resolved, []string{mine.ID}) {
		t.Errorf("--resolve its own: %+v", r)
	}
	if r := reviewCmdIn(e, t, "", "DEMO-7", "--resolve", linter.ID, "--author=linter", "--open"); r.code != reviewExitOK || len(*r.out.Open) != 1 ||
		(*r.out.Open)[0].ID != users.ID {
		t.Errorf("--resolve as the linter, then --open: %+v", r)
	}
}

// --delete deletes the author's own comments alone, refusing all of them when it names another's;
// --delete all takes every one of the author's, open or resolved, and leaves the others'.
func TestReviewCmdDelete(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	users := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "The user's."})
	linter := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "The linter's.", "author": "linter"})
	mine := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "old", "start": 6, "end": 6, "body": "Mine.", "author": "reviewer"})
	gone := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 1, "end": 1, "body": "Done.", "author": "reviewer"})
	e.Update(t, map[string]any{"workspace": e.WS, "id": gone.ID, "status": "resolved"})
	other := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 2, "end": 2, "body": "More.", "author": "reviewer"})

	for _, ids := range []string{mine.ID + "," + users.ID, linter.ID, "nope"} {
		if r := reviewCmdIn(e, t, "", "DEMO-7", "--delete", ids); r.code != reviewExitRefused || len(r.out.Deleted) != 0 {
			t.Errorf("--delete %s: %+v", ids, r)
		}
	}
	if v := e.Get(t, e.WS); len(v.Comments) != 5 {
		t.Errorf("deleted although refused: %+v", v.Comments)
	}
	if r := reviewCmdIn(e, t, "", "DEMO-7", "--delete="+other.ID); r.code != reviewExitOK || !slices.Equal(r.out.Deleted, []string{other.ID}) {
		t.Errorf("--delete its own: %+v", r)
	}
	r := reviewCmdIn(e, t, "", "DEMO-7", "--delete", "all")
	if deleted := slices.Sorted(slices.Values(r.out.Deleted)); r.code != reviewExitOK || !slices.Equal(deleted, slices.Sorted(slices.Values([]string{mine.ID, gone.ID}))) {
		t.Errorf("--delete all: %+v", r)
	}
	var left []string
	for _, c := range e.Get(t, e.WS).Comments {
		left = append(left, c.ID)
	}
	if !slices.Equal(slices.Sorted(slices.Values(left)), slices.Sorted(slices.Values([]string{users.ID, linter.ID}))) {
		t.Errorf("left %v, want the user's and the linter's", left)
	}
}

// The command refuses bad input (1) and a setup it cannot work with (2) before it sends anything.
func TestReviewCmdRefusals(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	for _, tc := range []struct {
		args []string
		code int
		says string
	}{
		{nil, reviewExitRefused, "name the workspace"},
		{[]string{"DEMO-7", "--author", "Bad Name"}, reviewExitRefused, "bad --author"},
		{[]string{"DEMO-7", "--summary", "x"}, reviewExitRefused, "a summary goes with --submit"},
		{[]string{"DEMO-7", "--submit", "--summary", "x", "--summary-file", "f"}, reviewExitRefused, "not both"},
		{[]string{"DEMO-7", "--approve"}, reviewExitRefused, "unknown option --approve"},
		{[]string{"DEMO-7", "--comments", filepath.Join(e.Root, "none.json")}, reviewExitRefused, "no such file"},
		{[]string{"DEMO-9"}, reviewExitSetup, "DEMO-9 has no workspace"},
		{[]string{e.Root}, reviewExitSetup, "nor is it in a workspace of Workbench's"},
	} {
		if r := reviewCmdIn(e, t, "", tc.args...); r.code != tc.code || !strings.Contains(r.out.Error, tc.says) {
			t.Errorf("%q: %+v", tc.args, r)
		}
	}

	// A path in a project of no ticket names that project.
	testkit.WriteFile(t, filepath.Join(e.Proj, "sub", "x.md"), "x\n")
	if r := reviewCmdIn(e, t, "", filepath.Join(e.Proj, "sub"), "--open"); r.code != reviewExitOK || r.out.Workspace != e.Proj || r.out.Key != "" {
		t.Errorf("a project's path: %+v", r)
	}

	cfg := &configpkg.Config{Listen: e.Srv.Cfg.Listen, Password: "wrong-password", Secret: "s", SpacesDir: e.Spaces, Path: filepath.Join(e.Root, "other", "config.json")}
	configpkg.WriteTestConfig(t, cfg)
	env := map[string]string{configpkg.AgentConfigEnv: cfg.Path, "HOME": e.Root}
	var out, errOut strings.Builder
	c := reviewCmd{getenv: func(k string) string { return env[k] }, in: strings.NewReader(""), out: &out, errOut: &errOut}
	if code := c.run([]string{"DEMO-7", "--open"}); code != reviewExitSetup || !strings.Contains(errOut.String(), "refused the password") ||
		strings.Contains(out.String()+errOut.String(), "wrong-password") {
		t.Errorf("a wrong password: %d %s %s", code, out.String(), errOut.String())
	}
	if err := os.Remove(cfg.Path); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if code := c.run([]string{"--help"}); code != reviewExitOK || !strings.HasPrefix(out.String(), "usage: workbench review") {
		t.Errorf("--help: %d %s", code, out.String())
	}
}

// The reviewer of a review space leaves its findings by the space's path, or a path in a PR's
// worktree: they are the reviewer's drafts on lines of the PR's folder, new and old, the old side's
// anchor the fork's line; --open lists them beside the user's draft, and Submit to GitHub would post
// them all.
func TestReviewCmdReviewSpace(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	space := e.ReviewSpace(t)
	users := e.Comment(t, map[string]any{"workspace": space, "file": "widget-7/main.go", "side": "new", "start": 7, "end": 7, "body": "The user's."})
	comments := `[{"file": "widget-7/main.go", "side": "new", "start": 6, "end": 7, "body": "Blocking: this logs twice."},
		{"file": "widget-7/main.go", "side": "old", "start": 6, "end": 6, "body": "Why drop fmt?"}]`
	r := reviewCmdIn(e, t, comments, space, "--author", "reviewer", "--comments", "-", "--open")
	if r.code != reviewExitOK || r.out.Workspace != space || len(r.out.Created) != 2 || r.out.Open == nil || len(*r.out.Open) != 3 {
		t.Fatalf("a run on the space: %+v\n%s", r, r.raw)
	}
	v := e.Get(t, space)
	newSide, oldSide := review.CommentOf(t, v, r.out.Created[0]), review.CommentOf(t, v, r.out.Created[1])
	if newSide.Author != "reviewer" || newSide.Status != review.ReviewDraft || newSide.Round != 0 || newSide.File != "widget-7/main.go" ||
		newSide.Anchor != "\tslog.Info(\"hi\")\n\tslog.Info(\"bye\")" {
		t.Errorf("the new side's draft: %+v", newSide)
	}
	if oldSide.Author != "reviewer" || oldSide.Status != review.ReviewDraft || oldSide.Side != github.SideOld || oldSide.Anchor != "\tfmt.Println(\"hi\")" {
		t.Errorf("the old side's draft: %+v", oldSide)
	}
	drafts, other := e.Rv.SpaceDrafts(space)
	for _, id := range append([]string{users.ID}, r.out.Created...) {
		if d, ok := drafts[id]; !ok || d.PR.Number != 7 || d.InRepo != "main.go" {
			t.Errorf("draft %s is not one Submit to GitHub posts: %+v, other %+v", id, d, other)
		}
	}

	if rr := reviewCmdIn(e, t, "", space, "--rereview"); rr.code != reviewExitOK || !strings.Contains(string(rr.out.Rereview), `"threads"`) {
		t.Errorf("--rereview: %+v\n%s", rr, rr.raw)
	}

	r = reviewCmdIn(e, t, "", filepath.Join(space, "widget-7"), "--resolve", r.out.Created[1], "--open")
	if r.code != reviewExitOK || r.out.Workspace != space || len(r.out.Resolved) != 1 || len(*r.out.Open) != 2 {
		t.Errorf("a run from a PR's worktree: %+v\n%s", r, r.raw)
	}
}

// --round N --outcome keeps what came of a round with it, and --rounds lists every round with its
// outcome, as a conversation started for a later round reads them.
func TestReviewCmdRoundOutcome(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes", "summary": "One thing."}); res.Round != 1 {
		t.Fatalf("submit: %+v", res)
	}

	outcome := "- web/main.go:6: changed the greeting.\n"
	if r := reviewCmdIn(e, t, outcome, "DEMO-7", "--round", "1", "--outcome", "-"); r.code != reviewExitOK || r.out.Outcome != 1 {
		t.Fatalf("--outcome: %+v", r)
	}
	r := reviewCmdIn(e, t, "", "DEMO-7", "--rounds")
	if r.code != reviewExitOK || r.out.Rounds == nil || len(*r.out.Rounds) != 1 {
		t.Fatalf("--rounds: %+v", r)
	}
	if got := (*r.out.Rounds)[0]; got.N != 1 || got.Verdict != journal.VerdictChanges || got.Summary != "One thing." || got.Outcome == nil ||
		got.Outcome.Text != strings.TrimSpace(outcome) || got.Outcome.At.IsZero() || !strings.HasSuffix(got.Feedback, "DEMO-7-feedback-1.md") {
		t.Errorf("round 1: %+v", got)
	}
	if got := review.RoundOf(t, e.Get(t, e.WS), 1).Outcome; got == nil || got.Text != strings.TrimSpace(outcome) {
		t.Errorf("the review keeps %+v", got)
	}

	results := `[{"name":"go test","state":"fail","summary":"41 passed · 1 failed","took":"14s","output":"--- FAIL: TestExportEmpty\n"},{"name":"QA","kind":"qa","state":"pass"}]`
	if r := reviewCmdIn(e, t, results, "DEMO-7", "--round", "1", "--results", "-"); r.code != reviewExitOK || r.out.Results != 2 {
		t.Fatalf("--results: %+v", r)
	}
	kept := review.RoundOf(t, e.Get(t, e.WS), 1).Outcome
	if kept == nil || kept.Text != strings.TrimSpace(outcome) || len(kept.Results) != 2 {
		t.Fatalf("results alone keep the note and the results: %+v", kept)
	}
	if got, want := kept.Results[0], (review.RoundResult{Name: "go test", State: "fail", Summary: "41 passed · 1 failed", Took: "14s", Output: "--- FAIL: TestExportEmpty"}); got != want {
		t.Errorf("the first result %+v, want %+v", got, want)
	}
	if r := reviewCmdIn(e, t, "Second note.", "DEMO-7", "--round", "1", "--outcome", "-"); r.code != reviewExitOK {
		t.Fatalf("--outcome again: %+v", r)
	}
	if got := review.RoundOf(t, e.Get(t, e.WS), 1).Outcome; got.Text != "Second note." || len(got.Results) != 2 {
		t.Errorf("a note alone keeps the results: %+v", got)
	}
	outcome = "Second note."

	for _, tc := range []struct {
		stdin string
		args  []string
		says  string
	}{
		{`[{"name":"go test","state":"green"}]`, []string{"--round", "1", "--results", "-"}, "is not one of pass, fail, run"},
		{`[{"state":"pass"}]`, []string{"--round", "1", "--results", "-"}, "has no name"},
		{`[{"name":"x","state":"pass","kind":"lint"}]`, []string{"--round", "1", "--results", "-"}, "is not one of test, qa, ci"},
		{"x", []string{"--rereview-note", "-"}, "no review was posted"},
		{outcome, []string{"--round", "2", "--outcome", "-"}, "no round 2"},
		{"  \n", []string{"--round", "1", "--outcome", "-"}, "the outcome is empty"},
		{"", []string{"--round", "1"}, "--round and --outcome go together"},
		{"", []string{"--outcome", "-"}, "--round and --outcome go together"},
		{"", []string{"--round", "x", "--outcome", "-"}, "bad --round"},
		{"", []string{"--round", "1", "--outcome", "-", "--comments", "-"}, "cannot both read stdin"},
	} {
		if r := reviewCmdIn(e, t, tc.stdin, append([]string{"DEMO-7"}, tc.args...)...); r.code != reviewExitRefused || !strings.Contains(r.out.Error, tc.says) {
			t.Errorf("%q: %+v", tc.args, r)
		}
	}
}

func TestRoundHeadSaysTheOutcomeHeadOnOneLine(t *testing.T) {
	cases := []struct {
		name string
		out  *review.RoundOutcome
		want string
	}{
		{name: "no outcome", out: nil, want: ""},
		{name: "an outcome written before the head existed", out: &review.RoundOutcome{Text: "## Round 1\n\nLogged once."}, want: ""},
		{
			name: "the summary, the checks, the QA verdict and the commits",
			out: &review.RoundOutcome{Text: "x", Summary: "Logged once; the web test fails", Commits: "1a2b3c4..5d6e7f8", Results: []review.RoundResult{
				{Name: "go test", Kind: "test", State: "pass", Summary: "12 passed"},
				{Name: "vitest", Kind: "test", State: "fail", Summary: "logs once (main.test.ts)"},
				{Name: "build", Kind: "ci", State: "run"},
				{Name: "QA", Kind: "qa", State: "fail", Summary: "the log shows twice"},
			}},
			want: "Logged once; the web test fails · checks: go test pass (12 passed), vitest fail (logs once (main.test.ts)), build run · QA: fail (the log shows twice) · commits: 1a2b3c4..5d6e7f8",
		},
		{name: "checks alone", out: &review.RoundOutcome{Results: []review.RoundResult{{Name: "go test", State: "pass"}}}, want: "checks: go test pass"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := roundHead(c.out); got != c.want {
				t.Errorf("roundHead = %q, want %q", got, c.want)
			}
		})
	}
	rounds := roundList(review.ReviewView{Rounds: []review.ReviewRound{{N: 1, Outcome: &review.RoundOutcome{Summary: "Done", Commits: "a..b"}}, {N: 2}}})
	if len(rounds) != 2 || rounds[0].Head != "Done · commits: a..b" || rounds[1].Head != "" {
		t.Errorf("--rounds lists %+v", rounds)
	}
}
