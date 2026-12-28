package tickets

import (
	"net/http"
	"testing"

	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// Resuming a ticket's conversation (Home's and the header's Resume) settles the restart's row of it:
// how "route", as the session it runs in now.
func TestTicketsResumeSettlesRestart(t *testing.T) {
	t.Parallel()
	s := newSubmitEnv(t).profiled(t)
	r := terminal.RestartWith(t, s.Srv, terminal.RestartRecord{Boot: 1, Sessions: []terminal.RestartSession{
		{ID: submitOld, Name: "DEMO-7-claude", Ticket: "DEMO-7", Role: terminal.TicketRole},
		{ID: submitPane, Name: "DEMO-9-1", Ticket: "DEMO-9", Role: terminal.TicketRole}}})
	rec := testkit.Call(t, s.Mux, "POST", "/api/tickets/resume", map[string]any{"key": "DEMO-7"})
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusOK || got["name"] != "DEMO-7-1" {
		t.Fatalf("resume: %d %v", rec.Code, got)
	}
	rows := r.Record().Sessions
	if rows[0].How != "route" || rows[0].ResumedAs != "DEMO-7-1" || rows[0].Resumed == "" || rows[1].Resumed != "" {
		t.Errorf("rows %+v", rows)
	}
}
