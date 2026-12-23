//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"weak"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/textx"
)

// A proposal of pieces and the making of them are jobs of the activity store (design/bg-work/SPEC.md
// round 2): breakup.propose asks Claude while the dialog is open or not, its events kept and replayed
// to every reader of GET /api/stacks/breakup/events?job=<record id>, its step line the step events'
// words, its result the pieces (kept 24 h, Spec.Review) and what was asked; breakup.create makes the
// groups, a part and a count for each, Stop taken between two groups. One workspace's proposal and
// making lock it, so that the two refuse each other; a second proposal joins the first.

const (
	breakupProposeJob     = "breakup.propose"
	breakupCreateJob      = "breakup.create"
	breakupProposeUsually = 75 * time.Second // measured 3.6 s and 71.9 s: Claude's call dominates
	breakupCreateUsually  = 20 * time.Second
	breakupJobKeep        = 10 * time.Minute // a proposal's events stay readable after it ends
)

// The steps of a proposal, in order.
const (
	breakupStepRead  = "read"
	breakupStepFit   = "fit"
	breakupStepAsk   = "ask"
	breakupStepCheck = "check"
)

// errBreakupStopped is a making stopped between two groups.
var errBreakupStopped = errors.New("stopped")

// breakupAsk is what a proposal was asked: its result keeps it, so that the dialog reopens as asked.
type breakupAsk struct {
	Mode         string `json:"mode"`
	Count        int    `json:"count"`
	Instructions string `json:"instructions"`
	After        string `json:"after,omitempty"` // what the making after left (breakupEarlier), not the whole workspace
}

// breakupLock is what a break-up of the workspace ws holds while it runs: the workspace, which the
// refusal names.
func breakupLock(ws string) []string { return []string{ws} }

// breakupHolds is what a break-up job joins on and locks, from its kept request, for a Retry after a
// restart: a proposal joins on its workspace, a making on nothing.
func breakupHolds(joins bool) func(activity.Record, *activity.Request) (string, []string) {
	return func(_ activity.Record, kept *activity.Request) (string, []string) {
		var in breakupRequest
		if kept == nil || json.Unmarshal(kept.Body, &in) != nil {
			return "", nil
		}
		ws := filepath.Clean(in.WS)
		if joins {
			return proposeJoin(ws, in.After), breakupLock(ws)
		}
		return "", breakupLock(ws)
	}
}

// proposeSpec is a proposal's job: about the workspace's key, on its Changes, joining the workspace's
// proposal that runs, its result waiting to be looked at.
func proposeSpec(ws, key string, ask breakupAsk) activity.Spec {
	body, _ := json.Marshal(breakupRequest{WS: ws, Mode: ask.Mode, Count: ask.Count, Instructions: ask.Instructions, After: ask.After})
	return activity.Spec{Name: breakupProposeJob, Key: key, Place: &activity.Place{View: "changes", Ref: ws}, Text: "Suggesting groups", Usually: breakupProposeUsually,
		Go: proposeGo(ws, ask.After, ""), Join: proposeJoin(ws, ask.After), Lock: breakupLock(ws), Review: true, Request: &activity.Request{Method: http.MethodPost, URL: "/api/stacks/breakup/propose", Body: body}}
}

// proposeGo is a proposal's Open, its workspace: the making whose leftovers it splits from its start,
// so that a dialog brought back while it runs follows the form it came from, and the proposal once
// suggested.
func proposeGo(ws, after, id string) *activity.Go {
	args := map[string]string{"path": ws}
	if after != "" {
		args["after"] = after
	}
	if id != "" {
		args["breakup"] = id
	}
	raw, _ := json.Marshal(args)
	return &activity.Go{Label: "Open", View: "workspace", Args: raw}
}

// proposeJoin is what a proposal joins on: its workspace's proposal asking for the same, the whole
// workspace or what a making left.
func proposeJoin(ws, after string) string {
	if after == "" {
		return ws
	}
	return ws + "\x00after " + after
}

// proposeRun is a proposal's work: its events opened under the record's id, each step's words its
// step line.
func (b *breakups) proposeRun(a agentrun.AgentHost, ws string, ask breakupAsk) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		w := b.walks.open(j.ID(), func(ev agentrun.WalkEvent) {
			if ev.Type == "step" {
				j.Step(ev.Text)
			}
		})
		defer b.walks.close(w)
		done := b.propose(ctx, w, a, ws, ask)
		stopped := ctx.Err() != nil
		if stopped && done.Error != "" {
			done = breakupFailed(agentrun.ErrWalkCancelled)
		}
		w.Emit(done)
		return proposalEnded(j.ID(), ws, ask, done)
	}
}

// proposalEnded is how a proposal ended, as its record says it: "Suggested 3 groups", its pieces
// and what was asked the result, Open the workspace (its dialog reopens them, CB.jobs.kind); "No groups suggested: <why>"; stopped,
// "Stopped: no groups suggested".
func proposalEnded(id, ws string, ask breakupAsk, done agentrun.WalkEvent) (activity.Result, error) {
	if done.OK == nil || !*done.OK || done.Data == nil {
		if done.Error == agentrun.ErrWalkCancelled.Error() {
			return activity.Result{Text: "Stopped: no groups suggested"}, agentrun.ErrWalkCancelled
		}
		return activity.Result{Text: "No groups suggested: " + done.Error}, errors.New(done.Error)
	}
	var data map[string]json.RawMessage
	if err := json.Unmarshal(*done.Data, &data); err != nil {
		return activity.Result{}, fmt.Errorf("its pieces cannot be read: %w", err)
	}
	var pieces []json.RawMessage
	_ = json.Unmarshal(data["pieces"], &pieces)
	data["ask"], _ = json.Marshal(ask)
	raw, _ := json.Marshal(data)
	return activity.Result{Text: "Suggested " + textx.Counted(len(pieces), "group"), Result: raw, Go: proposeGo(ws, ask.After, id)}, nil
}

// proposeAgain is Retry of a proposal: its kept request checked again and asked again.
func (b *breakups) proposeAgain(_ *http.Request, _ activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	var in breakupRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, fmt.Errorf("its request cannot be read again: %w", err)
	}
	a := agentrun.AgentHostOf(b.s)
	if a == nil {
		return nil, errors.New("the agent routes are off: no Claude to propose pieces with")
	}
	if _, _, _, err := b.where(in.WS); err != nil {
		return nil, err
	}
	ws := filepath.Clean(in.WS)
	return b.proposeRun(a, ws, breakupAsk{Mode: in.Mode, Count: in.Count, Instructions: in.Instructions, After: in.After}), nil
}

// createSpec is a making's job: about the workspace's key, on its stack, its request kept for Retry.
func createSpec(m *breakupMaking, in breakupRequest) activity.Spec {
	in.WS, in.Dry = m.sp.ws, false
	body, _ := json.Marshal(in)
	args, _ := json.Marshal(map[string]string{"path": m.sp.ws, "pane": "stacks"})
	return activity.Spec{Name: breakupCreateJob, Key: m.sp.key, Place: &activity.Place{View: "stack", Ref: m.sp.root}, Text: "Making " + textx.Counted(len(m.plan.pieces), "group"),
		Usually: breakupCreateUsually, Lock: breakupLock(m.sp.ws), Go: &activity.Go{Label: "Open stack", View: "workspace", Args: args},
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/stacks/breakup", Body: body}}
}

// breakupSteps hears a making's pieces: next before piece i starts, false to stop there; made once it
// is made.
type breakupSteps struct {
	next func(i int) bool
	made func(i int)
}

// createRun is a making's work: each group a part, counted as it is made; Stop waits for the group
// being made and stops before the next. What it made goes through discovery and the build check, done
// or stopped; a failure undid it, the group it failed on failed and the ones it had made undone.
func (b *breakups) createRun(m *breakupMaking) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		defer m.release()
		n := len(m.plan.pieces)
		parts := make([]activity.Part, n)
		for i, piece := range m.plan.pieces {
			parts[i] = activity.Part{Key: piece.id, Text: piece.title, State: "queued"}
		}
		j.Parts(parts)
		j.Count(0, n)
		var mu sync.Mutex
		at := -1
		defer context.AfterFunc(ctx, func() {
			mu.Lock()
			defer mu.Unlock()
			if at >= 0 && parts[at].State == "running" {
				j.Step("Stopping after " + parts[at].Key + "…")
			}
		})()
		ans := m.ans
		notes := len(ans.Notes)
		err := b.make(context.WithoutCancel(ctx), m.sp, m.plan, &ans, breakupSteps{
			next: func(i int) bool {
				mu.Lock()
				defer mu.Unlock()
				if ctx.Err() != nil {
					return false
				}
				at, parts[i].State = i, "running"
				j.Parts(parts)
				j.Step("Making " + parts[i].Key + ": " + parts[i].Text)
				return true
			},
			made: func(i int) {
				mu.Lock()
				defer mu.Unlock()
				parts[i].State = "done"
				j.Parts(parts)
				j.Count(i+1, n)
			},
		})
		made := len(ans.Groups)
		if err != nil && !errors.Is(err, errBreakupStopped) {
			mu.Lock()
			var undid []string
			for i := range parts {
				switch {
				case i == at:
					parts[i].State, parts[i].Error = "failed", err.Error()
				case parts[i].State == "done":
					undid = append(undid, parts[i].Key)
					parts[i].State, parts[i].Text = "undone", parts[i].Text+" (undone)"
				}
			}
			j.Parts(parts)
			mu.Unlock()
			ans.Error = err.Error()
			raw, _ := json.Marshal(ans)
			also := ans.Notes[notes:]
			if len(undid) > 0 {
				also = append([]string{"Undid " + textx.AndList(undid)}, also...)
			}
			return activity.Result{Text: "Not made: " + err.Error(), Also: strings.Join(also, "; "), Result: raw}, err
		}
		ans.Rest = err != nil && made > 0
		if made > 0 {
			b.s.Discover()
			for i := range ans.Groups {
				ans.Groups[i].Project = b.spaces.ProjectOf(ans.Groups[i].Path)
			}
		}
		raw, _ := json.Marshal(stackCheckAfterBreakup(b.s, ans))
		if err != nil {
			return activity.Result{Text: fmt.Sprintf("Stopped: made %d of %d groups", made, n), Result: raw}, err
		}
		return activity.Result{Text: "Made " + textx.Counted(made, "group"), Result: raw}, nil
	}
}

// createAgain is Retry of a making: its kept request checked again, and made again. Its run claims the
// workspace, not the Retry: the runner may refuse the run, and a run that never starts never releases.
func (b *breakups) createAgain(_ *http.Request, _ activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	var in breakupRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, fmt.Errorf("its request cannot be read again: %w", err)
	}
	in.Dry = true
	m, no := b.ready(context.Background(), in)
	if no != nil {
		return nil, no
	}
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		release, started, ok := b.claim(m.sp.ws)
		if !ok {
			return activity.Result{}, errBreakupClaimed
		}
		started(j.ID())
		m.started, m.release = started, release
		return b.createRun(m)(ctx, j)
	}, nil
}

// createNoRetry is why a making cannot run again: groups it made are there, stopped or cut off by a
// restart (the one being made may be half made), and Retry makes every piece, the made ones refused
// as there already. What it left breaks up anew after it (breakupRequest.After), its changes read
// with ?after=, as long as no group may be half made.
func createNoRetry(r activity.Record) string {
	if r.Job == nil {
		return ""
	}
	var made, half []string
	for _, p := range r.Job.Parts {
		switch p.State {
		case "done":
			made = append(made, p.Key)
		case "running":
			half = append(half, p.Key)
		}
	}
	var whys []string
	if len(made) > 0 {
		whys = append(whys, textx.AndList(made)+" "+textx.Plural(len(made), "is", "are")+" made already")
	}
	if len(half) > 0 {
		whys = append(whys, textx.AndList(half)+" may be half made, as Workbench stopped")
	}
	if len(whys) == 0 {
		return ""
	}
	return strings.Join(whys, " and ") + ": break up what is left anew"
}

// breakupWalks keeps each proposal's events by its record's id: while it runs, and keep after.
type breakupWalks struct {
	mu   sync.Mutex
	keep time.Duration
	jobs map[string]*agentrun.WalkJob
}

func newBreakupWalks(keep time.Duration) *breakupWalks {
	return &breakupWalks{keep: keep, jobs: map[string]*agentrun.WalkJob{}}
}

// open is the events of a run of the record id, heard as each is kept: the ones a reader is waiting
// on already, or new ones (a Retry's run starts afresh).
func (bw *breakupWalks) open(id string, heard func(agentrun.WalkEvent)) *agentrun.WalkJob {
	bw.mu.Lock()
	defer bw.mu.Unlock()
	w := bw.jobs[id]
	if w == nil || walkDone(w) {
		w = &agentrun.WalkJob{ID: id, Kind: "breakup", Cancel: func() {}, Changed: make(chan struct{})}
		bw.jobs[id] = w
	}
	w.Heard = heard
	return w
}

// waiting is the events of the record id for a reader that comes before its run opened them.
func (bw *breakupWalks) waiting(id string) *agentrun.WalkJob {
	bw.mu.Lock()
	defer bw.mu.Unlock()
	if w := bw.jobs[id]; w != nil {
		return w
	}
	w := &agentrun.WalkJob{ID: id, Kind: "breakup", Cancel: func() {}, Changed: make(chan struct{})}
	bw.jobs[id] = w
	return w
}

// ended closes the events of a proposal that ended without its run closing them (stopped before its
// run began, or its run broke), so that no reader waits on them: done, failed with its words, or
// cancelled. Events nobody asked for yet are kept so, for a reader that comes after; a walk its run
// closed ignores this second done.
func (bw *breakupWalks) ended(r activity.Record) {
	w := bw.waiting(r.ID)
	err := errors.New(r.Text)
	if r.State == activity.StateStopped {
		err = agentrun.ErrWalkCancelled
	}
	w.Emit(breakupFailed(err))
	bw.close(w)
}

func walkDone(w *agentrun.WalkJob) bool {
	_, _, done, _ := w.Since(math.MaxInt)
	return done
}

// close keeps w's events readable for keep, then forgets them, unless a later run has the id's.
func (bw *breakupWalks) close(w *agentrun.WalkJob) {
	// the keep holds bw and w weakly: a test's server goes with its test, not a keep later
	id, owner, walk := w.ID, weak.Make(bw), weak.Make(w)
	time.AfterFunc(bw.keep, func() {
		bw := owner.Value()
		if bw == nil {
			return
		}
		bw.mu.Lock()
		defer bw.mu.Unlock()
		if w := bw.jobs[id]; w != nil && w == walk.Value() {
			delete(bw.jobs, id)
		}
	})
}

func (bw *breakupWalks) job(id string) *agentrun.WalkJob {
	bw.mu.Lock()
	defer bw.mu.Unlock()
	return bw.jobs[id]
}

// handleEvents streams a proposal's events by its record's id: a proposal queued or running whose
// run has not opened them yet is waited on.
func (b *breakups) handleEvents(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("job")
	j := b.walks.job(id)
	if j == nil {
		if rec, _, err := b.runner.Get(id); err == nil && rec.Job != nil && rec.Job.Name == breakupProposeJob {
			switch rec.State {
			case activity.StateQueued, activity.StateRunning:
				j = b.walks.waiting(id)
			case activity.StateStopped, activity.StateFailed:
				// ended before its run opened its events, the runner not yet telling its end (Ended):
				// they end as Ended will end them
				b.walks.ended(rec)
				j = b.walks.job(id)
			}
		}
	}
	if j == nil {
		httpx.WriteJSONCode(w, http.StatusNotFound, breakupRefused{Error: "unknown job"})
		return
	}
	agentrun.ServeEvents(w, r, j)
}

// propose is a proposal's job: it reads the workspace's changes, writes the prompt and each file's
// whole patch into a scratch folder, asks Claude, which may read the patches and the repos with
// read-only tools (breakupRun), and checks its answer, a step event as each step starts and once it
// knows its numbers, Claude's reads in plain words (breakupToolWords). The scratch folder goes when the
// job ends, however it ends.
func (b *breakups) propose(ctx context.Context, j *agentrun.WalkJob, a agentrun.AgentHost, ws string, ask breakupAsk) agentrun.WalkEvent {
	mode, count, instructions := ask.Mode, ask.Count, ask.Instructions
	step := func(name, text string) { j.Emit(agentrun.WalkEvent{Type: "step", Name: name, Text: text}) }
	step(breakupStepRead, "Reading the changes")
	whole, _, err := b.read(ctx, ws)
	if err != nil {
		return breakupFailed(err)
	}
	sp, known := whole, whole.known()
	var e *breakupEarlier
	if ask.After != "" {
		var no *breakupNo
		if e, no = b.earlier(whole.ws, ask.After); no == nil {
			_, no = b.madePlan(ctx, whole, e)
		}
		if no != nil {
			return breakupFailed(no)
		}
		sp = whole.left(e.pieces)
		known = sp.known()
		known.taken = breakupTaken(known.hunks, e.pieces)
	}
	step(breakupStepRead, sp.readLine())
	diffs := breakupDiffs(sp)
	scratch, err := breakupScratch(sp, diffs)
	if err != nil {
		return breakupFailed(fmt.Errorf("cannot write the patches for Claude to read: %w", err))
	}
	defer os.RemoveAll(scratch)
	prompt, fit, err := breakupPrompt(sp, mode, count, instructions, diffs, scratch, breakupPromptPatch)
	if err != nil {
		return breakupFailed(err)
	}
	step(breakupStepFit, fit.line())
	step(breakupStepAsk, "Asking Claude")
	var tools breakupToolCount
	j.Rewrite = breakupToolWords(scratch, sp.ws, &tools)
	started := time.Now()
	res, err := a.TextRun(ctx, agentrun.TextCall{Kind: "breakup", Started: "Waiting for its answer", Model: b.s.Cfg.AgentModel, Effort: breakupEffort,
		Rules: breakupRules, Prompt: prompt, Timeout: b.timeout, Job: j, Tools: agentrun.ReadTools, Dir: scratch, Dirs: sp.repoDirs()})
	a.NoteTidy(a.Clock(), res.CostUSD)
	slog.Info("break-up proposed", "workspace", sp.ws, "files", fit.Files, "patched", fit.Patched, "hunks", fit.Hunks, "promptBytes", len(prompt), "reads", tools.reads.Load(),
		"searches", tools.searches.Load(), "costUSD", res.CostUSD, "durationMs", res.DurationMs, "turns", res.Turns, "error", err)
	if err == nil {
		step(breakupStepAsk, tools.line(time.Since(started)))
	}
	var prop breakupProposal
	if err == nil {
		prop, err = breakupDecode(res.Text)
	}
	if err != nil {
		return breakupFailed(err)
	}
	step(breakupStepCheck, "Checking the answer")
	out, found := prop.check(known, mode)
	out.Warnings = b.dryWarnings(ctx, whole, mode, out, e)
	step(breakupStepCheck, found.line())
	raw, err := json.Marshal(out)
	if err != nil {
		return breakupFailed(err)
	}
	ok, data := true, json.RawMessage(raw)
	return agentrun.WalkEvent{Type: "done", OK: &ok, Data: &data}
}

// dryWarnings puts a checked proposal through the dry run a hand-made plan gets, for the warnings its
// groups would meet; one that does not plan or build has none, and is logged.
func (b *breakups) dryWarnings(ctx context.Context, sp *breakupSpace, mode string, prop breakupProposal, made *breakupEarlier) []breakupWarning {
	var in []breakupPieceIn
	for _, piece := range prop.Pieces {
		in = append(in, breakupPieceIn{Title: piece.Title, Files: piece.Files, Hunks: piece.Hunks})
	}
	plan, err := sp.plan(mode, in, made)
	if err == nil {
		err = b.build(ctx, plan)
	}
	if err != nil {
		slog.Warn("break-up proposal: its dry run failed", "workspace", sp.ws, "error", err)
		return nil
	}
	return b.warnings(ctx, sp, plan)
}

func breakupFailed(err error) agentrun.WalkEvent {
	if errors.Is(err, agentrun.ErrWalkCancelled) {
		err = agentrun.ErrWalkCancelled
	}
	return agentrun.WalkEvent{Type: "done", OK: new(bool), Error: err.Error()}
}

// readLine is the read step's line once the changes are read: how many files, lines and repos.
func (sp *breakupSpace) readLine() string {
	files, add, del := 0, 0, 0
	for _, src := range sp.sources {
		for _, f := range src.files {
			files, add, del = files+1, add+f.Add, del+f.Del
		}
	}
	return fmt.Sprintf("Reading the changes: %s, +%s −%s, in %s", textx.Counted(files, "file"), thousands(add), thousands(del), textx.Counted(len(sp.sources), "repo"))
}

// thousands writes n with commas between its thousands, as the dialog's head line does.
func thousands(n int) string {
	s := strconv.Itoa(n)
	for i := len(s) - 3; i > 0 && s[i-1] != '-'; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

// line is the fit step's line: whose patches Claude has whole, and that it knows where every other
// file changes and may read it.
func (f breakupFit) line() string {
	var b strings.Builder
	switch {
	case f.Patched == f.Files-f.Binary:
		fmt.Fprintf(&b, "What Claude gets: the diffs of all %s", textx.Counted(f.Files-f.Binary, "file"))
	default:
		where := "each of the " + thousands(f.Hunked) + " files changes"
		if f.Hunked == 1 {
			where = "the 1 file changes"
		}
		hunks := thousands(f.Hunks) + textx.Plural(f.Hunks, " hunk", " hunks")
		if f.HunksCut {
			hunks += ", the longest lists cut"
		}
		fmt.Fprintf(&b, "What Claude gets: where %s (%s)", where, hunks)
		if f.Patched > 0 {
			fmt.Fprintf(&b, ", and the whole diffs of the %d smallest; it reads the rest as it needs", f.Patched)
		} else {
			b.WriteString("; it reads the diffs as it needs")
		}
	}
	if f.Binary > 0 {
		fmt.Fprintf(&b, "; %d binary", f.Binary)
	}
	return b.String()
}

// line is the check step's line: the groups the answer proposed, and what checking it changed.
func (c breakupChecked) line() string {
	proposed := c.Pieces
	if c.Left > 0 && c.Folded == 0 {
		proposed--
	}
	parts := []string{"Checking the answer: " + textx.Counted(proposed, "group") + " proposed"}
	if c.Left > 0 {
		parts = append(parts, fmt.Sprintf("%s left out went into %s", textx.Counted(c.Left, "file"), breakupRestTitle))
	}
	if c.Dropped > 0 {
		parts = append(parts, fmt.Sprintf("%d made up or doubled, dropped", c.Dropped))
	}
	if c.Folded > 0 {
		parts = append(parts, fmt.Sprintf("%d past %d folded into the last", c.Folded, breakupMaxPieces))
	}
	if c.Split > 0 {
		parts = slices.Insert(parts, 1, textx.Counted(c.Split, "file")+" split across groups")
	}
	if c.Joined > 0 {
		parts = append(parts, fmt.Sprintf("%s left out joined their file's last group", textx.Counted(c.Joined, "change")))
	}
	if c.Undone > 0 {
		parts = append(parts, fmt.Sprintf("%d %s undone: separate groups cannot share a block", c.Undone, textx.Plural(c.Undone, "cut", "cuts")))
	}
	if len(parts) == 1+min(c.Split, 1) {
		parts = append(parts, map[bool]string{true: "every change placed once", false: "every file placed once"}[c.Split > 0])
	}
	return strings.Join(parts, "; ")
}

// repoDirs are the folders of the workspace's repos that changed.
func (sp *breakupSpace) repoDirs() []string {
	var out []string
	for _, src := range sp.sources {
		out = append(out, src.dir)
	}
	return out
}

// breakupToolCount counts what Claude read and searched in a proposal.
type breakupToolCount struct{ reads, searches atomic.Int64 }

// line is the ask step's line once Claude answered: how long it took, what it read and searched.
func (c *breakupToolCount) line(took time.Duration) string {
	line := fmt.Sprintf("Asking Claude: answered in %ds", int(took.Round(time.Second)/time.Second))
	if r, s := int(c.reads.Load()), int(c.searches.Load()); r+s > 0 {
		line += fmt.Sprintf(" after %d %s and %d %s", r, textx.Plural(r, "read", "reads"), s, textx.Plural(s, "search", "searches"))
	}
	return line
}

// breakupToolWords rewrites a proposal's tool events in plain words, as their text: "Reading the diff
// of api/cache.go" for a patch of scratch, "Reading api/cache.go" for a file of the workspace ws,
// "Searching for TokenCache", "Looking for **/*.go"; and counts them.
func breakupToolWords(scratch, ws string, n *breakupToolCount) func(agentrun.WalkEvent) agentrun.WalkEvent {
	roots := func(dir string) []string {
		if real, err := filepath.EvalSymlinks(dir); err == nil && real != dir {
			return []string{dir, real}
		}
		return []string{dir}
	}
	scratches, spaces := roots(scratch), roots(ws)
	place := func(path string) (string, bool) {
		if !filepath.IsAbs(path) {
			return path, true // ToolEvent made it relative to scratch, the run's directory
		}
		for _, dir := range scratches {
			if r, err := filepath.Rel(dir, path); err == nil && filepath.IsLocal(r) {
				return r, true
			}
		}
		for _, dir := range spaces {
			if r, err := filepath.Rel(dir, path); err == nil && filepath.IsLocal(r) {
				return r, false
			}
		}
		return path, false
	}
	in := func(path string) string {
		if path == "" || path == "." {
			return ""
		}
		p, patch := place(path)
		if patch {
			return " in the diffs of " + p
		}
		return " in " + p
	}
	return func(ev agentrun.WalkEvent) agentrun.WalkEvent {
		if ev.Type != "tool" {
			return ev
		}
		switch ev.Name {
		case "Read":
			n.reads.Add(1)
			p, patch := place(ev.Detail)
			if trimmed, ok := strings.CutSuffix(p, ".patch"); patch && ok {
				ev.Text = "Reading the diff of " + trimmed
			} else {
				ev.Text = "Reading " + p
			}
		case "Grep":
			n.searches.Add(1)
			ev.Text = "Searching for " + ev.Detail + in(ev.Path)
		case "Glob":
			n.searches.Add(1)
			ev.Text = "Looking for " + ev.Detail + in(ev.Path)
		default:
			ev.Text = "Using " + ev.Name
		}
		return ev
	}
}
