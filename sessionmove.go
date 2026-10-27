//go:build darwin || linux

package main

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
	idleWait    = time.Minute            // how long a resumed claude may take to go idle before /cd is typed
	idlePoll    = 500 * time.Millisecond // how often the registry is read meanwhile
	maxRepos    = 20                     // repos a workspace is made with at once
	maxFormBody = 64 << 10               // Create Workspace's request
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
func (o *ticketOps) handleMove(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	id := v.Get("id")
	if !uuidRe.MatchString(id) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id))
		return
	}
	key, ok := parseTicketKey(v.Get("ticket"))
	if !ok {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("not a ticket key, Jira link or nt- key: %q", v.Get("ticket")))
		return
	}
	workspace := filepath.Join(o.s.cfg.spacesDir(), key)
	if !isDir(workspace) {
		httpErr(w, http.StatusNotFound, fmt.Errorf("%s has no workspace: %s is not a directory", key, o.tilde(workspace)))
		return
	}
	if err := o.term.ready(); err != nil {
		httpErr(w, http.StatusServiceUnavailable, err)
		return
	}
	cols, rows := termSize(v.Get("cols"), v.Get("rows"))
	res, conflict, err := o.moveFor(context.WithoutCancel(r.Context()), id, key, workspace, cols, rows)
	switch {
	case err != nil:
		httpErr(w, http.StatusInternalServerError, err)
	case conflict != nil:
		writeJSONCode(w, http.StatusConflict, conflict)
	default:
		writeJSON(w, res)
	}
}

// moveFor moves a conversation of the ticket holding the ticket's submit slot, so that no submit
// types into its claude, and no close-out kills its terminal, meanwhile.
func (o *ticketOps) moveFor(ctx context.Context, id, key, workspace string, cols, rows int) (moveResult, *moveConflict, error) {
	if held, free := o.claimSubmit(key, "a conversation of "+key+" is being moved into its workspace"); !free {
		return moveResult{}, &moveConflict{Reason: "busy", Detail: held}, nil
	}
	defer o.releaseSubmit(key)
	return o.move(ctx, id, key, workspace, cols, rows)
}

// move types /cd <workspace> into the claude on conversation id: into its live pane once its claude
// is idle, else into the claude resumed for it, in its dead pane or in a new terminal of the ticket.
// The terminal then belongs to the ticket's workspace.
func (o *ticketOps) move(ctx context.Context, id, key, workspace string, cols, rows int) (moveResult, *moveConflict, error) {
	command := "/cd " + workspace
	res := moveResult{Mode: moveTyped, Workspace: workspace, Command: command}
	panes, err := o.panes()
	if err != nil {
		return res, nil, err
	}
	var reg claudeRegistry
	procs := reg.live(ctx, o.s.cfg.claudeSessionsDir(), o.now())
	pane := conversationPane(panes, procs, id, reg.parent)
	if pane != nil && !pane.Dead {
		res.Name = pane.Session
		if c := typeable(pane, paneProc(procs, pane, reg.parent), command); c != nil {
			return res, c, nil
		}
		return res, nil, o.typeMove(res.Name, key, workspace, command)
	}
	// A claude running it outside the terminals, a dead pane here or not: resuming it here would put
	// a second claude on the conversation.
	if p := outsideProc(procs, panes, id, reg.parent); p != nil {
		detail := fmt.Sprintf("claude (pid %d) runs it outside Workbench's terminals, in %s: nothing can be typed into it from here", p.PID, o.tilde(p.CWD))
		return res, &moveConflict{Reason: "external", Detail: detail, Command: command}, nil
	}
	res.Mode = moveResumed
	o.term.mu.Lock()
	if pane != nil {
		res.Name = pane.Session
		code, err := o.term.resumePane(pane.Session)
		o.term.mu.Unlock()
		if err != nil {
			c, err := resumeFailure(code, err, res.Name)
			return res, c, err
		}
	} else {
		r, code, err := o.term.resumeConversation(id, "", key, cols, rows)
		o.term.mu.Unlock()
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
func (o *ticketOps) typeMove(name, key, workspace, command string) error {
	if err := o.typePrompt(name, command); err != nil {
		return err
	}
	_, err := o.term.tmux.run([]string{"set-option", "-t", targetPane(name), "@cb_workspace", workspace},
		[]string{"set-option", "-t", targetPane(name), "@cb_ticket", key})
	return err
}

// conversationPane is the pane of the terminals conversation id runs in, or ran in last: the pane of
// a live claude on it, else a claude pane tagged with it, a live one before a dead one.
func conversationPane(panes []tmuxPane, procs []claudeProc, id string, parent func(int) int) *tmuxPane {
	for i, pane := range joinPanes(procs, panes, parent) {
		if pane != nil && procs[i].SessionID == id {
			return pane
		}
	}
	var dead *tmuxPane
	for _, p := range panesBySession(panes) {
		if paneAgent(p) != sessionClaude || p.ClaudeSession != id {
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
func outsideProc(procs []claudeProc, panes []tmuxPane, id string, parent func(int) int) *claudeProc {
	for i, pane := range joinPanes(procs, panes, parent) {
		if pane == nil && procs[i].SessionID == id {
			return &procs[i]
		}
	}
	return nil
}

// typeable says why the claude p of a live pane cannot take a typed command now: it has not
// registered yet, waits for an answer or works. nil when it is idle.
func typeable(pane *tmuxPane, p *claudeProc, command string) *moveConflict {
	c := &moveConflict{Name: pane.Session, Command: command}
	switch {
	case p == nil:
		c.Reason, c.Detail = "busy", "claude in "+pane.Session+" has not registered yet"
	case p.Status == claudeWaiting:
		c.Reason, c.Detail = "waiting", "claude in "+pane.Session+" waits for you: "+cmp.Or(p.WaitingFor, "it needs input")
	case p.Status != claudeIdle && p.Status != claudeShell:
		c.Reason, c.Detail = "busy", "claude in "+pane.Session+" is "+cmp.Or(p.Status, "working")+": typing would land in its turn"
	default:
		return nil
	}
	return c
}

// resumeFailure turns a resume that did not happen into the move's conflict when it says why, else
// into its error.
func resumeFailure(code int, err error, name string) (*moveConflict, error) {
	var refusal *resumeRefusal
	var on *onConversation
	switch {
	case errors.As(err, &refusal):
		return &moveConflict{Reason: refusal.reason, Detail: refusal.Error(), Name: name}, nil
	case errors.As(err, &on):
		return &moveConflict{Reason: "busy", Detail: on.Error(), Name: on.name}, nil
	case code == http.StatusBadRequest:
		return &moveConflict{Reason: noDirectory, Detail: "cannot resume it here: " + err.Error(), Name: name}, nil
	case code == http.StatusConflict:
		return &moveConflict{Reason: "busy", Detail: err.Error(), Name: name}, nil
	}
	return nil, err
}

// waitIdle waits for the claude just resumed in session name to register and go idle, reading the
// registry every o.idlePoll for o.idleWait at most: nil once it is idle, else why /cd cannot be
// typed into it.
func (o *ticketOps) waitIdle(ctx context.Context, name, command string) *moveConflict {
	var reg claudeRegistry
	deadline := time.Now().Add(o.idleWait)
	for {
		panes, err := o.panes()
		var pane *tmuxPane
		for _, p := range panesBySession(panes) {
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
			p := paneProc(reg.live(ctx, o.s.cfg.claudeSessionsDir(), o.now()), pane, reg.parent)
			if c := typeable(pane, p, command); c == nil || c.Reason == "waiting" {
				return c
			}
		}
		if !time.Now().Before(deadline) {
			detail := fmt.Sprintf("claude in %s did not go idle within %s", name, o.idleWait)
			return &moveConflict{Reason: "timeout", Detail: detail, Name: name, Command: command}
		}
		time.Sleep(o.idlePoll)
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
func (o *ticketOps) handleWorkspaceFacts(w http.ResponseWriter, r *http.Request) {
	id := r.FormValue("id")
	if !uuidRe.MatchString(id) {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), dashTimeout)
	defer cancel()
	facts := workspaceFacts{Repos: o.mainClones()}
	if path, _ := o.term.transcriptOf(id); path != "" {
		facts.CWD, facts.Prompt = conversationDir(path), firstPrompt(path)
	}
	if facts.CWD == "" {
		var reg claudeRegistry
		procs := reg.live(ctx, o.s.cfg.claudeSessionsDir(), o.now())
		if i := slices.IndexFunc(procs, func(p claudeProc) bool { return p.SessionID == id }); i >= 0 {
			facts.CWD = procs[i].CWD
		}
	}
	if cwd := r.FormValue("cwd"); facts.CWD == "" && filepath.IsAbs(cwd) && !hasControlChar(cwd) {
		facts.CWD = filepath.Clean(cwd)
	}
	if isDir(facts.CWD) {
		facts.Repo = o.cloneRepo(ctx, facts.CWD)
		facts.Branch, _ = gitRead(ctx, facts.CWD, "branch", "--show-current")
	}
	writeJSON(w, facts)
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
	var b convBuilder
	for sc.Scan() {
		b.add(sc.Bytes())
		if i := slices.IndexFunc(b.msgs, func(m convMessage) bool { return m.Role == "user" }); i >= 0 {
			return textSnippet(b.msgs[i].Text)
		}
	}
	return ""
}

// mainClones are the repos `ticket space` takes: the main checkouts in the folder of the main clones,
// clones_dir, by name; none without it.
func (o *ticketOps) mainClones() []string {
	out := []string{}
	if o.srcDir == "" {
		return out
	}
	for _, name := range dirNames(o.srcDir) {
		if ghName(name) && !strings.HasPrefix(name, ".") && isMainCheckout(filepath.Join(o.srcDir, name)) {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

// errNoClones refuses what takes a main clone while clones_dir is unset.
var errNoClones = errors.New("Workbench knows no main clones: set clones_dir to the folder that holds them")

// noClone refuses repo, none of the main clones in src: clones_dir, "" when it is unset.
func noClone(repo, src string) error {
	if src == "" {
		return fmt.Errorf("%s is no clone: %w", repo, errNoClones)
	}
	return fmt.Errorf("%s is no clone under %s", repo, tildePath(src))
}

// clonesFolder is the folder of the main clones of server s: its ticket routes', else clones_dir; ""
// for none.
func clonesFolder(s *server) string {
	if o, ok := ticketsBySrv.Load(s); ok {
		return o.(*ticketOps).srcDir
	}
	return s.cfg.clonesDir()
}

// cloneRepo names the main clone that dir is in, or whose worktree it is in; "" when it is in none.
func (o *ticketOps) cloneRepo(ctx context.Context, dir string) string {
	common, err := gitRead(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil || !filepath.IsAbs(common) || o.srcDir == "" {
		return ""
	}
	clone := filepath.Dir(common)
	src := filepath.Clean(o.srcDir)
	if real, err := filepath.EvalSymlinks(src); err == nil {
		src = real
	}
	if real, err := filepath.EvalSymlinks(clone); err == nil {
		clone = real
	}
	if filepath.Dir(clone) != src || !isMainCheckout(clone) {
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
func readWorkspaceInput(r *http.Request) (workspaceInput, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return workspaceInput{}, errors.New("send {id, ticket, title, repos, base} as JSON")
	}
	var body struct {
		ID     string   `json:"id"`
		Ticket string   `json:"ticket"`
		Title  string   `json:"title"`
		Repos  []string `json:"repos"`
		Base   string   `json:"base"`
		Cols   int      `json:"cols"`
		Rows   int      `json:"rows"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, maxFormBody)).Decode(&body); err != nil {
		return workspaceInput{}, fmt.Errorf("bad JSON body: %w", err)
	}
	in := workspaceInput{id: body.ID, base: strings.TrimSpace(body.Base), cols: defaultCols, rows: defaultRows}
	if validTermSize(body.Cols, body.Rows) {
		in.cols, in.rows = body.Cols, body.Rows
	}
	if !uuidRe.MatchString(in.id) {
		return workspaceInput{}, fmt.Errorf("not a claude session id: %q", in.id)
	}
	var err error
	switch t := strings.TrimSpace(body.Ticket); {
	case t != "":
		key, ok := parseTicketKey(t)
		if !ok {
			return workspaceInput{}, fmt.Errorf("not a ticket key, Jira link or nt- key: %q", t)
		}
		in.ticket = key
		if strings.TrimSpace(body.Title) != "" {
			if in.title, err = localTitle(body.Title); err != nil {
				return workspaceInput{}, err
			}
		}
	default:
		if in.title, err = localTitle(body.Title); err != nil {
			return workspaceInput{}, fmt.Errorf("a new no-ticket item needs a title: %w", err)
		}
	}
	for _, repo := range body.Repos {
		if repo = strings.TrimSpace(repo); !ghName(repo) || strings.HasPrefix(repo, "-") {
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

// workspaceCreated is what POST /api/sessions/workspace did: the CLI steps, in order, stopping at
// the first that failed, then the move.
type workspaceCreated struct {
	OK        bool          `json:"ok"` // the ticket and its workspace are there
	Key       string        `json:"key,omitempty"`
	Workspace string        `json:"workspace,omitempty"`
	Steps     []cliStep     `json:"steps"`
	Error     string        `json:"error,omitempty"`    // why it stopped
	Moved     *moveResult   `json:"moved,omitempty"`    // the conversation moved into the workspace
	Conflict  *moveConflict `json:"conflict,omitempty"` // why it did not
}

// handleCreateWorkspace is POST /api/sessions/workspace {id, ticket? | title, repos, base?, cols?,
// rows?}: the conversation gets a ticket and its workspace, and moves into it. It answers {ok, key,
// workspace, steps, error?, moved?, conflict?}: ok once the workspace is there, whether or not the
// conversation could move.
func (o *ticketOps) handleCreateWorkspace(w http.ResponseWriter, r *http.Request) {
	in, err := readWorkspaceInput(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	if o.srcDir == "" {
		httpErr(w, http.StatusBadRequest, errNoClones)
		return
	}
	for _, repo := range in.repos {
		if !isMainCheckout(filepath.Join(o.srcDir, repo)) {
			httpErr(w, http.StatusBadRequest, fmt.Errorf("%s is not a clone in %s", repo, o.tilde(o.srcDir)))
			return
		}
	}
	if err := o.term.ready(); err != nil {
		httpErr(w, http.StatusServiceUnavailable, err)
		return
	}
	if !o.waitCLI(w, r) {
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a creation halfway
	res := o.createWorkspace(ctx, in)
	o.unlockCLI()
	if res.OK {
		moved, conflict, err := o.moveFor(ctx, in.id, res.Key, res.Workspace, in.cols, in.rows)
		switch {
		case err != nil:
			res.Conflict = &moveConflict{Reason: "error", Detail: err.Error(), Command: moved.Command}
		case conflict != nil:
			res.Conflict = conflict
		default:
			res.Moved = &moved
		}
	}
	writeJSON(w, res)
}

// createWorkspace gives a conversation its ticket and the ticket's workspace through the ticket CLI,
// stopping at the first step that fails. The caller holds the CLI lock.
func (o *ticketOps) createWorkspace(ctx context.Context, in workspaceInput) workspaceCreated {
	res := workspaceCreated{Steps: []cliStep{}}
	run := func(args ...string) bool {
		st := o.runCLI(ctx, args...)
		res.Steps = append(res.Steps, st)
		if !st.ok() {
			res.Error = cliFailure(st)
		}
		return st.ok()
	}
	if in.ticket == "" {
		key, ok := o.newItem(ctx, in.title, run, &res)
		if !ok {
			return res
		}
		res.Key = key
	} else {
		switch _, code, err := o.ledgerEntry(in.ticket); {
		case err == nil:
		case code == http.StatusNotFound && !isNoTicketKey(in.ticket):
			args := []string{"start", in.ticket}
			if title := cmp.Or(in.title, o.jira.knownSummary(in.ticket)); title != "" {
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
	res.Workspace = filepath.Join(o.s.cfg.spacesDir(), res.Key)
	if !isDir(res.Workspace) {
		res.Error = fmt.Sprintf("ticket space %s ran, but %s is not a directory", res.Key, o.tilde(res.Workspace))
		return res
	}
	res.OK = true
	return res
}

// newItem makes a no-ticket item for Create Workspace as POST /api/sessions/local makes one: its key,
// its brief in docs_dir, where it outlives the space `ticket space` makes next (local.go), never
// written over another, and its ledger entry. The caller holds the CLI lock.
func (o *ticketOps) newItem(ctx context.Context, title string, run func(args ...string) bool, res *workspaceCreated) (string, bool) {
	dir, err := briefFolder(o.s.cfg)
	if err != nil {
		res.Error = err.Error()
		return "", false
	}
	key, err := o.newNoTicketKey(title)
	if err != nil {
		res.Error = err.Error()
		return "", false
	}
	brief := filepath.Join(dir, briefName(key))
	if err := writeNewFile(brief, []byte(briefMarkdown(key, localInput{title: title}))); err != nil {
		res.Error = err.Error()
		return "", false
	}
	if !run("start", key, "--title", title, "--jira", o.s.cfg.briefRef(key)) {
		_ = os.Remove(brief)
		return "", false
	}
	if _, _, err := o.ledgerEntry(key); err != nil {
		res.Error = fmt.Sprintf("ticket start ran, but the ledger has no entry for %s: %v", key, err)
		return "", false
	}
	return key, true
}

// knownSummary is a Jira issue's summary as the to-do lane or the issues read lately have it,
// without asking Jira; "" when neither does.
func (j *jiraOps) knownSummary(key string) string {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.todo != nil {
		if i := slices.IndexFunc(j.todo.Issues, func(i todoIssue) bool { return i.Key == key }); i >= 0 {
			return j.todo.Issues[i].Summary
		}
	}
	if c, ok := j.issues[key]; ok && c.issue != nil {
		return c.issue.Summary
	}
	return ""
}
