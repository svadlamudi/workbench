package github

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// GET /api/prs?stale=1 answers a row kept past PRTTL at once, marked stale, while one query fetches
// it again; a request without stale waits for that query. Nothing kept, a failure kept, or a row past
// prStale: stale=1 waits for a query as a plain request does.
func TestPRsStaleAnswersAtOnceAndRefreshesBehind(t *testing.T) {
	clock := time.Date(2026, 10, 16, 12, 0, 0, 0, time.UTC)
	var calls atomic.Int32
	var mu sync.Mutex
	failing, hold := false, false
	started, release := make(chan struct{}, 1), make(chan struct{})
	mux, p := prServer(t, "127.0.0.1:7878", false, func(context.Context, string) ([]byte, []byte, error) {
		calls.Add(1)
		mu.Lock()
		fail, wait := failing, hold
		mu.Unlock()
		if wait {
			started <- struct{}{}
			<-release
		}
		if fail {
			return nil, []byte("error connecting to api.github.com"), errors.New("exit status 1")
		}
		return testkit.PRFixture(t, "open.json"), nil, nil
	})
	p.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	advance := func(d time.Duration) { mu.Lock(); clock = clock.Add(d); mu.Unlock() }
	ctx := context.Background()

	if pr, stale := p.Statuses.GetStale(ctx, testkit.PROpen); stale || pr.Title == "" || calls.Load() != 1 {
		t.Fatalf("nothing kept: stale %v, %+v, %d calls", stale, pr, calls.Load())
	}
	advance(PRTTL)
	mu.Lock()
	hold = true
	mu.Unlock()
	rec := testkit.Call(t, mux, "GET", testkit.PRQueryOf(testkit.PROpen)+"&stale=1", nil)
	var rows []PRStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil || rec.Code != http.StatusOK || len(rows) != 1 || !rows[0].Stale || rows[0].Title == "" {
		t.Fatalf("past PRTTL, stale=1: %d %s", rec.Code, rec.Body)
	}
	<-started
	settled := make(chan PRStatus)
	go func() { settled <- p.Get(ctx, testkit.PROpen, false) }()
	select {
	case pr := <-settled:
		t.Fatalf("a request without stale did not wait for the query out: %+v", pr)
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	if pr := <-settled; pr.Stale || pr.FetchedAt != timex.RFC3339(p.Now()) || calls.Load() != 2 {
		t.Errorf("after the refresh: %+v, %d calls; want the new row from the one query", pr, calls.Load())
	}
	mu.Lock()
	hold, failing = false, true
	mu.Unlock()
	p.Get(ctx, testkit.PROpen, true)
	advance(prErrTTL)
	if pr, stale := p.Statuses.GetStale(ctx, testkit.PROpen); stale || calls.Load() != 4 || pr.Error == "" {
		t.Errorf("a failure kept: stale %v, %d calls, %+v; want a query waited for", stale, calls.Load(), pr)
	}
	mu.Lock()
	failing = false
	mu.Unlock()
	p.Get(ctx, testkit.PROpen, true)
	advance(prStale)
	if _, stale := p.Statuses.GetStale(ctx, testkit.PROpen); stale || calls.Load() != 6 {
		t.Errorf("past %s: stale %v, %d calls; want a query waited for", prStale, stale, calls.Load())
	}
	if rec := testkit.Call(t, mux, "GET", testkit.PRQueryOf(testkit.PROpen)+"&stale=maybe", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("stale=maybe: %d", rec.Code)
	}
}
