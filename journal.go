//go:build darwin || linux

package main

// journal.go: the journal, the history of every work item, kept for good in <config dir>/journal/ as
// JSON lines, one file per UTC month of the events, <YYYY-MM>.jsonl, only ever appended to. A
// watcher, started with the routes where the terminals are and the config has a file, records every
// journalEvery what changed since it last looked:
//   - in the ticket ledger: a ticket's status, next step, PRs (state and CI), deploys to the dev env
//     and Jira status, the tickets added, archived and removed, who holds the dev env's lock and who
//     waits for it, while there is a dev env;
//   - in the review store: each round sent or approved;
//   - among the sessions: each live Claude process of Claude's session registry, and each of
//     Workbench's terminals running something other than claude (codex, a shell), started and
//     ended.
//
// What it saw last stays in state.json beside the files. Without one it writes a baseline, the
// journal's start, and nothing else; after a gap (state.json saved over journalGap ago) a baseline
// marked approx, and the ledger's changes it then finds are marked approx too. The task routes
// (tasks.go) append a line per change of a task, and the briefings, the task spaces, the ask spaces
// (askspace.go), the board's sessions parked, dismissed and restored (sessionboard.go), the
// tickets taken back to To Do (tickettodo.go), the Jira issues tracked on the board
// (tickettrack.go), the issues a refresh took to their lane's status (ticketmerge.go) and the locks
// the user revoked (devenv.go) append theirs. Readers skip a torn last line and ignore the fields
// they do not know.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	journalEvery    = 30 * time.Second // between two looks of the watcher
	journalGap      = 2 * time.Minute  // a state saved longer ago than this leaves a gap
	journalScanTime = 15 * time.Second // the most one look may take for its tmux and ps calls
	journalDirName  = "journal"
	journalState    = "state.json"
)

// The kinds of journal lines. The watcher writes the ledger's, the reviews' and the sessions', the
// board session lines of its own (sessionboard.go), the ticket lines of the tickets taken back to To
// Do (tickettodo.go) and tracked (tickettrack.go) and the lock lines of the locks revoked
// (devenv.go); the task routes write journalKindTask, and the refresh journalKindJiraMerge for each
// ticket whose issue it took to its lane's status, or could not (ticketmerge.go), apart from the
// watcher's jira lines of the ledger's Jira status.
const (
	journalKindStatus   = "status"
	journalKindNext     = "next"
	journalKindPR       = "pr"
	journalKindCI       = "ci"
	journalKindDeploy   = "deploy"
	journalKindQueue    = "queue" // the dev env's lock's
	journalKindJira     = "jira"
	journalKindBaseline = "baseline"
	journalKindReview   = "review"
	journalKindTask     = "task"
)

// What a line of the lock, queue, ticket, review and session kinds says happened, in its to.
const (
	journalTaken     = "taken"
	journalGranted   = "granted" // the lock handed to the first waiter, whose session has not taken it up yet
	journalExpired   = "expired"
	journalReleased  = "released"
	journalLapsed    = "lapsed" // the lock handed to a waiter passed on, its session not having taken it up in time
	journalJoined    = "joined" // a ticket joined the queue for the lock
	journalPassed    = "passed" // a ticket whose hand-over lapsed went to the back of the queue, passed over until its session takes the lock up
	journalMoved     = "moved"  // the user moved it in the queue
	journalAdded     = "added"
	journalArchived  = "archived"
	journalRemoved   = "removed" // a ticket gone from the ledger, or from the queue without the lock
	journalSent      = "sent"
	journalApproved  = "approved"
	journalStarted   = "started"
	journalEnded     = "ended"
	journalLockAlive = "active" // a lock's state while it holds, as the ledger's read words it
)

// journalMerged is the state of a merged PR in the ledger and on GitHub.
const journalMerged = "MERGED"

// journalWatch has the routes start a server's watcher. The tests turn it off, so that the servers
// they build never read the user's ledger, sessions or terminals; they run their watchers by hand.
var journalWatch = true

var (
	// journalMu serializes this process's appends to the journal: the watcher's and the task routes'.
	journalMu sync.Mutex
	// journalArchiveRe is the name the ticket tool's archive gives a ticket whose plain name is taken:
	// <KEY>.<yyyymmddHHMMSS>.json.
	journalArchiveRe = regexp.MustCompile(`^(.+)\.[0-9]{14}\.json$`)
	// journalJiraKeyRe is a Jira key that makes up a whole name, as a ticket workspace's directory.
	journalJiraKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+$`)
)

// journalLine is a line of the journal. at and kind are always there; the other fields only for the
// kinds they belong to. key and from are pointers so that a kind keeping them can say "".
type journalLine struct {
	At       string           `json:"at"`
	Kind     string           `json:"kind"`
	Key      *string          `json:"key,omitempty"`
	Day      string           `json:"day,omitempty"`
	Repo     string           `json:"repo,omitempty"`
	URL      string           `json:"url,omitempty"`
	From     *string          `json:"from,omitempty"`
	To       string           `json:"to,omitempty"`
	Apps     []string         `json:"apps,omitempty"`
	Pos      int              `json:"pos,omitempty"` // a queue line's place in the queue as the watcher saw it, 1 next
	Round    int              `json:"round,omitempty"`
	Agent    string           `json:"agent,omitempty"`
	ID       string           `json:"id,omitempty"`
	Name     string           `json:"name,omitempty"`
	CWD      string           `json:"cwd,omitempty"`
	Path     string           `json:"path,omitempty"`
	Text     string           `json:"text,omitempty"`
	Error    string           `json:"error,omitempty"`
	Due      *string          `json:"due,omitempty"`
	Ref      *taskRef         `json:"ref,omitempty"`
	Work     *taskWork        `json:"work,omitempty"`
	Resource *journalResource `json:"resource,omitempty"`
	Approx   bool             `json:"approx,omitempty"`
}

// journalResource is the resource a task line of to "resource" added to a task or deleted from it.
type journalResource struct {
	Op    string        `json:"op"` // added or deleted
	ID    string        `json:"id"`
	Kind  string        `json:"kind"`
	Title string        `json:"title"`
	URL   string        `json:"url,omitempty"`
	File  *taskFileInfo `json:"file,omitempty"`
}

// journalDir is where the journal of a server configured from a file is kept; "" without a file.
func journalDir(cfg *config) string {
	if cfg.path == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(cfg.path), journalDirName)
}

// journalAppend appends lines to the journal in dir, each to the file of its UTC month, a file's
// lines in one write.
func journalAppend(dir string, lines ...journalLine) error {
	if dir == "" || len(lines) == 0 {
		return nil
	}
	byMonth := map[string][]byte{}
	var months []string
	for _, l := range lines {
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(l); err != nil {
			return err
		}
		month := journalMonth(l.At)
		if _, ok := byMonth[month]; !ok {
			months = append(months, month)
		}
		byMonth[month] = append(byMonth[month], buf.Bytes()...)
	}
	journalMu.Lock()
	defer journalMu.Unlock()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	for _, month := range months {
		if err := journalWrite(filepath.Join(dir, month+".jsonl"), byMonth[month]); err != nil {
			return err
		}
	}
	return nil
}

// journalMonth names the file of a line by its time's UTC month, the current one when it has none.
func journalMonth(at string) string {
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		t = time.Now()
	}
	return t.UTC().Format("2006-01")
}

// journalWrite appends data to path in one write, after a newline when the file ends in a torn
// line, so that the torn line never swallows the first new one.
func journalWrite(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	if fi, err := f.Stat(); err == nil && fi.Size() > 0 {
		last := make([]byte, 1)
		if _, err := f.ReadAt(last, fi.Size()-1); err == nil && last[0] != '\n' {
			data = append([]byte{'\n'}, data...)
		}
	}
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}

// ---- the watcher

func init() { featureStarters = append(featureStarters, startJournal) }

// startJournal starts the watcher where the terminals are, whose sessions it records, when the config
// has a file to keep the journal beside, once every feature registered its routes: its first look
// tells the ticket routes and the walkthroughs of what changed while Workbench was down. It stops
// with Workbench.
func startJournal(s *server) {
	if !s.terminalsAllowed() || s.cfg.path == "" || !journalWatch {
		return
	}
	j := journalNew(s)
	go j.watch()
	s.onStop(j.end)
}

// journal watches a server's ledger, reviews and sessions and records what changes.
type journal struct {
	dir         string // where the journal and its state are kept
	ticketsDir  string
	reviewsDir  string
	spacesDir   string
	clonesDir   string // the main clones, "" for none
	env         string // the dev env's name, "" for none
	sessionsDir string // Claude's session registry
	socket      string // the terminals' tmux server
	every       time.Duration
	now         func() time.Time
	procs       func(ctx context.Context, now time.Time) ([]claudeProc, bool) // the live Claude processes; false when the registry cannot be read
	panes       func(ctx context.Context, socket string) ([]tmuxPane, error)  // the terminals' panes
	leftMerged  func(key string, at time.Time)                                // told of each ticket a look saw leave merged, and when
	// told of each ticket a look saw come to await review
	awaitingReview func(key string)

	ledger   ledger
	registry claudeRegistry
	reviews  fileCache[review]
	suspect  []string // the tickets the last look lost all at once, which the next must lose too
	warned   string   // the last problem logged, which is logged again only once it changed

	stop     chan struct{}
	stopOnce sync.Once
	done     chan struct{}
}

// journalNew is a server's watcher. A ticket it sees leave merged has the merge note of its merge
// forgotten (ticketmerge.go), so that a ticket that leaves merged and comes back between two
// refreshes, through the ticket tool, has its issue taken to the merged status by the next. A ticket
// it sees come to await review has its walkthrough written, unless written already (walkticket.go).
func journalNew(s *server) *journal {
	cfg := s.cfg
	j := &journal{dir: journalDir(cfg), ticketsDir: cfg.ticketsDir(), reviewsDir: filepath.Join(filepath.Dir(cfg.path), "reviews"),
		spacesDir: filepath.Clean(cfg.spacesDir()), clonesDir: cfg.clonesDir(), sessionsDir: cfg.claudeSessionsDir(), socket: cfg.tmuxSocket(),
		every: journalEvery, now: time.Now, panes: listTmuxPanes, stop: make(chan struct{}), done: make(chan struct{})}
	if env := cfg.devEnv(); env != nil {
		j.env = env.Name
	}
	j.procs = j.liveProcs
	j.leftMerged = func(key string, at time.Time) {
		if m := mergeNotesOf(s); m != nil {
			m.leftMerged(key, at)
		}
	}
	j.awaitingReview = func(key string) {
		if a := walkAutoOf(s); a != nil {
			a.arrived(key)
		}
	}
	return j
}

// watch looks now, then every j.every until end.
func (j *journal) watch() {
	defer close(j.done)
	tick := time.NewTicker(j.every)
	defer tick.Stop()
	for {
		ctx, cancel := context.WithTimeout(context.Background(), journalScanTime)
		j.scan(ctx)
		cancel()
		select {
		case <-j.stop:
			return
		case <-tick.C:
		}
	}
}

// end stops the watcher and waits for its look to finish, at most until deadline.
func (j *journal) end(deadline time.Time) {
	j.stopOnce.Do(func() { close(j.stop) })
	select {
	case <-j.done:
	case <-time.After(time.Until(deadline)):
	}
}

// liveProcs reads the live Claude processes off the registry; false when its directory cannot be
// read, which a missing one can (no Claude ran yet).
func (j *journal) liveProcs(ctx context.Context, now time.Time) ([]claudeProc, bool) {
	if _, err := os.ReadDir(j.sessionsDir); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, false
	}
	return j.registry.live(ctx, j.sessionsDir, now), true
}

// journalStateFile is what the watcher saw last, and when.
type journalStateFile struct {
	Saved    string                    `json:"saved"`
	Tickets  map[string]journalTicket  `json:"tickets"`
	Lock     *journalLock              `json:"lock"`
	Queue    []string                  `json:"queue"`    // the tickets waiting for the lock, in order; null in a state from before the queue
	Reviews  map[string][]int          `json:"reviews"`  // by workspace: the rounds recorded
	Sessions map[string]journalSession `json:"sessions"` // by journalProcID or journalPaneID
}

// journalTicket is what the journal follows of a ticket.
type journalTicket struct {
	Status   string               `json:"status"`
	Next     string               `json:"next,omitempty"`
	Updated  string               `json:"updated,omitempty"`
	PRs      map[string]journalPR `json:"prs,omitempty"` // by repo
	DeployAt string               `json:"deployAt,omitempty"`
	Apps     []string             `json:"apps,omitempty"`
	Jira     string               `json:"jira,omitempty"`
}

type journalPR struct {
	URL      string `json:"url"`
	State    string `json:"state,omitempty"`
	CI       string `json:"ci,omitempty"`
	MergedAt string `json:"mergedAt,omitempty"`
}

// journalLock is who holds the dev env's lock, since when, whether it still holds, and whether it waits
// for the waiter it was handed to.
type journalLock struct {
	Ticket  string `json:"ticket"`
	Since   string `json:"since"`
	Expires string `json:"expires"`
	State   string `json:"state"`
	Granted bool   `json:"granted,omitempty"`
}

// journalSession is a session as the watcher first saw it.
type journalSession struct {
	Agent string `json:"agent"` // claude, codex or shell
	Key   string `json:"key,omitempty"`
	Name  string `json:"name,omitempty"`
	CWD   string `json:"cwd,omitempty"`
	ID    string `json:"id,omitempty"`    // the conversation a Claude process was on
	Start string `json:"start,omitempty"` // when it started, when that is known
}

// journalRound is a review round sent.
type journalRound struct {
	Workspace string
	N         int
	Verdict   string
	Submitted time.Time
}

// scan looks once: it reads the sources, appends a line per change since the state it saved and
// saves the new state. A look that cannot read the tickets dir, or that loses more than half of the
// tickets at once with none of them archived, is ignored, and taken only when the next agrees. A
// tickets dir that does not exist is an empty ledger until the journal has seen a ticket, as on a
// fresh install, whose sessions and reviews it records all the same; once it has, a tickets dir gone
// is one it cannot read. Without a dev env it follows no lock, queue or deploy.
func (j *journal) scan(ctx context.Context) {
	now := j.now()
	if _, err := os.ReadDir(j.ticketsDir); err != nil && (!errors.Is(err, fs.ErrNotExist) || j.sawTickets()) {
		j.warn("journal: cannot read the ticket ledger", err)
		return
	}
	tickets := j.ledger.read(j.ticketsDir)
	registered := j.ledger.registered(j.ticketsDir)
	procs, procsOK := j.procs(ctx, now)
	var live liveTickets
	if procsOK {
		live = liveTicketsOf(procs, registered, tickets, j.spacesDir, j.clonesDir)
	}
	var devEnv *devEnvState
	if j.env != "" {
		devEnv = j.ledger.devEnv(j.ticketsDir, j.env, now, live)
	}
	j.ledger.sweep()
	prev, broken, err := j.loadState()
	if err != nil {
		j.warn("journal: cannot read its state", err)
		return
	}
	cur := journalReduce(tickets, j.env)
	archived := j.archived()
	if prev != nil && j.suspicious(prev.Tickets, cur, archived) {
		return
	}
	next := journalStateFile{Saved: rfc3339(now), Tickets: cur}
	if j.env != "" {
		next.Lock, next.Queue = journalLockOf(devEnv), journalQueueOf(devEnv)
	}
	rounds, roundsOK := j.reviewRounds()
	var lines []journalLine
	if prev == nil {
		lines = append(lines, journalLine{At: rfc3339(now), Kind: journalKindBaseline, Approx: broken})
		next.Reviews = journalSeenRounds(rounds)
		next.Sessions = j.sessions(ctx, tickets, registered, nil, procs, procsOK)
	} else {
		saved := parseRFC3339(prev.Saved)
		gap := now.Sub(saved) > journalGap
		var ledgerLines []journalLine
		ledgerLines = append(ledgerLines, journalTicketLines(prev.Tickets, cur, archived, saved, now)...)
		if j.env != "" {
			ledgerLines = append(ledgerLines, journalLockLines(prev.Lock, next.Lock, saved, now)...)
		}
		if j.env != "" && prev.Queue != nil { // a state from before the queue starts following it now
			ledgerLines = append(ledgerLines, journalQueueLines(prev.Queue, devEnv, next.Lock, saved, now)...)
		}
		if gap {
			lines = append(lines, journalLine{At: rfc3339(now), Kind: journalKindBaseline, Approx: true})
			for i := range ledgerLines {
				ledgerLines[i].Approx = true
			}
		}
		lines = append(lines, ledgerLines...)
		if roundsOK {
			var reviewLines []journalLine
			reviewLines, next.Reviews = journalReviewLines(prev.Reviews, rounds, j.spacesDir)
			lines = append(lines, reviewLines...)
		} else {
			next.Reviews = prev.Reviews
		}
		next.Sessions = j.sessions(ctx, tickets, registered, prev.Sessions, procs, procsOK)
		lines = append(lines, journalSessionLines(prev.Sessions, next.Sessions, now, gap)...)
	}
	if err := journalAppend(j.dir, lines...); err != nil {
		j.warn("journal: cannot append", err)
		return
	}
	j.tellStatuses(lines)
	if err := j.saveState(next); err != nil {
		j.warn("journal: cannot save its state", err)
		return
	}
	j.warned = ""
}

// tellStatuses tells leftMerged of each ticket whose status lines among a look's lines say it left
// merged, at the time of the line, and awaitingReview of each they say came to await review.
func (j *journal) tellStatuses(lines []journalLine) {
	for _, l := range lines {
		if l.Kind != journalKindStatus || l.Key == nil {
			continue
		}
		if l.From != nil && *l.From == statusMerged {
			j.leftMerged(*l.Key, parseRFC3339(l.At))
		}
		if l.To == statusAwaitingReview {
			j.awaitingReview(*l.Key)
		}
	}
}

// warn logs a problem of the watcher's, once until it changes or a look succeeds.
func (j *journal) warn(msg string, err error) {
	if problem := msg + ": " + err.Error(); problem != j.warned {
		slog.Warn(msg, "dir", j.dir, "error", err)
		j.warned = problem
	}
}

// suspicious reports whether a look lost more than half of the tickets at once, none of them
// archived, unless the look before lost the same ones: then it stands.
func (j *journal) suspicious(prev, cur map[string]journalTicket, archived func(string) bool) bool {
	var gone []string
	for key := range prev {
		if _, ok := cur[key]; !ok {
			if archived(key) {
				j.suspect = nil
				return false
			}
			gone = append(gone, key)
		}
	}
	slices.Sort(gone)
	if len(gone) == 0 || len(gone)*2 <= len(prev) || slices.Equal(gone, j.suspect) {
		j.suspect = nil
		return false
	}
	slog.Warn("journal: a look lost most tickets at once; waiting for the next to agree", "lost", len(gone), "of", len(prev))
	j.suspect = gone
	return true
}

// loadState reads state.json: nil when there is none, or when it does not parse (broken), which the
// next save replaces, keeping it as state.json.bad. Either way the journal starts over, but after a
// broken state it may have missed changes.
func (j *journal) loadState() (st *journalStateFile, broken bool, err error) {
	path := filepath.Join(j.dir, journalState)
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	var kept journalStateFile
	if err := json.Unmarshal(data, &kept); err != nil || kept.Tickets == nil {
		slog.Warn("journal: its state does not parse; starting over", "path", path, "error", err)
		_ = os.Rename(path, path+".bad")
		return nil, true, nil
	}
	return &kept, false, nil
}

// sawTickets reports whether the state the journal saved holds a ticket, or cannot be read to tell,
// leaving the state as it is.
func (j *journal) sawTickets() bool {
	data, err := os.ReadFile(filepath.Join(j.dir, journalState))
	if errors.Is(err, fs.ErrNotExist) {
		return false
	}
	var kept journalStateFile
	return err != nil || json.Unmarshal(data, &kept) != nil || len(kept.Tickets) > 0
}

func (j *journal) saveState(st journalStateFile) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(j.dir, journalState), data)
}

// archived reports whether a ticket is in the ledger's archive: <KEY>.json, or <KEY>.<stamp>.json
// when the plain name was taken.
func (j *journal) archived() func(string) bool {
	keys := map[string]bool{}
	for _, name := range dirNames(filepath.Join(j.ticketsDir, "archive")) {
		if m := journalArchiveRe.FindStringSubmatch(name); m != nil {
			keys[m[1]] = true
		} else if key, ok := strings.CutSuffix(name, ".json"); ok {
			keys[key] = true
		}
	}
	return func(key string) bool { return keys[key] }
}

// journalReduce is what the journal follows of each ticket, its deploys to the dev env named env among
// it ("" for none).
func journalReduce(tickets []ledgerTicket, env string) map[string]journalTicket {
	out := make(map[string]journalTicket, len(tickets))
	for _, t := range tickets {
		jt := journalTicket{Status: t.Status, Next: t.Next, Updated: t.Updated}
		for repo, r := range t.Repos {
			if r.PR == "" {
				continue
			}
			if jt.PRs == nil {
				jt.PRs = map[string]journalPR{}
			}
			jt.PRs[repo] = journalPR{URL: r.PR, State: r.State, CI: r.CI, MergedAt: journalDeref(r.MergedAt)}
		}
		if d := t.Deploy[env]; env != "" && d != nil {
			jt.DeployAt, jt.Apps = d.At, d.Apps
		}
		if t.JiraSync != nil {
			jt.Jira = t.JiraSync.Status
		}
		out[t.Key] = jt
	}
	return out
}

// journalDeref is the string s points to, "" for none.
func journalDeref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// journalStamp is the time of a change: when, if that is after the last save (so it is this
// change's), else now.
func journalStamp(when string, saved, now time.Time) string {
	if t := parseRFC3339(when); t.After(saved) && !t.After(now) {
		return rfc3339(t)
	}
	return rfc3339(now)
}

// journalTicketLines are the lines of what changed between two looks at the tickets. A status or next
// change takes the ticket's updated when that moved too since the last save, as the tool stamps it
// with the change; a deploy takes its own time, and a PR that merged its merge time.
func journalTicketLines(prev, cur map[string]journalTicket, archived func(string) bool, saved, now time.Time) []journalLine {
	var lines []journalLine
	at := rfc3339(now)
	for _, key := range slices.Sorted(maps.Keys(prev)) {
		if _, ok := cur[key]; ok {
			continue
		}
		to := journalRemoved
		if archived(key) {
			to = journalArchived
		}
		lines = append(lines, journalLine{At: at, Kind: journalKindTicket, Key: journalStr(key), To: to})
	}
	for _, key := range slices.Sorted(maps.Keys(cur)) {
		c := cur[key]
		p, known := prev[key]
		if !known {
			lines = append(lines, journalLine{At: at, Kind: journalKindTicket, Key: journalStr(key), To: journalAdded})
		}
		moved := at
		if c.Updated != p.Updated {
			moved = journalStamp(c.Updated, saved, now)
		}
		if c.Status != p.Status {
			lines = append(lines, journalLine{At: moved, Kind: journalKindStatus, Key: journalStr(key), From: journalStr(p.Status), To: c.Status})
		}
		if c.Next != p.Next {
			lines = append(lines, journalLine{At: moved, Kind: journalKindNext, Key: journalStr(key), To: c.Next})
		}
		for _, repo := range slices.Sorted(maps.Keys(c.PRs)) {
			cp, pp := c.PRs[repo], p.PRs[repo]
			if pp.URL != cp.URL {
				pp = journalPR{}
			}
			if cp.State != pp.State && cp.State != "" {
				when := at
				if cp.State == journalMerged && cp.MergedAt != "" {
					when = journalStamp(cp.MergedAt, saved, now)
				}
				lines = append(lines, journalLine{At: when, Kind: journalKindPR, Key: journalStr(key), Repo: repo, URL: cp.URL, From: journalStr(pp.State), To: cp.State})
			}
			if cp.CI != pp.CI && cp.CI != "" {
				lines = append(lines, journalLine{At: at, Kind: journalKindCI, Key: journalStr(key), Repo: repo, URL: cp.URL, From: journalStr(pp.CI), To: cp.CI})
			}
		}
		if c.DeployAt != p.DeployAt && c.DeployAt != "" {
			lines = append(lines, journalLine{At: journalStamp(c.DeployAt, saved, now), Kind: journalKindDeploy, Key: journalStr(key), Apps: slices.Clone(c.Apps)})
		}
		if c.Jira != p.Jira && c.Jira != "" {
			lines = append(lines, journalLine{At: at, Kind: journalKindJira, Key: journalStr(key), From: journalStr(p.Jira), To: c.Jira})
		}
	}
	return lines
}

// journalLockOf is the lock as the ledger read it; nil when nobody holds it.
func journalLockOf(s *devEnvState) *journalLock {
	if s == nil || s.Lock == nil {
		return nil
	}
	return &journalLock{Ticket: s.Lock.Ticket, Since: s.Lock.Since, Expires: s.Lock.Expires, State: s.Lock.State, Granted: s.Lock.Granted}
}

// journalLockLines are the lines of what happened to the dev env's lock between two looks: taken (by
// another ticket, again, extended after it expired, or taken up by the waiter it was handed to),
// granted (handed to the first waiter, whose session has not taken it up yet), expired, released
// (let go, or handed on to the next waiter before it ran out), or lapsed: a lock handed to a waiter
// that ran out before its session took it up, and that the next ticket command then passed on to
// another ticket or let go free, its ticket going to the back of the queue while its session lives
// (the queue's passed line) or out of it. A lock handed over and taken up between two looks reads as
// taken. The revoke route writes revoked lines of its own.
func journalLockLines(prev, cur *journalLock, saved, now time.Time) []journalLine {
	line := func(at string, l *journalLock, to string) journalLine {
		return journalLine{At: at, Kind: journalKindLock, Key: journalStr(l.Ticket), To: to}
	}
	if cur == nil && prev == nil {
		return nil
	}
	var lines []journalLine
	// A lock handed over ends with the next lock, even the same ticket's: the hand-over lapsed, or its
	// session let it go and took the lock anew.
	if prev != nil && (cur == nil || prev.Ticket != cur.Ticket || prev.Granted && prev.Since != cur.Since) {
		went, at := now, rfc3339(now) // when the lock went from prev: the next holder's since, else this look
		if cur != nil {
			went, at = parseRFC3339(cur.Since), journalStamp(cur.Since, saved, now)
		}
		ranOut := prev.State != journalLockAlive || parseRFC3339(prev.Expires).Before(went)
		switch {
		case prev.Granted && ranOut:
			if prev.State == journalLockAlive {
				lines = append(lines, line(journalStamp(prev.Expires, saved, now), prev, journalExpired))
			}
			lines = append(lines, line(at, prev, journalLapsed))
		case cur == nil:
			lines = append(lines, line(at, prev, journalReleased))
		case prev.State != journalLockAlive:
		case ranOut:
			lines = append(lines, line(journalStamp(prev.Expires, saved, now), prev, journalExpired))
		default:
			lines = append(lines, line(at, prev, journalReleased))
		}
	}
	if cur == nil {
		return lines
	}
	same := prev != nil && prev.Ticket == cur.Ticket && prev.Since == cur.Since
	switch {
	case !same && cur.Granted:
		lines = append(lines, line(journalStamp(cur.Since, saved, now), cur, journalGranted))
	case !same || prev.Granted && !cur.Granted || prev.State != journalLockAlive && cur.State == journalLockAlive:
		lines = append(lines, line(journalStamp(cur.Since, saved, now), cur, journalTaken))
	}
	if cur.State != journalLockAlive && (!same || prev.State == journalLockAlive) {
		lines = append(lines, line(journalStamp(cur.Expires, saved, now), cur, journalExpired))
	}
	return lines
}

// journalQueueOf is the tickets waiting for the lock as the ledger read them, in order.
func journalQueueOf(s *devEnvState) []string {
	out := []string{}
	if s != nil {
		for _, w := range s.Queue {
			out = append(out, w.Ticket)
		}
	}
	return out
}

// journalQueueLines are the lines of what happened in the dev env's queue between two looks: the
// tickets that joined it, or came back to its back passed over once the lock handed to them lapsed
// (passed, as the lock's lapsed line tells), those whose place among the others changed (moved), each
// with its place as the look saw it, and those that left it without the lock (removed: taken out,
// dropped once their waiter stopped polling and their ticket had no live Claude session, or gone back
// to To Do); one that left it holding the lock got its turn, as the lock's lines tell. A place is
// among the live waiters, as the queue numbers them; a dead one has none.
func journalQueueLines(prev []string, s *devEnvState, lock *journalLock, saved, now time.Time) []journalLine {
	var cur []devEnvWaiter
	if s != nil {
		cur = s.Queue
	}
	waits := map[string]bool{}
	for _, w := range cur {
		waits[w.Ticket] = true
	}
	waited := map[string]bool{}
	var lines, stayed []journalLine
	var before, after []string
	at := rfc3339(now)
	for _, key := range prev {
		waited[key] = true
		switch {
		case waits[key]:
			before = append(before, key)
		case lock == nil || lock.Ticket != key:
			lines = append(lines, journalLine{At: at, Kind: journalKindQueue, Key: journalStr(key), To: journalRemoved})
		}
	}
	for _, w := range cur {
		pos := 0
		if w.Pos != nil {
			pos = *w.Pos
		}
		if !waited[w.Ticket] {
			to, at := journalJoined, w.Since
			if w.Passed != "" {
				to, at = journalPassed, w.Passed
			}
			lines = append(lines, journalLine{At: journalStamp(at, saved, now), Kind: journalKindQueue, Key: journalStr(w.Ticket), To: to, Pos: pos})
			continue
		}
		after = append(after, w.Ticket)
		stayed = append(stayed, journalLine{At: at, Kind: journalKindQueue, Key: journalStr(w.Ticket), To: journalMoved, Pos: pos})
	}
	moved := journalMovedOf(before, after)
	for _, l := range stayed {
		if moved[*l.Key] {
			lines = append(lines, l)
		}
	}
	return lines
}

// journalMovedOf names the tickets whose place among the others changed between two orders of the
// same tickets: those outside the longest run of them the two orders share, which is what moving
// one of them leaves in place. Of two that swapped places, the one that came forward moved.
func journalMovedOf(before, after []string) map[string]bool {
	n, m := len(before), len(after)
	common := make([][]int, n+1) // common[i][j]: the longest run before[i:] and after[j:] share
	for i := range common {
		common[i] = make([]int, m+1)
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if before[i] == after[j] {
				common[i][j] = common[i+1][j+1] + 1
			} else {
				common[i][j] = max(common[i+1][j], common[i][j+1])
			}
		}
	}
	kept := map[string]bool{}
	for i, j := 0, 0; i < n && j < m; {
		switch {
		case before[i] == after[j]:
			kept[before[i]] = true
			i, j = i+1, j+1
		case common[i+1][j] > common[i][j+1]:
			i++
		default:
			j++
		}
	}
	moved := map[string]bool{}
	for _, key := range after {
		if !kept[key] {
			moved[key] = true
		}
	}
	return moved
}

// reviewRounds reads the rounds of the review store; false when its directory cannot be read.
func (j *journal) reviewRounds() ([]journalRound, bool) {
	ents, err := os.ReadDir(j.reviewsDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, true
	}
	if err != nil {
		return nil, false
	}
	var rounds []journalRound
	for _, e := range ents {
		if !reviewNameRe.MatchString(e.Name()) {
			continue
		}
		r, ok := j.reviews.load(filepath.Join(j.reviewsDir, e.Name()), decodeLoose[review])
		if !ok {
			continue
		}
		for _, rd := range r.Rounds {
			rounds = append(rounds, journalRound{Workspace: r.Workspace, N: rd.N, Verdict: rd.Verdict, Submitted: rd.Submitted})
		}
	}
	j.reviews.sweep()
	return rounds, true
}

// journalSeenRounds lists the rounds of each workspace, as the state keeps them.
func journalSeenRounds(rounds []journalRound) map[string][]int {
	seen := map[string][]int{}
	for _, rd := range rounds {
		if !slices.Contains(seen[rd.Workspace], rd.N) {
			seen[rd.Workspace] = append(seen[rd.Workspace], rd.N)
		}
	}
	for ws := range seen {
		slices.Sort(seen[ws])
	}
	return seen
}

// journalReviewLines are the lines of the rounds sent since the last look, at the time each was
// sent, and the rounds to remember: those of the reviews still kept. A first look records none.
func journalReviewLines(prev map[string][]int, rounds []journalRound, spacesDir string) ([]journalLine, map[string][]int) {
	seen := journalSeenRounds(rounds)
	if prev == nil {
		return nil, seen
	}
	var lines []journalLine
	for _, rd := range rounds {
		to := ""
		switch rd.Verdict {
		case verdictChanges:
			to = journalSent
		case verdictApproved:
			to = journalApproved
		}
		if to == "" || slices.Contains(prev[rd.Workspace], rd.N) {
			continue
		}
		lines = append(lines, journalLine{At: rfc3339(rd.Submitted), Kind: journalKindReview, Key: journalStr(journalSpaceKey(rd.Workspace, spacesDir)),
			To: to, Round: rd.N, Path: rd.Workspace})
	}
	slices.SortStableFunc(lines, func(a, b journalLine) int { return strings.Compare(a.At, b.At) })
	return lines, seen
}

// journalSpaceKey is the ticket of a ticket workspace, <spaces_dir>/<KEY>, or of a group of its stack
// (stackTicketPath); "" for another path.
func journalSpaceKey(path, spacesDir string) string {
	rel, ok := strings.CutPrefix(filepath.Clean(stackTicketPath(spacesDir, path)), spacesDir+string(filepath.Separator))
	if !ok {
		return ""
	}
	key, _, _ := strings.Cut(rel, string(filepath.Separator))
	if journalJiraKeyRe.MatchString(key) || isNoTicketKey(key) {
		return key
	}
	return ""
}

// journalProcID names a Claude process for as long as it lives: its pid and its start time.
func journalProcID(p claudeProc) string {
	return fmt.Sprintf("claude:%d:%s", p.PID, normalizeSpace(p.ProcStart))
}

// journalPaneID names a terminal for as long as it lives: its tmux session and its creation time.
func journalPaneID(p *tmuxPane) string {
	return fmt.Sprintf("tmux:%s:%d", p.Session, p.Created)
}

// sessions is the sessions alive now: the live Claude processes (procs; procsOK false when the
// registry could not be read), and the terminals running something other than claude. A source that
// cannot be read keeps what the last look saw of it.
func (j *journal) sessions(ctx context.Context, tickets []ledgerTicket, registered map[string]string, prev map[string]journalSession,
	procs []claudeProc, procsOK bool) map[string]journalSession {
	known := map[string]bool{}
	bySession := maps.Clone(registered)
	if bySession == nil {
		bySession = map[string]string{}
	}
	for _, t := range tickets {
		known[t.Key] = true
		for id := range t.Sessions {
			if _, ok := bySession[id]; !ok {
				bySession[id] = t.Key
			}
		}
	}
	cur := map[string]journalSession{}
	panes, panesErr := j.panes(ctx, j.socket)
	for id, s := range prev {
		claude := strings.HasPrefix(id, "claude:")
		if claude && !procsOK || !claude && panesErr != nil {
			cur[id] = s
		}
	}
	if procsOK {
		for _, p := range procs {
			pane := journalPaneOf(p, panes)
			key := bySession[p.SessionID]
			name := p.Name
			if pane != nil {
				key = cmp.Or(key, pane.Ticket)
				name = cmp.Or(name, pane.Session)
			}
			start := ""
			if t, err := time.Parse(lstartLayout, normalizeSpace(p.ProcStart)); err == nil {
				start = rfc3339(t)
			}
			cur[journalProcID(p)] = journalSession{Agent: agentClaude, Key: cmp.Or(key, j.keyInPath(p.CWD, known)), Name: name, CWD: p.CWD,
				ID: p.SessionID, Start: start}
		}
	}
	if panesErr == nil {
		for _, pane := range panesBySession(panes) {
			agent := paneAgent(pane)
			if agent == agentClaude || pane.Dead {
				continue
			}
			cwd := cmp.Or(pane.CWD, pane.Workspace)
			key := cmp.Or(pane.Ticket, j.keyInPath(pane.Workspace, known), j.keyInPath(pane.CWD, known))
			cur[journalPaneID(pane)] = journalSession{Agent: agent, Key: key, Name: pane.Session, CWD: cwd, Start: rfc3339(secTime(pane.Created))}
		}
	}
	return cur
}

// journalPaneOf is the terminal pane a Claude process runs in: the one its registry entry names, or
// the one whose process it is.
func journalPaneOf(p claudeProc, panes []tmuxPane) *tmuxPane {
	session, paneID, ok := tmuxPaneOf(p.Tmux)
	for i := range panes {
		if ok && panes[i].Session == session && panes[i].PaneID == paneID || panes[i].PanePID == p.PID {
			return &panes[i]
		}
	}
	return nil
}

// keyInPath finds the ticket a path works for: a ticket workspace, <spaces_dir>/<KEY>, or a
// worktree, .claude/worktrees/<KEY>, of a ticket the ledger knows.
func (j *journal) keyInPath(path string, known map[string]bool) string {
	if path == "" {
		return ""
	}
	if key := journalSpaceKey(path, j.spacesDir); key != "" {
		return key
	}
	if m := dashWorktreeRe.FindStringSubmatch(path); m != nil && known[m[1]] {
		return m[1]
	}
	return ""
}

// journalSessionLines are the lines of the sessions started and ended between two looks. A start
// takes the time the session started, when known; an end is seen now, which after a gap is approx.
// A first look records none.
func journalSessionLines(prev, cur map[string]journalSession, now time.Time, gap bool) []journalLine {
	if prev == nil {
		return nil
	}
	var lines []journalLine
	for _, id := range slices.Sorted(maps.Keys(prev)) {
		if _, ok := cur[id]; ok {
			continue
		}
		s := prev[id]
		lines = append(lines, journalLine{At: rfc3339(now), Kind: journalKindSession, Key: journalStr(s.Key), To: journalEnded,
			Agent: s.Agent, ID: s.ID, Name: s.Name, CWD: s.CWD, Approx: gap})
	}
	for _, id := range slices.Sorted(maps.Keys(cur)) {
		if _, ok := prev[id]; ok {
			continue
		}
		s := cur[id]
		at, approx := s.Start, false
		if at == "" {
			at, approx = rfc3339(now), gap
		}
		lines = append(lines, journalLine{At: at, Kind: journalKindSession, Key: journalStr(s.Key), To: journalStarted,
			Agent: s.Agent, ID: s.ID, Name: s.Name, CWD: s.CWD, Approx: approx})
	}
	return lines
}

// taskFileInfo is what a file resource holds: its name as uploaded, its size and its type as sniffed.
type taskFileInfo struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Type string `json:"type"`
}

// taskRef is the ticket and the pull request a task is about, each "" for none.
type taskRef struct {
	Ticket string `json:"ticket"`
	PR     string `json:"pr"`
}

// taskWork is where a task is being worked on: a no-ticket item's session for code, a task space
// otherwise.
type taskWork struct {
	Kind    string `json:"kind"`
	Key     string `json:"key,omitempty"`
	Path    string `json:"path,omitempty"`
	Started string `json:"started"`
}
