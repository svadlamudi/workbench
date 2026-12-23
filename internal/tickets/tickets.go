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
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	boardpkg "github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	jirapkg "github.com/svadlamudi/workbench/internal/jira"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/memo"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/transcript"
	"github.com/svadlamudi/workbench/internal/writes"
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
	localRecheck     = 30 * time.Second // a ticket's local branches are looked up again after this
	lookupWorkers    = 4                // gh pr list calls at once
	localWorkers     = 8                // tickets whose branches are looked up at once
	maxWarnings      = 50
	autoRefreshDelay = time.Minute // from the server's start to its first background refresh
)

// What started a refresh.
const (
	RefreshManual = "manual" // POST /api/dashboard/refresh
	refreshAuto   = "auto"   // the background refresh, every refresh_every
)

// cleanBlockedBy heads what a dry run of `ticket clean` finds blocking the cleanup.
const cleanBlockedBy = "but is blocked by:"

var (
	// TicketStatuses are the statuses `ticket set` accepts.
	TicketStatuses = []string{keyspkg.StatusTodo, keyspkg.StatusResearch, keyspkg.StatusImplementing, keyspkg.StatusVerifying, keyspkg.StatusAwaitingReview, keyspkg.StatusPROpen, keyspkg.StatusInReview,
		keyspkg.StatusMerged, keyspkg.StatusDone, keyspkg.StatusParked}
)

// ghPRFields are the fields of a PR that discovery reads.
const ghPRFields = "number,url,state,mergedAt,updatedAt"

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerTickets)
	ticketExtrasOf = func(s *serverpkg.Server) ticketExtras {
		if o, ok := tickettool.TicketsBySrv.Load(s); ok {
			return o.(*TicketOps)
		}
		return nil
	}
}

// registerTickets adds the ticket routes where terminals are allowed: they run programs too.
func registerTickets(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	o := newTicketOps(s)
	tickettool.TicketsBySrv.Store(s, o)
	o.jobs = activity.JobsOf(s)
	o.jobs.Kind(createJobName, o.createKind())
	o.jobs.Kind(cleanupJobName, o.cleanupKind())
	mux.HandleFunc("POST /api/dashboard/refresh", o.Handle(o.handleRefresh))
	mux.HandleFunc("POST /api/tickets/clean", o.Handle(o.NeedsTool(o.handleClean)))
	mux.HandleFunc("POST /api/tickets/cleanup", o.Handle(o.NeedsTool(o.handleCleanup)))
	mux.HandleFunc("POST /api/tickets/todo", o.Handle(o.NeedsTool(o.handleTodo)))
	mux.HandleFunc("POST /api/tickets/track", o.Handle(o.NeedsTool(o.handleTrack)))
	mux.HandleFunc("POST /api/tickets/status", o.Handle(o.NeedsTool(o.handleStatus)))
	mux.HandleFunc("POST /api/tickets/jira-merged", o.Handle(o.handleJiraMerged))
	mux.HandleFunc("POST /api/tickets/archive", o.Handle(o.NeedsTool(o.handleArchive)))
	mux.HandleFunc("POST /api/tickets/submit", o.Handle(o.NeedsTool(o.handleSubmit)))
	mux.HandleFunc("POST /api/tickets/message", o.Handle(o.handleMessage))
	mux.HandleFunc("POST /api/tickets/resume", o.Handle(o.handleResume))
	mux.HandleFunc("POST /api/sessions/local", o.Handle(o.NeedsTool(o.handleLocal)))
	mux.HandleFunc("POST /api/sessions/move", o.Handle(o.handleMove))
	mux.HandleFunc("GET /api/sessions/workspace", o.Handle(o.handleWorkspaceFacts))
	mux.HandleFunc("POST /api/sessions/workspace", o.Handle(o.NeedsTool(o.handleCreateWorkspace)))
	o.Jira.Routes(mux)
	o.prs.Routes(mux)
	o.devEnv.routes(mux)
	if every := s.Cfg.EffectiveRefreshEvery(); every > 0 {
		go o.autoRefresh(context.Background(), autoRefreshDelay, every)
	}
}

// TicketOps runs the ticket CLI for a server, and remembers its last refresh, what it found of each
// ticket's local branches, why the tickets it could not close out were not, and what the refresh
// keeps of each merged ticket's issue.
type TicketOps struct {
	*tickettool.TicketTool
	Jira    *jirapkg.JiraOps                                                           `json:"-"` // the To Do lane, Jira issues and starts
	prs     *github.PROps                                                              // the state of PRs on GitHub
	Merges  *github.MergeNotes                                                         `json:"-"` // what the refresh keeps of the merged tickets' issues (ticketmerge.go)
	reviews *github.MergeNotes                                                         // likewise of the issues of the tickets in review (ticketreview.go)
	devEnv  *devEnvOps                                                                 // the dev env's lock and its queue, and the notices about it
	jobs    *activity.Jobs                                                             // the server's job runner: Create Workspace runs on it (createjob.go)
	within  func(context.Context, time.Duration) (context.Context, context.CancelFunc) // a refresh's deadlines (deadline); nil: the clock's

	refresh  *TicketRefresh
	done     chan struct{}           // closed when the running refresh ends
	cleanups map[string]int          // by ticket key: how many runs of the Board's Clean up have yet to finish it
	aheads   memo.Stale[aheadAnswer] // GET /api/workspace/ahead's last answers, by aheadKey
}

// TicketOpsOf is the server's ticket routes, nil without them.
func TicketOpsOf(s *serverpkg.Server) *TicketOps {
	if o, ok := tickettool.TicketsBySrv.Load(s); ok {
		return o.(*TicketOps)
	}
	return nil
}

// PRState is the PR state the ticket routes keep (PROpsOf).
func (o *TicketOps) PRState() *github.PROps { return o.prs }

// JiraState is the Jira state the ticket routes keep (JiraOpsOf).
func (o *TicketOps) JiraState() *jirapkg.JiraOps { return o.Jira }

func newTicketOps(s *serverpkg.Server) *TicketOps {
	o := &TicketOps{TicketTool: tickettool.NewTicketTool(s), cleanups: map[string]int{}}
	o.Jira = jirapkg.NewJiraOps(o.TicketTool)
	o.Merges = &github.MergeNotes{Now: time.Now}
	o.reviews = &github.MergeNotes{Now: time.Now}
	if s.Cfg.Path != "" {
		o.Merges.Path = mergeNotesPath(os.Getenv)
		o.reviews.Path = reviewNotesPath(os.Getenv)
	}
	o.prs = github.NewPROps(o.TicketTool)
	o.prs.Jira, o.prs.Merges, o.prs.Reviews = o.Jira, o.Merges, o.reviews
	o.devEnv = newDevEnvOps(o)
	return o
}

// ---- running programs ----

// ---- refresh ----

func (o *TicketOps) handleRefresh(w http.ResponseWriter, r *http.Request) {
	state, started := o.startRefresh(RefreshManual)
	code := http.StatusAccepted
	if !started {
		code = http.StatusConflict
	}
	httpx.WriteJSONCode(w, code, map[string]*TicketRefresh{"refresh": state})
}

// startRefresh starts a refresh unless one runs; either way it returns the refresh's state.
func (o *TicketOps) startRefresh(trigger string) (*TicketRefresh, bool) {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	if o.refresh != nil && o.refresh.Running {
		return o.refresh.clone(), false
	}
	o.refresh = &TicketRefresh{Running: true, Trigger: trigger, StartedAt: timex.RFC3339(o.Now()), Discovered: []discoveredPR{},
		Changed: []StatusChange{}, Jira: []mergedIssue{}, Closed: []string{}, Blocked: []AutoCleanBlock{}, Warnings: []string{}}
	o.done = make(chan struct{})
	go o.runRefresh(o.done, trigger, timex.ParseRFC3339(o.refresh.StartedAt))
	return o.refresh.clone(), true
}

// autoRefresh starts a refresh after first, then every interval, until ctx ends. A refresh still
// running when the next is due is left to finish.
func (o *TicketOps) autoRefresh(ctx context.Context, first, every time.Duration) {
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

func (o *TicketOps) refreshState() *TicketRefresh {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	return o.refresh.clone()
}

func (r *TicketRefresh) clone() *TicketRefresh {
	if r == nil {
		return nil
	}
	c := *r
	c.Discovered, c.Changed, c.Warnings = slices.Clone(r.Discovered), slices.Clone(r.Changed), slices.Clone(r.Warnings)
	c.Jira, c.Closed, c.Blocked = slices.Clone(r.Jira), slices.Clone(r.Closed), slices.Clone(r.Blocked)
	return &c
}

func (o *TicketOps) update(f func(r *TicketRefresh)) {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	f(o.refresh)
}

// warn adds lines to the refresh's warnings, up to maxWarnings of them: a line said before folds into
// its first, which counts them ("… ×8"), so a tool repeating itself shows once.
func (o *TicketOps) warn(lines ...string) {
	seenAt := func(warnings []string, line string) (int, int) {
		for i, w := range warnings {
			if w == line {
				return i, 1
			}
			if rest, ok := strings.CutPrefix(w, line+" ×"); ok {
				if n, err := strconv.Atoi(rest); err == nil && n > 1 {
					return i, n
				}
			}
		}
		return -1, 0
	}
	o.update(func(r *TicketRefresh) {
		for _, line := range lines {
			if line = strings.TrimSpace(line); line == "" {
				continue
			}
			line = textx.TextSnippet(line)
			if i, n := seenAt(r.Warnings, line); i >= 0 {
				r.Warnings[i] = fmt.Sprintf("%s ×%d", line, n+1)
			} else if len(r.Warnings) < maxWarnings {
				r.Warnings = append(r.Warnings, line)
			}
		}
	})
}

// deadline is ctx with d left to run, as context.WithTimeout gives it, unless a test passes it itself
// (within).
func (o *TicketOps) deadline(ctx context.Context, d time.Duration) (context.Context, context.CancelFunc) {
	if o.within != nil {
		return o.within(ctx, d)
	}
	return context.WithTimeout(ctx, d)
}

// runRefresh refreshes the ledger within o.timeout, then, when that went well, takes the issues of
// the tickets Jira lags behind to their lane's status and closes out the merged tickets Done in Jira
// as read since started: always for a refresh by hand, for a background one while auto_close_out is on. Those come after the deadline may have passed: the moves in Jira get
// o.timeout of their own, and each command of the close-outs has its own timeout. Last it forgets
// the notes of the tickets no longer to be closed out, whether or not the close-outs ran.
func (o *TicketOps) runRefresh(done chan struct{}, trigger string, started time.Time) {
	defer close(done)
	ctx, cancel := o.deadline(context.Background(), o.Timeout)
	defer cancel()
	changed, err := o.refreshLedger(ctx, started)
	if ctx.Err() != nil {
		err = errors.New(o.TimedOut())
	}
	if err == nil {
		after := context.WithoutCancel(ctx)
		o.jiraMerge(after, changed)
		if trigger != refreshAuto || o.S.Cfg.EffectiveAutoCloseOut() {
			o.closeOut(after, started)
		}
	}
	o.forgetNotes()
	o.update(func(r *TicketRefresh) {
		r.Running, r.FinishedAt, r.OK = false, timex.RFC3339(o.Now()), err == nil
		if err != nil {
			r.Error = err.Error()
		}
	})
}

// refreshLedger fetches the To Do lane and the epics, records the PRs the ledger lacks (with GitHub),
// then has `board --refresh` pull the state of every recorded PR, and notes and answers the statuses
// that changed. Still under the CLI lock, it brings the merge notes in step with the ledger
// (syncMerges), the refresh having started at started. Without a ticket tool it only fetches.
func (o *TicketOps) refreshLedger(ctx context.Context, started time.Time) ([]StatusChange, error) {
	o.warn(o.Jira.RefreshTodo(ctx)...)
	if o.S.Cfg.EffectiveTicketCLI() == "" {
		return []StatusChange{}, nil
	}
	dir := o.S.Cfg.EffectiveTicketsDir()
	if o.S.Cfg.GithubOn() {
		var l ledgerpkg.Ledger
		found, warnings := o.discover(ctx, l.Read(dir))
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
	if err := o.LockCLI(ctx); err != nil {
		return nil, err
	}
	defer o.UnlockCLI()
	before := ticketStatusesIn(dir)
	var stderr bytes.Buffer
	cmd := o.Command(ctx, o.S.Cfg.EffectiveTicketCLI(), "board", "--refresh")
	cmd.Stderr = &stderr
	err := cmd.Run()
	o.Invalidate()
	o.warn(strings.Split(stderr.String(), "\n")...)
	changed := statusChanges(before, ticketStatusesIn(dir))
	o.update(func(r *TicketRefresh) { r.Changed = changed })
	o.syncMerges(changed, started)
	if err != nil && ctx.Err() == nil {
		return changed, fmt.Errorf("%s: %w", o.Display([]string{"board", "--refresh"}), err)
	}
	return changed, nil
}

// record writes a found PR into the ledger.
func (o *TicketOps) record(ctx context.Context, f foundPR) error {
	if err := o.LockCLI(ctx); err != nil {
		return err
	}
	defer o.UnlockCLI()
	st := o.RunCLI(ctx, "repo", f.key, f.repo, "--pr", f.pr.URL)
	if !st.OK() {
		return fmt.Errorf("%s %s: %s failed: %s", f.key, f.repo, st.Cmd, textx.HeadLine(st.Output))
	}
	o.update(func(r *TicketRefresh) {
		r.Discovered = append(r.Discovered, discoveredPR{Key: f.key, Repo: f.repo, URL: f.pr.URL, State: f.pr.State})
	})
	return nil
}

// ticketStatusesIn maps the ledger's ticket keys to their statuses.
func ticketStatusesIn(dir string) map[string]string {
	var l ledgerpkg.Ledger
	out := map[string]string{}
	for _, t := range l.Read(dir) {
		out[t.Key] = t.Status
	}
	return out
}

// statusChanges lists the tickets in both whose status differs, by key.
func statusChanges(before, after map[string]string) []StatusChange {
	out := []StatusChange{}
	for _, key := range slices.Sorted(maps.Keys(after)) {
		if from, ok := before[key]; ok && from != after[key] {
			out = append(out, StatusChange{Key: key, From: from, To: after[key]})
		}
	}
	return out
}

// ---- close-out ----

// closeOut closes out, in key order, the merged tickets Done in Jira whose Jira status was read since
// the refresh started: `board --refresh` keeps the last one when it cannot read Jira. Without a ticket
// tool there is nothing to close out with.
func (o *TicketOps) closeOut(ctx context.Context, since time.Time) {
	if o.S.Cfg.EffectiveTicketCLI() == "" {
		return
	}
	var l ledgerpkg.Ledger
	var keys []string
	w := o.S.Cfg.EffectiveJiraWorkflow()
	for _, t := range l.Read(o.S.Cfg.EffectiveTicketsDir()) {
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
func closeOutCandidate(w config.Workflow, key, status string, j *ledgerpkg.JiraSync) bool {
	return status == "merged" && j != nil && j.Category == "done" && !w.IsMerged(j.Status) &&
		!strings.HasPrefix(key, config.NoTicketPrefix) && keyspkg.TicketKeyRe.MatchString(key) && keyspkg.SafeKey(key)
}

// jiraReadSince reports whether the ticket CLI read the ticket's Jira status at or after since. It
// stamps jira_sync.checked, to the second, on every read.
func jiraReadSince(j *ledgerpkg.JiraSync, since time.Time) bool {
	return j != nil && !timex.ParseRFC3339(j.Checked).Before(since)
}

// closeOutTicket closes out a ticket on its ledger entry read again, holding the CLI lock and its
// submit slot throughout so that no cleanup, status change or submit runs in between. It notes why
// when it cannot, and forgets the note of a ticket no longer to be closed out.
func (o *TicketOps) closeOutTicket(ctx context.Context, key string, since time.Time) {
	_ = o.LockCLI(ctx) // ctx does not end
	defer o.UnlockCLI()
	t, code, err := o.LedgerEntry(key)
	switch {
	case code == http.StatusConflict: // caught being written; the next refresh looks again
		return
	case err != nil || !closeOutCandidate(o.S.Cfg.EffectiveJiraWorkflow(), t.Key, t.Status, t.JiraSync):
		o.SetNote(key, "")
		return
	case !jiraReadSince(t.JiraSync, since):
		return
	}
	var killed []string
	reason, free := o.ClaimSubmit(key, key+" is being closed out")
	if free {
		killed, reason = o.CloseOutSteps(ctx, t)
		o.ReleaseSubmit(key)
	}
	o.SetNote(key, reason)
	o.update(func(r *TicketRefresh) {
		if reason == "" {
			r.Closed = append(r.Closed, key)
			r.Changed = withChange(r.Changed, StatusChange{Key: key, From: "merged", To: "done"})
		} else {
			r.Blocked = append(r.Blocked, AutoCleanBlock{Key: key, Reason: reason})
		}
	})
	if reason == "" {
		slog.Info("closed out a merged ticket Done in Jira", "ticket", key, "killed", killed)
	}
}

// withChange adds a ticket's status change to changes, which are sorted by key. A ticket listed
// already keeps the status it changed from and takes the new one.
func withChange(changes []StatusChange, c StatusChange) []StatusChange {
	i, found := slices.BinarySearchFunc(changes, c.Key, func(x StatusChange, key string) int { return strings.Compare(x.Key, key) })
	if found {
		changes[i].To = c.To
		return changes
	}
	return slices.Insert(changes, i, c)
}

// CloseOutSteps closes out a ticket: cleanUp, marking it done. It returns the terminals it killed
// and, when the ticket is not closed out, why.
func (o *TicketOps) CloseOutSteps(ctx context.Context, t ledgerpkg.LedgerTicket) (killed []string, reason string) {
	res := tickettool.CleanResult{Steps: []writes.CLIStep{}, Killed: []string{}}
	reason = o.cleanUp(ctx, t, true, &res)
	return res.Killed, reason
}

// cleanUpCheck makes the checks of a close-out, changing nothing: `ticket clean KEY --dry-run` must
// find nothing blocking the cleanup, the ticket's terminals must all be killable (killableTerminals)
// and none of its jobs at work (ticketEnds.atWork). It returns the dry run, what the ticket leaves
// (endsOf: its terminals the cleanup kills among it) and, when the ticket cannot be cleaned up now,
// why.
func (o *TicketOps) cleanUpCheck(ctx context.Context, t ledgerpkg.LedgerTicket) (dry writes.CLIStep, ends ticketEnds, reason string) {
	dry = o.RunCLI(ctx, "clean", t.Key, "--dry-run")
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
func (o *TicketOps) cleanUp(ctx context.Context, t ledgerpkg.LedgerTicket, markDone bool, res *tickettool.CleanResult) string {
	dry, ends, reason := o.cleanUpCheck(ctx, t)
	res.Steps = append(res.Steps, dry)
	if reason != "" {
		return reason
	}
	if !o.KillNamed(ends.terminals, res) {
		return "cannot kill its terminals: " + textx.BlockedText(res.Steps[len(res.Steps)-1].Output)
	}
	if st := o.cleanStep(ctx, t.Key, false, res); !st.OK() {
		return textx.BlockedText(o.Failure(st, t.Key))
	}
	o.forgetPicks(t)
	o.endRest(ctx, ends, true, res)
	if !markDone {
		return ""
	}
	st := o.RunCLI(ctx, "set", t.Key, "status", "done")
	res.Steps = append(res.Steps, st)
	if !st.OK() {
		return textx.BlockedText("cleaned up, but " + st.Cmd + " failed: " + o.Failure(st, t.Key))
	}
	return ""
}

// forgetPicks forgets the permission modes the ticket's conversations were explicitly started with,
// once its workspace is cleaned up: none of them is resumed in it again.
func (o *TicketOps) forgetPicks(t ledgerpkg.LedgerTicket) {
	o.Term.ForgetPicks(slices.Sorted(maps.Keys(t.Sessions))...)
}

// cleanStep runs `ticket clean KEY`, with --force when asked, adding its step to res. Once it went
// through, no note says why a refresh could not close the ticket out.
func (o *TicketOps) cleanStep(ctx context.Context, key string, force bool, res *tickettool.CleanResult) writes.CLIStep {
	args := []string{"clean", key}
	if force {
		args = append(args, "--force")
	}
	st := o.RunCLI(ctx, args...)
	res.Steps = append(res.Steps, st)
	if st.OK() {
		o.SetNote(key, "")
	}
	return st
}

// cleanBlocked says why a dry run of `ticket clean KEY` finds the cleanup would not go ahead: what it
// lists after "but is blocked by:", worded as failure words a refusal, or the dry run's own failure.
// It is "" when nothing blocks the cleanup.
func (o *TicketOps) cleanBlocked(dry writes.CLIStep, key string) string {
	if !dry.OK() {
		return textx.BlockedText(o.Failure(dry, key))
	}
	_, blocked, ok := strings.Cut(dry.Output, cleanBlockedBy)
	if !ok {
		return ""
	}
	return textx.BlockedText(o.Tilde(cmp.Or(tickettool.RefusalLines(blocked, key, o.S.Cfg.ToolName()), o.Display([]string{"clean", key})+" would refuse")))
}

// killableTerminals names the ticket's terminals, tagged with its key or working in its space, when
// closing it out may kill them all: every pane exited, a shell at its prompt with no job, an idle
// claude or a quiet codex; no other terminal in its space, and no claude on the ticket running
// outside them. Else it says why not.
func (o *TicketOps) killableTerminals(ctx context.Context, t ledgerpkg.LedgerTicket) ([]string, string) {
	names, err := o.TicketSessions(t.Key)
	if err != nil {
		return nil, "cannot list its terminals: " + err.Error()
	}
	panes, err := o.Panes()
	if err != nil {
		return nil, "cannot list its terminals: " + err.Error()
	}
	ctx, cancel := context.WithTimeout(ctx, terminal.DashTimeout)
	defer cancel()
	now := time.Now()
	var reg terminal.ClaudeRegistry
	procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), now)
	space := filepath.Join(filepath.Clean(o.S.Cfg.EffectiveSpacesDir()), t.Key)
	var own []boardpkg.TmuxPane
	for _, pane := range panes {
		switch {
		case slices.Contains(names, pane.Session):
			own = append(own, pane)
		case !pane.Dead && terminal.Within(space, pane.CWD):
			return nil, pane.Session + " works in " + o.Tilde(pane.CWD)
		}
	}
	work, err := o.paneWork(ctx, own, procs, &reg, now)
	if err != nil {
		return nil, "cannot tell what runs in its terminals: " + err.Error()
	}
	if i := slices.IndexFunc(work, func(why string) bool { return why != "" }); i >= 0 {
		return nil, work[i]
	}
	if p := o.OutsideClaude(procs, own, t, reg.Parent); p != nil {
		return nil, o.claudeElsewhere(p, panes, t.Key, reg.Parent)
	}
	return names, ""
}

// paneWork says, for each pane of a ticket's terminals (own), what runs in it that killing it would
// stop (paneBusy), "" for a pane where nothing would stop; procs are the live Claude processes reg
// read. One ps call finds the jobs of the panes' shells. The transcript of an idle claude is read,
// for the teammates and agents its turn left working, which its process runs and a kill stops.
func (o *TicketOps) paneWork(ctx context.Context, own []boardpkg.TmuxPane, procs []ledgerpkg.ClaudeProc, reg *terminal.ClaudeRegistry, now time.Time) ([]string, error) {
	var shells []int
	for i := range own {
		if pane := &own[i]; !pane.Dead && terminal.PaneAgent(pane) == keyspkg.SessionShell {
			shells = append(shells, pane.PanePID)
		}
	}
	children, err := childProcesses(ctx, shells)
	if err != nil {
		return nil, err
	}
	var transcripts *transcript.Transcripts
	leftRunning := func(p *ledgerpkg.ClaudeProc) *boardpkg.TranscriptInfo {
		if p == nil || p.Status != terminal.ClaudeIdle || p.SessionID == "" {
			return nil
		}
		if transcripts == nil {
			transcripts = &transcript.Transcripts{Now: func() time.Time { return now }}
			transcripts.Begin(o.S.Cfg.EffectiveClaudeProjectsDir())
		}
		return transcript.Since(transcripts.Info(transcripts.Path(p.SessionID)), terminal.ProcStarted(p))
	}
	work := make([]string, len(own))
	for i := range own {
		pane := &own[i]
		var p *ledgerpkg.ClaudeProc
		if !pane.Dead {
			p = tickettool.PaneProc(procs, pane, reg.Parent)
		}
		launched := SecTime(pane.Created)
		if p == nil && !pane.Dead && terminal.PaneAgent(pane) == keyspkg.SessionClaude {
			if at, ok := reg.StartTimes(ctx, []int{pane.PanePID}, now)[pane.PanePID]; ok {
				launched = at
			}
		}
		jobs := slices.ContainsFunc(children[pane.PanePID], func(pid int) bool { return p == nil || p.PID != pane.PanePID && pid != p.PID })
		work[i] = paneBusy(pane, p, leftRunning(p), jobs, now, launched)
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

// waitingForYou words, after its terminal's name, a pane whose agent only waits for the user (paneBusy).
const waitingForYou = " is waiting for you: "

// onlyWaiting reports whether every reason of why (paneBusy's, joined with "; ") is an agent waiting
// for the user: nothing runs that ending the terminals would stop mid-way.
func onlyWaiting(why string) bool {
	if why == "" {
		return false
	}
	for part := range strings.SplitSeq(why, "; ") {
		if !strings.Contains(part, waitingForYou) {
			return false
		}
	}
	return true
}

// paneBusy says what runs in a pane of a ticket's terminals that killing it would stop, by the
// dashboard's states: claudeState with the pane's live claude p (and ti, the transcript of an idle
// one), else paneState. It is "" for a pane that exited, a shell at its prompt, an idle claude and a
// codex quiet for a while. A claude idle with a background shell running is busy here, and so is a
// claude idle with its teammates or agents still working (they run in its process), and an idle
// shell, or an idle claude started from one, whose shell runs jobs (a child process other than its
// claude): killing it stops them.
func paneBusy(pane *boardpkg.TmuxPane, p *ledgerpkg.ClaudeProc, ti *boardpkg.TranscriptInfo, jobs bool, now, launched time.Time) string {
	var state, detail string
	agent := terminal.PaneAgent(pane)
	switch {
	case pane.Dead:
		return ""
	case p != nil && p.Status == terminal.ClaudeShell:
		return "claude in " + pane.Session + " is running a background shell"
	case p != nil:
		state, detail = claudeState(p, ti, false)
		agent = keyspkg.SessionClaude
		// a turn that ended left these running in its process: no longer the agent at work, but
		// killing it stops them
		if left, ok := strings.CutPrefix(detail, bgDetailPrefix); ok {
			if p.Status == terminal.ClaudeIdle {
				return "claude in " + pane.Session + " is busy: " + left + " still running"
			}
			return "claude in " + pane.Session + " is busy"
		}
	default:
		state, detail = paneState(pane, nil, now, launched)
	}
	switch {
	case state == keyspkg.DashIdle && jobs:
		return pane.Session + " is running a background job"
	case state == keyspkg.DashIdle:
		return ""
	case state == keyspkg.DashWaiting:
		return pane.Session + waitingForYou + detail
	case state == keyspkg.DashStarting:
		return "claude in " + pane.Session + " is starting"
	case agent == keyspkg.SessionClaude:
		return "claude in " + pane.Session + " is busy"
	case agent == keyspkg.SessionCodex:
		return "codex in " + pane.Session + " has recent output"
	}
	return pane.Session + " is " + detail
}

// forgetNotes forgets the notes of the tickets no longer to be closed out: moved, reopened in Jira or
// gone from the ledger. A ledger entry caught being written keeps its note.
func (o *TicketOps) forgetNotes() {
	o.Mu.Lock()
	keys := slices.Collect(maps.Keys(o.Notes))
	o.Mu.Unlock()
	for _, key := range keys {
		if t, code, err := o.LedgerEntry(key); code != http.StatusConflict && (err != nil || !closeOutCandidate(o.S.Cfg.EffectiveJiraWorkflow(), t.Key, t.Status, t.JiraSync)) {
			o.SetNote(key, "")
		}
	}
}

// autoCleanKeys are the tickets a refresh could not close out, which the dashboard lists whatever
// their age.
func (o *TicketOps) autoCleanKeys() map[string]bool {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	keys := map[string]bool{}
	for key := range o.Notes {
		keys[key] = true
	}
	return keys
}

// setAutoClean adds the note of each ticket a refresh could not close out, and forgets the notes of
// those no longer to be closed out.
func (o *TicketOps) setAutoClean(tickets []*boardpkg.DashTicket) {
	w := o.S.Cfg.EffectiveJiraWorkflow()
	o.Mu.Lock()
	defer o.Mu.Unlock()
	for _, t := range tickets {
		n, ok := o.Notes[t.Key]
		switch {
		case ok && closeOutCandidate(w, t.Key, t.Status, t.Jira):
			t.AutoClean = &n
		case ok:
			delete(o.Notes, t.Key)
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
func prCandidates(tickets []ledgerpkg.LedgerTicket) []prCandidate {
	var out []prCandidate
	for _, t := range tickets {
		if t.Status == "done" {
			continue
		}
		for _, name := range slices.Sorted(maps.Keys(t.Repos)) {
			if r := t.Repos[name]; r.Branch != "" && r.PR == "" && keyspkg.SafeKey(name) {
				out = append(out, prCandidate{key: t.Key, repo: name, branch: r.Branch, worktree: fsx.ExpandHome(r.Worktree), started: t.Started})
			}
		}
	}
	return out
}

// discover looks up the PR of every candidate's branch on GitHub, a few at a time. A lookup that
// fails becomes a warning.
func (o *TicketOps) discover(ctx context.Context, tickets []ledgerpkg.LedgerTicket) ([]foundPR, []string) {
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
func (o *TicketOps) lookupPR(ctx context.Context, c prCandidate) (*ghPR, error) {
	clone := o.CloneOf(ctx, c.repo, c.worktree)
	if clone == "" {
		return nil, fmt.Errorf("no clone of %s known: set clones_dir (docs/configuration.md#clones_dir)", c.repo)
	}
	if !fsx.IsDir(clone) {
		return nil, fmt.Errorf("no clone at %s", clone)
	}
	remote, err := tickettool.GitRead(ctx, clone, "remote", "get-url", "origin")
	if err != nil {
		return nil, fmt.Errorf("no origin remote in %s", clone)
	}
	slug, err := keyspkg.RepoSlug(remote)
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

func (o *TicketOps) listPRs(ctx context.Context, slug, branch string) ([]ghPR, error) {
	var stdout, stderr bytes.Buffer
	cmd := o.Command(ctx, ghListArgs(slug, branch)...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("gh pr list --repo %s --head %s: %s", slug, branch, cmp.Or(textx.HeadLine(stderr.String()), err.Error()))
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
			return 1, timex.ParseRFC3339(p.UpdatedAt)
		}
		return 0, timex.ParseRFC3339(p.MergedAt)
	}
	best, found := ghPR{}, false
	for _, p := range prs {
		merged := timex.ParseRFC3339(p.MergedAt)
		switch {
		case !keyspkg.ValidPRURL(p.URL):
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

// ---- local resources ----

// setLocal adds what each ticket keeps on this machine. Its space and worktrees are looked at on
// every call; its branches take git, so what was found is kept until the ledger file changes, a CLI
// command runs or localRecheck passes.
func (o *TicketOps) setLocal(ctx context.Context, tickets []*boardpkg.DashTicket) {
	now := o.Now()
	stamps := make([]tickettool.BranchCheck, len(tickets))
	for i, t := range tickets {
		t.Local = &boardpkg.TicketLocal{Space: t.Space.Exists, Worktrees: localWorktrees(t), Branches: []string{}}
		if !keyspkg.SafeKey(t.Key) {
			continue
		}
		if fi, err := os.Stat(filepath.Join(o.S.Cfg.EffectiveTicketsDir(), t.Key+".json")); err == nil {
			stamps[i] = tickettool.BranchCheck{Size: fi.Size(), Mtime: fi.ModTime(), At: now}
		}
	}
	var stale []int
	o.Mu.Lock()
	gen := o.Gen
	for i, t := range tickets {
		c, ok := o.Branches[t.Key]
		switch {
		case ok && c.Size == stamps[i].Size && c.Mtime.Equal(stamps[i].Mtime) && now.Sub(c.At) < localRecheck:
			t.Local.Branches = slices.Clone(c.Branches)
		case slices.ContainsFunc(t.Repos, func(r boardpkg.DashRepo) bool { return r.Branch != "" }):
			stale = append(stale, i)
		}
	}
	o.Mu.Unlock()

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

	o.Mu.Lock()
	defer o.Mu.Unlock()
	if o.Gen != gen || ctx.Err() != nil {
		return
	}
	for _, i := range stale {
		if c := stamps[i]; !c.Mtime.IsZero() {
			c.Branches = slices.Clone(tickets[i].Local.Branches)
			o.Branches[tickets[i].Key] = c
		}
	}
}

// localWorktrees are the ticket's worktrees still on disk, except main checkouts: clean leaves
// those alone.
func localWorktrees(t *boardpkg.DashTicket) []string {
	out := []string{}
	for _, r := range t.Repos {
		if wt := fsx.ExpandHome(r.Worktree); r.WorktreeExists && !tickettool.IsMainCheckout(wt) {
			out = append(out, wt)
		}
	}
	return out
}

// localBranches are the ticket's branches its repos' clones still have, as repo:branch.
func (o *TicketOps) localBranches(ctx context.Context, t *boardpkg.DashTicket) []string {
	out := []string{}
	for _, r := range t.Repos {
		if r.Branch == "" || !keyspkg.SafeKey(r.Name) {
			continue
		}
		clone := o.CloneOf(ctx, r.Name, fsx.ExpandHome(r.Worktree))
		if _, err := tickettool.GitRead(ctx, clone, "show-ref", "--verify", "--quiet", "refs/heads/"+r.Branch); err == nil {
			out = append(out, r.Name+":"+r.Branch)
		}
	}
	return out
}

// ---- cleanup, status and archive ----

// CleanPreview is a dry run: what `ticket clean --dry-run` would do, the tmux sessions killSessions
// would kill (todoTerminals: its own and any other working in its space), and what else the ticket
// leaves, which goes with it (ticketEnds.preview).
type CleanPreview struct {
	OK         bool                   `json:"ok"`
	Steps      []writes.CLIStep       `json:"steps"`
	Sessions   []string               `json:"sessions"`
	Belongings []tickettool.Belonging `json:"belongings"`
}

func (o *TicketOps) handleClean(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	var flags [5]bool
	for i, name := range []string{"dryRun", "killSessions", "markDone", "archive", "force"} {
		if flags[i], err = textx.BoolValue(v, name); err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
	}
	dryRun, killSessions, markDone, archive, force := flags[0], flags[1], flags[2], flags[3], flags[4]
	key := v.Get("key")
	if _, code, err := o.LedgerEntry(key); err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	if !o.WaitCLI(w, r) {
		return
	}
	defer o.UnlockCLI()
	t, code, err := o.LedgerEntry(key) // again: a refresh or another cleanup may have run meanwhile
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a cleanup halfway
	if dryRun {
		sessions, inSpace, _ := o.todoTerminals(t.Key)
		st := o.RunCLI(ctx, "clean", t.Key, "--dry-run")
		ends := o.endsOf(ctx, t, sessions, inSpace, false)
		httpx.WriteJSON(w, CleanPreview{OK: st.OK(), Steps: []writes.CLIStep{st}, Sessions: append([]string{}, sessions...), Belongings: ends.Preview(true)})
		return
	}
	held, free := o.ClaimSubmit(t.Key, t.Key+" is being cleaned up")
	if !free {
		httpx.HTTPErr(w, http.StatusConflict, errors.New(held))
		return
	}
	defer o.ReleaseSubmit(t.Key)
	httpx.WriteJSON(w, o.clean(ctx, t, killSessions, markDone, archive, force))
}

// clean marks the ticket done and, when asked, ends its live work (its terminals, its own and any
// other working in its space as todoTerminals lists them, and its jobs, at work or not, which the
// answer tells of at once), runs `ticket clean` (cleanStep, with --force, which backs up and discards
// what blocks it, when asked), ends the rest of what the ticket leaves (endRest: its dev env lock too
// once nothing of it is live), then archives it when asked, stopping at the first step that fails. The
// caller holds the ticket's submit slot, so that no review round or pull is sent to its sessions
// meanwhile.
func (o *TicketOps) clean(ctx context.Context, t ledgerpkg.LedgerTicket, killSessions, markDone, archive, force bool) tickettool.CleanResult {
	res := tickettool.CleanResult{Steps: []writes.CLIStep{}, Killed: []string{}}
	run := func(args ...string) bool {
		st := o.RunCLI(ctx, args...)
		res.Steps = append(res.Steps, st)
		return st.OK()
	}
	if markDone && t.Status != "merged" && t.Status != "done" && !run("set", t.Key, "status", "done") {
		return res
	}
	names, inSpace, err := o.todoTerminals(t.Key)
	if err != nil {
		res.Steps = append(res.Steps, writes.CLIStep{Cmd: "tmux list-panes -a", ExitCode: 1, Output: err.Error()})
		return res
	}
	ends := o.endsOf(ctx, t, names, inSpace, false)
	live := killSessions || ends.quiet()
	if killSessions {
		if !o.KillNamed(ends.terminals, &res) {
			return res
		}
		res.Ended = o.stopJobs(ends)
	}
	if !o.cleanStep(ctx, t.Key, force, &res).OK() {
		return res
	}
	o.forgetPicks(t)
	o.endRest(ctx, ends, live, &res)
	if archive && !run("archive", t.Key) {
		return res
	}
	res.OK = true
	return res
}

// TicketSessions names the terminals' tmux sessions of a ticket: tagged with its key, or working in
// its space.
func (o *TicketOps) TicketSessions(key string) ([]string, error) {
	if o.Term.Tmux.Bin == "" {
		return nil, nil
	}
	list, err := o.Term.Sessions()
	if err != nil {
		return nil, err
	}
	space := filepath.Join(filepath.Clean(o.S.Cfg.EffectiveSpacesDir()), key)
	var names []string
	for _, s := range list {
		if s.Ticket == key || s.Workspace == space {
			names = append(names, s.Name)
		}
	}
	slices.Sort(names)
	return names, nil
}

// KillNamed kills the named tmux sessions, adding a step for each, until one cannot be killed; one
// already gone counts as killed.
func (o *TicketOps) KillNamed(names []string, res *tickettool.CleanResult) bool {
	for _, name := range names {
		st := writes.CLIStep{Cmd: "tmux -L " + textx.DashQuote(o.Term.Tmux.Socket) + " kill-session -t " + textx.DashQuote(terminal.TargetSession(name))}
		switch err := o.Term.KillSession(name); {
		case err == nil:
			res.Killed = append(res.Killed, name)
		case errors.Is(err, terminal.ErrNoSession):
			st.Output = "already gone"
		default:
			st.ExitCode, st.Output = 1, err.Error()
		}
		res.Steps = append(res.Steps, st)
		if !st.OK() {
			return false
		}
	}
	return true
}

// ticketMoved is POST /api/tickets/status's answer: whether `ticket set` went through and what it
// said, and for a Jira ticket moved to merged what was done in Jira first.
type ticketMoved struct {
	OK     bool              `json:"ok"`
	Output string            `json:"output"`
	Jira   *writes.MergeStep `json:"jira,omitempty"`
}

// ticketNotMerged is its answer when Jira could not take a ticket's issue to its lane's status, so
// that the ticket stayed where it was: error says so in one sentence, and jira is the step that
// failed.
type ticketNotMerged struct {
	Key   string           `json:"key"`
	Error string           `json:"error"`
	Jira  writes.MergeStep `json:"jira"`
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
func (o *TicketOps) handleStatus(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	status := v.Get("status")
	if !slices.Contains(TicketStatuses, status) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad status %q, want one of %s", status, strings.Join(TicketStatuses, ", ")))
		return
	}
	if status == keyspkg.StatusTodo { // it forgets the ticket's PRs: Back to To Do checks for open ones, and cleans up first
		lane := o.S.Cfg.EffectiveJiraWorkflow().LaneName(keyspkg.StatusTodo)
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("status todo takes a ticket back to "+lane+": POST /api/tickets/todo does that"))
		return
	}
	leaveJira, err := textx.BoolValue(v, "leaveJira")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	remember, err := boolValueOr(v, "remember", true)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.LedgerEntry(v.Get("key"))
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	leg, movesJira := o.legOf(status)
	movesJira = movesJira && keyspkg.JiraKeyRe.MatchString(t.Key)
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
func (o *TicketOps) setStatus(w http.ResponseWriter, r *http.Request, key, status string, leave bool) {
	if !o.WaitCLI(w, r) {
		return
	}
	defer o.UnlockCLI()
	leg, _ := o.legOf(status)
	if leave {
		leg.notes.Leave(key)
	}
	st := o.RunCLI(context.WithoutCancel(r.Context()), "set", key, "status", status)
	switch {
	case st.OK():
		o.SetNote(key, "")
		for _, l := range o.legs() {
			if !leave || l.status != status {
				l.notes.Forget(key)
			}
		}
	case leave:
		leg.notes.Forget(key)
	}
	httpx.WriteJSON(w, cliAnswer(st))
}

// merge moves a Jira ticket to a lane Jira follows (leg), merged say: its issue to the lane's goal in
// Jira, the merged status (WalkTo), then `set KEY status merged`. It waits for the CLI lock, holds it
// throughout and reads the ledger entry again under it, as Back to To Do does, so that Jira changes
// only once the ticket can follow: a move of the ticket asked meanwhile lands after this one, as it
// would have without Jira, and of two moves of it to the merged lane the second finds the issue at
// the merged status rather than walking it alongside the first. When Jira cannot take the issue
// there, the ticket stays where it was, so that moving it again tries again, and it answers 502 {key,
// error, jira}; else {ok, output, jira}, jira the step either way. What was read of the issue is
// forgotten, and the To Do lane fetched again soon; once the ticket moved, its note says Jira reached
// the goal.
func (o *TicketOps) merge(w http.ResponseWriter, r *http.Request, key string, leg jiraLeg) {
	if !o.WaitCLI(w, r) {
		return
	}
	defer o.UnlockCLI()
	t, code, err := o.LedgerEntry(key) // again: a cleanup or an archive may have run meanwhile
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a move halfway
	step := o.Jira.WalkTo(ctx, t.Key, leg.goal)
	o.Jira.Changed(t.Key)
	if !step.OK() {
		why := "could not move " + t.Key + " to " + leg.goal.Name + ": " + strings.TrimRight(step.Output, ". ") + "; the ticket was not moved"
		httpx.WriteJSONCode(w, http.StatusBadGateway, ticketNotMerged{Key: t.Key, Error: why, Jira: step})
		return
	}
	st := o.RunCLI(ctx, "set", t.Key, "status", leg.status)
	if st.OK() {
		o.SetNote(t.Key, "")
		for _, l := range o.legs() {
			l.notes.Forget(t.Key)
		}
		leg.notes.Reached(t.Key)
	}
	httpx.WriteJSON(w, ticketMoved{OK: st.OK(), Output: st.Output, Jira: &step})
}

func (o *TicketOps) handleArchive(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.LedgerEntry(v.Get("key"))
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	o.runOne(w, r, t.Key, "archive", t.Key)
}

// ---- submit ----

// How POST /api/tickets/submit reached the ticket's Claude session.
const ()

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
func (o *TicketOps) handleSubmit(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	fresh, err := textx.BoolValue(v, "fresh")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.LedgerEntry(v.Get("key"))
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	prompt, err := o.S.Cfg.SubmitPrompt(t.Key)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if held, free := o.ClaimSubmit(t.Key, "a submit of "+t.Key+" is running"); !free {
		httpx.WriteJSONCode(w, http.StatusConflict, tickettool.SubmitConflict{Reason: "submitting", Detail: held})
		return
	}
	defer o.ReleaseSubmit(t.Key)
	if err := o.Term.Ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := terminal.TermSize(v.Get("cols"), v.Get("rows"))
	ctx := context.WithoutCancel(r.Context()) // a prompt sent goes with its status change
	name, mode, _, conflict, err := o.DeliverPrompt(ctx, t, prompt, fresh, tickettool.PassNone, cols, rows)
	switch {
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	case conflict != nil:
		httpx.WriteJSONCode(w, http.StatusConflict, conflict)
		return
	}
	_ = o.LockCLI(ctx) // waits out a running refresh: ctx does not end
	defer o.UnlockCLI()
	st := o.RunCLI(ctx, "set", t.Key, "status", "pr-open")
	res := submitResult{OK: st.OK(), Name: name, Mode: mode}
	if !st.OK() {
		res.Output = st.Output
	}
	httpx.WriteJSON(w, res)
}

// ticketMessageMax bounds the text POST /api/tickets/message sends a ticket's Claude session.
const ticketMessageMax = 16 << 10

// handleMessage is POST /api/tickets/message {key, text, fresh?, cols?, rows?}, an Agent tab's card
// sending a message to the ticket's Claude session, as Send Now sends a round: typed into its live
// claude with Enter, at work too, which Claude Code runs once its turn ends; when its claude exited, or
// Workbench runs none for the ticket, its conversation is resumed on the message. It answers {ok, name,
// mode, working}, or 409 {error, detail, name} as POST /api/tickets/submit does. With no conversation
// to resume it is no-session, unless fresh asks for a new one (the composer's Start a session and
// send), which then starts on the message.
func (o *TicketOps) handleMessage(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	fresh, err := textx.BoolValue(v, "fresh")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	text := strings.TrimSpace(terminal.SanitizePaste(v.Get("text")))
	switch {
	case text == "":
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("nothing to send"))
		return
	case len(text) > ticketMessageMax:
		httpx.HTTPErr(w, http.StatusRequestEntityTooLarge, fmt.Errorf("the message is larger than %d bytes", ticketMessageMax))
		return
	}
	t, code, err := o.LedgerEntry(v.Get("key"))
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	if held, free := o.ClaimSubmit(t.Key, "a message to "+t.Key+"'s session is being sent"); !free {
		httpx.WriteJSONCode(w, http.StatusConflict, tickettool.SubmitConflict{Reason: "submitting", Detail: held})
		return
	}
	defer o.ReleaseSubmit(t.Key)
	if err := o.Term.Ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := terminal.TermSize(v.Get("cols"), v.Get("rows"))
	name, mode, working, conflict, err := o.DeliverPrompt(context.WithoutCancel(r.Context()), t, text, fresh, tickettool.PassBusy, cols, rows)
	switch {
	case errors.Is(err, tickettool.ErrNotEntered):
		httpx.WriteJSONCode(w, http.StatusConflict, tickettool.SubmitConflict{Reason: "not-entered", Detail: "typed, but its Enter failed: press Enter in its terminal", Name: name})
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
	case conflict != nil:
		httpx.WriteJSONCode(w, http.StatusConflict, conflict)
	default:
		httpx.WriteJSON(w, map[string]any{"ok": true, "name": name, "mode": mode, "working": working})
	}
}

// handleResume is POST /api/tickets/resume {key, cols?, rows?}: the header's Resume for a ticket whose
// agent stopped. It resumes the conversation the ticket had (tickettool.ResumeTicket), in its dead
// pane or, its terminal gone, in a new ticket session, and answers {ok, name, mode}: mode resumed, or
// live when its claude runs already. 409 {error, detail} says why not: no-session when no
// conversation was kept, which the page answers with a fresh start.
func (o *TicketOps) handleResume(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.LedgerEntry(v.Get("key"))
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	if held, free := o.ClaimSubmit(t.Key, t.Key+"'s agent is being resumed"); !free {
		httpx.WriteJSONCode(w, http.StatusConflict, tickettool.SubmitConflict{Reason: "submitting", Detail: held})
		return
	}
	defer o.ReleaseSubmit(t.Key)
	if err := o.Term.Ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := terminal.TermSize(v.Get("cols"), v.Get("rows"))
	name, mode, conflict, err := o.ResumeTicket(context.WithoutCancel(r.Context()), t, cols, rows)
	switch {
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
	case conflict != nil:
		httpx.WriteJSONCode(w, http.StatusConflict, conflict)
	default:
		httpx.WriteJSON(w, map[string]any{"ok": true, "name": name, "mode": mode})
	}
}

// runOne runs one CLI command changing a ticket for a request, answering {ok, output}. Once it did,
// no note says why a refresh could not close the ticket out.
func (o *TicketOps) runOne(w http.ResponseWriter, r *http.Request, key string, args ...string) {
	st, ok := o.RunLocked(w, r, args...)
	if !ok {
		return
	}
	if st.OK() {
		o.SetNote(key, "")
	}
	httpx.WriteJSON(w, cliAnswer(st))
}

// cliAnswer is how a route answers the CLI command it ran: {ok, output}.
func cliAnswer(st writes.CLIStep) map[string]any {
	return map[string]any{"ok": st.OK(), "output": st.Output}
}

// devEnvNotices are the notices about the dev env's lock queued, and those settled lately.
func (o *TicketOps) devEnvNotices() []ledgerpkg.DevEnvNotice { return o.devEnv.list() }

// boolValueOr reads a flag as BoolValue does, absent meaning or.
func boolValueOr(v url.Values, name string, or bool) (bool, error) {
	if v.Get(name) == "" {
		return or, nil
	}
	return textx.BoolValue(v, name)
}

func (o *TicketOps) epics(ledger []ledgerpkg.LedgerTicket, board []*boardpkg.DashTicket, todo *jirapkg.JiraTodo) []*jirapkg.DashEpic {
	return o.Jira.EpicsFor(ledger, board, todo)
}

// setJira puts on the ledger's tickets the Jira status a move of theirs read since the ledger did
// (WithReads), for the dashboard.
func (o *TicketOps) setJira(ledger []ledgerpkg.LedgerTicket) { o.Jira.WithReads(ledger) }

// SpaceTerminals names the terminals of the space at root, sorted: the tmux sessions with a pane
// opened for it or working in it. A session that also works outside it is refused, saying where, as
// killing it would stop that work too.
func (o *TicketOps) SpaceTerminals(root string) ([]string, string) {
	panes, err := o.Panes()
	if err != nil {
		return nil, "cannot list its terminals: " + err.Error()
	}
	in := func(p boardpkg.TmuxPane) bool {
		return p.Workspace == root || (!p.Dead && terminal.Within(root, p.CWD))
	}
	var names []string
	for _, p := range panes {
		if in(p) && !slices.Contains(names, p.Session) {
			names = append(names, p.Session)
		}
	}
	for _, p := range panes {
		if slices.Contains(names, p.Session) && !p.Dead && !in(p) && p.CWD != "" {
			return nil, p.Session + " also works in " + o.Tilde(p.CWD)
		}
	}
	slices.Sort(names)
	return names, ""
}

// todo is the To Do lane without the tickets in the ledger or on the board. Asking for it starts
// the background fetches.
func (o *TicketOps) todo(ledger []ledgerpkg.LedgerTicket, board []*boardpkg.DashTicket) *jirapkg.JiraTodo {
	onBoard := map[string]bool{}
	for _, t := range ledger {
		onBoard[t.Key] = true
	}
	for _, t := range board {
		onBoard[t.Key] = true
	}
	o.Jira.Start()
	return o.Jira.TodoWithout(onBoard)
}
