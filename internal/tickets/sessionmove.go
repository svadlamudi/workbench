//go:build darwin || linux

package tickets

import (
	"bufio"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/askspace"
	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

// Moving a Claude conversation into a ticket's workspace, and making a workspace for a conversation
// of no ticket. Claude Code's /cd <path> moves a conversation to another working directory: typed
// into its claude, it is the one way Workbench moves a conversation. Workbench never moves, copies
// or edits a transcript itself, as a claude running on it would go on writing the old file and split
// the history.
//   - POST /api/sessions/move {id, ticket, cols?, rows?} types /cd <spaces_dir>/<KEY> into the
//     claude on conversation id: at once into one idle in a terminal of Workbench's; into one whose
//     claude exited, or that runs in no terminal any more, once it is resumed (from the directory it
//     lives in) and went idle. Its terminal is then tagged with the ticket and the workspace. A
//     claude that works or waits for an answer is never typed into, nor is one outside Workbench's
//     terminals: the answer says what to type there.
//   - GET /api/sessions/workspace?id=&cwd= is what Create Workspace starts from: the directory the
//     conversation lives in, its repo and branch, the main clones (clones_dir, none without it) and
//     the conversation's first prompt.
//   - POST /api/sessions/workspace {id, ticket? | title, repos, base?, cols?, rows?} gives the
//     conversation a ticket and a workspace: the ledger entry (`ticket start KEY`, with the title
//     from Jira when known, or a new no-ticket item, brief and all, as POST /api/sessions/local makes
//     one), `ticket space KEY REPO... [--base REF]`, `ticket start KEY --session ID`, then the move
//     into the new space. The CLI commands run under the CLI lock, the move after it.

const (
	maxRepos    = 20       // repos a workspace is made with at once
	maxFormBody = 64 << 10 // Create Workspace's request
)

// baseRefRe is the refs `ticket space --base` takes here: a branch name or a remote's branch.
var baseRefRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$`)

// How POST /api/sessions/move reached the conversation's claude.
const (
	moveTyped   = "typed"   // typed into its idle claude
	moveResumed = "resumed" // resumed first, in its pane or in a new terminal of the workspace
)

// moveResult is what a move did.
type moveResult struct {
	Name      string `json:"name"` // the tmux session the conversation runs in
	Mode      string `json:"mode"`
	Workspace string `json:"workspace"` // where it moved to
	Command   string `json:"command"`   // what was typed
}

// moveConflict is why a conversation cannot be moved now.
type moveConflict struct {
	Reason  string `json:"error"` // busy, waiting, external, exited, timeout, no-conversation, no-directory, or error in Create Workspace's answer
	Detail  string `json:"detail,omitempty"`
	Name    string `json:"name,omitempty"`    // the tmux session it runs in
	Command string `json:"command,omitempty"` // what to type into it yourself
}

// handleMove is POST /api/sessions/move {id, ticket, cols?, rows?}: the conversation moves into the
// ticket's workspace, which must exist. It answers {name, mode, workspace, command}, or 409 {error,
// detail, name?, command?} when its claude cannot take /cd now.
func (o *TicketOps) handleMove(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	id := v.Get("id")
	if !terminal.UUIDRe.MatchString(id) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id))
		return
	}
	key, ok := terminal.ParseTicketKey(v.Get("ticket"))
	if !ok {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("not a ticket key, Jira link or nt- key: %q", v.Get("ticket")))
		return
	}
	workspace := filepath.Join(o.S.Cfg.EffectiveSpacesDir(), key)
	if !fsx.IsDir(workspace) {
		httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("%s has no workspace: %s is not a directory", key, o.Tilde(workspace)))
		return
	}
	if err := o.Term.Ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := terminal.TermSize(v.Get("cols"), v.Get("rows"))
	res, conflict, err := o.moveFor(context.WithoutCancel(r.Context()), id, key, workspace, cols, rows)
	switch {
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
	case conflict != nil:
		httpx.WriteJSONCode(w, http.StatusConflict, conflict)
	default:
		httpx.WriteJSON(w, res)
	}
}

// moveFor moves a conversation of the ticket holding the ticket's submit slot, so that no submit
// types into its claude, and no close-out kills its terminal, meanwhile.
func (o *TicketOps) moveFor(ctx context.Context, id, key, workspace string, cols, rows int) (moveResult, *moveConflict, error) {
	if held, free := o.ClaimSubmit(key, "a conversation of "+key+" is being moved into its workspace"); !free {
		return moveResult{}, &moveConflict{Reason: "busy", Detail: held}, nil
	}
	defer o.ReleaseSubmit(key)
	return o.move(ctx, id, key, workspace, cols, rows)
}

// move types /cd <workspace> into the claude on conversation id: into its live pane once its claude
// is idle, else into the claude resumed for it, in its dead pane or in a new terminal of the ticket.
// The terminal then belongs to the ticket's workspace.
func (o *TicketOps) move(ctx context.Context, id, key, workspace string, cols, rows int) (moveResult, *moveConflict, error) {
	command := "/cd " + workspace
	res := moveResult{Mode: moveTyped, Workspace: workspace, Command: command}
	panes, err := o.Panes()
	if err != nil {
		return res, nil, err
	}
	var reg terminal.ClaudeRegistry
	procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now())
	pane := conversationPane(panes, procs, id, reg.Parent)
	if pane != nil && !pane.Dead {
		res.Name = pane.Session
		if c := typeable(pane, tickettool.PaneProc(procs, pane, reg.Parent), command); c != nil {
			return res, c, nil
		}
		return res, nil, o.typeMove(res.Name, key, workspace, command)
	}
	// A claude running it outside the terminals, a dead pane here or not: resuming it here would put
	// a second claude on the conversation.
	if p := outsideProc(procs, panes, id, reg.Parent); p != nil {
		detail := fmt.Sprintf("claude (pid %d) runs it outside Workbench's terminals, in %s: nothing can be typed into it from here", p.PID, o.Tilde(p.CWD))
		return res, &moveConflict{Reason: "external", Detail: detail, Command: command}, nil
	}
	res.Mode = moveResumed
	o.Term.Mu.Lock()
	if pane != nil {
		res.Name = pane.Session
		code, err := o.Term.ResumePane(pane.Session)
		o.Term.Mu.Unlock()
		if err != nil {
			c, err := resumeFailure(code, err, res.Name)
			return res, c, err
		}
	} else {
		r, code, err := o.Term.ResumeConversation(terminal.Resume{ID: id, Ticket: key}, cols, rows)
		o.Term.Mu.Unlock()
		if err != nil {
			c, err := resumeFailure(code, err, "")
			return res, c, err
		}
		res.Name = r.Name
	}
	if c := o.waitIdle(ctx, res.Name, command); c != nil {
		return res, c, nil
	}
	return res, nil, o.typeMove(res.Name, key, workspace, command)
}

// typeMove types the /cd into the claude of session name, then tags the session with the ticket and
// its workspace, which shows it from then on.
func (o *TicketOps) typeMove(name, key, workspace, command string) error {
	if err := o.TypePrompt(name, command); err != nil {
		return err
	}
	_, err := o.Term.Tmux.Run([]string{"set-option", "-t", terminal.TargetPane(name), "@cb_workspace", workspace},
		[]string{"set-option", "-t", terminal.TargetPane(name), "@cb_ticket", key})
	return err
}

// conversationPane is the pane of the terminals conversation id runs in, or ran in last: the pane of
// a live claude on it, else a claude pane tagged with it, a live one before a dead one.
func conversationPane(panes []board.TmuxPane, procs []ledger.ClaudeProc, id string, parent func(int) int) *board.TmuxPane {
	for i, pane := range terminal.JoinPanes(procs, panes, parent) {
		if pane != nil && procs[i].SessionID == id {
			return pane
		}
	}
	var dead *board.TmuxPane
	for _, p := range tickettool.PanesBySession(panes) {
		if terminal.PaneAgent(p) != keys.SessionClaude || p.ClaudeSession != id {
			continue
		}
		if !p.Dead {
			return p
		}
		dead = p
	}
	return dead
}

// outsideProc is a live claude on conversation id that no pane of the terminals runs.
func outsideProc(procs []ledger.ClaudeProc, panes []board.TmuxPane, id string, parent func(int) int) *ledger.ClaudeProc {
	for i, pane := range terminal.JoinPanes(procs, panes, parent) {
		if pane == nil && procs[i].SessionID == id {
			return &procs[i]
		}
	}
	return nil
}

// typeable says why the claude p of a live pane cannot take a typed command now: it has not
// registered yet, waits for an answer or works. nil when it is idle.
func typeable(pane *board.TmuxPane, p *ledger.ClaudeProc, command string) *moveConflict {
	c := &moveConflict{Name: pane.Session, Command: command}
	switch {
	case p == nil:
		c.Reason, c.Detail = "busy", "claude in "+pane.Session+" has not registered yet"
	case p.Status == terminal.ClaudeWaiting:
		c.Reason, c.Detail = "waiting", "claude in "+pane.Session+" waits for you: "+cmp.Or(p.WaitingFor, "it needs input")
	case p.Status != terminal.ClaudeIdle && p.Status != terminal.ClaudeShell:
		c.Reason, c.Detail = "busy", "claude in "+pane.Session+" is "+cmp.Or(p.Status, "working")+": typing would land in its turn"
	default:
		return nil
	}
	return c
}

// resumeFailure turns a resume that did not happen into the move's conflict when it says why, else
// into its error.
func resumeFailure(code int, err error, name string) (*moveConflict, error) {
	var refusal *terminal.ResumeRefusal
	var on *terminal.OnConversation
	switch {
	case errors.As(err, &refusal):
		return &moveConflict{Reason: refusal.Reason, Detail: refusal.Error(), Name: name}, nil
	case errors.As(err, &on):
		return &moveConflict{Reason: "busy", Detail: on.Error(), Name: on.Name}, nil
	case code == http.StatusBadRequest:
		return &moveConflict{Reason: terminal.NoDirectory, Detail: "cannot resume it here: " + err.Error(), Name: name}, nil
	case code == http.StatusConflict:
		return &moveConflict{Reason: "busy", Detail: err.Error(), Name: name}, nil
	}
	return nil, err
}

// waitIdle waits for the claude just resumed in session name to register and go idle, reading the
// registry every o.idlePoll for o.idleWait at most: nil once it is idle, else why /cd cannot be
// typed into it.
func (o *TicketOps) waitIdle(ctx context.Context, name, command string) *moveConflict {
	var reg terminal.ClaudeRegistry
	deadline := time.Now().Add(o.IdleWait)
	for {
		panes, err := o.Panes()
		var pane *board.TmuxPane
		for _, p := range tickettool.PanesBySession(panes) {
			if p.Session == name {
				pane = p
			}
		}
		switch {
		case err == nil && pane == nil:
			return &moveConflict{Reason: "exited", Detail: name + " is gone", Command: command}
		case pane != nil && pane.Dead:
			return &moveConflict{Reason: "exited", Detail: "claude in " + name + " exited before it could move", Name: name, Command: command}
		case pane != nil:
			p := tickettool.PaneProc(reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now()), pane, reg.Parent)
			if c := typeable(pane, p, command); c == nil || c.Reason == "waiting" {
				return c
			}
		}
		if !time.Now().Before(deadline) {
			detail := fmt.Sprintf("claude in %s did not go idle within %s", name, o.IdleWait)
			return &moveConflict{Reason: "timeout", Detail: detail, Name: name, Command: command}
		}
		time.Sleep(o.IdlePoll)
	}
}

// ---- Create Workspace ----

// workspaceFacts is what Create Workspace starts from: GET /api/sessions/workspace's answer.
type workspaceFacts struct {
	CWD    string   `json:"cwd"`              // the directory the conversation lives in
	Repo   string   `json:"repo,omitempty"`   // the main clone holding it, or holding the worktree it is in
	Branch string   `json:"branch,omitempty"` // the branch checked out there
	Repos  []string `json:"repos"`            // the main clones
	Prompt string   `json:"prompt,omitempty"` // the conversation's first prompt
}

// handleWorkspaceFacts is GET /api/sessions/workspace?id=&cwd=: where conversation id lives (the
// directory its transcript is filed under, else its live claude's, else cwd), the repo and branch of
// that directory, the main clones and the conversation's first prompt.
func (o *TicketOps) handleWorkspaceFacts(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("id")
	if !terminal.UUIDRe.MatchString(id) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), terminal.DashTimeout)
	defer cancel()
	facts := workspaceFacts{Repos: o.MainClones()}
	if path, _ := o.Term.TranscriptOf(id); path != "" {
		facts.CWD, facts.Prompt = terminal.ConversationDir(path), firstPrompt(path)
	}
	if facts.CWD == "" {
		var reg terminal.ClaudeRegistry
		procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now())
		if i := slices.IndexFunc(procs, func(p ledger.ClaudeProc) bool { return p.SessionID == id }); i >= 0 {
			facts.CWD = procs[i].CWD
		}
	}
	if cwd := r.FormValue("cwd"); facts.CWD == "" && filepath.IsAbs(cwd) && !textx.HasControlChar(cwd) {
		facts.CWD = filepath.Clean(cwd)
	}
	if fsx.IsDir(facts.CWD) {
		facts.Repo = o.cloneRepo(ctx, facts.CWD)
		facts.Branch, _ = tickettool.GitRead(ctx, facts.CWD, "branch", "--show-current")
	}
	httpx.WriteJSON(w, facts)
}

// firstPrompt is the first prompt typed in a conversation, from the start of its transcript.
func firstPrompt(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(io.LimitReader(f, 4<<20))
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	var b terminal.ConvBuilder
	for sc.Scan() {
		b.Add(sc.Bytes())
		if i := slices.IndexFunc(b.Msgs, func(m terminal.ConvMessage) bool { return m.Role == "user" }); i >= 0 {
			return textx.TextSnippet(b.Msgs[i].Text)
		}
	}
	return ""
}

// cloneRepo names the main clone that dir is in, or whose worktree it is in; "" when it is in none.
func (o *TicketOps) cloneRepo(ctx context.Context, dir string) string {
	common, err := tickettool.GitRead(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil || !filepath.IsAbs(common) || o.SrcDir == "" {
		return ""
	}
	clone := filepath.Dir(common)
	src := filepath.Clean(o.SrcDir)
	if real, err := filepath.EvalSymlinks(src); err == nil {
		src = real
	}
	if real, err := filepath.EvalSymlinks(clone); err == nil {
		clone = real
	}
	if filepath.Dir(clone) != src || !tickettool.IsMainCheckout(clone) {
		return ""
	}
	return filepath.Base(clone)
}

// workspaceInput is a checked Create Workspace request.
type workspaceInput struct {
	id     string
	ticket string // a ticket key; "" for a new no-ticket item
	title  string // the new item's title, or the Jira ticket's for a ledger entry it lacks
	repos  []string
	base   string // "" for the CLI's, origin/main
	cols   int
	rows   int
}

// readWorkspaceInput reads and checks Create Workspace's JSON body.
func readWorkspaceInput(r *http.Request) (workspaceInput, []byte, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return workspaceInput{}, nil, errors.New("send {id, ticket, title, repos, base} as JSON")
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, maxFormBody))
	if err != nil {
		return workspaceInput{}, nil, fmt.Errorf("bad JSON body: %w", err)
	}
	in, err := parseWorkspaceInput(data)
	return in, data, err
}

// parseWorkspaceInput is Create Workspace's request from its JSON body: the request's, or the one a
// Retry runs again.
func parseWorkspaceInput(data []byte) (workspaceInput, error) {
	var body struct {
		ID     string   `json:"id"`
		Ticket string   `json:"ticket"`
		Title  string   `json:"title"`
		Repos  []string `json:"repos"`
		Base   string   `json:"base"`
		Cols   int      `json:"cols"`
		Rows   int      `json:"rows"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return workspaceInput{}, fmt.Errorf("bad JSON body: %w", err)
	}
	in := workspaceInput{id: body.ID, base: strings.TrimSpace(body.Base), cols: terminal.DefaultCols, rows: terminal.DefaultRows}
	if terminal.ValidTermSize(body.Cols, body.Rows) {
		in.cols, in.rows = body.Cols, body.Rows
	}
	if !terminal.UUIDRe.MatchString(in.id) {
		return workspaceInput{}, fmt.Errorf("not a claude session id: %q", in.id)
	}
	var err error
	switch t := strings.TrimSpace(body.Ticket); {
	case t != "":
		key, ok := terminal.ParseTicketKey(t)
		if !ok {
			return workspaceInput{}, fmt.Errorf("not a ticket key, Jira link or nt- key: %q", t)
		}
		in.ticket = key
		if strings.TrimSpace(body.Title) != "" {
			if in.title, err = LocalTitle(body.Title); err != nil {
				return workspaceInput{}, err
			}
		}
	default:
		if in.title, err = LocalTitle(body.Title); err != nil {
			return workspaceInput{}, fmt.Errorf("a new no-ticket item needs a title: %w", err)
		}
	}
	for _, repo := range body.Repos {
		if repo = strings.TrimSpace(repo); !keys.GHName(repo) || strings.HasPrefix(repo, "-") {
			return workspaceInput{}, fmt.Errorf("bad repo %q", repo)
		}
		if !slices.Contains(in.repos, repo) {
			in.repos = append(in.repos, repo)
		}
	}
	switch {
	case len(in.repos) == 0:
		return workspaceInput{}, errors.New("pick the repos of the workspace")
	case len(in.repos) > maxRepos:
		return workspaceInput{}, fmt.Errorf("%d repos, at most %d", len(in.repos), maxRepos)
	case in.base != "" && (!baseRefRe.MatchString(in.base) || strings.Contains(in.base, "..")):
		return workspaceInput{}, fmt.Errorf("bad base %q", in.base)
	}
	return in, nil
}

// workspaceCreated is what Create Workspace did, its job's result: the CLI steps, in order, stopping
// at the first that failed or at Stop, then the move.
type workspaceCreated struct {
	OK        bool             `json:"ok"` // the ticket and its workspace are there
	Key       string           `json:"key,omitempty"`
	Workspace string           `json:"workspace,omitempty"`
	Repos     int              `json:"repos,omitempty"` // the worktrees it was made with
	Steps     []writes.CLIStep `json:"steps"`
	Error     string           `json:"error,omitempty"`    // why it stopped
	Stopped   bool             `json:"stopped,omitempty"`  // Stop was pressed before a step it had left
	Moved     *moveResult      `json:"moved,omitempty"`    // the conversation moved into the workspace
	Conflict  *moveConflict    `json:"conflict,omitempty"` // why it did not
}

// handleCreateWorkspace is POST /api/sessions/workspace {id, ticket? | title, repos, base?, cols?,
// rows?}: the conversation gets a ticket and its workspace, and moves into it, as a job
// (createjob.go). It answers 202 {job} at once, or {job, joined} with the one making a workspace for
// the conversation already; 409 {error} when another job holds the ticket.
func (o *TicketOps) handleCreateWorkspace(w http.ResponseWriter, r *http.Request) {
	in, body, err := readWorkspaceInput(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if err := o.createReady(in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if err := o.Term.Ready(); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
		return
	}
	rec, joined, err := o.startCreate(in, body)
	var refused *activity.Refused
	switch {
	case errors.As(err, &refused):
		httpx.HTTPErr(w, http.StatusConflict, err)
	case err != nil:
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
	case joined:
		httpx.WriteJSON(w, map[string]any{"job": rec, "joined": true})
	default:
		httpx.WriteJSONAs(w, http.StatusAccepted, map[string]any{"job": rec})
	}
}

// createReady checks what Create Workspace needs before it starts: the clones, each repo one of them.
func (o *TicketOps) createReady(in workspaceInput) error {
	if o.SrcDir == "" {
		return askspace.ErrNoClones
	}
	for _, repo := range in.repos {
		if !tickettool.IsMainCheckout(filepath.Join(o.SrcDir, repo)) {
			return fmt.Errorf("%s is not a clone in %s", repo, o.Tilde(o.SrcDir))
		}
	}
	return nil
}

// createWorkspace gives a conversation its ticket and the ticket's workspace through the ticket CLI,
// stopping at the first step that fails, or before the next once ctx ends (Stop): a step is never
// cut halfway. say hears each step as it begins, and named a new item's key once it is chosen,
// before its first step. The caller holds the CLI lock.
func (o *TicketOps) createWorkspace(ctx context.Context, in workspaceInput, say func(step string), named func(key string)) workspaceCreated {
	res := workspaceCreated{Steps: []writes.CLIStep{}}
	run := func(args ...string) bool {
		if ctx.Err() != nil {
			res.Stopped = true
			return false
		}
		say(createStep(args))
		st := o.RunCLI(context.WithoutCancel(ctx), args...)
		res.Steps = append(res.Steps, st)
		if !st.OK() {
			res.Error = review.CLIFailure(st)
		}
		return st.OK()
	}
	if in.ticket == "" {
		key, ok := o.newItem(ctx, in.title, run, &res, named)
		if !ok {
			return res
		}
		res.Key = key
	} else {
		switch _, code, err := o.LedgerEntry(in.ticket); {
		case err == nil:
		case code == http.StatusNotFound && !keys.IsNoTicketKey(in.ticket):
			args := []string{"start", in.ticket}
			if title := cmp.Or(in.title, o.Jira.KnownSummary(in.ticket)); title != "" {
				args = append(args, "--title", title)
			}
			if !run(args...) {
				return res
			}
		case code == http.StatusNotFound:
			res.Error = in.ticket + " is not on the board: a no-ticket item needs its brief, so make a new one"
			return res
		default:
			res.Error = err.Error()
			return res
		}
		res.Key = in.ticket
	}
	args := append([]string{"space", res.Key}, in.repos...)
	if in.base != "" {
		args = append(args, "--base", in.base)
	}
	if !run(args...) || !run("start", res.Key, "--session", in.id) {
		return res
	}
	res.Workspace = filepath.Join(o.S.Cfg.EffectiveSpacesDir(), res.Key)
	if !fsx.IsDir(res.Workspace) {
		res.Error = fmt.Sprintf("ticket space %s ran, but %s is not a directory", res.Key, o.Tilde(res.Workspace))
		return res
	}
	res.OK, res.Repos = true, len(in.repos)
	return res
}

// newItem makes a no-ticket item for Create Workspace as POST /api/sessions/local makes one: its key,
// its brief in docs_dir, where it outlives the space `ticket space` makes next (local.go), never
// written over another, and its ledger entry. The caller holds the CLI lock.
func (o *TicketOps) newItem(ctx context.Context, title string, run func(args ...string) bool, res *workspaceCreated, named func(key string)) (string, bool) {
	dir, err := briefFolder(o.S.Cfg)
	if err != nil {
		res.Error = err.Error()
		return "", false
	}
	key, err := o.newNoTicketKey(title)
	if err != nil {
		res.Error = err.Error()
		return "", false
	}
	named(key)
	brief := filepath.Join(dir, spaces.BriefName(key))
	if err := fsx.WriteNewFile(brief, []byte(briefMarkdown(key, localInput{title: title}))); err != nil {
		res.Error = err.Error()
		return "", false
	}
	if !run("start", key, "--title", title, "--jira", o.S.Cfg.EffectiveBriefRef(key)) {
		_ = os.Remove(brief)
		return "", false
	}
	if _, _, err := o.LedgerEntry(key); err != nil {
		res.Error = fmt.Sprintf("ticket start ran, but the ledger has no entry for %s: %v", key, err)
		return "", false
	}
	return key, true
}
