//go:build darwin || linux

package tickets

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// moveEnv is a submit env whose conversations live in its main clones, api, web and docs (clones_dir),
// with DEMO-7's space, DEMO-9's holding a worktree of web on me/DEMO-9, and a claude stand-in that
// records its arguments, then the first line typed into it, in <record>.typed. The registry is read
// every 20ms while a resumed claude goes idle.
type moveEnv struct {
	*submitEnv
	clones, space, web string
}

func newMoveEnv(t *testing.T) *moveEnv {
	t.Helper()
	s := newSubmitEnv(t)
	clones := filepath.Join(s.Root, "clones")
	for repo, origin := range map[string]string{"api": "https://github.com/example/api.git", "web": "git@github.com:example/web.git", "docs": "/srv/git/docs.git"} {
		testkit.CloneAt(t, filepath.Join(clones, repo), origin)
	}
	testkit.Git(t, filepath.Join(clones, "web"), "worktree", "add", "-q", "-b", "me/DEMO-9", filepath.Join(s.Spaces, "DEMO-9", "web"))
	s.O.SrcDir, s.O.Term.SrcDir = clones, clones
	s.O.IdleWait, s.O.IdlePoll = 5*time.Second, 20*time.Millisecond
	s.O.Term.Claude = []string{"/bin/sh", "-c", `printf '%s\n' "$@" > "$0.part" && mv "$0.part" "$0"; IFS= read -r line; printf '%s\n' "$line" > "$0.typed"; exec sleep 300`, s.record}
	m := &moveEnv{submitEnv: s, clones: clones, space: filepath.Join(s.Spaces, "DEMO-7"), web: filepath.Join(clones, "web")}
	if err := os.MkdirAll(m.space, 0o755); err != nil {
		t.Fatal(err)
	}
	return m
}

// conversation writes conversation id's transcript as claude does for one started in dir: filed
// under dir's slug, its first prompt naming dir.
func (m *moveEnv) conversation(t *testing.T, id, dir string) {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(m.Srv.Cfg.ClaudeProjectsDir, terminal.NonSlugChar.ReplaceAllString(dir, "-"), id+".jsonl"),
		`{"type":"user","cwd":"`+dir+`","sessionId":"`+id+`","message":{"role":"user","content":"Fix the flaky export test"}}`+"\n")
}

// register lists pid in Claude's registry as a claude on conversation id with a status.
func (m *moveEnv) register(t *testing.T, pid int, id, status, waitingFor string) {
	t.Helper()
	ledger.WriteProc(t, m.Srv.Cfg.ClaudeSessionsDir, pid, ledger.ClaudeProc{PID: pid, SessionID: id, ProcStart: testkit.ProcStartOf(t, pid), Kind: "interactive",
		Status: status, WaitingFor: waitingFor})
}

// reader starts session name, a claude of the terminals on conversation id that records the first
// line typed into it in typed, and returns its pane's process.
func (m *moveEnv) reader(t *testing.T, name, workspace, ticket, id, typed string) int {
	t.Helper()
	argv := []string{"/bin/sh", "-c", `IFS= read -r line; printf '%s\n' "$line" > "$0"; exec sleep 300`, typed}
	if err := m.tc.NewSession(terminal.NewSessionCmd{Name: name, Dir: workspace, Cols: 80, Rows: 24, Argv: argv, KeepDead: true,
		Tags: terminal.SessionTags(workspace, ticket, keys.SessionClaude, terminal.AdhocRole, id, nil)}); err != nil {
		t.Fatal(err)
	}
	return terminal.PanePID(t, m.tc, name)
}

func (m *moveEnv) move(t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, m.Mux, "POST", "/api/sessions/move", body)
}

// moveAsync moves while the test plays the claude resumed for it, whose session it then waits for.
func (m *moveEnv) moveAsync(body map[string]any) chan *httptest.ResponseRecorder {
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/sessions/move", strings.NewReader(`{"id": "`+body["id"].(string)+`", "ticket": "`+body["ticket"].(string)+`"}`))
		req.Header.Set("Content-Type", "application/json")
		m.Mux.ServeHTTP(rec, req)
		done <- rec
	}()
	return done
}

// livePane waits for session name's pane to run and returns its process.
func (m *moveEnv) livePane(t *testing.T, name string) int {
	t.Helper()
	if !testkit.Eventually(5*time.Second, func() bool { s, err := m.O.Term.Session(name); return err == nil && !s.Dead }) {
		t.Fatalf("%s does not run", name)
	}
	return terminal.PanePID(t, m.tc, name)
}

func waitLine(t *testing.T, path string) string {
	t.Helper()
	var data []byte
	if !testkit.Eventually(5*time.Second, func() bool { data, _ = os.ReadFile(path); return len(data) > 0 }) {
		t.Fatalf("nothing in %s", path)
	}
	return string(data)
}

// The directory a conversation resumes from is the one its transcript is filed under: of the ones it
// names, its newest line's (a /cd moved it there) or its first's, the first when neither matches.
func TestConversationDir(t *testing.T) {
	t.Parallel()
	projects := t.TempDir()
	line := func(dir string) string {
		return `{"type":"user","cwd":"` + dir + `","message":{"role":"user","content":"x"}}` + "\n"
	}
	write := func(folder, name, content string) string {
		path := filepath.Join(projects, folder, name+".jsonl")
		testkit.WriteFile(t, path, content)
		return path
	}
	moved := line("/Users/me/src/web") + `{"type":"system","subtype":"local_command"}` + "\n" + line("/Users/me/src/ws/PROJ-1003")
	for _, tc := range []struct{ path, want string }{
		{write("-Users-me-src-ws-PROJ-1003", "a", moved), "/Users/me/src/ws/PROJ-1003"},
		{write("-Users-me-src-web", "b", moved), "/Users/me/src/web"},
		{write("-elsewhere", "c", moved), "/Users/me/src/web"},
		{write("-Users-me-src-web", "d", line("/Users/me/src/web")), "/Users/me/src/web"},
		{write("-x", "e", `{"type":"summary"}`+"\n"), ""},
	} {
		if got := terminal.ConversationDir(tc.path); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.path, got, tc.want)
		}
	}
}

// /cd goes into an idle claude of the terminals at once, out of copy mode, and its terminal moves to
// the ticket's workspace. A claude that has not registered, works or waits is never typed into.
func TestSessionsMoveTyped(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	m.conversation(t, submitPane, m.web)
	typed := filepath.Join(m.Root, "typed")
	pid := m.reader(t, "web-1", m.web, "", submitPane, typed)
	body := map[string]any{"id": submitPane, "ticket": "DEMO-7"}
	for _, tc := range []struct{ status, waitingFor, reason string }{{"", "", "busy"}, {terminal.ClaudeBusy, "", "busy"}, {terminal.ClaudeWaiting, "permission prompt", "waiting"}} {
		if tc.status != "" {
			m.register(t, pid, submitPane, tc.status, tc.waitingFor)
		}
		rec := m.move(t, body)
		if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || got["error"] != tc.reason || got["name"] != "web-1" ||
			got["command"] != "/cd "+m.space || !strings.Contains(got["detail"].(string), "web-1") {
			t.Errorf("%q: %d %v", tc.status, rec.Code, got)
		}
	}
	if _, err := os.Stat(typed); err == nil {
		t.Fatal("typed into a claude that is not idle")
	}

	m.register(t, pid, submitPane, terminal.ClaudeIdle, "")
	terminal.MustTmux(t, m.tc, "copy-mode", "-t", terminal.TargetPane("web-1"))
	rec := m.move(t, body)
	want := map[string]any{"name": "web-1", "mode": moveTyped, "workspace": m.space, "command": "/cd " + m.space}
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Fatalf("idle: %d %v", rec.Code, got)
	}
	if got := waitLine(t, typed); got != "/cd "+m.space+"\n" {
		t.Errorf("claude got %q", got)
	}
	if got := m.pane(t, "web-1", "#{@cb_workspace} #{@cb_ticket} #{@cb_role}"); got != m.space+" DEMO-7 adhoc" {
		t.Errorf("tags %q", got)
	}
	if calls := testkit.Invocations(t, m.CLILog); len(calls) != 0 {
		t.Errorf("ticket calls %q", testkit.Joined(calls))
	}
}

// Nothing can be typed into a claude running outside the terminals: the answer says what to type.
// A pane here that ran the conversation before is not resumed for it either, which would put a
// second claude on it.
func TestSessionsMoveOutside(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	m.conversation(t, submitPane, m.web)
	m.register(t, os.Getpid(), submitPane, terminal.ClaudeIdle, "")
	external := func(what string) {
		t.Helper()
		rec := m.move(t, map[string]any{"id": submitPane, "ticket": "DEMO-7"})
		if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || got["error"] != "external" || got["command"] != "/cd "+m.space ||
			!strings.Contains(got["detail"].(string), "outside Workbench's terminals") {
			t.Errorf("%s: %d %v", what, rec.Code, got)
		}
	}
	external("no pane")
	if list, _ := m.O.Term.Sessions(); len(list) != 0 {
		t.Errorf("a session started: %+v", list)
	}
	m.session(t, "DEMO-7-claude", "DEMO-7", submitPane, "/bin/sh", "-c", "exit 0")
	if !testkit.Eventually(5*time.Second, func() bool { return m.pane(t, "DEMO-7-claude", "#{pane_dead}") == "1" }) {
		t.Fatal("the pane did not die")
	}
	external("a dead pane")
	if s, err := m.O.Term.Session("DEMO-7-claude"); err != nil || !s.Dead {
		t.Errorf("the dead pane was resumed: %+v, %v", s, err)
	}
}

// A conversation with no claude is resumed first, from the directory it lives in, in a new terminal
// of the ticket's workspace named after the ticket; one whose pane died is resumed in its pane, which
// keeps its name. /cd follows once the registry shows the claude idle; one that does not go idle in
// time is left alone.
func TestSessionsMoveResumes(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	settings := `{"teammateMode":"in-process"}`
	m.conversation(t, submitPane, m.web)
	done := m.moveAsync(map[string]any{"id": submitPane, "ticket": "DEMO-7"})
	m.register(t, m.livePane(t, "DEMO-7-1"), submitPane, terminal.ClaudeIdle, "")
	rec := <-done
	want := map[string]any{"name": "DEMO-7-1", "mode": moveResumed, "workspace": m.space, "command": "/cd " + m.space}
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Fatalf("no claude: %d %v", rec.Code, got)
	}
	if args := m.claudeArgs(t); !slices.Equal(args, []string{"--resume", submitPane, "-n", "DEMO-7-1", "--permission-mode", "auto", "--settings", settings}) {
		t.Errorf("claude ran with %q", args)
	}
	if got := waitLine(t, m.record+".typed"); got != "/cd "+m.space+"\n" {
		t.Errorf("claude got %q", got)
	}
	if got := m.pane(t, "DEMO-7-1", "#{pane_current_path} #{@cb_workspace} #{@cb_ticket} #{@cb_role}"); got != m.web+" "+m.space+" DEMO-7 ticket" {
		t.Errorf("the new session: %q", got)
	}

	_ = os.Remove(m.record)
	_ = os.Remove(m.record + ".typed")
	m.conversation(t, submitNew, m.web)
	m.session(t, "DEMO-7-claude", "DEMO-7", submitNew, "/bin/sh", "-c", "exit 0")
	if !testkit.Eventually(5*time.Second, func() bool { return m.pane(t, "DEMO-7-claude", "#{pane_dead}") == "1" }) {
		t.Fatal("the pane did not die")
	}
	done = m.moveAsync(map[string]any{"id": submitNew, "ticket": "DEMO-7"})
	m.register(t, m.livePane(t, "DEMO-7-claude"), submitNew, terminal.ClaudeIdle, "")
	rec = <-done
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusOK || got["name"] != "DEMO-7-claude" || got["mode"] != moveResumed {
		t.Fatalf("a dead pane: %d %v", rec.Code, got)
	}
	if args := m.claudeArgs(t); !slices.Equal(args, []string{"--resume", submitNew, "-n", "DEMO-7-claude", "--permission-mode", "auto", "--settings", settings}) {
		t.Errorf("claude ran with %q", args)
	}
	if got := waitLine(t, m.record+".typed"); got != "/cd "+m.space+"\n" {
		t.Errorf("claude got %q", got)
	}
	if got := m.pane(t, "DEMO-7-claude", "#{pane_current_path}"); got != m.web {
		t.Errorf("resumed in %q, want %q", got, m.web)
	}

	const idle = "5ab0b1d0-0000-4000-8000-000000000004"
	m.O.IdleWait = 300 * time.Millisecond
	m.conversation(t, idle, m.web)
	rec = m.move(t, map[string]any{"id": idle, "ticket": "DEMO-7"})
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || got["error"] != "timeout" || got["name"] != "DEMO-7-2" || got["command"] != "/cd "+m.space {
		t.Errorf("a claude that does not go idle: %d %v", rec.Code, got)
	}
}

// A move needs a conversation claude wrote, a ticket with a workspace and a directory to resume in.
func TestSessionsMoveRefusals(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	m.conversation(t, submitPane, m.web)
	gone := filepath.Join(m.clones, "gone")
	m.conversation(t, submitNew, gone)
	for _, tc := range []struct {
		body   map[string]any
		code   int
		reason string
	}{
		{map[string]any{"id": "not-a-uuid", "ticket": "DEMO-7"}, http.StatusBadRequest, ""},
		{map[string]any{"id": submitPane, "ticket": "not a ticket"}, http.StatusBadRequest, ""},
		{map[string]any{"id": submitPane, "ticket": "DEMO-8"}, http.StatusNotFound, ""},
		{map[string]any{"id": "5ab0b1d0-0000-4000-8000-0000000000ff", "ticket": "DEMO-7"}, http.StatusConflict, terminal.NoConversation},
		{map[string]any{"id": submitNew, "ticket": "DEMO-7"}, http.StatusConflict, terminal.NoDirectory},
	} {
		rec := m.move(t, tc.body)
		if rec.Code != tc.code {
			t.Errorf("%v: %d %s, want %d", tc.body, rec.Code, rec.Body, tc.code)
			continue
		}
		if tc.reason != "" {
			if got := testkit.Decode[map[string]any](t, rec); got["error"] != tc.reason || !strings.Contains(got["detail"].(string), "claude") {
				t.Errorf("%v: %v", tc.body, got)
			}
		}
	}
	if list, _ := m.O.Term.Sessions(); len(list) != 0 {
		t.Errorf("a session started: %+v", list)
	}
}

// Create Workspace starts from where the conversation lives: its directory, that directory's clone
// and branch, the clones to pick from and its first prompt.
func TestWorkspaceFacts(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	api := filepath.Join(m.clones, "api")
	m.conversation(t, submitPane, filepath.Join(api, "web"))
	if err := os.MkdirAll(filepath.Join(api, "web"), 0o755); err != nil {
		t.Fatal(err)
	}
	rec := testkit.Call(t, m.Mux, "GET", "/api/sessions/workspace?id="+submitPane, nil)
	want := workspaceFacts{CWD: filepath.Join(api, "web"), Repo: "api", Branch: "main", Repos: []string{"api", "docs", "web"}, Prompt: "Fix the flaky export test"}
	if got := testkit.Decode[workspaceFacts](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Errorf("%d %+v", rec.Code, got)
	}
	rec = testkit.Call(t, m.Mux, "GET", "/api/sessions/workspace?id="+submitNew+"&cwd="+filepath.Join(m.clones, "DEMO-9-worktree"), nil)
	if got := testkit.Decode[workspaceFacts](t, rec); rec.Code != http.StatusOK || got.CWD != filepath.Join(m.clones, "DEMO-9-worktree") || got.Repo != "" || got.Prompt != "" {
		t.Errorf("an unwritten conversation: %d %+v", rec.Code, got)
	}
	const inWorktree = "5ab0b1d0-0000-4000-8000-000000000005"
	m.conversation(t, inWorktree, filepath.Join(m.Spaces, "DEMO-9", "web"))
	if got := testkit.Decode[workspaceFacts](t, testkit.Call(t, m.Mux, "GET", "/api/sessions/workspace?id="+inWorktree, nil)); got.Repo != "web" || got.Branch != "me/DEMO-9" {
		t.Errorf("a worktree: %+v", got)
	}
	m.O.SrcDir = ""
	if got := testkit.Decode[workspaceFacts](t, testkit.Call(t, m.Mux, "GET", "/api/sessions/workspace?id="+submitPane, nil)); got.Repo != "" || len(got.Repos) != 0 {
		t.Errorf("without clones_dir: %+v", got)
	}
	if rec := testkit.Call(t, m.Mux, "GET", "/api/sessions/workspace?id=nope", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad id: %d", rec.Code)
	}
}

// Create Workspace gives a conversation a ticket and a workspace through the ticket CLI, one command
// at a time: the ledger entry (a Jira ticket's titled from Jira when known, a new no-ticket item's
// with its brief), ticket space with the repos and base, ticket start --session, then the move.
func TestCreateWorkspace(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	m.Srv.Cfg.DocsDir, m.Srv.Cfg.BriefRef = filepath.Join(m.Root, "docs"), "notes/{key}-brief.md"
	jira.JiraOpsOf(m.Srv).Mu.Lock()
	jira.JiraOpsOf(m.Srv).Todo = &jira.JiraTodo{OK: true, Issues: []jira.TodoIssue{{Key: "NEW-5", Summary: "Export flakes"}}}
	jira.JiraOpsOf(m.Srv).Mu.Unlock()
	api := filepath.Join(m.clones, "api")
	jobs := m.jobs(t)
	var last activity.Record
	create := func(body map[string]any) (int, workspaceCreated) {
		t.Helper()
		rec := testkit.Call(t, m.Mux, "POST", "/api/sessions/workspace", body)
		if rec.Code != http.StatusAccepted {
			return rec.Code, workspaceCreated{}
		}
		last = jobs.wait(t, testkit.Decode[startAnswer](t, rec).Job.ID)
		return http.StatusOK, createdOf(t, last)
	}
	commands := func(res workspaceCreated) []string {
		var out []string
		for _, st := range res.Steps {
			out = append(out, st.Cmd)
		}
		return out
	}

	// A Jira ticket not on the board, for an idle claude of the terminals in a main checkout.
	m.conversation(t, submitPane, api)
	typed := filepath.Join(m.Root, "typed")
	m.register(t, m.reader(t, "api-1", api, "", submitPane, typed), submitPane, terminal.ClaudeIdle, "")
	code, res := create(map[string]any{"id": submitPane, "ticket": "https://example.atlassian.net/browse/new-5", "repos": []string{"api", "web", "api"},
		"base": "origin/release"})
	space := filepath.Join(m.Spaces, "NEW-5")
	if code != http.StatusOK || !res.OK || res.Key != "NEW-5" || res.Workspace != space || res.Error != "" || res.Moved == nil || res.Conflict != nil {
		t.Fatalf("a Jira ticket: %d %+v", code, res)
	}
	if got := commands(res); !slices.Equal(got, []string{"ticket start NEW-5 --title 'Export flakes'", "ticket space NEW-5 api web --base origin/release",
		"ticket start NEW-5 --session " + submitPane}) {
		t.Errorf("steps %q", got)
	}
	if *res.Moved != (moveResult{Name: "api-1", Mode: moveTyped, Workspace: space, Command: "/cd " + space}) {
		t.Errorf("moved %+v", res.Moved)
	}
	if last.State != activity.StateDone || last.Text != "Made NEW-5's workspace: 2 worktrees" || last.Also != "Moved the conversation into it" || last.Key != "NEW-5" ||
		last.Go == nil || string(last.Go.Args) != `{"path":"`+space+`","terminal":"api-1"}` {
		t.Errorf("its record: %+v %+v", last, last.Go)
	}
	if got := waitLine(t, typed); got != "/cd "+space+"\n" {
		t.Errorf("claude got %q", got)
	}
	if got := m.pane(t, "api-1", "#{@cb_workspace} #{@cb_ticket}"); got != space+" NEW-5" {
		t.Errorf("tags %q", got)
	}

	// A new no-ticket item, for a claude running outside the terminals: what to type there.
	m.conversation(t, submitNew, api)
	m.register(t, os.Getpid(), submitNew, terminal.ClaudeIdle, "")
	code, res = create(map[string]any{"id": submitNew, "title": "  Tidy the export copy ", "repos": []string{"docs"}})
	key := "nt-tidy-the-export-copy"
	if code != http.StatusOK || !res.OK || res.Key != key || res.Moved != nil || res.Conflict == nil || res.Conflict.Reason != "external" ||
		res.Conflict.Command != "/cd "+filepath.Join(m.Spaces, key) {
		t.Fatalf("a new item: %d %+v %+v", code, res, res.Conflict)
	}
	if got := commands(res); !slices.Equal(got, []string{"ticket start " + key + " --title 'Tidy the export copy' --jira notes/" + key + "-brief.md",
		"ticket space " + key + " docs", "ticket start " + key + " --session " + submitNew}) {
		t.Errorf("steps %q", got)
	}
	if brief := testkit.ReadString(t, filepath.Join(m.Srv.Cfg.DocsDir, key+"-brief.md")); !strings.HasPrefix(brief, "# Tidy the export copy\n\nKey: "+key+" (no Jira ticket)") {
		t.Errorf("brief %q", brief)
	}
	if last.Key != key || last.Text != "Made "+key+"'s workspace: 1 worktree" || last.Also != "Not moved: it runs outside Workbench's terminals, so run /cd "+filepath.Join(m.Spaces, key)+" in it yourself" {
		t.Errorf("a new item's record: %q %q %q", last.Key, last.Text, last.Also)
	}

	// A ticket on the board keeps its entry; its conversation, never written, cannot move.
	const unwritten = "5ab0b1d0-0000-4000-8000-0000000000ff"
	code, res = create(map[string]any{"id": unwritten, "ticket": "DEMO-8", "repos": []string{"web"}})
	if code != http.StatusOK || !res.OK || res.Conflict == nil || res.Conflict.Reason != terminal.NoConversation {
		t.Fatalf("a ticket on the board: %d %+v", code, res)
	}
	if got := commands(res); !slices.Equal(got, []string{"ticket space DEMO-8 web", "ticket start DEMO-8 --session " + unwritten}) {
		t.Errorf("steps %q", got)
	}

	// Each failure stops what follows.
	code, res = create(map[string]any{"id": unwritten, "ticket": "NEW-6", "title": "fail-start please", "repos": []string{"web"}})
	if code != http.StatusOK || res.OK || !strings.Contains(res.Error, "cannot start NEW-6") || !slices.Equal(commands(res), []string{"ticket start NEW-6 --title 'fail-start please'"}) {
		t.Errorf("start fails: %d %+v", code, res)
	}
	if last.State != activity.StateFailed || !strings.HasPrefix(last.Text, "Not made: ") || !strings.Contains(last.Text, "cannot start NEW-6") || !last.Can.Retry || last.Go != nil {
		t.Errorf("a failure's record: %s %q retry %v", last.State, last.Text, last.Can.Retry)
	}
	testkit.WriteFile(t, filepath.Join(m.Tickets, ".space-fails"), "")
	code, res = create(map[string]any{"id": unwritten, "ticket": "DEMO-7", "repos": []string{"web"}})
	if code != http.StatusOK || res.OK || !strings.Contains(res.Error, "cannot add the worktrees") || !slices.Equal(commands(res), []string{"ticket space DEMO-7 web"}) {
		t.Errorf("space fails: %d %+v", code, res)
	}
	code, res = create(map[string]any{"id": unwritten, "ticket": "nt-not-here", "repos": []string{"web"}})
	if code != http.StatusOK || res.OK || !strings.Contains(res.Error, "not on the board") || len(res.Steps) != 0 {
		t.Errorf("an nt- key not on the board: %d %+v", code, res)
	}
	for _, body := range []map[string]any{
		{"id": "nope", "ticket": "DEMO-7", "repos": []string{"web"}},
		{"id": unwritten, "ticket": "DEMO-7"},
		{"id": unwritten, "ticket": "DEMO-7", "repos": []string{"nope"}},
		{"id": unwritten, "ticket": "DEMO-7", "repos": []string{"--force"}},
		{"id": unwritten, "ticket": "DEMO-7", "repos": []string{"web"}, "base": "--evil"},
		{"id": unwritten, "ticket": "DEMO-7", "repos": []string{"web"}, "base": "main..x"},
		{"id": unwritten, "ticket": "not a key", "repos": []string{"web"}},
		{"id": unwritten, "repos": []string{"web"}},
	} {
		if code, _ := create(body); code != http.StatusBadRequest {
			t.Errorf("%v: %d", body, code)
		}
	}
	rec := httptest.NewRecorder()
	m.Mux.ServeHTTP(rec, httptest.NewRequest("POST", "/api/sessions/workspace?id="+unwritten+"&ticket=DEMO-7&repos=web", nil))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("a form: %d", rec.Code)
	}
	testkit.Invocations(t, m.CLILog) // fails on overlapping CLI commands
}
