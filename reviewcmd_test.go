//go:build darwin || linux

package main

import (
	"encoding/json"
	"net"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const reviewCmdPassword = "review-test-password-4c1e8b"

// reviewCmdRun is how a run of `workbench review` went: its exit code, what it printed on stdout,
// read as its JSON, and on stderr.
type reviewCmdRun struct {
	code   int
	out    reviewCmdOut
	raw    string
	errOut string
}

// serveReviews serves the review env's Workbench on a port of its own, which its config, written for
// the command, listens on, behind the server's guards, with a password.
func (e *reviewEnv) serveReviews(t *testing.T) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	e.srv.cfg.Listen, e.srv.cfg.Password, e.srv.cfg.Secret = l.Addr().String(), reviewCmdPassword, "review-test-secret"
	srv := httptest.NewUnstartedServer(e.srv.handler(e.mux))
	srv.Listener.Close()
	srv.Listener = l
	srv.Start()
	t.Cleanup(srv.Close)
	writeTestConfig(t, e.srv.cfg)
}

// reviewCmd runs `workbench review args…` as an agent does, its config the env's, stdin the text given;
// it never prints the password, and always prints one JSON object.
func reviewCmdIn(e *reviewEnv, t *testing.T, stdin string, args ...string) reviewCmdRun {
	t.Helper()
	var out, errOut strings.Builder
	env := map[string]string{agentConfigEnv: e.srv.cfg.path, "HOME": e.root}
	c := reviewCmd{getenv: func(k string) string { return env[k] }, in: strings.NewReader(stdin), out: &out, errOut: &errOut}
	r := reviewCmdRun{code: c.run(args), raw: out.String(), errOut: errOut.String()}
	if strings.Contains(r.raw+r.errOut, reviewCmdPassword) {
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
	e := newReviewEnv(t)
	e.serveReviews(t)
	e.plan(t, demoPlanName, demoPlan)
	users := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "The user's point."})
	comments := `[{"file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Log once."},
		{"kind": "doc", "doc": {"key": "DEMO-7", "name": "` + demoPlanName + `"}, "start": 3, "end": 3, "body": "Why?", "author": "reviewer"}]`
	r := reviewCmdIn(e, t, comments, filepath.Join(e.ws, "web"), "--comments", "-", "--submit", "--summary", "Two things.")
	path := filepath.Join(e.docs, "DEMO-7-feedback-1.md")
	if r.code != reviewExitOK || r.out.Workspace != e.ws || r.out.Key != "DEMO-7" || r.out.Author != "reviewer" || len(r.out.Created) != 2 ||
		r.out.Round != 1 || r.out.Feedback != path || r.out.Delivered == "" || r.out.Error != "" {
		t.Fatalf("a run: %+v\n%s", r, r.raw)
	}
	md := readText(t, path)
	for _, s := range []string{"Reviewer: reviewer (agent).", "Two things.", "Log once.", "Why?", "_By reviewer (agent)._"} {
		if !strings.Contains(md, s) {
			t.Errorf("the feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, "The user's point.") {
		t.Errorf("the agent's round carried the user's draft:\n%s", md)
	}
	v := e.get(t, e.ws)
	if rd := roundOf(t, v, 1); rd.Author != "reviewer" || !slices.Equal(rd.Comments, r.out.Created) {
		t.Errorf("the round: %+v", rd)
	}
	if got := commentOf(t, v, users.ID); got.Status != reviewDraft {
		t.Errorf("the user's draft: %+v", got)
	}

	// Nothing of the agent's left to send: --submit is refused, nothing sent.
	if r := reviewCmdIn(e, t, "", "DEMO-7", "--submit"); r.code != reviewExitRefused || !strings.Contains(r.out.Error, "reviewer has no draft comments") || r.out.Round != 0 {
		t.Errorf("--submit without drafts: %+v", r)
	}
	if v := e.get(t, e.ws); len(v.Rounds) != 1 {
		t.Errorf("rounds: %+v", v.Rounds)
	}
}

// A comment refused deletes those the run posted before it, and nothing is sent: the run says which
// element, and Workbench's reason.
func TestReviewCmdRollsBack(t *testing.T) {
	e := newReviewEnv(t)
	e.serveReviews(t)
	file := filepath.Join(e.root, "comments.json")
	writeFile(t, file, `[{"file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Fine."},
		{"file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Fine too."},
		{"file": "web/main.go", "side": "sideways", "start": 1, "end": 1, "body": "Refused."}]`)
	r := reviewCmdIn(e, t, "", "DEMO-7", "--comments", file, "--submit")
	if r.code != reviewExitRefused || r.out.Index == nil || *r.out.Index != 2 || !strings.Contains(r.out.Error, `bad side "sideways"`) ||
		len(r.out.Created) != 0 || r.out.Round != 0 || !strings.Contains(r.errOut, "--comments element 2") {
		t.Fatalf("a refused comment: %+v\n%s", r, r.raw)
	}
	if v := e.get(t, e.ws); len(v.Comments) != 0 || len(v.Rounds) != 0 {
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
	e := newReviewEnv(t)
	e.serveReviews(t)
	users := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "The user's."})
	linter := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "The linter's.", "author": "linter"})
	mine := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "old", "start": 6, "end": 6, "body": "Mine.", "author": "reviewer"})
	gone := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 1, "end": 1, "body": "Done.", "author": "reviewer"})
	e.update(t, map[string]any{"workspace": e.ws, "id": gone.ID, "status": "resolved"})

	r := reviewCmdIn(e, t, "", "DEMO-7", "--open")
	if r.code != reviewExitOK || r.out.Open == nil {
		t.Fatalf("--open: %+v", r)
	}
	byID := map[string]reviewCmdComment{}
	for _, c := range *r.out.Open {
		byID[c.ID] = c
	}
	if len(byID) != 3 || byID[users.ID].Author != "" || byID[linter.ID].Author != "linter" || byID[mine.ID] != (reviewCmdComment{ID: mine.ID,
		Author: "reviewer", Kind: "line", File: "web/main.go", Side: sideOld, Start: 6, End: 6, Status: reviewDraft, Body: "Mine."}) {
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
	if v := e.get(t, e.ws); commentOf(t, v, mine.ID).Status != reviewDraft || commentOf(t, v, users.ID).Status != reviewDraft {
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
	e := newReviewEnv(t)
	e.serveReviews(t)
	users := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "The user's."})
	linter := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "The linter's.", "author": "linter"})
	mine := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "old", "start": 6, "end": 6, "body": "Mine.", "author": "reviewer"})
	gone := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 1, "end": 1, "body": "Done.", "author": "reviewer"})
	e.update(t, map[string]any{"workspace": e.ws, "id": gone.ID, "status": "resolved"})
	other := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 2, "end": 2, "body": "More.", "author": "reviewer"})

	for _, ids := range []string{mine.ID + "," + users.ID, linter.ID, "nope"} {
		if r := reviewCmdIn(e, t, "", "DEMO-7", "--delete", ids); r.code != reviewExitRefused || len(r.out.Deleted) != 0 {
			t.Errorf("--delete %s: %+v", ids, r)
		}
	}
	if v := e.get(t, e.ws); len(v.Comments) != 5 {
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
	for _, c := range e.get(t, e.ws).Comments {
		left = append(left, c.ID)
	}
	if !slices.Equal(slices.Sorted(slices.Values(left)), slices.Sorted(slices.Values([]string{users.ID, linter.ID}))) {
		t.Errorf("left %v, want the user's and the linter's", left)
	}
}

// The command refuses bad input (1) and a setup it cannot work with (2) before it sends anything.
func TestReviewCmdRefusals(t *testing.T) {
	e := newReviewEnv(t)
	e.serveReviews(t)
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
		{[]string{"DEMO-7", "--comments", filepath.Join(e.root, "none.json")}, reviewExitRefused, "no such file"},
		{[]string{"DEMO-9"}, reviewExitSetup, "DEMO-9 has no workspace"},
		{[]string{e.root}, reviewExitSetup, "nor is it in a workspace of Workbench's"},
	} {
		if r := reviewCmdIn(e, t, "", tc.args...); r.code != tc.code || !strings.Contains(r.out.Error, tc.says) {
			t.Errorf("%q: %+v", tc.args, r)
		}
	}

	// A path in a project of no ticket names that project.
	writeFile(t, filepath.Join(e.proj, "sub", "x.md"), "x\n")
	if r := reviewCmdIn(e, t, "", filepath.Join(e.proj, "sub"), "--open"); r.code != reviewExitOK || r.out.Workspace != e.proj || r.out.Key != "" {
		t.Errorf("a project's path: %+v", r)
	}

	cfg := &config{Listen: e.srv.cfg.Listen, Password: "wrong-password", Secret: "s", SpacesDir: e.spaces, path: filepath.Join(e.root, "other", "config.json")}
	writeTestConfig(t, cfg)
	env := map[string]string{agentConfigEnv: cfg.path, "HOME": e.root}
	var out, errOut strings.Builder
	c := reviewCmd{getenv: func(k string) string { return env[k] }, in: strings.NewReader(""), out: &out, errOut: &errOut}
	if code := c.run([]string{"DEMO-7", "--open"}); code != reviewExitSetup || !strings.Contains(errOut.String(), "refused the password") ||
		strings.Contains(out.String()+errOut.String(), "wrong-password") {
		t.Errorf("a wrong password: %d %s %s", code, out.String(), errOut.String())
	}
	if err := os.Remove(cfg.path); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if code := c.run([]string{"--help"}); code != reviewExitOK || !strings.HasPrefix(out.String(), "usage: workbench review") {
		t.Errorf("--help: %d %s", code, out.String())
	}
}

// reviewSpace makes DEMO-7's review space in the env's spaces, review-demo-7, holding the worktree
// of acme/widget#7, widget-7, whose head changed main.go's sixth line since its fork, which its marker
// names; Workbench discovers it as a project, as it does every space. It answers the space's path.
func (e *reviewEnv) reviewSpace(t *testing.T) string {
	t.Helper()
	space := filepath.Join(e.spaces, "review-demo-7")
	repo := filepath.Join(space, "widget-7")
	writeFile(t, filepath.Join(repo, "main.go"), reviewBaseGo)
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "add", "-A")
	git(t, repo, "commit", "-q", "-m", "base")
	fork := revParse(t, repo, "HEAD")
	writeFile(t, filepath.Join(repo, "main.go"), reviewNewGo)
	git(t, repo, "commit", "-q", "-am", "the change")
	head := revParse(t, repo, "HEAD")
	mark, err := json.Marshal(askspaceMark{Kind: askspaceKindReview, Key: "DEMO-7", Title: "Review me", Created: "2026-11-01T09:00:00Z",
		PRs: []askspaceReviewPR{{URL: "https://github.com/acme/widget/pull/7", Repo: "acme/widget", Number: 7, Title: "Log it", State: "OPEN",
			Base: "origin/main", Fork: fork, Dir: "widget-7", Head: head}},
		Trees: []askspaceTree{{Name: "widget", Dir: "widget-7", Branch: "main", Head: head}}})
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(space, askspaceMarker), string(mark))
	e.srv.discover()
	if e.rv.projectAt(space) == nil {
		t.Fatalf("Workbench did not discover %s", space)
	}
	return space
}

// The reviewer of a review space leaves its findings by the space's path, or a path in a PR's
// worktree: they are the reviewer's drafts on lines of the PR's folder, new and old, the old side's
// anchor the fork's line; --open lists them beside the user's draft, and Submit to GitHub would post
// them all.
func TestReviewCmdReviewSpace(t *testing.T) {
	e := newReviewEnv(t)
	e.serveReviews(t)
	space := e.reviewSpace(t)
	users := e.comment(t, map[string]any{"workspace": space, "file": "widget-7/main.go", "side": "new", "start": 7, "end": 7, "body": "The user's."})
	comments := `[{"file": "widget-7/main.go", "side": "new", "start": 6, "end": 7, "body": "Blocking: this logs twice."},
		{"file": "widget-7/main.go", "side": "old", "start": 6, "end": 6, "body": "Why drop fmt?"}]`
	r := reviewCmdIn(e, t, comments, space, "--author", "reviewer", "--comments", "-", "--open")
	if r.code != reviewExitOK || r.out.Workspace != space || len(r.out.Created) != 2 || r.out.Open == nil || len(*r.out.Open) != 3 {
		t.Fatalf("a run on the space: %+v\n%s", r, r.raw)
	}
	v := e.get(t, space)
	newSide, oldSide := commentOf(t, v, r.out.Created[0]), commentOf(t, v, r.out.Created[1])
	if newSide.Author != "reviewer" || newSide.Status != reviewDraft || newSide.Round != 0 || newSide.File != "widget-7/main.go" ||
		newSide.Anchor != "\tslog.Info(\"hi\")\n\tslog.Info(\"bye\")" {
		t.Errorf("the new side's draft: %+v", newSide)
	}
	if oldSide.Author != "reviewer" || oldSide.Status != reviewDraft || oldSide.Side != sideOld || oldSide.Anchor != "\tfmt.Println(\"hi\")" {
		t.Errorf("the old side's draft: %+v", oldSide)
	}
	drafts, other := e.rv.spaceDrafts(space)
	for _, id := range append([]string{users.ID}, r.out.Created...) {
		if d, ok := drafts[id]; !ok || d.pr.Number != 7 || d.inRepo != "main.go" {
			t.Errorf("draft %s is not one Submit to GitHub posts: %+v, other %+v", id, d, other)
		}
	}

	r = reviewCmdIn(e, t, "", filepath.Join(space, "widget-7"), "--resolve", r.out.Created[1], "--open")
	if r.code != reviewExitOK || r.out.Workspace != space || len(r.out.Resolved) != 1 || len(*r.out.Open) != 2 {
		t.Errorf("a run from a PR's worktree: %+v\n%s", r, r.raw)
	}
}

// --round N --outcome keeps what came of a round with it, and --rounds lists every round with its
// outcome, as a conversation started for a later round reads them.
func TestReviewCmdRoundOutcome(t *testing.T) {
	e := newReviewEnv(t)
	e.serveReviews(t)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "One thing."}); res.Round != 1 {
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
	if got := (*r.out.Rounds)[0]; got.N != 1 || got.Verdict != verdictChanges || got.Summary != "One thing." || got.Outcome == nil ||
		got.Outcome.Text != strings.TrimSpace(outcome) || got.Outcome.At.IsZero() || !strings.HasSuffix(got.Feedback, "DEMO-7-feedback-1.md") {
		t.Errorf("round 1: %+v", got)
	}
	if got := roundOf(t, e.get(t, e.ws), 1).Outcome; got == nil || got.Text != strings.TrimSpace(outcome) {
		t.Errorf("the review keeps %+v", got)
	}

	for _, tc := range []struct {
		stdin string
		args  []string
		says  string
	}{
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
