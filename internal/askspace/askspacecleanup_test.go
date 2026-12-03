//go:build darwin || linux

package askspace

import (
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// The route takes JSON naming 1 to maxAskspaceCleanups spaces, and refuses a field it does not know,
// which would make a preview misspelt a run.
func TestAskspaceCleanupRequest(t *testing.T) {
	e := NewAskspaceEnv(t)
	for name, body := range map[string]map[string]any{
		"no paths":      {"dryRun": true},
		"a misspelling": {"paths": []string{"/x"}, "dry_run": true},
		"too many": {"paths": func() []string {
			var ps []string
			for i := range maxAskspaceCleanups + 1 {
				ps = append(ps, "/x/"+string(rune('a'+i%26))+strings.Repeat("y", i))
			}
			return ps
		}()},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/askspaces/cleanup", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
}

// manyPaths are n distinct paths.
func manyPaths(n int) []string {
	var ps []string
	for i := range n {
		ps = append(ps, "/x/"+strconv.Itoa(i))
	}
	return ps
}
