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

	"github.com/svadlamudi/workbench/internal/activity"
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

// pushRequest is what Push sends: the ticket, and the repos to push.
type pushRequest struct {
	Key   string   `json:"key"`
	Repos []string `json:"repos"`
}

// handlePush checks a push (pushCheck), refusing it at once in its confirm's dialog, and starts it as
// a job (tickets.push): 202 {job}. The same ticket's push asked again while one runs joins it: 200
// {job, joined: true}.
func handlePush(o *TicketOps, w http.ResponseWriter, r *http.Request) {
	var req pushRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad request: %w", err))
		return
	}
	t, no := pushCheck(context.WithoutCancel(r.Context()), o, req)
	if no != nil {
		no.write(w)
		return
	}
	rec, joined, err := activity.JobsOf(o.S).Start(pushSpec(t, req, ticketSpace(o, t.Key)), pushRun(o, t, req.Repos))
	if err != nil {
		httpx.HTTPErr(w, http.StatusConflict, err)
		return
	}
	code := http.StatusAccepted
	if joined {
		code = http.StatusOK // the ticket's push that runs answers in its place, as other jobs' joins do
	}
	httpx.WriteJSONCode(w, code, map[string]any{"job": rec, "joined": joined})
}

// pushRefusal is a push refused before anything is pushed: its status, and its words (err) or, for a
// repo that cannot go, the answer naming it (body).
type pushRefusal struct {
	code int
	err  error
	body map[string]any
}

func (no *pushRefusal) Error() string {
	if no.body != nil {
		return fmt.Sprint(no.body["error"])
	}
	return no.err.Error()
}

func (no *pushRefusal) write(w http.ResponseWriter) {
	if no.body != nil {
		httpx.WriteJSONCode(w, no.code, no.body)
		return
	}
	httpx.HTTPErr(w, no.code, no.err)
}

// pushCheck refuses a push before anything is pushed: a ticket the ledger lacks, no repos, a repo not
// the ticket's (400), a repo that cannot be read or has uncommitted changes (409, its ahead).
func pushCheck(ctx context.Context, o *TicketOps, req pushRequest) (ledgerpkg.LedgerTicket, *pushRefusal) {
	t, code, err := o.LedgerEntry(req.Key)
	if err != nil {
		return t, &pushRefusal{code: code, err: err}
	}
	if len(req.Repos) == 0 {
		return t, &pushRefusal{code: http.StatusBadRequest, err: errors.New("name the repos to push")}
	}
	for _, name := range req.Repos {
		if _, ok := t.Repos[name]; !ok {
			return t, &pushRefusal{code: http.StatusBadRequest, err: fmt.Errorf("%s is not a repo of %s", name, t.Key)}
		}
	}
	ctx, cancel := context.WithTimeout(ctx, pushTimeout)
	defer cancel()
	for _, name := range req.Repos {
		if a := aheadOf(ctx, name, t.Repos[name]); a.Error != "" || a.Dirty {
			reason := a.Error
			if a.Dirty {
				reason = name + " has uncommitted changes: commit or stash them first"
			}
			return t, &pushRefusal{code: http.StatusConflict, body: map[string]any{"key": t.Key, "ok": false, "error": reason, "repos": []repoAhead{a}}}
		}
	}
	return t, nil
}
