package terminal

import (
	"slices"
	"testing"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/ledger"
)

func TestWithoutRemoteControl(t *testing.T) {
	panes := []board.TmuxPane{
		{Session: "PROJ-1-1", PaneID: "%1", PanePID: 100, Role: "ticket"},
		{Session: remoteSession, PaneID: "%27", PanePID: 200, Role: remoteRole},
	}
	procs := []ledger.ClaudeProc{
		{PID: 101, Tmux: "PROJ-1-1:@1.%1"},
		{PID: 200},                                 // the server itself
		{PID: 201, Tmux: "remote-control:@27.%27"}, // a session it runs
		{PID: 202},                                 // another, which registered no pane
		{PID: 300},                                 // a claude elsewhere
		{PID: 301, Tmux: "remote-control:@9.%9"},   // in a session of that name on another tmux server
	}
	parent := func(pid int) int {
		if pid == 202 || pid == 201 {
			return 200
		}
		return 1
	}
	gotProcs, gotPanes := WithoutRemoteControl(procs, panes, parent)
	var pids []int
	for _, p := range gotProcs {
		pids = append(pids, p.PID)
	}
	if !slices.Equal(pids, []int{101, 300, 301}) {
		t.Errorf("procs = %v", pids)
	}
	if len(gotPanes) != 1 || gotPanes[0].Session != "PROJ-1-1" {
		t.Errorf("panes = %+v", gotPanes)
	}
	if len(procs) != 6 || len(panes) != 2 {
		t.Error("the input was changed")
	}

	none := []board.TmuxPane{panes[0]}
	if p, q := WithoutRemoteControl(procs, none, parent); len(p) != 6 || len(q) != 1 {
		t.Errorf("without a Remote Control pane: %d procs, %d panes", len(p), len(q))
	}
}
