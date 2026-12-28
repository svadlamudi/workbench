package tickets

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/asks"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// standInRestart is a tracker of one record whose rows settle by conversation id.
type standInRestart struct {
	mu      sync.Mutex
	rec     *terminal.RestartRecord
	settled map[string]string // conversation id -> the session it runs in now
	hows    map[string]string // conversation id -> how it was settled
}

func (s *standInRestart) Record() *terminal.RestartRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rec == nil {
		return nil
	}
	rec := *s.rec
	rec.Sessions = slices.Clone(rec.Sessions)
	for i, row := range rec.Sessions {
		if name, ok := s.settled[row.ID]; ok {
			rec.Sessions[i].Resumed, rec.Sessions[i].ResumedAs, rec.Sessions[i].How = "2026-10-15T12:01:00Z", name, s.hows[row.ID]
		}
	}
	return &rec
}

func (s *standInRestart) Answer(boot int64, answer string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rec == nil || s.rec.Boot != boot {
		return terminal.ErrStaleRestart
	}
	if s.rec.Answered == "" {
		s.rec.Answered, s.rec.Answer = "2026-10-15T12:00:30Z", answer
	}
	return nil
}

func (s *standInRestart) SetJob(boot int64, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rec == nil || s.rec.Boot != boot {
		return terminal.ErrStaleRestart
	}
	s.rec.Job = id
	return nil
}

func (s *standInRestart) Resumed(id, name, how string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.settled == nil {
		s.settled, s.hows = map[string]string{}, map[string]string{}
	}
	if _, ok := s.settled[id]; !ok {
		s.settled[id], s.hows[id] = name, how
	}
}

// set replaces the record, as a new restart would.
func (s *standInRestart) set(rec *terminal.RestartRecord) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rec = rec
}

func restartRecord(rows ...terminal.RestartSession) *terminal.RestartRecord {
	return &terminal.RestartRecord{Boot: 1760529600, At: "2026-10-15T11:50:00Z", DetectedAt: "2026-10-15T11:51:00Z", Sessions: rows}
}

// restartEnv is a dashboard env with a restart view on a stand-in tracker and stand-in stored asks.
type restartEnv struct {
	*dashEnv
	tracker *standInRestart
	asks    []asks.Ask
	view    restartView
}

func newRestartEnv(t *testing.T) *restartEnv {
	t.Helper()
	e := &restartEnv{dashEnv: newDashEnv(t), tracker: &standInRestart{}}
	for _, dir := range []string{"DEMO-1/web", "DEMO-3/worker"} {
		if err := os.MkdirAll(filepath.Join(e.spaces, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.view = restartView{
		tracker:  func() restartTracker { return e.tracker },
		openAsks: func() []asks.Ask { return e.asks },
		tilde:    func(path string) string { return strings.Replace(path, e.root+"/", "~/", 1) },
	}
	return e
}

// build is the restart of one dashboard build, read as Build will read it: with the build's tickets,
// between the transcripts' Begin and End.
func (e *restartEnv) build() *RestartView {
	tickets := e.Build(dashDays).Tickets
	e.d.Mu.Lock()
	defer e.d.Mu.Unlock()
	b := &DashBuild{dashboard: e.d, now: testkit.DashNow, SpacesDir: e.spaces}
	e.d.transcripts.Begin(e.projects)
	defer e.d.transcripts.End()
	return e.view.of(b, tickets)
}

// conversation writes the transcript of conversation id, last written at mtime.
func (e *restartEnv) conversation(t *testing.T, id string, mtime time.Time, lines ...string) {
	t.Helper()
	testkit.WriteStamped(t, filepath.Join(e.projects, "-ws-restart", id+".jsonl"), strings.Join(lines, "\n")+"\n", mtime)
}

func rvPrompt(cwd, text, at string) string {
	return fmt.Sprintf(`{"type":"user","isSidechain":false,"message":{"role":"user","content":%q},"uuid":"u-%s","timestamp":%q,"cwd":%q,"origin":{"kind":"human"}}`, text, at, at, cwd)
}

func rvLastPrompt(text string) string {
	return fmt.Sprintf(`{"type":"last-prompt","lastPrompt":%q}`, text)
}

func rvTitle(title string) string { return fmt.Sprintf(`{"type":"ai-title","aiTitle":%q}`, title) }

func rvToolUse(cwd, msg, tool, input, at string) string {
	return fmt.Sprintf(`{"type":"assistant","isSidechain":false,"message":{"id":%q,"role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu-%s","name":%q,"input":%s}]},"timestamp":%q,"cwd":%q}`, msg, msg, tool, input, at, cwd)
}

func rvReply(cwd, msg, text, at string) string {
	return fmt.Sprintf(`{"type":"assistant","isSidechain":false,"message":{"id":%q,"role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":%q}]},"timestamp":%q,"cwd":%q}`, msg, text, at, cwd)
}

func rvTurnEnded(agents int, at string) string {
	return fmt.Sprintf(`{"type":"system","isSidechain":false,"subtype":"turn_duration","durationMs":9000,"pendingBackgroundAgentCount":%d,"timestamp":%q}`, agents, at)
}

func rvInterrupted(msg, at string) string {
	return fmt.Sprintf(`{"type":"user","isSidechain":false,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu-%s","is_error":true,"content":"The user doesn't want to proceed with this tool use."}]},"timestamp":%q}
{"type":"user","isSidechain":false,"message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]},"timestamp":%q}`, msg, at, at)
}

// restartReading is what a row says of what its session was doing, and why it cannot resume.
type restartReading struct {
	Key, Title, Kind, Doing, Reply, ReplyAt, Cant string
	Home, CanStart                                bool
}

func readingOf(r RestartRow) restartReading {
	return restartReading{Key: r.Key, Title: r.Title, Kind: r.Kind, Doing: r.Doing, Reply: r.Reply, ReplyAt: r.ReplyAt, Cant: r.Cant, Home: r.Home, CanStart: r.CanStart}
}

func TestRestartViewRows(t *testing.T) {
	const id = "3f2a9c1e-0000-4000-8000-000000000001"
	at := testkit.DashNow.Add(-30 * time.Minute)
	for _, tc := range []struct {
		name  string
		row   terminal.RestartSession
		lines func(e *restartEnv) []string // nil: no transcript
		asks  func(e *restartEnv) []asks.Ask
		want  restartReading
	}{
		{name: "no transcript", row: terminal.RestartSession{Ticket: "DEMO-2", Role: "ticket"},
			want: restartReading{Key: "DEMO-2", Title: "Rename the button", Kind: "cant", Cant: "no-conversation", Home: true, CanStart: true}},
		{name: "no transcript, no ticket", row: terminal.RestartSession{Role: "adhoc", Workspace: "/ws/scratch"},
			want: restartReading{Key: "scratch", Kind: "cant", Cant: "no-conversation"}},
		{name: "directory gone, no space left", row: terminal.RestartSession{Ticket: "DEMO-2", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				return []string{rvPrompt(filepath.Join(e.root, "gone", "api"), "Run the tests", "2026-10-15T11:20:00Z")}
			},
			want: restartReading{Key: "DEMO-2", Title: "Rename the button", Kind: "cant", Cant: "no-directory", Home: true}},
		{name: "directory gone, its space still there", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				return []string{rvPrompt(filepath.Join(e.root, "gone", "api"), "Run the tests", "2026-10-15T11:20:00Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "cant", Cant: "no-directory", Home: true, CanStart: true}},
		{name: "tool-pending, Bash", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				web := filepath.Join(e.spaces, "DEMO-1", "web")
				return []string{rvPrompt(web, "Run the suite", "2026-10-15T11:20:00Z"),
					rvToolUse(web, "m1", "Bash", `{"command":"go test ./..."}`, "2026-10-15T11:21:00Z"), rvLastPrompt("Run the suite")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "cut", Doing: "running Bash", Home: true}},
		{name: "model-responding", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				return []string{rvPrompt(filepath.Join(e.spaces, "DEMO-1", "web"), "Explain the change", "2026-10-15T11:20:00Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "cut", Doing: "writing its reply", Home: true}},
		{name: "ended with two agents left running", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				web := filepath.Join(e.spaces, "DEMO-1", "web")
				return []string{rvPrompt(web, "Start the agents", "2026-10-15T11:20:00Z"),
					rvReply(web, "m1", "Two agents are on it.", "2026-10-15T11:22:00Z"), rvTurnEnded(2, "2026-10-15T11:22:00Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "cut", Doing: "2 helpers running",
				Reply: "Two agents are on it.", ReplyAt: "2026-10-15T11:22:00Z", Home: true}},
		{name: "ended with one agent left running", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				web := filepath.Join(e.spaces, "DEMO-1", "web")
				return []string{rvPrompt(web, "Start the agent", "2026-10-15T11:20:00Z"),
					rvReply(web, "m1", "One agent is on it.", "2026-10-15T11:22:00Z"), rvTurnEnded(1, "2026-10-15T11:22:00Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "cut", Doing: "1 helper running",
				Reply: "One agent is on it.", ReplyAt: "2026-10-15T11:22:00Z", Home: true}},
		{name: "AskUserQuestion open, two questions", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				web := filepath.Join(e.spaces, "DEMO-1", "web")
				return []string{rvPrompt(web, "Pick names", "2026-10-15T11:20:00Z"),
					rvToolUse(web, "m1", "AskUserQuestion", `{"questions":[{"question":"Which name for the table?"},{"question":"Which for the view?"}]}`, "2026-10-15T11:21:00.000Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "wait", Doing: "asked a question",
				Reply: "Which name for the table? (and 1 more)", ReplyAt: "2026-10-15T11:21:00Z", Home: true}},
		{name: "AskUserQuestion open, one question", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				web := filepath.Join(e.spaces, "DEMO-1", "web")
				return []string{rvPrompt(web, "Pick a name", "2026-10-15T11:20:00Z"),
					rvToolUse(web, "m1", "AskUserQuestion", `{"questions":[{"question":"Which name for the table?"}]}`, "2026-10-15T11:21:00Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "wait", Doing: "asked a question",
				Reply: "Which name for the table?", ReplyAt: "2026-10-15T11:21:00Z", Home: true}},
		{name: "ExitPlanMode open", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				web := filepath.Join(e.spaces, "DEMO-1", "web")
				return []string{rvPrompt(web, "Plan it", "2026-10-15T11:20:00Z"),
					rvToolUse(web, "m1", "ExitPlanMode", `{"plan":"1. Add the table"}`, "2026-10-15T11:21:00Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "wait", Doing: "plan waits for approval",
				Reply: "Approve the plan?", ReplyAt: "2026-10-15T11:21:00Z", Home: true}},
		{name: "ended, an open stored ask for its ticket", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: endedLines, asks: func(e *restartEnv) []asks.Ask {
				return []asks.Ask{{Key: "DEMO-1", Workspace: "/ws/other", State: "open"}}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "wait", Doing: "turn ended",
				Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z", Home: true}},
		{name: "ended, an open stored ask for its workspace", row: terminal.RestartSession{Role: "adhoc", Workspace: "/ws/scratch"},
			lines: endedLines, asks: func(e *restartEnv) []asks.Ask { return []asks.Ask{{Workspace: "/ws/scratch", State: "open"}} },
			want: restartReading{Key: "scratch", Title: "Table work", Kind: "wait", Doing: "turn ended", Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z"}},
		{name: "ended, only an obsolete ask and another ticket's", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket", Workspace: "/ws/DEMO-1"},
			lines: endedLines, asks: func(e *restartEnv) []asks.Ask {
				return []asks.Ask{{Key: "DEMO-1", State: "obsolete"}, {Key: "DEMO-3", Workspace: "/ws/DEMO-3", State: "open"}}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "idle", Doing: "turn ended",
				Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z", Home: true}},
		{name: "ended, no ask", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"}, lines: endedLines,
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "idle", Doing: "turn ended",
				Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z", Home: true}},
		{name: "interrupted", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "ticket"},
			lines: func(e *restartEnv) []string {
				web := filepath.Join(e.spaces, "DEMO-1", "web")
				return []string{rvPrompt(web, "Deploy it", "2026-10-15T11:20:00Z"),
					rvToolUse(web, "m1", "Bash", `{"command":"make deploy"}`, "2026-10-15T11:21:00Z"), rvInterrupted("m1", "2026-10-15T11:21:05Z")}
			},
			want: restartReading{Key: "DEMO-1", Title: "Add the widget", Kind: "idle", Doing: "interrupted by you", Home: true}},
		{name: "a session with no ticket", row: terminal.RestartSession{Role: "adhoc", Workspace: "/ws/scratch"}, lines: endedLines,
			want: restartReading{Key: "scratch", Title: "Table work", Kind: "idle", Doing: "turn ended", Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z"}},
		{name: "an adhoc session of a ticket on the board", row: terminal.RestartSession{Ticket: "DEMO-1", Role: "adhoc"}, lines: endedLines,
			want: restartReading{Key: "DEMO-1", Title: "Table work", Kind: "idle", Doing: "turn ended", Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z"}},
		{name: "a ticket session of a ticket off the board", row: terminal.RestartSession{Ticket: "NEW-9", Role: "ticket"}, lines: endedLines,
			want: restartReading{Key: "NEW-9", Title: "Table work", Kind: "idle", Doing: "turn ended", Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z"}},
		{name: "no ticket, no workspace", row: terminal.RestartSession{Role: "adhoc"}, lines: endedLines,
			want: restartReading{Key: "claude-1", Title: "Table work", Kind: "idle", Doing: "turn ended", Reply: "The table is in.", ReplyAt: "2026-10-15T11:22:00Z"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newRestartEnv(t)
			row := tc.row
			row.ID, row.Name = id, "claude-1"
			e.tracker.rec = restartRecord(row)
			if tc.lines != nil {
				e.conversation(t, id, at, tc.lines(e)...)
			}
			if tc.asks != nil {
				e.asks = tc.asks(e)
			}
			v := e.build()
			if v == nil || len(v.Sessions) != 1 {
				t.Fatalf("got %+v, want one row", v)
			}
			if got := readingOf(v.Sessions[0]); got != tc.want {
				t.Errorf("got  %+v\nwant %+v", got, tc.want)
			}
		})
	}
}

func endedLines(e *restartEnv) []string {
	web := filepath.Join(e.spaces, "DEMO-1", "web")
	return []string{rvPrompt(web, "Add the table", "2026-10-15T11:20:00Z"), rvReply(web, "m1", "The table is in.", "2026-10-15T11:22:00Z"),
		rvTurnEnded(0, "2026-10-15T11:22:00Z"), rvTitle("Table work")}
}

// The rest of a row: the record's own fields, the stamps, where it runs, how, and why it cannot.
func TestRestartViewRowWhole(t *testing.T) {
	e := newRestartEnv(t)
	cut, gone, never := "3f2a9c1e-0000-4000-8000-000000000001", "3f2a9c1e-0000-4000-8000-000000000002", "3f2a9c1e-0000-4000-8000-000000000003"
	web, lost := filepath.Join(e.spaces, "DEMO-1", "web"), filepath.Join(e.root, "gone", "api")
	e.tracker.rec = restartRecord(
		terminal.RestartSession{ID: cut, Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket", Workspace: e.ws("DEMO-1"), Cwd: "/elsewhere", Seen: "2026-10-15T11:40:00Z"},
		terminal.RestartSession{ID: gone, Name: "DEMO-2-1", Ticket: "DEMO-2", Role: "ticket", Workspace: e.ws("DEMO-2"), Cwd: lost, Seen: "2026-10-15T11:48:00Z"},
		terminal.RestartSession{ID: never, Name: "DEMO-3-1", Ticket: "DEMO-3", Role: "ticket", Workspace: e.ws("DEMO-3"), Cwd: web, Seen: "2026-10-15T11:10:00Z"},
	)
	e.conversation(t, cut, testkit.DashNow.Add(-15*time.Minute),
		rvPrompt(web, "Run the suite", "2026-10-15T11:30:00.000Z"), rvToolUse(web, "m1", "Bash", `{"command":"go test ./..."}`, "2026-10-15T11:31:00Z"),
		rvLastPrompt("Run the suite and fix what breaks"))
	e.conversation(t, gone, testkit.DashNow.Add(-50*time.Minute), rvPrompt(lost, "Look", "2026-10-15T11:00:00Z"))
	v := e.build()
	if v == nil {
		t.Fatal("no restart")
	}
	head := *v
	head.Sessions = nil
	if want := (RestartView{Boot: 1760529600, At: "2026-10-15T11:50:00Z", Ended: 3, CarryPrompt: restartCarryPrompt}); !jsonEqual(head, want) {
		t.Errorf("head %+v, want %+v", head, want)
	}
	want := []RestartRow{
		{ID: cut, Name: "DEMO-1-1", Ticket: "DEMO-1", Key: "DEMO-1", Title: "Add the widget", Role: "ticket", Workspace: e.ws("DEMO-1"), Home: true,
			State: "stopped", Kind: "cut", Doing: "running Bash", LastActive: "2026-10-15T11:45:00Z",
			Prompt: "Run the suite and fix what breaks", PromptAt: "2026-10-15T11:30:00Z", CutAt: "2026-10-15T11:45:00Z",
			Dir: web, DirShown: "~/ws/DEMO-1/web", Resume: "claude --resume " + cut},
		{ID: gone, Name: "DEMO-2-1", Ticket: "DEMO-2", Key: "DEMO-2", Title: "Rename the button", Role: "ticket", Workspace: e.ws("DEMO-2"), Home: true,
			State: "stopped", Kind: "cant", LastActive: "2026-10-15T11:48:00Z", PromptAt: "2026-10-15T11:00:00Z", CutAt: "2026-10-15T11:10:00Z",
			Dir: lost, DirShown: "~/gone/api", Resume: "claude --resume " + gone,
			Cant: "no-directory", CantWhy: "the conversation's directory, " + lost + ", is gone, and claude --resume only continues it from there"},
		{ID: never, Name: "DEMO-3-1", Ticket: "DEMO-3", Key: "DEMO-3", Title: "Fix the crash", Role: "ticket", Workspace: e.ws("DEMO-3"), Home: true,
			State: "stopped", Kind: "cant", LastActive: "2026-10-15T11:10:00Z", Dir: web, DirShown: "~/ws/DEMO-1/web", Resume: "claude --resume " + never,
			Cant: "no-conversation", CantWhy: "claude never wrote that conversation: it exited before the first prompt", CanStart: true},
	}
	for i := range want {
		if !jsonEqual(v.Sessions[i], want[i]) {
			t.Errorf("row %d\ngot  %+v\nwant %+v", i, v.Sessions[i], want[i])
		}
	}
}

func jsonEqual(a, b any) bool {
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	return string(ja) == string(jb)
}

// Your last prompt is the transcript's 280-rune snippet cut back to a whole word, its "…" within the
// 280 (house rule 3).
func TestRestartViewPromptCutAtAWord(t *testing.T) {
	e := newRestartEnv(t)
	const id = "3f2a9c1e-0000-4000-8000-000000000001"
	e.tracker.rec = restartRecord(terminal.RestartSession{ID: id, Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket"})
	web := filepath.Join(e.spaces, "DEMO-1", "web")
	e.conversation(t, id, testkit.DashNow.Add(-time.Hour), rvPrompt(web, "Go", "2026-10-15T11:00:00Z"), rvLastPrompt(strings.Repeat("abcd ", 55)+"abcdefgh more"))
	got := e.build().Sessions[0].Prompt
	if want := strings.Repeat("abcd ", 54) + "abcd…"; got != want {
		t.Errorf("prompt %q (%d runes), want %q", got, utf8.RuneCountInString(got), want)
	}
}

// A directory that goes or comes back shows on the next build, though the transcript did not change.
func TestRestartViewDirectoryGoneThenBack(t *testing.T) {
	e := newRestartEnv(t)
	const id = "3f2a9c1e-0000-4000-8000-000000000001"
	api := filepath.Join(e.root, "repos", "api")
	e.tracker.rec = restartRecord(terminal.RestartSession{ID: id, Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket"})
	e.conversation(t, id, testkit.DashNow.Add(-time.Hour), rvPrompt(api, "Run it", "2026-10-15T11:00:00Z"),
		rvToolUse(api, "m1", "Bash", `{"command":"make"}`, "2026-10-15T11:01:00Z"))
	kindOf := func() string { r := e.build().Sessions[0]; return r.Kind + "/" + r.Cant }
	if got := kindOf(); got != "cant/no-directory" {
		t.Fatalf("before: %s, want cant/no-directory", got)
	}
	if err := os.MkdirAll(api, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := kindOf(); got != "cut/" {
		t.Errorf("back: %s, want cut/", got)
	}
	if err := os.Remove(api); err != nil {
		t.Fatal(err)
	}
	if got := kindOf(); got != "cant/no-directory" {
		t.Errorf("gone again: %s, want cant/no-directory", got)
	}
}

func TestRestartViewNull(t *testing.T) {
	const a, b = "3f2a9c1e-0000-4000-8000-000000000001", "3f2a9c1e-0000-4000-8000-000000000002"
	for _, tc := range []struct {
		name    string
		tracker restartTracker
		null    bool
	}{
		{name: "no tracker: the terminals are off", tracker: nil, null: true},
		{name: "no record", tracker: &standInRestart{}, null: true},
		{name: "every row settled", tracker: &standInRestart{rec: restartRecord(terminal.RestartSession{ID: a}, terminal.RestartSession{ID: b}),
			settled: map[string]string{a: "s-1", b: "s-2"}}, null: true},
		{name: "one row left", tracker: &standInRestart{rec: restartRecord(terminal.RestartSession{ID: a}, terminal.RestartSession{ID: b}),
			settled: map[string]string{a: "s-1"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newRestartEnv(t)
			e.view.tracker = func() restartTracker { return tc.tracker }
			if got := e.build(); (got == nil) != tc.null {
				t.Errorf("got %+v, want null %v", got, tc.null)
			}
		})
	}
}

// A settled row stays in the list, in its place, as resumed, saying how: its conversation, or a
// fresh session of its ticket in its place.
func TestRestartViewSettledRowStays(t *testing.T) {
	e := newRestartEnv(t)
	const a, b, c = "3f2a9c1e-0000-4000-8000-000000000001", "3f2a9c1e-0000-4000-8000-000000000002", "3f2a9c1e-0000-4000-8000-000000000003"
	e.tracker.rec = restartRecord(terminal.RestartSession{ID: a, Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket"},
		terminal.RestartSession{ID: b, Name: "DEMO-3-1", Ticket: "DEMO-3", Role: "ticket"},
		terminal.RestartSession{ID: c, Name: "DEMO-4-1", Ticket: "DEMO-4", Role: "ticket"})
	e.tracker.Resumed(a, "DEMO-1-2", "route")
	e.tracker.Resumed(c, "DEMO-4-2", "replaced")
	var got []string
	for _, r := range e.build().Sessions {
		got = append(got, r.ID+" "+r.State+" "+r.ResumedAs+" "+r.How)
	}
	if want := []string{a + " resumed DEMO-1-2 route", b + " stopped  ", c + " resumed DEMO-4-2 replaced"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// Nothing in the restart is an age: two builds with nothing changed say the same.
func TestRestartViewSameBetweenBuilds(t *testing.T) {
	e := newRestartEnv(t)
	const id = "3f2a9c1e-0000-4000-8000-000000000001"
	e.tracker.rec = restartRecord(terminal.RestartSession{ID: id, Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket", Seen: "2026-10-15T11:00:00Z"})
	e.conversation(t, id, testkit.DashNow.Add(-time.Hour), endedLines(e)...)
	first, _ := json.Marshal(e.build())
	second, _ := json.Marshal(e.build())
	if string(first) != string(second) {
		t.Errorf("first  %s\nsecond %s", first, second)
	}
}

// The view reads the server's own tracker: none where the terminals are off, and its record where
// they are.
func TestRestartViewBindsTheServersTracker(t *testing.T) {
	on := serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878"})
	v := newRestartView(on)
	if v.tracker() != nil {
		t.Fatal("a tracker before the server registered one")
	}
	terminal.RegisterRestart(on, nil)
	if v.tracker() == nil {
		t.Fatal("no tracker once registered")
	}
	if rec := v.tracker().Record(); rec != nil {
		t.Errorf("a fresh tracker has a record: %+v", rec)
	}
	off := serverpkg.ServerWith(&configpkg.Config{Listen: "0.0.0.0:7878"})
	terminal.RegisterRestart(off, nil)
	if newRestartView(off).tracker() != nil {
		t.Error("a tracker where the terminals are off")
	}
}

// The payload's restart costs its ETag nothing while there is none, and keeps it between polls.
func TestRestartPayloadETag(t *testing.T) {
	e := newRestartEnv(t)
	get := func(match string) (int, string, string) {
		req := httptest.NewRequest("GET", "/api/dashboard", nil)
		if match != "" {
			req.Header.Set("If-None-Match", match)
		}
		rec := httptest.NewRecorder()
		e.d.handle(rec, req)
		return rec.Code, rec.Header().Get("ETag"), rec.Body.String()
	}
	e.d.restart.tracker = nil
	_, without, body := get("")
	if !strings.Contains(body, `"restart":null`) {
		t.Errorf("no tracker: the payload has a restart: %s", body)
	}
	e.d.restart = e.view
	if _, tag, body := get(""); tag != without || !strings.Contains(body, `"restart":null`) {
		t.Errorf("no record: tag %s, want %s as before; restart null %v", tag, without, strings.Contains(body, `"restart":null`))
	}
	const id = "3f2a9c1e-0000-4000-8000-000000000001"
	e.tracker.set(restartRecord(terminal.RestartSession{ID: id, Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket", Seen: "2026-10-15T11:00:00Z"}))
	e.conversation(t, id, testkit.DashNow.Add(-time.Hour), endedLines(e)...)
	_, tagged, body := get("")
	if tagged == without || !strings.Contains(body, `"restart":{"boot":1760529600`) {
		t.Fatalf("with a record: tag %s, body %s", tagged, body)
	}
	if code, tag, _ := get(tagged); code != http.StatusNotModified || tag != tagged {
		t.Errorf("the next poll: %d %s, want 304 %s", code, tag, tagged)
	}
}

// A turn left without its reply or a tool's result reads as cut off only while its last entry is
// within restartCutWindow of the last sample that saw its claude running; one that stopped long
// before is idle, said so, with when. The file's own time does not count: Claude appends metadata
// to it later (here 137 hours after the prompt), which is what made a 5-day-old prompt read cut.
func TestRestartViewStaleTurn(t *testing.T) {
	const id = "3f2a9c1e-0000-4000-8000-000000000001"
	const turnAt = "2026-10-10T06:00:00Z"
	responding := func(web string) []string {
		return []string{rvPrompt(web, "Explain the change", turnAt), rvLastPrompt("Explain the change")}
	}
	bash := func(web string) []string {
		return []string{rvPrompt(web, "Run the suite", "2026-10-10T05:59:00Z"), rvToolUse(web, "m1", "Bash", `{"command":"go test ./..."}`, turnAt)}
	}
	at := timex.ParseRFC3339(turnAt)
	for _, tc := range []struct {
		name      string
		seen      string
		lines     func(web string) []string
		kind      string
		doing     string
		stoppedAt string
	}{
		{name: "writing its reply, 5 days before the end", seen: timex.RFC3339(at.Add(5 * 24 * time.Hour)), lines: responding,
			kind: "idle", doing: restartStale, stoppedAt: turnAt},
		{name: "running Bash, 5 days before the end", seen: timex.RFC3339(at.Add(5 * 24 * time.Hour)), lines: bash,
			kind: "idle", doing: restartStale, stoppedAt: turnAt},
		{name: "writing its reply, 20s before the end", seen: timex.RFC3339(at.Add(20 * time.Second)), lines: responding,
			kind: "cut", doing: "writing its reply"},
		{name: "running Bash, 20s before the end", seen: timex.RFC3339(at.Add(20 * time.Second)), lines: bash,
			kind: "cut", doing: "running Bash"},
		{name: "the window to the second", seen: timex.RFC3339(at.Add(restartCutWindow)), lines: bash,
			kind: "cut", doing: "running Bash"},
		{name: "a second past the window", seen: timex.RFC3339(at.Add(restartCutWindow + time.Second)), lines: bash,
			kind: "idle", doing: restartStale, stoppedAt: turnAt},
		{name: "written after the last sample: Workbench was not running at the end", seen: timex.RFC3339(at.Add(-time.Hour)), lines: bash,
			kind: "cut", doing: "running Bash"},
		{name: "no seen: as its turn says", seen: "", lines: bash, kind: "cut", doing: "running Bash"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newRestartEnv(t)
			web := filepath.Join(e.spaces, "DEMO-1", "web")
			e.tracker.rec = restartRecord(terminal.RestartSession{ID: id, Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket", Seen: tc.seen})
			e.conversation(t, id, at.Add(137*time.Hour+57*time.Minute), tc.lines(web)...)
			r := e.build().Sessions[0]
			got := r.Kind + "|" + r.Doing + "|" + r.StoppedAt + "|" + r.Reply + "|" + r.ReplyAt
			if want := tc.kind + "|" + tc.doing + "|" + tc.stoppedAt + "||"; got != want {
				t.Errorf("got  %s\nwant %s", got, want)
			}
		})
	}
}

// Rows that share a key are told apart: by their own conversations' titles when each has its own,
// else, all of them, by their tmux sessions' names. A row alone in its key has no label.
func TestRestartViewLabels(t *testing.T) {
	ids := []string{"3f2a9c1e-0000-4000-8000-000000000001", "3f2a9c1e-0000-4000-8000-000000000002", "3f2a9c1e-0000-4000-8000-000000000003",
		"3f2a9c1e-0000-4000-8000-000000000004", "3f2a9c1e-0000-4000-8000-000000000005", "3f2a9c1e-0000-4000-8000-000000000006"}
	for _, tc := range []struct {
		name   string
		titles []string // of the three DEMO-1 conversations; "" writes none
		want   []string // the labels of the three DEMO-1 rows, the two review rows and DEMO-3's
	}{
		{name: "each its own title", titles: []string{"Fix the paging test", "Export as CSV", "Wire the retry"},
			want: []string{"Fix the paging test", "Export as CSV", "Wire the retry", "rv-ws-1", "rv-ws-2", ""}},
		{name: "one title missing", titles: []string{"Fix the paging test", "", "Wire the retry"},
			want: []string{"DEMO-1-1", "DEMO-1-2", "DEMO-1-3", "rv-ws-1", "rv-ws-2", ""}},
		{name: "two the same", titles: []string{"Fix the paging test", "Fix the paging test", "Wire the retry"},
			want: []string{"DEMO-1-1", "DEMO-1-2", "DEMO-1-3", "rv-ws-1", "rv-ws-2", ""}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newRestartEnv(t)
			e.tracker.rec = restartRecord(
				terminal.RestartSession{ID: ids[0], Name: "DEMO-1-1", Ticket: "DEMO-1", Role: "ticket"},
				terminal.RestartSession{ID: ids[1], Name: "DEMO-1-2", Ticket: "DEMO-1", Role: "ticket"},
				terminal.RestartSession{ID: ids[2], Name: "DEMO-1-3", Ticket: "DEMO-1", Role: "ticket"},
				terminal.RestartSession{ID: ids[3], Name: "rv-ws-1", Role: "adhoc", Workspace: "/ws/review-ws"},
				terminal.RestartSession{ID: ids[4], Name: "rv-ws-2", Role: "adhoc", Workspace: "/ws/review-ws"},
				terminal.RestartSession{ID: ids[5], Name: "DEMO-3-1", Ticket: "DEMO-3", Role: "ticket"},
			)
			e.tracker.Resumed(ids[1], "DEMO-1-4", "route")
			web := filepath.Join(e.spaces, "DEMO-1", "web")
			for i, title := range tc.titles {
				lines := endedLines(e)[:3]
				if title != "" {
					lines = append(lines, rvTitle(title))
				}
				e.conversation(t, ids[i], testkit.DashNow.Add(-time.Hour), lines...)
			}
			for _, i := range []int{3, 4, 5} {
				e.conversation(t, ids[i], testkit.DashNow.Add(-time.Hour), rvPrompt(web, "Review it", "2026-10-15T11:20:00Z"), rvTitle("Review the change"))
			}
			var got, titles []string
			for _, r := range e.build().Sessions {
				got, titles = append(got, r.Label), append(titles, r.Key+" "+r.Title)
			}
			if !slices.Equal(got, tc.want) {
				t.Errorf("labels %q\nwant   %q\n(keys and titles %q)", got, tc.want, titles)
			}
		})
	}
}
