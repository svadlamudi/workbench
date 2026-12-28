//go:build darwin || linux

package terminal

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// restart.go: the tracker of the Claude sessions a restart of the Mac stopped (resume after a
// restart, PLAN.md section 1). Every restartEvery it samples the boot time and the terminals' tmux
// server, keeps the Claude sessions running there (live) and those a signal ended a moment ago
// (ended), and once the boot time is later and the server is not the one it read them from, keeps
// them as the restart's record, which the dashboard offers to resume. Its state is restart.json, one
// per server, kept apart from the two *Terminals of a server.

// RestartFile is where the tracker keeps its state, set by main.go beside the activity store's; ""
// keeps it in memory and samples nothing by itself, as in tests, which call Sample.
var RestartFile string

const (
	restartEvery  = 10 * time.Second
	bootSlack     = 120              // seconds the boot time may move without meaning anything
	quitWindow    = 90 * time.Second // how long a session a signal ended waits to be told from a shutdown
	noServerGrace = 5 * time.Minute  // no tmux server this long with the Mac up: it was no restart
	seenStep      = time.Minute      // how often a change of seen alone is written
	probeTimeout  = 5 * time.Second
)

// ErrStaleRestart refuses an answer or a job for a restart that is not the one on record.
var ErrStaleRestart = errors.New("another restart happened since")

// RestartRecord is the one restart on record: its boot time (its identity), when it happened and
// was seen, the answer to it and the batch resume's job, and the sessions it stopped.
type RestartRecord struct {
	Boot       int64            `json:"boot"`
	At         string           `json:"at"`
	DetectedAt string           `json:"detectedAt"`
	Answered   string           `json:"answered"`
	Answer     string           `json:"answer"` // "", "not-now" or "resume"
	Job        string           `json:"job"`
	Sessions   []RestartSession `json:"sessions"`
}

// RestartSession is a session the restart stopped, as last seen running, and once it runs again
// (Resumed), what it runs as and how that was learned: "job", "route", "seen" or "replaced".
type RestartSession struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Ticket    string `json:"ticket"`
	Role      string `json:"role"`
	Workspace string `json:"workspace"`
	Cwd       string `json:"cwd"`
	Seen      string `json:"seen"`
	Resumed   string `json:"resumed"`
	ResumedAs string `json:"resumedAs"`
	How       string `json:"how"`
}

// OwnResumed tells whether the row's own conversation was resumed, not a fresh session started in
// its place.
func (s RestartSession) OwnResumed() bool { return s.Resumed != "" && s.How != "replaced" }

// tmuxIdentity tells one tmux server from another: its pid and when it started.
type tmuxIdentity struct {
	PID   int   `json:"pid"`
	Start int64 `json:"start"`
}

// restartLive is a Claude session as a sample saw it running.
type restartLive struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Ticket    string `json:"ticket"`
	Role      string `json:"role"`
	Workspace string `json:"workspace"`
	Cwd       string `json:"cwd"`
	Seen      string `json:"seen"`
}

// restartEnded is a session whose claude a signal ended, kept quitWindow in case the Mac is going
// down.
type restartEnded struct {
	restartLive
	EndedAt string `json:"endedAt"`
	Signal  int    `json:"signal"`
	Status  int    `json:"status"`
}

// restartState is restart.json.
type restartState struct {
	Version       int            `json:"version"`
	Boot          int64          `json:"boot"`
	Tmux          *tmuxIdentity  `json:"tmux"`
	NoServerSince string         `json:"noServerSince"`
	Live          []restartLive  `json:"live"`
	Ended         []restartEnded `json:"ended"`
	Restart       *RestartRecord `json:"restart"`
}

// restartPane is a pane of the tmux server as one sample reads it.
type restartPane struct {
	Session, Kind, Role, Ticket, Workspace, ClaudeSession, Cwd string
	Dead                                                       bool
	Told                                                       bool // a dead pane's end told: its exit status or signal
	Status, Signal                                             int
	WindowActive, PaneActive                                   bool
}

// restartProbe is what one sample reads of the tmux server: none (Server nil), or its identity and
// panes.
type restartProbe struct {
	Server *tmuxIdentity
	Panes  []restartPane
}

// Restart is a server's tracker. Boot, Probe and Now read the world; tests give their own.
type Restart struct {
	Path  string // restart.json; "" keeps the state in memory
	Boot  func() (int64, error)
	Probe func(ctx context.Context) (restartProbe, error)
	Now   func() time.Time

	mu        sync.Mutex
	st        restartState
	loaded    bool           // st holds the file's state (or a fresh one)
	stopped   bool           // the server stops: no sample runs and nothing is written
	gen       int            // counts Forget calls
	forgotten map[string]int // a session killed on purpose, by name: the Forget call's gen
	written   []byte         // what the file last got
	shape     []byte         // the same without seen, to tell a change of seen alone
	wroteAt   time.Time
}

// Restarts holds each server's tracker.
var Restarts serverpkg.PerServer // *server -> *Restart

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, RegisterRestart)
}

// RestartOf is the server's tracker; nil where the terminals are off.
func RestartOf(s *serverpkg.Server) *Restart {
	if r, ok := Restarts.Load(s); ok {
		return r.(*Restart)
	}
	return nil
}

// RegisterRestart makes the server's tracker where the terminals are. With a RestartFile it samples
// once at once, so the first dashboard already knows of a restart, and then every restartEvery until
// the server stops; without one (tests) it samples only when Sample is called.
func RegisterRestart(s *serverpkg.Server, _ *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	fresh := &Restart{Path: RestartFile, Boot: BootTime, Now: time.Now}
	fresh.Probe = func(ctx context.Context) (restartProbe, error) { return probeRestart(ctx, s.Cfg.EffectiveTmuxSocket()) }
	got, loaded := Restarts.LoadOrStore(s, fresh)
	if loaded || RestartFile == "" {
		return
	}
	r := got.(*Restart)
	stop := make(chan struct{})
	s.OnStop(func(time.Time) { r.Stop(); close(stop) })
	r.Sample(context.Background())
	go r.loop(stop)
}

func (r *Restart) loop(stop <-chan struct{}) {
	tick := time.NewTicker(restartEvery)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			r.Sample(context.Background())
		}
	}
}

// Stop ends the sampling: after it no sample runs and nothing is written, so that a shutdown's last
// seconds, its sessions killed and its tmux server gone, cannot empty the list.
func (r *Restart) Stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.stopped = true
}

// Record is a copy of the restart on record; nil for none.
func (r *Restart) Record() *RestartRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.st.Restart == nil {
		return nil
	}
	rec := *r.st.Restart
	rec.Sessions = slices.Clone(rec.Sessions)
	return &rec
}

// Answer stamps the restart's answer, "not-now" or "resume", once: the first tab's answer stays, a
// second is a no-op. A boot that is not the record's is ErrStaleRestart.
func (r *Restart) Answer(boot int64, answer string) error {
	if answer != "not-now" && answer != "resume" {
		return fmt.Errorf("answer %q: not-now or resume", answer)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.st.Restart == nil || r.st.Restart.Boot != boot {
		return ErrStaleRestart
	}
	if r.st.Restart.Answered != "" {
		return nil
	}
	r.st.Restart.Answered = r.stamp()
	r.st.Restart.Answer = answer
	r.write()
	return nil
}

// SetJob keeps the batch resume's job on the restart's record.
func (r *Restart) SetJob(boot int64, id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.st.Restart == nil || r.st.Restart.Boot != boot {
		return ErrStaleRestart
	}
	r.st.Restart.Job = id
	r.write()
	return nil
}

// Resumed settles the record's row of conversation id, if one waits: it runs again as name, learned
// how. A settled row stays settled.
func (r *Restart) Resumed(id, name, how string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.settle(func(row RestartSession) bool { return row.ID == id }, name, how) {
		r.write()
	}
}

// Forget takes a session killed on purpose (End session, End several) out of the list at once, so
// that ending the last one, which ends the tmux server too, never lists it after a restart. A sample
// read before the call does not bring it back.
func (r *Restart) Forget(name string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.gen++
	if r.forgotten == nil {
		r.forgotten = map[string]int{}
	}
	r.forgotten[name] = r.gen
	if r.forget(name) {
		r.write()
	}
}

func (r *Restart) forget(name string) bool {
	n, e := len(r.st.Live), len(r.st.Ended)
	r.st.Live = slices.DeleteFunc(r.st.Live, func(l restartLive) bool { return l.Name == name })
	r.st.Ended = slices.DeleteFunc(r.st.Ended, func(l restartEnded) bool { return l.Name == name })
	return len(r.st.Live) != n || len(r.st.Ended) != e
}

// Sample runs one round of the rules (PLAN.md 1.4): the boot time and the tmux server read first,
// outside the lock, then the state brought up to date and written if it changed.
func (r *Restart) Sample(ctx context.Context) {
	r.mu.Lock()
	if r.stopped {
		r.mu.Unlock()
		return
	}
	gen := r.gen
	r.mu.Unlock()
	boot, berr := r.Boot()
	probe, perr := r.Probe(ctx)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopped || !r.load() {
		return
	}
	if berr != nil || perr != nil {
		slog.Debug("restart sample skipped", "boot", berr, "tmux", perr)
		return
	}
	r.apply(boot, probe, gen)
}

// load reads the state once (rule 1): a file that is not there is a fresh state, one that does not
// parse is set aside as .bad and a fresh state taken, and one that cannot be read (the home folder
// not mounted yet) leaves everything as it is until a later sample can.
func (r *Restart) load() bool {
	if r.loaded {
		return true
	}
	fresh := restartState{Version: 1}
	if r.Path != "" {
		data, err := os.ReadFile(r.Path)
		switch {
		case errors.Is(err, fs.ErrNotExist):
		case err != nil:
			slog.Debug("restart state not readable yet", "file", r.Path, "err", err)
			return false
		default:
			var st restartState
			if jerr := json.Unmarshal(data, &st); jerr != nil || st.Version != 1 {
				slog.Warn("restart state set aside", "file", r.Path, "err", cmpErr(jerr, st.Version))
				if rerr := os.Rename(r.Path, r.Path+".bad"); rerr != nil {
					slog.Warn("restart state not set aside", "file", r.Path, "err", rerr)
					return false
				}
			} else {
				fresh = st
				r.written, r.shape = data, shapeOf(st)
			}
		}
	}
	r.st, r.loaded = fresh, true
	for name := range r.forgotten {
		r.forget(name)
	}
	return true
}

func cmpErr(err error, version int) error {
	if err != nil {
		return err
	}
	return fmt.Errorf("version %d", version)
}

// apply brings the state up to date with a sample (rules 3 to 6 and 8) and writes it if it changed
// (rule 9). gen is the Forget count when the probe was read: a session forgotten since is not live.
func (r *Restart) apply(boot int64, probe restartProbe, gen int) {
	now := r.Now()
	st := &r.st
	panes := r.counted(probe.Panes, gen)
	for name, g := range r.forgotten {
		if g <= gen {
			delete(r.forgotten, name)
		}
	}
	same := probe.Server != nil && st.Tmux != nil && *probe.Server == *st.Tmux
	switch moved := boot - st.Boot; {
	case st.Boot == 0: // rule 3: the first run is never a restart
		st.Boot = boot
	case moved > bootSlack && !same: // rule 4
		r.restarted(boot, now)
		r.write()
	case moved > bootSlack || moved < -bootSlack: // rule 5: the clock was set
		st.Boot = boot
	}
	r.keepCurrent(probe.Server, panes, same, now)
	r.settleSeen(probe.Server, panes)
	r.write()
}

// counted are the sessions that count (PLAN.md 1.3): a session's active pane of its active window
// running Workbench's claude with a conversation id, not Remote Control's, nor one forgotten since
// the probe was read.
func (r *Restart) counted(panes []restartPane, gen int) []restartPane {
	var out []restartPane
	for _, p := range panes {
		if !p.WindowActive || !p.PaneActive || p.Kind != "claude" || !UUIDRe.MatchString(p.ClaudeSession) || p.Session == remoteSession {
			continue
		}
		if g, ok := r.forgotten[p.Session]; ok && g > gen {
			continue
		}
		out = append(out, p)
	}
	return out
}

// restarted keeps a restart (rule 4): the sessions running at the last sample and those a signal
// ended a moment before become its record, replacing an older one, unless there are none; the
// lists start over for the new boot.
func (r *Restart) restarted(boot int64, now time.Time) {
	st := &r.st
	var rows []RestartSession
	for _, l := range st.Live {
		rows = append(rows, rowOf(l))
	}
	for _, e := range st.Ended {
		rows = append(rows, rowOf(e.restartLive))
	}
	if len(rows) > 0 {
		slices.SortStableFunc(rows, func(a, b RestartSession) int { return strings.Compare(a.Name, b.Name) })
		rows = slices.CompactFunc(rows, func(a, b RestartSession) bool { return a.Name == b.Name })
		st.Restart = &RestartRecord{Boot: boot, At: time.Unix(boot, 0).UTC().Format(time.RFC3339), DetectedAt: now.UTC().Format(time.RFC3339), Sessions: rows}
	}
	st.Live, st.Ended, st.Tmux, st.NoServerSince, st.Boot = nil, nil, nil, "", boot
}

func rowOf(l restartLive) RestartSession {
	return RestartSession{ID: l.ID, Name: l.Name, Ticket: l.Ticket, Role: l.Role, Workspace: l.Workspace, Cwd: l.Cwd, Seen: l.Seen}
}

func liveOf(p restartPane, now time.Time) restartLive {
	return restartLive{ID: p.ClaudeSession, Name: p.Session, Ticket: p.Ticket, Role: p.Role, Workspace: p.Workspace, Cwd: p.Cwd, Seen: now.UTC().Format(time.RFC3339)}
}

// keepCurrent keeps the lists current within one boot (rule 6).
func (r *Restart) keepCurrent(server *tmuxIdentity, panes []restartPane, same bool, now time.Time) {
	st := &r.st
	switch {
	case server == nil:
		// a shutdown under way, or the server died: the list stays, unless the Mac stays up this long
		if len(st.Live) == 0 && len(st.Ended) == 0 {
			return
		}
		if st.NoServerSince == "" {
			st.NoServerSince = now.UTC().Format(time.RFC3339)
			return
		}
		if since, err := time.Parse(time.RFC3339, st.NoServerSince); err != nil || now.Sub(since) > noServerGrace {
			st.Live, st.Ended, st.Tmux, st.NoServerSince = nil, nil, nil, ""
		}
	case !same:
		// another server than the saved one, in the same boot: the old one's sessions ended with no
		// restart
		st.Live, st.Ended, st.NoServerSince = nil, nil, ""
		st.Tmux = server
		for _, p := range panes {
			if !p.Dead {
				st.Live = append(st.Live, liveOf(p, now))
			}
		}
	default:
		st.NoServerSince = ""
		was := st.Live
		st.Live = nil
		for _, p := range panes {
			if !p.Dead {
				st.Live = append(st.Live, liveOf(p, now))
				st.Ended = slices.DeleteFunc(st.Ended, func(e restartEnded) bool { return e.Name == p.Session })
				continue
			}
			// its claude quit: on its own, gone; ended by a signal, kept a while in case the Mac is
			// going down; its end not told yet, kept as it was until a sample tells it
			i := slices.IndexFunc(was, func(l restartLive) bool { return l.Name == p.Session })
			if i >= 0 && !p.Told {
				st.Live = append(st.Live, was[i])
				continue
			}
			if i >= 0 && (p.Signal == 1 || p.Signal == 9 || p.Signal == 15 || p.Status >= 128) {
				st.Ended = append(st.Ended, restartEnded{restartLive: was[i], EndedAt: now.UTC().Format(time.RFC3339), Signal: p.Signal, Status: p.Status})
			}
		}
		// a session in live the server no longer lists was killed on purpose; the ones a signal ended
		// a quitWindow ago were not the Mac going down
		st.Ended = slices.DeleteFunc(st.Ended, func(e restartEnded) bool {
			at, err := time.Parse(time.RFC3339, e.EndedAt)
			return err != nil || now.Sub(at) > quitWindow
		})
	}
}

// settleSeen settles the record's waiting rows that run again (rule 8): their conversation live, or,
// for a ticket's session, a fresh ticket session of the same ticket running in its place. A session
// on one of the record's own conversations is that row resumed, never a fresh one: the batch job
// resumes a ticket's rows one at a time, and its first must not settle the rest unrun.
func (r *Restart) settleSeen(server *tmuxIdentity, panes []restartPane) {
	if server == nil || r.st.Restart == nil {
		return
	}
	for _, p := range panes {
		if p.Dead {
			continue
		}
		r.settle(func(row RestartSession) bool { return row.ID == p.ClaudeSession }, p.Session, "seen")
	}
	for _, p := range panes {
		if p.Dead || p.Role != "ticket" || p.Ticket == "" || r.own(p) {
			continue
		}
		r.settle(func(row RestartSession) bool { return row.Role == "ticket" && row.Ticket == p.Ticket }, p.Session, "replaced")
	}
}

// own tells whether p runs one of the record's own conversations: a row's, or, once /clear or an
// in-app /resume retagged it, the session a row's own conversation was resumed in.
func (r *Restart) own(p restartPane) bool {
	return slices.ContainsFunc(r.st.Restart.Sessions, func(row RestartSession) bool {
		return row.ID == p.ClaudeSession || row.OwnResumed() && row.ResumedAs == p.Session
	})
}

// settle settles each waiting row that match takes; it tells whether any was. A row a fresh session
// replaced still waits for its own conversation, which settles it again.
func (r *Restart) settle(match func(RestartSession) bool, name, how string) bool {
	if r.st.Restart == nil {
		return false
	}
	settled := false
	for i, row := range r.st.Restart.Sessions {
		if (row.Resumed == "" || row.How == "replaced" && how != "replaced") && match(row) {
			r.st.Restart.Sessions[i].Resumed, r.st.Restart.Sessions[i].ResumedAs, r.st.Restart.Sessions[i].How = r.stamp(), name, how
			settled = true
		}
	}
	return settled
}

func (r *Restart) stamp() string { return r.Now().UTC().Format(time.RFC3339) }

// write writes the state when it changed (rule 9), a change of seen alone at most every seenStep;
// never before the state was read, nor once the server stops.
func (r *Restart) write() {
	if r.Path == "" || !r.loaded || r.stopped {
		return
	}
	st := r.st
	data, err := json.MarshalIndent(listsOf(st), "", "  ")
	if err != nil {
		slog.Warn("restart state not written", "err", err)
		return
	}
	if bytes.Equal(data, r.written) {
		return
	}
	shape := shapeOf(st)
	now := r.Now()
	if bytes.Equal(shape, r.shape) && now.Sub(r.wroteAt) < seenStep {
		return
	}
	if err := fsx.WriteFileAtomic(r.Path, data); err != nil {
		slog.Warn("restart state not written", "file", r.Path, "err", err)
		return
	}
	r.written, r.shape, r.wroteAt = data, shape, now
}

// listsOf is the state as written: empty lists as [], not null.
func listsOf(st restartState) restartState {
	if st.Live == nil {
		st.Live = []restartLive{}
	}
	if st.Ended == nil {
		st.Ended = []restartEnded{}
	}
	return st
}

// shapeOf is the state with every seen left out.
func shapeOf(st restartState) []byte {
	st.Live = slices.Clone(st.Live)
	for i := range st.Live {
		st.Live[i].Seen = ""
	}
	st.Ended = slices.Clone(st.Ended)
	for i := range st.Ended {
		st.Ended[i].Seen = ""
	}
	if st.Restart != nil {
		rec := *st.Restart
		rec.Sessions = slices.Clone(rec.Sessions)
		for i := range rec.Sessions {
			rec.Sessions[i].Seen = ""
		}
		st.Restart = &rec
	}
	data, _ := json.Marshal(listsOf(st))
	return data
}

var bootSecRe = regexp.MustCompile(`sec = (\d+)`)

// BootTime is when the Mac (or Linux machine) last started, in unix seconds.
func BootTime() (int64, error) {
	if runtime.GOOS == "linux" {
		data, err := os.ReadFile("/proc/stat")
		if err != nil {
			return 0, err
		}
		for line := range strings.Lines(string(data)) {
			if rest, ok := strings.CutPrefix(line, "btime "); ok {
				return strconv.ParseInt(strings.TrimSpace(rest), 10, 64)
			}
		}
		return 0, errors.New("no btime in /proc/stat")
	}
	ctx, cancel := context.WithTimeout(context.Background(), probeTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "sysctl", "-n", "kern.boottime").Output()
	if err != nil {
		return 0, err
	}
	m := bootSecRe.FindSubmatch(out)
	if m == nil {
		return 0, fmt.Errorf("kern.boottime: %q", out)
	}
	return strconv.ParseInt(string(m[1]), 10, 64)
}

const restartPaneFormat = "#{pid}\x1f#{start_time}\x1f#{session_name}\x1f#{@cb_kind}\x1f#{@cb_role}\x1f#{@cb_ticket}\x1f#{@cb_workspace}\x1f#{@cb_claude_session}\x1f#{pane_dead}\x1f#{pane_dead_status}\x1f#{pane_dead_signal}\x1f#{pane_current_path}\x1f#{window_active}\x1f#{pane_active}"

// probeRestart reads the tmux server on socket in one list-panes call: its identity and panes, or
// none when no server answers. A server whose last session just ended answers "no current target"
// on its way out: none either.
func probeRestart(ctx context.Context, socket string) (restartProbe, error) {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	cmd := TmuxClientCmd(ctx, socket, "list-panes", "-a", "-F", restartPaneFormat)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		for _, none := range []string{"no server running", "error connecting to", "server exited unexpectedly", "no current target"} {
			if strings.Contains(msg, none) {
				return restartProbe{}, nil
			}
		}
		return restartProbe{}, fmt.Errorf("tmux list-panes: %w: %s", err, msg)
	}
	return parseRestartPanes(string(out))
}

// signalNumbers are the signals tmux names in #{pane_dead_signal} (3.8 tells "term", older ones 15)
// that the rules look at; another is -1.
var signalNumbers = map[string]int{"hup": 1, "int": 2, "kill": 9, "term": 15}

func signalOf(s string) int {
	if s == "" {
		return 0
	}
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	if n, ok := signalNumbers[strings.TrimPrefix(strings.ToLower(s), "sig")]; ok {
		return n
	}
	return -1
}

// parseRestartPanes reads restartPaneFormat's lines.
func parseRestartPanes(out string) (restartProbe, error) {
	var p restartProbe
	for line := range strings.Lines(out) {
		f := strings.Split(strings.TrimRight(line, "\n"), "\x1f")
		if len(f) != 14 {
			return restartProbe{}, fmt.Errorf("tmux list-panes: %d fields in %q", len(f), line)
		}
		pid, _ := strconv.Atoi(f[0])
		start, _ := strconv.ParseInt(f[1], 10, 64)
		if p.Server == nil {
			p.Server = &tmuxIdentity{PID: pid, Start: start}
		}
		status, _ := strconv.Atoi(f[9])
		p.Panes = append(p.Panes, restartPane{Session: f[2], Kind: f[3], Role: f[4], Ticket: f[5], Workspace: f[6], ClaudeSession: f[7],
			Dead: f[8] == "1", Told: f[9] != "" || f[10] != "", Status: status, Signal: signalOf(f[10]), Cwd: f[11], WindowActive: f[12] == "1", PaneActive: f[13] == "1"})
	}
	return p, nil
}
