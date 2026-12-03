//go:build darwin || linux

package terminal

import (
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// boardNow is when the tests park and dismiss sessions.
var boardNow = time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)

const boardClaudeID = "33333333-3333-4333-8333-333333333333"

// boardEnv is a server's session board on a clock of its own, keeping its file and journal in dir
// when the server has a config file there.
type boardEnv struct {
	t     *testing.T
	sb    *SessionBoard
	mux   *http.ServeMux
	clock *testkit.InboxClock
	dir   string
}

func boardSetup(t *testing.T, configFile bool) *boardEnv {
	t.Helper()
	e := &boardEnv{t: t, mux: http.NewServeMux(), clock: &testkit.InboxClock{T: boardNow}, dir: t.TempDir()}
	cfg := &configpkg.Config{Listen: "127.0.0.1:7878"}
	if configFile {
		cfg.Path = filepath.Join(e.dir, "config.json")
	}
	s := server.ServerWith(cfg)
	RegisterSessionBoard(s, e.mux)
	e.sb = SessionMarksOf(s).(*SessionBoard)
	e.sb.Now = e.clock.Now
	return e
}

// boardShell is a shell of Workbench's terminals, last active at active.
func boardShell(name string, active time.Time) *board.DashSession {
	return &board.DashSession{ID: "tmux:" + name, Agent: "shell", Name: name, CWD: "/h/src/app", Tmux: &board.TmuxPane{Session: name}, LastActiveAt: active}
}

// boardClaude is a claude running in another app, last active at active.
func boardClaude(active time.Time) *board.DashSession {
	return &board.DashSession{ID: boardClaudeID, Agent: "claude", Name: "web-7", CWD: "/h/src/web", Host: &board.SessionHost{App: "GoLand"}, LastActiveAt: active}
}

// list has the board hear of a build listing sessions, whole, and answers the marks.
func (e *boardEnv) list(sessions ...*board.DashSession) map[string]SessionMark {
	return e.sb.Sync(sessions, true, e.clock.Now())
}

// set posts a change that must succeed and answers the marks.
func (e *boardEnv) set(id, state string) map[string]SessionMark {
	e.t.Helper()
	rec := testkit.Call(e.t, e.mux, "POST", "/api/sessions/board", map[string]string{"id": id, "state": state})
	if rec.Code != http.StatusOK {
		e.t.Fatalf("%s %q: %d %s", id, state, rec.Code, rec.Body)
	}
	return testkit.Decode[struct {
		SessionBoard map[string]SessionMark `json:"sessionBoard"`
	}](e.t, rec).SessionBoard
}

// file is the marks the file holds.
func (e *boardEnv) file() map[string]SessionEntry {
	e.t.Helper()
	data, err := os.ReadFile(filepath.Join(e.dir, SessionBoardFile))
	if err != nil {
		e.t.Fatal(err)
	}
	var marks map[string]SessionEntry
	if err := json.Unmarshal(data, &marks); err != nil {
		e.t.Fatalf("%s: %v", data, err)
	}
	return marks
}

// journal is the lines the journal holds, oldest file first.
func (e *boardEnv) journal() []string {
	e.t.Helper()
	files, _ := filepath.Glob(filepath.Join(e.dir, journalpkg.JournalDirName, "*.jsonl"))
	slices.Sort(files)
	var lines []string
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			e.t.Fatal(err)
		}
		lines = append(lines, strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")...)
	}
	return lines
}

func TestSessionBoardParksDismissesAndRestores(t *testing.T) {
	e := boardSetup(t, true)
	shell, claude := boardShell("adhoc-sh-1", boardNow.Add(-time.Hour)), boardClaude(boardNow.Add(-2*time.Hour))
	if got := e.list(shell, claude); got == nil || len(got) != 0 {
		t.Fatalf("marks before any = %#v, want an empty map", got)
	}
	if got, want := e.set(shell.ID, SessionParked), map[string]SessionMark{shell.ID: BoardMark(SessionParked, boardNow)}; !maps.Equal(got, want) {
		t.Fatalf("parked: %v, want %v", got, want)
	}
	e.clock.Advance(time.Minute)
	e.set(boardClaudeID, SessionDismissed)
	e.set(shell.ID, SessionParked) // parked already: no change, no line
	e.clock.Advance(time.Minute)
	got := e.set(shell.ID, SessionDismissed)
	want := map[string]SessionMark{shell.ID: BoardMark(SessionDismissed, boardNow.Add(2*time.Minute)), boardClaudeID: BoardMark(SessionDismissed, boardNow.Add(time.Minute))}
	if !maps.Equal(got, want) {
		t.Fatalf("dismissed: %v, want %v", got, want)
	}
	if file := e.file(); len(file) != 2 || file[shell.ID].SessionMark != want[shell.ID] || file[shell.ID].Seen != timex.RFC3339(boardNow.Add(2*time.Minute)) {
		t.Errorf("file = %+v", file)
	}
	e.clock.Advance(time.Minute)
	if got := e.set(boardClaudeID, ""); !maps.Equal(got, map[string]SessionMark{shell.ID: want[shell.ID]}) {
		t.Fatalf("restored: %v", got)
	}
	e.set(boardClaudeID, "") // restored already: no change, no line
	if file := e.file(); len(file) != 1 {
		t.Errorf("file after the restore = %+v", file)
	}
	wantLines := []string{
		`{"at":"2026-10-19T12:00:00Z","kind":"session","key":"","to":"parked","name":"adhoc-sh-1","cwd":"/h/src/app"}`,
		`{"at":"2026-10-19T12:01:00Z","kind":"session","key":"","to":"dismissed","name":"web-7","cwd":"/h/src/web"}`,
		`{"at":"2026-10-19T12:02:00Z","kind":"session","key":"","to":"dismissed","name":"adhoc-sh-1","cwd":"/h/src/app"}`,
		`{"at":"2026-10-19T12:03:00Z","kind":"session","key":"","to":"restored","name":"web-7","cwd":"/h/src/web"}`,
	}
	if lines := e.journal(); !slices.Equal(lines, wantLines) {
		t.Errorf("journal:\n%s\nwant:\n%s", strings.Join(lines, "\n"), strings.Join(wantLines, "\n"))
	}

	// a server started again reads the marks back
	again := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", Path: filepath.Join(e.dir, "config.json")})
	RegisterSessionBoard(again, http.NewServeMux())
	if got := SessionMarksOf(again).Sync([]*board.DashSession{shell}, true, e.clock.Now()); !maps.Equal(got, map[string]SessionMark{shell.ID: want[shell.ID]}) {
		t.Errorf("read back: %v", got)
	}
}

func TestSessionBoardRefuses(t *testing.T) {
	e := boardSetup(t, true)
	e.list(boardShell("adhoc-sh-1", boardNow.Add(-time.Hour)))
	for _, tc := range []struct {
		body map[string]string
		code int
		says string
	}{
		{map[string]string{"id": "tmux:adhoc-sh-1", "state": "done"}, http.StatusBadRequest, "bad state"},
		{map[string]string{"state": SessionParked}, http.StatusBadRequest, "name the session"},
		{map[string]string{"id": strings.Repeat("x", maxSessionID+1), "state": SessionParked}, http.StatusBadRequest, "name the session"},
		{map[string]string{"id": "tmux:gone-sh-1", "state": SessionParked}, http.StatusNotFound, "does not list"},
		{map[string]string{"id": boardClaudeID, "state": SessionDismissed}, http.StatusNotFound, "does not list"},
	} {
		rec := testkit.Call(t, e.mux, "POST", "/api/sessions/board", tc.body)
		if rec.Code != tc.code || !strings.Contains(rec.Body.String(), tc.says) {
			t.Errorf("%v: %d %s, want %d saying %q", tc.body, rec.Code, rec.Body, tc.code, tc.says)
		}
	}
	if rec := testkit.Call(t, e.mux, "GET", "/api/sessions/board", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET: %d, want 405", rec.Code)
	}
	req := httptest.NewRequest("POST", "/api/sessions/board", strings.NewReader(`{"id":"tmux:adhoc-sh-1","state":"parked"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-site: %d, want 403", rec.Code)
	}
	if got := e.set("tmux:gone-sh-1", ""); len(got) != 0 {
		t.Errorf("restoring a session with no mark: %v", got)
	}
	if _, err := os.Stat(filepath.Join(e.dir, SessionBoardFile)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a refused change wrote the file: %v", err)
	}
	if lines := e.journal(); len(lines) != 0 {
		t.Errorf("a refused change was journaled: %v", lines)
	}
}

func TestSessionBoardKeepsAChangeTheFileRefuses(t *testing.T) {
	e := boardSetup(t, true)
	shell := boardShell("adhoc-sh-1", boardNow.Add(-time.Hour))
	e.list(shell)
	if err := os.Mkdir(filepath.Join(e.dir, SessionBoardFile), 0o700); err != nil { // a directory in the file's place
		t.Fatal(err)
	}
	if rec := testkit.Call(t, e.mux, "POST", "/api/sessions/board", map[string]string{"id": shell.ID, "state": SessionParked}); rec.Code != http.StatusInternalServerError {
		t.Fatalf("code = %d, want 500: %s", rec.Code, rec.Body)
	}
	if got := e.list(shell); len(got) != 0 {
		t.Errorf("marks after a failed save = %v, want none", got)
	}
	if lines := e.journal(); len(lines) != 0 {
		t.Errorf("a change not saved was journaled: %v", lines)
	}
}

func TestSessionBoardComesBackOnActivity(t *testing.T) {
	e := boardSetup(t, true)
	shell, claude := boardShell("adhoc-sh-1", boardNow.Add(-30*time.Second)), boardClaude(boardNow.Add(-time.Hour))
	e.list(shell, claude)
	e.clock.T = boardNow.Add(500 * time.Millisecond) // the mark says 12:00:00
	e.set(shell.ID, SessionParked)
	e.set(boardClaudeID, SessionDismissed)
	shell.LastActiveAt = boardNow.Add(900 * time.Millisecond) // within the second it was parked in
	if got := e.list(shell, claude); len(got) != 2 {
		t.Fatalf("activity within the mark's second: %v", got)
	}
	shell.LastActiveAt = boardNow.Add(time.Second)
	e.clock.Advance(5 * time.Second)
	if got, want := e.list(shell, claude), map[string]SessionMark{boardClaudeID: BoardMark(SessionDismissed, boardNow)}; !maps.Equal(got, want) {
		t.Fatalf("after the shell's activity: %v, want %v", got, want)
	}
	if file := e.file(); len(file) != 1 || file[boardClaudeID].State != SessionDismissed {
		t.Errorf("file = %+v", file)
	}
	lines := e.journal()
	if len(lines) != 3 || lines[2] != `{"at":"2026-10-19T12:00:05Z","kind":"session","key":"","to":"restored","name":"adhoc-sh-1","cwd":"/h/src/app"}` {
		t.Errorf("journal:\n%s", strings.Join(lines, "\n"))
	}
	claude.LastActiveAt = time.Time{} // no activity known: it stays
	if got := e.list(shell, claude); len(got) != 1 {
		t.Errorf("a session of no known activity came back: %v", got)
	}
}

func TestSessionBoardPrunesTheLongGone(t *testing.T) {
	e := boardSetup(t, true)
	day := 24 * time.Hour
	entry := func(state string, at, seen time.Duration) SessionEntry {
		e := SessionEntry{SessionMark: BoardMark(state, boardNow.Add(-at))}
		if seen > 0 {
			e.Seen = timex.RFC3339(boardNow.Add(-seen))
		}
		return e
	}
	old := map[string]SessionEntry{
		"tmux:gone-old": entry(SessionParked, 40*day, 31*day),
		"tmux:gone-new": entry(SessionDismissed, 40*day, 29*day),
		"tmux:unseen":   entry(SessionParked, 31*day, 0), // seen when it was parked
		"tmux:here":     entry(SessionParked, 40*day, 40*day),
		"tmux:odd":      {SessionMark: SessionMark{State: "done", At: timex.RFC3339(boardNow)}},
	}
	data, _ := json.Marshal(old)
	testkit.WriteFile(t, filepath.Join(e.dir, SessionBoardFile), string(data))
	here := boardShell("here", boardNow.Add(-41*day))
	if got := e.sb.Sync([]*board.DashSession{here}, false, boardNow); len(got) != 4 {
		t.Fatalf("a listing not whole prunes nothing: %v", got)
	}
	if seen := e.file()["tmux:here"].Seen; seen != timex.RFC3339(boardNow) {
		t.Errorf("a listed session's seen = %q, want now", seen)
	}
	got := e.sb.Sync([]*board.DashSession{here}, true, boardNow)
	if keys := slices.Sorted(maps.Keys(got)); !slices.Equal(keys, []string{"tmux:gone-new", "tmux:here"}) {
		t.Errorf("after a whole listing: %v, want the sessions listed within 30 days", keys)
	}
	if file := e.file(); len(file) != 2 {
		t.Errorf("file = %+v", file)
	}
	if lines := e.journal(); len(lines) != 0 {
		t.Errorf("pruning was journaled: %v", lines)
	}
	e.sb.Sync([]*board.DashSession{here}, true, boardNow.Add(12*time.Hour)) // seen a day at most behind: no write
	if seen := e.file()["tmux:here"].Seen; seen != timex.RFC3339(boardNow) {
		t.Errorf("seen written again after 12 hours: %q", seen)
	}
}

func TestSessionBoardInMemory(t *testing.T) {
	e := boardSetup(t, false)
	shell := boardShell("adhoc-sh-1", boardNow.Add(-time.Hour))
	e.list(shell)
	if got := e.set(shell.ID, SessionParked); len(got) != 1 || e.sb.Path != "" || e.sb.journal != "" {
		t.Errorf("marks = %v, path %q, journal %q", got, e.sb.Path, e.sb.journal)
	}
	if ents, _ := os.ReadDir(e.dir); len(ents) != 0 {
		t.Errorf("a server without a config file wrote %v", ents)
	}
}

func TestRegisterSessionBoard_OnlyWhereTerminalsAre(t *testing.T) {
	for _, tc := range []struct {
		listen string
		allow  bool
		want   int
	}{
		{"127.0.0.1:7878", false, http.StatusBadRequest},
		{"localhost:7878", false, http.StatusBadRequest},
		{"0.0.0.0:7878", false, http.StatusNotFound},
		{"0.0.0.0:7878", true, http.StatusBadRequest},
	} {
		mux := http.NewServeMux()
		RegisterSessionBoard(server.ServerWith(&configpkg.Config{Listen: tc.listen, AllowRemoteTerminals: tc.allow}), mux)
		if rec := testkit.Call(t, mux, "POST", "/api/sessions/board", map[string]string{}); rec.Code != tc.want {
			t.Errorf("listen %s remote %v: code = %d, want %d", tc.listen, tc.allow, rec.Code, tc.want)
		}
	}
}
