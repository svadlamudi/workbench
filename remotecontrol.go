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

// maxRemoteArgs bounds remote_control.args.
const maxRemoteArgs = 16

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
