//go:build darwin || linux

package review

import (
	"context"
	"net/http"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// helperTeam gives the review's conversation a turn that ended while its teammates designer and
// reviewer still work (the team fixture's lead and those two members), and returns a func ending
// their turns.
func (e *ReviewEnv) helperTeam(t *testing.T) (end func()) {
	t.Helper()
	conv := filepath.Join(e.Srv.Cfg.ClaudeProjectsDir, "-conv")
	testkit.WriteFile(t, filepath.Join(conv, testkit.ReviewConv+".jsonl"), testkit.ReadText(t, testkit.FixtureTranscript("team.jsonl")))
	src, sub := testkit.FixtureTranscript(filepath.Join("team", "subagents")), filepath.Join(conv, testkit.ReviewConv, "subagents")
	members := map[string]string{"designer": "agent-adesigner-0123456789abcdef", "reviewer": "agent-areviewer-2123456789abcdef"}
	for _, m := range members {
		for _, ext := range []string{".jsonl", ".meta.json"} {
			testkit.WriteFile(t, filepath.Join(sub, m+ext), testkit.ReadText(t, filepath.Join(src, m+ext)))
		}
	}
	return func() {
		for _, m := range members {
			testkit.AppendTranscript(t, filepath.Join(sub, m+".jsonl"), `{"isSidechain":true,"type":"assistant","uuid":"end","timestamp":"2026-10-20T09:20:00.000Z","message":{"id":"msg_end","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"Done."}]}}`+"\n")
		}
	}
}

// An approval to a claude whose turn ended while its teammates still work is queued, as one to a
// claude at work is, naming them; it goes by itself once they end (bg-hold-approve).
func TestReviewApprovalWaitsForHelpers(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	end := e.helperTeam(t)

	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve"})
	if res.OK || !res.Queued || res.Delivered != deliveredNone || res.Conflict == nil || res.Conflict.Reason != tickettool.ReasonHelpers ||
		res.Conflict.Detail != "2 helpers still running: designer, reviewer" || res.Conflict.Name != "DEMO-7-claude" {
		t.Fatalf("approving while 2 teammates work: %+v %+v", res, res.Conflict)
	}
	e.Rv.dispatchOnce(context.Background())
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != "" || r.QueuedAt.IsZero() || r.LastError != "" || r.Attempts != 0 {
		t.Fatalf("the approval while they still work: %+v", r)
	}

	end()
	e.Rv.dispatchOnce(context.Background())
	if got := testkit.TypedLines(t, typed, 1); got[0] != approvedDemo7 {
		t.Errorf("claude got %q", got[0])
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != tickettool.SubmitTyped || r.Queued() {
		t.Errorf("the approval once they ended: %+v", r)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A background shell holds nothing: a claude idle with one takes an approval at once.
func TestReviewApprovalPastABackgroundShell(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeShell)
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve"})
	if !res.OK || res.Queued || res.Delivered != tickettool.SubmitTyped || res.Conflict != nil {
		t.Fatalf("approving past a background shell: %+v", res)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != approvedDemo7 {
		t.Errorf("claude got %q", got[0])
	}
}

// Send Now does not wait for the helpers.
func TestReviewSendNowPastHelpers(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.helperTeam(t)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued || res.Conflict == nil || res.Conflict.Reason != tickettool.ReasonHelpers {
		t.Fatalf("a round while 2 teammates work: %+v", res)
	}
	code, res := e.deliver(t, map[string]any{"workspace": e.WS, "round": 1})
	if code != http.StatusOK || !res.OK || res.Delivered != tickettool.SubmitTyped || res.Queued {
		t.Fatalf("Send Now: %d %+v", code, res)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
}

// Approve anyway (bghold-escape) goes while helpers still work: a hung or crashed one cannot lock
// Approve for good. The round keeps that it goes past them.
func TestReviewApproveAnywayPastHelpers(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.helperTeam(t)

	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve", "pastHelpers": true})
	if !res.OK || res.Queued || res.Delivered != tickettool.SubmitTyped || res.Conflict != nil {
		t.Fatalf("approving anyway while 2 teammates work: %+v %+v", res, res.Conflict)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != approvedDemo7 {
		t.Errorf("claude got %q", got[0])
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); !r.PastHelpers || r.Delivered != tickettool.SubmitTyped {
		t.Errorf("the round approved anyway: %+v", r)
	}
}

// Approve anyway still waits for a turn at work, as any approval does; once that turn ends the
// dispatcher sends it, not waiting for the helpers the turn left running.
func TestReviewApproveAnywayWaitsForATurn(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	e.helperTeam(t)

	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve", "pastHelpers": true})
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" {
		t.Fatalf("approving anyway while the agent is at work: %+v %+v", res, res.Conflict)
	}
	e.Register(t, pid, terminal.ClaudeIdle)
	e.Rv.dispatchOnce(context.Background())
	if got := testkit.TypedLines(t, typed, 1); got[0] != approvedDemo7 {
		t.Errorf("claude got %q", got[0])
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != tickettool.SubmitTyped || r.Queued() {
		t.Errorf("the approval once its turn ended, helpers still listed: %+v", r)
	}
}

// Helpers of a claude process that is gone hold nothing (bghold-escape): after a crash or a restart
// the conversation's claude runs anew, and the teammates its last turn left were the old process's.
func TestReviewApprovalPastADeadProcessHelpers(t *testing.T) {
	e := NewReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.helperTeam(t)
	e.restarted(t, pid)

	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "approve"})
	if !res.OK || res.Queued || res.Delivered != tickettool.SubmitTyped || res.Conflict != nil {
		t.Fatalf("approving with the helpers of a process gone: %+v %+v", res, res.Conflict)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != approvedDemo7 {
		t.Errorf("claude got %q", got[0])
	}
}

// restarted registers the claude of pid as started now, after its conversation's last turn ended in
// a process before it.
func (e *ReviewEnv) restarted(t *testing.T, pid int) {
	t.Helper()
	ledger.WriteProc(t, e.Srv.Cfg.ClaudeSessionsDir, pid, ledger.ClaudeProc{PID: pid, SessionID: testkit.ReviewConv, ProcStart: testkit.ProcStartOf(t, pid),
		StartedAt: time.Now().UnixMilli(), Kind: "interactive", Status: terminal.ClaudeIdle})
}
