//go:build darwin || linux

package terminal

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
)

// Remote Control keeps a `claude remote-control` server running in a session of the terminals' tmux
// server, so that claude.ai/code and the Claude app can always reach a Claude Code on this machine:
// started with Workbench, started again whenever it is gone or has exited, and left running across
// Workbench's own restarts, as tmux sessions are. remote_control turns it on.
//
// The session belongs to no workspace, and the dashboard leaves it and the sessions it runs out
// (WithoutRemoteControl): it is Workbench's own process, which the status bar shows.
//
//   - GET /api/remote-control answers its state: {enabled, session, dir, running, starts, startedAt,
//     lastExit, lastError, nextStart, url, sessions, capacity, permissionMode, modeSource}, url and the
//     sessions read off the server's screen when it shows them.
//
// It runs in Settings' permission mode, as a session start or resume does (startMode), unless
// remote_control.args names one (remoteMode); a Settings write that changes it starts it again.
//   - POST /api/remote-control/restart ends the server and starts a new one at once.

const (
	// remoteCheckEvery is how often the supervisor looks at the session.
	remoteCheckEvery = 15 * time.Second
	// remoteExitWait is how long a restart waits for the server it ended to exit before starting another.
	remoteExitWait = 10 * time.Second
	// remoteStable is how long a server must run for its exit not to count as a failed start.
	remoteStable = 2 * time.Minute
	// remoteBackoff and remoteMaxBackoff bound the wait before starting again after failed starts:
	// remoteBackoff after the first, doubling up to remoteMaxBackoff.
	remoteBackoff    = 10 * time.Second
	remoteMaxBackoff = 5 * time.Minute
)

// Where the server's permission mode comes from (remoteState.ModeSource).
const (
	modeFromArgs     = "args"     // a --permission-mode in remote_control.args, which wins
	modeFromSettings = "settings" // Settings' ticket_defaults.permission_mode
	modeFromDefault  = "default"  // neither: Workbench's default, config.DefaultPermissionMode
)

// remoteMode is the permission mode the server runs in and where it comes from: a --permission-mode
// in remote_control.args, else Settings' (td), else Workbench's default, as a session's start takes it.
func remoteMode(r *config.RemoteControlConfig, td config.TicketDefaults) (mode, source string) {
	for i, a := range r.Args {
		if v, ok := strings.CutPrefix(a, "--permission-mode="); ok {
			return v, modeFromArgs
		}
		if a == "--permission-mode" && i+1 < len(r.Args) {
			return r.Args[i+1], modeFromArgs
		}
	}
	if td.PermissionMode != "" {
		return td.PermissionMode, modeFromSettings
	}
	return td.Mode(), modeFromDefault
}

// remoteArgv is the pane command of the server: claude remote-control with its name, the args, and
// the permission mode of Settings (td) where the args name none.
func remoteArgv(claude []string, r *config.RemoteControlConfig, td config.TicketDefaults, host string) []string {
	args := append([]string{"remote-control", "--name", r.RemoteName(host)}, r.Args...)
	if mode, source := remoteMode(r, td); source != modeFromArgs {
		args = append(args, ModeArgs(mode)...)
	}
	return WithArgs(claude, args...)
}

// argv is the server's pane command as the config has it now.
func (sv *remoteSupervisor) argv() []string {
	return remoteArgv(sv.tm.Claude, sv.cfg, sv.tm.S.Cfg.TicketDefaults, sv.tm.Host)
}

// remoteSupervisor keeps the server's session running.
type remoteSupervisor struct {
	tm   *Terminals
	cfg  *config.RemoteControlConfig
	now  func() time.Time
	poke chan struct{} // has the loop check at once: Settings changed

	mu        sync.Mutex
	running   bool
	starts    int       // sessions this Workbench started
	startedAt time.Time // when the running session started, by this Workbench or one before
	failures  int       // starts in a row whose server exited before remoteStable
	nextStart time.Time // no start before then, after failed starts
	lastExit  string    // how the last server ended
	lastError string    // why the last check or start failed
	// A replacement put off while a remote session runs through the server (deferReplace): the mode
	// the running server has, as its launch says, and the one it restarts with.
	ranMode, pendingMode string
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
	URL       string `json:"url,omitempty"`       // the claude.ai/code link the server shows
	Sessions  int    `json:"sessions"`            // the sessions it runs, as its screen counts them
	Capacity  int    `json:"capacity,omitempty"`  // how many it may run
	// The permission mode it runs in, and where that comes from: args, settings or default (remoteMode).
	PermissionMode string `json:"permissionMode,omitempty"`
	ModeSource     string `json:"modeSource,omitempty"`
	// PendingMode is the mode a replacement put off while a remote session runs restarts it with.
	PendingMode string `json:"pendingMode,omitempty"`
}

// superviseRemoteControl starts the supervisor where remote_control is set, and adds its route either
// way, so that the page can tell it is off.
func (tm *Terminals) superviseRemoteControl(mux *http.ServeMux) {
	r := tm.S.Cfg.EffectiveRemoteControl()
	var sv *remoteSupervisor
	if r != nil {
		sv = &remoteSupervisor{tm: tm, cfg: r, now: time.Now, poke: make(chan struct{}, 1)}
		stop := make(chan struct{})
		tm.S.OnStop(func(time.Time) { close(stop) })
		tm.S.OnSettings(func(keys []string) {
			if slices.Contains(keys, "ticket_defaults") {
				select {
				case sv.poke <- struct{}{}:
				default:
				}
			}
		})
		go sv.loop(stop)
	}
	mux.HandleFunc("GET /api/remote-control", tm.handle(func(w http.ResponseWriter, _ *http.Request) {
		st := sv.state()
		if st.Running {
			if screen, err := tm.Tmux.Run([]string{"capture-pane", "-p", "-J", "-t", TargetPane(remoteSession)}); err == nil {
				st.URL, st.Sessions, st.Capacity = remoteScreenFacts(screen)
			}
		}
		httpx.WriteJSON(w, st)
	}))
	mux.HandleFunc("POST /api/remote-control/restart", tm.handle(func(w http.ResponseWriter, _ *http.Request) {
		if sv == nil {
			httpx.HTTPErr(w, http.StatusConflict, errors.New("remote control is off: set remote_control in the config"))
			return
		}
		if err := sv.restart(); err != nil {
			httpx.HTTPErr(w, http.StatusInternalServerError, err)
			return
		}
		httpx.WriteJSON(w, sv.state())
	}))
}

// restart ends the server and starts a new one at once, forgetting the failed starts before.
func (sv *remoteSupervisor) restart() error {
	if err := sv.tm.Ready(); err != nil {
		return err
	}
	sv.mu.Lock()
	defer sv.mu.Unlock()
	if err := sv.kill(); err != nil {
		return err
	}
	sv.running, sv.failures, sv.nextStart, sv.startedAt = false, 0, time.Time{}, time.Time{}
	slog.Info("remote control restarted by hand", "session", remoteSession)
	sv.start(sv.now(), sv.argv())
	if sv.lastError != "" {
		return errors.New(sv.lastError)
	}
	return nil
}

var (
	remoteURLRe      = regexp.MustCompile(`https://claude\.ai/code\S*`)
	remoteCapacityRe = regexp.MustCompile(`Capacity:\s*(\d+)/(\d+)`)
)

// remoteScreenFacts reads what the server's screen shows: its claude.ai/code link, and how many
// sessions it runs of how many it may; "" and zeros for what it does not show.
func remoteScreenFacts(screen string) (url string, sessions, capacity int) {
	url = remoteURLRe.FindString(screen)
	if m := remoteCapacityRe.FindStringSubmatch(screen); m != nil {
		sessions, _ = strconv.Atoi(m[1])
		capacity, _ = strconv.Atoi(m[2])
	}
	return url, sessions, capacity
}

func (sv *remoteSupervisor) loop(stop <-chan struct{}) {
	slog.Info("remote control on", "session", remoteSession, "dir", sv.cfg.RemoteDir())
	tick := time.NewTicker(remoteCheckEvery)
	defer tick.Stop()
	for {
		sv.check()
		select {
		case <-stop:
			return
		case <-tick.C:
		case <-sv.poke:
		}
	}
}

// check looks at the session once: a running server is left alone, an exited one is removed, and a
// missing one started, unless failed starts have it wait. A running server started with another dir
// or other arguments than the config now gives, by an earlier Workbench or before Settings changed
// its permission mode, is replaced at once while no remote session runs through it, else once the
// last one ends (deferReplace), so that a change in Settings never cuts off a session in use.
func (sv *remoteSupervisor) check() {
	if err := sv.tm.Ready(); err != nil {
		sv.fail(err)
		return
	}
	pane, err := sv.pane()
	if err != nil && !errors.Is(err, ErrNoSession) {
		sv.fail(err)
		return
	}
	now := sv.now()
	sv.mu.Lock()
	defer sv.mu.Unlock()
	argv := sv.argv()
	stale := pane != nil && !pane.dead && (pane.launch != LaunchJSON(argv) || pane.dir != sv.cfg.RemoteDir() || pane.workspace != "")
	if stale && sv.deferReplace(pane.launch) {
		sv.running, sv.lastError = true, ""
		return
	}
	sv.ranMode, sv.pendingMode = "", ""
	if stale {
		slog.Info("remote control replaced: its config or permission mode changed", "session", remoteSession, "dir", sv.cfg.RemoteDir())
		if err := sv.kill(); err != nil {
			sv.running, sv.lastError = false, err.Error()
			return
		}
		pane = nil
		sv.running, sv.startedAt, sv.failures, sv.nextStart = false, time.Time{}, 0, time.Time{}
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

// deferReplace reports whether a replacement waits: while the server's screen counts a session in
// use. It keeps the mode the server runs in (its launch's) and the one it restarts with, for the
// menu to say so. Called with sv.mu held.
func (sv *remoteSupervisor) deferReplace(launch string) bool {
	screen, err := sv.tm.Tmux.Run([]string{"capture-pane", "-p", "-J", "-t", TargetPane(remoteSession)})
	if err != nil {
		return false
	}
	if _, inUse, _ := remoteScreenFacts(screen); inUse == 0 {
		return false
	}
	next, _ := remoteMode(sv.cfg, sv.tm.S.Cfg.TicketDefaults)
	if sv.pendingMode != next {
		slog.Info("remote control restarts once its remote session ends", "session", remoteSession, "mode", next)
	}
	sv.ranMode, sv.pendingMode = launchMode(launch), next
	return true
}

// launchMode is the --permission-mode a pane's launch (LaunchJSON) gives, "" when it names none.
func launchMode(launch string) string {
	var argv []string
	if json.Unmarshal([]byte(launch), &argv) != nil {
		return ""
	}
	for i, a := range argv {
		if v, ok := strings.CutPrefix(a, "--permission-mode="); ok {
			return v
		}
		if a == "--permission-mode" && i+1 < len(argv) {
			return argv[i+1]
		}
	}
	return ""
}

// kill removes the session, then waits up to remoteExitWait for its server to exit: a server started
// while the one before still holds its claude.ai/code environment exits at once (status 69). One
// already gone is no error.
func (sv *remoteSupervisor) kill() error {
	pid := 0
	if out, err := sv.tm.Tmux.Run([]string{"display-message", "-p", "-t", TargetPane(remoteSession), "#{?pane_dead,0,#{pane_pid}}"}); err == nil {
		pid, _ = strconv.Atoi(strings.TrimSpace(out))
	}
	if _, err := sv.tm.Tmux.Run([]string{"kill-session", "-t", TargetSession(remoteSession)}); err != nil && !errors.Is(err, ErrNoSession) {
		return err
	}
	if pid > 1 && !waitExited(pid, remoteExitWait) {
		slog.Warn("remote control's server is still running after its session ended", "pid", pid, "waited", remoteExitWait)
	}
	return nil
}

// waitExited waits up to wait for the process pid to be gone, and reports whether it is.
func waitExited(pid int, wait time.Duration) bool {
	deadline := time.Now().Add(wait)
	for syscall.Kill(pid, 0) == nil {
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(50 * time.Millisecond)
	}
	return true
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
	dir := sv.cfg.RemoteDir()
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		sv.lastError = fmt.Sprintf("remote_control.dir %s is not a folder", dir)
		return
	}
	n := NewSessionCmd{Name: remoteSession, Dir: dir, Cols: 120, Rows: 40, Env: AgentEnv, Argv: argv,
		Tags: append(SessionTags("", "", keys.SessionClaude, remoteRole, "", argv), [2]string{"@cb_remote_dir", dir}), KeepDead: true}
	sv.tm.Mu.Lock()
	err := sv.tm.Tmux.NewSession(n)
	sv.tm.Mu.Unlock()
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
	dead      bool
	status    string // the exit status of a dead pane; "" when a signal ended it
	created   time.Time
	launch    string // @cb_launch, the pane command it started with
	dir       string // @cb_remote_dir, the dir it started in
	workspace string // @cb_workspace, none since the server belongs to no workspace
}

// pane reads the session's pane; ErrNoSession when there is none.
func (sv *remoteSupervisor) pane() (*remotePane, error) {
	out, err := sv.tm.Tmux.Run([]string{"list-panes", "-t", TargetPane(remoteSession), "-F",
		"#{pane_dead}\x1f#{pane_dead_status}\x1f#{session_created}\x1f#{@cb_launch}\x1f#{@cb_remote_dir}\x1f#{@cb_workspace}"})
	if err != nil {
		return nil, err
	}
	return parseRemotePane(out)
}

func parseRemotePane(out string) (*remotePane, error) {
	line, _, _ := strings.Cut(strings.TrimSpace(out), "\n")
	f := strings.Split(line, "\x1f")
	if len(f) != 6 {
		return nil, fmt.Errorf("tmux list-panes: unexpected %q", line)
	}
	p := &remotePane{dead: f[0] == "1", status: f[1], launch: f[3], dir: f[4], workspace: f[5]}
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
	st := remoteState{Enabled: true, Session: remoteSession, Dir: sv.cfg.RemoteDir(), Running: sv.running, Starts: sv.starts,
		LastExit: sv.lastExit, LastError: sv.lastError}
	st.PermissionMode, st.ModeSource = remoteMode(sv.cfg, sv.tm.S.Cfg.TicketDefaults)
	if sv.pendingMode != "" {
		st.PendingMode = sv.pendingMode
		if sv.ranMode != "" {
			st.PermissionMode = sv.ranMode
		}
	}
	if !sv.startedAt.IsZero() {
		st.StartedAt = sv.startedAt.Unix()
	}
	if !sv.running && sv.now().Before(sv.nextStart) {
		st.NextStart = sv.nextStart.Unix()
	}
	return st
}
