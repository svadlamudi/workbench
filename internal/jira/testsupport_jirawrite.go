//go:build darwin || linux

package jira

import (
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// NewExampleJiraWriteEnv is newJiraWriteEnv with the example profile's Jira settings (exampleJira).
func NewExampleJiraWriteEnv(t *testing.T) (*TicketEnv, string) {
	t.Helper()
	e, _ := NewExampleJiraEnv(t)
	return e, JiraWriteEnv(t, e)
}

// JiraWriteEnv has e's twg be StandInTwgWrites, logging to twg-writes.log, which it answers.
func JiraWriteEnv(t *testing.T, e *TicketEnv) string {
	t.Helper()
	log := filepath.Join(e.Root, "twg-writes.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), testkit.StandInTwgWrites, "@LOG@", log, "@TMP@", e.Root)
	return log
}

// ApplyCard posts a write's route for a card.
func (e *TicketEnv) ApplyCard(t *testing.T, route string, card testkit.WriteCard, body any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.Mux, "POST", route+"?"+url.Values{"conv": {card.Conv}, "ref": {card.Ref}}.Encode(), body)
}

// TodoCall is the twg call fetching the To Do lane.
func (e *TicketEnv) TodoCall() []string {
	return []string{"jira", "workitem", "query", "--jql", e.Srv.Cfg.EffectiveJiraTodoJQL(), "--fields", WithField(TodoFields, e.Srv.Cfg.EffectiveJiraFields().EpicLink), "-n", todoLimit, "-o", "json"}
}
