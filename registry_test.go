package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// startSleeper starts a sleeping child and returns its pid and its start time as Claude records it.
func startSleeper(t *testing.T) (int, string) {
	t.Helper()
	cmd := exec.Command("sleep", "60")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	return cmd.Process.Pid, procStartOf(t, cmd.Process.Pid)
}

// startShellChild starts a shell running sleep as its child, as when claude is started from a
// terminal's shell, and returns the shell's pid, the child's pid and the child's start time.
func startShellChild(t *testing.T) (shell, child int, start string) {
	t.Helper()
	cmd := exec.Command("sh", "-c", "sleep 60 & echo $!; wait")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL); _ = cmd.Wait() })
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	if child, err = strconv.Atoi(strings.TrimSpace(line)); err != nil {
		t.Fatal(err)
	}
	return cmd.Process.Pid, child, procStartOf(t, child)
}

// reapedPID returns the pid of a process that has exited and been reaped.
func reapedPID(t *testing.T) int {
	t.Helper()
	cmd := exec.Command("true")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	return cmd.Process.Pid
}

func procStartOf(t *testing.T, pid int) string {
	t.Helper()
	cmd := exec.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(pid))
	cmd.Env = append(os.Environ(), "LC_ALL=C", "TZ=UTC")
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(out))
}

// writeProc writes a registry file as Claude does, with the messaging socket the dashboard must not
// pass on.
func writeProc(t *testing.T, dir string, pid int, p claudeProc) {
	t.Helper()
	data, err := json.Marshal(struct {
		claudeProc
		MessagingSocketPath string `json:"messagingSocketPath"`
		PeerProtocol        int    `json:"peerProtocol"`
	}{p, "/tmp/claude-messaging.sock", 1})
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, fmt.Sprintf("%d.json", pid)), string(data))
}

func liveIDs(procs []claudeProc) []string {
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
	live, liveStart := startSleeper(t)
	daemon, daemonStart := startSleeper(t)
	reused, _ := startSleeper(t)
	older, _ := startSleeper(t)
	misnamed, _ := startSleeper(t)
	dead := reapedPID(t)
	writeProc(t, dir, live, claudeProc{PID: live, SessionID: "live", ProcStart: liveStart, Kind: "interactive", Status: claudeBusy})
	writeProc(t, dir, daemon, claudeProc{PID: daemon, SessionID: "daemon", ProcStart: daemonStart, Kind: "daemon", Status: claudeIdle})
	writeProc(t, dir, reused, claudeProc{PID: reused, SessionID: "reused", ProcStart: "Thu Jan  1 00:00:00 2015", Kind: "interactive", Status: claudeIdle})
	writeProc(t, dir, older, claudeProc{PID: older, SessionID: "older", Kind: "bg", Status: claudeIdle}) // no procStart yet
	writeProc(t, dir, misnamed, claudeProc{PID: live, SessionID: "misnamed", Kind: "interactive", Status: claudeIdle})
	writeProc(t, dir, dead, claudeProc{PID: dead, SessionID: "dead", ProcStart: liveStart, Kind: "interactive", Status: claudeIdle})
	writeFile(t, filepath.Join(dir, fmt.Sprintf("%d.0123abcd.key", live)), "token")
	var r claudeRegistry
	if got, want := liveIDs(r.live(context.Background(), dir, now)), []string{"live:busy", "older:idle"}; !slices.Equal(got, want) {
		t.Fatalf("live = %v, want %v", got, want)
	}
	if r.parent(live) != os.Getpid() {
		t.Errorf("parent of %d = %d, want %d", live, r.parent(live), os.Getpid())
	}

	// Claude rewrites its file in place: a torn read keeps the last good parse.
	writeFile(t, filepath.Join(dir, fmt.Sprintf("%d.json", live)), `{"pid": `)
	if got := liveIDs(r.live(context.Background(), dir, now)); !slices.Contains(got, "live:busy") {
		t.Errorf("after a torn write: %v", got)
	}
	writeProc(t, dir, live, claudeProc{PID: live, SessionID: "live", ProcStart: liveStart, Kind: "interactive", Status: claudeWaiting})
	if got := liveIDs(r.live(context.Background(), dir, now)); !slices.Contains(got, "live:waiting") {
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
	writeProc(t, dir, pid, claudeProc{PID: pid, SessionID: "s", ProcStart: procStartOf(t, pid), Kind: "interactive", Status: claudeIdle})
	var r claudeRegistry
	now := time.Now()
	if got := r.live(context.Background(), dir, now); len(got) != 1 {
		t.Fatalf("live = %v", got)
	}
	_ = cmd.Process.Kill()
	_ = cmd.Wait()
	if got := r.live(context.Background(), dir, now); len(got) != 0 { // within procRecheck: kill(pid, 0) alone tells
		t.Errorf("after the exit: %v", got)
	}
}

func TestPsProcs(t *testing.T) {
	pid, start := startSleeper(t)
	dead := reapedPID(t)
	got, err := psProcs(context.Background(), []int{pid, dead})
	if err != nil {
		t.Fatal(err)
	}
	if in, ok := got[pid]; !ok || in.start != normalizeSpace(start) || in.ppid != os.Getpid() {
		t.Errorf("ps of %d = %+v, want start %q, parent %d", pid, in, start, os.Getpid())
	}
	if _, ok := got[dead]; ok {
		t.Errorf("a dead pid is listed: %v", got)
	}
}

func TestStartTimes(t *testing.T) {
	var r claudeRegistry
	pid, _ := startSleeper(t)
	dead := reapedPID(t)
	now := time.Now()
	got := r.startTimes(context.Background(), []int{pid, dead}, now)
	if at, ok := got[pid]; !ok || at.After(now) || now.Sub(at) > time.Minute {
		t.Errorf("the sleeper started at %v (%v), now is %v", at, ok, now)
	}
	if _, ok := got[dead]; ok || len(got) != 1 {
		t.Errorf("start times %v", got)
	}
	if r.startTimes(context.Background(), nil, now); len(r.starts) != 0 {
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
		session, pane, ok := tmuxPaneOf(field)
		if [2]string{session, pane} != want || ok != (want[0] != "") {
			t.Errorf("tmuxPaneOf(%q) = %q, %q, %v, want %v", field, session, pane, ok, want)
		}
	}
}
