//go:build darwin || linux

package today

import (
	"context"
	"maps"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickets"
	"github.com/svadlamudi/workbench/internal/timex"
)

var leaveNote = config.MergeNote{Leave: true}

// The journal's watcher, which sees each change of a ticket's status within JournalEvery, page open or
// not, forgets the merge note of a ticket it sees leave merged, as through the ticket CLI in a
// terminal, unless the note was written since: a ticket that leaves merged and comes back before the
// next refresh is merged anew, and that refresh takes its issue to Ready to Ship.
func TestJournalForgetsTheNoteOfATicketThatLeftMerged(t *testing.T) {
	e, twgLog := tickets.NewJiraMergeEnv(t)
	noted := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	tickets.TicketOpsOf(e.Srv).Merges.Now = func() time.Time { return noted }
	look := noted.Add(-50 * time.Second)
	j := journalNew(e.Srv)
	j.now = func() time.Time { return look }
	j.procs = func(context.Context, time.Time) ([]ledger.ClaudeProc, bool) { return nil, true }
	j.panes = func(context.Context, string) ([]board.TmuxPane, error) { return nil, nil }
	entry := func(key, status string, updated time.Time) {
		testkit.WriteFile(t, filepath.Join(e.Tickets, key+".json"), journalTicketFile(key, status, "", timex.RFC3339(updated),
			`, "jira_sync": {"status": "In Progress", "category": "indeterminate", "checked": "`+timex.RFC3339(updated)+`"}`))
	}
	for _, key := range []string{"PROJ-1007", "PROJ-1008", "PROJ-1009"} {
		entry(key, keys.StatusMerged, noted.Add(-time.Hour))
		e.InJira(t, key, "In Progress")
		tickets.TicketOpsOf(e.Srv).Merges.Leave(key)
	}
	j.scan(context.Background())

	entry("PROJ-1007", keys.StatusImplementing, noted.Add(30*time.Second))
	entry("PROJ-1009", keys.StatusImplementing, noted.Add(-30*time.Second)) // left merged before its note, which a move back to the Ready to Ship lane writes before its ticket set
	look = noted.Add(50 * time.Second)
	j.scan(context.Background())
	if notes := tickets.TicketEnvUntimedNotes(e); !maps.Equal(notes, map[string]config.MergeNote{"PROJ-1008": leaveNote, "PROJ-1009": leaveNote}) {
		t.Errorf("notes once PROJ-1007 and PROJ-1009 left Merged: %+v", notes)
	}

	entry("PROJ-1007", keys.StatusMerged, noted.Add(2*time.Minute))
	entry("PROJ-1009", keys.StatusMerged, noted)
	if got := tickets.TicketEnvRefresh(e, t); len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1007" || !slices.Equal(jira.WalkCalls(t, twgLog), jira.WalkOf("PROJ-1007", "20", "30")) {
		t.Errorf("the refresh after PROJ-1007 came back to Merged: %+v, twg calls %q", got, jira.WalkCalls(t, twgLog))
	}
}
