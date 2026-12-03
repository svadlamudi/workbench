package main

import (
	"slices"
)

const (
	// remoteSession is the tmux session Remote Control's server runs in (remotesupervisor.go).
	remoteSession = "remote-control"
	// remoteRole tags that session (@cb_role) as Remote Control's.
	remoteRole = "remote-control"
)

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
