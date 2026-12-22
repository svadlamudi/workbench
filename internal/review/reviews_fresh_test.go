package review

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

func freshRoundsOn(e *ReviewEnv) {
	on := true
	e.Srv.Cfg.FreshRounds = &on
}

// launchedArgs waits for the claude stand-in of the terminals to record the arguments it ran with.
func launchedArgs(t *testing.T, record string) string {
	t.Helper()
	var data []byte
	if !testkit.Eventually(5*time.Second, func() bool { data, _ = os.ReadFile(record); return len(data) > 0 }) {
		t.Fatal("no claude started")
	}
	return string(data)
}

// assertFreshLaunch checks a claude started on a new conversation opened on the ticket's skill with
// the round's prompt, never resuming ReviewConv.
func assertFreshLaunch(t *testing.T, cfg *configpkg.Config, args, prompt string) {
	t.Helper()
	lines := strings.Split(args, "\n")
	if lines[0] != "--session-id" || lines[1] == testkit.ReviewConv || !slices.Contains(lines, "DEMO-7-claude") || slices.Contains(lines, "--resume") {
		t.Errorf("claude ran with %q", lines)
	}
	if want := "/ticket DEMO-7\n\n" + configpkg.FreshRoundNote(cfg.WorkbenchCommand(), "DEMO-7", 1) + "\n\n" + prompt; !strings.Contains(args, want) {
		t.Errorf("claude was opened with %q, want %q", args, want)
	}
}

func TestFreshRoundRespawnsAnIdleClaude(t *testing.T) {
	e := NewReviewEnv(t)
	freshRoundsOn(e)
	tc, record := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	e.turn(t, time.Now(), "", 0)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})

	res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
	if !res.OK || res.Delivered != tickettool.SubmitStarted || res.Session != "DEMO-7-claude" {
		t.Fatalf("submit: %+v", res)
	}
	assertFreshLaunch(t, e.Srv.Cfg, launchedArgs(t, record), res.Prompt)
	testkit.NothingTyped(t, typed, "the old conversation")
	if id := terminal.MustTmux(t, tc, "show-options", "-v", "-t", terminal.TargetPane("DEMO-7-claude"), "@cb_claude_session"); id == testkit.ReviewConv || id == "" {
		t.Errorf("the pane still follows conversation %q", id)
	}
}

// A round never stops what an idle claude still runs: with a background shell going, it goes to the
// conversation the ticket has, as without fresh_rounds; with a background workflow going, it waits
// for the workflow (bg-hold-approve) and starts no claude of its own.
func TestFreshRoundKeepsAConversationWithBackgroundWork(t *testing.T) {
	t.Run("workflow", func(t *testing.T) {
		e := NewReviewEnv(t)
		freshRoundsOn(e)
		term, record := e.partialTerminals(t)
		_, typed := e.Listener(t, term, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
		e.turn(t, time.Now(), "", 1)
		e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})

		res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
		if !res.Queued || res.Conflict == nil || res.Conflict.Reason != tickettool.ReasonHelpers {
			t.Fatalf("submit: %+v", res)
		}
		testkit.NothingTyped(t, typed, "a round held for the workflow")
		if _, err := os.Stat(record); !os.IsNotExist(err) {
			t.Errorf("a new claude started: %v", err)
		}
	})
	for _, tc := range []struct {
		name      string
		status    string
		workflows int
	}{
		{"shell", terminal.ClaudeShell, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := NewReviewEnv(t)
			freshRoundsOn(e)
			term, record := e.partialTerminals(t)
			_, typed := e.Listener(t, term, "DEMO-7-claude", "DEMO-7", e.WS, tc.status)
			e.turn(t, time.Now(), "", tc.workflows)
			e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})

			res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"})
			if !res.OK || res.Delivered != tickettool.SubmitTyped {
				t.Fatalf("submit: %+v", res)
			}
			if got := testkit.TypedLines(t, typed, 1); got[0] != res.Prompt {
				t.Errorf("claude got %q", got[0])
			}
			if _, err := os.Stat(record); !os.IsNotExist(err) {
				t.Errorf("a new claude started: %v", err)
			}
		})
	}
}

// The dispatcher starts a round's own conversation for a ticket whose claude exited, in place of
// resuming the one it had.
func TestFreshRoundStartsInPlaceOfAResume(t *testing.T) {
	e := NewReviewEnv(t)
	freshRoundsOn(e)
	clock := e.Clock()
	tc, record := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeBusy)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.Queued {
		t.Fatalf("queued: %+v", res)
	}
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	conv := filepath.Join(e.Root, "conv")
	testkit.WriteFile(t, filepath.Join(e.Srv.Cfg.ClaudeProjectsDir, "-conv", testkit.ReviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+testkit.ReviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	e.Session(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "/bin/sh", "-c", "exit 0")
	if !testkit.Eventually(5*time.Second, func() bool {
		return terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane("DEMO-7-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}

	clock.Add(e.Rv.every)
	e.Rv.dispatchOnce(context.Background())
	r := RoundOf(t, e.Get(t, e.WS), 1)
	if r.Delivered != tickettool.SubmitStarted {
		t.Fatalf("an exited claude: %+v", r)
	}
	assertFreshLaunch(t, e.Srv.Cfg, launchedArgs(t, record), r.Prompt)
	if cwd := terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane("DEMO-7-claude"), "#{pane_current_path}"); cwd != conv {
		t.Errorf("claude runs in %s, want the conversation's %s", cwd, conv)
	}
}

func TestFreshRoundPrompt(t *testing.T) {
	on, off := true, false
	for _, tc := range []struct {
		name   string
		fresh  *bool
		ticket configpkg.OpValue
		want   string
	}{
		{"off by default", nil, configpkg.OpValue{Text: "/ticket"}, ""},
		{"off", &off, configpkg.OpValue{Text: "/ticket"}, ""},
		{"a skill", &on, configpkg.OpValue{Text: "/ticket"}, "/ticket K-1\n\n" + configpkg.FreshRoundNote("", "K-1", 2) + "\n\nK-1 review feedback, round 2."},
		{"no skill", &on, configpkg.OpValue{Text: "Work on {key}."}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := &configpkg.Config{FreshRounds: tc.fresh, Operations: &configpkg.OperationsConfig{Ticket: tc.ticket}}
			got, ok := c.FreshRoundPrompt("K-1", 2, "K-1 review feedback, round 2.")
			if got != tc.want || ok != (tc.want != "") {
				t.Errorf("freshRoundPrompt = %q, %v; want %q", got, ok, tc.want)
			}
		})
	}
}

func TestFreshRoundNote(t *testing.T) {
	note := configpkg.FreshRoundNote("/bin/workbench", "K-1", 3)
	for _, want := range []string{"`/bin/workbench review K-1 --rounds`", "`/bin/workbench review K-1 --round 3 --outcome <file>`", "without starting it over"} {
		if !strings.Contains(note, want) {
			t.Errorf("the note %q lacks %q", note, want)
		}
	}
	if bare := configpkg.FreshRoundNote("", "K-1", 3); strings.Contains(bare, "review K-1") || !strings.HasSuffix(bare, "then take this round:") {
		t.Errorf("without a command: %q", bare)
	}
}
