//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/textx"
)

// A proposal of pieces runs as a job (stackbreakup.go): the walkthrough's kind, its events kept and
// replayed to every reader of GET /api/stacks/breakup/events, a step event as each of its steps
// starts or learns more.

const breakupJobKeep = 10 * time.Minute // a finished proposal's events stay readable

// The steps of a proposal, in order.
const (
	breakupStepRead  = "read"
	breakupStepFit   = "fit"
	breakupStepAsk   = "ask"
	breakupStepCheck = "check"
)

// breakupJobs are the proposals: the running one of each workspace, and every one by id until keep
// after it finished.
type breakupJobs struct {
	mu       sync.Mutex
	keep     time.Duration
	jobs     map[string]*agentrun.WalkJob
	running  map[string]*agentrun.WalkJob // by workspace
	stopping bool
}

func newBreakupJobs(keep time.Duration) *breakupJobs {
	return &breakupJobs{keep: keep, jobs: map[string]*agentrun.WalkJob{}, running: map[string]*agentrun.WalkJob{}}
}

// start runs a proposal for the workspace ws unless one runs already, which it returns instead. run
// returns the done event; one that failed after a cancel ends as cancelled.
func (bj *breakupJobs) start(ws string, run func(ctx context.Context, j *agentrun.WalkJob) agentrun.WalkEvent) (started, running *agentrun.WalkJob) {
	bj.mu.Lock()
	defer bj.mu.Unlock()
	if j := bj.running[ws]; j != nil {
		return nil, j
	}
	ctx, cancel := context.WithCancel(context.Background())
	if bj.stopping {
		cancel()
	}
	j := &agentrun.WalkJob{ID: textx.RandomHex(8), Kind: "breakup", Cancel: cancel, Changed: make(chan struct{})}
	bj.jobs[j.ID], bj.running[ws] = j, j
	go func() {
		defer cancel()
		done := run(ctx, j)
		if ctx.Err() != nil && done.Error != "" {
			done = breakupFailed(agentrun.ErrWalkCancelled)
		}
		bj.mu.Lock()
		delete(bj.running, ws)
		bj.mu.Unlock()
		j.Emit(done)
		time.AfterFunc(bj.keep, func() {
			bj.mu.Lock()
			delete(bj.jobs, j.ID)
			bj.mu.Unlock()
		})
	}()
	return j, nil
}

func (bj *breakupJobs) job(id string) *agentrun.WalkJob {
	bj.mu.Lock()
	defer bj.mu.Unlock()
	return bj.jobs[id]
}

// stop cancels the proposals running, as Workbench stops, and waits until they ended, at most until
// deadline; one started after it runs nothing.
func (bj *breakupJobs) stop(deadline time.Time) {
	bj.mu.Lock()
	bj.stopping = true
	jobs := slices.Collect(maps.Values(bj.running))
	bj.mu.Unlock()
	agentrun.StopJobs(jobs, deadline)
}

func (b *breakups) handleEvents(w http.ResponseWriter, r *http.Request) {
	j := b.jobs.job(r.FormValue("job"))
	if j == nil {
		httpx.WriteJSONCode(w, http.StatusNotFound, breakupRefused{Error: "unknown job"})
		return
	}
	agentrun.ServeEvents(w, r, j)
}

func (b *breakups) handleCancel(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Job string `json:"job"`
	}
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		httpx.WriteJSONCode(w, http.StatusBadRequest, breakupRefused{Error: err.Error()})
		return
	}
	j := b.jobs.job(in.Job)
	if j == nil {
		httpx.WriteJSONCode(w, http.StatusNotFound, breakupRefused{Error: "unknown job"})
		return
	}
	j.Cancel()
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

// propose is a proposal's job: it reads the workspace's changes, writes the prompt and each file's
// whole patch into a scratch folder, asks Claude, which may read the patches and the repos with
// read-only tools (breakupRun), and checks its answer, a step event as each step starts and once it
// knows its numbers, Claude's reads in plain words (breakupToolWords). The scratch folder goes when the
// job ends, however it ends.
func (b *breakups) propose(ctx context.Context, j *agentrun.WalkJob, a agentrun.AgentHost, ws, mode string, count int, instructions string) agentrun.WalkEvent {
	step := func(name, text string) { j.Emit(agentrun.WalkEvent{Type: "step", Name: name, Text: text}) }
	step(breakupStepRead, "Reading the changes")
	sp, _, err := b.read(ctx, ws)
	if err != nil {
		return breakupFailed(err)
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
		return breakupFailed(fmt.Errorf("no pieces were proposed: %w", err))
	}
	step(breakupStepCheck, "Checking the answer")
	out, found := prop.check(sp.known(), mode)
	out.Warnings = b.dryWarnings(ctx, sp, mode, out)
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
func (b *breakups) dryWarnings(ctx context.Context, sp *breakupSpace, mode string, prop breakupProposal) []breakupWarning {
	var in []breakupPieceIn
	for _, piece := range prop.Pieces {
		in = append(in, breakupPieceIn{Title: piece.Title, Files: piece.Files, Hunks: piece.Hunks})
	}
	plan, err := sp.plan(mode, in)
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
