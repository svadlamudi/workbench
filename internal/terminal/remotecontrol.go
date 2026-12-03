package terminal

import (
	"slices"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/ledger"
)

const (
	// remoteSession is the tmux session Remote Control's server runs in (remotesupervisor.go).
	remoteSession = "remote-control"
	// remoteRole tags that session (@cb_role) as Remote Control's.
	remoteRole = "remote-control"
)

// WithoutRemoteControl leaves Remote Control's server out of what the dashboard lists: its pane, and
// the Claude processes it runs, which are its pane's program or that program's children (the sessions
// claude.ai/code starts) or say they run in its pane. parent gives a process's parent pid.
func WithoutRemoteControl(procs []ledger.ClaudeProc, panes []board.TmuxPane, parent func(int) int) ([]ledger.ClaudeProc, []board.TmuxPane) {
	pids, ids := map[int]bool{}, map[string]bool{}
	for _, p := range panes {
		if p.Role == remoteRole {
			pids[p.PanePID], ids[p.Session+"\x00"+p.PaneID] = true, true
		}
	}
	if len(pids) == 0 {
		return procs, panes
	}
	procs = slices.DeleteFunc(slices.Clone(procs), func(p ledger.ClaudeProc) bool {
		session, paneID, ok := board.TmuxPaneOf(p.Tmux)
		return pids[p.PID] || pids[parent(p.PID)] || ok && ids[session+"\x00"+paneID]
	})
	panes = slices.DeleteFunc(slices.Clone(panes), func(p board.TmuxPane) bool { return p.Role == remoteRole })
	return procs, panes
}
