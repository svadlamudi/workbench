package github

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// BenchmarkPRsPastTTL is the PRs pane opening on a PR last fetched over PRTTL ago (GET /api/prs, as
// prs.js asks it, stale=1), against a GitHub that answers in 200ms: each read finds the clock moved
// past PRTTL.
func BenchmarkPRsPastTTL(b *testing.B) {
	s := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-names-" + textx.RandomHex(6), TicketsDir: b.TempDir()})
	mux := http.NewServeMux()
	s.Routes(mux, http.NotFoundHandler())
	if tickettool.TicketToolOf(s) == nil {
		RegisterLowTickets(s, mux)
	}
	p := PROpsOf(s)
	fixture, err := os.ReadFile(filepath.Join("testdata", "prs", "open.json"))
	if err != nil {
		b.Fatal(err)
	}
	p.Run = func(context.Context, []string) ([]byte, []byte, error) {
		time.Sleep(200 * time.Millisecond)
		return fixture, nil, nil
	}
	var mu sync.Mutex
	clock := time.Now()
	p.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	get := func() {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", testkit.PRQueryOf(testkit.PROpen)+"&stale=1", nil))
		if rec.Code != http.StatusOK {
			b.Fatalf("%d %s", rec.Code, rec.Body)
		}
	}
	get()
	b.ResetTimer()
	for b.Loop() {
		mu.Lock()
		clock = clock.Add(PRTTL)
		mu.Unlock()
		get()
	}
	b.StopTimer()
	s.StopFeatures(time.Now().Add(10 * time.Second))
}
