package main

import (
	"strings"
	"time"
)

// tmuxPaneOf splits a registry tmux field, "<session>:@<window>.%<pane>". tmux keeps ':' and '.'
// out of session names.
func tmuxPaneOf(field string) (session, paneID string, ok bool) {
	session, rest, ok := strings.Cut(field, ":")
	if !ok || session == "" {
		return "", "", false
	}
	_, paneID, ok = strings.Cut(rest, ".")
	if !ok || len(paneID) < 2 || paneID[0] != '%' {
		return "", "", false
	}
	return session, paneID, true
}

// autoCleanNote is why the last refresh that tried could not close out a ticket, and when it tried.
type autoCleanNote struct {
	Blocked string `json:"blocked"`
	At      string `json:"at"`
}

type dashDeploy struct {
	Apps     []string `json:"apps"`
	At       string   `json:"at"`
	OnDevEnv bool     `json:"onDevEnv"`
}

type dashPR struct {
	URL      string  `json:"url"`
	Number   int     `json:"number"`
	State    string  `json:"state,omitempty"`
	CI       string  `json:"ci,omitempty"`
	MergedAt *string `json:"mergedAt,omitempty"`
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

func (s *dashSession) setTimes(since time.Time, ti *transcriptInfo) {
	s.Since, s.lastActive = rfc3339(since), since
	if ti != nil && ti.mtime.After(s.lastActive) {
		s.lastActive = ti.mtime
	}
	s.LastActive = rfc3339(s.lastActive)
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

type dashTicketSpace struct {
	Path      string   `json:"path"`
	Exists    bool     `json:"exists"`
	Repos     []string `json:"repos,omitempty"`
	ProjectID string   `json:"projectId,omitempty"`
}

type epicRef struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
}

// issueParent is the issue above a ticket or an issue in Jira (epics.go): its epic, or a sub-task's
// story or task, with the epic of that one.
type issueParent struct {
	Key     string   `json:"key"`
	Summary string   `json:"summary"`
	Type    string   `json:"type"` // its issue type's name
	Epic    *epicRef `json:"epic"` // the parent's own epic, when the parent is no epic; null for none
}

// jiraMergeNote is a merged ticket's merge note as the board shows it, with whether the next refresh
// tries its issue again.
type jiraMergeNote struct {
	mergeNote
	Retries bool `json:"retries"`
}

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

// sessionHost is where a session runs.
type sessionHost struct {
	App      string `json:"app"`                // GoLand, iTerm2, Terminal, VS Code, tmux, or the app bundle's name
	BundleID string `json:"bundleId,omitempty"` // the app's, which `open -b` brings to the front
	TTY      string `json:"tty,omitempty"`      // e.g. ttys003
	Kind     string `json:"kind"`               // jetbrains, iterm, terminal, vscode, tmux or other
	Focus    string `json:"focus"`              // exact, app or none
	Attach   string `json:"attach,omitempty"`   // in another tmux server: the command attaching a terminal to it

	itermSession string // the iTerm2 session's unique id, from ITERM_SESSION_ID
	tmuxSocket   string // the other tmux server's socket and the session's id there, from TMUX
	tmuxSession  string
}

// forProc is the host as a payload shows it for the live process p: a copy, with the command
// attaching a terminal to p's session when it runs in another tmux server.
func (h *sessionHost) forProc(p *claudeProc) *sessionHost {
	if h == nil {
		return nil
	}
	c := *h
	if c.Kind == hostTmux && c.tmuxSocket != "" {
		target := "$" + c.tmuxSession
		if session, _, ok := tmuxPaneOf(p.Tmux); ok {
			target = "=" + session
		}
		c.Attach = "tmux -S " + dashQuote(c.tmuxSocket) + " attach -t " + dashQuote(target)
	}
	return &c
}

// ticketLocal is what a ticket keeps on this machine for `ticket clean` to remove: its space, the
// worktrees of its repos that still exist (main checkouts excluded) and its local branches.
type ticketLocal struct {
	Space     bool     `json:"space"`
	Worktrees []string `json:"worktrees"`
	Branches  []string `json:"branches"` // repo:branch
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

// transcriptInfo is what the dashboard shows of a transcript. A changed file gets a new value, so a
// response can hold one without copying it.
type transcriptInfo struct {
	Path             string   `json:"path"`
	MTime            string   `json:"mtime"`
	TranscriptID     string   `json:"transcriptId"`
	RuntimeID        string   `json:"runtimeId,omitempty"` // the writing process's id; differs after --resume
	CWD              string   `json:"cwd,omitempty"`       // where claude ran, as its newest line says
	Title            string   `json:"title,omitempty"`
	LastPrompt       string   `json:"lastPrompt,omitempty"`
	PermissionMode   string   `json:"permissionMode,omitempty"`
	PRs              []string `json:"prs,omitempty"`
	Turn             string   `json:"turn,omitempty"`
	TurnAt           string   `json:"turnAt,omitempty"`
	PendingTool      string   `json:"pendingTool,omitempty"`
	PendingWorkflows int      `json:"pendingWorkflows,omitempty"` // still running when the turn ended
	PendingAgents    int      `json:"pendingAgents,omitempty"`    // background agents still running then
	LastText         string   `json:"lastText,omitempty"`

	mtime  time.Time
	closed bool // the last turn ended for good: Claude wrote its turn_duration, after its Stop hooks ran
}

const hostTmux = "tmux"
