//go:build darwin || linux

package main

// tasks.go: the Today page's daily task list, one list per day, which the user owns: typed items,
// suggestions taken and the overseer's proposals applied. Tasks never touch the ledger, Jira or
// GitHub.
//   - GET /api/today/tasks?day=YYYY-MM-DD is a day's list. A day that may change (creatable: within a
//     calendar day of the server's today and not older than the newest list) and has no list yet
//     gets the open items of the newest earlier list within taskCarryDays, carried over with their
//     ids, due dates, resources and work, counted in carried. Any other day is answered as it is, or
//     empty, with readOnly.
//   - POST /api/today/tasks {day, op, …} changes a creatable day's list and answers it whole: add,
//     update, delete (answering the item deleted too), move, hide, unhide, due, resource_add,
//     resource_delete and restore (taskRequest). 400 for a day out of range or a bad request, 404 for
//     an unknown task or resource, 409 for an older day than the newest list ({error, day}) and for
//     a full list.
//   - POST /api/today/tasks/files?day=&id= takes one file (multipart) for a task, stores it as
//     <config dir>/today/files/<task id>/<resource id>-<sanitized name> and adds it as a file
//     resource. GET /api/today/tasks/files/<task id>/<resource id> serves it back, as a download
//     except for the images and PDFs a browser shows safely.
//
// A list is <config dir>/today/<day>.tasks.json, replaced through a temporary file under one mutex;
// a file that does not parse is set aside as <name>.bad and counts as none. Lists and files are
// kept for good, the history of the user's days: every change also goes to the journal
// (journal.go) as a task line. A server without a config file keeps its lists in memory and takes
// no files.

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	taskMaxItems     = 100  // on a day's list
	taskMaxText      = 500  // characters of a task
	taskMaxHidden    = 200  // suggestions dismissed for a day; the oldest goes to make room
	taskCarryDays    = 14   // how far back the open items carried over may come from
	taskMaxResources = 30   // of a task
	taskMaxNote      = 4000 // characters of a note
	taskMaxTitle     = 200  // characters of a resource's title
	taskMaxURL       = 2048 // bytes of a link
	taskMaxFileName  = 255  // characters of a file's name as shown
	taskMaxDiskName  = 200  // bytes of a file's sanitized name on disk
	taskMaxType      = 255  // bytes of a file's type
	taskMaxFile      = 25 << 20
	taskMaxFiles     = 100 << 20 // a task's files together
	taskUploadSlack  = 1 << 20   // what a multipart upload may carry besides its file
	taskMaxBody      = 1 << 20   // of a JSON request
	taskSniffLen     = 512       // the bytes http.DetectContentType reads
	taskDirName      = "today"
	taskFilesDir     = "files"
	taskFileSuffix   = ".tasks.json"
	taskDueTime      = "2006-01-02T15:04" // a due date with a local time
)

// The operations of POST /api/today/tasks.
const (
	taskOpAdd            = "add"
	taskOpUpdate         = "update"
	taskOpDelete         = "delete"
	taskOpMove           = "move"
	taskOpHide           = "hide"
	taskOpUnhide         = "unhide"
	taskOpDue            = "due"
	taskOpResourceAdd    = "resource_add"
	taskOpResourceDelete = "resource_delete"
	taskOpRestore        = "restore"
)

// Where a task came from.
const (
	taskTyped     = "typed"
	taskSuggested = "suggested"
	taskAgent     = "agent"
)

// The kinds of a task's resources.
const (
	taskLink = "link"
	taskNote = "note"
	taskFile = "file"
)

// The kinds of work a task can be worked on as (Work on this).
const (
	taskWorkCode     = "code"
	taskWorkResearch = "research"
	taskWorkOther    = "other"
)

// What a task line of the journal says happened to the task, in its to; a resource line's resource
// says added or deleted in its op.
const (
	taskToAdded    = "added"
	taskToUpdated  = "updated"
	taskToDue      = "due"
	taskToDone     = "done"
	taskToUndone   = "undone"
	taskToDeleted  = "deleted"
	taskToRestored = "restored"
	taskToCarried  = "carried"
	taskToResource = "resource"
	taskToWork     = "work"
)

var (
	taskDayRe        = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
	taskIDRe         = regexp.MustCompile(`^t[0-9a-f]{8}$`)
	taskRIDRe        = regexp.MustCompile(`^r[0-9a-f]{8}$`)
	taskKeyRe        = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+$`)
	taskSuggestionRe = regexp.MustCompile(`^[a-z-]+:[^\s]{1,290}$`)
	// taskInline are the types a file is shown as in the browser; every other file is a download.
	taskInline = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "application/pdf": true}
	// taskTextSpaces turns a task's line breaks and tabs into spaces.
	taskTextSpaces = strings.NewReplacer("\r\n", " ", "\n", " ", "\r", " ", "\t", " ")
	// taskImageRe is a Markdown image in a note, ![alt](path) or ![alt](<path>) as an image pasted
	// into the note goes in (web/attach.js), with the blanks before it.
	taskImageRe = regexp.MustCompile(`[ \t]*!\[[^\]\n]*\]\((?:<[^>\n]+>|[^\s()<>]+)\)`)
)

// taskItem is a task on a day's list.
type taskItem struct {
	ID          string         `json:"id"` // t and 8 hex digits, kept when the task carries over
	Text        string         `json:"text"`
	Ref         taskRef        `json:"ref"`
	Source      string         `json:"source"`     // typed, suggested or agent
	Suggestion  string         `json:"suggestion"` // the suggestion it came from, or ""
	Done        bool           `json:"done"`
	DoneAt      string         `json:"doneAt"`
	Created     string         `json:"created"`
	CarriedFrom string         `json:"carriedFrom"` // the first day it was planned for, "" when it never carried
	Carried     int            `json:"carried"`     // how many times it carried over
	Due         string         `json:"due,omitempty"`
	Resources   []taskResource `json:"resources"`
	Work        *taskWork      `json:"work,omitempty"`
}

// taskRef is the ticket and the pull request a task is about, each "" for none.
type taskRef struct {
	Ticket string `json:"ticket"`
	PR     string `json:"pr"`
}

// taskResource is a link, a note or a file kept with a task.
type taskResource struct {
	ID    string        `json:"id"` // r and 8 hex digits
	Kind  string        `json:"kind"`
	Title string        `json:"title"`
	URL   string        `json:"url,omitempty"`
	Text  string        `json:"text,omitempty"`
	File  *taskFileInfo `json:"file,omitempty"`
	Added string        `json:"added"`
}

// taskFileInfo is what a file resource holds: its name as uploaded, its size and its type as sniffed.
type taskFileInfo struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Type string `json:"type"`
}

// taskWork is where a task is being worked on: a no-ticket item's session for code, a task space
// otherwise.
type taskWork struct {
	Kind    string `json:"kind"`
	Key     string `json:"key,omitempty"`
	Path    string `json:"path,omitempty"`
	Started string `json:"started"`
}

// taskList is a day's list as its file keeps it.
type taskList struct {
	Day         string     `json:"day"`
	Items       []taskItem `json:"items"`
	Hidden      []string   `json:"hidden"`      // the suggestions dismissed for the day
	CarriedFrom string     `json:"carriedFrom"` // the day its open items carried over from, "" for none
	Updated     string     `json:"updated"`
}

// taskAnswer is a list as the routes answer it.
type taskAnswer struct {
	taskList
	ReadOnly  bool      `json:"readOnly"`          // a past day, which nobody may change
	Duplicate string    `json:"duplicate"`         // the task an add or a restore found already there
	Deleted   *taskItem `json:"deleted,omitempty"` // the task a delete removed, for its undo to restore
}

// taskRequest is a POST /api/today/tasks body. Which fields count depends on op:
//   - add: text, ref?, suggestion?, source?, due?, resources? (links and notes);
//   - update: id, and any of text, done, ref, due ("" clears it), work (null clears it), and
//     resources, which replace the task's links and notes and leave its files;
//   - delete, and due: id, and due;
//   - move: id, index; restore: item, index? (at the end without);
//   - hide and unhide: suggestion;
//   - resource_add: id, resource (a link or a note); resource_delete: id, rid.
type taskRequest struct {
	Day        string               `json:"day"`
	Op         string               `json:"op"`
	ID         string               `json:"id"`
	Text       *string              `json:"text"`
	Done       *bool                `json:"done"`
	Ref        *taskRef             `json:"ref"`
	Due        *string              `json:"due"`
	Work       json.RawMessage      `json:"work"`
	Resources  *[]taskResourceInput `json:"resources"`
	Resource   *taskResourceInput   `json:"resource"`
	RID        string               `json:"rid"`
	Suggestion string               `json:"suggestion"`
	Source     string               `json:"source"`
	Index      *int                 `json:"index"`
	Item       *taskItem            `json:"item"`
}

// taskResourceInput is a link or a note a request adds. Its title defaults to the link's host and
// path, or the note's first line of text (taskNoteTitle).
type taskResourceInput struct {
	Kind  string `json:"kind"`
	Title string `json:"title"`
	URL   string `json:"url"`
	Text  string `json:"text"`
}

// taskFailure is why a request failed: its status code, its error and, for a 409 about an older day,
// the newest day.
type taskFailure struct {
	code int
	msg  string
	day  string
}

func taskFail(code int, format string, args ...any) *taskFailure {
	return &taskFailure{code: code, msg: fmt.Sprintf(format, args...)}
}

func (f *taskFailure) write(w http.ResponseWriter) {
	writeJSONCode(w, f.code, struct {
		Error string `json:"error"`
		Day   string `json:"day,omitempty"`
	}{f.msg, f.day})
}

// ---- routes

func init() { routeRegistrars = append(routeRegistrars, registerTasks) }

// tasksBySrv holds each server's task lists, which the task spaces set the work of.
var tasksBySrv sync.Map // *server -> *taskStore

// taskStoreOf is a server's task lists; nil where the terminals are off.
func taskStoreOf(s *server) *taskStore {
	if ts, ok := tasksBySrv.Load(s); ok {
		return ts.(*taskStore)
	}
	return nil
}

// registerTasks adds the task routes where the terminals are, beside the dashboard they belong to.
func registerTasks(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	ts := taskNewStore(s)
	tasksBySrv.Store(s, ts)
	mux.HandleFunc("GET /api/today/tasks", taskHandle(ts.handleGet))
	mux.HandleFunc("POST /api/today/tasks", taskHandle(ts.handlePost))
	mux.HandleFunc("POST /api/today/tasks/files", taskHandle(ts.handleUpload))
	mux.HandleFunc("GET /api/today/tasks/files/{task}/{rid}", taskHandle(ts.handleFile))
}

// taskHandle refuses cross-origin requests that change something.
func taskHandle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// taskStore keeps a server's lists, and the files of their tasks.
type taskStore struct {
	dir     string // <config dir>/today; "" keeps the lists in memory
	journal string // where the task lines go; "" records none
	now     func() time.Time
	loc     *time.Location // whose calendar says which days may change

	mu  sync.Mutex
	mem map[string]taskList // a server's lists without a config file, by day
}

func taskNewStore(s *server) *taskStore {
	ts := &taskStore{journal: journalDir(s.cfg), now: time.Now, loc: time.Local, mem: map[string]taskList{}}
	if s.cfg.path != "" {
		ts.dir = filepath.Join(filepath.Dir(s.cfg.path), taskDirName)
	}
	return ts
}

// handleGet is GET /api/today/tasks?day=.
func (ts *taskStore) handleGet(w http.ResponseWriter, r *http.Request) {
	day := r.URL.Query().Get("day")
	if _, ok := taskDate(day); !ok {
		taskFail(http.StatusBadRequest, "name a day: day=YYYY-MM-DD").write(w)
		return
	}
	ans, err := ts.get(day)
	if err != nil {
		slog.Warn("cannot read a task list", "day", day, "error", err)
		taskFail(http.StatusInternalServerError, "cannot read the list: %v", err).write(w)
		return
	}
	writeJSON(w, ans)
}

// get is a day's list as GET answers it: a creatable day's, carried over on its first read, or any
// other day's as it is, read-only.
func (ts *taskStore) get(day string) (taskAnswer, error) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	now := ts.now()
	if ts.creatable(day, now) == nil {
		l, err := ts.open(day, now)
		return taskAnswer{taskList: l}, err
	}
	l, ok, err := ts.load(day)
	if !ok {
		l = taskEmpty(day)
	}
	return taskAnswer{taskList: l, ReadOnly: true}, err
}

// handlePost is POST /api/today/tasks.
func (ts *taskStore) handlePost(w http.ResponseWriter, r *http.Request) {
	var req taskRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, taskMaxBody)).Decode(&req); err != nil {
		code := http.StatusBadRequest
		if errors.As(err, new(*http.MaxBytesError)) {
			code = http.StatusRequestEntityTooLarge
		}
		taskFail(code, "bad request: %v", err).write(w)
		return
	}
	ans, f := ts.apply(req)
	if f != nil {
		f.write(w)
		return
	}
	writeJSON(w, ans)
}

// apply carries out a request on its day's list, saves the list when it changed and records each
// change in the journal.
func (ts *taskStore) apply(req taskRequest) (taskAnswer, *taskFailure) {
	if _, ok := taskDate(req.Day); !ok {
		return taskAnswer{}, taskFail(http.StatusBadRequest, "bad day %q: YYYY-MM-DD", req.Day)
	}
	ts.mu.Lock()
	defer ts.mu.Unlock()
	now := ts.now()
	if f := ts.creatable(req.Day, now); f != nil {
		return taskAnswer{}, f
	}
	l, err := ts.open(req.Day, now)
	if err != nil {
		slog.Warn("cannot read a task list", "day", req.Day, "error", err)
		return taskAnswer{}, taskFail(http.StatusInternalServerError, "cannot read the list: %v", err)
	}
	ch := &taskChange{list: &l, now: now}
	if f := ch.apply(req); f != nil {
		return taskAnswer{}, f
	}
	if ch.changed {
		l.Updated = rfc3339(now)
		if err := ts.save(l); err != nil {
			slog.Warn("cannot save a task list", "day", req.Day, "error", err)
			return taskAnswer{}, taskFail(http.StatusInternalServerError, "cannot save the list: %v", err)
		}
		ts.record(ch.lines...)
	}
	return taskAnswer{taskList: l, Duplicate: ch.duplicate, Deleted: ch.deleted}, nil
}

// ---- days and files

// taskDate parses a day, YYYY-MM-DD, as a calendar date.
func taskDate(day string) (time.Time, bool) {
	if !taskDayRe.MatchString(day) {
		return time.Time{}, false
	}
	t, err := time.Parse(time.DateOnly, day)
	return t, err == nil
}

// taskShift is the day n days after d.
func taskShift(d time.Time, n int) string { return d.AddDate(0, 0, n).Format(time.DateOnly) }

func taskEmpty(day string) taskList {
	return taskList{Day: day, Items: []taskItem{}, Hidden: []string{}}
}

// creatable says why a day's list may not change, nil when it may: it is within a calendar day of
// the server's today, and no newer day has a list.
func (ts *taskStore) creatable(day string, now time.Time) *taskFailure {
	today, _ := taskDate(now.In(ts.loc).Format(time.DateOnly))
	if day < taskShift(today, -1) || day > taskShift(today, 1) {
		return taskFail(http.StatusBadRequest, "only today's list can change")
	}
	if days := ts.days(); len(days) > 0 && day < days[len(days)-1] {
		return &taskFailure{code: http.StatusConflict, msg: "a newer day's list exists", day: days[len(days)-1]}
	}
	return nil
}

// newestDay is the newest day that has a list, "" for none: no older day's list may change
// (creatable).
func (ts *taskStore) newestDay() string {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	if days := ts.days(); len(days) > 0 {
		return days[len(days)-1]
	}
	return ""
}

// days lists the days that have a list, oldest first.
func (ts *taskStore) days() []string {
	if ts.dir == "" {
		return slices.Sorted(maps.Keys(ts.mem))
	}
	var days []string
	for _, name := range dirNames(ts.dir) {
		if day, ok := strings.CutSuffix(name, taskFileSuffix); ok && taskDayRe.MatchString(day) {
			days = append(days, day)
		}
	}
	slices.Sort(days)
	return days
}

func (ts *taskStore) path(day string) string { return filepath.Join(ts.dir, day+taskFileSuffix) }

// load reads a day's list; false when it has none. A file that does not parse is set aside as
// <name>.bad and counts as none; one that cannot be read is an error.
func (ts *taskStore) load(day string) (taskList, bool, error) {
	if ts.dir == "" {
		l, ok := ts.mem[day]
		return l.clone(), ok, nil
	}
	path := ts.path(day)
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return taskList{}, false, nil
	}
	if err != nil {
		return taskList{}, false, err
	}
	var l taskList
	err = json.Unmarshal(data, &l)
	if err == nil && l.Day != day {
		err = fmt.Errorf("it holds the list of %q", l.Day)
	}
	if err != nil {
		slog.Warn("a task list does not parse; setting it aside", "path", path, "error", err)
		if rerr := os.Rename(path, path+".bad"); rerr != nil {
			return taskList{}, false, rerr
		}
		return taskList{}, false, nil
	}
	return l.clone(), true, nil
}

// save keeps a day's list, replacing its file through a temporary one.
func (ts *taskStore) save(l taskList) error {
	if ts.dir == "" {
		ts.mem[l.Day] = l.clone()
		return nil
	}
	data, err := json.MarshalIndent(l, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(ts.path(l.Day), append(data, '\n'))
}

// open is a creatable day's list: its own, or else a new one holding the open items of the newest
// earlier list within taskCarryDays, written when anything carried. The earlier list stays as it is;
// its done items and dismissed suggestions stay behind.
func (ts *taskStore) open(day string, now time.Time) (taskList, error) {
	l, ok, err := ts.load(day)
	if err != nil || ok {
		return l, err
	}
	l = taskEmpty(day)
	d, _ := taskDate(day)
	oldest := taskShift(d, -taskCarryDays)
	days := ts.days()
	for i := len(days) - 1; i >= 0; i-- {
		from := days[i]
		if from >= day {
			continue
		}
		if from < oldest {
			break
		}
		src, ok, err := ts.load(from)
		if err != nil {
			return l, err
		}
		if !ok {
			continue
		}
		var lines []journalLine
		for _, it := range src.Items {
			if it.Done {
				continue
			}
			it.Carried++
			it.CarriedFrom = cmp.Or(it.CarriedFrom, from)
			l.Items = append(l.Items, it)
			line := taskLine(day, it, taskToCarried, now)
			line.From = journalStr(from)
			lines = append(lines, line)
		}
		if len(l.Items) > 0 {
			l.CarriedFrom, l.Updated = from, rfc3339(now)
			if err := ts.save(l); err != nil {
				return l, err
			}
			ts.record(lines...)
		}
		break
	}
	return l, nil
}

// record appends task lines to the journal.
func (ts *taskStore) record(lines ...journalLine) {
	if err := journalAppend(ts.journal, lines...); err != nil {
		slog.Warn("cannot record a task change in the journal", "error", err)
	}
}

// taskLine is a journal line about a task on day's list.
func taskLine(day string, it taskItem, to string, now time.Time) journalLine {
	return journalLine{At: rfc3339(now), Kind: journalKindTask, Key: journalStr(it.ID), Day: day, To: to, Text: it.Text}
}

// taskWithDetails adds a task's due date, ref and work to a journal line, for the lines that describe
// the whole task.
func taskWithDetails(line journalLine, it taskItem) journalLine {
	if it.Due != "" {
		line.Due = journalStr(it.Due)
	}
	if it.Ref != (taskRef{}) {
		ref := it.Ref
		line.Ref = &ref
	}
	if it.Work != nil {
		w := *it.Work
		line.Work = &w
	}
	return line
}

func (l taskList) clone() taskList {
	c := l
	c.Items = make([]taskItem, len(l.Items))
	for i, it := range l.Items {
		c.Items[i] = it.clone()
	}
	c.Hidden = append([]string{}, l.Hidden...)
	return c
}

func (it taskItem) clone() taskItem {
	c := it
	c.Resources = make([]taskResource, len(it.Resources))
	for i, r := range it.Resources {
		if r.File != nil {
			f := *r.File
			r.File = &f
		}
		c.Resources[i] = r
	}
	if it.Work != nil {
		w := *it.Work
		c.Work = &w
	}
	return c
}

// ---- operations

// taskChange is a request being carried out on a list: what it changed, and the journal lines that
// say so.
type taskChange struct {
	list      *taskList
	now       time.Time
	changed   bool
	lines     []journalLine
	duplicate string
	deleted   *taskItem
}

func (ch *taskChange) note(lines ...journalLine) {
	ch.changed = true
	ch.lines = append(ch.lines, lines...)
}

// find is the index of a task on the list.
func (ch *taskChange) find(id string) (int, *taskFailure) {
	if i := slices.IndexFunc(ch.list.Items, func(it taskItem) bool { return it.ID == id }); i >= 0 {
		return i, nil
	}
	return -1, taskFail(http.StatusNotFound, "no task %q on the list of %s", id, ch.list.Day)
}

func (ch *taskChange) apply(req taskRequest) *taskFailure {
	switch req.Op {
	case taskOpAdd:
		return ch.add(req)
	case taskOpUpdate:
		return ch.update(req)
	case taskOpDelete:
		return ch.remove(req)
	case taskOpMove:
		return ch.move(req)
	case taskOpHide, taskOpUnhide:
		return ch.hide(req)
	case taskOpDue:
		return ch.due(req)
	case taskOpResourceAdd:
		return ch.addResource(req)
	case taskOpResourceDelete:
		return ch.deleteResource(req)
	case taskOpRestore:
		return ch.restore(req)
	}
	return taskFail(http.StatusBadRequest, "unknown op %q", req.Op)
}

// add adds a task after the open ones, unless an open task with the same suggestion or the same text
// is there: then the answer names that one as the duplicate.
func (ch *taskChange) add(req taskRequest) *taskFailure {
	if req.Text == nil {
		return taskFail(http.StatusBadRequest, "add needs a text")
	}
	text, err := taskCleanText(*req.Text)
	if err != nil {
		return taskFail(http.StatusBadRequest, "%v", err)
	}
	it := taskItem{Text: text, Source: cmp.Or(req.Source, taskTyped), Suggestion: req.Suggestion, Created: rfc3339(ch.now), Resources: []taskResource{}}
	if !slices.Contains([]string{taskTyped, taskSuggested, taskAgent}, it.Source) {
		return taskFail(http.StatusBadRequest, "bad source %q: typed, suggested or agent", req.Source)
	}
	if it.Suggestion != "" && !taskSuggestionRe.MatchString(it.Suggestion) {
		return taskFail(http.StatusBadRequest, "bad suggestion id %q", it.Suggestion)
	}
	if req.Ref != nil {
		if it.Ref, err = taskCheckRef(*req.Ref); err != nil {
			return taskFail(http.StatusBadRequest, "%v", err)
		}
	}
	if req.Due != nil {
		if it.Due, err = taskCheckDue(*req.Due); err != nil {
			return taskFail(http.StatusBadRequest, "%v", err)
		}
	}
	if req.Resources != nil {
		if len(*req.Resources) > taskMaxResources {
			return taskFail(http.StatusConflict, "a task holds at most %d resources", taskMaxResources)
		}
		for _, in := range *req.Resources {
			r, f := taskNewResource(in, it.Resources, ch.now)
			if f != nil {
				return f
			}
			it.Resources = append(it.Resources, r)
		}
	}
	for _, other := range ch.list.Items {
		if !other.Done && (it.Suggestion != "" && other.Suggestion == it.Suggestion || strings.EqualFold(other.Text, it.Text)) {
			ch.duplicate = other.ID
			return nil
		}
	}
	if len(ch.list.Items) >= taskMaxItems {
		return taskFail(http.StatusConflict, "the list holds %d tasks, the most it takes", taskMaxItems)
	}
	it.ID = taskNewID(ch.list.Items)
	at := 0
	for i, other := range ch.list.Items {
		if !other.Done {
			at = i + 1
		}
	}
	ch.list.Items = slices.Insert(ch.list.Items, at, it)
	ch.note(taskWithDetails(taskLine(ch.list.Day, it, taskToAdded, ch.now), it))
	return nil
}

// update changes what a request names of a task: its text, done, ref, due date, work and links and
// notes. A field the request leaves out stays as it is; a value equal to the task's changes nothing.
func (ch *taskChange) update(req taskRequest) *taskFailure {
	i, f := ch.find(req.ID)
	if f != nil {
		return f
	}
	it := &ch.list.Items[i]
	day := ch.list.Day
	text, ref := it.Text, it.Ref
	var err error
	if req.Text != nil {
		if text, err = taskCleanText(*req.Text); err != nil {
			return taskFail(http.StatusBadRequest, "%v", err)
		}
	}
	if req.Ref != nil {
		if ref, err = taskCheckRef(*req.Ref); err != nil {
			return taskFail(http.StatusBadRequest, "%v", err)
		}
	}
	due := it.Due
	if req.Due != nil {
		if due, err = taskCheckDue(*req.Due); err != nil {
			return taskFail(http.StatusBadRequest, "%v", err)
		}
	}
	work, setWork, err := taskWorkOf(req.Work, ch.now)
	if err != nil {
		return taskFail(http.StatusBadRequest, "%v", err)
	}
	resources := it.Resources
	if req.Resources != nil {
		var f *taskFailure
		if resources, f = taskReplaceNotes(it.Resources, *req.Resources, ch.now); f != nil {
			return f
		}
	}
	if text != it.Text || ref != it.Ref {
		line := taskLine(day, *it, taskToUpdated, ch.now)
		if text != it.Text {
			line.From, line.Text = journalStr(it.Text), text
		}
		r := ref
		line.Ref = &r
		it.Text, it.Ref = text, ref
		ch.note(line)
	}
	if due != it.Due {
		line := taskLine(day, *it, taskToDue, ch.now)
		line.From, line.Due = journalStr(it.Due), journalStr(due)
		it.Due = due
		ch.note(line)
	}
	if setWork && !taskSameWork(work, it.Work) {
		it.Work = work
		line := taskLine(day, *it, taskToWork, ch.now)
		line.Work = work
		ch.note(line)
	}
	if req.Resources != nil {
		ch.resourceLines(it, it.Resources, resources)
		it.Resources = resources
	}
	if req.Done != nil && *req.Done != it.Done {
		it.Done, it.DoneAt = *req.Done, ""
		to := taskToUndone
		if it.Done {
			it.DoneAt, to = rfc3339(ch.now), taskToDone
		}
		ch.note(taskLine(day, *it, to, ch.now))
	}
	return nil
}

// resourceLines notes the links and notes an update removed from a task and those it added.
func (ch *taskChange) resourceLines(it *taskItem, before, after []taskResource) {
	has := func(list []taskResource, id string) bool {
		return slices.ContainsFunc(list, func(r taskResource) bool { return r.ID == id })
	}
	for _, r := range before {
		if !has(after, r.ID) {
			ch.note(taskResourceLine(ch.list.Day, *it, r, taskToDeleted, ch.now))
		}
	}
	for _, r := range after {
		if !has(before, r.ID) {
			ch.note(taskResourceLine(ch.list.Day, *it, r, taskToAdded, ch.now))
		}
	}
	if !slices.EqualFunc(before, after, func(a, b taskResource) bool { return a.ID == b.ID && a.Title == b.Title }) {
		ch.changed = true
	}
}

// remove deletes a task and answers it, for the page's undo to restore. Its files stay on disk.
func (ch *taskChange) remove(req taskRequest) *taskFailure {
	i, f := ch.find(req.ID)
	if f != nil {
		return f
	}
	it := ch.list.Items[i]
	ch.list.Items = slices.Delete(ch.list.Items, i, i+1)
	ch.deleted = &it
	ch.note(taskWithDetails(taskLine(ch.list.Day, it, taskToDeleted, ch.now), it))
	return nil
}

// move moves a task to index among the tasks, kept within the list.
func (ch *taskChange) move(req taskRequest) *taskFailure {
	i, f := ch.find(req.ID)
	if f != nil {
		return f
	}
	if req.Index == nil {
		return taskFail(http.StatusBadRequest, "move needs an index")
	}
	to := min(max(*req.Index, 0), len(ch.list.Items)-1)
	if to == i {
		return nil
	}
	it := ch.list.Items[i]
	ch.list.Items = slices.Insert(slices.Delete(ch.list.Items, i, i+1), to, it)
	ch.changed = true
	return nil
}

// hide dismisses a suggestion for the day, and unhide brings it back.
func (ch *taskChange) hide(req taskRequest) *taskFailure {
	if !taskSuggestionRe.MatchString(req.Suggestion) {
		return taskFail(http.StatusBadRequest, "bad suggestion id %q", req.Suggestion)
	}
	i := slices.Index(ch.list.Hidden, req.Suggestion)
	switch {
	case req.Op == taskOpHide && i < 0:
		ch.list.Hidden = append(ch.list.Hidden, req.Suggestion)
		if extra := len(ch.list.Hidden) - taskMaxHidden; extra > 0 {
			ch.list.Hidden = slices.Delete(ch.list.Hidden, 0, extra)
		}
		ch.changed = true
	case req.Op == taskOpUnhide && i >= 0:
		ch.list.Hidden = slices.Delete(ch.list.Hidden, i, i+1)
		ch.changed = true
	}
	return nil
}

// due sets a task's due date, a day or a day and a local time; "" clears it.
func (ch *taskChange) due(req taskRequest) *taskFailure {
	if req.Due == nil {
		return taskFail(http.StatusBadRequest, `due needs a due date: "YYYY-MM-DD", "YYYY-MM-DDTHH:MM", or "" to clear it`)
	}
	return ch.update(taskRequest{ID: req.ID, Due: req.Due})
}

// addResource adds a link or a note to a task.
func (ch *taskChange) addResource(req taskRequest) *taskFailure {
	i, f := ch.find(req.ID)
	if f != nil {
		return f
	}
	if req.Resource == nil {
		return taskFail(http.StatusBadRequest, "resource_add needs a resource: {kind, title?, url?, text?}")
	}
	it := &ch.list.Items[i]
	if len(it.Resources) >= taskMaxResources {
		return taskFail(http.StatusConflict, "a task holds at most %d resources", taskMaxResources)
	}
	r, f := taskNewResource(*req.Resource, it.Resources, ch.now)
	if f != nil {
		return f
	}
	it.Resources = append(it.Resources, r)
	ch.note(taskResourceLine(ch.list.Day, *it, r, taskToAdded, ch.now))
	return nil
}

// deleteResource deletes a resource of a task. A file's bytes stay on disk, as older days' lists may
// name it.
func (ch *taskChange) deleteResource(req taskRequest) *taskFailure {
	i, f := ch.find(req.ID)
	if f != nil {
		return f
	}
	it := &ch.list.Items[i]
	j := slices.IndexFunc(it.Resources, func(r taskResource) bool { return r.ID == req.RID })
	if j < 0 {
		return taskFail(http.StatusNotFound, "task %q has no resource %q", req.ID, req.RID)
	}
	r := it.Resources[j]
	it.Resources = slices.Delete(it.Resources, j, j+1)
	ch.note(taskResourceLine(ch.list.Day, *it, r, taskToDeleted, ch.now))
	return nil
}

// restore puts a deleted task back at index (the end without one) with its id, fields and
// resources. A task with its id on the list is the duplicate, and stays as it is.
func (ch *taskChange) restore(req taskRequest) *taskFailure {
	if req.Item == nil {
		return taskFail(http.StatusBadRequest, "restore needs the item a delete answered")
	}
	it, err := taskCheckItem(*req.Item, ch.now)
	if err != nil {
		return taskFail(http.StatusBadRequest, "%v", err)
	}
	if slices.ContainsFunc(ch.list.Items, func(other taskItem) bool { return other.ID == it.ID }) {
		ch.duplicate = it.ID
		return nil
	}
	if len(ch.list.Items) >= taskMaxItems {
		return taskFail(http.StatusConflict, "the list holds %d tasks, the most it takes", taskMaxItems)
	}
	at := len(ch.list.Items)
	if req.Index != nil {
		at = min(max(*req.Index, 0), at)
	}
	ch.list.Items = slices.Insert(ch.list.Items, at, it)
	ch.note(taskWithDetails(taskLine(ch.list.Day, it, taskToRestored, ch.now), it))
	return nil
}

// taskResourceLine is the journal line of a resource added to a task or deleted from it.
func taskResourceLine(day string, it taskItem, r taskResource, op string, now time.Time) journalLine {
	line := taskLine(day, it, taskToResource, now)
	line.Resource = &journalResource{Op: op, ID: r.ID, Kind: r.Kind, Title: r.Title, URL: r.URL, File: r.File}
	return line
}

// taskNewID is an id no task on the list has.
func taskNewID(items []taskItem) string {
	for {
		id := "t" + randomHex(4)
		if !slices.ContainsFunc(items, func(it taskItem) bool { return it.ID == id }) {
			return id
		}
	}
}

// taskNewRID is an id no resource of the task has.
func taskNewRID(resources []taskResource) string {
	for {
		id := "r" + randomHex(4)
		if !slices.ContainsFunc(resources, func(r taskResource) bool { return r.ID == id }) {
			return id
		}
	}
}

// ---- checks

// taskCleanText is a task's text as kept: one line, its line breaks and tabs spaces, other control
// characters dropped, trimmed; an error when that leaves nothing or more than taskMaxText characters.
func taskCleanText(s string) (string, error) {
	s = strings.TrimSpace(taskDropControls(taskTextSpaces.Replace(s)))
	switch n := utf8.RuneCountInString(s); {
	case n == 0:
		return "", errors.New("a task needs a text")
	case n > taskMaxText:
		return "", fmt.Errorf("a task's text holds at most %d characters, not %d", taskMaxText, n)
	}
	return s, nil
}

func taskDropControls(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, s)
}

// taskClip cuts s to n characters, marking the cut.
func taskClip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}

// taskCheckRef checks a ref: a Jira or nt- key, and a pull request's address, each "" for none.
func taskCheckRef(r taskRef) (taskRef, error) {
	r.Ticket, r.PR = strings.TrimSpace(r.Ticket), strings.TrimSpace(r.PR)
	if r.Ticket != "" && !taskKeyRe.MatchString(r.Ticket) && !isNoTicketKey(r.Ticket) {
		return r, fmt.Errorf("bad ticket key %q", r.Ticket)
	}
	if r.PR != "" && !validPRURL(r.PR) {
		return r, fmt.Errorf("not a pull request link: %q", r.PR)
	}
	return r, nil
}

// taskCheckDue checks a due date: a day, YYYY-MM-DD, or a day and a local time, YYYY-MM-DDTHH:MM;
// "" for none.
func taskCheckDue(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", nil
	}
	for _, layout := range []string{time.DateOnly, taskDueTime} {
		if t, err := time.Parse(layout, s); err == nil && t.Format(layout) == s {
			return s, nil
		}
	}
	return "", fmt.Errorf("bad due date %q: YYYY-MM-DD or YYYY-MM-DDTHH:MM", s)
}

// taskWorkOf reads an update's work: set is false when the request leaves it out; null clears it.
func taskWorkOf(raw json.RawMessage, now time.Time) (w *taskWork, set bool, err error) {
	if len(raw) == 0 {
		return nil, false, nil
	}
	if string(raw) == "null" {
		return nil, true, nil
	}
	var in taskWork
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, false, fmt.Errorf("bad work: %v", err)
	}
	w, err = taskCheckWork(in, now)
	return w, true, err
}

// taskCheckWork checks a task's work: its kind, the nt- or Jira key of a code task's item, the
// absolute folder of a task space, and when it started (now when it does not say).
func taskCheckWork(w taskWork, now time.Time) (*taskWork, error) {
	if !slices.Contains([]string{taskWorkCode, taskWorkResearch, taskWorkOther}, w.Kind) {
		return nil, fmt.Errorf("bad work kind %q: code, research or other", w.Kind)
	}
	if w.Key != "" && !taskKeyRe.MatchString(w.Key) && !isNoTicketKey(w.Key) {
		return nil, fmt.Errorf("bad work key %q", w.Key)
	}
	if w.Path != "" && (!filepath.IsAbs(w.Path) || filepath.Clean(w.Path) != w.Path || strings.ContainsRune(w.Path, 0)) {
		return nil, fmt.Errorf("bad work path %q: an absolute, clean path", w.Path)
	}
	started := now
	if w.Started != "" {
		t, err := time.Parse(time.RFC3339, w.Started)
		if err != nil {
			return nil, fmt.Errorf("bad work start %q: RFC 3339", w.Started)
		}
		started = t
	}
	w.Started = rfc3339(started)
	return &w, nil
}

func taskSameWork(a, b *taskWork) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

// taskNewResource is a link or a note to add to a task beside resources, with an id of its own.
func taskNewResource(in taskResourceInput, resources []taskResource, now time.Time) (taskResource, *taskFailure) {
	r := taskResource{ID: taskNewRID(resources), Kind: in.Kind, Added: rfc3339(now)}
	title := strings.TrimSpace(taskDropControls(taskTextSpaces.Replace(in.Title)))
	switch in.Kind {
	case taskLink:
		link, err := taskCheckLink(in.URL)
		if err != nil {
			return r, taskFail(http.StatusBadRequest, "%v", err)
		}
		r.URL = link
		if title == "" {
			title = taskLinkTitle(link)
		}
	case taskNote:
		text, err := taskCheckNote(in.Text)
		if err != nil {
			return r, taskFail(http.StatusBadRequest, "%v", err)
		}
		r.Text = text
		if title == "" {
			title = taskNoteTitle(text)
		}
	case taskFile:
		return r, taskFail(http.StatusBadRequest, "a file is uploaded to /api/today/tasks/files")
	default:
		return r, taskFail(http.StatusBadRequest, "bad resource kind %q: link or note", in.Kind)
	}
	r.Title = taskClip(title, taskMaxTitle)
	return r, nil
}

// taskNoteTitle is the title a note takes from its text: its first line with text once its Markdown
// images are taken out, so a note that begins with a pasted image is named by the words after it;
// a note of images alone is named by how many it holds, "1 image".
func taskNoteTitle(text string) string {
	images := 0
	for line := range strings.Lines(text) {
		images += len(taskImageRe.FindAllStringIndex(line, -1))
		if words := strings.TrimSpace(taskImageRe.ReplaceAllString(line, "")); words != "" {
			return words
		}
	}
	if images == 0 {
		return ""
	}
	return countNoun(images, "image")
}

// taskReplaceNotes is a task's resources with its links and notes replaced by those given, its files
// after them as they were: a given one equal to one the task has (the same link, or the same note)
// keeps that one's id and time, and its title unless it brings one.
func taskReplaceNotes(old []taskResource, given []taskResourceInput, now time.Time) ([]taskResource, *taskFailure) {
	var out []taskResource
	taken := func(id string) bool { return slices.ContainsFunc(out, func(x taskResource) bool { return x.ID == id }) }
	for _, in := range given {
		r, f := taskNewResource(in, append(slices.Clone(old), out...), now)
		if f != nil {
			return nil, f
		}
		if i := slices.IndexFunc(old, func(o taskResource) bool {
			return o.Kind == r.Kind && o.URL == r.URL && o.Text == r.Text && !taken(o.ID)
		}); i >= 0 {
			r.ID, r.Added = old[i].ID, old[i].Added
			if strings.TrimSpace(in.Title) == "" {
				r.Title = old[i].Title
			}
		}
		out = append(out, r)
	}
	for _, r := range old {
		if r.Kind == taskFile {
			out = append(out, r)
		}
	}
	if out == nil {
		out = []taskResource{}
	}
	if len(out) > taskMaxResources {
		return nil, taskFail(http.StatusConflict, "a task holds at most %d resources", taskMaxResources)
	}
	return out, nil
}

// taskCheckLink checks a link: an http or https address with a host and no credentials.
func taskCheckLink(s string) (string, error) {
	s = strings.TrimSpace(s)
	u, err := url.Parse(s)
	switch {
	case s == "" || err != nil:
		return "", fmt.Errorf("bad link %q", s)
	case len(s) > taskMaxURL:
		return "", fmt.Errorf("a link holds at most %d bytes", taskMaxURL)
	case u.Scheme != "http" && u.Scheme != "https" || u.Host == "":
		return "", fmt.Errorf("not an http or https link: %q", s)
	case u.User != nil:
		return "", errors.New("a link may not hold credentials")
	case strings.IndexFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0:
		return "", fmt.Errorf("bad link %q", s)
	}
	return s, nil
}

// taskLinkTitle is a link's default title: its host and path.
func taskLinkTitle(link string) string {
	u, _ := url.Parse(link)
	return strings.TrimSuffix(u.Host+u.EscapedPath(), "/")
}

// taskCheckNote checks a note: text of up to taskMaxNote characters, its lines kept.
func taskCheckNote(s string) (string, error) {
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	s = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, s))
	switch n := utf8.RuneCountInString(s); {
	case n == 0:
		return "", errors.New("a note needs a text")
	case n > taskMaxNote:
		return "", fmt.Errorf("a note holds at most %d characters, not %d", taskMaxNote, n)
	}
	return s, nil
}

// taskCheckItem checks a task a restore puts back, as a delete answered it.
func taskCheckItem(it taskItem, now time.Time) (taskItem, error) {
	var err error
	if !taskIDRe.MatchString(it.ID) {
		return it, fmt.Errorf("bad task id %q", it.ID)
	}
	if it.Text, err = taskCleanText(it.Text); err != nil {
		return it, err
	}
	if it.Ref, err = taskCheckRef(it.Ref); err != nil {
		return it, err
	}
	it.Source = cmp.Or(it.Source, taskTyped)
	if !slices.Contains([]string{taskTyped, taskSuggested, taskAgent}, it.Source) {
		return it, fmt.Errorf("bad source %q", it.Source)
	}
	if it.Suggestion != "" && !taskSuggestionRe.MatchString(it.Suggestion) {
		return it, fmt.Errorf("bad suggestion id %q", it.Suggestion)
	}
	if it.Due, err = taskCheckDue(it.Due); err != nil {
		return it, err
	}
	if it.CarriedFrom != "" {
		if _, ok := taskDate(it.CarriedFrom); !ok {
			return it, fmt.Errorf("bad carriedFrom %q", it.CarriedFrom)
		}
	}
	it.Carried = max(it.Carried, 0)
	it.Created = taskStampOr(it.Created, now)
	if it.Done {
		it.DoneAt = taskStampOr(it.DoneAt, now)
	} else {
		it.DoneAt = ""
	}
	if it.Work != nil {
		if it.Work, err = taskCheckWork(*it.Work, now); err != nil {
			return it, err
		}
	}
	if len(it.Resources) > taskMaxResources {
		return it, fmt.Errorf("a task holds at most %d resources", taskMaxResources)
	}
	resources := make([]taskResource, 0, len(it.Resources))
	for _, r := range it.Resources {
		if r, err = taskCheckResource(r, resources, now); err != nil {
			return it, err
		}
		resources = append(resources, r)
	}
	it.Resources = resources
	return it, nil
}

// taskStampOr is an RFC 3339 time as the lists keep it, now when it is none.
func taskStampOr(s string, now time.Time) string {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return rfc3339(t)
	}
	return rfc3339(now)
}

// taskCheckResource checks a resource of a task being restored, beside the ones checked before it.
func taskCheckResource(r taskResource, before []taskResource, now time.Time) (taskResource, error) {
	if !taskRIDRe.MatchString(r.ID) || slices.ContainsFunc(before, func(b taskResource) bool { return b.ID == r.ID }) {
		return r, fmt.Errorf("bad resource id %q", r.ID)
	}
	var err error
	r.Title = taskClip(strings.TrimSpace(taskDropControls(taskTextSpaces.Replace(r.Title))), taskMaxTitle)
	r.Added = taskStampOr(r.Added, now)
	switch r.Kind {
	case taskLink:
		r.Text, r.File = "", nil
		r.URL, err = taskCheckLink(r.URL)
	case taskNote:
		r.URL, r.File = "", nil
		r.Text, err = taskCheckNote(r.Text)
	case taskFile:
		r.URL, r.Text = "", ""
		if r.File == nil || taskDiskName(r.File.Name) == "" || r.File.Size < 0 || len(r.File.Type) > taskMaxType {
			return r, fmt.Errorf("bad file resource %q", r.ID)
		}
		f := taskFileInfo{Name: taskClip(taskDropControls(r.File.Name), taskMaxFileName), Size: r.File.Size, Type: taskDropControls(r.File.Type)}
		r.File = &f
	default:
		err = fmt.Errorf("bad resource kind %q", r.Kind)
	}
	return r, err
}

// ---- files

// handleUpload is POST /api/today/tasks/files?day=&id=: one file, sent as multipart/form-data, for
// the task id on day's list. The file is written beside the task's others before the list takes it;
// the list answers.
func (ts *taskStore) handleUpload(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	day, id := q.Get("day"), q.Get("id")
	if _, ok := taskDate(day); !ok || !taskIDRe.MatchString(id) {
		taskFail(http.StatusBadRequest, "name the task: day=YYYY-MM-DD&id=t…").write(w)
		return
	}
	if ts.dir == "" {
		taskFail(http.StatusBadRequest, "files are kept beside the config file, and Workbench runs without one").write(w)
		return
	}
	if _, f := ts.fileRoom(day, id, 0); f != nil {
		f.write(w)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, taskMaxFile+taskUploadSlack)
	mr, err := r.MultipartReader()
	if err != nil {
		taskFail(http.StatusBadRequest, "send the file as multipart/form-data: %v", err).write(w)
		return
	}
	up, f := ts.receive(mr, id)
	if f != nil {
		f.write(w)
		return
	}
	ans, f := ts.attach(day, id, up)
	if f != nil {
		_ = os.Remove(up.tmp)
		f.write(w)
		return
	}
	writeJSON(w, ans)
}

// taskUpload is a file received, written to a temporary file in its task's directory.
type taskUpload struct {
	tmp  string
	info taskFileInfo
}

// receive writes the request's one file to a temporary file beside the task's others, sniffing its
// type from its first bytes.
func (ts *taskStore) receive(mr *multipart.Reader, id string) (taskUpload, *taskFailure) {
	var up taskUpload
	part, f := taskNextFile(mr)
	if f != nil {
		return up, f
	}
	if part == nil {
		return up, taskFail(http.StatusBadRequest, "the request holds no file")
	}
	name := strings.TrimSpace(taskDropControls(part.FileName()))
	if taskDiskName(name) == "" {
		return up, taskFail(http.StatusBadRequest, "bad file name %q", part.FileName())
	}
	dir := filepath.Join(ts.dir, taskFilesDir, id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return up, taskFail(http.StatusInternalServerError, "cannot store the file: %v", err)
	}
	tmp, err := os.CreateTemp(dir, ".upload-*")
	if err != nil {
		return up, taskFail(http.StatusInternalServerError, "cannot store the file: %v", err)
	}
	up.tmp = tmp.Name()
	head := make([]byte, taskSniffLen)
	n, err := io.ReadFull(part, head)
	if err == io.EOF || err == io.ErrUnexpectedEOF {
		err = nil
	}
	var size int64
	if err == nil {
		_, err = tmp.Write(head[:n])
		var rest int64
		if err == nil {
			rest, err = io.Copy(tmp, io.LimitReader(part, taskMaxFile+1-int64(n)))
		}
		size = int64(n) + rest
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil && size > taskMaxFile {
		err = &http.MaxBytesError{Limit: taskMaxFile}
	}
	if err == nil {
		var next *multipart.Part
		if next, f = taskNextFile(mr); f == nil && next != nil {
			f = taskFail(http.StatusBadRequest, "send one file per request")
		}
	}
	if err != nil || f != nil {
		_ = os.Remove(up.tmp)
		if f != nil {
			return up, f
		}
		if errors.As(err, new(*http.MaxBytesError)) {
			return up, taskFail(http.StatusRequestEntityTooLarge, "a file holds at most %d MB", taskMaxFile>>20)
		}
		return up, taskFail(http.StatusBadRequest, "cannot read the file: %v", err)
	}
	up.info = taskFileInfo{Name: taskClip(name, taskMaxFileName), Size: size, Type: http.DetectContentType(head[:n])}
	return up, nil
}

// taskNextFile is the next part of a multipart request that holds a file; nil when none is left.
func taskNextFile(mr *multipart.Reader) (*multipart.Part, *taskFailure) {
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			return nil, nil
		}
		if err != nil {
			if errors.As(err, new(*http.MaxBytesError)) {
				return nil, taskFail(http.StatusRequestEntityTooLarge, "a file holds at most %d MB", taskMaxFile>>20)
			}
			return nil, taskFail(http.StatusBadRequest, "bad multipart request: %v", err)
		}
		if part.FileName() != "" {
			return part, nil
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(part, taskUploadSlack))
	}
}

// fileRoom says why a task cannot take a file of size more, nil when it can, and the task's index.
func (ts *taskStore) fileRoom(day, id string, size int64) (int, *taskFailure) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	return ts.roomLocked(day, id, size)
}

// roomLocked is fileRoom for a caller holding ts.mu.
func (ts *taskStore) roomLocked(day, id string, size int64) (int, *taskFailure) {
	now := ts.now()
	if f := ts.creatable(day, now); f != nil {
		return -1, f
	}
	l, err := ts.open(day, now)
	if err != nil {
		return -1, taskFail(http.StatusInternalServerError, "cannot read the list: %v", err)
	}
	ch := &taskChange{list: &l, now: now}
	i, f := ch.find(id)
	if f != nil {
		return -1, f
	}
	total := size
	for _, r := range l.Items[i].Resources {
		if r.File != nil {
			total += r.File.Size
		}
	}
	switch {
	case len(l.Items[i].Resources) >= taskMaxResources:
		return -1, taskFail(http.StatusConflict, "a task holds at most %d resources", taskMaxResources)
	case total > taskMaxFiles:
		return -1, taskFail(http.StatusRequestEntityTooLarge, "a task's files hold at most %d MB together", taskMaxFiles>>20)
	}
	return i, nil
}

// attach gives a received file its name, <resource id>-<sanitized name>, and adds it to the task as
// a file resource, once the task is still there with room for it.
func (ts *taskStore) attach(day, id string, up taskUpload) (taskAnswer, *taskFailure) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	if _, f := ts.roomLocked(day, id, up.info.Size); f != nil {
		return taskAnswer{}, f
	}
	now := ts.now()
	l, err := ts.open(day, now)
	if err != nil {
		return taskAnswer{}, taskFail(http.StatusInternalServerError, "cannot read the list: %v", err)
	}
	ch := &taskChange{list: &l, now: now}
	i, f := ch.find(id)
	if f != nil {
		return taskAnswer{}, f
	}
	it := &l.Items[i]
	info := up.info
	res := taskResource{ID: taskNewRID(it.Resources), Kind: taskFile, Title: taskClip(info.Name, taskMaxTitle), File: &info, Added: rfc3339(now)}
	final := filepath.Join(filepath.Dir(up.tmp), res.ID+"-"+taskDiskName(info.Name))
	if err := os.Rename(up.tmp, final); err != nil {
		return taskAnswer{}, taskFail(http.StatusInternalServerError, "cannot store the file: %v", err)
	}
	it.Resources = append(it.Resources, res)
	l.Updated = rfc3339(now)
	if err := ts.save(l); err != nil {
		_ = os.Remove(final)
		return taskAnswer{}, taskFail(http.StatusInternalServerError, "cannot save the list: %v", err)
	}
	ts.record(taskResourceLine(day, *it, res, taskToAdded, now))
	return taskAnswer{taskList: l}, nil
}

// taskDiskName is a file name made safe to store: letters, digits, marks, spaces and . _ - kept,
// anything else an underscore, no leading dots, at most taskMaxDiskName bytes with its extension
// kept; "" when nothing is left.
func taskDiskName(name string) string {
	safe := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) || strings.ContainsRune(" ._-", r) {
			return r
		}
		return '_'
	}, name)
	safe = strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(safe), "."))
	if len(safe) <= taskMaxDiskName {
		return safe
	}
	ext := filepath.Ext(safe)
	if len(ext) > taskMaxDiskName/4 {
		ext = ""
	}
	stem := safe[:taskMaxDiskName-len(ext)]
	for !utf8.ValidString(stem) {
		stem = stem[:len(stem)-1]
	}
	return stem + ext
}

// handleFile is GET /api/today/tasks/files/<task id>/<resource id>: a task's file, as a download,
// but for the images and PDFs a browser shows, which open in it. Nothing is ever served as HTML,
// SVG or anything else a browser would run.
func (ts *taskStore) handleFile(w http.ResponseWriter, r *http.Request) {
	task, rid := r.PathValue("task"), r.PathValue("rid")
	if ts.dir == "" || !taskIDRe.MatchString(task) || !taskRIDRe.MatchString(rid) {
		http.NotFound(w, r)
		return
	}
	dir := filepath.Join(ts.dir, taskFilesDir, task)
	var name string
	for _, n := range dirNames(dir) {
		if strings.HasPrefix(n, rid+"-") {
			name = n
			break
		}
	}
	if name == "" {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(filepath.Join(dir, name))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	head := make([]byte, taskSniffLen)
	n, _ := io.ReadFull(f, head)
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	shown := strings.TrimPrefix(name, rid+"-")
	ctype, disposition := "application/octet-stream", "attachment"
	if sniffed := http.DetectContentType(head[:n]); taskInline[sniffed] {
		ctype, disposition = sniffed, "inline"
	}
	if cd := mime.FormatMediaType(disposition, map[string]string{"filename": shown}); cd != "" {
		disposition = cd
	}
	h := w.Header()
	h.Set("Content-Type", ctype)
	h.Set("Content-Disposition", disposition)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, no-store")
	if ctype != "application/pdf" {
		h.Add("Content-Security-Policy", "sandbox") // beside the server's own policy; a PDF viewer cannot run sandboxed
	}
	http.ServeContent(w, r, shown, fi.ModTime(), f)
}
