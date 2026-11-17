package main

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
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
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
	dashTimeout = 5 * time.Second // for a request's tmux and ps calls
	reviewStale = 72 * time.Hour  // in review with no activity for this long
	quietOutput = 5 * time.Second // a codex pane that printed nothing for this long counts as idle
	// launchWait is how long a claude may take to register. One that has not by then is stopped at a
	// prompt of its own, such as the folder trust dialog, which only the terminal shows.
	launchWait = 20 * time.Second
)

// The statuses of a ticket the ledger does not have yet, whose session Workbench launched.
const (
	ticketStarting      = "starting"       // a session of it is running
	ticketSessionExited = "session exited" // none is
)

// Session states, the most urgent first.
const (
	dashWaiting  = "waiting"
	dashWorking  = "working"
	dashStarting = "starting"
	dashIdle     = "idle"
	dashExited   = "exited"
)

// detailCheckTerminal is the detail of a claude waiting at a prompt only its terminal shows.
const detailCheckTerminal = "check the terminal"

// noTicketPrefix starts the key of work tracked with no Jira issue, nt-<slug>, as the ticket tool
// names it too. Its brief, <docs_dir>/<key>-brief.md, stands in for the issue.
const noTicketPrefix = "nt-"

// maxNoTicketKey leaves room for a ticket key's session names in tmux's 64 characters: <key>-<n>
// with n of up to six digits, and <key>-claude as they were before. Jira keys keep to it too.
const maxNoTicketKey = 64 - len("-999999")

var (
	noTicketKeyRe = regexp.MustCompile(`^nt-[a-z0-9]+(?:-[a-z0-9]+)*$`)
	// jiraShapedNT is the nt- keys a case-insensitive file system or a Jira-key match takes for the
	// Jira issue NT-<n>.
	jiraShapedNT = regexp.MustCompile(`^nt-[0-9]+$`)
)

// isNoTicketKey reports a no-ticket key: nt- and a kebab-case slug, in lower case, short enough to
// name its session, and never Jira-shaped (nt-2026 reads as NT-2026).
func isNoTicketKey(key string) bool {
	return len(key) <= maxNoTicketKey && noTicketKeyRe.MatchString(key) && !jiraShapedNT.MatchString(key)
}

var (
	dashRank       = map[string]int{dashWaiting: 0, dashWorking: 1, dashStarting: 2, dashIdle: 3, dashExited: 4}
	dashKeyRe      = regexp.MustCompile(`\b[A-Z][A-Z0-9]+-[0-9]+\b`)
	dashWorktreeRe = regexp.MustCompile(`/\.claude/worktrees/([A-Z][A-Z0-9]+-[0-9]+)(?:/|$)`)
	dashShells     = map[string]bool{"zsh": true, "bash": true, "sh": true, "fish": true, "dash": true, "ksh": true, "tcsh": true, "csh": true, "login": true}
	dashShellSafe  = regexp.MustCompile(`^[A-Za-z0-9_@%+=:,./-]+$`)
)

type dashPayload struct {
	GeneratedAt  string                 `json:"generatedAt"`
	DevEnv       *devEnvState           `json:"devEnv"`
	Sessions     []*dashSession         `json:"sessions"`
	Tickets      []*dashTicket          `json:"tickets"`
	DoneOlder    int                    `json:"doneOlder"` // tickets in status done left out of Tickets, completed before the days window
	Untracked    *untrackedWork         `json:"untracked"` // the To Do issues Jira has in progress that Track on board takes (untrackedIn); null while todo is
	Spaces       []dashSpace            `json:"spaces"`
	Refresh      *ticketRefresh         `json:"refresh"`      // the last refresh, by hand or in the background; null before the first
	RefreshEvery int                    `json:"refreshEvery"` // seconds between background refreshes, 0 for none
	JiraTeam     bool                   `json:"jiraTeam"`     // jira_team is set: Move to In Progress and Assign to me give that team to the issues that have none
	Todo         *jiraTodo              `json:"todo"`         // the To Do lane; null before the first fetch
	Epics        []*dashEpic            `json:"epics"`        // the epics of the tickets and To Do issues; null before Jira's hierarchy was read
	SessionBoard map[string]sessionMark `json:"sessionBoard"` // the sessions of no ticket parked or dismissed, by id; null where the server keeps none
	CleaningUp   []string               `json:"cleaningUp"`   // the tickets a run of the Board's Clean up has yet to finish, sorted; empty without a ticket tool
}

// sessionMark is what the board did with a session of no ticket: parked or dismissed it, and when.
type sessionMark struct {
	State string `json:"state"` // parked or dismissed
	At    string `json:"at"`
}

// dashSession is a Claude session, or another terminal of the tmux server.
type dashSession struct {
	ID         string          `json:"id"`                   // the transcript id; "tmux:<session>" for other terminals
	RuntimeID  string          `json:"runtimeId,omitempty"`  // the process's own id, when it differs (after --resume)
	Agent      string          `json:"agent"`                // claude, codex or shell
	Ticket     string          `json:"ticket,omitempty"`     // the ticket key
	TicketFrom string          `json:"ticketFrom,omitempty"` // ledger, tmux or inferred
	Workspace  string          `json:"workspace,omitempty"`  // the workspace path it works for
	State      string          `json:"state"`                // waiting, working, starting, idle or exited
	Detail     string          `json:"detail,omitempty"`
	Since      string          `json:"since,omitempty"`
	LastActive string          `json:"lastActive,omitempty"`
	PID        int             `json:"pid,omitempty"`
	Name       string          `json:"name,omitempty"`
	CWD        string          `json:"cwd,omitempty"`
	Kind       string          `json:"kind,omitempty"`   // the registry's interactive or bg
	Status     string          `json:"status,omitempty"` // the registry's busy, shell, idle or waiting
	WaitingFor string          `json:"waitingFor,omitempty"`
	Version    string          `json:"version,omitempty"`
	Transcript *transcriptInfo `json:"transcript,omitempty"`
	Tmux       *tmuxPane       `json:"tmux,omitempty"`
	Host       *sessionHost    `json:"host,omitempty"`   // where a live claude outside the terminals runs
	Resume     string          `json:"resume,omitempty"` // the command resuming an exited Claude session
	Attach     string          `json:"attach,omitempty"` // the command attaching a terminal to its tmux session

	lastActive time.Time
}

// tmuxPane is a pane of the terminals' tmux server, with the session tags Workbench sets.
type tmuxPane struct {
	Socket        string `json:"socket"`
	Session       string `json:"session"`
	PaneID        string `json:"paneId"`
	Workspace     string `json:"workspace,omitempty"`     // @cb_workspace
	Ticket        string `json:"ticket,omitempty"`        // @cb_ticket
	Kind          string `json:"kind,omitempty"`          // @cb_kind: shell, claude or codex
	Role          string `json:"role,omitempty"`          // @cb_role: ticket or adhoc
	ClaudeSession string `json:"claudeSession,omitempty"` // @cb_claude_session, the launch's transcript id
	PanePID       int    `json:"panePid"`
	Command       string `json:"command"`
	CWD           string `json:"cwd,omitempty"`
	Title         string `json:"title"`
	Dead          bool   `json:"dead"`
	DeadStatus    *int   `json:"deadStatus,omitempty"`
	DeadSignal    *int   `json:"deadSignal,omitempty"`
	DeadTime      int64  `json:"deadTime,omitempty"`
	Bell          bool   `json:"bell"`
	Activity      int64  `json:"activity"` // the window's last output, unix seconds
	Attached      int    `json:"attached"`
	Created       int64  `json:"created,omitempty"`

	active bool // the active pane of its session's active window
}

type dashTicket struct {
	Key          string          `json:"key"`
	Title        string          `json:"title"` // the Jira summary when the ledger has none
	JiraURL      *string         `json:"jiraUrl"`
	NoTicket     bool            `json:"noTicket"` // an nt- key: work with no Jira issue, whose brief is in docs_dir
	Status       string          `json:"status"`   // a ledger status; before `ticket start` ran, "starting" or "session exited"
	Column       string          `json:"column"`   // todo, in-progress, awaiting-review, in-review, parked, staging (boardColumn) or done
	Started      string          `json:"started"`
	Updated      string          `json:"updated"`
	Completed    *string         `json:"completed"`
	Next         string          `json:"next,omitempty"`
	Notes        string          `json:"notes,omitempty"`
	Jira         *jiraSync       `json:"jira"`
	Parent       *issueParent    `json:"parent"` // the issue above it in Jira; null for none, or before it was read
	Type         string          `json:"type"`   // its issue type's name in Jira, read with its parent; "" when unknown, and for an nt- key
	Mismatch     string          `json:"mismatch,omitempty"`
	CI           string          `json:"ci,omitempty"`
	Refreshed    string          `json:"refreshed,omitempty"`
	Repos        []dashRepo      `json:"repos"`
	Space        dashTicketSpace `json:"space"`
	Local        *ticketLocal    `json:"local"`               // what `ticket clean` would find; null without the ticket routes
	AutoClean    *autoCleanNote  `json:"autoClean,omitempty"` // why the last refresh could not close it out, while it is to be
	JiraMerge    *jiraMergeNote  `json:"jiraMerge,omitempty"` // what the refresh keeps of its issue's move to the merged status, while it is merged
	Review       *reviewSummary  `json:"review,omitempty"`    // the review of its space, when it has one
	Deploy       *dashDeploy     `json:"deploy"`
	Sandbox      *dashSandbox    `json:"sandbox,omitempty"`
	DevEnvLock   string          `json:"devEnvLock,omitempty"`   // active, pending or expired, when the ticket holds the dev env's lock (devEnvLock.hold)
	DevEnvQueue  int             `json:"devEnvQueue,omitempty"`  // its place in the dev env's queue, 1 next, while its waiter is alive
	DevEnvParked string          `json:"devEnvParked,omitempty"` // since when the user parked it in the dev env's queue, apart from the line
	Hook         hookState       `json:"hook"`
	Flags        []string        `json:"flags"`
	LastActivity string          `json:"lastActivity"`
	Sessions     []*dashSession  `json:"sessions"` // live ones, and the ledger's exited ones

	// Of a ticket awaiting review: ready while the walkthrough of its space's changes is current,
	// writing while one is being written (walkticket.go).
	Walkthrough string `json:"walkthrough,omitempty"`

	lastActivity time.Time
}

type dashRepo struct {
	Name           string  `json:"name"`
	Branch         string  `json:"branch,omitempty"`
	Worktree       string  `json:"worktree,omitempty"`
	WorktreeExists bool    `json:"worktreeExists"`
	InSpace        bool    `json:"inSpace"`
	Commit         string  `json:"commit,omitempty"`
	PR             *dashPR `json:"pr,omitempty"`
}

type dashPR struct {
	URL      string  `json:"url"`
	Number   int     `json:"number"`
	State    string  `json:"state,omitempty"`
	CI       string  `json:"ci,omitempty"`
	MergedAt *string `json:"mergedAt,omitempty"`
}

type dashTicketSpace struct {
	Path      string   `json:"path"`
	Exists    bool     `json:"exists"`
	Repos     []string `json:"repos,omitempty"`
	ProjectID string   `json:"projectId,omitempty"`
}

type dashDeploy struct {
	Apps     []string `json:"apps"`
	At       string   `json:"at"`
	OnDevEnv bool     `json:"onDevEnv"`
}

// dashSandbox is the ticket's own ephemeral environment (ledgerSandbox), its builds there by app; url
// is its console's, when that is an http(s) URL.
type dashSandbox struct {
	ID       string              `json:"id"`
	State    string              `json:"state"`
	Expires  string              `json:"expires"`
	URL      string              `json:"url,omitempty"`
	Label    string              `json:"label,omitempty"`
	Deployed []dashSandboxDeploy `json:"deployed"`
}

type dashSandboxDeploy struct {
	App    string `json:"app"`
	Commit string `json:"commit"`
	At     string `json:"at"`
}

type dashSpace struct {
	Key       string `json:"key"`
	Path      string `json:"path"`
	ProjectID string `json:"projectId,omitempty"`
}

// ticketRefresh is a run of the ticket routes' refresh (tickets.go): what started it, the PRs it
// found on GitHub and recorded in the ledger, the statuses `ticket board --refresh` and its
// close-outs changed, what it did in Jira for the merged tickets (ticketmerge.go), the merged tickets
// Done in Jira it closed out and those it could not, and the CLI's warnings.
type ticketRefresh struct {
	Running    bool             `json:"running"`
	Trigger    string           `json:"trigger"` // manual or auto
	StartedAt  string           `json:"startedAt"`
	FinishedAt string           `json:"finishedAt"` // "" while running
	OK         bool             `json:"ok"`
	Error      string           `json:"error"`
	Discovered []discoveredPR   `json:"discovered"`
	Changed    []statusChange   `json:"changed"`
	Jira       []mergedIssue    `json:"jira"`
	Closed     []string         `json:"closed"` // cleaned up and marked done
	Blocked    []autoCleanBlock `json:"blocked"`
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

// mergeNote is what the refresh keeps of a ticket in a lane Jira follows whose issue it is to take to
// the lane's status (ticketmerge.go), and when: that the user moved the ticket to the lane leaving
// Jira as it is, as the refresh then leaves it too; that Jira had the issue at that status, or past
// it, since the ticket got there (reached), so that the refresh leaves to Jira an issue moved back
// from there; else how many of its tries failed in a row, and why the last did.
type mergeNote struct {
	Leave   bool   `json:"leave,omitempty"`
	Reached bool   `json:"reached,omitempty"`
	Tries   int    `json:"tries,omitempty"`
	Error   string `json:"error,omitempty"`
	At      string `json:"at"`
}

// jiraMergeNote is a merged ticket's merge note as the board shows it, with whether the next refresh
// tries its issue again.
type jiraMergeNote struct {
	mergeNote
	Retries bool `json:"retries"`
}

// autoCleanBlock is a ticket a refresh could not close out, and why.
type autoCleanBlock struct {
	Key    string `json:"key"`
	Reason string `json:"reason"`
}

// autoCleanNote is why the last refresh that tried could not close out a ticket, and when it tried.
type autoCleanNote struct {
	Blocked string `json:"blocked"`
	At      string `json:"at"`
}

type discoveredPR struct {
	Key   string `json:"key"`
	Repo  string `json:"repo"`
	URL   string `json:"url"`
	State string `json:"state"` // OPEN, MERGED or CLOSED
}

type statusChange struct {
	Key  string `json:"key"`
	From string `json:"from"`
	To   string `json:"to"`
}

// ticketLocal is what a ticket keeps on this machine for `ticket clean` to remove: its space, the
// worktrees of its repos that still exist (main checkouts excluded) and its local branches.
type ticketLocal struct {
	Space     bool     `json:"space"`
	Worktrees []string `json:"worktrees"`
	Branches  []string `json:"branches"` // repo:branch
}

// jiraTodo is the To Do lane (jira.go): the Jira issues jira_todo_jql finds that are not on the
// board, as last fetched, and how the last fetch went.
type jiraTodo struct {
	Checked string      `json:"checked"` // when the issues were fetched; "" before a fetch succeeded
	OK      bool        `json:"ok"`      // the last fetch succeeded
	Error   string      `json:"error"`   // why it failed
	Issues  []todoIssue `json:"issues"`
}

type todoIssue struct {
	Key      string       `json:"key"`
	Summary  string       `json:"summary"`
	Status   string       `json:"status"`
	Category string       `json:"category"` // new or indeterminate
	Priority string       `json:"priority"`
	Type     string       `json:"type"`
	Created  string       `json:"created"` // when it was opened, which What's getting old? ages a To Do issue from
	Updated  string       `json:"updated"`
	URL      string       `json:"url"`
	Parent   *issueParent `json:"parent"`
}

// The categories of Jira's statuses that the routes go by, as statusCategory.key names them.
const (
	categoryNew        = "new"
	categoryInProgress = "indeterminate" // In Progress, in review among them
	categoryDone       = "done"
)

// untrackedWork is the Jira work the board does not track, which its chip lists: the To Do lane's
// issues that Jira has in progress, from the fetch that read the lane, so that the two agree.
type untrackedWork struct {
	Checked string      `json:"checked"` // when that fetch read them
	Issues  []todoIssue `json:"issues"`
}

// untrackedIn is the untracked work of a To Do lane: its issues in Jira's In Progress category, the
// lane leaving out those in the ledger or on the board already, and keeping its last good issues
// when a fetch fails. Neither an epic, by its type or as one of epics, which the Board shows as a
// section rather than a card in To Do, nor an issue in the workflow's merged status, merged and
// waiting for a release, is work Track on board takes. nil while the lane is.
func untrackedIn(todo *jiraTodo, epics []*dashEpic, w workflow) *untrackedWork {
	if todo == nil {
		return nil
	}
	isEpic := func(i todoIssue) bool {
		return (&twgType{Name: i.Type}).epic() || slices.ContainsFunc(epics, func(e *dashEpic) bool { return e != nil && e.Key == i.Key })
	}
	u := &untrackedWork{Checked: todo.Checked, Issues: []todoIssue{}}
	for _, i := range todo.Issues {
		if i.Category == categoryInProgress && !isEpic(i) && !w.isMerged(i.Status) {
			u.Issues = append(u.Issues, i)
		}
	}
	return u
}

// issueParent is the issue above a ticket or an issue in Jira (epics.go): its epic, or a sub-task's
// story or task, with the epic of that one.
type issueParent struct {
	Key     string   `json:"key"`
	Summary string   `json:"summary"`
	Type    string   `json:"type"` // its issue type's name
	Epic    *epicRef `json:"epic"` // the parent's own epic, when the parent is no epic; null for none
}

type epicRef struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
}

// dashEpic is an epic of the board's tickets or To Do issues, or a To Do issue that is one, with its
// open children once they were fetched (only so many epics' are).
type dashEpic struct {
	Key      string      `json:"key"`
	Summary  string      `json:"summary"`
	Status   string      `json:"status"`
	Category string      `json:"category"`
	URL      string      `json:"url"`
	Children []epicChild `json:"children"` // the open ones, in rank order
	Total    int         `json:"total"`    // its children, open and done
	Done     int         `json:"done"`
	Fetched  string      `json:"fetched"`         // when its children were fetched; "" when they were not
	Error    string      `json:"error,omitempty"` // why the last fetch of them failed; what it fetched before stays
}

type epicChild struct {
	Key      string       `json:"key"`
	Summary  string       `json:"summary"`
	Status   string       `json:"status"`
	Category string       `json:"category"`
	Type     string       `json:"type"`
	Assignee string       `json:"assignee"`          // the display name; "" when unassigned
	Account  string       `json:"account,omitempty"` // the assignee's account ID
	Mine     *bool        `json:"mine,omitempty"`    // assigned to you (mineOf); left out while that cannot be told
	URL      string       `json:"url"`
	OnBoard  bool         `json:"onBoard"`
	Parent   *issueParent `json:"parent"`
}

// ticketExtras is what the ticket routes add to the payload. ticketExtrasOf finds a server's; there
// are none where terminals are off, or on systems without them.
type ticketExtras interface {
	refreshState() *ticketRefresh
	setLocal(ctx context.Context, tickets []*dashTicket)
	autoCleanKeys() map[string]bool // merged tickets to list whatever their age
	setAutoClean(tickets []*dashTicket)
	setJiraMerges(tickets []*dashTicket) // the merge notes of the merged Jira tickets
	// the Jira state of the ledger's tickets whose issue a move read in Jira since the ledger did
	setJira(ledger []ledgerTicket)
	todo(ledger []ledgerTicket, board []*dashTicket) *jiraTodo // without the tickets of either
	// the epics of the board and To Do, setting the parents of their tickets and issues, and the
	// tickets' types, too
	epics(ledger []ledgerTicket, board []*dashTicket, todo *jiraTodo) []*dashEpic
	devEnvNotices() []devEnvNotice // the notices about the dev env's lock queued, and those settled lately
	cleaningUp() []string          // the tickets a run of the Board's Clean up has yet to finish, sorted
}

// devEnvNotice is what the ticket routes type into each of a ticket's Claude sessions in the terminals
// about the dev env's lock (devenv.go): that the user took the lock from the ticket (revoke), or that the
// lock was handed to it while its wait was not running (nudge); queued while a session cannot take it,
// then delivered, or dropped once it no longer applies. A nudge no session in the terminals could be
// told is kept too, with no session, saying why (none).
type devEnvNotice struct {
	Kind    string `json:"kind"`    // revoke or nudge
	Ticket  string `json:"ticket"`  // the ticket the lock was taken from, or handed to
	Session string `json:"session"` // the tmux session it goes to; "" for a nudge none could be told
	State   string `json:"state"`   // queued, delivered, failed, dropped, or none
	Detail  string `json:"detail"`  // why it waits, how it went or why it was dropped, in words
	At      string `json:"at"`      // when the lock was revoked, or handed over (the lock's since)
	Updated string `json:"updated"` // when it last changed
	Text    string `json:"text"`    // the notice typed (revokeText, nudgeText), for the user to give a session that could not be told
}

var ticketExtrasOf = func(*server) ticketExtras { return nil }

// reviewSummary sums up a workspace's review (reviews.go) for its ticket's card: the round being
// drafted, its open comments (drafts and those sent, unresolved), drafts and outdated ones, the
// verdict of the last round sent and when, whether it approved part of the work, and the rounds
// queued to reach the agent.
type reviewSummary struct {
	Round      int    `json:"round"`
	Open       int    `json:"open"`
	Drafts     int    `json:"drafts"`
	Outdated   int    `json:"outdated"`
	Verdict    string `json:"verdict"`              // changes or approved; "" before a round was sent
	Submitted  string `json:"submitted"`            // when the last round was sent
	Partial    bool   `json:"partial,omitempty"`    // the last round approved part of the work, its scope
	Queued     []int  `json:"queued,omitempty"`     // the rounds queued, oldest first
	QueueError string `json:"queueError,omitempty"` // why the oldest of them failed to go out last
}

// reviewNotes is what the reviews of a server tell others and hear from them. reviewsOf finds a
// server's; there are none where terminals are off, or on systems without them.
type reviewNotes interface {
	summary(workspace string) *reviewSummary // nil without a review
	edited(root, path string)                // the reviewer saved path, a file of the project at root
}

var reviewsOf = func(*server) reviewNotes { return nil }

// walkNotes is what the walkthroughs of a server tell its dashboard of a ticket awaiting review
// (walkticket.go). walkNotesOf finds a server's; there are none where terminals are off, or on
// systems without them.
type walkNotes interface {
	note(project string) string // how the walkthrough of the project's changes stands: ready, writing or ""
}

var walkNotesOf = func(*server) walkNotes { return nil }

// noteReviewEdit tells a server's reviews that a save wrote path in the project at root, so that
// the next review round names it among the reviewer's own edits.
func noteReviewEdit(s *server, root, path string) {
	if rv := reviewsOf(s); rv != nil {
		rv.edited(root, path)
	}
}

// claudeTaggerOf finds how a server points a Claude session's @cb_claude_session at another
// conversation: through the terminals' tmux helper, where there are terminals; nil elsewhere.
var claudeTaggerOf = func(*server) func(session, id string) error { return nil }

// sessionMarks is where a server keeps the sessions the board parked or dismissed (sessionboard.go).
// sync hears of the sessions a build lists, whole when no source of them failed, and answers the
// marks as of then: those of the sessions that showed activity since are dropped. sessionMarksOf
// finds a server's; there are none where terminals are off, or on systems without them.
type sessionMarks interface {
	sync(sessions []*dashSession, whole bool, now time.Time) map[string]sessionMark
}

var sessionMarksOf = func(*server) sessionMarks { return nil }

func init() { routeRegistrars = append(routeRegistrars, registerDashboard) }

// registerDashboard adds GET /api/dashboard where the terminals are, as it shows what they run, the
// transcripts and the workspaces. The caches live with the route, so each server (and each test
// server) has its own.
func registerDashboard(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	mux.HandleFunc("GET /api/dashboard", newDashboard(s).handle)
}

// dashboard builds the payload, keeping parsed files between polls. mu serializes the builds, which
// share the caches; a payload shares nothing a later build changes.
type dashboard struct {
	srv       *server
	panes     func(ctx context.Context, socket string) ([]tmuxPane, error)
	screen    func(ctx context.Context, socket, paneID string) (string, error)       // a pane's screen (screenCapture)
	started   func(ctx context.Context, pids []int, now time.Time) map[int]time.Time // when processes started
	retag     func(session, id string) error                                         // claudeTaggerOf's unless set
	hostTable func(ctx context.Context) (string, error)                              // the ps table sessionHost is read from

	mu          sync.Mutex
	registry    claudeRegistry
	transcripts transcripts
	ledger      ledger
	hosts       hostCache
	tmuxErr     string // the last tmux error logged
	retagErr    string // the last retag error logged
}

func newDashboard(s *server) *dashboard {
	d := &dashboard{srv: s, panes: listTmuxPanes, screen: captureTmuxPane, hostTable: psHostTable}
	d.started = d.registry.startTimes
	return d
}

func (d *dashboard) handle(w http.ResponseWriter, r *http.Request) {
	days := dashDays
	if v := r.FormValue("days"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || n > dashMaxDays {
			httpErr(w, http.StatusBadRequest, errors.New("bad days"))
			return
		}
		days = n
	}
	ctx, cancel := context.WithTimeout(r.Context(), dashTimeout)
	defer cancel()
	d.mu.Lock()
	payload := d.build(ctx, time.Now(), days)
	d.mu.Unlock()
	writeJSON(w, payload)
}

// dashBuild is one build's view of the sources.
type dashBuild struct {
	*dashboard
	ctx        context.Context
	now        time.Time
	socket     string
	spacesDir  string
	ticketsDir string
	projects   map[string]string    // project path -> id
	registered map[string]string    // session id -> ticket key, from the ledger's sessions/ dir
	ledgerKeys map[string]string    // the same from both the ticket files and sessions/
	known      map[string]bool      // ticket keys of the ledger and the spaces dir
	hooks      map[string]hookState // by ticket key
	tag        func(session, id string) error
	launches   map[int]time.Time // when the process of a pane whose claude has not registered started, by pid
	noted      map[string]bool   // merged tickets listed whatever their age: those a refresh could not close out
	workflow   workflow          // the Jira workflow, by which tickets are in step with their issues
	env        string            // the dev env's name; "" without one
}

func (d *dashboard) build(ctx context.Context, now time.Time, days int) *dashPayload {
	cfg := d.srv.cfg
	b := &dashBuild{dashboard: d, ctx: ctx, now: now, socket: cfg.tmuxSocket(),
		spacesDir: filepath.Clean(cfg.spacesDir()), ticketsDir: cfg.ticketsDir(), projects: d.projectPaths(),
		ledgerKeys: map[string]string{}, known: map[string]bool{}, hooks: map[string]hookState{}, tag: d.retag, workflow: cfg.jiraWorkflow()}
	if env := cfg.devEnv(); env != nil {
		b.env = env.Name
	}
	if b.tag == nil {
		b.tag = claudeTaggerOf(d.srv)
	}
	tickets := d.ledger.read(b.ticketsDir)
	for _, t := range tickets {
		b.known[t.Key] = true
		for id := range t.Sessions {
			b.ledgerKeys[id] = t.Key
		}
	}
	b.registered = d.ledger.registered(b.ticketsDir)
	maps.Copy(b.ledgerKeys, b.registered) // the latest `ticket start --session` wins
	out := &dashPayload{GeneratedAt: rfc3339(now), Spaces: b.spaces()}
	d.transcripts.begin(cfg.claudeProjectsDir())
	procs := d.registry.live(ctx, cfg.claudeSessionsDir(), now)
	out.Sessions = b.sessions(procs, b.listPanes())
	if marks := sessionMarksOf(d.srv); marks != nil {
		out.SessionBoard = marks.sync(out.Sessions, b.tmuxErr == "", now)
	}
	if b.env != "" {
		out.DevEnv = d.ledger.devEnv(b.ticketsDir, b.env, now, liveTicketsOf(procs, b.registered, tickets, b.spacesDir, cfg.clonesDir()))
	}
	ext := ticketExtrasOf(d.srv)
	if ext != nil {
		b.noted = ext.autoCleanKeys()
		ext.setJira(tickets)
	}
	out.Tickets, out.DoneOlder = b.tickets(tickets, out.Sessions, out.DevEnv, days)
	if out.DevEnv != nil && out.DevEnv.Lock != nil {
		out.DevEnv.Lock.Session = devEnvHolderOf(holderSessions(out.Sessions, out.Tickets, out.DevEnv.Lock.Ticket), out.DevEnv.Lock.Ticket)
	}
	if rv := reviewsOf(d.srv); rv != nil {
		for _, t := range out.Tickets {
			if t.Space.Path != "" {
				t.Review = rv.summary(t.Space.Path)
			}
		}
	}
	if wn := walkNotesOf(d.srv); wn != nil {
		for _, t := range out.Tickets {
			if t.Status == statusAwaitingReview && t.Space.ProjectID != "" {
				t.Walkthrough = wn.note(t.Space.ProjectID)
			}
		}
	}
	out.CleaningUp = []string{}
	if ext != nil {
		out.Refresh = ext.refreshState()
		out.CleaningUp = ext.cleaningUp()
		out.RefreshEvery = int(cfg.refreshEvery() / time.Second)
		out.JiraTeam = cfg.jiraTeam() != ""
		ext.setLocal(ctx, out.Tickets)
		ext.setAutoClean(out.Tickets)
		ext.setJiraMerges(out.Tickets)
		out.Todo = ext.todo(tickets, out.Tickets)
		out.Epics = ext.epics(tickets, out.Tickets, out.Todo)
		out.Untracked = untrackedIn(out.Todo, out.Epics, b.workflow)
		if notices := ext.devEnvNotices(); len(notices) > 0 && b.env != "" {
			if out.DevEnv == nil {
				out.DevEnv = &devEnvState{Queue: []devEnvWaiter{}}
			}
			out.DevEnv.Notices = notices
		}
	}
	d.transcripts.end()
	d.ledger.sweep()
	return out
}

// projectPaths maps the paths of the projects to their ids. It reads s.projects directly; s.project()
// would start indexing.
func (d *dashboard) projectPaths() map[string]string {
	d.srv.mu.Lock()
	defer d.srv.mu.Unlock()
	paths := make(map[string]string, len(d.srv.projects))
	for id, p := range d.srv.projects {
		paths[p.cfg.Path] = id
	}
	return paths
}

// spaces lists the ticket workspaces, <spaces dir>/<KEY>.
func (b *dashBuild) spaces() []dashSpace {
	out := []dashSpace{}
	ents, _ := os.ReadDir(b.spacesDir)
	for _, e := range ents {
		path := filepath.Join(b.spacesDir, e.Name())
		if fi, err := os.Stat(path); err != nil || !fi.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		b.known[e.Name()] = true
		out = append(out, dashSpace{Key: e.Name(), Path: path, ProjectID: b.projects[path]})
	}
	return out
}

// listPanes lists the tmux panes, logging a failure when it starts rather than on every poll.
func (b *dashBuild) listPanes() []tmuxPane {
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
func (b *dashBuild) sessions(procs []claudeProc, panes []tmuxPane) []*dashSession {
	procs, panes = withoutRemoteControl(procs, panes, b.registry.parent)
	paneOf := joinPanes(procs, panes, b.registry.parent)
	var outside []*claudeProc
	for i := range procs {
		if paneOf[i] == nil {
			outside = append(outside, &procs[i])
		}
	}
	hosts := b.hosts.of(b.ctx, outside, b.now, b.hostTable)
	covered, ids := map[string]bool{}, map[string]bool{}
	out := []*dashSession{}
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
	rest := slices.DeleteFunc(panesBySession(panes), func(p *tmuxPane) bool { return covered[p.Session] })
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

// joinPanes finds each process's pane, by the strongest evidence first: the pane Claude records in
// its tmux field, the pane's process being claude itself or its parent (a shell), and last the
// transcript id Workbench tagged a Claude session with. parent gives a process's parent pid.
func joinPanes(procs []claudeProc, panes []tmuxPane, parent func(int) int) []*tmuxPane {
	rounds := []func(p *claudeProc, t *tmuxPane) bool{
		func(p *claudeProc, t *tmuxPane) bool {
			session, paneID, ok := tmuxPaneOf(p.Tmux)
			return ok && t.Session == session && t.PaneID == paneID
		},
		func(p *claudeProc, t *tmuxPane) bool { return t.PanePID == p.PID },
		func(p *claudeProc, t *tmuxPane) bool {
			pp := parent(p.PID)
			return pp > 1 && t.PanePID == pp
		},
		func(p *claudeProc, t *tmuxPane) bool {
			return !t.Dead && paneAgent(t) == "claude" && t.ClaudeSession != "" && t.ClaudeSession == p.SessionID
		},
	}
	out := make([]*tmuxPane, len(procs))
	taken := map[*tmuxPane]bool{}
	for _, same := range rounds {
		for i := range procs {
			for j := range panes {
				if t := &panes[j]; out[i] == nil && !taken[t] && same(&procs[i], t) {
					out[i], taken[t] = t, true
				}
			}
		}
	}
	return out
}

// retag points a Workbench Claude pane's @cb_claude_session at the conversation its claude is on
// now, which /clear and an in-app /resume change, so Resume continues that one. Only the pane's own
// process counts, as a claude started inside it (by a tool, say) is another conversation, and only
// the active pane, the one the session's tags describe. tmux runs only when the two differ.
func (b *dashBuild) retag(p *claudeProc, pane *tmuxPane) {
	if b.tag == nil || p.SessionID == "" || p.SessionID == pane.ClaudeSession || p.PID != pane.PanePID ||
		!pane.active || paneAgent(pane) != "claude" {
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
func (b *dashBuild) launchTimes(panes []*tmuxPane) map[int]time.Time {
	var pids []int
	for _, p := range panes {
		if !p.Dead && p.PanePID > 1 && paneAgent(p) == "claude" {
			pids = append(pids, p.PanePID)
		}
	}
	return b.started(b.ctx, pids, b.now)
}

// panesBySession picks one pane per tmux session: the active pane of its active window.
func panesBySession(panes []tmuxPane) []*tmuxPane {
	var out []*tmuxPane
	at := map[string]int{}
	for i := range panes {
		p := &panes[i]
		if j, ok := at[p.Session]; !ok {
			at[p.Session] = len(out)
			out = append(out, p)
		} else if p.active && !out[j].active {
			out[j] = p
		}
	}
	return out
}

// liveSession is a live Claude process, in its pane of the terminals or elsewhere. Its state is the
// registry's, or its screen's where the registry's entry is stale (shown), since its transcript's
// last turn then.
func (b *dashBuild) liveSession(p *claudeProc, pane *tmuxPane) *dashSession {
	ti := b.transcripts.info(b.transcripts.path(p.SessionID))
	shown := b.shown(p, pane, ti)
	s := &dashSession{ID: p.SessionID, RuntimeID: runtimeOf(ti, p.SessionID), Agent: "claude", PID: p.PID,
		Name: p.Name, CWD: p.CWD, Kind: p.Kind, Status: p.Status, Version: p.Version, Transcript: ti, Tmux: pane}
	if shown.Status == claudeWaiting {
		s.WaitingFor = shown.WaitingFor
	}
	b.assign(s)
	s.State, s.Detail = claudeState(shown, ti, b.hook(s.Ticket).Checking)
	since := msTime(cmp.Or(p.StatusUpdatedAt, p.UpdatedAt))
	if shown.Status != p.Status && ti != nil && ti.TurnAt != "" {
		since = parseRFC3339(ti.TurnAt)
	}
	s.setTimes(since, ti)
	if pane != nil {
		s.Attach = attachHint(b.socket, pane.Session)
	}
	return s
}

// shown is a live claude's registry entry with the status the screen of its own pane shows, where the
// entry is stale by its transcript ti (staleStatus, claudeScreens.shownStatus); a screen read is used
// again for screenKept. Waiting by its screen alone, it waits for what only the terminal shows.
func (b *dashBuild) shown(p *claudeProc, pane *tmuxPane, ti *transcriptInfo) *claudeProc {
	if pane == nil || !ownPane(p, pane, b.registry.parent) || !staleStatus(p, b.now, func() *transcriptInfo { return ti }) {
		return p
	}
	screens := screensOf(b.srv)
	shown := screens.read(pane, b.now, screenReader{capture: b.captureScreen, maxAge: screenKept})
	status := screens.shownStatus(p, pane, shown, b.now)
	if status == p.Status {
		return p
	}
	q := *p
	q.Status, q.WaitingFor = status, ""
	if status == claudeWaiting {
		q.WaitingFor = detailCheckTerminal
	}
	return &q
}

func (b *dashBuild) captureScreen(pane *tmuxPane) (string, error) {
	return b.screen(b.ctx, pane.Socket, pane.PaneID)
}

// paneSession is a tmux session with no live Claude process in it. Resume is offered only for a
// conversation with a transcript: a claude quit before its first prompt left none to resume.
func (b *dashBuild) paneSession(pane *tmuxPane) *dashSession {
	s := &dashSession{ID: "tmux:" + pane.Session, Agent: paneAgent(pane), Name: pane.Session,
		CWD: pane.CWD, Tmux: pane, Attach: attachHint(b.socket, pane.Session)}
	var ti *transcriptInfo
	if s.Agent == "claude" && pane.ClaudeSession != "" {
		s.ID = pane.ClaudeSession
		ti = b.transcripts.info(b.transcripts.path(pane.ClaudeSession))
		s.Transcript, s.RuntimeID = ti, runtimeOf(ti, s.ID)
		if pane.Dead && ti != nil {
			s.Resume = "claude --resume " + pane.ClaudeSession
			s.CWD = cmp.Or(s.CWD, ti.CWD) // a dead pane has no current path: where claude --resume finds the conversation
		}
	}
	b.assign(s)
	launched, ok := b.launches[pane.PanePID]
	if !ok {
		launched = secTime(pane.Created)
	}
	s.State, s.Detail = paneState(pane, ti, b.now, launched)
	since := secTime(pane.Activity)
	switch {
	case pane.Dead:
		since = secTime(pane.DeadTime)
	case s.State == dashStarting || s.Detail == detailCheckTerminal:
		since = launched
	case ti != nil && ti.TurnAt != "":
		since = parseRFC3339(ti.TurnAt)
	}
	s.setTimes(since, ti)
	return s
}

func (s *dashSession) setTimes(since time.Time, ti *transcriptInfo) {
	s.Since, s.lastActive = rfc3339(since), since
	if ti != nil && ti.mtime.After(s.lastActive) {
		s.lastActive = ti.mtime
	}
	s.LastActive = rfc3339(s.lastActive)
}

// claudeState folds a live process's registry entry (on the board, with the status its screen shows
// where the entry is stale: dashBuild.shown) and transcript into a state. The entry's status is
// authoritative; the transcript and the ticket hook only say why a busy session is busy.
func claudeState(p *claudeProc, ti *transcriptInfo, checking bool) (state, detail string) {
	switch p.Status {
	case claudeWaiting:
		return dashWaiting, cmp.Or(p.WaitingFor, "needs input")
	case claudeShell:
		return dashIdle, "background shell"
	case claudeIdle:
		if ti != nil && ti.Turn == turnInterrupted {
			return dashIdle, "interrupted"
		}
		return dashIdle, "your turn"
	case claudeBusy:
		return dashWorking, busyDetail(ti, checking)
	}
	return dashWorking, p.Status
}

// busyDetail says why a busy session is busy. Claude stays busy after its turn ends while background
// workflows or agents run, or the Stop hook, which only the transcript and the hook state tell apart.
func busyDetail(ti *transcriptInfo, checking bool) string {
	if ti == nil {
		return ""
	}
	switch ti.Turn {
	case turnEnded:
		if bg := backgroundWork(ti.PendingWorkflows, ti.PendingAgents); bg != "" {
			return "background: " + bg
		}
		if checking {
			return "ticket check running"
		}
		return "stop hook or background task"
	case turnTool, turnAsking:
		return "running " + cmp.Or(ti.PendingTool, "a tool")
	}
	return "responding"
}

// paneState is the state of a tmux session with no live Claude process: an exited or starting Claude
// (or one too old for the registry, read from its transcript), codex or a shell. A claude launched
// over launchWait ago that has not registered waits at a prompt of its own.
func paneState(pane *tmuxPane, ti *transcriptInfo, now, launched time.Time) (state, detail string) {
	agent := paneAgent(pane)
	switch {
	case pane.Dead:
		return dashExited, deadDetail(pane)
	case agent == "claude" && !launched.IsZero() && now.Sub(launched) > launchWait:
		return dashWaiting, detailCheckTerminal
	case agent == "claude" && (ti == nil || ti.Turn == ""):
		return dashStarting, "launching"
	case agent == "claude":
		return transcriptOnlyState(ti)
	case agent == "codex" && now.Sub(secTime(pane.Activity)) < quietOutput:
		return dashWorking, "output"
	case agent == "codex":
		return dashIdle, "no recent output"
	case dashShells[strings.TrimPrefix(pane.Command, "-")]:
		return dashIdle, "shell"
	}
	return dashWorking, "running " + pane.Command
}

// paneAgent is what Workbench started in a pane, by its tags: claude (a ticket session runs claude),
// codex or shell.
func paneAgent(p *tmuxPane) string {
	switch {
	case p.Kind == "claude" || p.Kind == "ticket" || p.Kind == "" && p.Role == "ticket":
		return "claude"
	case p.Kind == "":
		return "shell"
	}
	return p.Kind
}

// transcriptOnlyState reads a state off the transcript alone. A tool_use without a result can also
// be an open permission prompt; only the registry can tell.
func transcriptOnlyState(ti *transcriptInfo) (state, detail string) {
	switch ti.Turn {
	case turnAsking:
		return dashWaiting, "input needed"
	case turnEnded:
		return dashIdle, "your turn"
	case turnInterrupted:
		return dashIdle, "interrupted"
	case turnTool:
		return dashWorking, "running " + ti.PendingTool
	}
	return dashWorking, "responding"
}

func deadDetail(pane *tmuxPane) string {
	switch {
	case pane.DeadSignal != nil:
		return fmt.Sprintf("signal %d", *pane.DeadSignal)
	case pane.DeadStatus != nil:
		return fmt.Sprintf("exit %d", *pane.DeadStatus)
	}
	return "exited"
}

// backgroundWork describes the work a turn left running, e.g. "2 workflows, 1 agent".
func backgroundWork(workflows, agents int) string {
	var parts []string
	if workflows > 0 {
		parts = append(parts, countNoun(workflows, "workflow"))
	}
	if agents > 0 {
		parts = append(parts, countNoun(agents, "agent"))
	}
	return strings.Join(parts, ", ")
}

func countNoun(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// assign names the session's ticket and workspace.
func (b *dashBuild) assign(s *dashSession) {
	s.Ticket, s.TicketFrom = b.ticketOf(s)
	s.Workspace = b.workspaceOf(s)
}

// ticketOf names a session's ticket: registered in the ledger (under the transcript id or the
// process's own), tagged on its tmux session, or inferred from a ticket workspace or worktree in its
// paths or a known ticket key in its title.
func (b *dashBuild) ticketOf(s *dashSession) (key, from string) {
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
		for _, k := range dashKeyRe.FindAllString(s.Transcript.Title, -1) {
			if b.known[k] {
				return k, "inferred"
			}
		}
	}
	return "", ""
}

// keyInPath finds a known ticket key as a space (<spaces dir>/<KEY>, or a group of its stack:
// stackTicketPath) or a worktree (.claude/worktrees/<KEY>) in path.
func (b *dashBuild) keyInPath(path string) string {
	if rel, ok := strings.CutPrefix(stackTicketPath(b.spacesDir, path), b.spacesDir+string(filepath.Separator)); ok {
		if k, _, _ := strings.Cut(rel, string(filepath.Separator)); b.known[k] {
			return k
		}
	}
	if m := dashWorktreeRe.FindStringSubmatch(path); m != nil && b.known[m[1]] {
		return m[1]
	}
	return ""
}

// workspaceOf is the workspace a session works for: the one Workbench tagged it with, its ticket's
// space (which the ticket session creates, so it may not exist yet), or the project holding its cwd.
func (b *dashBuild) workspaceOf(s *dashSession) string {
	if s.Tmux != nil && s.Tmux.Workspace != "" {
		return s.Tmux.Workspace
	}
	if s.Ticket != "" && safeKey(s.Ticket) {
		return filepath.Join(b.spacesDir, s.Ticket)
	}
	best := ""
	for path := range b.projects {
		if (s.CWD == path || strings.HasPrefix(s.CWD, path+string(filepath.Separator))) && len(path) > len(best) {
			best = path
		}
	}
	return best
}

func (b *dashBuild) hook(key string) hookState {
	if key == "" {
		return hookState{}
	}
	h, ok := b.hooks[key]
	if !ok {
		h = b.ledger.hook(b.ticketsDir, key, b.now)
		b.hooks[key] = h
	}
	return h
}

func sortSessions(ss []*dashSession) {
	slices.SortStableFunc(ss, func(x, y *dashSession) int {
		return cmp.Or(cmp.Compare(dashRank[x.State], dashRank[y.State]), y.lastActive.Compare(x.lastActive),
			cmp.Compare(x.ID, y.ID))
	})
}

// ---- tickets ----

// tickets lists the ledger's tickets, finished ones only when completed within days or with no
// completed date (like `ticket board`) and merged ones a refresh could not close out whatever their
// age, plus the tickets Workbench started a session for before the ticket tool registered them. It
// also counts the tickets in status done that it left out as completed earlier, which a wider days
// would list: the board's Done lane tells of them.
func (b *dashBuild) tickets(ledger []ledgerTicket, sessions []*dashSession, devEnv *devEnvState, days int) ([]*dashTicket, int) {
	cutoff := dashCutoff(b.now, days)
	live := map[string][]*dashSession{}
	for _, s := range sessions {
		if s.Ticket != "" {
			live[s.Ticket] = append(live[s.Ticket], s)
		}
	}
	out := []*dashTicket{}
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
		if !inLedger[key] && slices.ContainsFunc(ss, func(s *dashSession) bool { return s.TicketFrom == "tmux" }) {
			out = append(out, b.startingTicket(key, ss))
		}
	}
	slices.SortFunc(out, func(x, y *dashTicket) int {
		return cmp.Or(y.lastActivity.Compare(x.lastActivity), cmp.Compare(x.Key, y.Key))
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
func dashListed(t ledgerTicket, cutoff string, noted map[string]bool) bool {
	return ticketColumn(t.Status) != "done" || t.Completed == nil || *t.Completed >= cutoff || t.Status == statusMerged && noted[t.Key]
}

func (b *dashBuild) ticketView(t ledgerTicket, live []*dashSession, devEnv *devEnvState) *dashTicket {
	v := &dashTicket{Key: t.Key, Title: t.Title, NoTicket: isNoTicketKey(t.Key), Status: t.Status, Column: boardColumn(t, b.workflow),
		Started: t.Started, Updated: t.Updated, Completed: t.Completed, Next: t.Next, Notes: t.Notes,
		CI: t.CI, Refreshed: t.Refreshed, Space: b.space(t.Key), Hook: b.hook(t.Key)}
	if !v.NoTicket { // an nt- key's jira field points at its brief, and Jira knows nothing of it
		v.Jira, v.Mismatch = t.JiraSync, jiraMismatch(t, b.workflow)
		if strings.HasPrefix(t.Jira, "http") {
			v.JiraURL = &t.Jira
		}
	}
	if v.Title == "" && v.Jira != nil {
		v.Title = v.Jira.Summary
	}
	v.Repos = b.repos(t, v.Space.Path)
	v.Deploy, v.DevEnvLock = deployOf(t, devEnv, b.env)
	v.DevEnvQueue, v.DevEnvParked = devEnv.place(t.Key), devEnv.parked(t.Key)
	v.Sandbox = sandboxOf(t)
	v.Sessions = b.ticketSessions(t, live)
	v.lastActivity = parseRFC3339(t.Updated)
	for _, ls := range t.Sessions {
		v.lastActivity = laterOf(v.lastActivity, parseRFC3339(ls.LastActive))
	}
	b.finishTicket(v)
	return v
}

// startingTicket stands in for a ticket whose session Workbench launched: the ticket tool creates
// the ledger entry once it runs. It is starting while a session of it runs.
func (b *dashBuild) startingTicket(key string, live []*dashSession) *dashTicket {
	status := ticketSessionExited
	if slices.ContainsFunc(live, func(s *dashSession) bool { return s.State != dashExited }) {
		status = ticketStarting
	}
	v := &dashTicket{Key: key, NoTicket: isNoTicketKey(key), Status: status, Column: "in-progress", Repos: []dashRepo{},
		Space: b.space(key), Hook: b.hook(key), Sessions: slices.Clone(live)}
	sortSessions(v.Sessions)
	b.finishTicket(v)
	return v
}

// finishTicket adds the sessions' activity and the flags.
func (b *dashBuild) finishTicket(v *dashTicket) {
	for _, s := range v.Sessions {
		v.lastActivity = laterOf(v.lastActivity, s.lastActive)
	}
	v.LastActivity = rfc3339(v.lastActivity)
	finished := finishedColumn(v.Column)
	v.Flags = []string{}
	flag := func(on bool, name string) {
		if on {
			v.Flags = append(v.Flags, name)
		}
	}
	flag(slices.ContainsFunc(v.Sessions, func(s *dashSession) bool { return s.State == dashWaiting }), "needs-you")
	flag(!finished && ciRed(v), "ci-red")
	flag(v.Column == "in-review" && !v.lastActivity.IsZero() && b.now.Sub(v.lastActivity) > reviewStale, "review-stale")
	flag(v.Mismatch != "", "jira-mismatch")
	flag(!finished && v.Hook.BlockedAt != nil, "hook-blocked")
	flag(finished && (v.Space.Exists || slices.ContainsFunc(v.Repos, leftoverWorktree)), "cleanup")
}

// ticketSessions are the ticket's live sessions and, exited, the other sessions the ledger
// registered (in its ticket file or sessions/).
func (b *dashBuild) ticketSessions(t ledgerTicket, live []*dashSession) []*dashSession {
	out := slices.Clone(live)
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
	var exited []*dashSession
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

func (b *dashBuild) exitedSession(id string, t ledgerTicket) *dashSession {
	s := &dashSession{ID: id, Agent: "claude", Ticket: t.Key, TicketFrom: "ledger", State: dashExited,
		Detail: "process gone", Workspace: filepath.Join(b.spacesDir, t.Key)}
	last := parseRFC3339(t.Sessions[id].LastActive)
	if ti := b.transcripts.info(b.transcripts.path(id)); ti != nil {
		s.Transcript, s.RuntimeID, s.Resume = ti, runtimeOf(ti, id), "claude --resume "+id
		s.CWD = ti.CWD // where `claude --resume` finds the conversation
		last = laterOf(last, ti.mtime)
	} else {
		s.Detail = "no transcript"
	}
	s.Since, s.LastActive, s.lastActive = rfc3339(last), rfc3339(last), last
	return s
}

func (b *dashBuild) space(key string) dashTicketSpace {
	if !safeKey(key) {
		return dashTicketSpace{}
	}
	path := filepath.Join(b.spacesDir, key)
	sp := dashTicketSpace{Path: path, ProjectID: b.projects[path]}
	ents, err := os.ReadDir(path)
	sp.Exists = err == nil
	for _, e := range ents {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") && e.Name() != b.srv.cfg.spaceDocsFolder() {
			sp.Repos = append(sp.Repos, e.Name())
		}
	}
	return sp
}

func (b *dashBuild) repos(t ledgerTicket, space string) []dashRepo {
	out := []dashRepo{}
	for _, name := range slices.Sorted(maps.Keys(t.Repos)) {
		r := t.Repos[name]
		wt := expandHome(r.Worktree)
		v := dashRepo{Name: name, Branch: r.Branch, Worktree: r.Worktree, Commit: r.Commit,
			InSpace: wt != "" && strings.HasPrefix(wt, space+string(filepath.Separator))}
		if fi, err := os.Stat(wt); wt != "" && err == nil && fi.IsDir() {
			v.WorktreeExists = true
		}
		if r.PR != "" {
			v.PR = &dashPR{URL: r.PR, Number: prNumber(r.PR), State: r.State, CI: r.CI, MergedAt: r.MergedAt}
		}
		out = append(out, v)
	}
	return out
}

// deployOf is the ticket's last deploy to the dev env named env and whether it still runs there, and
// the state of its hold on the env's lock when it holds it.
func deployOf(t ledgerTicket, devEnv *devEnvState, env string) (*dashDeploy, string) {
	var dep *dashDeploy
	onDevEnv := devEnv != nil && devEnv.Deployed != nil && devEnv.Deployed.Ticket == t.Key
	switch d := t.Deploy[env]; {
	case env != "" && d != nil:
		dep = &dashDeploy{Apps: d.Apps, At: d.At, OnDevEnv: onDevEnv}
	case onDevEnv:
		dep = &dashDeploy{Apps: devEnv.Deployed.Apps, At: devEnv.Deployed.At, OnDevEnv: true}
	}
	if dep != nil && dep.Apps == nil {
		dep.Apps = []string{}
	}
	lock := ""
	if devEnv != nil && devEnv.Lock != nil && devEnv.Lock.Ticket == t.Key {
		lock = devEnv.Lock.hold()
	}
	return dep, lock
}

// sandboxOf is the ticket's sandbox for the board, nil without one.
func sandboxOf(t ledgerTicket) *dashSandbox {
	s := t.Sandbox
	if s == nil || s.ID == "" {
		return nil
	}
	v := &dashSandbox{ID: s.ID, State: s.State, Expires: s.Expires, Label: s.Label, Deployed: []dashSandboxDeploy{}}
	if u, err := url.Parse(s.ConsoleURL); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
		v.URL = s.ConsoleURL
	}
	for _, app := range slices.Sorted(maps.Keys(s.Deployed)) {
		d := s.Deployed[app]
		v.Deployed = append(v.Deployed, dashSandboxDeploy{App: app, Commit: d.Commit, At: d.At})
	}
	return v
}

// devEnvHolderOf is how the Claude session of key, the ticket holding the dev env's lock, stands among its
// sessions: its own session before its others (in the terminals, the one tagged as its own, ownsTicket;
// outside them, the one the ledger registered to it, which works the ticket), then the most
// urgent state, then the latest active; gone when the ticket has no live claude, since its last one
// ended, as far as its exited sessions tell.
func devEnvHolderOf(sessions []*dashSession, key string) *devEnvHolder {
	own := func(s *dashSession) bool {
		if s.Tmux != nil {
			return ownsTicket(key, s.Tmux.Session, s.Tmux.Kind, s.Tmux.Role, s.Tmux.Ticket)
		}
		return s.TicketFrom == "ledger"
	}
	var best *dashSession
	better := func(s *dashSession) bool {
		switch {
		case best == nil:
			return true
		case own(s) != own(best):
			return own(s)
		case s.State != best.State:
			return dashRank[s.State] < dashRank[best.State]
		}
		return s.lastActive.After(best.lastActive)
	}
	var ended time.Time
	for _, s := range sessions {
		switch {
		case s.Ticket != key || s.Agent != "claude":
		case s.State == dashExited:
			ended = laterOf(ended, parseRFC3339(s.Since))
		case better(s):
			best = s
		}
	}
	if best == nil {
		h := &devEnvHolder{State: holderGone}
		if !ended.IsZero() {
			h.Since = rfc3339(ended)
		}
		return h
	}
	h := &devEnvHolder{State: best.State, Detail: best.Detail, Since: best.Since, ID: best.ID, Name: best.Name}
	if best.Tmux != nil {
		h.Name, h.Tmux = best.Tmux.Session, best.Tmux.Session
	}
	return h
}

// holderSessions are the sessions of key, the ticket holding the dev env's lock: those of its card, the
// exited ones the ledger registered to it too, else the board's.
func holderSessions(sessions []*dashSession, tickets []*dashTicket, key string) []*dashSession {
	if i := slices.IndexFunc(tickets, func(t *dashTicket) bool { return t.Key == key }); i >= 0 {
		return tickets[i].Sessions
	}
	return sessions
}

// ciRed reports failing checks on the ticket or on one of its PRs that is still open.
func ciRed(v *dashTicket) bool {
	return v.CI == "red" || slices.ContainsFunc(v.Repos, func(r dashRepo) bool {
		return r.PR != nil && r.PR.CI == "red" && r.PR.State != "MERGED" && r.PR.State != "CLOSED"
	})
}

// finishedColumn reports the board columns of the finished tickets, merged or done: done, and the
// staged lane's.
func finishedColumn(column string) bool { return column == "done" || column == columnStaging }

// leftoverWorktree reports an old-style worktree (<repo>/.claude/worktrees/<name>) still on disk.
func leftoverWorktree(r dashRepo) bool {
	return r.WorktreeExists && strings.Contains(r.Worktree, "/.claude/worktrees/")
}

func prNumber(url string) int {
	url = strings.TrimRight(url, "/")
	n, _ := strconv.Atoi(url[strings.LastIndexByte(url, '/')+1:])
	return n
}

// ---- tmux ----

// tmuxPaneFields are read for every pane, joined by \x1f, which tmux prints raw and strips from pane
// titles.
var tmuxPaneFields = []string{"session_name", "pane_id", "pane_pid", "pane_current_command",
	"pane_current_path", "pane_title", "pane_dead", "pane_dead_status", "pane_dead_signal", "pane_dead_time",
	"window_bell_flag", "window_activity", "session_attached", "session_created", "window_active", "pane_active",
	"@cb_workspace", "@cb_ticket", "@cb_kind", "@cb_role", "@cb_claude_session"}

// listTmuxPanes lists every pane of the tmux server on socket with one list-panes call; no server
// means no panes. It never starts a server. -u keeps tmux from replacing non-ASCII in titles with '_'
// when the locale is not UTF-8, as under launchd.
func listTmuxPanes(ctx context.Context, socket string) ([]tmuxPane, error) {
	format := "#{" + strings.Join(tmuxPaneFields, "}\x1f#{") + "}"
	cmd := tmuxClientCmd(ctx, socket, "list-panes", "-a", "-F", format)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if strings.Contains(msg, "no server running") || strings.Contains(msg, "error connecting to") {
			return nil, nil
		}
		return nil, fmt.Errorf("tmux list-panes: %w: %s", err, msg)
	}
	return parseTmuxPanes(socket, string(out)), nil
}

// captureTmuxPane reads the screen of a pane of the tmux server on socket (screenCapture).
func captureTmuxPane(ctx context.Context, socket, paneID string) (string, error) {
	cmd := tmuxClientCmd(ctx, socket, screenCapture(paneID)...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("tmux capture-pane: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}

// tmuxClientCmd is the tmux command args for the server on socket, with -u and tmuxClientEnv. It runs
// the terminals' tmux (findTmux), which a PATH without Homebrew's, as launchd's may be, still finds;
// with none found, a bare tmux, which fails as a missing tmux does.
func tmuxClientCmd(ctx context.Context, socket string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, cmp.Or(findTmux(), "tmux"), append([]string{"-u", "-L", socket}, args...)...)
	cmd.Env = tmuxClientEnv()
	return cmd
}

// tmuxClientEnv is the environment minus TMUX*, so a Workbench started inside tmux still finds the
// socket by its -L name in the default socket dir, where the terminals' server lives.
func tmuxClientEnv() []string {
	return slices.DeleteFunc(os.Environ(), func(kv string) bool { return strings.HasPrefix(kv, "TMUX") })
}

func parseTmuxPanes(socket, out string) []tmuxPane {
	var panes []tmuxPane
	for line := range strings.SplitSeq(out, "\n") {
		vals := strings.Split(line, "\x1f")
		if len(vals) != len(tmuxPaneFields) {
			continue
		}
		f := map[string]string{}
		for i, name := range tmuxPaneFields {
			f[name] = vals[i]
		}
		p := tmuxPane{Socket: socket, Session: f["session_name"], PaneID: f["pane_id"], Workspace: f["@cb_workspace"],
			Ticket: f["@cb_ticket"], Kind: f["@cb_kind"], Role: f["@cb_role"], ClaudeSession: f["@cb_claude_session"],
			Command: f["pane_current_command"], CWD: f["pane_current_path"], Title: f["pane_title"],
			Dead: f["pane_dead"] == "1", Bell: f["window_bell_flag"] == "1",
			active: f["window_active"] == "1" && f["pane_active"] == "1"}
		p.PanePID, _ = strconv.Atoi(f["pane_pid"])
		p.Activity, _ = strconv.ParseInt(f["window_activity"], 10, 64)
		p.Attached, _ = strconv.Atoi(f["session_attached"])
		p.Created, _ = strconv.ParseInt(f["session_created"], 10, 64)
		if p.Dead {
			p.DeadStatus, p.DeadSignal = atoiPtr(f["pane_dead_status"]), atoiPtr(f["pane_dead_signal"])
			p.DeadTime, _ = strconv.ParseInt(f["pane_dead_time"], 10, 64)
		}
		panes = append(panes, p)
	}
	return panes
}

// attachHint is the command attaching a terminal to a tmux session, e.g. from iTerm.
func attachHint(socket, session string) string {
	return "tmux -L " + dashQuote(socket) + " attach -t " + dashQuote("="+session)
}

func dashQuote(s string) string {
	if dashShellSafe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// ---- helpers ----

// fileCache keeps the last good parse of small files other programs rewrite in place. An unchanged
// size and mtime reuse the parse; a file that fails to parse (caught mid-write) keeps its previous
// value until it parses again.
type fileCache[T any] struct {
	m map[string]*cachedFile[T]
}

type cachedFile[T any] struct {
	size  int64
	mtime time.Time
	val   T
	used  bool
}

func (c *fileCache[T]) load(path string, decode func([]byte) (T, error)) (T, bool) {
	var zero T
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() {
		delete(c.m, path)
		return zero, false
	}
	if c.m == nil {
		c.m = map[string]*cachedFile[T]{}
	}
	e := c.m[path]
	if e != nil && e.size == fi.Size() && e.mtime.Equal(fi.ModTime()) {
		e.used = true
		return e.val, true
	}
	data, err := os.ReadFile(path)
	if err == nil {
		var v T
		if v, err = decode(data); err == nil {
			c.m[path] = &cachedFile[T]{size: fi.Size(), mtime: fi.ModTime(), val: v, used: true}
			return v, true
		}
	}
	if e != nil {
		e.used = true
		return e.val, true
	}
	return zero, false
}

// sweep forgets the files not loaded since the last sweep.
func (c *fileCache[T]) sweep() {
	for path, e := range c.m {
		if !e.used {
			delete(c.m, path)
		}
		e.used = false
	}
}

// decodeLoose parses JSON into a T. A field of an unexpected type is left empty instead of failing
// the whole value, so a file written by a newer Claude or ticket CLI still reads.
func decodeLoose[T any](data []byte) (T, error) {
	var v T
	err := json.Unmarshal(data, &v)
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		err = nil
	}
	return v, err
}

func runtimeOf(ti *transcriptInfo, id string) string {
	if ti == nil || ti.RuntimeID == id {
		return ""
	}
	return ti.RuntimeID
}

func atoiPtr(s string) *int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return nil
	}
	return &n
}

func msTime(ms int64) time.Time {
	if ms <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}

func secTime(sec int64) time.Time {
	if sec <= 0 {
		return time.Time{}
	}
	return time.Unix(sec, 0)
}

func parseRFC3339(s string) time.Time {
	t, _ := time.Parse(time.RFC3339, s)
	return t
}

func rfc3339(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

func laterOf(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}
