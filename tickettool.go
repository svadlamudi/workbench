package main

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

// clonesFolder is the folder of the main clones of server s: its ticket routes', else clones_dir; ""
// for none.
func clonesFolder(s *server) string {
	if o := ticketToolOf(s); o != nil {
		return o.srcDir
	}
	return s.cfg.clonesDir()
}

// gitRead runs a read-only git command in dir, without optional locks, so that a status never
// rewrites the index of a checkout someone works in, and with git's hooks off (gitNoHooks), as a
// diff refreshes the index all the same.
func gitRead(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", gitNoHooks, "-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

// isMainCheckout reports a repo's own checkout, whose .git is a directory; a linked worktree's is a
// file.
func isMainCheckout(dir string) bool {
	fi, err := os.Stat(filepath.Join(dir, ".git"))
	return err == nil && fi.IsDir()
}

// paneProc is the live Claude process of a pane: the pane's own process or its child, else the one
// whose tmux field names the pane.
func paneProc(procs []claudeProc, pane *tmuxPane, parent func(int) int) *claudeProc {
	for i, p := range procs {
		if pane.PanePID > 1 && (p.PID == pane.PanePID || parent(p.PID) == pane.PanePID) {
			return &procs[i]
		}
	}
	for i, p := range procs {
		if session, id, ok := tmuxPaneOf(p.Tmux); ok && session == pane.Session && id == pane.PaneID {
			return &procs[i]
		}
	}
	return nil
}

// paneSessions lists the sessions of the panes.
func paneSessions(panes []tmuxPane) []string {
	names := make([]string, len(panes))
	for i, p := range panes {
		names[i] = p.Session
	}
	return names
}

// panesBySession picks one pane per tmux session: the active pane of its active window.
func panesBySession(panes []tmuxPane) []*tmuxPane {
	var out []*tmuxPane
	at := map[string]int{}
	for i := range panes {
		p := &panes[i]
		if j, ok := at[p.Session]; !ok {
			at[p.Session] = len(out)
			out = append(out, p)
		} else if p.active && !out[j].active {
			out[j] = p
		}
	}
	return out
}

// refusalLines joins the lines the ticket tool named tool printed with "; ", without its "<tool>: "
// prefix and the "KEY not cleaned:" header.
func refusalLines(output, key, tool string) string {
	var lines []string
	for line := range strings.SplitSeq(output, "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), tool+": "))
		if line != "" && line != key+" not cleaned:" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "; ")
}

// ticketPane is the active pane of the ticket's Claude session in the terminals: a claude session
// tagged with its key, its own session (ownsTicket) first, then the one active last.
func ticketPane(panes []tmuxPane, key string) *tmuxPane {
	rank := func(p *tmuxPane) int {
		if ownsTicket(key, p.Session, p.Kind, p.Role, p.Ticket) {
			return 1
		}
		return 0
	}
	var best *tmuxPane
	for _, p := range panesBySession(panes) {
		if p.Ticket == key && paneAgent(p) == sessionClaude &&
			(best == nil || rank(p) > rank(best) || rank(p) == rank(best) && p.Activity > best.Activity) {
			best = p
		}
	}
	return best
}

// ticketToolOf is the server's ticket tool, nil without the ticket routes.
func ticketToolOf(s *server) *ticketTool {
	if o, ok := ticketsBySrv.Load(s); ok {
		if o, ok := o.(interface{ tool() *ticketTool }); ok {
			return o.tool()
		}
	}
	return nil
}

// belonging is a kind of what a ticket leaves, as a preview lists it and an outcome tells what became
// of it.
type belonging struct {
	Kind  string   `json:"kind"`
	What  string   `json:"what"`            // the kind counted: "2 terminals", "1 Agent tab conversation"
	Names []string `json:"names,omitempty"` // which: sessions, titles, files
	Goes  bool     `json:"goes"`            // a preview's: it goes with the clean; an outcome's: it went
	Live  bool     `json:"live,omitempty"`  // live work, or what goes with it, which End sessions decides
	Busy  bool     `json:"busy,omitempty"`  // at work: ending it stops what it does
	Note  string   `json:"note,omitempty"`  // a preview's: what to know of it; an outcome's: what became of it
	Why   string   `json:"why,omitempty"`   // why it stays, or how ending it failed
}

// branchCheck is a ticket's local branches, as found for a version of its ledger file.
type branchCheck struct {
	size     int64
	mtime    time.Time
	at       time.Time
	branches []string
}

// cleanResult is what POST /api/tickets/clean did, in order, stopping at the first step that failed,
// and what else of the ticket ended: once the ticket tool's clean went through, all it left (endRest),
// else the jobs it stopped before the step that failed (stopJobs).
type cleanResult struct {
	OK     bool        `json:"ok"`
	Steps  []cliStep   `json:"steps"`
	Killed []string    `json:"killed"`          // the tmux sessions killed
	Ended  []belonging `json:"ended,omitempty"` // what else the ticket left, and what became of it
}

// submitConflict is why POST /api/tickets/submit cannot reach the ticket's Claude session now.
type submitConflict struct {
	Reason string `json:"error"` // busy, waiting, external, no-session, no-directory or submitting
	Detail string `json:"detail,omitempty"`
	Name   string `json:"name,omitempty"` // the tmux session
}

// mainClones are the repos `ticket space` takes: the main checkouts in the folder of the main clones,
// clones_dir, by name; none without it.
func (o *ticketTool) mainClones() []string {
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

// tool is the ticket tool itself; the ticket routes, which embed it, answer it too.
func (t *ticketTool) tool() *ticketTool { return t }

// ticketTool is what the features below the ticket routes ask of the ticket tool and of a ticket's
// sessions: running the tool's commands one at a time, the ledger, the submits that keep each other
// out, and typing prompts into a ticket's claude. ticketOps embeds it.
type ticketTool struct {
	s       *server
	term    *terminals // the terminals' tmux server, where a ticket's sessions run
	login   []string   // runs a program through the user's login shell
	env     []string   // the environment of the programs run through login
	srcDir  string
	timeout time.Duration
	now     func() time.Time

	enterDelay time.Duration // between typing a prompt into claude and pressing Enter
	idleWait   time.Duration // how long a claude resumed for a move may take to go idle
	idlePoll   time.Duration // how often the registry is read meanwhile

	cli chan struct{} // held while a CLI command runs

	mu       sync.Mutex               // guards these and ticketOps' refresh, done and cleanups
	gen      int                      // bumped by every CLI command, which may change branches
	branches map[string]branchCheck   // by ticket key
	submits  map[string]string        // by ticket key: the submit or close-out running for it, which keeps a submit out
	notes    map[string]autoCleanNote // by ticket key: the merged tickets Done in Jira a refresh could not close out
}

// handle refuses cross-origin requests itself too: these routes delete worktrees and branches.
func (o *ticketTool) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// needsTool answers 503 for a route that runs the ticket tool while there is none.
func (o *ticketTool) needsTool(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if o.s.cfg.ticketCLI() == "" {
			httpErr(w, http.StatusServiceUnavailable, errTicketToolOff)
			return
		}
		h(w, r)
	}
}

// lockCLI waits for the other CLI commands to end, or for ctx to.
func (o *ticketTool) lockCLI(ctx context.Context) error {
	select {
	case o.cli <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (o *ticketTool) unlockCLI() { <-o.cli }

// command runs argv through the login shell, from the home directory, in a process group of its own
// that ctx's end stops as a whole.
func (o *ticketTool) command(ctx context.Context, argv ...string) *exec.Cmd {
	args := append(slices.Clone(o.login), argv...)
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Env, cmd.Dir = o.env, envValue(o.env, "HOME")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM); errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return nil
	}
	cmd.WaitDelay = 10 * time.Second
	return cmd
}

// runCLI runs the ticket CLI with args. The caller holds the CLI lock.
func (o *ticketTool) runCLI(ctx context.Context, args ...string) cliStep {
	ctx, cancel := context.WithTimeout(ctx, o.timeout)
	defer cancel()
	var out bytes.Buffer
	cmd := o.command(ctx, append([]string{o.s.cfg.ticketCLI()}, args...)...)
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	o.invalidate()
	return o.step(ctx, o.display(args), cmd, out.String(), err)
}

// step reports how cmd ended: its exit status, -1 with the reason when it timed out or could not
// start, and -1 when a signal killed it.
func (o *ticketTool) step(ctx context.Context, display string, cmd *exec.Cmd, output string, err error) cliStep {
	st := cliStep{Cmd: display, Output: strings.TrimRight(output, " \t\r\n")}
	switch {
	case ctx.Err() != nil:
		st.ExitCode, st.Output = -1, strings.TrimSpace(st.Output+"\n"+o.timedOut())
	case cmd.ProcessState != nil:
		st.ExitCode = cmd.ProcessState.ExitCode()
	case err != nil:
		st.ExitCode, st.Output = -1, strings.TrimSpace(st.Output+"\n"+err.Error())
	}
	return st
}

func (o *ticketTool) timedOut() string { return fmt.Sprintf("timed out after %s", o.timeout) }

// display shows a CLI command the way the user would type it.
func (o *ticketTool) display(args []string) string {
	parts := []string{filepath.Base(o.s.cfg.ticketCLI())}
	for _, a := range args {
		parts = append(parts, dashQuote(a))
	}
	return strings.Join(parts, " ")
}

// cloneOf is the main clone of a ticket's repo: the one its worktree belongs to, else
// <clones_dir>/<repo>; "" with neither.
func (o *ticketTool) cloneOf(ctx context.Context, repo, worktree string) string {
	if worktree != "" && isDir(worktree) {
		if common, err := gitRead(ctx, worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil && common != "" {
			return filepath.Dir(common)
		}
	}
	if o.srcDir == "" {
		return ""
	}
	return filepath.Join(o.srcDir, repo)
}

// failure words why a CLI command failed, for a ticket the refresh could not close out: what it
// printed without the "<tool>: " prefix and the "KEY not cleaned:" header, its lines joined with
// "; ", else its first line or its exit status; the home directory shows as ~.
func (o *ticketTool) failure(st cliStep, key string) string {
	return o.tilde(cmp.Or(refusalLines(st.Output, key, o.s.cfg.toolName()), headLine(st.Output), fmt.Sprintf("%s exited with status %d", st.Cmd, st.ExitCode)))
}

// tilde shows the home directory in s as ~.
func (o *ticketTool) tilde(s string) string {
	home := strings.TrimSuffix(envValue(o.env, "HOME"), "/")
	if home == "" {
		return s
	}
	return strings.ReplaceAll(s, home+"/", "~/")
}

// setNote notes why a ticket could not be closed out, and when; "" forgets the note.
func (o *ticketTool) setNote(key, reason string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if reason == "" {
		delete(o.notes, key)
		return
	}
	o.notes[key] = autoCleanNote{Blocked: reason, At: rfc3339(o.now())}
}

// invalidate forgets the branches found: a CLI command may have deleted some.
func (o *ticketTool) invalidate() {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.gen++
	clear(o.branches)
}

// claimSubmit takes the ticket's submit slot for what runs, a submit or a close-out, unless one holds
// it: then it reports what that is.
func (o *ticketTool) claimSubmit(key, what string) (held string, free bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if held, ok := o.submits[key]; ok {
		return held, false
	}
	o.submits[key] = what
	return "", true
}

func (o *ticketTool) releaseSubmit(key string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	delete(o.submits, key)
}

// deliverPrompt sends a prompt into the ticket's Claude session, the first way that applies: typed
// into its live claude, resumed in its conversation, or a new conversation when fresh. Its live
// claude takes the prompt idle, and with busyOK (Send Now) at work too, which working then says (see
// promptable); one that takes no paste of a prompt of more lines is busy.
func (o *ticketTool) deliverPrompt(ctx context.Context, t ledgerTicket, prompt string, fresh, busyOK bool, cols, rows int) (name, mode string, working bool, conflict *submitConflict, err error) {
	panes, err := o.panes()
	if err != nil {
		return "", "", false, nil, err
	}
	var reg claudeRegistry
	procs := reg.live(ctx, o.s.cfg.claudeSessionsDir(), o.now())
	pane := ticketPane(panes, t.Key)
	if pane != nil && !pane.Dead {
		if working, conflict = o.promptable(paneProc(procs, pane, reg.parent), pane, busyOK); conflict != nil {
			return "", "", false, conflict, nil
		}
		err := o.typePrompt(pane.Session, prompt)
		if errors.Is(err, errNoPaste) {
			return "", "", false, &submitConflict{Reason: "busy", Detail: "claude in " + pane.Session + " takes no paste right now", Name: pane.Session}, nil
		}
		return pane.Session, submitTyped, working, nil, err
	}
	if p := o.outsideClaude(procs, panes, t, reg.parent); p != nil {
		detail := fmt.Sprintf("claude (pid %d) runs %s outside Workbench's terminals, in %s", p.PID, t.Key, p.CWD)
		return "", "", false, &submitConflict{Reason: conflictExternal, Detail: detail}, nil
	}
	if id, transcript := o.resumable(t, pane); id != "" {
		dir := conversationDir(transcript)
		if dir != "" && !isDir(dir) {
			refusal := &resumeRefusal{reason: noDirectory, dir: o.tilde(dir)}
			return "", "", false, &submitConflict{Reason: noDirectory, Detail: refusal.Error()}, nil
		}
		name, err := o.launchClaude(t.Key, pane, panes, dir, id, prompt, cols, rows, true)
		return name, submitResumed, false, nil, err
	}
	if !fresh {
		return "", "", false, &submitConflict{Reason: "no-session", Detail: "no conversation of " + t.Key + " to resume"}, nil
	}
	name, err = o.launchClaude(t.Key, pane, panes, o.s.cfg.ticketCwd(), newUUID(), prompt, cols, rows, false)
	return name, submitStarted, false, nil, err
}

// deliverRound sends review round n's prompt into the ticket's Claude session as deliverPrompt does,
// but in a conversation of its own when fresh_rounds asks for one (freshRoundPrompt): the ticket's
// pane respawned on a new conversation opened on the ticket operation's skill, so that no round runs
// on the context the rounds before it grew. It keeps the conversation it has where a new one would
// stop something: Send Now (busyOK) into a claude at work, or a claude idle with a background shell,
// agent or workflow running (roundStops). Without a pane of the ticket it starts a new conversation as
// deliverPrompt would resume one, or as it starts one when fresh.
func (o *ticketTool) deliverRound(ctx context.Context, t ledgerTicket, n int, prompt string, fresh, busyOK bool, cols, rows int) (name, mode string, working bool, conflict *submitConflict, err error) {
	opening, ok := o.s.cfg.freshRoundPrompt(t.Key, n, prompt)
	if !ok {
		return o.deliverPrompt(ctx, t, prompt, fresh, busyOK, cols, rows)
	}
	panes, err := o.panes()
	if err != nil {
		return "", "", false, nil, err
	}
	var reg claudeRegistry
	procs := reg.live(ctx, o.s.cfg.claudeSessionsDir(), o.now())
	pane := ticketPane(panes, t.Key)
	dir := o.s.cfg.ticketCwd()
	switch {
	case pane != nil && !pane.Dead:
		p := paneProc(procs, pane, reg.parent)
		if working, conflict = o.promptable(p, pane, busyOK); conflict != nil {
			return "", "", false, conflict, nil
		}
		if working || o.roundStops(p) {
			return o.deliverPrompt(ctx, t, prompt, fresh, busyOK, cols, rows)
		}
		if isDir(p.CWD) {
			dir = p.CWD
		}
	case o.outsideClaude(procs, panes, t, reg.parent) != nil:
		return o.deliverPrompt(ctx, t, prompt, fresh, busyOK, cols, rows)
	default:
		id, transcript := o.resumable(t, pane)
		if id == "" && !fresh {
			return "", "", false, &submitConflict{Reason: "no-session", Detail: "no conversation of " + t.Key + " to resume"}, nil
		}
		if d := conversationDir(transcript); isDir(d) {
			dir = d
		}
	}
	name, err = o.launchClaude(t.Key, pane, panes, dir, newUUID(), opening, cols, rows, false)
	return name, submitStarted, false, nil, err
}

// roundStops reports whether a conversation of its own for a review round would stop what the idle
// claude p still runs: a background shell, or the background agents or workflows its last turn left
// running.
func (o *ticketTool) roundStops(p *claudeProc) bool {
	if p.Status == claudeShell {
		return true
	}
	ti := o.transcriptOf(p.SessionID)
	return ti != nil && ti.PendingAgents+ti.PendingWorkflows > 0
}

// promptable says whether the live claude p of a pane of the terminals takes a prompt typed now, or
// why not (conflict): it has not registered yet, waits for an answer, or works. The pane's screen is
// read afresh first: keys typed into a permission prompt, a question or a dialog it shows would
// answer it, whatever Claude's registry says. The claude's status is the registry's, or the screen's
// where the registry's entry is stale by the transcript of its conversation (staleStatus). With
// busyOK (Send Now) a claude at work takes the prompt too, which Claude Code runs once its turn ends
// (working), but only while its screen shows the turn or the prompt.
func (o *ticketTool) promptable(p *claudeProc, pane *tmuxPane, busyOK bool) (working bool, conflict *submitConflict) {
	if p == nil {
		return false, &submitConflict{Reason: "busy", Detail: "claude in " + pane.Session + " has not registered yet", Name: pane.Session}
	}
	screens, now := screensOf(o.s), o.now()
	shown := screens.read(pane, now, screenReader{capture: o.term.tmux.capturePane})
	status := p.Status
	if staleStatus(p, now, func() *transcriptInfo { return o.transcriptOf(p.SessionID) }) {
		status = screens.shownStatus(p, pane, shown, now)
	}
	waiting := &submitConflict{Reason: "waiting", Detail: "it waits for input", Name: pane.Session}
	if p.Status == claudeWaiting {
		waiting.Detail = cmp.Or(p.WaitingFor, waiting.Detail)
	}
	busy := &submitConflict{Reason: "busy", Detail: "claude is " + cmp.Or(status, "working"), Name: pane.Session}
	switch {
	case shown == claudeWaiting || status == claudeWaiting:
		return false, waiting
	case status == claudeIdle || status == claudeShell:
		return false, nil
	case !busyOK:
		return false, busy
	case shown == screenUnknown:
		busy.Detail += ", and its terminal shows neither its turn nor its prompt"
		return false, busy
	}
	return shown == claudeBusy, nil
}

// transcriptOf is the summary of the transcript of conversation id, nil when it has none.
func (o *ticketTool) transcriptOf(id string) *transcriptInfo {
	var c transcripts
	c.begin(o.s.cfg.claudeProjectsDir())
	return c.info(c.path(id))
}

// panes lists the panes of the terminals' tmux server; there are none without tmux or its server.
func (o *ticketTool) panes() ([]tmuxPane, error) {
	if o.term.tmux.bin == "" {
		return nil, nil
	}
	format := "#{" + strings.Join(tmuxPaneFields, "}\x1f#{") + "}"
	out, err := o.term.tmux.run([]string{"list-panes", "-a", "-F", format})
	if errors.Is(err, errNoSession) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return parseTmuxPanes(o.term.tmux.socket, out), nil
}

// conversationsOf are the Claude conversations the ledger registered to the ticket: its entry's
// sessions, and the session registry's (sessions/<id>).
func (o *ticketTool) conversationsOf(t ledgerTicket) map[string]bool {
	ids := map[string]bool{}
	for id := range t.Sessions {
		ids[id] = true
	}
	var l ledger
	for id, key := range l.registered(o.s.cfg.ticketsDir()) {
		if key == t.Key {
			ids[id] = true
		}
	}
	return ids
}

// outsideClaude is a live claude on the ticket that no pane of the terminals runs: on a conversation
// the ledger registered to the ticket, named after it, or working in its space.
func (o *ticketTool) outsideClaude(procs []claudeProc, panes []tmuxPane, t ledgerTicket, parent func(int) int) *claudeProc {
	ids := o.conversationsOf(t)
	space := filepath.Join(filepath.Clean(o.s.cfg.spacesDir()), t.Key)
	for i, p := range procs {
		inPane := slices.ContainsFunc(panes, func(pane tmuxPane) bool {
			return pane.PanePID > 1 && (pane.PanePID == p.PID || pane.PanePID == parent(p.PID))
		})
		onTicket := ids[p.SessionID] || p.Name == t.Key || p.CWD == space || strings.HasPrefix(p.CWD, space+string(filepath.Separator))
		if !inPane && onTicket {
			return &procs[i]
		}
	}
	return nil
}

// resumable is the conversation to resume for the ticket, with its transcript: its Claude session's,
// else the one of the ledger's sessions active last that claude wrote. claude --resume refuses a
// conversation without a transcript.
func (o *ticketTool) resumable(t ledgerTicket, pane *tmuxPane) (id, transcript string) {
	var x transcriptIndex
	x.refresh(o.s.cfg.claudeProjectsDir())
	var ids []string
	if pane != nil {
		ids = append(ids, pane.ClaudeSession)
	}
	ledgerIDs := slices.Collect(maps.Keys(t.Sessions))
	slices.SortFunc(ledgerIDs, func(a, b string) int {
		last := func(id string) time.Time { return parseRFC3339(t.Sessions[id].LastActive) }
		return cmp.Or(last(b).Compare(last(a)), strings.Compare(a, b))
	})
	for _, id := range append(ids, ledgerIDs...) {
		if path := x.byID[id]; path != "" && uuidRe.MatchString(id) {
			return id, path
		}
	}
	return "", ""
}

// launchClaude runs claude on conversation id for the ticket, resuming it or else starting it on the
// prompt, as the terminals start their agents (their claude command and agent environment):
// respawned in the dead pane of its Claude session, which keeps its name, else in a new ticket
// session, the ticket's next Claude session name, from dir (ticket_cwd when that is gone). The
// session's tag then names conversation id, the one a Resume continues.
func (o *ticketTool) launchClaude(key string, pane *tmuxPane, panes []tmuxPane, dir, id, prompt string, cols, rows int, resume bool) (string, error) {
	name := ""
	if pane != nil {
		name = pane.Session
	} else {
		var err error
		if name, err = o.term.claudeName(key, paneSessions(panes)); err != nil {
			return "", err
		}
	}
	conv := []string{"--session-id", id}
	if resume {
		conv = []string{"--resume", id}
	}
	argv, standIn := o.submitArgv(key, id, prompt, slices.Concat(conv, []string{"-n", name, "--settings", inProcessTeammates}, promptArgs(prompt))...)
	var launch []string
	if standIn {
		launch = argv
	}
	if pane != nil {
		if !isDir(dir) {
			dir = ""
		}
		tag := ""
		if standIn {
			tag = launchJSON(argv)
		}
		cmds := respawnCommands(name, dir, argv, id, tag)
		if !pane.Dead {
			cmds[0] = slices.Insert(cmds[0], 1, "-k")
		}
		_, err := o.term.tmux.run(cmds...)
		return name, err
	}
	if !isDir(dir) {
		dir = o.s.cfg.ticketCwd()
	}
	err := o.term.tmux.newSession(newSessionCmd{name: name, dir: dir, cols: cols, rows: rows, env: agentEnv, argv: argv,
		tags: sessionTags(filepath.Join(o.s.cfg.spacesDir(), key), key, sessionClaude, ticketRole, id, launch), keepDead: true})
	return name, err
}

// submitArgv is the pane command running claude with args, through the terminals' claude command.
// A configured ticket_command runs instead, with {key}, {session_id} and {prompt} filled in, so
// that testing never starts claude.
func (o *ticketTool) submitArgv(key, id, prompt string, args ...string) (argv []string, standIn bool) {
	if cmd := o.s.cfg.TicketCommand; len(cmd) > 0 {
		return fillTicketCommand(cmd, key, id, prompt), true
	}
	return withArgs(o.term.claude, args...), false
}

// typePrompt types a prompt into a session's claude and submits it, cleaned first as a paste is
// (sanitizePaste: CRLF and lone CRs become LFs, escape and the other control characters go, so that
// no character of it acts as a key): a prompt of one plain line as keys, the pane leaving copy mode
// first (a wheel scroll in its terminal leaves it there, where typed keys run copy-mode commands);
// one of more lines, or with a tab, which typed would drive claude's input, as one bracketed paste
// (pasteMessage), as each line typed would be sent on its own, or nothing and errNoPaste when the pane
// takes no paste now. Enter follows a moment later, as a key of its own: arriving in one burst with
// the text, it can be taken for part of a paste; when it fails, the error is errNotEntered. The
// prompt is input to the session, as keys typed into its terminal are (inputLog).
func (o *ticketTool) typePrompt(name, prompt string) error {
	prompt = sanitizePaste(prompt)
	if asPaste(prompt) {
		if err := pasteMessage(o.term.tmux, name, prompt, o.term.pasteRaw()); err != nil {
			return err
		}
		inputLogOf(o.s).note(name, o.now())
	} else {
		inputLogOf(o.s).note(name, o.now())
		if err := o.term.tmux.exitCopyMode(name); err != nil {
			return err
		}
		if _, err := o.term.tmux.run([]string{"send-keys", "-t", targetPane(name), "-l", "--", prompt}); err != nil {
			return err
		}
	}
	time.Sleep(o.enterDelay)
	if _, err := o.term.tmux.run([]string{"send-keys", "-t", targetPane(name), "Enter"}); err != nil {
		return fmt.Errorf("%w: %w", errNotEntered, err)
	}
	return nil
}

// runLocked runs one CLI command for a request under the CLI lock, to its end even when the client
// leaves; false when the client left while it waited for the lock, which it answered.
func (o *ticketTool) runLocked(w http.ResponseWriter, r *http.Request, args ...string) (cliStep, bool) {
	if !o.waitCLI(w, r) {
		return cliStep{}, false
	}
	defer o.unlockCLI()
	return o.runCLI(context.WithoutCancel(r.Context()), args...), true
}

// waitCLI takes the CLI lock for a request, waiting for a running refresh or cleanup; false when
// the client left first.
func (o *ticketTool) waitCLI(w http.ResponseWriter, r *http.Request) bool {
	if err := o.lockCLI(r.Context()); err != nil {
		httpErr(w, http.StatusServiceUnavailable, fmt.Errorf("gave up waiting for another ticket command: %w", err))
		return false
	}
	return true
}

// ledgerEntry checks a ticket key from a request: one the CLI can name, whose ledger file holds that
// very key (the file system may ignore case).
func (o *ticketTool) ledgerEntry(key string) (ledgerTicket, int, error) {
	if !ticketKeyRe.MatchString(key) {
		return ledgerTicket{}, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key)
	}
	data, err := os.ReadFile(filepath.Join(o.s.cfg.ticketsDir(), key+".json"))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return ledgerTicket{}, http.StatusNotFound, fmt.Errorf("unknown ticket %s", key)
	case err != nil:
		return ledgerTicket{}, http.StatusInternalServerError, err
	}
	t, err := decodeLoose[ledgerTicket](data)
	switch {
	case err != nil:
		return ledgerTicket{}, http.StatusConflict, fmt.Errorf("the ledger entry of %s is being written; try again", key)
	case t.Key != key:
		return ledgerTicket{}, http.StatusNotFound, fmt.Errorf("unknown ticket %s", key)
	}
	return t, 0, nil
}

// claudeSession is the ticket's Claude session in the terminals, the one deliverPrompt types into
// or resumes; "" when it has none.
func (o *ticketTool) claudeSession(key string) string {
	panes, err := o.panes()
	if pane := ticketPane(panes, key); err == nil && pane != nil {
		return pane.Session
	}
	return ""
}

// conflictExternal is the conflict of a ticket whose claude runs outside Workbench's terminals,
// where the user pastes the prompt.
const conflictExternal = "external"

// errNotEntered is a prompt typed into a claude whose Enter failed: the text waits in its input, and
// typing it again would double it.
var errNotEntered = errors.New("the prompt was typed, but its Enter failed")

// errTicketToolOff answers the routes that run the ticket tool while there is none.
var errTicketToolOff = errors.New("the ticket tool is off: set ticket_cli (docs/configuration.md#ticket_cli)")

const submitResumed = "resumed" // its conversation resumed on the prompt

const submitStarted = "started" // a new conversation started on the prompt

const submitTyped = "typed" // typed into its idle claude

// ticketsBySrv holds each server's ticket routes, which its dashboard reports on.
var ticketsBySrv sync.Map // *server -> *ticketOps

// newTicketTool is the ticket tool of server s: its CLI and the terminals where a ticket's sessions run.
func newTicketTool(s *server) *ticketTool {
	return &ticketTool{s: s, term: newTerminals(s), login: s.cfg.loginExec(), env: s.cfg.cliEnvironment(os.Getenv),
		srcDir: s.cfg.clonesDir(), timeout: ticketCLITimeout, now: time.Now, enterDelay: promptEnterDelay, idleWait: idleWait, idlePoll: idlePoll,
		cli: make(chan struct{}, 1), branches: map[string]branchCheck{}, submits: map[string]string{}, notes: map[string]autoCleanNote{}}
}

const idlePoll = 500 * time.Millisecond // how often the registry is read meanwhile

const idleWait = time.Minute // how long a resumed claude may take to go idle before /cd is typed

const promptEnterDelay = 300 * time.Millisecond // between a prompt typed into claude and its Enter

const ticketCLITimeout = 3 * time.Minute // a refresh, and every other CLI command
