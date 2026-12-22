package ledger

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// The ticket ledger, written by the ticket tool (ticket_cli): <KEY>.json per ticket; files named after
// the dev env (dev_env.name): <name>.json naming what was last deployed to it, <name>.lock who holds
// its lock and <name>.queue the tickets waiting for it; sessions/<session id> holding the ticket of
// each registered Claude session, and the ticket-check hook's state under .state/<KEY>. The tool
// rewrites most files in place (truncate, then write), so a read can catch one empty or half written;
// the last good parse stands in for it. It replaces the lock and its queue whole instead (a temporary
// file renamed), the lock first.

// hookTimeout is the ticket-check Stop hook's timeout: a check started longer ago was killed, leaving
// its started file behind.
const hookTimeout = 1500 * time.Second

// LockQueueGrace is the ticket tool's grace of a waiter: one in the queue that has not polled for this
// long has died, unless a revoke still keeps its place (kept) or its ticket has a live Claude session,
// and the tool drops it and never hands it the lock.
const LockQueueGrace = 180 * time.Second

// The states of the dev env's lock (DevEnvLock.State), and of a ticket's hold on it (DashTicket.DevEnvLock),
// which is pending while the lock waits for the waiter it was handed to.
const (
	LockActive  = "active"
	LockPending = "pending"
	LockExpired = "expired" // the next ticket command passes it on
)

// The ledger statuses, in the board's order.
const ()

// LedgerReviewPartial is a ticket's review while Workbench approved part of its change: the approval's
// draft-PR step sets it, then opens the draft PRs of that part, and `ticket board --refresh` leaves the
// status alone.
const LedgerReviewPartial = "partial"

type LedgerTicket struct {
	Key       string                   `json:"key"`
	Title     string                   `json:"title"`
	Jira      string                   `json:"jira"` // a browse URL, or free text
	Status    string                   `json:"status"`
	Started   string                   `json:"started"` // a local date
	Updated   string                   `json:"updated"` // RFC 3339; every Stop hook run bumps it
	Completed *string                  `json:"completed"`
	Next      string                   `json:"next"`
	Notes     string                   `json:"notes"`
	Review    string                   `json:"review"` // LedgerReviewPartial while the draft PRs cover the part of the change approved
	Repos     map[string]LedgerRepo    `json:"repos"`
	Sessions  map[string]ledgerSession `json:"sessions"` // never pruned, so no proof of liveness
	Deploy    map[string]*ledgerDeploy `json:"deploy"`   // by the dev env's name
	Sandbox   *LedgerSandbox           `json:"sandbox"`  // the ticket's own ephemeral environment, while it has one
	CI        string                   `json:"ci"`       // the worst of the PRs' checks; "unknown" when gh failed
	Refreshed string                   `json:"refreshed"`
	JiraSync  *JiraSync                `json:"jira_sync"`
}

// ledgerDeploy is what a ticket last deployed to a dev env, and when.
type ledgerDeploy struct {
	Apps []string `json:"apps"`
	At   string   `json:"at"`
}

// LedgerSandbox is the ticket's own ephemeral environment, which the ticket tool makes, deploys to
// and deletes, so that the ticket needs no dev env lock: its id, its state and expiry as the tool last
// read them, its web console, a label the tool gives it (how it was made), and the ticket's builds on
// it by app.
type LedgerSandbox struct {
	ID         string                         `json:"id"`
	State      string                         `json:"state"`
	Expires    string                         `json:"expires"`
	ConsoleURL string                         `json:"console_url"`
	Label      string                         `json:"label"`
	Deployed   map[string]LedgerSandboxDeploy `json:"deployed"`
}

type LedgerSandboxDeploy struct {
	Commit string `json:"commit"`
	At     string `json:"at"`
}

type LedgerRepo struct {
	Branch   string  `json:"branch"`
	Worktree string  `json:"worktree"`
	PR       string  `json:"pr"`
	Commit   string  `json:"commit"`
	State    string  `json:"state"` // OPEN, MERGED or CLOSED
	CI       string  `json:"ci"`    // red, running, green or none
	MergedAt *string `json:"merged_at"`
}

type ledgerSession struct {
	LastActive string `json:"last_active"` // the end of the last turn the hook saw
}

type JiraSync struct {
	Status   string `json:"status"`
	Category string `json:"category"` // new, indeterminate or done
	Resolved string `json:"resolved"`
	Summary  string `json:"summary"`
	Checked  string `json:"checked"`
}

// DevEnvState is what runs on the dev env, who holds its lock and who waits for it, and what Workbench
// told the sessions the user took the lock from.
type DevEnvState struct {
	Deployed *DevEnvDeploy  `json:"deployed"`
	Lock     *DevEnvLock    `json:"lock"`
	Queue    []DevEnvWaiter `json:"queue"`             // in the order they get the lock
	Notices  []DevEnvNotice `json:"notices,omitempty"` // the ticket routes' (devenv.go)
}

type DevEnvDeploy struct {
	Ticket string   `json:"ticket"`
	Apps   []string `json:"apps"`
	At     string   `json:"at"`
}

// DevEnvLock is who holds the dev env's lock, why, since when and until when. since is when it was handed
// over, for a lock handed to a waiter (granted).
type DevEnvLock struct {
	Ticket  string `json:"ticket"`
	Reason  string `json:"reason"`
	Since   string `json:"since"`
	Expires string `json:"expires"`
	Granted bool   `json:"granted"` // handed to the first waiter, whose session has not taken it up yet
	// Idle: handed over while the waiter's wait was not running, its ticket's Claude session alive, for
	// the longer while that session needs to hear of it (Workbench nudges it, devenv.go); only with
	// granted, as a ticket tool from before idle hand-overs that takes one up drops granted alone.
	Idle    bool          `json:"idle"`
	State   string        `json:"state"`             // active, or expired: the next ticket command passes it on
	Session *DevEnvHolder `json:"session,omitempty"` // how its ticket's Claude session stands, as GET /api/dashboard's sessions say
}

// Hold is the state of its holder's hold on the lock: active, pending while the lock waits for the
// waiter it was handed to, or expired.
func (k *DevEnvLock) Hold() string {
	if k.State == LockActive && k.Granted {
		return LockPending
	}
	return k.State
}

// IdleGrant reports a lock handed over while its waiter's wait was not running, which still waits for
// that ticket's session to take it up.
func (k *DevEnvLock) IdleGrant() bool { return k.Hold() == LockPending && k.Idle }

// HolderGone is the state of the holder's session (DevEnvHolder) while its ticket has no live Claude
// session: nothing will release the lock but its running out, or the user.
const HolderGone = "gone"

// DevEnvHolder is how the Claude session of the ticket holding the dev env's lock stands, as the board's
// sessions say it, for the user to judge a Release: its ticket's own session (the one working the
// ticket, which takes the lock) or else its liveliest claude, its state, what it waits for or does,
// and since when; gone while the ticket has no live Claude session.
type DevEnvHolder struct {
	State  string `json:"state"`            // waiting, working, starting or idle, as the board's sessions; gone
	Detail string `json:"detail,omitempty"` // what it waits for, or does: "permission prompt", "your turn"
	Since  string `json:"since,omitempty"`  // since when it is in that state
	ID     string `json:"id,omitempty"`     // the dashboard session's id
	Name   string `json:"name,omitempty"`   // its name on the board: its tmux session's, else the registry's
	Tmux   string `json:"tmux,omitempty"`   // its tmux session, while it runs in Workbench's terminals
}

// DevEnvWaiter is a ticket waiting for the dev env's lock (dev_env.wait_cmd): since when, when its waiter
// last polled, and on the holder a revoke queued again, until when its place is kept without polling,
// for its session to hear of the revoke and wait again. Its wait runs (polling) while it polls; one
// whose wait ran out (ended) or stopped keeps its place for as long as its ticket has a live Claude
// session (session). One that has not polled for LockQueueGrace, is kept no longer and has no session
// has died: it is not alive, and has no place (pos), as the tool hands it nothing. One the lock was
// handed to while its session did not take it up in time is passed over, at the back, until its
// session takes it up again (dev_env.rejoin_cmd, passed): it keeps its place, but the lock goes to
// the first live waiter not passed over. One the user parked is held apart from the line until they
// resume it (parked): never handed the lock and never dropped as dead, it has no place.
type DevEnvWaiter struct {
	Ticket  string `json:"ticket"`
	Reason  string `json:"reason"`
	Since   string `json:"since"`
	Seen    string `json:"seen"`
	Kept    string `json:"kept"`    // "" once it passed, and for every waiter a revoke did not queue
	Ended   string `json:"ended"`   // when its wait ran out, or its hand-over lapsed; "" while it runs
	Passed  string `json:"passed"`  // when the lock handed to it lapsed; "" for a waiter the lock goes to in turn
	Parked  string `json:"parked"`  // when the user parked it, apart from the line until they resume it; "" for one in line
	Session bool   `json:"session"` // its ticket has a live Claude session (LiveTickets)
	Polling bool   `json:"polling"` // its wait runs: it polled within LockQueueGrace, and neither ran out nor waits to again after a revoke
	Lives   bool   `json:"lives"`   // it polled within LockQueueGrace, its place is kept or its ticket has a live session, as a waiter in line must: a parked one without is resumed only once it does
	Alive   bool   `json:"alive"`
	Pos     *int   `json:"pos"` // 1 is next; null for a dead waiter, and for a parked one
}

// LiveTickets are the tickets that have a live Claude session, as the ticket tool tells them
// (LiveTicketsOf), by which a waiter whose wait is not running keeps its place. nil knows of none, and
// the heartbeats alone decide, as they do for the tool when it cannot read Claude's sessions.
type LiveTickets map[string]bool

// LiveTicketsOf are the tickets with a live Claude session as the ticket tool tells them: a live
// session of Claude's registry (procs, as ClaudeRegistry.live reads it, which is the tool's rule too)
// registered to a ticket (registered: sessions/<session id>) is that ticket's alone, wherever it works;
// one registered to none is the ticket's whose space it works in (<spaces dir>/<KEY>), or a worktree
// its ledger file records, or below either, a main checkout aside: a worktree directly in the main
// clones' dir (clonesDir, "" for none).
func LiveTicketsOf(procs []ClaudeProc, registered map[string]string, tickets []LedgerTicket, spacesDir, clonesDir string) LiveTickets {
	sep := string(filepath.Separator)
	within := func(dir, root string) bool { return dir == root || strings.HasPrefix(dir, root+sep) }
	if clonesDir != "" {
		clonesDir = filepath.Clean(clonesDir)
	}
	live := LiveTickets{}
	for _, p := range procs {
		if key := registered[p.SessionID]; key != "" {
			live[key] = true
			continue
		}
		if rel, ok := strings.CutPrefix(StackTicketPath(spacesDir, p.CWD), spacesDir+sep); ok {
			if key, _, _ := strings.Cut(rel, sep); keyspkg.SafeKey(key) {
				live[key] = true
			}
		}
		for _, t := range tickets {
			for _, r := range t.Repos {
				if wt := r.Worktree; filepath.IsAbs(wt) && filepath.Dir(wt) != clonesDir && within(p.CWD, wt) {
					live[t.Key] = true
				}
			}
		}
	}
	return live
}

// Place is a ticket's place in the queue, 1 next; 0 when it does not wait, its waiter died or it is
// parked.
func (s *DevEnvState) Place(key string) int {
	if s == nil {
		return 0
	}
	for _, w := range s.Queue {
		if w.Ticket == key && w.Pos != nil {
			return *w.Pos
		}
	}
	return 0
}

// Parked is since when the user parked a ticket in the queue; "" while it is in line, or not there.
func (s *DevEnvState) Parked(key string) string {
	if s == nil {
		return ""
	}
	for _, w := range s.Queue {
		if w.Ticket == key {
			return w.Parked
		}
	}
	return ""
}

// HookState is the ticket-check hook's state for a ticket.
type HookState struct {
	Paused         bool    `json:"paused"`
	Checking       bool    `json:"checking"`
	BlockedAt      *string `json:"blockedAt"` // only a block newer than the last pass
	BlockedSummary string  `json:"blockedSummary,omitempty"`
	PassedAt       *string `json:"passedAt"`
}

// Ledger reads the ledger dir, keeping the last good parse of each file between polls.
type Ledger struct {
	tickets  fsx.FileCache[LedgerTicket]
	deployed fsx.FileCache[DevEnvDeploy]
	lock     fsx.FileCache[DevEnvLock]
	queue    fsx.FileCache[[]DevEnvWaiter]
	keys     fsx.FileCache[string] // sessions/<id>
	reasons  fsx.FileCache[string] // .state/<KEY>/blocked.reason
}

// Sweep forgets the files the build did not read.
func (l *Ledger) Sweep() {
	l.tickets.Sweep()
	l.deployed.Sweep()
	l.lock.Sweep()
	l.queue.Sweep()
	l.keys.Sweep()
	l.reasons.Sweep()
}

// Read returns the tickets as the ticket tool loads them: the *.json files directly in dir but
// dot-files, in file name order, each naming its key; the dev env's <name>.json names none.
func (l *Ledger) Read(dir string) []LedgerTicket {
	ents, _ := os.ReadDir(dir)
	var out []LedgerTicket
	seen := map[string]bool{}
	for _, e := range ents {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".json") || strings.HasPrefix(name, ".") {
			continue
		}
		t, ok := l.tickets.Load(filepath.Join(dir, name), httpx.DecodeLoose[LedgerTicket])
		if ok && keyspkg.SafeKey(t.Key) && !seen[t.Key] {
			seen[t.Key] = true
			out = append(out, t)
		}
	}
	return out
}

// The dev env named name as its files have it, <name>.json, <name>.lock and <name>.queue, its waiters
// kept alive by their tickets' live Claude sessions (live); nil when none holds anything. An expired
// lock stays until the next ticket command passes it on, or takes it over.
func (l *Ledger) DevEnv(dir, name string, now time.Time, live LiveTickets) *DevEnvState {
	s := DevEnvState{Queue: []DevEnvWaiter{}}
	if d, ok := l.deployed.Load(filepath.Join(dir, name+".json"), httpx.DecodeLoose[DevEnvDeploy]); ok && d.Ticket != "" {
		s.Deployed = &d
	}
	if k, ok := l.lock.Load(filepath.Join(dir, name+".lock"), httpx.DecodeLoose[DevEnvLock]); ok && k.Ticket != "" {
		k.State, k.Idle, k.Session = LockActive, k.Granted && k.Idle, nil
		if exp, err := time.Parse(time.RFC3339, k.Expires); err != nil || !exp.After(now) {
			k.State = LockExpired
		}
		s.Lock = &k
	}
	if q, ok := l.queue.Load(filepath.Join(dir, name+".queue"), decodeLockQueue); ok {
		s.Queue = waitersOf(q, s.Lock, now, live)
	}
	if s.Deployed == nil && s.Lock == nil && len(s.Queue) == 0 {
		return nil
	}
	return &s
}

// decodeLockQueue parses the lock's queue, a JSON array of waiters. An empty file is one caught being
// written, which the last good parse stands in for; anything else that is no array is an empty queue,
// as the ticket tool reads one.
func decodeLockQueue(data []byte) ([]DevEnvWaiter, error) {
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, errors.New("empty")
	}
	return httpx.DecodeLoose[[]DevEnvWaiter](data)
}

// waitersOf is the queue as the ticket tool reads it: its entries naming a ticket, the first of each
// ticket, those whose waiter polled within LockQueueGrace, whose place is still kept or whose ticket has
// a live Claude session (live) alive and numbered in order, those passed over among them; a parked one
// alive whatever its polls, and out of the numbering, as it is out of the line, and living as one in
// line must (lives) only by those, as the tool resumes it only then. The holder
// of an active lock waits for nothing: it shows in the queue only for the moment between the tool's
// writes of the lock and the queue.
func waitersOf(entries []DevEnvWaiter, lock *DevEnvLock, now time.Time, live LiveTickets) []DevEnvWaiter {
	out := []DevEnvWaiter{}
	seen := map[string]bool{}
	alive := 0
	for _, w := range entries {
		holds := lock != nil && lock.State == LockActive && lock.Ticket == w.Ticket
		if w.Ticket == "" || seen[w.Ticket] || holds {
			continue
		}
		seen[w.Ticket] = true
		stale := timex.ParseRFC3339(w.Seen).Before(now.Add(-LockQueueGrace))
		w.Polling = !stale && w.Ended == "" && w.Kept == ""
		if timex.ParseRFC3339(w.Kept).Before(now) {
			w.Kept = ""
		}
		w.Session = live[w.Ticket]
		w.Lives = !stale || w.Kept != "" || w.Session
		w.Alive, w.Pos = w.Lives || w.Parked != "", nil
		if w.Alive && w.Parked == "" {
			alive++
			pos := alive
			w.Pos = &pos
		}
		out = append(out, w)
	}
	return out
}

// Registered maps session ids to ticket keys from sessions/<id>, which `ticket start --session`
// writes and `ticket clean` removes.
func (l *Ledger) Registered(dir string) map[string]string {
	dir = filepath.Join(dir, "sessions")
	ents, _ := os.ReadDir(dir)
	keys := map[string]string{}
	for _, e := range ents {
		if !e.Type().IsRegular() {
			continue
		}
		if key, ok := l.keys.Load(filepath.Join(dir, e.Name()), firstLine); ok && keyspkg.SafeKey(key) {
			keys[e.Name()] = key
		}
	}
	return keys
}

// Hook reads the ticket-check hook's state for key. A passing check removes blocked, but older hook
// versions left it behind, so only a block newer than the last pass counts.
func (l *Ledger) Hook(dir, key string, now time.Time) HookState {
	var h HookState
	if !keyspkg.SafeKey(key) {
		return h
	}
	state := filepath.Join(dir, ".state", key)
	_, err := os.Stat(filepath.Join(dir, key+".paused"))
	h.Paused = err == nil
	if fi, err := os.Stat(filepath.Join(state, "started")); err == nil {
		h.Checking = now.Sub(fi.ModTime()) < hookTimeout
	}
	passed, perr := os.Stat(filepath.Join(state, "passed"))
	if perr == nil {
		at := timex.RFC3339(passed.ModTime())
		h.PassedAt = &at
	}
	if blocked, err := os.Stat(filepath.Join(state, "blocked")); err == nil && (perr != nil || blocked.ModTime().After(passed.ModTime())) {
		at := timex.RFC3339(blocked.ModTime())
		h.BlockedAt = &at
		h.BlockedSummary, _ = l.reasons.Load(filepath.Join(state, "blocked.reason"), firstFinding)
	}
	return h
}

// ColumnStaging is the board column, and lane, of a merged ticket whose issue Jira has in the staged
// status (BoardColumn): the ledger keeps it merged, and nothing of it is written to Jira.
const ColumnStaging = "staging"

// TicketColumn is the board column of a ledger status. awaiting-review has a column of its own, as in
// `ticket board`: the ticket session finished, and its hand-off waits for the user's review.
// Statuses the board does not know count as in progress.
func TicketColumn(status string) string {
	switch status {
	case "awaiting-review":
		return "awaiting-review"
	case "pr-open", "in-review":
		return "in-review"
	case keyspkg.StatusTodo:
		return keyspkg.StatusTodo
	case "parked":
		return "parked"
	case "merged", "done":
		return "done"
	}
	return "in-progress"
}

func firstLine(data []byte) (string, error) {
	line, _, _ := strings.Cut(string(data), "\n")
	if line = strings.TrimSpace(line); line == "" {
		return "", errors.New("empty")
	}
	return line, nil
}

// firstFinding is the first finding of a blocked.reason: its first "- " item, else its first "## "
// heading.
func firstFinding(data []byte) (string, error) {
	heading := ""
	for line := range strings.SplitSeq(string(data), "\n") {
		if item, ok := strings.CutPrefix(line, "- "); ok {
			return textx.TextSnippet(item), nil
		}
		if h, ok := strings.CutPrefix(line, "## "); ok && heading == "" {
			heading = h
		}
	}
	return textx.TextSnippet(heading), nil
}

// StackIsDir reports whether path is a folder, through a link too.
func StackIsDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}

// StackKeyName reports whether a folder name can be a ticket's whose stack sits beside it: a name of
// its own, not hidden.
func StackKeyName(key string) bool {
	return key != "" && !strings.HasPrefix(key, ".")
}

// StackOf says whether path, a project's path or anything under it, is in a stack group,
// <spaces>/<KEY>-stack/<group>[/...], while the ticket's space, <spaces>/<KEY>, is a folder: without
// it the stack's folder is a workspace of its own and has no groups. Paths are taken as written.
func StackOf(spaces, path string) (st StackRef, ok bool) {
	if !filepath.IsAbs(spaces) || !filepath.IsAbs(path) {
		return StackRef{}, false
	}
	spaces = filepath.Clean(spaces)
	rel, err := filepath.Rel(spaces, filepath.Clean(path))
	if err != nil || !filepath.IsLocal(rel) {
		return StackRef{}, false
	}
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) < 2 {
		return StackRef{}, false
	}
	key, isStack := strings.CutSuffix(parts[0], StackSuffix)
	if !isStack || !StackKeyName(key) || strings.HasPrefix(parts[1], ".") || !StackIsDir(filepath.Join(spaces, key)) {
		return StackRef{}, false
	}
	return StackRef{Key: key, Parent: filepath.Join(spaces, key), Group: parts[1], Path: filepath.Join(spaces, parts[0], parts[1])}, true
}

// StackTicketPath is path, or for a path in a ticket's stack, <spaces>/<KEY>-stack or anything under
// it while <spaces>/<KEY> is a folder, the ticket's space: what the code that tells a path's ticket by
// the space it is in takes, so that a stack group's sessions, reviews and prompts are its ticket's.
func StackTicketPath(spaces, path string) string {
	if sr, ok := StackOf(spaces, path); ok {
		return sr.Parent
	}
	if !filepath.IsAbs(spaces) || !filepath.IsAbs(path) {
		return path
	}
	if clean := filepath.Clean(path); filepath.Dir(clean) == filepath.Clean(spaces) {
		if key, ok := strings.CutSuffix(filepath.Base(clean), StackSuffix); ok && StackKeyName(key) && StackIsDir(filepath.Join(spaces, key)) {
			return filepath.Join(filepath.Dir(clean), key)
		}
	}
	return path
}

// ClaudeProc is one registry file. The messaging socket is not decoded, and the token in the
// sibling <pid>.<hash>.key file is never opened.
type ClaudeProc struct {
	PID             int    `json:"pid"`
	SessionID       string `json:"sessionId"` // the transcript's id; a new one after /clear
	CWD             string `json:"cwd"`
	ProcStart       string `json:"procStart"` // `LC_ALL=C TZ=UTC ps -o lstart=` of the process
	StartedAt       int64  `json:"startedAt"` // when the process started, in ms
	Version         string `json:"version"`
	Kind            string `json:"kind"` // interactive, bg, daemon or daemon-worker
	Name            string `json:"name"`
	Status          string `json:"status"`
	WaitingFor      string `json:"waitingFor"` // what a waiting session waits for, e.g. "permission prompt"
	Tmux            string `json:"tmux"`       // "<session>:@<window>.%<pane>" when running inside tmux
	UpdatedAt       int64  `json:"updatedAt"`
	StatusUpdatedAt int64  `json:"statusUpdatedAt"`
}

// DevEnvNotice is what the ticket routes type into each of a ticket's Claude sessions in the terminals
// about the dev env's lock (devenv.go): that the user took the lock from the ticket (revoke), or that the
// lock was handed to it while its wait was not running (nudge); queued while a session cannot take it,
// then delivered, or dropped once it no longer applies. A nudge no session in the terminals could be
// told is kept too, with no session, saying why (none).
type DevEnvNotice struct {
	Kind    string `json:"kind"`    // revoke or nudge
	Ticket  string `json:"ticket"`  // the ticket the lock was taken from, or handed to
	Session string `json:"session"` // the tmux session it goes to; "" for a nudge none could be told
	State   string `json:"state"`   // queued, delivered, failed, dropped, or none
	Detail  string `json:"detail"`  // why it waits, how it went or why it was dropped, in words
	At      string `json:"at"`      // when the lock was revoked, or handed over (the lock's since)
	Updated string `json:"updated"` // when it last changed
	Text    string `json:"text"`    // the notice typed (revokeText, nudgeText), for the user to give a session that could not be told
}

// StackRef is a stack group: its ticket's key, the ticket's space (parent), the group's folder name
// and its path, <spaces>/<KEY>-stack/<Group>.
type StackRef struct{ Key, Parent, Group, Path string }

// StackSuffix ends the name of a ticket's stack folder, <KEY>-stack.
const StackSuffix = "-stack"

// StackGroups lists the groups of key's stack, <spaces>/<key>-stack, in natural order (G2 before
// G10): its folders, not hidden, holding at least one worktree or clone, a folder whose .git is a file
// or a folder. A folder of logs or plain folders is no group.
func StackGroups(spaces, key string) []StackGroupDir {
	if !StackKeyName(key) {
		return nil
	}
	root := filepath.Join(spaces, key+StackSuffix)
	ents, _ := os.ReadDir(root)
	var out []StackGroupDir
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		g := StackGroupDir{Group: e.Name(), Path: filepath.Join(root, e.Name())}
		if g.Repos = StackRepos(g.Path); len(g.Repos) > 0 {
			out = append(out, g)
		}
	}
	slices.SortFunc(out, func(a, b StackGroupDir) int { return textx.NaturalCompare(a.Group, b.Group) })
	return out
}

// StackRepos are the folders of dir holding a worktree or a clone, sorted.
func StackRepos(dir string) []string {
	ents, _ := os.ReadDir(dir)
	var out []string
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, e.Name(), ".git")); err == nil {
			out = append(out, e.Name())
		}
	}
	return out
}

// StackGroupDir is a group of a stack: its folder name, path and the folders of its worktrees, sorted.
type StackGroupDir struct {
	Group string
	Path  string
	Repos []string
}
