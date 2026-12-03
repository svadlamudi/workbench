package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Where a live Claude session outside Workbench's terminals runs: the app it was started in, read
// off the environment the terminals set (TERM_PROGRAM, ITERM_SESSION_ID, TMUX…) and the one macOS
// gives an app's processes (__CFBundleIdentifier), its tty, and the app bundle its parent processes
// run from. One ps call reports them all: ps -E appends the environment of each of the user's own
// processes to its command line. A process keeps the environment it started with, so what ps told
// of one stands as long as the process lives.

// Host kinds, which say how Show in finds a session.
const (
	hostJetBrains = "jetbrains"
	hostITerm     = "iterm"
	hostTerminal  = "terminal"
	hostVSCode    = "vscode"
	hostTmux      = "tmux"
	hostOther     = "other"
)

// What Show in can do: select the session's own tab or session, bring its app to the front, or
// nothing.
const (
	focusExact = "exact"
	focusApp   = "app"
	focusNone  = "none"
)

const (
	iTermBundle    = "com.googlecode.iterm2"
	terminalBundle = "com.apple.Terminal"
)

// sessionHost is where a session runs.
type sessionHost struct {
	App      string `json:"app"`                // GoLand, iTerm2, Terminal, VS Code, tmux, or the app bundle's name
	BundleID string `json:"bundleId,omitempty"` // the app's, which `open -b` brings to the front
	TTY      string `json:"tty,omitempty"`      // e.g. ttys003
	Kind     string `json:"kind"`               // jetbrains, iterm, terminal, vscode, tmux or other
	Focus    string `json:"focus"`              // exact, app or none
	Attach   string `json:"attach,omitempty"`   // in another tmux server: the command attaching a terminal to it

	itermSession string // the iTerm2 session's unique id, from ITERM_SESSION_ID
	tmuxSocket   string // the other tmux server's socket and the session's id there, from TMUX
	tmuxSession  string
}

// hostApps names the apps by bundle id; the bundle's own name, or its id, names the others.
var hostApps = map[string]string{
	"com.jetbrains.goland":          "GoLand",
	"com.jetbrains.goland-EAP":      "GoLand",
	"com.jetbrains.intellij":        "IntelliJ IDEA",
	"com.jetbrains.intellij-EAP":    "IntelliJ IDEA",
	"com.jetbrains.intellij.ce":     "IntelliJ IDEA CE",
	"com.jetbrains.pycharm":         "PyCharm",
	"com.jetbrains.WebStorm":        "WebStorm",
	iTermBundle:                     "iTerm2",
	terminalBundle:                  "Terminal",
	"com.microsoft.VSCode":          "VS Code",
	"com.microsoft.VSCodeInsiders":  "VS Code Insiders",
	"com.todesktop.230313mzl4w4u92": "Cursor",
	"dev.warp.Warp-Stable":          "Warp",
	"com.mitchellh.ghostty":         "Ghostty",
	"net.kovidgoyal.kitty":          "kitty",
	"org.alacritty":                 "Alacritty",
	"com.github.wez.wezterm":        "WezTerm",
}

// termPrograms names the apps by TERM_PROGRAM, for a process started without a bundle id.
var termPrograms = map[string]string{"iTerm.app": "iTerm2", "Apple_Terminal": "Terminal", "vscode": "VS Code",
	"WezTerm": "WezTerm", "ghostty": "Ghostty", "WarpTerminal": "Warp"}

var (
	bundleIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$`)
	itermIDRe  = regexp.MustCompile(`^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$`)
	macTTYRe   = regexp.MustCompile(`^ttys?[0-9]{1,5}$`)
	tmuxIDRe   = regexp.MustCompile(`^[0-9]{1,9}$`)
	// envStartRe finds where ps -E's environment starts on a command line: the first NAME= word.
	envStartRe = regexp.MustCompile(` [A-Za-z_][A-Za-z0-9_]*=`)
	// appBundleRe takes the outermost app bundle off a command, /Applications/X.app/Contents/….
	appBundleRe = regexp.MustCompile(`^(/.*?\.app)/Contents/`)
)

// psRow is a process in the ps table: its parent, its tty and its command line, with ps -E's
// environment after the arguments.
type psRow struct {
	ppid int
	tty  string
	line string
}

// psHostTable lists every process for hostsOf: pid, parent, tty and command line, after which ps -E
// prints the environment of the user's own processes.
func psHostTable(ctx context.Context) (string, error) {
	cmd := exec.CommandContext(ctx, "ps", "-A", "-ww", "-E", "-o", "pid=,ppid=,tty=,command=")
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	return string(out), err
}

// parsePSTable reads psHostTable's lines by pid.
func parsePSTable(out string) map[int]psRow {
	rows := map[int]psRow{}
	for line := range strings.SplitSeq(out, "\n") {
		f, rest := leadingFields(line, 3)
		if len(f) < 3 {
			continue
		}
		pid, err1 := strconv.Atoi(f[0])
		ppid, err2 := strconv.Atoi(f[1])
		if err1 == nil && err2 == nil {
			rows[pid] = psRow{ppid: ppid, tty: f[2], line: rest}
		}
	}
	return rows
}

// leadingFields cuts the first n fields off s, returning them and what follows, which keeps its
// inner spacing.
func leadingFields(s string, n int) ([]string, string) {
	var out []string
	for range n {
		s = strings.TrimLeft(s, " \t")
		i := strings.IndexAny(s, " \t")
		if i < 0 {
			if s != "" {
				out = append(out, s)
			}
			return out, ""
		}
		out, s = append(out, s[:i]), s[i:]
	}
	return out, strings.TrimLeft(s, " \t")
}

// psEnv reads a variable off a ps -E line: the value after the last " NAME=", up to the next space.
// The environment follows the arguments, and none of the variables read here holds a space.
func psEnv(line, name string) string {
	i := strings.LastIndex(line, " "+name+"=")
	if i < 0 {
		return ""
	}
	v := line[i+len(name)+2:]
	if j := strings.IndexByte(v, ' '); j >= 0 {
		v = v[:j]
	}
	return v
}

// hostsOf finds where each of pids runs; a pid the table lacks is left out.
func hostsOf(rows map[int]psRow, pids []int) map[int]*sessionHost {
	out := map[int]*sessionHost{}
	for _, pid := range pids {
		if r, ok := rows[pid]; ok {
			out[pid] = hostOf(r, appOf(rows, pid))
		}
	}
	return out
}

// hostOf reads a process's host off its environment and tty: inside another tmux server, a
// JetBrains IDE's terminal, iTerm2, Terminal, VS Code or another app. app is the bundle its nearest
// app ancestor runs from, which names an app the tables do not know.
func hostOf(r psRow, app string) *sessionHost {
	env := func(name string) string { return psEnv(r.line, name) }
	bundle, program := env("__CFBundleIdentifier"), env("TERM_PROGRAM")
	if !bundleIDRe.MatchString(bundle) {
		bundle = ""
	}
	h := &sessionHost{BundleID: bundle, TTY: ttyName(r.tty), Kind: hostOther, Focus: focusNone}
	tmux := env("TMUX")
	switch {
	case tmux != "":
		h.Kind, h.App = hostTmux, "tmux"
		parts := strings.Split(tmux, ",")
		if len(parts) == 3 && filepath.IsAbs(parts[0]) && tmuxIDRe.MatchString(parts[2]) {
			h.tmuxSocket, h.tmuxSession = parts[0], parts[2]
		}
		return h
	case env("TERMINAL_EMULATOR") == "JetBrains-JediTerm" || strings.HasPrefix(bundle, "com.jetbrains."):
		h.Kind = hostJetBrains
	case program == "iTerm.app" || bundle == iTermBundle:
		h.Kind, h.BundleID = hostITerm, iTermBundle
		if _, id, ok := strings.Cut(env("ITERM_SESSION_ID"), ":"); ok && itermIDRe.MatchString(id) {
			h.itermSession = id
		}
	case program == "Apple_Terminal" || bundle == terminalBundle:
		h.Kind, h.BundleID = hostTerminal, terminalBundle
	case program == "vscode" || strings.HasPrefix(bundle, "com.microsoft.VSCode"):
		h.Kind = hostVSCode
	}
	h.App = appName(h.BundleID, app, program, h.Kind)
	switch {
	case h.Kind == hostITerm && h.itermSession != "", h.Kind == hostTerminal && macTTYRe.MatchString(h.TTY):
		h.Focus = focusExact
	case h.BundleID != "":
		h.Focus = focusApp
	}
	return h
}

// appName names an app: by its bundle id, its bundle's name, TERM_PROGRAM, or the last part of its
// bundle id.
func appName(bundle, app, program, kind string) string {
	switch {
	case hostApps[bundle] != "":
		return hostApps[bundle]
	case app != "":
		return strings.TrimSuffix(filepath.Base(app), ".app")
	case termPrograms[program] != "":
		return termPrograms[program]
	case bundle != "":
		return bundle[strings.LastIndexByte(bundle, '.')+1:]
	case kind == hostJetBrains:
		return "JetBrains IDE"
	}
	return ""
}

// appOf is the app bundle the nearest ancestor of pid runs from that runs from one (the IDE whose
// terminal it is), e.g. /Applications/GoLand.app; "" when none does.
func appOf(rows map[int]psRow, pid int) string {
	seen := map[int]bool{pid: true}
	for p := rows[pid].ppid; p > 1 && !seen[p]; p = rows[p].ppid {
		seen[p] = true
		r, ok := rows[p]
		if !ok {
			return ""
		}
		cmd := r.line
		if loc := envStartRe.FindStringIndex(cmd); loc != nil {
			cmd = cmd[:loc[0]]
		}
		if m := appBundleRe.FindStringSubmatch(cmd); m != nil {
			return m[1]
		}
	}
	return ""
}

// ttyName is ps's tty, "" for none.
func ttyName(tty string) string {
	switch tty {
	case "??", "?", "-":
		return ""
	}
	return tty
}

// forProc is the host as a payload shows it for the live process p: a copy, with the command
// attaching a terminal to p's session when it runs in another tmux server.
func (h *sessionHost) forProc(p *claudeProc) *sessionHost {
	if h == nil {
		return nil
	}
	c := *h
	if c.Kind == hostTmux && c.tmuxSocket != "" {
		target := "$" + c.tmuxSession
		if session, _, ok := tmuxPaneOf(p.Tmux); ok {
			target = "=" + session
		}
		c.Attach = "tmux -S " + dashQuote(c.tmuxSocket) + " attach -t " + dashQuote(target)
	}
	return &c
}

// hostCache keeps where the live sessions outside the terminals run, by pid. An answer stands while
// its process lives; a pid ps told nothing of is asked about again after procRecheck.
type hostCache struct {
	m map[int]cachedHost
}

type cachedHost struct {
	start   string // the process's procStart, which tells a reused pid apart
	host    *sessionHost
	checked time.Time
}

// of returns where each of procs runs, running table once when one of them is new, or was not
// found within procRecheck, and forgetting the pids not asked about.
func (c *hostCache) of(ctx context.Context, procs []*claudeProc, now time.Time, table func(context.Context) (string, error)) map[int]*sessionHost {
	if c.m == nil {
		c.m = map[int]cachedHost{}
	}
	keep := map[int]bool{}
	var stale []*claudeProc
	for _, p := range procs {
		keep[p.PID] = true
		e, ok := c.m[p.PID]
		if !ok || e.start != p.ProcStart || e.host == nil && (now.Sub(e.checked) >= procRecheck || now.Before(e.checked)) {
			stale = append(stale, p)
		}
	}
	for pid := range c.m {
		if !keep[pid] {
			delete(c.m, pid)
		}
	}
	if len(stale) > 0 {
		pids := make([]int, len(stale))
		for i, p := range stale {
			pids[i] = p.PID
		}
		var found map[int]*sessionHost
		if out, err := table(ctx); err == nil {
			found = hostsOf(parsePSTable(out), pids)
		}
		for _, p := range stale {
			c.m[p.PID] = cachedHost{start: p.ProcStart, host: found[p.PID], checked: now}
		}
	}
	out := map[int]*sessionHost{}
	for _, p := range procs {
		if h := c.m[p.PID].host; h != nil {
			out[p.PID] = h.forProc(p)
		}
	}
	return out
}

func dashQuote(s string) string {
	if dashShellSafe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
