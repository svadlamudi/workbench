package tickets

import (
	"context"
	"fmt"
	"testing"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// Live claudes outside the terminals say where they run; those in a pane of the terminals do not,
// and ps runs once for as long as the same processes live.
func TestDashboardSessionHosts(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	inPane, inPaneStart := testkit.StartSleeper(t)
	outside, outsideStart := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.sessions, inPane, ledger.ClaudeProc{PID: inPane, SessionID: testkit.SidA, ProcStart: inPaneStart, Kind: "interactive", Status: terminal.ClaudeIdle})
	ledger.WriteProc(t, e.sessions, outside, ledger.ClaudeProc{PID: outside, SessionID: testkit.SidB, ProcStart: outsideStart, Kind: "interactive", Status: terminal.ClaudeBusy})
	e.panes = []board.TmuxPane{{Socket: "cbt-test", Session: "adhoc-claude-1", PaneID: "%1", Kind: "claude", Role: "adhoc", PanePID: inPane, Command: "claude", Active: true}}
	calls := 0
	e.d.hostTable = func(context.Context) (string, error) {
		calls++
		return fmt.Sprintf("%d 1 ttys002 claude TERM_PROGRAM=tmux TMUX=/private/tmp/tmux-501/workbench,1,0\n"+
			"%d 400 ttys026 claude __CFBundleIdentifier=com.jetbrains.goland TERMINAL_EMULATOR=JetBrains-JediTerm\n"+
			"400 1 ?? /Applications/GoLand.app/Contents/MacOS/goland\n", inPane, outside), nil
	}
	for range 2 {
		got := e.Build(dashDays)
		if s := findSession(got.Sessions, testkit.SidA); s == nil || s.Host != nil || s.Tmux == nil {
			t.Fatalf("in a pane: %+v", s)
		}
		s := findSession(got.Sessions, testkit.SidB)
		if s == nil || s.Host == nil || s.Host.App != "GoLand" || s.Host.Kind != terminal.HostJetBrains || s.Host.Focus != terminal.FocusApp || s.Host.TTY != "ttys026" {
			t.Fatalf("outside: %+v", s)
		}
	}
	if calls != 1 {
		t.Errorf("ps ran %d times, want once", calls)
	}
}
