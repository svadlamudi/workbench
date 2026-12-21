//go:build darwin || linux

package review

import (
	"cmp"
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
)

// GET /api/reviews/rereview/changes?workspace=&review=N is what changed in a review space's PRs since
// its review N (the Rounds pane of a review space: a review is one of its rounds). Per PR of the
// review, from the head it was posted on to the head of the next review posted to that PR, or for
// its last review to its head on GitHub now. It is read from the worktrees as they are: nothing is
// fetched and nothing is written. A head the worktree does not hold yet is "not up to date" (Behind):
// Update to latest brings it in.

// reviewWave groups the reviews posted to several PRs at once into one review, as roundsutil's
// REVIEW_WAVE does: a record within it of the first of a review is of that review.
const reviewWave = 2 * time.Minute

// notUpToDate is a PR whose newer head the space's worktree does not hold yet.
const notUpToDate = "not up to date"

// reviewWaves are a space's reviews posted, oldest first, each the records posted together.
func reviewWaves(recs []PublishRecord) [][]PublishRecord {
	sorted := slices.Clone(recs)
	slices.SortStableFunc(sorted, func(a, b PublishRecord) int { return a.At.Compare(b.At) })
	var waves [][]PublishRecord
	for _, rec := range sorted {
		if n := len(waves); n > 0 && rec.At.Sub(waves[n-1][0].At) <= reviewWave {
			waves[n-1] = append(waves[n-1], rec)
			continue
		}
		waves = append(waves, []PublishRecord{rec})
	}
	return waves
}

// nextHead is the head the review after waves[n-1] was posted on to url; "" when none was.
func nextHead(waves [][]PublishRecord, n int, url string) string {
	for _, w := range waves[n:] {
		for _, rec := range w {
			if strings.EqualFold(rec.URL, url) && rec.Head != "" {
				return rec.Head
			}
		}
	}
	return ""
}

// handleRereviewChanges is GET /api/reviews/rereview/changes.
func (rv *Reviews) handleRereviewChanges(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	n, err := strconv.Atoi(r.FormValue("review"))
	if err != nil || n < 1 {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("review %q is not a review's number, 1 for the first", r.FormValue("review")))
		return
	}
	_, prs, p, ok := rv.reviewSpace(w, ws)
	if !ok {
		return
	}
	rv.Mu.Lock()
	var recs []PublishRecord
	if cur := rv.load(ws); cur != nil {
		recs = slices.Clone(cur.Published)
	}
	rv.Mu.Unlock()
	waves := reviewWaves(recs)
	if n > len(waves) {
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("no review %d was posted from this space", n))
		return
	}
	httpx.WriteJSON(w, reviewChanges(r.Context(), ws, prs, waves, n, func(pr config.AskspaceReviewPR) (string, error) {
		target, err := github.ReviewTarget(pr)
		if err != nil {
			return "", err
		}
		head, _, err := rv.prHead(p, target, false)
		return head, err
	}))
}

// reviewChanges is review n's changes, each of its PRs a repo; headNow reads a PR's head on GitHub,
// asked only for a PR no later review was posted to.
func reviewChanges(ctx context.Context, ws string, prs []config.AskspaceReviewPR, waves [][]PublishRecord, n int, headNow func(config.AskspaceReviewPR) (string, error)) RoundChanges {
	res := RoundChanges{From: n, Repos: []roundRepoChange{}}
	if n < len(waves) {
		res.To = n + 1
	}
	behind := 0
	for _, rec := range waves[n-1] {
		i := slices.IndexFunc(prs, func(pr config.AskspaceReviewPR) bool { return strings.EqualFold(pr.URL, rec.URL) })
		if i < 0 {
			res.Repos = append(res.Repos, roundRepoChange{Repo: rec.URL, From: rec.Head, Files: []roundFileChange{}, Error: "no longer a PR of this space"})
			continue
		}
		pr := prs[i]
		to := nextHead(waves, n, pr.URL)
		var err error
		if to == "" {
			to, err = headNow(pr)
		}
		rc := roundRepoChange{Repo: filepath.ToSlash(pr.Dir), From: rec.Head, To: to, Files: []roundFileChange{}}
		if err != nil {
			rc.Error = "cannot read its head on GitHub: " + err.Error()
		} else {
			diffHeads(ctx, filepath.Join(ws, filepath.FromSlash(pr.Dir)), pr.Base, &rc)
		}
		if rc.Behind {
			behind++
		}
		res.Repos = append(res.Repos, rc)
	}
	if behind > 0 && behind == len(res.Repos) {
		res.None = notUpToDate
	}
	return res
}

// diffHeads fills a PR's changes from the head a review was posted on (rc.From) to a later one
// (rc.To), in its worktree dir, base its base branch (origin/<branch>): what came in from the base
// between the two is left out as a round's is (diffRepoRound).
func diffHeads(ctx context.Context, dir, base string, rc *roundRepoChange) {
	switch {
	case rc.From == "":
		rc.Error = "the review kept no head"
		return
	case !hasCommit(ctx, dir, rc.From):
		rc.Error = "the head the review was posted on is gone from the worktree"
		return
	case !hasCommit(ctx, dir, rc.To):
		rc.Error, rc.Behind = notUpToDate, true
		return
	case strings.EqualFold(rc.From, rc.To):
		rc.Commits = []roundCommit{}
		return
	}
	rc.upFrom, rc.upTo = forkedFrom(ctx, dir, rc.From, base, ""), forkedFrom(ctx, dir, rc.To, base, "")
	diffRepoRound(ctx, dir, rc)
	if rc.Error == "" {
		rc.Commits = commitsBetween(ctx, dir, rc.From, rc.To, cmp.Or(rc.upTo, rc.upFrom))
	}
}

// hasCommit says whether the repo at dir holds commit.
func hasCommit(ctx context.Context, dir, commit string) bool {
	if commit == "" {
		return false
	}
	_, err := git.GitTool(ctx, dir, nil, "cat-file", "-e", commit+"^{commit}")
	return err == nil
}
