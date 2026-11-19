//go:build darwin || linux

package main

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// The ticket routes run the ticket tool (ticket_cli) for the dashboard:
//   - POST /api/dashboard/refresh fetches the To Do lane (jira.go), records the PRs the ledger lacks,
//     found on GitHub by branch, then runs the tool's `board --refresh`, which pulls the state of
//     every recorded PR and Jira status and moves tickets whose PRs all merged to merged. Then it takes
//     the issues of the merged tickets Jira lags behind to the workflow's merged status, as a move to
//     the merged lane does (ticketmerge.go), within a timeout of its own. Last it closes out the merged
//     tickets Done in Jira: once a dry run of `clean KEY` finds nothing blocking it, kills their
//     terminals, unless something runs in them, and runs `clean KEY` and `set KEY status done`. A
//     ticket it cannot close out stays merged, with a note saying why, until a later refresh can. With
//     refresh_every set, a refresh also runs in the background. Without a ticket tool it fetches the
//     To Do lane and follows Jira alone, and without GitHub it looks for no PR.
//   - POST /api/tickets/clean runs `clean KEY` (with --force if asked), after marking the ticket done
//     and killing its terminals if asked, and archives it after if asked.
//   - POST /api/tickets/cleanup is the Board's Clean up (ticketcleanup.go): the refresh's close-out,
//     now, for each finished ticket that keeps a workspace, or a dry run of it.
//   - POST /api/tickets/todo takes a ticket back to To Do (tickettodo.go): its Jira issue back to the
//     workflow's reopen status, its terminals killed, `clean KEY --reset`, then `archive KEY`, or `set
//     KEY status todo` for a no-ticket item.
//   - POST /api/tickets/track puts a Jira issue on the board with no session or space
//     (tickettrack.go): `start KEY --title T`, `repo KEY REPO --pr URL` for each open PR of yours that
//     is its, then `set KEY status S`, S the one its PRs give; a track that stopped after the start is
//     taken up by the next.
//   - POST /api/tickets/status and /api/tickets/archive run `set KEY status S` and `archive KEY`;
//     status todo is Back to To Do's, which checks the ticket's PRs and cleans it up. A Jira ticket
//     moved to a lane Jira follows has its issue taken to the lane's status first (ticketmerge.go),
//     the CLI lock held throughout, and stays where it was when Jira cannot, unless asked to leave
//     Jira as it is, which the refresh holds to as well but for the Today overseer's moves (remember
//     false).
//   - POST /api/tickets/jira-merged takes a merged ticket's issue to the merged status in Jira
//     (ticketmerge.go), as the refresh does, on demand.
//   - POST /api/tickets/submit tells a reviewed ticket's Claude session to commit and open draft PRs
//     (the approve operation), then runs `set KEY status pr-open`.
//   - POST /api/devenv/revoke, /api/devenv/queue/move, /remove, /park and /resume change the dev env's
//     lock and its queue for the Dashboard's Queue view (devenv.go): a revoke, a park and a resume tell
//     the ticket's sessions.
//   - POST /api/sessions/local creates a no-ticket item (local.go): its brief, then `start`, then its
//     ticket session or `set KEY status todo`.
//   - POST /api/sessions/move moves a conversation into its ticket's workspace with /cd, and GET and
//     POST /api/sessions/workspace give a conversation of no ticket a ticket and a workspace
//     (sessionmove.go).
//   - GET /api/prs reads the state of PRs on GitHub with gh (prs.go).
//
// Keys are the ledger's as they are: a Jira key, or an nt- key in lower case.
//
// They run local programs, so they exist where the terminals do, and those that run the ticket tool
// answer 503 naming ticket_cli while there is none. gh and twg may be on the user's login PATH only,
// so programs run through the login shell (login_shell), their arguments passed as "$@". The tool has
// no lock of its own, so its commands run one at a time.

const (
	ticketCLITimeout = 3 * time.Minute  // a refresh, and every other CLI command
	localRecheck     = 30 * time.Second // a ticket's local branches are looked up again after this
	lookupWorkers    = 4                // gh pr list calls at once
	localWorkers     = 8                // tickets whose branches are looked up at once
	maxWarnings      = 50
	promptEnterDelay = 300 * time.Millisecond // between a prompt typed into claude and its Enter
	autoRefreshDelay = time.Minute            // from the server's start to its first background refresh
	blockedLen       = 2000                   // runes kept of why a ticket was not closed out, which the drawer shows whole
)

// What started a refresh.
const (
	refreshManual = "manual" // POST /api/dashboard/refresh
	refreshAuto   = "auto"   // the background refresh, every refresh_every
)

// cleanBlockedBy heads what a dry run of `ticket clean` finds blocking the cleanup.
const cleanBlockedBy = "but is blocked by:"

var (
	// ticketKeyRe is the keys the routes accept: one file name in the ledger dir.
	ticketKeyRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	// ticketStatuses are the statuses `ticket set` accepts.
	ticketStatuses = []string{statusTodo, statusResearch, statusImplementing, statusVerifying, statusAwaitingReview, statusPROpen, statusInReview,
		statusMerged, statusDone, statusParked}
	ghNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
	prPathRe = regexp.MustCompile(`^/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+$`)
)

// errTicketToolOff answers the routes that run the ticket tool while there is none.
var errTicketToolOff = errors.New("the ticket tool is off: set ticket_cli (docs/configuration.md#ticket_cli)")

// ghPRFields are the fields of a PR that discovery reads.
const ghPRFields = "number,url,state,mergedAt,updatedAt"

// ticketsBySrv holds each server's ticket routes, which its dashboard reports on.
var ticketsBySrv sync.Map // *server -> *ticketOps

func init() {
	routeRegistrars = append(routeRegistrars, registerTickets)
	ticketExtrasOf = func(s *server) ticketExtras {
		if o, ok := ticketsBySrv.Load(s); ok {
			return o.(*ticketOps)
		}
		return nil
	}
}

// registerTickets adds the ticket routes where terminals are allowed: they run programs too.
func registerTickets(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	o := newTicketOps(s)
	ticketsBySrv.Store(s, o)
	mux.HandleFunc("POST /api/dashboard/refresh", o.handle(o.handleRefresh))
	mux.HandleFunc("POST /api/tickets/clean", o.handle(o.needsTool(o.handleClean)))
	mux.HandleFunc("POST /api/tickets/cleanup", o.handle(o.needsTool(o.handleCleanup)))
	mux.HandleFunc("POST /api/tickets/todo", o.handle(o.needsTool(o.handleTodo)))
	mux.HandleFunc("POST /api/tickets/track", o.handle(o.needsTool(o.handleTrack)))
	mux.HandleFunc("POST /api/tickets/status", o.handle(o.needsTool(o.handleStatus)))
	mux.HandleFunc("POST /api/tickets/jira-merged", o.handle(o.handleJiraMerged))
	mux.HandleFunc("POST /api/tickets/archive", o.handle(o.needsTool(o.handleArchive)))
	mux.HandleFunc("POST /api/tickets/submit", o.handle(o.needsTool(o.handleSubmit)))
	mux.HandleFunc("POST /api/tickets/message", o.handle(o.handleMessage))
	mux.HandleFunc("POST /api/sessions/local", o.handle(o.needsTool(o.handleLocal)))
	mux.HandleFunc("POST /api/sessions/move", o.handle(o.handleMove))
	mux.HandleFunc("GET /api/sessions/workspace", o.handle(o.handleWorkspaceFacts))
	mux.HandleFunc("POST /api/sessions/workspace", o.handle(o.needsTool(o.handleCreateWorkspace)))
	o.jira.routes(mux)
	o.prs.routes(mux)
	o.devEnv.routes(mux)
	if every := s.cfg.refreshEvery(); every > 0 {
		go o.autoRefresh(context.Background(), autoRefreshDelay, every)
	}
}

// ticketOps runs the ticket CLI for a server, and remembers its last refresh, what it found of each
// ticket's local branches, why the tickets it could not close out were not, and what the refresh
// keeps of each merged ticket's issue.
type ticketOps struct {
	s       *server
	term    *terminals // the terminals' tmux server, where a ticket's sessions run
	login   []string   // runs a program through the user's login shell
	env     []string   // the environment of the programs run through login
	srcDir  string
	timeout time.Duration
	now     func() time.Time
	jira    *jiraOps    // the To Do lane, Jira issues and starts
	prs     *prOps      // the state of PRs on GitHub
	merges  *mergeNotes // what the refresh keeps of the merged tickets' issues (ticketmerge.go)
	reviews *mergeNotes // likewise of the issues of the tickets in review (ticketreview.go)
	devEnv  *devEnvOps  // the dev env's lock and its queue, and the notices about it

	enterDelay time.Duration // between typing a prompt into claude and pressing Enter
	idleWait   time.Duration // how long a claude resumed for a move may take to go idle
	idlePoll   time.Duration // how often the registry is read meanwhile

	cli chan struct{} // held while a CLI command runs

	mu       sync.Mutex
	refresh  *ticketRefresh
	done     chan struct{}            // closed when the running refresh ends
	gen      int                      // bumped by every CLI command, which may change branches
	branches map[string]branchCheck   // by ticket key
	submits  map[string]string        // by ticket key: the submit or close-out running for it, which keeps a submit out
	notes    map[string]autoCleanNote // by ticket key: the merged tickets Done in Jira a refresh could not close out
	cleanups map[string]int           // by ticket key: how many runs of the Board's Clean up have yet to finish it
}

// branchCheck is a ticket's local branches, as found for a version of its ledger file.
type branchCheck struct {
	size     int64
	mtime    time.Time
	at       time.Time
	branches []string
}

func newTicketOps(s *server) *ticketOps {
	o := &ticketOps{s: s, term: newTerminals(s), login: s.cfg.loginExec(), env: s.cfg.cliEnvironment(os.Getenv),
		srcDir: s.cfg.clonesDir(), timeout: ticketCLITimeout, now: time.Now, enterDelay: promptEnterDelay, idleWait: idleWait, idlePoll: idlePoll,
		cli: make(chan struct{}, 1), branches: map[string]branchCheck{}, submits: map[string]string{}, notes: map[string]autoCleanNote{},
		cleanups: map[string]int{}}
	o.jira = newJiraOps(o)
	o.prs = newPROps(o)
	o.merges = &mergeNotes{now: time.Now}
	o.reviews = &mergeNotes{now: time.Now}
	if s.cfg.path != "" {
		o.merges.path = mergeNotesPath(os.Getenv)
		o.reviews.path = reviewNotesPath(os.Getenv)
	}
	o.devEnv = newDevEnvOps(o)
	return o
}

// cliEnvironment is the environment of the programs run through the login shell: the terminals'
// curated environment (tmuxEnvironment, SHELL the login shell where getenv names none) with ~/go/bin
// on PATH, where programs built with go install live, which a login shell's files need not add.
func (c *config) cliEnvironment(getenv func(string) string) []string {
	env := c.tmuxEnvironment(getenv, systemLocaleDirs)
	home := envValue(env, "HOME")
	if home == "" {
		return env
	}
	gobin := filepath.Join(home, "go", "bin")
	for i, kv := range env {
		if path, ok := strings.CutPrefix(kv, "PATH="); ok && !slices.Contains(filepath.SplitList(path), gobin) {
			env[i] = kv + string(filepath.ListSeparator) + gobin
		}
	}
	return env
}

func envValue(env []string, key string) string {
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, key+"="); ok {
			return v
		}
	}
	return ""
}

// handle refuses cross-origin requests itself too: these routes delete worktrees and branches.
func (o *ticketOps) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// needsTool answers 503 for a route that runs the ticket tool while there is none.
func (o *ticketOps) needsTool(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if o.s.cfg.ticketCLI() == "" {
			httpErr(w, http.StatusServiceUnavailable, errTicketToolOff)
			return
		}
		h(w, r)
	}
}

// ---- running programs ----

// lockCLI waits for the other CLI commands to end, or for ctx to.
func (o *ticketOps) lockCLI(ctx context.Context) error {
	select {
	case o.cli <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (o *ticketOps) unlockCLI() { <-o.cli }

// command runs argv through the login shell, from the home directory, in a process group of its own
// that ctx's end stops as a whole.
func (o *ticketOps) command(ctx context.Context, argv ...string) *exec.Cmd {
	args := append(slices.Clone(o.login), argv...)
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Env, cmd.Dir = o.env, envValue(o.env, "HOME")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM); errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return nil
	}
	cmd.WaitDelay = 10 * time.Second
	return cmd
}

// cliStep is a command the routes ran, with its output (stdout and stderr in order).
type cliStep struct {
	Cmd      string `json:"cmd"`
	ExitCode int    `json:"exitCode"` // -1 when it could not start, was killed or timed out
	Output   string `json:"output"`
}

func (s cliStep) ok() bool { return s.ExitCode == 0 }

// runCLI runs the ticket CLI with args. The caller holds the CLI lock.
func (o *ticketOps) runCLI(ctx context.Context, args ...string) cliStep {
	ctx, cancel := context.WithTimeout(ctx, o.timeout)
	defer cancel()
	var out bytes.Buffer
	cmd := o.command(ctx, append([]string{o.s.cfg.ticketCLI()}, args...)...)
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	o.invalidate()
	return o.step(ctx, o.display(args), cmd, out.String(), err)
}

// step reports how cmd ended: its exit status, -1 with the reason when it timed out or could not
// start, and -1 when a signal killed it.
func (o *ticketOps) step(ctx context.Context, display string, cmd *exec.Cmd, output string, err error) cliStep {
	st := cliStep{Cmd: display, Output: strings.TrimRight(output, " \t\r\n")}
	switch {
	case ctx.Err() != nil:
		st.ExitCode, st.Output = -1, strings.TrimSpace(st.Output+"\n"+o.timedOut())
	case cmd.ProcessState != nil:
		st.ExitCode = cmd.ProcessState.ExitCode()
	case err != nil:
		st.ExitCode, st.Output = -1, strings.TrimSpace(st.Output+"\n"+err.Error())
	}
	return st
}

func (o *ticketOps) timedOut() string { return fmt.Sprintf("timed out after %s", o.timeout) }

// display shows a CLI command the way the user would type it.
func (o *ticketOps) display(args []string) string {
	parts := []string{filepath.Base(o.s.cfg.ticketCLI())}
	for _, a := range args {
		parts = append(parts, dashQuote(a))
	}
	return strings.Join(parts, " ")
}

// gitRead runs a read-only git command in dir, without optional locks, so that a status never
// rewrites the index of a checkout someone works in, and with git's hooks off (gitNoHooks), as a
// diff refreshes the index all the same.
func gitRead(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", gitNoHooks, "-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

// cloneOf is the main clone of a ticket's repo: the one its worktree belongs to, else
// <clones_dir>/<repo>; "" with neither.
func (o *ticketOps) cloneOf(ctx context.Context, repo, worktree string) string {
	if worktree != "" && isDir(worktree) {
		if common, err := gitRead(ctx, worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil && common != "" {
			return filepath.Dir(common)
		}
	}
	if o.srcDir == "" {
		return ""
	}
	return filepath.Join(o.srcDir, repo)
}

func isDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}

// ---- refresh ----

func (o *ticketOps) handleRefresh(w http.ResponseWriter, r *http.Request) {
	state, started := o.startRefresh(refreshManual)
	code := http.StatusAccepted
	if !started {
		code = http.StatusConflict
	}
	writeJSONCode(w, code, map[string]*ticketRefresh{"refresh": state})
}

// startRefresh starts a refresh unless one runs; either way it returns the refresh's state.
func (o *ticketOps) startRefresh(trigger string) (*ticketRefresh, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.refresh != nil && o.refresh.Running {
		return o.refresh.clone(), false
	}
	o.refresh = &ticketRefresh{Running: true, Trigger: trigger, StartedAt: rfc3339(o.now()), Discovered: []discoveredPR{},
		Changed: []statusChange{}, Jira: []mergedIssue{}, Closed: []string{}, Blocked: []autoCleanBlock{}, Warnings: []string{}}
	o.done = make(chan struct{})
	go o.runRefresh(o.done, parseRFC3339(o.refresh.StartedAt))
	return o.refresh.clone(), true
}

// autoRefresh starts a refresh after first, then every interval, until ctx ends. A refresh still
// running when the next is due is left to finish.
func (o *ticketOps) autoRefresh(ctx context.Context, first, every time.Duration) {
	t := time.NewTimer(first)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		o.startRefresh(refreshAuto)
		t.Reset(every)
	}
}

func (o *ticketOps) refreshState() *ticketRefresh {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.refresh.clone()
}

func (r *ticketRefresh) clone() *ticketRefresh {
	if r == nil {
		return nil
	}
	c := *r
	c.Discovered, c.Changed, c.Warnings = slices.Clone(r.Discovered), slices.Clone(r.Changed), slices.Clone(r.Warnings)
	c.Jira, c.Closed, c.Blocked = slices.Clone(r.Jira), slices.Clone(r.Closed), slices.Clone(r.Blocked)
	return &c
}

func (o *ticketOps) update(f func(r *ticketRefresh)) {
	o.mu.Lock()
	defer o.mu.Unlock()
	f(o.refresh)
}

func (o *ticketOps) warn(lines ...string) {
	o.update(func(r *ticketRefresh) {
		for _, line := range lines {
			if line = strings.TrimSpace(line); line != "" && len(r.Warnings) < maxWarnings {
				r.Warnings = append(r.Warnings, textSnippet(line))
			}
		}
	})
}

// runRefresh refreshes the ledger within o.timeout, then, when that went well, takes the issues of
// the tickets Jira lags behind to their lane's status and closes out the merged tickets Done in Jira
// as read since started. Those come after the deadline may have passed: the moves in Jira get
// o.timeout of their own, and each command of the close-outs has its own timeout. Last it forgets
// the notes of the tickets no longer to be closed out, whether or not the close-outs ran.
func (o *ticketOps) runRefresh(done chan struct{}, started time.Time) {
	defer close(done)
	ctx, cancel := context.WithTimeout(context.Background(), o.timeout)
	defer cancel()
	changed, err := o.refreshLedger(ctx, started)
	if ctx.Err() != nil {
		err = errors.New(o.timedOut())
	}
	if err == nil {
		after := context.WithoutCancel(ctx)
		o.jiraMerge(after, changed)
		o.closeOut(after, started)
	}
	o.forgetNotes()
	o.update(func(r *ticketRefresh) {
		r.Running, r.FinishedAt, r.OK = false, rfc3339(o.now()), err == nil
		if err != nil {
			r.Error = err.Error()
		}
	})
}

// refreshLedger fetches the To Do lane and the epics, records the PRs the ledger lacks (with GitHub),
// then has `board --refresh` pull the state of every recorded PR, and notes and answers the statuses
// that changed. Still under the CLI lock, it brings the merge notes in step with the ledger
// (syncMerges), the refresh having started at started. Without a ticket tool it only fetches.
func (o *ticketOps) refreshLedger(ctx context.Context, started time.Time) ([]statusChange, error) {
	o.warn(o.jira.refreshTodo(ctx)...)
	if o.s.cfg.ticketCLI() == "" {
		return []statusChange{}, nil
	}
	dir := o.s.cfg.ticketsDir()
	if o.s.cfg.githubOn() {
		var l ledger
		found, warnings := o.discover(ctx, l.read(dir))
		o.warn(warnings...)
		for _, f := range found {
			if err := o.record(ctx, f); err != nil {
				if ctx.Err() != nil {
					return nil, err
				}
				o.warn(err.Error())
			}
		}
	}
	if err := o.lockCLI(ctx); err != nil {
		return nil, err
	}
	defer o.unlockCLI()
	before := ticketStatusesIn(dir)
	var stderr bytes.Buffer
	cmd := o.command(ctx, o.s.cfg.ticketCLI(), "board", "--refresh")
	cmd.Stderr = &stderr
	err := cmd.Run()
	o.invalidate()
	o.warn(strings.Split(stderr.String(), "\n")...)
	changed := statusChanges(before, ticketStatusesIn(dir))
	o.update(func(r *ticketRefresh) { r.Changed = changed })
	o.syncMerges(changed, started)
	if err != nil && ctx.Err() == nil {
		return changed, fmt.Errorf("%s: %w", o.display([]string{"board", "--refresh"}), err)
	}
	return changed, nil
}

// record writes a found PR into the ledger.
func (o *ticketOps) record(ctx context.Context, f foundPR) error {
	if err := o.lockCLI(ctx); err != nil {
		return err
	}
	defer o.unlockCLI()
	st := o.runCLI(ctx, "repo", f.key, f.repo, "--pr", f.pr.URL)
	if !st.ok() {
		return fmt.Errorf("%s %s: %s failed: %s", f.key, f.repo, st.Cmd, headLine(st.Output))
	}
	o.update(func(r *ticketRefresh) {
		r.Discovered = append(r.Discovered, discoveredPR{Key: f.key, Repo: f.repo, URL: f.pr.URL, State: f.pr.State})
	})
	return nil
}

// ticketStatusesIn maps the ledger's ticket keys to their statuses.
func ticketStatusesIn(dir string) map[string]string {
	var l ledger
	out := map[string]string{}
	for _, t := range l.read(dir) {
		out[t.Key] = t.Status
	}
	return out
}

// statusChanges lists the tickets in both whose status differs, by key.
func statusChanges(before, after map[string]string) []statusChange {
	out := []statusChange{}
	for _, key := range slices.Sorted(maps.Keys(after)) {
		if from, ok := before[key]; ok && from != after[key] {
			out = append(out, statusChange{Key: key, From: from, To: after[key]})
		}
	}
	return out
}

// ---- close-out ----

// closeOut closes out, in key order, the merged tickets Done in Jira whose Jira status was read since
// the refresh started: `board --refresh` keeps the last one when it cannot read Jira. Without a ticket
// tool there is nothing to close out with.
func (o *ticketOps) closeOut(ctx context.Context, since time.Time) {
	if o.s.cfg.ticketCLI() == "" {
		return
	}
	var l ledger
	var keys []string
	w := o.s.cfg.jiraWorkflow()
	for _, t := range l.read(o.s.cfg.ticketsDir()) {
		if closeOutCandidate(w, t.Key, t.Status, t.JiraSync) && jiraReadSince(t.JiraSync, since) {
			keys = append(keys, t.Key)
		}
	}
	slices.Sort(keys)
	for _, key := range keys {
		o.closeOutTicket(ctx, key, since)
	}
}

// closeOutCandidate reports whether a refresh closes out a ticket: merged, Done in Jira (the
// workflow's merged status, merged and waiting for a release, is not done), and with a key the routes
// accept. A no-ticket item (nt-<slug>) has no Jira issue, so it never is one.
func closeOutCandidate(w workflow, key, status string, j *jiraSync) bool {
	return status == "merged" && j != nil && j.Category == "done" && !w.isMerged(j.Status) &&
		!strings.HasPrefix(key, noTicketPrefix) && ticketKeyRe.MatchString(key) && safeKey(key)
}

// jiraReadSince reports whether the ticket CLI read the ticket's Jira status at or after since. It
// stamps jira_sync.checked, to the second, on every read.
func jiraReadSince(j *jiraSync, since time.Time) bool {
	return j != nil && !parseRFC3339(j.Checked).Before(since)
}

// closeOutTicket closes out a ticket on its ledger entry read again, holding the CLI lock and its
// submit slot throughout so that no cleanup, status change or submit runs in between. It notes why
// when it cannot, and forgets the note of a ticket no longer to be closed out.
func (o *ticketOps) closeOutTicket(ctx context.Context, key string, since time.Time) {
	_ = o.lockCLI(ctx) // ctx does not end
	defer o.unlockCLI()
	t, code, err := o.ledgerEntry(key)
	switch {
	case code == http.StatusConflict: // caught being written; the next refresh looks again
		return
	case err != nil || !closeOutCandidate(o.s.cfg.jiraWorkflow(), t.Key, t.Status, t.JiraSync):
		o.setNote(key, "")
		return
	case !jiraReadSince(t.JiraSync, since):
		return
	}
	var killed []string
	reason, free := o.claimSubmit(key, key+" is being closed out")
	if free {
		killed, reason = o.closeOutSteps(ctx, t)
		o.releaseSubmit(key)
	}
	o.setNote(key, reason)
	o.update(func(r *ticketRefresh) {
		if reason == "" {
			r.Closed = append(r.Closed, key)
			r.Changed = withChange(r.Changed, statusChange{Key: key, From: "merged", To: "done"})
		} else {
			r.Blocked = append(r.Blocked, autoCleanBlock{Key: key, Reason: reason})
		}
	})
	if reason == "" {
		slog.Info("closed out a merged ticket Done in Jira", "ticket", key, "killed", killed)
	}
}

// withChange adds a ticket's status change to changes, which are sorted by key. A ticket listed
// already keeps the status it changed from and takes the new one.
func withChange(changes []statusChange, c statusChange) []statusChange {
	i, found := slices.BinarySearchFunc(changes, c.Key, func(x statusChange, key string) int { return strings.Compare(x.Key, key) })
	if found {
		changes[i].To = c.To
		return changes
	}
	return slices.Insert(changes, i, c)
}

// closeOutSteps closes out a ticket: cleanUp, marking it done. It returns the terminals it killed
// and, when the ticket is not closed out, why.
func (o *ticketOps) closeOutSteps(ctx context.Context, t ledgerTicket) (killed []string, reason string) {
	res := cleanResult{Steps: []cliStep{}, Killed: []string{}}
	reason = o.cleanUp(ctx, t, true, &res)
	return res.Killed, reason
}

// cleanUpCheck makes the checks of a close-out, changing nothing: `ticket clean KEY --dry-run` must
// find nothing blocking the cleanup, the ticket's terminals must all be killable (killableTerminals)
// and none of its jobs at work (ticketEnds.atWork). It returns the dry run, what the ticket leaves
// (endsOf: its terminals the cleanup kills among it) and, when the ticket cannot be cleaned up now,
// why.
func (o *ticketOps) cleanUpCheck(ctx context.Context, t ledgerTicket) (dry cliStep, ends ticketEnds, reason string) {
	dry = o.runCLI(ctx, "clean", t.Key, "--dry-run")
	if reason = o.cleanBlocked(dry, t.Key); reason != "" {
		return dry, ticketEnds{}, reason
	}
	names, reason := o.killableTerminals(ctx, t)
	if reason != "" {
		return dry, ticketEnds{}, reason
	}
	ends = o.endsOf(ctx, t, names, nil, false)
	return dry, ends, ends.atWork()
}

// cleanUp cleans a ticket up as a close-out does, the refresh's and the Board's Clean up: once
// cleanUpCheck finds nothing in the way, the ticket's terminals are killed and `ticket clean KEY`
// runs (cleanStep), then the rest of what the ticket leaves ends (endRest), then with markDone `ticket
// set KEY status done`, stopping at the first step that fails. It kills nothing while the cleanup would
// refuse, something runs in one of the terminals or its jobs, or a claude works on the ticket
// elsewhere. It adds the steps it ran, the terminals it killed and what else ended to res, and answers
// why the ticket was not cleaned up (and marked done), "" when it was.
func (o *ticketOps) cleanUp(ctx context.Context, t ledgerTicket, markDone bool, res *cleanResult) string {
	dry, ends, reason := o.cleanUpCheck(ctx, t)
	res.Steps = append(res.Steps, dry)
	if reason != "" {
		return reason
	}
	if !o.killNamed(ends.terminals, res) {
		return "cannot kill its terminals: " + blockedText(res.Steps[len(res.Steps)-1].Output)
	}
	if st := o.cleanStep(ctx, t.Key, false, res); !st.ok() {
		return blockedText(o.failure(st, t.Key))
	}
	o.endRest(ctx, ends, true, res)
	if !markDone {
		return ""
	}
	st := o.runCLI(ctx, "set", t.Key, "status", "done")
	res.Steps = append(res.Steps, st)
	if !st.ok() {
		return blockedText("cleaned up, but " + st.Cmd + " failed: " + o.failure(st, t.Key))
	}
	return ""
}

// cleanStep runs `ticket clean KEY`, with --force when asked, adding its step to res. Once it went
// through, no note says why a refresh could not close the ticket out.
func (o *ticketOps) cleanStep(ctx context.Context, key string, force bool, res *cleanResult) cliStep {
	args := []string{"clean", key}
	if force {
		args = append(args, "--force")
	}
	st := o.runCLI(ctx, args...)
	res.Steps = append(res.Steps, st)
	if st.ok() {
		o.setNote(key, "")
	}
	return st
}

// blockedText is a reason a ticket was not closed out, trimmed and cut at blockedLen runes: every
// line of a refusal fits, one per repo of the ticket.
func blockedText(s string) string {
	cut, _ := cutRunes(strings.TrimSpace(s), blockedLen)
	return cut
}

// cleanBlocked says why a dry run of `ticket clean KEY` finds the cleanup would not go ahead: what it
// lists after "but is blocked by:", worded as failure words a refusal, or the dry run's own failure.
// It is "" when nothing blocks the cleanup.
func (o *ticketOps) cleanBlocked(dry cliStep, key string) string {
	if !dry.ok() {
		return blockedText(o.failure(dry, key))
	}
	_, blocked, ok := strings.Cut(dry.Output, cleanBlockedBy)
	if !ok {
		return ""
	}
	return blockedText(o.tilde(cmp.Or(refusalLines(blocked, key, o.s.cfg.toolName()), o.display([]string{"clean", key})+" would refuse")))
}

// killableTerminals names the ticket's terminals, tagged with its key or working in its space, when
// closing it out may kill them all: every pane exited, a shell at its prompt with no job, an idle
// claude or a quiet codex; no other terminal in its space, and no claude on the ticket running
// outside them. Else it says why not.
func (o *ticketOps) killableTerminals(ctx context.Context, t ledgerTicket) ([]string, string) {
	names, err := o.ticketSessions(t.Key)
	if err != nil {
		return nil, "cannot list its terminals: " + err.Error()
	}
	panes, err := o.panes()
	if err != nil {
		return nil, "cannot list its terminals: " + err.Error()
	}
	ctx, cancel := context.WithTimeout(ctx, dashTimeout)
	defer cancel()
	now := time.Now()
	var reg claudeRegistry
	procs := reg.live(ctx, o.s.cfg.claudeSessionsDir(), now)
	space := filepath.Join(filepath.Clean(o.s.cfg.spacesDir()), t.Key)
	var own []tmuxPane
	for _, pane := range panes {
		switch {
		case slices.Contains(names, pane.Session):
			own = append(own, pane)
		case !pane.Dead && within(space, pane.CWD):
			return nil, pane.Session + " works in " + o.tilde(pane.CWD)
		}
	}
	work, err := o.paneWork(ctx, own, procs, &reg, now)
	if err != nil {
		return nil, "cannot tell what runs in its terminals: " + err.Error()
	}
	if i := slices.IndexFunc(work, func(why string) bool { return why != "" }); i >= 0 {
		return nil, work[i]
	}
	if p := o.outsideClaude(procs, own, t, reg.parent); p != nil {
		return nil, o.claudeElsewhere(p, panes, t.Key, reg.parent)
	}
	return names, ""
}

// paneWork says, for each pane of a ticket's terminals (own), what runs in it that killing it would
// stop (paneBusy), "" for a pane where nothing would stop; procs are the live Claude processes reg
// read. One ps call finds the jobs of the panes' shells.
func (o *ticketOps) paneWork(ctx context.Context, own []tmuxPane, procs []claudeProc, reg *claudeRegistry, now time.Time) ([]string, error) {
	var shells []int
	for i := range own {
		if pane := &own[i]; !pane.Dead && paneAgent(pane) == sessionShell {
			shells = append(shells, pane.PanePID)
		}
	}
	children, err := childProcesses(ctx, shells)
	if err != nil {
		return nil, err
	}
	work := make([]string, len(own))
	for i := range own {
		pane := &own[i]
		var p *claudeProc
		if !pane.Dead {
			p = paneProc(procs, pane, reg.parent)
		}
		launched := secTime(pane.Created)
		if p == nil && !pane.Dead && paneAgent(pane) == sessionClaude {
			if at, ok := reg.startTimes(ctx, []int{pane.PanePID}, now)[pane.PanePID]; ok {
				launched = at
			}
		}
		jobs := slices.ContainsFunc(children[pane.PanePID], func(pid int) bool { return p == nil || p.PID != pane.PanePID && pid != p.PID })
		work[i] = paneBusy(pane, p, jobs, now, launched)
	}
	return work, nil
}

// childProcesses lists the child processes of each of pids, with one ps call; none for no pids.
func childProcesses(ctx context.Context, pids []int) (map[int][]int, error) {
	if len(pids) == 0 {
		return nil, nil
	}
	out, err := exec.CommandContext(ctx, "ps", "-A", "-o", "pid=,ppid=").Output()
	if err != nil {
		return nil, err
	}
	children := map[int][]int{}
	for line := range strings.SplitSeq(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			continue
		}
		pid, err1 := strconv.Atoi(f[0])
		ppid, err2 := strconv.Atoi(f[1])
		if err1 == nil && err2 == nil && slices.Contains(pids, ppid) {
			children[ppid] = append(children[ppid], pid)
		}
	}
	return children, nil
}

// paneBusy says what runs in a pane of a ticket's terminals that killing it would stop, by the
// dashboard's states: claudeState with the pane's live claude p, else paneState. It is "" for a pane
// that exited, a shell at its prompt, an idle claude and a codex quiet for a while. A claude idle
// with a background shell running is busy here, and so is an idle shell, or an idle claude started
// from one, whose shell runs jobs (a child process other than its claude): killing it stops them.
func paneBusy(pane *tmuxPane, p *claudeProc, jobs bool, now, launched time.Time) string {
	var state, detail string
	agent := paneAgent(pane)
	switch {
	case pane.Dead:
		return ""
	case p != nil && p.Status == claudeShell:
		return "claude in " + pane.Session + " is running a background shell"
	case p != nil:
		state, detail = claudeState(p, nil, false)
		agent = sessionClaude
	default:
		state, detail = paneState(pane, nil, now, launched)
	}
	switch {
	case state == dashIdle && jobs:
		return pane.Session + " is running a background job"
	case state == dashIdle:
		return ""
	case state == dashWaiting:
		return pane.Session + " is waiting for you: " + detail
	case state == dashStarting:
		return "claude in " + pane.Session + " is starting"
	case agent == sessionClaude:
		return "claude in " + pane.Session + " is busy"
	case agent == sessionCodex:
		return "codex in " + pane.Session + " has recent output"
	}
	return pane.Session + " is " + detail
}

// failure words why a CLI command failed, for a ticket the refresh could not close out: what it
// printed without the "<tool>: " prefix and the "KEY not cleaned:" header, its lines joined with
// "; ", else its first line or its exit status; the home directory shows as ~.
func (o *ticketOps) failure(st cliStep, key string) string {
	return o.tilde(cmp.Or(refusalLines(st.Output, key, o.s.cfg.toolName()), headLine(st.Output), fmt.Sprintf("%s exited with status %d", st.Cmd, st.ExitCode)))
}

// refusalLines joins the lines the ticket tool named tool printed with "; ", without its "<tool>: "
// prefix and the "KEY not cleaned:" header.
func refusalLines(output, key, tool string) string {
	var lines []string
	for line := range strings.SplitSeq(output, "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), tool+": "))
		if line != "" && line != key+" not cleaned:" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "; ")
}

// tilde shows the home directory in s as ~.
func (o *ticketOps) tilde(s string) string {
	home := strings.TrimSuffix(envValue(o.env, "HOME"), "/")
	if home == "" {
		return s
	}
	return strings.ReplaceAll(s, home+"/", "~/")
}

// setNote notes why a ticket could not be closed out, and when; "" forgets the note.
func (o *ticketOps) setNote(key, reason string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if reason == "" {
		delete(o.notes, key)
		return
	}
	o.notes[key] = autoCleanNote{Blocked: reason, At: rfc3339(o.now())}
}

// forgetNotes forgets the notes of the tickets no longer to be closed out: moved, reopened in Jira or
// gone from the ledger. A ledger entry caught being written keeps its note.
func (o *ticketOps) forgetNotes() {
	o.mu.Lock()
	keys := slices.Collect(maps.Keys(o.notes))
	o.mu.Unlock()
	for _, key := range keys {
		if t, code, err := o.ledgerEntry(key); code != http.StatusConflict && (err != nil || !closeOutCandidate(o.s.cfg.jiraWorkflow(), t.Key, t.Status, t.JiraSync)) {
			o.setNote(key, "")
		}
	}
}

// autoCleanKeys are the tickets a refresh could not close out, which the dashboard lists whatever
// their age.
func (o *ticketOps) autoCleanKeys() map[string]bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	keys := map[string]bool{}
	for key := range o.notes {
		keys[key] = true
	}
	return keys
}

// setAutoClean adds the note of each ticket a refresh could not close out, and forgets the notes of
// those no longer to be closed out.
func (o *ticketOps) setAutoClean(tickets []*dashTicket) {
	w := o.s.cfg.jiraWorkflow()
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, t := range tickets {
		n, ok := o.notes[t.Key]
		switch {
		case ok && closeOutCandidate(w, t.Key, t.Status, t.Jira):
			t.AutoClean = &n
		case ok:
			delete(o.notes, t.Key)
		}
	}
}

// ---- PR discovery ----

// prCandidate is a repo of an unfinished ticket that names a branch but no PR; started is the ticket's
// start, a local date.
type prCandidate struct {
	key, repo, branch, worktree, started string
}

type foundPR struct {
	prCandidate
	pr ghPR
}

// ghPR is a PR as `gh pr list --json number,url,state,mergedAt,updatedAt` prints it.
type ghPR struct {
	Number    int    `json:"number"`
	URL       string `json:"url"`
	State     string `json:"state"` // OPEN, MERGED or CLOSED
	MergedAt  string `json:"mergedAt"`
	UpdatedAt string `json:"updatedAt"`
}

// prCandidates are the repos of the tickets not done whose ledger entry has a branch and no PR, in
// key and repo order.
func prCandidates(tickets []ledgerTicket) []prCandidate {
	var out []prCandidate
	for _, t := range tickets {
		if t.Status == "done" {
			continue
		}
		for _, name := range slices.Sorted(maps.Keys(t.Repos)) {
			if r := t.Repos[name]; r.Branch != "" && r.PR == "" && safeKey(name) {
				out = append(out, prCandidate{key: t.Key, repo: name, branch: r.Branch, worktree: expandHome(r.Worktree), started: t.Started})
			}
		}
	}
	return out
}

// discover looks up the PR of every candidate's branch on GitHub, a few at a time. A lookup that
// fails becomes a warning.
func (o *ticketOps) discover(ctx context.Context, tickets []ledgerTicket) ([]foundPR, []string) {
	cands := prCandidates(tickets)
	prs, errs := make([]*ghPR, len(cands)), make([]error, len(cands))
	slots := make(chan struct{}, lookupWorkers)
	var wg sync.WaitGroup
	for i, c := range cands {
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			prs[i], errs[i] = o.lookupPR(ctx, c)
		})
	}
	wg.Wait()
	var found []foundPR
	var warnings []string
	for i, c := range cands {
		switch {
		case errs[i] != nil:
			warnings = append(warnings, fmt.Sprintf("%s %s: %v", c.key, c.repo, errs[i]))
		case prs[i] != nil:
			found = append(found, foundPR{c, *prs[i]})
		}
	}
	return found, warnings
}

// lookupPR finds the PR of a candidate's branch in the GitHub repo its clone's origin names; nil
// when the branch has none.
func (o *ticketOps) lookupPR(ctx context.Context, c prCandidate) (*ghPR, error) {
	clone := o.cloneOf(ctx, c.repo, c.worktree)
	if clone == "" {
		return nil, fmt.Errorf("no clone of %s known: set clones_dir (docs/configuration.md#clones_dir)", c.repo)
	}
	if !isDir(clone) {
		return nil, fmt.Errorf("no clone at %s", clone)
	}
	remote, err := gitRead(ctx, clone, "remote", "get-url", "origin")
	if err != nil {
		return nil, fmt.Errorf("no origin remote in %s", clone)
	}
	slug, err := repoSlug(remote)
	if err != nil {
		return nil, fmt.Errorf("origin of %s: %w", clone, err)
	}
	prs, err := o.listPRs(ctx, slug, c.branch)
	if err != nil {
		return nil, err
	}
	pr, ok := choosePR(prs, c.started)
	if !ok {
		return nil, nil
	}
	return &pr, nil
}

// ghListArgs lists a branch's PRs in every state, as JSON.
func ghListArgs(slug, branch string) []string {
	return []string{"gh", "pr", "list", "--repo", slug, "--head", branch, "--state", "all", "--json", ghPRFields, "--limit", "20"}
}

func (o *ticketOps) listPRs(ctx context.Context, slug, branch string) ([]ghPR, error) {
	var stdout, stderr bytes.Buffer
	cmd := o.command(ctx, ghListArgs(slug, branch)...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("gh pr list --repo %s --head %s: %s", slug, branch, cmp.Or(headLine(stderr.String()), err.Error()))
	}
	var prs []ghPR
	if err := json.Unmarshal(stdout.Bytes(), &prs); err != nil {
		return nil, fmt.Errorf("gh pr list --repo %s --head %s: %w", slug, branch, err)
	}
	return prs, nil
}

// choosePR picks the PR to record for a branch of a ticket started on started (a local date; ""
// when not known): an open one, else the one merged last. A closed one, or one merged before the
// ticket started, is an earlier attempt's, as when a ticket back in To Do starts again on its branch:
// recorded, it would stand for the ticket's next PR, which then never opens.
func choosePR(prs []ghPR, started string) (ghPR, bool) {
	rank := func(p ghPR) (int, time.Time) {
		if p.State == ledgerPROpen {
			return 1, parseRFC3339(p.UpdatedAt)
		}
		return 0, parseRFC3339(p.MergedAt)
	}
	best, found := ghPR{}, false
	for _, p := range prs {
		merged := parseRFC3339(p.MergedAt)
		switch {
		case !validPRURL(p.URL):
			continue
		case p.State == ledgerPRMerged && started != "" && !merged.IsZero() && merged.Local().Format(time.DateOnly) < started:
			continue
		case p.State != ledgerPROpen && p.State != ledgerPRMerged:
			continue
		}
		pc, pt := rank(p)
		bc, bt := rank(best)
		if !found || pc > bc || pc == bc && pt.After(bt) {
			best, found = p, true
		}
	}
	return best, found
}

// validPRURL accepts the web address of a pull request, https://<host>/<owner>/<repo>/pull/<n>.
func validPRURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && u.RawQuery == "" &&
		u.Fragment == "" && prPathRe.MatchString(u.Path)
}

var errNotGitHub = errors.New("not a GitHub remote")

// repoSlug turns a remote URL into gh's [HOST/]OWNER/REPO: git@github.com:o/r.git,
// ssh://git@github.com/o/r and https://github.com/o/r.git all give o/r, and another host keeps its
// name, ghe.example.com/o/r. Credentials in the URL are dropped.
func repoSlug(remote string) (string, error) {
	remote = strings.TrimSpace(remote)
	var host, path string
	if u, err := url.Parse(remote); err == nil && u.Host != "" {
		switch u.Scheme {
		case "https", "http", "ssh", "git", "git+ssh", "ssh+git":
		default:
			return "", errNotGitHub
		}
		host, path = u.Hostname(), u.Path
	} else {
		// scp-like: [user@]host:path, where a local path has a slash before any colon.
		h, p, ok := strings.Cut(remote, ":")
		if !ok || h == "" || strings.Contains(h, "/") {
			return "", errNotGitHub
		}
		host, path = h[strings.LastIndexByte(h, '@')+1:], p
	}
	path = strings.TrimSuffix(strings.Trim(path, "/"), ".git")
	owner, repo, ok := strings.Cut(path, "/")
	if !ok || !ghName(owner) || !ghName(repo) || host == "" {
		return "", errNotGitHub
	}
	switch host = strings.ToLower(host); host {
	case "github.com", "www.github.com", "ssh.github.com":
		return owner + "/" + repo, nil
	}
	return host + "/" + owner + "/" + repo, nil
}

func ghName(s string) bool { return ghNameRe.MatchString(s) && s != "." && s != ".." }

// ---- local resources ----

// setLocal adds what each ticket keeps on this machine. Its space and worktrees are looked at on
// every call; its branches take git, so what was found is kept until the ledger file changes, a CLI
// command runs or localRecheck passes.
func (o *ticketOps) setLocal(ctx context.Context, tickets []*dashTicket) {
	now := o.now()
	stamps := make([]branchCheck, len(tickets))
	for i, t := range tickets {
		t.Local = &ticketLocal{Space: t.Space.Exists, Worktrees: localWorktrees(t), Branches: []string{}}
		if !safeKey(t.Key) {
			continue
		}
		if fi, err := os.Stat(filepath.Join(o.s.cfg.ticketsDir(), t.Key+".json")); err == nil {
			stamps[i] = branchCheck{size: fi.Size(), mtime: fi.ModTime(), at: now}
		}
	}
	var stale []int
	o.mu.Lock()
	gen := o.gen
	for i, t := range tickets {
		c, ok := o.branches[t.Key]
		switch {
		case ok && c.size == stamps[i].size && c.mtime.Equal(stamps[i].mtime) && now.Sub(c.at) < localRecheck:
			t.Local.Branches = slices.Clone(c.branches)
		case slices.ContainsFunc(t.Repos, func(r dashRepo) bool { return r.Branch != "" }):
			stale = append(stale, i)
		}
	}
	o.mu.Unlock()

	slots := make(chan struct{}, localWorkers)
	var wg sync.WaitGroup
	for _, i := range stale {
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			tickets[i].Local.Branches = o.localBranches(ctx, tickets[i])
		})
	}
	wg.Wait()

	o.mu.Lock()
	defer o.mu.Unlock()
	if o.gen != gen || ctx.Err() != nil {
		return
	}
	for _, i := range stale {
		if c := stamps[i]; !c.mtime.IsZero() {
			c.branches = slices.Clone(tickets[i].Local.Branches)
			o.branches[tickets[i].Key] = c
		}
	}
}

// localWorktrees are the ticket's worktrees still on disk, except main checkouts: clean leaves
// those alone.
func localWorktrees(t *dashTicket) []string {
	out := []string{}
	for _, r := range t.Repos {
		if wt := expandHome(r.Worktree); r.WorktreeExists && !isMainCheckout(wt) {
			out = append(out, wt)
		}
	}
	return out
}

// isMainCheckout reports a repo's own checkout, whose .git is a directory; a linked worktree's is a
// file.
func isMainCheckout(dir string) bool {
	fi, err := os.Stat(filepath.Join(dir, ".git"))
	return err == nil && fi.IsDir()
}

// localBranches are the ticket's branches its repos' clones still have, as repo:branch.
func (o *ticketOps) localBranches(ctx context.Context, t *dashTicket) []string {
	out := []string{}
	for _, r := range t.Repos {
		if r.Branch == "" || !safeKey(r.Name) {
			continue
		}
		clone := o.cloneOf(ctx, r.Name, expandHome(r.Worktree))
		if _, err := gitRead(ctx, clone, "show-ref", "--verify", "--quiet", "refs/heads/"+r.Branch); err == nil {
			out = append(out, r.Name+":"+r.Branch)
		}
	}
	return out
}

// invalidate forgets the branches found: a CLI command may have deleted some.
func (o *ticketOps) invalidate() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.gen++
	clear(o.branches)
}

// ---- cleanup, status and archive ----

// cleanResult is what POST /api/tickets/clean did, in order, stopping at the first step that failed,
// and what else of the ticket ended: once the ticket tool's clean went through, all it left (endRest),
// else the jobs it stopped before the step that failed (stopJobs).
type cleanResult struct {
	OK     bool        `json:"ok"`
	Steps  []cliStep   `json:"steps"`
	Killed []string    `json:"killed"`          // the tmux sessions killed
	Ended  []belonging `json:"ended,omitempty"` // what else the ticket left, and what became of it
}

// cleanPreview is a dry run: what `ticket clean --dry-run` would do, the tmux sessions killSessions
// would kill (todoTerminals: its own and any other working in its space), and what else the ticket
// leaves, which goes with it (ticketEnds.preview).
type cleanPreview struct {
	OK         bool        `json:"ok"`
	Steps      []cliStep   `json:"steps"`
	Sessions   []string    `json:"sessions"`
	Belongings []belonging `json:"belongings"`
}

func (o *ticketOps) handleClean(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	var flags [5]bool
	for i, name := range []string{"dryRun", "killSessions", "markDone", "archive", "force"} {
		if flags[i], err = boolValue(v, name); err != nil {
			httpErr(w, http.StatusBadRequest, err)
			return
		}
	}
	dryRun, killSessions, markDone, archive, force := flags[0], flags[1], flags[2], flags[3], flags[4]
	key := v.Get("key")
	if _, code, err := o.ledgerEntry(key); err != nil {
		httpErr(w, code, err)
		return
	}
	if !o.waitCLI(w, r) {
		return
	}
	defer o.unlockCLI()
	t, code, err := o.ledgerEntry(key) // again: a refresh or another cleanup may have run meanwhile
	if err != nil {
		httpErr(w, code, err)
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a cleanup halfway
	if dryRun {
		sessions, inSpace, _ := o.todoTerminals(t.Key)
		st := o.runCLI(ctx, "clean", t.Key, "--dry-run")
		ends := o.endsOf(ctx, t, sessions, inSpace, false)
		writeJSON(w, cleanPreview{OK: st.ok(), Steps: []cliStep{st}, Sessions: append([]string{}, sessions...), Belongings: ends.preview(true)})
		return
	}
	held, free := o.claimSubmit(t.Key, t.Key+" is being cleaned up")
	if !free {
		httpErr(w, http.StatusConflict, errors.New(held))
		return
	}
	defer o.releaseSubmit(t.Key)
	writeJSON(w, o.clean(ctx, t, killSessions, markDone, archive, force))
}

// clean marks the ticket done and, when asked, ends its live work (its terminals, its own and any
// other working in its space as todoTerminals lists them, and its jobs, at work or not, which the
// answer tells of at once), runs `ticket clean` (cleanStep, with --force, which backs up and discards
// what blocks it, when asked), ends the rest of what the ticket leaves (endRest: its dev env lock too
// once nothing of it is live), then archives it when asked, stopping at the first step that fails. The
// caller holds the ticket's submit slot, so that no review round or pull is sent to its sessions
// meanwhile.
func (o *ticketOps) clean(ctx context.Context, t ledgerTicket, killSessions, markDone, archive, force bool) cleanResult {
	res := cleanResult{Steps: []cliStep{}, Killed: []string{}}
	run := func(args ...string) bool {
		st := o.runCLI(ctx, args...)
		res.Steps = append(res.Steps, st)
		return st.ok()
	}
	if markDone && t.Status != "merged" && t.Status != "done" && !run("set", t.Key, "status", "done") {
		return res
	}
	names, inSpace, err := o.todoTerminals(t.Key)
	if err != nil {
		res.Steps = append(res.Steps, cliStep{Cmd: "tmux list-panes -a", ExitCode: 1, Output: err.Error()})
		return res
	}
	ends := o.endsOf(ctx, t, names, inSpace, false)
	live := killSessions || ends.quiet()
	if killSessions {
		if !o.killNamed(ends.terminals, &res) {
			return res
		}
		res.Ended = o.stopJobs(ends)
	}
	if !o.cleanStep(ctx, t.Key, force, &res).ok() {
		return res
	}
	o.endRest(ctx, ends, live, &res)
	if archive && !run("archive", t.Key) {
		return res
	}
	res.OK = true
	return res
}

// ticketSessions names the terminals' tmux sessions of a ticket: tagged with its key, or working in
// its space.
func (o *ticketOps) ticketSessions(key string) ([]string, error) {
	if o.term.tmux.bin == "" {
		return nil, nil
	}
	list, err := o.term.sessions()
	if err != nil {
		return nil, err
	}
	space := filepath.Join(filepath.Clean(o.s.cfg.spacesDir()), key)
	var names []string
	for _, s := range list {
		if s.Ticket == key || s.Workspace == space {
			names = append(names, s.Name)
		}
	}
	slices.Sort(names)
	return names, nil
}

// killNamed kills the named tmux sessions, adding a step for each, until one cannot be killed; one
// already gone counts as killed.
func (o *ticketOps) killNamed(names []string, res *cleanResult) bool {
	for _, name := range names {
		st := cliStep{Cmd: "tmux -L " + dashQuote(o.term.tmux.socket) + " kill-session -t " + dashQuote(targetSession(name))}
		_, err := o.term.tmux.run([]string{"kill-session", "-t", targetSession(name)})
		switch {
		case err == nil:
			res.Killed = append(res.Killed, name)
		case errors.Is(err, errNoSession):
			st.Output = "already gone"
		default:
			st.ExitCode, st.Output = 1, err.Error()
		}
		res.Steps = append(res.Steps, st)
		if !st.ok() {
			return false
		}
	}
	return true
}

// ticketMoved is POST /api/tickets/status's answer: whether `ticket set` went through and what it
// said, and for a Jira ticket moved to merged what was done in Jira first.
type ticketMoved struct {
	OK     bool       `json:"ok"`
	Output string     `json:"output"`
	Jira   *mergeStep `json:"jira,omitempty"`
}

// ticketNotMerged is its answer when Jira could not take a ticket's issue to its lane's status, so
// that the ticket stayed where it was: error says so in one sentence, and jira is the step that
// failed.
type ticketNotMerged struct {
	Key   string    `json:"key"`
	Error string    `json:"error"`
	Jira  mergeStep `json:"jira"`
}

// handleStatus is POST /api/tickets/status {key, status, leaveJira?, remember?}: `set KEY status S`,
// answering {ok, output}. Status todo is Back to To Do's. A Jira ticket moved to a lane Jira follows
// has its issue taken to the lane's status first: to merged the merged status, to in-review the review
// status (merge, legOf). With leaveJira it moves leaving Jira as it is, the user's choice, which the
// refresh holds to as well (setStatus); with remember false, as the Today overseer's moves send it,
// the next refresh takes a merged one's issue there, and leaves one in review as it is (the review
// leg's candidate). A page loaded before remember sends leaveJira alone, from its confirm or for an
// overseer's move whose card said Jira stays as it is: either way it is held to. An nt- key names no
// issue, and any other status leaves Jira alone.
func (o *ticketOps) handleStatus(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	status := v.Get("status")
	if !slices.Contains(ticketStatuses, status) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad status %q, want one of %s", status, strings.Join(ticketStatuses, ", ")))
		return
	}
	if status == statusTodo { // it forgets the ticket's PRs: Back to To Do checks for open ones, and cleans up first
		lane := o.s.cfg.jiraWorkflow().laneName(statusTodo)
		httpErr(w, http.StatusBadRequest, errors.New("status todo takes a ticket back to "+lane+": POST /api/tickets/todo does that"))
		return
	}
	leaveJira, err := boolValue(v, "leaveJira")
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	remember, err := boolValueOr(v, "remember", true)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.ledgerEntry(v.Get("key"))
	if err != nil {
		httpErr(w, code, err)
		return
	}
	leg, movesJira := o.legOf(status)
	movesJira = movesJira && jiraKeyRe.MatchString(t.Key)
	if movesJira && !leaveJira {
		o.merge(w, r, t.Key, leg)
		return
	}
	o.setStatus(w, r, t.Key, status, movesJira && remember)
}

// setStatus runs `set KEY status S` for a request, answering {ok, output}, and under the same hold of
// the CLI lock keeps the ticket's merge note in step, so that no refresh comes in between: leave, the
// user's choice to move a Jira ticket to a lane Jira follows leaving its issue as it is, is noted
// before the move, for the refresh to leave the issue so too, and
// forgotten again when the move fails; any other move that goes through forgets the note, so that
// the refresh's tries start afresh. Once the move went through, no note says why a refresh could
// not close the ticket out either.
func (o *ticketOps) setStatus(w http.ResponseWriter, r *http.Request, key, status string, leave bool) {
	if !o.waitCLI(w, r) {
		return
	}
	defer o.unlockCLI()
	leg, _ := o.legOf(status)
	if leave {
		leg.notes.leave(key)
	}
	st := o.runCLI(context.WithoutCancel(r.Context()), "set", key, "status", status)
	switch {
	case st.ok():
		o.setNote(key, "")
		for _, l := range o.legs() {
			if !leave || l.status != status {
				l.notes.forget(key)
			}
		}
	case leave:
		leg.notes.forget(key)
	}
	writeJSON(w, cliAnswer(st))
}

// merge moves a Jira ticket to a lane Jira follows (leg), merged say: its issue to the lane's goal in
// Jira, the merged status (walkTo), then `set KEY status merged`. It waits for the CLI lock, holds it
// throughout and reads the ledger entry again under it, as Back to To Do does, so that Jira changes
// only once the ticket can follow: a move of the ticket asked meanwhile lands after this one, as it
// would have without Jira, and of two moves of it to the merged lane the second finds the issue at
// the merged status rather than walking it alongside the first. When Jira cannot take the issue
// there, the ticket stays where it was, so that moving it again tries again, and it answers 502 {key,
// error, jira}; else {ok, output, jira}, jira the step either way. What was read of the issue is
// forgotten, and the To Do lane fetched again soon; once the ticket moved, its note says Jira reached
// the goal.
func (o *ticketOps) merge(w http.ResponseWriter, r *http.Request, key string, leg jiraLeg) {
	if !o.waitCLI(w, r) {
		return
	}
	defer o.unlockCLI()
	t, code, err := o.ledgerEntry(key) // again: a cleanup or an archive may have run meanwhile
	if err != nil {
		httpErr(w, code, err)
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a move halfway
	step := o.jira.walkTo(ctx, t.Key, leg.goal)
	o.jira.changed(t.Key)
	if !step.ok() {
		why := "could not move " + t.Key + " to " + leg.goal.name + ": " + strings.TrimRight(step.Output, ". ") + "; the ticket was not moved"
		writeJSONCode(w, http.StatusBadGateway, ticketNotMerged{Key: t.Key, Error: why, Jira: step})
		return
	}
	st := o.runCLI(ctx, "set", t.Key, "status", leg.status)
	if st.ok() {
		o.setNote(t.Key, "")
		for _, l := range o.legs() {
			l.notes.forget(t.Key)
		}
		leg.notes.reached(t.Key)
	}
	writeJSON(w, ticketMoved{OK: st.ok(), Output: st.Output, Jira: &step})
}

func (o *ticketOps) handleArchive(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.ledgerEntry(v.Get("key"))
	if err != nil {
		httpErr(w, code, err)
		return
	}
	o.runOne(w, r, t.Key, "archive", t.Key)
}

// ---- submit ----

// submitPrompt tells a ticket's Claude session that its review hand-off was approved, all of it with
// nothing to add: the approve operation's message.
func (c *config) submitPrompt(key string) (string, error) { return c.approvalMessage(key, 0, "", "") }

// How POST /api/tickets/submit reached the ticket's Claude session.
const (
	submitTyped   = "typed"   // typed into its idle claude
	submitResumed = "resumed" // its conversation resumed on the prompt
	submitStarted = "started" // a new conversation started on the prompt
)

// submitConflict is why POST /api/tickets/submit cannot reach the ticket's Claude session now.
type submitConflict struct {
	Reason string `json:"error"` // busy, waiting, external, no-session, no-directory or submitting
	Detail string `json:"detail,omitempty"`
	Name   string `json:"name,omitempty"` // the tmux session
}

// conflictExternal is the conflict of a ticket whose claude runs outside Workbench's terminals,
// where the user pastes the prompt.
const conflictExternal = "external"

// errNotEntered is a prompt typed into a claude whose Enter failed: the text waits in its input, and
// typing it again would double it.
var errNotEntered = errors.New("the prompt was typed, but its Enter failed")

type submitResult struct {
	OK     bool   `json:"ok"`
	Name   string `json:"name"`
	Mode   string `json:"mode"`
	Output string `json:"output,omitempty"` // what `ticket set` said when it failed
}

// handleSubmit is POST /api/tickets/submit {key, fresh?, cols?, rows?}: the ticket's Claude session
// is told that the review passed, so that it commits and opens draft PRs, then the ticket becomes
// pr-open. The prompt is typed into the session's claude when it is idle; when its claude exited,
// or Workbench runs none for the ticket, the conversation is resumed on it, from the directory it
// lives in; with fresh, a ticket without a conversation starts one. It answers {ok, name, mode}, or
// 409 {error, detail, name} when claude is busy or waiting, runs outside Workbench's terminals
// (external), there is nothing to resume (no-session) or the conversation's directory is gone
// (no-directory), or a submit or close-out of the ticket runs (submitting).
func (o *ticketOps) handleSubmit(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	fresh, err := boolValue(v, "fresh")
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.ledgerEntry(v.Get("key"))
	if err != nil {
		httpErr(w, code, err)
		return
	}
	prompt, err := o.s.cfg.submitPrompt(t.Key)
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	if held, free := o.claimSubmit(t.Key, "a submit of "+t.Key+" is running"); !free {
		writeJSONCode(w, http.StatusConflict, submitConflict{Reason: "submitting", Detail: held})
		return
	}
	defer o.releaseSubmit(t.Key)
	if err := o.term.ready(); err != nil {
		httpErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := termSize(v.Get("cols"), v.Get("rows"))
	ctx := context.WithoutCancel(r.Context()) // a prompt sent goes with its status change
	name, mode, _, conflict, err := o.deliverPrompt(ctx, t, prompt, fresh, false, cols, rows)
	switch {
	case err != nil:
		httpErr(w, http.StatusInternalServerError, err)
		return
	case conflict != nil:
		writeJSONCode(w, http.StatusConflict, conflict)
		return
	}
	_ = o.lockCLI(ctx) // waits out a running refresh: ctx does not end
	defer o.unlockCLI()
	st := o.runCLI(ctx, "set", t.Key, "status", "pr-open")
	res := submitResult{OK: st.ok(), Name: name, Mode: mode}
	if !st.ok() {
		res.Output = st.Output
	}
	writeJSON(w, res)
}

// ticketMessageMax bounds the text POST /api/tickets/message sends a ticket's Claude session.
const ticketMessageMax = 16 << 10

// handleMessage is POST /api/tickets/message {key, text, cols?, rows?}, an Agent tab's card sending a
// message to the ticket's Claude session, as Send Now sends a round: typed into its live claude with
// Enter, at work too, which Claude Code runs once its turn ends; when its claude exited, or Workbench
// runs none for the ticket, its conversation is resumed on the message. It answers {ok, name, mode,
// working}, or 409 {error, detail, name} as POST /api/tickets/submit does, but for no-session, which
// it never starts a conversation to escape.
func (o *ticketOps) handleMessage(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	text := strings.TrimSpace(sanitizePaste(v.Get("text")))
	switch {
	case text == "":
		httpErr(w, http.StatusBadRequest, errors.New("nothing to send"))
		return
	case len(text) > ticketMessageMax:
		httpErr(w, http.StatusRequestEntityTooLarge, fmt.Errorf("the message is larger than %d bytes", ticketMessageMax))
		return
	}
	t, code, err := o.ledgerEntry(v.Get("key"))
	if err != nil {
		httpErr(w, code, err)
		return
	}
	if held, free := o.claimSubmit(t.Key, "a message to "+t.Key+"'s session is being sent"); !free {
		writeJSONCode(w, http.StatusConflict, submitConflict{Reason: "submitting", Detail: held})
		return
	}
	defer o.releaseSubmit(t.Key)
	if err := o.term.ready(); err != nil {
		httpErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := termSize(v.Get("cols"), v.Get("rows"))
	name, mode, working, conflict, err := o.deliverPrompt(context.WithoutCancel(r.Context()), t, text, false, true, cols, rows)
	switch {
	case errors.Is(err, errNotEntered):
		writeJSONCode(w, http.StatusConflict, submitConflict{Reason: "not-entered", Detail: "typed, but its Enter failed: press Enter in its terminal", Name: name})
	case err != nil:
		httpErr(w, http.StatusInternalServerError, err)
	case conflict != nil:
		writeJSONCode(w, http.StatusConflict, conflict)
	default:
		writeJSON(w, map[string]any{"ok": true, "name": name, "mode": mode, "working": working})
	}
}

// claimSubmit takes the ticket's submit slot for what runs, a submit or a close-out, unless one holds
// it: then it reports what that is.
func (o *ticketOps) claimSubmit(key, what string) (held string, free bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if held, ok := o.submits[key]; ok {
		return held, false
	}
	o.submits[key] = what
	return "", true
}

func (o *ticketOps) releaseSubmit(key string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	delete(o.submits, key)
}

// deliverPrompt sends a prompt into the ticket's Claude session, the first way that applies: typed
// into its live claude, resumed in its conversation, or a new conversation when fresh. Its live
// claude takes the prompt idle, and with busyOK (Send Now) at work too, which working then says (see
// promptable); one that takes no paste of a prompt of more lines is busy.
func (o *ticketOps) deliverPrompt(ctx context.Context, t ledgerTicket, prompt string, fresh, busyOK bool, cols, rows int) (name, mode string, working bool, conflict *submitConflict, err error) {
	panes, err := o.panes()
	if err != nil {
		return "", "", false, nil, err
	}
	var reg claudeRegistry
	procs := reg.live(ctx, o.s.cfg.claudeSessionsDir(), o.now())
	pane := ticketPane(panes, t.Key)
	if pane != nil && !pane.Dead {
		if working, conflict = o.promptable(paneProc(procs, pane, reg.parent), pane, busyOK); conflict != nil {
			return "", "", false, conflict, nil
		}
		err := o.typePrompt(pane.Session, prompt)
		if errors.Is(err, errNoPaste) {
			return "", "", false, &submitConflict{Reason: "busy", Detail: "claude in " + pane.Session + " takes no paste right now", Name: pane.Session}, nil
		}
		return pane.Session, submitTyped, working, nil, err
	}
	if p := o.outsideClaude(procs, panes, t, reg.parent); p != nil {
		detail := fmt.Sprintf("claude (pid %d) runs %s outside Workbench's terminals, in %s", p.PID, t.Key, p.CWD)
		return "", "", false, &submitConflict{Reason: conflictExternal, Detail: detail}, nil
	}
	if id, transcript := o.resumable(t, pane); id != "" {
		dir := conversationDir(transcript)
		if dir != "" && !isDir(dir) {
			refusal := &resumeRefusal{reason: noDirectory, dir: o.tilde(dir)}
			return "", "", false, &submitConflict{Reason: noDirectory, Detail: refusal.Error()}, nil
		}
		name, err := o.launchClaude(t.Key, pane, panes, dir, id, prompt, cols, rows, true)
		return name, submitResumed, false, nil, err
	}
	if !fresh {
		return "", "", false, &submitConflict{Reason: "no-session", Detail: "no conversation of " + t.Key + " to resume"}, nil
	}
	name, err = o.launchClaude(t.Key, pane, panes, o.s.cfg.ticketCwd(), newUUID(), prompt, cols, rows, false)
	return name, submitStarted, false, nil, err
}

// deliverRound sends review round n's prompt into the ticket's Claude session as deliverPrompt does,
// but in a conversation of its own when fresh_rounds asks for one (freshRoundPrompt): the ticket's
// pane respawned on a new conversation opened on the ticket operation's skill, so that no round runs
// on the context the rounds before it grew. It keeps the conversation it has where a new one would
// stop something: Send Now (busyOK) into a claude at work, or a claude idle with a background shell,
// agent or workflow running (roundStops). Without a pane of the ticket it starts a new conversation as
// deliverPrompt would resume one, or as it starts one when fresh.
func (o *ticketOps) deliverRound(ctx context.Context, t ledgerTicket, n int, prompt string, fresh, busyOK bool, cols, rows int) (name, mode string, working bool, conflict *submitConflict, err error) {
	opening, ok := o.s.cfg.freshRoundPrompt(t.Key, n, prompt)
	if !ok {
		return o.deliverPrompt(ctx, t, prompt, fresh, busyOK, cols, rows)
	}
	panes, err := o.panes()
	if err != nil {
		return "", "", false, nil, err
	}
	var reg claudeRegistry
	procs := reg.live(ctx, o.s.cfg.claudeSessionsDir(), o.now())
	pane := ticketPane(panes, t.Key)
	dir := o.s.cfg.ticketCwd()
	switch {
	case pane != nil && !pane.Dead:
		p := paneProc(procs, pane, reg.parent)
		if working, conflict = o.promptable(p, pane, busyOK); conflict != nil {
			return "", "", false, conflict, nil
		}
		if working || o.roundStops(p) {
			return o.deliverPrompt(ctx, t, prompt, fresh, busyOK, cols, rows)
		}
		if isDir(p.CWD) {
			dir = p.CWD
		}
	case o.outsideClaude(procs, panes, t, reg.parent) != nil:
		return o.deliverPrompt(ctx, t, prompt, fresh, busyOK, cols, rows)
	default:
		id, transcript := o.resumable(t, pane)
		if id == "" && !fresh {
			return "", "", false, &submitConflict{Reason: "no-session", Detail: "no conversation of " + t.Key + " to resume"}, nil
		}
		if d := conversationDir(transcript); isDir(d) {
			dir = d
		}
	}
	name, err = o.launchClaude(t.Key, pane, panes, dir, newUUID(), opening, cols, rows, false)
	return name, submitStarted, false, nil, err
}

// roundStops reports whether a conversation of its own for a review round would stop what the idle
// claude p still runs: a background shell, or the background agents or workflows its last turn left
// running.
func (o *ticketOps) roundStops(p *claudeProc) bool {
	if p.Status == claudeShell {
		return true
	}
	ti := o.transcriptOf(p.SessionID)
	return ti != nil && ti.PendingAgents+ti.PendingWorkflows > 0
}

// promptable says whether the live claude p of a pane of the terminals takes a prompt typed now, or
// why not (conflict): it has not registered yet, waits for an answer, or works. The pane's screen is
// read afresh first: keys typed into a permission prompt, a question or a dialog it shows would
// answer it, whatever Claude's registry says. The claude's status is the registry's, or the screen's
// where the registry's entry is stale by the transcript of its conversation (staleStatus). With
// busyOK (Send Now) a claude at work takes the prompt too, which Claude Code runs once its turn ends
// (working), but only while its screen shows the turn or the prompt.
func (o *ticketOps) promptable(p *claudeProc, pane *tmuxPane, busyOK bool) (working bool, conflict *submitConflict) {
	if p == nil {
		return false, &submitConflict{Reason: "busy", Detail: "claude in " + pane.Session + " has not registered yet", Name: pane.Session}
	}
	screens, now := screensOf(o.s), o.now()
	shown := screens.read(pane, now, screenReader{capture: o.term.tmux.capturePane})
	status := p.Status
	if staleStatus(p, now, func() *transcriptInfo { return o.transcriptOf(p.SessionID) }) {
		status = screens.shownStatus(p, pane, shown, now)
	}
	waiting := &submitConflict{Reason: "waiting", Detail: "it waits for input", Name: pane.Session}
	if p.Status == claudeWaiting {
		waiting.Detail = cmp.Or(p.WaitingFor, waiting.Detail)
	}
	busy := &submitConflict{Reason: "busy", Detail: "claude is " + cmp.Or(status, "working"), Name: pane.Session}
	switch {
	case shown == claudeWaiting || status == claudeWaiting:
		return false, waiting
	case status == claudeIdle || status == claudeShell:
		return false, nil
	case !busyOK:
		return false, busy
	case shown == screenUnknown:
		busy.Detail += ", and its terminal shows neither its turn nor its prompt"
		return false, busy
	}
	return shown == claudeBusy, nil
}

// transcriptOf is the summary of the transcript of conversation id, nil when it has none.
func (o *ticketOps) transcriptOf(id string) *transcriptInfo {
	var c transcripts
	c.begin(o.s.cfg.claudeProjectsDir())
	return c.info(c.path(id))
}

// panes lists the panes of the terminals' tmux server; there are none without tmux or its server.
func (o *ticketOps) panes() ([]tmuxPane, error) {
	if o.term.tmux.bin == "" {
		return nil, nil
	}
	format := "#{" + strings.Join(tmuxPaneFields, "}\x1f#{") + "}"
	out, err := o.term.tmux.run([]string{"list-panes", "-a", "-F", format})
	if errors.Is(err, errNoSession) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return parseTmuxPanes(o.term.tmux.socket, out), nil
}

// ticketPane is the active pane of the ticket's Claude session in the terminals: a claude session
// tagged with its key, its own session (ownsTicket) first, then the one active last.
func ticketPane(panes []tmuxPane, key string) *tmuxPane {
	rank := func(p *tmuxPane) int {
		if ownsTicket(key, p.Session, p.Kind, p.Role, p.Ticket) {
			return 1
		}
		return 0
	}
	var best *tmuxPane
	for _, p := range panesBySession(panes) {
		if p.Ticket == key && paneAgent(p) == sessionClaude &&
			(best == nil || rank(p) > rank(best) || rank(p) == rank(best) && p.Activity > best.Activity) {
			best = p
		}
	}
	return best
}

// paneProc is the live Claude process of a pane: the pane's own process or its child, else the one
// whose tmux field names the pane.
func paneProc(procs []claudeProc, pane *tmuxPane, parent func(int) int) *claudeProc {
	for i, p := range procs {
		if pane.PanePID > 1 && (p.PID == pane.PanePID || parent(p.PID) == pane.PanePID) {
			return &procs[i]
		}
	}
	for i, p := range procs {
		if session, id, ok := tmuxPaneOf(p.Tmux); ok && session == pane.Session && id == pane.PaneID {
			return &procs[i]
		}
	}
	return nil
}

// conversationsOf are the Claude conversations the ledger registered to the ticket: its entry's
// sessions, and the session registry's (sessions/<id>).
func (o *ticketOps) conversationsOf(t ledgerTicket) map[string]bool {
	ids := map[string]bool{}
	for id := range t.Sessions {
		ids[id] = true
	}
	var l ledger
	for id, key := range l.registered(o.s.cfg.ticketsDir()) {
		if key == t.Key {
			ids[id] = true
		}
	}
	return ids
}

// outsideClaude is a live claude on the ticket that no pane of the terminals runs: on a conversation
// the ledger registered to the ticket, named after it, or working in its space.
func (o *ticketOps) outsideClaude(procs []claudeProc, panes []tmuxPane, t ledgerTicket, parent func(int) int) *claudeProc {
	ids := o.conversationsOf(t)
	space := filepath.Join(filepath.Clean(o.s.cfg.spacesDir()), t.Key)
	for i, p := range procs {
		inPane := slices.ContainsFunc(panes, func(pane tmuxPane) bool {
			return pane.PanePID > 1 && (pane.PanePID == p.PID || pane.PanePID == parent(p.PID))
		})
		onTicket := ids[p.SessionID] || p.Name == t.Key || p.CWD == space || strings.HasPrefix(p.CWD, space+string(filepath.Separator))
		if !inPane && onTicket {
			return &procs[i]
		}
	}
	return nil
}

// resumable is the conversation to resume for the ticket, with its transcript: its Claude session's,
// else the one of the ledger's sessions active last that claude wrote. claude --resume refuses a
// conversation without a transcript.
func (o *ticketOps) resumable(t ledgerTicket, pane *tmuxPane) (id, transcript string) {
	var x transcriptIndex
	x.refresh(o.s.cfg.claudeProjectsDir())
	var ids []string
	if pane != nil {
		ids = append(ids, pane.ClaudeSession)
	}
	ledgerIDs := slices.Collect(maps.Keys(t.Sessions))
	slices.SortFunc(ledgerIDs, func(a, b string) int {
		last := func(id string) time.Time { return parseRFC3339(t.Sessions[id].LastActive) }
		return cmp.Or(last(b).Compare(last(a)), strings.Compare(a, b))
	})
	for _, id := range append(ids, ledgerIDs...) {
		if path := x.byID[id]; path != "" && uuidRe.MatchString(id) {
			return id, path
		}
	}
	return "", ""
}

// nonSlugChar is what Claude Code makes '-' of a directory to name the folder of its transcripts.
var nonSlugChar = regexp.MustCompile(`[^A-Za-z0-9]`)

// conversationDir is the directory claude --resume continues a conversation from, the one its
// transcript is filed under: <claude_projects_dir>/<the directory, every character but a letter or
// digit made '-'>/. Of the directories the transcript names, its newest line's comes first (a /cd
// moves a conversation), then its first line's, which is the answer too when neither is the
// folder's.
func conversationDir(path string) string {
	first, folder := transcriptCwd(path), filepath.Base(filepath.Dir(path))
	for _, dir := range []string{newestCwd(path), first} {
		if dir != "" && nonSlugChar.ReplaceAllString(dir, "-") == folder {
			return dir
		}
	}
	return first
}

// newestCwd is the directory the newest lines of a transcript name, read off its end.
func newestCwd(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return ""
	}
	return readTail(f, fi.Size()).cwd
}

// transcriptCwd is the directory a conversation ran in, from the first transcript line naming one:
// claude keeps a conversation with its directory and resumes it from there.
func transcriptCwd(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(io.LimitReader(f, 4<<20))
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	for sc.Scan() {
		var line struct {
			Cwd string `json:"cwd"`
		}
		if json.Unmarshal(sc.Bytes(), &line) == nil && filepath.IsAbs(line.Cwd) {
			return line.Cwd
		}
	}
	return ""
}

// launchClaude runs claude on conversation id for the ticket, resuming it or else starting it on the
// prompt, as the terminals start their agents (their claude command and agent environment):
// respawned in the dead pane of its Claude session, which keeps its name, else in a new ticket
// session, the ticket's next Claude session name, from dir (ticket_cwd when that is gone). The
// session's tag then names conversation id, the one a Resume continues.
func (o *ticketOps) launchClaude(key string, pane *tmuxPane, panes []tmuxPane, dir, id, prompt string, cols, rows int, resume bool) (string, error) {
	name := ""
	if pane != nil {
		name = pane.Session
	} else {
		var err error
		if name, err = o.term.claudeName(key, paneSessions(panes)); err != nil {
			return "", err
		}
	}
	conv := []string{"--session-id", id}
	if resume {
		conv = []string{"--resume", id}
	}
	argv, standIn := o.submitArgv(key, id, prompt, slices.Concat(conv, []string{"-n", name, "--settings", inProcessTeammates}, promptArgs(prompt))...)
	var launch []string
	if standIn {
		launch = argv
	}
	if pane != nil {
		if !isDir(dir) {
			dir = ""
		}
		tag := ""
		if standIn {
			tag = launchJSON(argv)
		}
		cmds := respawnCommands(name, dir, argv, id, tag)
		if !pane.Dead {
			cmds[0] = slices.Insert(cmds[0], 1, "-k")
		}
		_, err := o.term.tmux.run(cmds...)
		return name, err
	}
	if !isDir(dir) {
		dir = o.s.cfg.ticketCwd()
	}
	err := o.term.tmux.newSession(newSessionCmd{name: name, dir: dir, cols: cols, rows: rows, env: agentEnv, argv: argv,
		tags: sessionTags(filepath.Join(o.s.cfg.spacesDir(), key), key, sessionClaude, ticketRole, id, launch), keepDead: true})
	return name, err
}

// paneSessions lists the sessions of the panes.
func paneSessions(panes []tmuxPane) []string {
	names := make([]string, len(panes))
	for i, p := range panes {
		names[i] = p.Session
	}
	return names
}

// submitArgv is the pane command running claude with args, through the terminals' claude command.
// A configured ticket_command runs instead, with {key}, {session_id} and {prompt} filled in, so
// that testing never starts claude.
func (o *ticketOps) submitArgv(key, id, prompt string, args ...string) (argv []string, standIn bool) {
	if cmd := o.s.cfg.TicketCommand; len(cmd) > 0 {
		return fillTicketCommand(cmd, key, id, prompt), true
	}
	return withArgs(o.term.claude, args...), false
}

// typePrompt types a prompt into a session's claude and submits it, cleaned first as a paste is
// (sanitizePaste: CRLF and lone CRs become LFs, escape and the other control characters go, so that
// no character of it acts as a key): a prompt of one plain line as keys, the pane leaving copy mode
// first (a wheel scroll in its terminal leaves it there, where typed keys run copy-mode commands);
// one of more lines, or with a tab, which typed would drive claude's input, as one bracketed paste
// (pasteMessage), as each line typed would be sent on its own, or nothing and errNoPaste when the pane
// takes no paste now. Enter follows a moment later, as a key of its own: arriving in one burst with
// the text, it can be taken for part of a paste; when it fails, the error is errNotEntered. The
// prompt is input to the session, as keys typed into its terminal are (inputLog).
func (o *ticketOps) typePrompt(name, prompt string) error {
	prompt = sanitizePaste(prompt)
	if asPaste(prompt) {
		if err := pasteMessage(o.term.tmux, name, prompt, o.term.pasteRaw()); err != nil {
			return err
		}
		inputLogOf(o.s).note(name, o.now())
	} else {
		inputLogOf(o.s).note(name, o.now())
		if err := o.term.tmux.exitCopyMode(name); err != nil {
			return err
		}
		if _, err := o.term.tmux.run([]string{"send-keys", "-t", targetPane(name), "-l", "--", prompt}); err != nil {
			return err
		}
	}
	time.Sleep(o.enterDelay)
	if _, err := o.term.tmux.run([]string{"send-keys", "-t", targetPane(name), "Enter"}); err != nil {
		return fmt.Errorf("%w: %w", errNotEntered, err)
	}
	return nil
}

// runOne runs one CLI command changing a ticket for a request, answering {ok, output}. Once it did,
// no note says why a refresh could not close the ticket out.
func (o *ticketOps) runOne(w http.ResponseWriter, r *http.Request, key string, args ...string) {
	st, ok := o.runLocked(w, r, args...)
	if !ok {
		return
	}
	if st.ok() {
		o.setNote(key, "")
	}
	writeJSON(w, cliAnswer(st))
}

// runLocked runs one CLI command for a request under the CLI lock, to its end even when the client
// leaves; false when the client left while it waited for the lock, which it answered.
func (o *ticketOps) runLocked(w http.ResponseWriter, r *http.Request, args ...string) (cliStep, bool) {
	if !o.waitCLI(w, r) {
		return cliStep{}, false
	}
	defer o.unlockCLI()
	return o.runCLI(context.WithoutCancel(r.Context()), args...), true
}

// cliAnswer is how a route answers the CLI command it ran: {ok, output}.
func cliAnswer(st cliStep) map[string]any {
	return map[string]any{"ok": st.ok(), "output": st.Output}
}

// devEnvNotices are the notices about the dev env's lock queued, and those settled lately.
func (o *ticketOps) devEnvNotices() []devEnvNotice { return o.devEnv.list() }

// waitCLI takes the CLI lock for a request, waiting for a running refresh or cleanup; false when
// the client left first.
func (o *ticketOps) waitCLI(w http.ResponseWriter, r *http.Request) bool {
	if err := o.lockCLI(r.Context()); err != nil {
		httpErr(w, http.StatusServiceUnavailable, fmt.Errorf("gave up waiting for another ticket command: %w", err))
		return false
	}
	return true
}

// ledgerEntry checks a ticket key from a request: one the CLI can name, whose ledger file holds that
// very key (the file system may ignore case).
func (o *ticketOps) ledgerEntry(key string) (ledgerTicket, int, error) {
	if !ticketKeyRe.MatchString(key) {
		return ledgerTicket{}, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key)
	}
	data, err := os.ReadFile(filepath.Join(o.s.cfg.ticketsDir(), key+".json"))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return ledgerTicket{}, http.StatusNotFound, fmt.Errorf("unknown ticket %s", key)
	case err != nil:
		return ledgerTicket{}, http.StatusInternalServerError, err
	}
	t, err := decodeLoose[ledgerTicket](data)
	switch {
	case err != nil:
		return ledgerTicket{}, http.StatusConflict, fmt.Errorf("the ledger entry of %s is being written; try again", key)
	case t.Key != key:
		return ledgerTicket{}, http.StatusNotFound, fmt.Errorf("unknown ticket %s", key)
	}
	return t, 0, nil
}

// boolValue reads a flag sent as a JSON boolean or a form value; absent means false.
func boolValue(v url.Values, name string) (bool, error) {
	s := v.Get(name)
	if s == "" {
		return false, nil
	}
	b, err := strconv.ParseBool(s)
	if err != nil {
		return false, fmt.Errorf("bad %s %q", name, s)
	}
	return b, nil
}

// boolValueOr reads a flag as boolValue does, absent meaning or.
func boolValueOr(v url.Values, name string, or bool) (bool, error) {
	if v.Get(name) == "" {
		return or, nil
	}
	return boolValue(v, name)
}

func writeJSONCode(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// headLine is the first non-empty line of s.
func headLine(s string) string {
	for line := range strings.SplitSeq(s, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return line
		}
	}
	return ""
}
