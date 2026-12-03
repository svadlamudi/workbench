//go:build darwin || linux

package askspace

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// CleanupSpaces posts to POST /api/askspaces/cleanup and reads the lines of its answer.
func (e *AskspaceEnv) CleanupSpaces(t *testing.T, body map[string]any) []askspaceCleanupLine {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/askspaces/cleanup", body)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/x-ndjson" {
		t.Fatalf("cleanup: %d %s", rec.Code, rec.Body)
	}
	var lines []askspaceCleanupLine
	for dec := json.NewDecoder(rec.Body); dec.More(); {
		var line askspaceCleanupLine
		if err := dec.Decode(&line); err != nil {
			t.Fatal(err)
		}
		lines = append(lines, line)
	}
	return lines
}
