package tickettool

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/transcript"
)

// A fresh conversation for a review round would stop what an idle claude still runs: a background
// shell, or what its last turn left working, its teammates (in its process) as much as its
// background agents and workflows. Teammates silent past transcript.TeamStale are taken for dead.
func TestRoundStops(t *testing.T) {
	t.Parallel()
	const id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	for _, tc := range []struct {
		name       string
		status     string
		transcript string        // the fixture of conversation id's transcript; "" for none
		members    time.Duration // since the team fixture's members last wrote; 0 for no team
		agentDone  bool          // its background agent silent past TeamStale: teammates alone work
		stops      bool
	}{
		{"a background shell", terminal.ClaudeShell, "", 0, false, true},
		{"no transcript", terminal.ClaudeIdle, "", 0, false, false},
		{"a turn that ended for good", terminal.ClaudeIdle, "closed.jsonl", 0, false, false},
		{"a background agent left running", terminal.ClaudeIdle, "agents.jsonl", 0, false, true},
		{"teammates and an agent working", terminal.ClaudeIdle, "team.jsonl", time.Minute, false, true},
		{"teammates alone working", terminal.ClaudeIdle, "team.jsonl", time.Minute, true, true},
		{"teammates silent past TeamStale", terminal.ClaudeIdle, "team.jsonl", transcript.TeamStale + time.Minute, false, false},
	} {
		projects := t.TempDir()
		if tc.transcript != "" {
			path := filepath.Join(projects, "-ws-K-1", id+".jsonl")
			testkit.WriteStamped(t, path, testkit.ReadText(t, testkit.FixtureTranscript(tc.transcript)), time.Now().Add(-time.Minute))
			if tc.members > 0 {
				src := testkit.FixtureTranscript(filepath.Join("team", "subagents"))
				ents, err := os.ReadDir(src)
				if err != nil {
					t.Fatal(err)
				}
				for _, f := range ents {
					ago := tc.members
					if tc.agentDone && f.Name() == "agent-a5555555555555555.jsonl" {
						ago = transcript.TeamStale + time.Minute
					}
					testkit.WriteStamped(t, filepath.Join(projects, "-ws-K-1", id, "subagents", f.Name()), testkit.ReadText(t, filepath.Join(src, f.Name())), time.Now().Add(-ago))
				}
			}
		}
		o := &TicketTool{S: server.ServerWith(&configpkg.Config{ClaudeProjectsDir: projects})}
		if got := o.roundStops(&ledgerpkg.ClaudeProc{PID: 9, SessionID: id, Status: tc.status}); got != tc.stops {
			t.Errorf("%s: stops %v, want %v", tc.name, got, tc.stops)
		}
	}
}
