//go:build darwin || linux

package today

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/askspace"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickets"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

// POST /api/taskspaces starts the work on a task of today's list, as the Work on Task dialog
// (web/taskwork.js) asks for it. A Code task becomes a no-ticket item, made and started by POST
// /api/sessions/local's own handler: the dialog's title, the instructions as its guidance with the
// repos to work in and where the task's files are, and the instructions' bullet lines as its
// acceptance criteria. A Research or Other task becomes a task space, <spaces_dir>/task-<slug>/,
// which discovery makes a workspace like the ticket spaces beside it: TASK.md, the task as its agent
// reads it; resources/, the task's files; and notes/, where the agent puts what it finds. Either way
// the task's work then names what was made (POST /api/today/tasks, op update), and the journal
// records it.
//
// The task list's routes (tasks.go) and the no-ticket item's are reached through the server's own
// routes, as a page reaches them, so this file builds without tasks.go and leaves both as they are.
// Nothing outside the new folder is written but through those routes and the journal's line.

const (
	taskspacePrefix          = "task-"     // a task space's folder name, task-<slug>
	taskspaceFile            = "TASK.md"   // the task at a task space's root, which makes a workspace a task space
	taskspaceResources       = "resources" // the task's files, copied
	taskspaceNotes           = "notes"     // what the agent finds and makes
	maxTaskspaceName         = 48          // characters of a task space's folder name, its -N included
	maxTaskspaceInstructions = 8 << 10     // bytes: the Agent tab's question, which a task space's first is
	maxTaskspaceBody         = 64 << 10    // bytes of the request body read
	maxTaskspaceRepos        = 20
	maxTaskspaceFileName     = 100       // bytes of a copied file's name
	maxTaskspaceCopied       = 100 << 20 // bytes of files copied into one task space: what today's list keeps of a task
	maxTaskspaceTitle        = 200       // characters of a title GET /api/taskspaces reads from TASK.md
	taskspaceTitleRead       = 4 << 10   // bytes of TASK.md read for its title
	// taskspaceSuffixRoom is what a folder name keeps free for the -N that makes it unique.
	taskspaceSuffixRoom = len("-999")
)

// The kinds of work a task gets, as the dialog offers them.
const (
	taskspaceCode     = "code"
	taskspaceResearch = "research"
	taskspaceOther    = "other"
)

// taskspaceKinds names each kind of work as TASK.md says it.
var taskspaceKinds = map[string]string{taskspaceCode: "Code", taskspaceResearch: "Research", taskspaceOther: "Other"}

// The kinds of a task's resources, as today's list keeps them.
const (
	taskspaceLink       = "link"
	taskspaceNote       = "note"
	taskspaceAttachment = "file"
)

// The journal's line for work begun on a task (journal.go's format).
const (
	taskspaceJournalKind = "taskspace"
	taskspaceCreated     = "created"
)

var (
	// taskspaceDayRe is a day of today's list.
	taskspaceDayRe = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
	// taskspaceIDRe is a task's or a resource's id as today's list makes them (t3f9a01c, r1a2b3c4):
	// one name in a directory, never a path.
	taskspaceIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	// taskspaceBullet is a list item of the instructions, an acceptance criterion of a Code task's
	// item; web/taskworkutil.js counts them alike.
	taskspaceBullet = regexp.MustCompile(`^ {0,3}(?:[-*+•]|[0-9]{1,3}[.)])[ \t]+([^ \t].*)$`)
	// taskspaceUnsafe is what a copied file's name loses: anything but letters, digits, dots, dashes,
	// underscores and spaces.
	taskspaceUnsafe = regexp.MustCompile(`[^A-Za-z0-9._ -]+`)
	// errTaskspaceTooBig is a copy that would take a task space over maxTaskspaceCopied.
	errTaskspaceTooBig = errors.New("too big")
)

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerTaskspaces) }

// registerTaskspaces adds the task space routes where terminals are allowed: the work on a task
// starts a session or gets an agent, as a ticket does.
func registerTaskspaces(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	ts := newTaskspaces(s, mux)
	ts.jobs = activity.JobsOf(s)
	ts.jobs.Kind(taskJobName, ts.taskKind())
	mux.HandleFunc("POST /api/taskspaces", ts.handle(ts.handleStart))
	mux.HandleFunc("GET /api/taskspaces", ts.handle(ts.handleList))
	mux.HandleFunc("GET /api/taskspaces/repos", ts.handle(ts.handleRepos))
}

// taskspaces starts the work on the tasks of a server's lists.
type taskspaces struct {
	s      *serverpkg.Server
	routes http.Handler     // the server's routes, through which the task list and the no-ticket item are reached
	clones func() []string  // the main clones a Code task may name; nil when unknown
	now    func() time.Time // the time a task's work starts

	jobs *activity.Jobs // the server's job runner: the dialog's start runs on it (taskjob.go)

	mu   sync.Mutex
	busy map[string]bool // "<day> <task id>": the tasks whose work is being started
}

func newTaskspaces(s *serverpkg.Server, routes http.Handler) *taskspaces {
	return &taskspaces{s: s, routes: routes, now: time.Now, busy: map[string]bool{}, clones: func() []string {
		if o, ok := tickettool.TicketsBySrv.Load(s); ok {
			return o.(*tickets.TicketOps).MainClones()
		}
		return nil
	}}
}

// handle refuses cross-origin requests itself too, as the ticket routes do: a start writes a folder
// or starts a session.
func (ts *taskspaces) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			taskspaceFail(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// taskspaceRequest is what POST /api/taskspaces takes.
type taskspaceRequest struct {
	Day          string   `json:"day"`
	ID           string   `json:"id"`
	Title        string   `json:"title"`
	Kind         string   `json:"kind"`
	Instructions string   `json:"instructions"`
	Agent        string   `json:"agent"`
	Model        string   `json:"model"`
	Effort       string   `json:"effort"`
	Repos        []string `json:"repos"`
	Cols         int      `json:"cols"` // the size a Code task's session starts with, as POST /api/sessions/local takes it
	Rows         int      `json:"rows"`
	Job          bool     `json:"job,omitempty"` // start it as a job, answered 202 {job} once the task is checked (taskjob.go)
}

// taskspaceAnswer is what POST /api/taskspaces answers.
type taskspaceAnswer struct {
	Kind      string `json:"kind"`
	Key       string `json:"key,omitempty"`       // a Code task's no-ticket item
	Path      string `json:"path,omitempty"`      // a task space's folder
	Workspace string `json:"workspace,omitempty"` // where the work shows: the item's space, which its session creates, or the task space
	Project   string `json:"project,omitempty"`   // the task space's project, once discovery found it
	Name      string `json:"name,omitempty"`      // the item's session, <key>-<n>
	Error     string `json:"error,omitempty"`     // what failed once the work existed
}

// taskspaceWork is a task's work, as today's list keeps it.
type taskspaceWork struct {
	Kind    string `json:"kind"`
	Key     string `json:"key,omitempty"`
	Path    string `json:"path,omitempty"`
	Started string `json:"started"`
}

// taskspaceList is what a task space reads of a day's list (tasks.go's), with structs of its own as
// the codebase reads the other stores.
type taskspaceList struct {
	Day      string          `json:"day"`
	Items    []taskspaceTask `json:"items"`
	ReadOnly bool            `json:"readOnly"`
}

// taskspaceTask is a task of the list.
type taskspaceTask struct {
	ID  string `json:"id"`
	Due string `json:"due"`
	Ref struct {
		Ticket string `json:"ticket"`
		PR     string `json:"pr"`
	} `json:"ref"`
	Resources []taskspaceResource `json:"resources"`
	Work      json.RawMessage     `json:"work"`
}

// taskspaceResource is a link, a note or a file of a task.
type taskspaceResource struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Title string `json:"title"`
	URL   string `json:"url"`
	Text  string `json:"text"`
	File  *struct {
		Name string `json:"name"`
		Size int64  `json:"size"`
		Type string `json:"type"`
	} `json:"file"`
}

// work is the task's work, its kind "" for a task nobody works on yet.
func (t taskspaceTask) work() taskspaceWork {
	var w taskspaceWork
	_ = json.Unmarshal(t.Work, &w)
	return w
}

// handleStart is POST /api/taskspaces {day, id, title, kind, instructions, agent?, model?, effort?,
// repos?, cols?, rows?}: the work on the task id of day's list, which must have none yet. It answers
// {kind, key?, path?, workspace?, project?, name?}: a Code task's no-ticket item, its space and its
// session, or a task space's folder and project. 400 for bad input or a day that cannot change, 404
// for a task the list lacks, 409 for a task with work already (its work in the answer) or whose
// work is being started, 502 when the item or the folder could not be made or the task could not
// take its work, on its day's list or on the newer day's that replaced it meanwhile (setWork). A
// folder that fails is removed again. An item made whose session failed waits in the to-do lane, the
// task taking it; one the task could not take (the task deleted meanwhile) stays; the 502 names
// either ({error, key, workspace}).
func (ts *taskspaces) handleStart(w http.ResponseWriter, r *http.Request) {
	in, err := ts.readRequest(r)
	if err != nil {
		taskspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if in.Job && ts.jobs != nil {
		ts.startJob(w, r, in)
		return
	}
	claim := taskClaim(in)
	if !ts.claim(claim) {
		taskspaceFail(w, http.StatusConflict, errBeingStarted)
		return
	}
	defer ts.release(claim)
	task, ok := ts.taskOf(r.Context(), w, in)
	if !ok {
		return
	}
	ts.begin(r.Context(), w, in, task)
}

var errBeingStarted = errors.New("the work on this task is being started")

func taskClaim(in taskspaceRequest) string { return in.Day + " " + in.ID }

// taskOf is the task a start is for, once it can start: else false, once w says why not.
func (ts *taskspaces) taskOf(ctx context.Context, w http.ResponseWriter, in taskspaceRequest) (taskspaceTask, bool) {
	list, code, err := ts.taskList(ctx, in.Day)
	if err != nil {
		taskspaceFail(w, code, err)
		return taskspaceTask{}, false
	}
	if list.ReadOnly {
		taskspaceFail(w, http.StatusBadRequest, fmt.Errorf("only today's list can change, not that of %s", in.Day))
		return taskspaceTask{}, false
	}
	i := slices.IndexFunc(list.Items, func(t taskspaceTask) bool { return t.ID == in.ID })
	if i < 0 {
		taskspaceFail(w, http.StatusNotFound, fmt.Errorf("the list of %s has no task %s", in.Day, in.ID))
		return taskspaceTask{}, false
	}
	task := list.Items[i]
	if task.work().Kind != "" {
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]any{"error": "the task has work already", "work": task.Work})
		return taskspaceTask{}, false
	}
	return task, true
}

// begin starts a checked task's work: a Code task's item, else its task space.
func (ts *taskspaces) begin(ctx context.Context, w http.ResponseWriter, in taskspaceRequest, task taskspaceTask) {
	if in.Kind == taskspaceCode {
		ts.startItem(ctx, w, in, task)
		return
	}
	ts.startSpace(ctx, w, in, task)
}

// startItem makes a Code task's no-ticket item through POST /api/sessions/local's handler, which
// also starts its session, and gives the task its work.
func (ts *taskspaces) startItem(ctx context.Context, w http.ResponseWriter, in taskspaceRequest, task taskspaceTask) {
	started := ts.now()
	body := map[string]any{"title": in.Title, "acs": taskspaceCriteria(in.Instructions), "guidance": taskspaceGuidance(in, ts.storedFiles(task)),
		"model": in.Model, "effort": in.Effort, "start": true}
	if in.Cols > 0 && in.Rows > 0 {
		body["cols"], body["rows"] = in.Cols, in.Rows
	}
	rep := ts.call(ctx, http.MethodPost, "/api/sessions/local", body)
	switch {
	case rep.code == http.StatusBadRequest:
		taskspaceFail(w, http.StatusBadRequest, errors.New(rep.problem()))
		return
	case rep.code != http.StatusOK:
		taskspaceFail(w, http.StatusBadGateway, fmt.Errorf("the no-ticket item was not made: %s", rep.problem()))
		return
	}
	var item tickets.LocalItem
	if err := json.Unmarshal(rep.body.Bytes(), &item); err != nil || !keys.IsNoTicketKey(item.Key) {
		taskspaceFail(w, http.StatusBadGateway, fmt.Errorf("the no-ticket item's answer names no item: %s", rep.problem()))
		return
	}
	answer := taskspaceAnswer{Kind: taskspaceCode, Key: item.Key, Workspace: item.Workspace, Name: item.Name}
	work := taskspaceWork{Kind: taskspaceCode, Key: item.Key, Started: timex.RFC3339(started)}
	day, err := ts.setWork(context.WithoutCancel(ctx), in.Day, in.ID, work)
	if err != nil {
		answer.Error = "the task could not take it: " + err.Error()
		httpx.WriteJSONCode(w, http.StatusBadGateway, answer)
		return
	}
	ts.record(day, in.ID, work, started)
	if !item.Started {
		answer.Error = cmp.Or(item.Error, "its session did not start") + "; it waits in " + ts.s.Cfg.EffectiveJiraWorkflow().LaneName(keys.StatusTodo)
		httpx.WriteJSONCode(w, http.StatusBadGateway, answer)
		return
	}
	httpx.WriteJSON(w, answer)
}

// startSpace makes a Research or Other task's task space, gives the task its work and has discovery
// make the folder a project at once, for the page to open.
func (ts *taskspaces) startSpace(ctx context.Context, w http.ResponseWriter, in taskspaceRequest, task taskspaceTask) {
	started := ts.now()
	spaces := ts.s.Cfg.EffectiveSpacesDir()
	if !filepath.IsAbs(spaces) || !fsx.IsDir(spaces) {
		taskspaceFail(w, http.StatusBadGateway, fmt.Errorf("spaces_dir %s is not a directory", spaces))
		return
	}
	path, err := taskspaceMkdir(spaces, taskspaceSlug(in.Title, task.ID))
	if err != nil {
		taskspaceFail(w, http.StatusBadGateway, fmt.Errorf("the task space was not made: %w", err))
		return
	}
	if err := ts.fill(path, in, task); err != nil {
		taskspaceRemove(path)
		taskspaceFail(w, http.StatusBadGateway, fmt.Errorf("the task space was not made: %w", err))
		return
	}
	work := taskspaceWork{Kind: in.Kind, Path: path, Started: timex.RFC3339(started)}
	day, err := ts.setWork(context.WithoutCancel(ctx), in.Day, in.ID, work)
	if err != nil {
		taskspaceRemove(path)
		taskspaceFail(w, http.StatusBadGateway, fmt.Errorf("the task could not take its task space, which is gone again: %w", err))
		return
	}
	ts.record(day, in.ID, work, started)
	ts.s.Discover()
	httpx.WriteJSON(w, taskspaceAnswer{Kind: in.Kind, Path: path, Workspace: path, Project: ts.projectOf(path)})
}

func (ts *taskspaces) claim(key string) bool {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	if ts.busy[key] {
		return false
	}
	ts.busy[key] = true
	return true
}

func (ts *taskspaces) release(key string) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	delete(ts.busy, key)
}

// projectOf is the id of the project at path, "" for none.
func (ts *taskspaces) projectOf(path string) string {
	ts.s.Mu.Lock()
	defer ts.s.Mu.Unlock()
	for id, p := range ts.s.Projects {
		if p.Cfg.Path == path {
			return id
		}
	}
	return ""
}

// ---- input ----

// readRequest reads and checks a start's request.
func (ts *taskspaces) readRequest(r *http.Request) (taskspaceRequest, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return taskspaceRequest{}, errors.New("send the request as JSON")
	}
	var in taskspaceRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, maxTaskspaceBody)).Decode(&in); err != nil {
		return taskspaceRequest{}, fmt.Errorf("bad JSON body: %w", err)
	}
	if _, err := time.Parse(time.DateOnly, in.Day); err != nil || !taskspaceDayRe.MatchString(in.Day) {
		return taskspaceRequest{}, fmt.Errorf("bad day %q, want YYYY-MM-DD", in.Day)
	}
	if !taskspaceIDRe.MatchString(in.ID) {
		return taskspaceRequest{}, fmt.Errorf("bad task id %q", in.ID)
	}
	if _, ok := taskspaceKinds[in.Kind]; !ok {
		return taskspaceRequest{}, fmt.Errorf("bad kind %q: code, research or other", in.Kind)
	}
	var err error
	if in.Title, err = tickets.LocalTitle(in.Title); err != nil {
		return taskspaceRequest{}, err
	}
	if in.Instructions, err = taskspaceInstructions(in.Instructions); err != nil {
		return taskspaceRequest{}, err
	}
	if in.Agent, in.Model, in.Effort, err = taskspaceAgent(in.Kind, in.Agent, in.Model, in.Effort); err != nil {
		return taskspaceRequest{}, err
	}
	if in.Kind != taskspaceCode {
		in.Repos = nil
		return in, nil
	}
	in.Repos, err = taskspaceRepos(in.Repos, ts.clones(), tickettool.ClonesFolder(ts.s))
	return in, err
}

// taskspaceInstructions checks the instructions: text of 1 to maxTaskspaceInstructions bytes, its
// line ends made \n and the white space around it dropped.
func taskspaceInstructions(s string) (string, error) {
	s = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n"))
	switch {
	case s == "":
		return "", errors.New("instructions are required: the work starts from them")
	case len(s) > maxTaskspaceInstructions:
		return "", fmt.Errorf("the instructions are %d bytes, at most %d", len(s), maxTaskspaceInstructions)
	case !utf8.ValidString(s) || strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return "", errors.New("the instructions must be text")
	}
	return s, nil
}

// taskspaceAgent checks the agent, model and effort the work takes: claude (the default) or codex,
// whose efforts differ, a model id that never reads as an option, and claude for a Code task, whose
// ticket session runs it.
func taskspaceAgent(kind, agent, model, effort string) (string, string, string, error) {
	agent = cmp.Or(strings.ToLower(strings.TrimSpace(agent)), keys.SessionClaude)
	efforts := terminal.EffortLevels
	switch {
	case agent == keys.SessionCodex && kind == taskspaceCode:
		return "", "", "", errors.New("a Code task starts a ticket session, which runs Claude")
	case agent == keys.SessionCodex:
		efforts = agentrun.CodexEfforts
	case agent != keys.SessionClaude:
		return "", "", "", fmt.Errorf("unknown agent %q: claude or codex", agent)
	}
	model, effort = strings.TrimSpace(model), strings.ToLower(strings.TrimSpace(effort))
	if model != "" && (!terminal.ModelRe.MatchString(model) || strings.HasPrefix(model, "-")) {
		return "", "", "", fmt.Errorf("invalid model %q", model)
	}
	if effort != "" && !slices.Contains(efforts, effort) {
		return "", "", "", fmt.Errorf("invalid effort %q for %s, want one of %s", effort, agent, strings.Join(efforts, ", "))
	}
	return agent, model, effort, nil
}

// taskspaceRepos checks the repos a Code task's item is noted to work in: at most
// maxTaskspaceRepos names of clones, each once, and of the main clones in src when clones knows them.
func taskspaceRepos(repos, clones []string, src string) ([]string, error) {
	out := []string{}
	for _, repo := range repos {
		switch repo = strings.TrimSpace(repo); {
		case repo == "" || slices.Contains(out, repo):
		case !keys.GHName(repo) || strings.HasPrefix(repo, ".") || strings.HasPrefix(repo, "-"):
			return nil, fmt.Errorf("bad repo %q", repo)
		case clones != nil && !slices.Contains(clones, repo):
			return nil, askspace.NoClone(repo, src)
		default:
			out = append(out, repo)
		}
	}
	if len(out) > maxTaskspaceRepos {
		return nil, fmt.Errorf("%d repos, at most %d", len(out), maxTaskspaceRepos)
	}
	return out, nil
}

// ---- a Code task's item ----

// taskspaceCriteria are the bullet lines of the instructions outside code fences, a Code task's
// item's acceptance criteria: at most MaxLocalCriteria of at most MaxLocalCriterion characters,
// their white space made single spaces.
func taskspaceCriteria(instructions string) []string {
	out := []string{}
	fence := ""
	for line := range strings.SplitSeq(instructions, "\n") {
		if m := textx.FenceLine.FindStringSubmatch(line); m != nil {
			switch {
			case fence == "":
				fence = m[1]
			case m[1][0] == fence[0] && len(m[1]) >= len(fence) && strings.TrimSpace(line[len(m[0]):]) == "":
				fence = ""
			}
			continue
		}
		m := taskspaceBullet.FindStringSubmatch(line)
		if fence != "" || m == nil || len(out) == tickets.MaxLocalCriteria {
			continue
		}
		c := []rune(strings.Join(strings.Fields(m[1]), " "))
		out = append(out, string(c[:min(len(c), tickets.MaxLocalCriterion)]))
	}
	return out
}

// taskspaceGuidance is a Code task's item's guidance: the instructions, the repos to work in, and
// where today's list keeps the task's files, for its session to read. Their list goes when the
// guidance would be over what an item's brief takes.
func taskspaceGuidance(in taskspaceRequest, files []string) string {
	parts := []string{in.Instructions}
	if len(in.Repos) > 0 {
		parts = append(parts, "### Repos", "Work in "+spacespkg.TaskspaceJoin(in.Repos)+".")
	}
	head := strings.Join(parts, "\n\n")
	if len(files) == 0 {
		return head
	}
	lines := make([]string, len(files))
	for i, f := range files {
		lines[i] = "- " + f
	}
	whole := head + "\n\n### The task's files\n\n" + strings.Join(lines, "\n")
	if len(whole) > tickets.MaxLocalGuidance {
		return head
	}
	return whole
}

// storedFiles are the task's files where today's list keeps them, those it still has.
func (ts *taskspaces) storedFiles(t taskspaceTask) []string {
	var out []string
	for _, r := range t.Resources {
		if r.Kind != taskspaceAttachment {
			continue
		}
		if path, err := ts.storedFile(t.ID, r.ID); err == nil {
			out = append(out, path)
		}
	}
	return out
}

// ---- a task space ----

// taskspaceSlug is the folder name of a task space for a title, before a number makes it unique:
// task-<the title in kebab case>, the letters translit knows spelled in ASCII, cut after a word so
// that a -N still fits maxTaskspaceName; a title without letters or digits takes the task's id, and
// "item-" goes before one of digits only, whose name would be Jira-shaped. web/taskworkutil.js
// previews it alike.
func taskspaceSlug(title, id string) string {
	room := maxTaskspaceName - len(taskspacePrefix) - taskspaceSuffixRoom
	s := strings.Trim(textx.NonSlug.ReplaceAllString(strings.ToLower(tickets.Translit().Replace(title)), "-"), "-")
	if s == "" {
		s = cmp.Or(strings.Trim(textx.NonSlug.ReplaceAllString(strings.ToLower(id), "-"), "-"), "untitled")
	}
	if strings.Trim(s, "0123456789") == "" {
		s = "item-" + s
	}
	if len(s) > room {
		cut := s[:room]
		if i := strings.LastIndexByte(cut, '-'); s[room] != '-' && i >= room/2 {
			cut = cut[:i]
		}
		s = strings.TrimRight(cut, "-")
	}
	return taskspacePrefix + s
}

// taskspaceMkdir makes a task space's folder in spaces: name, else the first free of name-2,
// name-3…, each taken by making it, so that no other start gets it meanwhile.
func taskspaceMkdir(spaces, name string) (string, error) {
	for n := 1; n < 1000; n++ {
		dir := name
		if n > 1 {
			dir += "-" + strconv.Itoa(n)
		}
		path := filepath.Join(spaces, dir)
		err := os.Mkdir(path, 0o755)
		if err == nil {
			return path, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return "", err
		}
	}
	return "", fmt.Errorf("no free folder like %s in %s", name, spaces)
}

// taskspaceRemove removes a task space's folder that a start made but could not finish.
func taskspaceRemove(path string) {
	if err := os.RemoveAll(path); err != nil {
		slog.Warn("cannot remove a task space left half made", "path", path, "error", err)
	}
}

// fill puts the task into a task space's new folder: notes/, resources/ with the task's files, and
// TASK.md, written whole or not at all.
func (ts *taskspaces) fill(path string, in taskspaceRequest, t taskspaceTask) error {
	for _, dir := range []string{taskspaceNotes, taskspaceResources} {
		if err := os.Mkdir(filepath.Join(path, dir), 0o755); err != nil {
			return err
		}
	}
	files, err := ts.copyFiles(filepath.Join(path, taskspaceResources), t)
	if err != nil {
		return err
	}
	return fsx.WriteNewFile(filepath.Join(path, taskspaceFile), []byte(taskspaceMarkdown(in, t, files)))
}

// taskspaceCopy is what became of a task's file in its task space: the name resources/ has it under
// and its size, or why it is not there.
type taskspaceCopy struct {
	name    string
	size    int64
	problem string
}

// copyFiles copies the task's files into dir by resource id, each under a name of its own
// (taskspaceFileName, made unique), never over a file, and at most maxTaskspaceCopied bytes in all.
// A file today's list no longer has, one that is no plain file of the task's, and one past the limit
// stay out with the reason; a copy that fails fails the task space.
func (ts *taskspaces) copyFiles(dir string, t taskspaceTask) (map[string]taskspaceCopy, error) {
	out := map[string]taskspaceCopy{}
	used := map[string]bool{}
	var total int64
	for _, r := range t.Resources {
		if r.Kind != taskspaceAttachment {
			continue
		}
		src, err := ts.storedFile(t.ID, r.ID)
		if err != nil {
			out[r.ID] = taskspaceCopy{problem: err.Error()}
			continue
		}
		name := ""
		if r.File != nil {
			name = r.File.Name
		}
		name = taskspaceUnique(used, taskspaceFileName(cmp.Or(name, strings.TrimPrefix(filepath.Base(src), r.ID+"-"))))
		n, err := taskspaceCopyFile(src, filepath.Join(dir, name), maxTaskspaceCopied-total)
		switch {
		case errors.Is(err, errTaskspaceTooBig):
			out[r.ID] = taskspaceCopy{problem: "the task space's files would be over " + taskspaceSize(maxTaskspaceCopied)}
			continue
		case err != nil:
			return nil, err
		}
		total += n
		out[r.ID] = taskspaceCopy{name: name, size: n}
	}
	return out, nil
}

// storedFile is where today's list keeps a task's file: <config dir>/today/files/<task id>/<rid>-<name>,
// a plain file, never a link, found by the resource's id.
func (ts *taskspaces) storedFile(task, rid string) (string, error) {
	if ts.s.Cfg.Path == "" {
		return "", errors.New("Workbench keeps no files without a config file")
	}
	if !taskspaceIDRe.MatchString(task) || !taskspaceIDRe.MatchString(rid) {
		return "", errors.New("it is no file of the task")
	}
	dir := filepath.Join(filepath.Dir(ts.s.Cfg.Path), "today", "files", task)
	for _, name := range fsx.DirNames(dir) {
		if !strings.HasPrefix(name, rid+"-") {
			continue
		}
		path := filepath.Join(dir, name)
		if fi, err := os.Lstat(path); err != nil || !fi.Mode().IsRegular() {
			return "", errors.New("it is no plain file")
		}
		return path, nil
	}
	return "", errors.New("today's list no longer has it")
}

// taskspaceFileName is the name a task's file is copied under: its base name, the letters translit
// knows spelled in ASCII and the rest but letters, digits, dots, dashes, underscores and spaces made
// dashes, without leading dots, dashes or spaces, at most maxTaskspaceFileName bytes, its extension
// kept; "file" stands in for a name left empty.
func taskspaceFileName(name string) string {
	name = strings.ReplaceAll(name, `\`, "/")
	name = tickets.Translit().Replace(name[strings.LastIndexByte(name, '/')+1:])
	ext := filepath.Ext(name)
	if len(ext) > maxTaskspaceFileName/4 {
		ext = ""
	}
	clean := func(s string) string { return strings.TrimSpace(taskspaceUnsafe.ReplaceAllString(s, "-")) }
	stem := strings.TrimLeft(clean(strings.TrimSuffix(name, ext)), ".- ")
	if ext = clean(ext); ext == "." {
		ext = ""
	}
	if len(stem) > maxTaskspaceFileName-len(ext) {
		stem = strings.TrimRight(stem[:maxTaskspaceFileName-len(ext)], ".- ")
	}
	return cmp.Or(stem, "file") + ext
}

// taskspaceUnique is name, else the first of name-2, name-3… (before its extension) used lacks, in
// any letter case, as the file system may not tell; it adds the one picked to used.
func taskspaceUnique(used map[string]bool, name string) string {
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	pick := name
	for n := 2; used[strings.ToLower(pick)]; n++ {
		pick = stem + "-" + strconv.Itoa(n) + ext
	}
	used[strings.ToLower(pick)] = true
	return pick
}

// taskspaceCopyFile copies the file src to dst, a new file, at most limit bytes: errTaskspaceTooBig,
// dst removed again, for a longer one.
func taskspaceCopyFile(src, dst string, limit int64) (int64, error) {
	in, err := os.Open(src)
	if err != nil {
		return 0, err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(out, io.LimitReader(in, limit+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil && n > limit {
		err = errTaskspaceTooBig
	}
	if err != nil {
		_ = os.Remove(dst)
	}
	return n, err
}

// taskspaceMarkdown is a task space's TASK.md: the title, the kind of work, the deadline and what
// the task names; the instructions; the resources, links and notes whole and the files where
// resources/ has them; where the agent's work goes; and the task it came from.
func taskspaceMarkdown(in taskspaceRequest, t taskspaceTask, files map[string]taskspaceCopy) string {
	var b strings.Builder
	facts := []string{"- Kind: " + taskspaceKinds[in.Kind]}
	if t.Due != "" {
		facts = append(facts, "- Due: "+taskspaceInline(taskspaceDue(t.Due)))
	}
	if t.Ref.Ticket != "" {
		facts = append(facts, "- Ticket: "+taskspaceInline(t.Ref.Ticket))
	}
	if u, ok := taskspaceURL(t.Ref.PR); ok {
		facts = append(facts, "- Pull request: <"+u+">")
	}
	fmt.Fprintf(&b, "# %s\n\n%s\n\n## Instructions\n\n%s\n\n", in.Title, strings.Join(facts, "\n"), textx.DemoteHeadings(in.Instructions))
	var items []string
	for _, r := range t.Resources {
		if item := taskspaceResourceItem(r, files[r.ID]); item != "" {
			items = append(items, item)
		}
	}
	if len(items) > 0 {
		b.WriteString("## Resources\n\n" + strings.Join(items, "\n") + "\n\n")
	}
	b.WriteString("## Where things go\n\nSave what you find and make under " + taskspaceNotes + "/; the task's files are in " + taskspaceResources +
		"/. Sum up what you did in the chat.\n\n")
	fmt.Fprintf(&b, "---\n\nTask %s of the list of %s on Workbench's Today page.\n", t.ID, in.Day)
	return b.String()
}

// taskspaceResourceItem is a resource as TASK.md lists it: a link to follow, a note quoted whole, a
// file linked where resources/ has it, or saying why it is not there; "" for a kind it does not
// know.
func taskspaceResourceItem(r taskspaceResource, c taskspaceCopy) string {
	title := taskspaceInline(r.Title)
	switch r.Kind {
	case taskspaceLink:
		u, ok := taskspaceURL(r.URL)
		if !ok {
			return "- Link: " + cmp.Or(title, "untitled") + " (left out: no http or https link)"
		}
		return "- Link: [" + cmp.Or(title, taskspaceInline(u)) + "](<" + u + ">)"
	case taskspaceNote:
		if strings.TrimSpace(r.Text) == "" {
			return "- Note: " + cmp.Or(title, "untitled")
		}
		return "- Note: " + cmp.Or(title, "untitled") + "\n\n" + taskspaceQuote(r.Text) + "\n"
	case taskspaceAttachment:
		name, kind := title, ""
		if r.File != nil {
			name, kind = cmp.Or(taskspaceInline(r.File.Name), title), taskspaceInline(r.File.Type)
		}
		if c.name == "" {
			return "- File: " + cmp.Or(name, "untitled") + " (not copied: " + cmp.Or(c.problem, "it was not read") + ")"
		}
		meta := taskspaceSize(c.size)
		if kind != "" {
			meta += ", " + kind
		}
		return "- File: [" + taskspaceInline(c.name) + "](" + taskspaceResources + "/" + url.PathEscape(c.name) + ") (" + meta + ")"
	}
	return ""
}

// taskspaceInline is text for one line of Markdown: its white space made single spaces and the
// characters of a link's text escaped.
func taskspaceInline(s string) string {
	return strings.NewReplacer(`\`, `\\`, "[", `\[`, "]", `\]`).Replace(strings.Join(strings.Fields(s), " "))
}

// taskspaceQuote is a note's text as a quote inside a list item, each line kept.
func taskspaceQuote(text string) string {
	text = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n"))
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		lines[i] = strings.TrimRight("  > "+strings.TrimRightFunc(line, unicode.IsSpace), " ")
	}
	return strings.Join(lines, "\n")
}

// taskspaceURL is an http or https link as a Markdown link's destination takes it between angle
// brackets: escaped, the angle brackets and spaces a query or fragment keeps as typed included;
// false for anything else.
func taskspaceURL(s string) (string, bool) {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return "", false
	}
	return strings.NewReplacer("<", "%3C", ">", "%3E", " ", "%20").Replace(u.String()), true
}

// taskspaceDue words a task's deadline, YYYY-MM-DD or YYYY-MM-DDTHH:MM, as TASK.md and the dialog
// say it: "Wednesday 2026-10-28", "Wednesday 2026-10-28 15:00"; a value of another shape as it is.
func taskspaceDue(due string) string {
	if t, err := time.Parse("2006-01-02T15:04", due); err == nil {
		return t.Format("Monday 2006-01-02 15:04")
	}
	if t, err := time.Parse(time.DateOnly, due); err == nil {
		return t.Format("Monday 2006-01-02")
	}
	return due
}

// taskspaceSize words a file's size: 812 bytes, 41 KB, 2.5 MB.
func taskspaceSize(n int64) string {
	switch {
	case n < 1<<10:
		return strconv.FormatInt(n, 10) + " bytes"
	case n < 1<<20:
		return strconv.FormatInt((n+1<<9)>>10, 10) + " KB"
	}
	return strconv.FormatFloat(float64(n)/(1<<20), 'f', 1, 64) + " MB"
}

// ---- today's list, through its routes ----

// taskspaceReply is what one of the server's routes answered a request made of it here.
type taskspaceReply struct {
	code   int
	header http.Header
	body   bytes.Buffer
}

func (r *taskspaceReply) Header() http.Header { return r.header }

func (r *taskspaceReply) WriteHeader(code int) {
	if r.code == 0 {
		r.code = code
	}
}

func (r *taskspaceReply) Write(p []byte) (int, error) {
	r.WriteHeader(http.StatusOK)
	return r.body.Write(p)
}

// problem is what a reply said went wrong: its JSON error, else its text.
func (r *taskspaceReply) problem() string {
	var e struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(r.body.Bytes(), &e) == nil && e.Error != "" {
		return e.Error
	}
	return cmp.Or(textx.HeadLine(r.body.String()), http.StatusText(r.code))
}

// call asks one of the server's own routes, as a page would, with body as JSON when it has one.
func (ts *taskspaces) call(ctx context.Context, method, target string, body any) *taskspaceReply {
	rep := &taskspaceReply{header: http.Header{}}
	var data []byte
	if body != nil {
		var err error
		if data, err = json.Marshal(body); err != nil {
			rep.code = http.StatusInternalServerError
			rep.body.WriteString(err.Error())
			return rep
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(data))
	if err != nil {
		rep.code = http.StatusInternalServerError
		rep.body.WriteString(err.Error())
		return rep
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	ts.routes.ServeHTTP(rep, req)
	rep.WriteHeader(http.StatusOK)
	return rep
}

// taskList reads a day's list through GET /api/today/tasks: 400 for a day the list refuses, 502 when
// it cannot be read.
func (ts *taskspaces) taskList(ctx context.Context, day string) (taskspaceList, int, error) {
	rep := ts.call(ctx, http.MethodGet, "/api/today/tasks?"+url.Values{"day": {day}}.Encode(), nil)
	switch rep.code {
	case http.StatusOK:
	case http.StatusBadRequest:
		return taskspaceList{}, http.StatusBadRequest, errors.New(rep.problem())
	default:
		return taskspaceList{}, http.StatusBadGateway, fmt.Errorf("cannot read the list of %s: %s", day, rep.problem())
	}
	list, err := httpx.DecodeLoose[taskspaceList](rep.body.Bytes())
	if err != nil {
		return taskspaceList{}, http.StatusBadGateway, fmt.Errorf("cannot read the list of %s: %w", day, err)
	}
	return list, 0, nil
}

// setWork gives the task its work through POST /api/today/tasks {op: update}, and answers the day
// whose list took it. A newer day's list that replaced day's meanwhile (409 naming it) holds the task
// as it carried over, with its id, and takes the work there, so what was made keeps its task.
func (ts *taskspaces) setWork(ctx context.Context, day, id string, work taskspaceWork) (string, error) {
	update := func(day string) *taskspaceReply {
		return ts.call(ctx, http.MethodPost, "/api/today/tasks", map[string]any{"day": day, "op": "update", "id": id, "work": work})
	}
	rep := update(day)
	var newer struct {
		Day string `json:"day"`
	}
	if rep.code == http.StatusConflict && json.Unmarshal(rep.body.Bytes(), &newer) == nil && taskspaceDayRe.MatchString(newer.Day) && newer.Day > day {
		if rep = update(newer.Day); rep.code != http.StatusOK {
			return newer.Day, fmt.Errorf("the list of %s, which replaced that of %s, answered: %s", newer.Day, day, rep.problem())
		}
		day = newer.Day
	}
	if rep.code != http.StatusOK {
		return day, errors.New(rep.problem())
	}
	if list, err := httpx.DecodeLoose[taskspaceList](rep.body.Bytes()); err == nil {
		if i := slices.IndexFunc(list.Items, func(t taskspaceTask) bool { return t.ID == id }); i < 0 || list.Items[i].work().Kind != work.Kind {
			slog.Warn("today's list answered the task's work without it", "day", day, "task", id)
		}
	}
	return day, nil
}

// ---- the journal ----

// taskspaceJournalLine is the journal's line saying work began on a task.
type taskspaceJournalLine struct {
	At   string        `json:"at"`
	Kind string        `json:"kind"`
	Key  string        `json:"key,omitempty"`
	To   string        `json:"to"`
	Path string        `json:"path,omitempty"`
	Task string        `json:"task"`
	Day  string        `json:"day"`
	Work taskspaceWork `json:"work"`
}

// record appends the journal's line for the work begun on a task, kind taskspace and to created, its
// key the no-ticket item and its path the task space, with the task's id, its day and its work, to
// <config dir>/journal/<YYYY-MM>.jsonl, the month of its time in UTC. A server without a config file
// keeps no journal; a line that cannot be written is logged.
func (ts *taskspaces) record(day, id string, work taskspaceWork, at time.Time) {
	if ts.s.Cfg.Path == "" {
		return
	}
	line, err := json.Marshal(taskspaceJournalLine{At: timex.RFC3339(at), Kind: taskspaceJournalKind, Key: work.Key, To: taskspaceCreated, Path: work.Path,
		Task: id, Day: day, Work: work})
	path := filepath.Join(filepath.Dir(ts.s.Cfg.Path), "journal", at.UTC().Format("2006-01")+".jsonl")
	if err == nil {
		err = taskspaceAppend(path, append(line, '\n'))
	}
	if err != nil {
		slog.Warn("cannot write the journal's line", "path", path, "error", err)
	}
}

// taskspaceAppend appends a line to a file in one write, making the file and its directory as
// needed.
func taskspaceAppend(path string, line []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(line)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}

// ---- listings ----

// taskspaceListed is a workspace whose root holds TASK.md, as GET /api/taskspaces lists it.
type taskspaceListed struct {
	Path    string `json:"path"`
	Project string `json:"project"`
	Title   string `json:"title"` // TASK.md's first heading
}

// handleList is GET /api/taskspaces: the projects that are task spaces (TaskspaceRoot), by path,
// each with its title. Their workspace tabs get the task mark, and the right panel opens their agent
// the first time they show; a TASK.md in any other project marks nothing, as it grants its agent
// nothing.
func (ts *taskspaces) handleList(w http.ResponseWriter, r *http.Request) {
	ts.s.Mu.Lock()
	roots := make([]taskspaceListed, 0, len(ts.s.Projects))
	for id, p := range ts.s.Projects {
		roots = append(roots, taskspaceListed{Path: p.Cfg.Path, Project: id})
	}
	ts.s.Mu.Unlock()
	spaces := ts.s.Cfg.EffectiveSpacesDir()
	out := []taskspaceListed{}
	for _, l := range roots {
		if !TaskspaceRoot(spaces, l.Path) {
			continue
		}
		if title, ok := taskspaceTitle(filepath.Join(l.Path, taskspaceFile)); ok {
			l.Title = title
			out = append(out, l)
		}
	}
	slices.SortFunc(out, func(a, b taskspaceListed) int { return strings.Compare(a.Path, b.Path) })
	httpx.WriteJSON(w, out)
}

// TaskspaceRoot reports whether root is a task space of spaces (spaces_dir): a real folder
// task-<slug> directly in it, no symlink, holding TASK.md as a plain file. Its agent may write in it
// (agent.go) and its tab gets the task mark (handleList).
func TaskspaceRoot(spaces, root string) bool {
	if root == "" || spaces == "" || filepath.Dir(root) != filepath.Clean(spaces) || !strings.HasPrefix(filepath.Base(root), taskspacePrefix) {
		return false
	}
	dir, err := os.Lstat(root)
	if err != nil || !dir.IsDir() {
		return false
	}
	task, err := os.Lstat(filepath.Join(root, taskspaceFile))
	return err == nil && task.Mode().IsRegular()
}

// taskspaceTitle reads a TASK.md: false when path is no plain file, else its first "# " heading
// within its first taskspaceTitleRead bytes ("" for none), at most maxTaskspaceTitle characters.
func taskspaceTitle(path string) (string, bool) {
	if fi, err := os.Lstat(path); err != nil || !fi.Mode().IsRegular() {
		return "", false
	}
	f, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer f.Close()
	head, _ := io.ReadAll(io.LimitReader(f, taskspaceTitleRead))
	for line := range strings.SplitSeq(strings.ToValidUTF8(string(head), ""), "\n") {
		if title, ok := strings.CutPrefix(line, "# "); ok {
			t := []rune(strings.Join(strings.Fields(title), " "))
			return string(t[:min(len(t), maxTaskspaceTitle)]), true
		}
	}
	return "", true
}

// handleRepos is GET /api/taskspaces/repos {repos}: the main clones a Code task's item may be noted
// to work in, as Create Workspace offers them.
func (ts *taskspaces) handleRepos(w http.ResponseWriter, r *http.Request) {
	repos := ts.clones()
	if repos == nil {
		repos = []string{}
	}
	httpx.WriteJSON(w, map[string][]string{"repos": repos})
}

// taskspaceFail answers an error as JSON, {error}, logging those of the server's side as HTTPErr
// does.
func taskspaceFail(w http.ResponseWriter, code int, err error) {
	if code >= http.StatusInternalServerError {
		slog.Warn("request failed", "code", code, "error", err)
	}
	httpx.WriteJSONCode(w, code, map[string]string{"error": err.Error()})
}
