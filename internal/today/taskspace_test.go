//go:build darwin || linux

package today

import (
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/askspace"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickets"
)

// taskspaceClock is when the tests' work starts: Monday, October 19, 09:30 in New York.
var taskspaceClock = time.Date(2026, 10, 19, 9, 30, 0, 0, time.FixedZone("EDT", -4*60*60))

// taskspaceDay is the day of the stand-in list, testdata/taskspace/list.json.
const taskspaceDay = "2026-10-19"

// taskspaceLists stands in for today's list routes (tasks.go): each day's list, as GET
// /api/today/tasks answers it, and the updates POST took, which it answers with the list.
type taskspaceLists struct {
	mu      sync.Mutex
	lists   map[string]*taskspaceFakeList
	updates []map[string]any
	broken  bool          // GET answers 500
	newest  string        // when set, the newest day's list: an update to an older day answers 409 naming it
	entered chan struct{} // when set, told as an update comes
	gate    chan struct{} // when set, an update waits for it
}

// carryTo makes day's list the newest, holding taskspaceDay's tasks as they carried over to it.
func (l *taskspaceLists) carryTo(day string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	var items []map[string]any
	for _, t := range l.lists[taskspaceDay].items {
		items = append(items, maps.Clone(t))
	}
	l.lists[day] = &taskspaceFakeList{items: items}
	l.newest = day
}

// taskspaceFakeList is a day's list.
type taskspaceFakeList struct {
	readOnly bool
	items    []map[string]any
}

// newTaskspaceLists holds testdata/taskspace/list.json as the list of taskspaceDay, and a past day's
// list, read-only, with one task.
func newTaskspaceLists(t *testing.T) *taskspaceLists {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "taskspace", "list.json"))
	if err != nil {
		t.Fatal(err)
	}
	var day struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(data, &day); err != nil {
		t.Fatal(err)
	}
	return &taskspaceLists{lists: map[string]*taskspaceFakeList{
		taskspaceDay: {items: day.Items},
		"2026-10-16": {readOnly: true, items: []map[string]any{{"id": "t5555aaa", "text": "Last week's", "resources": []any{}}}},
	}}
}

// answer writes a day's list, an empty read-only one for a day it lacks. The caller holds mu.
func (l *taskspaceLists) answer(w http.ResponseWriter, day string) {
	list := l.lists[day]
	if list == nil {
		list = &taskspaceFakeList{readOnly: true}
	}
	items := list.items
	if items == nil {
		items = []map[string]any{}
	}
	httpx.WriteJSON(w, map[string]any{"day": day, "items": items, "readOnly": list.readOnly})
}

func (l *taskspaceLists) get(w http.ResponseWriter, r *http.Request) {
	l.mu.Lock()
	defer l.mu.Unlock()
	switch day := r.URL.Query().Get("day"); {
	case l.broken:
		httpx.WriteJSONCode(w, http.StatusInternalServerError, map[string]string{"error": "the disk is on fire"})
	case !taskspaceDayRe.MatchString(day):
		httpx.WriteJSONCode(w, http.StatusBadRequest, map[string]string{"error": "bad day"})
	default:
		l.answer(w, day)
	}
}

func (l *taskspaceLists) post(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		httpx.WriteJSONCode(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if l.entered != nil {
		l.entered <- struct{}{}
	}
	if l.gate != nil {
		<-l.gate
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	day, _ := body["day"].(string)
	list := l.lists[day]
	switch {
	case body["op"] != "update":
		httpx.WriteJSONCode(w, http.StatusBadRequest, map[string]string{"error": "unknown op"})
		return
	case list == nil || list.readOnly:
		httpx.WriteJSONCode(w, http.StatusBadRequest, map[string]string{"error": "only today's list can change"})
		return
	case l.newest != "" && day < l.newest:
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]any{"error": "a newer day's list exists", "day": l.newest})
		return
	}
	i := slices.IndexFunc(list.items, func(t map[string]any) bool { return t["id"] == body["id"] })
	if i < 0 {
		httpx.WriteJSONCode(w, http.StatusNotFound, map[string]string{"error": "no such task"})
		return
	}
	list.items[i]["work"] = body["work"]
	l.updates = append(l.updates, body)
	l.answer(w, day)
}

// works are the works the updates gave, in order.
func (l *taskspaceLists) works() []any {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []any
	for _, u := range l.updates {
		out = append(out, u["work"])
	}
	return out
}

// taskspaceLocal stands in for POST /api/sessions/local: the bodies it took, and its answer, item with
// 200, else code with a plain message, as HTTPErr writes one.
type taskspaceLocal struct {
	mu     sync.Mutex
	bodies []map[string]any
	code   int
	item   tickets.LocalItem
	gate   chan struct{} // when set, each call waits for it
}

func (l *taskspaceLocal) serve(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	if l.gate != nil {
		<-l.gate
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.bodies = append(l.bodies, body)
	if l.code != http.StatusOK {
		httpx.HTTPErr(w, l.code, errors.New("ticket start failed: the ledger is read-only"))
		return
	}
	httpx.WriteJSON(w, l.item)
}

func (l *taskspaceLocal) calls() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.bodies)
}

// taskspaceEnv is a server with a spaces_dir and a config file's directory, whose task space routes
// share a mux with the stand-ins for today's list and the no-ticket item, as on a server.
type taskspaceEnv struct {
	root, spaces, cfgDir string
	srv                  *serverpkg.Server
	ts                   *taskspaces
	mux                  *http.ServeMux
	lists                *taskspaceLists
	local                *taskspaceLocal
}

func newTaskspaceEnv(t *testing.T) *taskspaceEnv {
	t.Helper()
	root := testkit.RealTempDir(t)
	e := &taskspaceEnv{root: root, spaces: filepath.Join(root, "ws"), cfgDir: filepath.Join(root, "cfg"), mux: http.NewServeMux(),
		lists: newTaskspaceLists(t), local: &taskspaceLocal{code: http.StatusOK}}
	for _, dir := range []string{e.spaces, e.cfgDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.srv = serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", SpacesDir: e.spaces, ClonesDir: filepath.Join(root, "code"), Path: filepath.Join(e.cfgDir, "config.json"),
		JiraWorkflow: &configpkg.JiraWorkflowConfig{ReopenStatuses: []string{"To Do"}}})
	e.ts = newTaskspaces(e.srv, e.mux)
	e.ts.now = func() time.Time { return taskspaceClock }
	e.ts.clones = func() []string { return []string{"worker", "web", "api"} }
	e.mux.HandleFunc("GET /api/today/tasks", e.lists.get)
	e.mux.HandleFunc("POST /api/today/tasks", e.lists.post)
	e.mux.HandleFunc("POST /api/sessions/local", e.local.serve)
	e.mux.HandleFunc("POST /api/taskspaces", e.ts.handle(e.ts.handleStart))
	e.mux.HandleFunc("GET /api/taskspaces", e.ts.handle(e.ts.handleList))
	e.mux.HandleFunc("GET /api/taskspaces/repos", e.ts.handle(e.ts.handleRepos))
	return e
}

// store puts a file where today's list keeps a task's files.
func (e *taskspaceEnv) store(t *testing.T, task, name, content string) string {
	t.Helper()
	path := filepath.Join(e.cfgDir, "today", "files", task, name)
	testkit.WriteFile(t, path, content)
	return path
}

func (e *taskspaceEnv) start(t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.mux, "POST", "/api/taskspaces", body)
}

// journal reads the journal's lines of October 2026.
func (e *taskspaceEnv) journal(t *testing.T) []map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(e.cfgDir, "journal", "2026-10.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var lines []map[string]any
	for line := range strings.SplitSeq(strings.TrimSuffix(string(data), "\n"), "\n") {
		var v map[string]any
		if err := json.Unmarshal([]byte(line), &v); err != nil {
			t.Fatalf("journal line %q: %v", line, err)
		}
		lines = append(lines, v)
	}
	return lines
}

// researchBody is the start of a Research task's work on the SAML task of the stand-in list.
func researchBody() map[string]any {
	return map[string]any{"day": taskspaceDay, "id": "t3f9a01c", "title": "Get the RFC doc for SAML support scoping", "kind": "research",
		"instructions": "Get the RFC doc for SAML support scoping.\r\n\r\n## Scope\r\n\r\n- Identity provider APIs\r\n- token lifetimes\r\n"}
}

// codeBody is the start of a Code task's work on the flaky test task of the stand-in list.
func codeBody() map[string]any {
	return map[string]any{"day": taskspaceDay, "id": "t0b7e5aa", "title": "Fix the flaky dashboard test", "kind": "code",
		"instructions": "Make the dashboard test deterministic.\n\n- No sleeps in TestBoard\n- Passes 100 runs in a row",
		"model":        "claude-sonnet-5-5", "effort": "high", "repos": []string{"api", " web ", "api"}, "cols": 120, "rows": 40}
}

// A Research task becomes a task space: its folder named after the title, TASK.md (testdata's
// golden), its files copied under names of their own, an empty notes/, the task's work and the
// journal's line, and a project discovery made at once. Nothing is written outside the folder.
func TestTaskspaceResearch(t *testing.T) {
	e := newTaskspaceEnv(t)
	e.store(t, "t3f9a01c", "r3c4d5e6-spec.pdf", "%PDF-1.7 hi")
	e.store(t, "t3f9a01c", "r4d5e6f7-evil.sh", "echo\n")
	e.store(t, "t3f9a01c", "r8a9b0c1-SPEC.pdf", "%PDF")
	outside := filepath.Join(e.root, "secret.txt")
	testkit.WriteFile(t, outside, "secret")
	if err := os.Symlink(outside, filepath.Join(e.cfgDir, "today", "files", "t3f9a01c", "r9a0b1c2-link.txt")); err != nil {
		t.Fatal(err)
	}
	body := researchBody()
	body["agent"], body["model"], body["effort"] = "codex", "gpt-6-astra", "ultra"
	rec := e.start(t, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	name := "task-get-the-rfc-doc-for-saml-support"
	path := filepath.Join(e.spaces, name)
	if got := testkit.Decode[taskspaceAnswer](t, rec); got != (taskspaceAnswer{Kind: taskspaceResearch, Path: path, Workspace: path, Project: name}) {
		t.Errorf("answer %+v", got)
	}
	if md := testkit.ReadString(t, filepath.Join(path, taskspaceFile)); md != testkit.ReadString(t, filepath.Join("testdata", "taskspace", "TASK.md")) {
		t.Errorf("TASK.md:\n%s", md)
	}
	if names := fsx.DirNames(path); !slices.Equal(names, []string{"TASK.md", "notes", "resources"}) {
		t.Errorf("the folder holds %q", names)
	}
	if names := fsx.DirNames(filepath.Join(path, "notes")); !fsx.IsDir(filepath.Join(path, "notes")) || len(names) != 0 {
		t.Errorf("notes/ holds %q", names)
	}
	if names := fsx.DirNames(filepath.Join(path, "resources")); !slices.Equal(names, []string{"SPEC-2.pdf", "evil.sh", "spec.pdf"}) {
		t.Errorf("resources/ holds %q", names)
	}
	for file, want := range map[string]string{"spec.pdf": "%PDF-1.7 hi", "evil.sh": "echo\n", "SPEC-2.pdf": "%PDF"} {
		if got := testkit.ReadString(t, filepath.Join(path, "resources", file)); got != want {
			t.Errorf("resources/%s = %q", file, got)
		}
	}
	work := map[string]any{"kind": "research", "path": path, "started": "2026-10-19T13:30:00Z"}
	if works := e.lists.works(); !reflect.DeepEqual(works, []any{work}) {
		t.Errorf("works %v", works)
	}
	want := map[string]any{"at": "2026-10-19T13:30:00Z", "kind": "taskspace", "to": "created", "path": path, "task": "t3f9a01c", "day": taskspaceDay, "work": work}
	if lines := e.journal(t); len(lines) != 1 || !reflect.DeepEqual(lines[0], want) {
		t.Errorf("journal %v", lines)
	}
	if e.ts.projectOf(path) != name || e.local.calls() != 0 {
		t.Errorf("project %q, no-ticket calls %d", e.ts.projectOf(path), e.local.calls())
	}
	if testkit.ReadString(t, outside) != "secret" || !slices.Equal(fsx.DirNames(e.root), []string{"cfg", "secret.txt", "ws"}) || !slices.Equal(fsx.DirNames(e.spaces), []string{name}) {
		t.Errorf("written outside the folder: %q, %q", fsx.DirNames(e.root), fsx.DirNames(e.spaces))
	}

	// Its work is there now: a second start makes nothing.
	rec = e.start(t, researchBody())
	if rec.Code != http.StatusConflict || testkit.Decode[map[string]any](t, rec)["work"].(map[string]any)["path"] != path {
		t.Errorf("a second start: %d %s", rec.Code, rec.Body)
	}
	if !slices.Equal(fsx.DirNames(e.spaces), []string{name}) || len(e.lists.works()) != 1 || len(e.journal(t)) != 1 {
		t.Errorf("the second start made something: %q", fsx.DirNames(e.spaces))
	}
}

// A folder of the name taken already takes the next number; an Other task's TASK.md says so, and a
// file today's list lost stays out with the reason.
func TestTaskspaceOther(t *testing.T) {
	e := newTaskspaceEnv(t)
	if err := os.Mkdir(filepath.Join(e.spaces, "task-fix-the-flaky-dashboard-test"), 0o755); err != nil {
		t.Fatal(err)
	}
	rec := e.start(t, map[string]any{"day": taskspaceDay, "id": "t0b7e5aa", "title": "Fix the flaky dashboard test", "kind": "other", "instructions": "Look into it."})
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	path := filepath.Join(e.spaces, "task-fix-the-flaky-dashboard-test-2")
	if got := testkit.Decode[taskspaceAnswer](t, rec); got.Path != path || got.Kind != taskspaceOther {
		t.Errorf("answer %+v", got)
	}
	want := "# Fix the flaky dashboard test\n\n- Kind: Other\n\n## Instructions\n\nLook into it.\n\n## Resources\n\n" +
		"- File: trace.log (not copied: today's list no longer has it)\n\n## Where things go\n\n"
	if md := testkit.ReadString(t, filepath.Join(path, taskspaceFile)); !strings.HasPrefix(md, want) || !strings.HasSuffix(md, "Task t0b7e5aa of the list of 2026-10-19 on Workbench's Today page.\n") {
		t.Errorf("TASK.md:\n%s", md)
	}
}

// A Code task becomes a no-ticket item through POST /api/sessions/local: the title, the instructions'
// bullet lines as its criteria, the instructions with the repos and the task's files as its
// guidance, the model, effort and size asked for; the task's work names the item and its session's
// answer comes back. No folder is made.
func TestTaskspaceCode(t *testing.T) {
	e := newTaskspaceEnv(t)
	trace := e.store(t, "t0b7e5aa", "rb1c2d3e-trace.log", "panic: x\n")
	key := "nt-fix-the-flaky-dashboard-test"
	e.local.item = tickets.LocalItem{Key: key, Title: "Fix the flaky dashboard test", Brief: "/docs/" + key + "-brief.md", Started: true, Name: key + "-1",
		SessionID: "0b5c2c4e-1d2f-4a6b-8c9d-0e1f2a3b4c5d", Workspace: filepath.Join(e.spaces, key)}
	rec := e.start(t, codeBody())
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if got := testkit.Decode[taskspaceAnswer](t, rec); got != (taskspaceAnswer{Kind: taskspaceCode, Key: key, Workspace: filepath.Join(e.spaces, key), Name: key + "-1"}) {
		t.Errorf("answer %+v", got)
	}
	guidance := "Make the dashboard test deterministic.\n\n- No sleeps in TestBoard\n- Passes 100 runs in a row\n\n### Repos\n\nWork in api and web.\n\n" +
		"### The task's files\n\n- " + trace
	want := map[string]any{"title": "Fix the flaky dashboard test", "acs": []any{"No sleeps in TestBoard", "Passes 100 runs in a row"}, "guidance": guidance,
		"model": "claude-sonnet-5-5", "effort": "high", "start": true, "cols": 120.0, "rows": 40.0}
	if len(e.local.bodies) != 1 || !reflect.DeepEqual(e.local.bodies[0], want) {
		t.Errorf("the no-ticket item was asked for\n%v\nwant\n%v", e.local.bodies, want)
	}
	work := map[string]any{"kind": "code", "key": key, "started": "2026-10-19T13:30:00Z"}
	if works := e.lists.works(); !reflect.DeepEqual(works, []any{work}) {
		t.Errorf("works %v", works)
	}
	line := map[string]any{"at": "2026-10-19T13:30:00Z", "kind": "taskspace", "key": key, "to": "created", "task": "t0b7e5aa", "day": taskspaceDay, "work": work}
	if lines := e.journal(t); len(lines) != 1 || !reflect.DeepEqual(lines[0], line) {
		t.Errorf("journal %v", lines)
	}
	if names := fsx.DirNames(e.spaces); len(names) != 0 {
		t.Errorf("a Code task made %q", names)
	}
}

// An item made whose session did not start waits in To Do: the task takes it, and the 502 names it.
// One that was not made leaves nothing; one the no-ticket handler refuses is bad input.
func TestTaskspaceCodeFailures(t *testing.T) {
	e := newTaskspaceEnv(t)
	key := "nt-fix-the-flaky-dashboard-test"
	e.local.item = tickets.LocalItem{Key: key, Workspace: filepath.Join(e.spaces, key), Error: "the session did not start: tmux is gone"}
	rec := e.start(t, codeBody())
	got := testkit.Decode[taskspaceAnswer](t, rec)
	if rec.Code != http.StatusBadGateway || got.Key != key || got.Error != "the session did not start: tmux is gone; it waits in To Do" {
		t.Errorf("an item waiting in To Do: %d %+v", rec.Code, got)
	}
	if works := e.lists.works(); len(works) != 1 || works[0].(map[string]any)["key"] != key {
		t.Errorf("works %v", works)
	}
	e = newTaskspaceEnv(t)
	e.srv.Cfg.JiraWorkflow.ReopenStatuses = []string{"Backlog", "To Do"}
	e.local.item = tickets.LocalItem{Key: key, Workspace: filepath.Join(e.spaces, key), Error: "the session did not start: tmux is gone"}
	if got := testkit.Decode[taskspaceAnswer](t, e.start(t, codeBody())); got.Error != "the session did not start: tmux is gone; it waits in Backlog" {
		t.Errorf("the to-do lane named as the first reopen status: %+v", got)
	}

	e = newTaskspaceEnv(t)
	e.local.code = http.StatusInternalServerError
	rec = e.start(t, codeBody())
	if rec.Code != http.StatusBadGateway || testkit.ErrorOf(t, rec) != "the no-ticket item was not made: ticket start failed: the ledger is read-only" {
		t.Errorf("an item not made: %d %s", rec.Code, rec.Body)
	}
	e.local.code = http.StatusBadRequest
	if rec = e.start(t, codeBody()); rec.Code != http.StatusBadRequest {
		t.Errorf("an item refused: %d %s", rec.Code, rec.Body)
	}
	if len(e.lists.works()) != 0 || e.journal(t) != nil {
		t.Errorf("works %v, journal %v", e.lists.works(), e.journal(t))
	}
}

// When the task cannot take its work, on its day's list nor on the newer day's that replaced it (one
// it did not carry over to, done or deleted meanwhile), the task space goes again, and an item made
// stays, named by the 502; neither is recorded.
func TestTaskspaceRollback(t *testing.T) {
	e := newTaskspaceEnv(t)
	e.lists.lists["2026-10-20"], e.lists.newest = &taskspaceFakeList{}, "2026-10-20"
	refused := "the list of 2026-10-20, which replaced that of 2026-10-19, answered: no such task"
	rec := e.start(t, researchBody())
	if rec.Code != http.StatusBadGateway || !strings.Contains(testkit.ErrorOf(t, rec), refused) {
		t.Errorf("research: %d %s", rec.Code, rec.Body)
	}
	if names := fsx.DirNames(e.spaces); len(names) != 0 {
		t.Errorf("left behind %q", names)
	}

	key := "nt-fix-the-flaky-dashboard-test"
	e.local.item = tickets.LocalItem{Key: key, Started: true, Name: key + "-1", Workspace: filepath.Join(e.spaces, key)}
	rec = e.start(t, codeBody())
	if got := testkit.Decode[taskspaceAnswer](t, rec); rec.Code != http.StatusBadGateway || got.Key != key || got.Name != key+"-1" ||
		got.Error != "the task could not take it: "+refused {
		t.Errorf("code: %d %+v", rec.Code, got)
	}
	if e.journal(t) != nil {
		t.Errorf("journal %v", e.journal(t))
	}
}

// A newer day's list that replaced the task's while its work started (409 naming that day) holds the
// task as it carried over: the task takes its work there, the item or the task space made keeps its
// task, and the journal names that day.
func TestTaskspaceNewerDay(t *testing.T) {
	for kind, body := range map[string]map[string]any{taskspaceCode: codeBody(), taskspaceResearch: researchBody()} {
		e := newTaskspaceEnv(t)
		e.lists.carryTo("2026-10-20")
		key := "nt-fix-the-flaky-dashboard-test"
		e.local.item = tickets.LocalItem{Key: key, Started: true, Name: key + "-1", Workspace: filepath.Join(e.spaces, key)}
		if rec := e.start(t, body); rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", kind, rec.Code, rec.Body)
		}
		if len(e.lists.updates) != 1 || e.lists.updates[0]["day"] != "2026-10-20" {
			t.Errorf("%s: updates %v", kind, e.lists.updates)
		}
		if lines := e.journal(t); len(lines) != 1 || lines[0]["day"] != "2026-10-20" {
			t.Errorf("%s: journal %v", kind, lines)
		}
		if names := fsx.DirNames(e.spaces); kind == taskspaceResearch && len(names) != 1 {
			t.Errorf("research: folders %q", names)
		}
	}
}

// Bad input is refused before anything is read or made.
func TestTaskspaceRefusals(t *testing.T) {
	e := newTaskspaceEnv(t)
	cases := []struct {
		name  string
		patch map[string]any
		code  bool
		error string
	}{
		{"day", map[string]any{"day": "2026-13-45"}, false, `bad day "2026-13-45", want YYYY-MM-DD`},
		{"day word", map[string]any{"day": "yesterday"}, false, `bad day "yesterday", want YYYY-MM-DD`},
		{"id path", map[string]any{"id": "../t3f9a01c"}, false, `bad task id "../t3f9a01c"`},
		{"kind", map[string]any{"kind": "chore"}, false, `bad kind "chore": code, research or other`},
		{"no title", map[string]any{"title": "  "}, false, "a title is required"},
		{"title control", map[string]any{"title": "ring\x07"}, false, "the title must be one line of text"},
		{"title long", map[string]any{"title": strings.Repeat("x", 201)}, false, "the title is 201 characters, at most 200"},
		{"no instructions", map[string]any{"instructions": " \r\n "}, false, "instructions are required: the work starts from them"},
		{"instructions long", map[string]any{"instructions": strings.Repeat("x", maxTaskspaceInstructions+1)}, false, "the instructions are 8193 bytes, at most 8192"},
		{"instructions NUL", map[string]any{"instructions": "a\x00b"}, false, "the instructions must be text"},
		{"agent", map[string]any{"agent": "gemini"}, false, `unknown agent "gemini": claude or codex`},
		{"codex code", map[string]any{"agent": "codex"}, true, "a Code task starts a ticket session, which runs Claude"},
		{"model option", map[string]any{"model": "-rf"}, false, `invalid model "-rf"`},
		{"model spaces", map[string]any{"model": "opus please"}, false, `invalid model "opus please"`},
		{"claude effort", map[string]any{"effort": "ultra"}, false, "invalid effort \"ultra\" for claude, want one of low, medium, high, xhigh, max"},
		{"repo path", map[string]any{"repos": []string{"../etc"}}, true, `bad repo "../etc"`},
		{"repo unknown", map[string]any{"repos": []string{"media"}}, true, "media is no clone under " + filepath.Join(e.root, "code")},
	}
	for _, c := range cases {
		body := researchBody()
		if c.code {
			body = codeBody()
		}
		for k, v := range c.patch {
			body[k] = v
		}
		if rec := e.start(t, body); rec.Code != http.StatusBadRequest || testkit.ErrorOf(t, rec) != c.error {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
	}
	noClones := newTaskspaceEnv(t)
	terminal.SetConfig(t, noClones.srv, func(c *configpkg.Config) { c.ClonesDir, c.Builtin = "", &configpkg.SettingDefaults{} })
	noClones.ts.clones = func() []string { return []string{} }
	if rec := noClones.start(t, codeBody()); rec.Code != http.StatusBadRequest || testkit.ErrorOf(t, rec) != "api is no clone: "+askspace.ErrNoClones.Error() {
		t.Errorf("without clones_dir: %d %s", rec.Code, rec.Body)
	}
	e.ts.clones = func() []string { return nil }
	body := codeBody()
	body["repos"] = []string{"r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9", "r10", "r11", "r12", "r13", "r14", "r15", "r16", "r17", "r18", "r19", "r20", "r21"}
	if rec := e.start(t, body); rec.Code != http.StatusBadRequest || testkit.ErrorOf(t, rec) != "21 repos, at most 20" {
		t.Errorf("21 repos: %d %s", rec.Code, rec.Body)
	}
	req := httptest.NewRequest("POST", "/api/taskspaces", strings.NewReader("day=2026-10-19&id=t3f9a01c"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || testkit.ErrorOf(t, rec) != "send the request as JSON" {
		t.Errorf("a form: %d %s", rec.Code, rec.Body)
	}
	if len(fsx.DirNames(e.spaces)) != 0 || e.local.calls() != 0 || len(e.lists.works()) != 0 {
		t.Errorf("a refusal made something: %q, %d calls", fsx.DirNames(e.spaces), e.local.calls())
	}
}

// A task the list lacks is not found, a past day's cannot change, a list that cannot be read is the
// list's failure.
func TestTaskspaceTaskStates(t *testing.T) {
	e := newTaskspaceEnv(t)
	body := researchBody()
	body["id"] = "tdeadbee"
	if rec := e.start(t, body); rec.Code != http.StatusNotFound || testkit.ErrorOf(t, rec) != "the list of 2026-10-19 has no task tdeadbee" {
		t.Errorf("unknown task: %d %s", rec.Code, rec.Body)
	}
	body["day"], body["id"] = "2026-10-16", "t5555aaa"
	if rec := e.start(t, body); rec.Code != http.StatusBadRequest || testkit.ErrorOf(t, rec) != "only today's list can change, not that of 2026-10-16" {
		t.Errorf("past day: %d %s", rec.Code, rec.Body)
	}
	body = researchBody()
	body["id"] = "t81c2d4e"
	if rec := e.start(t, body); rec.Code != http.StatusConflict || testkit.ErrorOf(t, rec) != "the task has work already" {
		t.Errorf("a task with work: %d %s", rec.Code, rec.Body)
	}
	e.lists.broken = true
	if rec := e.start(t, researchBody()); rec.Code != http.StatusBadGateway || testkit.ErrorOf(t, rec) != "cannot read the list of 2026-10-19: the disk is on fire" {
		t.Errorf("a broken list: %d %s", rec.Code, rec.Body)
	}
	bare := newTaskspaces(e.srv, http.NewServeMux())
	rec := testkit.Call(t, bare.handle(bare.handleStart), "POST", "/api/taskspaces", researchBody())
	if rec.Code != http.StatusBadGateway || testkit.ErrorOf(t, rec) != "cannot read the list of 2026-10-19: 404 page not found" {
		t.Errorf("no list routes: %d %s", rec.Code, rec.Body)
	}
	e.srv.Cfg.SpacesDir = filepath.Join(e.root, "missing")
	e.lists.broken = false
	if rec := e.start(t, researchBody()); rec.Code != http.StatusBadGateway || testkit.ErrorOf(t, rec) != "spaces_dir "+e.srv.Cfg.SpacesDir+" is not a directory" {
		t.Errorf("no spaces_dir: %d %s", rec.Code, rec.Body)
	}
	if len(fsx.DirNames(e.spaces)) != 0 || len(e.lists.works()) != 0 || e.journal(t) != nil {
		t.Errorf("made something: %q", fsx.DirNames(e.spaces))
	}
}

// A task whose work is being started cannot be started again meanwhile: the second start answers at
// once, while the first waits in the list's update.
func TestTaskspaceBusy(t *testing.T) {
	e := newTaskspaceEnv(t)
	e.lists.entered, e.lists.gate = make(chan struct{}, 2), make(chan struct{})
	first, second := make(chan *httptest.ResponseRecorder, 1), make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- e.start(t, researchBody()) }()
	<-e.lists.entered
	go func() { second <- e.start(t, researchBody()) }()
	select {
	case rec := <-second:
		if rec.Code != http.StatusConflict || testkit.ErrorOf(t, rec) != "the work on this task is being started" {
			t.Errorf("a start meanwhile: %d %s", rec.Code, rec.Body)
		}
	case <-time.After(5 * time.Second):
		t.Error("a start meanwhile went on to the list's update")
	}
	close(e.lists.gate)
	if rec := <-first; rec.Code != http.StatusOK {
		t.Errorf("the first start: %d %s", rec.Code, rec.Body)
	}
	if names := fsx.DirNames(e.spaces); len(names) != 1 {
		t.Errorf("folders %q", names)
	}
}

func TestTaskspaceSlug(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("testdata", "taskspace", "names.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ Title, ID, Name string }
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	shape := regexp.MustCompile(`^task-[a-z0-9]+(?:-[a-z0-9]+)*$`)
	for _, c := range cases {
		got := taskspaceSlug(c.Title, c.ID)
		if got != c.Name {
			t.Errorf("taskspaceSlug(%q, %q) = %q, want %q", c.Title, c.ID, got, c.Name)
		}
		if !shape.MatchString(got) || len(got+"-999") > maxTaskspaceName {
			t.Errorf("taskspaceSlug(%q) = %q is no folder name", c.Title, got)
		}
	}
	spaces := t.TempDir()
	for _, dir := range []string{"task-x", "task-x-2"} {
		if err := os.Mkdir(filepath.Join(spaces, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if path, err := taskspaceMkdir(spaces, "task-x"); err != nil || path != filepath.Join(spaces, "task-x-3") || !fsx.IsDir(path) {
		t.Errorf("taskspaceMkdir = %q, %v", path, err)
	}
}

// The criteria of testdata/taskspace/criteria.json, which test/taskworkutil.test.js holds the dialog
// to too, and their limits.
func TestTaskspaceCriteria(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("testdata", "taskspace", "criteria.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Instructions string
		Criteria           []string
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		if got := taskspaceCriteria(c.Instructions); !slices.Equal(got, c.Criteria) {
			t.Errorf("%s: %q, want %q", c.Name, got, c.Criteria)
		}
	}
	many := strings.Repeat("- one more\n", 40) + "- " + strings.Repeat("é", 600)
	if got := taskspaceCriteria(many); len(got) != tickets.MaxLocalCriteria || got[0] != "one more" {
		t.Errorf("%d criteria", len(got))
	}
	if got := taskspaceCriteria("- " + strings.Repeat("é", 600)); len(got) != 1 || got[0] != strings.Repeat("é", tickets.MaxLocalCriterion) {
		t.Errorf("a long criterion: %d characters", len([]rune(got[0])))
	}
}

func TestTaskspaceFileName(t *testing.T) {
	for in, want := range map[string]string{
		"spec.pdf":                           "spec.pdf",
		"../../evil.sh":                      "evil.sh",
		`..\..\boot.ini`:                     "boot.ini",
		"/etc/passwd":                        "passwd",
		".hidden":                            "file.hidden",
		"..":                                 "file",
		".":                                  "file",
		"":                                   "file",
		"rapport été.pdf":                    "rapport ete.pdf",
		"a:b*c?.txt":                         "a-b-c-.txt",
		"调研.pdf":                             "file.pdf",
		"--x.txt":                            "x.txt",
		"name.averyveryverylongsuffix1":      "name.averyveryverylongsuffix1",
		strings.Repeat("n", 150) + ".tar.gz": strings.Repeat("n", 97) + ".gz",
	} {
		got := taskspaceFileName(in)
		if got != want {
			t.Errorf("taskspaceFileName(%q) = %q, want %q", in, got, want)
		}
		if filepath.Base(got) != got || strings.HasPrefix(got, ".") || len(got) > maxTaskspaceFileName {
			t.Errorf("taskspaceFileName(%q) = %q is no plain name", in, got)
		}
	}
	used := map[string]bool{}
	var names []string
	for _, n := range []string{"spec.pdf", "spec.pdf", "SPEC.pdf", "notes"} {
		names = append(names, taskspaceUnique(used, n))
	}
	if !slices.Equal(names, []string{"spec.pdf", "spec-2.pdf", "SPEC-3.pdf", "notes"}) {
		t.Errorf("taskspaceUnique: %q", names)
	}
}

func TestTaskspaceWords(t *testing.T) {
	for in, want := range map[string]string{"2026-10-28": "Wednesday 2026-10-28", "2026-10-28T15:00": "Wednesday 2026-10-28 15:00", "next week": "next week"} {
		if got := taskspaceDue(in); got != want {
			t.Errorf("taskspaceDue(%q) = %q", in, got)
		}
	}
	for n, want := range map[int64]string{812: "812 bytes", 41 << 10: "41 KB", 5 << 19: "2.5 MB"} {
		if got := taskspaceSize(n); got != want {
			t.Errorf("taskspaceSize(%d) = %q", n, got)
		}
	}
	for in, want := range map[string]string{"https://x.example/a b?q=<i>#f": "https://x.example/a%20b?q=%3Ci%3E#f", "http://x.example": "http://x.example"} {
		if got, ok := taskspaceURL(in); !ok || got != want {
			t.Errorf("taskspaceURL(%q) = %q, %v", in, got, ok)
		}
	}
	for _, in := range []string{"javascript:alert(1)", "file:///etc/passwd", "https://user:pw@x.example/", "//x.example/a", "x.example"} {
		if got, ok := taskspaceURL(in); ok {
			t.Errorf("taskspaceURL(%q) = %q", in, got)
		}
	}
	if got := spacespkg.TaskspaceJoin([]string{"a", "b", "c"}); got != "a, b and c" {
		t.Errorf("taskspaceJoin = %q", got)
	}
	long := taskspaceRequest{Instructions: strings.Repeat("x", maxTaskspaceInstructions), Repos: []string{"api"}}
	if got := taskspaceGuidance(long, []string{strings.Repeat("/f", 5000)}); got != long.Instructions+"\n\n### Repos\n\nWork in api." {
		t.Errorf("the files over the brief's limit stayed: %d bytes", len(got))
	}
}

// GET /api/taskspaces lists the projects that are task spaces, as the agent tells them (a real
// folder task-<slug> of spaces_dir holding a plain TASK.md), with TASK.md's first heading; a TASK.md
// in any other project lists nothing. GET /api/taskspaces/repos the clones a Code task may name.
func TestTaskspaceListings(t *testing.T) {
	e := newTaskspaceEnv(t)
	dirs := map[string]string{}
	for id, dir := range map[string]string{"a": filepath.Join(e.spaces, "task-a"), "b": filepath.Join(e.spaces, "task-b"), "c": filepath.Join(e.spaces, "task-c"),
		"d": filepath.Join(e.spaces, "task-d"), "ticket": filepath.Join(e.spaces, "PROJ-9"), "outside": filepath.Join(e.root, "projects", "task-x")} {
		dirs[id] = dir
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		e.srv.Projects[id] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: id, Name: id, Path: dir}, e.srv)
	}
	testkit.WriteFile(t, filepath.Join(dirs["a"], "TASK.md"), "Intro\n# Draft the  RFC\n\n- Kind: Research\n")
	testkit.WriteFile(t, filepath.Join(e.root, "elsewhere.md"), "# Not a task space\n")
	if err := os.Symlink(filepath.Join(e.root, "elsewhere.md"), filepath.Join(dirs["c"], "TASK.md")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(dirs["d"], "TASK.md"), "no heading\n")
	testkit.WriteFile(t, filepath.Join(dirs["ticket"], "TASK.md"), "# A repo's own TASK.md\n")
	testkit.WriteFile(t, filepath.Join(dirs["outside"], "TASK.md"), "# Outside spaces_dir\n")
	link := filepath.Join(e.spaces, "task-link")
	if err := os.Symlink(dirs["a"], link); err != nil {
		t.Fatal(err)
	}
	e.srv.Projects["link"] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: "link", Name: "link", Path: link}, e.srv)
	got := testkit.Decode[[]taskspaceListed](t, testkit.Call(t, e.mux, "GET", "/api/taskspaces", nil))
	want := []taskspaceListed{{Path: dirs["a"], Project: "a", Title: "Draft the RFC"}, {Path: dirs["d"], Project: "d", Title: ""}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("task spaces %+v", got)
	}
	if got := testkit.Decode[map[string][]string](t, testkit.Call(t, e.mux, "GET", "/api/taskspaces/repos", nil)); !slices.Equal(got["repos"], []string{"worker", "web", "api"}) {
		t.Errorf("repos %v", got)
	}
	e.ts.clones = func() []string { return nil }
	if rec := testkit.Call(t, e.mux, "GET", "/api/taskspaces/repos", nil); strings.TrimSpace(rec.Body.String()) != `{"repos":[]}` {
		t.Errorf("no clones known: %s", rec.Body)
	}
}

// The routes exist where terminals do, and refuse other origins.
func TestTaskspaceRoutes(t *testing.T) {
	for listen, want := range map[string]int{"127.0.0.1:7878": http.StatusBadRequest, "0.0.0.0:7878": http.StatusNotFound} {
		mux := http.NewServeMux()
		registerTaskspaces(serverpkg.ServerWith(&configpkg.Config{Listen: listen}), mux)
		if rec := testkit.Call(t, mux, "POST", "/api/taskspaces", map[string]any{}); rec.Code != want {
			t.Errorf("%s: %d %s", listen, rec.Code, rec.Body)
		}
	}
	mux := http.NewServeMux()
	registerTaskspaces(serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878"}), mux)
	req := httptest.NewRequest("POST", "/api/taskspaces", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	req.Header.Set("Origin", "https://evil.example")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("a cross-origin start: %d %s", rec.Code, rec.Body)
	}
}

// A Code task's item is POST /api/sessions/local's own: made by the ticket CLI's stand-in with its
// brief, its session started in the terminals' tmux, the task taking its key.
func TestTaskspaceCodeLocal(t *testing.T) {
	e := tickets.NewLocalEnv(t)
	lists := newTaskspaceLists(t)
	routes := http.NewServeMux()
	routes.HandleFunc("GET /api/today/tasks", lists.get)
	routes.HandleFunc("POST /api/today/tasks", lists.post)
	routes.Handle("/", e.Mux)
	ts := newTaskspaces(e.Srv, routes)
	e.O.SrcDir = filepath.Join(e.Root, "clones")
	for _, repo := range []string{"api", "web"} {
		testkit.CloneAt(t, filepath.Join(e.O.SrcDir, repo), "https://github.com/example/"+repo+".git")
	}
	ts.clones = e.O.MainClones
	body := codeBody()
	body["repos"] = []string{"api", "web"}
	rec := testkit.Call(t, ts.handle(ts.handleStart), "POST", "/api/taskspaces", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	key := "nt-fix-the-flaky-dashboard-test"
	got := testkit.Decode[taskspaceAnswer](t, rec)
	if got != (taskspaceAnswer{Kind: taskspaceCode, Key: key, Workspace: filepath.Join(e.Spaces, key), Name: key + "-1"}) {
		t.Errorf("answer %+v", got)
	}
	brief := "# Fix the flaky dashboard test\n\nKey: " + key + " (no Jira ticket)\n\n## Acceptance criteria\n\n- R-01: No sleeps in TestBoard\n- R-02: Passes 100 runs in a row\n\n" +
		"## Guidance\n\nMake the dashboard test deterministic.\n\n- No sleeps in TestBoard\n- Passes 100 runs in a row\n\n### Repos\n\nWork in api and web.\n\n" +
		"## Options\n\n- Model: claude-sonnet-5-5\n- Effort: high\n"
	if b := testkit.ReadString(t, filepath.Join(e.DocsDir, key+"-brief.md")); b != brief {
		t.Errorf("brief:\n%s", b)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"start " + key + " --title Fix the flaky dashboard test --jira notes/" + key + "-brief.md"}) {
		t.Errorf("ticket calls %q", calls)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(e.Record)
		return strings.Contains(string(data), "/ticket "+key+"\n")
	}) {
		data, _ := os.ReadFile(e.Record)
		t.Errorf("the session's stand-in got %q", data)
	}
	if works := lists.works(); len(works) != 1 || works[0].(map[string]any)["key"] != key {
		t.Errorf("works %v", works)
	}
}
