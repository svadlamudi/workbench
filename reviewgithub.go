//go:build darwin || linux

package main

// reviewgithub.go: a review space's draft comments posted to GitHub, one review per pull request,
// registered with the review routes (reviews.go). In a review space, <spaces_dir>/review-<key> with a
// worktree per PR of others' (reviewSpacePR), the review's drafts on lines of code (round 0, status
// draft) are the reviewer's draft review comments, each of the PR whose worktree holds its file.
//   - GET /api/reviews/github?workspace= tells what posting them would do, for Submit to GitHub…:
//     {workspace, key, prs: [{url, repo, number, title, dir, own, head, moved?, error?, inline,
//     folded}]}, each PR with drafts in the space's order: whether it is the user's own (GitHub
//     refuses their approval of it, or a request for changes on it), the head its tree is at and
//     GitHub's when it moved since, why its review cannot go (GitHub not read, the PR closed), and
//     the ids of its drafts that go inline and of those folded into the review's body.
//   - POST /api/reviews/github {workspace, ids, reviews?: [{url, event, body?}]} posts the drafts of
//     ids, grouped by PR, as one review per PR: REST POST repos/{o}/{r}/pulls/{n}/reviews with
//     commit_id the tree's head, the event (comment, approve or request_changes, as reviews names it
//     for the PR, else comment), its body, and a comment per draft on its lines of the side it is on
//     (new: RIGHT, old: LEFT; start_line for several). A draft on lines GitHub's diff of the PR does
//     not show (its files' patches, read first), which GitHub would refuse, goes into the review's
//     body as a quoted `path:line` item instead; one whose lines run past the hunk that holds its
//     last line, or else its first, is cut to that hunk. reviews may name a PR of the space with no
//     draft picked, whose review goes without comments (an approval, say). Each PR goes on its own:
//     one refused or failing leaves the others to go. A PR whose head moved since the tree's is
//     refused, to be brought up to date first, as are one closed, an approval of the user's own PR or
//     a request for changes on it, and a review that comments or requests changes with neither a body
//     nor a comment. A draft posted is resolved in Workbench, the review's address kept with it
//     (github), so that it leaves the drafts and no round to an agent carries it. It answers {workspace,
//     results: [{url, ok, review_url?, event, posted, folded, error?}]} in the space's order, 200
//     whatever became of each PR. A review posted with comments reacts to the Slack messages the
//     review board read its PR from (reviewslack.go).
//
// Both answer 400 {error} outside a review space and, the POST, for ids that are no drafts on code of
// the space's PRs, a review of a PR the space lacks or of an event GitHub has no word for; 409
// {error} while the space's drafts are being posted already; 503 {error} while GitHub is off
// (errGitHubOff). The reads are read-only gh api calls through the PR routes' runner and slots; the
// review goes through the GitHub write gate (prOps.write: a repo Workbench knows or of the space,
// gh with exec arguments, the review's JSON on its stdin, no prompt), which then forgets what it kept
// of the PR and has the inbox read GitHub again.

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// reviewMaxPosted is how many drafts one post names.
const reviewMaxPosted = reviewMaxComments

// GitHub's events of a review, by the words the review routes take for them (ghReviewFlags).
var ghReviewEvents = map[string]string{"comment": "COMMENT", "approve": "APPROVE", "request_changes": "REQUEST_CHANGES"}

// GitHub's sides of a diff, where a review comment is.
const (
	ghSideRight = "RIGHT"
	ghSideLeft  = "LEFT"
)

// hunkHeadRe is a hunk's header in a patch GitHub gives of a file: its lines on the old side, from and
// how many, then on the new.
var hunkHeadRe = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)

// githubReviewAsk is the review a post asks for a PR: its event and body.
type githubReviewAsk struct {
	URL   string `json:"url"`
	Event string `json:"event"`
	Body  string `json:"body"`
}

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

	lines  []ghReviewLine   // the inline comments
	folds  []reviewComment  // the drafts folded, their files within the repo
	drafts []reviewComment  // every draft it posts
	pr     askspaceReviewPR // as the space's marker has it
}

// githubPlanView is GET /api/reviews/github's answer.
type githubPlanView struct {
	Workspace string         `json:"workspace"`
	Key       string         `json:"key"`
	PRs       []githubPRPlan `json:"prs"`
}

// githubPosted is how a PR's review went.
type githubPosted struct {
	URL       string `json:"url"`
	OK        bool   `json:"ok"`
	ReviewURL string `json:"review_url,omitempty"`
	Event     string `json:"event"`
	Posted    int    `json:"posted"` // drafts posted inline
	Folded    int    `json:"folded"` // drafts folded into the body
	Error     string `json:"error,omitempty"`
}

// githubPostAnswer is POST /api/reviews/github's answer.
type githubPostAnswer struct {
	Workspace string         `json:"workspace"`
	Results   []githubPosted `json:"results"`
}

// spaceDraft is a draft of a review space, on lines of code of one of its PRs.
type spaceDraft struct {
	c      reviewComment
	pr     askspaceReviewPR
	inRepo string // its file within the PR's repo, with slashes
}

// reviewSpace checks a review route's workspace for posting to GitHub: a review space, with its key and
// PRs; the PR routes, through which gh runs; GitHub on. Else it answers.
func (rv *reviews) reviewSpace(w http.ResponseWriter, ws string) (key string, prs []askspaceReviewPR, p *prOps, ok bool) {
	key, prs, ok = reviewSpacePRs(rv.s.cfg.spacesDir(), ws)
	o := rv.ops()
	switch {
	case !ok:
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%s is no review space: drafts go to GitHub from a review space", ws))
	case !rv.s.cfg.githubOn():
		httpErr(w, http.StatusServiceUnavailable, errGitHubOff)
	case o == nil:
		httpErr(w, http.StatusServiceUnavailable, errors.New("the ticket routes are off"))
	default:
		return key, prs, o.prs, true
	}
	return "", nil, nil, false
}

// spaceDrafts are the drafts of a review space's review on lines of code, each with its PR (by the
// worktree that holds its file), and the drafts of other kinds or of no PR's tree.
func (rv *reviews) spaceDrafts(ws string) (drafts map[string]spaceDraft, other map[string]reviewComment) {
	drafts, other = map[string]spaceDraft{}, map[string]reviewComment{}
	rv.mu.Lock()
	r := rv.load(ws)
	var cs []reviewComment
	if r != nil {
		cs = slices.Clone(r.Comments)
	}
	rv.mu.Unlock()
	for _, c := range cs {
		if c.Status != reviewDraft || c.Round != 0 {
			continue
		}
		if pr, inRepo, ok := reviewSpacePR(rv.s.cfg.spacesDir(), ws, c.File); ok && c.isLines() {
			drafts[c.ID] = spaceDraft{c: c, pr: pr, inRepo: inRepo}
		} else {
			other[c.ID] = c
		}
	}
	return drafts, other
}

// handleGitHubPlan is GET /api/reviews/github: what posting the space's drafts would do, by PR.
func (rv *reviews) handleGitHubPlan(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	key, prs, p, ok := rv.reviewSpace(w, ws)
	if !ok {
		return
	}
	drafts, _ := rv.spaceDrafts(ws)
	byPR := map[string][]spaceDraft{}
	for _, d := range drafts {
		byPR[d.pr.URL] = append(byPR[d.pr.URL], d)
	}
	var with []askspaceReviewPR
	for _, pr := range prs {
		if len(byPR[pr.URL]) > 0 {
			with = append(with, pr)
		}
	}
	writeJSON(w, githubPlanView{Workspace: ws, Key: key, PRs: p.planReviews(r.Context(), with, byPR)})
}

// handleGitHubPost is POST /api/reviews/github: the drafts picked posted as a review per PR.
func (rv *reviews) handleGitHubPost(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
	if !ok {
		return
	}
	_, prs, p, ok := rv.reviewSpace(w, ws)
	if !ok {
		return
	}
	asks, err := githubAsks(req.Reviews, prs)
	if err == nil {
		err = postedIDs(req.IDs, len(asks))
	}
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if !rv.claim(ws) {
		httpErr(w, http.StatusConflict, errors.New("this space's drafts are being posted to GitHub already"))
		return
	}
	defer rv.release(ws)
	drafts, other := rv.spaceDrafts(ws)
	byPR := map[string][]spaceDraft{}
	for _, id := range req.IDs {
		d, ok := drafts[id]
		if !ok {
			httpErr(w, http.StatusBadRequest, notPostable(id, other))
			return
		}
		byPR[d.pr.URL] = append(byPR[d.pr.URL], d)
	}
	var going []askspaceReviewPR
	for _, pr := range prs {
		if len(byPR[pr.URL]) > 0 || asks[strings.ToLower(pr.URL)] != nil {
			going = append(going, pr)
		}
	}
	ctx := tabContext(r, ws)
	plans := p.planReviews(ctx, going, byPR)
	out := githubPostAnswer{Workspace: ws, Results: make([]githubPosted, len(plans))}
	for i, plan := range plans {
		ask := githubReviewAsk{URL: plan.URL, Event: "comment"}
		if a := asks[strings.ToLower(plan.URL)]; a != nil {
			ask = *a
		}
		res := p.postReview(ctx, plan, ask)
		if res.OK {
			rv.markPosted(ws, plan.drafts, res.ReviewURL)
		}
		out.Results[i] = res
	}
	slackOf(rv.s).noteReviews(out.Results, asks)
	writeJSON(w, out)
}

// githubAsks checks the reviews a post asks for, by the PR's address in lower case: each of a PR of
// the space, once, of an event GitHub has, its body text of at most maxGitHubText bytes.
func githubAsks(asks []githubReviewAsk, prs []askspaceReviewPR) (map[string]*githubReviewAsk, error) {
	if len(asks) > len(prs) {
		return nil, fmt.Errorf("%d reviews for the space's %d pull requests", len(asks), len(prs))
	}
	out := map[string]*githubReviewAsk{}
	for _, a := range asks {
		i := slices.IndexFunc(prs, func(pr askspaceReviewPR) bool { return strings.EqualFold(pr.URL, a.URL) })
		switch {
		case i < 0:
			return nil, fmt.Errorf("%.200q is not a pull request of this space", a.URL)
		case out[strings.ToLower(a.URL)] != nil:
			return nil, fmt.Errorf("%s is asked a review twice", a.URL)
		case ghReviewEvents[a.Event] == "":
			return nil, fmt.Errorf("event %q is not one of %s", a.Event, strings.Join(slices.Sorted(maps.Keys(ghReviewEvents)), ", "))
		}
		body, err := reviewText(a.Body, "review's body", maxGitHubText)
		if err != nil {
			return nil, err
		}
		out[strings.ToLower(a.URL)] = &githubReviewAsk{URL: prs[i].URL, Event: a.Event, Body: body}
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
func notPostable(id string, other map[string]reviewComment) error {
	c, ok := other[id]
	switch {
	case !ok:
		return fmt.Errorf("comment %.40q is no draft of this space any more: it was posted, sent or deleted meanwhile", id)
	case !c.isLines():
		return fmt.Errorf("comment %s is on a capture or a document: only comments on code go to GitHub", id)
	}
	return fmt.Errorf("comment %s is on %s, in no pull request's tree of this space", id, c.File)
}

// planReviews plans the reviews of prs, each with its drafts of byPR (planReview), all at once, in
// their order.
func (p *prOps) planReviews(ctx context.Context, prs []askspaceReviewPR, byPR map[string][]spaceDraft) []githubPRPlan {
	out := make([]githubPRPlan, len(prs))
	var wg sync.WaitGroup
	for i, pr := range prs {
		wg.Go(func() { out[i] = p.planReview(ctx, pr, byPR[pr.URL]) })
	}
	wg.Wait()
	return out
}

// planReview reads what GitHub has of a PR of a review space and plans its review with drafts: its
// row (whose it is), its head and state (REST pulls/{n}), and, for drafts to place, its files'
// patches (pulls/{n}/files), each draft inline on a hunk of its side (placeLine) or folded.
func (p *prOps) planReview(ctx context.Context, pr askspaceReviewPR, drafts []spaceDraft) githubPRPlan {
	slices.SortFunc(drafts, func(a, b spaceDraft) int { return byPlace(a.c, b.c) })
	plan := githubPRPlan{URL: pr.URL, Repo: pr.Repo, Number: pr.Number, Title: pr.Title, Dir: pr.Dir, Head: pr.Head, Inline: []string{}, Folded: []string{}, pr: pr}
	for _, d := range drafts {
		plan.drafts = append(plan.drafts, d.c)
	}
	target, err := reviewTarget(pr)
	if err != nil {
		plan.Error = err.Error()
		return plan
	}
	plan.Repo = target.repo
	if row := p.get(ctx, pr.URL, false); row.Error == "" {
		plan.Own, plan.Title = row.ViewerDidAuthor, cmp.Or(pr.Title, row.Title)
	}
	head, state, err := p.prHead(target)
	switch {
	case err != nil:
		plan.Error = fmt.Sprintf("%s could not be read from GitHub: %s", target.name(), err)
		return plan
	case state != "open":
		plan.Error = fmt.Sprintf("%s is %s: only an open pull request takes a review", target.name(), state)
		return plan
	case pr.Head == "":
		plan.Error = fmt.Sprintf("the space records no head of %s: open the review space again", target.name())
		return plan
	case !strings.EqualFold(head, pr.Head):
		plan.Moved = head
	}
	if len(drafts) == 0 {
		return plan
	}
	files, err := p.prPatches(target)
	if err != nil {
		plan.Error = fmt.Sprintf("the diff of %s could not be read from GitHub: %s", target.name(), err)
		return plan
	}
	for _, d := range drafts {
		if line, ok := placeLine(d.c, d.inRepo, files); ok {
			plan.lines, plan.Inline = append(plan.lines, line), append(plan.Inline, d.c.ID)
			continue
		}
		f := d.c
		f.File = d.inRepo
		plan.folds, plan.Folded = append(plan.folds, f), append(plan.Folded, d.c.ID)
	}
	return plan
}

// reviewTarget is a review space's PR as the GitHub writes name one: on github.com, of OWNER/NAME.
func reviewTarget(pr askspaceReviewPR) (ghTarget, error) {
	if !validPRURL(pr.URL) {
		return ghTarget{}, fmt.Errorf("%.200q is not a pull request's address", pr.URL)
	}
	host, owner, repo, number := prParts(pr.URL)
	if host != inboxHost {
		return ghTarget{}, fmt.Errorf("%s is not on %s: Workbench posts reviews there alone", pr.URL, inboxHost)
	}
	t := ghTarget{repo: owner + "/" + repo, number: int64(number)}
	if _, err := ghRepo(t.repo); err != nil {
		return ghTarget{}, err
	}
	return t, nil
}

// ghRead runs a read-only gh command in a PR slot, through the PR routes' runner and timeout, and
// answers what it printed, or why it failed in gh's words.
func (p *prOps) ghRead(args ...string) ([]byte, error) {
	p.slots <- struct{}{}
	defer func() { <-p.slots }()
	ctx, cancel := context.WithTimeout(context.Background(), p.timeout)
	defer cancel()
	stdout, stderr, err := p.run(ctx, append([]string{"gh"}, args...))
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Errorf("gh timed out after %s", p.timeout)
	case err != nil:
		return nil, errors.New(ghFailure(inboxHost, errNoGHAnswer, stderr, err))
	}
	return stdout, nil
}

// prHead reads a PR's head commit and state from GitHub: open, closed or merged.
func (p *prOps) prHead(pr ghTarget) (head, state string, err error) {
	out, err := p.ghRead("api", "repos/"+pr.repo+"/pulls/"+strconv.FormatInt(pr.number, 10))
	if err != nil {
		return "", "", err
	}
	var a struct {
		State  string `json:"state"`
		Merged bool   `json:"merged"`
		Head   struct {
			SHA string `json:"sha"`
		} `json:"head"`
	}
	if err := json.Unmarshal(out, &a); err != nil || a.Head.SHA == "" {
		return "", "", errors.New("GitHub's answer names no head")
	}
	state = strings.ToLower(a.State)
	if a.Merged {
		state = "merged"
	}
	return a.Head.SHA, state, nil
}

// diffSpan is a run of lines a hunk shows on a side of the diff, first to last.
type diffSpan struct{ start, end int }

// fileHunks are the runs of lines a file's diff shows on each side.
type fileHunks struct{ old, new []diffSpan }

// prPatches reads a PR's files from GitHub, every page, and the hunks of each file's patch, by its
// path; a file GitHub gives no patch of (a binary, a patch too large) has none.
func (p *prOps) prPatches(pr ghTarget) (map[string]fileHunks, error) {
	out, err := p.ghRead("api", "--paginate", "repos/"+pr.repo+"/pulls/"+strconv.FormatInt(pr.number, 10)+"/files?per_page=100")
	if err != nil {
		return nil, err
	}
	files := map[string]fileHunks{}
	dec := json.NewDecoder(strings.NewReader(string(out)))
	for {
		var page []struct {
			Filename string `json:"filename"`
			Patch    string `json:"patch"`
		}
		if err := dec.Decode(&page); errors.Is(err, io.EOF) {
			return files, nil
		} else if err != nil {
			return nil, fmt.Errorf("GitHub's list of files does not parse: %w", err)
		}
		for _, f := range page {
			files[f.Filename] = patchHunks(f.Patch)
		}
	}
}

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
func placeLine(c reviewComment, inRepo string, files map[string]fileHunks) (ghReviewLine, bool) {
	f, ok := files[inRepo]
	if !ok {
		return ghReviewLine{}, false
	}
	side, spans := ghSideRight, f.new
	if c.Side == sideOld {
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
func foldedBody(body string, folds []reviewComment) string {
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
		if c.Side == sideOld {
			item += " (before the change)"
		}
		parts = append(parts, item, "")
		for line := range strings.SplitSeq(feedbackLineEnds.Replace(c.Body), "\n") {
			parts = append(parts, strings.TrimRight("  > "+line, " "))
		}
		parts = append(parts, "")
	}
	return strings.TrimRight(strings.Join(parts, "\n"), "\n")
}

// postReview posts a PR's review as planned, with ask's event and body: refused for a PR that cannot
// take it (its plan's error, a head moved), for the user's own PR an approval or a request for
// changes, and for a review that comments or requests changes with neither a body nor a comment;
// else through the write gate (prOps.write), answering its review's address.
func (p *prOps) postReview(ctx context.Context, plan githubPRPlan, ask githubReviewAsk) githubPosted {
	res := githubPosted{URL: plan.URL, Event: ask.Event, Posted: len(plan.lines), Folded: len(plan.folds)}
	fail := func(err string) githubPosted { res.Error, res.Posted, res.Folded = err, 0, 0; return res }
	target, err := reviewTarget(plan.pr)
	if err != nil {
		return fail(err.Error())
	}
	body := foldedBody(ask.Body, plan.folds)
	switch words := ghReviewWords[ask.Event]; {
	case plan.Error != "":
		return fail(plan.Error)
	case plan.Moved != "":
		return fail(fmt.Sprintf("%s's head moved since the space took it (%s, now %s): the space must be brought up to date first; open the review space again",
			target.name(), shortSHA(plan.Head), shortSHA(plan.Moved)))
	case plan.Own && words.own != "":
		return fail(fmt.Sprintf("GitHub does not let you %s your own pull request", words.own))
	case ask.Event != "approve" && body == "" && len(plan.lines) == 0:
		return fail("write the review's body: a review that comments or requests changes needs words or comments")
	case len(body) > maxGitHubText:
		return fail(fmt.Sprintf("the review's body is %d bytes with the drafts folded into it, at most %d: post fewer at once", len(body), maxGitHubText))
	}
	post := ghReviewPost{CommitID: plan.Head, Event: ghReviewEvents[ask.Event], Body: body, Comments: orEmpty(plan.lines)}
	data, err := json.Marshal(post)
	if err != nil {
		return fail(err.Error())
	}
	args := []string{"api", "--method", "POST", "repos/" + target.repo + "/pulls/" + strconv.FormatInt(target.number, 10) + "/reviews", "--input", "-"}
	out, failed := p.write(ctx, "review", target.repo, plan.URL, args, string(data))
	if failed != nil {
		return fail(failed.text)
	}
	res.OK, res.ReviewURL = true, plan.URL
	var a struct {
		HTMLURL string `json:"html_url"`
	}
	if json.Unmarshal(out.stdout, &a) == nil && strings.HasPrefix(a.HTMLURL, "https://") {
		res.ReviewURL = a.HTMLURL
	}
	return res
}

// shortSHA is a commit's id as people read it, its first 7 characters.
func shortSHA(sha string) string { return sha[:min(len(sha), 7)] }

// markPosted resolves the drafts a review posted, keeping its address with them; a draft no more a
// draft meanwhile is left as it is.
func (rv *reviews) markPosted(ws string, posted []reviewComment, reviewURL string) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	r := rv.load(ws)
	if r == nil || len(posted) == 0 {
		return
	}
	next, now := r.clone(), rv.stamp()
	for _, c := range posted {
		if i := next.comment(c.ID); i >= 0 && next.Comments[i].Status == reviewDraft && next.Comments[i].Round == 0 {
			x := &next.Comments[i]
			x.Status, x.GitHub, x.Updated = reviewResolved, reviewURL, now
		}
	}
	if err := rv.put(next); err != nil {
		slog.Warn("cannot keep the drafts posted to GitHub resolved", "workspace", ws, "error", err)
	}
}
