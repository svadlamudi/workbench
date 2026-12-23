//go:build darwin || linux

package github

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// A PR's row forgotten while a query of it runs is not kept from that query, begun before the change,
// though the requests waiting for it get its answer; a request after the change starts a query of its
// own.
// The change waits for the first query to run, not only to be started: a first fetch scheduled late
// would otherwise take the second query's number and wait on the gate for good.
func TestPRCacheForget(t *testing.T) {
	release := make(chan struct{})
	var queries atomic.Int32
	p := &PROps{Now: time.Now, ttl: time.Minute, errTTL: time.Second}
	c := NewPRCache(p, func(url string) PRStatus {
		n := queries.Add(1)
		if n == 1 {
			<-release
		}
		return PRStatus{URL: url, Title: fmt.Sprintf("query %d", n)}
	}, func(PRStatus) bool { return false }, func(url string, err error) PRStatus { return PRStatus{URL: url, Error: err.Error()} })
	const url = "https://github.com/example/web/pull/1"
	first := make(chan PRStatus)
	go func() { first <- c.Get(context.Background(), url, false) }()
	if !testkit.Eventually(5*time.Second, func() bool { return queries.Load() == 1 }) {
		t.Fatal("no query started")
	}
	c.forget(url)
	if got := c.Get(context.Background(), url, false); got.Title != "query 2" {
		t.Errorf("a request after the change got %q", got.Title)
	}
	close(release)
	if got := <-first; got.Title != "query 1" {
		t.Errorf("the request waiting got %q", got.Title)
	}
	c.Mu.Lock()
	k := c.Kept[url]
	c.Mu.Unlock()
	if k.V.Title != "query 2" {
		t.Errorf("kept %q, not the query begun after the change", k.V.Title)
	}
	if !reflect.DeepEqual(queries.Load(), int32(2)) {
		t.Errorf("%d queries", queries.Load())
	}
}

// GET /api/github/target tells a card before Apply whether Workbench knows the repo it writes to and,
// for one it knows, the pull request as GET /api/prs reads it, whose own it is among it; a repo it does
// not know it reads nothing of. Anything but a repo and a pull request's number is refused.
func TestGitHubTarget(t *testing.T) {
	e, _ := NewGitHubWriteEnv(t)
	own := PRRowOf(testkit.KnownHistoryPR)
	own.Title, own.Author, own.ViewerDidAuthor, own.Draft, own.State = "Widget report export link", "me", true, true, "OPEN"
	TicketEnvKeepRow(e, own)
	rec := testkit.Call(t, e.Mux, "GET", "/api/github/target?repo=acme/web&number=255", nil)
	got := testkit.Decode[GHTargetView](t, rec)
	if rec.Code != http.StatusOK || got.Repo != "acme/web" || !got.Known || got.PR == nil || !got.PR.ViewerDidAuthor || got.PR.Title != own.Title || !got.PR.Draft {
		t.Errorf("a known repo's pull request: %d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(rec.Body.String(), `"viewerDidAuthor":true`) {
		t.Errorf("the row does not say whose: %s", rec.Body)
	}
	rec = testkit.Call(t, e.Mux, "GET", "/api/github/target?repo=example/api", nil)
	if got := testkit.Decode[GHTargetView](t, rec); rec.Code != http.StatusOK || !got.Known || got.PR != nil {
		t.Errorf("a known repo alone: %d %s", rec.Code, rec.Body)
	}
	rec = testkit.Call(t, e.Mux, "GET", "/api/github/target?repo=acme/website&number=12", nil)
	if got := testkit.Decode[GHTargetView](t, rec); rec.Code != http.StatusOK || got.Known || got.PR != nil {
		t.Errorf("a repo Workbench does not know: %d %s", rec.Code, rec.Body)
	}
	for _, q := range []string{"", "repo=acme", "repo=acme/web&number=0", "repo=acme/web&number=x", "repo=acme/web&number=-2"} {
		if rec := testkit.Call(t, e.Mux, "GET", "/api/github/target?"+q, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%q: %d %s", q, rec.Code, rec.Body)
		}
	}
}
