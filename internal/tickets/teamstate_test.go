package tickets

import (
	"cmp"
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
// past the transcript package's TeamStale (20 minutes), the detail is the user's turn. A claude
// started after its conversation's last turn ended (a crash or a restart: the process that ran the
// team is gone) holds none of them either (bghold-escape), unless they wrote since it started (W116);
// one started before keeps them.
func TestDashboardLeadOfAWorkingTeam(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name          string
		ago           time.Duration // since the members' last write
		started       time.Time     // when the claude process started (its registry's startedAt), zero for unknown
		state, detail string
		helpers       int
		kind          string // the registry entry's kind, interactive by default
	}{
		{"teammates working", time.Minute, time.Time{}, keyspkg.DashIdle, "background: 3 teammates, 1 agent", 4, ""},
		{"teammates silent for TeamStale", 20 * time.Minute, time.Time{}, keyspkg.DashIdle, "background: 3 teammates, 1 agent", 4, ""},
		{"teammates silent past TeamStale", 21 * time.Minute, time.Time{}, keyspkg.DashIdle, "your turn", 0, ""},
		{"a claude that ran the team since its start", time.Minute, time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC), keyspkg.DashIdle, "background: 3 teammates, 1 agent", 4, ""},
		{"a claude restarted after the turn ended", time.Minute, time.Now(), keyspkg.DashIdle, "your turn", 0, ""},
		// W116: teammates in tmux panes of their own outlive a lead restarted after the turn ended (the
		// fixture's turn ends 2026-10-20 09:00:09); written since the restart, they still work
		{"teammates writing since a lead restarted after the turn", testkit.DashNow.Sub(time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)), time.Date(2026, 10, 20, 9, 30, 0, 0, time.UTC), keyspkg.DashIdle, "background: 3 teammates, 1 agent", 4, ""},
		// W116: a background session's entry may carry procStart alone; its process (started today,
		// after the fixture's turn) is the one that counts
		{"a background session restarted after the turn, procStart alone", time.Minute, time.Time{}, keyspkg.DashIdle, "your turn", 0, "bg"},
	} {
		e := newDashEnv(t)
		pid, start := testkit.StartSleeper(t)
		ledger.WriteProc(t, e.sessions, pid, ledger.ClaudeProc{PID: pid, SessionID: testkit.SidE, ProcStart: start, StartedAt: msOf(tc.started), Kind: cmp.Or(tc.kind, "interactive"), Status: terminal.ClaudeIdle})
		e.transcript(t, "team.jsonl", testkit.SidE, testkit.DashNow.Add(-time.Minute))
		e.team(t, testkit.SidE, tc.ago)
		e.panes = []board.TmuxPane{{Socket: "cbt-test", Session: "DEMO-3-claude", PaneID: "%1", PanePID: pid, Kind: "claude", ClaudeSession: testkit.SidE, Active: true}}
		got := e.Build(dashDays)
		s := findSession(got.Sessions, testkit.SidE)
		if s == nil || s.State != tc.state || s.Detail != tc.detail || len(s.Helpers) != tc.helpers {
			t.Errorf("%s: %+v, want %s %q with %d helpers", tc.name, s, tc.state, tc.detail, tc.helpers)
			continue
		}
		if d3 := findTicket(got.Tickets, "DEMO-3"); d3 == nil || len(d3.Sessions) != 1 || d3.Sessions[0].State != tc.state {
			t.Errorf("%s: the ticket's card shows %+v", tc.name, d3)
		}
	}
}

// msOf is t in ms as Claude's registry keeps a time, 0 for the zero time.
func msOf(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}
