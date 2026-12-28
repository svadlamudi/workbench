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
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	boardpkg "github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/transcript"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// GET /api/dashboard lists the Claude sessions (live ones from Claude's session registry, exited ones
// from the ticket ledger), the other terminals of the tmux server, the ledger's tickets with their
// PRs, deploys and hook state, what runs on the dev env with its lock, how the holder's session stands
// and the tickets queued for it, and the sessions the board parked or dismissed (sessionboard.go). A
// request reads files and makes one tmux call; it never goes through s.project(), so polling it
// starts no indexing.

const (
	dashDays    = 30 // done tickets completed within this many days are listed
	dashMaxDays = 3650
	reviewStale = 72 * time.Hour  // in review with no activity for this long
	quietOutput = 5 * time.Second // a codex pane that printed nothing for this long counts as idle
	// launchWait is how long a claude may take to register. One that has not by then is stopped at a
	// prompt of its own, such as the folder trust dialog, which only the terminal shows.
	launchWait = 20 * time.Second
)

// The statuses of a ticket the ledger does not have yet, whose session Workbench launched.
const (
	TicketStarting      = "starting"       // a session of it is running
	TicketSessionExited = "session exited" // none is
)

// Session states, the most urgent first.
const ()

// detailCheckTerminal is the detail of a claude waiting at a prompt only its terminal shows.
const detailCheckTerminal = "check the terminal"

var ()

var (
	dashRank       = map[string]int{keys.DashWaiting: 0, keys.DashWorking: 1, keys.DashStarting: 2, keys.DashIdle: 3, keys.DashExited: 4}
	DashWorktreeRe = regexp.MustCompile(`/\.claude/worktrees/([A-Z][A-Z0-9]+-[0-9]+)(?:/|$)`)
	dashShells     = map[string]bool{"zsh": true, "bash": true, "sh": true, "fish": true, "dash": true, "ksh": true, "tcsh": true, "csh": true, "login": true}
)

type DashPayload struct {
	GeneratedAt  string                          `json:"generatedAt"`
	DevEnv       *ledgerpkg.DevEnvState          `json:"devEnv"`
	Sessions     []*boardpkg.DashSession         `json:"sessions"`
	Tickets      []*boardpkg.DashTicket          `json:"tickets"`
	DoneOlder    int                             `json:"doneOlder"` // tickets in status done left out of Tickets, completed before the days window
	Untracked    *untrackedWork                  `json:"untracked"` // the To Do issues Jira has in progress that Track on board takes (untrackedIn); null while todo is
	Spaces       []dashSpace                     `json:"spaces"`
	Refresh      *TicketRefresh                  `json:"refresh"`      // the last refresh, by hand or in the background; null before the first
	RefreshEvery int                             `json:"refreshEvery"` // seconds between background refreshes, 0 for none
	AutoCloseOut bool                            `json:"autoCloseOut"` // the background refresh closes out merged tickets Done in Jira (auto_close_out)
	JiraTeam     bool                            `json:"jiraTeam"`     // jira_team is set: Move to In Progress and Assign to me give that team to the issues that have none
	Todo         *jira.JiraTodo                  `json:"todo"`         // the To Do lane; null before the first fetch
	Epics        []*jira.DashEpic                `json:"epics"`        // the epics of the tickets and To Do issues; null before Jira's hierarchy was read
	SessionBoard map[string]terminal.SessionMark `json:"sessionBoard"` // the sessions of no ticket parked or dismissed, by id; null where the server keeps none
	CleaningUp   []string                        `json:"cleaningUp"`   // the tickets a run of the Board's Clean up has yet to finish, sorted; empty without a ticket tool
	Held         []string                        `json:"held"`         // the tickets paused by you (a <KEY>.hold file), sorted
	Restart      *RestartView                    `json:"restart"`      // the sessions a restart of the Mac stopped (restartview.go); null for none
	Timing       *dashTiming                     `json:"-"`            // how long each part of the build took: the Server-Timing header
}

// dashTiming times a build's parts, for GET /api/dashboard's Server-Timing header, which the
// switch-timing recorder keeps with the read: where a slow build spends its time (perf r35).
type dashTiming struct {
	at    time.Time
	parts []string
}

func newDashTiming(at time.Time) *dashTiming { return &dashTiming{at: at} }

// mark ends the part named name, timed from the end of the one before.
func (t *dashTiming) mark(name string, now time.Time) {
	t.parts = append(t.parts, fmt.Sprintf("%s;dur=%.1f", name, float64(now.Sub(t.at).Microseconds())/1000))
	t.at = now
}

func (t *dashTiming) String() string { return strings.Join(t.parts, ", ") }

// Ticket says the ledger holds a ticket of the folder's name, listed on the Board or not (a done
// ticket past the days window is not): its way out is the ticket's own Clean Up.
type dashSpace struct {
	Key       string `json:"key"`
	Path      string `json:"path"`
	ProjectID string `json:"projectId,omitempty"`
	Ticket    bool   `json:"ticket,omitempty"`
}

// TicketRefresh is a run of the ticket routes' refresh (tickets.go): what started it, the PRs it
// found on GitHub and recorded in the ledger, the statuses `ticket board --refresh` and its
// close-outs changed, what it did in Jira for the merged tickets (ticketmerge.go), the merged tickets
// Done in Jira it closed out and those it could not, and the CLI's warnings.
type TicketRefresh struct {
	Running    bool             `json:"running"`
	Trigger    string           `json:"trigger"` // manual or auto
	StartedAt  string           `json:"startedAt"`
	FinishedAt string           `json:"finishedAt"` // "" while running
	OK         bool             `json:"ok"`
	Error      string           `json:"error"`
	Discovered []discoveredPR   `json:"discovered"`
	Changed    []StatusChange   `json:"changed"`
	Jira       []mergedIssue    `json:"jira"`
	Closed     []string         `json:"closed"` // cleaned up and marked done
	Blocked    []AutoCleanBlock `json:"blocked"`
	Warnings   []string         `json:"warnings"`
}

// mergedIssue is what a refresh did in Jira for a merged ticket, or one in review (ticketmerge.go):
// the Jira status it took the issue toward, the statuses its issue was in as Jira said them, before
// the first transition and after each one made, and what the refresh did, or why the issue is not
// there.
type mergedIssue struct {
	Key      string   `json:"key"`
	Goal     string   `json:"goal,omitempty"` // the merged status, or the review status
	Statuses []string `json:"statuses"`
	Output   string   `json:"output,omitempty"`
	Error    string   `json:"error,omitempty"`
}

// AutoCleanBlock is a ticket a refresh could not close out, and why.
type AutoCleanBlock struct {
	Key    string `json:"key"`
	Reason string `json:"reason"`
}

type discoveredPR struct {
	Key   string `json:"key"`
	Repo  string `json:"repo"`
	URL   string `json:"url"`
	State string `json:"state"` // OPEN, MERGED or CLOSED
}

type StatusChange struct {
	Key  string `json:"key"`
	From string `json:"from"`
	To   string `json:"to"`
}

// The categories of Jira's statuses that the routes go by, as statusCategory.key names them.
const ()

// untrackedWork is the Jira work the board does not track, which its chip lists: the To Do lane's
// issues that Jira has in progress, from the fetch that read the lane, so that the two agree.
type untrackedWork struct {
	Checked string           `json:"checked"` // when that fetch read them
	Issues  []jira.TodoIssue `json:"issues"`
}

// untrackedIn is the untracked work of a To Do lane: its issues in Jira's In Progress category, the
// lane leaving out those in the ledger or on the board already, and keeping its last good issues
// when a fetch fails. Neither an epic, by its type or as one of epics, which the Board shows as a
// section rather than a card in To Do, nor an issue in the workflow's merged status, merged and
// waiting for a release, is work Track on board takes. nil while the lane is.
func untrackedIn(todo *jira.JiraTodo, epics []*jira.DashEpic, w config.Workflow) *untrackedWork {
	if todo == nil {
		return nil
	}
	isEpic := func(i jira.TodoIssue) bool {
		return (&jira.TwgType{Name: i.Type}).Epic() || slices.ContainsFunc(epics, func(e *jira.DashEpic) bool { return e != nil && e.Key == i.Key })
	}
	u := &untrackedWork{Checked: todo.Checked, Issues: []jira.TodoIssue{}}
	for _, i := range todo.Issues {
		if i.Category == jira.CategoryInProgress && !isEpic(i) && !w.IsMerged(i.Status) {
			u.Issues = append(u.Issues, i)
		}
	}
	return u
}

// ticketExtras is what the ticket routes add to the payload. ticketExtrasOf finds a server's; there
// are none where terminals are off, or on systems without them.
type ticketExtras interface {
	refreshState() *TicketRefresh
	setLocal(ctx context.Context, tickets []*boardpkg.DashTicket)
	autoCleanKeys() map[string]bool // merged tickets to list whatever their age
	setAutoClean(tickets []*boardpkg.DashTicket)
	setJiraMerges(tickets []*boardpkg.DashTicket) // the merge notes of the merged Jira tickets
	// the Jira state of the ledger's tickets whose issue a move read in Jira since the ledger did
	setJira(ledger []ledgerpkg.LedgerTicket)
	todo(ledger []ledgerpkg.LedgerTicket, board []*boardpkg.DashTicket) *jira.JiraTodo // without the tickets of either
	// the epics of the board and To Do, setting the parents of their tickets and issues, and the
	// tickets' types, too
	epics(ledger []ledgerpkg.LedgerTicket, board []*boardpkg.DashTicket, todo *jira.JiraTodo) []*jira.DashEpic
	devEnvNotices() []ledgerpkg.DevEnvNotice // the notices about the dev env's lock queued, and those settled lately
	cleaningUp() []string                    // the tickets a run of the Board's Clean up has yet to finish, sorted
}

var ticketExtrasOf = func(*serverpkg.Server) ticketExtras { return nil }

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerDashboard) }

// registerDashboard adds GET /api/dashboard where the terminals are, as it shows what they run, the
// transcripts and the workspaces. The caches live with the route, so each server (and each test
// server) has its own.
func registerDashboard(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	mux.HandleFunc("GET /api/dashboard", NewDashboard(s).handle)
}

// dashboard builds the payload, keeping parsed files between polls. mu serializes the builds, which
// share the caches; a payload shares nothing a later build changes.
type dashboard struct {
	srv       *serverpkg.Server
	panes     func(ctx context.Context, socket string) ([]boardpkg.TmuxPane, error)
	screen    func(ctx context.Context, socket, paneID string) (string, error)       // a pane's screen (ScreenCapture)
	started   func(ctx context.Context, pids []int, now time.Time) map[int]time.Time // when processes started
	retag     func(session, id string) error                                         // ClaudeTaggerOf's unless set
	hostTable func(ctx context.Context) (string, error)                              // the ps table SessionHost is read from

	Mu          sync.Mutex `json:"-"`
	registry    terminal.ClaudeRegistry
	transcripts transcript.Transcripts
	ledger      ledgerpkg.Ledger
	hosts       terminal.HostCache
	restart     restartView                 // the payload's restart and what it keeps between builds
	resumeDirs  map[string]fileMemo[string] // the directories stopped tickets' conversations run from, by transcript
	tmuxErr     string                      // the last tmux error logged
	retagErr    string                      // the last retag error logged
}

func NewDashboard(s *serverpkg.Server) *dashboard {
	d := &dashboard{srv: s, panes: terminal.ListTmuxPanes, screen: captureTmuxPane, hostTable: terminal.PsHostTable, restart: newRestartView(s)}
	d.started = d.registry.StartTimes
	return d
}

func (d *dashboard) handle(w http.ResponseWriter, r *http.Request) {
	days := dashDays
	if v := r.FormValue("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || n > dashMaxDays {
			httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad days"))
			return
		}
		days = n
	}
	ctx, cancel := context.WithTimeout(r.Context(), terminal.DashTimeout)
	defer cancel()
	asked := time.Now()
	d.Mu.Lock()
	timing := newDashTiming(asked)
	timing.mark("lock", time.Now())
	payload := d.Build(ctx, time.Now(), days)
	d.Mu.Unlock()
	if payload.Timing != nil {
		timing.parts = append(timing.parts, payload.Timing.parts...)
	}
	w.Header().Set("Server-Timing", timing.String())
	httpx.WriteJSONTaggedAs(w, r, payload, payload.said())
}

// UnmarshalJSON reads an answer whose tickets name their listed sessions by id (TicketSessions), with
// each put back as the top-level session of that id.
func (p *DashPayload) UnmarshalJSON(data []byte) error {
	type plain DashPayload
	if err := json.Unmarshal(data, (*plain)(p)); err != nil {
		return err
	}
	listed := map[string]*boardpkg.DashSession{}
	boardpkg.MarkListed(p.Sessions)
	for _, s := range p.Sessions {
		if s.Listed {
			listed[s.ID] = s
		}
	}
	for _, t := range p.Tickets {
		t.Sessions.Resolve(listed)
	}
	return nil
}

// said is the payload less what changes on every build without changing what the board shows: when
// it was built, and when each waiter for the dev env's lock last polled (its alive and place stay).
// GET /api/dashboard's ETag names it, so that a poll with nothing new is a 304 the client skips.
func (p *DashPayload) said() *DashPayload {
	same := *p
	same.GeneratedAt = ""
	same.Timing = nil
	if p.DevEnv != nil {
		env := *p.DevEnv
		env.Queue = slices.Clone(env.Queue)
		for i := range env.Queue {
			env.Queue[i].Seen = ""
		}
		same.DevEnv = &env
	}
	return &same
}

// DashBuild is one build's view of the sources.
type DashBuild struct {
	*dashboard
	ctx        context.Context
	now        time.Time
	socket     string
	SpacesDir  string `json:"-"`
	ticketsDir string
	projects   map[string]string              // project path -> id
	registered map[string]string              // session id -> ticket key, from the ledger's sessions/ dir
	ledgerKeys map[string]string              // the same from both the ticket files and sessions/
	Known      map[string]bool                `json:"-"` // ticket keys of the ledger and the spaces dir
	asks       map[string]string              // the ask spaces of the spaces dir, folder name -> kind; no tickets
	hooks      map[string]ledgerpkg.HookState // by ticket key
	tag        func(session, id string) error
	launches   map[int]time.Time // when the process of a pane whose claude has not registered started, by pid
	noted      map[string]bool   // merged tickets listed whatever their age: those a refresh could not close out
	workflow   config.Workflow   // the Jira workflow, by which tickets are in step with their issues
	env        string            // the dev env's name; "" without one
}

func (d *dashboard) Build(ctx context.Context, now time.Time, days int) *DashPayload {
	cfg := d.srv.Cfg
	b := &DashBuild{dashboard: d, ctx: ctx, now: now, socket: cfg.EffectiveTmuxSocket(),
		SpacesDir: filepath.Clean(cfg.EffectiveSpacesDir()), ticketsDir: cfg.EffectiveTicketsDir(), projects: d.projectPaths(),
		ledgerKeys: map[string]string{}, Known: map[string]bool{}, asks: map[string]string{}, hooks: map[string]ledgerpkg.HookState{}, tag: d.retag, workflow: cfg.EffectiveJiraWorkflow()}
	if env := cfg.EffectiveDevEnv(); env != nil {
		b.env = env.Name
	}
	if b.tag == nil {
		b.tag = terminal.ClaudeTaggerOf(d.srv)
	}
	timing := newDashTiming(time.Now())
	tickets := d.ledger.Read(b.ticketsDir)
	for _, t := range tickets {
		b.Known[t.Key] = true
		for id := range t.Sessions {
			b.ledgerKeys[id] = t.Key
		}
	}
	b.registered = d.ledger.Registered(b.ticketsDir)
	maps.Copy(b.ledgerKeys, b.registered) // the latest `ticket start --session` wins
	timing.mark("ledger", time.Now())
	out := &DashPayload{GeneratedAt: timex.RFC3339(now), Spaces: b.spaces(), Timing: timing}
	timing.mark("spaces", time.Now())
	d.transcripts.Now = func() time.Time { return now } // a team's staleness by the build's clock
	d.transcripts.Begin(cfg.EffectiveClaudeProjectsDir())
	procs := d.registry.Live(ctx, cfg.EffectiveClaudeSessionsDir(), now)
	timing.mark("procs", time.Now())
	panes := b.listPanes()
	timing.mark("panes", time.Now())
	out.Sessions = b.sessions(procs, panes)
	boardpkg.MarkListed(out.Sessions)
	timing.mark("sessions", time.Now())
	if marks := terminal.SessionMarksOf(d.srv); marks != nil {
		out.SessionBoard = marks.Sync(out.Sessions, b.tmuxErr == "", now)
	}
	if b.env != "" {
		out.DevEnv = d.ledger.DevEnv(b.ticketsDir, b.env, now, ledgerpkg.LiveTicketsOf(procs, b.registered, tickets, b.SpacesDir, cfg.EffectiveClonesDir()))
	}
	ext := ticketExtrasOf(d.srv)
	if ext != nil {
		b.noted = ext.autoCleanKeys()
		ext.setJira(tickets)
	}
	timing.mark("devenv", time.Now())
	out.Tickets, out.DoneOlder = b.tickets(tickets, out.Sessions, out.DevEnv, days)
	markTicketSpaces(out.Spaces, tickets)
	b.markResumes(tickets, out.Tickets, panes)
	out.Restart = d.restart.of(b, out.Tickets)
	timing.mark("tickets", time.Now())
	if out.DevEnv != nil && out.DevEnv.Lock != nil {
		out.DevEnv.Lock.Session = devEnvHolderOf(holderSessions(out.Sessions, out.Tickets, out.DevEnv.Lock.Ticket), out.DevEnv.Lock.Ticket)
	}
	if rv := serverpkg.ReviewsOf(d.srv); rv != nil {
		for _, t := range out.Tickets {
			if t.Space.Path != "" {
				t.Review = rv.Summary(t.Space.Path)
			}
		}
	}
	if wn := walkthrough.WalkNotesOf(d.srv); wn != nil {
		for _, t := range out.Tickets {
			if t.Status == keys.StatusAwaitingReview && t.Space.ProjectID != "" {
				t.Walkthrough = wn.Note(t.Space.ProjectID)
			}
		}
	}
	out.CleaningUp = []string{}
	out.Held = HeldKeys(b.ticketsDir)
	if ext != nil {
		out.Refresh = ext.refreshState()
		out.CleaningUp = ext.cleaningUp()
		out.RefreshEvery = int(cfg.EffectiveRefreshEvery() / time.Second)
		out.AutoCloseOut = cfg.EffectiveAutoCloseOut()
		out.JiraTeam = cfg.EffectiveJiraTeam() != ""
		ext.setLocal(ctx, out.Tickets)
		ext.setAutoClean(out.Tickets)
		ext.setJiraMerges(out.Tickets)
		out.Todo = ext.todo(tickets, out.Tickets)
		out.Epics = ext.epics(tickets, out.Tickets, out.Todo)
		out.Untracked = untrackedIn(out.Todo, out.Epics, b.workflow)
		if notices := ext.devEnvNotices(); len(notices) > 0 && b.env != "" {
			if out.DevEnv == nil {
				out.DevEnv = &ledgerpkg.DevEnvState{Queue: []ledgerpkg.DevEnvWaiter{}}
			}
			out.DevEnv.Notices = notices
		}
	}
	d.transcripts.End()
	d.ledger.Sweep()
	timing.mark("extras", time.Now())
	return out
}

// projectPaths maps the paths of the projects to their ids. It reads s.projects directly; s.project()
// would start indexing.
func (d *dashboard) projectPaths() map[string]string {
	d.srv.Mu.Lock()
	defer d.srv.Mu.Unlock()
	paths := make(map[string]string, len(d.srv.Projects))
	for id, p := range d.srv.Projects {
		paths[p.Cfg.Path] = id
	}
	return paths
}

// spaces lists the workspaces of the spaces dir: the tickets', <spaces dir>/<KEY>, and the ask spaces
// (spacespkg.AskspaceRoot), which it keeps apart as no ticket's.
func (b *DashBuild) spaces() []dashSpace {
	out := []dashSpace{}
	ents, _ := os.ReadDir(b.SpacesDir)
	for _, e := range ents {
		path := filepath.Join(b.SpacesDir, e.Name())
		if fi, err := os.Stat(path); err != nil || !fi.IsDir() || strings.HasPrefix(e.Name(), ".") || strings.HasPrefix(e.Name(), "_") || strings.EqualFold(e.Name(), "archive") {
			continue
		}
		if m, ok := spacespkg.AskspaceRoot(b.SpacesDir, path); ok {
			b.asks[e.Name()] = m.Kind
		} else {
			b.Known[e.Name()] = true
		}
		out = append(out, dashSpace{Key: e.Name(), Path: path, ProjectID: b.projects[path]})
	}
	return out
}

// listPanes lists the tmux panes, logging a failure when it starts rather than on every poll.
func (b *DashBuild) listPanes() []boardpkg.TmuxPane {
	panes, err := b.panes(b.ctx, b.socket)
	msg := ""
	if err != nil {
		if msg = err.Error(); msg != b.tmuxErr {
			slog.Warn("cannot list tmux panes", "socket", b.socket, "error", err)
		}
	}
	b.tmuxErr = msg
	return panes
}

// ---- sessions ----

// sessions joins each live Claude process to its tmux pane and transcript, or else finds where it
// runs, then adds the tmux sessions no live process accounts for: Claude panes that exited or are
// starting, codex and shells. Remote Control's server and its sessions are left out.
func (b *DashBuild) sessions(procs []ledgerpkg.ClaudeProc, panes []boardpkg.TmuxPane) []*boardpkg.DashSession {
	procs, panes = terminal.WithoutRemoteControl(procs, panes, b.registry.Parent)
	paneOf := terminal.JoinPanes(procs, panes, b.registry.Parent)
	var outside []*ledgerpkg.ClaudeProc
	for i := range procs {
		if paneOf[i] == nil {
			outside = append(outside, &procs[i])
		}
	}
	hosts := b.hosts.Of(b.ctx, outside, b.now, b.hostTable)
	covered, ids := map[string]bool{}, map[string]bool{}
	out := []*boardpkg.DashSession{}
	for i := range procs {
		if paneOf[i] != nil {
			covered[paneOf[i].Session] = true
			b.retag(&procs[i], paneOf[i])
		}
		s := b.liveSession(&procs[i], paneOf[i])
		s.Host = hosts[procs[i].PID]
		ids[s.ID] = true
		out = append(out, s)
	}
	rest := slices.DeleteFunc(tickettool.PanesBySession(panes), func(p *boardpkg.TmuxPane) bool { return covered[p.Session] })
	b.launches = b.launchTimes(rest)
	for _, pane := range rest {
		s := b.paneSession(pane)
		if ids[s.ID] { // its transcript is open in a live process elsewhere, so no resume either
			s.ID, s.Resume = "tmux:"+pane.Session, ""
		}
		ids[s.ID] = true
		out = append(out, s)
	}
	sortSessions(out)
	return out
}

// retag points a Workbench Claude pane's @cb_claude_session at the conversation its claude is on
// now, which /clear and an in-app /resume change, so Resume continues that one. Only the pane's own
// process counts, as a claude started inside it (by a tool, say) is another conversation, and only
// the active pane, the one the session's tags describe. tmux runs only when the two differ.
func (b *DashBuild) retag(p *ledgerpkg.ClaudeProc, pane *boardpkg.TmuxPane) {
	if b.tag == nil || p.SessionID == "" || p.SessionID == pane.ClaudeSession || p.PID != pane.PanePID ||
		!pane.Active || terminal.PaneAgent(pane) != "claude" {
		return
	}
	if err := b.tag(pane.Session, p.SessionID); err != nil {
		if msg := err.Error(); msg != b.retagErr {
			slog.Warn("cannot retag a claude session", "session", pane.Session, "error", err)
			b.retagErr = msg
		}
		return
	}
	pane.ClaudeSession = p.SessionID
}

// launchTimes finds when the process of each live Claude pane started, for the panes whose claude
// has not registered. ps reports it; the session's creation is the fallback, which a respawned pane
// predates.
func (b *DashBuild) launchTimes(panes []*boardpkg.TmuxPane) map[int]time.Time {
	var pids []int
	for _, p := range panes {
		if !p.Dead && p.PanePID > 1 && terminal.PaneAgent(p) == "claude" {
			pids = append(pids, p.PanePID)
		}
	}
	return b.started(b.ctx, pids, b.now)
}

// liveSession is a live Claude process, in its pane of the terminals or elsewhere. Its state is the
// registry's, or its screen's where the registry's entry is stale (shown), since its transcript's
// last turn then. Its transcript is read as its own process runs it (transcript.Since): helpers a
// process before it left (a crash, a restart) hold nothing.
func (b *DashBuild) liveSession(p *ledgerpkg.ClaudeProc, pane *boardpkg.TmuxPane) *boardpkg.DashSession {
	ti := transcript.Since(b.transcripts.Info(b.transcripts.Path(p.SessionID)), terminal.ProcStarted(p))
	shown := b.shown(p, pane, ti)
	s := &boardpkg.DashSession{ID: p.SessionID, RuntimeID: runtimeOf(ti, p.SessionID), Agent: "claude", PID: p.PID,
		Name: p.Name, CWD: p.CWD, Kind: p.Kind, Status: p.Status, Version: p.Version, Transcript: ti, Tmux: pane}
	if shown.Status == terminal.ClaudeWaiting {
		s.WaitingFor = shown.WaitingFor
	}
	b.assign(s)
	s.State, s.Detail = claudeState(shown, ti, b.hook(s.Ticket).Checking)
	s.Helpers = helpersOf(s.Detail, ti)
	since := timex.MsTime(cmp.Or(p.StatusUpdatedAt, p.UpdatedAt))
	if shown.Status != p.Status && ti != nil && ti.TurnAt != "" {
		since = timex.ParseRFC3339(ti.TurnAt)
	}
	s.SetTimes(since, ti)
	if pane != nil {
		s.Attach = attachHint(b.socket, pane.Session)
	}
	return s
}

// shown is a live claude's registry entry with the status the screen of its own pane shows, where the
// entry is stale by its transcript ti (StaleStatus, claudeScreens.ShownStatus); a screen read is used
// again for ScreenKept. Waiting by its screen alone, it waits for what only the terminal shows.
func (b *DashBuild) shown(p *ledgerpkg.ClaudeProc, pane *boardpkg.TmuxPane, ti *boardpkg.TranscriptInfo) *ledgerpkg.ClaudeProc {
	if pane == nil || !terminal.OwnPane(p, pane, b.registry.Parent) || !terminal.StaleStatus(p, b.now, func() *boardpkg.TranscriptInfo { return ti }) {
		return p
	}
	screens := terminal.ScreensOf(b.srv)
	shown := screens.Read(pane, b.now, terminal.ScreenReader{Capture: b.captureScreen, MaxAge: terminal.ScreenKept})
	status := screens.ShownStatus(p, pane, shown, b.now)
	if status == p.Status {
		return p
	}
	q := *p
	q.Status, q.WaitingFor = status, ""
	if status == terminal.ClaudeWaiting {
		q.WaitingFor = detailCheckTerminal
	}
	return &q
}

func (b *DashBuild) captureScreen(pane *boardpkg.TmuxPane) (string, error) {
	return b.screen(b.ctx, pane.Socket, pane.PaneID)
}

// paneSession is a tmux session with no live Claude process in it. Resume is offered only for a
// conversation with a transcript: a claude quit before its first prompt left none to resume.
func (b *DashBuild) paneSession(pane *boardpkg.TmuxPane) *boardpkg.DashSession {
	s := &boardpkg.DashSession{ID: "tmux:" + pane.Session, Agent: terminal.PaneAgent(pane), Name: pane.Session,
		CWD: pane.CWD, Tmux: pane, Attach: attachHint(b.socket, pane.Session)}
	var ti *boardpkg.TranscriptInfo
	if s.Agent == "claude" && pane.ClaudeSession != "" {
		s.ID = pane.ClaudeSession
		ti = b.transcripts.Info(b.transcripts.Path(pane.ClaudeSession))
		s.Transcript, s.RuntimeID = ti, runtimeOf(ti, s.ID)
		if pane.Dead && ti != nil {
			s.Resume = "claude --resume " + pane.ClaudeSession
			s.CWD = cmp.Or(s.CWD, ti.CWD) // a dead pane has no current path: where claude --resume finds the conversation
		}
	}
	b.assign(s)
	launched, ok := b.launches[pane.PanePID]
	if !ok {
		launched = SecTime(pane.Created)
	}
	s.State, s.Detail = paneState(pane, ti, b.now, launched)
	s.Helpers = helpersOf(s.Detail, ti)
	since := SecTime(pane.Activity)
	switch {
	case pane.Dead:
		since = SecTime(pane.DeadTime)
	case s.State == keys.DashStarting || s.Detail == detailCheckTerminal:
		since = launched
	case ti != nil && ti.TurnAt != "":
		since = timex.ParseRFC3339(ti.TurnAt)
	}
	s.SetTimes(since, ti)
	return s
}

// claudeState folds a live process's registry entry (on the board, with the status its screen shows
// where the entry is stale: DashBuild.shown) and transcript into a state. The entry's status is
// authoritative, but for a turn that ended: its end is the agent's answer, so a session whose turn
// ended is idle even while its teammates (in process, which the registry does not count),
// background agents or workflows still run, as one with a background shell is (BGTURN); the
// detail names what runs (backgroundDetail), which the board shows as background work and never
// as the agent at work (bgagent-turn: Approve waited on a background subagent). The transcript and
// the ticket hook say why a busy session is busy.
func claudeState(p *ledgerpkg.ClaudeProc, ti *boardpkg.TranscriptInfo, checking bool) (state, detail string) {
	switch p.Status {
	case terminal.ClaudeWaiting:
		return keys.DashWaiting, cmp.Or(p.WaitingFor, "needs input")
	case terminal.ClaudeShell:
		return keys.DashIdle, "background shell"
	case terminal.ClaudeIdle:
		if ti != nil && ti.Turn == transcript.TurnInterrupted {
			return keys.DashIdle, "interrupted"
		}
		if left := leftRunning(ti); left != "" {
			return keys.DashIdle, backgroundDetail(left)
		}
		return keys.DashIdle, "your turn"
	case terminal.ClaudeBusy:
		if left := leftRunning(ti); left != "" {
			return keys.DashIdle, backgroundDetail(left)
		}
		return keys.DashWorking, busyDetail(ti, checking)
	}
	return keys.DashWorking, p.Status
}

// busyDetail says why a busy session is busy. Claude stays busy after its turn ends while background
// workflows or agents run, or the Stop hook, which only the transcript and the hook state tell apart.
func busyDetail(ti *boardpkg.TranscriptInfo, checking bool) string {
	if ti == nil {
		return ""
	}
	switch ti.Turn {
	case transcript.TurnEnded:
		if checking {
			return "ticket check running"
		}
		return "stop hook or background task"
	case transcript.TurnTool, transcript.TurnAsking:
		return "running " + cmp.Or(ti.PendingTool, "a tool")
	}
	return "responding"
}

// paneState is the state of a tmux session with no live Claude process: an exited or starting Claude
// (or one too old for the registry, read from its transcript), codex or a shell. A claude launched
// over launchWait ago that has not registered waits at a prompt of its own.
func paneState(pane *boardpkg.TmuxPane, ti *boardpkg.TranscriptInfo, now, launched time.Time) (state, detail string) {
	agent := terminal.PaneAgent(pane)
	switch {
	case pane.Dead:
		return keys.DashExited, deadDetail(pane)
	case agent == "claude" && !launched.IsZero() && now.Sub(launched) > launchWait:
		return keys.DashWaiting, detailCheckTerminal
	case agent == "claude" && (ti == nil || ti.Turn == ""):
		return keys.DashStarting, "launching"
	case agent == "claude":
		return transcriptOnlyState(ti)
	case agent == "codex" && now.Sub(SecTime(pane.Activity)) < quietOutput:
		return keys.DashWorking, "output"
	case agent == "codex":
		return keys.DashIdle, "no recent output"
	case dashShells[strings.TrimPrefix(pane.Command, "-")]:
		return keys.DashIdle, "shell"
	}
	return keys.DashWorking, "running " + pane.Command
}

// transcriptOnlyState reads a state off the transcript alone. A tool_use without a result can also
// be an open permission prompt; only the registry can tell.
func transcriptOnlyState(ti *boardpkg.TranscriptInfo) (state, detail string) {
	switch ti.Turn {
	case transcript.TurnAsking:
		return keys.DashWaiting, "input needed"
	case transcript.TurnEnded:
		if left := leftRunning(ti); left != "" {
			return keys.DashIdle, backgroundDetail(left)
		}
		return keys.DashIdle, "your turn"
	case transcript.TurnInterrupted:
		return keys.DashIdle, "interrupted"
	case transcript.TurnTool:
		return keys.DashWorking, "running " + ti.PendingTool
	}
	return keys.DashWorking, "responding"
}

func deadDetail(pane *boardpkg.TmuxPane) string {
	switch {
	case pane.DeadSignal != nil:
		return fmt.Sprintf("signal %d", *pane.DeadSignal)
	case pane.DeadStatus != nil:
		return fmt.Sprintf("exit %d", *pane.DeadStatus)
	}
	return "exited"
}

// leftRunning says what a turn that ended left running, "" for nothing: its teammates still at work
// first ("3 teammates", "3 teammates, 1 agent"), else its background work ("background: 2
// workflows").
func leftRunning(ti *boardpkg.TranscriptInfo) string {
	if ti == nil || ti.Turn != transcript.TurnEnded {
		return ""
	}
	bg := backgroundWork(ti.PendingWorkflows, ti.PendingAgents)
	if ti.PendingTeammates > 0 {
		return strings.Join(slices.DeleteFunc([]string{textx.CountNoun(ti.PendingTeammates, "teammate"), bg}, func(s string) bool { return s == "" }), ", ")
	}
	if bg != "" {
		return "background: " + bg
	}
	return ""
}

// backgroundDetail is the detail of a session whose turn ended with work left running (leftRunning):
// "background: 3 teammates", "background: 2 teammates, 1 agent", "background: 2 workflows". The web
// reads a detail starting "background" (this one, or "background shell") as background work.
func backgroundDetail(left string) string {
	return bgDetailPrefix + strings.TrimPrefix(left, bgDetailPrefix)
}

const bgDetailPrefix = "background: "

// helpersOf lists the helpers a session's background detail counts (backgroundDetail), by name where
// its transcript has them; none for any other detail.
func helpersOf(detail string, ti *boardpkg.TranscriptInfo) []boardpkg.Helper {
	if !strings.HasPrefix(detail, bgDetailPrefix) {
		return nil
	}
	return transcript.Running(ti)
}

// backgroundWork describes the work a turn left running, e.g. "2 workflows, 1 agent".
func backgroundWork(workflows, agents int) string {
	var parts []string
	if workflows > 0 {
		parts = append(parts, textx.CountNoun(workflows, "workflow"))
	}
	if agents > 0 {
		parts = append(parts, textx.CountNoun(agents, "agent"))
	}
	return strings.Join(parts, ", ")
}

// assign names the session's ticket and workspace. A session working in an ask space has the space's
// kind and no ticket, unless the ledger registered it to one: the tag Workbench gave sessions of an ask
// space before it knew them apart names the space's folder.
func (b *DashBuild) assign(s *boardpkg.DashSession) {
	s.Ticket, s.TicketFrom = b.TicketOf(s)
	s.Workspace = b.workspaceOf(s)
	if s.Askspace = cmp.Or(b.askspaceOf(s.Workspace), b.askspaceOf(s.CWD)); s.Askspace != "" && s.TicketFrom != "ledger" {
		s.Ticket, s.TicketFrom = "", ""
	}
}

// askspaceOf is the kind of the ask space holding path, "" for a path in none.
func (b *DashBuild) askspaceOf(path string) string {
	rel, ok := strings.CutPrefix(path, b.SpacesDir+string(filepath.Separator))
	if !ok {
		return ""
	}
	name, _, _ := strings.Cut(rel, string(filepath.Separator))
	return b.asks[name]
}

// TicketOf names a session's ticket: registered in the ledger (under the transcript id or the
// process's own), tagged on its tmux session, or inferred from a ticket workspace or worktree in its
// paths or a known ticket key in its title.
func (b *DashBuild) TicketOf(s *boardpkg.DashSession) (key, from string) {
	ids := []string{s.ID}
	if s.Transcript != nil {
		ids = append(ids, s.Transcript.RuntimeID)
	}
	for _, id := range ids {
		if k := b.ledgerKeys[id]; id != "" && k != "" {
			return k, "ledger"
		}
	}
	if s.Tmux != nil && s.Tmux.Ticket != "" {
		return s.Tmux.Ticket, "tmux"
	}
	paths := []string{s.CWD}
	if s.Tmux != nil {
		paths = append(paths, s.Tmux.Workspace)
	}
	for _, p := range paths {
		if k := b.keyInPath(p); k != "" {
			return k, "inferred"
		}
	}
	if s.Transcript != nil {
		for _, k := range keys.DashKeyRe.FindAllString(s.Transcript.Title, -1) {
			if b.Known[k] {
				return k, "inferred"
			}
		}
	}
	return "", ""
}

// keyInPath finds a known ticket key as a space (<spaces dir>/<KEY>, or a group of its stack:
// StackTicketPath) or a worktree (.claude/worktrees/<KEY>) in path.
func (b *DashBuild) keyInPath(path string) string {
	if rel, ok := strings.CutPrefix(ledgerpkg.StackTicketPath(b.SpacesDir, path), b.SpacesDir+string(filepath.Separator)); ok {
		if k, _, _ := strings.Cut(rel, string(filepath.Separator)); b.Known[k] {
			return k
		}
	}
	if m := DashWorktreeRe.FindStringSubmatch(path); m != nil && b.Known[m[1]] {
		return m[1]
	}
	return ""
}

// workspaceOf is the workspace a session works for: the one Workbench tagged it with, its ticket's
// space (which the ticket session creates, so it may not exist yet), or the project holding its cwd.
func (b *DashBuild) workspaceOf(s *boardpkg.DashSession) string {
	if s.Tmux != nil && s.Tmux.Workspace != "" {
		return s.Tmux.Workspace
	}
	if s.Ticket != "" && keys.SafeKey(s.Ticket) {
		return filepath.Join(b.SpacesDir, s.Ticket)
	}
	best := ""
	for path := range b.projects {
		if (s.CWD == path || strings.HasPrefix(s.CWD, path+string(filepath.Separator))) && len(path) > len(best) {
			best = path
		}
	}
	return best
}

func (b *DashBuild) hook(key string) ledgerpkg.HookState {
	if key == "" {
		return ledgerpkg.HookState{}
	}
	h, ok := b.hooks[key]
	if !ok {
		h = b.ledger.Hook(b.ticketsDir, key, b.now)
		b.hooks[key] = h
	}
	return h
}

func sortSessions(ss []*boardpkg.DashSession) {
	slices.SortStableFunc(ss, func(x, y *boardpkg.DashSession) int {
		return cmp.Or(cmp.Compare(dashRank[x.State], dashRank[y.State]), y.LastActiveAt.Compare(x.LastActiveAt),
			cmp.Compare(x.ID, y.ID))
	})
}

// ---- tickets ----

// tickets lists the ledger's tickets, finished ones only when completed within days or with no
// completed date (like `ticket board`) and merged ones a refresh could not close out whatever their
// age, plus the tickets Workbench started a session for before the ticket tool registered them. It
// also counts the tickets in status done that it left out as completed earlier, which a wider days
// would list: the board's Done lane tells of them.
func (b *DashBuild) tickets(ledger []ledgerpkg.LedgerTicket, sessions []*boardpkg.DashSession, devEnv *ledgerpkg.DevEnvState, days int) ([]*boardpkg.DashTicket, int) {
	cutoff := dashCutoff(b.now, days)
	live := map[string][]*boardpkg.DashSession{}
	for _, s := range sessions {
		if s.Ticket != "" {
			live[s.Ticket] = append(live[s.Ticket], s)
		}
	}
	out := []*boardpkg.DashTicket{}
	older := 0
	inLedger := map[string]bool{}
	for _, t := range ledger {
		inLedger[t.Key] = true
		switch {
		case dashListed(t, cutoff, b.noted):
			out = append(out, b.ticketView(t, live[t.Key], devEnv))
		case t.Status == "done":
			older++
		}
	}
	for key, ss := range live {
		if !inLedger[key] && slices.ContainsFunc(ss, func(s *boardpkg.DashSession) bool { return s.TicketFrom == "tmux" }) {
			out = append(out, b.startingTicket(key, ss))
		}
	}
	slices.SortFunc(out, func(x, y *boardpkg.DashTicket) int {
		return cmp.Or(y.LastActivityAt.Compare(x.LastActivityAt), cmp.Compare(x.Key, y.Key))
	})
	return out, older
}

// dashCutoff is the first day a finished ticket may have been completed on for the dashboard to list
// it, days back from now.
func dashCutoff(now time.Time, days int) string {
	return now.Local().AddDate(0, 0, -days).Format(time.DateOnly)
}

// dashListed reports whether the dashboard lists a ledger ticket: one not finished, one finished and
// completed on cutoff or after or without a completed date, and a merged one a refresh could not
// close out (noted) whatever its age.
// markTicketSpaces marks the spaces whose folder is named after a ledger ticket (dashSpace.Ticket).
func markTicketSpaces(spaces []dashSpace, ledger []ledgerpkg.LedgerTicket) {
	keys := make(map[string]bool, len(ledger))
	for _, t := range ledger {
		keys[t.Key] = true
	}
	for i := range spaces {
		spaces[i].Ticket = keys[spaces[i].Key]
	}
}

func dashListed(t ledgerpkg.LedgerTicket, cutoff string, noted map[string]bool) bool {
	return ledgerpkg.TicketColumn(t.Status) != "done" || t.Completed == nil || *t.Completed >= cutoff || t.Status == keys.StatusMerged && noted[t.Key]
}

func (b *DashBuild) ticketView(t ledgerpkg.LedgerTicket, live []*boardpkg.DashSession, devEnv *ledgerpkg.DevEnvState) *boardpkg.DashTicket {
	v := &boardpkg.DashTicket{Key: t.Key, Title: t.Title, NoTicket: keys.IsNoTicketKey(t.Key), Status: t.Status, Column: config.BoardColumn(t, b.workflow),
		Started: t.Started, Updated: t.Updated, Completed: t.Completed, Next: t.Next, Notes: t.Notes,
		CI: t.CI, Refreshed: t.Refreshed, Space: b.space(t.Key), Hook: b.hook(t.Key)}
	if !v.NoTicket { // an nt- key's jira field points at its brief, and Jira knows nothing of it
		v.Jira, v.Mismatch = t.JiraSync, config.JiraMismatch(t, b.workflow)
		if strings.HasPrefix(t.Jira, "http") {
			v.JiraURL = &t.Jira
		}
	}
	if v.Title == "" && v.Jira != nil {
		v.Title = v.Jira.Summary
	}
	v.Repos = b.repos(t, v.Space.Path)
	v.Deploy, v.DevEnvLock = deployOf(t, devEnv, b.env)
	v.DevEnvQueue, v.DevEnvParked = devEnv.Place(t.Key), devEnv.Parked(t.Key)
	v.Sandbox = sandboxOf(t)
	v.Sessions = b.ticketSessions(t, live)
	v.LastActivityAt = timex.ParseRFC3339(t.Updated)
	for _, ls := range t.Sessions {
		v.LastActivityAt = LaterOf(v.LastActivityAt, timex.ParseRFC3339(ls.LastActive))
	}
	b.finishTicket(v)
	return v
}

// startingTicket stands in for a ticket whose session Workbench launched: the ticket tool creates
// the ledger entry once it runs. It is starting while a session of it runs.
func (b *DashBuild) startingTicket(key string, live []*boardpkg.DashSession) *boardpkg.DashTicket {
	status := TicketSessionExited
	if slices.ContainsFunc(live, func(s *boardpkg.DashSession) bool { return s.State != keys.DashExited }) {
		status = TicketStarting
	}
	v := &boardpkg.DashTicket{Key: key, NoTicket: keys.IsNoTicketKey(key), Status: status, Column: "in-progress", Repos: []boardpkg.DashRepo{},
		Space: b.space(key), Hook: b.hook(key), Sessions: slices.Clone(live)}
	sortSessions(v.Sessions)
	b.finishTicket(v)
	return v
}

// finishTicket adds the sessions' activity and the flags.
func (b *DashBuild) finishTicket(v *boardpkg.DashTicket) {
	for _, s := range v.Sessions {
		v.LastActivityAt = LaterOf(v.LastActivityAt, s.LastActiveAt)
	}
	v.LastActivity = timex.RFC3339(v.LastActivityAt)
	finished := finishedColumn(v.Column)
	v.Flags = []string{}
	flag := func(on bool, name string) {
		if on {
			v.Flags = append(v.Flags, name)
		}
	}
	flag(slices.ContainsFunc(v.Sessions, func(s *boardpkg.DashSession) bool { return s.State == keys.DashWaiting }), "needs-you")
	flag(!finished && ciRed(v), "ci-red")
	flag(v.Column == "in-review" && !v.LastActivityAt.IsZero() && b.now.Sub(v.LastActivityAt) > reviewStale, "review-stale")
	flag(v.Mismatch != "", "jira-mismatch")
	flag(!finished && v.Hook.BlockedAt != nil, "hook-blocked")
	flag(finished && (v.Space.Exists || slices.ContainsFunc(v.Repos, leftoverWorktree)), "cleanup")
}

// markResumes tells each ticket whose agent stopped (it has sessions, none running) why its Resume
// would be refused, by ResumeTicket's own reading: the conversation it would pick and the directory
// that runs from. Home and the header offer Start session… for it, never a Resume that fails.
func (b *DashBuild) markResumes(ledger []ledgerpkg.LedgerTicket, tickets []*boardpkg.DashTicket, panes []boardpkg.TmuxPane) {
	byKey := make(map[string]ledgerpkg.LedgerTicket, len(ledger))
	for _, t := range ledger {
		byKey[t.Key] = t
	}
	dirs := map[string]fileMemo[string]{}
	tilde := b.restart.tilde
	if tilde == nil {
		tilde = fsx.TildePath
	}
	for _, v := range tickets {
		t, ok := byKey[v.Key]
		if !ok || len(v.Sessions) == 0 || slices.ContainsFunc(v.Sessions, func(s *boardpkg.DashSession) bool { return s.State != keys.DashExited }) {
			continue
		}
		pane := tickettool.TicketPane(panes, v.Key)
		if pane != nil && !pane.Dead {
			continue
		}
		id, path := tickettool.ResumeTarget(t, pane, b.transcripts.Path)
		dir := ""
		if id != "" {
			dir = memoByFile(b.resumeDirs, dirs, path, terminal.ConversationDir)
		}
		if refused := tickettool.ResumeRefused(v.Key, id, dir, tilde); refused != nil {
			v.ResumeCant, v.ResumeWhy = refused.Reason, refused.Detail
		}
	}
	b.resumeDirs = dirs
}

// ticketSessions are the ticket's live sessions and, exited, the other sessions the ledger
// registered (in its ticket file or sessions/); none is an empty list, never null, which the page reads
// as a ticket whose agent never ran.
func (b *DashBuild) ticketSessions(t ledgerpkg.LedgerTicket, live []*boardpkg.DashSession) []*boardpkg.DashSession {
	out := append([]*boardpkg.DashSession{}, live...)
	seen := map[string]bool{}
	for _, s := range live {
		seen[s.ID] = true
		if s.Transcript != nil {
			seen[s.Transcript.RuntimeID] = true
		}
	}
	ids := slices.Collect(maps.Keys(t.Sessions))
	for id, key := range b.registered {
		if key == t.Key {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	ids = slices.Compact(ids)
	var exited []*boardpkg.DashSession
	for _, id := range ids {
		if !seen[id] {
			exited = append(exited, b.exitedSession(id, t))
		}
	}
	// A resumed session writes on under its first id; the process ids it ran under have no transcript.
	resumed := map[string]bool{}
	for _, s := range exited {
		if s.Transcript != nil {
			resumed[s.Transcript.RuntimeID] = true
		}
	}
	for _, s := range exited {
		if s.Transcript != nil || !resumed[s.ID] {
			out = append(out, s)
		}
	}
	sortSessions(out)
	return out
}

func (b *DashBuild) exitedSession(id string, t ledgerpkg.LedgerTicket) *boardpkg.DashSession {
	s := &boardpkg.DashSession{ID: id, Agent: "claude", Ticket: t.Key, TicketFrom: "ledger", State: keys.DashExited,
		Detail: "process gone", Workspace: filepath.Join(b.SpacesDir, t.Key)}
	last := timex.ParseRFC3339(t.Sessions[id].LastActive)
	if ti := b.transcripts.Info(b.transcripts.Path(id)); ti != nil {
		s.Transcript, s.RuntimeID, s.Resume = ti, runtimeOf(ti, id), "claude --resume "+id
		s.CWD = ti.CWD // where `claude --resume` finds the conversation
		last = LaterOf(last, ti.Mtime)
	} else {
		s.Detail = "no transcript"
	}
	s.Since, s.LastActive, s.LastActiveAt = timex.RFC3339(last), timex.RFC3339(last), last
	return s
}

func (b *DashBuild) space(key string) boardpkg.DashTicketSpace {
	if !keys.SafeKey(key) {
		return boardpkg.DashTicketSpace{}
	}
	path := filepath.Join(b.SpacesDir, key)
	sp := boardpkg.DashTicketSpace{Path: path, ProjectID: b.projects[path]}
	ents, err := os.ReadDir(path)
	sp.Exists = err == nil
	for _, e := range ents {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") && e.Name() != b.srv.Cfg.EffectiveSpaceDocsFolder() {
			sp.Repos = append(sp.Repos, e.Name())
		}
	}
	return sp
}

func (b *DashBuild) repos(t ledgerpkg.LedgerTicket, space string) []boardpkg.DashRepo {
	out := []boardpkg.DashRepo{}
	for _, name := range slices.Sorted(maps.Keys(t.Repos)) {
		r := t.Repos[name]
		wt := fsx.ExpandHome(r.Worktree)
		v := boardpkg.DashRepo{Name: name, Branch: r.Branch, Worktree: r.Worktree, Commit: r.Commit,
			InSpace: wt != "" && strings.HasPrefix(wt, space+string(filepath.Separator))}
		if fi, err := os.Stat(wt); wt != "" && err == nil && fi.IsDir() {
			v.WorktreeExists = true
		}
		if r.PR != "" {
			v.PR = &boardpkg.DashPR{URL: r.PR, Number: prNumber(r.PR), State: r.State, CI: r.CI, MergedAt: r.MergedAt}
			b.prRead(v.PR)
		}
		out = append(out, v)
	}
	return out
}

// prRead adds what the PR routes last read of a PR from GitHub to its row: its review decision, draft
// and merge state, which the ledger does not keep, and its merge, which the ledger learns only at its
// next refresh (a merge run reads each PR it merged). Merged is final, so a read saying so wins; any
// other state of a read may be older than the ledger's, which stays. It asks GitHub nothing; a PR never
// read, or whose read failed, stays as the ledger has it.
func (b *DashBuild) prRead(pr *boardpkg.DashPR) {
	ops := TicketOpsOf(b.srv)
	if ops == nil || ops.PRState() == nil || ops.PRState().Statuses == nil {
		return
	}
	st, ok := ops.PRState().Statuses.Peek(pr.URL)
	if !ok || st.Error != "" || st.State == "" {
		return
	}
	pr.Read, pr.ReadAt, pr.Title, pr.Draft = true, st.FetchedAt, st.Title, st.Draft
	pr.ReviewDecision, pr.Checks, pr.Mergeable, pr.MergeState = st.ReviewDecision, st.Checks, st.Mergeable, st.MergeState
	pr.Approved = st.ReviewDecision == "APPROVED" || st.ReviewDecision == "" && len(st.ApprovedBy) > 0
	if st.State == "MERGED" {
		pr.State = st.State
		if at := st.MergedAt; at != "" {
			pr.MergedAt = &at
		}
	}
}

// deployOf is the ticket's last deploy to the dev env named env and whether it still runs there, and
// the state of its hold on the env's lock when it holds it.
func deployOf(t ledgerpkg.LedgerTicket, devEnv *ledgerpkg.DevEnvState, env string) (*boardpkg.DashDeploy, string) {
	var dep *boardpkg.DashDeploy
	onDevEnv := devEnv != nil && devEnv.Deployed != nil && devEnv.Deployed.Ticket == t.Key
	switch d := t.Deploy[env]; {
	case env != "" && d != nil:
		dep = &boardpkg.DashDeploy{Apps: d.Apps, At: d.At, OnDevEnv: onDevEnv}
	case onDevEnv:
		dep = &boardpkg.DashDeploy{Apps: devEnv.Deployed.Apps, At: devEnv.Deployed.At, OnDevEnv: true}
	}
	if dep != nil && dep.Apps == nil {
		dep.Apps = []string{}
	}
	lock := ""
	if devEnv != nil && devEnv.Lock != nil && devEnv.Lock.Ticket == t.Key {
		lock = devEnv.Lock.Hold()
	}
	return dep, lock
}

// sandboxOf is the ticket's sandbox for the board, nil without one.
func sandboxOf(t ledgerpkg.LedgerTicket) *boardpkg.DashSandbox {
	s := t.Sandbox
	if s == nil || s.ID == "" {
		return nil
	}
	v := &boardpkg.DashSandbox{ID: s.ID, State: s.State, Expires: s.Expires, Label: s.Label, Deployed: []boardpkg.DashSandboxDeploy{}}
	if u, err := url.Parse(s.ConsoleURL); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
		v.URL = s.ConsoleURL
	}
	for _, app := range slices.Sorted(maps.Keys(s.Deployed)) {
		d := s.Deployed[app]
		v.Deployed = append(v.Deployed, boardpkg.DashSandboxDeploy{App: app, Commit: d.Commit, At: d.At})
	}
	return v
}

// devEnvHolderOf is how the Claude session of key, the ticket holding the dev env's lock, stands among its
// sessions: its own session before its others (in the terminals, the one tagged as its own, OwnsTicket;
// outside them, the one the ledger registered to it, which works the ticket), then the most
// urgent state, then the latest active; gone when the ticket has no live claude, since its last one
// ended, as far as its exited sessions tell.
func devEnvHolderOf(sessions []*boardpkg.DashSession, key string) *ledgerpkg.DevEnvHolder {
	own := func(s *boardpkg.DashSession) bool {
		if s.Tmux != nil {
			return terminal.OwnsTicket(key, s.Tmux.Session, s.Tmux.Kind, s.Tmux.Role, s.Tmux.Ticket)
		}
		return s.TicketFrom == "ledger"
	}
	var best *boardpkg.DashSession
	better := func(s *boardpkg.DashSession) bool {
		switch {
		case best == nil:
			return true
		case own(s) != own(best):
			return own(s)
		case s.State != best.State:
			return dashRank[s.State] < dashRank[best.State]
		}
		return s.LastActiveAt.After(best.LastActiveAt)
	}
	var ended time.Time
	for _, s := range sessions {
		switch {
		case s.Ticket != key || s.Agent != "claude":
		case s.State == keys.DashExited:
			ended = LaterOf(ended, timex.ParseRFC3339(s.Since))
		case better(s):
			best = s
		}
	}
	if best == nil {
		h := &ledgerpkg.DevEnvHolder{State: ledgerpkg.HolderGone}
		if !ended.IsZero() {
			h.Since = timex.RFC3339(ended)
		}
		return h
	}
	h := &ledgerpkg.DevEnvHolder{State: best.State, Detail: best.Detail, Since: best.Since, ID: best.ID, Name: best.Name}
	if best.Tmux != nil {
		h.Name, h.Tmux = best.Tmux.Session, best.Tmux.Session
	}
	return h
}

// holderSessions are the sessions of key, the ticket holding the dev env's lock: those of its card, the
// exited ones the ledger registered to it too, else the board's.
func holderSessions(sessions []*boardpkg.DashSession, tickets []*boardpkg.DashTicket, key string) []*boardpkg.DashSession {
	if i := slices.IndexFunc(tickets, func(t *boardpkg.DashTicket) bool { return t.Key == key }); i >= 0 {
		return tickets[i].Sessions
	}
	return sessions
}

// ciRed reports failing checks on the ticket or on one of its PRs that is still open.
func ciRed(v *boardpkg.DashTicket) bool {
	return v.CI == "red" || slices.ContainsFunc(v.Repos, func(r boardpkg.DashRepo) bool {
		return r.PR != nil && r.PR.CI == "red" && r.PR.State != "MERGED" && r.PR.State != "CLOSED"
	})
}

// finishedColumn reports the board columns of the finished tickets, merged or done: done, and the
// staged lane's.
func finishedColumn(column string) bool { return column == "done" || column == ledgerpkg.ColumnStaging }

// leftoverWorktree reports an old-style worktree (<repo>/.claude/worktrees/<name>) still on disk.
func leftoverWorktree(r boardpkg.DashRepo) bool {
	return r.WorktreeExists && strings.Contains(r.Worktree, "/.claude/worktrees/")
}

func prNumber(url string) int {
	url = strings.TrimRight(url, "/")
	n, _ := strconv.Atoi(url[strings.LastIndexByte(url, '/')+1:])
	return n
}

// ---- tmux ----

// captureTmuxPane reads the screen of a pane of the tmux server on socket (ScreenCapture).
func captureTmuxPane(ctx context.Context, socket, paneID string) (string, error) {
	cmd := terminal.TmuxClientCmd(ctx, socket, terminal.ScreenCapture(paneID)...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("tmux capture-pane: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}

// attachHint is the command attaching a terminal to a tmux session, e.g. from iTerm.
func attachHint(socket, session string) string {
	return "tmux -L " + textx.DashQuote(socket) + " attach -t " + textx.DashQuote("="+session)
}

// ---- helpers ----

func runtimeOf(ti *boardpkg.TranscriptInfo, id string) string {
	if ti == nil || ti.RuntimeID == id {
		return ""
	}
	return ti.RuntimeID
}

func SecTime(sec int64) time.Time {
	if sec <= 0 {
		return time.Time{}
	}
	return time.Unix(sec, 0)
}

func LaterOf(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}
