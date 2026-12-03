//go:build darwin || linux

package agent

import (
	"path/filepath"
	"testing"

	boardpkg "github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickets"
)

func TestStackGroupTicket(t *testing.T) {
	spaces := filepath.Join(testkit.RealTempDir(t), "ws")
	parent := filepath.Join(spaces, "ACME-12")
	testkit.MkStackRepo(t, filepath.Join(spaces, "ACME-12-stack", "G2", "api"), false)
	testkit.MkDirs(t, parent)
	board := &tickets.DashPayload{Tickets: []*boardpkg.DashTicket{{Key: "ACME-9"}, {Key: "ACME-12", Space: boardpkg.DashTicketSpace{Path: parent}}}}
	for _, root := range []string{parent, filepath.Join(spaces, "ACME-12-stack", "G2")} {
		if got := agentWorkspaceTicket(board, spaces, root); got == nil || got.Key != "ACME-12" {
			t.Errorf("%s: %+v", root, got)
		}
	}
	if got := agentWorkspaceTicket(board, spaces, filepath.Join(spaces, "ACME-12-stack")); got != nil {
		t.Errorf("the stack's folder: %+v", got)
	}
}
