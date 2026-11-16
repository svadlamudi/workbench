package main

import (
	"cmp"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
)

const (
	// remoteSession is the tmux session Remote Control's server runs in (remotesupervisor.go).
	remoteSession = "remote-control"
	// remoteRole tags that session (@cb_role) as Remote Control's.
	remoteRole = "remote-control"
	// maxRemoteArgs bounds remote_control.args.
	maxRemoteArgs = 16
)

// remoteNameRe matches remote_control.name: what claude.ai/code shows the session by.
var remoteNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$`)

// remoteControlConfig is remote_control: set, Workbench keeps `claude remote-control` running.
type remoteControlConfig struct {
	Dir  string   `json:"dir,omitempty"`  // where it runs and its sessions work; "" is the home folder
	Name string   `json:"name,omitempty"` // the name claude.ai/code shows; "" is Workbench on <host>
	Args []string `json:"args,omitzero"`  // more arguments of claude remote-control, such as --permission-mode auto
}

// checkRemoteControl checks remote_control: left out, or an absolute dir, a name claude.ai/code can
// show, and at most maxRemoteArgs arguments, none of which is the name or the reattaching flags,
// which a restart would make start the wrong session.
func checkRemoteControl(r *remoteControlConfig) error {
	if r == nil {
		return nil
	}
	var problems []error
	if r.Dir != "" && !filepath.IsAbs(expandHome(r.Dir)) {
		problems = append(problems, fmt.Errorf("remote_control.dir %q is not an absolute path (~ for the home folder)", r.Dir))
	}
	if r.Name != "" && !remoteNameRe.MatchString(r.Name) {
		problems = append(problems, fmt.Errorf("remote_control.name %q is not 1 to 64 letters, digits, spaces, dots, dashes and underscores", r.Name))
	}
	if len(r.Args) > maxRemoteArgs {
		problems = append(problems, fmt.Errorf("remote_control.args has %d arguments, at most %d", len(r.Args), maxRemoteArgs))
	}
	for _, a := range r.Args {
		flag, _, _ := strings.Cut(a, "=")
		if slices.Contains([]string{"--name", "-c", "--continue", "--session-id"}, flag) {
			problems = append(problems, fmt.Errorf("remote_control.args has %s: set remote_control.name for the name; a restart starts a new session", flag))
		}
		if strings.ContainsFunc(a, unicode.IsControl) {
			problems = append(problems, fmt.Errorf("remote_control.args %q has a control character", a))
		}
	}
	return errors.Join(problems...)
}

// remoteControl is remote_control, nil when it is left out or checkRemoteControl refuses it.
func (c *config) remoteControl() *remoteControlConfig {
	if checkRemoteControl(c.RemoteControl) != nil {
		return nil
	}
	return c.RemoteControl
}

// remoteDir is where the server runs: remote_control.dir, ~ expanded, else the home folder.
func (r *remoteControlConfig) remoteDir() string {
	return expandHome(cmp.Or(r.Dir, "~"))
}

// remoteName is the name claude.ai/code shows the server's sessions by.
func (r *remoteControlConfig) remoteName(host string) string {
	if r.Name != "" {
		return r.Name
	}
	host, _, _ = strings.Cut(host, ".")
	return strings.TrimSpace("Workbench " + host)
}

// withoutRemoteControl leaves Remote Control's server out of what the dashboard lists: its pane, and
// the Claude processes it runs, which are its pane's program or that program's children (the sessions
// claude.ai/code starts) or say they run in its pane. parent gives a process's parent pid.
func withoutRemoteControl(procs []claudeProc, panes []tmuxPane, parent func(int) int) ([]claudeProc, []tmuxPane) {
	pids, ids := map[int]bool{}, map[string]bool{}
	for _, p := range panes {
		if p.Role == remoteRole {
			pids[p.PanePID], ids[p.Session+"\x00"+p.PaneID] = true, true
		}
	}
	if len(pids) == 0 {
		return procs, panes
	}
	procs = slices.DeleteFunc(slices.Clone(procs), func(p claudeProc) bool {
		session, paneID, ok := tmuxPaneOf(p.Tmux)
		return pids[p.PID] || pids[parent(p.PID)] || ok && ids[session+"\x00"+paneID]
	})
	panes = slices.DeleteFunc(slices.Clone(panes), func(p tmuxPane) bool { return p.Role == remoteRole })
	return procs, panes
}
