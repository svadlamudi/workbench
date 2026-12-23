//go:build darwin || linux

package tickets

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/writes"
)

// mergerun.go: a ticket's merge run, the PRs pane's "Merge N in order", run by the server so that it
// survives a closed tab and a restart; a run a restart cut off comes back paused (pausedBy restart),
// its next step the user's Resume merge (A-02). One PR at a time, in the order the user gave: wait until its CI
// is green, merge it through the GitHub write gate (PROps.Write: GitHub on, a repo Workbench writes to
// from the ticket's workspace), wait until GitHub reports it merged, then go on to the next, reading it
// only after a poll so that its CI can restart on its new base. The first failure stops the run and
// raises an ask (mergeasks.go). Pause stops before the next merge; a merge under way finishes first.
//
//   - POST /api/tickets/merge {key, order:[prURL…], method?}: starts the run, or resumes the ticket's
//     unfinished one (a paused one unpaused, a failed one retried). method is squash (the default),
//     merge or rebase. Every URL must be one of the ticket's PRs in the ledger. A run under way with
//     another order is refused (409): pause it first.
//   - POST /api/tickets/merge/pause {key, on}: on stops it before its next merge; off resumes it.
//   - POST /api/tickets/merge/retry {key}: a failed run goes again from the PR it stopped at.
//   - POST /api/tickets/merge/send {key}: sends the failure to the ticket's agent to fix (the ask's
//     "Send to the agent").
//   - GET /api/tickets/merge?key=KEY: the run (404 for none); without key, {runs:[…]} every run kept.
//
// Each answers the run: {key, method, order, current, steps:[{url, state, detail, at}], paused,
// pausedBy?, failed:{url, reason, at, sent?}|null, done, running, started, updated}; a refusal {error}. The run is
// kept as JSON in <ledger dir>/<KEY>.merge (not .json: the ledger reads those as tickets).

// The states of a merge run's step.
const (
	MergeStepPending   = "pending"
	MergeStepWaitingCI = "waiting-ci"
	MergeStepMerging   = "merging"
	MergeStepMerged    = "merged"
	MergeStepFailed    = "failed"
)

const (
	mergeRunPoll       = 15 * time.Second // how often a run reads the PR it waits on
	mergeConfirmMax    = 10 * time.Minute // how long GitHub may take to report a merge gh made
	mergeRunExt        = ".merge"
	mergeRunMaxPRs     = 30
	mergeRunBody       = 64 << 10
	mergeDefaultMethod = "squash"
)

var mergeRunFlags = map[string]string{"squash": "--squash", "merge": "--merge", "rebase": "--rebase"}

// mergeRunResume has a server take up its unfinished runs as it starts, paused (pauseCutOff). The
// tests of other files build servers on fixture ledgers; theirs hold no runs, so it stays on.
var mergeRunResume = true

// MergePausedByRestart is a run's pausedBy when a restart cut it off.
const MergePausedByRestart = "restart"

// MergeRunStep is one PR of a run: its state, what it waits on or why it failed, and since when.
// Asked is when gh merged it, kept until GitHub reports it merged.
type MergeRunStep struct {
	URL    string `json:"url"`
	State  string `json:"state"`
	Detail string `json:"detail,omitempty"`
	At     string `json:"at,omitempty"`
	Asked  string `json:"asked,omitempty"`
}

// MergeRunFailure is where and why a run stopped, and when its failure was sent to the agent.
type MergeRunFailure struct {
	URL    string `json:"url"`
	Reason string `json:"reason"`
	At     string `json:"at"`
	Sent   string `json:"sent,omitempty"`
}

// MergeRun is a ticket's merge run. Current is the URL of the step it is on, "" once done. Running
// says whether a loop drives it now; it is never stored.
type MergeRun struct {
	Key     string         `json:"key"`
	Method  string         `json:"method"`
	Order   []string       `json:"order"`
	Current string         `json:"current"`
	Steps   []MergeRunStep `json:"steps"`
	Paused  bool           `json:"paused"`
	// PausedBy says what paused it when the user did not: restart (MergePausedByRestart)
	PausedBy string           `json:"pausedBy,omitempty"`
	Failed   *MergeRunFailure `json:"failed"`
	Done     bool             `json:"done"`
	Running  bool             `json:"running"`
	Started  string           `json:"started"`
	Updated  string           `json:"updated"`
}

// at is the step a run is on: the first not merged; -1 once all are.
func (r *MergeRun) at() int {
	return slices.IndexFunc(r.Steps, func(s MergeRunStep) bool { return s.State != MergeStepMerged })
}

func (r *MergeRun) merged() int {
	n := 0
	for _, s := range r.Steps {
		if s.State == MergeStepMerged {
			n++
		}
	}
	return n
}

func (r *MergeRun) clone() MergeRun {
	c := *r
	c.Order, c.Steps = slices.Clone(r.Order), slices.Clone(r.Steps)
	if r.Failed != nil {
		f := *r.Failed
		c.Failed = &f
	}
	return c
}

// mergeGitHub is what a run reads of GitHub and writes to it.
type mergeGitHub interface {
	Read(ctx context.Context, url string) github.PRStatus
	Merge(ctx context.Context, key, url, method string) error
	// Merged hears that GitHub reported url merged: what was read of it, the PR inbox's "Merge …" ask
	// too, is read again (C5).
	Merged(url string)
}

// mergeRuns are a server's merge runs and the loops driving them.
type mergeRuns struct {
	dir   string // the ledger dir, where <KEY>.merge lives
	gh    mergeGitHub
	prsOf func(key string) ([]string, int, error) // the ticket's PRs, an HTTP status for an error
	space func(key string) string                 // the ticket's workspace, "" for none
	send  func(ctx context.Context, key, text string) error
	// publish says each saved run's record to the activity store (mergejob.go); nil says nothing
	publish func(ref string, r activity.Record)
	now     func() time.Time
	after   func(time.Duration) <-chan time.Time
	poll    time.Duration

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu    sync.Mutex
	runs  map[string]*MergeRun     // by key, as loaded or started
	loops map[string]chan struct{} // the loops running, by key: a send wakes one
}

func newMergeRuns(dir string, gh mergeGitHub) *mergeRuns {
	ctx, cancel := context.WithCancel(context.Background())
	return &mergeRuns{dir: dir, gh: gh, now: time.Now, after: time.After, poll: mergeRunPoll, ctx: ctx, cancel: cancel,
		prsOf: func(string) ([]string, int, error) { return nil, http.StatusNotFound, errors.New("no ledger") },
		space: func(string) string { return "" },
		send:  func(context.Context, string, string) error { return errors.New("no agent to send it to") },
		runs:  map[string]*MergeRun{}, loops: map[string]chan struct{}{}}
}

// ---- the server's runs

var mergeRunsBySrv serverpkg.PerServer // *serverpkg.Server -> *mergeRuns

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerMergeRuns)
	serverpkg.FeatureStarters = append(serverpkg.FeatureStarters, startMergeRuns)
}

// mergeRunsOf is the server's merge runs, nil without the ticket routes.
func mergeRunsOf(s *serverpkg.Server) *mergeRuns {
	if m, ok := mergeRunsBySrv.Load(s); ok {
		return m.(*mergeRuns)
	}
	return nil
}

// registerMergeRuns adds the routes where the ticket routes are; it runs before they exist (file
// order), so each request finds the runs startMergeRuns made.
func registerMergeRuns(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	of := func() *mergeRuns { return mergeRunsOf(s) }
	routeMergeRuns(mux, of)
	publishMergeRuns(s)
}

// startMergeRuns makes the server's runs once every route is registered, ends them as Workbench
// stops, and resumes the unfinished ones.
func startMergeRuns(s *serverpkg.Server) {
	o := TicketOpsOf(s)
	if o == nil {
		return
	}
	m := newMergeRuns(s.Cfg.EffectiveTicketsDir(), prsMergeGitHub{p: o.prs, space: func(key string) string { return ticketSpace(o, key) }})
	m.prsOf = func(key string) ([]string, int, error) {
		t, code, err := o.LedgerEntry(key)
		if err != nil {
			return nil, code, err
		}
		var prs []string
		for _, r := range t.Repos {
			if keys.ValidPRURL(r.PR) {
				prs = append(prs, r.PR)
			}
		}
		slices.Sort(prs)
		return prs, 0, nil
	}
	m.space = func(key string) string { return ticketSpace(o, key) }
	m.send = func(ctx context.Context, key, text string) error { return sendToTicketAgent(ctx, o, key, text) }
	m.publish = mergePublisher(s)
	mergeRunsBySrv.Store(s, m)
	s.OnStop(m.stop)
	if mergeRunResume {
		m.pauseCutOff()
	}
}

// ticketSpace is the ticket's workspace, "" when it has none.
func ticketSpace(o *TicketOps, key string) string {
	if !keys.SafeKey(key) {
		return ""
	}
	if dir := filepath.Join(filepath.Clean(o.S.Cfg.EffectiveSpacesDir()), key); fsx.IsDir(dir) {
		return dir
	}
	return ""
}

// sendToTicketAgent types text into the ticket's Claude session, as POST /api/tickets/message does.
func sendToTicketAgent(ctx context.Context, o *TicketOps, key, text string) error {
	t, _, err := o.LedgerEntry(key)
	if err != nil {
		return err
	}
	if held, free := o.ClaimSubmit(t.Key, "the merge failure is being sent to "+t.Key+"'s session"); !free {
		return errors.New(held)
	}
	defer o.ReleaseSubmit(t.Key)
	if o.Term == nil {
		return errors.New("the terminals are off")
	}
	if err := o.Term.Ready(); err != nil {
		return err
	}
	_, _, _, conflict, err := o.DeliverPrompt(ctx, t, text, false, tickettool.PassBusy, 0, 0)
	switch {
	case errors.Is(err, tickettool.ErrNotEntered):
		return errors.New("typed, but its Enter failed: press Enter in its terminal")
	case err != nil:
		return err
	case conflict != nil:
		return errors.New(cmpOrStr(conflict.Detail, conflict.Reason))
	}
	return nil
}

func cmpOrStr(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

// prsMergeGitHub reads PRs as GET /api/prs does, fresh, and merges through PROps.Write, the gate of
// every GitHub write, scoped as a click on the ticket workspace's PRs tab.
type prsMergeGitHub struct {
	p     *github.PROps
	space func(key string) string
}

func (g prsMergeGitHub) Read(ctx context.Context, url string) github.PRStatus {
	return g.p.Get(ctx, url, true)
}

func (g prsMergeGitHub) Merge(ctx context.Context, key, url, method string) error {
	if !keys.ValidPRURL(url) || mergeRunFlags[method] == "" {
		return fmt.Errorf("cannot merge %s by %q", url, method)
	}
	row := github.PRRowOf(url)
	ctx = context.WithValue(ctx, writes.WriteScopeKey{}, writes.WriteScope{Tab: true, Root: g.space(key)})
	args := []string{"pr", "merge", strconv.Itoa(row.Number), "-R", row.Repo, mergeRunFlags[method]}
	if _, failed := g.p.Write(ctx, "merge", row.Repo, url, args, ""); failed != nil {
		return errors.New(failed.Text)
	}
	return nil
}

// Merged has GitHub read again once it reports url merged. The write's own read again (Write) came
// as gh merged it, before GitHub said so, and its inbox still offered "Merge …" until its next read.
func (g prsMergeGitHub) Merged(url string) { g.p.ChangedOnGitHub(url) }

// ---- state on disk

func (m *mergeRuns) path(key string) string { return filepath.Join(m.dir, key+mergeRunExt) }

// load is the ticket's run, read from disk the first time; nil for none. m.mu is held.
func (m *mergeRuns) load(key string) *MergeRun {
	if r, ok := m.runs[key]; ok {
		return r
	}
	data, err := os.ReadFile(m.path(key))
	if err != nil {
		return nil
	}
	var r MergeRun
	if err := json.Unmarshal(data, &r); err != nil || r.Key != key {
		slog.Warn("merge run unreadable", "key", key, "error", err)
		return nil
	}
	r.Running = false
	m.runs[key] = &r
	return &r
}

// save stores the run, stamping it. m.mu is held.
func (m *mergeRuns) save(r *MergeRun) {
	r.Updated = timex.RFC3339(m.now())
	if i := r.at(); i >= 0 {
		r.Current = r.Steps[i].URL
	} else {
		r.Current = ""
	}
	stored := r.clone()
	stored.Running = false
	data, _ := json.MarshalIndent(stored, "", "  ")
	if err := fsx.WriteFileAtomic(m.path(r.Key), append(data, '\n')); err != nil {
		slog.Warn("merge run not saved", "key", r.Key, "error", err)
	}
	if m.publish != nil {
		m.publish(mergeRef(r), mergeRecord(r, m.space(r.Key)))
	}
}

// keys are the tickets with a run on disk or in memory, sorted. m.mu is held.
func (m *mergeRuns) keys() []string {
	var out []string
	for k := range m.runs {
		out = append(out, k)
	}
	ents, _ := os.ReadDir(m.dir)
	for _, e := range ents {
		k, ok := strings.CutSuffix(e.Name(), mergeRunExt)
		if ok && !e.IsDir() && keys.TicketKeyRe.MatchString(k) && !slices.Contains(out, k) {
			out = append(out, k)
		}
	}
	slices.Sort(out)
	return out
}

// view is a copy of the run as the routes answer it.
func (m *mergeRuns) view(r *MergeRun) MergeRun {
	v := r.clone()
	_, v.Running = m.loops[r.Key]
	return v
}

// all are every run kept, by key.
func (m *mergeRuns) all() []MergeRun {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []MergeRun{}
	for _, k := range m.keys() {
		if r := m.load(k); r != nil {
			out = append(out, m.view(r))
		}
	}
	return out
}

func (m *mergeRuns) get(key string) (MergeRun, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.load(key); r != nil {
		return m.view(r), true
	}
	return MergeRun{}, false
}

// ---- starting, pausing, retrying

// mergeRunErr is a refusal and its status.
type mergeRunErr struct {
	code int
	err  error
}

func (e *mergeRunErr) Error() string { return e.err.Error() }

func refuse(code int, format string, a ...any) error {
	return &mergeRunErr{code, fmt.Errorf(format, a...)}
}

// start starts the ticket's run in order, or resumes its unfinished one.
func (m *mergeRuns) start(key string, order []string, method string) (MergeRun, error) {
	if !keys.TicketKeyRe.MatchString(key) {
		return MergeRun{}, refuse(http.StatusBadRequest, "bad ticket key %q", key)
	}
	method = cmpOrStr(method, mergeDefaultMethod)
	if mergeRunFlags[method] == "" {
		return MergeRun{}, refuse(http.StatusBadRequest, "method %q is not squash, merge or rebase", method)
	}
	order, err := m.checkOrder(key, order)
	if err != nil {
		return MergeRun{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.load(key); r != nil && !r.Done {
		_, running := m.loops[key]
		switch {
		case slices.Equal(r.Order, order):
			r.Paused, r.PausedBy = false, ""
			if r.Failed != nil {
				m.clearFailure(r)
			}
			m.save(r)
			m.spawn(key)
			return m.view(r), nil
		case running:
			return MergeRun{}, refuse(http.StatusConflict, "%s's merge run is under way in another order: pause it first", key)
		}
	}
	now := timex.RFC3339(m.now())
	r := &MergeRun{Key: key, Method: method, Order: order, Started: now}
	for _, u := range order {
		r.Steps = append(r.Steps, MergeRunStep{URL: u, State: MergeStepPending, At: now})
	}
	m.runs[key] = r
	m.save(r)
	m.spawn(key)
	return m.view(r), nil
}

// checkOrder checks an order against the ticket's PRs, answering it in the ledger's spelling.
func (m *mergeRuns) checkOrder(key string, order []string) ([]string, error) {
	switch {
	case len(order) == 0:
		return nil, refuse(http.StatusBadRequest, "no pull requests to merge")
	case len(order) > mergeRunMaxPRs:
		return nil, refuse(http.StatusBadRequest, "%d pull requests, at most %d", len(order), mergeRunMaxPRs)
	}
	prs, code, err := m.prsOf(key)
	if err != nil {
		return nil, &mergeRunErr{cmpOrCode(code), err}
	}
	out := make([]string, 0, len(order))
	for _, u := range order {
		i := slices.IndexFunc(prs, func(p string) bool { return strings.EqualFold(p, strings.TrimSpace(u)) })
		switch {
		case i < 0:
			return nil, refuse(http.StatusBadRequest, "%s is not one of %s's pull requests", u, key)
		case slices.Contains(out, prs[i]):
			return nil, refuse(http.StatusBadRequest, "%s is in the order twice", u)
		}
		out = append(out, prs[i])
	}
	return out, nil
}

func cmpOrCode(code int) int {
	if code == 0 {
		return http.StatusInternalServerError
	}
	return code
}

// pause stops the run before its next merge (on), or resumes it.
func (m *mergeRuns) pause(key string, on bool) (MergeRun, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.load(key)
	if r == nil {
		return MergeRun{}, refuse(http.StatusNotFound, "%s has no merge run", key)
	}
	if r.Done {
		return m.view(r), nil
	}
	r.Paused, r.PausedBy = on, ""
	m.save(r)
	if on {
		m.wake(key)
	} else if r.Failed == nil {
		m.spawn(key)
	}
	return m.view(r), nil
}

// retry runs a failed run again from the PR it stopped at.
func (m *mergeRuns) retry(key string) (MergeRun, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.load(key)
	switch {
	case r == nil:
		return MergeRun{}, refuse(http.StatusNotFound, "%s has no merge run", key)
	case r.Failed == nil:
		return MergeRun{}, refuse(http.StatusConflict, "%s's merge run has not failed", key)
	}
	m.clearFailure(r)
	r.Paused, r.PausedBy = false, ""
	m.save(r)
	m.spawn(key)
	return m.view(r), nil
}

// clearFailure puts the failed step back to pending. m.mu is held.
func (m *mergeRuns) clearFailure(r *MergeRun) {
	for i := range r.Steps {
		if r.Steps[i].State == MergeStepFailed {
			r.Steps[i] = MergeRunStep{URL: r.Steps[i].URL, State: MergeStepPending, At: timex.RFC3339(m.now())}
		}
	}
	r.Failed = nil
}

// sendFailure sends the failure to the ticket's agent and notes when.
func (m *mergeRuns) sendFailure(ctx context.Context, key string) (MergeRun, error) {
	m.mu.Lock()
	r := m.load(key)
	if r == nil || r.Failed == nil {
		m.mu.Unlock()
		return MergeRun{}, refuse(http.StatusConflict, "%s's merge run has not failed", key)
	}
	text := mergeFailureText(r)
	m.mu.Unlock()
	if err := m.send(ctx, key, text); err != nil {
		return MergeRun{}, refuse(http.StatusBadGateway, "could not send it to the agent: %v", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if r.Failed != nil {
		r.Failed.Sent = timex.RFC3339(m.now())
		m.save(r)
	}
	return m.view(r), nil
}

// mergeFailureText is what the agent is told of a failure.
func mergeFailureText(r *MergeRun) string {
	var merged []string
	for _, s := range r.Steps {
		if s.State == MergeStepMerged {
			merged = append(merged, prName(s.URL))
		}
	}
	done := "Nothing is merged yet."
	if len(merged) > 0 {
		done = "Merged so far: " + strings.Join(merged, ", ") + "."
	}
	return fmt.Sprintf("The merge run of %s stopped at %s: %s. %s Fix it on its branch and push; once its CI is green, tell me, and I will retry the merge from there. Do not merge it yourself.",
		r.Key, r.Failed.URL, r.Failed.Reason, done)
}

// prName names a PR as OWNER/NAME#N.
func prName(url string) string {
	if !keys.ValidPRURL(url) {
		return url
	}
	row := github.PRRowOf(url)
	return row.Repo + "#" + strconv.Itoa(row.Number)
}

// ---- the loops

// spawn starts the ticket's loop, or wakes the one running. m.mu is held.
func (m *mergeRuns) spawn(key string) {
	if m.wake(key) || m.ctx.Err() != nil {
		return
	}
	wake := make(chan struct{}, 1)
	m.loops[key] = wake
	m.wg.Go(func() { m.loop(key, wake) })
}

// wake has the ticket's loop look now; false when none runs. m.mu is held.
func (m *mergeRuns) wake(key string) bool {
	ch, ok := m.loops[key]
	if ok {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	return ok
}

// pauseCutOff pauses the runs on disk a stop cut off (unfinished, unpaused, unfailed), so that none
// merges on its own after a restart: Resume merge is the user's (A-02). A step stopped mid-merge reads
// GitHub again once resumed.
func (m *mergeRuns) pauseCutOff() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, k := range m.keys() {
		if r := m.load(k); r != nil && !r.Done && !r.Paused && r.Failed == nil {
			slog.Info("merge run paused by a restart", "key", k, "current", r.Current)
			r.Paused, r.PausedBy = true, MergePausedByRestart
			m.save(r)
		}
	}
}

// stop ends the loops, waiting until deadline at most; a run stopped mid-merge resumes at the next
// start, where its step reads GitHub again.
func (m *mergeRuns) stop(deadline time.Time) {
	m.cancel()
	done := make(chan struct{})
	go func() { m.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Until(deadline)):
	}
}

// mergeNext is what a loop does after a look: look again now, after a poll, or stop.
type mergeNext int

const (
	mergeAgain mergeNext = iota
	mergeWait
	mergeStop
)

func (m *mergeRuns) loop(key string, wake chan struct{}) {
	defer func() {
		m.mu.Lock()
		delete(m.loops, key)
		m.mu.Unlock()
	}()
	for {
		next := m.advance(key)
		if m.ctx.Err() != nil {
			return
		}
		switch next {
		case mergeStop:
			m.mu.Lock()
			// a start, retry or resume that came in as this look ended must not be lost
			select {
			case <-wake:
				m.mu.Unlock()
				continue
			default:
			}
			delete(m.loops, key)
			m.mu.Unlock()
			return
		case mergeWait:
			select {
			case <-m.after(m.poll):
			case <-wake:
			case <-m.ctx.Done():
				return
			}
		}
	}
}

// advance looks once at the run's current PR and moves the run on: waiting for its CI, merging it,
// waiting for GitHub to report it merged, failing, pausing or ending.
func (m *mergeRuns) advance(key string) mergeNext {
	m.mu.Lock()
	r := m.load(key)
	if r == nil || r.Done || r.Failed != nil {
		m.mu.Unlock()
		return mergeStop
	}
	i := r.at()
	if i < 0 {
		r.Done = true
		m.save(r)
		m.mu.Unlock()
		slog.Info("merge run done", "key", key)
		return mergeStop
	}
	step := r.Steps[i]
	if r.Paused && step.State != MergeStepMerging {
		if step.State != MergeStepPending || step.Detail != "paused" {
			r.Steps[i].State, r.Steps[i].Detail = MergeStepPending, "paused"
			m.save(r)
		}
		m.mu.Unlock()
		return mergeStop
	}
	method := r.Method
	m.mu.Unlock()

	pr := m.gh.Read(m.ctx, step.URL)
	if m.ctx.Err() != nil {
		return mergeStop
	}
	act, state, detail := mergeVerdict(step, pr, m.now())

	m.mu.Lock()
	defer m.mu.Unlock()
	now := timex.RFC3339(m.now())
	set := func(state, detail string) {
		s := &r.Steps[i]
		if s.State != state {
			s.At = now
		}
		s.State, s.Detail = state, detail
	}
	switch act {
	case mergeActFail:
		m.fail(r, i, detail)
		return mergeStop
	case mergeActMerged:
		set(MergeStepMerged, detail)
		r.Steps[i].Asked = ""
		m.save(r)
		m.gh.Merged(step.URL)
		if r.at() < 0 {
			return mergeAgain // ends the run at the next look
		}
		return mergeWait // the next PR's CI restarts on its new base: read it after a poll
	case mergeActWait:
		set(state, detail)
		m.save(r)
		return mergeWait
	}
	if r.Paused {
		set(MergeStepPending, "paused")
		m.save(r)
		return mergeStop
	}
	set(MergeStepMerging, "merging")
	r.Steps[i].Asked = ""
	m.save(r)
	m.mu.Unlock()
	err := m.gh.Merge(m.ctx, key, step.URL, method)
	m.mu.Lock()
	if m.ctx.Err() != nil {
		return mergeStop // read again at the next start
	}
	if err != nil {
		m.fail(r, i, fmt.Sprintf("GitHub refused to merge %s: %s", prName(step.URL), strings.TrimRight(oneLine(err.Error()), ". ")))
		return mergeStop
	}
	r.Steps[i].Asked = timex.RFC3339(m.now())
	r.Steps[i].Detail = "merged; waiting for GitHub to report it"
	m.save(r)
	slog.Info("merge run merged", "key", key, "pr", step.URL)
	return mergeAgain
}

// fail stops the run at step i. m.mu is held.
func (m *mergeRuns) fail(r *MergeRun, i int, reason string) {
	now := timex.RFC3339(m.now())
	r.Steps[i].State, r.Steps[i].Detail, r.Steps[i].At, r.Steps[i].Asked = MergeStepFailed, reason, now, ""
	r.Failed = &MergeRunFailure{URL: r.Steps[i].URL, Reason: reason, At: now}
	m.save(r)
	slog.Warn("merge run stopped", "key", r.Key, "pr", r.Steps[i].URL, "reason", reason)
}

func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

type mergeAct int

const (
	mergeActWait mergeAct = iota
	mergeActMerge
	mergeActMerged
	mergeActFail
)

// mergeVerdict is what a run does with its step after reading its PR: wait (in state, saying detail),
// merge it, count it merged, or fail (detail the reason).
func mergeVerdict(step MergeRunStep, pr github.PRStatus, now time.Time) (act mergeAct, state, detail string) {
	name := prName(step.URL)
	asked, _ := time.Parse(time.RFC3339, step.Asked)
	waitState := MergeStepWaitingCI
	if step.State == MergeStepMerging {
		waitState = MergeStepMerging
	}
	switch {
	case pr.Error != "":
		return mergeActWait, waitState, "could not read it from GitHub: " + oneLine(pr.Error)
	case pr.State == "MERGED":
		return mergeActMerged, MergeStepMerged, ""
	case pr.State == "CLOSED":
		return mergeActFail, "", name + " was closed without merging"
	case step.State == MergeStepMerging && !asked.IsZero():
		if now.Sub(asked) > mergeConfirmMax {
			return mergeActFail, "", fmt.Sprintf("GitHub has not reported %s merged %s after the merge", name, mergeConfirmMax)
		}
		return mergeActWait, MergeStepMerging, "merged; waiting for GitHub to report it"
	case pr.Draft:
		return mergeActFail, "", name + " is a draft"
	case pr.Mergeable == "CONFLICTING" || pr.MergeState == "DIRTY":
		return mergeActFail, "", name + " has merge conflicts with its base"
	case pr.ReviewDecision == "CHANGES_REQUESTED":
		return mergeActFail, "", "changes were requested on " + name
	case pr.ReviewDecision == "REVIEW_REQUIRED":
		return mergeActFail, "", name + " needs an approving review"
	case pr.Checks == "red":
		var names []string
		for _, c := range pr.Failing {
			names = append(names, c.Name)
		}
		reason := "CI failed on " + name
		if len(names) > 0 {
			reason += " (" + strings.Join(names, ", ") + ")"
		}
		return mergeActFail, "", reason
	case pr.Checks == "running":
		return mergeActWait, MergeStepWaitingCI, "CI running"
	case pr.Checks != "green" && pr.Checks != "none":
		return mergeActWait, MergeStepWaitingCI, "waiting for CI to report"
	case pr.Mergeable == "UNKNOWN":
		return mergeActWait, MergeStepWaitingCI, "GitHub is checking whether it can merge"
	}
	return mergeActMerge, MergeStepMerging, ""
}

// ---- routes

type mergeRunRequest struct {
	Key    string   `json:"key"`
	Order  []string `json:"order"`
	Method string   `json:"method"`
	On     *bool    `json:"on"`
}

func routeMergeRuns(mux *http.ServeMux, of func() *mergeRuns) {
	handle := func(h func(m *mergeRuns, w http.ResponseWriter, r *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if err := terminal.TermCrossOrigin.Check(r); err != nil {
				httpx.HTTPErr(w, http.StatusForbidden, err)
				return
			}
			m := of()
			if m == nil {
				httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("the ticket routes are off"))
				return
			}
			h(m, w, r)
		}
	}
	post := func(do func(m *mergeRuns, ctx context.Context, req mergeRunRequest) (MergeRun, error)) http.HandlerFunc {
		return handle(func(m *mergeRuns, w http.ResponseWriter, r *http.Request) {
			req, err := decodeMergeRun(w, r)
			if err != nil {
				httpx.HTTPErr(w, http.StatusBadRequest, err)
				return
			}
			run, err := do(m, context.WithoutCancel(r.Context()), req)
			var refused *mergeRunErr
			switch {
			case errors.As(err, &refused):
				httpx.HTTPErr(w, refused.code, refused.err)
			case err != nil:
				httpx.HTTPErr(w, http.StatusInternalServerError, err)
			default:
				httpx.WriteJSON(w, run)
			}
		})
	}
	mux.HandleFunc("GET /api/tickets/merge", handle(func(m *mergeRuns, w http.ResponseWriter, r *http.Request) {
		key := r.URL.Query().Get("key")
		if key == "" {
			httpx.WriteJSON(w, map[string][]MergeRun{"runs": m.all()})
			return
		}
		if !keys.TicketKeyRe.MatchString(key) {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
			return
		}
		run, ok := m.get(key)
		if !ok {
			httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("%s has no merge run", key))
			return
		}
		httpx.WriteJSON(w, run)
	}))
	mux.HandleFunc("POST /api/tickets/merge", post(func(m *mergeRuns, _ context.Context, req mergeRunRequest) (MergeRun, error) {
		return m.start(req.Key, req.Order, req.Method)
	}))
	mux.HandleFunc("POST /api/tickets/merge/pause", post(func(m *mergeRuns, _ context.Context, req mergeRunRequest) (MergeRun, error) {
		if req.On == nil {
			return MergeRun{}, refuse(http.StatusBadRequest, "say on: true to pause, false to resume")
		}
		return m.pause(req.Key, *req.On)
	}))
	mux.HandleFunc("POST /api/tickets/merge/retry", post(func(m *mergeRuns, _ context.Context, req mergeRunRequest) (MergeRun, error) {
		return m.retry(req.Key)
	}))
	mux.HandleFunc("POST /api/tickets/merge/send", post(func(m *mergeRuns, ctx context.Context, req mergeRunRequest) (MergeRun, error) {
		return m.sendFailure(ctx, req.Key)
	}))
}

// decodeMergeRun reads a route's JSON body: one object of the request's fields alone.
func decodeMergeRun(w http.ResponseWriter, r *http.Request) (mergeRunRequest, error) {
	var req mergeRunRequest
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, mergeRunBody))
	if err != nil {
		return req, fmt.Errorf("cannot read the request: %w", err)
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		return req, fmt.Errorf("bad JSON body: %w", err)
	}
	if !keys.TicketKeyRe.MatchString(req.Key) {
		return req, fmt.Errorf("bad ticket key %q", req.Key)
	}
	return req, nil
}
