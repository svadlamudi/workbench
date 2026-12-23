//go:build darwin || linux

package tickets

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"weak"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// The build check: whether each group of a stack builds on its own (docs/hunks design, section 5).
// Git makes a group correctly that still does not compile when a change in it needs code another
// group adds, so after Create (stackbreakup.go) Workbench runs a command in each repo of each new
// group and keeps what it said. It is advice: nothing waits for it, and a result reads "builds",
// never "works".
//
// The command of a repo is the first that applies (stackCheckCommand): checks' own, by the repo's
// name, or "off" (config.EffectiveChecks: Workbench's settings, then the ticket plugin's
// repos.<name>.build); go.mod: go build -o /dev/null ./... && go vet ./...; package.json: its
// typecheck script, else its build script, run with pnpm, yarn, bun or npm by the lock file there,
// and none without node_modules; Cargo.toml: cargo check --all-targets. A repo with none is not
// checked, saying why.
//
// POST /api/stacks/check {root, groups?} starts a check of the stack at root, <spaces>/<KEY>-stack,
// of the groups named (all by default), and answers 202 {job}; 409 {error, job} names the one
// running for the stack. Create starts one for the groups it made and answers at once, the job in
// its answer's check; one running for the stack then goes first. A Stacked stack (a group recorded
// as built on another, stackLocalBase) is checked a group at a time in stack order, so each reuses
// what the one before it compiled; a Separate one check_parallel groups at a time; a group's repos
// one after another. A failure does not stop the run. A command has check_timeout (5m), the run 30
// minutes; over its time a command's process group gets SIGTERM, then SIGKILL stackCheckGrace later,
// as Stop and Workbench stopping end the one running. The first time a repo fails, the same command
// runs once on the commit its groups forked from, in a throwaway worktree: failing there too, the
// repo's failures read "base", failing on main as well. After each command git status must be as it
// was: the files it wrote are named, and left.
//
// GET /api/stacks/check/events?job= streams the job's events as the walkthrough's do: plan {data:
// {mode, units: [{group, repo, cmd, reason}]}} first, then a step {data: {group, repo, state, cmd,
// reason, code, ms, tail, left}} as each command starts (state run) and ends (pass, fail, skip,
// timeout, stopped or base), then done {ok, data: {groups, failing, ms}}. POST
// /api/stacks/check/cancel {job} stops it: the one running reads stopped, the rest not checked. GET
// /api/stacks/check/output?root=&group=&repo= is one result's whole output, as text.
//
// Each result is kept beside the config (stackchecks/<KEY>.json, the output in stackchecks/<KEY>/),
// with the commit it was for and up to stackCheckOutputMax of output; GET /api/stacks gives each
// group's as check {state, at, stale, repos}, stale once a repo's branch moved past the commit, and
// the running job as checkJob.

const (
	stackCheckKeep      = 10 * time.Minute // a finished check's events stay readable
	stackCheckOutputMax = 1 << 20          // bytes of a command's output kept
	stackCheckTailLines = 20               // lines of the output a result shows
	stackCheckTailMax   = 4 << 10          // bytes of them
	stackCheckLeftMax   = 20               // files left behind a result names
	stackCheckDir       = "stackchecks"
)

const (
	stackCheckRunMax = 30 * time.Minute // a whole run
	stackCheckGrace  = 5 * time.Second  // from SIGTERM to SIGKILL
)

// A result's states.
const (
	checkRun     = "run"
	checkPass    = "pass"
	checkFail    = "fail"
	checkSkip    = "skip"
	checkTimeout = "timeout"
	checkStopped = "stopped"
	checkBase    = "base" // it fails, and so does the commit its groups forked from
)

const (
	checkNoCommand = "no build command"
	checkNoDeps    = "dependencies not installed"
	checkOff       = "turned off in checks"
	checkWasStop   = "stopped before it ran"
	checkOutOfTime = "the check ran out of its 30 minutes"
)

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerStackCheck) }

// registerStackCheck adds the build check's routes where terminals are allowed: it runs the repos'
// own commands, through the login shell, as the ticket routes run theirs.
func registerStackCheck(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	sc := stackChecksOf(s)
	publishStackChecks(s, sc)
	s.OnStop(sc.stop)
	mux.HandleFunc("POST /api/stacks/check", stackCheckOrigin(sc.handleStart))
	mux.HandleFunc("GET /api/stacks/check/events", stackCheckOrigin(sc.handleEvents))
	mux.HandleFunc("POST /api/stacks/check/cancel", stackCheckOrigin(sc.handleCancel))
	mux.HandleFunc("GET /api/stacks/check/output", stackCheckOrigin(sc.handleOutput))
}

func stackCheckOrigin(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.WriteJSONCode(w, http.StatusForbidden, breakupRefused{Error: err.Error()})
			return
		}
		h(w, r)
	}
}

// stackCheckRepo is a repo's result, as the events, the saved results and GET /api/stacks give it.
type stackCheckRepo struct {
	Repo   string   `json:"repo"`
	State  string   `json:"state"`
	Cmd    string   `json:"cmd,omitempty"`
	Reason string   `json:"reason,omitempty"` // why it was not run
	Code   int      `json:"code"`
	Ms     int64    `json:"ms"`
	Tail   string   `json:"tail,omitempty"` // the output's last lines
	Left   []string `json:"left,omitempty"` // files the command wrote
	Head   string   `json:"head,omitempty"` // the commit it checked
	Output bool     `json:"output,omitempty"`
}

// stackCheckStep is a step event's data.
type stackCheckStep struct {
	Group string `json:"group"`
	stackCheckRepo
}

// stackCheckGroup is a group's results as saved: its branch then, when the check started, a repo each.
type stackCheckGroup struct {
	Branch string           `json:"branch"`
	At     time.Time        `json:"at"`
	Repos  []stackCheckRepo `json:"repos"`
}

// stackCheckView is a group's results as GET /api/stacks gives them: the group's state (the worst of
// its repos'), when it was checked, whether a repo moved on since, and each repo's.
type stackCheckView struct {
	State string           `json:"state"`
	At    time.Time        `json:"at"`
	Stale bool             `json:"stale"`
	Repos []stackCheckRepo `json:"repos"`
}

// stackChecks are a server's build checks: the jobs, and the results kept, by the ticket's key.
type stackChecks struct {
	s   *serverpkg.Server
	dir string // where results are kept, beside the config; "" keeps them in memory

	// the limits; tests shorten them: a command's (0 for check_timeout), a run's, and from SIGTERM
	// to SIGKILL
	timeout, runMax, grace time.Duration
	within                 func(context.Context, time.Duration) (context.Context, context.CancelFunc) // a command's deadline; nil: the clock's
	// publish says each check's record to the activity store (stackcheckjob.go); nil says nothing
	publish func(ref string, r activity.Record)

	mu       sync.Mutex
	jobs     map[string]*stackCheckJob
	running  map[string]*stackCheckJob // by stack root: the last started
	stopping bool
	results  map[string]map[string]*stackCheckGroup // by key, then group
	outputs  map[string][]byte                      // by key/group.repo, without a dir
}

type stackCheckJob struct {
	*agentrun.WalkJob
	done chan struct{}
}

var stackChecksBySrv serverpkg.PerServer // *server -> *stackChecks

func stackChecksOf(s *serverpkg.Server) *stackChecks {
	if v, ok := stackChecksBySrv.Load(s); ok {
		return v.(*stackChecks)
	}
	v, _ := stackChecksBySrv.LoadOrStore(s, newStackChecks(s))
	return v.(*stackChecks)
}

func newStackChecks(s *serverpkg.Server) *stackChecks {
	sc := &stackChecks{s: s, runMax: stackCheckRunMax, grace: stackCheckGrace, jobs: map[string]*stackCheckJob{}, running: map[string]*stackCheckJob{},
		results: map[string]map[string]*stackCheckGroup{}, outputs: map[string][]byte{}}
	if s.Cfg.Path != "" {
		sc.dir = filepath.Join(filepath.Dir(s.Cfg.Path), stackCheckDir)
	}
	return sc
}

// ---- routes

type stackCheckRequest struct {
	Root   string   `json:"root"`
	Groups []string `json:"groups"`
	Job    string   `json:"job"`
}

func (sc *stackChecks) handleStart(w http.ResponseWriter, r *http.Request) {
	var in stackCheckRequest
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		httpx.WriteJSONCode(w, http.StatusBadRequest, breakupRefused{Error: err.Error()})
		return
	}
	key, dirs, err := sc.stackOf(in.Root, in.Groups)
	if err != nil {
		httpx.WriteJSONCode(w, http.StatusBadRequest, breakupRefused{Error: err.Error()})
		return
	}
	j, running := sc.start(key, dirs, "", false)
	if running != nil {
		httpx.WriteJSONCode(w, http.StatusConflict, breakupRefused{Error: "the groups of this stack are being checked already", Job: running.ID})
		return
	}
	httpx.WriteJSONCode(w, http.StatusAccepted, map[string]string{"job": j.ID})
}

func (sc *stackChecks) handleEvents(w http.ResponseWriter, r *http.Request) {
	j := sc.job(r.FormValue("job"))
	if j == nil {
		httpx.WriteJSONCode(w, http.StatusNotFound, breakupRefused{Error: "unknown job"})
		return
	}
	agentrun.ServeEvents(w, r, j.WalkJob)
}

func (sc *stackChecks) handleCancel(w http.ResponseWriter, r *http.Request) {
	var in stackCheckRequest
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		httpx.WriteJSONCode(w, http.StatusBadRequest, breakupRefused{Error: err.Error()})
		return
	}
	j := sc.job(in.Job)
	if j == nil {
		httpx.WriteJSONCode(w, http.StatusNotFound, breakupRefused{Error: "unknown job"})
		return
	}
	j.Cancel()
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

// handleOutput is one result's whole output: the command, its exit, and what it printed.
func (sc *stackChecks) handleOutput(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	key, _, err := sc.stackOf(q.Get("root"), nil)
	if err != nil {
		httpx.WriteJSONCode(w, http.StatusBadRequest, breakupRefused{Error: err.Error()})
		return
	}
	group, repo := q.Get("group"), q.Get("repo")
	res, out, ok := sc.output(key, group, repo)
	if !ok {
		httpx.WriteJSONCode(w, http.StatusNotFound, breakupRefused{Error: fmt.Sprintf("no output of %s %s was kept", group, repo)})
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprintf(w, "%s %s: %s\n$ %s\n%s\n\n", group, repo, stackCheckWords(res), res.Cmd, stackCheckExit(res))
	w.Write(out)
}

// stackOf checks root, a ticket's stack folder <spaces>/<KEY>-stack, and the groups named of it
// (all of them for none): its key and the groups, in stack order.
func (sc *stackChecks) stackOf(root string, ids []string) (string, []ledger.StackGroupDir, error) {
	spaces := filepath.Clean(sc.s.Cfg.EffectiveSpacesDir())
	if !filepath.IsAbs(root) || len(root) > github.ReviewMaxPath || textx.HasControlChar(root) {
		return "", nil, errors.New("root must be a stack's absolute path")
	}
	root = filepath.Clean(root)
	key, ok := strings.CutSuffix(filepath.Base(root), ledger.StackSuffix)
	if !ok || filepath.Dir(root) != spaces || !ledger.StackKeyName(key) {
		return "", nil, fmt.Errorf("%s is no stack of spaces_dir", root)
	}
	dirs := ledger.StackGroups(spaces, key)
	if len(dirs) == 0 {
		return "", nil, fmt.Errorf("%s has no groups", root)
	}
	if len(ids) == 0 {
		return key, dirs, nil
	}
	var out []ledger.StackGroupDir
	for _, d := range dirs {
		if slices.Contains(ids, d.Group) {
			out = append(out, d)
		}
	}
	if len(out) != len(slices.Compact(slices.Sorted(slices.Values(ids)))) {
		return "", nil, fmt.Errorf("%s does not have every group named: %s", root, strings.Join(ids, ", "))
	}
	return key, out, nil
}

// ---- jobs

func (sc *stackChecks) job(id string) *stackCheckJob {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	return sc.jobs[id]
}

// runningJob is the id of the check running for the stack of key, "" for none.
func (sc *stackChecks) runningJob(key string) string {
	root := filepath.Join(filepath.Clean(sc.s.Cfg.EffectiveSpacesDir()), key+ledger.StackSuffix)
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if j := sc.running[root]; j != nil {
		return j.ID
	}
	return ""
}

// start checks the groups dirs of key's stack, in mode ("" to tell from the groups), unless a check
// of the stack runs, which it returns instead; after, the new one waits for it to end.
func (sc *stackChecks) start(key string, dirs []ledger.StackGroupDir, mode string, after bool) (started, running *stackCheckJob) {
	root := filepath.Join(filepath.Clean(sc.s.Cfg.EffectiveSpacesDir()), key+ledger.StackSuffix)
	sc.mu.Lock()
	defer sc.mu.Unlock()
	prev := sc.running[root]
	if prev != nil && !after {
		return nil, prev
	}
	ctx, cancel := context.WithCancel(context.Background())
	if sc.stopping {
		cancel()
	}
	j := &stackCheckJob{WalkJob: &agentrun.WalkJob{ID: textx.RandomHex(8), Kind: "check", Cancel: cancel, Changed: make(chan struct{})}, done: make(chan struct{})}
	sc.jobs[j.ID], sc.running[root] = j, j
	sc.follow(j, key, after, prev != nil)
	go func() {
		defer close(j.done)
		defer cancel()
		if prev != nil {
			select {
			case <-prev.done:
			case <-ctx.Done():
			}
		}
		done := sc.run(ctx, j, key, dirs, mode)
		sc.mu.Lock()
		if sc.running[root] == j {
			delete(sc.running, root)
		}
		sc.mu.Unlock()
		j.Emit(done)
		// the keep holds sc weakly: a test's server goes with its test, not a keep later
		id, owner := j.ID, weak.Make(sc)
		time.AfterFunc(stackCheckKeep, func() {
			if sc := owner.Value(); sc != nil {
				sc.mu.Lock()
				delete(sc.jobs, id)
				sc.mu.Unlock()
			}
		})
	}()
	return j, nil
}

// stop ends the checks running as Workbench stops, and waits until they ended, at most until
// deadline; one started after runs nothing.
func (sc *stackChecks) stop(deadline time.Time) {
	sc.mu.Lock()
	sc.stopping = true
	var jobs []*agentrun.WalkJob
	for _, j := range sc.jobs {
		jobs = append(jobs, j.WalkJob)
	}
	sc.mu.Unlock()
	agentrun.StopJobs(jobs, deadline)
}

// ---- a run

// stackCheckUnit is one command of a run: a group's repo, its worktree and the command, or why none.
type stackCheckUnit struct {
	group, branch, repo, dir, cmd, reason, head string
}

// stackCheckPlanned is a unit as the plan event names it.
type stackCheckPlanned struct {
	Group  string `json:"group"`
	Repo   string `json:"repo"`
	Cmd    string `json:"cmd,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// stackCheckRun is a run under way: its results so far, and each repo's check of its fork.
type stackCheckRun struct {
	sc      *stackChecks
	j       *stackCheckJob
	key     string
	timeout time.Duration
	login   []string
	env     []string

	mu    sync.Mutex
	bases map[string]*stackCheckFork // by repo
}

// stackCheckFork is a repo's check of the commit its groups forked from, run once.
type stackCheckFork struct {
	once  sync.Once
	fails bool
}

// run checks the groups: a group at a time in stack order when they are stacked, else
// check_parallel at a time; then the done event.
func (sc *stackChecks) run(ctx context.Context, j *stackCheckJob, key string, dirs []ledger.StackGroupDir, mode string) agentrun.WalkEvent {
	t0 := time.Now()
	ctx, cancel := context.WithTimeout(ctx, sc.runMax)
	defer cancel()
	cfg := sc.s.Cfg
	checks := cfg.EffectiveChecks()
	groups := make([][]stackCheckUnit, len(dirs))
	stacked := mode == breakupStacked
	var planned []stackCheckPlanned
	for i, d := range dirs {
		for _, repo := range d.Repos {
			u := stackCheckUnit{group: d.Group, repo: repo, dir: filepath.Join(d.Path, repo)}
			u.branch = serverpkg.GitBranch(u.dir)
			u.head = stackCheckHead(ctx, u.dir)
			u.cmd, u.reason = stackCheckCommand(checks, repo, u.dir)
			if mode == "" && stackLocalBase(u.dir, u.branch) != "" {
				stacked = true
			}
			groups[i] = append(groups[i], u)
			planned = append(planned, stackCheckPlanned{Group: u.group, Repo: u.repo, Cmd: u.cmd, Reason: u.reason})
		}
	}
	mode = breakupSeparate
	if stacked {
		mode = breakupStacked
	}
	sc.begin(key, groups)
	j.Emit(stackCheckEvent("plan", map[string]any{"mode": mode, "units": planned}))
	rn := &stackCheckRun{sc: sc, j: j, key: key, timeout: cmp.Or(sc.timeout, cfg.EffectiveCheckTimeout()), bases: map[string]*stackCheckFork{}}
	rn.login, rn.env = cfg.LoginExec(), cfg.CLIEnvironment(os.Getenv)
	if o := tickettool.TicketToolOf(sc.s); o != nil {
		rn.login, rn.env = o.Login, o.Env
	}
	at := 1
	if !stacked {
		at = cfg.EffectiveCheckParallel()
	}
	sem := make(chan struct{}, at)
	var wg sync.WaitGroup
	failing := make([]bool, len(groups))
	for i, units := range groups {
		sem <- struct{}{}
		wg.Go(func() {
			defer func() { <-sem }()
			for _, u := range units {
				if res := rn.check(ctx, u); res.State == checkFail || res.State == checkTimeout {
					failing[i] = true
				}
			}
		})
	}
	wg.Wait()
	n := 0
	for _, f := range failing {
		if f {
			n++
		}
	}
	slog.Info("stack checked", "key", key, "groups", len(groups), "failing", n, "mode", mode, "ms", time.Since(t0).Milliseconds())
	ok := true
	data := mustRaw(map[string]any{"groups": len(groups), "failing": n, "ms": time.Since(t0).Milliseconds(), "stopped": ctx.Err() != nil,
		"outOfTime": errors.Is(context.Cause(ctx), context.DeadlineExceeded)})
	return agentrun.WalkEvent{Type: "done", OK: &ok, Data: &data}
}

func stackCheckEvent(typ string, v any) agentrun.WalkEvent {
	data := mustRaw(v)
	return agentrun.WalkEvent{Type: typ, Data: &data}
}

func mustRaw(v any) json.RawMessage {
	raw, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage("null")
	}
	return raw
}

// check runs one unit's command, or says why it does not, and keeps the result: a step event as it
// starts and as it ends.
func (rn *stackCheckRun) check(ctx context.Context, u stackCheckUnit) stackCheckRepo {
	res := stackCheckRepo{Repo: u.repo, Cmd: u.cmd, Head: u.head}
	step := func() { rn.j.Emit(stackCheckEvent("step", stackCheckStep{Group: u.group, stackCheckRepo: res})) }
	switch {
	case ctx.Err() != nil:
		res.State, res.Reason = checkSkip, stackCheckEnded(ctx)
	case u.cmd == "":
		res.State, res.Reason = checkSkip, u.reason
	}
	if res.State != "" {
		rn.sc.keep(rn.key, u, res, nil)
		step()
		return res
	}
	res.State = checkRun
	step()
	before := stackCheckStatus(ctx, u.dir)
	ran := stackCheckExec(ctx, rn.login, rn.env, u.dir, u.cmd, rn.timeout, rn.sc.grace, rn.sc.within)
	res.State, res.Code, res.Ms, res.Tail = ran.state, ran.code, ran.ms, stackCheckTail(ran.out)
	res.Left = stackCheckLeft(before, stackCheckStatus(context.WithoutCancel(ctx), u.dir))
	if res.State == checkFail && rn.forkFails(ctx, u) {
		res.State = checkBase
	}
	res.Output = len(ran.out) > 0
	rn.sc.keep(rn.key, u, res, ran.out)
	step()
	return res
}

// stackCheckEnded is why a unit the run did not reach was not run.
func stackCheckEnded(ctx context.Context) string {
	if errors.Is(context.Cause(ctx), context.DeadlineExceeded) {
		return checkOutOfTime
	}
	return checkWasStop
}

// forkFails reports whether the unit's command fails on the commit its repo forked from, in a
// throwaway worktree, run once a repo; false when that cannot be told.
func (rn *stackCheckRun) forkFails(ctx context.Context, u stackCheckUnit) bool {
	rn.mu.Lock()
	f := rn.bases[u.repo]
	if f == nil {
		f = &stackCheckFork{}
		rn.bases[u.repo] = f
	}
	rn.mu.Unlock()
	f.once.Do(func() {
		fork, _ := git.GitBase(u.dir, "")
		if fork == "" || fork == "HEAD" {
			return
		}
		tmp, err := os.MkdirTemp("", "workbench-check-base-*")
		if err != nil {
			return
		}
		defer os.RemoveAll(tmp)
		wt := filepath.Join(tmp, u.repo)
		gitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), git.GitToolTimeout)
		defer cancel()
		if _, err := git.GitTool(gitCtx, u.dir, nil, "worktree", "add", "-q", "--detach", wt, fork); err != nil {
			slog.Warn("build check: cannot add a worktree of the fork", "dir", u.dir, "fork", fork, "error", err)
			return
		}
		defer git.GitTool(gitCtx, u.dir, nil, "worktree", "remove", "--force", wt)
		cmd, _ := stackCheckCommand(rn.sc.s.Cfg.EffectiveChecks(), u.repo, wt)
		if cmd != u.cmd {
			return
		}
		f.fails = stackCheckExec(ctx, rn.login, rn.env, wt, cmd, rn.timeout, rn.sc.grace, rn.sc.within).state == checkFail
	})
	return f.fails
}

// ---- which command

// stackCheckCommand is the command that checks the repo named repo at dir builds, or why there is
// none (stackcheck.go's header).
func stackCheckCommand(checks map[string]string, repo, dir string) (cmd, reason string) {
	if c, ok := checks[strings.ToLower(repo)]; ok {
		if c == config.CheckOff {
			return "", checkOff
		}
		return c, ""
	}
	switch {
	case isFile(filepath.Join(dir, "go.mod")):
		return "go build -o /dev/null ./... && go vet ./...", ""
	case isFile(filepath.Join(dir, "package.json")):
		return stackCheckNode(dir)
	case isFile(filepath.Join(dir, "Cargo.toml")):
		return "cargo check --all-targets", ""
	}
	return "", checkNoCommand
}

// stackCheckNode is a Node repo's command: its typecheck script, else its build script, with the
// package manager its lock file names; none without node_modules.
func stackCheckNode(dir string) (string, string) {
	var pkg struct {
		Scripts map[string]any `json:"scripts"`
	}
	data, err := os.ReadFile(filepath.Join(dir, "package.json"))
	if err != nil || json.Unmarshal(data, &pkg) != nil {
		return "", checkNoCommand
	}
	script := ""
	for _, s := range []string{"typecheck", "build"} {
		if v, ok := pkg.Scripts[s].(string); ok && strings.TrimSpace(v) != "" {
			script = s
			break
		}
	}
	if script == "" {
		return "", checkNoCommand
	}
	if !fsx.IsDir(filepath.Join(dir, "node_modules")) {
		return "", checkNoDeps
	}
	pm := "npm"
	for _, lock := range []struct{ file, pm string }{{"pnpm-lock.yaml", "pnpm"}, {"yarn.lock", "yarn"}, {"bun.lock", "bun"}, {"bun.lockb", "bun"}} {
		if isFile(filepath.Join(dir, lock.file)) {
			pm = lock.pm
			break
		}
	}
	return pm + " run " + script, ""
}

// ---- running a command

// stackCheckRan is what a command did: its state (pass, fail, timeout or stopped), its exit code, how long it ran and its output, capped.
type stackCheckRan struct {
	state string
	code  int
	ms    int64
	out   []byte
}

// stackCheckExec runs cmd with sh -c through the login shell, in dir, in a process group of its own,
// for at most limit within ctx. Ended (its time, ctx's), the group gets SIGTERM, then SIGKILL grace
// later; whatever of the group is left when it exits gets SIGKILL too. within, when not nil, gives
// the deadline in place of the clock (tests).
func stackCheckExec(ctx context.Context, login, env []string, dir, cmd string, limit, grace time.Duration,
	within func(context.Context, time.Duration) (context.Context, context.CancelFunc)) stackCheckRan {
	if within == nil {
		within = context.WithTimeout
	}
	cctx, cancel := within(ctx, limit)
	defer cancel()
	argv := append(slices.Clone(login), "/bin/sh", "-c", cmd)
	c := exec.Command(argv[0], argv[1:]...)
	c.Dir, c.Env = dir, env
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.WaitDelay = grace
	out := &stackCheckOut{max: stackCheckOutputMax}
	c.Stdout, c.Stderr = out, out
	t0 := time.Now()
	if err := c.Start(); err != nil {
		return stackCheckRan{state: checkFail, code: -1, out: []byte(err.Error())}
	}
	pid := c.Process.Pid
	waited := make(chan error, 1)
	go func() { waited <- c.Wait() }()
	var err error
	ended := false
	select {
	case err = <-waited:
	case <-cctx.Done():
		ended = true
		syscall.Kill(-pid, syscall.SIGTERM)
		select {
		case err = <-waited:
		case <-time.After(grace):
			syscall.Kill(-pid, syscall.SIGKILL)
			err = <-waited
		}
	}
	syscall.Kill(-pid, syscall.SIGKILL)
	ran := stackCheckRan{ms: time.Since(t0).Milliseconds(), out: out.bytes()}
	var exit *exec.ExitError
	switch {
	case err == nil:
		ran.state = checkPass
	case errors.As(err, &exit):
		ran.state, ran.code = checkFail, exit.ExitCode()
	default:
		ran.state, ran.code = checkFail, -1
	}
	if ended {
		switch {
		case ctx.Err() == nil:
			ran.state = checkTimeout
		case errors.Is(context.Cause(ctx), context.DeadlineExceeded):
			ran.state = checkTimeout
		default:
			ran.state = checkStopped
		}
	}
	return ran
}

// stackCheckOut keeps the first max bytes written to it, and whether more came.
type stackCheckOut struct {
	mu   sync.Mutex
	buf  bytes.Buffer
	max  int
	over bool
}

func (o *stackCheckOut) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if room := o.max - o.buf.Len(); len(p) > room {
		o.over = true
		o.buf.Write(p[:max(room, 0)])
		return len(p), nil
	}
	return o.buf.Write(p)
}

func (o *stackCheckOut) bytes() []byte {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := slices.Clone(o.buf.Bytes())
	if o.over {
		out = append(out, fmt.Sprintf("\n… cut at %d KB\n", o.max>>10)...)
	}
	return out
}

// stackCheckTail is the output's last stackCheckTailLines lines, at most stackCheckTailMax bytes.
func stackCheckTail(out []byte) string {
	lines := strings.Split(strings.TrimRight(strings.ToValidUTF8(string(out), "�"), "\n"), "\n")
	tail := strings.Join(lines[max(0, len(lines)-stackCheckTailLines):], "\n")
	if len(tail) > stackCheckTailMax {
		tail = clipUTF8(tail[len(tail)-stackCheckTailMax:], stackCheckTailMax)
	}
	return strings.TrimSpace(tail)
}

// stackCheckHead is the commit dir's worktree is at, "" when git cannot tell.
func stackCheckHead(ctx context.Context, dir string) string {
	ctx, cancel := context.WithTimeout(ctx, git.GitToolTimeout)
	defer cancel()
	out, err := git.GitTool(ctx, dir, nil, "rev-parse", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// stackCheckStatus is git status of dir: an entry per path changed or untracked; nil when git
// cannot tell.
func stackCheckStatus(ctx context.Context, dir string) map[string]string {
	ctx, cancel := context.WithTimeout(ctx, git.GitToolTimeout)
	defer cancel()
	out, err := git.GitTool(ctx, dir, nil, "-c", "status.renames=false", "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if err != nil {
		return nil
	}
	st := map[string]string{}
	for entry := range strings.SplitSeq(string(out), "\x00") {
		if len(entry) > 3 {
			st[entry[3:]] = entry[:2]
		}
	}
	return st
}

// stackCheckLeft are the paths whose status a command changed, at most stackCheckLeftMax.
func stackCheckLeft(before, after map[string]string) []string {
	if before == nil || after == nil {
		return nil
	}
	var left []string
	for _, path := range slices.Sorted(maps.Keys(after)) {
		if before[path] != after[path] {
			left = append(left, path)
		}
	}
	return left[:min(len(left), stackCheckLeftMax)]
}

// isFile reports whether path is a regular file.
func isFile(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.Mode().IsRegular()
}

// ---- results

// begin clears the results of the groups a run checks: each starts with its branch and no repos.
func (sc *stackChecks) begin(key string, groups [][]stackCheckUnit) {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	res := sc.loadLocked(key)
	now := time.Now().UTC()
	for _, units := range groups {
		if len(units) == 0 {
			continue
		}
		res[units[0].group] = &stackCheckGroup{Branch: units[0].branch, At: now, Repos: []stackCheckRepo{}}
		for _, u := range units {
			sc.dropOutputLocked(key, u.group, u.repo)
		}
	}
	sc.saveLocked(key)
}

// keep records a unit's result, and its output.
func (sc *stackChecks) keep(key string, u stackCheckUnit, res stackCheckRepo, out []byte) {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	g := sc.loadLocked(key)[u.group]
	if g == nil {
		return
	}
	g.Repos = append(slices.DeleteFunc(g.Repos, func(r stackCheckRepo) bool { return r.Repo == u.repo }), res)
	if len(out) > 0 {
		sc.putOutputLocked(key, u.group, u.repo, out)
	}
	sc.saveLocked(key)
}

// loadLocked is key's results, read from the file once; sc.mu is held.
func (sc *stackChecks) loadLocked(key string) map[string]*stackCheckGroup {
	if res, ok := sc.results[key]; ok {
		return res
	}
	res := map[string]*stackCheckGroup{}
	if sc.dir != "" {
		if data, err := os.ReadFile(filepath.Join(sc.dir, key+".json")); err == nil {
			if err := json.Unmarshal(data, &res); err != nil {
				slog.Warn("build check: cannot read the results kept; starting afresh", "key", key, "error", err)
				res = map[string]*stackCheckGroup{}
			}
		}
	}
	sc.results[key] = res
	return res
}

func (sc *stackChecks) saveLocked(key string) {
	if sc.dir == "" {
		return
	}
	data, err := json.MarshalIndent(sc.results[key], "", "  ")
	if err == nil {
		err = fsx.WriteFileAtomic(filepath.Join(sc.dir, key+".json"), data)
	}
	if err != nil {
		slog.Warn("build check: cannot keep its results", "key", key, "error", err)
	}
}

func (sc *stackChecks) outputPath(key, group, repo string) string {
	return filepath.Join(sc.dir, key, group+"."+repo+".log")
}

func (sc *stackChecks) putOutputLocked(key, group, repo string, out []byte) {
	if sc.dir == "" {
		sc.outputs[key+"/"+group+"."+repo] = out
		return
	}
	if err := fsx.WriteFileAtomic(sc.outputPath(key, group, repo), out); err != nil {
		slog.Warn("build check: cannot keep its output", "key", key, "group", group, "repo", repo, "error", err)
	}
}

func (sc *stackChecks) dropOutputLocked(key, group, repo string) {
	if sc.dir == "" {
		delete(sc.outputs, key+"/"+group+"."+repo)
		return
	}
	os.Remove(sc.outputPath(key, group, repo))
}

// output is one result and its output, while both are kept.
func (sc *stackChecks) output(key, group, repo string) (stackCheckRepo, []byte, bool) {
	if !breakupGroupRe.MatchString(group) || repo == "" || repo != filepath.Base(repo) || strings.HasPrefix(repo, ".") {
		return stackCheckRepo{}, nil, false
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	g := sc.loadLocked(key)[group]
	if g == nil {
		return stackCheckRepo{}, nil, false
	}
	i := slices.IndexFunc(g.Repos, func(r stackCheckRepo) bool { return r.Repo == repo })
	if i < 0 || !g.Repos[i].Output {
		return stackCheckRepo{}, nil, false
	}
	if sc.dir == "" {
		out, ok := sc.outputs[key+"/"+group+"."+repo]
		return g.Repos[i], out, ok
	}
	out, err := os.ReadFile(sc.outputPath(key, group, repo))
	return g.Repos[i], out, err == nil
}

// fill gives the stack's groups their results, and names the check running (GET /api/stacks): a
// group's results while its branch is the one they were for, stale once a repo's head moved on.
func (sc *stackChecks) fill(out *stackAnswer) {
	out.CheckJob = sc.runningJob(out.Key)
	sc.mu.Lock()
	defer sc.mu.Unlock()
	res := sc.loadLocked(out.Key)
	for i := range out.Groups {
		g := &out.Groups[i]
		saved := res[g.ID]
		if saved == nil || saved.Branch != g.Branch {
			continue
		}
		v := &stackCheckView{At: saved.At, Repos: slices.Clone(saved.Repos)}
		for _, r := range v.Repos {
			j := slices.IndexFunc(g.Repos, func(x stackRepo) bool { return x.Repo == r.Repo })
			if j < 0 || r.Head == "" || g.Repos[j].Head == "" || !strings.HasPrefix(r.Head, g.Repos[j].Head) {
				v.Stale = true
			}
		}
		v.State = stackCheckState(v.Repos)
		g.Check = v
	}
}

// stackCheckState is a group's state from its repos': the first of run, fail, timeout, stopped, base,
// pass, skip that one has; "" for none.
func stackCheckState(repos []stackCheckRepo) string {
	for _, st := range []string{checkRun, checkFail, checkTimeout, checkStopped, checkBase, checkPass, checkSkip} {
		if slices.ContainsFunc(repos, func(r stackCheckRepo) bool { return r.State == st }) {
			return st
		}
	}
	return ""
}

// stackCheckWords is a result in words, as the output's first line says it.
func stackCheckWords(r stackCheckRepo) string {
	switch r.State {
	case checkPass:
		return "builds"
	case checkFail:
		return "does not build"
	case checkBase:
		return "fails on main as well"
	case checkTimeout:
		return "timed out"
	case checkStopped:
		return "stopped"
	case checkSkip:
		return "not checked: " + r.Reason
	}
	return r.State
}

func stackCheckExit(r stackCheckRepo) string {
	return fmt.Sprintf("exit %d · %.1fs", r.Code, float64(r.Ms)/1000)
}

// stackCheckAfterBreakup starts the check of the groups a break-up made (Create answers without
// waiting for it), the job its answer's check.
func stackCheckAfterBreakup(s *serverpkg.Server, ans breakupAnswer) any {
	type checked struct {
		breakupAnswer
		Check string `json:"check,omitempty"`
	}
	out := checked{breakupAnswer: ans}
	if !s.TerminalsAllowed() || len(ans.Groups) == 0 {
		return out
	}
	sc := stackChecksOf(s)
	var ids []string
	for _, g := range ans.Groups {
		ids = append(ids, g.ID)
	}
	key, dirs, err := sc.stackOf(ans.Root, ids)
	if err != nil {
		slog.Warn("build check: cannot check the groups made", "root", ans.Root, "error", err)
		return out
	}
	j, _ := sc.start(key, dirs, ans.Mode, true)
	out.Check = j.ID
	return out
}
