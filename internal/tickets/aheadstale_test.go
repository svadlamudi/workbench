package tickets

import (
	"net/http"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// GET /api/workspace/ahead?stale=1 answers the ticket's last answer at once, marked stale, while a
// read refreshes it; without stale, or with fresh, it reads; a push forgets the last answer.
func TestAheadStaleAnswersAtOnceAndRefreshes(t *testing.T) {
	t.Parallel()
	e, clone := newPushEnv(t)
	o := TicketOpsOf(e.Srv)
	type answer struct {
		Stale bool `json:"stale"`
		Repos []struct {
			Ahead int `json:"ahead"`
		} `json:"repos"`
	}
	ask := func(query string) answer {
		t.Helper()
		rec := testkit.Call(t, e.Mux, "GET", "/api/workspace/ahead?key=PROJ-12"+query, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", query, rec.Code, rec.Body)
		}
		a := testkit.Decode[answer](t, rec)
		o.aheads.Wait()
		return a
	}
	commit := func(name string) {
		testkit.WriteFile(t, filepath.Join(clone, name), name+"\n")
		gitRun(t, clone, "add", name)
		gitRun(t, clone, "commit", "-qm", name)
	}
	steps := []struct {
		name   string
		before func()
		query  string
		stale  bool
		ahead  int
	}{
		{"nothing kept: stale reads", nil, "&stale=1", false, 1},
		{"a commit: stale answers the last", func() { commit("c.txt") }, "&stale=1", true, 1},
		{"the refresh behind it is kept", nil, "&stale=1", true, 2},
		{"without stale: read", func() { commit("d.txt") }, "", false, 3},
		{"fresh: read", func() { commit("e.txt") }, "&fresh=1&stale=1", false, 4},
		{"a push forgets it", func() {
			if code, r, raw := push(t, e, map[string]any{"key": "PROJ-12", "repos": []string{"api"}}); code != http.StatusAccepted || r.State != activity.StateDone {
				t.Fatalf("push: %d %s", code, raw)
			}
		}, "&stale=1", false, 0},
	}
	for _, s := range steps {
		if s.before != nil {
			s.before()
		}
		if got := ask(s.query); got.Stale != s.stale || len(got.Repos) != 1 || got.Repos[0].Ahead != s.ahead {
			t.Errorf("%s: %+v; want stale %v, %d ahead", s.name, got, s.stale, s.ahead)
		}
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/workspace/ahead?key=PROJ-12&stale=maybe", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("stale=maybe: %d", rec.Code)
	}
}
