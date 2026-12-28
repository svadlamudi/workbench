//go:build darwin || linux

package review

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
)

// reviewMaxPosted is how many drafts one post names.
const reviewMaxPosted = reviewMaxComments

// GitHub's sides of a diff, where a review comment is.
const (
	ghSideRight = "RIGHT"
	ghSideLeft  = "LEFT"
)

// hunkHeadRe is a hunk's header in a patch GitHub gives of a file: its lines on the old side, from and
// how many, then on the new.
var hunkHeadRe = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)

// ghReviewLine is an inline comment of a review, as GitHub's REST API takes it.
type ghReviewLine struct {
	Path      string `json:"path"`
	Line      int    `json:"line"`
	Side      string `json:"side"`
	StartLine int    `json:"start_line,omitempty"`
	StartSide string `json:"start_side,omitempty"`
	Body      string `json:"body"`
}

// ghReviewPost is a review as GitHub's REST API takes it, made and submitted at once.
type ghReviewPost struct {
	CommitID string         `json:"commit_id"`
	Event    string         `json:"event"`
	Body     string         `json:"body,omitempty"`
	Comments []ghReviewLine `json:"comments"`
}

// githubPRPlan is what posting a PR's review would do: the PR, whether it is the user's own, its
// tree's head and GitHub's when it moved, why it cannot go, and its drafts inline and folded.
type githubPRPlan struct {
	URL    string   `json:"url"`
	Repo   string   `json:"repo"`
	Number int      `json:"number"`
	Title  string   `json:"title"`
	Dir    string   `json:"dir"`
	Own    bool     `json:"own"`
	Head   string   `json:"head"`
	Moved  string   `json:"moved,omitempty"`
	Error  string   `json:"error,omitempty"`
	Inline []string `json:"inline"`
	Folded []string `json:"folded"`

	lines  []ghReviewLine          // the inline comments
	folds  []ReviewComment         // the drafts folded, their files within the repo
	drafts []ReviewComment         // every draft it posts
	pr     config.AskspaceReviewPR // as the space's marker has it
}

// githubPlanView is GET /api/reviews/github's answer.
type githubPlanView struct {
	Workspace string         `json:"workspace"`
	Key       string         `json:"key"`
	PRs       []githubPRPlan `json:"prs"`
}

// githubPostAnswer is POST /api/reviews/github's answer.
type githubPostAnswer struct {
	Workspace string                `json:"workspace"`
	Results   []github.GithubPosted `json:"results"`
}

// spaceDraft is a draft of a review space, on lines of code of one of its PRs.
type spaceDraft struct {
	c      ReviewComment
	PR     config.AskspaceReviewPR `json:"-"`
	InRepo string                  `json:"-"` // its file within the PR's repo, with slashes
}

// reviewSpace checks a review route's workspace for posting to GitHub: a review space, with its key and
// PRs; the PR routes, through which gh runs; GitHub on. Else it answers.
func (rv *Reviews) reviewSpace(w http.ResponseWriter, ws string) (key string, prs []config.AskspaceReviewPR, p *github.PROps, ok bool) {
	key, prs, p, code, err := rv.reviewSpaceOf(ws)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return "", nil, nil, false
	}
	return key, prs, p, true
}

// reviewSpaceOf is reviewSpace's check, answering what fails with its status.
func (rv *Reviews) reviewSpaceOf(ws string) (key string, prs []config.AskspaceReviewPR, p *github.PROps, code int, err error) {
	key, prs, ok := github.ReviewSpacePRs(rv.S.Cfg.EffectiveSpacesDir(), ws)
	switch {
	case !ok:
		return "", nil, nil, http.StatusBadRequest, fmt.Errorf("%s is no review space: drafts go to GitHub from a review space", ws)
	case !rv.S.Cfg.GithubOn():
		return "", nil, nil, http.StatusServiceUnavailable, github.ErrGitHubOff
	case rv.ops() == nil:
		return "", nil, nil, http.StatusServiceUnavailable, errors.New("the ticket routes are off")
	}
	return key, prs, github.PROpsOf(rv.S), 0, nil
}

// SpaceDrafts are the drafts of a review space's review on lines of code, each with its PR (by the
// worktree that holds its file), and the drafts of other kinds or of no PR's tree.
func (rv *Reviews) SpaceDrafts(ws string) (drafts map[string]spaceDraft, other map[string]ReviewComment) {
	drafts, other = map[string]spaceDraft{}, map[string]ReviewComment{}
	rv.Mu.Lock()
	r := rv.load(ws)
	var cs []ReviewComment
	if r != nil {
		cs = slices.Clone(r.Comments)
	}
	rv.Mu.Unlock()
	for _, c := range cs {
		if c.Status != ReviewDraft || c.Round != 0 {
			continue
		}
		if pr, inRepo, ok := ReviewSpacePR(rv.S.Cfg.EffectiveSpacesDir(), ws, c.File); ok && c.isLines() {
			drafts[c.ID] = spaceDraft{c: c, PR: pr, InRepo: inRepo}
		} else {
			other[c.ID] = c
		}
	}
	return drafts, other
}

// handleGitHubPlan is GET /api/reviews/github: what posting the space's drafts would do, by PR.
func (rv *Reviews) handleGitHubPlan(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	key, prs, p, ok := rv.reviewSpace(w, ws)
	if !ok {
		return
	}
	drafts, _ := rv.SpaceDrafts(ws)
	byPR := map[string][]spaceDraft{}
	for _, d := range drafts {
		byPR[d.PR.URL] = append(byPR[d.PR.URL], d)
	}
	var with []config.AskspaceReviewPR
	for _, pr := range prs {
		if len(byPR[pr.URL]) > 0 {
			with = append(with, pr)
		}
	}
	httpx.WriteJSON(w, githubPlanView{Workspace: ws, Key: key, PRs: planReviews(r.Context(), p, with, byPR)})
}

// handleGitHubPost is POST /api/reviews/github: the drafts picked posted as a review per PR; with job
// set, as a job (postjob.go), answering 202 {job} once the request is checked.
func (rv *Reviews) handleGitHubPost(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	key, prs, p, ok := rv.reviewSpace(w, ws)
	if !ok {
		return
	}
	asks, err := githubAsks(req.Reviews, prs)
	if err == nil {
		err = postedIDs(req.IDs, len(asks))
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if !rv.claim(ws) {
		httpx.HTTPErr(w, http.StatusConflict, errors.New("this space's drafts are being posted to GitHub already"))
		return
	}
	post, err := rv.githubPostOf(ws, prs, asks, req.IDs, nil)
	if err != nil {
		rv.release(ws)
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	ctx := github.TabContext(r, ws)
	if req.Job && rv.jobs != nil {
		rv.startPost(w, ctx, ws, key, p, post, req)
		return
	}
	defer rv.release(ws)
	httpx.WriteJSON(w, rv.postReviews(ctx, p, ws, post, nil))
}

// githubPost is what a post to GitHub sends: the PRs going, in the space's order, the drafts of
// each, and the review asked of each.
type githubPost struct {
	going []config.AskspaceReviewPR
	byPR  map[string][]spaceDraft
	asks  map[string]*github.GithubReviewAsk
}

// githubPostOf is the post of the drafts ids and the reviews asks, among the space's prs; only, when
// not nil, keeps the PRs by address it names alone, and the drafts of a PR it leaves out are left
// out: a retry posts again the PRs that did not go. A draft that is not one of the space's to post
// refuses it, unless only is set: a retry leaves out the drafts posted since.
func (rv *Reviews) githubPostOf(ws string, prs []config.AskspaceReviewPR, asks map[string]*github.GithubReviewAsk, ids []string, only map[string]bool) (githubPost, error) {
	drafts, other := rv.SpaceDrafts(ws)
	post := githubPost{byPR: map[string][]spaceDraft{}, asks: asks}
	for _, id := range ids {
		d, ok := drafts[id]
		switch {
		case !ok && only != nil:
			continue
		case !ok:
			return githubPost{}, notPostable(id, other)
		}
		post.byPR[d.PR.URL] = append(post.byPR[d.PR.URL], d)
	}
	for _, pr := range prs {
		if only != nil && !only[strings.ToLower(pr.URL)] {
			continue
		}
		if len(post.byPR[pr.URL]) > 0 || asks[strings.ToLower(pr.URL)] != nil {
			post.going = append(post.going, pr)
		}
	}
	return post, nil
}

// postReviews posts each PR's review of post, in order, and answers how each went; each, when not
// nil, hears the plans once they are read (i -1) and then each PR as it is posted.
func (rv *Reviews) postReviews(ctx context.Context, p *github.PROps, ws string, post githubPost, each func(i int, plans []githubPRPlan, res []github.GithubPosted)) githubPostAnswer {
	plans := planReviews(ctx, p, post.going, post.byPR)
	out := githubPostAnswer{Workspace: ws, Results: make([]github.GithubPosted, len(plans))}
	if each != nil {
		each(-1, plans, out.Results)
	}
	for i, plan := range plans {
		ask := github.GithubReviewAsk{URL: plan.URL, Event: "comment"}
		if a := post.asks[strings.ToLower(plan.URL)]; a != nil {
			ask = *a
		}
		res := postReview(ctx, p, plan, ask)
		if res.OK {
			rv.markPosted(ws, plan.drafts, res.ReviewURL)
			rv.recordPublish(ws, plan, ask.Event, res.ReviewURL)
		}
		out.Results[i] = res
		if each != nil {
			each(i, plans, out.Results)
		}
	}
	slackOf(rv.S).noteReviews(out.Results, post.asks)
	return out
}

// githubAsks checks the reviews a post asks for, by the PR's address in lower case: each of a PR of
// the space, once, of an event GitHub has, its body text of at most MaxGitHubText bytes.
func githubAsks(asks []github.GithubReviewAsk, prs []config.AskspaceReviewPR) (map[string]*github.GithubReviewAsk, error) {
	if len(asks) > len(prs) {
		return nil, fmt.Errorf("%d reviews for the space's %d pull requests", len(asks), len(prs))
	}
	out := map[string]*github.GithubReviewAsk{}
	for _, a := range asks {
		i := slices.IndexFunc(prs, func(pr config.AskspaceReviewPR) bool { return strings.EqualFold(pr.URL, a.URL) })
		switch {
		case i < 0:
			return nil, fmt.Errorf("%.200q is not a pull request of this space", a.URL)
		case out[strings.ToLower(a.URL)] != nil:
			return nil, fmt.Errorf("%s is asked a review twice", a.URL)
		case github.GHReviewEvents[a.Event] == "":
			return nil, fmt.Errorf("event %q is not one of %s", a.Event, strings.Join(slices.Sorted(maps.Keys(github.GHReviewEvents)), ", "))
		}
		body, err := reviewText(a.Body, "review's body", github.MaxGitHubText)
		if err != nil {
			return nil, err
		}
		out[strings.ToLower(a.URL)] = &github.GithubReviewAsk{URL: prs[i].URL, Event: a.Event, Body: body}
	}
	return out, nil
}

// postedIDs checks the drafts a post names: some, or a review asked without any, at most
// reviewMaxPosted, each once.
func postedIDs(ids []string, asks int) error {
	switch {
	case len(ids) == 0 && asks == 0:
		return errors.New("pick the drafts to post, or a review to submit")
	case len(ids) > reviewMaxPosted:
		return fmt.Errorf("pick at most %d drafts", reviewMaxPosted)
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			return fmt.Errorf("draft %.40q is picked twice", id)
		}
		seen[id] = true
	}
	return nil
}

// notPostable says why a draft picked cannot go to GitHub: it is on a capture or a doc, on a file of
// no PR's tree, or no draft of the space any more.
func notPostable(id string, other map[string]ReviewComment) error {
	c, ok := other[id]
	switch {
	case !ok:
		return fmt.Errorf("comment %.40q is no draft of this space any more: it was posted, sent or deleted meanwhile", id)
	case !c.isLines():
		return fmt.Errorf("comment %s is on a capture or a document: only comments on code go to GitHub", id)
	}
	return fmt.Errorf("comment %s is on %s, in no pull request's tree of this space", id, c.File)
}

// diffSpan is a run of lines a hunk shows on a side of the diff, first to last.
type diffSpan struct{ start, end int }

// fileHunks are the runs of lines a file's diff shows on each side.
type fileHunks struct{ old, new []diffSpan }

// patchHunks are the runs of lines each side of a patch shows, by its hunks' headers.
func patchHunks(patch string) fileHunks {
	var h fileHunks
	for line := range strings.SplitSeq(patch, "\n") {
		m := hunkHeadRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		num := func(s string, empty int) int {
			if s == "" {
				return empty
			}
			n, _ := strconv.Atoi(s)
			return n
		}
		if oldFrom, oldN := num(m[1], 0), num(m[2], 1); oldN > 0 {
			h.old = append(h.old, diffSpan{oldFrom, oldFrom + oldN - 1})
		}
		if newFrom, newN := num(m[3], 0), num(m[4], 1); newN > 0 {
			h.new = append(h.new, diffSpan{newFrom, newFrom + newN - 1})
		}
	}
	return h
}

// placeLine places a draft on GitHub's diff of its PR: its file's hunks on its side (new: RIGHT, old:
// LEFT) that hold its last line, else its first, its lines cut to that hunk; false when no hunk holds
// either, or the PR's diff has no such file.
func placeLine(c ReviewComment, inRepo string, files map[string]fileHunks) (ghReviewLine, bool) {
	f, ok := files[inRepo]
	if !ok {
		return ghReviewLine{}, false
	}
	side, spans := ghSideRight, f.new
	if c.Side == github.SideOld {
		side, spans = ghSideLeft, f.old
	}
	holding := func(n int) (diffSpan, bool) {
		i := slices.IndexFunc(spans, func(s diffSpan) bool { return s.start <= n && n <= s.end })
		if i < 0 {
			return diffSpan{}, false
		}
		return spans[i], true
	}
	start, end := c.Start, c.End
	if h, ok := holding(end); ok {
		start = max(start, h.start)
	} else if h, ok := holding(start); ok {
		end = min(end, h.end)
	} else {
		return ghReviewLine{}, false
	}
	line := ghReviewLine{Path: inRepo, Line: end, Side: side, Body: c.Body}
	if start < end {
		line.StartLine, line.StartSide = start, side
	}
	return line, true
}

// foldedBody is a review's body with the drafts on lines outside the PR's diff folded into it, each a
// quoted `path:line` item under the reviewer's own words.
func foldedBody(body string, folds []ReviewComment) string {
	if len(folds) == 0 {
		return body
	}
	parts := []string{}
	if body != "" {
		parts = append(parts, body, "")
	}
	parts = append(parts, "**On lines outside this pull request's diff:**", "")
	for _, c := range folds {
		where := c.File + ":" + strconv.Itoa(c.Start)
		if c.End > c.Start {
			where += "-" + strconv.Itoa(c.End)
		}
		item := "- `" + where + "`"
		if c.Side == github.SideOld {
			item += " (before the change)"
		}
		parts = append(parts, item, "")
		for line := range strings.SplitSeq(github.FeedbackLineEnds.Replace(c.Body), "\n") {
			parts = append(parts, strings.TrimRight("  > "+line, " "))
		}
		parts = append(parts, "")
	}
	return strings.TrimRight(strings.Join(parts, "\n"), "\n")
}

// markPosted resolves the drafts a review posted, keeping its address with them; a draft no more a
// draft meanwhile is left as it is.
func (rv *Reviews) markPosted(ws string, posted []ReviewComment, reviewURL string) {
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	r := rv.load(ws)
	if r == nil || len(posted) == 0 {
		return
	}
	next, now := r.clone(), rv.stamp()
	for _, c := range posted {
		if i := next.comment(c.ID); i >= 0 && next.Comments[i].Status == ReviewDraft && next.Comments[i].Round == 0 {
			x := &next.Comments[i]
			x.Status, x.GitHub, x.Updated = ReviewResolved, reviewURL, now
		}
	}
	if err := rv.Put(next); err != nil {
		slog.Warn("cannot keep the drafts posted to GitHub resolved", "workspace", ws, "error", err)
	}
}

// planReviews plans the reviews of prs, each with its drafts of byPR (planReview), all at once, in
// their order.
func planReviews(ctx context.Context, p *github.PROps, prs []config.AskspaceReviewPR, byPR map[string][]spaceDraft) []githubPRPlan {
	out := make([]githubPRPlan, len(prs))
	var wg sync.WaitGroup
	for i, pr := range prs {
		wg.Go(func() { out[i] = planReview(ctx, p, pr, byPR[pr.URL]) })
	}
	wg.Wait()
	return out
}

// postReview posts a PR's review as planned, with ask's event and body: refused for a PR that cannot
// take it (its plan's error, a head moved), for the user's own PR an approval or a request for
// changes, for a review that comments or requests changes with neither a body nor a comment, and for
// a request for changes without the reviewer's own words (GitHub needs them); else through the write
// gate (PROps.write), answering its review's address. An empty body is left out of the post: the
// comments and the event go alone, with no summary comment.
func postReview(ctx context.Context, p *github.PROps, plan githubPRPlan, ask github.GithubReviewAsk) github.GithubPosted {
	res := github.GithubPosted{URL: plan.URL, Event: ask.Event, Posted: len(plan.lines), Folded: len(plan.folds)}
	fail := func(err string) github.GithubPosted { res.Error, res.Posted, res.Folded = err, 0, 0; return res }
	target, err := github.ReviewTarget(plan.pr)
	if err != nil {
		return fail(err.Error())
	}
	body := foldedBody(ask.Body, plan.folds)
	switch words := github.GHReviewWords[ask.Event]; {
	case plan.Error != "":
		return fail(plan.Error)
	case plan.Moved != "":
		return fail(fmt.Sprintf("%s's head moved since the space took it (%s, now %s): the space must be brought up to date first; open the review space again",
			target.Name(), github.ShortSHA(plan.Head), github.ShortSHA(plan.Moved)))
	case plan.Own && words.Own != "":
		return fail(fmt.Sprintf("GitHub does not let you %s your own pull request", words.Own))
	case ask.Event != "approve" && body == "" && len(plan.lines) == 0:
		return fail("write the review's body: a review that comments or requests changes needs words or comments")
	case ask.Event == "request_changes" && ask.Body == "":
		return fail("request changes needs a summary on GitHub: write the review's body")
	case len(body) > github.MaxGitHubText:
		return fail(fmt.Sprintf("the review's body is %d bytes with the drafts folded into it, at most %d: post fewer at once", len(body), github.MaxGitHubText))
	}
	post := ghReviewPost{CommitID: plan.Head, Event: github.GHReviewEvents[ask.Event], Body: body, Comments: textx.OrEmpty(plan.lines)}
	data, err := json.Marshal(post)
	if err != nil {
		return fail(err.Error())
	}
	args := []string{"api", "--method", "POST", "repos/" + target.Repo + "/pulls/" + strconv.FormatInt(target.Number, 10) + "/reviews", "--input", "-"}
	out, failed := p.Write(ctx, "review", target.Repo, plan.URL, args, string(data))
	if failed != nil {
		return fail(failed.Text)
	}
	res.OK, res.ReviewURL = true, plan.URL
	var a struct {
		HTMLURL string `json:"html_url"`
	}
	if json.Unmarshal(out.Stdout, &a) == nil && strings.HasPrefix(a.HTMLURL, "https://") {
		res.ReviewURL = a.HTMLURL
	}
	return res
}

// ReviewSpacePR maps a review space's workspace-relative file path ("api-175/pkg/x.go") to its PR: the
// marker's entry whose worktree holds it, and the file's path in the repo, with slashes
// ("pkg/x.go"). An absolute path inside root is taken too. ok is false for a root that is no review
// space of spaces, a path outside every PR's worktree, or the worktree's folder itself.
func ReviewSpacePR(spaces, root, file string) (pr config.AskspaceReviewPR, inRepo string, ok bool) {
	m, isSpace := spacespkg.AskspaceRoot(spaces, root)
	if !isSpace || m.Kind != spacespkg.AskspaceKindReview {
		return config.AskspaceReviewPR{}, "", false
	}
	if filepath.IsAbs(file) {
		rel, err := filepath.Rel(root, file)
		if err != nil {
			return config.AskspaceReviewPR{}, "", false
		}
		file = rel
	}
	clean := path.Clean(filepath.ToSlash(file))
	dir, rest, cut := strings.Cut(clean, "/")
	if !cut || rest == "" || dir == ".." || strings.HasPrefix(clean, "/") {
		return config.AskspaceReviewPR{}, "", false
	}
	i := slices.IndexFunc(m.PRs, func(p config.AskspaceReviewPR) bool { return p.Dir == dir })
	if i < 0 {
		return config.AskspaceReviewPR{}, "", false
	}
	return m.PRs[i], rest, true
}
