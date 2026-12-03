//go:build darwin || linux

package terminal

import (
	"strconv"
	"testing"
)

// PanePID is the process of a session's pane, 0 once it exited: tmux forgets a dead pane's.
func PanePID(t *testing.T, tc *TmuxCtl, name string) int {
	t.Helper()
	out := MustTmux(t, tc, "list-panes", "-t", TargetPane(name), "-F", "#{pane_pid}")
	if out == "" {
		return 0
	}
	pid, err := strconv.Atoi(out)
	if err != nil {
		t.Fatal(err)
	}
	return pid
}
