//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

// The walkthrough routes have Claude Code or Codex write a walkthrough of a project's changes, or of
// the code an answer is about: claude -p, or codex exec in its read-only sandbox (agentcodex.go), run
// headless in the project's directory with read-only tools, streaming what it does.
//   - POST /api/walkthrough/generate {project, force?, agent?, model?, effort?, mode?, conversation?,
//     answer?} starts a job: 202 {job, kind}. agent is claude, the default, or codex; model a model id
//     and effort one of the agent's efforts, as the Agent tab takes them, "" leaving the agent's own.
//     While the project's walkthrough still matches its change set it answers 200 {current} instead,
//     unless forced, and while a generation runs for the project 409 {job, kind, mode?, conversation?,
//     answer?, topic?}, what that one writes. mode code tours the code an answer of a question's
//     conversation of the workspace is about (question.go), with no diff: conversation names it and
//     answer its message, else its last answer that came whole; 404 for a conversation of another
//     workspace or none, 409 for one with no such answer. Its claude reads and searches, its shell
//     the gate's reads of Jira and GitHub alone, and codex searches no web; its job's answers name
//     the answer and its topic, the question it answers, and it answers 200 {current} while that
//     answer's walkthrough has its steps' files unchanged. Each answer's walkthrough of code is
//     recorded apart from the changes' and from the other answers', so that none replaces another.
//     Asked with changed, as `workbench walkthrough` asks (walkcmd.go), it writes a walkthrough of the
//     changes alone: 409 {error} for a workspace without changes, which would get a tour of its code.
//   - POST /api/walkthrough/finish {project} has the project's run that walkthrough_timeout cut off
//     last write its walkthrough now, from what it read, in its conversation: 202 {job, kind}, a
//     generation's job; 409 {error} without such a run, 409 {job, kind} while a generation runs.
//   - GET /api/walkthrough/events?job= streams a job's events, earlier ones first: {type: status,
//     text}, {type: tool, name, detail, path?, glob?}, {type: text, delta}, and last {type: done,
//     ok, error?, finishable?, tour?, encoded?, sessionId?, generatedAt?, answer?}, finishable when
//     finish can resume the run, sessionId and generatedAt naming a generation's walkthrough as
//     current will, so that the page knows its conversation before it asks.
//   - GET /api/walkthrough/current?project=&mode=&conversation=&answer= is the project's
//     walkthrough of its changes, or with mode code of that answer's code, stale once its change set
//     moved on (a walkthrough of code's, once one of its steps' files changed), with the agent, model
//     and effort that wrote it and the steps its check dropped, and a walkthrough of code's mode,
//     conversation, answer and topic, or 204 without one. While a generation runs for the project it
//     names it too, as running {job, kind, mode?, …}, alone without a walkthrough, so that the tab
//     follows a run that another page, `workbench walkthrough` or Workbench itself (walkticket.go)
//     started.
//   - POST /api/walkthrough/ask {project, question, step?, images?, mode?, conversation?, answer?}
//     asks about that walkthrough in the conversation that wrote it: 202 {job, kind}. images are the
//     paths of images POST /api/attachments kept, checked as the Agent tab's (agentImages); with them
//     the question may be empty.
//   - POST /api/walkthrough/cancel {job} stops a job.
//
// The walkthrough is checked as `workbench tour` checks one. Steps that fail go back to the agent
// once, and those failing again are dropped. It is saved to the Walkthroughs list, and recorded with
// its change set (or the answer it tours), conversation, agent, model, effort and dropped steps where
// the workspace keeps its walkthroughs (walkPlaceOf): a ticket's space in its docs folder's
// walkthroughs, another workspace in <config dir>/walkthroughs (walkMetaPath).
// The routes run programs, so they exist where the terminals do.

// Job kinds.
const (
	walkGenerate = "generate"
	walkAsk      = "ask"
)

// Walkthrough modes: of a project's changes, every record's of before the modes, or of the code an
// answer of a question's conversation is about (question.go), with no diff.
const (
	walkModeChanges = ""
	walkModeCode    = "code"
)

const (
	walkTurnTimeout   = 5 * time.Minute  // a question, and the turn fixing a walkthrough; a generation takes walkthrough_timeout
	walkFinishTimeout = 4 * time.Minute  // the turn finishing a run that was cut off
	walkJobKeep       = 10 * time.Minute // a finished job's events can be read this long
	walkIndexWait     = time.Minute      // for a project's first index, which finds its repos
	walkPing          = 15 * time.Second // between keepalive comments on an idle event stream
	walkMaxEvents     = 20000            // text deltas beyond this are dropped; done has the whole answer
	walkMaxDiff       = 64 << 10         // of the diff in the prompt
	walkMaxFiles      = 300              // changed files listed in the prompt
	walkMaxQuestion   = 8 << 10
	walkMaxAnswer     = 32 << 10 // of the answer a walkthrough of code tours, in its prompt
	walkMaxEarlier    = 16 << 10 // of the conversation before its question, the latest
	walkMaxStepField  = 512      // bytes of each field of the step a question is about
	walkStderrTail    = 8 << 10
)

// walkSystemPrompt is appended to claude's system prompt on every turn.
const walkSystemPrompt = `You write Workbench walkthroughs: guided tours through code for a reviewer. Workbench shows one step at a time: it opens the step's file, highlights the step's lines and shows the step's note beside them.

A walkthrough is JSON:
{"title": "Short title", "steps": [{"title": "Short step name", "file": "path/from/the/workspace/root.go", "lines": "40-72,80", "note": "Markdown"}]}

- file: relative to the workspace root, which is your working directory.
- lines: line ranges in the file as it is now, such as "42", "10-20" or "10-20,31". The first range is where the step lands. Cover the whole function or block the step is about, plus ranges for the spots the note mentions. Read the file to get the numbers right.
- steps: 5 to 12, in reading order: start where the flow starts (an entry point, a route, a public API) and follow it.
- note: short Markdown, a few sentences or a short list: what the code does and why it changed. Link the lines you mention with [label](L123) or [label](L120-L130) in the step's file, or [label](path/to/file.go:42) in another file. The code is beside the note, so don't repeat it.
- Only read: never change files or run commands that change anything.

When you write or fix a walkthrough, end your answer with the complete JSON in one fenced json block, with nothing after it.
When the reviewer asks a question, answer it briefly in Markdown instead, linking code as [name](path/to/file.go:42) or [name](path/to/file.go:40-52) with paths from the workspace root, and write no walkthrough JSON.`

// walkCodeSystemPrompt is appended to claude's system prompt on every turn of a walkthrough of code
// (walkModeCode): walkSystemPrompt's rules for a tour that teaches how code works, with no change to
// review, across the repos of a workspace. {example_file} is the examples' file (walkSystemPromptOf).
const walkCodeSystemPrompt = `You write Workbench walkthroughs of code as it is: guided tours that teach someone how it works, with no change to review. Workbench shows one step at a time: it opens the step's file, highlights the step's lines and shows the step's note beside them.

A walkthrough is JSON:
{"title": "Short title", "steps": [{"title": "Short step name", "file": "repo/path/from/the/workspace/root.go", "lines": "40-72,80", "note": "Markdown"}]}

- file: relative to the workspace root, which is your working directory. A workspace may hold several repos, each a folder of its root: name a file with its repo's folder first ({example_file}).
- lines: line ranges in the file as it is now, such as "42", "10-20" or "10-20,31". The first range is where the step lands. Cover the whole function or block the step is about, plus ranges for the spots the note mentions. Read the file to get the numbers right.
- steps: 3 to 12, in the order that teaches the answer: start where the flow the question is about starts (an entry point, a route, a public API) and follow it, across the repos it crosses.
- note: short Markdown, a few sentences or a short list: what the code does and how it answers the question. Link the lines you mention with [label](L123) or [label](L120-L130) in the step's file, or [label](path/to/file.go:42) in another file. The code is beside the note, so don't repeat it.
- Only read: never change files or run commands that change anything.

When you write or fix a walkthrough, end your answer with the complete JSON in one fenced json block, with nothing after it.
When the user asks a question, answer it briefly in Markdown instead, linking code as [name](path/to/file.go:42) or [name](path/to/file.go:40-52) with paths from the workspace root, and write no walkthrough JSON.`

// walkSystemPromptOf is the system prompt of a walkthrough's turns in mode, a walkthrough of code's
// naming the examples' file.
func walkSystemPromptOf(cfg *config, mode string) string {
	if mode == walkModeCode {
		return strings.Replace(walkCodeSystemPrompt, "{example_file}", cfg.examples().File, 1)
	}
	return walkSystemPrompt
}

// walkImagesOnly stands in a walkthrough of code's prompt for a question of images alone, which go
// to the agent that answered it, not to the walkthrough's.
const walkImagesOnly = "(images alone, which the answer describes)"

// walkFinishPrompt asks a run that walkthrough_timeout cut off for its walkthrough at once.
const walkFinishPrompt = "You ran out of time. Stop exploring and write the walkthrough now from what you have read so far, reading a file " +
	"again only to get its line numbers right. End your answer with the complete walkthrough JSON in one fenced json block."

var (
	// walkAllowed are the tools claude may use without asking: reading, searching, and git commands
	// that only look. With --permission-mode dontAsk everything else is refused.
	walkAllowed = []string{"Read", "Grep", "Glob", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)",
		"Bash(git status:*)", "Bash(git merge-base:*)", "Bash(git rev-parse:*)"}
	// walkPRAllowed are the tools of claude in a PR space (askspace.go): reading and searching, and no
	// git, its shell the gate's reads of Jira and GitHub alone (walkKit). Its code, CLAUDE.md files
	// among it, is the PR author's, and git diff, log and show write any file their --output names; the
	// PR's diff is in the prompt.
	walkPRAllowed = []string{"Read", "Grep", "Glob"}
	walkDenied    = []string{"Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"}
	// walkPRDenied are refused in a walkthrough without a shell: walkDenied's, and the shell, which a
	// skill's grant would otherwise run, but for the gate's reads (walkKit).
	walkPRDenied = append(slices.Clone(walkDenied), "Bash")
	// walkScript starts claude, or codex, as the ticket sessions start claude, from an interactive
	// login shell, whose files may export CLAUDE_CONFIG_DIR, without which claude reads another
	// config. Its stdout may carry the shell's terminal escapes ahead of the agent's first line.
	walkScript = strings.Replace(claudeScript, `exec claude "$@"`, `exec "$@"`, 1)
	// walkFenceRe opens a fenced json block.
	walkFenceRe = regexp.MustCompile("```(?i:json)[ \t]*\r?\n")
	// walkEscapeRe matches terminal escapes: CSI sequences and OSC strings.
	walkEscapeRe = regexp.MustCompile(`\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\a\x1b]*(?:\a|\x1b\\))`)

	errWalkCancelled = errors.New("cancelled")
)

func init() {
	routeRegistrars = append(routeRegistrars, registerWalkthroughs)
	walkNotesOf = func(s *server) walkNotes {
		if wt, ok := walksBySrv.Load(s); ok {
			return wt.(*walkthroughs)
		}
		return nil
	}
}

// walksBySrv holds each server's walkthroughs, whose notes its dashboard shows on the cards of the
// tickets awaiting review and whose fallback its journal tells of the tickets that come to.
var walksBySrv sync.Map // *server -> *walkthroughs

// registerWalkthroughs adds the walkthrough routes where terminals are allowed: they run claude. A
// server with a config file, a ticket tool and auto_walkthrough on also writes the walkthrough of a
// ticket come to await review itself (walkticket.go), as GET /api/profile's autoWalkthrough says.
func registerWalkthroughs(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	wt := newWalkthroughs(s)
	if s.features().AutoWalkthrough {
		wt.auto = newWalkAuto(wt)
		go wt.auto.run(walkAutoEvery)
		s.onStop(wt.auto.end)
	}
	walksBySrv.Store(s, wt)
	wt.routes(mux)
	s.onStop(wt.stop)
}

// walkthroughs runs a server's walkthrough jobs.
type walkthroughs struct {
	s      *server
	launch []string // runs claude's or codex's argv: walkScript in the login shell
	env    []string
	auto   *walkAuto // writes the walkthrough of a ticket come to await review; nil when off

	generateTimeout, turnTimeout, finishTimeout, keep time.Duration
	noteFresh                                         time.Duration // how long a change set's fingerprint stands for a card's note

	mu         sync.Mutex
	jobs       map[string]*walkJob // by id, until keep after they finish
	running    map[string]*walkJob // by project id and kind
	unfinished map[string]walkRun  // by project id: the run cut off at its time limit last, which finish resumes
	metaMu     sync.Mutex          // held while a walkthrough's record is rewritten
	stopping   bool                // Workbench is stopping: a job starts cancelled, running nothing

	seenMu sync.Mutex
	seen   map[string]walkSeen // by project id: its change set's fingerprint, as computed last
}

func newWalkthroughs(s *server) *walkthroughs {
	return &walkthroughs{s: s, launch: []string{s.cfg.loginShell(), "-lic", walkScript, s.cfg.shellName()},
		env:             append(s.cfg.cliEnvironment(os.Getenv), noAutoUpdate),
		generateTimeout: s.cfg.walkthroughTimeout(), turnTimeout: walkTurnTimeout, finishTimeout: walkFinishTimeout, keep: walkJobKeep,
		noteFresh: walkNoteFresh, jobs: map[string]*walkJob{}, running: map[string]*walkJob{}, unfinished: map[string]walkRun{},
		seen: map[string]walkSeen{}}
}

func (wt *walkthroughs) routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/walkthrough/generate", wt.handle(wt.handleGenerate))
	mux.HandleFunc("POST /api/walkthrough/finish", wt.handle(wt.handleFinish))
	mux.HandleFunc("GET /api/walkthrough/current", wt.handle(wt.handleCurrent))
	mux.HandleFunc("GET /api/walkthrough/events", wt.handle(wt.handleEvents))
	mux.HandleFunc("POST /api/walkthrough/ask", wt.handle(wt.handleAsk))
	mux.HandleFunc("POST /api/walkthrough/cancel", wt.handle(wt.handleCancel))
}

// handle refuses cross-origin requests itself too: the routes start claude.
func (wt *walkthroughs) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// ---- jobs ----

// walkJob is a generation or a question: claude at work, and the events it produced so far; a
// generation's target is what it writes a walkthrough of.
type walkJob struct {
	id, kind, project string
	target            walkTarget
	cancel            context.CancelFunc

	mu      sync.Mutex
	events  [][]byte // JSON, in order; done is the last
	done    bool
	changed chan struct{} // closed and replaced when an event is added
}

// walkEvent is one event of a job: status, tool, text or done. Path and Glob are set on the tool
// events of searches, OK, Finishable, SessionID and GeneratedAt on done only.
type walkEvent struct {
	Type       string `json:"type"`
	Text       string `json:"text,omitempty"`
	Name       string `json:"name,omitempty"`
	Detail     string `json:"detail,omitempty"`
	Path       string `json:"path,omitempty"`
	Glob       string `json:"glob,omitempty"`
	Delta      string `json:"delta,omitempty"`
	OK         *bool  `json:"ok,omitempty"`
	Error      string `json:"error,omitempty"`
	Finishable bool   `json:"finishable,omitempty"` // a failed generation's run that POST /api/walkthrough/finish can resume
	Tour       *tour  `json:"tour,omitempty"`
	Encoded    string `json:"encoded,omitempty"`
	// a generation's walkthrough, as recorded: the conversation that wrote it and when
	SessionID   string     `json:"sessionId,omitempty"`
	GeneratedAt *time.Time `json:"generatedAt,omitempty"`
	Answer      string     `json:"answer,omitempty"`
}

// walkSucceeded makes ev the done event of a job that went well.
func walkSucceeded(ev walkEvent) walkEvent {
	ok := true
	ev.Type, ev.OK = "done", &ok
	return ev
}

func walkFailed(err error) walkEvent {
	return walkEvent{Type: "done", OK: new(bool), Error: err.Error()}
}

func (j *walkJob) emit(ev walkEvent) {
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.done || ev.Type == "text" && len(j.events) >= walkMaxEvents {
		return
	}
	j.events = append(j.events, data)
	if ev.Type == "done" {
		j.done = true
	}
	close(j.changed)
	j.changed = make(chan struct{})
}

func (j *walkJob) status(text string) { j.emit(walkEvent{Type: "status", Text: text}) }

// since returns the events after the first n (n clamped to those there are), whether the job is
// done, and a channel closed when the next event comes.
func (j *walkJob) since(n int) (int, [][]byte, bool, <-chan struct{}) {
	j.mu.Lock()
	defer j.mu.Unlock()
	n = min(max(n, 0), len(j.events))
	return n, j.events[n:len(j.events):len(j.events)], j.done, j.changed
}

// ref names a job in the routes' answers: its id and kind, and for a generation of a walkthrough of
// code what it tours, its mode, conversation, answer and topic.
func (j *walkJob) ref() map[string]string {
	ref := map[string]string{"job": j.id, "kind": j.kind}
	if j.target.Mode == walkModeCode {
		ref["mode"], ref["conversation"], ref["answer"], ref["topic"] = j.target.Mode, j.target.Conversation, j.target.Answer, j.target.Topic
	}
	return ref
}

// start runs a job for the project, a generation of target's walkthrough or a question, unless one
// of its kind runs already, which it returns instead. run returns the done event, sent once the job
// no longer counts as running; a cancelled job that failed, wherever it was, ends as cancelled.
func (wt *walkthroughs) start(p *project, kind string, target walkTarget, run func(ctx context.Context, j *walkJob) walkEvent) (started, running *walkJob) {
	key := p.cfg.ID + "\x00" + kind
	wt.mu.Lock()
	defer wt.mu.Unlock()
	if j := wt.running[key]; j != nil {
		return nil, j
	}
	ctx, cancel := context.WithCancel(context.Background())
	if wt.stopping {
		cancel()
	}
	j := &walkJob{id: randomHex(8), kind: kind, project: p.cfg.ID, target: target, cancel: cancel, changed: make(chan struct{})}
	wt.jobs[j.id], wt.running[key] = j, j
	slog.Info("walkthrough job started", "job", j.id, "kind", kind, "project", p.cfg.ID)
	go func() {
		defer cancel()
		done := run(ctx, j)
		if ctx.Err() != nil && done.Error != "" {
			done = walkFailed(errWalkCancelled)
		}
		wt.mu.Lock()
		delete(wt.running, key)
		wt.mu.Unlock()
		j.emit(done)
		slog.Info("walkthrough job finished", "job", j.id, "error", done.Error)
		time.AfterFunc(wt.keep, func() {
			wt.mu.Lock()
			delete(wt.jobs, j.id)
			wt.mu.Unlock()
		})
	}()
	return j, nil
}

// stop cancels the jobs running, as Workbench stops, and waits until they ended, at most until
// deadline; a job started after it runs nothing.
func (wt *walkthroughs) stop(deadline time.Time) {
	wt.mu.Lock()
	wt.stopping = true
	jobs := slices.Collect(maps.Values(wt.running))
	wt.mu.Unlock()
	stopJobs(jobs, deadline)
}

// stopJobs cancels jobs, which stops their programs' process groups, and waits until each sent its
// done event, at most until deadline.
func stopJobs(jobs []*walkJob, deadline time.Time) {
	for _, j := range jobs {
		j.cancel()
	}
	for _, j := range jobs {
		for {
			_, _, done, changed := j.since(math.MaxInt)
			if done {
				break
			}
			select {
			case <-changed:
			case <-time.After(time.Until(deadline)):
				return
			}
		}
	}
}

func (wt *walkthroughs) job(id string) *walkJob {
	wt.mu.Lock()
	defer wt.mu.Unlock()
	return wt.jobs[id]
}

// jobsOf lists the jobs running for a project: its generation, then its question.
func (wt *walkthroughs) jobsOf(project string) []*walkJob {
	wt.mu.Lock()
	defer wt.mu.Unlock()
	var out []*walkJob
	for _, kind := range []string{walkGenerate, walkAsk} {
		if j := wt.running[project+"\x00"+kind]; j != nil {
			out = append(out, j)
		}
	}
	return out
}

func (wt *walkthroughs) runningJob(project, kind string) *walkJob {
	wt.mu.Lock()
	defer wt.mu.Unlock()
	return wt.running[project+"\x00"+kind]
}

// ---- routes ----

// walkRequest holds the routes' parameters, sent as a JSON body or as query and form values.
type walkRequest struct {
	Project      string    `json:"project"`
	Force        bool      `json:"force"`
	Agent        string    `json:"agent"`
	Model        string    `json:"model"`
	Effort       string    `json:"effort"`
	Mode         string    `json:"mode"`         // walkModeCode for a walkthrough of the code an answer is about
	Conversation string    `json:"conversation"` // the question's conversation whose answer it tours
	Answer       string    `json:"answer"`       // the answer's message; a generation's may be "" for the last that came whole
	Changed      bool      `json:"changed"`      // a generation of a walkthrough of the changes alone, refused without any
	Question     string    `json:"question"`
	Step         *walkStep `json:"step"`
	Images       []string  `json:"images"` // a question's, as the paths POST /api/attachments answered
	Job          string    `json:"job"`
}

// walkStep is the walkthrough step a question is about; Index counts from 0.
type walkStep struct {
	Index int    `json:"index"`
	Title string `json:"title"`
	File  string `json:"file"`
	Lines string `json:"lines"`
}

func readWalkRequest(r *http.Request) (walkRequest, error) {
	var req walkRequest
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt == "application/json" {
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
			return req, fmt.Errorf("bad JSON body: %w", err)
		}
	}
	req.Project = cmp.Or(req.Project, r.FormValue("project"))
	req.Agent = cmp.Or(req.Agent, r.FormValue("agent"))
	req.Model = cmp.Or(req.Model, r.FormValue("model"))
	req.Effort = cmp.Or(req.Effort, r.FormValue("effort"))
	req.Question = cmp.Or(req.Question, r.FormValue("question"))
	req.Mode = cmp.Or(req.Mode, r.FormValue("mode"))
	req.Conversation = cmp.Or(req.Conversation, r.FormValue("conversation"))
	req.Answer = cmp.Or(req.Answer, r.FormValue("answer"))
	req.Job = cmp.Or(req.Job, r.FormValue("job"))
	force, err := boolValue(r.Form, "force")
	changed, cerr := boolValue(r.Form, "changed")
	req.Force, req.Changed = req.Force || force, req.Changed || changed
	return req, cmp.Or(err, cerr)
}

// run checks what a walkthrough is asked to be written with, as the Agent tab checks a chat's:
// claude unless codex, a model id or none, and one of the agent's efforts or none; and its mode, of
// the changes or of code, which names the conversation whose answer it tours.
func (req walkRequest) run() (walkRun, error) {
	agent, err := agentName(req.Agent)
	if err != nil {
		return walkRun{}, err
	}
	model, err := agentModelID(req.Model)
	if err != nil {
		return walkRun{}, err
	}
	effort, err := agentEffort(agent, req.Effort)
	if err != nil {
		return walkRun{}, err
	}
	target, err := req.target()
	if err != nil {
		return walkRun{}, err
	}
	return walkRun{agent: agent, model: model, effort: effort, walkTarget: target}, nil
}

// target is the walkthrough a request is about: of the project's changes, or with mode code of an
// answer of the question's conversation it names, which a generation may leave to its last.
func (req walkRequest) target() (walkTarget, error) {
	switch req.Mode {
	case walkModeChanges:
		return walkTarget{}, nil
	case walkModeCode:
		if req.Conversation == "" {
			return walkTarget{}, errors.New("a walkthrough of code names the conversation whose answer it tours")
		}
		return walkTarget{Mode: walkModeCode, Conversation: req.Conversation, Answer: req.Answer}, nil
	}
	return walkTarget{}, fmt.Errorf("unknown mode %q: code, or none for the changes", req.Mode)
}

// shown is the walkthrough current and ask are about: the target, an answer named if it is of code.
func (req walkRequest) shown() (walkTarget, error) {
	target, err := req.target()
	if err == nil && target.Mode == walkModeCode && target.Answer == "" {
		err = errors.New("a walkthrough of code names the answer it tours")
	}
	return target, err
}

// request reads a route's parameters and finds the project they name.
func (wt *walkthroughs) request(w http.ResponseWriter, r *http.Request) (walkRequest, *project, bool) {
	req, err := readWalkRequest(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return req, nil, false
	}
	wt.s.mu.Lock()
	p := wt.s.projects[req.Project]
	wt.s.mu.Unlock()
	if p == nil {
		httpErr(w, http.StatusBadRequest, errors.New("unknown project"))
		return req, nil, false
	}
	return req, p, true
}

func (wt *walkthroughs) handleGenerate(w http.ResponseWriter, r *http.Request) {
	req, p, ok := wt.request(w, r)
	if !ok {
		return
	}
	run, err := req.run()
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if req.Changed && !wt.changed(w, r, p, run) {
		return
	}
	var qa *agentAnswered
	if run.Mode == walkModeCode {
		a, code, err := wt.answered(p, run.walkTarget)
		if err != nil {
			httpErr(w, code, err)
			return
		}
		qa = &a
		run.Answer, run.Topic = a.answer.ID, a.topic
	}
	if j := wt.runningJob(p.cfg.ID, walkGenerate); j != nil {
		writeJSONCode(w, http.StatusConflict, j.ref())
		return
	}
	if !req.Force {
		cur, err := wt.current(r.Context(), p, run.walkTarget)
		if err != nil {
			httpErr(w, http.StatusServiceUnavailable, err)
			return
		}
		if cur != nil && !cur.Stale {
			writeJSON(w, map[string]*walkCurrent{"current": cur})
			return
		}
	}
	j, running := wt.start(p, walkGenerate, run.walkTarget, func(ctx context.Context, j *walkJob) walkEvent { return wt.generate(ctx, j, p, run, qa) })
	if running != nil {
		writeJSONCode(w, http.StatusConflict, running.ref())
		return
	}
	writeJSONCode(w, http.StatusAccepted, j.ref())
}

// walkNoChanges is why a generation of a walkthrough of the changes alone (changed) is refused.
const walkNoChanges = "no changes to walk through"

// changed lets a generation that asks for a walkthrough of the changes alone through for a workspace
// with changes only: 400 for a walkthrough of code, 409 {error} for a workspace without changes.
func (wt *walkthroughs) changed(w http.ResponseWriter, r *http.Request, p *project, run walkRun) bool {
	if run.Mode != walkModeChanges {
		httpErr(w, http.StatusBadRequest, errors.New("changed asks for a walkthrough of the changes, not of code"))
		return false
	}
	pc, err := wt.changes(r.Context(), p)
	if err != nil {
		httpErr(w, http.StatusServiceUnavailable, err)
		return false
	}
	wt.saw(p, walkFingerprint(pc))
	if len(pc.Files) == 0 && len(pc.Deleted) == 0 {
		writeJSONCode(w, http.StatusConflict, map[string]string{"error": walkNoChanges})
		return false
	}
	return true
}

// handleFinish has the project's run that was cut off at its time limit last write its walkthrough,
// as a generation.
func (wt *walkthroughs) handleFinish(w http.ResponseWriter, r *http.Request) {
	_, p, ok := wt.request(w, r)
	if !ok {
		return
	}
	if j := wt.runningJob(p.cfg.ID, walkGenerate); j != nil {
		writeJSONCode(w, http.StatusConflict, j.ref())
		return
	}
	wt.mu.Lock()
	run, ok := wt.unfinished[p.cfg.ID]
	wt.mu.Unlock()
	if !ok || run.root != p.cfg.Path {
		writeJSONCode(w, http.StatusConflict, map[string]string{"error": "no run of this workspace ran out of time: generate the walkthrough again"})
		return
	}
	j, running := wt.start(p, walkGenerate, run.walkTarget, func(ctx context.Context, j *walkJob) walkEvent { return wt.finish(ctx, j, p, run) })
	if running != nil {
		writeJSONCode(w, http.StatusConflict, running.ref())
		return
	}
	writeJSONCode(w, http.StatusAccepted, j.ref())
}

func (wt *walkthroughs) handleCurrent(w http.ResponseWriter, r *http.Request) {
	req, p, ok := wt.request(w, r)
	if !ok {
		return
	}
	target, err := req.shown()
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	cur, err := wt.current(r.Context(), p, target)
	var running map[string]string
	if j := wt.runningJob(p.cfg.ID, walkGenerate); j != nil {
		running = j.ref()
	}
	switch {
	case err != nil:
		httpErr(w, http.StatusServiceUnavailable, err)
	case cur != nil:
		cur.Running = running
		writeJSON(w, cur)
	case running != nil:
		writeJSON(w, map[string]map[string]string{"running": running})
	default: // a workspace without one is no error the browser should log
		w.WriteHeader(http.StatusNoContent)
	}
}

func (wt *walkthroughs) handleAsk(w http.ResponseWriter, r *http.Request) {
	req, p, ok := wt.request(w, r)
	if !ok {
		return
	}
	target, err := req.shown()
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	images, err := agentImages(wt.s.cfg, req.Images)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	question := strings.TrimSpace(req.Question)
	if question == "" && len(images) == 0 || len(question) > walkMaxQuestion || !utf8.ValidString(question) || strings.ContainsRune(question, 0) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("the question must be UTF-8 text of 1 to %d bytes, or images", walkMaxQuestion))
		return
	}
	m := wt.meta(p, target)
	if m == nil || !walkConversation(walkAgentOf(m.Agent), m.SessionID) {
		writeJSONCode(w, http.StatusConflict, map[string]string{"error": "no walkthrough conversation yet: generate the walkthrough first"})
		return
	}
	run := walkRun{agent: walkAgentOf(m.Agent), model: m.Model, effort: m.Effort, sessionID: m.SessionID, root: p.cfg.Path, walkTarget: m.walkTarget}
	step := req.Step.clean()
	j, running := wt.start(p, walkAsk, walkTarget{}, func(ctx context.Context, j *walkJob) walkEvent {
		return wt.ask(ctx, j, p, run, question, step, images)
	})
	if running != nil {
		writeJSONCode(w, http.StatusConflict, running.ref())
		return
	}
	writeJSONCode(w, http.StatusAccepted, j.ref())
}

// clean flattens each field of the step to one bounded line: they go into the prompt.
func (st *walkStep) clean() *walkStep {
	if st == nil {
		return nil
	}
	line := func(s string) string {
		s = strings.Join(strings.Fields(s), " ")
		if len(s) > walkMaxStepField {
			s = strings.ToValidUTF8(s[:walkMaxStepField], "")
		}
		return s
	}
	return &walkStep{Index: max(st.Index, 0), Title: line(st.Title), File: line(st.File), Lines: line(st.Lines)}
}

func (wt *walkthroughs) handleCancel(w http.ResponseWriter, r *http.Request) {
	req, err := readWalkRequest(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	j := wt.job(req.Job)
	if j == nil {
		httpErr(w, http.StatusNotFound, errors.New("unknown job"))
		return
	}
	j.cancel()
	writeJSON(w, map[string]bool{"ok": true})
}

func (wt *walkthroughs) handleEvents(w http.ResponseWriter, r *http.Request) {
	j := wt.job(r.FormValue("job"))
	if j == nil {
		httpErr(w, http.StatusNotFound, errors.New("unknown job"))
		return
	}
	serveEvents(w, r, j)
}

// serveEvents streams a job's events, numbered by their id field. A reconnecting EventSource sends
// the last id it saw and gets only the events after it; once it has seen done it gets 204, which
// stops it reconnecting.
func serveEvents(w http.ResponseWriter, r *http.Request, j *walkJob) {
	last, _ := strconv.Atoi(r.Header.Get("Last-Event-ID"))
	next, events, done, changed := j.since(last)
	if done && len(events) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(w)
	ping := time.NewTicker(walkPing)
	defer ping.Stop()
	for {
		for _, ev := range events {
			next++
			fmt.Fprintf(w, "id: %d\ndata: %s\n\n", next, ev)
		}
		if err := rc.Flush(); err != nil || done {
			return
		}
		select {
		case <-changed:
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
		case <-r.Context().Done():
			return
		}
		next, events, done, changed = j.since(next)
	}
}

// ---- generating and asking ----

// walkRun is a run writing a walkthrough: the agent, the model and the effort it asks for ("" for the
// agent's own), the conversation it holds once its agent began one (claude's session, codex's
// thread), the project's directory, what it writes a walkthrough of and the fingerprint of that:
// of the change set it describes, or for a walkthrough of code of the code it tours.
type walkRun struct {
	agent, model, effort string
	sessionID            string
	root, fingerprint    string
	walkTarget
}

// answered finds the answer a walkthrough of code tours, of the question's conversation of the
// project's workspace target names (agents.answered); 404 where the agent routes are off.
func (wt *walkthroughs) answered(p *project, target walkTarget) (agentAnswered, int, error) {
	ag := agentsOf(wt.s)
	if ag == nil {
		return agentAnswered{}, http.StatusNotFound, errors.New("this server keeps no conversations to walk through")
	}
	return ag.answered(target.Conversation, target.Answer, p.cfg.Path)
}

// generate has the agent write a walkthrough of the project's change set, or for a walkthrough of
// code of what qa's answer is about, and completes it. A new generation leaves no run to finish.
func (wt *walkthroughs) generate(ctx context.Context, j *walkJob, p *project, run walkRun, qa *agentAnswered) walkEvent {
	wt.mu.Lock()
	delete(wt.unfinished, p.cfg.ID)
	wt.mu.Unlock()
	run.root = p.cfg.Path
	if qa != nil {
		j.status("Reading the workspace")
	} else {
		j.status("Collecting the changes")
	}
	pc, err := wt.changes(ctx, p)
	if err != nil {
		return walkFailed(err)
	}
	run.fingerprint = walkFingerprint(pc)
	wt.saw(p, run.fingerprint)
	if run.agent == agentClaude {
		run.sessionID = newUUID()
	}
	prompt, started := walkGeneratePrompt(ctx, run.root, pc), walkAgentName(run.agent)+" is reading the changes"
	if qa != nil {
		prompt, started = walkCodePrompt(*qa, pc.Repos), walkAgentName(run.agent)+" is reading the code"
	}
	res, err := wt.turn(ctx, j, walkTurn{walkRun: run, prompt: prompt, timeout: wt.generateTimeout, started: started})
	if err != nil {
		return wt.cutOff(p, run, res, err)
	}
	return wt.complete(ctx, j, p, run, res)
}

// finish has a run that was cut off at its time limit write its walkthrough now from what it read,
// in its conversation, within finishTimeout, and completes it as generate does.
func (wt *walkthroughs) finish(ctx context.Context, j *walkJob, p *project, run walkRun) walkEvent {
	name := walkAgentName(run.agent)
	j.status("Asking " + name + " to finish from what it read")
	res, err := wt.turn(ctx, j, walkTurn{walkRun: run, resume: true, prompt: walkFinishPrompt, timeout: wt.finishTimeout,
		started: name + " is writing the walkthrough"})
	if err != nil {
		return wt.cutOff(p, run, res, err)
	}
	return wt.complete(ctx, j, p, run, res)
}

// complete checks the walkthrough in a turn's answer, has the agent fix the steps that fail, drops
// those failing again, and saves it, leaving no run to finish.
func (wt *walkthroughs) complete(ctx context.Context, j *walkJob, p *project, run walkRun, res walkResult) walkEvent {
	name := walkAgentName(run.agent)
	run.sessionID = cmp.Or(res.sessionID, run.sessionID)
	j.status("Checking the walkthrough")
	t, problems, err := walkCheck(run.root, p.cfg.ID, res.text)
	var dropped []string
	if err != nil || len(problems) > 0 {
		list := []string{}
		if err != nil {
			list = append(list, err.Error())
		}
		for _, pr := range problems {
			list = append(list, pr.text)
		}
		j.status("Asking " + name + " to fix: " + strings.Join(list, "; "))
		res, err = wt.turn(ctx, j, walkTurn{walkRun: run, resume: true, prompt: walkFixPrompt(list), timeout: wt.turnTimeout,
			started: name + " is fixing the walkthrough"})
		if err != nil {
			return wt.cutOff(p, run, res, err)
		}
		run.sessionID = cmp.Or(res.sessionID, run.sessionID)
		if t, problems, err = walkCheck(run.root, p.cfg.ID, res.text); err != nil {
			return walkFailed(err)
		}
		for _, pr := range problems {
			j.status("Dropped " + pr.text)
			dropped = append(dropped, pr.text)
		}
		if t.Steps = dropSteps(t.Steps, problems); len(t.Steps) == 0 {
			return walkFailed(errors.New("no step of the walkthrough is valid"))
		}
	}
	if run.Mode == walkModeCode {
		run.fingerprint = walkCodeFingerprint(run.root, t)
	}
	encoded := encodeTour(t)
	id, err := saveTour(wt.s.cfg, run.root, t, encoded)
	if err != nil {
		return walkFailed(fmt.Errorf("cannot save the walkthrough: %w", err))
	}
	generatedAt := time.Now().UTC()
	wt.metaMu.Lock()
	err = saveWalkMeta(wt.s.cfg, &walkMeta{Project: p.cfg.ID, Path: run.root, TourID: id, Tour: t, Encoded: encoded, GeneratedAt: generatedAt,
		Fingerprint: run.fingerprint, SessionID: run.sessionID, Agent: run.agent, Model: run.model, Effort: run.effort, Dropped: dropped,
		walkTarget: run.walkTarget})
	wt.metaMu.Unlock()
	if err != nil {
		return walkFailed(fmt.Errorf("cannot record the walkthrough: %w", err))
	}
	wt.mu.Lock()
	delete(wt.unfinished, p.cfg.ID)
	wt.mu.Unlock()
	j.status("Saved the walkthrough")
	return walkSucceeded(walkEvent{Tour: t, Encoded: encoded, SessionID: run.sessionID, GeneratedAt: &generatedAt})
}

// cutOff ends a run whose turn failed. A turn cut off at its time limit, its conversation begun,
// leaves the run for finish to resume; a run left so stays until its agent lost the conversation.
// The done event says whether finish can resume one.
func (wt *walkthroughs) cutOff(p *project, run walkRun, res walkResult, err error) walkEvent {
	var late walkTimeout
	run.sessionID = cmp.Or(res.sessionID, run.sessionID)
	wt.mu.Lock()
	defer wt.mu.Unlock()
	switch {
	case errors.As(err, &late) && res.begun && walkConversation(run.agent, run.sessionID):
		wt.unfinished[p.cfg.ID] = run
	case agentLost(err):
		delete(wt.unfinished, p.cfg.ID)
	}
	done := walkFailed(err)
	_, done.Finishable = wt.unfinished[p.cfg.ID]
	return done
}

// ask has the agent answer a question, with its images, in the walkthrough's conversation.
func (wt *walkthroughs) ask(ctx context.Context, j *walkJob, p *project, run walkRun, question string, step *walkStep, images []agentImage) walkEvent {
	res, err := wt.turn(ctx, j, walkTurn{walkRun: run, resume: true, prompt: walkAskPrompt(question, step), images: images, timeout: wt.turnTimeout,
		started: walkAgentName(run.agent) + " is thinking"})
	if err != nil {
		return walkFailed(err)
	}
	wt.moveSession(p, run, res.sessionID)
	return walkSucceeded(walkEvent{Answer: res.text})
}

// moveSession records the conversation's new id when the agent continued it under one.
func (wt *walkthroughs) moveSession(p *project, run walkRun, to string) {
	if to == run.sessionID || !walkConversation(run.agent, to) {
		return
	}
	wt.metaMu.Lock()
	defer wt.metaMu.Unlock()
	if m := wt.meta(p, run.walkTarget); m != nil && m.SessionID == run.sessionID {
		m.SessionID = to
		if err := saveWalkMeta(wt.s.cfg, m); err != nil {
			slog.Warn("cannot record the walkthrough conversation", "project", p.cfg.ID, "error", err)
		}
	}
}

// walkAgentOf is the agent of a walkthrough's record: codex, else claude, which wrote those kept
// before codex could.
func walkAgentOf(s string) string {
	if s == agentCodex {
		return agentCodex
	}
	return agentClaude
}

// walkAgentName names an agent in a status: Claude or Codex.
func walkAgentName(agent string) string {
	if agent == agentCodex {
		return "Codex"
	}
	return "Claude"
}

// walkConversation reports whether id can name an agent's conversation: claude's session, a UUID,
// or codex's thread.
func walkConversation(agent, id string) bool {
	if agent == agentCodex {
		return codexThreadRe.MatchString(id)
	}
	return uuidRe.MatchString(id)
}

// walkCurrent is a project's walkthrough as GET /api/walkthrough/current reports it.
type walkCurrent struct {
	Tour        *tour     `json:"tour"`
	Encoded     string    `json:"encoded"`
	GeneratedAt time.Time `json:"generatedAt"`
	Fingerprint string    `json:"fingerprint"`
	Stale       bool      `json:"stale"` // the change set moved on since, or a walkthrough of code's steps' files changed
	SessionID   string    `json:"sessionId"`
	Agent       string    `json:"agent"`             // that wrote it: claude or codex
	Model       string    `json:"model,omitempty"`   // the model it asked for; "" for the agent's own
	Effort      string    `json:"effort,omitempty"`  // likewise
	Dropped     []string  `json:"dropped,omitempty"` // the steps the check left out, see walkMeta
	walkTarget            // a walkthrough of code's mode, conversation, answer and topic
	// the generation running for the project, as its job names it (walkJob.ref), for GET current
	Running map[string]string `json:"running,omitempty"`
}

// current is the project's walkthrough of target, nil when it has none: stale once its change set
// moved on, or for a walkthrough of code once one of its steps' files changed.
func (wt *walkthroughs) current(ctx context.Context, p *project, target walkTarget) (*walkCurrent, error) {
	m := wt.meta(p, target)
	if m == nil {
		return nil, nil
	}
	fingerprint := ""
	if m.Mode == walkModeCode {
		fingerprint = walkCodeFingerprint(p.cfg.Path, m.Tour)
	} else {
		pc, err := wt.changes(ctx, p)
		if err != nil {
			return nil, err
		}
		fingerprint = walkFingerprint(pc)
		wt.saw(p, fingerprint)
	}
	return &walkCurrent{Tour: m.Tour, Encoded: m.Encoded, GeneratedAt: m.GeneratedAt, Fingerprint: m.Fingerprint,
		Stale: fingerprint != m.Fingerprint, SessionID: m.SessionID, Agent: walkAgentOf(m.Agent), Model: m.Model, Effort: m.Effort,
		Dropped: m.Dropped, walkTarget: m.walkTarget}, nil
}

// meta is the project's record of its walkthrough of target, nil when there is none for its
// directory.
func (wt *walkthroughs) meta(p *project, target walkTarget) *walkMeta {
	m, err := loadWalkMeta(wt.s.cfg, p.cfg.ID, p.cfg.Path, target)
	if err != nil || m.Path != p.cfg.Path || m.Tour == nil || m.Encoded == "" || !m.walkTarget.same(target) {
		return nil
	}
	return m
}

// changes is the project's change set against its default bases. It waits for the project's first
// index, which finds its repos: before that the change set is empty.
func (wt *walkthroughs) changes(ctx context.Context, p *project) (*projectChanges, error) {
	p.startIndexing()
	giveUp := time.After(walkIndexWait)
	for {
		state, version, _ := p.status()
		if version > 0 {
			return p.changes(""), nil
		}
		if msg, failed := strings.CutPrefix(state, "error: "); failed {
			return nil, fmt.Errorf("%s: %s", p.cfg.Path, msg)
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-giveUp:
			return nil, fmt.Errorf("%s is still being indexed", p.cfg.Name)
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// walkFingerprint identifies a change set by each changed file's path, status and content, and the
// paths of the deleted files: editing a changed file, or a file joining or leaving the set, changes
// it, and committing does not.
func walkFingerprint(pc *projectChanges) string {
	h := sha256.New()
	for _, f := range pc.Files {
		_, content := untrackedLines(f.Path)
		fmt.Fprintf(h, "%s\x00%s\x00%s\n", f.Rel, f.Status, content)
	}
	for _, d := range pc.Deleted {
		fmt.Fprintf(h, "%s\x00D\n", d.Rel)
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// walkCodeFingerprint identifies the code a walkthrough of code tours by each of its steps' files,
// once, its path and content: editing one, or its going, changes it, and the rest of the workspace
// does not.
func walkCodeFingerprint(root string, t *tour) string {
	files := map[string]bool{}
	for _, st := range t.Steps {
		files[st.File] = true
	}
	h := sha256.New()
	for _, f := range slices.Sorted(maps.Keys(files)) {
		path := f
		if !filepath.IsAbs(path) {
			path = filepath.Join(root, f)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			fmt.Fprintf(h, "%s\x00gone\n", f)
			continue
		}
		fmt.Fprintf(h, "%s\x00%d\x00", f, len(data))
		h.Write(data)
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

// ---- prompts ----

// walkGeneratePrompt asks for a walkthrough of a change set: its repos, its files and the diff
// against each repo's base, cut at walkMaxDiff. Without changes it asks for a tour of the code.
func walkGeneratePrompt(ctx context.Context, root string, pc *projectChanges) string {
	if len(pc.Files) == 0 && len(pc.Deleted) == 0 {
		return "Write a walkthrough of this workspace for someone new to it: how the code is organised and how its main flow works. It has no changes against its base."
	}
	changed := map[string]bool{}
	for _, f := range pc.Files {
		changed[f.Repo] = true
	}
	for _, d := range pc.Deleted {
		changed[d.Repo] = true
	}
	var b strings.Builder
	b.WriteString("Write a walkthrough of the changes in this workspace for a reviewer who hasn't seen them: what changed, how it works and how the pieces fit together.\n\nRepos with changes:\n")
	var repos []repoInfo
	for _, r := range pc.Repos {
		if changed[r.Path] {
			repos = append(repos, r)
			fmt.Fprintf(&b, "- %s: branch %s, compared with %s\n", cmp.Or(r.Path, "."), cmp.Or(r.Branch, "?"), r.Base)
		}
	}
	b.WriteString("\nChanged files:\n")
	for i, f := range pc.Files {
		if i == walkMaxFiles {
			fmt.Fprintf(&b, "- and %d more\n", len(pc.Files)-i)
			break
		}
		state := "modified"
		switch {
		case f.Untracked:
			state = "new, not in git yet"
		case f.Status == "A":
			state = "added"
		}
		fmt.Fprintf(&b, "- %s (%s)\n", f.Rel, state)
	}
	for i, d := range pc.Deleted {
		if i == walkMaxFiles {
			fmt.Fprintf(&b, "- and %d more deleted\n", len(pc.Deleted)-i)
			break
		}
		fmt.Fprintf(&b, "- %s (deleted)\n", d.Rel)
	}
	diff, cut := walkDiff(ctx, root, repos)
	b.WriteString("\nThe diff of each repo against its base is below, with paths from the workspace root. Files not in git yet are not in it: read them. " +
		"Read the changed files for their current line numbers and the code around the changes.\n\n<diff>\n")
	b.WriteString(diff)
	if cut {
		b.WriteString("\n[The diff is cut here: read the remaining changed files.]\n")
	}
	b.WriteString("</diff>\n")
	return b.String()
}

// walkCodePrompt asks for a walkthrough of the code an answer is about (qa): the workspace's repos,
// the conversation before the question, its latest walkMaxEarlier bytes, the question and the
// answer, cut at walkMaxAnswer; no diff, as nothing changed.
func walkCodePrompt(qa agentAnswered, repos []repoInfo) string {
	var b strings.Builder
	b.WriteString("Write a walkthrough of the code that answers the question below, for someone learning how it works. Nothing changed: " +
		"tour the code as it is now, in the order that teaches the answer, across the repos it crosses.\n\n")
	if len(repos) > 0 {
		b.WriteString("Repos, each a folder of the workspace root:\n")
		for _, r := range repos {
			fmt.Fprintf(&b, "- %s: at %s\n", cmp.Or(r.Path, "."), cmp.Or(r.Branch, "?"))
		}
		b.WriteString("\n")
	}
	if earlier := walkEarlier(qa.earlier); earlier != "" {
		b.WriteString("Earlier in the conversation:\n<earlier>\n" + earlier + "</earlier>\n\n")
	}
	answer, _ := clipBytes(strings.TrimSpace(qa.answer.Text), walkMaxAnswer)
	b.WriteString("The question:\n<question>\n" + cmp.Or(strings.TrimSpace(qa.question.Text), walkImagesOnly) + "\n</question>\n\n" +
		"The answer it got, whose links name the code to start from (read the files: its line numbers may be off):\n<answer>\n" + answer + "\n</answer>\n")
	return strings.ReplaceAll(b.String(), "\x00", "") // the prompt is an argument, which can't hold NUL
}

// walkEarlier is a conversation's questions and answers before the one a walkthrough of code tours,
// each on its lines, the latest that fit in walkMaxEarlier bytes.
func walkEarlier(msgs []agentMessage) string {
	var parts []string
	size := 0
	for i := len(msgs) - 1; i >= 0; i-- {
		who := "The user asked: "
		if msgs[i].Role == agentAnswer {
			who = "The answer: "
		}
		part := who + strings.TrimSpace(msgs[i].Text) + "\n"
		if size+len(part) > walkMaxEarlier {
			break
		}
		size += len(part)
		parts = append(parts, part)
	}
	slices.Reverse(parts)
	return strings.Join(parts, "")
}

// walkDiff is the diff of each repo against its base, with paths from the project root, cut at the
// last line that fits in walkMaxDiff bytes: against the commit its changes were found against, or
// for a repo listed without one where it forked from the base it names. git runs without optional
// locks, as an agent may be working in the repo.
func walkDiff(ctx context.Context, root string, repos []repoInfo) (string, bool) {
	var b strings.Builder
	for _, r := range repos {
		dir := filepath.Join(root, r.Path)
		commit := r.commit
		if commit == "" {
			commit, _ = gitBase(dir, r.Base)
		}
		if commit == "" {
			continue
		}
		prefix := ""
		if r.Path != "" {
			prefix = filepath.ToSlash(r.Path) + "/"
		}
		out, err := gitRead(ctx, dir, "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv",
			"--no-renames", "-U3", "--src-prefix=a/"+prefix, "--dst-prefix=b/"+prefix, commit)
		if err != nil || out == "" {
			continue
		}
		b.WriteString(strings.ReplaceAll(out, "\x00", "") + "\n") // the prompt is an argument, which can't hold NUL
		if b.Len() > walkMaxDiff {
			cut := b.String()[:walkMaxDiff]
			return cut[:strings.LastIndexByte(cut, '\n')+1], true
		}
	}
	return b.String(), false
}

func walkFixPrompt(problems []string) string {
	return "The walkthrough JSON has problems:\n- " + strings.Join(problems, "\n- ") +
		"\n\nFix them, reading the files again for the right paths and line numbers. Then end your answer with the complete corrected walkthrough JSON in one fenced json block."
}

func walkAskPrompt(question string, step *walkStep) string {
	var b strings.Builder
	b.WriteString("The reviewer asks about the walkthrough")
	if step != nil {
		loc := step.File
		if step.Lines != "" {
			loc += ":" + step.Lines
		}
		fmt.Fprintf(&b, ", looking at step %d %q (%s)", step.Index+1, step.Title, loc)
	}
	b.WriteString(":\n\n" + cmp.Or(question, agentImagesOnly) + "\n\nAnswer briefly in Markdown, reading the code if you need to. Link code as [name](path/to/file.go:42) or " +
		"[name](path/to/file.go:40-52), with paths from the workspace root. This is a question: write no walkthrough JSON.")
	return b.String()
}

// ---- checking ----

// walkProblem is a step that failed its check.
type walkProblem struct {
	step int
	text string
}

// walkCheck takes the walkthrough out of Claude's answer and checks its steps as `workbench tour`
// does, making their files relative to the project root. An error means there is no walkthrough to
// check.
func walkCheck(root, projectID, answer string) (*tour, []walkProblem, error) {
	at, ok := walkTourAt(answer)
	if !ok {
		return nil, nil, errors.New("the answer has no walkthrough JSON")
	}
	var t tour
	dec := json.NewDecoder(strings.NewReader(answer[at:]))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&t); err != nil {
		return nil, nil, fmt.Errorf("invalid walkthrough JSON: %w", err)
	}
	if len(t.Steps) == 0 {
		return nil, nil, errors.New("the walkthrough has no steps")
	}
	t.Title = cmp.Or(strings.TrimSpace(t.Title), "Walkthrough")
	t.Project = projectID
	var problems []walkProblem
	for i := range t.Steps {
		st := &t.Steps[i]
		msg := checkStep(root, st)
		if msg == "" && (filepath.IsAbs(st.File) || st.File == ".." || strings.HasPrefix(st.File, "../")) {
			msg = st.File + " is outside the workspace"
		}
		if msg != "" {
			problems = append(problems, walkProblem{i, fmt.Sprintf("step %d (%s): %s", i+1, st.Title, msg)})
		}
	}
	return &t, problems, nil
}

// walkTourAt is where the walkthrough JSON starts in an answer: in the last fenced json block that
// holds one, else at the answer's first '{'. A decoder reads it from there and stops at its end, so
// backticks in its notes and text after it do no harm.
func walkTourAt(answer string) (int, bool) {
	var starts []int
	for _, m := range walkFenceRe.FindAllStringIndex(answer, -1) {
		starts = append([]int{m[1]}, starts...)
	}
	if i := strings.IndexByte(answer, '{'); i >= 0 {
		starts = append(starts, i)
	}
	for _, at := range starts {
		var probe struct {
			Steps []json.RawMessage `json:"steps"`
		}
		if json.NewDecoder(strings.NewReader(answer[at:])).Decode(&probe) == nil && len(probe.Steps) > 0 {
			return at, true
		}
	}
	if len(starts) == 0 {
		return 0, false
	}
	return starts[0], true
}

func dropSteps(steps []tourStep, problems []walkProblem) []tourStep {
	bad := map[int]bool{}
	for _, pr := range problems {
		bad[pr.step] = true
	}
	var kept []tourStep
	for i, st := range steps {
		if !bad[i] {
			kept = append(kept, st)
		}
	}
	return kept
}

// ---- running the agent ----

// walkTurn is one turn of a run, with claude -p or codex exec: the first of its conversation, or
// with resume the next, its prompt with the images of a question.
type walkTurn struct {
	walkRun
	resume  bool
	prompt  string
	images  []agentImage
	timeout time.Duration
	started string // the status once the agent is up
	noShell bool   // a PR space's turn, or a walkthrough of code's: claude's tools are walkPRAllowed
	// What claude's turn loads (agentplugins.go): the plugins of agent_plugins, and the file of the
	// settings it forwards ("" for none).
	plugins  []agentPlugin
	settings string
}

// walkResult is how a turn ended: the conversation's id and the final answer, and what claude's
// result line said of the run: its price in US dollars, how long it took and how many turns it
// took (codex reports none of them). begun is set once the agent started the conversation, also for
// a turn that failed after: the next turn resumes it.
type walkResult struct {
	sessionID, text string
	begun           bool
	costUSD         float64
	durationMs      int64
	turns           int
}

// walkTimeout is the error of a turn its time limit cut off: "claude did not finish within 20m0s".
type walkTimeout struct {
	agent string
	limit time.Duration
}

func (e walkTimeout) Error() string {
	return fmt.Sprintf("%s did not finish within %s", e.agent, e.limit)
}

// walkArgs is claude's command line for a turn: print mode streaming JSON with partial messages,
// restricted, read-only tools (no shell in a PR space, nor for a walkthrough of code, but for the
// reads of Jira and GitHub through the gate) and the plugins (walkKit), no permission prompts, the
// run's model, effort and settings, and claude's walkthrough rules of its mode (walkClaudeRules). The
// model and effort go before the lists of folders and tools, which would take them for theirs, and the
// prompt last as claudePrompt puts it.
func walkArgs(cfg *config, t walkTurn) []string {
	session := "--session-id"
	if t.resume {
		session = "--resume"
	}
	k := walkKit(cfg, t.noShell, t.plugins)
	args := append([]string{"-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", session, t.sessionID},
		k.permissions("--permission-mode", "dontAsk")...)
	if t.model != "" {
		args = append(args, "--model", t.model)
	}
	args = append(append(args, agentEffortArgs(t.effort, t.settings)...), k.pluginArgs()...)
	args = append(append(args, "--allowedTools"), k.allowed...)
	args = append(append(args, "--disallowedTools"), k.denied...)
	return claudePrompt(append(args, "--append-system-prompt", walkClaudeRules(cfg, t.Mode, t.noShell, k)), t.prompt, len(t.images) > 0)
}

// walkKit is what a walkthrough's claude may use: reading, searching and git's reads (walkAllowed), or
// without a shell (noShell) reading and searching alone (walkPRAllowed, walkPRDenied); the reads of
// Jira and GitHub through the gate while either is on, which bring the shell for the gate alone; and
// the plugins.
func walkKit(cfg *config, noShell bool, plugins []agentPlugin) agentKit {
	if noShell {
		return agentKitOf(walkPRAllowed, walkPRAllowed, walkPRDenied, agentGateRules(cfg), plugins)
	}
	return agentKitOf([]string{"Read", "Grep", "Glob", "Bash"}, walkAllowed, walkDenied, agentGateRules(cfg), plugins)
}

// walkClaudeRules are claude's walkthrough rules of mode (walkSystemPromptOf, which codex gets as
// they are), with what else its kit lets it read: Jira and GitHub through the gate while either is on
// (agentGateText), and the plugins (agentPluginsText).
func walkClaudeRules(cfg *config, mode string, noShell bool, k agentKit) string {
	rules := walkSystemPromptOf(cfg, mode)
	before, nothingElse := walkGitReads, "anything else"
	if noShell {
		before, nothingElse = "", "any other command: no git"
	}
	if gate := agentGateText(agentReachOf(cfg), before, nothingElse); gate != "" {
		rules += "\n\nBesides reading the code, you may " + agentFill(cfg, gate)
	}
	if text := agentPluginsText(k); text != "" {
		rules += "\n\n" + text
	}
	return rules
}

// walkGitReads are the commands of walkAllowed as walkClaudeRules names them.
const walkGitReads = "git diff, git log, git show, git status, git merge-base and git rev-parse, which only look"

// turn runs a turn in the project's directory with the run's agent, claude without a shell in a PR
// space and for a walkthrough of code, which only reads. A conversation it resumed has begun,
// however the turn ended.
func (wt *walkthroughs) turn(ctx context.Context, j *walkJob, t walkTurn) (walkResult, error) {
	var res walkResult
	var err error
	if t.agent == agentCodex {
		res, err = wt.codex(ctx, j, t)
	} else {
		t.noShell = askspacePR(wt.s.cfg.spacesDir(), t.root) || t.Mode == walkModeCode
		res, err = wt.claude(ctx, j, t)
	}
	res.begun = res.begun || t.resume
	return res, err
}

// claude runs a turn with claude -p, walkthroughCmd in its place, its images read again and sent on
// stdin with the prompt, restricted with the plugins and the settings agentplugins.go gives it.
func (wt *walkthroughs) claude(ctx context.Context, j *walkJob, t walkTurn) (walkResult, error) {
	cfg := wt.s.cfg
	stdin, err := agentClaudeInput(cfg, t.prompt, t.images)
	if err != nil {
		return walkResult{}, err
	}
	t.plugins, t.settings = agentReachLoad(cfg, wt.env, t.effort)
	return runClaude(ctx, j, claudeRun{argv: slices.Concat(wt.launch, cfg.walkthroughCmd(), walkArgs(cfg, t)), dir: t.root,
		env: agentTurnEnv(wt.env, cfg.path), timeout: t.timeout, started: t.started, sessionID: t.sessionID, stdin: stdin})
}

// codex runs a turn as the agent's Codex turns run: codex exec in its read-only sandbox, codex_cmd
// in its place, the walkthrough rules of its mode as developer instructions, the images attached and
// every MCP server of its config turned off, so not while they cannot be listed; a walkthrough of
// code's searches no web either (codexOffline). Its answer is codex's last message.
func (wt *walkthroughs) codex(ctx context.Context, j *walkJob, t walkTurn) (walkResult, error) {
	images, err := agentImagePaths(wt.s.cfg, t.images)
	if err != nil {
		return walkResult{}, err
	}
	codex := wt.s.cfg.codexCmd()
	off, err := codexMCPServers(ctx, wt.launch, codex, t.root, wt.env)
	if err != nil {
		return walkResult{}, fmt.Errorf("%w; Codex does not run while its MCP servers cannot be turned off", err)
	}
	thread := ""
	if t.resume {
		thread = t.sessionID
	}
	var settings []string
	if t.Mode == walkModeCode {
		settings = codexOffline
	}
	argv := slices.Concat(wt.launch, codex, codexArgs(codexReadOnly, t.model, t.effort, walkSystemPromptOf(wt.s.cfg, t.Mode), t.root, thread, t.prompt, off, images, settings...))
	return runCodex(ctx, j, claudeRun{argv: argv, dir: t.root, env: wt.env, timeout: t.timeout, started: t.started, sessionID: thread})
}

// claudeRun is one run of claude -p: its whole command line, where and with what environment it
// runs, how long it may take, the status once it is up, the conversation it runs in, and what it
// reads on stdin (nil for nothing).
type claudeRun struct {
	argv, env []string
	dir       string
	timeout   time.Duration
	started   string
	sessionID string
	stdin     []byte
}

// claudePrompt ends claude's command line with how the turn's prompt goes in: after --, so that no
// list of tools before it takes the prompt for one of its own; or, for a turn with images, on stdin
// with them (claudeInput), the prompt then nowhere in the command line.
func claudePrompt(args []string, prompt string, images bool) []string {
	if images {
		return append(args, "--input-format", "stream-json")
	}
	return append(args, "--", prompt)
}

// claudeImage is an image a turn sends claude: its type and its bytes.
type claudeImage struct {
	mediaType string
	data      []byte
}

// claudeInputLine is the line claude -p --input-format stream-json reads on stdin: a user message, as
// the Agent SDK sends one.
type claudeInputLine struct {
	Type            string             `json:"type"`
	Message         claudeInputMessage `json:"message"`
	ParentToolUseID *string            `json:"parent_tool_use_id"`
	SessionID       string             `json:"session_id"`
}

// claudeInputMessage is a message of the line: its role, the user's, and its blocks.
type claudeInputMessage struct {
	Role    string             `json:"role"`
	Content []claudeInputBlock `json:"content"`
}

// claudeInputBlock is a block of a user message: an image, or text.
type claudeInputBlock struct {
	Type   string             `json:"type"`
	Source *claudeImageSource `json:"source,omitempty"`
	Text   string             `json:"text,omitempty"`
}

// claudeImageSource is an image block's image, in base64.
type claudeImageSource struct {
	Type      string `json:"type"`
	MediaType string `json:"media_type"`
	Data      string `json:"data"`
}

// claudeInput is what a turn with images sends claude on stdin: one user message on a line, the
// images as base64 blocks first, then the prompt.
func claudeInput(prompt string, images []claudeImage) ([]byte, error) {
	msg := claudeInputMessage{Role: "user"}
	for _, img := range images {
		msg.Content = append(msg.Content, claudeInputBlock{Type: "image",
			Source: &claudeImageSource{Type: "base64", MediaType: img.mediaType, Data: base64.StdEncoding.EncodeToString(img.data)}})
	}
	msg.Content = append(msg.Content, claudeInputBlock{Type: "text", Text: prompt})
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(claudeInputLine{Type: "user", Message: msg}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// runClaude runs claude in a process group of its own that cancelling the job or the timeout stops
// as a whole, and streams its progress into the job. A failed run still says whether claude began
// the conversation, and under which id.
func runClaude(ctx context.Context, j *walkJob, c claudeRun) (walkResult, error) {
	runCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, c.argv[0], c.argv[1:]...)
	cmd.Dir, cmd.Env = c.dir, c.env
	if c.stdin != nil {
		cmd.Stdin = bytes.NewReader(c.stdin)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM); errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return nil
	}
	cmd.WaitDelay = 5 * time.Second
	st := &walkStream{job: j, root: c.dir, started: c.started, sessionID: c.sessionID, deltas: map[string]bool{}, tools: map[string]bool{}}
	stdout, stderr := &lineWriter{line: st.line}, &tailWriter{}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	j.status("Starting Claude")
	err := cmd.Run()
	stdout.flush()
	res := st.result
	failed := walkResult{sessionID: st.sessionID, begun: st.begun || res != nil}
	if res != nil {
		failed.costUSD, failed.durationMs, failed.turns = res.TotalCostUSD, res.DurationMs, res.NumTurns
	}
	switch {
	case ctx.Err() != nil:
		return failed, errWalkCancelled
	case runCtx.Err() != nil:
		return failed, walkTimeout{"claude", c.timeout}
	case res == nil:
		msg := "claude ended without an answer"
		if err != nil {
			msg += " (" + err.Error() + ")"
		}
		if tail := stderr.String(); tail != "" {
			msg += ": " + tail
		}
		return failed, errors.New(msg)
	case res.IsError || res.Subtype != "" && res.Subtype != "success":
		return failed, fmt.Errorf("claude failed: %s", cmp.Or(textSnippet(res.Result), res.Subtype, "error"))
	}
	return walkResult{sessionID: cmp.Or(res.SessionID, st.sessionID), text: res.Result, begun: true, costUSD: res.TotalCostUSD,
		durationMs: res.DurationMs, turns: res.NumTurns}, nil
}

// streamLine is a line of claude's stream-json output, as far as walkStream reads it. The result
// line also tells what the run cost, how long it took and its turns.
type streamLine struct {
	Type            string          `json:"type"`
	Subtype         string          `json:"subtype"`
	SessionID       string          `json:"session_id"`
	ParentToolUseID *string         `json:"parent_tool_use_id"` // set on a subagent's messages
	Event           json.RawMessage `json:"event"`
	Message         json.RawMessage `json:"message"`
	Result          string          `json:"result"`
	IsError         bool            `json:"is_error"`
	TotalCostUSD    float64         `json:"total_cost_usd"`
	DurationMs      int64           `json:"duration_ms"`
	NumTurns        int             `json:"num_turns"`
}

// walkStream turns claude's stream-json output into job events: tool calls, and text as it streams
// in. It keeps the conversation's id and the final result.
type walkStream struct {
	job       *walkJob
	root      string
	started   string
	sessionID string
	begun     bool // claude reported the conversation started
	result    *streamLine
	message   string          // the assistant message streaming in
	deltas    map[string]bool // messages whose text came as deltas, not to be sent again whole
	tools     map[string]bool // tool calls sent
	wrote     bool            // text was sent
	textFrom  string          // the message the last text came from
}

// line reads one line. Anything before its first '{' is dropped: the login shell's terminal escapes
// can precede the first. A field of an unexpected type leaves the others read.
func (st *walkStream) line(raw []byte) {
	i := bytes.IndexByte(raw, '{')
	if i < 0 {
		return
	}
	var l streamLine
	if err := json.Unmarshal(raw[i:], &l); err != nil {
		var typeErr *json.UnmarshalTypeError
		if !errors.As(err, &typeErr) {
			return
		}
	}
	subagent := l.ParentToolUseID != nil && *l.ParentToolUseID != ""
	switch l.Type {
	case "system":
		if l.Subtype == "init" {
			st.sessionID, st.begun = cmp.Or(l.SessionID, st.sessionID), true
			st.job.status(st.started)
		}
	case "stream_event":
		if !subagent {
			st.streamEvent(l.Event)
		}
	case "assistant":
		st.assistant(l.Message, subagent)
	case "result":
		st.result = &l
	}
}

func (st *walkStream) streamEvent(raw json.RawMessage) {
	var ev struct {
		Type    string `json:"type"`
		Message struct {
			ID string `json:"id"`
		} `json:"message"`
		Delta struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"delta"`
	}
	if json.Unmarshal(raw, &ev) != nil {
		return
	}
	switch {
	case ev.Type == "message_start":
		st.message = ev.Message.ID
	case ev.Type == "content_block_delta" && ev.Delta.Type == "text_delta":
		st.deltas[st.message] = true
		st.text(st.message, ev.Delta.Text)
	}
}

// assistant reads a finished assistant message: its tool calls, and its text unless that streamed
// in already.
func (st *walkStream) assistant(raw json.RawMessage, subagent bool) {
	var m struct {
		ID      string `json:"id"`
		Content []struct {
			Type  string          `json:"type"`
			Text  string          `json:"text"`
			ID    string          `json:"id"`
			Name  string          `json:"name"`
			Input json.RawMessage `json:"input"`
		} `json:"content"`
	}
	if json.Unmarshal(raw, &m) != nil {
		return
	}
	for _, c := range m.Content {
		switch {
		case c.Type == "tool_use" && !st.tools[c.ID]:
			st.tools[c.ID] = true
			st.job.emit(toolEvent(st.root, c.Name, c.Input))
		case c.Type == "text" && !subagent && !st.deltas[m.ID]:
			st.text(m.ID, c.Text)
		}
	}
}

// text sends text, a blank line apart from the text of an earlier message.
func (st *walkStream) text(message, s string) {
	if s == "" {
		return
	}
	if st.wrote && message != st.textFrom {
		s = "\n\n" + s
	}
	st.wrote, st.textFrom = true, message
	st.job.emit(walkEvent{Type: "text", Delta: s})
}

// toolEvent sums up a tool call for the progress list: its detail is the file read, the command run,
// the pattern searched for, the skill loaded or what an MCP tool is asked (mcpDetail), and a search
// also tells where it looked, from the workspace root (not for the root itself), and its glob.
func toolEvent(root, name string, input json.RawMessage) walkEvent {
	ev := walkEvent{Type: "tool", Name: name}
	if strings.HasPrefix(name, "mcp__") {
		ev.Detail = textSnippet(mcpDetail(input))
		return ev
	}
	var in struct {
		FilePath string `json:"file_path"`
		Command  string `json:"command"`
		Pattern  string `json:"pattern"`
		Path     string `json:"path"`
		Glob     string `json:"glob"`
		Skill    string `json:"skill"`
	}
	_ = json.Unmarshal(input, &in)
	rel := func(path string) string {
		if r, err := filepath.Rel(root, path); err == nil && !strings.HasPrefix(r, "..") {
			return r
		}
		return path
	}
	switch {
	case name == "Skill": // the skill's name, which some versions of Claude Code call its command
		ev.Detail = textSnippet(cmp.Or(in.Skill, in.Command))
	case in.FilePath != "":
		ev.Detail = textSnippet(rel(in.FilePath))
	case in.Command != "":
		ev.Detail = textSnippet(in.Command)
	default:
		ev.Detail, ev.Glob = textSnippet(in.Pattern), textSnippet(in.Glob)
		if dir := filepath.Clean(rel(in.Path)); dir != "." {
			ev.Path = textSnippet(dir)
		}
	}
	return ev
}

// mcpFields are the fields of an MCP tool's input that tell best what a call asks, the most telling
// first; web/wtutil.js picks by the same.
var mcpFields = []string{"query", "jql", "sql", "q", "key", "id", "number", "repo", "path"}

// mcpShort is the most runes of a value that mcpDetail takes for want of mcpFields.
const mcpShort = 80

// mcpDetail is what an MCP tool's call asks, out of its input: the first of mcpFields it gives a
// string or a number, else the first short one in the input's order; "" for none. Objects, lists,
// booleans and empty strings say nothing.
func mcpDetail(input json.RawMessage) string {
	dec := json.NewDecoder(bytes.NewReader(input))
	dec.UseNumber()
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return ""
	}
	fields, first := map[string]string{}, ""
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			break
		}
		var v any
		if dec.Decode(&v) != nil {
			break
		}
		var s string
		switch v := v.(type) {
		case string:
			s = strings.TrimSpace(v)
		case json.Number:
			s = v.String()
		}
		if s == "" {
			continue
		}
		key, _ := t.(string)
		fields[key] = s
		if first == "" && utf8.RuneCountInString(s) <= mcpShort {
			first = s
		}
	}
	for _, k := range mcpFields {
		if s, ok := fields[k]; ok {
			return s
		}
	}
	return first
}

// lineWriter calls line with each line written to it, without the newline.
type lineWriter struct {
	buf  []byte
	line func([]byte)
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.buf = append(w.buf, p...)
	start := 0
	for {
		i := bytes.IndexByte(w.buf[start:], '\n')
		if i < 0 {
			break
		}
		w.line(w.buf[start : start+i])
		start += i + 1
	}
	w.buf = append(w.buf[:0], w.buf[start:]...)
	return len(p), nil
}

// flush passes on a last line that has no newline.
func (w *lineWriter) flush() {
	if len(w.buf) > 0 {
		w.line(w.buf)
		w.buf = nil
	}
}

// tailWriter keeps the end of what is written to it: claude's stderr, for error messages.
type tailWriter struct{ buf []byte }

func (t *tailWriter) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if len(t.buf) > 2*walkStderrTail {
		t.buf = append([]byte(nil), t.buf[len(t.buf)-walkStderrTail:]...)
	}
	return len(p), nil
}

// String is the last three lines written, without terminal escapes.
func (t *tailWriter) String() string {
	var lines []string
	for line := range strings.SplitSeq(walkEscapeRe.ReplaceAllString(string(t.buf), ""), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines[max(0, len(lines)-3):], " / ")
}
