//go:build darwin || linux

package terminal

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestCheckRemoteControl(t *testing.T) {
	ok := []*configpkg.RemoteControlConfig{
		nil,
		{},
		{Dir: "~/src", Name: "Workbench mac", Args: []string{"--permission-mode", "auto", "--spawn=worktree"}},
	}
	for _, r := range ok {
		if err := configpkg.CheckRemoteControl(r); err != nil {
			t.Errorf("%+v: %v", r, err)
		}
	}
	for _, tc := range []struct {
		r    configpkg.RemoteControlConfig
		want string
	}{
		{configpkg.RemoteControlConfig{Dir: "src"}, "remote_control.dir"},
		{configpkg.RemoteControlConfig{Name: "-x"}, "remote_control.name"},
		{configpkg.RemoteControlConfig{Name: "a;b"}, "remote_control.name"},
		{configpkg.RemoteControlConfig{Args: []string{"--name", "x"}}, "--name"},
		{configpkg.RemoteControlConfig{Args: []string{"--session-id=abc"}}, "--session-id"},
		{configpkg.RemoteControlConfig{Args: []string{"-c"}}, "-c"},
		{configpkg.RemoteControlConfig{Args: []string{"a\nb"}}, "control character"},
		{configpkg.RemoteControlConfig{Args: make([]string, configpkg.MaxRemoteArgs+1)}, "at most"},
	} {
		if err := configpkg.CheckRemoteControl(&tc.r); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%+v: %v, want an error naming %s", tc.r, err, tc.want)
		}
	}
}

func TestLoadConfig_RemoteControl(t *testing.T) {
	c, err := configpkg.LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","remote_control":{"dir":"/tmp","args":["--permission-mode","auto"]}}`))
	if err != nil {
		t.Fatal(err)
	}
	if r := c.EffectiveRemoteControl(); r == nil || r.RemoteDir() != "/tmp" || strings.Join(r.Args, " ") != "--permission-mode auto" {
		t.Errorf("remote_control = %+v", r)
	}
	_, err = configpkg.LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","remote_control":{"args":["--name","x"]}}`))
	if err == nil || !strings.Contains(err.Error(), "remote_control.args") {
		t.Errorf("err = %v, want remote_control.args refused", err)
	}
	c, err = configpkg.LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`))
	if err != nil || c.EffectiveRemoteControl() != nil {
		t.Errorf("left out: %+v, %v", c.EffectiveRemoteControl(), err)
	}
}

func TestRemoteName(t *testing.T) {
	if got := (&configpkg.RemoteControlConfig{}).RemoteName("devbox.local"); got != "Workbench devbox" {
		t.Errorf("default name = %q", got)
	}
	if got := (&configpkg.RemoteControlConfig{Name: "phone"}).RemoteName("devbox"); got != "phone" {
		t.Errorf("set name = %q", got)
	}
}

func TestParseRemotePane(t *testing.T) {
	p, err := parseRemotePane("1\x1f137\x1f1700000000\x1f[\"claude\"]\x1f/src\x1f\n")
	if err != nil || !p.dead || p.status != "137" || p.created.Unix() != 1700000000 || p.launch != `["claude"]` || p.dir != "/src" {
		t.Errorf("dead pane = %+v, %v", p, err)
	}
	p, err = parseRemotePane("0\x1f\x1f1700000000\x1f\x1f\x1f/ws\n")
	if err != nil || p.dead || p.status != "" || p.workspace != "/ws" {
		t.Errorf("live pane = %+v, %v", p, err)
	}
	if _, err := parseRemotePane("garbage"); err == nil {
		t.Error("garbage parsed")
	}
}

// testClock is a clock a test moves by hand.
type testClock struct{ at time.Time }

func (c *testClock) now() time.Time          { return c.at }
func (c *testClock) advance(d time.Duration) { c.at = c.at.Add(d) }

// newTestSupervisor is a supervisor on a private tmux server whose claude is cmd, working in a
// temporary folder, on a clock the test moves.
func newTestSupervisor(t *testing.T, cmd []string, args ...string) (*remoteSupervisor, *testClock, string) {
	t.Helper()
	tm, _ := NewTestTerminals(t, &configpkg.Config{})
	tm.Claude = cmd
	dir := testkit.RealTempDir(t)
	clock := &testClock{at: time.Now()}
	return &remoteSupervisor{tm: tm, cfg: &configpkg.RemoteControlConfig{Dir: dir, Name: "wb", Args: args}, now: clock.now}, clock, dir
}

func waitPaneDead(t *testing.T, sv *remoteSupervisor) {
	t.Helper()
	if !testkit.Eventually(5*time.Second, func() bool { p, err := sv.pane(); return err == nil && p.dead }) {
		t.Fatal("the stand-in never exited")
	}
}

func TestRemoteSupervisor_StartsOnceAndRestartsWhatIsGone(t *testing.T) {
	cmd, record := testkit.ClaudeStandIn(t, "")
	sv, clock, dir := newTestSupervisor(t, cmd, "--permission-mode", "auto")

	sv.check()
	if st := sv.state(); !st.Running || st.Starts != 1 || st.Dir != dir || st.LastError != "" {
		t.Fatalf("after the first check: %+v", st)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 1 }) {
		t.Fatal("the stand-in never ran")
	}
	if got := testkit.Runs(record)[0]; !strings.HasPrefix(got, "remote-control\n--name\nwb\n--permission-mode\nauto\n") {
		t.Errorf("argv = %q", got)
	}
	cwd, _ := sv.tm.Tmux.Run([]string{"display-message", "-p", "-t", TargetPane(remoteSession), "#{pane_current_path}\x1f#{@cb_role}\x1f#{@cb_kind}\x1f#{@cb_workspace}\x1f#{@cb_remote_dir}"})
	if want := dir + "\x1f" + remoteRole + "\x1f" + keys.SessionClaude + "\x1f\x1f" + dir; strings.TrimSpace(cwd) != want {
		t.Errorf("pane = %q, want %q", strings.TrimSpace(cwd), want)
	}

	clock.advance(remoteCheckEvery)
	sv.check()
	if st := sv.state(); st.Starts != 1 || !st.Running {
		t.Errorf("a running server was started again: %+v", st)
	}

	if _, err := sv.tm.Tmux.Run([]string{"kill-session", "-t", TargetSession(remoteSession)}); err != nil {
		t.Fatal(err)
	}
	clock.advance(remoteCheckEvery)
	sv.check()
	if st := sv.state(); st.Starts != 2 || !st.Running {
		t.Errorf("a killed session was not started again: %+v", st)
	}
}

func TestRemoteSupervisor_AdoptsTheSessionOfAnEarlierWorkbench(t *testing.T) {
	cmd, _ := testkit.ClaudeStandIn(t, "")
	first, _, _ := newTestSupervisor(t, cmd)
	first.check()
	again := &remoteSupervisor{tm: first.tm, cfg: first.cfg, now: time.Now}
	again.check()
	if st := again.state(); !st.Running || st.Starts != 0 || st.StartedAt == 0 {
		t.Errorf("a restarted Workbench did not adopt the running server: %+v", st)
	}
}

func TestRemoteSupervisor_ReplacesAServerStartedWithAnotherConfig(t *testing.T) {
	cmd, record := testkit.ClaudeStandIn(t, "")
	first, _, dir := newTestSupervisor(t, cmd, "--permission-mode", "default")
	first.check()
	if !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 1 }) {
		t.Fatal("the first server never ran")
	}
	changed := &remoteSupervisor{tm: first.tm, cfg: &configpkg.RemoteControlConfig{Dir: dir, Name: "wb", Args: []string{"--permission-mode", "auto"}}, now: time.Now}
	changed.check()
	if st := changed.state(); !st.Running || st.Starts != 1 {
		t.Fatalf("a server of other args was not replaced: %+v", st)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 2 }) {
		t.Fatalf("runs = %q", testkit.Runs(record))
	}
	if got := testkit.Runs(record)[1]; !strings.Contains(got, "--permission-mode\nauto\n") {
		t.Errorf("the replacement runs %q", got)
	}
	changed.check()
	if st := changed.state(); st.Starts != 1 {
		t.Errorf("its own server was replaced: %+v", st)
	}
}

func TestRemoteSupervisor_BacksOffAServerThatKeepsExiting(t *testing.T) {
	cmd, record := testkit.ClaudeStandIn(t, "3")
	sv, clock, _ := newTestSupervisor(t, cmd)

	sv.check()
	waitPaneDead(t, sv)
	clock.advance(remoteCheckEvery)
	sv.check()
	st := sv.state()
	if st.Running || st.Starts != 1 || st.LastExit != "3" || st.NextStart != clock.now().Add(remoteBackoff).Unix() {
		t.Fatalf("after the first exit: %+v", st)
	}
	if sv.tm.Tmux.HasSession(remoteSession) {
		t.Error("the dead session was kept")
	}

	clock.advance(remoteBackoff - time.Second)
	sv.check()
	if st := sv.state(); st.Starts != 1 {
		t.Errorf("started again inside the backoff: %+v", st)
	}

	clock.advance(time.Second)
	sv.check()
	waitPaneDead(t, sv)
	clock.advance(remoteCheckEvery)
	sv.check()
	if st := sv.state(); st.Starts != 2 || st.NextStart != clock.now().Add(2*remoteBackoff).Unix() {
		t.Errorf("the second failure did not double the wait: %+v", st)
	}
	if n := len(testkit.Runs(record)); n != 2 {
		t.Errorf("%d runs, want 2", n)
	}
}

func TestRemoteSupervisor_ExitAfterAStableRunRestartsAtOnce(t *testing.T) {
	cmd, _ := testkit.ClaudeStandIn(t, "0")
	sv, clock, _ := newTestSupervisor(t, cmd)
	sv.failures = 3

	sv.check()
	waitPaneDead(t, sv)
	clock.advance(remoteStable)
	sv.check()
	if st := sv.state(); st.Starts != 2 || st.NextStart != 0 || st.LastExit != "0" {
		t.Errorf("a server that ran %v was not started again at once: %+v", remoteStable, st)
	}
}

func TestRemoteSupervisor_MissingDirIsAnError(t *testing.T) {
	cmd, _ := testkit.ClaudeStandIn(t, "")
	sv, _, dir := newTestSupervisor(t, cmd)
	sv.cfg.Dir = filepath.Join(dir, "gone")
	sv.check()
	if st := sv.state(); st.Running || st.Starts != 0 || !strings.Contains(st.LastError, "is not a folder") {
		t.Errorf("state = %+v", st)
	}
}

func TestRemoteControlRoute(t *testing.T) {
	tm, _ := NewTestTerminals(t, &configpkg.Config{})
	mux := http.NewServeMux()
	tm.superviseRemoteControl(mux)
	rec := testkit.Call(t, mux, "GET", "/api/remote-control", nil)
	var st remoteState
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || rec.Code != http.StatusOK || st.Enabled {
		t.Errorf("off: %d %s", rec.Code, rec.Body)
	}

	cmd, _ := testkit.ClaudeStandIn(t, "")
	dir := testkit.RealTempDir(t)
	tm2, _ := NewTestTerminals(t, &configpkg.Config{RemoteControl: &configpkg.RemoteControlConfig{Dir: dir}})
	tm2.Claude = cmd
	mux2 := http.NewServeMux()
	tm2.superviseRemoteControl(mux2)
	t.Cleanup(func() { tm2.S.StopFeatures(time.Now()) })
	if !testkit.Eventually(5*time.Second, func() bool {
		rec := testkit.Call(t, mux2, "GET", "/api/remote-control", nil)
		return json.Unmarshal(rec.Body.Bytes(), &st) == nil && st.Running
	}) {
		t.Fatalf("never running: %+v", st)
	}
	if !st.Enabled || st.Session != remoteSession || st.Dir != dir || st.Starts != 1 {
		t.Errorf("on: %+v", st)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatal(err)
	}
}

func TestRemoteScreenFacts(t *testing.T) {
	screen := "·✔︎· Connected · ws\n    Capacity: 3/32 · New sessions will be created in the current directory\n" +
		"Continue coding in the Claude mobile app or https://claude.ai/code?environment=env_01abc\n"
	url, n, capacity := remoteScreenFacts(screen)
	if url != "https://claude.ai/code?environment=env_01abc" || n != 3 || capacity != 32 {
		t.Errorf("facts = %q %d %d", url, n, capacity)
	}
	if url, n, capacity := remoteScreenFacts("Trust /x? [y/N]"); url != "" || n != 0 || capacity != 0 {
		t.Errorf("a screen without them = %q %d %d", url, n, capacity)
	}
}

func TestRemoteControlRoute_Restart(t *testing.T) {
	tm, _ := NewTestTerminals(t, &configpkg.Config{})
	mux := http.NewServeMux()
	tm.superviseRemoteControl(mux)
	if rec := testkit.Call(t, mux, "POST", "/api/remote-control/restart", nil); rec.Code != http.StatusConflict {
		t.Errorf("restart while off: %d %s", rec.Code, rec.Body)
	}

	cmd, record := testkit.ClaudeStandIn(t, "3")
	sv, clock, _ := newTestSupervisor(t, cmd)
	sv.check()
	waitPaneDead(t, sv)
	clock.advance(remoteCheckEvery)
	sv.check()
	if st := sv.state(); st.NextStart == 0 {
		t.Fatalf("no backoff to clear: %+v", st)
	}
	if err := sv.restart(); err != nil {
		t.Fatal(err)
	}
	if st := sv.state(); !st.Running || st.Starts != 2 || st.NextStart != 0 {
		t.Errorf("after a restart: %+v", st)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 2 }) {
		t.Errorf("runs = %q", testkit.Runs(record))
	}
}

// The first server is seen to run before it is tagged and replaced: a server killed before its
// program got to record itself would leave one run in all, however right the replacement (r28).
func TestRemoteSupervisor_ReplacesAServerTaggedWithAWorkspace(t *testing.T) {
	cmd, record := testkit.ClaudeStandIn(t, "")
	sv, _, dir := newTestSupervisor(t, cmd)
	sv.check()
	if !testkit.Eventually(10*time.Second, func() bool { return len(testkit.Runs(record)) == 1 }) {
		t.Fatalf("the first server never ran: %q", testkit.Runs(record))
	}
	if _, err := sv.tm.Tmux.Run([]string{"set-option", "-t", TargetPane(remoteSession), "@cb_workspace", dir}); err != nil {
		t.Fatal(err)
	}
	again := &remoteSupervisor{tm: sv.tm, cfg: sv.cfg, now: time.Now}
	again.check()
	if st := again.state(); st.Starts != 1 || !testkit.Eventually(10*time.Second, func() bool { return len(testkit.Runs(record)) == 2 }) {
		t.Errorf("the session of an earlier Workbench, in a workspace, was kept: %+v", st)
	}
}

func TestWaitExited(t *testing.T) {
	cmd := exec.Command("/bin/sh", "-c", "exec sleep 300")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if waitExited(cmd.Process.Pid, 100*time.Millisecond) {
		t.Error("a running process counted as gone")
	}
	_ = cmd.Process.Kill()
	_ = cmd.Wait()
	if !waitExited(cmd.Process.Pid, time.Second) {
		t.Error("an ended process counted as running")
	}
}

func TestRemoteSupervisor_RestartWaitsForTheServerToExit(t *testing.T) {
	cmd, _ := testkit.ClaudeStandIn(t, "")
	sv, _, _ := newTestSupervisor(t, cmd)
	sv.check()
	out, err := sv.tm.Tmux.Run([]string{"display-message", "-p", "-t", TargetPane(remoteSession), "#{pane_pid}"})
	if err != nil {
		t.Fatal(err)
	}
	old, _ := strconv.Atoi(strings.TrimSpace(out))
	if err := sv.restart(); err != nil {
		t.Fatal(err)
	}
	if syscall.Kill(old, 0) == nil {
		t.Errorf("the new server started while the old one, %d, still ran", old)
	}
}

// Remote Control runs in Settings' permission mode, as session starts and resumes do, unless
// remote_control.args names one, which wins.
func TestRemoteArgvFollowsSettings(t *testing.T) {
	for _, c := range []struct {
		settings   string
		args       []string
		wantTail   []string
		wantMode   string
		wantSource string
	}{
		{"", nil, []string{"--permission-mode", "auto"}, "auto", modeFromDefault},
		{"plan", nil, []string{"--permission-mode", "plan"}, "plan", modeFromSettings},
		{"bypassPermissions", []string{"--verbose"}, []string{"--verbose", "--permission-mode", "bypassPermissions"}, "bypassPermissions", modeFromSettings},
		{"", []string{"--permission-mode", "default"}, []string{"--permission-mode", "default"}, "default", modeFromArgs},
		{"plan", []string{"--permission-mode", "acceptEdits"}, []string{"--permission-mode", "acceptEdits"}, "acceptEdits", modeFromArgs},
		{"plan", []string{"--permission-mode=acceptEdits", "--verbose"}, []string{"--permission-mode=acceptEdits", "--verbose"}, "acceptEdits", modeFromArgs},
	} {
		r := &configpkg.RemoteControlConfig{Name: "wb", Args: c.args}
		td := configpkg.TicketDefaults{PermissionMode: c.settings}
		got := remoteArgv([]string{"claude"}, r, td, "host")
		want := append([]string{"claude", "remote-control", "--name", "wb"}, c.wantTail...)
		if strings.Join(got, " ") != strings.Join(want, " ") {
			t.Errorf("settings %q, args %q: argv %q, want %q", c.settings, c.args, got, want)
		}
		if mode, source := remoteMode(r, td); mode != c.wantMode || source != c.wantSource {
			t.Errorf("settings %q, args %q: mode %q from %q, want %q from %q", c.settings, c.args, mode, source, c.wantMode, c.wantSource)
		}
	}
}

// A Settings write that changes the permission mode starts Remote Control again in it, at once; one
// whose args name a mode keeps running. The state says the mode and where it comes from.
func TestRemoteControlRestartsWhenSettingsChangeItsMode(t *testing.T) {
	for _, c := range []struct {
		name               string
		args               []string
		wantStarts         int
		wantMode, wantFrom string
	}{
		{"from Settings", nil, 2, "plan", modeFromSettings},
		{"args win", []string{"--permission-mode", "default"}, 1, "default", modeFromArgs},
	} {
		t.Run(c.name, func(t *testing.T) {
			cmd, record := testkit.ClaudeStandIn(t, "")
			dir := testkit.RealTempDir(t)
			tm, _ := NewTestTerminals(t, &configpkg.Config{RemoteControl: &configpkg.RemoteControlConfig{Dir: dir, Args: c.args}})
			tm.Claude = cmd
			tm.S.Cfg.Path = filepath.Join(t.TempDir(), "config.json")
			mux := http.NewServeMux()
			tm.superviseRemoteControl(mux)
			t.Cleanup(func() { tm.S.StopFeatures(time.Now()) })
			var st remoteState
			read := func() remoteState {
				rec := testkit.Call(t, mux, "GET", "/api/remote-control", nil)
				var s remoteState
				_ = json.Unmarshal(rec.Body.Bytes(), &s)
				return s
			}
			if !testkit.Eventually(5*time.Second, func() bool { st = read(); return st.Running && len(testkit.Runs(record)) == 1 }) {
				t.Fatalf("never running: %+v", st)
			}
			if c.args == nil && (st.PermissionMode != "auto" || st.ModeSource != modeFromDefault) {
				t.Errorf("before the write: %q from %q", st.PermissionMode, st.ModeSource)
			}
			if err := tm.S.ApplySettings(map[string]json.RawMessage{"ticket_defaults": json.RawMessage(`{"permission_mode":"plan"}`)}); err != nil {
				t.Fatal(err)
			}
			if !testkit.Eventually(5*time.Second, func() bool {
				st = read()
				return st.Running && st.Starts == c.wantStarts && len(testkit.Runs(record)) == c.wantStarts
			}) {
				t.Fatalf("after the write: %+v, runs %q", st, testkit.Runs(record))
			}
			if st.PermissionMode != c.wantMode || st.ModeSource != c.wantFrom {
				t.Errorf("mode %q from %q, want %q from %q", st.PermissionMode, st.ModeSource, c.wantMode, c.wantFrom)
			}
			if runs := testkit.Runs(record); !strings.Contains(runs[len(runs)-1], "--permission-mode\n"+c.wantMode+"\n") {
				t.Errorf("the server runs %q", runs[len(runs)-1])
			}
		})
	}
}

// A Settings change of the mode replaces the server at once with no remote session in use, and waits
// for the last one to end while one runs, the state saying the mode it runs in and the one it restarts
// with. The stand-in shows the capacity line the server's screen has, its count read from a file.
func TestRemoteControlModeChangeWaitsForTheRemoteSession(t *testing.T) {
	for _, c := range []struct {
		name               string
		inUse              string
		wantRuns           int
		wantMode, wantNext string
	}{
		{"no session in use: at once", "0", 2, "plan", ""},
		{"a session in use: waits", "1", 1, "auto", "plan"},
	} {
		t.Run(c.name, func(t *testing.T) {
			count := filepath.Join(t.TempDir(), "in-use")
			if err := os.WriteFile(count, []byte(c.inUse), 0o600); err != nil {
				t.Fatal(err)
			}
			record := filepath.Join(t.TempDir(), "claude-runs")
			script := `printf '%s\n' "$@" ---- >> "$0"; while :; do printf '\rCapacity: %s/32 ' "$(cat "$1")"; sleep 0.1; done`
			sv, _, _ := newTestSupervisor(t, []string{"/bin/sh", "-c", script, record, count})
			sv.check()
			screenSays := func(n string) bool {
				return testkit.Eventually(5*time.Second, func() bool {
					out, err := sv.tm.Tmux.Run([]string{"capture-pane", "-p", "-J", "-t", TargetPane(remoteSession)})
					return err == nil && strings.Contains(out, "Capacity: "+n+"/32")
				})
			}
			if !screenSays(c.inUse) {
				t.Fatal("the stand-in never showed its capacity")
			}
			sv.tm.S.Cfg.TicketDefaults.PermissionMode = "plan"
			sv.check()
			st := sv.state()
			if runs := len(testkit.Runs(record)); runs != c.wantRuns && !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == c.wantRuns }) {
				t.Errorf("runs %d, want %d", runs, c.wantRuns)
			}
			if st.PermissionMode != c.wantMode || st.PendingMode != c.wantNext || !st.Running {
				t.Errorf("state %q pending %q running %v, want %q pending %q", st.PermissionMode, st.PendingMode, st.Running, c.wantMode, c.wantNext)
			}
			if c.inUse == "0" {
				return
			}
			if err := os.WriteFile(count, []byte("0"), 0o600); err != nil {
				t.Fatal(err)
			}
			if !screenSays("0") {
				t.Fatal("the stand-in never showed the session ended")
			}
			sv.check()
			if st := sv.state(); st.PendingMode != "" || st.PermissionMode != "plan" || !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 2 }) {
				t.Errorf("once the session ended: %+v, runs %d", st, len(testkit.Runs(record)))
			}
		})
	}
}
