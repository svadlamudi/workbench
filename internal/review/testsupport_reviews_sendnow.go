//go:build darwin || linux

package review

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// ScreenTerminals is terminals on a private tmux server of these tests.
func (e *ReviewEnv) ScreenTerminals(t *testing.T) *terminal.TmuxCtl {
	t.Helper()
	tc, _ := e.terminalsOn(t, terminal.StartReviewTmux(t, fmt.Sprintf("cbt-sn-%d%03d", os.Getpid(), testkit.ScreenSockets.Add(1))))
	return tc
}

// Drawn starts a claude session whose program draws a screen of testdata/screens, then appends each
// line typed into it to the file it returns, registered in Claude's registry with status as Claude
// last rewrote it at (registerAt).
func (e *ReviewEnv) Drawn(t *testing.T, tc *terminal.TmuxCtl, name, ticket, workspace, screen, status string, at time.Time) (pid int, typed string) {
	t.Helper()
	path, err := filepath.Abs(filepath.Join("testdata", "screens", screen))
	if err != nil {
		t.Fatal(err)
	}
	typed = filepath.Join(e.Root, name+".typed")
	pid = e.sessionSized(t, tc, name, ticket, workspace, testkit.DrawnCols, testkit.DrawnRows, "/bin/sh", "-c",
		`cat "$1"; while IFS= read -r line; do printf '%s\n' "$line" >> "$0"; done`, typed, path)
	if pid <= 0 {
		t.Fatalf("%s has no process", name)
	}
	lines := terminal.LastLines(testkit.ReadText(t, path), 1)
	pane := &board.TmuxPane{PaneID: terminal.MustTmux(t, tc, "list-panes", "-t", terminal.TargetPane(name), "-F", "#{pane_id}")}
	if !testkit.Eventually(5*time.Second, func() bool {
		shown, err := tc.CapturePane(pane)
		return err == nil && strings.Contains(shown, strings.TrimSpace(lines[0]))
	}) {
		t.Fatalf("%s did not draw %s", name, screen)
	}
	e.registerAt(t, pid, status, at)
	return pid, typed
}

// registerAt registers pid in Claude's registry with status, as Claude last rewrote it at; the zero
// time leaves the entry without one.
func (e *ReviewEnv) registerAt(t *testing.T, pid int, status string, at time.Time) {
	t.Helper()
	p := ledger.ClaudeProc{PID: pid, SessionID: testkit.ReviewConv, ProcStart: testkit.ProcStartOf(t, pid), Kind: "interactive", Status: status,
		WaitingFor: map[string]string{terminal.ClaudeWaiting: "permission prompt"}[status]}
	if !at.IsZero() {
		p.StatusUpdatedAt = at.UnixMilli()
	}
	ledger.WriteProc(t, e.Srv.Cfg.ClaudeSessionsDir, pid, p)
}

// turn writes the transcript of ReviewConv: a turn prompted a minute before at that, at, calls tool
// (asks the user, for AskUserQuestion), or with tool "" ends for good, its turn_duration saying how
// many workflows it left running.
func (e *ReviewEnv) turn(t *testing.T, at time.Time, tool string, workflows int) {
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
	testkit.WriteFile(t, filepath.Join(e.Srv.Cfg.EffectiveClaudeProjectsDir(), "-demo", testkit.ReviewConv+".jsonl"), strings.Join(entries, "\n")+"\n")
}
