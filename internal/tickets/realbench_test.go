package tickets

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// TestRealEndpointTimes times main-status (fetch=0) and ahead on the repos of a real ticket
// workspace, $WB_REAL_WS, read only: each git it runs has optional locks off and nothing fetches.
// The first read, then the median of 15 with nothing moved.
func TestRealEndpointTimes(t *testing.T) {
	ws := os.Getenv("WB_REAL_WS")
	if ws == "" {
		t.Skip("set WB_REAL_WS to a ticket workspace")
	}
	repos := map[string]ledger.LedgerRepo{}
	entries, _ := os.ReadDir(ws)
	for _, e := range entries {
		dir := filepath.Join(ws, e.Name())
		if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
			continue
		}
		branch, err := exec.Command("git", "-C", dir, "symbolic-ref", "--quiet", "--short", "HEAD").Output()
		if err != nil {
			continue
		}
		repos[e.Name()] = ledger.LedgerRepo{Branch: strings.TrimSpace(string(branch)), Worktree: dir}
	}
	if len(repos) == 0 {
		t.Fatalf("no repos in %s", ws)
	}
	time1 := func(name string, h http.Handler, target string) {
		t.Helper()
		call := func() time.Duration {
			start := time.Now()
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest("GET", target, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("%s: %d %s", target, rec.Code, rec.Body)
			}
			return time.Since(start)
		}
		first := call()
		var ds []time.Duration
		for range 15 {
			ds = append(ds, call())
		}
		slices.Sort(ds)
		t.Logf("%-22s %d repos: first %v, median %v", name, len(repos), first.Round(time.Millisecond), ds[len(ds)/2].Round(10*time.Microsecond))
	}

	m := newMainEnv(t)
	m.repos = repos
	m.writeLedger(t)
	m.Srv.Cfg.GranularRepos = nil
	m.Srv.Cfg.SpaceLocalFiles = nil
	rec := httptest.NewRecorder()
	m.Mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/workspace/main-status?"+url.Values{"workspace": {m.space}, "fetch": {"0"}}.Encode(), nil))
	t.Logf("main-status answer: %.600s", rec.Body)
	time1("main-status fetch=0", m.Mux, "/api/workspace/main-status?"+url.Values{"workspace": {m.space}, "fetch": {"0"}}.Encode())

	e, _ := newPushEnv(t)
	data, err := json.Marshal(map[string]any{"key": "PROJ-12", "title": "Ship it", "status": "in-review", "started": "2026-12-01", "updated": "2026-12-10T09:00:00Z",
		"completed": nil, "repos": repos, "sessions": map[string]any{}, "deploy": map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "PROJ-12.json"), string(data)+"\n")
	time1("ahead", e.Mux, "/api/workspace/ahead?key=PROJ-12")
	time1("ahead stale=1", e.Mux, "/api/workspace/ahead?key=PROJ-12&stale=1")
}
