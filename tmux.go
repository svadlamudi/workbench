//go:build darwin || linux

package main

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
)

// tmuxConf configures the terminals' private tmux server. It never sources ~/.tmux.conf, whose
// prefix key, status line and root-table bindings would eat keys meant for claude, codex and the
// shell.
//
//go:embed tmux.conf
var tmuxConf []byte

// sessionNameRe is the session names Workbench creates and accepts. tmux cannot target names
// with '.' or ':', and expands '#' in a name as a format.
var sessionNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

var (
	errNoSession      = errors.New("no such session")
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

// tmuxCtl runs commands on the terminals' tmux server, tmux -L <socket>. Every command passes
// the config (read when that command starts the server), -u for UTF-8, and runs with the curated
// environment in the home directory: the client that starts the server hands it its environment,
// which every pane inherits.
type tmuxCtl struct {
	bin    string
	socket string
	conf   string
	env    []string
	dir    string
}

func (t *tmuxCtl) command(ctx context.Context, args ...string) *exec.Cmd {
	c := exec.CommandContext(ctx, t.bin, append([]string{"-u", "-L", t.socket, "-f", t.conf}, args...)...)
	c.Env, c.Dir = t.env, t.dir
	return c
}

// run runs tmux commands with one client, in order; tmux stops at the first that fails. Every
// argument goes through escapeArg. A server that does not answer in time fails the call, and a
// call too long for one tmux message fails with errCommandTooLong before tmux runs.
func (t *tmuxCtl) run(cmds ...[]string) (string, error) {
	args := tmuxArgs(cmds)
	if n := commandSize(args); n > maxTmuxCommand {
		return "", fmt.Errorf("tmux %s: %w (%d bytes, at most %d)", cmds[0][0], errCommandTooLong, n, maxTmuxCommand)
	}
	ctx, cancel := context.WithTimeout(context.Background(), tmuxTimeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	c := t.command(ctx, args...)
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
// session name and a respawn of a pane whose program still runs.
func tmuxError(cmd, stderr string, err error) error {
	if stderr == "" {
		stderr = err.Error()
	}
	switch {
	case strings.Contains(stderr, "can't find session"), strings.Contains(stderr, "no server running"),
		strings.Contains(stderr, "error connecting to"):
		return fmt.Errorf("tmux %s: %w (%s)", cmd, errNoSession, stderr)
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

// targetSession and targetPane name a session exactly: a bare name also matches other sessions
// by prefix or pattern. Commands that take a target-session (has-session, attach-session,
// kill-session) want "=name"; those taking a pane or window (set-option, respawn-pane,
// clear-history) fail with it and need "=name:".
func targetSession(name string) string { return "=" + name }
func targetPane(name string) string    { return "=" + name + ":" }

func (t *tmuxCtl) hasSession(name string) bool {
	_, err := t.run([]string{"has-session", "-t", targetSession(name)})
	return err == nil
}

// exitCopyMode leaves copy mode in a session's pane if it is in it (the wheel enters it in a
// shell), so the keys that follow reach the program instead of copy mode's bindings. The check
// runs inside tmux, so it is one call; the name is a sessionNameRe name, which needs no quoting.
func (t *tmuxCtl) exitCopyMode(name string) error {
	_, err := t.run([]string{"if-shell", "-F", "-t", targetPane(name), "#{pane_in_mode}",
		"send-keys -t " + targetPane(name) + " -X cancel"})
	return err
}

// capturePane reads the screen of a pane of the server (screenCapture).
func (t *tmuxCtl) capturePane(pane *tmuxPane) (string, error) {
	return t.run(screenCapture(pane.PaneID))
}

// attach is what a browser terminal runs in its PTY: a tmux client of the session.
func (t *tmuxCtl) attach(name string) *exec.Cmd {
	c := t.command(context.Background(), "attach-session", "-t", targetSession(name))
	c.Env = append(slices.Clone(t.env), "TERM=xterm-256color")
	return c
}

// newSessionCmd describes a session to create.
type newSessionCmd struct {
	name       string
	dir        string // tmux silently starts in $HOME instead of a missing directory
	cols, rows int
	env        []string    // KEY=value for the session environment
	argv       []string    // the pane's program, executed without a shell
	tags       [][2]string // session user options, such as @cb_kind
	keepDead   bool        // remain-on-exit: a pane whose program ended stays, showing its status
}

// commands are the tmux commands that create and tag the session, run with one client so that
// nobody sees the session untagged and a program that exits at once still leaves its pane. tmux
// expands the directory as a format, so its '#' are doubled.
func (n newSessionCmd) commands() ([][]string, error) {
	if len(n.argv) < 2 {
		return nil, errors.New("the pane command needs two or more arguments: tmux runs a single one through sh -c")
	}
	dir := strings.ReplaceAll(n.dir, "#", "##")
	create := []string{"new-session", "-d", "-s", n.name, "-c", dir, "-x", strconv.Itoa(n.cols), "-y", strconv.Itoa(n.rows)}
	for _, e := range n.env {
		create = append(create, "-e", e)
	}
	cmds := [][]string{append(append(create, "--"), n.argv...)}
	for _, tag := range n.tags {
		if tag[1] != "" {
			cmds = append(cmds, []string{"set-option", "-t", targetPane(n.name), tag[0], tag[1]})
		}
	}
	if n.keepDead {
		cmds = append(cmds, []string{"set-option", "-w", "-t", targetPane(n.name), "remain-on-exit", "on"})
	}
	return cmds, nil
}

// fits reports whether the commands creating the session fit one tmux call: errCommandTooLong
// when they do not.
func (n newSessionCmd) fits() error {
	cmds, err := n.commands()
	if err != nil {
		return err
	}
	if size := commandSize(tmuxArgs(cmds)); size > maxTmuxCommand {
		return fmt.Errorf("%w (%d bytes, at most %d)", errCommandTooLong, size, maxTmuxCommand)
	}
	return nil
}

func (t *tmuxCtl) newSession(n newSessionCmd) error {
	cmds, err := n.commands()
	if err != nil {
		return err
	}
	_, err = t.run(cmds...)
	return err
}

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

// findTmux looks for tmux on PATH, then where Homebrew and distributions install it: launchd's
// PATH may lack /opt/homebrew/bin.
func findTmux() string {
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

// tmuxServerAnswers reports whether a tmux server with sessions answers on socket, asking with the
// terminals' tmux (findTmux) for its sessions, which never starts a server: false when none runs
// there or no tmux is installed, an error when the server could not be asked, as when it does not
// answer in time.
func tmuxServerAnswers(socket string) (bool, error) {
	bin := findTmux()
	if bin == "" {
		return false, nil
	}
	t := &tmuxCtl{bin: bin, socket: socket, conf: os.DevNull, env: tmuxClientEnv()}
	out, err := t.run([]string{"list-sessions", "-F", "#{session_name}"})
	switch {
	case errors.Is(err, errNoSession):
		return false, nil
	case err != nil:
		return false, err
	}
	return strings.TrimSpace(out) != "", nil
}

// tmuxClientEnv is the environment minus TMUX*, so a Workbench started inside tmux still finds the
// socket by its -L name in the default socket dir, where the terminals' server lives.
func tmuxClientEnv() []string {
	return slices.DeleteFunc(os.Environ(), func(kv string) bool { return strings.HasPrefix(kv, "TMUX") })
}
