package askspace

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/fsx"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// Opening a space as a job (design/bg-work/SPEC.md 3.1, the kind space.open): POST /api/askspaces
// with job set, as the PR, main and review space dialogs send it, starts the job and answers 202 {job}
// at once; the job makes the space, or brings it up to date, as the request would (handleOpen), and,
// for a review space with run set, starts its reviewer. Its record ends done with the space's answer
// as its result (Open shows the space as a start did), or failed with why, with Retry. The same space
// asked again joins the job making it; it runs as worktree-making does, two at a time. A worktree is
// never cut halfway, so it cannot be stopped. Without job the route answers as it always did.

const openJobName = "space.open"

func (a *Askspaces) openKind() activity.JobKind {
	return activity.JobKind{Heavy: "worktrees", Again: a.againOpen, Holds: openHolds}
}

// openName is the space a request makes, which its job joins and locks on.
func openName(in askspaceRequest) (string, error) {
	switch in.Kind {
	case spacespkg.AskspaceKindPR:
		t, err := spacespkg.AskspaceTargetOf(in.URL)
		if err != nil {
			return "", err
		}
		return t.Name(), nil
	case spacespkg.AskspaceKindReview:
		key, err := askspaceRevKey(in.Key)
		if err != nil {
			return "", err
		}
		return askspaceRevName(key), nil
	}
	return spacespkg.AskspaceMainName, nil
}

// openText is an open's line while it runs: Making the space, or Updating it when it is already there.
func openText(in askspaceRequest, name string, there bool) string {
	what := name
	if in.Kind == spacespkg.AskspaceKindMain {
		what = "the main workspace"
	}
	if there {
		return "Updating " + what
	}
	return "Making " + what
}

// startOpen answers POST /api/askspaces {job: true}: 202 {job}, or {job, joined} with the job making
// the same space, 409 while another job holds it, 400 for a request it cannot run.
func (a *Askspaces) startOpen(w http.ResponseWriter, in askspaceRequest, spaces string) {
	if in.Kind == spacespkg.AskspaceKindMain {
		repos, err := askspaceRepos(in.Repos, a.clones(), tickettool.ClonesFolder(a.S))
		if err != nil {
			askspaceFail(w, http.StatusBadRequest, err)
			return
		}
		in.Repos = repos
	}
	name, err := openName(in)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	body, _ := json.Marshal(in)
	rec, joined, err := a.jobs.Start(activity.Spec{
		Name: openJobName, Key: name, Text: openText(in, name, fsx.IsDir(filepath.Join(spaces, name))), Usually: 30 * time.Second,
		Place: &activity.Place{View: "workspace", Ref: name}, Join: name, Lock: []string{name},
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/askspaces", Body: body},
	}, a.openRun(in, name, spaces))
	var refused *activity.Refused
	switch {
	case errors.As(err, &refused):
		askspaceFail(w, http.StatusConflict, err)
	case err != nil:
		askspaceFail(w, http.StatusServiceUnavailable, err)
	case joined:
		askspaceJSON(w, http.StatusOK, map[string]any{"job": rec, "joined": true})
	default:
		askspaceJSON(w, http.StatusAccepted, map[string]any{"job": rec})
	}
}

func askspaceJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// againOpen is Retry: the kept request again.
func (a *Askspaces) againOpen(_ *http.Request, r activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	var in askspaceRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, err
	}
	spaces := a.S.Cfg.EffectiveSpacesDir()
	return a.openRun(in, r.Key, spaces), nil
}

// openHolds is what a retried open holds after a restart: its space.
func openHolds(r activity.Record, _ *activity.Request) (string, []string) {
	return r.Key, []string{r.Key}
}

// openRun is the job's work: the space made or brought up to date as handleOpen does, then, asked,
// its reviewer started.
func (a *Askspaces) openRun(in askspaceRequest, name, spaces string) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		ctx = context.WithoutCancel(ctx) // a worktree is never cut halfway
		w := &addAnswer{header: http.Header{}, code: http.StatusOK}
		switch in.Kind {
		case spacespkg.AskspaceKindPR:
			a.openPR(ctx, w, spaces, in.URL)
		case spacespkg.AskspaceKindReview:
			a.openReview(ctx, w, spaces, in.Key, in.URLs, in.Guidance)
		default:
			a.openMain(ctx, w, spaces, in.Repos)
		}
		if w.code != http.StatusOK {
			var fail struct {
				Error string `json:"error"`
			}
			_ = json.Unmarshal(w.body.Bytes(), &fail)
			why := cmpOr(fail.Error, http.StatusText(w.code))
			return activity.Result{Text: "Not made: " + lowerFirstWord(why)}, errors.New(why)
		}
		var ans askspaceAnswer
		if err := json.Unmarshal(w.body.Bytes(), &ans); err != nil {
			return activity.Result{Text: "Not made: the space answered no JSON"}, err
		}
		text, err := openDone(in, name, ans)
		res := activity.Result{Text: text, Also: openFailures(ans.Results), Result: bytes.Clone(w.body.Bytes())}
		if err != nil {
			return res, err
		}
		args := map[string]string{"path": ans.Path}
		if in.Run && in.Kind == spacespkg.AskspaceKindReview {
			j.Step("starting the reviewer")
			term, _, err := a.runReviewer(askspaceRun{Path: ans.Path, Cols: in.Cols, Rows: in.Rows})
			if err != nil {
				res.Also = strings.TrimSpace(res.Also + " Cannot run the reviewer: " + err.Error())
			} else {
				args["terminal"] = term
				res.Text += ", its reviewer running"
			}
		}
		res.Go = &activity.Go{Label: "Open workspace", View: "workspace", Args: mustJSON(args)}
		return res, nil
	}
}

// openDone is what an open made, in the record's words; an error when it asked for worktrees and
// placed none.
func openDone(in askspaceRequest, name string, ans askspaceAnswer) (string, error) {
	what := name
	if in.Kind == spacespkg.AskspaceKindMain {
		what = "the main workspace"
	}
	n := 0
	for _, r := range ans.Results {
		if r.Outcome != "failed" {
			n++
		}
	}
	if n == 0 && len(ans.Results) > 0 {
		why := "no worktree could be placed"
		if ans.New {
			return "Not made: " + why, errors.New(why)
		}
		return "Not brought up to date: " + why, errors.New(why)
	}
	trees := fmt.Sprintf("%d worktrees", n)
	if n == 1 {
		trees = "1 worktree"
	}
	if ans.New {
		return "Made " + what + ": " + trees, nil
	}
	return "Brought " + what + " up to date: " + trees, nil
}

// openFailures says which worktrees an open could not place, and why.
func openFailures(results []AskspaceResult) string {
	var out []string
	for _, r := range results {
		if r.Outcome == "failed" {
			out = append(out, r.Name+": "+cmpOr(r.Note, "failed"))
		}
	}
	if len(out) == 0 {
		return ""
	}
	return "Not placed: " + strings.Join(out, "; ")
}

func lowerFirstWord(s string) string {
	if s == "" {
		return s
	}
	return strings.ToLower(s[:1]) + s[1:]
}
