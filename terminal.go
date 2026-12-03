//go:build darwin || linux

package main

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
	"time"
)

const (
	maxTermInput             = 8 << 20 // xterm.js sends a paste as one message
	defaultCols, defaultRows = 80, 24
)

func init() {
	routeRegistrars = append(routeRegistrars, registerTerminals)
	claudeTaggerOf = claudeSessionTaggerFor
}

// registerTerminals adds the terminal and session routes when only this machine can reach the
// server or the config allows remote terminals: a terminal turns the password into a shell.
func registerTerminals(s *server, mux *http.ServeMux) {
	if !s.loopbackListen() && !s.cfg.AllowRemoteTerminals {
		slog.Info("terminals disabled: listen is not a loopback address and allow_remote_terminals is off", "listen", s.cfg.Listen)
		return
	}
	tm := newTerminals(s)
	tm.routes(mux)
	tm.superviseRemoteControl(mux)
	sessionTaggers.Store(s, tm.setClaudeSession)
}

// sessionTaggers holds terminals.setClaudeSession of each server whose terminal routes are
// registered, for claudeSessionTaggerFor.
var sessionTaggers sync.Map

// claudeSessionTaggerFor returns the function with which the dashboard points a Workbench claude
// session's @cb_claude_session at the conversation Claude's registry shows, or nil where the
// terminal routes are not registered.
func claudeSessionTaggerFor(s *server) func(session, id string) error {
	if f, ok := sessionTaggers.Load(s); ok {
		return f.(func(session, id string) error)
	}
	return nil
}

// inputKept is how long an inputLog remembers a session's last input.
const inputKept = 10 * time.Minute

// inputLogs holds each server's inputLog.
var inputLogs sync.Map // *server -> *inputLog

// inputLog keeps when each tmux session of a server last got input through Workbench: keys typed
// into its terminal, a paste, a prompt Workbench typed. A queued review round waits until its
// session has been quiet a while (reviews.go), so that it never lands in the middle of someone's
// typing.
type inputLog struct {
	mu   sync.Mutex
	last map[string]time.Time // by session name
}

func inputLogOf(s *server) *inputLog {
	l, _ := inputLogs.LoadOrStore(s, &inputLog{last: map[string]time.Time{}})
	return l.(*inputLog)
}

// note records input to a session at a time, and forgets the sessions quiet for inputKept.
func (l *inputLog) note(session string, at time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for name, t := range l.last {
		if at.Sub(t) > inputKept {
			delete(l.last, name)
		}
	}
	if at.After(l.last[session]) {
		l.last[session] = at
	}
}

// at is when a session last got input; zero when it got none lately.
func (l *inputLog) at(session string) time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.last[session]
}

// terminals serves the tmux sessions behind the workbench's terminals.
type terminals struct {
	s      *server
	tmux   *tmuxCtl
	shell  []string // the pane command of a shell session
	claude []string // the pane command running claude, before claude's arguments
	codex  []string // the pane command of a codex session
	host   string   // tmux titles a pane with the host name until its program sets one
	srcDir string   // clones_dir, the main clones, a root of resume-claude (resumeRoots); "" for none

	once sync.Once
	err  error      // why tmux cannot be used, from ready
	mu   sync.Mutex // held while picking a session name and creating the session
}

func newTerminals(s *server) *terminals {
	host, _ := os.Hostname()
	return &terminals{
		s:      s,
		shell:  []string{s.cfg.loginShell(), "-l", "-i"},
		claude: orCmd(s.cfg.TerminalClaudeCmd, s.cfg.claudeCommand()),
		codex:  paneArgv(orCmd(s.cfg.TerminalCodexCmd, s.cfg.codexCommand())),
		host:   host,
		srcDir: s.cfg.clonesDir(),
		tmux: &tmuxCtl{
			bin:    findTmux(),
			socket: s.cfg.tmuxSocket(),
			conf:   tmuxConfPath(os.Getenv),
			env:    s.cfg.tmuxEnvironment(os.Getenv, systemLocaleDirs),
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

// ready prepares tmux once, before the first tmux command: it writes the config, lets the server
// inherit a raised open-file limit, and re-applies the config to a server an earlier Workbench
// started, which outlives Workbench restarts.
func (tm *terminals) ready() error {
	tm.once.Do(func() {
		switch {
		case tm.tmux.bin == "":
			tm.err = errors.New("tmux is not installed")
		case !sessionNameRe.MatchString(tm.tmux.socket):
			tm.err = fmt.Errorf("invalid tmux_socket %q", tm.tmux.socket)
		default:
			if tm.err = writeTmuxConf(tm.tmux.conf); tm.err != nil {
				return
			}
			raiseFileLimit()
			if _, err := tm.tmux.run([]string{"source-file", tm.tmux.conf}); err != nil && !errors.Is(err, errNoSession) {
				slog.Warn("cannot apply the tmux config", "error", err)
			}
		}
	})
	return tm.err
}

func (tm *terminals) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions", tm.handle(tm.handleList))
	mux.HandleFunc("POST /api/sessions", tm.handle(tm.handleCreate))
	mux.HandleFunc("DELETE /api/sessions", tm.handle(tm.handleKill))
	mux.HandleFunc("POST /api/sessions/ticket", tm.handle(tm.handleTicket))
	mux.HandleFunc("POST /api/sessions/resume", tm.handle(tm.handleResume))
	mux.HandleFunc("POST /api/sessions/resume-claude", tm.handle(tm.handleResumeClaude))
	mux.HandleFunc("POST /api/sessions/clear", tm.handle(tm.handleClear))
	mux.HandleFunc("POST /api/sessions/paste", tm.handle(tm.handlePaste))
	mux.HandleFunc("GET /api/terminal/ws", tm.handle(tm.handleWS))
}

// termCrossOrigin refuses cross-origin POSTs and DELETEs. The terminal routes start programs, so
// they check this themselves too, whatever wraps the server's handler.
var termCrossOrigin = http.NewCrossOriginProtection()

// handle runs h once tmux is ready, for same-origin requests.
func (tm *terminals) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		if err := tm.ready(); err != nil {
			httpErr(w, http.StatusServiceUnavailable, err)
			return
		}
		h(w, r)
	}
}

// handleWS attaches a browser terminal to a session: a tmux client in a PTY, bridged to a
// WebSocket. The upgrade is a GET, which CrossOriginProtection lets through, so the Origin must
// name a page this server served.
func (tm *terminals) handleWS(w http.ResponseWriter, r *http.Request) {
	originOK := func(r *http.Request) bool { return tm.s.allowedOrigin(r.Header.Get("Origin")) }
	if !originOK(r) {
		httpErr(w, http.StatusForbidden, errors.New("origin not allowed"))
		return
	}
	name := r.FormValue("name")
	if !sessionNameRe.MatchString(name) {
		httpErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	if !tm.tmux.hasSession(name) {
		httpErr(w, http.StatusNotFound, errNoSession)
		return
	}
	cols, rows := termSize(r.FormValue("cols"), r.FormValue("rows"))
	ws, err := wsUpgrade(w, r, originOK, maxTermInput)
	if err != nil {
		return
	}
	log := slog.With("session", name)
	exitCopyMode := func() {
		if err := tm.tmux.exitCopyMode(name); err != nil && !errors.Is(err, errNoSession) {
			log.Warn("cannot leave copy mode", "error", err)
		}
	}
	typed := func() { inputLogOf(tm.s).note(name, time.Now()) }
	bridgeTerminal(ws, tm.tmux.attach(name), cols, rows, exitCopyMode, typed, log)
}

// termSize parses a requested terminal size, falling back to 80x24.
func termSize(cols, rows string) (int, int) {
	c, cerr := strconv.Atoi(cols)
	r, rerr := strconv.Atoi(rows)
	if cerr != nil || rerr != nil || !validTermSize(c, r) {
		return defaultCols, defaultRows
	}
	return c, r
}

// pasteMessage puts a multi-line message into session name's claude as one bracketed paste, without
// Enter: through a tmux buffer of its own, in the one tmux call that checks the pane takes the paste
// (pasteCommands); raw as pasteRaw tells. A pane that takes none gets nothing, and errNoPaste.
func pasteMessage(t *tmuxCtl, name, msg string, raw bool) error {
	buf := "cbmsg-" + randomHex(8)
	ctx, cancel := context.WithTimeout(context.Background(), tmuxTimeout)
	defer cancel()
	load := t.command(ctx, "load-buffer", "-b", buf, "-")
	load.Stdin = strings.NewReader(sanitizePaste(msg))
	if out, err := load.CombinedOutput(); err != nil {
		return tmuxError("load-buffer", strings.TrimSpace(string(out)), err)
	}
	out, err := t.run(pasteCommands(name, buf, raw)...)
	if err != nil {
		_, _ = t.run([]string{"delete-buffer", "-b", buf})
		return err
	}
	if strings.HasPrefix(strings.TrimSpace(out), "cb-nopaste ") {
		return errNoPaste
	}
	return nil
}

// tmuxClientCmd is the tmux command args for the server on socket, with -u and tmuxClientEnv. It runs
// the terminals' tmux (findTmux), which a PATH without Homebrew's, as launchd's may be, still finds;
// with none found, a bare tmux, which fails as a missing tmux does.
func tmuxClientCmd(ctx context.Context, socket string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, cmp.Or(findTmux(), "tmux"), append([]string{"-u", "-L", socket}, args...)...)
	cmd.Env = tmuxClientEnv()
	return cmd
}

// startClaude starts an ad-hoc Claude session of the workspace at root, as POST /api/sessions does
// one, working at root and starting on prompt; it answers the session's name. Its launch, which holds
// the prompt, is not kept: a resume continues its conversation with --resume.
func (tm *terminals) startClaude(root, prompt string, cols, rows int) (string, error) {
	if err := tm.ready(); err != nil {
		return "", err
	}
	if cols <= 0 || rows <= 0 {
		cols, rows = termSize("", "")
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	base, ticket := tm.sessionBase(root)
	name, err := tm.adhocName(sessionClaude, base, kindSuffix[sessionClaude])
	if err != nil {
		return "", err
	}
	id := newUUID()
	argv := withArgs(adhocArgv(sessionClaude, name, id, tm.shell, tm.claude, tm.codex), promptArgs(prompt)...)
	n := newSessionCmd{name: name, dir: root, cols: cols, rows: rows, env: agentEnv, argv: argv,
		tags: sessionTags(root, ticket, sessionClaude, adhocRole, id, nil), keepDead: true}
	if err := tm.tmux.newSession(n); err != nil {
		return "", err
	}
	return name, nil
}

// claudeTaggerOf finds how a server points a Claude session's @cb_claude_session at another
// conversation: through the terminals' tmux helper, where there are terminals; nil elsewhere.
var claudeTaggerOf = func(*server) func(session, id string) error { return nil }

// tmuxPaneFields are read for every pane, joined by \x1f, which tmux prints raw and strips from pane
// titles.
var tmuxPaneFields = []string{"session_name", "pane_id", "pane_pid", "pane_current_command",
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
	return readTail(f, fi.Size()).cwd
}

// paneAgent is what Workbench started in a pane, by its tags: claude (a ticket session runs claude),
// codex or shell.
func paneAgent(p *tmuxPane) string {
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

// nonSlugChar is what Claude Code makes '-' of a directory to name the folder of its transcripts.
var nonSlugChar = regexp.MustCompile(`[^A-Za-z0-9]`)
