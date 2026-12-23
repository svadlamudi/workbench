//go:build darwin || linux

package review

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path"
	"strconv"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/httpx"
)

// Reword as a job (design/bg-work/SPEC.md round 8, the kind review.reword): POST
// /api/reviews/comments/reword with job set, as every Reword… of the page sends it, checks the
// request as it always did (400, 404, 409 for a draft no longer one, 503 with no Claude), then answers
// 202 {job} at once, or {job, joined} while the same draft is being reworded. The job asks Claude as
// the route does, the page open or not, its record "Rewording a draft on x.go:12", the instruction's
// label in its second line; Claude's calls run HeavyMax at a time, the rest queued. Done, its result
// is the proposal, {workspace, id, label, from, text}, from the draft's words it was asked of, kept
// until it is accepted (POST /api/reviews/comments/reword/accept) or dismissed (forgotten). Failed, it
// says why, with Retry; Stop stops Claude. A draft gone meanwhile forgets its record. Without job the
// route answers as it always did.
//
// POST /api/reviews/comments/reword/accept {workspace, ids} saves the proposals of the drafts ids
// names as their words, each from its newest rewording that ended done, and forgets those records:
// one request for Accept all. A draft whose words changed since it was reworded, or that is no longer
// a draft, keeps its words and its proposal (stale); one with no proposal is named (none). It answers
// {workspace, saved, stale, none}; 502 {error} names the first that could not be saved, counting
// those that were.

const rewordJobName = "review.reword"

// rewordProposal is a rewording's result: the draft, the words it was asked of and the words proposed.
type rewordProposal struct {
	Workspace string `json:"workspace"`
	ID        string `json:"id"`
	Label     string `json:"label"`
	From      string `json:"from"`
	Text      string `json:"text"`
}

func (rv *Reviews) rewordKind() activity.JobKind {
	return activity.JobKind{Stop: true, Heavy: "claude", Again: rv.againReword, Holds: rewordHolds}
}

// rewordRef is a draft's place: its workspace and its id.
func rewordRef(ws, id string) string { return ws + "#" + id }

func rewordHolds(r activity.Record, _ *activity.Request) (string, []string) {
	if r.Place == nil {
		return "", nil
	}
	return r.Place.Ref, nil
}

// rewordWhere is the draft a rewording is of, in its record's words: its file and first line.
func rewordWhere(c ReviewComment) string {
	switch {
	case c.IsMedia():
		return "a draft on a capture"
	case c.IsDoc():
		return "a draft on " + path.Base(c.File)
	case c.Start > 0:
		return "a draft on " + path.Base(c.File) + ":" + strconv.Itoa(c.Start)
	}
	return "a draft on " + path.Base(c.File)
}

// startRewordJob answers POST /api/reviews/comments/reword {job: true}, its request checked.
func (rv *Reviews) startRewordJob(w http.ResponseWriter, ws string, c ReviewComment, instruction, label, base string) {
	body, _ := json.Marshal(map[string]any{"workspace": ws, "id": c.ID, "instruction": instruction, "label": label, "base": base, "job": true})
	key := ""
	if t, ok, _, err := rv.TicketOf(ws); ok && err == nil {
		key = t.Key
	}
	ref := rewordRef(ws, c.ID)
	rec, joined, err := rv.jobs.Start(activity.Spec{
		Name: rewordJobName, Key: key, Text: "Rewording " + rewordWhere(c), Usually: 20 * time.Second,
		Place: &activity.Place{View: "comment", Ref: ref}, Join: ref, Review: true,
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/reviews/comments/reword", Body: body},
	}, rv.rewordRun(ws, c.ID, instruction, label, base))
	var refused *activity.Refused
	switch {
	case errors.As(err, &refused):
		httpx.HTTPErr(w, http.StatusConflict, err)
	case err != nil:
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
	case joined:
		httpx.WriteJSON(w, map[string]any{"job": rec, "joined": true})
	default:
		httpx.WriteJSONCode(w, http.StatusAccepted, map[string]any{"job": rec})
	}
}

// againReword is Retry: the kept request again.
func (rv *Reviews) againReword(_ *http.Request, _ activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	var in ReviewRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, err
	}
	ws, err := rv.workspace(in.Workspace)
	if err != nil {
		return nil, err
	}
	return rv.rewordRun(ws, in.ID, in.Instruction, in.Label, in.Base), nil
}

// rewordRun is the job's work: the draft as it is now reworded as the route rewords it.
func (rv *Reviews) rewordRun(ws, id, instruction, label, base string) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		j.Also(label)
		c, found := rv.find(ws, id)
		if !found {
			return activity.Result{Drop: true}, nil
		}
		if c.Status != ReviewDraft || c.Round > 0 {
			return activity.Result{Text: "Not reworded: the comment is no longer a draft"}, errors.New("the comment is no longer a draft")
		}
		a := agentrun.AgentHostOf(rv.S)
		if a == nil {
			return activity.Result{Text: "Not reworded: the agent routes are off"}, errors.New("the agent routes are off")
		}
		prompt := rewordPrompt(c, rv.rewordCode(ctx, ws, base, c), rv.rewordOthers(ws, c), instruction)
		res, err := a.TextRun(ctx, agentrun.TextCall{Kind: "reword", Started: "Rewording the comment", Model: rv.S.Cfg.AgentModel, Effort: rewordEffort,
			Rules: rewordRules, Prompt: prompt, Timeout: rv.rewordTimeout})
		a.NoteTidy(a.Clock(), res.CostUSD)
		slog.Info("review comment reworded", "workspace", ws, "id", c.ID, "costUSD", res.CostUSD, "durationMs", res.DurationMs, "error", err, "job", j.ID())
		var text string
		if err == nil {
			text, err = rewordAnswer(res.Text)
		}
		if ctx.Err() != nil {
			return activity.Result{}, ctx.Err()
		}
		if err != nil {
			return activity.Result{Text: "Not reworded: " + err.Error(), Also: label}, err
		}
		data, _ := json.Marshal(rewordProposal{Workspace: ws, ID: c.ID, Label: label, From: c.Body, Text: text})
		return activity.Result{Text: "Reworded " + rewordWhere(c), Also: label, Result: data}, nil
	}
}

// rewordProposals are the proposals of a workspace's drafts, by draft: each the newest rewording that
// ended done with one, and its record's id.
func (rv *Reviews) rewordProposals(ws string) map[string]struct {
	rec  string
	prop rewordProposal
} {
	out := map[string]struct {
		rec  string
		prop rewordProposal
	}{}
	newest := map[string]int64{}
	_, _, records := rv.activity.List()
	for _, r := range records {
		if r.Kind != activity.KindJob || r.Job == nil || r.Job.Name != rewordJobName || r.State != activity.StateDone || len(r.Job.Result) == 0 {
			continue
		}
		var p rewordProposal
		if json.Unmarshal(r.Job.Result, &p) != nil || p.Workspace != ws || p.ID == "" {
			continue
		}
		if at, ok := newest[p.ID]; ok && at >= r.Ended {
			continue
		}
		newest[p.ID] = r.Ended
		out[p.ID] = struct {
			rec  string
			prop rewordProposal
		}{r.ID, p}
	}
	return out
}

type rewordAccepted struct {
	Workspace string   `json:"workspace"`
	Saved     []string `json:"saved"`
	Stale     []string `json:"stale"`
	None      []string `json:"none"`
}

// handleRewordAccept is POST /api/reviews/comments/reword/accept.
func (rv *Reviews) handleRewordAccept(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	if len(req.IDs) == 0 {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("name the drafts whose rewording to accept"))
		return
	}
	if rv.activity == nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("rewordings are kept by the activity store, which is off"))
		return
	}
	props := rv.rewordProposals(ws)
	out := rewordAccepted{Workspace: ws, Saved: []string{}, Stale: []string{}, None: []string{}}
	for _, id := range req.IDs {
		p, ok := props[id]
		if !ok {
			out.None = append(out.None, id)
			continue
		}
		saved, err := rv.acceptReword(ws, id, p.prop)
		switch {
		case err != nil:
			httpx.WriteJSONCode(w, http.StatusBadGateway, map[string]any{"error": fmt.Sprintf("%d of %d saved · %s: %v", len(out.Saved), len(req.IDs), id, err),
				"saved": out.Saved, "stale": out.Stale, "none": out.None})
			return
		case !saved:
			out.Stale = append(out.Stale, id)
			continue
		}
		out.Saved = append(out.Saved, id)
		rv.activity.Drop(p.rec)
	}
	httpx.WriteJSON(w, out)
}

// acceptReword saves a proposal as its draft's words, unless the draft is no longer a draft or its
// words changed since it was reworded (false).
func (rv *Reviews) acceptReword(ws, id string, p rewordProposal) (bool, error) {
	body, err := commentBody(p.Text)
	if err != nil {
		return false, err
	}
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	cur := rv.load(ws)
	i := -1
	if cur != nil {
		i = cur.comment(id)
	}
	if i < 0 || cur.Comments[i].Status != ReviewDraft || cur.Comments[i].Round > 0 || cur.Comments[i].Body != p.From {
		return false, nil
	}
	next := cur.clone()
	c := &next.Comments[i]
	was := *c
	c.Body = body
	draftFields{}.edited(c, was, "", &body)
	c.Updated = rv.stamp()
	if err := rv.Put(next); err != nil {
		return false, fmt.Errorf("cannot keep the comment: %w", err)
	}
	return true, nil
}
