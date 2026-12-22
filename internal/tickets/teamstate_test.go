package tickets

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// team installs the team fixture's members (testdata/dashboard/transcripts/team/subagents) beside
// session id's transcript, each last written ago before the build's clock.
func (e *dashEnv) team(t *testing.T, id string, ago time.Duration) {
	t.Helper()
	src := testkit.FixtureTranscript(filepath.Join("team", "subagents"))
	ents, err := os.ReadDir(src)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range ents {
		testkit.WriteStamped(t, filepath.Join(e.projects, "-src-web", id, "subagents", f.Name()),
			testkit.ReadText(t, filepath.Join(src, f.Name())), testkit.DashNow.Add(-ago))
	}
}

// A lead's registry entry goes idle as its turn ends, its teammates in process uncounted: the turn's
// end is its answer (bgagent-turn), so it is idle while they work, its detail naming them as
// background work on every surface that reads the session's state; once they are done, or silent
// past the transcript package's TeamStale (20 minutes), the detail is the user's turn.
func TestDashboardLeadOfAWorkingTeam(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name          string
		ago           time.Duration // since the members' last write
		state, detail string
	}{
		{"teammates working", time.Minute, keyspkg.DashIdle, "background: 3 teammates, 1 agent"},
		{"teammates silent for TeamStale", 20 * time.Minute, keyspkg.DashIdle, "background: 3 teammates, 1 agent"},
		{"teammates silent past TeamStale", 21 * time.Minute, keyspkg.DashIdle, "your turn"},
	} {
		e := newDashEnv(t)
		pid, start := testkit.StartSleeper(t)
		ledger.WriteProc(t, e.sessions, pid, ledger.ClaudeProc{PID: pid, SessionID: testkit.SidE, ProcStart: start, Kind: "interactive", Status: terminal.ClaudeIdle})
		e.transcript(t, "team.jsonl", testkit.SidE, testkit.DashNow.Add(-time.Minute))
		e.team(t, testkit.SidE, tc.ago)
		e.panes = []board.TmuxPane{{Socket: "cbt-test", Session: "DEMO-3-claude", PaneID: "%1", PanePID: pid, Kind: "claude", ClaudeSession: testkit.SidE, Active: true}}
		got := e.Build(dashDays)
		s := findSession(got.Sessions, testkit.SidE)
		if s == nil || s.State != tc.state || s.Detail != tc.detail {
			t.Errorf("%s: %+v, want %s %q", tc.name, s, tc.state, tc.detail)
			continue
		}
		if d3 := findTicket(got.Tickets, "DEMO-3"); d3 == nil || len(d3.Sessions) != 1 || d3.Sessions[0].State != tc.state {
			t.Errorf("%s: the ticket's card shows %+v", tc.name, d3)
		}
	}
}
