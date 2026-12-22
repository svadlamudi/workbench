package server

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/textx"
)

// RouteRegistrars add the workbench features' routes. Each feature file appends one from init, and
// routes runs them after the core routes, so features never edit server.go. They also run for the
// bare server of NewTestServer, so they must cope with an empty config.
var RouteRegistrars []func(*Server, *http.ServeMux)

// FeatureStarters start what a feature runs on its own that tells other features of what it sees, as
// the journal's watcher tells the ticket routes and the walkthroughs. Each feature file appends one
// from init, and routes runs them once every registrar ran, so that whatever order the files' inits
// run in, what they tell finds its listener registered.
var FeatureStarters []func(*Server)

// stopHooks are what each server's features end as Workbench stops (StopFeatures): the agent's
// turns and the walkthroughs' runs, whose programs have process groups of their own, so that no
// signal sent to Workbench reaches them.
var (
	stopMu    sync.Mutex
	stopHooks = map[*Server][]func(deadline time.Time){}
)

// OnStop has StopFeatures run stop, which ends what a feature runs, waiting at most until deadline.
func (s *Server) OnStop(stop func(deadline time.Time)) {
	stopMu.Lock()
	defer stopMu.Unlock()
	stopHooks[s] = append(stopHooks[s], stop)
}

// settingsHooks are what each server's features do once a Settings write is live (ApplySettings),
// told the keys it wrote: Remote Control starts again in a new permission mode.
var settingsHooks = map[*Server][]func(keys []string){}

// OnSettings has every Settings write that went through call f with the keys it wrote, outside the
// server's lock.
func (s *Server) OnSettings(f func(keys []string)) {
	stopMu.Lock()
	defer stopMu.Unlock()
	settingsHooks[s] = append(settingsHooks[s], f)
}

func (s *Server) settingsWritten(keys []string) {
	stopMu.Lock()
	hooks := slices.Clone(settingsHooks[s])
	stopMu.Unlock()
	for _, f := range hooks {
		f(keys)
	}
}

// StopFeatures runs the server's stop hooks side by side and returns once they all returned.
func (s *Server) StopFeatures(deadline time.Time) {
	stopMu.Lock()
	hooks := slices.Clone(stopHooks[s])
	stopMu.Unlock()
	var wg sync.WaitGroup
	for _, stop := range hooks {
		wg.Go(func() { stop(deadline) })
	}
	wg.Wait()
}

// WorkspaceBaseHooks name the base of a workspace a feature made, which its changes are compared
// with when no base is asked for, ahead of the default bases (project.changes, GET /api/file/base):
// a PR space's fork from its PR's base (askspace.go). Each feature file appends one from init; each
// answers the base, a commit, and the label it is shown by, or "" for a root none of its own.
var WorkspaceBaseHooks []func(s *Server, root string) (base, label string)

// WorkspaceBase is the base a feature names for the workspace at root, and its label; "" for none.
func (s *Server) WorkspaceBase(root string) (base, label string) {
	if s == nil {
		return "", ""
	}
	for _, hook := range WorkspaceBaseHooks {
		if base, label = hook(s, root); base != "" {
			return base, label
		}
	}
	return "", ""
}

// NamedBase is a base a feature names, a commit, with the label it is shown by.
type NamedBase struct {
	Base, Label string
}

// WorkspaceRepoBaseHooks name the bases of the repos of a workspace a feature made whose repos each
// have a base of their own, by the repo's directory relative to the workspace: a review space's PRs'
// forks (reviewspace.go). Where one names a repo's base, it goes before WorkspaceBase's; each answers
// nil for a root none of its own.
var WorkspaceRepoBaseHooks []func(s *Server, root string) map[string]NamedBase

// WorkspaceRepoBases are the bases features name for the repos of the workspace at root, by the
// repo's directory relative to it; nil for none.
func (s *Server) WorkspaceRepoBases(root string) map[string]NamedBase {
	if s == nil {
		return nil
	}
	for _, hook := range WorkspaceRepoBaseHooks {
		if bases := hook(s, root); len(bases) > 0 {
			return bases
		}
	}
	return nil
}

// allowedHost reports whether a request's Host header names this server: 127.0.0.1, localhost or
// [::1] on the listen port, the host of the links Workbench prints (public_url), or one of the
// configured hosts. Any other name is a DNS-rebinding page addressing the server under its own.
func (s *Server) allowedHost(host string) bool {
	return host != "" && slices.Contains(s.hostNames(), strings.ToLower(host))
}

// AllowedOrigin reports whether a browser Origin header names a page this server served. WebSocket
// upgrades need it: they are GETs, so CrossOriginProtection lets them through.
func (s *Server) AllowedOrigin(origin string) bool {
	u, err := url.Parse(origin)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.User == nil &&
		u.Path == "" && u.RawQuery == "" && u.Fragment == "" && s.allowedHost(u.Host)
}

// LoopbackListen reports whether the server listens on a loopback address only, so only this
// machine can reach it.
func (s *Server) LoopbackListen() bool {
	host, _, err := net.SplitHostPort(s.Cfg.Listen)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}

// TerminalsAllowed reports whether the server offers terminals and the routes that go with them,
// which start programs or show what the terminals run: when only this machine can reach it, or the
// config allows remote terminals.
func (s *Server) TerminalsAllowed() bool {
	return s.LoopbackListen() || s.Cfg.AllowRemoteTerminals
}

// hostNames lists the Host header values the server answers to, in lowercase. A configured host
// without a port also matches on the listen port.
func (s *Server) hostNames() []string {
	var names []string
	_, port, err := net.SplitHostPort(s.Cfg.Listen)
	if err == nil {
		names = append(names, "127.0.0.1:"+port, "localhost:"+port, "[::1]:"+port)
	}
	for _, h := range s.Cfg.Hosts {
		h = strings.ToLower(h)
		names = append(names, h)
		if _, _, perr := net.SplitHostPort(h); perr != nil && err == nil {
			names = append(names, net.JoinHostPort(strings.Trim(h, "[]"), port))
		}
	}
	if u, err := url.Parse(s.Cfg.BaseURL()); err == nil && u.Host != "" {
		names = append(names, strings.ToLower(u.Host))
	}
	return names
}

// ProbeWait is how long the start probe waits for the login shell.
const ProbeWait = 10 * time.Second

// ProbeTools looks for twg and gh on the login PATH as Workbench runs them, through the login shell
// with env, from the home folder (command -v, once for both); twg not when twg_cli names it. A tool
// it does not find turns its feature off, which it logs with the fix; a probe that fails or does not
// answer within wait leaves both on, as before, and warns. It runs before the routes, so that their
// registrars and the features' starters see what it found.
func ProbeTools(c *configpkg.Config, env []string, wait time.Duration) {
	names := []string{"gh"}
	if c.TwgCLI == "" {
		names = []string{"twg", "gh"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	script := `for t; do command -v "$t" >/dev/null 2>&1 && echo "$t"; done; exit 0`
	cmd := exec.CommandContext(ctx, c.EffectiveLoginShell(), append([]string{"-lc", script, c.ShellName()}, names...)...)
	cmd.Env, cmd.Dir = env, textx.EnvValue(env, "HOME")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err == nil && ctx.Err() != nil {
		err = ctx.Err()
	}
	if err != nil {
		slog.Warn("could not look for twg and gh on the login PATH: Jira and GitHub stay on", "shell", c.EffectiveLoginShell(), "error", err)
		return
	}
	found := strings.Fields(string(out))
	c.Tools = &configpkg.ToolsFound{Twg: c.TwgCLI != "" || slices.Contains(found, "twg"), GH: slices.Contains(found, "gh")}
	shell := c.EffectiveLoginShell() + " -l"
	if !c.Tools.Twg {
		slog.Info("twg is not on the login PATH: Jira is off", "shell", shell, "fix", "put twg on that shell's login PATH, set twg_cli, or set login_shell")
	}
	if !c.Tools.GH {
		slog.Info("gh is not on the login PATH: GitHub is off", "shell", shell, "fix", "put gh on that shell's login PATH, or set login_shell")
	}
}

// ToolProbe is what first launch found of one tool: whether it is on the login PATH, and a word on
// it (git's version, gh's signed-in login, the ticket tool's path).
type ToolProbe struct {
	Found  bool   `json:"found"`
	Detail string `json:"detail,omitempty"`
}

// SetupProbe is what GET /api/setup found on the login PATH, as ProbeTools looks: git, gh, Claude
// Code, Codex, twg and the ticket tool, Claude Code and Codex at their configured paths first
// (agent_cmd, codex_cmd), as Settings' Agents section looks. Failed says why the probe could not look.
type SetupProbe struct {
	Git    ToolProbe `json:"git"`
	GH     ToolProbe `json:"gh"`
	Claude ToolProbe `json:"claude"`
	Codex  ToolProbe `json:"codex"`
	Twg    ToolProbe `json:"twg"`
	Ticket ToolProbe `json:"ticket"`
	Failed string    `json:"failed,omitempty"`
}

const setupProbeScript = `t() { [ -n "$1" ] && command -v "$1" >/dev/null 2>&1; }
t git && printf 'git\t%s\n' "$(git --version 2>/dev/null | sed 's/^git version //')"
t gh && printf 'gh\t%s\n' "$(gh config get -h github.com user 2>/dev/null)"
{ t "$2" || t claude; } && { if [ -f "$HOME/.claude.json" ]; then printf 'claude\tsigned in\n'; else printf 'claude\t\n'; fi; }
{ t "$3" || t codex; } && printf 'codex\t\n'
t twg && printf 'twg\t\n'
[ -n "$1" ] && t "$1" && printf 'ticket\t%s\n' "$1"
exit 0`

// ProbeSetup looks for the tools first launch lists through the login shell with env, from the home
// folder, as ProbeTools does, waiting at most wait.
func ProbeSetup(c *configpkg.Config, env []string, wait time.Duration) SetupProbe {
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.EffectiveLoginShell(), "-lc", setupProbeScript, c.ShellName(), c.EffectiveTicketCLI(), c.EffectiveAgentCmd()[0], c.EffectiveCodexCmd()[0])
	cmd.Env, cmd.Dir = env, textx.EnvValue(env, "HOME")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err == nil && ctx.Err() != nil {
		err = ctx.Err()
	}
	var p SetupProbe
	if err != nil {
		p.Failed = err.Error()
		return p
	}
	byName := map[string]*ToolProbe{"git": &p.Git, "gh": &p.GH, "claude": &p.Claude, "codex": &p.Codex, "twg": &p.Twg, "ticket": &p.Ticket}
	for line := range strings.Lines(string(out)) {
		name, detail, _ := strings.Cut(strings.TrimRight(line, "\n"), "\t")
		if tp, ok := byName[name]; ok {
			*tp = ToolProbe{Found: true, Detail: strings.TrimSpace(detail)}
		}
	}
	return p
}
