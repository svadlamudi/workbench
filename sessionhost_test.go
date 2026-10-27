package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func psFixture(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "sessionhost", "ps.txt"))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestParsePSTable(t *testing.T) {
	rows := parsePSTable(psFixture(t))
	if len(rows) != 27 {
		t.Errorf("%d rows, want 27", len(rows))
	}
	r := rows[801]
	if r.ppid != 800 || r.tty != "??" || !strings.HasPrefix(r.line, "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/") {
		t.Errorf("801 = %+v", r)
	}
	if f, rest := leadingFields("  42   7 ttys001  claude  --x  y", 3); len(f) != 3 || f[2] != "ttys001" || rest != "claude  --x  y" {
		t.Errorf("fields %q, rest %q", f, rest)
	}
}

func TestPSEnv(t *testing.T) {
	line := "claude -p TERM_PROGRAM=fake LESS=-R -F TERM_PROGRAM=iTerm.app EMPTY= TERM=x"
	for name, want := range map[string]string{"TERM_PROGRAM": "iTerm.app", "LESS": "-R", "EMPTY": "", "TERM": "x", "MISSING": "", "PROGRAM": ""} {
		if got := psEnv(line, name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

func TestHostsOf(t *testing.T) {
	hosts := hostsOf(parsePSTable(psFixture(t)), []int{501, 601, 703, 803, 902, 952, 960, 971, 980, 990, 12345})
	for _, tc := range []struct {
		pid                              int
		app, bundle, tty, kind, focus, a string
	}{
		{501, "GoLand", "com.jetbrains.goland", "ttys026", hostJetBrains, focusApp, ""},
		{601, "iTerm2", iTermBundle, "ttys003", hostITerm, focusExact, "0B7F0D4E-6C1A-4B1E-9F3A-2C9E8E5D7A11"},
		{703, "Terminal", terminalBundle, "ttys007", hostTerminal, focusExact, ""},
		{803, "VS Code", "com.microsoft.VSCode", "ttys009", hostVSCode, focusApp, ""},
		{902, "tmux", iTermBundle, "ttys011", hostTmux, focusNone, ""},                     // inside tmux, whatever terminal started it
		{952, "Shell Works", "com.example.shellworks", "ttys012", hostOther, focusApp, ""}, // named by the bundle its ancestor runs from
		{960, "", "", "", hostOther, focusNone, ""},                                        // no environment to read, nor a parent
		{971, "", "", "ttys013", hostOther, focusNone, ""},                                 // over ssh
		{980, "Zed", "dev.zed.Zed", "ttys020", hostOther, focusApp, ""},                    // the environment's bundle id, not the argument's
		{990, "Terminal", terminalBundle, "ttys021", hostTerminal, focusExact, ""},         // a bundle id open could take for an option is dropped
	} {
		h := hosts[tc.pid]
		if h == nil {
			t.Errorf("%d: no host", tc.pid)
			continue
		}
		if h.App != tc.app || h.BundleID != tc.bundle || h.TTY != tc.tty || h.Kind != tc.kind || h.Focus != tc.focus || h.itermSession != tc.a {
			t.Errorf("%d: %+v", tc.pid, *h)
		}
	}
	if _, ok := hosts[12345]; ok || len(hosts) != 10 {
		t.Errorf("a pid ps does not list has a host: %v", hosts[12345])
	}
}

// The payload carries what Show in needs and nothing else of the environment.
func TestSessionHostJSON(t *testing.T) {
	h := hostsOf(parsePSTable(psFixture(t)), []int{501})[501]
	got, err := json.Marshal(h.forProc(&claudeProc{PID: 501}))
	if want := `{"app":"GoLand","bundleId":"com.jetbrains.goland","tty":"ttys026","kind":"jetbrains","focus":"app"}`; err != nil || string(got) != want {
		t.Errorf("json %s, want %s", got, want)
	}
}

func TestHostForProcInOtherTmux(t *testing.T) {
	h := hostsOf(parsePSTable(psFixture(t)), []int{902})[902]
	if got := h.forProc(&claudeProc{PID: 902, Tmux: "work:@1.%7"}).Attach; got != "tmux -S /private/tmp/tmux-501/default attach -t =work" {
		t.Errorf("attach %q", got)
	}
	if got := h.forProc(&claudeProc{PID: 902}).Attach; got != "tmux -S /private/tmp/tmux-501/default attach -t '$4'" {
		t.Errorf("attach without the registry's tmux field: %q", got)
	}
	if h.Attach != "" {
		t.Errorf("forProc changed the cached host: %+v", h)
	}
}

func TestHostCacheRunsPSOncePerProcess(t *testing.T) {
	calls := 0
	table, fail := psFixture(t), false
	run := func(context.Context) (string, error) {
		calls++
		if fail {
			return "", errors.New("ps failed")
		}
		return table, nil
	}
	var c hostCache
	now := time.Now()
	goland, gone := &claudeProc{PID: 501, ProcStart: "Thu Oct 15 09:00:00 2026"}, &claudeProc{PID: 12345}
	got := c.of(context.Background(), []*claudeProc{goland, gone}, now, run)
	if calls != 1 || got[501] == nil || got[501].App != "GoLand" || got[12345] != nil {
		t.Fatalf("first: %d calls, %v", calls, got)
	}
	if c.of(context.Background(), []*claudeProc{goland, gone}, now.Add(procRecheck/2), run); calls != 1 {
		t.Errorf("known processes ran ps again: %d calls", calls)
	}
	if got := c.of(context.Background(), []*claudeProc{goland, gone}, now.Add(procRecheck), run); calls != 2 || got[501] == nil {
		t.Errorf("a pid ps did not list is asked about again after %s: %d calls", procRecheck, calls)
	}
	reused := &claudeProc{PID: 501, ProcStart: "Fri Oct 16 09:00:00 2026"}
	if c.of(context.Background(), []*claudeProc{reused}, now.Add(procRecheck), run); calls != 3 || len(c.m) != 1 {
		t.Errorf("a reused pid: %d calls, cache %v", calls, c.m)
	}
	fail = true
	vscode := &claudeProc{PID: 803}
	if got := c.of(context.Background(), []*claudeProc{reused, vscode}, now.Add(procRecheck), run); calls != 4 || got[803] != nil || got[501] == nil {
		t.Errorf("ps failing: %d calls, %v", calls, got)
	}
	fail = false
	if got := c.of(context.Background(), []*claudeProc{reused, vscode}, now.Add(2*procRecheck), run); calls != 5 || got[803] == nil || got[803].App != "VS Code" {
		t.Errorf("after ps failed, retried: %d calls, %v", calls, got)
	}
	if c.of(context.Background(), nil, now, run); len(c.m) != 0 || calls != 5 {
		t.Errorf("no processes: %d calls, cache %v", calls, c.m)
	}
}

// Live claudes outside the terminals say where they run; those in a pane of the terminals do not,
// and ps runs once for as long as the same processes live.
func TestDashboardSessionHosts(t *testing.T) {
	e := newDashEnv(t)
	inPane, inPaneStart := startSleeper(t)
	outside, outsideStart := startSleeper(t)
	writeProc(t, e.sessions, inPane, claudeProc{PID: inPane, SessionID: sidA, ProcStart: inPaneStart, Kind: "interactive", Status: claudeIdle})
	writeProc(t, e.sessions, outside, claudeProc{PID: outside, SessionID: sidB, ProcStart: outsideStart, Kind: "interactive", Status: claudeBusy})
	e.panes = []tmuxPane{{Socket: "cbt-test", Session: "adhoc-claude-1", PaneID: "%1", Kind: "claude", Role: "adhoc", PanePID: inPane, Command: "claude", active: true}}
	calls := 0
	e.d.hostTable = func(context.Context) (string, error) {
		calls++
		return fmt.Sprintf("%d 1 ttys002 claude TERM_PROGRAM=tmux TMUX=/private/tmp/tmux-501/workbench,1,0\n"+
			"%d 400 ttys026 claude __CFBundleIdentifier=com.jetbrains.goland TERMINAL_EMULATOR=JetBrains-JediTerm\n"+
			"400 1 ?? /Applications/GoLand.app/Contents/MacOS/goland\n", inPane, outside), nil
	}
	for range 2 {
		got := e.build(dashDays)
		if s := findSession(got.Sessions, sidA); s == nil || s.Host != nil || s.Tmux == nil {
			t.Fatalf("in a pane: %+v", s)
		}
		s := findSession(got.Sessions, sidB)
		if s == nil || s.Host == nil || s.Host.App != "GoLand" || s.Host.Kind != hostJetBrains || s.Host.Focus != focusApp || s.Host.TTY != "ttys026" {
			t.Fatalf("outside: %+v", s)
		}
	}
	if calls != 1 {
		t.Errorf("ps ran %d times, want once", calls)
	}
}
