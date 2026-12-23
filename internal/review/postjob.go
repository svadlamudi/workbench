//go:build darwin || linux

package review

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
)

// Submit to GitHub as a job (design/bg-work/SPEC.md round 4, the kind review.post): POST
// /api/reviews/github with job set, as the publish page and Approve on GitHub send it, checks the
// request as it always did (400, and 409 while the space's drafts post already), then answers 202
// {job} at once. The job reads the PRs on GitHub, then posts each one's review in the space's order:
// its record counts them ("Approving on GitHub", 1 of 3) and lists each PR as a part as it lands. It
// ends done when every review went ("Approved svc#175, web#9"), else failed, "Not all approved: 1 of
// 3 approved · svc#175: <why>", the other PRs that did not go in its second line, each PR's outcome
// in its result (the answer the route gives without job), with Retry, which posts again the PRs that
// did not go and leaves out the drafts posted since. A review is never cut halfway: it cannot be
// stopped. Without job the route answers as it always did.

const postJobName = "review.post"

func (rv *Reviews) postKind() activity.JobKind {
	return activity.JobKind{Again: rv.againPost, Holds: postHolds}
}

// postHolds is what a retried post holds after a restart: its space.
func postHolds(r activity.Record, _ *activity.Request) (string, []string) {
	if r.Place == nil {
		return "", nil
	}
	return "", []string{r.Place.Ref}
}

// startPost starts a post's job, the space claimed already: the claim goes with the job's end, or
// at once when the job cannot start.
func (rv *Reviews) startPost(w http.ResponseWriter, ctx context.Context, ws, key string, p *github.PROps, post githubPost, req ReviewRequest) {
	body, _ := json.Marshal(map[string]any{"workspace": ws, "ids": req.IDs, "reviews": req.Reviews})
	words := postWordsOf(post)
	rec, _, err := rv.jobs.Start(activity.Spec{
		Name: postJobName, Key: key, Text: words.doing, Usually: time.Duration(max(1, len(post.going))) * 3 * time.Second,
		Place: &activity.Place{View: "workspace", Ref: ws}, Lock: []string{ws},
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/reviews/github", Body: body},
	}, rv.postRun(ctx, ws, p, post, words))
	var refused *activity.Refused
	switch {
	case errors.As(err, &refused):
		rv.release(ws)
		httpx.HTTPErr(w, http.StatusConflict, err)
	case err != nil:
		rv.release(ws)
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
	default:
		httpx.WriteJSONCode(w, http.StatusAccepted, map[string]any{"job": rec})
	}
}

// againPost is Retry: the kept request again, as the one who pressed it, of the PRs that did not go
// (postLeft), without the drafts posted since.
// The run claims the space, and reads the drafts, once it starts.
func (rv *Reviews) againPost(req *http.Request, r activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	var in ReviewRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, err
	}
	ws, err := rv.workspace(in.Workspace)
	if err != nil {
		return nil, err
	}
	_, prs, p, _, err := rv.reviewSpaceOf(ws)
	if err != nil {
		return nil, err
	}
	asks, err := githubAsks(in.Reviews, prs)
	if err != nil {
		return nil, err
	}
	only := postLeft(r, prs)
	ctx := github.TabContext(req, ws)
	return func(jctx context.Context, j *activity.Run) (activity.Result, error) {
		if !rv.claim(ws) {
			return activity.Result{}, errors.New("this space's drafts are being posted to GitHub already")
		}
		post, err := rv.githubPostOf(ws, prs, asks, in.IDs, only)
		if err == nil && len(post.going) == 0 {
			err = errors.New("nothing is left to post: every review went")
		}
		if err != nil {
			rv.release(ws)
			return activity.Result{}, err
		}
		words := postWordsOf(post)
		j.Say(words.doing)
		return rv.postRun(ctx, ws, p, post, words)(jctx, j)
	}, nil
}

// postLeft is what a Retry posts again, by lower-case URL: the PRs whose outcome in the kept result
// did not go; with no result (a run a restart cut short), those whose part is not done, as the parts
// say which reviews went, so none is posted twice; with neither, every PR.
func postLeft(r activity.Record, prs []config.AskspaceReviewPR) map[string]bool {
	only := map[string]bool{}
	var last githubPostAnswer
	if r.Job != nil && json.Unmarshal(r.Job.Result, &last) == nil && len(last.Results) > 0 {
		for _, res := range last.Results {
			if !res.OK {
				only[strings.ToLower(res.URL)] = true
			}
		}
		return only
	}
	went := map[string]bool{}
	if r.Job != nil {
		for _, p := range r.Job.Parts {
			if p.State == activity.StateDone {
				went[p.Key] = true
			}
		}
	}
	for _, pr := range prs {
		if !went[prRef(pr.URL)] {
			only[strings.ToLower(pr.URL)] = true
		}
	}
	return only
}

// postRun is the job's work, the space claimed: the reviews posted one by one, the record counting
// them, then how they went; the claim goes with its end.
func (rv *Reviews) postRun(ctx context.Context, ws string, p *github.PROps, post githubPost, words postWords) activity.RunFunc {
	return func(_ context.Context, j *activity.Run) (activity.Result, error) {
		defer rv.release(ws)
		ctx := context.WithoutCancel(ctx) // a review is never cut halfway
		j.Step("reading the pull requests on GitHub")
		answer := rv.postReviews(ctx, p, ws, post, func(i int, plans []githubPRPlan, res []github.GithubPosted) {
			if i < 0 {
				j.Step("")
			}
			done := i + 1
			j.Count(done, len(plans))
			j.Parts(postParts(plans, res, done, words))
		})
		data, _ := json.Marshal(answer)
		return postEnd(answer, words, data)
	}
}

// postWords are a post's words: those of an approval alone (every PR approved, no drafts, no words),
// else those of reviews posted.
type postWords struct {
	doing, done, not, did, part string
	approve                     bool
}

func postWordsOf(post githubPost) postWords {
	approve := len(post.going) > 0
	for _, pr := range post.going {
		a := post.asks[strings.ToLower(pr.URL)]
		if a == nil || a.Event != "approve" || strings.TrimSpace(a.Body) != "" || len(post.byPR[pr.URL]) > 0 {
			approve = false
		}
	}
	if approve {
		return postWords{doing: "Approving on GitHub", done: "Approved ", not: "approved", did: "approved", part: "approving", approve: true}
	}
	return postWords{doing: "Posting reviews to GitHub", done: "Posted reviews on ", not: "posted", did: "posted", part: "posting"}
}

// prRef is a PR's short name: repo#number.
func prRef(url string) string {
	_, _, repo, n := keys.PRParts(url)
	if repo == "" {
		return url
	}
	return repo + "#" + strconv.Itoa(n)
}

// postParts are the job's parts once done of the reviews are posted: each PR, its outcome, the next
// one being posted, the rest waiting.
func postParts(plans []githubPRPlan, res []github.GithubPosted, done int, words postWords) []activity.Part {
	parts := make([]activity.Part, len(plans))
	for i, plan := range plans {
		part := activity.Part{Key: prRef(plan.URL), State: activity.StateQueued}
		switch {
		case i < done && res[i].OK:
			part.State, part.Text = activity.StateDone, postedText(res[i])
		case i < done:
			part.State, part.Error = activity.StateFailed, res[i].Error
		case i == done:
			part.State, part.Text = activity.StateRunning, words.part
		}
		parts[i] = part
	}
	return parts
}

// postedText is what a review that went says on its part.
func postedText(res github.GithubPosted) string {
	word := map[string]string{"approve": "approved", "request_changes": "changes requested"}[res.Event]
	if word == "" {
		word = "commented"
	}
	if n := res.Posted + res.Folded; n > 0 {
		word += fmt.Sprintf(" · %d comment%s", n, map[bool]string{true: "", false: "s"}[n == 1])
	}
	return word
}

// postEnd is how a post ended: done when every review went, else failed, counting what went and
// naming what did not, the PRs after the first in its second line. An approval that went offers Open
// PRs, the space's PRs pane, where what comes next is (it never goes there by itself).
func postEnd(answer githubPostAnswer, words postWords, data []byte) (activity.Result, error) {
	var went, failed []string
	var why []string
	for _, res := range answer.Results {
		if res.OK {
			went = append(went, prRef(res.URL))
			continue
		}
		failed = append(failed, prRef(res.URL))
		why = append(why, prRef(res.URL)+": "+res.Error)
	}
	if len(failed) == 0 {
		res := activity.Result{Text: words.done + strings.Join(went, ", "), Result: data}
		if words.approve {
			args, _ := json.Marshal(map[string]string{"path": answer.Workspace, "pane": "prs"})
			res.Go = &activity.Go{Label: "Open PRs", View: "workspace", Args: args}
		}
		return res, nil
	}
	lead := "Not " + words.not
	if len(went) > 0 {
		lead = "Not all " + words.not
	}
	text := lead + ": " + why[0]
	if len(answer.Results) > 1 {
		text = fmt.Sprintf("%s: %d of %d %s · %s", lead, len(went), len(answer.Results), words.did, why[0])
	}
	return activity.Result{Text: text, Also: strings.Join(why[1:], "; "), Result: data}, errors.New(text)
}
