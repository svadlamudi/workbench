//go:build darwin || linux

package review

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
)

// The re-review of a review space (FR04-FR05, FX02):
//   - every review POST /api/reviews/github posts is kept as a PublishRecord (Review.Published): the
//     PR, its event, the head it was posted on and the drafts it carried, inline or folded;
//   - GET /api/reviews/rereview?workspace= joins each published draft with its GitHub thread (the PR
//     feedback kept), the author's replies since, whether the PR was pushed since, the agent's check
//     and yours;
//   - POST /api/reviews/checks {workspace, author?, checks: [{id, verdict, note}]} keeps an agent's
//     check of published drafts (`workbench review --checks <file>`);
//   - POST /api/reviews/comments/checked {workspace, id, checked} keeps yours;
//   - POST /api/reviews/verdicts {workspace, author?, verdicts: [{url, event, body}]} keeps the
//     reviewer's suggested verdict and summary per PR, which the publish page starts from
//     (`workbench review --verdicts <file>`);
//   - POST /api/reviews/rereview/note {workspace, author?, url?, text} keeps the reviewer's re-review
//     note with the last review posted (`workbench review --rereview-note <file>`);
//   - GET /api/reviews/rereview/changes?workspace=&review=N says what changed in the PRs since review
//     N, read from the worktrees as they are (rereviewchanges.go);
//   - GET /api/reviews/outdated?workspace= suggests a new line for each outdated draft, and POST
//     /api/reviews/comments/move {workspace, id, line} anchors it there, a draft again.

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerRereview) }

// The verdicts an agent's check takes.
var checkVerdicts = map[string]bool{"fixed": true, "not-fixed": true, "answered": true, "unclear": true}

// PublishRecord is a review posted to GitHub from a review space.
type PublishRecord struct {
	At        time.Time   `json:"at"`
	URL       string      `json:"url"`
	Event     string      `json:"event"`
	Head      string      `json:"head"`
	ReviewURL string      `json:"reviewURL,omitempty"`
	Inline    []string    `json:"inline,omitempty"`
	Folded    []string    `json:"folded,omitempty"`
	Note      *ReviewNote `json:"note,omitempty"` // the reviewer's re-review note on what came of it (POST /api/reviews/rereview/note)
}

// maxReviewNote bounds a re-review note's text.
const maxReviewNote = 64 << 10

// ReviewNote is the reviewer's re-review note of a review posted: one Markdown text, who wrote it
// and when, as a round keeps its hand-off note (RoundOutcome).
type ReviewNote struct {
	Text    string        `json:"text"`
	By      string        `json:"by,omitempty"`
	At      time.Time     `json:"at"`
	Summary string        `json:"summary,omitempty"` // the head's one line (splitOutcomeHead)
	Commits string        `json:"commits,omitempty"` // the commits it covers, as the reviewer names them
	Results []RoundResult `json:"results,omitempty"` // the checks the reviewer ran
}

// noteRequest is POST /api/reviews/rereview/note's body: the note of the last review posted to the
// PR url, or with no url of the last review posted at all.
type noteRequest struct {
	Workspace string `json:"workspace"`
	Author    string `json:"author"`
	URL       string `json:"url"`
	Text      string `json:"text"`
}

// handleNote is POST /api/reviews/rereview/note: the reviewer's re-review note of a review posted.
func (rv *Reviews) handleNote(w http.ResponseWriter, r *http.Request) {
	var req noteRequest
	ws, ok := rv.decodeBody(w, r, &req, func() string { return req.Workspace })
	if !ok {
		return
	}
	text, head, err := splitOutcomeHead(strings.TrimSpace(req.Text))
	var results []RoundResult
	if err == nil {
		results, err = cleanResults(head.Results)
	}
	if err == nil {
		err = reviewAuthor(req.Author)
	}
	switch {
	case err != nil:
	case text == "" && head.Summary == "":
		err = errors.New("the note is empty")
	case len(text) > maxReviewNote:
		err = fmt.Errorf("the note is %d bytes, more than %d", len(text), maxReviewNote)
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	var kept PublishRecord
	err = rv.updateChecks(ws, func(rev *Review, now time.Time) error {
		at := -1
		for i, rec := range rev.Published {
			if req.URL == "" || strings.EqualFold(rec.URL, req.URL) {
				at = i
			}
		}
		if at < 0 {
			return errors.New("no review was posted to GitHub from this space yet")
		}
		rev.Published[at].Note = &ReviewNote{Text: text, By: req.Author, At: now, Summary: head.Summary, Commits: head.Commits, Results: results}
		kept = rev.Published[at]
		return nil
	})
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"workspace": ws, "published": kept})
}

// ThreadCheck is what was checked of a published draft: the agent's verdict and note, and yours.
type ThreadCheck struct {
	Agent     string    `json:"agent,omitempty"`
	AgentNote string    `json:"agentNote,omitempty"`
	AgentBy   string    `json:"agentBy,omitempty"`
	AgentAt   time.Time `json:"agentAt,omitzero"`
	Mine      bool      `json:"mine,omitempty"`
	MineAt    time.Time `json:"mineAt,omitzero"`
}

// rereviewThread is a published draft as GET /api/reviews/rereview answers it.
type rereviewThread struct {
	ID         string           `json:"id"`
	PR         string           `json:"pr"`
	File       string           `json:"file"`
	Line       int              `json:"line"`
	Body       string           `json:"body"`
	Severity   string           `json:"severity,omitempty"`
	Folded     bool             `json:"folded,omitempty"`
	Thread     string           `json:"thread,omitempty"`
	ThreadURL  string           `json:"threadURL,omitempty"`
	Resolved   bool             `json:"resolved"`
	Outdated   bool             `json:"outdated"`
	Replies    []github.PRReply `json:"replies"`
	AgentCheck string           `json:"agentCheck,omitempty"`
	AgentNote  string           `json:"agentNote,omitempty"`
	MyCheck    bool             `json:"myCheck"`
}

// rereviewPR is a PR of the space since its last review.
type rereviewPR struct {
	URL      string `json:"url"`
	Event    string `json:"event,omitempty"` // the last review's; "" when none was posted
	Head     string `json:"head,omitempty"`  // the head it was posted on
	Now      string `json:"now,omitempty"`   // GitHub's head now
	State    string `json:"state,omitempty"`
	Pushed   bool   `json:"pushed"`
	Error    string `json:"error,omitempty"`
	Approved bool   `json:"approved"`
}

// rereviewView is GET /api/reviews/rereview's answer.
type rereviewView struct {
	Workspace string           `json:"workspace"`
	PRs       []rereviewPR     `json:"prs"`
	Threads   []rereviewThread `json:"threads"`
}

func registerRereview(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	of := func(h func(*Reviews, http.ResponseWriter, *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			v, ok := ReviewsBySrv.Load(s)
			if !ok {
				httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("the review routes are off"))
				return
			}
			rv := v.(*Reviews)
			rv.handle(func(w http.ResponseWriter, r *http.Request) { h(rv, w, r) })(w, r)
		}
	}
	mux.HandleFunc("GET /api/reviews/rereview", of((*Reviews).handleRereview))
	mux.HandleFunc("POST /api/reviews/checks", of((*Reviews).handleChecks))
	mux.HandleFunc("POST /api/reviews/comments/checked", of((*Reviews).handleChecked))
	mux.HandleFunc("GET /api/reviews/outdated", of((*Reviews).handleOutdated))
	mux.HandleFunc("POST /api/reviews/comments/move", of((*Reviews).handleMove))
	mux.HandleFunc("POST /api/reviews/verdicts", of((*Reviews).handleVerdicts))
	mux.HandleFunc("POST /api/reviews/rereview/note", of((*Reviews).handleNote))
	mux.HandleFunc("GET /api/reviews/rereview/changes", of((*Reviews).handleRereviewChanges))
}

// recordPublish keeps a review posted: its plan's PR, head and drafts, the event and its address.
func (rv *Reviews) recordPublish(ws string, plan githubPRPlan, event, reviewURL string) {
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	r := rv.load(ws)
	if r == nil {
		r = &Review{Workspace: ws, Round: 1, Comments: []ReviewComment{}, Rounds: []ReviewRound{}, Edited: []string{}}
	}
	next := r.clone()
	rec := PublishRecord{At: rv.stamp(), URL: plan.URL, Event: event, Head: plan.Head, ReviewURL: reviewURL, Inline: slices.Clone(plan.Inline)}
	for _, c := range plan.folds {
		rec.Folded = append(rec.Folded, c.ID)
	}
	next.Published = append(slices.Clone(r.Published), rec)
	if err := rv.Put(next); err != nil {
		slog.Warn("cannot keep the review published", "workspace", ws, "error", err)
	}
}

// lastPublished is each PR's last review posted, by address in lower case.
func lastPublished(recs []PublishRecord) map[string]PublishRecord {
	out := map[string]PublishRecord{}
	for _, rec := range recs {
		out[strings.ToLower(rec.URL)] = rec
	}
	return out
}

// handleRereview is GET /api/reviews/rereview?workspace=&fresh=1: the PRs' heads (kept for
// prHeadTTL, fresh reading them again: after a write to GitHub) and the threads, read at once.
func (rv *Reviews) handleRereview(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	fresh, err := textx.BoolValue(r.URL.Query(), "fresh")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	_, prs, p, ok := rv.reviewSpace(w, ws)
	if !ok {
		return
	}
	rv.Mu.Lock()
	var review Review
	if cur := rv.load(ws); cur != nil {
		review = *cur.clone()
	}
	rv.Mu.Unlock()
	view := rereviewView{Workspace: ws, PRs: []rereviewPR{}, Threads: []rereviewThread{}}
	last := lastPublished(review.Published)
	view.PRs = make([]rereviewPR, len(prs))
	items := map[string][]github.PRItem{}
	var wg sync.WaitGroup
	for i, pr := range prs {
		wg.Go(func() { view.PRs[i] = rv.rereviewPROf(p, pr, last[strings.ToLower(pr.URL)], fresh) })
	}
	if len(review.Published) > 0 {
		wg.Go(func() {
			if fb, err := p.WorkspaceFeedback(github.TabContext(r, ws), ws, nil, false); err == nil {
				for _, f := range fb.PRs {
					items[strings.ToLower(f.URL)] = f.Items
				}
			}
		})
	}
	wg.Wait()
	if len(review.Published) == 0 {
		httpx.WriteJSON(w, view)
		return
	}
	for _, rec := range review.Published {
		threads := items[strings.ToLower(rec.URL)]
		for _, id := range slices.Concat(rec.Inline, rec.Folded) {
			i := review.comment(id)
			if i < 0 {
				continue
			}
			view.Threads = append(view.Threads, joinThread(review.Comments[i], rec, threads, review.Checks[id]))
		}
	}
	httpx.WriteJSON(w, view)
}

// rereviewPROf is a PR of the space as its last review left it and as GitHub has it now.
func (rv *Reviews) rereviewPROf(p *github.PROps, pr config.AskspaceReviewPR, rec PublishRecord, fresh bool) rereviewPR {
	out := rereviewPR{URL: pr.URL, Event: rec.Event, Head: cmp.Or(rec.Head, pr.Head), Approved: rec.Event == "approve"}
	target, err := github.ReviewTarget(pr)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	head, state, err := rv.prHead(p, target, fresh)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	out.Now, out.State = head, state
	out.Pushed = rec.Head != "" && !strings.EqualFold(head, rec.Head)
	return out
}

// joinThread joins a published draft with its thread on GitHub: yours, on its file, whose words start
// as the draft's; the replies of others since it was posted.
func joinThread(c ReviewComment, rec PublishRecord, threads []github.PRItem, check ThreadCheck) rereviewThread {
	t := rereviewThread{ID: c.ID, PR: rec.URL, File: c.File, Line: c.Start, Body: c.Body, Severity: c.Severity, Replies: []github.PRReply{},
		Folded: slices.Contains(rec.Folded, c.ID), AgentCheck: check.Agent, AgentNote: check.AgentNote, MyCheck: check.Mine}
	head := firstWords(c.Body)
	for _, it := range threads {
		if it.Kind != "thread" || !it.Mine || head == "" || !strings.HasPrefix(firstWords(it.Body), head) || !strings.HasSuffix(c.File, it.Path) {
			continue
		}
		t.Thread, t.ThreadURL, t.Resolved, t.Outdated = it.ID, it.URL, it.Resolved, it.Outdated
		for _, rp := range it.Replies {
			if !rp.Mine && rp.At >= rec.At.Format(time.RFC3339) {
				t.Replies = append(t.Replies, rp)
			}
		}
		break
	}
	return t
}

// firstWords is the start of a comment's words, white space folded, by which its thread is known.
func firstWords(body string) string {
	s := strings.Join(strings.Fields(body), " ")
	if len(s) > 60 {
		s = s[:60]
	}
	return s
}

// checksRequest is POST /api/reviews/checks's body.
type checksRequest struct {
	Workspace string `json:"workspace"`
	Author    string `json:"author"`
	Checks    []struct {
		ID      string `json:"id"`
		Verdict string `json:"verdict"`
		Note    string `json:"note"`
	} `json:"checks"`
}

// checkedRequest is POST /api/reviews/comments/checked's and /comments/move's body.
type checkedRequest struct {
	Workspace string `json:"workspace"`
	ID        string `json:"id"`
	Checked   bool   `json:"checked"`
	Line      int    `json:"line"`
}

// decodeBody reads a JSON body into v and checks its workspace.
func (rv *Reviews) decodeBody(w http.ResponseWriter, r *http.Request, v any, workspace func() string) (string, bool) {
	err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v)
	ws := ""
	if err == nil {
		ws, err = rv.workspace(workspace())
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return "", false
	}
	return ws, true
}

// handleChecks is POST /api/reviews/checks: an agent's verdict on the published drafts.
func (rv *Reviews) handleChecks(w http.ResponseWriter, r *http.Request) {
	var req checksRequest
	ws, ok := rv.decodeBody(w, r, &req, func() string { return req.Workspace })
	if !ok {
		return
	}
	if err := reviewAuthor(req.Author); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	for _, c := range req.Checks {
		if !checkVerdicts[c.Verdict] {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("verdict %q of %s is not one of fixed, not-fixed, answered, unclear", c.Verdict, c.ID))
			return
		}
	}
	err := rv.updateChecks(ws, func(rev *Review, now time.Time) error {
		for _, c := range req.Checks {
			if !rev.published(c.ID) {
				return fmt.Errorf("%s is no draft published to GitHub", c.ID)
			}
			ck := rev.Checks[c.ID]
			ck.Agent, ck.AgentNote, ck.AgentBy, ck.AgentAt = c.Verdict, strings.TrimSpace(c.Note), req.Author, now
			rev.Checks[c.ID] = ck
		}
		return nil
	})
	rv.answerChecks(w, ws, err)
}

// handleChecked is POST /api/reviews/comments/checked: you verified a published draft's thread.
func (rv *Reviews) handleChecked(w http.ResponseWriter, r *http.Request) {
	var req checkedRequest
	ws, ok := rv.decodeBody(w, r, &req, func() string { return req.Workspace })
	if !ok {
		return
	}
	err := rv.updateChecks(ws, func(rev *Review, now time.Time) error {
		if !rev.published(req.ID) {
			return fmt.Errorf("%s is no draft published to GitHub", req.ID)
		}
		ck := rev.Checks[req.ID]
		ck.Mine, ck.MineAt = req.Checked, now
		if !req.Checked {
			ck.MineAt = time.Time{}
		}
		rev.Checks[req.ID] = ck
		return nil
	})
	rv.answerChecks(w, ws, err)
}

func (rv *Reviews) answerChecks(w http.ResponseWriter, ws string, err error) {
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	checks := map[string]ThreadCheck{}
	if r := rv.load(ws); r != nil {
		checks = maps.Clone(r.Checks)
	}
	httpx.WriteJSON(w, map[string]any{"workspace": ws, "checks": checks})
}

// updateChecks changes a review's checks under its lock and keeps it.
func (rv *Reviews) updateChecks(ws string, change func(*Review, time.Time) error) error {
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	r := rv.load(ws)
	if r == nil {
		r = rv.Fresh(ws)
	}
	next := r.clone()
	if next.Checks == nil {
		next.Checks = map[string]ThreadCheck{}
	}
	if err := change(next, rv.stamp()); err != nil {
		return err
	}
	return rv.Put(next)
}

// published reports whether a review posted the draft id to GitHub.
func (r *Review) published(id string) bool {
	return slices.ContainsFunc(r.Published, func(rec PublishRecord) bool {
		return slices.Contains(rec.Inline, id) || slices.Contains(rec.Folded, id)
	})
}

// outdatedMove is an outdated draft and the line suggested for it on the code now.
type outdatedMove struct {
	ID   string `json:"id"`
	File string `json:"file"`
	Was  int    `json:"was"`
	Line int    `json:"line"` // 0 when no line is near
	Text string `json:"text"`
}

// handleOutdated is GET /api/reviews/outdated: a new line for each outdated draft.
func (rv *Reviews) handleOutdated(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	rv.Mu.Lock()
	var cs []ReviewComment
	if cur := rv.load(ws); cur != nil {
		cs = slices.Clone(cur.Comments)
	}
	rv.Mu.Unlock()
	out := []outdatedMove{}
	for _, c := range cs {
		if c.Status != ReviewOutdated || c.Round != 0 || !c.isLines() {
			continue
		}
		m := outdatedMove{ID: c.ID, File: c.File, Was: c.Start}
		if lines, ok := rv.sideLines(r.Context(), ws, c.File, c.Side, req.Base); ok {
			m.Line = nearestLike(lines, c.Start, c.Anchor)
			if m.Line > 0 {
				m.Text = lines[m.Line-1]
			}
		}
		out = append(out, m)
	}
	httpx.WriteJSON(w, map[string]any{"workspace": ws, "moves": out})
}

// nearestLike is the line within reviewReach of start most like the anchor's first line (most words
// in common, the nearer first), else start itself when the file still has it; 0 for an empty file.
func nearestLike(lines []string, start int, anchor string) int {
	if len(lines) == 0 {
		return 0
	}
	want := strings.Fields(strings.SplitN(anchor, "\n", 2)[0])
	best, score := min(max(start, 1), len(lines)), -1
	for d := 0; d <= reviewReach; d++ {
		for _, s := range []int{start - d, start + d} {
			if s < 1 || s > len(lines) {
				continue
			}
			if n := wordsInCommon(want, strings.Fields(lines[s-1])); n > score {
				best, score = s, n
			}
		}
	}
	return best
}

func wordsInCommon(a, b []string) int {
	n := 0
	for _, w := range a {
		if slices.Contains(b, w) {
			n++
		}
	}
	return n
}

// handleMove is POST /api/reviews/comments/move: an outdated draft anchored on line of its file now,
// a draft again.
func (rv *Reviews) handleMove(w http.ResponseWriter, r *http.Request) {
	var req checkedRequest
	ws, ok := rv.decodeBody(w, r, &req, func() string { return req.Workspace })
	if !ok {
		return
	}
	c, found := rv.find(ws, req.ID)
	switch {
	case !found:
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("no comment %s", req.ID))
		return
	case c.Status != ReviewOutdated || c.Round != 0 || !c.isLines():
		httpx.HTTPErr(w, http.StatusConflict, fmt.Errorf("%s is no outdated draft on lines", req.ID))
		return
	}
	lines, ok := rv.sideLines(r.Context(), ws, c.File, c.Side, "")
	span := c.End - c.Start
	if !ok || req.Line < 1 || req.Line+span > len(lines) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("line %d is not in %s now", req.Line, c.File))
		return
	}
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	cur := rv.load(ws)
	i := cur.comment(req.ID)
	if i < 0 || cur.Comments[i].Status != ReviewOutdated {
		httpx.HTTPErr(w, http.StatusConflict, fmt.Errorf("%s changed meanwhile", req.ID))
		return
	}
	next := cur.clone()
	x := &next.Comments[i]
	x.Start, x.End, x.Anchor, x.Status, x.Updated = req.Line, req.Line+span, strings.Join(lines[req.Line-1:req.Line+span], "\n"), ReviewDraft, rv.stamp()
	if err := rv.Put(next); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	httpx.WriteJSON(w, *x)
}

// PRVerdict is the verdict and summary a reviewer suggests for a PR of a review space.
type PRVerdict struct {
	Event string    `json:"event"`
	Body  string    `json:"body,omitempty"`
	By    string    `json:"by,omitempty"`
	At    time.Time `json:"at,omitzero"`
}

type verdictsRequest struct {
	Workspace string `json:"workspace"`
	Author    string `json:"author"`
	Verdicts  []struct {
		URL   string `json:"url"`
		Event string `json:"event"`
		Body  string `json:"body"`
	} `json:"verdicts"`
}

// handleVerdicts is POST /api/reviews/verdicts: each named PR of the space gets the suggestion.
func (rv *Reviews) handleVerdicts(w http.ResponseWriter, r *http.Request) {
	var req verdictsRequest
	ws, ok := rv.decodeBody(w, r, &req, func() string { return req.Workspace })
	if !ok {
		return
	}
	_, prs, isSpace := github.ReviewSpacePRs(rv.S.Cfg.EffectiveSpacesDir(), ws)
	err := reviewAuthor(req.Author)
	if err == nil && !isSpace {
		err = fmt.Errorf("%s is no review space", ws)
	}
	for _, v := range req.Verdicts {
		if err != nil {
			break
		}
		switch {
		case !slices.ContainsFunc(prs, func(pr config.AskspaceReviewPR) bool { return strings.EqualFold(pr.URL, v.URL) }):
			err = fmt.Errorf("%.200q is not a pull request of this space", v.URL)
		case github.GHReviewEvents[v.Event] == "":
			err = fmt.Errorf("event %q is not comment, approve or request_changes", v.Event)
		case len(v.Body) > github.MaxGitHubText:
			err = fmt.Errorf("the summary of %s is longer than %d bytes", v.URL, github.MaxGitHubText)
		}
	}
	if err == nil {
		err = rv.updateChecks(ws, func(rev *Review, now time.Time) error {
			if rev.Verdicts == nil {
				rev.Verdicts = map[string]PRVerdict{}
			}
			for _, v := range req.Verdicts {
				rev.Verdicts[v.URL] = PRVerdict{Event: v.Event, Body: strings.TrimSpace(v.Body), By: req.Author, At: now}
			}
			return nil
		})
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	httpx.WriteJSON(w, map[string]any{"workspace": ws, "verdicts": maps.Clone(rv.load(ws).Verdicts)})
}

// prHeadTTL is how long a PR's head read from GitHub serves the re-review and the review rounds'
// changes: switching back to a review space reads it once, not on every visit.
const prHeadTTL = 30 * time.Second

// prHeadNow is a PR's head and state as GitHub had them.
type prHeadNow struct{ head, state string }

// prHead is p.PRHead kept for prHeadTTL, one read however many ask at once; fresh reads it again.
func (rv *Reviews) prHead(p *github.PROps, target github.GHTarget, fresh bool) (head, state string, err error) {
	key := target.Repo + "#" + strconv.FormatInt(target.Number, 10)
	if fresh {
		rv.heads.Forget(func(k string) bool { return k == key })
	}
	h, err := rv.heads.Do(key, func() (prHeadNow, error) {
		head, state, err := p.PRHead(target)
		return prHeadNow{head, state}, err
	})
	return h.head, h.state, err
}
