//go:build darwin || linux

package terminal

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

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/timex"
)

const (
	SessionBoardFile = "sessions-board.json"
	sessionBoardKeep = 30 * 24 * time.Hour // a mark outlives the last listing of its session this long
	sessionSeenStep  = 24 * time.Hour      // how far behind a mark's seen may fall before it is written again
	maxSessionID     = 256                 // the longest session id POST /api/sessions/board takes
)

// What the board does with a session, and what a journal line says of a session put back.
const (
	SessionParked    = "parked"
	SessionDismissed = "dismissed"
	sessionRestored  = "restored"
)

var errNotListed = errors.New("the board does not list it: it ended, or the board has not listed it yet")

// SessionEntry is a session's mark as the file keeps it, with when the dashboard last listed the
// session, to within sessionSeenStep.
type SessionEntry struct {
	SessionMark
	Seen string `json:"seen,omitempty"`
}

// seen is when the dashboard last listed the session: when the mark was set, until it listed it since.
func (e SessionEntry) seen() time.Time { return timex.ParseRFC3339(cmp.Or(e.Seen, e.At)) }

// SessionInfo is what the last build listed of a session: the name its card leads with and its
// directory, which the journal lines about it name, and its last activity.
type SessionInfo struct {
	Name, Cwd string `json:"-"`
	active    time.Time
}

// SessionBoard keeps a server's marks, and what its dashboard last listed of each session.
type SessionBoard struct {
	Path    string           `json:"-"` // the file; "" keeps the marks in memory
	journal string           // the journal's directory; "" for none
	Now     func() time.Time `json:"-"`

	Mu     sync.Mutex              `json:"-"`
	Marks  map[string]SessionEntry `json:"-"` // by session id; nil until loaded
	Listed map[string]SessionInfo  `json:"-"` // the sessions the last build listed, by id
}

// SessionBoards holds each server's board, which its dashboard and its route share.
var SessionBoards serverpkg.PerServer // *server -> *SessionBoard

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, RegisterSessionBoard)
	SessionMarksOf = func(s *serverpkg.Server) sessionMarks {
		if sb, ok := SessionBoards.Load(s); ok {
			return sb.(*SessionBoard)
		}
		return nil
	}
}

// RegisterSessionBoard adds POST /api/sessions/board where the terminals are, as the other session
// routes are, the marks kept beside the config file.
func RegisterSessionBoard(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	fresh := &SessionBoard{journal: journalpkg.JournalDir(s.Cfg), Now: time.Now}
	if s.Cfg.Path != "" {
		fresh.Path = filepath.Join(filepath.Dir(s.Cfg.Path), SessionBoardFile)
	}
	sb, _ := SessionBoards.LoadOrStore(s, fresh)
	mux.HandleFunc("POST /api/sessions/board", sb.(*SessionBoard).handle)
}

// handle is POST /api/sessions/board {id, state}: parked or dismissed marks the session of that id,
// one the dashboard lists, so; "" restores it to Implementing. It answers {SessionBoard}, the marks
// as GET /api/dashboard lists them, and 404 for a session to mark that the dashboard does not list.
func (sb *SessionBoard) handle(w http.ResponseWriter, r *http.Request) {
	if err := TermCrossOrigin.Check(r); err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	id, state := v.Get("id"), v.Get("state")
	switch {
	case id == "" || len(id) > maxSessionID:
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("name the session by its id"))
		return
	case state != "" && state != SessionParked && state != SessionDismissed:
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad state %q: parked, dismissed, or empty to restore the session", state))
		return
	}
	marks, err := sb.set(id, state)
	switch {
	case errors.Is(err, errNotListed):
		httpx.HTTPErr(w, http.StatusNotFound, err)
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
	default:
		httpx.WriteJSON(w, map[string]any{"sessionBoard": marks})
	}
}

// set marks the session of id parked or dismissed, or with state "" drops its mark, saving the file
// and journaling the change; the mark it has already is no change. Only a session the dashboard
// listed last can be marked, and a change the file does not take is undone.
func (sb *SessionBoard) set(id, state string) (map[string]SessionMark, error) {
	sb.Mu.Lock()
	defer sb.Mu.Unlock()
	sb.Load()
	old, had := sb.Marks[id]
	info, listed := sb.Listed[id]
	switch {
	case had && old.State == state, !had && state == "":
		return sb.view(), nil
	case state != "" && !listed:
		return nil, fmt.Errorf("no session %s: %w", id, errNotListed)
	}
	now, to := sb.Now(), cmp.Or(state, sessionRestored)
	if state == "" {
		delete(sb.Marks, id)
	} else {
		sb.Marks[id] = SessionEntry{SessionMark: SessionMark{State: state, At: timex.RFC3339(now)}, Seen: timex.RFC3339(now)}
	}
	if err := sb.save(); err != nil {
		if had {
			sb.Marks[id] = old
		} else {
			delete(sb.Marks, id)
		}
		return nil, err
	}
	sb.record(sessionLine(info, to, now))
	return sb.view(), nil
}

// Sync takes the sessions a build lists and answers the marks as of now: the mark of a session that
// showed activity since it was set goes, the session coming back to Implementing, and is journaled
// restored; the others note that the build listed their sessions; and when the listing is whole (no
// source of it failed), the marks of sessions not listed for sessionBoardKeep go. It saves what
// changed.
func (sb *SessionBoard) Sync(sessions []*board.DashSession, whole bool, now time.Time) map[string]SessionMark {
	sb.Mu.Lock()
	defer sb.Mu.Unlock()
	sb.Load()
	sb.Listed = make(map[string]SessionInfo, len(sessions))
	for _, s := range sessions {
		sb.Listed[s.ID] = sessionInfoOf(s)
	}
	var lines []journalpkg.JournalLine
	changed := false
	for _, id := range slices.Sorted(maps.Keys(sb.Marks)) {
		e := sb.Marks[id]
		info, ok := sb.Listed[id]
		switch {
		case ok && cameBack(info.active, e.At):
			delete(sb.Marks, id)
			lines = append(lines, sessionLine(info, sessionRestored, now))
		case ok && now.Sub(e.seen()) >= sessionSeenStep:
			e.Seen = timex.RFC3339(now)
			sb.Marks[id] = e
		case !ok && whole && now.Sub(e.seen()) > sessionBoardKeep:
			delete(sb.Marks, id)
		default:
			continue
		}
		changed = true
	}
	if changed {
		if err := sb.save(); err != nil {
			slog.Warn("cannot save the board's sessions", "path", sb.Path, "error", err)
		}
		sb.record(lines...)
	}
	return sb.view()
}

// cameBack reports whether a session showed activity after its mark was set at: its last activity
// later than at, to the second, the precision of the times the mark and the dashboard tell.
func cameBack(active time.Time, at string) bool {
	return active.Truncate(time.Second).After(timex.ParseRFC3339(at))
}

// view is the marks as GET /api/dashboard lists them, {} for none: a copy the board never changes.
func (sb *SessionBoard) view() map[string]SessionMark {
	out := make(map[string]SessionMark, len(sb.Marks))
	for id, e := range sb.Marks {
		out[id] = e.SessionMark
	}
	return out
}

// MarksOf lists the marks of the terminals named, by their ids tmux:<name>, sorted: those that end
// with them, never another session's working where they did.
func (sb *SessionBoard) MarksOf(names []string) []string {
	sb.Mu.Lock()
	defer sb.Mu.Unlock()
	sb.Load()
	var ids []string
	for _, name := range names {
		if _, ok := sb.Marks["tmux:"+name]; ok {
			ids = append(ids, "tmux:"+name)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids)
}

// Unmark drops the marks of ids, as for the sessions of a ticket cleaned up, saving the file; a change
// the file does not take is undone.
func (sb *SessionBoard) Unmark(ids []string) error {
	sb.Mu.Lock()
	defer sb.Mu.Unlock()
	sb.Load()
	was := maps.Clone(sb.Marks)
	for _, id := range ids {
		delete(sb.Marks, id)
	}
	if err := sb.save(); err != nil {
		sb.Marks = was
		return err
	}
	return nil
}

// Load reads the marks, once. A file that does not parse counts as none, and so does a mark of any
// other state.
func (sb *SessionBoard) Load() {
	if sb.Marks != nil {
		return
	}
	sb.Marks = map[string]SessionEntry{}
	if sb.Path == "" {
		return
	}
	data, err := os.ReadFile(sb.Path)
	if err != nil {
		return
	}
	var marks map[string]SessionEntry
	if err := json.Unmarshal(data, &marks); err != nil {
		slog.Warn("ignoring the board's sessions", "path", sb.Path, "error", err)
		return
	}
	for id, e := range marks {
		if e.State == SessionParked || e.State == SessionDismissed {
			sb.Marks[id] = e
		}
	}
}

func (sb *SessionBoard) save() error {
	if sb.Path == "" {
		return nil
	}
	data, err := json.MarshalIndent(sb.Marks, "", "  ")
	if err != nil {
		return err
	}
	return fsx.WriteFileAtomic(sb.Path, append(data, '\n'))
}

// record appends lines about sessions to the journal.
func (sb *SessionBoard) record(lines ...journalpkg.JournalLine) {
	if err := journalpkg.JournalAppend(sb.journal, lines...); err != nil {
		slog.Warn("cannot record a session's place on the board in the journal", "error", err)
	}
}

// sessionLine is the journal line of a session parked, dismissed or restored (to): a session line of
// no ticket naming the session and its directory. It has no agent, so that it never pairs with the
// session watcher's started and ended lines, which readers pair by agent and id or name.
func sessionLine(info SessionInfo, to string, now time.Time) journalpkg.JournalLine {
	return journalpkg.JournalLine{At: timex.RFC3339(now), Kind: journalpkg.JournalKindSession, Key: journalpkg.JournalStr(""), To: to, Name: info.Name, CWD: info.Cwd}
}

// sessionInfoOf is what the board keeps of a session a build lists: the name its card leads with,
// its tmux session's or else Claude's own, its directory and its last activity.
func sessionInfoOf(s *board.DashSession) SessionInfo {
	name := s.Name
	if s.Tmux != nil && s.Tmux.Session != "" {
		name = s.Tmux.Session
	}
	return SessionInfo{Name: name, Cwd: cmp.Or(s.CWD, s.Workspace), active: s.LastActiveAt}
}

// SessionMark is what the board did with a session of no ticket: parked or dismissed it, and when.
type SessionMark struct {
	State string `json:"state"` // parked or dismissed
	At    string `json:"at"`
}

// sessionMarks is where a server keeps the sessions the board parked or dismissed (sessionboard.go).
// sync hears of the sessions a build lists, whole when no source of them failed, and answers the
// marks as of then: those of the sessions that showed activity since are dropped. SessionMarksOf
// finds a server's; there are none where terminals are off, or on systems without them.
type sessionMarks interface {
	Sync(sessions []*board.DashSession, whole bool, now time.Time) map[string]SessionMark
}

var SessionMarksOf = func(*serverpkg.Server) sessionMarks { return nil }
