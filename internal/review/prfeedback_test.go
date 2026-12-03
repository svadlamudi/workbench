//go:build darwin || linux

package review

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// What is left being reviewed passes over rounds of PR feedback, which cover none of the changes.
func TestReviewRestPassesOverPRFeedback(t *testing.T) {
	set := &changeSet{repos: []string{"", "worker", "web"}, files: map[string]string{"worker/api.go": "worker", "web/main.go": "web"}}
	r := &Review{Rounds: []ReviewRound{
		{N: 1, Verdict: journal.VerdictChanges, Scope: &reviewScope{Repos: []string{"web"}}},
		{N: 2, Verdict: journal.VerdictChanges, PRFeedback: []string{"PRRT_web_1"}},
	}}
	if got := r.rest(&reviewScope{Repos: []string{"worker"}}, set); len(got) != 0 {
		t.Errorf("rest = %q", got)
	}
	if c := r.clone(); &c.Rounds[1].PRFeedback[0] == &r.Rounds[1].PRFeedback[0] {
		t.Error("a clone shares a round's PR feedback")
	}
}

// Send to agent writes the unresolved feedback of others as a review round's file and types its
// prompt into the ticket's idle session, which then moves the ticket as a round asking for changes
// does.
func TestReviewSendsPRFeedback(t *testing.T) {
	e := NewReviewEnv(t)
	gh := e.prFeedbackTicket(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.Save(t, "demo-7", filepath.Join(e.WS, "web", "main.go"), "package main\n\nfunc main() { run() }\n")
	rec := testkit.Call(t, e.Mux, "GET", "/api/prs/workspace?"+url.Values{"ws": {e.WS}}.Encode(), nil)
	if got := testkit.Decode[github.PRWorkspace](t, rec); got.Session != "DEMO-7-claude" || len(got.PRs) != 2 {
		t.Errorf("the session Send to agent goes to: %+v", got)
	}

	res := e.sendPRFeedback(t, map[string]any{"workspace": e.WS, "cols": 100, "rows": 30})
	path := filepath.Join(e.Docs, "DEMO-7-feedback-1.md")
	want := "DEMO-7 review feedback, round 1 (from GitHub: 8 comments on web#12 and worker#7): read " + path +
		" and address every comment in code (research, implement, QA as /ticket does), keep the reviewer's own edits, " +
		"and write nothing to GitHub: no reply, comment, review, reaction, resolve, label, or PR title or body edit " +
		"(not even the gh pr edit /ticket asks for), which the user does; then update the hand-off with a \"Review round 1\" section " +
		"answering each comment and set the ticket awaiting-review again."
	if !res.OK || res.Round != 1 || res.Feedback != path || res.Delivered != tickettool.SubmitTyped || res.Session != "DEMO-7-claude" || res.Status != "implementing" ||
		res.Prompt != want || res.Items != 8 || res.Skipped == nil || len(res.Skipped) != 0 || res.Queued {
		t.Fatalf("sent: %+v\nwant the prompt %q", res, want)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q", got[0])
	}
	md := testkit.ReadText(t, path)
	for _, s := range []string{"# Review feedback, round 1 — DEMO-7 (from GitHub)\n", "Workspace: `" + e.WS + "`", "## example/worker#7 — DEMO-7: Serve the export\n",
		"### web/web/app.js:3\n", "### web/web/gone.js:7\n\n_The file is not in this workspace._\n", "> Could this ship behind a flag?\n",
		"## Reviewer edits\n\nThe reviewer changed these files directly: keep those edits.\n\n- web/main.go\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("the feedback lacks %q:\n%s", s, md)
		}
	}
	for _, s := range []string{"Nit: name it run.", "Deploy preview ready.", "PTAL", "Looks reasonable so far."} {
		if strings.Contains(md, s) {
			t.Errorf("the feedback has %q:\n%s", s, md)
		}
	}
	v := e.Get(t, e.WS)
	r := RoundOf(t, v, 1)
	if v.Round != 2 || r.Verdict != journal.VerdictChanges || r.Feedback != path || r.Delivered != tickettool.SubmitTyped || len(r.Comments) != 0 || r.Prompt != want ||
		!slices.Equal(r.PRFeedback, []string{"PRRT_web_1", "PRRT_web_2", "PRRT_web_4", "PRR_web_2", "IC_web_1", "PRRT_worker_1", "PRRT_worker_2", "PRR_worker_1"}) {
		t.Errorf("the round: %+v", r)
	}
	if !slices.Equal(v.Edited, []string{"web/main.go"}) {
		t.Errorf("the reviewer's edits wait for a round of their own: %q", v.Edited)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing", "set DEMO-7 next address review round 1"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	if n := gh.Calls(); n != 2 {
		t.Errorf("%d gh calls", n)
	}
}

// Send to agent with prs reads those PRs' feedback alone, and sends theirs only.
func TestReviewSendsOnePRsFeedback(t *testing.T) {
	e := NewReviewEnv(t)
	gh := e.prFeedbackTicket(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	res := e.sendPRFeedback(t, map[string]any{"workspace": e.WS, "prs": []string{strings.ToUpper(testkit.PRWorker[:5]) + testkit.PRWorker[5:]}, "cols": 100, "rows": 30})
	if !res.OK || res.Items != 3 || !strings.Contains(res.Prompt, "3 comments on worker#7)") {
		t.Fatalf("sent: %+v", res)
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); !slices.Equal(r.PRFeedback, []string{"PRRT_worker_1", "PRRT_worker_2", "PRR_worker_1"}) {
		t.Errorf("the round: %+v", r)
	}
	if gh.Calls() != 1 || gh.Asked[0] != testkit.PRWorker {
		t.Errorf("gh read %q", gh.Asked)
	}
}

// A round of PR feedback the agent cannot take is queued as any round is, Send Now sends it, and one
// sent while it waits queues behind it; picked items go, those resolved or unknown are skipped.
func TestReviewQueuesPRFeedback(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	e.prFeedbackTicket(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	res := e.sendPRFeedback(t, map[string]any{"workspace": e.WS, "ids": []string{"PRRT_web_2", "PRRT_web_3", "PRRT_nope"}})
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || res.Round != 1 || res.Items != 1 ||
		!slices.Equal(res.Skipped, []string{"PRRT_web_3", "PRRT_nope"}) || res.Session != "DEMO-7-claude" {
		t.Fatalf("to a busy claude: %+v", res)
	}
	if md := testkit.ReadText(t, res.Feedback); !strings.Contains(md, "This loop runs twice.") || strings.Contains(md, "Use a constant") {
		t.Errorf("round 1 sends what was picked:\n%s", md)
	}
	second := e.sendPRFeedback(t, map[string]any{"workspace": e.WS})
	if second.OK || !second.Queued || second.Round != 2 || !slices.Equal(second.Ahead, []int{1}) || second.Conflict == nil || second.Conflict.Reason != "queued" {
		t.Fatalf("behind round 1: %+v", second)
	}
	if s := e.Rv.Summary(e.WS); s == nil || !slices.Equal(s.Queued, []int{1, 2}) {
		t.Errorf("summary = %+v", s)
	}
	e.Register(t, pid, terminal.ClaudeIdle)
	code, sent := e.deliver(t, map[string]any{"workspace": e.WS})
	if code != http.StatusOK || !sent.OK || sent.Round != 1 || sent.Delivered != tickettool.SubmitTyped || sent.Prompt != res.Prompt {
		t.Fatalf("Send Now: %d %+v", code, sent)
	}
	clock.Add(31 * time.Second)
	e.Rv.dispatchOnce(context.Background())
	if got := testkit.TypedLines(t, typed, 2); got[0] != res.Prompt || got[1] != second.Prompt {
		t.Errorf("claude got %q", got)
	}
}

func TestReviewPRFeedbackRefusals(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	github.PROpsOf(e.Srv).Now = clock.Now
	gh := e.prFeedbackTicket(t)
	for _, tc := range []struct {
		name string
		body map[string]any
		code int
	}{
		{"a workspace of no ticket", map[string]any{"workspace": e.Proj}, http.StatusBadRequest},
		{"no workspace", map[string]any{"workspace": e.Root}, http.StatusBadRequest},
		{"a bad id", map[string]any{"workspace": e.WS, "ids": []string{"PRRT x"}}, http.StatusBadRequest},
		{"too many ids", map[string]any{"workspace": e.WS, "ids": slices.Repeat([]string{"PRRT_web_1"}, github.MaxFeedbackSend+1)}, http.StatusBadRequest},
		{"only resolved items", map[string]any{"workspace": e.WS, "ids": []string{"PRRT_web_3", "IC_web_2"}}, http.StatusBadRequest},
		{"a PR the workspace does not list", map[string]any{"workspace": e.WS, "prs": []string{"https://github.com/example/web/pull/99"}}, http.StatusBadRequest},
		{"too many PRs", map[string]any{"workspace": e.WS, "prs": slices.Repeat([]string{testkit.PRWeb}, github.MaxWorkspacePRs+1)}, http.StatusBadRequest},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", tc.body); rec.Code != tc.code {
			t.Errorf("%s: %d %s, want %d", tc.name, rec.Code, rec.Body, tc.code)
		}
	}
	gh.Answer(testkit.PRWeb, testkit.InboxAnswer{Stderr: "sh: gh: command not found", Err: errors.New("exit status 127")})
	gh.Answer(testkit.PRWorker, testkit.InboxAnswer{Stderr: "sh: gh: command not found", Err: errors.New("exit status 127")})
	clock.Add(github.PRTTL)
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", map[string]any{"workspace": e.WS})
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "gh is not installed") {
		t.Errorf("gh failing for every PR: %d %s", rec.Code, rec.Body)
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-7.json"), `{"key": "DEMO-7", "title": "Review me", "status": "implementing"}`+"\n")
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", map[string]any{"workspace": e.WS}); rec.Code != http.StatusBadRequest ||
		!strings.Contains(rec.Body.String(), "DEMO-7 has no pull requests") {
		t.Errorf("a ticket without PRs: %d %s", rec.Code, rec.Body)
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 {
		t.Errorf("a refused send recorded a round: %+v", v.Rounds)
	}
	req := httptest.NewRequest("POST", "/api/reviews/pr-feedback", strings.NewReader(`{"workspace": "`+e.WS+`"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("from another site: %d", rec.Code)
	}
}

// While GitHub is off, GET /api/prs/workspace names a workspace's PRs still, as it reads no GitHub,
// while GET /api/prs/feedback and Send to agent answer 503 saying so, gh running for nothing and no
// round recorded.
func TestPRFeedbackGitHubOff(t *testing.T) {
	e := NewReviewEnv(t)
	gh := e.prFeedbackTicket(t)
	e.Srv.Cfg.Tools = &config.ToolsFound{Twg: true}
	rec := testkit.Call(t, e.Mux, "GET", "/api/prs/workspace?"+url.Values{"ws": {e.WS}}.Encode(), nil)
	if got := testkit.Decode[github.PRWorkspace](t, rec); rec.Code != http.StatusOK || !slices.Equal(got.PRs, []string{testkit.PRWeb, testkit.PRWorker}) {
		t.Errorf("the workspace's PRs: %d %+v", rec.Code, got)
	}
	for _, rec := range []*httptest.ResponseRecorder{
		testkit.Call(t, e.Mux, "GET", "/api/prs/feedback?"+url.Values{"ws": {e.WS}}.Encode(), nil),
		testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", map[string]any{"workspace": e.WS}),
	} {
		if rec.Code != http.StatusServiceUnavailable || strings.TrimSpace(rec.Body.String()) != github.ErrGitHubOff.Error() {
			t.Errorf("GitHub off: %d %s", rec.Code, rec.Body)
		}
	}
	if n := gh.Calls(); n != 0 {
		t.Errorf("gh ran %d times", n)
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 {
		t.Errorf("a round was recorded: %+v", v.Rounds)
	}
}

// Send to agent whose pr_feedback operation cannot word its message is refused (500) before the round's
// file is written: no round is recorded.
func TestReviewPRFeedbackUnworded(t *testing.T) {
	e := NewReviewEnv(t)
	e.prFeedbackTicket(t)
	e.Srv.Cfg.Operations.PRFeedback = config.OpValue{Text: "@prompts/pr-feedback.md"}
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", map[string]any{"workspace": e.WS})
	if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "operations.pr_feedback names @prompts/pr-feedback.md") {
		t.Errorf("a round its operation cannot word: %d %s", rec.Code, rec.Body)
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 {
		t.Errorf("a round was recorded: %+v", v.Rounds)
	}
	if names := fsx.DirNames(e.Docs); len(names) != 0 {
		t.Errorf("files were written: %q", names)
	}
}

// A PR gh cannot read keeps Send to agent from sending what it may hold: every unresolved comment of
// others, or a comment picked that the PRs read do not have. Those picked on the PRs read go.
func TestReviewPRFeedbackWithAPRUnread(t *testing.T) {
	e := NewReviewEnv(t)
	gh := e.prFeedbackTicket(t)
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	gh.Answer(testkit.PRWorker, testkit.InboxAnswer{Stderr: "error connecting to api.github.com", Err: errors.New("exit status 1")})
	for _, body := range []map[string]any{{"workspace": e.WS}, {"workspace": e.WS, "ids": []string{"PRRT_web_1", "PRRT_worker_1"}}} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", body)
		if want := "gh could not read the feedback of example/worker#7: error connecting to api.github.com: nothing was sent"; rec.Code != http.StatusBadGateway ||
			strings.TrimSpace(rec.Body.String()) != want {
			t.Errorf("%v: %d %s, want 502 %q", body["ids"], rec.Code, rec.Body, want)
		}
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 || len(fsx.DirNames(e.Docs)) != 0 {
		t.Fatalf("a refused send recorded %+v, wrote %q", v.Rounds, fsx.DirNames(e.Docs))
	}
	res := e.sendPRFeedback(t, map[string]any{"workspace": e.WS, "ids": []string{"PRRT_web_1", "PRRT_web_3"}})
	if res.Round != 1 || res.Items != 1 || !slices.Equal(res.Skipped, []string{"PRRT_web_3"}) {
		t.Errorf("the comments picked on web#12: %+v", res)
	}
}

// A retry of Send to agent whose try failed after the round was recorded sends that round again, as
// a retry of Submit Review… does: no second round, file or prompt of the same comments.
func TestReviewPRFeedbackRetrySendsTheSameRound(t *testing.T) {
	e := NewReviewEnv(t)
	e.prFeedbackTicket(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	ids := []string{"PRRT_web_1", "PRRT_web_2"}
	real := tc.Bin
	tc.Bin = failingTmux(t, e, real, "list-panes")
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", map[string]any{"workspace": e.WS, "ids": ids})
	tc.Bin = real
	if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "gone: boom") {
		t.Fatalf("a send while tmux fails: %d %s", rec.Code, rec.Body)
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != "" || r.QueuedAt.IsZero() || r.Attempts != 1 {
		t.Fatalf("round 1 after the failed try: %+v", r)
	}
	res := e.sendPRFeedback(t, map[string]any{"workspace": e.WS, "ids": ids})
	if !res.OK || res.Round != 1 || res.Delivered != tickettool.SubmitTyped || res.Items != 2 || res.Queued {
		t.Fatalf("the retry: %+v", res)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got)
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 1 || v.Round != 2 || !slices.Equal(fsx.DirNames(e.Docs), []string{"DEMO-7-feedback-1.md"}) {
		t.Errorf("after the retry: rounds %+v, the space's docs folder %q", v.Rounds, fsx.DirNames(e.Docs))
	}
	more := e.sendPRFeedback(t, map[string]any{"workspace": e.WS, "ids": ids})
	if more.Round != 2 || !slices.Equal(RoundOf(t, e.Get(t, e.WS), 2).PRFeedback, ids) {
		t.Errorf("sent again once round 1 reached the agent: %+v", more)
	}
}

// A submit while a round of PR feedback waits in the queue sends the reviewer's open comments in a
// round of its own behind it: GitHub's round is not the review's round to send again.
func TestReviewSubmitBehindAPRFeedbackRound(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, _ := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	c := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	if first := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !first.OK || first.Round != 1 {
		t.Fatalf("round 1: %+v", first)
	}
	testkit.PRLedger(t, e.Tickets, e.WS, keys.StatusImplementing)
	gh := testkit.NewFeedbackGH(t)
	github.PROpsOf(e.Srv).Run = gh.Run
	e.Register(t, pid, terminal.ClaudeBusy)
	if pr := e.sendPRFeedback(t, map[string]any{"workspace": e.WS, "ids": []string{"PRRT_web_1"}}); !pr.Queued || pr.Round != 2 {
		t.Fatalf("round 2, from GitHub: %+v", pr)
	}
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	if res.Round != 3 || !res.Queued || !slices.Equal(res.Ahead, []int{2}) {
		t.Fatalf("the submit behind round 2: %+v", res)
	}
	if r := RoundOf(t, e.Get(t, e.WS), 3); !slices.Equal(r.Comments, []string{c.ID}) || r.FromGitHub() {
		t.Errorf("round 3: %+v", r)
	}
}
