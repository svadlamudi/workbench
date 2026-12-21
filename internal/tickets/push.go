package tickets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"sync"
	"time"

	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
)

// GET /api/workspace/ahead?key=KEY: each repo of a ticket against its upstream, the commits a push
// would send (the PRs pane's unpushed-commit line); stale=1 answers the last answer at once while a
// read refreshes it (handleAhead). POST /api/tickets/push {key, repos}: git push in
// each named repo's worktree, only on the user's click; a repo with uncommitted changes is refused
// and nothing of it is pushed.

const pushTimeout = 2 * time.Minute

// pushListed is how many of a repo's commits Push's confirm lists before "+N more".
const pushListed = 5

type repoAhead struct {
	Name     string `json:"name"`
	Worktree string `json:"worktree"`
	PR       string `json:"pr,omitempty"`
	gitpkg.Ahead
	// Commits are the newest commits a push sends (pushListed of them), which its confirm lists
	Commits []gitpkg.Commit `json:"commits,omitempty"`
	Error   string          `json:"error,omitempty"`
}

type repoPushed struct {
	repoAhead
	Output string `json:"output,omitempty"`
	Done   bool   `json:"done"`
}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerPush)
}

func registerPush(s *serverpkg.Server, mux *http.ServeMux) {
	withOps := func(h func(*TicketOps, http.ResponseWriter, *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			o := TicketOpsOf(s)
			if o == nil {
				httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("the ticket routes are off"))
				return
			}
			o.Handle(func(w http.ResponseWriter, r *http.Request) { h(o, w, r) })(w, r)
		}
	}
	mux.HandleFunc("GET /api/workspace/ahead", withOps(handleAhead))
	s.OnStop(func(deadline time.Time) {
		if o := TicketOpsOf(s); o != nil {
			done := make(chan struct{})
			go func() { o.aheads.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(time.Until(deadline)):
			}
		}
	})
	mux.HandleFunc("POST /api/tickets/push", withOps(handlePush))
}

func aheadOf(ctx context.Context, name string, r ledgerpkg.LedgerRepo) repoAhead {
	out := repoAhead{Name: name, Worktree: r.Worktree, PR: r.PR}
	if r.Worktree == "" {
		out.Error = "no worktree recorded"
		return out
	}
	a, err := gitpkg.AheadOf(ctx, r.Worktree)
	out.Ahead = a
	if err != nil {
		out.Error = err.Error()
		return out
	}
	if a.Ahead > 0 {
		out.Commits, _ = gitpkg.CommitsAhead(ctx, r.Worktree, a.Pushed, pushListed)
	}
	return out
}

// aheadKey is the ticket's repos by name, and the key its answers are kept by: the ticket and each
// repo's name and worktree.
func aheadKey(t ledgerpkg.LedgerTicket) ([]string, string) {
	names := slices.Sorted(maps.Keys(t.Repos))
	key := t.Key
	for _, name := range names {
		key += "\x00" + name + "\x00" + t.Repos[name].Worktree
	}
	return names, key
}

// aheadAnswer is GET /api/workspace/ahead's answer.
type aheadAnswer struct {
	Key   string      `json:"key"`
	Repos []repoAhead `json:"repos"`
	Stale bool        `json:"stale,omitempty"` // the last answer, while a read refreshes it (stale=1)
}

// handleAhead is GET /api/workspace/ahead?key=KEY[&stale=1|&fresh=1]: the ticket's repos read side
// by side. stale answers the ticket's last answer at once, marked stale, while a read refreshes it
// behind, which a request without stale then waits for; fresh reads anew, joining no read out. The
// answers are kept by the ticket and its worktrees (o.aheads).
func handleAhead(o *TicketOps, w http.ResponseWriter, r *http.Request) {
	t, code, err := o.LedgerEntry(r.URL.Query().Get("key"))
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	q := r.URL.Query()
	stale, err := textx.BoolValue(q, "stale")
	fresh, ferr := textx.BoolValue(q, "fresh")
	if err = cmp.Or(err, ferr); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	names, key := aheadKey(t)
	read := func() (aheadAnswer, error) {
		ctx, cancel := context.WithTimeout(context.Background(), pushTimeout)
		defer cancel()
		repos := make([]repoAhead, len(names))
		var wg sync.WaitGroup
		for i, name := range names {
			wg.Go(func() { repos[i] = aheadOf(ctx, name, t.Repos[name]) })
		}
		wg.Wait()
		return aheadAnswer{Key: t.Key, Repos: repos}, nil
	}
	var a aheadAnswer
	if fresh {
		a, _ = o.aheads.Fresh(key, read)
	} else {
		a, a.Stale, _ = o.aheads.Get(key, stale, read)
	}
	httpx.WriteJSON(w, a)
}

func handlePush(o *TicketOps, w http.ResponseWriter, r *http.Request) {
	var req struct {
		Key   string   `json:"key"`
		Repos []string `json:"repos"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad request: %w", err))
		return
	}
	t, code, err := o.LedgerEntry(req.Key)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	if len(req.Repos) == 0 {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("name the repos to push"))
		return
	}
	for _, name := range req.Repos {
		if _, ok := t.Repos[name]; !ok {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("%s is not a repo of %s", name, t.Key))
			return
		}
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), pushTimeout)
	defer cancel()
	for _, name := range req.Repos {
		if a := aheadOf(ctx, name, t.Repos[name]); a.Error != "" || a.Dirty {
			reason := a.Error
			if a.Dirty {
				reason = name + " has uncommitted changes: commit or stash them first"
			}
			httpx.WriteJSONCode(w, http.StatusConflict, map[string]any{"key": t.Key, "ok": false, "error": reason, "repos": []repoAhead{a}})
			return
		}
	}
	_, key := aheadKey(t)
	defer o.aheads.Forget(key) // the pushes moved what a kept answer says
	results, failed := []repoPushed{}, false
	for _, name := range req.Repos {
		repo := t.Repos[name]
		res := repoPushed{repoAhead: repoAhead{Name: name, Worktree: repo.Worktree, PR: repo.PR}}
		a, out, err := gitpkg.Push(ctx, repo.Worktree)
		res.Ahead, res.Output = a, out
		if err != nil {
			res.Error, failed = err.Error(), true
		} else {
			res.Done = true
		}
		results = append(results, res)
	}
	code = http.StatusOK
	if failed {
		code = http.StatusConflict
	}
	httpx.WriteJSONCode(w, code, map[string]any{"key": t.Key, "ok": !failed, "repos": results})
}
