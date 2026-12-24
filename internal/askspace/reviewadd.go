//go:build darwin || linux

package askspace

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/review"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// The review board's Add PRs… runs in the background, here, so that it never depends on the page:
// the dialog closes as soon as what was pasted parses, and the board draws the add's cards from what
// GET /api/reviews/adds says of it, a reload or another tab finding them as they were.
//
//   - POST /api/reviews/adds {slack?, groups?: [{key, title, urls, request?: {key, urls}}], start, run,
//     guidance, card, react, cols, rows} starts an add and answers it ({id, …} as GET lists it): a Slack
//     message's thread read first (slack, with the looking reaction once read where a reaction tool is
//     set), or the cards of a message the page read (groups); then each pull request read from GitHub
//     in turn, its card filling in; then, with start, each card's review space made (its request, else
//     its key, or a no-ticket key, with its PRs and those the review list holds of its ticket) and,
//     with run, its reviewer started in a terminal (cols × rows). A PR an add still holds joins it
//     rather than being added twice (joined). 400 for nothing to add.
//   - GET /api/reviews/adds answers {adds: [...]}: each add's slack {link, state, error, mcp, react},
//     its cards {key, title, prs: [{url, state, row, error}], state, step, error, path, terminal}, and
//     whether a step runs (busy) and a page took its cards onto the board (folded). A card is reading,
//     read, starting, started or failed, a failure naming its step (read, start or run) and why; a PR
//     is reading, read, missing (GitHub has none at the link), unread (GitHub is off) or failed.
//   - POST /api/reviews/adds/retry {id, card?} runs a failed card's step again (card its index), or the
//     Slack read without card.
//   - POST /api/reviews/adds/forget {id, card?, folded?} forgets a card (Remove), the whole add without
//     card, or with folded only marks it taken onto the board.
//
// An add is kept addKeep after its last change, one with a card that failed addKeepFailed; Workbench
// stopping cancels what runs, and a restart forgets them. Each add is a job of the activity store as
// well (reviewaddjob.go): POST answers 202 with its record (job) beside it, and the record is what
// the bell lists and what a restart leaves, failed with Retry.

const (
	addKeep       = time.Hour
	addKeepFailed = 24 * time.Hour
	addMaxAdds    = 50 // adds kept at once, the oldest finished ones going first
	addMaxGroups  = 20 // cards an add takes
)

// The states of an add's Slack read, its cards and their pull requests.
const (
	addReading  = "reading"
	addRead     = "read"
	addStarting = "starting"
	addStarted  = "started"
	addFailed   = "failed"
	addMissing  = "missing" // a PR GitHub has none at the link
	addUnread   = "unread"  // a PR not read: GitHub is off
	addEmpty    = "empty"   // a Slack thread that links no PR
	addYours    = "yours"   // a PR of yours, which the review board leaves off; a card of only those

	addStepRead  = "read"
	addStepStart = "start"
	addStepRun   = "run"
)

// addStartReq is the review space a card asks for: as reviewboardutil.startRequest words it.
type addStartReq struct {
	Key  string   `json:"key"`
	URLs []string `json:"urls"`
}

// addAsk is a card a page asks to add: a message's group, and the review space it asks for.
type addAsk struct {
	addGroup
	Request *addStartReq `json:"request,omitempty"`
}

// addRequest is what POST /api/reviews/adds takes.
type addRequest struct {
	Slack    string   `json:"slack"`
	Groups   []addAsk `json:"groups"`
	Start    bool     `json:"start"`
	Run      bool     `json:"run"`
	Guidance string   `json:"guidance"`
	Card     string   `json:"card"` // the board's Card: ticket, or parent
	React    bool     `json:"react"`
	Cols     int      `json:"cols"`
	Rows     int      `json:"rows"`
}

type addPR struct {
	URL   string            `json:"url"`
	State string            `json:"state"`
	Row   *review.ReviewsPR `json:"row,omitempty"`
	Error string            `json:"error,omitempty"`
}

type addCard struct {
	Key      string       `json:"key"`
	Title    string       `json:"title"`
	PRs      []*addPR     `json:"prs"`
	State    string       `json:"state"`
	Step     string       `json:"step,omitempty"`
	Error    string       `json:"error,omitempty"`
	Path     string       `json:"path,omitempty"`
	Terminal string       `json:"terminal,omitempty"`
	Request  *addStartReq `json:"-"`
}

type addSlack struct {
	Link  string            `json:"link"`
	State string            `json:"state"`
	Error string            `json:"error,omitempty"`
	MCP   map[string]string `json:"mcp,omitempty"`
	React string            `json:"react,omitempty"` // "added", or why the looking reaction could not go on
}

type addJob struct {
	ID      string     `json:"id"`
	At      string     `json:"at"`
	Slack   *addSlack  `json:"slack,omitempty"`
	Start   bool       `json:"start"`
	Run     bool       `json:"run"`
	Cards   []*addCard `json:"cards"`
	Joined  []string   `json:"joined"` // the links left out: an add held them already
	Busy    bool       `json:"busy"`
	Folded  bool       `json:"folded"`
	Changed time.Time  `json:"changed"`          // when it last changed: a step, a retry, a card forgotten
	Tries   int        `json:"tries"`            // the retries asked of it, so that each end it comes to is told once
	Record  string     `json:"record,omitempty"` // its job's record in the activity store

	body           []byte // the request that started it, kept with its record for Retry
	guidance, card string
	react          bool
	cols, rows     int
}

// reviewAdds are a server's adds.
type reviewAdds struct {
	a        *Askspaces
	jobs     *activity.Jobs
	mu       sync.Mutex
	starting sync.Mutex // one review space made at a time, as the page made them one after another
	adds     []*addJob
	ctx      context.Context
	stop     context.CancelFunc
	wg       sync.WaitGroup
	now      func() time.Time
	// the steps, which the tests stand in for
	readSlack func(ctx context.Context, link string) (review.SlackRead, error)
	react     func(ctx context.Context, link string) error
	readPRs   func(ctx context.Context, urls []string) ([]review.ReviewsPR, string, bool)
	listURLs  func(key, card string) []string
	open      func(ctx context.Context, req addStartReq, guidance string) (string, error)
	run       func(path string, cols, rows int) (string, error)
	settled   func(id string) // hears an add's worker end, and its reaction; the tests wait on it
}

func newReviewAdds(a *Askspaces) *reviewAdds {
	ctx, stop := context.WithCancel(context.Background())
	ra := &reviewAdds{a: a, ctx: ctx, stop: stop, now: time.Now}
	s := a.S
	if s != nil {
		ra.jobs = activity.JobsOf(s)
	} else { // the tests' adds, with no server: a store of their own, kept nowhere
		store := activity.New(activity.Options{})
		ra.jobs = activity.NewJobs(store)
		_ = store.Start()
	}
	ra.jobs.Kind(addJobName, ra.addKind())
	ra.readSlack = func(ctx context.Context, link string) (review.SlackRead, error) {
		return review.ReadSlack(ctx, s, link)
	}
	ra.react = func(ctx context.Context, link string) error { return review.ReactSlackLooking(ctx, s, link) }
	ra.readPRs = func(ctx context.Context, urls []string) ([]review.ReviewsPR, string, bool) {
		if !s.Cfg.GithubOn() {
			return nil, "", false
		}
		return review.ReadPRRows(ctx, s, urls)
	}
	ra.listURLs = func(key, card string) []string { return review.ReviewListURLs(s, key, card) }
	ra.open = ra.openSpace
	ra.run = func(path string, cols, rows int) (string, error) {
		name, _, err := a.runReviewer(askspaceRun{Path: path, Cols: cols, Rows: rows})
		return name, err
	}
	return ra
}

func (ra *reviewAdds) register(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/reviews/adds", ra.a.Handle(ra.handleAdd))
	mux.HandleFunc("GET /api/reviews/adds", ra.a.Handle(ra.handleList))
	mux.HandleFunc("POST /api/reviews/adds/retry", ra.a.Handle(ra.handleRetry))
	mux.HandleFunc("POST /api/reviews/adds/forget", ra.a.Handle(ra.handleForget))
	ra.a.S.OnStop(func(deadline time.Time) {
		ra.stop()
		done := make(chan struct{})
		go func() { ra.wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(time.Until(deadline)):
		}
	})
}

// ---- the routes

// handleAdd answers 202 with the add and its job's record (job), or 200 with the add alone when
// every link joined an add that holds it already and nothing was kept.
func (ra *reviewAdds) handleAdd(w http.ResponseWriter, r *http.Request) {
	var in addRequest
	body, err := io.ReadAll(io.LimitReader(r.Body, httpx.MaxAskspaceBody))
	if err == nil {
		r.Body = io.NopCloser(bytes.NewReader(body))
		err = httpx.AskspaceDecode(r, &in)
	}
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	j, err := ra.add(in, body)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if j.Record == "" {
		httpx.WriteJSON(w, j)
		return
	}
	rec, _, _ := ra.jobs.Get(j.Record)
	httpx.WriteJSONAs(w, http.StatusAccepted, struct {
		*addJob
		Job activity.Record `json:"job"`
	}{j, rec})
}

func (ra *reviewAdds) handleList(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, map[string][]*addJob{"adds": ra.list()})
}

// addTarget is what retry and forget take: an add, and one of its cards (nil for the add itself).
type addTarget struct {
	ID     string `json:"id"`
	Card   *int   `json:"card"`
	Folded bool   `json:"folded"`
}

func (ra *reviewAdds) handleRetry(w http.ResponseWriter, r *http.Request) {
	var in addTarget
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	j, code, err := ra.retry(in.ID, in.Card)
	if err != nil {
		askspaceFail(w, code, err)
		return
	}
	httpx.WriteJSON(w, j)
}

func (ra *reviewAdds) handleForget(w http.ResponseWriter, r *http.Request) {
	var in addTarget
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if code, err := ra.forget(in); err != nil {
		askspaceFail(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

// ---- the adds

// add checks an add and starts it.
func (ra *reviewAdds) add(in addRequest, body []byte) (*addJob, error) {
	ra.mu.Lock()
	defer ra.mu.Unlock()
	j, err := ra.makeLocked(in, body)
	if err != nil {
		return nil, err
	}
	if j.Slack == nil && len(j.Cards) == 0 {
		return ra.copyLocked(j), nil // every link joined an add that holds it: nothing to keep
	}
	ra.keepLocked(j)
	if j.Slack != nil && j.Slack.State == addRead {
		ra.reactLocked(j)
	}
	ra.goLocked(j)
	return ra.copyLocked(j), nil
}

// makeLocked checks an add and makes it, its cards placed, not kept or started. Under mu.
func (ra *reviewAdds) makeLocked(in addRequest, body []byte) (*addJob, error) {
	slack := strings.TrimSpace(in.Slack)
	if slack == "" && len(in.Groups) == 0 {
		return nil, errors.New("nothing to add: a Slack message's link, or the pull requests of a message")
	}
	if len(in.Groups) > addMaxGroups {
		return nil, fmt.Errorf("%d cards, at most %d", len(in.Groups), addMaxGroups)
	}
	guidance, err := askspaceGuidance(in.Guidance)
	if err != nil {
		return nil, err
	}
	for _, g := range in.Groups {
		for _, u := range g.URLs {
			if _, err := spacespkg.AskspaceTargetOf(u); err != nil {
				return nil, err
			}
		}
	}
	now := ra.now()
	j := &addJob{ID: textx.RandomHex(8), At: timex.RFC3339(now), Start: in.Start, Run: in.Start && in.Run, Cards: []*addCard{}, Joined: []string{},
		body: body, guidance: guidance, card: in.Card, react: in.React, cols: in.Cols, rows: in.Rows, Changed: now}
	if slack != "" {
		j.Slack = &addSlack{Link: slack, State: addReading}
		if len(in.Groups) > 0 {
			j.Slack.State, j.Folded = addRead, true // the page read it: its cards come with it, on its board already
		}
	}
	ra.place(j, in.Groups)
	return j, nil
}

// place makes j's cards of groups, a link a live card of an add holds already joining it (Joined):
// one that is read, its review started or left be, is the board's, and is added again. Under mu.
func (ra *reviewAdds) place(j *addJob, groups []addAsk) {
	held := map[string]bool{}
	for _, o := range ra.adds {
		for _, c := range o.Cards {
			if !c.live(o) {
				continue
			}
			for _, p := range c.PRs {
				held[addNormURL(p.URL)] = true
			}
		}
	}
	for _, g := range groups {
		c := &addCard{Key: strings.ToUpper(strings.TrimSpace(g.Key)), Title: strings.TrimSpace(g.Title), State: addReading, Request: g.Request}
		for _, u := range g.URLs {
			n := addNormURL(u)
			switch {
			case held[n]:
				j.Joined = append(j.Joined, u)
			case !slices.ContainsFunc(c.PRs, func(p *addPR) bool { return addNormURL(p.URL) == n }):
				held[n] = true
				c.PRs = append(c.PRs, &addPR{URL: u, State: addReading})
			}
		}
		if len(c.PRs) > 0 {
			j.Cards = append(j.Cards, c)
		}
	}
}

// live says c has a step to run, or stopped on one: read, without a start, it is done.
func (c *addCard) live(j *addJob) bool {
	return c.State == addReading || c.State == addStarting || c.State == addFailed || (c.State == addRead && j.Start)
}

// keepLocked adds j to the adds, dropping what has outlived its keep and, past addMaxAdds, the
// oldest finished ones. Under mu.
func (ra *reviewAdds) keepLocked(j *addJob) {
	ra.pruneLocked()
	ra.adds = append(ra.adds, j)
	for len(ra.adds) > addMaxAdds {
		i := slices.IndexFunc(ra.adds, func(x *addJob) bool { return !x.Busy })
		if i < 0 {
			break
		}
		ra.adds = slices.Delete(ra.adds, i, i+1)
	}
}

func (ra *reviewAdds) pruneLocked() {
	now := ra.now()
	ra.adds = slices.DeleteFunc(ra.adds, func(j *addJob) bool {
		keep := addKeep
		if slices.ContainsFunc(j.Cards, func(c *addCard) bool { return c.State == addFailed }) || (j.Slack != nil && j.Slack.State == addFailed) {
			keep = addKeepFailed
		}
		return !j.Busy && now.Sub(j.Changed) > keep
	})
}

// list is the adds as GET /api/reviews/adds answers them, oldest first.
func (ra *reviewAdds) list() []*addJob {
	ra.mu.Lock()
	defer ra.mu.Unlock()
	ra.pruneLocked()
	out := make([]*addJob, 0, len(ra.adds))
	for _, j := range ra.adds {
		out = append(out, ra.copyLocked(j))
	}
	return out
}

// copyLocked is j as it stands, for an answer. Under mu.
func (ra *reviewAdds) copyLocked(j *addJob) *addJob {
	var out addJob
	data, _ := json.Marshal(j)
	_ = json.Unmarshal(data, &out)
	return &out
}

func (ra *reviewAdds) find(id string) *addJob {
	i := slices.IndexFunc(ra.adds, func(j *addJob) bool { return j.ID == id })
	if i < 0 {
		return nil
	}
	return ra.adds[i]
}

// retry runs a failed step of an add again: card's, or the Slack read's.
func (ra *reviewAdds) retry(id string, card *int) (*addJob, int, error) {
	ra.mu.Lock()
	defer ra.mu.Unlock()
	j := ra.find(id)
	if j == nil {
		return nil, http.StatusNotFound, errors.New("no such add: it finished long ago, or Workbench restarted")
	}
	switch {
	case card == nil:
		if j.Slack == nil || j.Slack.State != addFailed {
			return nil, http.StatusConflict, errors.New("its Slack message's read did not fail")
		}
		j.Slack.State, j.Slack.Error, j.Slack.MCP = addReading, "", nil
	case *card < 0 || *card >= len(j.Cards):
		return nil, http.StatusBadRequest, fmt.Errorf("no card %d", *card)
	default:
		c := j.Cards[*card]
		if c.State != addFailed {
			return nil, http.StatusConflict, fmt.Errorf("%s did not fail", addCardName(c))
		}
		resetCard(c)
	}
	j.Tries++
	j.Changed = ra.now()
	ra.goLocked(j)
	return ra.copyLocked(j), 0, nil
}

// forget forgets a card of an add (Remove), or the add, or marks it taken onto the board.
func (ra *reviewAdds) forget(in addTarget) (int, error) {
	ra.mu.Lock()
	defer ra.mu.Unlock()
	j := ra.find(in.ID)
	if j == nil {
		return 0, nil // gone already: nothing to forget
	}
	switch {
	case in.Folded:
		j.Folded = true
	case in.Card == nil:
		j.Cards = []*addCard{}
		if j.Slack != nil && j.Slack.State == addReading {
			j.Slack = nil // its read still runs, and is dropped
		}
	case *in.Card < 0 || *in.Card >= len(j.Cards):
		return http.StatusBadRequest, fmt.Errorf("no card %d", *in.Card)
	default:
		j.Cards[*in.Card].State, j.Cards[*in.Card].PRs = "gone", nil
	}
	if !slices.ContainsFunc(j.Cards, func(c *addCard) bool { return c.State != "gone" }) && j.Slack == nil {
		ra.adds = slices.DeleteFunc(ra.adds, func(x *addJob) bool { return x == j })
	}
	j.Changed = ra.now()
	return 0, nil
}

// work runs j's steps until none is left, or its job is stopped: the Slack read, then each card's
// read, start and run, its record told how the add stands after each.
func (ra *reviewAdds) work(ctx context.Context, j *addJob, run *activity.Run) {
	for {
		ra.mu.Lock()
		step := ra.nextLocked(ctx, j)
		ra.publishLocked(j, run)
		if step == nil || ctx.Err() != nil {
			j.Busy = false
			j.Changed = ra.now()
			ra.mu.Unlock()
			if ra.settled != nil {
				ra.settled(j.ID)
			}
			return
		}
		ra.mu.Unlock()
		step()
	}
}

// nextLocked is j's next step, nil once none is left. Under mu.
func (ra *reviewAdds) nextLocked(ctx context.Context, j *addJob) func() {
	if j.Slack != nil && j.Slack.State == addReading {
		link := j.Slack.Link
		return func() { ra.slackStep(ctx, j, link) }
	}
	for _, c := range j.Cards {
		switch {
		case c.State == addReading:
			return func() { ra.readStep(ctx, j, c) }
		case c.State == addRead && j.Start:
			c.State = addStarting
			j.Changed = ra.now()
			return func() { ra.startStep(ctx, j, c) }
		}
	}
	return nil
}

// slackStep reads the Slack message, its cards placed as the page reads a message (addPastesOf).
func (ra *reviewAdds) slackStep(ctx context.Context, j *addJob, link string) {
	got, err := ra.readSlack(ctx, link)
	ra.mu.Lock()
	defer ra.mu.Unlock()
	j.Changed = ra.now()
	if ctx.Err() != nil {
		return // stopped: the read is left to stopLocked to say
	}
	if j.Slack == nil || j.Slack.Link != link {
		return // forgotten meanwhile
	}
	var f *review.SlackFailure
	switch {
	case errors.As(err, &f) && f.Code == http.StatusUnprocessableEntity:
		j.Slack.State, j.Slack.Error = addEmpty, "No PRs in that thread"
		return
	case err != nil:
		j.Slack.State, j.Slack.Error = addFailed, err.Error()
		if f != nil && f.MCPServer != "" {
			j.Slack.MCP = map[string]string{"server": f.MCPServer, "status": f.MCPStatus}
		}
		return
	}
	groups := addPastesOf(got.Text)
	if len(groups) == 0 {
		groups = []addGroup{{URLs: got.PRs}}
	}
	asks := make([]addAsk, 0, len(groups))
	for _, g := range groups[:min(len(groups), addMaxGroups)] {
		asks = append(asks, addAsk{addGroup: g})
	}
	j.Slack.State = addRead
	if got.Link != "" {
		j.Slack.Link = got.Link
	}
	ra.place(j, asks)
	j.react = j.react || got.React
	ra.reactLocked(j)
}

// reactLocked puts the looking reaction on the add's Slack message, read, in the background, where
// a reaction tool is set (react); what became of it is the add's slack.react. Under mu.
func (ra *reviewAdds) reactLocked(j *addJob) {
	if !j.react || j.Slack == nil {
		return
	}
	link := j.Slack.Link
	ra.wg.Add(1)
	go func() {
		defer ra.wg.Done()
		err := ra.react(ra.ctx, link)
		ra.mu.Lock()
		defer ra.mu.Unlock()
		if j.Slack != nil {
			j.Slack.React = "added"
			if err != nil {
				j.Slack.React = err.Error()
			}
			j.Changed = ra.now()
		}
		ra.mu.Unlock()
		if ra.settled != nil {
			ra.settled(j.ID)
		}
		ra.mu.Lock()
	}()
}

// readStep reads a card's pull requests from GitHub one at a time, each filling in as it lands; a
// card one of whose PRs GitHub could not read fails at its read. A PR GitHub has none at the link
// (missing) is added as a link, as Add PRs… says, and its review start goes on. A PR of yours is left
// out (yours), as the board leaves it off: its review is not started, and a card of only those is
// not a card (yours).
func (ra *reviewAdds) readStep(ctx context.Context, j *addJob, c *addCard) {
	for {
		ra.mu.Lock()
		i := slices.IndexFunc(c.PRs, func(p *addPR) bool { return p.State == addReading })
		var u string
		if i >= 0 {
			u = c.PRs[i].URL
		}
		ra.mu.Unlock()
		if i < 0 || ctx.Err() != nil {
			break
		}
		rows, failure, on := ra.readPRs(ctx, []string{u})
		if ctx.Err() != nil {
			return // stopped: the card is left to stopLocked to say
		}
		ra.mu.Lock()
		if c.State != addReading || i >= len(c.PRs) || c.PRs[i].URL != u {
			ra.mu.Unlock()
			return // forgotten meanwhile
		}
		p := c.PRs[i]
		switch {
		case !on:
			p.State = addUnread
		case failure != "":
			p.State, p.Error = addFailed, failure
		default:
			p.State = addMissing
			for _, row := range rows {
				if addNormURL(row.URL) == addNormURL(u) {
					p.State, p.Row = addRead, &row
					if row.Mine {
						p.State = addYours
					}
				}
			}
		}
		j.Changed = ra.now()
		ra.mu.Unlock()
	}
	ra.mu.Lock()
	defer ra.mu.Unlock()
	if c.State != addReading || ctx.Err() != nil {
		return // forgotten meanwhile, or stopped
	}
	var failed []string
	why := ""
	for _, p := range c.PRs {
		if p.State == addFailed {
			failed = append(failed, addPRName(p.URL))
			why = p.Error
		}
	}
	c.State = addRead
	if !slices.ContainsFunc(c.PRs, func(p *addPR) bool { return p.State != addYours }) {
		c.State = addYours
	}
	if len(failed) > 0 {
		c.State, c.Step, c.Error = addFailed, addStepRead, fmt.Sprintf("GitHub did not answer for %s: %s", addNames(failed), why)
	}
	j.Changed = ra.now()
}

// startStep makes the card's review space and, with run, starts its reviewer; a space made already
// (a retry of its run) is not made again.
func (ra *reviewAdds) startStep(ctx context.Context, j *addJob, c *addCard) {
	ra.mu.Lock()
	path, req := c.Path, ra.requestLocked(j, c)
	ra.mu.Unlock()
	var err error
	step := addStepStart
	if path == "" {
		ra.starting.Lock()
		path, err = ra.open(ctx, req, j.guidance)
		ra.starting.Unlock()
	}
	name := ""
	if err == nil && j.Run {
		step = addStepRun
		name, err = ra.run(path, j.cols, j.rows)
	}
	ra.mu.Lock()
	defer ra.mu.Unlock()
	j.Changed = ra.now()
	if c.State != addStarting {
		return // forgotten meanwhile
	}
	c.Path = path
	if err != nil && ctx.Err() != nil {
		return // stopped: left to stopLocked to say, the space kept if it was made
	}
	if err != nil {
		c.State, c.Step, c.Error = addFailed, step, err.Error()
		if step == addStepRun {
			c.Error = "Cannot run the reviewer: " + err.Error()
		}
		slog.Info("review board add failed", "card", addCardName(c), "step", step, "error", err)
		return
	}
	c.State, c.Terminal = addStarted, name
}

// requestLocked is the review space a card asks for: the page's, else its key (or a no-ticket key)
// with its PRs but yours and those the review list holds of its ticket, as reviewsutil.spaceRequest asks.
// Under mu.
func (ra *reviewAdds) requestLocked(j *addJob, c *addCard) addStartReq {
	if c.Request != nil {
		return *c.Request
	}
	var urls []string
	for _, p := range c.PRs {
		if p.State != addYours {
			urls = append(urls, p.URL)
		}
	}
	key := c.Key
	if key == "" {
		key = addNTKey(addGroup{Key: c.Key, Title: c.Title, URLs: urls})
	} else {
		for _, u := range ra.listURLs(key, j.card) {
			if !slices.ContainsFunc(urls, func(x string) bool { return addNormURL(x) == addNormURL(u) }) {
				urls = append(urls, u)
			}
		}
	}
	return addStartReq{Key: key, URLs: urls[:min(len(urls), maxAskspacePRs)]}
}

// openSpace makes or refreshes a review space as POST /api/askspaces {kind: "review"} does, and
// answers its path.
func (ra *reviewAdds) openSpace(ctx context.Context, req addStartReq, guidance string) (string, error) {
	spaces := ra.a.S.Cfg.EffectiveSpacesDir()
	if !filepath.IsAbs(spaces) || !fsx.IsDir(spaces) {
		return "", fmt.Errorf("spaces_dir %s is not a directory", spaces)
	}
	w := &addAnswer{header: http.Header{}, code: http.StatusOK}
	ra.a.openReview(ctx, w, spaces, req.Key, req.URLs, guidance)
	var got struct {
		Path  string `json:"path"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.body.Bytes(), &got); err != nil {
		return "", fmt.Errorf("the review space answered no JSON (%d)", w.code)
	}
	if w.code != http.StatusOK || got.Path == "" {
		return "", errors.New(cmp.Or(got.Error, http.StatusText(w.code)))
	}
	return got.Path, nil
}

// addAnswer keeps what openReview answers, as a request's would go.
type addAnswer struct {
	header http.Header
	code   int
	body   bytes.Buffer
}

func (w *addAnswer) Header() http.Header         { return w.header }
func (w *addAnswer) Write(b []byte) (int, error) { return w.body.Write(b) }
func (w *addAnswer) WriteHeader(code int)        { w.code = code }

// addCardName is a card's name in a sentence: its key, else its title, else its first PR's.
func addCardName(c *addCard) string {
	switch {
	case c.Key != "":
		return c.Key
	case c.Title != "":
		return c.Title
	case len(c.PRs) > 0:
		return addPRName(c.PRs[0].URL)
	}
	return "the card"
}

// addNames lists names: a, a and b, a, b and c.
func addNames(names []string) string {
	if len(names) < 2 {
		return strings.Join(names, "")
	}
	return strings.Join(names[:len(names)-1], ", ") + " and " + names[len(names)-1]
}
