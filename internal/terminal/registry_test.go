package terminal

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// reapedPID returns the pid of a process that has exited and been reaped.
func reapedPID(t *testing.T) int {
	t.Helper()
	cmd := exec.Command("true")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	return cmd.Process.Pid
}

func liveIDs(procs []ledger.ClaudeProc) []string {
	var ids []string
	for _, p := range procs {
		ids = append(ids, p.SessionID+":"+p.Status)
	}
	slices.Sort(ids)
	return ids
}

func TestClaudeRegistryLive(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	live, liveStart := testkit.StartSleeper(t)
	daemon, daemonStart := testkit.StartSleeper(t)
	reused, _ := testkit.StartSleeper(t)
	older, _ := testkit.StartSleeper(t)
	misnamed, _ := testkit.StartSleeper(t)
	dead := reapedPID(t)
	ledger.WriteProc(t, dir, live, ledger.ClaudeProc{PID: live, SessionID: "live", ProcStart: liveStart, Kind: "interactive", Status: ClaudeBusy})
	ledger.WriteProc(t, dir, daemon, ledger.ClaudeProc{PID: daemon, SessionID: "daemon", ProcStart: daemonStart, Kind: "daemon", Status: ClaudeIdle})
	ledger.WriteProc(t, dir, reused, ledger.ClaudeProc{PID: reused, SessionID: "reused", ProcStart: "Thu Jan  1 00:00:00 2015", Kind: "interactive", Status: ClaudeIdle})
	ledger.WriteProc(t, dir, older, ledger.ClaudeProc{PID: older, SessionID: "older", Kind: "bg", Status: ClaudeIdle}) // no procStart yet
	ledger.WriteProc(t, dir, misnamed, ledger.ClaudeProc{PID: live, SessionID: "misnamed", Kind: "interactive", Status: ClaudeIdle})
	ledger.WriteProc(t, dir, dead, ledger.ClaudeProc{PID: dead, SessionID: "dead", ProcStart: liveStart, Kind: "interactive", Status: ClaudeIdle})
	testkit.WriteFile(t, filepath.Join(dir, fmt.Sprintf("%d.0123abcd.key", live)), "token")
	var r ClaudeRegistry
	if got, want := liveIDs(r.Live(context.Background(), dir, now)), []string{"live:busy", "older:idle"}; !slices.Equal(got, want) {
		t.Fatalf("live = %v, want %v", got, want)
	}
	if r.Parent(live) != os.Getpid() {
		t.Errorf("parent of %d = %d, want %d", live, r.Parent(live), os.Getpid())
	}

	// Claude rewrites its file in place: a torn read keeps the last good parse.
	testkit.WriteFile(t, filepath.Join(dir, fmt.Sprintf("%d.json", live)), `{"pid": `)
	if got := liveIDs(r.Live(context.Background(), dir, now)); !slices.Contains(got, "live:busy") {
		t.Errorf("after a torn write: %v", got)
	}
	ledger.WriteProc(t, dir, live, ledger.ClaudeProc{PID: live, SessionID: "live", ProcStart: liveStart, Kind: "interactive", Status: ClaudeWaiting})
	if got := liveIDs(r.Live(context.Background(), dir, now)); !slices.Contains(got, "live:waiting") {
		t.Errorf("after an update: %v", got)
	}
}

func TestClaudeRegistryNoticesExitsAtOnce(t *testing.T) {
	dir := t.TempDir()
	cmd := exec.Command("sleep", "60")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	pid := cmd.Process.Pid
	ledger.WriteProc(t, dir, pid, ledger.ClaudeProc{PID: pid, SessionID: "s", ProcStart: testkit.ProcStartOf(t, pid), Kind: "interactive", Status: ClaudeIdle})
	var r ClaudeRegistry
	now := time.Now()
	if got := r.Live(context.Background(), dir, now); len(got) != 1 {
		t.Fatalf("live = %v", got)
	}
	_ = cmd.Process.Kill()
	_ = cmd.Wait()
	if got := r.Live(context.Background(), dir, now); len(got) != 0 { // within procRecheck: kill(pid, 0) alone tells
		t.Errorf("after the exit: %v", got)
	}
}

func TestPsProcs(t *testing.T) {
	pid, start := testkit.StartSleeper(t)
	dead := reapedPID(t)
	got, err := psProcs(context.Background(), []int{pid, dead})
	if err != nil {
		t.Fatal(err)
	}
	if in, ok := got[pid]; !ok || in.start != journal.NormalizeSpace(start) || in.ppid != os.Getpid() {
		t.Errorf("ps of %d = %+v, want start %q, parent %d", pid, in, start, os.Getpid())
	}
	if _, ok := got[dead]; ok {
		t.Errorf("a dead pid is listed: %v", got)
	}
}

func TestStartTimes(t *testing.T) {
	var r ClaudeRegistry
	pid, _ := testkit.StartSleeper(t)
	dead := reapedPID(t)
	now := time.Now()
	got := r.StartTimes(context.Background(), []int{pid, dead}, now)
	if at, ok := got[pid]; !ok || at.After(now) || now.Sub(at) > time.Minute {
		t.Errorf("the sleeper started at %v (%v), now is %v", at, ok, now)
	}
	if _, ok := got[dead]; ok || len(got) != 1 {
		t.Errorf("start times %v", got)
	}
	if r.StartTimes(context.Background(), nil, now); len(r.starts) != 0 {
		t.Errorf("pids no longer asked about are kept: %v", r.starts)
	}
}

func TestRegistryPID(t *testing.T) {
	for name, want := range map[string]int{
		"123.json": 123, "98765.json": 98765,
		"1.json": 0, "0.json": 0, ".json": 0, "abc.json": 0, "+12.json": 0, "-5.json": 0, "12a.json": 0,
		"123.0123abcd.key": 0, "123.json.tmp": 0, "123": 0,
	} {
		if got, ok := registryPID(name); ok != (want != 0) || ok && got != want {
			t.Errorf("registryPID(%q) = %d, %v, want %d", name, got, ok, want)
		}
	}
}

func TestTmuxPaneOf(t *testing.T) {
	for field, want := range map[string][2]string{
		"PROJ-1003-claude:@3.%12": {"PROJ-1003-claude", "%12"},
		"0:@0.%0":                 {"0", "%0"},
		"":                        {},
		"name":                    {},
		":@1.%2":                  {},
		"name:@1":                 {},
		"name:@1.2":               {},
		"name:@1.%":               {},
	} {
		session, pane, ok := board.TmuxPaneOf(field)
		if [2]string{session, pane} != want || ok != (want[0] != "") {
			t.Errorf("tmuxPaneOf(%q) = %q, %q, %v, want %v", field, session, pane, ok, want)
		}
	}
}

// A registered claude's process start is its entry's startedAt; a background session's entry with
// none falls back to its procStart (W116); an interactive one with none has no start known.
func TestProcStarted(t *testing.T) {
	ms := time.Date(2026, 12, 22, 9, 30, 0, 0, time.UTC)
	ps := "Tue Dec 22 09:31:00 2026"
	for _, c := range []struct {
		name string
		p    *ledger.ClaudeProc
		want time.Time
	}{
		{"no entry", nil, time.Time{}},
		{"startedAt", &ledger.ClaudeProc{Kind: "interactive", StartedAt: ms.UnixMilli(), ProcStart: ps}, ms},
		{"startedAt of a background session", &ledger.ClaudeProc{Kind: "bg", StartedAt: ms.UnixMilli(), ProcStart: ps}, ms},
		{"a background session with procStart alone", &ledger.ClaudeProc{Kind: "bg", ProcStart: "Tue Dec 22  09:31:00 2026"}, time.Date(2026, 12, 22, 9, 31, 0, 0, time.UTC)},
		{"an interactive session with procStart alone", &ledger.ClaudeProc{Kind: "interactive", ProcStart: ps}, time.Time{}},
		{"a background session with neither", &ledger.ClaudeProc{Kind: "bg"}, time.Time{}},
	} {
		if got := ProcStarted(c.p); !got.Equal(c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}
