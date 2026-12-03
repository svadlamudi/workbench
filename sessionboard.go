//go:build darwin || linux

package main

// sessionboard.go: the sessions of no ticket the board parked or dismissed. A session card shows in
// the Implementing column of the board's section of no epic; parked, it shows in Parked instead, and
// dismissed, nowhere but under the Done column's Show dismissed. <config dir>/sessions-board.json
// keeps each session's mark, {"<session id>": {"state": "parked"|"dismissed", "at": RFC3339}}, with
// the time the dashboard last listed the session (seen), written whole through a temporary file; a
// server without a config file keeps the marks in memory. GET /api/dashboard lists them as
// sessionBoard, and POST /api/sessions/board {id, state} parks a session, dismisses it or ("")
// restores it to Implementing, each change a line of the journal. A session that shows activity
// after it was marked comes back by itself: the dashboard's build drops its mark and journals it
// restored. The mark of a session the dashboard has not listed for sessionBoardKeep goes.

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

const (
	sessionBoardFile = "sessions-board.json"
	sessionBoardKeep = 30 * 24 * time.Hour // a mark outlives the last listing of its session this long
	sessionSeenStep  = 24 * time.Hour      // how far behind a mark's seen may fall before it is written again
	maxSessionID     = 256                 // the longest session id POST /api/sessions/board takes
)

// What the board does with a session, and what a journal line says of a session put back.
const (
	sessionParked    = "parked"
	sessionDismissed = "dismissed"
	sessionRestored  = "restored"
)

var errNotListed = errors.New("the board does not list it: it ended, or the board has not listed it yet")

// sessionEntry is a session's mark as the file keeps it, with when the dashboard last listed the
// session, to within sessionSeenStep.
type sessionEntry struct {
	sessionMark
	Seen string `json:"seen,omitempty"`
}

// seen is when the dashboard last listed the session: when the mark was set, until it listed it since.
func (e sessionEntry) seen() time.Time { return parseRFC3339(cmp.Or(e.Seen, e.At)) }

// sessionInfo is what the last build listed of a session: the name its card leads with and its
// directory, which the journal lines about it name, and its last activity.
type sessionInfo struct {
	name, cwd string
	active    time.Time
}

// sessionBoard keeps a server's marks, and what its dashboard last listed of each session.
type sessionBoard struct {
	path    string // the file; "" keeps the marks in memory
	journal string // the journal's directory; "" for none
	now     func() time.Time

	mu     sync.Mutex
	marks  map[string]sessionEntry // by session id; nil until loaded
	listed map[string]sessionInfo  // the sessions the last build listed, by id
}

// sessionBoards holds each server's board, which its dashboard and its route share.
var sessionBoards sync.Map // *server -> *sessionBoard

func init() {
	routeRegistrars = append(routeRegistrars, registerSessionBoard)
	sessionMarksOf = func(s *server) sessionMarks {
		if sb, ok := sessionBoards.Load(s); ok {
			return sb.(*sessionBoard)
		}
		return nil
	}
}

// registerSessionBoard adds POST /api/sessions/board where the terminals are, as the other session
// routes are, the marks kept beside the config file.
func registerSessionBoard(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	fresh := &sessionBoard{journal: journalDir(s.cfg), now: time.Now}
	if s.cfg.path != "" {
		fresh.path = filepath.Join(filepath.Dir(s.cfg.path), sessionBoardFile)
	}
	sb, _ := sessionBoards.LoadOrStore(s, fresh)
	mux.HandleFunc("POST /api/sessions/board", sb.(*sessionBoard).handle)
}

// handle is POST /api/sessions/board {id, state}: parked or dismissed marks the session of that id,
// one the dashboard lists, so; "" restores it to Implementing. It answers {sessionBoard}, the marks
// as GET /api/dashboard lists them, and 404 for a session to mark that the dashboard does not list.
func (sb *sessionBoard) handle(w http.ResponseWriter, r *http.Request) {
	if err := termCrossOrigin.Check(r); err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	id, state := v.Get("id"), v.Get("state")
	switch {
	case id == "" || len(id) > maxSessionID:
		httpErr(w, http.StatusBadRequest, errors.New("name the session by its id"))
		return
	case state != "" && state != sessionParked && state != sessionDismissed:
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad state %q: parked, dismissed, or empty to restore the session", state))
		return
	}
	marks, err := sb.set(id, state)
	switch {
	case errors.Is(err, errNotListed):
		httpErr(w, http.StatusNotFound, err)
	case err != nil:
		httpErr(w, http.StatusInternalServerError, err)
	default:
		writeJSON(w, map[string]any{"sessionBoard": marks})
	}
}

// set marks the session of id parked or dismissed, or with state "" drops its mark, saving the file
// and journaling the change; the mark it has already is no change. Only a session the dashboard
// listed last can be marked, and a change the file does not take is undone.
func (sb *sessionBoard) set(id, state string) (map[string]sessionMark, error) {
	sb.mu.Lock()
	defer sb.mu.Unlock()
	sb.load()
	old, had := sb.marks[id]
	info, listed := sb.listed[id]
	switch {
	case had && old.State == state, !had && state == "":
		return sb.view(), nil
	case state != "" && !listed:
		return nil, fmt.Errorf("no session %s: %w", id, errNotListed)
	}
	now, to := sb.now(), cmp.Or(state, sessionRestored)
	if state == "" {
		delete(sb.marks, id)
	} else {
		sb.marks[id] = sessionEntry{sessionMark: sessionMark{State: state, At: rfc3339(now)}, Seen: rfc3339(now)}
	}
	if err := sb.save(); err != nil {
		if had {
			sb.marks[id] = old
		} else {
			delete(sb.marks, id)
		}
		return nil, err
	}
	sb.record(sessionLine(info, to, now))
	return sb.view(), nil
}

// sync takes the sessions a build lists and answers the marks as of now: the mark of a session that
// showed activity since it was set goes, the session coming back to Implementing, and is journaled
// restored; the others note that the build listed their sessions; and when the listing is whole (no
// source of it failed), the marks of sessions not listed for sessionBoardKeep go. It saves what
// changed.
func (sb *sessionBoard) sync(sessions []*dashSession, whole bool, now time.Time) map[string]sessionMark {
	sb.mu.Lock()
	defer sb.mu.Unlock()
	sb.load()
	sb.listed = make(map[string]sessionInfo, len(sessions))
	for _, s := range sessions {
		sb.listed[s.ID] = sessionInfoOf(s)
	}
	var lines []journalLine
	changed := false
	for _, id := range slices.Sorted(maps.Keys(sb.marks)) {
		e := sb.marks[id]
		info, ok := sb.listed[id]
		switch {
		case ok && cameBack(info.active, e.At):
			delete(sb.marks, id)
			lines = append(lines, sessionLine(info, sessionRestored, now))
		case ok && now.Sub(e.seen()) >= sessionSeenStep:
			e.Seen = rfc3339(now)
			sb.marks[id] = e
		case !ok && whole && now.Sub(e.seen()) > sessionBoardKeep:
			delete(sb.marks, id)
		default:
			continue
		}
		changed = true
	}
	if changed {
		if err := sb.save(); err != nil {
			slog.Warn("cannot save the board's sessions", "path", sb.path, "error", err)
		}
		sb.record(lines...)
	}
	return sb.view()
}

// cameBack reports whether a session showed activity after its mark was set at: its last activity
// later than at, to the second, the precision of the times the mark and the dashboard tell.
func cameBack(active time.Time, at string) bool {
	return active.Truncate(time.Second).After(parseRFC3339(at))
}

// view is the marks as GET /api/dashboard lists them, {} for none: a copy the board never changes.
func (sb *sessionBoard) view() map[string]sessionMark {
	out := make(map[string]sessionMark, len(sb.marks))
	for id, e := range sb.marks {
		out[id] = e.sessionMark
	}
	return out
}

// marksOf lists the marks of the terminals named, by their ids tmux:<name>, sorted: those that end
// with them, never another session's working where they did.
func (sb *sessionBoard) marksOf(names []string) []string {
	sb.mu.Lock()
	defer sb.mu.Unlock()
	sb.load()
	var ids []string
	for _, name := range names {
		if _, ok := sb.marks["tmux:"+name]; ok {
			ids = append(ids, "tmux:"+name)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids)
}

// unmark drops the marks of ids, as for the sessions of a ticket cleaned up, saving the file; a change
// the file does not take is undone.
func (sb *sessionBoard) unmark(ids []string) error {
	sb.mu.Lock()
	defer sb.mu.Unlock()
	sb.load()
	was := maps.Clone(sb.marks)
	for _, id := range ids {
		delete(sb.marks, id)
	}
	if err := sb.save(); err != nil {
		sb.marks = was
		return err
	}
	return nil
}

// load reads the marks, once. A file that does not parse counts as none, and so does a mark of any
// other state.
func (sb *sessionBoard) load() {
	if sb.marks != nil {
		return
	}
	sb.marks = map[string]sessionEntry{}
	if sb.path == "" {
		return
	}
	data, err := os.ReadFile(sb.path)
	if err != nil {
		return
	}
	var marks map[string]sessionEntry
	if err := json.Unmarshal(data, &marks); err != nil {
		slog.Warn("ignoring the board's sessions", "path", sb.path, "error", err)
		return
	}
	for id, e := range marks {
		if e.State == sessionParked || e.State == sessionDismissed {
			sb.marks[id] = e
		}
	}
}

func (sb *sessionBoard) save() error {
	if sb.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(sb.marks, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(sb.path, append(data, '\n'))
}

// record appends lines about sessions to the journal.
func (sb *sessionBoard) record(lines ...journalLine) {
	if err := journalAppend(sb.journal, lines...); err != nil {
		slog.Warn("cannot record a session's place on the board in the journal", "error", err)
	}
}

// sessionLine is the journal line of a session parked, dismissed or restored (to): a session line of
// no ticket naming the session and its directory. It has no agent, so that it never pairs with the
// session watcher's started and ended lines, which readers pair by agent and id or name.
func sessionLine(info sessionInfo, to string, now time.Time) journalLine {
	return journalLine{At: rfc3339(now), Kind: journalKindSession, Key: journalStr(""), To: to, Name: info.name, CWD: info.cwd}
}

// sessionInfoOf is what the board keeps of a session a build lists: the name its card leads with,
// its tmux session's or else Claude's own, its directory and its last activity.
func sessionInfoOf(s *dashSession) sessionInfo {
	name := s.Name
	if s.Tmux != nil && s.Tmux.Session != "" {
		name = s.Tmux.Session
	}
	return sessionInfo{name: name, cwd: cmp.Or(s.CWD, s.Workspace), active: s.lastActive}
}

func journalStr(s string) *string { return &s }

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

// sessionMark is what the board did with a session of no ticket: parked or dismissed it, and when.
type sessionMark struct {
	State string `json:"state"` // parked or dismissed
	At    string `json:"at"`
}

// sessionMarks is where a server keeps the sessions the board parked or dismissed (sessionboard.go).
// sync hears of the sessions a build lists, whole when no source of them failed, and answers the
// marks as of then: those of the sessions that showed activity since are dropped. sessionMarksOf
// finds a server's; there are none where terminals are off, or on systems without them.
type sessionMarks interface {
	sync(sessions []*dashSession, whole bool, now time.Time) map[string]sessionMark
}

const journalKindSession = "session"

var sessionMarksOf = func(*server) sessionMarks { return nil }
