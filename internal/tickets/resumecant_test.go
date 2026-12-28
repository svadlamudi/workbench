package tickets

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// A stopped ticket's Resume is told before it is pressed, by the reading ResumeTicket refuses by:
// the conversation it would pick (its dead pane's, else the ledger's latest that has a transcript)
// and whether the directory that runs from is still there. Home and the header then offer Start
// session…, never a Resume that fails.
func TestDashboardResumeCant(t *testing.T) {
	const older, newer = "3f2a9c1e-0000-4000-8000-0000000000a1", "3f2a9c1e-0000-4000-8000-0000000000a2"
	for _, tc := range []struct {
		name      string
		dirs      map[string]bool // conversation id -> its directory is there; absent: no transcript
		pane      *board.TmuxPane
		cant, why string
	}{
		{name: "its directory there", dirs: map[string]bool{newer: true}},
		{name: "its directory gone", dirs: map[string]bool{newer: false}, cant: "no-directory",
			why: "the conversation's directory, ~/gone/" + newer[len(newer)-2:] + ", is gone, and claude --resume only continues it from there"},
		{name: "no conversation kept", cant: "no-session", why: "no conversation of PROJ-7 to resume"},
		{name: "the latest with a transcript is the one", dirs: map[string]bool{older: false}, cant: "no-directory",
			why: "the conversation's directory, ~/gone/" + older[len(older)-2:] + ", is gone, and claude --resume only continues it from there"},
		{name: "its dead pane's conversation before the ledger's", dirs: map[string]bool{older: false, newer: true},
			pane: &board.TmuxPane{Session: "PROJ-7-1", Ticket: "PROJ-7", Kind: "claude", Role: "ticket", ClaudeSession: older, Dead: true, PaneID: "%1", Active: true},
			cant: "no-directory", why: "the conversation's directory, ~/gone/" + older[len(older)-2:] + ", is gone, and claude --resume only continues it from there"},
		{name: "running: nothing to tell", dirs: map[string]bool{older: false},
			pane: &board.TmuxPane{Session: "PROJ-7-1", Ticket: "PROJ-7", Kind: "claude", Role: "ticket", ClaudeSession: older, PaneID: "%1", Active: true, Command: "claude"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newDashEnv(t)
			e.d.restart.tilde = func(path string) string { return strings.Replace(path, e.root+"/", "~/", 1) }
			if err := os.MkdirAll(e.ws("PROJ-7"), 0o755); err != nil {
				t.Fatal(err)
			}
			testkit.WriteFile(t, filepath.Join(e.tickets, "PROJ-7.json"), fmt.Sprintf(`{"key": "PROJ-7", "title": "Export invoices", "status": "implementing",
  "started": "2026-10-01", "updated": "2026-10-14T09:00:00Z", "repos": {},
  "sessions": {%q: {"last_active": "2026-10-14T08:00:00Z"}, %q: {"last_active": "2026-10-14T09:00:00Z"}}}`, older, newer))
			for id, there := range tc.dirs {
				dir := filepath.Join(e.root, "gone", id[len(id)-2:])
				if there {
					dir = filepath.Join(e.ws("PROJ-7"), "web")
					if err := os.MkdirAll(dir, 0o755); err != nil {
						t.Fatal(err)
					}
				}
				testkit.WriteStamped(t, filepath.Join(e.projects, "-ws", id+".jsonl"), rvPrompt(dir, "Run the suite", "2026-10-14T08:00:00Z")+"\n", testkit.DashNow.Add(-time.Hour))
			}
			if tc.pane != nil {
				p := *tc.pane
				p.Socket = "cbt-test"
				e.panes = []board.TmuxPane{p}
			}
			v := findTicket(e.Build(dashDays).Tickets, "PROJ-7")
			if v == nil {
				t.Fatal("no PROJ-7")
			}
			if v.ResumeCant != tc.cant || v.ResumeWhy != tc.why {
				t.Errorf("got %q %q\nwant %q %q", v.ResumeCant, v.ResumeWhy, tc.cant, tc.why)
			}
		})
	}
}
