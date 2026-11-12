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
func (e *reviewEnv) reviewCmd(t *testing.T, stdin string, args ...string) reviewCmdRun {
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
	r := e.reviewCmd(t, comments, filepath.Join(e.ws, "web"), "--comments", "-", "--submit", "--summary", "Two things.")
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
	if r := e.reviewCmd(t, "", "DEMO-7", "--submit"); r.code != reviewExitRefused || !strings.Contains(r.out.Error, "reviewer has no draft comments") || r.out.Round != 0 {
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
	r := e.reviewCmd(t, "", "DEMO-7", "--comments", file, "--submit")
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
		if r := e.reviewCmd(t, tc.comments, "DEMO-7", "--comments", "-"); r.code != reviewExitRefused || !strings.Contains(r.out.Error, tc.says) {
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

	r := e.reviewCmd(t, "", "DEMO-7", "--open")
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
		if r := e.reviewCmd(t, "", "DEMO-7", "--resolve", ids); r.code != reviewExitRefused || len(r.out.Resolved) != 0 {
			t.Errorf("--resolve %s: %+v", ids, r)
		}
	}
	if v := e.get(t, e.ws); commentOf(t, v, mine.ID).Status != reviewDraft || commentOf(t, v, users.ID).Status != reviewDraft {
		t.Errorf("resolved although refused: %+v", v.Comments)
	}
	if r := e.reviewCmd(t, "", "DEMO-7", "--resolve="+mine.ID, "--author", "reviewer"); r.code != reviewExitOK || !slices.Equal(r.out.Resolved, []string{mine.ID}) {
		t.Errorf("--resolve its own: %+v", r)
	}
	if r := e.reviewCmd(t, "", "DEMO-7", "--resolve", linter.ID, "--author=linter", "--open"); r.code != reviewExitOK || len(*r.out.Open) != 1 ||
		(*r.out.Open)[0].ID != users.ID {
		t.Errorf("--resolve as the linter, then --open: %+v", r)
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
		if r := e.reviewCmd(t, "", tc.args...); r.code != tc.code || !strings.Contains(r.out.Error, tc.says) {
			t.Errorf("%q: %+v", tc.args, r)
		}
	}

	// A path in a project of no ticket names that project.
	writeFile(t, filepath.Join(e.proj, "sub", "x.md"), "x\n")
	if r := e.reviewCmd(t, "", filepath.Join(e.proj, "sub"), "--open"); r.code != reviewExitOK || r.out.Workspace != e.proj || r.out.Key != "" {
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
