package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
)

// TestRealChangesTimes times GET /api/changes of a real ticket workspace, $WB_REAL_WS, read only:
// git runs with optional locks off. The first read, then the median of 15 with nothing moved.
func TestRealChangesTimes(t *testing.T) {
	ws := os.Getenv("WB_REAL_WS")
	if ws == "" {
		t.Skip("set WB_REAL_WS to a ticket workspace")
	}
	s, mux, _ := NewTestServer(t)
	s.Projects["real"] = NewProject(&configpkg.ProjectConfig{ID: "real", Name: "real", Path: ws}, s)
	s.Projects["real"].Index()
	call := func() time.Duration {
		start := time.Now()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/changes?project=real", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%d %s", rec.Code, rec.Body)
		}
		return time.Since(start)
	}
	first := call()
	var ds []time.Duration
	for range 15 {
		ds = append(ds, call())
	}
	slices.Sort(ds)
	t.Logf("changes %d repos: first %v, median %v", len(s.Projects["real"].Git), first.Round(time.Millisecond), ds[len(ds)/2].Round(10*time.Microsecond))
}
