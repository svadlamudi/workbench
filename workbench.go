package main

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
)

// routeRegistrars add the workbench features' routes. Each feature file appends one from init, and
// routes runs them after the core routes, so features never edit server.go. They also run for the
// bare server of newTestServer, so they must cope with an empty config.
var routeRegistrars []func(*server, *http.ServeMux)

// featureStarters start what a feature runs on its own that tells other features of what it sees, as
// the journal's watcher tells the ticket routes and the walkthroughs. Each feature file appends one
// from init, and routes runs them once every registrar ran, so that whatever order the files' inits
// run in, what they tell finds its listener registered.
var featureStarters []func(*server)

// stopHooks are what each server's features end as Workbench stops (stopFeatures): the agent's
// turns and the walkthroughs' runs, whose programs have process groups of their own, so that no
// signal sent to Workbench reaches them.
var (
	stopMu    sync.Mutex
	stopHooks = map[*server][]func(deadline time.Time){}
)

// onStop has stopFeatures run stop, which ends what a feature runs, waiting at most until deadline.
func (s *server) onStop(stop func(deadline time.Time)) {
	stopMu.Lock()
	defer stopMu.Unlock()
	stopHooks[s] = append(stopHooks[s], stop)
}

// stopFeatures runs the server's stop hooks side by side and returns once they all returned.
func (s *server) stopFeatures(deadline time.Time) {
	stopMu.Lock()
	hooks := slices.Clone(stopHooks[s])
	stopMu.Unlock()
	var wg sync.WaitGroup
	for _, stop := range hooks {
		wg.Go(func() { stop(deadline) })
	}
	wg.Wait()
}

// workspaceBaseHooks name the base of a workspace a feature made, which its changes are compared
// with when no base is asked for, ahead of the default bases (project.changes, GET /api/file/base):
// a PR space's fork from its PR's base (askspace.go). Each feature file appends one from init; each
// answers the base, a commit, and the label it is shown by, or "" for a root none of its own.
var workspaceBaseHooks []func(s *server, root string) (base, label string)

// workspaceBase is the base a feature names for the workspace at root, and its label; "" for none.
func (s *server) workspaceBase(root string) (base, label string) {
	if s == nil {
		return "", ""
	}
	for _, hook := range workspaceBaseHooks {
		if base, label = hook(s, root); base != "" {
			return base, label
		}
	}
	return "", ""
}

// namedBase is a base a feature names, a commit, with the label it is shown by.
type namedBase struct {
	Base, Label string
}

// workspaceRepoBaseHooks name the bases of the repos of a workspace a feature made whose repos each
// have a base of their own, by the repo's directory relative to the workspace: a review space's PRs'
// forks (reviewspace.go). Where one names a repo's base, it goes before workspaceBase's; each answers
// nil for a root none of its own.
var workspaceRepoBaseHooks []func(s *server, root string) map[string]namedBase

// workspaceRepoBases are the bases features name for the repos of the workspace at root, by the
// repo's directory relative to it; nil for none.
func (s *server) workspaceRepoBases(root string) map[string]namedBase {
	if s == nil {
		return nil
	}
	for _, hook := range workspaceRepoBaseHooks {
		if bases := hook(s, root); len(bases) > 0 {
			return bases
		}
	}
	return nil
}

// allowedHost reports whether a request's Host header names this server: 127.0.0.1, localhost or
// [::1] on the listen port, the host of the links Workbench prints (public_url), or one of the
// configured hosts. Any other name is a DNS-rebinding page addressing the server under its own.
func (s *server) allowedHost(host string) bool {
	return host != "" && slices.Contains(s.hostNames(), strings.ToLower(host))
}

// allowedOrigin reports whether a browser Origin header names a page this server served. WebSocket
// upgrades need it: they are GETs, so CrossOriginProtection lets them through.
func (s *server) allowedOrigin(origin string) bool {
	u, err := url.Parse(origin)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.User == nil &&
		u.Path == "" && u.RawQuery == "" && u.Fragment == "" && s.allowedHost(u.Host)
}

// loopbackListen reports whether the server listens on a loopback address only, so only this
// machine can reach it.
func (s *server) loopbackListen() bool {
	host, _, err := net.SplitHostPort(s.cfg.Listen)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}

// terminalsAllowed reports whether the server offers terminals and the routes that go with them,
// which start programs or show what the terminals run: when only this machine can reach it, or the
// config allows remote terminals.
func (s *server) terminalsAllowed() bool {
	return s.loopbackListen() || s.cfg.AllowRemoteTerminals
}

// hostNames lists the Host header values the server answers to, in lowercase. A configured host
// without a port also matches on the listen port.
func (s *server) hostNames() []string {
	var names []string
	_, port, err := net.SplitHostPort(s.cfg.Listen)
	if err == nil {
		names = append(names, "127.0.0.1:"+port, "localhost:"+port, "[::1]:"+port)
	}
	for _, h := range s.cfg.Hosts {
		h = strings.ToLower(h)
		names = append(names, h)
		if _, _, perr := net.SplitHostPort(h); perr != nil && err == nil {
			names = append(names, net.JoinHostPort(strings.Trim(h, "[]"), port))
		}
	}
	if u, err := url.Parse(s.cfg.baseURL()); err == nil && u.Host != "" {
		names = append(names, strings.ToLower(u.Host))
	}
	return names
}

// probeWait is how long the start probe waits for the login shell.
const probeWait = 10 * time.Second

// probeTools looks for twg and gh on the login PATH as Workbench runs them, through the login shell
// with env, from the home folder (command -v, once for both); twg not when twg_cli names it. A tool
// it does not find turns its feature off, which it logs with the fix; a probe that fails or does not
// answer within wait leaves both on, as before, and warns. It runs before the routes, so that their
// registrars and the features' starters see what it found.
func probeTools(c *config, env []string, wait time.Duration) {
	names := []string{"gh"}
	if c.TwgCLI == "" {
		names = []string{"twg", "gh"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	script := `for t; do command -v "$t" >/dev/null 2>&1 && echo "$t"; done; exit 0`
	cmd := exec.CommandContext(ctx, c.loginShell(), append([]string{"-lc", script, c.shellName()}, names...)...)
	cmd.Env, cmd.Dir = env, envValue(env, "HOME")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err == nil && ctx.Err() != nil {
		err = ctx.Err()
	}
	if err != nil {
		slog.Warn("could not look for twg and gh on the login PATH: Jira and GitHub stay on", "shell", c.loginShell(), "error", err)
		return
	}
	found := strings.Fields(string(out))
	c.tools = &toolsFound{twg: c.TwgCLI != "" || slices.Contains(found, "twg"), gh: slices.Contains(found, "gh")}
	shell := c.loginShell() + " -l"
	if !c.tools.twg {
		slog.Info("twg is not on the login PATH: Jira is off", "shell", shell, "fix", "put twg on that shell's login PATH, set twg_cli, or set login_shell")
	}
	if !c.tools.gh {
		slog.Info("gh is not on the login PATH: GitHub is off", "shell", shell, "fix", "put gh on that shell's login PATH, or set login_shell")
	}
}
