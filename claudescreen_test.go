package main

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// screenFixture is a screen of Claude Code from testdata/screens: idle.txt, idle-narrow.txt (40
// columns) and trust.txt as claude 2.1.304 drew them in a tmux pane (its status line and folder
// renamed), the others written from what its code draws while it works and while it asks. A running
// turn's spinner line carries no hint in 2.1.304: "esc to interrupt" closes the footer's mode row when
// it fits (busy.txt), cut off in a narrow pane (busy-narrow.txt) and gone in vim mode (busy-vim.txt).
func screenFixture(t *testing.T, name string) string {
	t.Helper()
	return readText(t, filepath.Join("testdata", "screens", name))
}

func TestClassifyScreen(t *testing.T) {
	for name, want := range map[string]string{
		"idle.txt":            claudeIdle,
		"idle-narrow.txt":     claudeIdle,
		"idle-after-turn.txt": claudeIdle, // its answer asks "Do you want to …?" in prose
		"busy.txt":            claudeBusy,
		"busy-narrow.txt":     claudeBusy,
		"busy-vim.txt":        claudeBusy,
		"permission.txt":      claudeWaiting,
		"question.txt":        claudeWaiting,
		"question-held.txt":   claudeIdle, // the question waits for the draft: only Claude's registry tells
		"trust.txt":           claudeWaiting,
		"shell.txt":           screenUnknown,
	} {
		if got := classifyScreen(screenFixture(t, name)); got != want {
			t.Errorf("%s reads %q, want %q", name, got, want)
		}
	}
	rule := strings.Repeat("─", 40)
	box := rule + "\n❯ \n" + rule
	for _, tc := range []struct{ name, screen, want string }{
		{"nothing", "", screenUnknown},
		{"the bordered box of older versions", "╭" + rule + "╮\n│ > Try \"fix lint\"" + strings.Repeat(" ", 22) + "│\n╰" + rule + "╯\n  ? for shortcuts", claudeIdle},
		{"a draft in the input box", rule + "\n❯ fix the tests\n  and the docs\n" + rule + "\n  ? for shortcuts", claudeIdle},
		{"blank lines under the footer", box + "\n  ? for shortcuts\n\n\n", claudeIdle},
		{"the prompt out of reach", box + strings.Repeat("\n  status", promptReach), screenUnknown},
		{"a turn starting", "✻ Brewing…\n\n" + box, claudeBusy},
		{"another frame of the spinner", "· Clauding… (16s · ↓ 312 tokens)\n\n" + box, claudeBusy},
		{"the spinner wrapped by a narrow pane", "✻ Brewing… (3m 12s · ↓ 8.1k\ntokens)\n\n" + box, claudeBusy},
		{"the hint on the spinner's line of older versions", "✻ Brewing… (43s · ↓ 1.2k tokens · esc to interrupt)\n\n╭" + rule + "╮\n│ >" + strings.Repeat(" ", 38) + "│\n╰" + rule + "╯", claudeBusy},
		{"the hint in capitals", "✻ Brewing… (Esc to interrupt)\n" + box, claudeBusy},
		{"a retry's wait", "✻ Waiting for capacity · next try in 5s · attempt 2 · esc to interrupt\n\n" + box, claudeBusy},
		{"the footer's hint, its key rebound", box + "\n  ⏵⏵ auto mode on · ctrl+c to interrupt", claudeBusy},
		{"the line a turn leaves", "✻ Brewed for 43s · done 2:47 PM\n\n" + box + "\n  ⏵⏵ auto mode on (shift+tab to cycle)", claudeIdle},
		{"a permission prompt without numbers", "Do you want to proceed?\n❯ Yes\n  No", claudeWaiting},
		{"a menu right under a rule", rule + "\n❯ 1. Yes\n  2. No", claudeWaiting},
		{"unnumbered options right under a rule", rule + "\n❯ Yes\n  No", screenUnknown},
		{"a menu under a box drawn like the old input box", "╭" + rule + "╮\n│ > a quoted line │\n╰" + rule + "╯\n Do you want to make this edit to notes.md?\n ❯ 1. Yes\n   2. No",
			claudeWaiting},
		{"a menu with neither numbers nor a question", "Choose the text style\n❯ Dark mode\n  Light mode", screenUnknown},
		{"a numbered prompt of the user's in the history", "❯ 1. fix the tests\n  2. then the docs\n\n⏺ Done.\n\n" + box, claudeIdle},
		{"a numbered draft in the input box", rule + "\n❯ 1. fix the tests\n" + rule, claudeWaiting},
		{"a dialog's hint below the input box", box + "\n  Enter to select · Esc to cancel", claudeWaiting},
	} {
		if got := classifyScreen(tc.screen); got != tc.want {
			t.Errorf("%s reads %q, want %q", tc.name, got, tc.want)
		}
	}

	// The conversation above the input box quotes the hints and a spinner's line: they are text.
	idle := screenFixture(t, "idle-after-turn.txt")
	asked := "All tests pass now. Do you want to keep the old helper?"
	for _, quote := range []string{
		`Busy screens show "esc to interrupt"; dialogs show "Esc to cancel".`,
		"The spinner reads:\n  ✻ Brewing… (3m 12s · ↓ 8.1k tokens)",
		"Its options:\n  ❯ 1. Yes\n    2. No",
	} {
		if got := classifyScreen(strings.Replace(idle, asked, quote, 1)); got != claudeIdle {
			t.Errorf("an answer quoting %q reads %q", quote, got)
		}
	}
}

// A busy or waiting entry Claude last rewrote over registryStale ago is stale once its transcript
// shows a later turn that ended for good with nothing left running; the transcript is read only for
// an entry that old.
func TestStaleStatus(t *testing.T) {
	now := time.Now()
	ended := func(ago time.Duration, workflows, agents int) *transcriptInfo {
		return &transcriptInfo{Turn: turnEnded, TurnAt: rfc3339(now.Add(-ago)), PendingWorkflows: workflows, PendingAgents: agents, closed: true}
	}
	for _, tc := range []struct {
		name, status string
		age          time.Duration // since Claude rewrote the status; 0 for an entry without a time
		ti           *transcriptInfo
		stale        bool
		reads        int
	}{
		{"busy, a later turn closed", claudeBusy, 21 * time.Hour, ended(time.Minute, 0, 0), true, 1},
		{"waiting, a later turn closed", claudeWaiting, time.Hour, ended(time.Minute, 0, 0), true, 1},
		{"busy, a turn running", claudeBusy, 10 * time.Minute, &transcriptInfo{Turn: turnTool, TurnAt: rfc3339(now.Add(-time.Minute))}, false, 1},
		{"waiting at a question", claudeWaiting, 10 * time.Minute, &transcriptInfo{Turn: turnAsking, TurnAt: rfc3339(now.Add(-9 * time.Minute))}, false, 1},
		{"busy, its Stop hooks running", claudeBusy, 10 * time.Minute, &transcriptInfo{Turn: turnEnded, TurnAt: rfc3339(now.Add(-time.Minute))}, false, 1},
		{"busy, workflows left running", claudeBusy, 10 * time.Minute, ended(time.Minute, 2, 0), false, 1},
		{"busy, an agent left running", claudeBusy, 10 * time.Minute, ended(time.Minute, 0, 1), false, 1},
		{"busy since that turn closed", claudeBusy, 10 * time.Minute, ended(11*time.Minute, 0, 0), false, 1},
		{"busy, no transcript", claudeBusy, 10 * time.Minute, nil, false, 1},
		{"fresh busy", claudeBusy, time.Minute, ended(time.Second, 0, 0), false, 0},
		{"idle", claudeIdle, time.Hour, ended(time.Minute, 0, 0), false, 0},
		{"shell", claudeShell, time.Hour, ended(time.Minute, 0, 0), false, 0},
		{"busy without a time", claudeBusy, 0, ended(time.Minute, 0, 0), false, 0},
	} {
		p := &claudeProc{PID: 7351, Status: tc.status}
		if tc.age > 0 {
			p.StatusUpdatedAt = now.Add(-tc.age).UnixMilli()
		}
		reads := 0
		got := staleStatus(p, now, func() *transcriptInfo { reads++; return tc.ti })
		if got != tc.stale || reads != tc.reads {
			t.Errorf("%s: stale %v after %d transcript reads, want %v after %d", tc.name, got, reads, tc.stale, tc.reads)
		}
	}

	// updatedAt stands in for an entry without statusUpdatedAt.
	p := &claudeProc{PID: 7351, Status: claudeBusy, UpdatedAt: now.Add(-time.Hour).UnixMilli()}
	if !staleStatus(p, now, func() *transcriptInfo { return ended(time.Minute, 0, 0) }) {
		t.Error("stale by updatedAt: not stale")
	}
}

// A stale entry gives way to what the screen shows, but for a screen that tells nothing; the first
// idle reading of each entry Claude left stale is logged.
func TestClaudeScreensShownStatus(t *testing.T) {
	logs := captureSlog(t)
	now := time.Now()
	pane := &tmuxPane{Socket: "cbt-sn-stub", Session: "PROJ-1003-claude-6", PaneID: "%41"}
	cs := newClaudeScreens()
	p := &claudeProc{PID: 7351, Status: claudeBusy, StatusUpdatedAt: now.Add(-21 * time.Hour).UnixMilli()}
	for shown, want := range map[string]string{claudeIdle: claudeIdle, claudeBusy: claudeBusy, claudeWaiting: claudeWaiting, screenUnknown: claudeBusy} {
		if got := cs.shownStatus(p, pane, shown, now); got != want {
			t.Errorf("a stale busy entry over a screen reading %q: %q, want %q", shown, got, want)
		}
	}
	cs.shownStatus(p, pane, claudeIdle, now)
	if got := logs.String(); strings.Count(got, "claude registry looks stale") != 1 ||
		!strings.Contains(got, "pid=7351 pane=PROJ-1003-claude-6:%41 status=busy age=21h0m0s") {
		t.Errorf("logged %q", got)
	}
	p.Status, p.StatusUpdatedAt = claudeWaiting, now.Add(-time.Hour).UnixMilli()
	cs.shownStatus(p, pane, claudeIdle, now)
	if got := logs.String(); strings.Count(got, "claude registry looks stale") != 2 {
		t.Errorf("a later entry Claude left stale: logged %q", got)
	}
}

// screenStub is a screenReader over screens by pane id, counting the reads; a pane it has no screen
// for cannot be read.
type screenStub struct {
	screens map[string]string
	reads   int
}

func (st *screenStub) reader(maxAge time.Duration) screenReader {
	return screenReader{maxAge: maxAge, capture: func(pane *tmuxPane) (string, error) {
		st.reads++
		if screen, ok := st.screens[pane.PaneID]; ok {
			return screen, nil
		}
		return "", errors.New("can't find pane: " + pane.PaneID)
	}}
}

func newClaudeScreens() *claudeScreens {
	return &claudeScreens{reads: map[string]screenRead{}, logged: map[int]int64{}}
}

// The dashboard's reads are used again for screenKept, pane by pane and tmux server by tmux server;
// a read of maxAge 0 always reads, and a pane that cannot be read tells nothing.
func TestClaudeScreensReuseReads(t *testing.T) {
	now := time.Now()
	idle, busy := screenFixture(t, "idle.txt"), screenFixture(t, "busy.txt")
	st := &screenStub{screens: map[string]string{"%1": idle, "%2": busy}}
	cs := newClaudeScreens()
	one, two := &tmuxPane{Socket: "cbt-sn-stub", PaneID: "%1"}, &tmuxPane{Socket: "cbt-sn-stub", PaneID: "%2"}
	elsewhere := &tmuxPane{Socket: "cbt-sn-other", PaneID: "%1"}
	if got := cs.read(one, now, st.reader(screenKept)) + cs.read(two, now, st.reader(screenKept)); got != claudeIdle+claudeBusy || st.reads != 2 {
		t.Fatalf("first reads: %q after %d", got, st.reads)
	}
	st.screens["%1"] = busy
	if got := cs.read(one, now.Add(screenKept-time.Second), st.reader(screenKept)); got != claudeIdle || st.reads != 2 {
		t.Errorf("within screenKept: %q after %d reads", got, st.reads)
	}
	if got := cs.read(elsewhere, now, st.reader(screenKept)); got != claudeBusy || st.reads != 3 {
		t.Errorf("the same pane id on another server: %q after %d reads", got, st.reads)
	}
	if got := cs.read(one, now, st.reader(0)); got != claudeBusy || st.reads != 4 {
		t.Errorf("maxAge 0: %q after %d reads", got, st.reads)
	}
	st.screens["%2"] = idle
	if got := cs.read(two, now.Add(screenKept), st.reader(screenKept)); got != claudeIdle || st.reads != 5 {
		t.Errorf("after screenKept: %q after %d reads", got, st.reads)
	}
	if got := cs.read(&tmuxPane{Socket: "cbt-sn-stub", PaneID: "%9"}, now, st.reader(0)); got != screenUnknown {
		t.Errorf("a pane that cannot be read: %q", got)
	}
}

func TestOwnPane(t *testing.T) {
	parent := func(pid int) int { return map[int]int{4243: 4242}[pid] }
	for _, tc := range []struct {
		name string
		p    claudeProc
		pane tmuxPane
		want bool
	}{
		{"named by its tmux field", claudeProc{PID: 7, Tmux: "S-1:@41.%41"}, tmuxPane{Session: "S-1", PaneID: "%41"}, true},
		{"the pane's process", claudeProc{PID: 4242}, tmuxPane{Session: "S-1", PaneID: "%41", PanePID: 4242}, true},
		{"started from the pane's shell", claudeProc{PID: 4243}, tmuxPane{Session: "S-1", PaneID: "%41", PanePID: 4242}, true},
		{"another session's pane of that id", claudeProc{PID: 7, Tmux: "S-2:@41.%41"}, tmuxPane{Session: "S-1", PaneID: "%41", PanePID: 4242}, false},
		{"tagged with its conversation alone", claudeProc{PID: 7, SessionID: sidA}, tmuxPane{Session: "S-1", PaneID: "%41", PanePID: 1, ClaudeSession: sidA}, false},
	} {
		if got := ownPane(&tc.p, &tc.pane, parent); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}
