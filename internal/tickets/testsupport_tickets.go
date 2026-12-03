//go:build darwin || linux

package tickets

import (
	"net/http"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// waitRefresh waits for the running refresh to end and returns its result.
func ticketEnvWaitRefresh(e *jira.TicketEnv, t *testing.T) *TicketRefresh {
	t.Helper()
	e.O.Mu.Lock()
	done := TicketOpsOf(e.Srv).done
	e.O.Mu.Unlock()
	select {
	case <-done:
	case <-time.After(time.Minute):
		t.Fatal("the refresh did not end")
	}
	return TicketOpsOf(e.Srv).refreshState()
}

// refresh runs a refresh as the Refresh button does and returns how it went.
func TicketEnvRefresh(e *jira.TicketEnv, t *testing.T) *TicketRefresh {
	t.Helper()
	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	return ticketEnvWaitRefresh(e, t)
}
