//go:build darwin || linux

package today

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// taskNow is Monday, October 19, 09:12 in New York; Friday's list is the one before it.
var taskNow = time.Date(2026, 10, 19, 13, 12, 0, 0, time.UTC)

const (
	taskToday    = "2026-10-19"
	taskSunday   = "2026-10-18"
	taskFriday   = "2026-10-16"
	taskTomorrow = "2026-10-20"
)

// taskEnv is a server's task routes on a clock of its own, keeping their lists, files and journal
// lines in dir when the server has a config file there.
type taskEnv struct {
	t     *testing.T
	ts    *taskStore
	mux   *http.ServeMux
	clock *testkit.InboxClock
	dir   string
}

func taskSetup(t *testing.T, configFile bool) *taskEnv {
	t.Helper()
	e := &taskEnv{t: t, mux: http.NewServeMux(), clock: &testkit.InboxClock{T: taskNow}, dir: t.TempDir()}
	cfg := &configpkg.Config{Listen: "127.0.0.1:7878"}
	if configFile {
		cfg.Path = filepath.Join(e.dir, "config.json")
	}
	s := server.ServerWith(cfg)
	registerTasks(s, e.mux)
	e.ts = taskStoreOf(s)
	e.ts.now, e.ts.loc = e.clock.Now, testkit.InboxZone
	return e
}

func (e *taskEnv) post(body map[string]any) *httptest.ResponseRecorder {
	e.t.Helper()
	return testkit.Call(e.t, e.mux, "POST", "/api/today/tasks", body)
}

// do posts an operation that must succeed and answers the list.
func (e *taskEnv) do(body map[string]any) taskAnswer {
	e.t.Helper()
	if _, ok := body["day"]; !ok {
		body["day"] = taskToday
	}
	rec := e.post(body)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
	}
	return testkit.Decode[taskAnswer](e.t, rec)
}

// refuse posts an operation that must fail with code and answers its error.
func (e *taskEnv) refuse(code int, body map[string]any) string {
	e.t.Helper()
	if _, ok := body["day"]; !ok {
		body["day"] = taskToday
	}
	rec := e.post(body)
	var out struct {
		Error string `json:"error"`
		Day   string `json:"day"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if rec.Code != code || out.Error == "" {
		e.t.Errorf("%v: %d %s, want %d with an error", body, rec.Code, rec.Body, code)
	}
	return out.Error + out.Day
}

func (e *taskEnv) get(day string) taskAnswer {
	e.t.Helper()
	rec := testkit.Call(e.t, e.mux, "GET", "/api/today/tasks?day="+day, nil)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("GET %s: %d %s", day, rec.Code, rec.Body)
	}
	return testkit.Decode[taskAnswer](e.t, rec)
}

// add adds a task with text, and the fields extra names and gives in turn, and answers its id.
func (e *taskEnv) add(text string, extra ...any) string {
	e.t.Helper()
	known := map[string]bool{}
	for _, it := range e.get(taskToday).Items {
		known[it.ID] = true
	}
	body := map[string]any{"op": taskOpAdd, "text": text}
	for i := 0; i+1 < len(extra); i += 2 {
		body[extra[i].(string)] = extra[i+1]
	}
	l := e.do(body)
	if l.Duplicate != "" {
		e.t.Fatalf("add %q: a duplicate of %s", text, l.Duplicate)
	}
	for _, it := range l.Items {
		if !known[it.ID] {
			return it.ID
		}
	}
	e.t.Fatalf("add %q added nothing", text)
	return ""
}

// write puts a day's list in place as its file, the way an earlier day left it.
func (e *taskEnv) write(l taskList) {
	e.t.Helper()
	data, err := json.MarshalIndent(l, "", "  ")
	if err != nil {
		e.t.Fatal(err)
	}
	testkit.WriteFile(e.t, filepath.Join(e.dir, taskDirName, l.Day+taskFileSuffix), string(data))
}

// journal is the lines the journal holds, oldest file first.
func (e *taskEnv) journal() []string {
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

func taskFindText(t *testing.T, l taskAnswer, text string) taskItem {
	t.Helper()
	for _, it := range l.Items {
		if it.Text == text {
			return it
		}
	}
	t.Fatalf("no task %q in %+v", text, l.Items)
	return taskItem{}
}

func taskFind(t *testing.T, l taskAnswer, id string) taskItem {
	t.Helper()
	for _, it := range l.Items {
		if it.ID == id {
			return it
		}
	}
	t.Fatalf("no task %s in %+v", id, l.Items)
	return taskItem{}
}

func taskTexts(l taskAnswer) []string {
	var texts []string
	for _, it := range l.Items {
		texts = append(texts, it.Text)
	}
	return texts
}

func taskOpen(text string, extra func(*taskItem)) taskItem {
	it := taskItem{ID: "t" + textx.RandomHex(4), Text: text, Source: taskTyped, Created: "2026-10-16T12:00:00Z", Resources: []taskResource{}}
	if extra != nil {
		extra(&it)
	}
	return it
}

func TestTaskAddsTasks(t *testing.T) {
	e := taskSetup(t, true)
	l := e.get(taskToday)
	if l.Day != taskToday || l.ReadOnly || l.Items == nil || len(l.Items) != 0 || l.Hidden == nil || l.CarriedFrom != "" {
		t.Fatalf("an empty day: %+v", l)
	}
	first := e.add("  Answer alice\non api#175\t ")
	if !taskIDRe.MatchString(first) {
		t.Errorf("id %q", first)
	}
	l = e.do(map[string]any{"op": taskOpAdd, "text": "Review the DEMO-1003 hand-off", "ref": map[string]string{"ticket": "DEMO-1003"},
		"suggestion": "handoff:DEMO-1003", "source": taskSuggested, "due": "2026-10-21T15:00",
		"resources": []map[string]string{{"kind": taskLink, "url": "https://docs.example.com/rfc/exports/"}}})
	it := taskFindText(t, l, "Review the DEMO-1003 hand-off")
	if it.Ref != (journalpkg.TaskRef{Ticket: "DEMO-1003"}) || it.Suggestion != "handoff:DEMO-1003" || it.Source != taskSuggested || it.Due != "2026-10-21T15:00" ||
		it.Created != "2026-10-19T13:12:00Z" || it.Done || it.DoneAt != "" || it.Carried != 0 || len(it.Resources) != 1 ||
		it.Resources[0].Title != "docs.example.com/rfc/exports" || it.Resources[0].Added != "2026-10-19T13:12:00Z" {
		t.Errorf("a suggested task: %+v", it)
	}
	if got := taskFind(t, l, first); got.Text != "Answer alice on api#175" || got.Source != taskTyped || got.Resources == nil {
		t.Errorf("a typed task: %+v", got)
	}

	if l := e.do(map[string]any{"op": taskOpAdd, "text": "ANSWER ALICE ON API#175"}); l.Duplicate != first || len(l.Items) != 2 {
		t.Errorf("the same text: duplicate %q, %d items", l.Duplicate, len(l.Items))
	}
	if l := e.do(map[string]any{"op": taskOpAdd, "text": "Other words", "suggestion": "handoff:DEMO-1003"}); l.Duplicate != it.ID {
		t.Errorf("the same suggestion: duplicate %q", l.Duplicate)
	}
	e.do(map[string]any{"op": taskOpUpdate, "id": first, "done": true})
	if l := e.do(map[string]any{"op": taskOpAdd, "text": "Answer alice on api#175"}); l.Duplicate != "" || len(l.Items) != 3 {
		t.Errorf("a done task's text again: duplicate %q, %d items", l.Duplicate, len(l.Items))
	}
	l = e.do(map[string]any{"op": taskOpAdd, "text": "Last open one"})
	if got, want := taskTexts(l), []string{"Answer alice on api#175", "Review the DEMO-1003 hand-off", "Answer alice on api#175", "Last open one"}; !slices.Equal(got, want) ||
		!l.Items[0].Done {
		t.Errorf("a new task goes after the last open one: %q", got)
	}
	e.clock.Advance(time.Minute)
	if l := e.get(taskToday); l.Updated != "2026-10-19T13:12:00Z" {
		t.Errorf("updated %q", l.Updated)
	}
}

func TestTaskChangesTasks(t *testing.T) {
	e := taskSetup(t, true)
	a, b, c := e.add("First"), e.add("Second"), e.add("Third")
	e.clock.Advance(time.Minute)

	l := e.do(map[string]any{"op": taskOpUpdate, "id": a, "text": "First, reworded", "done": true, "ref": map[string]string{"pr": "https://github.com/example/api/pull/175"},
		"due": "2026-10-23", "work": map[string]string{"kind": taskWorkResearch, "path": "/Users/me/src/ws/task-first", "started": "2026-10-19T13:13:00Z"}})
	it := taskFind(t, l, a)
	if it.Text != "First, reworded" || !it.Done || it.DoneAt != "2026-10-19T13:13:00Z" || it.Ref.PR != "https://github.com/example/api/pull/175" ||
		it.Due != "2026-10-23" || it.Work == nil || *it.Work != (journalpkg.TaskWork{Kind: taskWorkResearch, Path: "/Users/me/src/ws/task-first", Started: "2026-10-19T13:13:00Z"}) {
		t.Errorf("updated: %+v", it)
	}
	if it := taskFind(t, e.do(map[string]any{"op": taskOpUpdate, "id": a, "done": false}), a); it.Done || it.DoneAt != "" {
		t.Errorf("undone: %+v", it)
	}
	if it := taskFind(t, e.do(map[string]any{"op": taskOpUpdate, "id": a, "work": nil, "due": ""}), a); it.Work != nil || it.Due != "" {
		t.Errorf("work and due cleared: %+v", it)
	}
	if it := taskFind(t, e.do(map[string]any{"op": taskOpDue, "id": b, "due": "2026-10-20T12:00"}), b); it.Due != "2026-10-20T12:00" {
		t.Errorf("due set: %+v", it)
	}
	if it := taskFind(t, e.do(map[string]any{"op": taskOpDue, "id": b, "due": ""}), b); it.Due != "" {
		t.Errorf("due cleared: %+v", it)
	}

	if got := taskTexts(e.do(map[string]any{"op": taskOpMove, "id": c, "index": 0})); !slices.Equal(got, []string{"Third", "First, reworded", "Second"}) {
		t.Errorf("moved first: %q", got)
	}
	if got := taskTexts(e.do(map[string]any{"op": taskOpMove, "id": c, "index": 99})); !slices.Equal(got, []string{"First, reworded", "Second", "Third"}) {
		t.Errorf("moved past the end: %q", got)
	}

	e.do(map[string]any{"op": taskOpHide, "suggestion": "gate:DEMO-1016"})
	e.do(map[string]any{"op": taskOpHide, "suggestion": "gate:DEMO-1016"})
	if l := e.do(map[string]any{"op": taskOpHide, "suggestion": "pr:https://github.com/example/api/pull/175"}); !slices.Equal(l.Hidden, []string{"gate:DEMO-1016", "pr:https://github.com/example/api/pull/175"}) {
		t.Errorf("hidden %q", l.Hidden)
	}
	if l := e.do(map[string]any{"op": taskOpUnhide, "suggestion": "gate:DEMO-1016"}); !slices.Equal(l.Hidden, []string{"pr:https://github.com/example/api/pull/175"}) {
		t.Errorf("unhidden %q", l.Hidden)
	}
	for i := range taskMaxHidden {
		e.do(map[string]any{"op": taskOpHide, "suggestion": fmt.Sprintf("next:DEMO-%d", i)})
	}
	if l := e.get(taskToday); len(l.Hidden) != taskMaxHidden || l.Hidden[0] != "next:DEMO-0" || l.Hidden[taskMaxHidden-1] != fmt.Sprintf("next:DEMO-%d", taskMaxHidden-1) {
		t.Errorf("the oldest dismissal goes to make room: %d, first %q", len(l.Hidden), l.Hidden[0])
	}
}

// A delete answers the task, and a restore puts it back as it was: its id, fields and resources.
func TestTaskDeletesAndRestoresTasks(t *testing.T) {
	e := taskSetup(t, true)
	a := e.add("Keep me")
	b := e.add("Delete me", "due", "2026-10-21", "ref", map[string]string{"ticket": "nt-flaky-test"})
	e.do(map[string]any{"op": taskOpResourceAdd, "id": b, "resource": map[string]string{"kind": taskNote, "text": "Call first\nthen write"}})
	e.add("After it")
	e.do(map[string]any{"op": taskOpUpdate, "id": b, "work": map[string]string{"kind": taskWorkCode, "key": "nt-flaky-test"}})
	before := taskFind(t, e.get(taskToday), b)

	l := e.do(map[string]any{"op": taskOpDelete, "id": b})
	if l.Deleted == nil || l.Deleted.ID != b || len(l.Items) != 2 {
		t.Fatalf("delete: deleted %+v, %d items", l.Deleted, len(l.Items))
	}
	deleted := *l.Deleted
	if !taskJSONEqual(t, deleted, before) {
		t.Errorf("the deleted task differs from the task:\n got %+v\nwant %+v", deleted, before)
	}
	l = e.do(map[string]any{"op": taskOpRestore, "item": deleted, "index": 1})
	if got := taskTexts(l); !slices.Equal(got, []string{"Keep me", "Delete me", "After it"}) || l.Deleted != nil {
		t.Errorf("restored: %q", got)
	}
	if !taskJSONEqual(t, taskFind(t, l, b), before) {
		t.Errorf("the restored task differs: %+v", taskFind(t, l, b))
	}
	if l := e.do(map[string]any{"op": taskOpRestore, "item": deleted}); l.Duplicate != b || len(l.Items) != 3 {
		t.Errorf("a restore of a task on the list: duplicate %q, %d items", l.Duplicate, len(l.Items))
	}
	if l := e.do(map[string]any{"op": taskOpDelete, "id": a}); l.Deleted.ID != a {
		t.Errorf("deleted %+v", l.Deleted)
	}
	if got := taskTexts(e.do(map[string]any{"op": taskOpRestore, "item": taskItem{ID: a, Text: "Keep me"}})); !slices.Equal(got, []string{"Delete me", "After it", "Keep me"}) {
		t.Errorf("a restore without an index goes last: %q", got)
	}
}

func taskJSONEqual(t *testing.T, a, b any) bool {
	t.Helper()
	x, err1 := json.Marshal(a)
	y, err2 := json.Marshal(b)
	if err1 != nil || err2 != nil {
		t.Fatal(err1, err2)
	}
	return bytes.Equal(x, y)
}

// Links and notes are added and deleted one at a time, or replaced together by an update, which
// keeps the files and the ids of what stayed.
func TestTaskKeepsResources(t *testing.T) {
	e := taskSetup(t, true)
	id := e.add("Get the RFC doc")
	l := e.do(map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskLink, "url": "https://docs.example.com/rfc?x=1"}})
	l = e.do(map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskNote, "title": "", "text": "\r\nAsk alice first\r\nthen bob\x07"}})
	it := taskFind(t, l, id)
	if len(it.Resources) != 2 || it.Resources[0].Title != "docs.example.com/rfc" || it.Resources[0].URL != "https://docs.example.com/rfc?x=1" ||
		it.Resources[1].Title != "Ask alice first" || it.Resources[1].Text != "Ask alice first\nthen bob" || !taskRIDRe.MatchString(it.Resources[1].ID) {
		t.Fatalf("resources: %+v", it.Resources)
	}
	link, note := it.Resources[0], it.Resources[1]
	file := taskResource{ID: "r00000001", Kind: taskFile, Title: "plan.pdf", File: &journalpkg.TaskFileInfo{Name: "plan.pdf", Size: 10, Type: "application/pdf"}, Added: "2026-10-19T13:00:00Z"}
	it.Resources = append(it.Resources, file)
	e.do(map[string]any{"op": taskOpDelete, "id": id})
	e.do(map[string]any{"op": taskOpRestore, "item": it})

	e.clock.Advance(time.Minute)
	l = e.do(map[string]any{"op": taskOpUpdate, "id": id, "resources": []map[string]string{
		{"kind": taskNote, "text": "Ask alice first\nthen bob"},
		{"kind": taskLink, "url": "https://wiki.example.com/exports", "title": "The wiki page"},
	}})
	got := taskFind(t, l, id).Resources
	if len(got) != 3 || got[0].ID != note.ID || got[0].Title != note.Title || got[0].Added != note.Added ||
		got[1].Kind != taskLink || got[1].Title != "The wiki page" || got[1].ID == link.ID || got[1].Added != "2026-10-19T13:13:00Z" ||
		got[2].ID != file.ID {
		t.Errorf("replaced: %+v", got)
	}
	l = e.do(map[string]any{"op": taskOpResourceDelete, "id": id, "rid": got[0].ID})
	if got := taskFind(t, l, id).Resources; len(got) != 2 || got[0].Kind != taskLink {
		t.Errorf("after a delete: %+v", got)
	}
	e.refuse(http.StatusNotFound, map[string]any{"op": taskOpResourceDelete, "id": id, "rid": "r12345678"})
}

// A note takes its title from its first line of text with the Markdown of its images taken out, as an
// image pasted into it goes in, and keeps its text as typed; one of images alone is named by their
// number.
func TestTaskNamesANoteByItsWords(t *testing.T) {
	e := taskSetup(t, true)
	id := e.add("Fix the login page")
	shot := "![image](/Users/me/docs/attachments/2026-10-19/0123456789abcdef0123456789abcdef.png)"
	spaced := "![the error](</Users/me/My Files/docs/attachments/2026-10-19/fedcba9876543210fedcba9876543210.png>)"
	for _, c := range []struct{ text, title string }{
		{shot + "\nThe button sits on the field\nsince Monday", "The button sits on the field"},
		{"Login page " + shot + " as it looks now", "Login page as it looks now"},
		{shot + " " + spaced + "\n\n" + shot, "3 images"},
		{"See [the plan](https://example.com/plan) first", "See [the plan](https://example.com/plan) first"},
	} {
		l := e.do(map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskNote, "text": c.text}})
		res := taskFind(t, l, id).Resources
		if got := res[len(res)-1]; got.Title != c.title || got.Text != c.text {
			t.Errorf("a note of %q: title %q, text %q; want the title %q", c.text, got.Title, got.Text, c.title)
		}
	}
}

func TestTaskRefusesBadRequests(t *testing.T) {
	e := taskSetup(t, true)
	id := e.add("A task")
	long := strings.Repeat("x", taskMaxText+1)
	for _, tc := range []struct {
		code int
		body map[string]any
		want string
	}{
		{http.StatusBadRequest, map[string]any{"day": "2026-10-32", "op": taskOpAdd, "text": "x"}, "bad day"},
		{http.StatusBadRequest, map[string]any{"day": "", "op": taskOpAdd, "text": "x"}, "bad day"},
		{http.StatusBadRequest, map[string]any{"op": "rename", "id": id}, "unknown op"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd, "text": " \n\t "}, "needs a text"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd}, "needs a text"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd, "text": long}, "at most 500 characters"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd, "text": "x", "ref": map[string]string{"ticket": "demo-1"}}, "bad ticket key"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd, "text": "x", "ref": map[string]string{"pr": "https://github.com/example/api/issues/1"}}, "not a pull request link"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd, "text": "x", "suggestion": "Has Spaces: x y"}, "bad suggestion id"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd, "text": "x", "source": "robot"}, "bad source"},
		{http.StatusBadRequest, map[string]any{"op": taskOpAdd, "text": "x", "due": "2026-10-21 15:00"}, "bad due date"},
		{http.StatusBadRequest, map[string]any{"op": taskOpDue, "id": id, "due": "2026-02-30"}, "bad due date"},
		{http.StatusBadRequest, map[string]any{"op": taskOpDue, "id": id}, "due needs a due date"},
		{http.StatusBadRequest, map[string]any{"op": taskOpUpdate, "id": id, "work": map[string]string{"kind": "travel"}}, "bad work kind"},
		{http.StatusBadRequest, map[string]any{"op": taskOpUpdate, "id": id, "work": map[string]string{"kind": taskWorkOther, "path": "relative/dir"}}, "bad work path"},
		{http.StatusBadRequest, map[string]any{"op": taskOpUpdate, "id": id, "work": map[string]string{"kind": taskWorkOther, "started": "yesterday"}}, "bad work start"},
		{http.StatusBadRequest, map[string]any{"op": taskOpMove, "id": id}, "needs an index"},
		{http.StatusBadRequest, map[string]any{"op": taskOpHide, "suggestion": ""}, "bad suggestion id"},
		{http.StatusBadRequest, map[string]any{"op": taskOpResourceAdd, "id": id}, "needs a resource"},
		{http.StatusBadRequest, map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskLink, "url": "javascript:alert(1)"}}, "not an http or https link"},
		{http.StatusBadRequest, map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskLink, "url": "https://me:secret@example.com/"}}, "credentials"},
		{http.StatusBadRequest, map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskNote, "text": strings.Repeat("é", taskMaxNote+1)}}, "at most 4000 characters"},
		{http.StatusBadRequest, map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskFile}}, "uploaded"},
		{http.StatusBadRequest, map[string]any{"op": taskOpRestore}, "needs the item"},
		{http.StatusBadRequest, map[string]any{"op": taskOpRestore, "item": map[string]string{"id": "x1", "text": "x"}}, "bad task id"},
		{http.StatusBadRequest, map[string]any{"op": taskOpRestore, "item": map[string]any{"id": "t00000002", "text": "x",
			"resources": []map[string]string{{"id": "r00000001", "kind": taskFile}}}}, "bad file resource"},
		{http.StatusNotFound, map[string]any{"op": taskOpUpdate, "id": "t99999999", "done": true}, "no task"},
		{http.StatusNotFound, map[string]any{"op": taskOpDelete, "id": "t99999999"}, "no task"},
		{http.StatusBadRequest, map[string]any{"day": taskTomorrow + "x", "op": taskOpAdd, "text": "x"}, "bad day"},
		{http.StatusBadRequest, map[string]any{"day": "2026-10-21", "op": taskOpAdd, "text": "x"}, "only today's list can change"},
		{http.StatusBadRequest, map[string]any{"day": "2026-10-17", "op": taskOpAdd, "text": "x"}, "only today's list can change"},
	} {
		if got := e.refuse(tc.code, tc.body); !strings.Contains(got, tc.want) {
			t.Errorf("%v: error %q, want it to say %q", tc.body, got, tc.want)
		}
	}
	if rec := testkit.Call(t, e.mux, "GET", "/api/today/tasks", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("GET without a day: %d", rec.Code)
	}
	if l := e.get(taskToday); len(l.Items) != 1 || l.Items[0].Text != "A task" {
		t.Errorf("a refused request changed the list: %q", taskTexts(l))
	}
}

func TestTaskLimitsAListAndATask(t *testing.T) {
	e := taskSetup(t, true)
	var first string
	for i := range taskMaxItems {
		id := e.add(fmt.Sprintf("Task %d", i))
		first = cmp.Or(first, id)
	}
	e.refuse(http.StatusConflict, map[string]any{"op": taskOpAdd, "text": "One too many"})
	deleted := e.do(map[string]any{"op": taskOpDelete, "id": first}).Deleted
	e.add("The hundredth again")
	e.refuse(http.StatusConflict, map[string]any{"op": taskOpRestore, "item": deleted})

	f := taskSetup(t, true)
	id := f.add("Many links")
	for i := range taskMaxResources {
		f.do(map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskLink, "url": fmt.Sprintf("https://example.com/%d", i)}})
	}
	f.refuse(http.StatusConflict, map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskNote, "text": "one more"}})
}

// The first read of a new day carries the open items of the newest earlier list within two weeks
// over, ids, due dates and resources kept and counted; done items and dismissals stay behind, and
// so does the earlier file.
func TestTaskCarriesOpenItemsOver(t *testing.T) {
	e := taskSetup(t, true)
	carriedOnce := taskOpen("Approve or park DEMO-1016", func(it *taskItem) {
		it.CarriedFrom, it.Carried, it.Due = "2026-10-15", 1, "2026-10-16"
		it.Resources = []taskResource{{ID: "r00000001", Kind: taskLink, Title: "the plan", URL: "https://example.com/plan", Added: "2026-10-15T12:00:00Z"}}
	})
	fresh := taskOpen("Re-review bob's PRs", nil)
	done := taskOpen("Check DEMO-1003 on dev", func(it *taskItem) { it.Done, it.DoneAt = true, "2026-10-16T13:02:00Z" })
	friday := taskList{Day: taskFriday, Items: []taskItem{carriedOnce, done, fresh}, Hidden: []string{"gate:DEMO-1016"}, Updated: "2026-10-16T21:00:00Z"}
	e.write(friday)
	before, _ := os.ReadFile(filepath.Join(e.dir, taskDirName, taskFriday+taskFileSuffix))

	l := e.get(taskToday)
	if l.ReadOnly || l.CarriedFrom != taskFriday || len(l.Hidden) != 0 || len(l.Items) != 2 || l.Updated != "2026-10-19T13:12:00Z" {
		t.Fatalf("carried: %+v", l)
	}
	a, b := l.Items[0], l.Items[1]
	if a.ID != carriedOnce.ID || a.Carried != 2 || a.CarriedFrom != "2026-10-15" || a.Due != "2026-10-16" || len(a.Resources) != 1 || a.Created != carriedOnce.Created {
		t.Errorf("carried a second time: %+v", a)
	}
	if b.ID != fresh.ID || b.Carried != 1 || b.CarriedFrom != taskFriday {
		t.Errorf("carried the first time: %+v", b)
	}
	if after, _ := os.ReadFile(filepath.Join(e.dir, taskDirName, taskFriday+taskFileSuffix)); !bytes.Equal(before, after) {
		t.Error("the earlier list changed")
	}
	if _, err := os.Stat(filepath.Join(e.dir, taskDirName, taskToday+taskFileSuffix)); err != nil {
		t.Errorf("today's list was not written: %v", err)
	}
	if l := e.get(taskToday); len(l.Items) != 2 || l.Items[0].Carried != 2 {
		t.Errorf("a second read carries again: %+v", l.Items)
	}
	if got := e.get(taskSunday); !got.ReadOnly || len(got.Items) != 0 {
		t.Errorf("Sunday, older than today's list, is read-only: %+v", got)
	}
}

func TestTaskCarriesNothingFromLongAgoOrFromAnEmptyDay(t *testing.T) {
	e := taskSetup(t, true)
	e.write(taskList{Day: "2026-10-04", Items: []taskItem{taskOpen("Too old", nil)}, Hidden: []string{}})
	if l := e.get(taskToday); len(l.Items) != 0 || l.CarriedFrom != "" {
		t.Errorf("carried from 15 days ago: %+v", l)
	}
	if _, err := os.Stat(filepath.Join(e.dir, taskDirName, taskToday+taskFileSuffix)); err == nil {
		t.Error("a day with nothing carried was written on a read")
	}
	f := taskSetup(t, true)
	f.write(taskList{Day: "2026-10-12", Items: []taskItem{taskOpen("From Monday", nil)}, Hidden: []string{}})
	f.write(taskList{Day: taskFriday, Items: []taskItem{taskOpen("Done Friday", func(it *taskItem) { it.Done = true })}, Hidden: []string{}})
	if l := f.get(taskToday); len(l.Items) != 0 {
		t.Errorf("only the newest earlier list carries over, and it had nothing open: %+v", l.Items)
	}
}

// A day older than the newest list, or out of a calendar day of today, is read-only.
func TestTaskKeepsPastDaysReadOnly(t *testing.T) {
	e := taskSetup(t, true)
	e.write(taskList{Day: taskFriday, Items: []taskItem{taskOpen("Friday's", nil)}, Hidden: []string{}})
	e.add("Today's")
	if got := e.refuse(http.StatusConflict, map[string]any{"day": taskSunday, "op": taskOpAdd, "text": "x"}); got != "a newer day's list exists"+taskToday {
		t.Errorf("Sunday: %q", got)
	}
	if l := e.get(taskFriday); !l.ReadOnly || len(l.Items) != 1 || l.Items[0].Text != "Friday's" {
		t.Errorf("Friday: %+v", l)
	}
	if l := e.get("2026-10-25"); !l.ReadOnly || len(l.Items) != 0 {
		t.Errorf("next week: %+v", l)
	}
	if _, err := os.Stat(filepath.Join(e.dir, taskDirName, "2026-10-25"+taskFileSuffix)); err == nil {
		t.Error("a read-only day was written")
	}
	if l := e.get(taskTomorrow); l.ReadOnly || len(l.Items) != 2 || l.CarriedFrom != taskToday {
		t.Errorf("tomorrow, a day the clock's skew may ask for, carries today's: %+v", l)
	}
	if got := e.refuse(http.StatusConflict, map[string]any{"op": taskOpAdd, "text": "late"}); got != "a newer day's list exists"+taskTomorrow {
		t.Errorf("today, once tomorrow has a list: %q", got)
	}
}

// A list that does not parse is set aside as .bad and counts as none; lists are never pruned.
func TestTaskSetsABrokenListAside(t *testing.T) {
	e := taskSetup(t, true)
	e.write(taskList{Day: "2025-01-02", Items: []taskItem{taskOpen("Long ago", nil)}, Hidden: []string{}})
	e.write(taskList{Day: taskFriday, Items: []taskItem{taskOpen("Carry me", nil)}, Hidden: []string{}})
	path := filepath.Join(e.dir, taskDirName, taskToday+taskFileSuffix)
	testkit.WriteFile(t, path, `{"day": "2026-10-19", "items": [`)
	l := e.get(taskToday)
	if len(l.Items) != 1 || l.Items[0].Text != "Carry me" {
		t.Errorf("a broken list counts as none, so the carry-over runs: %+v", l.Items)
	}
	if data, err := os.ReadFile(path + ".bad"); err != nil || string(data) != `{"day": "2026-10-19", "items": [` {
		t.Errorf("the broken list was not set aside: %v", err)
	}
	e.add("Another")
	if _, err := os.Stat(filepath.Join(e.dir, taskDirName, "2025-01-02"+taskFileSuffix)); err != nil {
		t.Errorf("an old list was pruned: %v", err)
	}
}

func TestTaskListsLiveInMemoryWithoutAConfigFile(t *testing.T) {
	e := taskSetup(t, false)
	id := e.add("In memory")
	e.do(map[string]any{"op": taskOpUpdate, "id": id, "done": true})
	if l := e.get(taskToday); len(l.Items) != 1 || !l.Items[0].Done {
		t.Errorf("the list: %+v", l.Items)
	}
	e.clock.Advance(24 * time.Hour)
	tomorrow := e.get(taskTomorrow)
	if len(tomorrow.Items) != 0 || tomorrow.ReadOnly {
		t.Errorf("tomorrow: %+v", tomorrow)
	}
	if entries, _ := os.ReadDir(e.dir); len(entries) != 0 {
		t.Errorf("files were written: %v", entries)
	}
	if rec := taskPost(t, e, taskTomorrow, id, taskPart{"file", "a.txt", "hello"}); rec.Code != http.StatusBadRequest {
		t.Errorf("an upload without a config file: %d", rec.Code)
	}
}

// Every change of a task is a journal line: added, updated, due, done and undone, work, a resource
// added or deleted, deleted and restored, and carried over to a new day.
func TestTaskRecordsChangesInTheJournal(t *testing.T) {
	e := taskSetup(t, true)
	e.write(taskList{Day: taskFriday, Items: []taskItem{{ID: "t0000000c", Text: "Carried task", Source: taskTyped, Created: "2026-10-16T12:00:00Z",
		Resources: []taskResource{}}}, Hidden: []string{}})
	id := e.add("Write the plan", "due", "2026-10-21", "ref", map[string]string{"ticket": "DEMO-1003"})
	e.do(map[string]any{"op": taskOpUpdate, "id": id, "text": "Write the export plan"})
	e.do(map[string]any{"op": taskOpDue, "id": id, "due": "2026-10-22T12:00"})
	e.do(map[string]any{"op": taskOpUpdate, "id": id, "work": map[string]string{"kind": taskWorkCode, "key": "nt-export-plan", "started": "2026-10-19T13:12:00Z"}})
	l := e.do(map[string]any{"op": taskOpResourceAdd, "id": id, "resource": map[string]string{"kind": taskLink, "url": "https://wiki.example.com/exports"}})
	rid := taskFind(t, l, id).Resources[0].ID
	e.do(map[string]any{"op": taskOpResourceDelete, "id": id, "rid": rid})
	e.do(map[string]any{"op": taskOpUpdate, "id": id, "done": true})
	e.do(map[string]any{"op": taskOpUpdate, "id": id, "done": false})
	e.do(map[string]any{"op": taskOpMove, "id": id, "index": 0})
	e.do(map[string]any{"op": taskOpHide, "suggestion": "gate:DEMO-1016"})
	deleted := e.do(map[string]any{"op": taskOpDelete, "id": id}).Deleted
	e.do(map[string]any{"op": taskOpRestore, "item": deleted})
	e.do(map[string]any{"op": taskOpUpdate, "id": id, "text": "Write the export plan", "done": false})

	at := `{"at":"2026-10-19T13:12:00Z","kind":"task","key":"` + id + `","day":"2026-10-19",`
	want := []string{
		`{"at":"2026-10-19T13:12:00Z","kind":"task","key":"t0000000c","day":"2026-10-19","from":"2026-10-16","to":"carried","text":"Carried task"}`,
		at + `"to":"added","text":"Write the plan","due":"2026-10-21","ref":{"ticket":"DEMO-1003","pr":""}}`,
		at + `"from":"Write the plan","to":"updated","text":"Write the export plan","ref":{"ticket":"DEMO-1003","pr":""}}`,
		at + `"from":"2026-10-21","to":"due","text":"Write the export plan","due":"2026-10-22T12:00"}`,
		at + `"to":"work","text":"Write the export plan","work":{"kind":"code","key":"nt-export-plan","started":"2026-10-19T13:12:00Z"}}`,
		at + `"to":"resource","text":"Write the export plan","resource":{"op":"added","id":"` + rid + `","kind":"link","title":"wiki.example.com/exports","url":"https://wiki.example.com/exports"}}`,
		at + `"to":"resource","text":"Write the export plan","resource":{"op":"deleted","id":"` + rid + `","kind":"link","title":"wiki.example.com/exports","url":"https://wiki.example.com/exports"}}`,
		at + `"to":"done","text":"Write the export plan"}`,
		at + `"to":"undone","text":"Write the export plan"}`,
		at + `"to":"deleted","text":"Write the export plan","due":"2026-10-22T12:00","ref":{"ticket":"DEMO-1003","pr":""},"work":{"kind":"code","key":"nt-export-plan","started":"2026-10-19T13:12:00Z"}}`,
		at + `"to":"restored","text":"Write the export plan","due":"2026-10-22T12:00","ref":{"ticket":"DEMO-1003","pr":""},"work":{"kind":"code","key":"nt-export-plan","started":"2026-10-19T13:12:00Z"}}`,
	}
	if got := e.journal(); !slices.Equal(got, want) {
		t.Errorf("journal:\n got %s\nwant %s", strings.Join(got, "\n     "), strings.Join(want, "\n     "))
	}
}

type taskPart struct{ field, name, data string }

// taskPost posts files as multipart/form-data to the task id on day's list.
func taskPost(t *testing.T, e *taskEnv, day, id string, parts ...taskPart) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for _, p := range parts {
		var w interface{ Write([]byte) (int, error) }
		var err error
		if p.name == "" {
			w, err = mw.CreateFormField(p.field)
		} else {
			w, err = mw.CreateFormFile(p.field, p.name)
		}
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte(p.data))
	}
	_ = mw.Close()
	req := httptest.NewRequest("POST", "/api/today/tasks/files?day="+day+"&id="+id, &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	return rec
}

func taskServe(e *taskEnv, task, rid string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/today/tasks/files/"+task+"/"+rid, nil))
	return rec
}

const (
	taskPNG  = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00"
	taskPDF  = "%PDF-1.4\n1 0 obj << >> endobj\n"
	taskHTML = "<html><body><script>alert(document.cookie)</script></body></html>"
	taskSVG  = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle r="4"/></svg>`
)

// Files dropped on a task are stored beside its others and served back: images and PDFs as
// themselves, everything else as a download a browser never runs.
func TestTaskTakesAndServesFiles(t *testing.T) {
	e := taskSetup(t, true)
	id := e.add("Read the attachments")
	for _, tc := range []struct {
		name, data, disk, typ, served, disposition string
		sandboxed                                  bool
	}{
		{"shot.png", taskPNG, "shot.png", "image/png", "image/png", `inline; filename=shot.png`, true},
		{"plan v2.pdf", taskPDF, "plan v2.pdf", "application/pdf", "application/pdf", `inline; filename="plan v2.pdf"`, false},
		{"../../evil.html", taskHTML, "evil.html", "text/html; charset=utf-8", "application/octet-stream", `attachment; filename=evil.html`, true},
		{"logo.svg", taskSVG, "logo.svg", "text/plain; charset=utf-8", "application/octet-stream", `attachment; filename=logo.svg`, true},
		{"café notes?.txt", "hello", "café notes_.txt", "text/plain; charset=utf-8", "application/octet-stream", `attachment; filename*=utf-8''caf%C3%A9%20notes_.txt`, true},
	} {
		rec := taskPost(t, e, taskToday, id, taskPart{"note", "", "not a file"}, taskPart{"file", tc.name, tc.data})
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", tc.name, rec.Code, rec.Body)
		}
		res := taskFind(t, testkit.Decode[taskAnswer](t, rec), id).Resources
		r := res[len(res)-1]
		name := filepath.Base(tc.name)
		if r.Kind != taskFile || r.Title != name || r.File == nil || *r.File != (journalpkg.TaskFileInfo{Name: name, Size: int64(len(tc.data)), Type: tc.typ}) || !taskRIDRe.MatchString(r.ID) {
			t.Errorf("%s: resource %+v %+v", tc.name, r, r.File)
			continue
		}
		stored := filepath.Join(e.dir, taskDirName, taskFilesDir, id, r.ID+"-"+tc.disk)
		if data, err := os.ReadFile(stored); err != nil || string(data) != tc.data {
			t.Errorf("%s: stored as %s: %v", tc.name, stored, err)
		}
		got := taskServe(e, id, r.ID)
		h := got.Header()
		if got.Code != http.StatusOK || got.Body.String() != tc.data || h.Get("Content-Type") != tc.served || h.Get("Content-Disposition") != tc.disposition ||
			h.Get("X-Content-Type-Options") != "nosniff" || slices.Contains(h.Values("Content-Security-Policy"), "sandbox") != tc.sandboxed {
			t.Errorf("%s served: %d %v", tc.name, got.Code, h)
		}
	}
	if entries, _ := os.ReadDir(filepath.Join(e.dir, taskDirName, taskFilesDir, id)); len(entries) != 5 {
		t.Errorf("the task's files: %v", entries)
	}
	lines := e.journal()
	if last := lines[len(lines)-1]; !strings.Contains(last, `"to":"resource"`) || !strings.Contains(last, `"file":{"name":"café notes?.txt","size":5,"type":"text/plain; charset=utf-8"}`) {
		t.Errorf("the journal line of an upload: %s", last)
	}
	for _, path := range []string{id + "/r12345678", id + "/x", "t123/r12345678", "..%2f..%2fconfig.json/r12345678"} {
		task, rid, _ := strings.Cut(path, "/")
		if rec := taskServe(e, task, rid); rec.Code != http.StatusNotFound {
			t.Errorf("GET %s: %d", path, rec.Code)
		}
	}
}

func TestTaskRefusesBadUploads(t *testing.T) {
	e := taskSetup(t, true)
	id := e.add("Attach things")
	for _, tc := range []struct {
		code       int
		day, task  string
		parts      []taskPart
		wantSubstr string
	}{
		{http.StatusBadRequest, taskToday, "nope", []taskPart{{"file", "a.txt", "a"}}, "name the task"},
		{http.StatusNotFound, taskToday, "t99999999", []taskPart{{"file", "a.txt", "a"}}, "no task"},
		{http.StatusBadRequest, "2026-10-25", id, []taskPart{{"file", "a.txt", "a"}}, "only today's list can change"},
		{http.StatusBadRequest, taskToday, id, []taskPart{{"note", "", "no file here"}}, "holds no file"},
		{http.StatusBadRequest, taskToday, id, []taskPart{{"file", "a.txt", "a"}, {"file", "b.txt", "b"}}, "one file per request"},
		{http.StatusBadRequest, taskToday, id, []taskPart{{"file", "...", "a"}}, "bad file name"},
		{http.StatusRequestEntityTooLarge, taskToday, id, []taskPart{{"file", "big.bin", strings.Repeat("x", taskMaxFile+1)}}, "at most 25 MB"},
	} {
		rec := taskPost(t, e, tc.day, tc.task, tc.parts...)
		if rec.Code != tc.code || !strings.Contains(rec.Body.String(), tc.wantSubstr) {
			t.Errorf("%s/%s %d parts: %d %s, want %d saying %q", tc.day, tc.task, len(tc.parts), rec.Code, rec.Body, tc.code, tc.wantSubstr)
		}
	}
	if entries, _ := os.ReadDir(filepath.Join(e.dir, taskDirName, taskFilesDir, id)); len(entries) != 0 {
		t.Errorf("files left behind: %v", entries)
	}
	if l := e.get(taskToday); len(l.Items[0].Resources) != 0 {
		t.Errorf("a refused upload added %+v", l.Items[0].Resources)
	}

	big := taskItem{ID: "t0000000b", Text: "Big files", Resources: []taskResource{{ID: "r0000000b", Kind: taskFile, Title: "big.bin",
		File: &journalpkg.TaskFileInfo{Name: "big.bin", Size: taskMaxFiles - 10, Type: "application/octet-stream"}}}}
	e.do(map[string]any{"op": taskOpRestore, "item": big})
	if rec := taskPost(t, e, taskToday, big.ID, taskPart{"file", "more.bin", "eleven byte"}); rec.Code != http.StatusRequestEntityTooLarge ||
		!strings.Contains(rec.Body.String(), "100 MB together") {
		t.Errorf("past a task's 100 MB: %d %s", rec.Code, rec.Body)
	}
	full := taskItem{ID: "t0000000f", Text: "Full of links"}
	for i := range taskMaxResources {
		full.Resources = append(full.Resources, taskResource{ID: fmt.Sprintf("r%08x", i), Kind: taskLink, URL: fmt.Sprintf("https://example.com/%d", i)})
	}
	e.do(map[string]any{"op": taskOpRestore, "item": full})
	if rec := taskPost(t, e, taskToday, full.ID, taskPart{"file", "a.txt", "a"}); rec.Code != http.StatusConflict {
		t.Errorf("a task with 30 resources: %d %s", rec.Code, rec.Body)
	}
}

func TestTaskRoutesNeedTerminals(t *testing.T) {
	for listen, want := range map[string]bool{"127.0.0.1:7878": true, "0.0.0.0:7878": false} {
		s := server.ServerWith(&configpkg.Config{Listen: listen, TmuxSocket: "cbt-tasks-" + textx.RandomHex(4), TicketsDir: t.TempDir()})
		mux := http.NewServeMux()
		s.Routes(mux, http.NotFoundHandler())
		for _, route := range []string{"GET /api/today/tasks", "POST /api/today/tasks", "POST /api/today/tasks/files", "GET /api/today/tasks/files/t00000001/r00000001"} {
			method, path, _ := strings.Cut(route, " ")
			_, pattern := mux.Handler(httptest.NewRequest(method, path, nil))
			if registered := strings.Contains(pattern, "/api/today/tasks"); registered != want {
				t.Errorf("listen %s: %s matched %q", listen, route, pattern)
			}
		}
		if (taskStoreOf(s) != nil) != want {
			t.Errorf("listen %s: store %v", listen, taskStoreOf(s) != nil)
		}
	}
}

// A cross-origin request may not change a list.
func TestTaskRefusesCrossOriginChanges(t *testing.T) {
	e := taskSetup(t, true)
	req := httptest.NewRequest("POST", "/api/today/tasks", strings.NewReader(`{"day": "2026-10-19", "op": "add", "text": "x"}`))
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin add: %d", rec.Code)
	}
}
