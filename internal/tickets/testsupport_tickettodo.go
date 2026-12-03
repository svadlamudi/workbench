//go:build darwin || linux

package tickets

import (
	"net/http/httptest"
	"testing"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// PostTodo posts POST /api/tickets/todo.
func PostTodo(e *jira.TicketEnv, t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.Mux, "POST", "/api/tickets/todo", body)
}
