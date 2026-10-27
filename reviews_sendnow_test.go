//go:build darwin || linux

package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Claudes whose registry entry Claude left stale, read off their transcripts and screens, and Send
// Now typing into a claude at work.

// screenSockets numbers the private tmux servers of these tests, cbt-sn-<pid><n>.
var screenSockets atomic.Int32

// screenTerminals is terminals on a private tmux server of these tests.
func (e *reviewEnv) screenTerminals(t *testing.T) *tmuxCtl {
	t.Helper()
	tc, _ := e.terminalsOn(t, startReviewTmux(t, fmt.Sprintf("cbt-sn-%d%03d", os.Getpid(), screenSockets.Add(1))))
	return tc
}

// The terminal of a drawn session is wider than any line of testdata/screens, which tmux would wrap.
const drawnCols, drawnRows = 120, 40

// drawn starts a claude session whose program draws a screen of testdata/screens, then appends each
// line typed into it to the file it returns, registered in Claude's registry with status as Claude
// last rewrote it at (registerAt).
func (e *reviewEnv) drawn(t *testing.T, tc *tmuxCtl, name, ticket, workspace, screen, status string, at time.Time) (pid int, typed string) {
	t.Helper()
	path, err := filepath.Abs(filepath.Join("testdata", "screens", screen))
	if err != nil {
		t.Fatal(err)
	}
	typed = filepath.Join(e.root, name+".typed")
	pid = e.sessionSized(t, tc, name, ticket, workspace, drawnCols, drawnRows, "/bin/sh", "-c",
		`cat "$1"; while IFS= read -r line; do printf '%s\n' "$line" >> "$0"; done`, typed, path)
	if pid <= 0 {
		t.Fatalf("%s has no process", name)
	}
	lines := lastLines(readText(t, path), 1)
	pane := &tmuxPane{PaneID: mustTmux(t, tc, "list-panes", "-t", targetPane(name), "-F", "#{pane_id}")}
	if !eventually(5*time.Second, func() bool {
		shown, err := tc.capturePane(pane)
		return err == nil && strings.Contains(shown, strings.TrimSpace(lines[0]))
	}) {
		t.Fatalf("%s did not draw %s", name, screen)
	}
	e.registerAt(t, pid, status, at)
	return pid, typed
}

// registerAt registers pid in Claude's registry with status, as Claude last rewrote it at; the zero
// time leaves the entry without one.
func (e *reviewEnv) registerAt(t *testing.T, pid int, status string, at time.Time) {
	t.Helper()
	p := claudeProc{PID: pid, SessionID: reviewConv, ProcStart: procStartOf(t, pid), Kind: "interactive", Status: status,
		WaitingFor: map[string]string{claudeWaiting: "permission prompt"}[status]}
	if !at.IsZero() {
		p.StatusUpdatedAt = at.UnixMilli()
	}
	writeProc(t, e.srv.cfg.ClaudeSessionsDir, pid, p)
}

// turn writes the transcript of reviewConv: a turn prompted a minute before at that, at, calls tool
// (asks the user, for AskUserQuestion), or with tool "" ends for good, its turn_duration saying how
// many workflows it left running.
func (e *reviewEnv) turn(t *testing.T, at time.Time, tool string, workflows int) {
	t.Helper()
	stamp := func(before time.Duration) string { return at.Add(-before).UTC().Format(time.RFC3339Nano) }
	entries := []string{`{"type":"user","timestamp":"` + stamp(time.Minute) + `","message":{"role":"user","content":"Run the tests"}}`}
	if tool != "" {
		entries = append(entries, `{"type":"assistant","timestamp":"`+stamp(0)+`","message":{"id":"msg_1","role":"assistant","stop_reason":"tool_use",`+
			`"content":[{"type":"tool_use","id":"toolu_1","name":"`+tool+`"}]}}`)
	} else {
		entries = append(entries,
			`{"type":"assistant","timestamp":"`+stamp(time.Second)+`","message":{"id":"msg_1","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"Done."}]}}`,
			`{"type":"system","subtype":"stop_hook_summary","timestamp":"`+stamp(0)+`"}`,
			fmt.Sprintf(`{"type":"system","subtype":"turn_duration","timestamp":"%s","durationMs":60000,"pendingWorkflowCount":%d}`, stamp(0), workflows))
	}
	writeFile(t, filepath.Join(e.srv.cfg.claudeProjectsDir(), "-demo", reviewConv+".jsonl"), strings.Join(entries, "\n")+"\n")
}

func nothingTyped(t *testing.T, path, what string) {
	t.Helper()
	if data, _ := os.ReadFile(path); len(data) != 0 {
		t.Fatalf("%s: claude got %q", what, data)
	}
}

// A ticket's claude whose registry entry still says busy hours after Claude last rewrote it, its
// transcript showing a turn closed since and its terminal at the prompt, takes a round submitted for
// it: the round goes out as to an idle claude.
func TestReviewSubmitTypesIntoAStaleBusyClaude(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc := e.screenTerminals(t)
	_, typed := e.drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "idle.txt", claudeBusy, clock.now().Add(-21*time.Hour))
	e.turn(t, clock.now().Add(-time.Minute), "", 0)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if !res.OK || res.Queued || res.Delivered != submitTyped || res.Working || res.Session != "DEMO-7-claude" || res.Status != "implementing" {
		t.Fatalf("a round for a claude idle at its prompt, its registry entry stale: %+v", res)
	}
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
}

// A busy entry Claude last rewrote minutes ago is no sign of a stuck registry: a long turn leaves it
// so. A submit and the dispatcher leave the claude alone, whatever its screen shows, until its
// transcript shows a turn closed since with nothing left running and its screen agrees.
func TestReviewSubmitLeavesALongTurn(t *testing.T) {
	for _, tc := range []struct {
		name, screen, tool string
		workflows          int
	}{
		{"its turn running, a screen showing no sign of it", "idle.txt", "Bash", 0},
		{"its turn closed, workflows left running", "idle.txt", "", 2},
		{"its turn closed, another running on its screen", "busy-narrow.txt", "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs := captureSlog(t)
			e := newReviewEnv(t)
			clock := e.clock()
			terms := e.screenTerminals(t)
			_, typed := e.drawn(t, terms, "DEMO-7-claude", "DEMO-7", e.ws, tc.screen, claudeBusy, clock.now().Add(-3*time.Minute))
			e.turn(t, clock.now().Add(-time.Minute), tc.tool, tc.workflows)
			e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
			if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued || res.Conflict == nil ||
				res.Conflict.Reason != "busy" || res.Conflict.Detail != "claude is busy" {
				t.Fatalf("a submit: %+v", res)
			}
			clock.add(time.Minute)
			e.rv.dispatchOnce(context.Background())
			if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != "" || !r.queued() {
				t.Fatalf("the dispatcher sent round 1: %+v", r)
			}
			nothingTyped(t, typed, "a submit and the dispatcher")
			if strings.Contains(logs.String(), "claude registry looks stale") {
				t.Errorf("logged a stale entry: %s", logs)
			}
		})
	}
}

// Send Now types a queued round into a ticket's claude at work, its screen showing the turn: Claude
// Code runs it once the turn ends, which the answer says (working).
func TestReviewSendNowTypesIntoAWorkingClaude(t *testing.T) {
	e := newReviewEnv(t)
	tc := e.screenTerminals(t)
	_, typed := e.drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "busy.txt", claudeBusy, time.Now())
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" {
		t.Fatalf("a submit to a claude at work: %+v", res)
	}
	nothingTyped(t, typed, "a submit")
	code, res := e.deliver(t, map[string]any{"workspace": e.ws})
	if code != http.StatusOK || !res.OK || res.Queued || res.Delivered != submitTyped || !res.Working || res.Session != "DEMO-7-claude" ||
		res.Status != "implementing" || res.Round != 1 {
		t.Fatalf("Send Now to a claude at work: %d %+v", code, res)
	}
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != submitTyped || r.queued() {
		t.Errorf("round 1 after Send Now: %+v", r)
	}
}

// A queued round that the review_round operation cannot word as it goes out stays queued, saying why:
// Send Now answers the error (500), types nothing, and the round keeps it as its last error.
func TestReviewSendNowUnworded(t *testing.T) {
	e := newReviewEnv(t)
	tc := e.screenTerminals(t)
	_, typed := e.drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "busy.txt", claudeBusy, time.Now())
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued {
		t.Fatalf("a submit to a claude at work: %+v", res)
	}
	e.srv.cfg.Operations.ReviewRound = opValue{Text: "@prompts/review-round.md"}
	const why = "operations.review_round names @prompts/review-round.md, but there is no profile folder to hold it"
	rec := call(t, e.mux, "POST", "/api/reviews/deliver", map[string]any{"workspace": e.ws})
	if rec.Code != http.StatusInternalServerError || strings.TrimSpace(rec.Body.String()) != why {
		t.Errorf("Send Now of a round its operation cannot word: %d %s", rec.Code, rec.Body)
	}
	if r := roundOf(t, e.get(t, e.ws), 1); !r.queued() || r.Delivered != "" || r.LastError != why {
		t.Errorf("round 1 after it: %+v", r)
	}
	nothingTyped(t, typed, "Send Now of a round its operation cannot word")
}

// Send Now never types into a claude waiting for an answer: one Claude's registry says waits, and one
// at work by the registry whose screen shows a permission prompt, which the keys would answer.
func TestReviewSendNowRefusesAClaudeAsking(t *testing.T) {
	e := newReviewEnv(t)
	tc := e.screenTerminals(t)
	pid, typed := e.drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "permission.txt", claudeWaiting, time.Now())
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	for _, tc := range []struct{ status, detail string }{{claudeWaiting, "permission prompt"}, {claudeBusy, "it waits for input"}} {
		e.registerAt(t, pid, tc.status, time.Now())
		code, res := e.deliver(t, map[string]any{"workspace": e.ws})
		if code != http.StatusOK || res.OK || !res.Queued || res.Working || res.Conflict == nil || res.Conflict.Reason != "waiting" ||
			res.Conflict.Detail != tc.detail || res.Conflict.Name != "DEMO-7-claude" {
			t.Errorf("Send Now to a claude asking, %s by the registry: %d %+v", tc.status, code, res)
		}
	}
	nothingTyped(t, typed, "Send Now to a claude asking")
}

// A claude whose screen asks the user something takes no prompt even while Claude's registry says it
// is idle, the entry fresh or left stale: Enter would pick the focused answer.
func TestReviewSubmitRefusesAScreenAsking(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc := e.screenTerminals(t)
	pid, typed := e.drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "permission.txt", claudeIdle, clock.now().Add(-21*time.Hour))
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued || res.Conflict == nil ||
		res.Conflict.Reason != "waiting" || res.Conflict.Detail != "it waits for input" {
		t.Fatalf("a submit to a claude idle by a stale entry, a permission prompt on its screen: %+v", res)
	}
	e.registerAt(t, pid, claudeIdle, clock.now())
	if code, res := e.deliver(t, map[string]any{"workspace": e.ws}); code != http.StatusOK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "waiting" {
		t.Fatalf("Send Now to a claude idle by a fresh entry, a permission prompt on its screen: %d %+v", code, res)
	}
	clock.add(time.Minute)
	e.rv.dispatchOnce(context.Background())
	nothingTyped(t, typed, "a claude asking")
}

// A waiting entry stands while the transcript shows the question still open, however long the user
// takes: a question held back while the input box has a draft leaves the screen looking idle.
func TestReviewDispatcherLeavesAWaitingClaude(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc := e.screenTerminals(t)
	_, typed := e.drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "question-held.txt", claudeWaiting, clock.now())
	e.turn(t, clock.now(), "AskUserQuestion", 0)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued || res.Conflict == nil || res.Conflict.Reason != "waiting" {
		t.Fatalf("a submit to a claude asking: %+v", res)
	}
	clock.add(3 * time.Minute)
	e.rv.dispatchOnce(context.Background())
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != "" || !r.queued() {
		t.Fatalf("the dispatcher sent round 1 to a claude asking for 3 minutes: %+v", r)
	}
	nothingTyped(t, typed, "the dispatcher")
}

// The dispatcher holds a round back from a claude whose stale entry says busy, a turn closed since
// in its transcript, while its screen shows another turn running, and sends it once Claude says
// that turn ended.
func TestReviewDispatcherWaitsForABusyScreen(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc := e.screenTerminals(t)
	pid, typed := e.drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "busy.txt", claudeBusy, clock.now().Add(-10*time.Minute))
	e.turn(t, clock.now().Add(-time.Minute), "", 0)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || res.Conflict.Detail != "claude is busy" {
		t.Fatalf("a submit to a claude whose screen shows its turn: %+v", res)
	}
	ctx := context.Background()
	clock.add(time.Minute)
	e.rv.dispatchOnce(ctx)
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != "" || r.QueuedAt.IsZero() {
		t.Fatalf("the dispatcher sent round 1 into a turn: %+v", r)
	}
	nothingTyped(t, typed, "the dispatcher")
	e.registerAt(t, pid, claudeIdle, clock.now())
	e.rv.dispatchOnce(ctx)
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != submitTyped {
		t.Fatalf("round 1 once the turn ended: %+v", r)
	}
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
}

// Outside a ticket Send Now types into the workspace's idle claude terminal before one at work, and
// into one at work, its turn on its screen, when none is idle; one whose screen shows neither its turn
// nor its prompt is passed over.
func TestReviewSendNowOutsideATicket(t *testing.T) {
	e := newReviewEnv(t)
	tc := e.screenTerminals(t)
	_, typed1 := e.drawn(t, tc, "proj-1", "", e.proj, "busy.txt", claudeBusy, time.Now())
	pid2, typed2 := e.drawn(t, tc, "proj-2", "", e.proj, "shell.txt", claudeBusy, time.Now())
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why?"})
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"}); !res.Queued {
		t.Fatalf("round 1 while both claudes work: %+v", res)
	}
	code, res := e.deliver(t, map[string]any{"workspace": e.proj})
	if code != http.StatusOK || !res.OK || res.Delivered != submitTyped || !res.Working || res.Session != "proj-1" {
		t.Fatalf("Send Now with no claude idle: %d %+v", code, res)
	}
	if got := typedLines(t, typed1, 1); got[0] != res.Prompt {
		t.Errorf("proj-1 got %q", got[0])
	}
	nothingTyped(t, typed2, "round 1")

	e.registerAt(t, pid2, claudeIdle, time.Now())
	inputLogOf(e.srv).note("proj-2", e.rv.now()) // a submit passes over a terminal typed into just now
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 4, "end": 4, "body": "And this?"})
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"}); !res.Queued || res.Round != 2 {
		t.Fatalf("round 2 while proj-2 was typed into: %+v", res)
	}
	code, res = e.deliver(t, map[string]any{"workspace": e.proj})
	if code != http.StatusOK || !res.OK || res.Working || res.Session != "proj-2" || res.Round != 2 {
		t.Fatalf("Send Now with proj-2 idle: %d %+v", code, res)
	}
	if got := typedLines(t, typed2, 1); got[0] != res.Prompt || !strings.Contains(got[0], "-feedback-2.md") {
		t.Errorf("proj-2 got %q", got[0])
	}
}
