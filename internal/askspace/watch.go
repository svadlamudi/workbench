package askspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/review"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
)

// The review space watcher (FR06): every watch interval it reads each review space's PRs; a PR whose
// head moved past the one the space holds marks the space as needing a re-review, and a space all of
// whose PRs are merged or closed is cleaned up as POST /api/askspaces/cleanup does, never forced (a
// space with work left stays, its reason kept), and never while it holds drafts not published: those
// raise the clean up ask instead (M-29). POST /api/askspaces/watch {path, paused} pauses or
// resumes a space's watch; GET /api/askspaces/watch lists what the watcher knows. The state is kept in
// <spaces_dir>/.workbench-watch.json, outside every space, so a clean up never trips on it.

const watchFile = ".workbench-watch.json"

// SpaceWatch is what the watcher knows of a review space.
type SpaceWatch struct {
	Paused  bool              `json:"paused"`
	Pushed  map[string]string `json:"pushed,omitempty"` // PR -> its head on GitHub, past the space's
	States  map[string]string `json:"states,omitempty"` // PR -> OPEN, MERGED or CLOSED as read last
	Checked time.Time         `json:"checked,omitzero"`
	Cleaned bool              `json:"cleaned,omitempty"`
	Note    string            `json:"note,omitempty"` // why the clean up did not go
	// Blocked is what refused the watcher's own clean up (the cleanup's reason), "" when none was
	// refused; BlockedAt when it was first refused; AtWork that a terminal at work refused it, which
	// Force does not change; Forceable that Force would.
	Blocked   string    `json:"blocked,omitempty"`
	BlockedAt time.Time `json:"blockedAt,omitzero"`
	AtWork    bool      `json:"atWork,omitempty"`
	Forceable bool      `json:"forceable,omitempty"`
	// Drafts are the drafts not published that kept the watcher from cleaning up (M-29)
	Drafts int `json:"drafts,omitempty"`
}

// spaceWatcher keeps the watch states and how the watcher reads a PR and cleans a space.
type spaceWatcher struct {
	mu     sync.Mutex
	spaces map[string]SpaceWatch // by the space's root
	read   bool

	view        func(context.Context, spacespkg.AskspaceTarget) (askspaceGHPR, error)
	clean       func(ctx context.Context, path string, force, dryRun bool) askspaceCleanupLine
	unpublished func(root string) int // the space's drafts not published (Reviews.Unpublished)
}

// watcher is a's watcher, made on first use.
func (a *Askspaces) watcher() *spaceWatcher {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.watch == nil {
		a.watch = &spaceWatcher{spaces: map[string]SpaceWatch{}, view: a.viewPR, clean: a.cleanupSpace, unpublished: a.unpublishedDrafts}
	}
	return a.watch
}

func (a *Askspaces) watchPath() string {
	return filepath.Join(a.S.Cfg.EffectiveSpacesDir(), watchFile)
}

// states is every watch state, read from its file once.
func (a *Askspaces) watchStates() map[string]SpaceWatch {
	sw := a.watcher()
	sw.mu.Lock()
	defer sw.mu.Unlock()
	if !sw.read {
		sw.read = true
		if data, err := os.ReadFile(a.watchPath()); err == nil {
			_ = json.Unmarshal(data, &sw.spaces)
		}
		if sw.spaces == nil {
			sw.spaces = map[string]SpaceWatch{}
		}
	}
	return maps.Clone(sw.spaces)
}

// setWatch changes a space's watch state and keeps every state in its file.
func (a *Askspaces) setWatch(root string, change func(*SpaceWatch)) SpaceWatch {
	a.watchStates()
	sw := a.watcher()
	sw.mu.Lock()
	defer sw.mu.Unlock()
	st := sw.spaces[root]
	change(&st)
	sw.spaces[root] = st
	data, err := json.MarshalIndent(sw.spaces, "", "  ")
	if err == nil {
		err = os.WriteFile(a.watchPath(), data, 0o600)
	}
	if err != nil {
		slog.Warn("cannot keep the review watch", "error", err)
	}
	return st
}

// forgetPushesReached drops the watcher's pushes that the space's worktrees now hold, so a refreshed
// space is no longer marked as pushed since your review until the next push.
func (a *Askspaces) forgetPushesReached(root string, mark spacespkg.AskspaceMark) {
	reached := func(s SpaceWatch) []string {
		var urls []string
		for _, pr := range mark.PRs {
			if head, ok := s.Pushed[pr.URL]; ok && pr.Head != "" && strings.EqualFold(head, pr.Head) {
				urls = append(urls, pr.URL)
			}
		}
		return urls
	}
	if len(reached(a.watchStates()[root])) == 0 {
		return
	}
	a.setWatch(root, func(s *SpaceWatch) {
		for _, url := range reached(*s) {
			delete(s.Pushed, url)
		}
	})
}

type watchRequest struct {
	Path   string `json:"path"`
	Paused bool   `json:"paused"`
}

// handleWatch is POST /api/askspaces/watch.
func (a *Askspaces) handleWatch(w http.ResponseWriter, r *http.Request) {
	var in watchRequest
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	root := filepath.Clean(in.Path)
	if m, ok := spacespkg.AskspaceRoot(a.S.Cfg.EffectiveSpacesDir(), root); !filepath.IsAbs(in.Path) || !ok || m.Kind != spacespkg.AskspaceKindReview {
		askspaceFail(w, http.StatusBadRequest, fmt.Errorf("%s is no review space", in.Path))
		return
	}
	st := a.setWatch(root, func(s *SpaceWatch) { s.Paused = in.Paused })
	httpx.WriteJSON(w, map[string]any{"path": root, "watch": st})
}

// handleWatchList is GET /api/askspaces/watch: the spaces' states, and whether the watcher cleans a
// merged space up on its own, so a page never promises a clean up nobody will run.
func (a *Askspaces) handleWatchList(w http.ResponseWriter, _ *http.Request) {
	httpx.WriteJSON(w, map[string]any{"spaces": a.watchStates(), "autoCleanup": a.cleansUpAlone()})
}

// cleansUpAlone says the watcher runs and may clean up a space whose PRs are all merged or closed.
func (a *Askspaces) cleansUpAlone() bool {
	return a.S.Cfg.EffectiveWatchPRFeedback() > 0 && a.S.Cfg.ReviewAutoCleanup
}

// reviewSpaceRoots are the review spaces in the spaces folder.
func (a *Askspaces) reviewSpaceRoots() map[string]spacespkg.AskspaceMark {
	dir := a.S.Cfg.EffectiveSpacesDir()
	out := map[string]spacespkg.AskspaceMark{}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), askspaceRevPrefix) {
			continue
		}
		root := filepath.Join(dir, e.Name())
		if m, ok := spacespkg.AskspaceRoot(dir, root); ok && m.Kind == spacespkg.AskspaceKindReview {
			out[root] = m
		}
	}
	return out
}

// unpublishedDrafts are the drafts of the space at root not published; 0 without reviews.
func (a *Askspaces) unpublishedDrafts(root string) int {
	if v, ok := review.ReviewsBySrv.Load(a.S); ok {
		return v.(*review.Reviews).Unpublished(root)
	}
	return 0
}

// watchOnce reads the PRs of every review space not paused once: it marks the pushed ones and cleans
// up, never forced, a space whose PRs are all merged or closed.
func (a *Askspaces) watchOnce(ctx context.Context) {
	states := a.watchStates()
	sw := a.watcher()
	for root, m := range a.reviewSpaceRoots() {
		if states[root].Paused || states[root].Cleaned || len(m.PRs) == 0 {
			continue
		}
		pushed, read := map[string]string{}, map[string]string{}
		done := true
		for _, pr := range m.PRs {
			t, err := spacespkg.AskspaceTargetOf(pr.URL)
			if err != nil {
				done = false
				continue
			}
			gh, err := sw.view(ctx, t)
			if err != nil {
				done = false
				continue
			}
			read[pr.URL] = gh.State
			if gh.State != gitpkg.AskspaceMerged && gh.State != "CLOSED" {
				done = false
			}
			if gh.State == "OPEN" && pr.Head != "" && !strings.EqualFold(gh.HeadRefOid, pr.Head) {
				pushed[pr.URL] = gh.HeadRefOid
			}
		}
		note, cleaned, drafts := "", false, 0
		var refused askspaceCleanupLine
		switch {
		case done && a.S.Cfg.ReviewAutoCleanup && sw.unpublished != nil && sw.unpublished(root) > 0:
			drafts = sw.unpublished(root)
			refused = askspaceCleanupLine{Reason: textx.Counted(drafts, "draft") + " not published"}
			note = refused.Reason
		case done && a.S.Cfg.ReviewAutoCleanup:
			line := sw.clean(ctx, root, false, false)
			cleaned, note = line.OK, line.Reason
			if !line.OK {
				refused = line
			}
		case done:
			note = "All PRs merged or closed: clean up when ready"
		}
		a.setWatch(root, func(s *SpaceWatch) {
			s.Pushed, s.States, s.Checked, s.Cleaned, s.Note = pushed, read, a.now().UTC(), cleaned, note
			// one refusal is one ask: its time stays the first refusal's while the clean up stays refused
			if refused.Reason == "" {
				s.Blocked, s.BlockedAt, s.AtWork, s.Forceable, s.Drafts = "", time.Time{}, false, false, 0
				return
			}
			if s.Blocked == "" {
				s.BlockedAt = a.now().UTC()
			}
			s.Blocked, s.AtWork, s.Forceable, s.Drafts = refused.Reason, refused.AtWork, refused.Forceable, drafts
		})
	}
}

// watchLoop runs watchOnce every interval until stop closes.
func (a *Askspaces) watchLoop(every time.Duration, stop <-chan struct{}) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			a.watchOnce(context.Background())
		}
	}
}

// recheckMessage is what the reviewer is told to re-check a review space after a push.
func recheckMessage(root string, m spacespkg.AskspaceMark) (string, error) {
	if len(m.PRs) == 0 {
		return "", errors.New("the space holds no pull request")
	}
	refs := make([]string, 0, len(m.PRs))
	for _, pr := range m.PRs {
		refs = append(refs, pr.URL)
	}
	return fmt.Sprintf("Re-check the review of %s in %s. The author pushed or replied since your published comments on %s. "+
		"Run `workbench review %s --rereview` for each comment's thread, replies and commits since, check each against the code now, "+
		"and record one verdict per comment with `workbench review %s --checks <file>`, the file a JSON array of {id, verdict: fixed|not-fixed|answered|unclear, note}. "+
		"Then keep one note of the re-review with `workbench review %s --rereview-note <file>`: Markdown saying what the author addressed and what is left, "+
		"under a head of `---` lines at its top: `summary: <one line>`, a `check: <name> | pass or fail | <counts, or the failing test>` per check you ran, "+
		"`commits: <first>..<last>` for the commits pushed since, then `---`. "+
		"Post nothing to GitHub.", m.Key, root, strings.Join(refs, ", "), root, root, root), nil
}
