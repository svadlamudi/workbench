//go:build darwin || linux

package main

import (
	"cmp"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Remote Control keeps a `claude remote-control` server running in a session of the terminals' tmux
// server, so that claude.ai/code and the Claude app can always reach a Claude Code on this machine:
// started with Workbench, started again whenever it is gone or has exited, and left running across
// Workbench's own restarts, as tmux sessions are. remote_control turns it on.
//
//   - GET /api/remote-control answers its state: {enabled, session, dir, running, starts, startedAt,
//     lastExit, lastError, nextStart}.

const (
	// remoteSession is the tmux session the server runs in.
	remoteSession = "remote-control"
	// remoteRole tags the session (@cb_role) as Remote Control's.
	remoteRole = "remote-control"
	// remoteCheckEvery is how often the supervisor looks at the session.
	remoteCheckEvery = 15 * time.Second
	// remoteStable is how long a server must run for its exit not to count as a failed start.
	remoteStable = 2 * time.Minute
	// remoteBackoff and remoteMaxBackoff bound the wait before starting again after failed starts:
	// remoteBackoff after the first, doubling up to remoteMaxBackoff.
	remoteBackoff    = 10 * time.Second
	remoteMaxBackoff = 5 * time.Minute
)

// remoteArgv is the pane command of the server: claude remote-control with its name and the args.
func remoteArgv(claude []string, r *remoteControlConfig, host string) []string {
	return withArgs(claude, append([]string{"remote-control", "--name", r.remoteName(host)}, r.Args...)...)
}

// remoteSupervisor keeps the server's session running.
type remoteSupervisor struct {
	tm  *terminals
	cfg *remoteControlConfig
	now func() time.Time

	mu        sync.Mutex
	running   bool
	starts    int       // sessions this Workbench started
	startedAt time.Time // when the running session started, by this Workbench or one before
	failures  int       // starts in a row whose server exited before remoteStable
	nextStart time.Time // no start before then, after failed starts
	lastExit  string    // how the last server ended
	lastError string    // why the last check or start failed
}

// remoteState is GET /api/remote-control's answer.
type remoteState struct {
	Enabled   bool   `json:"enabled"`
	Session   string `json:"session,omitempty"`
	Dir       string `json:"dir,omitempty"`
	Running   bool   `json:"running"`
	Starts    int    `json:"starts"`
	StartedAt int64  `json:"startedAt,omitempty"` // unix time
	LastExit  string `json:"lastExit,omitempty"`
	LastError string `json:"lastError,omitempty"`
	NextStart int64  `json:"nextStart,omitempty"` // unix time; a wait after failed starts
}

// superviseRemoteControl starts the supervisor where remote_control is set, and adds its route either
// way, so that the page can tell it is off.
func (tm *terminals) superviseRemoteControl(mux *http.ServeMux) {
	r := tm.s.cfg.remoteControl()
	var sv *remoteSupervisor
	if r != nil {
		sv = &remoteSupervisor{tm: tm, cfg: r, now: time.Now}
		stop := make(chan struct{})
		tm.s.onStop(func(time.Time) { close(stop) })
		go sv.loop(stop)
	}
	mux.HandleFunc("GET /api/remote-control", tm.handle(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, sv.state())
	}))
}

func (sv *remoteSupervisor) loop(stop <-chan struct{}) {
	slog.Info("remote control on", "session", remoteSession, "dir", sv.cfg.remoteDir())
	tick := time.NewTicker(remoteCheckEvery)
	defer tick.Stop()
	for {
		sv.check()
		select {
		case <-stop:
			return
		case <-tick.C:
		}
	}
}

// check looks at the session once: a running server is left alone, an exited one is removed, and a
// missing one started, unless failed starts have it wait. A running server an earlier Workbench
// started with another dir or other arguments than remote_control now gives is replaced.
func (sv *remoteSupervisor) check() {
	if err := sv.tm.ready(); err != nil {
		sv.fail(err)
		return
	}
	pane, err := sv.pane()
	if err != nil && !errors.Is(err, errNoSession) {
		sv.fail(err)
		return
	}
	now := sv.now()
	sv.mu.Lock()
	defer sv.mu.Unlock()
	argv := remoteArgv(sv.tm.claude, sv.cfg, sv.tm.host)
	if pane != nil && !pane.dead && sv.startedAt.IsZero() && (pane.launch != launchJSON(argv) || pane.dir != sv.cfg.remoteDir()) {
		slog.Info("remote control replaced: remote_control changed", "session", remoteSession, "dir", sv.cfg.remoteDir())
		if err := sv.kill(); err != nil {
			sv.running, sv.lastError = false, err.Error()
			return
		}
		pane = nil
	}
	if pane != nil && !pane.dead {
		sv.running, sv.lastError = true, ""
		if sv.startedAt.IsZero() {
			sv.startedAt = pane.created
		}
		if now.Sub(sv.startedAt) >= remoteStable {
			sv.failures, sv.nextStart = 0, time.Time{}
		}
		return
	}
	sv.running = false
	if pane != nil {
		if sv.startedAt.IsZero() {
			sv.startedAt = pane.created
		}
		sv.ended(now, pane.status)
		if err := sv.kill(); err != nil {
			sv.lastError = err.Error()
			return
		}
	}
	if now.Before(sv.nextStart) {
		return
	}
	sv.start(now, argv)
}

// kill removes the session; one already gone is no error.
func (sv *remoteSupervisor) kill() error {
	if _, err := sv.tm.tmux.run([]string{"kill-session", "-t", targetSession(remoteSession)}); err != nil && !errors.Is(err, errNoSession) {
		return err
	}
	return nil
}

// ended records how the server ended, and counts an exit before remoteStable as a failed start,
// which puts the next start off.
func (sv *remoteSupervisor) ended(now time.Time, status string) {
	sv.lastExit = cmp.Or(status, "killed by a signal")
	slog.Warn("remote control exited", "session", remoteSession, "status", sv.lastExit)
	if !sv.startedAt.IsZero() && now.Sub(sv.startedAt) >= remoteStable {
		sv.failures = 0
	} else {
		sv.failures++
	}
	sv.startedAt = time.Time{}
	if sv.failures > 0 {
		wait := min(remoteBackoff<<min(sv.failures-1, 10), remoteMaxBackoff)
		sv.nextStart = now.Add(wait)
	}
}

// start creates the session, under the terminals' lock that guards session names. Called with sv.mu
// held.
func (sv *remoteSupervisor) start(now time.Time, argv []string) {
	dir := sv.cfg.remoteDir()
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		sv.lastError = fmt.Sprintf("remote_control.dir %s is not a folder", dir)
		return
	}
	n := newSessionCmd{name: remoteSession, dir: dir, cols: 120, rows: 40, env: agentEnv, argv: argv,
		tags: sessionTags(dir, "", sessionClaude, remoteRole, "", argv), keepDead: true}
	sv.tm.mu.Lock()
	err := sv.tm.tmux.newSession(n)
	sv.tm.mu.Unlock()
	if err != nil {
		sv.lastError = err.Error()
		slog.Warn("cannot start remote control", "session", remoteSession, "error", err)
		return
	}
	sv.starts++
	sv.running, sv.startedAt, sv.lastError = true, now, ""
	slog.Info("remote control started", "session", remoteSession, "dir", dir, "starts", sv.starts)
}

func (sv *remoteSupervisor) fail(err error) {
	sv.mu.Lock()
	defer sv.mu.Unlock()
	sv.running, sv.lastError = false, err.Error()
}

// remotePane is the server's pane as tmux shows it.
type remotePane struct {
	dead    bool
	status  string // the exit status of a dead pane; "" when a signal ended it
	created time.Time
	launch  string // @cb_launch, the pane command it started with
	dir     string // @cb_workspace, the dir it started in
}

// pane reads the session's pane; errNoSession when there is none.
func (sv *remoteSupervisor) pane() (*remotePane, error) {
	out, err := sv.tm.tmux.run([]string{"list-panes", "-t", targetPane(remoteSession), "-F",
		"#{pane_dead}\x1f#{pane_dead_status}\x1f#{session_created}\x1f#{@cb_launch}\x1f#{@cb_workspace}"})
	if err != nil {
		return nil, err
	}
	return parseRemotePane(out)
}

func parseRemotePane(out string) (*remotePane, error) {
	line, _, _ := strings.Cut(strings.TrimSpace(out), "\n")
	f := strings.Split(line, "\x1f")
	if len(f) != 5 {
		return nil, fmt.Errorf("tmux list-panes: unexpected %q", line)
	}
	p := &remotePane{dead: f[0] == "1", status: f[1], launch: f[3], dir: f[4]}
	if secs, err := strconv.ParseInt(f[2], 10, 64); err == nil {
		p.created = time.Unix(secs, 0)
	}
	return p, nil
}

// state is the supervisor's state; disabled for a nil one.
func (sv *remoteSupervisor) state() remoteState {
	if sv == nil {
		return remoteState{}
	}
	sv.mu.Lock()
	defer sv.mu.Unlock()
	st := remoteState{Enabled: true, Session: remoteSession, Dir: sv.cfg.remoteDir(), Running: sv.running, Starts: sv.starts,
		LastExit: sv.lastExit, LastError: sv.lastError}
	if !sv.startedAt.IsZero() {
		st.StartedAt = sv.startedAt.Unix()
	}
	if !sv.running && sv.now().Before(sv.nextStart) {
		st.NextStart = sv.nextStart.Unix()
	}
	return st
}
