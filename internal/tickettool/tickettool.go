package tickettool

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
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
	transcriptpkg "github.com/svadlamudi/workbench/internal/transcript"
	"github.com/svadlamudi/workbench/internal/writes"
)

// ClonesFolder is the folder of the main clones of server s: its ticket routes', else clones_dir; ""
// for none.
func ClonesFolder(s *serverpkg.Server) string {
	if o := TicketToolOf(s); o != nil {
		return o.SrcDir
	}
	return s.Cfg.EffectiveClonesDir()
}

// GitRead runs a read-only git command in dir, without optional locks, so that a status never
// rewrites the index of a checkout someone works in, and with git's hooks off (GitNoHooks), as a
// diff refreshes the index all the same.
func GitRead(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", git.GitNoHooks, "-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

// IsMainCheckout reports a repo's own checkout, whose .git is a directory; a linked worktree's is a
// file.
func IsMainCheckout(dir string) bool {
	fi, err := os.Stat(filepath.Join(dir, ".git"))
	return err == nil && fi.IsDir()
}

// PaneProc is the live Claude process of a pane: the pane's own process or its child, else the one
// whose tmux field names the pane.
func PaneProc(procs []ledgerpkg.ClaudeProc, pane *board.TmuxPane, parent func(int) int) *ledgerpkg.ClaudeProc {
	for i, p := range procs {
		if pane.PanePID > 1 && (p.PID == pane.PanePID || parent(p.PID) == pane.PanePID) {
			return &procs[i]
		}
	}
	for i, p := range procs {
		if session, id, ok := board.TmuxPaneOf(p.Tmux); ok && session == pane.Session && id == pane.PaneID {
			return &procs[i]
		}
	}
	return nil
}

// paneSessions lists the sessions of the panes.
func paneSessions(panes []board.TmuxPane) []string {
	names := make([]string, len(panes))
	for i, p := range panes {
		names[i] = p.Session
	}
	return names
}

// PanesBySession picks one pane per tmux session: the active pane of its active window.
func PanesBySession(panes []board.TmuxPane) []*board.TmuxPane {
	var out []*board.TmuxPane
	at := map[string]int{}
	for i := range panes {
		p := &panes[i]
		if j, ok := at[p.Session]; !ok {
			at[p.Session] = len(out)
			out = append(out, p)
		} else if p.Active && !out[j].Active {
			out[j] = p
		}
	}
	return out
}

// RefusalLines joins the lines the ticket tool named tool printed with "; ", without its "<tool>: "
// prefix and the "KEY not cleaned:" header.
func RefusalLines(output, key, tool string) string {
	var lines []string
	for line := range strings.SplitSeq(output, "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), tool+": "))
		if line != "" && line != key+" not cleaned:" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "; ")
}

// TicketPane is the active pane of the ticket's Claude session in the terminals: a claude session
// tagged with its key, its own session (OwnsTicket) first, then the one active last.
func TicketPane(panes []board.TmuxPane, key string) *board.TmuxPane {
	rank := func(p *board.TmuxPane) int {
		if terminal.OwnsTicket(key, p.Session, p.Kind, p.Role, p.Ticket) {
			return 1
		}
		return 0
	}
	var best *board.TmuxPane
	for _, p := range PanesBySession(panes) {
		if p.Ticket == key && terminal.PaneAgent(p) == keys.SessionClaude &&
			(best == nil || rank(p) > rank(best) || rank(p) == rank(best) && p.Activity > best.Activity) {
			best = p
		}
	}
	return best
}

// TicketToolOf is the server's ticket tool, nil without the ticket routes.
func TicketToolOf(s *serverpkg.Server) *TicketTool {
	if o, ok := TicketsBySrv.Load(s); ok {
		if o, ok := o.(interface{ tool() *TicketTool }); ok {
			return o.tool()
		}
	}
	return nil
}

// Belonging is a kind of what a ticket leaves, as a preview lists it and an outcome tells what became
// of it.
type Belonging struct {
	Kind  string   `json:"kind"`
	What  string   `json:"what"`            // the kind counted: "2 terminals", "1 Agent tab conversation"
	Names []string `json:"names,omitempty"` // which: sessions, titles, files
	Goes  bool     `json:"goes"`            // a preview's: it goes with the clean; an outcome's: it went
	Live  bool     `json:"live,omitempty"`  // live work, or what goes with it, which End sessions decides
	Busy  bool     `json:"busy,omitempty"`  // at work: ending it stops what it does
	Note  string   `json:"note,omitempty"`  // a preview's: what to know of it; an outcome's: what became of it
	Why   string   `json:"why,omitempty"`   // why it stays, or how ending it failed
}

// BranchCheck is a ticket's local branches, as found for a version of its ledger file.
type BranchCheck struct {
	Size     int64     `json:"-"`
	Mtime    time.Time `json:"-"`
	At       time.Time `json:"-"`
	Branches []string  `json:"-"`
}

// CleanResult is what POST /api/tickets/clean did, in order, stopping at the first step that failed,
// and what else of the ticket ended: once the ticket tool's clean went through, all it left (endRest),
// else the jobs it stopped before the step that failed (stopJobs).
type CleanResult struct {
	OK     bool             `json:"ok"`
	Steps  []writes.CLIStep `json:"steps"`
	Killed []string         `json:"killed"`          // the tmux sessions killed
	Ended  []Belonging      `json:"ended,omitempty"` // what else the ticket left, and what became of it
}

// SubmitConflict is why POST /api/tickets/submit cannot reach the ticket's Claude session now.
type SubmitConflict struct {
	Reason string `json:"error"` // busy, waiting, helpers, external, no-session, no-directory or submitting
	Detail string `json:"detail,omitempty"`
	Name   string `json:"name,omitempty"` // the tmux session
}

// ReasonHelpers is a conflict of a claude whose turn ended while its teammates, background agents or
// workflows still run: a prompt waits for them, as one to a claude at work does, since what it asks
// (an approval's commit and push above all) could catch a helper's edits half done. A background
// shell is none of them: a dev server or a watcher may run for good.
const ReasonHelpers = "helpers"

// Pass is which holds a prompt goes past: none; the helpers an idle claude's turn left running
// (Approve anyway: it still waits for a claude at work); or also a claude at work, which Claude Code
// runs once its turn ends (Send Now).
type Pass uint8

const (
	PassNone Pass = iota
	PassHelpers
	PassBusy
)

// SendNow is the pass of Send Now when now, else none.
func SendNow(now bool) Pass {
	if now {
		return PassBusy
	}
	return PassNone
}

// HelpersDetail words what a held prompt waits for: "2 helpers still running: fable-handoff,
// fable-ops-skills", the unnamed by kind.
func HelpersDetail(hs []board.Helper) string {
	names := make([]string, 0, len(hs))
	for _, h := range hs {
		names = append(names, cmp.Or(h.Name, "a "+h.Kind))
	}
	return textx.CountNoun(len(hs), "helper") + " still running: " + strings.Join(names, ", ")
}

// MainClones are the repos `ticket space` takes: the main checkouts in the folder of the main clones,
// clones_dir, by name; none without it.
func (o *TicketTool) MainClones() []string {
	out := []string{}
	if o.SrcDir == "" {
		return out
	}
	for _, name := range fsx.DirNames(o.SrcDir) {
		if keys.GHName(name) && !strings.HasPrefix(name, ".") && IsMainCheckout(filepath.Join(o.SrcDir, name)) {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

// tool is the ticket tool itself; the ticket routes, which embed it, answer it too.
func (t *TicketTool) tool() *TicketTool { return t }

// TicketTool is what the features below the ticket routes ask of the ticket tool and of a ticket's
// sessions: running the tool's commands one at a time, the ledger, the submits that keep each other
// out, and typing prompts into a ticket's claude. TicketOps embeds it.
type TicketTool struct {
	S       *serverpkg.Server   `json:"-"`
	Term    *terminal.Terminals `json:"-"` // the terminals' tmux server, where a ticket's sessions run
	Login   []string            `json:"-"` // runs a program through the user's login shell
	Env     []string            `json:"-"` // the environment of the programs run through login
	SrcDir  string              `json:"-"`
	Timeout time.Duration       `json:"-"`
	Now     func() time.Time    `json:"-"`

	EnterDelay time.Duration `json:"-"` // between typing a prompt into claude and pressing Enter
	IdleWait   time.Duration `json:"-"` // how long a claude resumed for a move may take to go idle
	IdlePoll   time.Duration `json:"-"` // how often the registry is read meanwhile

	CLI chan struct{} `json:"-"` // held while a CLI command runs

	Mu       sync.Mutex                     `json:"-"` // guards these and TicketOps' refresh, done and cleanups
	Gen      int                            `json:"-"` // bumped by every CLI command, which may change branches
	Branches map[string]BranchCheck         `json:"-"` // by ticket key
	submits  map[string]string              // by ticket key: the submit or close-out running for it, which keeps a submit out
	Notes    map[string]board.AutoCleanNote `json:"-"` // by ticket key: the merged tickets Done in Jira a refresh could not close out
}

// Handle refuses cross-origin requests itself too: these routes delete worktrees and branches.
func (o *TicketTool) Handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// NeedsTool answers 503 for a route that runs the ticket tool while there is none.
func (o *TicketTool) NeedsTool(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if o.S.Cfg.EffectiveTicketCLI() == "" {
			httpx.HTTPErr(w, http.StatusServiceUnavailable, errTicketToolOff)
			return
		}
		h(w, r)
	}
}

// LockCLI waits for the other CLI commands to end, or for ctx to.
func (o *TicketTool) LockCLI(ctx context.Context) error {
	select {
	case o.CLI <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (o *TicketTool) UnlockCLI() { <-o.CLI }

// Command runs argv through the login shell, from the home directory, in a process group of its own
// that ctx's end stops as a whole.
func (o *TicketTool) Command(ctx context.Context, argv ...string) *exec.Cmd {
	return config.GroupCommand(ctx, o.Login, o.Env, 10*time.Second, argv...)
}

// RunCLI runs the ticket CLI with args. The caller holds the CLI lock.
func (o *TicketTool) RunCLI(ctx context.Context, args ...string) writes.CLIStep {
	ctx, cancel := context.WithTimeout(ctx, o.Timeout)
	defer cancel()
	var out bytes.Buffer
	cmd := o.Command(ctx, append([]string{o.S.Cfg.EffectiveTicketCLI()}, args...)...)
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	o.Invalidate()
	return o.step(ctx, o.Display(args), cmd, out.String(), err)
}

// step reports how cmd ended: its exit status, -1 with the reason when it timed out or could not
// start, and -1 when a signal killed it.
func (o *TicketTool) step(ctx context.Context, display string, cmd *exec.Cmd, output string, err error) writes.CLIStep {
	st := writes.CLIStep{Cmd: display, Output: strings.TrimRight(output, " \t\r\n")}
	switch {
	case ctx.Err() != nil:
		st.ExitCode, st.Output = -1, strings.TrimSpace(st.Output+"\n"+o.TimedOut())
	case cmd.ProcessState != nil:
		st.ExitCode = cmd.ProcessState.ExitCode()
	case err != nil:
		st.ExitCode, st.Output = -1, strings.TrimSpace(st.Output+"\n"+err.Error())
	}
	return st
}

func (o *TicketTool) TimedOut() string { return fmt.Sprintf("timed out after %s", o.Timeout) }

// Display shows a CLI command the way the user would type it.
func (o *TicketTool) Display(args []string) string {
	parts := []string{filepath.Base(o.S.Cfg.EffectiveTicketCLI())}
	for _, a := range args {
		parts = append(parts, textx.DashQuote(a))
	}
	return strings.Join(parts, " ")
}

// CloneOf is the main clone of a ticket's repo: the one its worktree belongs to, else
// <clones_dir>/<repo>; "" with neither.
func (o *TicketTool) CloneOf(ctx context.Context, repo, worktree string) string {
	if worktree != "" && fsx.IsDir(worktree) {
		if common, err := GitRead(ctx, worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil && common != "" {
			return filepath.Dir(common)
		}
	}
	if o.SrcDir == "" {
		return ""
	}
	return filepath.Join(o.SrcDir, repo)
}

// Failure words why a CLI command failed, for a ticket the refresh could not close out: what it
// printed without the "<tool>: " prefix and the "KEY not cleaned:" header, its lines joined with
// "; ", else its first line or its exit status; the home directory shows as ~.
func (o *TicketTool) Failure(st writes.CLIStep, key string) string {
	return o.Tilde(cmp.Or(RefusalLines(st.Output, key, o.S.Cfg.ToolName()), textx.HeadLine(st.Output), fmt.Sprintf("%s exited with status %d", st.Cmd, st.ExitCode)))
}

// Tilde shows the home directory in s as ~.
func (o *TicketTool) Tilde(s string) string {
	home := strings.TrimSuffix(textx.EnvValue(o.Env, "HOME"), "/")
	if home == "" {
		return s
	}
	return strings.ReplaceAll(s, home+"/", "~/")
}

// SetNote notes why a ticket could not be closed out, and when; "" forgets the note.
func (o *TicketTool) SetNote(key, reason string) {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	if reason == "" {
		delete(o.Notes, key)
		return
	}
	o.Notes[key] = board.AutoCleanNote{Blocked: reason, At: timex.RFC3339(o.Now())}
}

// Invalidate forgets the branches found: a CLI command may have deleted some.
func (o *TicketTool) Invalidate() {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	o.Gen++
	clear(o.Branches)
}

// ClaimSubmit takes the ticket's submit slot for what runs, a submit or a close-out, unless one holds
// it: then it reports what that is.
func (o *TicketTool) ClaimSubmit(key, what string) (held string, free bool) {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	if held, ok := o.submits[key]; ok {
		return held, false
	}
	o.submits[key] = what
	return "", true
}

func (o *TicketTool) ReleaseSubmit(key string) {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	delete(o.submits, key)
}

// DeliverPrompt sends a prompt into the ticket's Claude session, the first way that applies: typed
// into its live claude, resumed in its conversation, or a new conversation when fresh. Its live
// claude takes the prompt idle, and with PassBusy (Send Now) at work too, which working then says (see
// promptable); one that takes no paste of a prompt of more lines is busy.
func (o *TicketTool) DeliverPrompt(ctx context.Context, t ledgerpkg.LedgerTicket, prompt string, fresh bool, pass Pass, cols, rows int) (name, mode string, working bool, conflict *SubmitConflict, err error) {
	panes, err := o.Panes()
	if err != nil {
		return "", "", false, nil, err
	}
	var reg terminal.ClaudeRegistry
	procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now())
	pane := TicketPane(panes, t.Key)
	if pane != nil && !pane.Dead {
		if working, conflict = o.Promptable(PaneProc(procs, pane, reg.Parent), pane, pass); conflict != nil {
			return "", "", false, conflict, nil
		}
		err := o.TypePrompt(pane.Session, prompt)
		if errors.Is(err, config.ErrNoPaste) {
			return "", "", false, &SubmitConflict{Reason: "busy", Detail: "claude in " + pane.Session + " takes no paste right now", Name: pane.Session}, nil
		}
		return pane.Session, SubmitTyped, working, nil, err
	}
	if p := o.OutsideClaude(procs, panes, t, reg.Parent); p != nil {
		detail := fmt.Sprintf("claude (pid %d) runs %s outside Workbench's terminals, in %s", p.PID, t.Key, p.CWD)
		return "", "", false, &SubmitConflict{Reason: ConflictExternal, Detail: detail}, nil
	}
	if id, transcript := o.resumable(t, pane); id != "" {
		dir := terminal.ConversationDir(transcript)
		if dir != "" && !fsx.IsDir(dir) {
			refusal := &terminal.ResumeRefusal{Reason: terminal.NoDirectory, Dir: o.Tilde(dir)}
			return "", "", false, &SubmitConflict{Reason: terminal.NoDirectory, Detail: refusal.Error()}, nil
		}
		name, err := o.launchClaude(t.Key, pane, panes, dir, id, prompt, cols, rows, true)
		return name, SubmitResumed, false, nil, err
	}
	if !fresh {
		return "", "", false, &SubmitConflict{Reason: "no-session", Detail: "no conversation of " + t.Key + " to resume"}, nil
	}
	name, err = o.launchClaude(t.Key, pane, panes, o.S.Cfg.EffectiveTicketCwd(), textx.NewUUID(), prompt, cols, rows, false)
	return name, SubmitStarted, false, nil, err
}

// DeliverRound sends review round n's prompt into the ticket's Claude session as DeliverPrompt does,
// but in a conversation of its own when fresh_rounds asks for one (FreshRoundPrompt): the ticket's
// pane respawned on a new conversation opened on the ticket operation's skill, so that no round runs
// on the context the rounds before it grew. It keeps the conversation it has where a new one would
// stop something: Send Now (PassBusy) into a claude at work, or a claude idle with a background shell,
// agent or workflow running (roundStops). Without a pane of the ticket it starts a new conversation as
// DeliverPrompt would resume one, or as it starts one when fresh.
func (o *TicketTool) DeliverRound(ctx context.Context, t ledgerpkg.LedgerTicket, n int, prompt string, fresh bool, pass Pass, cols, rows int) (name, mode string, working bool, conflict *SubmitConflict, err error) {
	opening, ok := o.S.Cfg.FreshRoundPrompt(t.Key, n, prompt)
	if !ok {
		return o.DeliverPrompt(ctx, t, prompt, fresh, pass, cols, rows)
	}
	panes, err := o.Panes()
	if err != nil {
		return "", "", false, nil, err
	}
	var reg terminal.ClaudeRegistry
	procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now())
	pane := TicketPane(panes, t.Key)
	dir := o.S.Cfg.EffectiveTicketCwd()
	switch {
	case pane != nil && !pane.Dead:
		p := PaneProc(procs, pane, reg.Parent)
		if working, conflict = o.Promptable(p, pane, pass); conflict != nil {
			return "", "", false, conflict, nil
		}
		if working || o.roundStops(p) {
			return o.DeliverPrompt(ctx, t, prompt, fresh, pass, cols, rows)
		}
		if fsx.IsDir(p.CWD) {
			dir = p.CWD
		}
	case o.OutsideClaude(procs, panes, t, reg.Parent) != nil:
		return o.DeliverPrompt(ctx, t, prompt, fresh, pass, cols, rows)
	default:
		id, transcript := o.resumable(t, pane)
		if id == "" && !fresh {
			return "", "", false, &SubmitConflict{Reason: "no-session", Detail: "no conversation of " + t.Key + " to resume"}, nil
		}
		if d := terminal.ConversationDir(transcript); fsx.IsDir(d) {
			dir = d
		}
	}
	name, err = o.launchClaude(t.Key, pane, panes, dir, textx.NewUUID(), opening, cols, rows, false)
	return name, SubmitStarted, false, nil, err
}

// SubmitLive is how ResumeTicket answers for a ticket whose claude runs already: nothing was started.
const SubmitLive = "live"

// ResumeTicket brings back the ticket's agent on the conversation it had, with no prompt: claude
// --resume in the dead pane of its session, else in a new ticket session when its terminal is gone
// (ended from outside, or by a reboot). A claude of the ticket still running is left as it is
// (SubmitLive). It never starts a new conversation: without one to resume the conflict is
// no-session, and the caller offers a fresh start.
func (o *TicketTool) ResumeTicket(ctx context.Context, t ledgerpkg.LedgerTicket, cols, rows int) (name, mode string, conflict *SubmitConflict, err error) {
	panes, err := o.Panes()
	if err != nil {
		return "", "", nil, err
	}
	pane := TicketPane(panes, t.Key)
	if pane != nil && !pane.Dead {
		return pane.Session, SubmitLive, nil, nil
	}
	var reg terminal.ClaudeRegistry
	procs := reg.Live(ctx, o.S.Cfg.EffectiveClaudeSessionsDir(), o.Now())
	if p := o.OutsideClaude(procs, panes, t, reg.Parent); p != nil {
		detail := fmt.Sprintf("claude (pid %d) runs %s outside Workbench's terminals, in %s", p.PID, t.Key, p.CWD)
		return "", "", &SubmitConflict{Reason: ConflictExternal, Detail: detail}, nil
	}
	id, transcript := o.resumable(t, pane)
	dir := ""
	if id != "" {
		dir = terminal.ConversationDir(transcript)
	}
	if refused := ResumeRefused(t.Key, id, dir, o.Tilde); refused != nil {
		return "", "", refused, nil
	}
	name, err = o.launchClaude(t.Key, pane, panes, dir, id, "", cols, rows, true)
	return name, SubmitResumed, nil, err
}

// roundStops reports whether a conversation of its own for a review round would stop what the idle
// claude p still runs: a background shell, or the teammates, background agents or workflows its last
// turn left running.
func (o *TicketTool) roundStops(p *ledgerpkg.ClaudeProc) bool {
	if p.Status == terminal.ClaudeShell {
		return true
	}
	ti := transcriptpkg.Since(o.transcriptOf(p.SessionID), terminal.ProcStarted(p))
	return ti != nil && ti.PendingAgents+ti.PendingWorkflows+ti.PendingTeammates > 0
}

// NotRegistered ends the detail of a conflict whose claude has started but not registered yet: the
// review records it on the round it holds back, so Send now waits for it (Z7-09).
const NotRegistered = " has not registered yet"

// Promptable says whether the live claude p of a pane of the terminals takes a prompt typed now, or
// why not (conflict): it has not registered yet, waits for an answer, or works. The pane's screen is
// read afresh first: keys typed into a permission prompt, a question or a dialog it shows would
// answer it, whatever Claude's registry says. The claude's status is the registry's, or the screen's
// where the registry's entry is stale by the transcript of its conversation (StaleStatus). With
// PassBusy (Send Now) a claude at work takes the prompt too, which Claude Code runs once its turn ends
// (working), but only while its screen shows the turn or the prompt. An idle claude whose turn left
// helpers running holds the prompt till they end, but with PassHelpers or PassBusy.
func (o *TicketTool) Promptable(p *ledgerpkg.ClaudeProc, pane *board.TmuxPane, pass Pass) (working bool, conflict *SubmitConflict) {
	busyOK := pass == PassBusy
	if p == nil {
		return false, &SubmitConflict{Reason: "busy", Detail: "claude in " + pane.Session + NotRegistered, Name: pane.Session}
	}
	screens, now := terminal.ScreensOf(o.S), o.Now()
	shown := screens.Read(pane, now, terminal.ScreenReader{Capture: o.Term.Tmux.CapturePane})
	status := p.Status
	if terminal.StaleStatus(p, now, func() *board.TranscriptInfo { return o.transcriptOf(p.SessionID) }) {
		status = screens.ShownStatus(p, pane, shown, now)
	}
	waiting := &SubmitConflict{Reason: "waiting", Detail: "it waits for input", Name: pane.Session}
	if p.Status == terminal.ClaudeWaiting {
		waiting.Detail = cmp.Or(p.WaitingFor, waiting.Detail)
	}
	busy := &SubmitConflict{Reason: "busy", Detail: "claude is " + cmp.Or(status, "working"), Name: pane.Session}
	switch {
	case shown == terminal.ClaudeWaiting || status == terminal.ClaudeWaiting:
		return false, waiting
	}
	switch {
	case status == terminal.ClaudeIdle || status == terminal.ClaudeShell:
		// a turn that ended with helpers still running holds the prompt till they end (bg-hold-approve);
		// Send Now and Approve anyway do not wait, and helpers of a process gone hold nothing
		if hs := transcriptpkg.Running(transcriptpkg.Since(o.transcriptOf(p.SessionID), terminal.ProcStarted(p))); pass == PassNone && len(hs) > 0 {
			return false, &SubmitConflict{Reason: ReasonHelpers, Detail: HelpersDetail(hs), Name: pane.Session}
		}
		return false, nil
	case !busyOK:
		return false, busy
	case shown == terminal.ScreenUnknown:
		busy.Detail += ", and its terminal shows neither its turn nor its prompt"
		return false, busy
	}
	return shown == terminal.ClaudeBusy, nil
}

// transcriptOf is the summary of the transcript of conversation id, nil when it has none.
func (o *TicketTool) transcriptOf(id string) *board.TranscriptInfo {
	var c transcriptpkg.Transcripts
	c.Begin(o.S.Cfg.EffectiveClaudeProjectsDir())
	return c.Info(c.Path(id))
}

// Panes lists the panes of the terminals' tmux server; there are none without tmux or its server.
func (o *TicketTool) Panes() ([]board.TmuxPane, error) {
	if o.Term.Tmux.Bin == "" {
		return nil, nil
	}
	format := "#{" + strings.Join(terminal.TmuxPaneFields, "}\x1f#{") + "}"
	out, err := o.Term.Tmux.Run([]string{"list-panes", "-a", "-F", format})
	if errors.Is(err, terminal.ErrNoSession) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return terminal.ParseTmuxPanes(o.Term.Tmux.Socket, out), nil
}

// ConversationsOf are the Claude conversations the ledger registered to the ticket: its entry's
// sessions, and the session registry's (sessions/<id>).
func (o *TicketTool) ConversationsOf(t ledgerpkg.LedgerTicket) map[string]bool {
	ids := map[string]bool{}
	for id := range t.Sessions {
		ids[id] = true
	}
	var l ledgerpkg.Ledger
	for id, key := range l.Registered(o.S.Cfg.EffectiveTicketsDir()) {
		if key == t.Key {
			ids[id] = true
		}
	}
	return ids
}

// OutsideClaude is a live claude on the ticket that no pane of the terminals runs: on a conversation
// the ledger registered to the ticket, named after it, or working in its space.
func (o *TicketTool) OutsideClaude(procs []ledgerpkg.ClaudeProc, panes []board.TmuxPane, t ledgerpkg.LedgerTicket, parent func(int) int) *ledgerpkg.ClaudeProc {
	ids := o.ConversationsOf(t)
	space := filepath.Join(filepath.Clean(o.S.Cfg.EffectiveSpacesDir()), t.Key)
	for i, p := range procs {
		inPane := slices.ContainsFunc(panes, func(pane board.TmuxPane) bool {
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
func (o *TicketTool) resumable(t ledgerpkg.LedgerTicket, pane *board.TmuxPane) (id, transcript string) {
	var x transcriptpkg.TranscriptIndex
	x.Refresh(o.S.Cfg.EffectiveClaudeProjectsDir())
	return ResumeTarget(t, pane, func(id string) string { return x.ByID[id] })
}

// ResumeRefused is why a ticket's Resume cannot continue conversation id, which runs from dir (its
// ConversationDir): no-session with no conversation kept, no-directory with its directory gone
// (named through tilde); nil when it can. ResumeTicket refuses by it, and the dashboard tells a
// stopped ticket's Resume by it before it is pressed.
func ResumeRefused(key, id, dir string, tilde func(string) string) *SubmitConflict {
	switch {
	case id == "":
		return &SubmitConflict{Reason: "no-session", Detail: "no conversation of " + key + " to resume"}
	case dir != "" && !fsx.IsDir(dir):
		refusal := &terminal.ResumeRefusal{Reason: terminal.NoDirectory, Dir: tilde(dir)}
		return &SubmitConflict{Reason: terminal.NoDirectory, Detail: refusal.Error()}
	}
	return nil
}

// ResumeTarget is the conversation a ticket's Resume continues, with its transcript (path: a
// conversation's transcript, "" for none): its Claude session's (pane, its dead one), else the one of
// the ledger's sessions active last that claude wrote.
func ResumeTarget(t ledgerpkg.LedgerTicket, pane *board.TmuxPane, path func(id string) string) (id, transcript string) {
	var ids []string
	if pane != nil {
		ids = append(ids, pane.ClaudeSession)
	}
	ledgerIDs := slices.Collect(maps.Keys(t.Sessions))
	slices.SortFunc(ledgerIDs, func(a, b string) int {
		last := func(id string) time.Time { return timex.ParseRFC3339(t.Sessions[id].LastActive) }
		return cmp.Or(last(b).Compare(last(a)), strings.Compare(a, b))
	})
	for _, id := range append(ids, ledgerIDs...) {
		if p := path(id); p != "" && terminal.UUIDRe.MatchString(id) {
			return id, p
		}
	}
	return "", ""
}

// launchClaude runs claude on conversation id for the ticket, resuming it or else starting it on the
// prompt, as the terminals start their agents (their claude command and agent environment):
// respawned in the dead pane of its Claude session, which keeps its name, else in a new ticket
// session, the ticket's next Claude session name, from dir (ticket_cwd when that is gone), in the
// conversation's permission mode (SessionMode: the mode it was explicitly started with, else Settings'). The session's tag then names conversation id, the one a
// Resume continues.
func (o *TicketTool) launchClaude(key string, pane *board.TmuxPane, panes []board.TmuxPane, dir, id, prompt string, cols, rows int, resume bool) (string, error) {
	name := ""
	if pane != nil {
		name = pane.Session
	} else {
		var err error
		if name, err = o.Term.ClaudeName(key, paneSessions(panes)); err != nil {
			return "", err
		}
	}
	conv := []string{"--session-id", id}
	if resume {
		conv = []string{"--resume", id}
	}
	args := slices.Concat(conv, []string{"-n", name}, terminal.ModeArgs(o.Term.SessionMode(id)), []string{"--settings", terminal.InProcessTeammates})
	if prompt != "" {
		args = append(args, terminal.PromptArgs(prompt)...)
	}
	argv, standIn := o.submitArgv(key, id, prompt, args...)
	var launch []string
	if standIn {
		launch = argv
	}
	if pane != nil {
		if !fsx.IsDir(dir) {
			dir = ""
		}
		tag := ""
		if standIn {
			tag = terminal.LaunchJSON(argv)
		}
		cmds := terminal.RespawnCommands(name, dir, argv, id, tag)
		if !pane.Dead {
			cmds[0] = slices.Insert(cmds[0], 1, "-k")
		}
		_, err := o.Term.Tmux.Run(cmds...)
		return name, o.resumed(resume, id, name, err)
	}
	if !fsx.IsDir(dir) {
		dir = o.S.Cfg.EffectiveTicketCwd()
	}
	err := o.Term.Tmux.NewSession(terminal.NewSessionCmd{Name: name, Dir: dir, Cols: cols, Rows: rows, Env: terminal.AgentEnv, Argv: argv,
		Tags: terminal.SessionTags(filepath.Join(o.S.Cfg.EffectiveSpacesDir(), key), key, keys.SessionClaude, terminal.TicketRole, id, launch), KeepDead: true})
	return name, o.resumed(resume, id, name, err)
}

// resumed settles the restart's row of conversation id once a resume of it runs in session name (Home's
// and the header's Resume take this path), and answers err as it is.
func (o *TicketTool) resumed(resume bool, id, name string, err error) error {
	if r := terminal.RestartOf(o.S); resume && err == nil && r != nil {
		r.Resumed(id, name, "route")
	}
	return err
}

// submitArgv is the pane command running claude with args, through the terminals' claude command.
// A configured ticket_command runs instead, with {key}, {session_id} and {prompt} filled in, so
// that testing never starts claude.
func (o *TicketTool) submitArgv(key, id, prompt string, args ...string) (argv []string, standIn bool) {
	if cmd := o.S.Cfg.TicketCommand; len(cmd) > 0 {
		return terminal.FillTicketCommand(cmd, key, id, prompt), true
	}
	return terminal.WithArgs(o.Term.Claude, args...), false
}

// TypePrompt types a prompt into a session's claude and submits it, cleaned first as a paste is
// (SanitizePaste: CRLF and lone CRs become LFs, escape and the other control characters go, so that
// no character of it acts as a key): a prompt of one plain line as keys, the pane leaving copy mode
// first (a wheel scroll in its terminal leaves it there, where typed keys run copy-mode commands);
// one of more lines, or with a tab, which typed would drive claude's input, as one bracketed paste
// (PasteMessage), as each line typed would be sent on its own, or nothing and ErrNoPaste when the pane
// takes no paste now. Enter follows a moment later, as a key of its own: arriving in one burst with
// the text, it can be taken for part of a paste; when it fails, the error is ErrNotEntered. The
// prompt is input to the session, as keys typed into its terminal are (InputLog).
func (o *TicketTool) TypePrompt(name, prompt string) error {
	prompt = terminal.SanitizePaste(prompt)
	if config.AsPaste(prompt) {
		if err := terminal.PasteMessage(o.Term.Tmux, name, prompt, o.Term.PasteRaw()); err != nil {
			return err
		}
		terminal.InputLogOf(o.S).Note(name, o.Now())
	} else {
		terminal.InputLogOf(o.S).Note(name, o.Now())
		if err := o.Term.Tmux.ExitCopyMode(name); err != nil {
			return err
		}
		if _, err := o.Term.Tmux.Run([]string{"send-keys", "-t", terminal.TargetPane(name), "-l", "--", prompt}); err != nil {
			return err
		}
	}
	time.Sleep(o.EnterDelay)
	if _, err := o.Term.Tmux.Run([]string{"send-keys", "-t", terminal.TargetPane(name), "Enter"}); err != nil {
		return fmt.Errorf("%w: %w", ErrNotEntered, err)
	}
	return nil
}

// RunLocked runs one CLI command for a request under the CLI lock, to its end even when the client
// leaves; false when the client left while it waited for the lock, which it answered.
func (o *TicketTool) RunLocked(w http.ResponseWriter, r *http.Request, args ...string) (writes.CLIStep, bool) {
	if !o.WaitCLI(w, r) {
		return writes.CLIStep{}, false
	}
	defer o.UnlockCLI()
	return o.RunCLI(context.WithoutCancel(r.Context()), args...), true
}

// WaitCLI takes the CLI lock for a request, waiting for a running refresh or cleanup; false when
// the client left first.
func (o *TicketTool) WaitCLI(w http.ResponseWriter, r *http.Request) bool {
	if err := o.LockCLI(r.Context()); err != nil {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, fmt.Errorf("gave up waiting for another ticket command: %w", err))
		return false
	}
	return true
}

// LedgerEntry checks a ticket key from a request: one the CLI can name, whose ledger file holds that
// very key (the file system may ignore case).
func (o *TicketTool) LedgerEntry(key string) (ledgerpkg.LedgerTicket, int, error) {
	if !keys.TicketKeyRe.MatchString(key) {
		return ledgerpkg.LedgerTicket{}, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key)
	}
	data, err := os.ReadFile(filepath.Join(o.S.Cfg.EffectiveTicketsDir(), key+".json"))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return ledgerpkg.LedgerTicket{}, http.StatusNotFound, fmt.Errorf("unknown ticket %s", key)
	case err != nil:
		return ledgerpkg.LedgerTicket{}, http.StatusInternalServerError, err
	}
	t, err := httpx.DecodeLoose[ledgerpkg.LedgerTicket](data)
	switch {
	case err != nil:
		return ledgerpkg.LedgerTicket{}, http.StatusConflict, fmt.Errorf("the ledger entry of %s is being written; try again", key)
	case t.Key != key:
		return ledgerpkg.LedgerTicket{}, http.StatusNotFound, fmt.Errorf("unknown ticket %s", key)
	}
	return t, 0, nil
}

// ClaudeSession is the ticket's Claude session in the terminals, the one DeliverPrompt types into
// or resumes; "" when it has none.
func (o *TicketTool) ClaudeSession(key string) string {
	panes, err := o.Panes()
	if pane := TicketPane(panes, key); err == nil && pane != nil {
		return pane.Session
	}
	return ""
}

// ConflictExternal is the conflict of a ticket whose claude runs outside Workbench's terminals,
// where the user pastes the prompt.
const ConflictExternal = "external"

// ErrNotEntered is a prompt typed into a claude whose Enter failed: the text waits in its input, and
// typing it again would double it.
var ErrNotEntered = errors.New("the prompt was typed, but its Enter failed")

// errTicketToolOff answers the routes that run the ticket tool while there is none.
var errTicketToolOff = errors.New("the ticket tool is off: set ticket_cli (docs/configuration.md#ticket_cli)")

const SubmitResumed = "resumed" // its conversation resumed on the prompt

const SubmitStarted = "started" // a new conversation started on the prompt

const SubmitTyped = "typed" // typed into its idle claude

// TicketsBySrv holds each server's ticket routes, which its dashboard reports on.
var TicketsBySrv serverpkg.PerServer // *server -> *TicketOps

// NewTicketTool is the ticket tool of server s: its CLI and the terminals where a ticket's sessions run.
func NewTicketTool(s *serverpkg.Server) *TicketTool {
	return &TicketTool{S: s, Term: terminal.NewTerminals(s), Login: s.Cfg.LoginExec(), Env: s.Cfg.CLIEnvironment(os.Getenv),
		SrcDir: s.Cfg.EffectiveClonesDir(), Timeout: TicketCLITimeout, Now: time.Now, EnterDelay: promptEnterDelay, IdleWait: idleWait, IdlePoll: idlePoll,
		CLI: make(chan struct{}, 1), Branches: map[string]BranchCheck{}, submits: map[string]string{}, Notes: map[string]board.AutoCleanNote{}}
}

const idlePoll = 500 * time.Millisecond // how often the registry is read meanwhile

const idleWait = time.Minute // how long a resumed claude may take to go idle before /cd is typed

const promptEnterDelay = 300 * time.Millisecond // between a prompt typed into claude and its Enter

const TicketCLITimeout = 3 * time.Minute // a refresh, and every other CLI command
