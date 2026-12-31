//go:build darwin || linux

package terminal

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/transcript"
)

const (
	maxTermInput             = 8 << 20 // xterm.js sends a paste as one message
	DefaultCols, DefaultRows = 80, 24
)

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerTerminals)
	ClaudeTaggerOf = claudeSessionTaggerFor
}

// registerTerminals adds the terminal and session routes when only this machine can reach the
// server or the config allows remote terminals: a terminal turns the password into a shell.
func registerTerminals(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.LoopbackListen() && !s.Cfg.AllowRemoteTerminals {
		slog.Info("terminals disabled: listen is not a loopback address and allow_remote_terminals is off", "listen", s.Cfg.Listen)
		return
	}
	tm := NewTerminals(s)
	tm.Routes(mux)
	tm.superviseRemoteControl(mux)
	// the first Ready writes the tmux config and the sweep may forget picks: a stop waits for both, so
	// that nothing writes into the cache or the picks after the server stopped
	swept := make(chan struct{})
	go func() {
		defer close(swept)
		if stall := startupStall.Load(); stall != nil {
			(*stall)(s)
		}
		if tm.Ready() != nil {
			return
		}
		// the picks' folder and the tickets dir are read from a view of the config taken under the
		// server's lock, which the Settings page writes under: the tickets dir's lookup may run the
		// ticket plugin's `ticket config`, so not under the lock itself
		s.Mu.Lock()
		view := s.Cfg.TicketsDirView()
		s.Mu.Unlock()
		known := ledgerConversations(view.EffectiveTicketsDir())
		if gone := tm.sweepPicksIn(pickDirOf(view), time.Now(), func(id string) bool { return known[id] }); len(gone) > 0 {
			slog.Info("forgot the permission modes of old conversations", "count", len(gone))
		}
	}()
	startupSweeps.Store(s, swept)
	s.OnStop(func(deadline time.Time) {
		select {
		case <-swept:
		case <-time.After(time.Until(deadline)):
		}
		startupSweeps.Delete(s)
	})
	sessionTaggers.Store(s, tm.setClaudeSession)
}

// startupStall holds the startup of registerTerminals before its first Ready, as a loaded machine
// has: nil but in a test (StallStartup).
var startupStall atomic.Pointer[func(s *serverpkg.Server)]

// startupSweeps holds, for each server whose terminal routes are registered, the channel closed once
// the startup's first Ready and sweep of old permission picks have ended: they read the config.
var startupSweeps serverpkg.PerServer // *server -> chan struct{}

// sessionTaggers holds terminals.setClaudeSession of each server whose terminal routes are
// registered, for claudeSessionTaggerFor.
var sessionTaggers serverpkg.PerServer

// claudeSessionTaggerFor returns the function with which the dashboard points a Workbench claude
// session's @cb_claude_session at the conversation Claude's registry shows, or nil where the
// terminal routes are not registered.
func claudeSessionTaggerFor(s *serverpkg.Server) func(session, id string) error {
	if f, ok := sessionTaggers.Load(s); ok {
		return f.(func(session, id string) error)
	}
	return nil
}

// InputKept is how long an InputLog remembers a session's last input.
const InputKept = 10 * time.Minute

// inputLogs holds each server's InputLog.
var inputLogs serverpkg.PerServer // *server -> *InputLog

// InputLog keeps when each tmux session of a server last got input through Workbench: keys typed
// into its terminal, a paste, a prompt Workbench typed. A queued review round waits until its
// session has been quiet a while (reviews.go), so that it never lands in the middle of someone's
// typing.
type InputLog struct {
	mu   sync.Mutex
	Last map[string]time.Time `json:"-"` // by session name
}

func InputLogOf(s *serverpkg.Server) *InputLog {
	l, _ := inputLogs.LoadOrStore(s, &InputLog{Last: map[string]time.Time{}})
	return l.(*InputLog)
}

// Note records input to a session at a time, and forgets the sessions quiet for InputKept.
func (l *InputLog) Note(session string, at time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for name, t := range l.Last {
		if at.Sub(t) > InputKept {
			delete(l.Last, name)
		}
	}
	if at.After(l.Last[session]) {
		l.Last[session] = at
	}
}

// At is when a session last got input; zero when it got none lately.
func (l *InputLog) At(session string) time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.Last[session]
}

// Terminals serves the tmux sessions behind the workbench's terminals.
type Terminals struct {
	S      *serverpkg.Server `json:"-"`
	Tmux   *TmuxCtl          `json:"-"`
	Shell  []string          `json:"-"` // the pane command of a shell session
	Claude []string          `json:"-"` // the pane command running claude, before claude's arguments
	Codex  []string          `json:"-"` // the pane command of a codex session
	Host   string            `json:"-"` // tmux titles a pane with the host name until its program sets one
	SrcDir string            `json:"-"` // clones_dir, the main clones, a root of resume-claude (resumeRoots); "" for none

	once  sync.Once
	err   error      // why tmux cannot be used, from ready
	picks modePicks  // the permission modes conversations were explicitly started with
	Mu    sync.Mutex `json:"-"` // held while picking a session name and creating the session
}

func NewTerminals(s *serverpkg.Server) *Terminals {
	host, _ := os.Hostname()
	return &Terminals{
		S:      s,
		Shell:  []string{s.Cfg.EffectiveLoginShell(), "-l", "-i"},
		Claude: config.OrCmd(s.Cfg.TerminalClaudeCmd, s.Cfg.ClaudeCommand()),
		Codex:  paneArgv(config.OrCmd(s.Cfg.TerminalCodexCmd, s.Cfg.CodexCommand())),
		Host:   host,
		SrcDir: s.Cfg.EffectiveClonesDir(),
		Tmux: &TmuxCtl{
			Bin:    FindTmux(),
			Socket: s.Cfg.EffectiveTmuxSocket(),
			conf:   tmuxConfPath(os.Getenv),
			env:    s.Cfg.TmuxEnvironment(os.Getenv, config.SystemLocaleDirs),
			dir:    os.Getenv("HOME"),
		},
	}
}

// paneArgv is a pane command tmux runs without a shell: a program alone goes through sh's exec,
// as tmux hands a single argument to sh -c as shell text.
func paneArgv(argv []string) []string {
	if len(argv) == 1 {
		return []string{"/bin/sh", "-c", `exec "$0"`, argv[0]}
	}
	return argv
}

// Ready prepares tmux once, before the first tmux command: it writes the config, lets the server
// inherit a raised open-file limit, and re-applies the config to a server an earlier Workbench
// started, which outlives Workbench restarts.
func (tm *Terminals) Ready() error {
	tm.once.Do(func() {
		switch {
		case tm.Tmux.Bin == "":
			tm.err = errors.New("tmux is not installed")
		case !SessionNameRe.MatchString(tm.Tmux.Socket):
			tm.err = fmt.Errorf("invalid tmux_socket %q", tm.Tmux.Socket)
		default:
			if tm.err = writeTmuxConf(tm.Tmux.conf); tm.err != nil {
				return
			}
			raiseFileLimit()
			if _, err := tm.Tmux.Run([]string{"source-file", tm.Tmux.conf}); err != nil && !errors.Is(err, ErrNoSession) {
				slog.Warn("cannot apply the tmux config", "error", err)
			}
		}
	})
	return tm.err
}

func (tm *Terminals) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions", tm.handle(tm.handleList))
	mux.HandleFunc("POST /api/sessions", tm.handle(tm.handleCreate))
	mux.HandleFunc("DELETE /api/sessions", tm.handle(tm.handleKill))
	mux.HandleFunc("POST /api/sessions/end", tm.handle(tm.handleEnd))
	mux.HandleFunc("POST /api/sessions/ticket", tm.handle(tm.handleTicket))
	mux.HandleFunc("POST /api/sessions/resume", tm.handle(tm.handleResume))
	mux.HandleFunc("POST /api/sessions/relaunch", tm.handle(tm.handleRelaunch))
	mux.HandleFunc("GET /api/sessions/launch", tm.handle(tm.handleLaunch))
	mux.HandleFunc("POST /api/sessions/resume-claude", tm.handle(tm.handleResumeClaude))
	mux.HandleFunc("POST /api/sessions/clear", tm.handle(tm.handleClear))
	mux.HandleFunc("POST /api/sessions/paste", tm.handle(tm.handlePaste))
	mux.HandleFunc("GET /api/terminal/ws", tm.handle(tm.handleWS))
}

// TermCrossOrigin refuses cross-origin POSTs and DELETEs. The terminal routes start programs, so
// they check this themselves too, whatever wraps the server's handler.
var TermCrossOrigin = http.NewCrossOriginProtection()

// handle runs h once tmux is ready, for same-origin requests.
func (tm *Terminals) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		if err := tm.Ready(); err != nil {
			httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
			return
		}
		h(w, r)
	}
}

// handleWS attaches a browser terminal to a session: a tmux client in a PTY, bridged to a
// WebSocket. The upgrade is a GET, which CrossOriginProtection lets through, so the Origin must
// name a page this server served.
func (tm *Terminals) handleWS(w http.ResponseWriter, r *http.Request) {
	originOK := func(r *http.Request) bool { return tm.S.AllowedOrigin(r.Header.Get("Origin")) }
	if !originOK(r) {
		httpx.HTTPErr(w, http.StatusForbidden, errors.New("origin not allowed"))
		return
	}
	name := r.FormValue("name")
	if !SessionNameRe.MatchString(name) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	if !tm.Tmux.HasSession(name) {
		httpx.HTTPErr(w, http.StatusNotFound, ErrNoSession)
		return
	}
	cols, rows := TermSize(r.FormValue("cols"), r.FormValue("rows"))
	ws, err := serverpkg.WSUpgrade(w, r, originOK, maxTermInput)
	if err != nil {
		return
	}
	log := slog.With("session", name)
	exitCopyMode := func() {
		if err := tm.Tmux.ExitCopyMode(name); err != nil && !errors.Is(err, ErrNoSession) {
			log.Warn("cannot leave copy mode", "error", err)
		}
	}
	typed := func() { InputLogOf(tm.S).Note(name, time.Now()) }
	bridgeTerminal(ws, tm.Tmux.attach(name), cols, rows, exitCopyMode, typed, log)
}

// TermSize parses a requested terminal size, falling back to 80x24.
func TermSize(cols, rows string) (int, int) {
	c, cerr := strconv.Atoi(cols)
	r, rerr := strconv.Atoi(rows)
	if cerr != nil || rerr != nil || !ValidTermSize(c, r) {
		return DefaultCols, DefaultRows
	}
	return c, r
}

// PasteMessage puts a multi-line message into session name's claude as one bracketed paste, without
// Enter: through a tmux buffer of its own, in the one tmux call that checks the pane takes the paste
// (pasteCommands); raw as PasteRaw tells. A pane that takes none gets nothing, and ErrNoPaste.
func PasteMessage(t *TmuxCtl, name, msg string, raw bool) error {
	buf := "cbmsg-" + textx.RandomHex(8)
	ctx, cancel := context.WithTimeout(context.Background(), tmuxTimeout)
	defer cancel()
	load := t.Command(ctx, "load-buffer", "-b", buf, "-")
	load.Stdin = strings.NewReader(SanitizePaste(msg))
	if out, err := load.CombinedOutput(); err != nil {
		return tmuxError("load-buffer", strings.TrimSpace(string(out)), err)
	}
	out, err := t.Run(pasteCommands(name, buf, raw)...)
	if err != nil {
		_, _ = t.Run([]string{"delete-buffer", "-b", buf})
		return err
	}
	if strings.HasPrefix(strings.TrimSpace(out), "cb-nopaste ") {
		return config.ErrNoPaste
	}
	return nil
}

// TmuxClientCmd is the tmux command args for the server on socket, with -u and TmuxClientEnv. It runs
// the terminals' tmux (FindTmux), which a PATH without Homebrew's, as launchd's may be, still finds;
// with none found, a bare tmux, which fails as a missing tmux does.
func TmuxClientCmd(ctx context.Context, socket string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, cmp.Or(FindTmux(), "tmux"), append([]string{"-u", "-L", socket}, args...)...)
	cmd.Env = TmuxClientEnv()
	return cmd
}

// StartClaude starts an ad-hoc Claude session of the workspace at root, as POST /api/sessions does
// one, working at root and starting on prompt; it answers the session's name. Its launch, which holds
// the prompt, is not kept: a resume continues its conversation with --resume.
func (tm *Terminals) StartClaude(root, prompt string, cols, rows int) (string, error) {
	if err := tm.Ready(); err != nil {
		return "", err
	}
	if cols <= 0 || rows <= 0 {
		cols, rows = TermSize("", "")
	}
	tm.Mu.Lock()
	defer tm.Mu.Unlock()
	base, ticket := tm.SessionBase(root)
	name, err := tm.adhocName(keys.SessionClaude, base, kindSuffix[keys.SessionClaude])
	if err != nil {
		return "", err
	}
	id := textx.NewUUID()
	argv := WithArgs(adhocArgv(keys.SessionClaude, name, id, tm.startMode(""), tm.Shell, tm.Claude, tm.Codex), PromptArgs(prompt)...)
	n := NewSessionCmd{Name: name, Dir: root, Cols: cols, Rows: rows, Env: AgentEnv, Argv: argv,
		Tags: SessionTags(root, ticket, keys.SessionClaude, AdhocRole, id, nil), KeepDead: true}
	if err := tm.Tmux.NewSession(n); err != nil {
		return "", err
	}
	return name, nil
}

// ClaudeTaggerOf finds how a server points a Claude session's @cb_claude_session at another
// conversation: through the terminals' tmux helper, where there are terminals; nil elsewhere.
var ClaudeTaggerOf = func(*serverpkg.Server) func(session, id string) error { return nil }

// TmuxPaneFields are read for every pane, joined by \x1f, which tmux prints raw and strips from pane
// titles.
var TmuxPaneFields = []string{"session_name", "pane_id", "pane_pid", "pane_current_command",
	"pane_current_path", "pane_title", "pane_dead", "pane_dead_status", "pane_dead_signal", "pane_dead_time",
	"window_bell_flag", "window_activity", "session_attached", "session_created", "window_active", "pane_active",
	"@cb_workspace", "@cb_ticket", "@cb_kind", "@cb_role", "@cb_claude_session"}

func atoiPtr(s string) *int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return nil
	}
	return &n
}

// newestCwd is the directory the newest lines of a transcript name, read off its end.
func newestCwd(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return ""
	}
	return transcript.ReadTail(f, fi.Size()).Cwd
}

// PaneAgent is what Workbench started in a pane, by its tags: claude (a ticket session runs claude),
// codex or shell.
func PaneAgent(p *board.TmuxPane) string {
	switch {
	case p.Kind == "claude" || p.Kind == "ticket" || p.Kind == "" && p.Role == "ticket":
		return "claude"
	case p.Kind == "":
		return "shell"
	}
	return p.Kind
}

// transcriptCwd is the directory a conversation ran in, from the first transcript line naming one:
// claude keeps a conversation with its directory and resumes it from there.
func transcriptCwd(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(io.LimitReader(f, 4<<20))
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	for sc.Scan() {
		var line struct {
			Cwd string `json:"cwd"`
		}
		if json.Unmarshal(sc.Bytes(), &line) == nil && filepath.IsAbs(line.Cwd) {
			return line.Cwd
		}
	}
	return ""
}

// NonSlugChar is what Claude Code makes '-' of a directory to name the folder of its transcripts.
var NonSlugChar = regexp.MustCompile(`[^A-Za-z0-9]`)
