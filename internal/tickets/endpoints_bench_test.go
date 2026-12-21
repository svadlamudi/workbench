package tickets

import (
	"flag"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

var benchEndpoints = flag.Bool("endpoints", false, "run TestEndpointBenchmarks")

// TestEndpointBenchmarks times the ticket routes' polled and switch-time reads as benchmarks, whose
// envs need a *testing.T: go test -run TestEndpointBenchmarks ./internal/tickets -args -endpoints.
// Each read is the one a client makes with nothing new since its last: the dashboard's poll naming
// the last answer's ETag, main-status without a fetch, ahead as the PRs pane asks it (stale=1) and
// as a read that waits (no stale).
func TestEndpointBenchmarks(t *testing.T) {
	if !*benchEndpoints {
		t.Skip("run with -args -endpoints")
	}
	bench := func(name string, h http.Handler, target string, header http.Header) {
		t.Helper()
		serve := func() *httptest.ResponseRecorder {
			req := httptest.NewRequest("GET", target, nil)
			for k, v := range header {
				req.Header[k] = v
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK && rec.Code != http.StatusNotModified {
				t.Fatalf("%s: %d %s", target, rec.Code, rec.Body)
			}
			return rec
		}
		serve()
		r := testing.Benchmark(func(b *testing.B) {
			sent := 0
			for b.Loop() {
				sent += serve().Body.Len()
			}
			b.ReportMetric(float64(sent)/float64(b.N), "body-B/op")
		})
		t.Logf("%-24s %s", name, r)
	}

	d := DemoEnv(t)
	dash := http.HandlerFunc(d.d.handle)
	first := httptest.NewRecorder()
	dash.ServeHTTP(first, httptest.NewRequest("GET", "/api/dashboard", nil))
	bench("dashboard poll", dash, "/api/dashboard", http.Header{"If-None-Match": {first.Header().Get("ETag")}})

	m := newMainEnv(t)
	for _, name := range []string{"web", "api", "docs"} {
		wt := m.repo(t, name, name)
		mainCommits(t, wt, "work.txt", name+" work", 2)
		m.moveMain(t, name, "main.txt", 1)
	}
	m.writeLedger(t)
	bench("main-status fetch=0", m.Mux, "/api/workspace/main-status?"+url.Values{"workspace": {m.space}, "fetch": {"0"}}.Encode(), nil)

	e, _ := newPushEnv(t)
	bench("ahead", e.Mux, "/api/workspace/ahead?key=PROJ-12", nil)
	bench("ahead stale=1", e.Mux, "/api/workspace/ahead?key=PROJ-12&stale=1", nil)
}
