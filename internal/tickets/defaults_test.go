//go:build darwin || linux

package tickets

import (
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// Without ticket_cli every route that runs the ticket tool answers 503 naming it, and a refresh runs
// none of the tool's commands.
func TestDefaultsNoTicketTool(t *testing.T) {
	t.Parallel()
	e := jira.NewTicketEnv(t)
	terminal.SetConfig(t, e.Srv, func(c *config.Config) { c.TicketCLI = "" })
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Changed) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	for path, body := range map[string]map[string]any{"/api/tickets/status": {"key": "T-1", "status": "parked"}, "/api/tickets/clean": {"key": "T-1"},
		"/api/sessions/local": {"title": "Fix the login"}} {
		if rec := testkit.Call(t, e.Mux, "POST", path, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set ticket_cli") {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	if calls := testkit.Invocations(t, e.CLILog); len(calls) != 0 {
		t.Errorf("the ticket tool ran: %q", testkit.Joined(calls))
	}
}

// Without a merged status Jira follows no ticket to the merged lane, though Jira is on: a move there
// runs only the ticket tool's set, the refresh walks no issue, and moving Jira to the merged status
// answers 503 naming the setting.
func TestDefaultsNoMergedStatus(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewJiraEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-11.json"), `{"key": "DEMO-11", "status": "in-review"}`)
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": "DEMO-11", "status": keys.StatusMerged})
	if got := testkit.Decode[mergeAnswer](t, rec); rec.Code != http.StatusOK || !got.OK || got.Jira != nil {
		t.Errorf("a move to merged: %d %s", rec.Code, rec.Body)
	}
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "DEMO-11"})
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set jira_workflow.merged_status") {
		t.Errorf("moving Jira to the merged status: %d %s", rec.Code, rec.Body)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Contains(calls, "set DEMO-11 status merged") {
		t.Errorf("ticket calls %q", calls)
	}
	if calls := jira.WalkCalls(t, twgLog); len(calls) != 0 {
		t.Errorf("twg walked: %q", calls)
	}
}
