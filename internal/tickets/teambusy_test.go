package tickets

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	boardpkg "github.com/svadlamudi/workbench/internal/board"
	jirapkg "github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/transcript"
)

// A lead idle at the end of its turn while its teammates work is busy to a kill: they run in its
// process. paneBusy says how many, as the board's detail does.
func TestPaneBusyLeadOfATeam(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 16, 12, 0, 0, 0, time.UTC)
	pane := &boardpkg.TmuxPane{Session: "K-1-claude", Kind: keys.SessionClaude, Command: "claude"}
	ended := func(teammates, agents, workflows int) *boardpkg.TranscriptInfo {
		return &boardpkg.TranscriptInfo{Turn: transcript.TurnEnded, PendingTeammates: teammates, PendingAgents: agents, PendingWorkflows: workflows}
	}
	for _, tc := range []struct {
		name   string
		status string
		ti     *boardpkg.TranscriptInfo
		jobs   bool
		want   string
	}{
		{"three teammates working", terminal.ClaudeIdle, ended(3, 0, 0), false, "claude in K-1-claude is busy: 3 teammates still running"},
		{"one teammate and two agents", terminal.ClaudeIdle, ended(1, 2, 0), false, "claude in K-1-claude is busy: 1 teammate, 2 agents still running"},
		{"an agent alone", terminal.ClaudeIdle, ended(0, 1, 0), false, "claude in K-1-claude is busy: 1 agent still running"},
		{"teammates, and a shell job", terminal.ClaudeIdle, ended(2, 0, 0), true, "claude in K-1-claude is busy: 2 teammates still running"},
		{"the team done", terminal.ClaudeIdle, ended(0, 0, 0), false, ""},
		{"no transcript", terminal.ClaudeIdle, nil, false, ""},
		{"interrupted, teammates counted", terminal.ClaudeIdle, &boardpkg.TranscriptInfo{Turn: transcript.TurnInterrupted, PendingTeammates: 2}, false, ""},
		{"busy, teammates working", terminal.ClaudeBusy, ended(2, 0, 0), false, "claude in K-1-claude is busy"},
		{"waiting, teammates working", terminal.ClaudeWaiting, ended(2, 0, 0), false, "K-1-claude is waiting for you: needs input"},
	} {
		if got := paneBusy(pane, &ledgerpkg.ClaudeProc{PID: 9, Status: tc.status}, tc.ti, tc.jobs, now, time.Time{}); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

// A close-out kills nothing while an idle claude of the ticket leads teammates still working; once
// they are silent past transcript.TeamStale (taken for dead), its terminals go with the ticket.
func TestTicketsCloseOutWaitsForTeam(t *testing.T) {
	t.Parallel()
	e, tc := jirapkg.NewCloseOutEnv(t)
	e.Ticket(t, "CO-1", "merged", "Done", "done")
	pid := e.Terminal(t, tc, "CO-1-claude", "CO-1", keys.SessionClaude, testkit.Sleeper...)
	ledgerpkg.WriteProc(t, e.Srv.Cfg.ClaudeSessionsDir, pid, ledgerpkg.ClaudeProc{PID: pid, SessionID: testkit.TestSessionID, ProcStart: testkit.ProcStartOf(t, pid),
		Kind: "interactive", Status: terminal.ClaudeIdle})
	project := filepath.Join(e.Srv.Cfg.ClaudeProjectsDir, "-ws-CO-1")
	testkit.WriteStamped(t, filepath.Join(project, testkit.TestSessionID+".jsonl"), testkit.ReadText(t, testkit.FixtureTranscript("team.jsonl")), time.Now().Add(-time.Minute))
	members := func(ago time.Duration) {
		src := testkit.FixtureTranscript(filepath.Join("team", "subagents"))
		ents, err := os.ReadDir(src)
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range ents {
			testkit.WriteStamped(t, filepath.Join(project, testkit.TestSessionID, "subagents", f.Name()), testkit.ReadText(t, filepath.Join(src, f.Name())), time.Now().Add(-ago))
		}
	}

	members(time.Minute)
	want := "claude in CO-1-claude is busy: 3 teammates, 1 agent still running"
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Closed) != 0 || !reflect.DeepEqual(got.Blocked, []AutoCleanBlock{{Key: "CO-1", Reason: want}}) {
		t.Errorf("teammates working: refresh = %+v", got)
	}
	if names := e.SessionNames(t); !slices.Equal(names, []string{"CO-1-claude"}) {
		t.Fatalf("teammates working: sessions left: %v", names)
	}

	members(transcript.TeamStale + time.Minute)
	if got := TicketEnvRefresh(e, t); !slices.Equal(got.Closed, []string{"CO-1"}) || len(got.Blocked) != 0 {
		t.Errorf("teammates silent past TeamStale: refresh = %+v", got)
	}
	if names := e.SessionNames(t); len(names) != 0 {
		t.Errorf("sessions left: %v", names)
	}
}
