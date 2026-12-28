//go:build darwin || linux

package terminal

import (
	"bytes"
	"cmp"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
)

// tmuxConf configures the terminals' private tmux server. It never sources ~/.tmux.conf, whose
// prefix key, status line and root-table bindings would eat keys meant for claude, codex and the
// shell.
//
//go:embed tmux.conf
var tmuxConf []byte

// SessionNameRe is the session names Workbench creates and accepts. tmux cannot target names
// with '.' or ':', and expands '#' in a name as a format.
var SessionNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

var (
	ErrNoSession      = errors.New("no such session")
	errSessionExists  = errors.New("session already exists")
	errPaneActive     = errors.New("pane still active")
	errCommandTooLong = errors.New("command too long for tmux")
)

const (
	// tmuxTimeout bounds a tmux command; they take milliseconds.
	tmuxTimeout = 10 * time.Second
	// maxTmuxCommand bounds the arguments of one tmux call, each counted with the NUL the client
	// packs it with: the client sends a command in one message of at most 16 KiB, its 16-byte
	// header and 4-byte argument count included, and refuses a longer one ("failed to send
	// command", "command too long"). tmux 3.7b takes 16364 bytes; a little is kept in hand.
	maxTmuxCommand = 16<<10 - 128
)

// TmuxCtl runs commands on the terminals' tmux server, tmux -L <socket>. Every command passes
// the config (read when that command starts the server), -u for UTF-8, and runs with the curated
// environment in the home directory: the client that starts the server hands it its environment,
// which every pane inherits.
type TmuxCtl struct {
	Bin    string `json:"-"`
	Socket string `json:"-"`
	conf   string
	env    []string
	dir    string
}

func (t *TmuxCtl) Command(ctx context.Context, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, t.Bin, append([]string{"-u", "-L", t.Socket, "-f", t.conf}, args...)...)
	c.Env, c.Dir = t.env, t.dir
	return c
}

// Run runs tmux commands with one client, in order; tmux stops at the first that fails. Every
// argument goes through escapeArg. A server that does not answer in time fails the call, and a
// call too long for one tmux message fails with errCommandTooLong before tmux runs.
func (t *TmuxCtl) Run(cmds ...[]string) (string, error) {
	args := tmuxArgs(cmds)
	if n := commandSize(args); n > maxTmuxCommand {
		return "", fmt.Errorf("tmux %s: %w (%d bytes, at most %d)", cmds[0][0], errCommandTooLong, n, maxTmuxCommand)
	}
	ctx, cancel := context.WithTimeout(context.Background(), tmuxTimeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	c := t.Command(ctx, args...)
	c.Stdout, c.Stderr = &stdout, &stderr
	if err := c.Run(); err != nil {
		return stdout.String(), tmuxError(cmds[0][0], strings.TrimSpace(stderr.String()), err)
	}
	return stdout.String(), nil
}

// tmuxArgs joins commands into one tmux command line: ";" separates them, and every argument goes
// through escapeArg.
func tmuxArgs(cmds [][]string) []string {
	var args []string
	for i, c := range cmds {
		if i > 0 {
			args = append(args, ";")
		}
		for _, a := range c {
			args = append(args, escapeArg(a))
		}
	}
	return args
}

// commandSize is what a tmux command line takes of the client's message: each argument and its NUL.
func commandSize(args []string) int {
	n := 0
	for _, a := range args {
		n += len(a) + 1
	}
	return n
}

// tmuxError wraps the failure of a tmux command, marking a missing session or server, a taken
// session name and a respawn of a pane whose program still runs. A server exits once its last
// session ends, and a command that reaches it as it goes finds it exited unexpectedly, or, still
// up with no session left, no current target (list-panes -a): no session.
func tmuxError(cmd, stderr string, err error) error {
	if stderr == "" {
		stderr = err.Error()
	}
	switch {
	case strings.Contains(stderr, "can't find session"), strings.Contains(stderr, "no server running"),
		strings.Contains(stderr, "error connecting to"), strings.Contains(stderr, "server exited unexpectedly"),
		strings.Contains(stderr, "no current target"):
		return fmt.Errorf("tmux %s: %w (%s)", cmd, ErrNoSession, stderr)
	case strings.Contains(stderr, "duplicate session"):
		return fmt.Errorf("tmux %s: %w (%s)", cmd, errSessionExists, stderr)
	case strings.Contains(stderr, "still active"):
		return fmt.Errorf("tmux %s: %w (%s)", cmd, errPaneActive, stderr)
	}
	return fmt.Errorf("tmux %s: %s", cmd, stderr)
}

// escapeArg keeps tmux's argument parser from splitting a command: an argument ending in ';'
// means "the argument without the ';', then a new command", unless a backslash precedes the
// ';', which tmux then drops. Nothing else in an argument is interpreted.
func escapeArg(s string) string {
	if strings.HasSuffix(s, ";") {
		return s[:len(s)-1] + `\;`
	}
	return s
}

// TargetSession and TargetPane name a session exactly: a bare name also matches other sessions
// by prefix or pattern. Commands that take a target-session (has-session, attach-session,
// kill-session) want "=name"; those taking a pane or window (set-option, respawn-pane,
// clear-history) fail with it and need "=name:".
func TargetSession(name string) string { return "=" + name }
func TargetPane(name string) string    { return "=" + name + ":" }

func (t *TmuxCtl) HasSession(name string) bool {
	_, err := t.Run([]string{"has-session", "-t", TargetSession(name)})
	return err == nil
}

// ExitCopyMode leaves copy mode in a session's pane if it is in it (the wheel enters it in a
// shell), so the keys that follow reach the program instead of copy mode's bindings. The check
// runs inside tmux, so it is one call; the name is a SessionNameRe name, which needs no quoting.
func (t *TmuxCtl) ExitCopyMode(name string) error {
	_, err := t.Run([]string{"if-shell", "-F", "-t", TargetPane(name), "#{pane_in_mode}",
		"send-keys -t " + TargetPane(name) + " -X cancel"})
	return err
}

// CapturePane reads the screen of a pane of the server (ScreenCapture).
func (t *TmuxCtl) CapturePane(pane *board.TmuxPane) (string, error) {
	return t.Run(ScreenCapture(pane.PaneID))
}

// attach is what a browser terminal runs in its PTY: a tmux client of the session.
func (t *TmuxCtl) attach(name string) *exec.Cmd {
	c := t.Command(context.Background(), "attach-session", "-t", TargetSession(name))
	c.Env = append(slices.Clone(t.env), "TERM=xterm-256color")
	return c
}

// NewSessionCmd describes a session to create.
type NewSessionCmd struct {
	Name       string      `json:"-"`
	Dir        string      `json:"-"` // tmux silently starts in $HOME instead of a missing directory
	Cols, Rows int         `json:"-"`
	Env        []string    `json:"-"` // KEY=value for the session environment
	Argv       []string    `json:"-"` // the pane's program, executed without a shell
	Tags       [][2]string `json:"-"` // session user options, such as @cb_kind
	KeepDead   bool        `json:"-"` // remain-on-exit: a pane whose program ended stays, showing its status
}

// commands are the tmux commands that create and tag the session, run with one client so that
// nobody sees the session untagged and a program that exits at once still leaves its pane. tmux
// expands the directory as a format, so its '#' are doubled.
func (n NewSessionCmd) commands() ([][]string, error) {
	if len(n.Argv) < 2 {
		return nil, errors.New("the pane command needs two or more arguments: tmux runs a single one through sh -c")
	}
	dir := strings.ReplaceAll(n.Dir, "#", "##")
	create := []string{"new-session", "-d", "-s", n.Name, "-c", dir, "-x", strconv.Itoa(n.Cols), "-y", strconv.Itoa(n.Rows)}
	for _, e := range n.Env {
		create = append(create, "-e", e)
	}
	cmds := [][]string{append(append(create, "--"), n.Argv...)}
	for _, tag := range n.Tags {
		if tag[1] != "" {
			cmds = append(cmds, []string{"set-option", "-t", TargetPane(n.Name), tag[0], tag[1]})
		}
	}
	if n.KeepDead {
		cmds = append(cmds, []string{"set-option", "-w", "-t", TargetPane(n.Name), "remain-on-exit", "on"})
	}
	return cmds, nil
}

// fits reports whether the commands creating the session fit one tmux call: errCommandTooLong
// when they do not.
func (n NewSessionCmd) fits() error {
	cmds, err := n.commands()
	if err != nil {
		return err
	}
	if size := commandSize(tmuxArgs(cmds)); size > maxTmuxCommand {
		return fmt.Errorf("%w (%d bytes, at most %d)", errCommandTooLong, size, maxTmuxCommand)
	}
	return nil
}

// NewSession makes a session. A server whose last session was just killed exits in its own time, and
// a client that reaches it on its way out fails with "server exited unexpectedly", nothing made; the
// next client starts a fresh server, so the session is asked again, up to newSessionTries times.
func (t *TmuxCtl) NewSession(n NewSessionCmd) error {
	cmds, err := n.commands()
	if err != nil {
		return err
	}
	for range newSessionTries {
		if _, err = t.Run(cmds...); err == nil || !strings.Contains(err.Error(), serverExiting) {
			return err
		}
	}
	return err
}

const (
	serverExiting   = "server exited unexpectedly" // what a client of a server on its way out is told
	newSessionTries = 3
)

// raiseFileLimit lets children inherit Workbench's open-file limit. Go raises its own soft
// limit at startup but hands children the original one (256 under launchd), too few for builds
// in a terminal; an explicit Setrlimit stops that. The server inherits it from the client that
// starts it, so this runs before the first tmux command.
func raiseFileLimit() {
	var lim syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_NOFILE, &lim); err == nil {
		_ = syscall.Setrlimit(syscall.RLIMIT_NOFILE, &lim)
	}
}

// tmuxConfPath is where Workbench writes tmuxConf: ~/.cache/workbench/tmux.conf, or under
// $XDG_CACHE_HOME when that is set.
func tmuxConfPath(getenv func(string) string) string {
	cache := cmp.Or(getenv("XDG_CACHE_HOME"), filepath.Join(getenv("HOME"), ".cache"))
	return filepath.Join(cache, "workbench", "tmux.conf")
}

// writeTmuxConf writes tmuxConf to path unless it already holds it, through a temporary file so a
// starting tmux never reads half of it.
func writeTmuxConf(path string) error {
	if old, err := os.ReadFile(path); err == nil && bytes.Equal(old, tmuxConf) {
		return nil
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // fails harmlessly once renamed
	_, err = f.Write(tmuxConf)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// FindTmux looks for tmux on PATH, then where Homebrew and distributions install it: launchd's
// PATH may lack /opt/homebrew/bin.
func FindTmux() string {
	if p, err := exec.LookPath("tmux"); err == nil {
		return p
	}
	for _, p := range []string{"/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"} {
		if fi, err := os.Stat(p); err == nil && fi.Mode().IsRegular() && fi.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}

// TmuxServerAnswers reports whether a tmux server with sessions answers on socket, asking with the
// terminals' tmux (FindTmux) for its sessions, which never starts a server: false when none runs
// there or no tmux is installed, an error when the server could not be asked, as when it does not
// answer in time.
func TmuxServerAnswers(socket string) (bool, error) {
	bin := FindTmux()
	if bin == "" {
		return false, nil
	}
	t := &TmuxCtl{Bin: bin, Socket: socket, conf: os.DevNull, env: TmuxClientEnv()}
	out, err := t.Run([]string{"list-sessions", "-F", "#{session_name}"})
	switch {
	case errors.Is(err, ErrNoSession):
		return false, nil
	case err != nil:
		return false, err
	}
	return strings.TrimSpace(out) != "", nil
}

// TmuxClientEnv is the environment minus TMUX*, so a Workbench started inside tmux still finds the
// socket by its -L name in the default socket dir, where the terminals' server lives.
func TmuxClientEnv() []string {
	return slices.DeleteFunc(os.Environ(), func(kv string) bool { return strings.HasPrefix(kv, "TMUX") })
}
