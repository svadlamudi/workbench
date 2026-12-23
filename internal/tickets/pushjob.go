package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// A push is a job of the activity store (kind tickets.push, design/bg-work/SPEC.md 4, class C): its
// confirm is its submit, POST /api/tickets/push answers 202 {job} once the push is checked, and the
// job runs git push in each repo in turn, each a part of it, going on past one that fails. It has no
// Stop: a push is not cut halfway. Its result is {key, ok, repos} as the route answered before it was
// a job; it ends done, "Pushed api, web: CI runs again", or failed, "Not pushed: web: <why>". Retry
// pushes the repos again from its kept request, checked again.

const pushJobName = "tickets.push"

// pushUsually is how long a push usually takes, said under its line.
const pushUsually = 10 * time.Second

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, func(s *serverpkg.Server, _ *http.ServeMux) {
		activity.JobsOf(s).Kind(pushJobName, activity.JobKind{Again: pushAgain(s)})
	})
}

// pushWhat is a push's line while it runs.
func pushWhat(repos []string) string { return "Pushing " + strings.Join(repos, ", ") }

// pushSpec is the job a checked push starts: about its ticket, on the PRs pane, Open going to the PRs
// tab of the ticket's workspace at space ("" for none), joining its ticket's push that runs, its
// request kept for Retry.
func pushSpec(t ledgerpkg.LedgerTicket, req pushRequest, space string) activity.Spec {
	body, _ := json.Marshal(req)
	var open *activity.Go
	if space != "" {
		args, _ := json.Marshal(map[string]string{"path": space, "pane": "prs"})
		open = &activity.Go{Label: "Open PRs", View: "workspace", Args: args}
	}
	return activity.Spec{
		Name: pushJobName, Key: t.Key, Place: &activity.Place{View: "prs", Ref: t.Key}, Text: pushWhat(req.Repos), Usually: pushUsually, Join: t.Key, Go: open,
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/tickets/push", Body: body},
	}
}

// pushRun is a checked push's job: each repo pushed in turn, its part landing as it ends.
func pushRun(o *TicketOps, t ledgerpkg.LedgerTicket, repos []string) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), pushTimeout)
		defer cancel()
		_, key := aheadKey(t)
		defer o.aheads.Forget(key) // the pushes moved what a kept answer says
		parts := make([]activity.Part, len(repos))
		for i, name := range repos {
			parts[i] = activity.Part{Key: name, State: "queued"}
		}
		results, failed := []repoPushed{}, []string{}
		for i, name := range repos {
			parts[i].State = "running"
			j.Parts(parts)
			j.Count(i, len(repos))
			repo := t.Repos[name]
			res := repoPushed{repoAhead: repoAhead{Name: name, Worktree: repo.Worktree, PR: repo.PR}}
			a, out, err := gitpkg.Push(ctx, repo.Worktree)
			res.Ahead, res.Output = a, out
			if err != nil {
				res.Error = err.Error()
				parts[i].State, parts[i].Error = "failed", res.Error
				failed = append(failed, name+": "+res.Error)
			} else {
				res.Done = true
				parts[i].State, parts[i].Text = "done", "pushed"
			}
			results = append(results, res)
		}
		j.Parts(parts)
		raw, _ := json.Marshal(map[string]any{"key": t.Key, "ok": len(failed) == 0, "repos": results})
		if len(failed) > 0 {
			return activity.Result{Text: "Not pushed: " + strings.Join(failed, "; "), Result: raw}, errors.New(failed[0])
		}
		return activity.Result{Text: fmt.Sprintf("Pushed %s: CI runs again", strings.Join(repos, ", ")), Result: raw}, nil
	}
}

// pushAgain is Retry of a push's record: its kept request checked again as a new push would be.
func pushAgain(s *serverpkg.Server) func(*http.Request, activity.Record, *activity.Request) (activity.RunFunc, error) {
	return func(r *http.Request, _ activity.Record, kept *activity.Request) (activity.RunFunc, error) {
		o := TicketOpsOf(s)
		if o == nil {
			return nil, errors.New("the ticket routes are off")
		}
		var req pushRequest
		if err := json.Unmarshal(kept.Body, &req); err != nil {
			return nil, fmt.Errorf("its request cannot be read again: %w", err)
		}
		t, no := pushCheck(r.Context(), o, req)
		if no != nil {
			return nil, no
		}
		return pushRun(o, t, req.Repos), nil
	}
}
