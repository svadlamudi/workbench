package terminal

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/transcript"
)

func TestClassifyScreen(t *testing.T) {
	for name, want := range map[string]string{
		"idle.txt":            ClaudeIdle,
		"idle-narrow.txt":     ClaudeIdle,
		"idle-after-turn.txt": ClaudeIdle, // its answer asks "Do you want to …?" in prose
		"busy.txt":            ClaudeBusy,
		"busy-narrow.txt":     ClaudeBusy,
		"busy-vim.txt":        ClaudeBusy,
		"permission.txt":      ClaudeWaiting,
		"question.txt":        ClaudeWaiting,
		"question-held.txt":   ClaudeIdle, // the question waits for the draft: only Claude's registry tells
		"trust.txt":           ClaudeWaiting,
		"shell.txt":           ScreenUnknown,
	} {
		if got := classifyScreen(testkit.ScreenFixture(t, name)); got != want {
			t.Errorf("%s reads %q, want %q", name, got, want)
		}
	}
	rule := strings.Repeat("─", 40)
	box := rule + "\n❯ \n" + rule
	for _, tc := range []struct{ name, screen, want string }{
		{"nothing", "", ScreenUnknown},
		{"the bordered box of older versions", "╭" + rule + "╮\n│ > Try \"fix lint\"" + strings.Repeat(" ", 22) + "│\n╰" + rule + "╯\n  ? for shortcuts", ClaudeIdle},
		{"a draft in the input box", rule + "\n❯ fix the tests\n  and the docs\n" + rule + "\n  ? for shortcuts", ClaudeIdle},
		{"blank lines under the footer", box + "\n  ? for shortcuts\n\n\n", ClaudeIdle},
		{"the prompt out of reach", box + strings.Repeat("\n  status", promptReach), ScreenUnknown},
		{"a turn starting", "✻ Brewing…\n\n" + box, ClaudeBusy},
		{"another frame of the spinner", "· Clauding… (16s · ↓ 312 tokens)\n\n" + box, ClaudeBusy},
		{"the spinner wrapped by a narrow pane", "✻ Brewing… (3m 12s · ↓ 8.1k\ntokens)\n\n" + box, ClaudeBusy},
		{"the hint on the spinner's line of older versions", "✻ Brewing… (43s · ↓ 1.2k tokens · esc to interrupt)\n\n╭" + rule + "╮\n│ >" + strings.Repeat(" ", 38) + "│\n╰" + rule + "╯", ClaudeBusy},
		{"the hint in capitals", "✻ Brewing… (Esc to interrupt)\n" + box, ClaudeBusy},
		{"a retry's wait", "✻ Waiting for capacity · next try in 5s · attempt 2 · esc to interrupt\n\n" + box, ClaudeBusy},
		{"the footer's hint, its key rebound", box + "\n  ⏵⏵ auto mode on · ctrl+c to interrupt", ClaudeBusy},
		{"the line a turn leaves", "✻ Brewed for 43s · done 2:47 PM\n\n" + box + "\n  ⏵⏵ auto mode on (shift+tab to cycle)", ClaudeIdle},
		{"a permission prompt without numbers", "Do you want to proceed?\n❯ Yes\n  No", ClaudeWaiting},
		{"a menu right under a rule", rule + "\n❯ 1. Yes\n  2. No", ClaudeWaiting},
		{"unnumbered options right under a rule", rule + "\n❯ Yes\n  No", ScreenUnknown},
		{"a menu under a box drawn like the old input box", "╭" + rule + "╮\n│ > a quoted line │\n╰" + rule + "╯\n Do you want to make this edit to notes.md?\n ❯ 1. Yes\n   2. No",
			ClaudeWaiting},
		{"a menu with neither numbers nor a question", "Choose the text style\n❯ Dark mode\n  Light mode", ScreenUnknown},
		{"a numbered prompt of the user's in the history", "❯ 1. fix the tests\n  2. then the docs\n\n⏺ Done.\n\n" + box, ClaudeIdle},
		{"a numbered draft in the input box", rule + "\n❯ 1. fix the tests\n" + rule, ClaudeWaiting},
		{"a dialog's hint below the input box", box + "\n  Enter to select · Esc to cancel", ClaudeWaiting},
	} {
		if got := classifyScreen(tc.screen); got != tc.want {
			t.Errorf("%s reads %q, want %q", tc.name, got, tc.want)
		}
	}

	// The conversation above the input box quotes the hints and a spinner's line: they are text.
	idle := testkit.ScreenFixture(t, "idle-after-turn.txt")
	asked := "All tests pass now. Do you want to keep the old helper?"
	for _, quote := range []string{
		`Busy screens show "esc to interrupt"; dialogs show "Esc to cancel".`,
		"The spinner reads:\n  ✻ Brewing… (3m 12s · ↓ 8.1k tokens)",
		"Its options:\n  ❯ 1. Yes\n    2. No",
	} {
		if got := classifyScreen(strings.Replace(idle, asked, quote, 1)); got != ClaudeIdle {
			t.Errorf("an answer quoting %q reads %q", quote, got)
		}
	}
}

// A busy or waiting entry Claude last rewrote over registryStale ago is stale once its transcript
// shows a later turn that ended for good with nothing left running; the transcript is read only for
// an entry that old.
func TestStaleStatus(t *testing.T) {
	now := time.Now()
	ended := func(ago time.Duration, workflows, agents int) *board.TranscriptInfo {
		return &board.TranscriptInfo{Turn: transcript.TurnEnded, TurnAt: timex.RFC3339(now.Add(-ago)), PendingWorkflows: workflows, PendingAgents: agents, Closed: true}
	}
	for _, tc := range []struct {
		name, status string
		age          time.Duration // since Claude rewrote the status; 0 for an entry without a time
		ti           *board.TranscriptInfo
		stale        bool
		reads        int
	}{
		{"busy, a later turn closed", ClaudeBusy, 21 * time.Hour, ended(time.Minute, 0, 0), true, 1},
		{"waiting, a later turn closed", ClaudeWaiting, time.Hour, ended(time.Minute, 0, 0), true, 1},
		{"busy, a turn running", ClaudeBusy, 10 * time.Minute, &board.TranscriptInfo{Turn: transcript.TurnTool, TurnAt: timex.RFC3339(now.Add(-time.Minute))}, false, 1},
		{"waiting at a question", ClaudeWaiting, 10 * time.Minute, &board.TranscriptInfo{Turn: transcript.TurnAsking, TurnAt: timex.RFC3339(now.Add(-9 * time.Minute))}, false, 1},
		{"busy, its Stop hooks running", ClaudeBusy, 10 * time.Minute, &board.TranscriptInfo{Turn: transcript.TurnEnded, TurnAt: timex.RFC3339(now.Add(-time.Minute))}, false, 1},
		{"busy, workflows left running", ClaudeBusy, 10 * time.Minute, ended(time.Minute, 2, 0), false, 1},
		{"busy, an agent left running", ClaudeBusy, 10 * time.Minute, ended(time.Minute, 0, 1), false, 1},
		{"busy, teammates working", ClaudeBusy, 10 * time.Minute, func() *board.TranscriptInfo { ti := ended(time.Minute, 0, 0); ti.PendingTeammates = 2; return ti }(), false, 1},
		{"busy since that turn closed", ClaudeBusy, 10 * time.Minute, ended(11*time.Minute, 0, 0), false, 1},
		{"busy, no transcript", ClaudeBusy, 10 * time.Minute, nil, false, 1},
		{"fresh busy", ClaudeBusy, time.Minute, ended(time.Second, 0, 0), false, 0},
		{"idle", ClaudeIdle, time.Hour, ended(time.Minute, 0, 0), false, 0},
		{"shell", ClaudeShell, time.Hour, ended(time.Minute, 0, 0), false, 0},
		{"busy without a time", ClaudeBusy, 0, ended(time.Minute, 0, 0), false, 0},
	} {
		p := &ledger.ClaudeProc{PID: 7351, Status: tc.status}
		if tc.age > 0 {
			p.StatusUpdatedAt = now.Add(-tc.age).UnixMilli()
		}
		reads := 0
		got := StaleStatus(p, now, func() *board.TranscriptInfo { reads++; return tc.ti })
		if got != tc.stale || reads != tc.reads {
			t.Errorf("%s: stale %v after %d transcript reads, want %v after %d", tc.name, got, reads, tc.stale, tc.reads)
		}
	}

	// updatedAt stands in for an entry without statusUpdatedAt.
	p := &ledger.ClaudeProc{PID: 7351, Status: ClaudeBusy, UpdatedAt: now.Add(-time.Hour).UnixMilli()}
	if !StaleStatus(p, now, func() *board.TranscriptInfo { return ended(time.Minute, 0, 0) }) {
		t.Error("stale by updatedAt: not stale")
	}
}

// A stale entry gives way to what the screen shows, but for a screen that tells nothing; the first
// idle reading of each entry Claude left stale is logged.
func TestClaudeScreensShownStatus(t *testing.T) {
	logs := testkit.CaptureSlog(t)
	now := time.Now()
	pane := &board.TmuxPane{Socket: "cbt-sn-stub", Session: "PROJ-1003-claude-6", PaneID: "%41"}
	cs := newClaudeScreens()
	p := &ledger.ClaudeProc{PID: 7351, Status: ClaudeBusy, StatusUpdatedAt: now.Add(-21 * time.Hour).UnixMilli()}
	for shown, want := range map[string]string{ClaudeIdle: ClaudeIdle, ClaudeBusy: ClaudeBusy, ClaudeWaiting: ClaudeWaiting, ScreenUnknown: ClaudeBusy} {
		if got := cs.ShownStatus(p, pane, shown, now); got != want {
			t.Errorf("a stale busy entry over a screen reading %q: %q, want %q", shown, got, want)
		}
	}
	cs.ShownStatus(p, pane, ClaudeIdle, now)
	if got := logs.String(); strings.Count(got, "claude registry looks stale") != 1 ||
		!strings.Contains(got, "pid=7351 pane=PROJ-1003-claude-6:%41 status=busy age=21h0m0s") {
		t.Errorf("logged %q", got)
	}
	p.Status, p.StatusUpdatedAt = ClaudeWaiting, now.Add(-time.Hour).UnixMilli()
	cs.ShownStatus(p, pane, ClaudeIdle, now)
	if got := logs.String(); strings.Count(got, "claude registry looks stale") != 2 {
		t.Errorf("a later entry Claude left stale: logged %q", got)
	}
}

// screenStub is a ScreenReader over screens by pane id, counting the reads; a pane it has no screen
// for cannot be read.
type screenStub struct {
	screens map[string]string
	reads   int
}

func (st *screenStub) reader(maxAge time.Duration) ScreenReader {
	return ScreenReader{MaxAge: maxAge, Capture: func(pane *board.TmuxPane) (string, error) {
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

// The dashboard's reads are used again for ScreenKept, pane by pane and tmux server by tmux server;
// a read of maxAge 0 always reads, and a pane that cannot be read tells nothing.
func TestClaudeScreensReuseReads(t *testing.T) {
	now := time.Now()
	idle, busy := testkit.ScreenFixture(t, "idle.txt"), testkit.ScreenFixture(t, "busy.txt")
	st := &screenStub{screens: map[string]string{"%1": idle, "%2": busy}}
	cs := newClaudeScreens()
	one, two := &board.TmuxPane{Socket: "cbt-sn-stub", PaneID: "%1"}, &board.TmuxPane{Socket: "cbt-sn-stub", PaneID: "%2"}
	elsewhere := &board.TmuxPane{Socket: "cbt-sn-other", PaneID: "%1"}
	if got := cs.Read(one, now, st.reader(ScreenKept)) + cs.Read(two, now, st.reader(ScreenKept)); got != ClaudeIdle+ClaudeBusy || st.reads != 2 {
		t.Fatalf("first reads: %q after %d", got, st.reads)
	}
	st.screens["%1"] = busy
	if got := cs.Read(one, now.Add(ScreenKept-time.Second), st.reader(ScreenKept)); got != ClaudeIdle || st.reads != 2 {
		t.Errorf("within screenKept: %q after %d reads", got, st.reads)
	}
	if got := cs.Read(elsewhere, now, st.reader(ScreenKept)); got != ClaudeBusy || st.reads != 3 {
		t.Errorf("the same pane id on another server: %q after %d reads", got, st.reads)
	}
	if got := cs.Read(one, now, st.reader(0)); got != ClaudeBusy || st.reads != 4 {
		t.Errorf("maxAge 0: %q after %d reads", got, st.reads)
	}
	st.screens["%2"] = idle
	if got := cs.Read(two, now.Add(ScreenKept), st.reader(ScreenKept)); got != ClaudeIdle || st.reads != 5 {
		t.Errorf("after screenKept: %q after %d reads", got, st.reads)
	}
	if got := cs.Read(&board.TmuxPane{Socket: "cbt-sn-stub", PaneID: "%9"}, now, st.reader(0)); got != ScreenUnknown {
		t.Errorf("a pane that cannot be read: %q", got)
	}
}

func TestOwnPane(t *testing.T) {
	parent := func(pid int) int { return map[int]int{4243: 4242}[pid] }
	for _, tc := range []struct {
		name string
		p    ledger.ClaudeProc
		pane board.TmuxPane
		want bool
	}{
		{"named by its tmux field", ledger.ClaudeProc{PID: 7, Tmux: "S-1:@41.%41"}, board.TmuxPane{Session: "S-1", PaneID: "%41"}, true},
		{"the pane's process", ledger.ClaudeProc{PID: 4242}, board.TmuxPane{Session: "S-1", PaneID: "%41", PanePID: 4242}, true},
		{"started from the pane's shell", ledger.ClaudeProc{PID: 4243}, board.TmuxPane{Session: "S-1", PaneID: "%41", PanePID: 4242}, true},
		{"another session's pane of that id", ledger.ClaudeProc{PID: 7, Tmux: "S-2:@41.%41"}, board.TmuxPane{Session: "S-1", PaneID: "%41", PanePID: 4242}, false},
		{"tagged with its conversation alone", ledger.ClaudeProc{PID: 7, SessionID: testkit.SidA}, board.TmuxPane{Session: "S-1", PaneID: "%41", PanePID: 1, ClaudeSession: testkit.SidA}, false},
	} {
		if got := OwnPane(&tc.p, &tc.pane, parent); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}
