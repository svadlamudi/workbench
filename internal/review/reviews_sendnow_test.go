//go:build darwin || linux

package review

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// A ticket's claude whose registry entry still says busy hours after Claude last rewrote it, its
// transcript showing a turn closed since and its terminal at the prompt, takes a round submitted for
// it: the round goes out as to an idle claude.
func TestReviewSubmitTypesIntoAStaleBusyClaude(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc := e.ScreenTerminals(t)
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeBusy, clock.Now().Add(-21*time.Hour))
	e.turn(t, clock.Now().Add(-time.Minute), "", 0)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	if !res.OK || res.Queued || res.Delivered != tickettool.SubmitTyped || res.Working || res.Session != "DEMO-7-claude" || res.Status != "implementing" {
		t.Fatalf("a round for a claude idle at its prompt, its registry entry stale: %+v", res)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != res.Prompt {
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
			logs := testkit.CaptureSlog(t)
			e := NewReviewEnv(t)
			clock := e.Clock()
			terms := e.ScreenTerminals(t)
			_, typed := e.Drawn(t, terms, "DEMO-7-claude", "DEMO-7", e.WS, tc.screen, terminal.ClaudeBusy, clock.Now().Add(-3*time.Minute))
			e.turn(t, clock.Now().Add(-time.Minute), tc.tool, tc.workflows)
			e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
			if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued || res.Conflict == nil ||
				res.Conflict.Reason != "busy" || res.Conflict.Detail != "claude is busy" {
				t.Fatalf("a submit: %+v", res)
			}
			clock.Add(time.Minute)
			e.Rv.dispatchOnce(context.Background())
			if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != "" || !r.Queued() {
				t.Fatalf("the dispatcher sent round 1: %+v", r)
			}
			testkit.NothingTyped(t, typed, "a submit and the dispatcher")
			if strings.Contains(logs.String(), "claude registry looks stale") {
				t.Errorf("logged a stale entry: %s", logs)
			}
		})
	}
}

// Send Now types a queued round into a ticket's claude at work, its screen showing the turn: Claude
// Code runs it once the turn ends, which the answer says (working).
func TestReviewSendNowTypesIntoAWorkingClaude(t *testing.T) {
	e := NewReviewEnv(t)
	tc := e.ScreenTerminals(t)
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "busy.txt", terminal.ClaudeBusy, time.Now())
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" {
		t.Fatalf("a submit to a claude at work: %+v", res)
	}
	testkit.NothingTyped(t, typed, "a submit")
	code, res := e.deliver(t, map[string]any{"workspace": e.WS})
	if code != http.StatusOK || !res.OK || res.Queued || res.Delivered != tickettool.SubmitTyped || !res.Working || res.Session != "DEMO-7-claude" ||
		res.Status != "implementing" || res.Round != 1 {
		t.Fatalf("Send Now to a claude at work: %d %+v", code, res)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != tickettool.SubmitTyped || r.Queued() {
		t.Errorf("round 1 after Send Now: %+v", r)
	}
}

// A queued round that the review_round operation cannot word as it goes out stays queued, saying why:
// Send Now answers the error (500), types nothing, and the round keeps it as its last error.
func TestReviewSendNowUnworded(t *testing.T) {
	e := NewReviewEnv(t)
	tc := e.ScreenTerminals(t)
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "busy.txt", terminal.ClaudeBusy, time.Now())
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued {
		t.Fatalf("a submit to a claude at work: %+v", res)
	}
	e.Srv.Cfg.Operations.ReviewRound = config.OpValue{Text: "@prompts/review-round.md"}
	const why = "operations.review_round names @prompts/review-round.md, but there is no profile folder to hold it"
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/deliver", map[string]any{"workspace": e.WS})
	if rec.Code != http.StatusInternalServerError || strings.TrimSpace(rec.Body.String()) != why {
		t.Errorf("Send Now of a round its operation cannot word: %d %s", rec.Code, rec.Body)
	}
	if r := RoundOf(t, e.Get(t, e.WS), 1); !r.Queued() || r.Delivered != "" || r.LastError != why {
		t.Errorf("round 1 after it: %+v", r)
	}
	testkit.NothingTyped(t, typed, "Send Now of a round its operation cannot word")
}

// Send Now never types into a claude waiting for an answer: one Claude's registry says waits, and one
// at work by the registry whose screen shows a permission prompt, which the keys would answer.
func TestReviewSendNowRefusesAClaudeAsking(t *testing.T) {
	e := NewReviewEnv(t)
	tc := e.ScreenTerminals(t)
	pid, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, time.Now())
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	for _, tc := range []struct{ status, detail string }{{terminal.ClaudeWaiting, "permission prompt"}, {terminal.ClaudeBusy, "it waits for input"}} {
		e.registerAt(t, pid, tc.status, time.Now())
		code, res := e.deliver(t, map[string]any{"workspace": e.WS})
		if code != http.StatusOK || res.OK || !res.Queued || res.Working || res.Conflict == nil || res.Conflict.Reason != "waiting" ||
			res.Conflict.Detail != tc.detail || res.Conflict.Name != "DEMO-7-claude" {
			t.Errorf("Send Now to a claude asking, %s by the registry: %d %+v", tc.status, code, res)
		}
	}
	testkit.NothingTyped(t, typed, "Send Now to a claude asking")
}

// A claude whose screen asks the user something takes no prompt even while Claude's registry says it
// is idle, the entry fresh or left stale: Enter would pick the focused answer.
func TestReviewSubmitRefusesAScreenAsking(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc := e.ScreenTerminals(t)
	pid, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeIdle, clock.Now().Add(-21*time.Hour))
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued || res.Conflict == nil ||
		res.Conflict.Reason != "waiting" || res.Conflict.Detail != "it waits for input" {
		t.Fatalf("a submit to a claude idle by a stale entry, a permission prompt on its screen: %+v", res)
	}
	e.registerAt(t, pid, terminal.ClaudeIdle, clock.Now())
	if code, res := e.deliver(t, map[string]any{"workspace": e.WS}); code != http.StatusOK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "waiting" {
		t.Fatalf("Send Now to a claude idle by a fresh entry, a permission prompt on its screen: %d %+v", code, res)
	}
	clock.Add(time.Minute)
	e.Rv.dispatchOnce(context.Background())
	testkit.NothingTyped(t, typed, "a claude asking")
}

// A waiting entry stands while the transcript shows the question still open, however long the user
// takes: a question held back while the input box has a draft leaves the screen looking idle.
func TestReviewDispatcherLeavesAWaitingClaude(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc := e.ScreenTerminals(t)
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "question-held.txt", terminal.ClaudeWaiting, clock.Now())
	e.turn(t, clock.Now(), "AskUserQuestion", 0)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued || res.Conflict == nil || res.Conflict.Reason != "waiting" {
		t.Fatalf("a submit to a claude asking: %+v", res)
	}
	clock.Add(3 * time.Minute)
	e.Rv.dispatchOnce(context.Background())
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != "" || !r.Queued() {
		t.Fatalf("the dispatcher sent round 1 to a claude asking for 3 minutes: %+v", r)
	}
	testkit.NothingTyped(t, typed, "the dispatcher")
}

// The dispatcher holds a round back from a claude whose stale entry says busy, a turn closed since
// in its transcript, while its screen shows another turn running, and sends it once Claude says
// that turn ended.
func TestReviewDispatcherWaitsForABusyScreen(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc := e.ScreenTerminals(t)
	pid, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "busy.txt", terminal.ClaudeBusy, clock.Now().Add(-10*time.Minute))
	e.turn(t, clock.Now().Add(-time.Minute), "", 0)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	if !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || res.Conflict.Detail != "claude is busy" {
		t.Fatalf("a submit to a claude whose screen shows its turn: %+v", res)
	}
	ctx := context.Background()
	clock.Add(time.Minute)
	e.Rv.dispatchOnce(ctx)
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != "" || r.QueuedAt.IsZero() {
		t.Fatalf("the dispatcher sent round 1 into a turn: %+v", r)
	}
	testkit.NothingTyped(t, typed, "the dispatcher")
	e.registerAt(t, pid, terminal.ClaudeIdle, clock.Now())
	e.Rv.dispatchOnce(ctx)
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != tickettool.SubmitTyped {
		t.Fatalf("round 1 once the turn ended: %+v", r)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
}

// Outside a ticket Send Now types into the workspace's idle claude terminal before one at work, and
// into one at work, its turn on its screen, when none is idle; one whose screen shows neither its turn
// nor its prompt is passed over.
func TestReviewSendNowOutsideATicket(t *testing.T) {
	e := NewReviewEnv(t)
	tc := e.ScreenTerminals(t)
	_, typed1 := e.Drawn(t, tc, "proj-1", "", e.Proj, "busy.txt", terminal.ClaudeBusy, time.Now())
	pid2, typed2 := e.Drawn(t, tc, "proj-2", "", e.Proj, "shell.txt", terminal.ClaudeBusy, time.Now())
	e.Comment(t, map[string]any{"workspace": e.Proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why?"})
	if res := e.Submit(t, map[string]any{"workspace": e.Proj, "verdict": "changes"}); !res.Queued {
		t.Fatalf("round 1 while both claudes work: %+v", res)
	}
	code, res := e.deliver(t, map[string]any{"workspace": e.Proj})
	if code != http.StatusOK || !res.OK || res.Delivered != tickettool.SubmitTyped || !res.Working || res.Session != "proj-1" {
		t.Fatalf("Send Now with no claude idle: %d %+v", code, res)
	}
	if got := testkit.TypedLines(t, typed1, 1); got[0] != res.Prompt {
		t.Errorf("proj-1 got %q", got[0])
	}
	testkit.NothingTyped(t, typed2, "round 1")

	e.registerAt(t, pid2, terminal.ClaudeIdle, time.Now())
	terminal.InputLogOf(e.Srv).Note("proj-2", e.Rv.Now()) // a submit passes over a terminal typed into just now
	e.Comment(t, map[string]any{"workspace": e.Proj, "file": "notes.md", "side": "new", "start": 4, "end": 4, "body": "And this?"})
	if res := e.Submit(t, map[string]any{"workspace": e.Proj, "verdict": "changes"}); !res.Queued || res.Round != 2 {
		t.Fatalf("round 2 while proj-2 was typed into: %+v", res)
	}
	code, res = e.deliver(t, map[string]any{"workspace": e.Proj})
	if code != http.StatusOK || !res.OK || res.Working || res.Session != "proj-2" || res.Round != 2 {
		t.Fatalf("Send Now with proj-2 idle: %d %+v", code, res)
	}
	if got := testkit.TypedLines(t, typed2, 1); got[0] != res.Prompt || !strings.Contains(got[0], "-feedback-2.md") {
		t.Errorf("proj-2 got %q", got[0])
	}
}
