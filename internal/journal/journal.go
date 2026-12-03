//go:build darwin || linux

package journal

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/timex"
)

const (
	JournalEvery    = 30 * time.Second // between two looks of the watcher
	JournalGap      = 2 * time.Minute  // a state saved longer ago than this leaves a gap
	JournalScanTime = 15 * time.Second // the most one look may take for its tmux and ps calls
	JournalDirName  = "journal"
	JournalState    = "state.json"
)

// The kinds of journal lines. The watcher writes the ledger's, the reviews' and the sessions', the
// board session lines of its own (sessionboard.go), the ticket lines of the tickets taken back to To
// Do (tickettodo.go) and tracked (tickettrack.go) and the lock lines of the locks revoked
// (devenv.go); the task routes write JournalKindTask, and the refresh journalKindJiraMerge for each
// ticket whose issue it took to its lane's status, or could not (ticketmerge.go), apart from the
// watcher's jira lines of the ledger's Jira status.
const (
	JournalKindStatus   = "status"
	journalKindNext     = "next"
	journalKindPR       = "pr"
	journalKindCI       = "ci"
	journalKindDeploy   = "deploy"
	journalKindQueue    = "queue" // the dev env's lock's
	journalKindJira     = "jira"
	JournalKindBaseline = "baseline"
	journalKindReview   = "review"
	JournalKindTask     = "task"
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

// JournalWatch has the routes start a server's watcher. The tests turn it off, so that the servers
// they build never read the user's ledger, sessions or terminals; they run their watchers by hand.
var JournalWatch = true

var (
	// journalMu serializes this process's appends to the journal: the watcher's and the task routes'.
	journalMu sync.Mutex
	// JournalArchiveRe is the name the ticket tool's archive gives a ticket whose plain name is taken:
	// <KEY>.<yyyymmddHHMMSS>.json.
	JournalArchiveRe = regexp.MustCompile(`^(.+)\.[0-9]{14}\.json$`)
	// journalJiraKeyRe is a Jira key that makes up a whole name, as a ticket workspace's directory.
	journalJiraKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+$`)
)

// JournalLine is a line of the journal. at and kind are always there; the other fields only for the
// kinds they belong to. key and from are pointers so that a kind keeping them can say "".
type JournalLine struct {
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
	Ref      *TaskRef         `json:"ref,omitempty"`
	Work     *TaskWork        `json:"work,omitempty"`
	Resource *JournalResource `json:"resource,omitempty"`
	Approx   bool             `json:"approx,omitempty"`
}

// JournalResource is the resource a task line of to "resource" added to a task or deleted from it.
type JournalResource struct {
	Op    string        `json:"op"` // added or deleted
	ID    string        `json:"id"`
	Kind  string        `json:"kind"`
	Title string        `json:"title"`
	URL   string        `json:"url,omitempty"`
	File  *TaskFileInfo `json:"file,omitempty"`
}

// JournalDir is where the journal of a server configured from a file is kept; "" without a file.
func JournalDir(cfg *configpkg.Config) string {
	if cfg.Path == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(cfg.Path), JournalDirName)
}

// JournalAppend appends lines to the journal in dir, each to the file of its UTC month, a file's
// lines in one write.
func JournalAppend(dir string, lines ...JournalLine) error {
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

// JournalStateFile is what the watcher saw last, and when.
type JournalStateFile struct {
	Saved    string                    `json:"saved"`
	Tickets  map[string]JournalTicket  `json:"tickets"`
	Lock     *journalLock              `json:"lock"`
	Queue    []string                  `json:"queue"`    // the tickets waiting for the lock, in order; null in a state from before the queue
	Reviews  map[string][]int          `json:"reviews"`  // by workspace: the rounds recorded
	Sessions map[string]JournalSession `json:"sessions"` // by JournalProcID or JournalPaneID
}

// JournalTicket is what the journal follows of a ticket.
type JournalTicket struct {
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

// JournalSession is a session as the watcher first saw it.
type JournalSession struct {
	Agent string `json:"agent"` // claude, codex or shell
	Key   string `json:"key,omitempty"`
	Name  string `json:"name,omitempty"`
	CWD   string `json:"cwd,omitempty"`
	ID    string `json:"id,omitempty"`    // the conversation a Claude process was on
	Start string `json:"start,omitempty"` // when it started, when that is known
}

// JournalRound is a review round sent.
type JournalRound struct {
	Workspace string
	N         int
	Verdict   string
	Submitted time.Time
}

// JournalReduce is what the journal follows of each ticket, its deploys to the dev env named env among
// it ("" for none).
func JournalReduce(tickets []ledger.LedgerTicket, env string) map[string]JournalTicket {
	out := make(map[string]JournalTicket, len(tickets))
	for _, t := range tickets {
		jt := JournalTicket{Status: t.Status, Next: t.Next, Updated: t.Updated}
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
	if t := timex.ParseRFC3339(when); t.After(saved) && !t.After(now) {
		return timex.RFC3339(t)
	}
	return timex.RFC3339(now)
}

// JournalTicketLines are the lines of what changed between two looks at the tickets. A status or next
// change takes the ticket's updated when that moved too since the last save, as the tool stamps it
// with the change; a deploy takes its own time, and a PR that merged its merge time.
func JournalTicketLines(prev, cur map[string]JournalTicket, archived func(string) bool, saved, now time.Time) []JournalLine {
	var lines []JournalLine
	at := timex.RFC3339(now)
	for _, key := range slices.Sorted(maps.Keys(prev)) {
		if _, ok := cur[key]; ok {
			continue
		}
		to := journalRemoved
		if archived(key) {
			to = journalArchived
		}
		lines = append(lines, JournalLine{At: at, Kind: JournalKindTicket, Key: JournalStr(key), To: to})
	}
	for _, key := range slices.Sorted(maps.Keys(cur)) {
		c := cur[key]
		p, known := prev[key]
		if !known {
			lines = append(lines, JournalLine{At: at, Kind: JournalKindTicket, Key: JournalStr(key), To: journalAdded})
		}
		moved := at
		if c.Updated != p.Updated {
			moved = journalStamp(c.Updated, saved, now)
		}
		if c.Status != p.Status {
			lines = append(lines, JournalLine{At: moved, Kind: JournalKindStatus, Key: JournalStr(key), From: JournalStr(p.Status), To: c.Status})
		}
		if c.Next != p.Next {
			lines = append(lines, JournalLine{At: moved, Kind: journalKindNext, Key: JournalStr(key), To: c.Next})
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
				lines = append(lines, JournalLine{At: when, Kind: journalKindPR, Key: JournalStr(key), Repo: repo, URL: cp.URL, From: JournalStr(pp.State), To: cp.State})
			}
			if cp.CI != pp.CI && cp.CI != "" {
				lines = append(lines, JournalLine{At: at, Kind: journalKindCI, Key: JournalStr(key), Repo: repo, URL: cp.URL, From: JournalStr(pp.CI), To: cp.CI})
			}
		}
		if c.DeployAt != p.DeployAt && c.DeployAt != "" {
			lines = append(lines, JournalLine{At: journalStamp(c.DeployAt, saved, now), Kind: journalKindDeploy, Key: JournalStr(key), Apps: slices.Clone(c.Apps)})
		}
		if c.Jira != p.Jira && c.Jira != "" {
			lines = append(lines, JournalLine{At: at, Kind: journalKindJira, Key: JournalStr(key), From: JournalStr(p.Jira), To: c.Jira})
		}
	}
	return lines
}

// JournalLockOf is the lock as the ledger read it; nil when nobody holds it.
func JournalLockOf(s *ledger.DevEnvState) *journalLock {
	if s == nil || s.Lock == nil {
		return nil
	}
	return &journalLock{Ticket: s.Lock.Ticket, Since: s.Lock.Since, Expires: s.Lock.Expires, State: s.Lock.State, Granted: s.Lock.Granted}
}

// JournalLockLines are the lines of what happened to the dev env's lock between two looks: taken (by
// another ticket, again, extended after it expired, or taken up by the waiter it was handed to),
// granted (handed to the first waiter, whose session has not taken it up yet), expired, released
// (let go, or handed on to the next waiter before it ran out), or lapsed: a lock handed to a waiter
// that ran out before its session took it up, and that the next ticket command then passed on to
// another ticket or let go free, its ticket going to the back of the queue while its session lives
// (the queue's passed line) or out of it. A lock handed over and taken up between two looks reads as
// taken. The revoke route writes revoked lines of its own.
func JournalLockLines(prev, cur *journalLock, saved, now time.Time) []JournalLine {
	line := func(at string, l *journalLock, to string) JournalLine {
		return JournalLine{At: at, Kind: JournalKindLock, Key: JournalStr(l.Ticket), To: to}
	}
	if cur == nil && prev == nil {
		return nil
	}
	var lines []JournalLine
	// A lock handed over ends with the next lock, even the same ticket's: the hand-over lapsed, or its
	// session let it go and took the lock anew.
	if prev != nil && (cur == nil || prev.Ticket != cur.Ticket || prev.Granted && prev.Since != cur.Since) {
		went, at := now, timex.RFC3339(now) // when the lock went from prev: the next holder's since, else this look
		if cur != nil {
			went, at = timex.ParseRFC3339(cur.Since), journalStamp(cur.Since, saved, now)
		}
		ranOut := prev.State != journalLockAlive || timex.ParseRFC3339(prev.Expires).Before(went)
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

// JournalQueueOf is the tickets waiting for the lock as the ledger read them, in order.
func JournalQueueOf(s *ledger.DevEnvState) []string {
	out := []string{}
	if s != nil {
		for _, w := range s.Queue {
			out = append(out, w.Ticket)
		}
	}
	return out
}

// JournalQueueLines are the lines of what happened in the dev env's queue between two looks: the
// tickets that joined it, or came back to its back passed over once the lock handed to them lapsed
// (passed, as the lock's lapsed line tells), those whose place among the others changed (moved), each
// with its place as the look saw it, and those that left it without the lock (removed: taken out,
// dropped once their waiter stopped polling and their ticket had no live Claude session, or gone back
// to To Do); one that left it holding the lock got its turn, as the lock's lines tell. A place is
// among the live waiters, as the queue numbers them; a dead one has none.
func JournalQueueLines(prev []string, s *ledger.DevEnvState, lock *journalLock, saved, now time.Time) []JournalLine {
	var cur []ledger.DevEnvWaiter
	if s != nil {
		cur = s.Queue
	}
	waits := map[string]bool{}
	for _, w := range cur {
		waits[w.Ticket] = true
	}
	waited := map[string]bool{}
	var lines, stayed []JournalLine
	var before, after []string
	at := timex.RFC3339(now)
	for _, key := range prev {
		waited[key] = true
		switch {
		case waits[key]:
			before = append(before, key)
		case lock == nil || lock.Ticket != key:
			lines = append(lines, JournalLine{At: at, Kind: journalKindQueue, Key: JournalStr(key), To: journalRemoved})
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
			lines = append(lines, JournalLine{At: journalStamp(at, saved, now), Kind: journalKindQueue, Key: JournalStr(w.Ticket), To: to, Pos: pos})
			continue
		}
		after = append(after, w.Ticket)
		stayed = append(stayed, JournalLine{At: at, Kind: journalKindQueue, Key: JournalStr(w.Ticket), To: journalMoved, Pos: pos})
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

// JournalSeenRounds lists the rounds of each workspace, as the state keeps them.
func JournalSeenRounds(rounds []JournalRound) map[string][]int {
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

// JournalReviewLines are the lines of the rounds sent since the last look, at the time each was
// sent, and the rounds to remember: those of the reviews still kept. A first look records none.
func JournalReviewLines(prev map[string][]int, rounds []JournalRound, spacesDir string) ([]JournalLine, map[string][]int) {
	seen := JournalSeenRounds(rounds)
	if prev == nil {
		return nil, seen
	}
	var lines []JournalLine
	for _, rd := range rounds {
		to := ""
		switch rd.Verdict {
		case VerdictChanges:
			to = journalSent
		case VerdictApproved:
			to = journalApproved
		}
		if to == "" || slices.Contains(prev[rd.Workspace], rd.N) {
			continue
		}
		lines = append(lines, JournalLine{At: timex.RFC3339(rd.Submitted), Kind: journalKindReview, Key: JournalStr(JournalSpaceKey(rd.Workspace, spacesDir)),
			To: to, Round: rd.N, Path: rd.Workspace})
	}
	slices.SortStableFunc(lines, func(a, b JournalLine) int { return strings.Compare(a.At, b.At) })
	return lines, seen
}

// JournalSpaceKey is the ticket of a ticket workspace, <spaces_dir>/<KEY>, or of a group of its stack
// (StackTicketPath); "" for another path.
func JournalSpaceKey(path, spacesDir string) string {
	rel, ok := strings.CutPrefix(filepath.Clean(ledger.StackTicketPath(spacesDir, path)), spacesDir+string(filepath.Separator))
	if !ok {
		return ""
	}
	key, _, _ := strings.Cut(rel, string(filepath.Separator))
	if journalJiraKeyRe.MatchString(key) || keys.IsNoTicketKey(key) {
		return key
	}
	return ""
}

// JournalProcID names a Claude process for as long as it lives: its pid and its start time.
func JournalProcID(p ledger.ClaudeProc) string {
	return fmt.Sprintf("claude:%d:%s", p.PID, NormalizeSpace(p.ProcStart))
}

// JournalPaneID names a terminal for as long as it lives: its tmux session and its creation time.
func JournalPaneID(p *board.TmuxPane) string {
	return fmt.Sprintf("tmux:%s:%d", p.Session, p.Created)
}

// JournalPaneOf is the terminal pane a Claude process runs in: the one its registry entry names, or
// the one whose process it is.
func JournalPaneOf(p ledger.ClaudeProc, panes []board.TmuxPane) *board.TmuxPane {
	session, paneID, ok := board.TmuxPaneOf(p.Tmux)
	for i := range panes {
		if ok && panes[i].Session == session && panes[i].PaneID == paneID || panes[i].PanePID == p.PID {
			return &panes[i]
		}
	}
	return nil
}

// JournalSessionLines are the lines of the sessions started and ended between two looks. A start
// takes the time the session started, when known; an end is seen now, which after a gap is approx.
// A first look records none.
func JournalSessionLines(prev, cur map[string]JournalSession, now time.Time, gap bool) []JournalLine {
	if prev == nil {
		return nil
	}
	var lines []JournalLine
	for _, id := range slices.Sorted(maps.Keys(prev)) {
		if _, ok := cur[id]; ok {
			continue
		}
		s := prev[id]
		lines = append(lines, JournalLine{At: timex.RFC3339(now), Kind: JournalKindSession, Key: JournalStr(s.Key), To: journalEnded,
			Agent: s.Agent, ID: s.ID, Name: s.Name, CWD: s.CWD, Approx: gap})
	}
	for _, id := range slices.Sorted(maps.Keys(cur)) {
		if _, ok := prev[id]; ok {
			continue
		}
		s := cur[id]
		at, approx := s.Start, false
		if at == "" {
			at, approx = timex.RFC3339(now), gap
		}
		lines = append(lines, JournalLine{At: at, Kind: JournalKindSession, Key: JournalStr(s.Key), To: journalStarted,
			Agent: s.Agent, ID: s.ID, Name: s.Name, CWD: s.CWD, Approx: approx})
	}
	return lines
}

// TaskFileInfo is what a file resource holds: its name as uploaded, its size and its type as sniffed.
type TaskFileInfo struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Type string `json:"type"`
}

// TaskRef is the ticket and the pull request a task is about, each "" for none.
type TaskRef struct {
	Ticket string `json:"ticket"`
	PR     string `json:"pr"`
}

// TaskWork is where a task is being worked on: a no-ticket item's session for code, a task space
// otherwise.
type TaskWork struct {
	Kind    string `json:"kind"`
	Key     string `json:"key,omitempty"`
	Path    string `json:"path,omitempty"`
	Started string `json:"started"`
}

func JournalStr(s string) *string { return &s }

func NormalizeSpace(s string) string { return strings.Join(strings.Fields(s), " ") }

const JournalKindLock = "lock"

const JournalKindSession = "session"

const JournalKindTicket = "ticket"

const VerdictApproved = "approved"

const VerdictChanges = "changes"
