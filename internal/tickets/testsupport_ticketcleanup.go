//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// cleanup posts to POST /api/tickets/cleanup and reads the lines of its answer.
func TicketEnvCleanup(e *jira.TicketEnv, t *testing.T, body map[string]any) []cleanupLine {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/cleanup", body)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/x-ndjson" {
		t.Fatalf("cleanup: %d %s", rec.Code, rec.Body)
	}
	lines := []cleanupLine{}
	for dec := json.NewDecoder(rec.Body); dec.More(); {
		var line cleanupLine
		if err := dec.Decode(&line); err != nil {
			t.Fatal(err)
		}
		lines = append(lines, line)
	}
	return lines
}
