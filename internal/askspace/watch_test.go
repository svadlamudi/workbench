package askspace

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// ghPR is a PR as the fake gh answers it.
type ghPR struct{ head, state string }

// watchEnv is an ask space env with the review space review-abc-12 and a watcher whose gh answers
// from prs and whose clean ups are recorded.
func watchEnv(t *testing.T, prs map[string]ghPR) (*AskspaceEnv, string, *[]bool) {
	t.Helper()
	e := NewAskspaceEnv(t)
	root := filepath.Join(e.Spaces, "review-abc-12")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(root, spacespkg.AskspaceMarker), testkit.RvSpaceMarker)
	forced := &[]bool{}
	sw := e.As.watcher()
	sw.view = func(_ context.Context, tg spacespkg.AskspaceTarget) (askspaceGHPR, error) {
		p := prs[tg.URL]
		return askspaceGHPR{Number: tg.Number, State: p.state, HeadRefOid: p.head}, nil
	}
	sw.clean = func(_ context.Context, _ string, force, _ bool) askspaceCleanupLine {
		*forced = append(*forced, force)
		return askspaceCleanupLine{OK: true}
	}
	return e, root, forced
}

func open3(h175 string) map[string]ghPR {
	return map[string]ghPR{
		testkit.RvSvc175: {h175, "OPEN"},
		testkit.RvSvc178: {"aaaa1780000", "OPEN"},
		testkit.RvWeb9:   {"aaaa0090000", "OPEN"},
	}
}

func TestWatchMarksAPush(t *testing.T) {
	e, root, forced := watchEnv(t, open3("bbbb1750000"))
	e.As.watchOnce(context.Background())
	st := e.As.watchStates()[root]
	if st.Pushed[testkit.RvSvc175] != "bbbb1750000" || len(st.Pushed) != 1 || st.Cleaned || len(*forced) != 0 {
		t.Fatalf("after a push: %+v, clean ups %v", st, *forced)
	}
}

func allDone() map[string]ghPR {
	return map[string]ghPR{
		testkit.RvSvc175: {"aaaa1750000", "MERGED"},
		testkit.RvSvc178: {"aaaa1780000", "CLOSED"},
		testkit.RvWeb9:   {"aaaa0090000", "MERGED"},
	}
}

func TestWatchAllMergedLeavesTheCleanUpToYouByDefault(t *testing.T) {
	e, root, forced := watchEnv(t, allDone())
	e.As.watchOnce(context.Background())
	st := e.As.watchStates()[root]
	if len(*forced) != 0 || st.Cleaned || !strings.Contains(st.Note, "clean up when ready") {
		t.Fatalf("clean ups %v, state %+v: want none and a note", *forced, st)
	}
}

func TestWatchAllMergedCleansOnceUnforced(t *testing.T) {
	e, root, forced := watchEnv(t, allDone())
	e.As.S.Cfg.ReviewAutoCleanup = true
	e.As.watchOnce(context.Background())
	e.As.watchOnce(context.Background())
	if len(*forced) != 1 || (*forced)[0] {
		t.Fatalf("clean ups %v, want one unforced", *forced)
	}
	if !e.As.watchStates()[root].Cleaned {
		t.Error("the space is not marked cleaned")
	}
}

func TestWatchPausedIsSkippedAndKept(t *testing.T) {
	e, root, _ := watchEnv(t, open3("bbbb1750000"))
	e.Mux.HandleFunc("POST /api/askspaces/watch", e.As.Handle(e.As.handleWatch))
	rec := testkit.Call(t, e.Mux, "POST", "/api/askspaces/watch", map[string]any{"path": root, "paused": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("pause: %d %s", rec.Code, rec.Body)
	}
	e.As.watchOnce(context.Background())
	if st := e.As.watchStates()[root]; !st.Paused || len(st.Pushed) != 0 {
		t.Fatalf("a paused space was watched: %+v", st)
	}
	again := NewAskspaces(e.Srv)
	if !again.watchStates()[root].Paused {
		t.Error("the pause was not kept on disk")
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/askspaces/watch", map[string]any{"path": e.Spaces, "paused": true})
	if rec.Code != http.StatusBadRequest {
		t.Errorf("watching no review space: %d", rec.Code)
	}
}

func TestRecheckMessageNamesTheChecksCommand(t *testing.T) {
	m := spacespkg.AskspaceMark{Key: "PROJ-12"}
	if _, err := recheckMessage("/ws/review-proj-12", m); err == nil {
		t.Error("a space without PRs got a message")
	}
	m.PRs = []config.AskspaceReviewPR{{URL: testkit.RvWeb9}}
	msg, err := recheckMessage("/ws/review-proj-12", m)
	if err != nil || !strings.Contains(msg, "workbench review /ws/review-proj-12 --rereview") || strings.Contains(msg, "GET /api/") ||
		!strings.Contains(msg, "workbench review /ws/review-proj-12 --checks") || !strings.Contains(msg, "Post nothing to GitHub") {
		t.Errorf("recheck message %q %v", msg, err)
	}
}

// A refresh that brings a PR's worktree to the head the watcher saw clears that push; others stay.
func TestRefreshForgetsThePushItReached(t *testing.T) {
	e, root, _ := watchEnv(t, nil)
	e.As.setWatch(root, func(s *SpaceWatch) {
		s.Pushed = map[string]string{testkit.RvSvc175: "bbbb1750000", testkit.RvWeb9: "cccc0090000"}
	})
	mark := spacespkg.AskspaceMark{PRs: []config.AskspaceReviewPR{{URL: testkit.RvSvc175, Head: "bbbb1750000"}, {URL: testkit.RvWeb9, Head: "aaaa0090000"}}}
	e.As.forgetPushesReached(root, mark)
	if st := e.As.watchStates()[root]; len(st.Pushed) != 1 || st.Pushed[testkit.RvWeb9] != "cccc0090000" {
		t.Fatalf("after the refresh: %+v", st.Pushed)
	}
}

// refusing makes the watcher's clean up refuse with reason, as a terminal at work does.
func refusing(e *AskspaceEnv, reason string, calls *int) {
	e.As.S.Cfg.ReviewAutoCleanup = true
	e.As.watcher().clean = func(context.Context, string, bool, bool) askspaceCleanupLine {
		*calls++
		return askspaceCleanupLine{Reason: reason, AtWork: true}
	}
}

func TestRefusedCleanUpAsksOnceNamingWhatBlocks(t *testing.T) {
	e, root, _ := watchEnv(t, allDone())
	calls := 0
	refusing(e, "review-abc-12-1 is waiting for you: a question", &calls)
	e.As.watchOnce(context.Background())
	first := e.As.cleanupAsks()
	e.As.watchOnce(context.Background())
	again := e.As.cleanupAsks()
	if calls != 2 || len(first) != 1 || len(again) != 1 {
		t.Fatalf("%d clean ups, asks %d then %d: want two tries and one ask each time", calls, len(first), len(again))
	}
	ask := again[0]
	if ask.ID != CleanupAskPrefix+root || ask.ID != first[0].ID || ask.Since != first[0].Since || ask.Since == "" {
		t.Errorf("the ask changed between tries: %+v then %+v", first[0], ask)
	}
	if ask.Workspace != root || ask.Kind != "blocked" || !strings.Contains(ask.Title, "review-abc-12-1 is waiting for you") ||
		!strings.Contains(ask.Detail, "Force does not end a terminal at work") || len(ask.Options) != 0 {
		t.Errorf("the ask does not name what blocks it, or offers to force: %+v", ask)
	}
	if st := e.As.watchStates()[root]; st.Cleaned || !st.AtWork || st.Blocked == "" {
		t.Errorf("watch state after a refusal: %+v", st)
	}
}

func TestCleanUpThatGoesTakesItsAskBack(t *testing.T) {
	e, root, _ := watchEnv(t, allDone())
	calls := 0
	refusing(e, "review-abc-12-1 is waiting for you", &calls)
	e.As.watchOnce(context.Background())
	e.As.watcher().clean = func(context.Context, string, bool, bool) askspaceCleanupLine { return askspaceCleanupLine{OK: true} }
	e.As.watchOnce(context.Background())
	if asks := e.As.cleanupAsks(); len(asks) != 0 {
		t.Errorf("asks after the clean up went: %+v", asks)
	}
	if st := e.As.watchStates()[root]; !st.Cleaned || st.Blocked != "" || !st.BlockedAt.IsZero() {
		t.Errorf("watch state after the clean up went: %+v", st)
	}
}

func TestNoAskWhileTheCleanUpIsYours(t *testing.T) {
	e, _, _ := watchEnv(t, allDone())
	e.As.watchOnce(context.Background())
	if asks := e.As.cleanupAsks(); len(asks) != 0 {
		t.Errorf("asks with automatic clean up off: %+v", asks)
	}
}

func TestWatchListSaysWhetherTheWatcherCleansUpAlone(t *testing.T) {
	e, _, _ := watchEnv(t, allDone())
	e.Mux.HandleFunc("GET /api/askspaces/watch", e.As.Handle(e.As.handleWatchList))
	alone := func() bool {
		rec := testkit.Call(t, e.Mux, "GET", "/api/askspaces/watch", nil)
		var out struct {
			AutoCleanup bool `json:"autoCleanup"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("answer %s: %v", rec.Body, err)
		}
		return out.AutoCleanup
	}
	e.As.S.Cfg.ReviewAutoCleanup = true
	if alone() {
		t.Error("auto clean up with the watcher off: nobody runs it")
	}
	e.As.S.Cfg.WatchPRFeedback = "5m"
	if !alone() {
		t.Error("the watcher on with auto clean up: it cleans up alone")
	}
	e.As.S.Cfg.ReviewAutoCleanup = false
	if alone() {
		t.Error("the clean up is yours by default")
	}
}

// M-29: a space whose PRs all merged is never cleaned up on its own while it holds drafts not
// published: the watcher raises the clean up ask naming them, and cleans up once none are left.
func TestWatchKeepsASpaceWithDraftsNotPublished(t *testing.T) {
	e, root, forced := watchEnv(t, allDone())
	e.As.S.Cfg.ReviewAutoCleanup = true
	drafts := 2
	e.As.watcher().unpublished = func(string) int { return drafts }
	e.As.watchOnce(context.Background())
	st, asks := e.As.watchStates()[root], e.As.cleanupAsks()
	if len(*forced) != 0 || st.Cleaned || st.Drafts != 2 || st.Forceable || st.AtWork {
		t.Fatalf("clean ups %v, state %+v: want none, the drafts kept", *forced, st)
	}
	if len(asks) != 1 || !strings.Contains(asks[0].Title, "2 drafts not published") || !strings.Contains(asks[0].Detail, "Publish or drop them") {
		t.Fatalf("the ask does not name the drafts: %+v", asks)
	}
	drafts = 0
	e.As.watchOnce(context.Background())
	if st := e.As.watchStates()[root]; len(*forced) != 1 || !st.Cleaned || st.Drafts != 0 || len(e.As.cleanupAsks()) != 0 {
		t.Errorf("once published: clean ups %v, state %+v, asks %+v", *forced, st, e.As.cleanupAsks())
	}
}
