package today

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
)

// Starting a task's work as a job (design/bg-work/SPEC.md 3.1, the kind task.start): POST
// /api/taskspaces with job set, as the Work on it dialog sends it, checks the task as a start does, a
// refusal answered as before (409 {error, work} for a task with work), then starts the job and answers
// 202 {job}. The job makes the Code task's item and starts its session, or the task space, as the
// request would. Its record ends done with the answer as its result, Open showing the work as a start
// did, done saying what failed once the work existed (Retry would make it again), or failed with why,
// with Retry. Asked again while it runs, the same task joins its job. It cannot be stopped: an item
// half made is worse than one made.

const taskJobName = "task.start"

func (ts *taskspaces) taskKind() activity.JobKind {
	return activity.JobKind{Again: ts.againTask, Holds: taskHolds}
}

func taskPlace(claim string) string { return "task:" + claim }

func taskText(in taskspaceRequest) string {
	if in.Kind == taskspaceCode {
		return "Making a no-ticket item for " + in.Title
	}
	return "Making the task space for " + in.Title
}

// startJob answers POST /api/taskspaces {job: true}.
func (ts *taskspaces) startJob(w http.ResponseWriter, r *http.Request, in taskspaceRequest) {
	// checked as a start is, though without its claim: the job starting the same task holds that, and
	// the start joins it
	if _, ok := ts.taskOf(r.Context(), w, in); !ok {
		return
	}
	claim := taskClaim(in)
	body, _ := json.Marshal(in)
	usually := 5 * time.Second
	if in.Kind == taskspaceCode {
		usually = time.Minute
	}
	rec, joined, err := ts.jobs.Start(activity.Spec{
		Name: taskJobName, Text: taskText(in), Usually: usually,
		Place: &activity.Place{View: "today", Ref: taskPlace(claim)}, Join: claim, Lock: []string{taskPlace(claim)},
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/taskspaces", Body: body},
	}, ts.taskRun(in))
	var refused *activity.Refused
	switch {
	case errors.As(err, &refused):
		taskspaceFail(w, http.StatusConflict, err)
	case err != nil:
		taskspaceFail(w, http.StatusServiceUnavailable, err)
	case joined:
		writeJSONCode(w, http.StatusOK, map[string]any{"job": rec, "joined": true})
	default:
		writeJSONCode(w, http.StatusAccepted, map[string]any{"job": rec})
	}
}

func writeJSONCode(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// againTask is Retry: the kept request again, the task checked again first.
func (ts *taskspaces) againTask(_ *http.Request, _ activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	var in taskspaceRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, err
	}
	return ts.taskRun(in), nil
}

// taskHolds is what a retried start holds after a restart: its task.
func taskHolds(_ activity.Record, kept *activity.Request) (string, []string) {
	var in taskspaceRequest
	if kept == nil || json.Unmarshal(kept.Body, &in) != nil {
		return "", nil
	}
	claim := taskClaim(in)
	return claim, []string{taskPlace(claim)}
}

// taskRun is the job's work: the start a request makes, its answer taken in.
func (ts *taskspaces) taskRun(in taskspaceRequest) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		ctx = context.WithoutCancel(ctx)
		claim := taskClaim(in)
		if !ts.claim(claim) {
			return activity.Result{Text: "Not started: " + errBeingStarted.Error()}, errBeingStarted
		}
		defer ts.release(claim)
		w := &taskWriter{header: http.Header{}, code: http.StatusOK}
		if task, ok := ts.taskOf(ctx, w, in); ok {
			if in.Kind == taskspaceCode {
				j.Step("making the item and starting its session")
			} else {
				j.Step("making the task space")
			}
			ts.begin(ctx, w, in, task)
		}
		return taskResult(j, in, w.code, w.body.Bytes())
	}
}

// taskResult is the record's end from a start's answer.
func taskResult(j *activity.Run, in taskspaceRequest, code int, body []byte) (activity.Result, error) {
	var a taskspaceAnswer
	_ = json.Unmarshal(body, &a)
	if a.Key != "" {
		j.About(a.Key)
	}
	kept, _ := json.Marshal(taskJobResult{a, in.Title, in.Instructions, in.Agent, in.Model, in.Effort})
	res := activity.Result{Result: kept, Go: &activity.Go{Label: "Open workspace", View: "workspace", Args: bytes.Clone(body)}}
	switch {
	case code == http.StatusOK && in.Kind == taskspaceCode:
		res.Text = "Made " + a.Key + ": its session started"
	case code == http.StatusOK:
		res.Text = "Made the task space " + filepath.Base(a.Path) + ": its agent gets the instructions when you open it"
	case a.Key != "": // made, but what followed failed: Retry would make another
		res.Text = "Made " + a.Key
		res.Also = "But " + a.Error
	default:
		var fail struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(body, &fail)
		why := cmp.Or(fail.Error, http.StatusText(code), fmt.Sprintf("it answered %d", code))
		return activity.Result{Text: "Not started: " + strings.ToLower(why[:1]) + why[1:]}, errors.New(why)
	}
	return res, nil
}

// taskJobResult is a start's record's result: its answer, and what Open hands a task space's agent.
type taskJobResult struct {
	taskspaceAnswer
	Title        string `json:"title"`
	Instructions string `json:"instructions"`
	Agent        string `json:"agent,omitempty"`
	Model        string `json:"model,omitempty"`
	Effort       string `json:"effort,omitempty"`
}

// taskWriter takes in what a start writes.
type taskWriter struct {
	header http.Header
	code   int
	body   bytes.Buffer
}

func (a *taskWriter) Header() http.Header         { return a.header }
func (a *taskWriter) Write(b []byte) (int, error) { return a.body.Write(b) }
func (a *taskWriter) WriteHeader(code int)        { a.code = code }
