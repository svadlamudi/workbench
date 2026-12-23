//go:build darwin || linux

package tickets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/writes"
)

// Create Workspace as a job (design/bg-work/SPEC.md 3.1, the kind space.create): POST
// /api/sessions/workspace starts it and answers at once; its record says each CLI step as it runs,
// then how it ended: the workspace made, with the conversation moved or why not, or the step that
// failed, with Retry. The same conversation's Create joins the one running; a ticket another job
// holds (a clean-up) refuses it. Worktree-making runs two at a time (activity.HeavyMax). Stop ends it
// before its next step, never halfway through one. It never opens what it made: Open does.

const createJobName = "space.create"

func (o *TicketOps) createKind() activity.JobKind {
	return activity.JobKind{Stop: true, Heavy: "worktrees", Again: o.againCreate, Holds: createHolds}
}

// startCreate starts Create Workspace's job for in, its request body kept for Retry.
func (o *TicketOps) startCreate(in workspaceInput, body []byte) (activity.Record, bool, error) {
	return o.jobs.Start(activity.Spec{
		Name: createJobName, Key: in.ticket, Text: createText(in.ticket), Usually: time.Minute,
		Place: &activity.Place{View: "board", Ref: "session:" + in.id},
		Join:  in.id, Lock: createLock(in.ticket),
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/sessions/workspace", Body: json.RawMessage(body)},
	}, o.createRun(in))
}

// againCreate is Retry: the kept request again; a no-ticket item made already is not made again.
func (o *TicketOps) againCreate(_ *http.Request, r activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	in, err := parseWorkspaceInput(kept.Body)
	if err != nil {
		return nil, err
	}
	in.ticket = cmp.Or(in.ticket, r.Key)
	return o.createRun(in), nil
}

// createHolds is what a retried Create Workspace holds after a restart: its conversation, and its
// ticket once it has one.
func createHolds(r activity.Record, kept *activity.Request) (string, []string) {
	in, err := parseWorkspaceInput(kept.Body)
	if err != nil {
		return "", createLock(r.Key)
	}
	return in.id, createLock(cmp.Or(in.ticket, r.Key))
}

func createLock(key string) []string {
	if key == "" {
		return nil
	}
	return []string{key}
}

// createText is what the job does, in the present.
func createText(key string) string {
	if key == "" {
		return "Making a workspace for a new item"
	}
	return "Making " + key + "'s workspace"
}

// createStep is a CLI step in the job's words.
func createStep(args []string) string {
	switch {
	case len(args) > 0 && args[0] == "space":
		return "a worktree per repo"
	case len(args) > 2 && args[0] == "start" && args[2] == "--session":
		return "tying the conversation to the ticket"
	case len(args) > 0 && args[0] == "start":
		return "putting the ticket on the board"
	}
	return strings.Join(args, " ")
}

// createRun is the job's work: the ticket CLI's steps under its lock, then the move.
func (o *TicketOps) createRun(in workspaceInput) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		if err := o.createReady(in); err != nil {
			return activity.Result{Text: "Not made: " + lowerFirst(err.Error())}, err
		}
		select {
		case o.CLI <- struct{}{}:
		default:
			j.Step("waiting for another ticket command")
			if err := o.LockCLI(ctx); err != nil {
				return createResult(workspaceCreated{Stopped: true, Steps: []writes.CLIStep{}})
			}
		}
		// the line names the item as soon as its key is chosen; the record is about it once it is made,
		// so that Retry, which reuses the record's key, never names one that was not made
		res := o.createWorkspace(ctx, in, j.Step, func(key string) { j.Say(createText(key)) })
		o.UnlockCLI()
		if res.Key != "" && in.ticket == "" {
			j.About(res.Key)
		}
		if res.OK && !res.Stopped {
			if ctx.Err() != nil {
				res.Stopped = true
			} else {
				j.Step("moving the conversation into it")
				moved, conflict, err := o.moveFor(ctx, in.id, res.Key, res.Workspace, in.cols, in.rows)
				switch {
				case err != nil:
					res.Conflict = &moveConflict{Reason: "error", Detail: err.Error(), Command: moved.Command}
				case conflict != nil:
					res.Conflict = conflict
				default:
					res.Moved = &moved
				}
			}
		}
		out, err := createResult(res)
		if !res.OK && !res.Stopped && res.Key != "" && in.ticket == "" {
			out.Also = res.Key + " is on the board" // made before what followed failed; Retry reuses it
		}
		return out, err
	}
}

// createResult is how the job ended, in its words, with the steps for its dialog.
func createResult(res workspaceCreated) (activity.Result, error) {
	payload, _ := json.Marshal(res)
	out := activity.Result{Result: payload}
	if res.OK {
		args := map[string]string{"path": res.Workspace}
		if res.Moved != nil {
			args["terminal"] = res.Moved.Name
		}
		g, _ := json.Marshal(args)
		out.Go = &activity.Go{Label: "Open workspace", View: "workspace", Args: g}
	}
	switch {
	case res.Stopped && res.OK:
		out.Text = "Stopped: made " + res.Key + "'s workspace; the conversation did not move"
		return out, context.Canceled
	case res.Stopped && res.Key != "":
		out.Text = "Stopped: " + res.Key + " is on the board, its workspace not made"
		return out, context.Canceled
	case res.Stopped:
		out.Text = "Stopped before anything was made"
		return out, context.Canceled
	case !res.OK:
		why := cmp.Or(res.Error, "the workspace was not made")
		out.Text = "Not made: " + lowerFirst(why)
		return out, errors.New(why)
	}
	out.Text = fmt.Sprintf("Made %s's workspace: %s", res.Key, plural(res.Repos, "worktree"))
	switch {
	case res.Moved != nil:
		out.Also = "Moved the conversation into it"
	case res.Conflict != nil:
		out.Also = moveProblem(res.Conflict)
	}
	return out, nil
}

// moveProblem is why a conversation did not move, as dashutil.moveProblem says it.
func moveProblem(c *moveConflict) string {
	why := ""
	if c.Detail != "" {
		why = ": " + c.Detail
	}
	switch c.Reason {
	case "busy", "waiting", "exited":
		return "Not moved" + why
	case "timeout":
		return "Not moved" + why + "; move it once it is idle"
	case "external":
		return "Not moved: it runs outside Workbench's terminals, so run " + cmp.Or(c.Command, "/cd") + " in it yourself"
	case "no-conversation", "no-directory":
		return "Cannot resume it to move it" + why
	}
	return cmp.Or(c.Detail, c.Reason, "The move failed")
}

func lowerFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToLower(s[:1]) + s[1:]
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", n, word)
}
