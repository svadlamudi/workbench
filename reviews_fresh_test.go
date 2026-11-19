package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func freshRoundsOn(e *reviewEnv) {
	on := true
	e.srv.cfg.FreshRounds = &on
}

// launchedArgs waits for the claude stand-in of the terminals to record the arguments it ran with.
func launchedArgs(t *testing.T, record string) string {
	t.Helper()
	var data []byte
	if !eventually(5*time.Second, func() bool { data, _ = os.ReadFile(record); return len(data) > 0 }) {
		t.Fatal("no claude started")
	}
	return string(data)
}

// assertFreshLaunch checks a claude started on a new conversation opened on the ticket's skill with
// the round's prompt, never resuming reviewConv.
func assertFreshLaunch(t *testing.T, cfg *config, args, prompt string) {
	t.Helper()
	lines := strings.Split(args, "\n")
	if lines[0] != "--session-id" || lines[1] == reviewConv || !slices.Contains(lines, "DEMO-7-claude") || slices.Contains(lines, "--resume") {
		t.Errorf("claude ran with %q", lines)
	}
	if want := "/ticket DEMO-7\n\n" + freshRoundNote(cfg.workbenchCommand(), "DEMO-7", 1) + "\n\n" + prompt; !strings.Contains(args, want) {
		t.Errorf("claude was opened with %q, want %q", args, want)
	}
}

func TestFreshRoundRespawnsAnIdleClaude(t *testing.T) {
	e := newReviewEnv(t)
	freshRoundsOn(e)
	tc, record := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	e.turn(t, time.Now(), "", 0)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})

	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if !res.OK || res.Delivered != submitStarted || res.Session != "DEMO-7-claude" {
		t.Fatalf("submit: %+v", res)
	}
	assertFreshLaunch(t, e.srv.cfg, launchedArgs(t, record), res.Prompt)
	nothingTyped(t, typed, "the old conversation")
	if id := mustTmux(t, tc, "show-options", "-v", "-t", targetPane("DEMO-7-claude"), "@cb_claude_session"); id == reviewConv || id == "" {
		t.Errorf("the pane still follows conversation %q", id)
	}
}

// A round never stops what an idle claude still runs: with a background workflow or shell going, it
// goes to the conversation the ticket has, as without fresh_rounds.
func TestFreshRoundKeepsAConversationWithBackgroundWork(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    string
		workflows int
	}{
		{"workflow", claudeIdle, 1},
		{"shell", claudeShell, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newReviewEnv(t)
			freshRoundsOn(e)
			term, record := e.partialTerminals(t)
			_, typed := e.listener(t, term, "DEMO-7-claude", "DEMO-7", e.ws, tc.status)
			e.turn(t, time.Now(), "", tc.workflows)
			e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})

			res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
			if !res.OK || res.Delivered != submitTyped {
				t.Fatalf("submit: %+v", res)
			}
			if got := typedLines(t, typed, 1); got[0] != res.Prompt {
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
	e := newReviewEnv(t)
	freshRoundsOn(e)
	clock := e.clock()
	tc, record := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued {
		t.Fatalf("queued: %+v", res)
	}
	mustTmux(t, tc, "kill-session", "-t", targetSession("DEMO-7-claude"))
	conv := filepath.Join(e.root, "conv")
	writeFile(t, filepath.Join(e.srv.cfg.ClaudeProjectsDir, "-conv", reviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+reviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	e.session(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "/bin/sh", "-c", "exit 0")
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("DEMO-7-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}

	clock.add(e.rv.every)
	e.rv.dispatchOnce(context.Background())
	r := roundOf(t, e.get(t, e.ws), 1)
	if r.Delivered != submitStarted {
		t.Fatalf("an exited claude: %+v", r)
	}
	assertFreshLaunch(t, e.srv.cfg, launchedArgs(t, record), r.Prompt)
	if cwd := mustTmux(t, tc, "display-message", "-p", "-t", targetPane("DEMO-7-claude"), "#{pane_current_path}"); cwd != conv {
		t.Errorf("claude runs in %s, want the conversation's %s", cwd, conv)
	}
}

func TestFreshRoundPrompt(t *testing.T) {
	on, off := true, false
	for _, tc := range []struct {
		name   string
		fresh  *bool
		ticket opValue
		want   string
	}{
		{"off by default", nil, opValue{Text: "/ticket"}, ""},
		{"off", &off, opValue{Text: "/ticket"}, ""},
		{"a skill", &on, opValue{Text: "/ticket"}, "/ticket K-1\n\n" + freshRoundNote("", "K-1", 2) + "\n\nK-1 review feedback, round 2."},
		{"no skill", &on, opValue{Text: "Work on {key}."}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := &config{FreshRounds: tc.fresh, Operations: &operationsConfig{Ticket: tc.ticket}}
			got, ok := c.freshRoundPrompt("K-1", 2, "K-1 review feedback, round 2.")
			if got != tc.want || ok != (tc.want != "") {
				t.Errorf("freshRoundPrompt = %q, %v; want %q", got, ok, tc.want)
			}
		})
	}
}

func TestFreshRoundNote(t *testing.T) {
	note := freshRoundNote("/bin/workbench", "K-1", 3)
	for _, want := range []string{"`/bin/workbench review K-1 --rounds`", "`/bin/workbench review K-1 --round 3 --outcome <file>`", "without starting it over"} {
		if !strings.Contains(note, want) {
			t.Errorf("the note %q lacks %q", note, want)
		}
	}
	if bare := freshRoundNote("", "K-1", 3); strings.Contains(bare, "review K-1") || !strings.HasSuffix(bare, "then take this round:") {
		t.Errorf("without a command: %q", bare)
	}
}
