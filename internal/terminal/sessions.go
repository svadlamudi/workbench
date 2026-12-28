//go:build darwin || linux

package terminal

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
	"unicode/utf8"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
)

// Session kinds (@cb_kind) and roles (@cb_role).
const (
	TicketRole = "ticket"
	AdhocRole  = "adhoc"
)

const (
	// InProcessTeammates keeps Claude's agent teams inside claude: under tmux they would split the
	// pane, and a session's pane is a browser terminal.
	InProcessTeammates = `{"teammateMode":"in-process"}`
	// EffortEnv is claude's effort as an environment variable. Set by the env of the user's settings,
	// it outranks --effort and claude's own environment; only a launch's --settings outranks it.
	EffortEnv = "CLAUDE_CODE_EFFORT_LEVEL"
	// MaxExtra bounds the extra instructions. The prompt travels once in the tmux call creating a
	// ticket session, which then fits tmux's one-message limit (maxTmuxCommand) with room to
	// spare, the ticket operation's message at its cap too (MaxTicketStart);
	// TestTicketLaunchFitsTmux tries the largest launch on tmux.
	MaxExtra = 8 << 10
	// NoConversation is the error of a resume of a conversation claude never wrote, which claude
	// --resume would refuse with "No conversation found".
	NoConversation = "no-conversation"
	// PlannerFable and PlannerCodex are the planners other than the session: a Fable subagent, and
	// Codex CLI on the model its config names.
	PlannerFable = "fable"
	PlannerCodex = keys.SessionCodex
	// NoDirectory is the error of a resume of a conversation whose directory is gone: claude --resume
	// only continues a conversation from the directory it lives in.
	NoDirectory = "no-directory"
)

var (
	ModelRe = regexp.MustCompile(`^[A-Za-z0-9._\[\]-]{1,64}$`)
	UUIDRe  = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	// EffortLevels are the values claude --help lists for --effort.
	EffortLevels = []string{"low", "medium", "high", "xhigh", "max"}
	// ReviewEfforts are the review efforts a ticket session starts with: auto, which leaves the review
	// to the ticket operation's own judgment, then the levels, lightest first.
	ReviewEfforts = []string{keys.ReviewAuto, "light", "medium", "high", "max"}
	// PlanEfforts are the plan efforts a ticket session starts with, how much research its plan
	// takes: auto, which leaves that to the ticket operation's own judgment, then the levels, lightest
	// first.
	PlanEfforts = []string{keys.PlanAuto, "light", "medium", "high", "max"}
	// CodexEffortLevels are the model_reasoning_effort values the models of the codex installed
	// (0.160.1) offer; none of them takes minimal or none.
	CodexEffortLevels = []string{"low", "medium", "high", "xhigh", "max", "ultra"}
	// Planners are who drafts a ticket session's plan: the session itself, then a Fable subagent or
	// Codex, each at one of its efforts (PlannerEfforts).
	Planners = []string{keys.PlannerSession, PlannerFable, PlannerCodex}
	// PlannerEfforts are the efforts of each planner but the session, which plans at its own.
	PlannerEfforts = map[string][]string{PlannerFable: EffortLevels, PlannerCodex: CodexEffortLevels}
	// kindSuffix lists the kinds of ad-hoc sessions, and names shells and codex <base>-<suffix>-<n>;
	// claude sessions are <base>-<n> (sessionnames.go).
	kindSuffix = map[string]string{keys.SessionShell: "sh", keys.SessionClaude: "claude", keys.SessionCodex: "codex"}
	// AgentEnv is the session environment of claude and codex: no oh-my-zsh update prompt, and
	// truecolor, which claude lowers to 256 colours under tmux unless CLAUDE_CODE_TMUX_TRUECOLOR
	// is set, although this tmux passes RGB on to xterm.js.
	AgentEnv = []string{keys.NoAutoUpdate, "COLORTERM=truecolor", "CLAUDE_CODE_TMUX_TRUECOLOR=1"}
)

// termSession is one tmux session as GET /api/sessions reports it.
type termSession struct {
	Name          string `json:"name"`
	Kind          string `json:"kind"`
	Role          string `json:"role"`
	Ticket        string `json:"ticket"`
	Workspace     string `json:"workspace"`
	ClaudeSession string `json:"claudeSession"`
	Title         string `json:"title"`
	Command       string `json:"command"`
	Cwd           string `json:"cwd"`
	Dead          bool   `json:"dead"`
	DeadStatus    *int   `json:"deadStatus"` // exit status of a dead pane; null if a signal killed it
	Attached      int    `json:"attached"`   // clients attached
	Activity      int64  `json:"activity"`   // unix time of the last output
	Created       int64  `json:"created"`    // unix time
	// Model and PermissionMode are what the launch names (LaunchFlags): "" is claude's default.
	Model          string `json:"model"`
	PermissionMode string `json:"permissionMode"`

	launch string // @cb_launch, the pane command as a JSON array
}

// termSessionFields are read for every pane with one list-panes call, separated by \x1f: tmux
// strips control characters from titles and prints the separator as is.
var termSessionFields = []string{"session_name", "@cb_kind", "@cb_role", "@cb_ticket", "@cb_workspace",
	"@cb_claude_session", "@cb_launch", "pane_title", "pane_current_command", "pane_current_path", "pane_dead",
	"pane_dead_status", "session_attached", "window_activity", "session_created", "window_active", "pane_active"}

// Sessions lists the server's sessions, each with its active pane. No server means no sessions.
func (tm *Terminals) Sessions() ([]termSession, error) {
	parts := make([]string, len(termSessionFields))
	for i, f := range termSessionFields {
		parts[i] = "#{" + f + "}"
	}
	out, err := tm.Tmux.Run([]string{"list-panes", "-a", "-F", strings.Join(parts, "\x1f")})
	if errors.Is(err, ErrNoSession) {
		return []termSession{}, nil
	}
	if err != nil {
		return nil, err
	}
	return parseTermSessions(out, tm.Host), nil
}

// parseTermSessions reads list-panes output, keeping each session's active pane, oldest session
// first. A title equal to host is tmux's default, not one a program set.
func parseTermSessions(out, host string) []termSession {
	list := []termSession{}
	for line := range strings.SplitSeq(out, "\n") {
		vals := strings.Split(line, "\x1f")
		if len(vals) != len(termSessionFields) {
			continue
		}
		f := map[string]string{}
		for i, name := range termSessionFields {
			f[name] = vals[i]
		}
		if f["window_active"] != "1" || f["pane_active"] != "1" {
			continue
		}
		s := termSession{
			Name: f["session_name"], Kind: f["@cb_kind"], Role: f["@cb_role"], Ticket: f["@cb_ticket"],
			Workspace: f["@cb_workspace"], ClaudeSession: f["@cb_claude_session"], Title: f["pane_title"],
			Command: f["pane_current_command"], Cwd: f["pane_current_path"], Dead: f["pane_dead"] == "1",
			launch: f["@cb_launch"],
		}
		if s.Title == host {
			s.Title = ""
		}
		s.Model, s.PermissionMode = LaunchFlags(s.launch)
		if n, err := strconv.Atoi(f["pane_dead_status"]); err == nil && s.Dead {
			s.DeadStatus = &n
		}
		s.Attached, _ = strconv.Atoi(f["session_attached"])
		s.Activity, _ = strconv.ParseInt(f["window_activity"], 10, 64)
		s.Created, _ = strconv.ParseInt(f["session_created"], 10, 64)
		list = append(list, s)
	}
	slices.SortStableFunc(list, func(a, b termSession) int {
		return cmp.Or(cmp.Compare(a.Created, b.Created), strings.Compare(a.Name, b.Name))
	})
	return list
}

// Session finds one session by name.
func (tm *Terminals) Session(name string) (termSession, error) {
	list, err := tm.Sessions()
	if err != nil {
		return termSession{}, err
	}
	for _, s := range list {
		if s.Name == name {
			return s, nil
		}
	}
	return termSession{}, ErrNoSession
}

// handleList is GET /api/sessions, optionally only those of ?workspace=<path>.
func (tm *Terminals) handleList(w http.ResponseWriter, r *http.Request) {
	list, err := tm.Sessions()
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	if ws := r.FormValue("workspace"); ws != "" {
		ws = filepath.Clean(ws)
		list = slices.DeleteFunc(list, func(s termSession) bool { return s.Workspace != ws })
	}
	httpx.WriteJSON(w, list)
}

// handleCreate is POST /api/sessions {kind, workspace, cwd?, cols, rows}: an ad-hoc shell,
// claude or codex session working in the workspace, named <base>-sh-<n>, <base>-<n> or
// <base>-codex-<n>.
func (tm *Terminals) handleCreate(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	kind := v.Get("kind")
	suffix, ok := kindSuffix[kind]
	if !ok {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("unknown session kind %q", kind))
		return
	}
	workspace, cwd, err := sessionDirs(v.Get("workspace"), v.Get("cwd"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	cols, rows := TermSize(v.Get("cols"), v.Get("rows"))
	tm.Mu.Lock()
	defer tm.Mu.Unlock()
	base, ticket := tm.SessionBase(workspace)
	name, err := tm.adhocName(kind, base, suffix)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	claudeSession := ""
	if kind == keys.SessionClaude {
		claudeSession = textx.NewUUID()
	}
	argv := adhocArgv(kind, name, claudeSession, tm.startMode(""), tm.Shell, tm.Claude, tm.Codex)
	n := NewSessionCmd{Name: name, Dir: cwd, Cols: cols, Rows: rows, Argv: argv,
		Tags: SessionTags(workspace, ticket, kind, AdhocRole, claudeSession, argv), KeepDead: kind != keys.SessionShell}
	if n.KeepDead {
		n.Env = AgentEnv
	}
	if err := tm.Tmux.NewSession(n); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	httpx.WriteJSON(w, map[string]string{"name": name})
}

// sessionDirs checks a session's workspace and working directory: the workspace is an absolute
// path, and the working directory (the workspace by default; relative to it) an existing
// directory inside it, also once symlinks are resolved. It returns the workspace as given, which
// names its project, and the working directory resolved, which is the one checked.
func sessionDirs(workspace, cwd string) (string, string, error) {
	if !filepath.IsAbs(workspace) {
		return "", "", errors.New("workspace must be an absolute path")
	}
	if textx.HasControlChar(workspace + cwd) {
		return "", "", errors.New("control character in a path")
	}
	workspace = filepath.Clean(workspace)
	if cwd == "" {
		cwd = workspace
	} else if !filepath.IsAbs(cwd) {
		cwd = filepath.Join(workspace, cwd)
	}
	cwd = filepath.Clean(cwd)
	if !Within(workspace, cwd) {
		return "", "", errors.New("cwd is outside the workspace")
	}
	real, err := existingDir(cwd)
	if err != nil {
		return "", "", err
	}
	if realWS, err := filepath.EvalSymlinks(workspace); err != nil || !Within(realWS, real) {
		return "", "", errors.New("cwd is outside the workspace once symlinks are resolved")
	}
	return workspace, real, nil
}

// Within reports whether path is dir or inside it; both are clean absolute paths.
func Within(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, "../")
}

// existingDir resolves the symlinks in path, which must name a directory.
func existingDir(path string) (string, error) {
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", fmt.Errorf("%s is not a directory", path)
	}
	if fi, err := os.Stat(real); err != nil || !fi.IsDir() {
		return "", fmt.Errorf("%s is not a directory", path)
	}
	return real, nil
}

// SessionBase is the stem of a workspace's session names, with its ticket: the key of a ticket
// space, <spaces_dir>/<KEY>, or of a group of its stack (StackTicketPath), else the workspace's project
// id. An ask space (spaces.AskspaceRoot) names its sessions after its folder but is no ticket's.
func (tm *Terminals) SessionBase(workspace string) (base, ticket string) {
	spaces := tm.S.Cfg.EffectiveSpacesDir()
	if space := ledger.StackTicketPath(spaces, workspace); filepath.Dir(space) == filepath.Clean(spaces) {
		if key := filepath.Base(space); SessionNameRe.MatchString(key) {
			if _, ask := spacespkg.AskspaceRoot(spaces, space); ask {
				return key, ""
			}
			return key, key
		}
	}
	tm.S.Mu.Lock()
	for _, p := range tm.S.Projects {
		if p.Cfg.Path == workspace {
			base = p.Cfg.ID
		}
	}
	tm.S.Mu.Unlock()
	return cmp.Or(base, textx.Slugify(filepath.Base(workspace))), ""
}

// adhocName names an ad-hoc session of a kind: a claude session the next of base's Claude sessions,
// another kind <base>-<suffix>-<n>. The caller holds tm.mu.
func (tm *Terminals) adhocName(kind, base, suffix string) (string, error) {
	if kind != keys.SessionClaude {
		return tm.freeName(base, suffix)
	}
	list, err := tm.Sessions()
	if err != nil {
		return "", err
	}
	return tm.ClaudeName(base, sessionNamesIn(list))
}

// freeName returns <base>-<suffix>-<n> with the smallest n no session has. The caller holds tm.mu.
func (tm *Terminals) freeName(base, suffix string) (string, error) {
	out, err := tm.Tmux.Run([]string{"list-sessions", "-F", "#{session_name}"})
	if err != nil && !errors.Is(err, ErrNoSession) {
		return "", err
	}
	taken := map[string]bool{}
	for name := range strings.SplitSeq(out, "\n") {
		taken[name] = true
	}
	for n := 1; ; n++ {
		tail := "-" + suffix + "-" + strconv.Itoa(n)
		name := base[:min(len(base), 64-len(tail))] + tail
		if !taken[name] {
			return name, nil
		}
	}
}

// adhocArgv is the pane command of an ad-hoc session, claudeCmd and codexCmd being the commands that
// run claude and codex. claude gets a known session id, so the session can be resumed once it exits,
// and the permission mode mode (none when "").
func adhocArgv(kind, name, claudeSession, mode string, shell, claudeCmd, codexCmd []string) []string {
	switch kind {
	case keys.SessionClaude:
		return WithArgs(claudeCmd, slices.Concat([]string{"--session-id", claudeSession, "-n", name}, ModeArgs(mode), []string{"--settings", InProcessTeammates})...)
	case keys.SessionCodex:
		return slices.Clone(codexCmd)
	}
	return slices.Clone(shell)
}

// ModeArgs are claude's --permission-mode mode, none when mode is "".
func ModeArgs(mode string) []string {
	if mode == "" {
		return nil
	}
	return []string{"--permission-mode", mode}
}

// startMode is the permission mode a claude session starts with: pick, else Settings'
// (TicketDefaults.Mode), read at each start so that a change in Settings takes the next one.
func (tm *Terminals) startMode(pick string) string {
	return cmp.Or(pick, tm.S.Cfg.TicketDefaults.Mode())
}

// WithArgs is a pane command followed by more arguments.
func WithArgs(cmd []string, args ...string) []string {
	return append(slices.Clone(cmd), args...)
}

// SessionTags are the user options that tell the workbench what a session is. launch, the pane
// command a resume may rerun, is kept only when given.
func SessionTags(workspace, ticket, kind, role, claudeSession string, launch []string) [][2]string {
	tags := [][2]string{
		{"@cb_workspace", workspace}, {"@cb_ticket", ticket}, {"@cb_kind", kind}, {"@cb_role", role},
		{"@cb_claude_session", claudeSession}, {"@cb_created", strconv.FormatInt(time.Now().Unix(), 10)},
	}
	if launch != nil {
		tags = append(tags, [2]string{"@cb_launch", LaunchJSON(launch)})
	}
	return tags
}

// LaunchJSON encodes a pane command for @cb_launch. It leaves <, > and & as they are, which
// json.Marshal would make six bytes each: the call setting it must fit one tmux message.
func LaunchJSON(argv []string) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(argv)
	return strings.TrimSuffix(b.String(), "\n")
}

// TicketInput is what the New Ticket Session dialog sends.
type TicketInput struct {
	Ticket string // a Jira key or link, or a no-ticket key (nt-<slug>)
	Model  string // optional, claude --model
	Effort string // optional, claude --effort
	Review string // optional, the review effort (ReviewEfforts); "" is auto
	Plan   string // optional, the plan effort (PlanEfforts); "" is auto
	// Planner, optional, drafts the plan (Planners), "" is the session; PlannerEffort, optional, is its
	// effort (PlannerEfforts), "" its own default.
	Planner, PlannerEffort string
	Extra                  string // optional instructions after the ticket operation's message
	// Repos, optional, are the repos the workspace takes; QAEnv, optional, where it verifies
	// (QAEnvs); PermissionMode, optional, claude's --permission-mode (PermissionModes); StopAfter,
	// optional, a step the session stops after (StopAfters). An empty QAEnv or PermissionMode takes
	// ticket_defaults'.
	Repos                            []string
	QAEnv, PermissionMode, StopAfter string
}

// QAEnvs are the QA envs a ticket session verifies on: its own sandbox, or the shared dev env.
var QAEnvs = []string{"sandbox", "dev"}

// PermissionModes are claude's --permission-mode values a ticket session may start with.
var PermissionModes = []string{"default", "acceptEdits", "plan", "auto", "bypassPermissions"}

// StopAfters are the steps a ticket session may be asked to stop after.
var StopAfters = []string{"research"}

var repoNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)

// StartOptions checks the start options past the efforts, each optional: the repos, the QA env,
// the permission mode and the step to stop after, with the defaults filling the QA env and the
// permission mode left empty.
func StartOptions(in TicketInput, def configpkg.TicketDefaults) (repos []string, qaEnv, mode, stopAfter string, err error) {
	for _, r := range in.Repos {
		if r = strings.TrimSpace(r); r == "" {
			continue
		}
		if !repoNameRe.MatchString(r) {
			return nil, "", "", "", fmt.Errorf("invalid repo %q", r)
		}
		if !slices.Contains(repos, r) {
			repos = append(repos, r)
		}
	}
	qaEnv = cmp.Or(strings.ToLower(strings.TrimSpace(in.QAEnv)), def.QAEnv)
	if qaEnv != "" && !slices.Contains(QAEnvs, qaEnv) {
		return nil, "", "", "", fmt.Errorf("invalid QA env %q, want one of %s", qaEnv, strings.Join(QAEnvs, ", "))
	}
	mode = cmp.Or(strings.TrimSpace(in.PermissionMode), def.PermissionMode)
	if mode != "" && !slices.Contains(PermissionModes, mode) {
		return nil, "", "", "", fmt.Errorf("invalid permission mode %q, want one of %s", mode, strings.Join(PermissionModes, ", "))
	}
	stopAfter = strings.ToLower(strings.TrimSpace(in.StopAfter))
	if stopAfter != "" && !slices.Contains(StopAfters, stopAfter) {
		return nil, "", "", "", fmt.Errorf("invalid stop after %q, want one of %s", stopAfter, strings.Join(StopAfters, ", "))
	}
	return repos, qaEnv, mode, stopAfter, nil
}

// startLines are the lines of a ticket's first message that give the start options past the
// efforts: Repos, QA env, Stop after and, when ticket_defaults sets one, Max passes.
func startLines(repos []string, qaEnv, stopAfter string, maxPasses int) []string {
	var out []string
	if len(repos) > 0 {
		out = append(out, configpkg.ReposLine(repos))
	}
	if qaEnv != "" {
		out = append(out, configpkg.QAEnvLine(qaEnv))
	}
	if stopAfter != "" {
		out = append(out, configpkg.StopAfterLine(stopAfter))
	}
	if maxPasses > 0 {
		out = append(out, configpkg.MaxPassesLine(maxPasses))
	}
	return out
}

// RepoList reads repos given as repeated values, comma-separated, or both.
func RepoList(values []string) []string {
	var out []string
	for _, v := range values {
		for r := range strings.SplitSeq(v, ",") {
			if r = strings.TrimSpace(r); r != "" {
				out = append(out, r)
			}
		}
	}
	return out
}

// ticketLaunch is a checked ticket session: its key, claude's model and effort, and the first prompt;
// its permission mode, and pick, the mode the start named itself ("" when Settings' gave it).
type ticketLaunch struct {
	key, model, effort, prompt string
	permissionMode, pick       string
}

// errTicketPrompt is a first prompt the ticket operation cannot word, whatever the input: its prompt
// file gone or wrong, or its message over its cap.
var errTicketPrompt = errors.New("the ticket operation cannot word the first prompt")

// newTicketLaunch checks the dialog's input, the key, the model and effort, the review effort, the
// plan options and the extra instructions, and words the first prompt of the session sessionID: the
// ticket operation's message (TicketMessage), its options' lines, then the extra instructions. A
// message the extra instructions alone make too long is the input's error; any other the config's,
// errTicketPrompt.
func newTicketLaunch(cfg *configpkg.Config, in TicketInput, sessionID string) (ticketLaunch, error) {
	key, ok := ParseTicketKey(in.Ticket)
	if !ok {
		return ticketLaunch{}, fmt.Errorf("not a ticket key, Jira link or nt- key: %q", in.Ticket)
	}
	model, effort, err := LaunchOptions(in.Model, in.Effort)
	if err != nil {
		return ticketLaunch{}, err
	}
	var opts configpkg.TicketOptions
	if opts.Review, err = ReviewOption(in.Review); err != nil {
		return ticketLaunch{}, err
	}
	if opts.Plan, opts.Planner, opts.PlannerEffort, err = PlanOptions(in.Plan, in.Planner, in.PlannerEffort); err != nil {
		return ticketLaunch{}, err
	}
	repos, qaEnv, mode, stopAfter, err := StartOptions(in, cfg.TicketDefaults)
	if err != nil {
		return ticketLaunch{}, err
	}
	extra := strings.TrimSpace(in.Extra)
	if len(extra) > MaxExtra || strings.ContainsRune(extra, 0) || !utf8.ValidString(extra) {
		return ticketLaunch{}, fmt.Errorf("extra instructions must be UTF-8 text of at most %d bytes", MaxExtra)
	}
	if lines := startLines(repos, qaEnv, stopAfter, cfg.TicketDefaults.MaxPasses); len(lines) > 0 {
		extra = strings.TrimSpace(strings.Join(lines, "\n") + "\n\n" + extra)
	}
	prompt, err := cfg.TicketMessage(key, opts, extra, sessionID)
	switch {
	case err == nil:
		return ticketLaunch{key: key, model: model, effort: effort, prompt: prompt, permissionMode: cmp.Or(mode, cfg.TicketDefaults.Mode()), pick: strings.TrimSpace(in.PermissionMode)}, nil
	case extra != "":
		if _, alone := cfg.TicketMessage(key, opts, "", sessionID); alone == nil {
			return ticketLaunch{}, err
		}
	}
	return ticketLaunch{}, fmt.Errorf("%w: %w", errTicketPrompt, err)
}

// argv is the launch's pane command: claude, run by claudeCmd, with the given session id and name,
// starting on the prompt. A configured ticket_command replaces it, with {key}, {session_id} and
// {prompt} filled in, and standIn says so.
func (l ticketLaunch) argv(sessionID, name string, ticketCommand, claudeCmd []string) (argv []string, standIn bool) {
	if len(ticketCommand) > 0 {
		return FillTicketCommand(ticketCommand, l.key, sessionID, l.prompt), true
	}
	args := []string{"--session-id", sessionID, "-n", name, "--settings", SessionSettings(l.effort)}
	if l.model != "" {
		args = append(args, "--model", l.model)
	}
	if l.effort != "" {
		args = append(args, "--effort", l.effort)
	}
	if l.permissionMode != "" {
		args = append(args, "--permission-mode", l.permissionMode)
	}
	return WithArgs(claudeCmd, append(args, PromptArgs(l.prompt)...)...), false
}

// PromptArgs are claude's arguments of a prompt to start on: the prompt, after "--" when it starts
// with a dash, as a template or a prompt file's text may (front matter, a list), which claude would
// take for an option and exit on. One that does not stays the plain argument it always was.
func PromptArgs(prompt string) []string {
	if strings.HasPrefix(prompt, "-") {
		return []string{"--", prompt}
	}
	return []string{prompt}
}

// SessionSettings is a ticket session's --settings: its agent teams in process, and given an effort,
// that effort as EffortEnv, so that it wins over one the user's settings give every claude.
func SessionSettings(effort string) string {
	if effort == "" {
		return InProcessTeammates
	}
	b, _ := json.Marshal(map[string]any{"teammateMode": "in-process", "env": map[string]string{EffortEnv: effort}})
	return string(b)
}

// EffortArgs are the flags of a print-mode claude's effort: --effort, and --settings giving it as
// EffortEnv, which a user's settings would otherwise override; none without an effort.
func EffortArgs(effort string) []string {
	if effort == "" {
		return nil
	}
	b, _ := json.Marshal(map[string]any{"env": map[string]string{EffortEnv: effort}})
	return []string{"--effort", effort, "--settings", string(b)}
}

// LaunchOptions checks a ticket session's claude --model and --effort, both optional, and returns
// them trimmed, the effort in lower case.
func LaunchOptions(model, effort string) (string, string, error) {
	model, effort = strings.TrimSpace(model), strings.ToLower(strings.TrimSpace(effort))
	if model != "" && !ModelRe.MatchString(model) {
		return "", "", fmt.Errorf("invalid model %q", model)
	}
	if effort != "" && !slices.Contains(EffortLevels, effort) {
		return "", "", fmt.Errorf("invalid effort %q, want one of %s", effort, strings.Join(EffortLevels, ", "))
	}
	return model, effort, nil
}

// ReviewOption checks a ticket session's review effort, optional, and returns it trimmed, in lower
// case: "", auto or a level of ReviewEfforts.
func ReviewOption(review string) (string, error) {
	review = strings.ToLower(strings.TrimSpace(review))
	if review != "" && !slices.Contains(ReviewEfforts, review) {
		return "", fmt.Errorf("invalid review effort %q, want one of %s", review, strings.Join(ReviewEfforts, ", "))
	}
	return review, nil
}

// PlanOptions checks a ticket session's plan options, each optional, and returns them trimmed, in
// lower case: the plan effort, "", auto or a level of PlanEfforts; the planner, "" or one of
// Planners; and the planner's effort, "" or one of the planner's (PlannerEfforts), which only a
// planner other than the session takes.
func PlanOptions(plan, planner, effort string) (string, string, string, error) {
	plan, planner, effort = strings.ToLower(strings.TrimSpace(plan)), strings.ToLower(strings.TrimSpace(planner)), strings.ToLower(strings.TrimSpace(effort))
	if plan != "" && !slices.Contains(PlanEfforts, plan) {
		return "", "", "", fmt.Errorf("invalid plan effort %q, want one of %s", plan, strings.Join(PlanEfforts, ", "))
	}
	if planner != "" && !slices.Contains(Planners, planner) {
		return "", "", "", fmt.Errorf("invalid planner %q, want one of %s", planner, strings.Join(Planners, ", "))
	}
	if effort == "" {
		return plan, planner, "", nil
	}
	levels, ok := PlannerEfforts[planner]
	switch {
	case !ok:
		return "", "", "", fmt.Errorf("a planner effort takes a planner, %s: the session plans at its own effort", strings.Join(Planners[1:], " or "))
	case !slices.Contains(levels, effort):
		return "", "", "", fmt.Errorf("invalid planner effort %q for %s, want one of %s", effort, planner, strings.Join(levels, ", "))
	}
	return plan, planner, effort, nil
}

// FillTicketCommand is a ticket_command with its placeholders filled in.
func FillTicketCommand(cmd []string, key, sessionID, prompt string) []string {
	fill := strings.NewReplacer("{key}", key, "{session_id}", sessionID, "{prompt}", prompt)
	argv := make([]string, len(cmd))
	for i, a := range cmd {
		argv[i] = fill.Replace(a)
	}
	return argv
}

// ParseTicketKey takes a ticket key: a no-ticket key (nt-<slug>) as it is, in lower case only, else
// a Jira key as ParseJiraKey reads one.
func ParseTicketKey(s string) (string, bool) {
	if key := strings.TrimSpace(s); keys.IsNoTicketKey(key) {
		return key, true
	}
	return ParseJiraKey(s)
}

// ParseJiraKey takes a Jira key from a bare key in any case, a browse link
// (.../browse/PROJ-123) or a board link (...?selectedIssue=PROJ-123).
func ParseJiraKey(s string) (string, bool) {
	s = strings.TrimSpace(s)
	if strings.ContainsAny(s, "/?") {
		if !strings.Contains(s, "://") {
			s = "https://" + s
		}
		u, err := url.Parse(s)
		if err != nil {
			return "", false
		}
		_, rest, browse := strings.Cut(u.Path, "/browse/")
		switch issue := u.Query().Get("selectedIssue"); {
		case issue != "":
			s = issue
		case browse:
			s, _, _ = strings.Cut(rest, "/")
		default:
			return "", false
		}
	}
	key := strings.ToUpper(s)
	return key, keys.JiraKeyRe.MatchString(key) && len(key) <= keys.MaxNoTicketKey
}

// handleTicket is POST /api/sessions/ticket {ticket, cols, rows, model?, effort?, review?, plan?,
// planner?, plannerEffort?, extra?, replace?}: Claude Code on the ticket's first prompt in a new
// session <KEY>-<n>, from ticket_cwd. When the ticket has its own session already it answers 409
// {name, error, dead} with that session's name, dead telling whether its claude exited; with replace,
// one whose claude exited starts again with the new options in its pane, keeping its name.
func (tm *Terminals) handleTicket(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	replace, _ := strconv.ParseBool(v.Get("replace"))
	cols, rows := TermSize(v.Get("cols"), v.Get("rows"))
	in := TicketInput{Ticket: v.Get("ticket"), Model: v.Get("model"), Effort: v.Get("effort"), Review: v.Get("review"), Plan: v.Get("plan"),
		Planner: v.Get("planner"), PlannerEffort: v.Get("plannerEffort"), Extra: v.Get("extra"),
		Repos: RepoList(v["repos"]), QAEnv: v.Get("qaEnv"), PermissionMode: v.Get("permissionMode"), StopAfter: v.Get("stopAfter")}
	started, code, err := tm.StartTicket(in, replace, cols, rows)
	if err != nil {
		WriteStartError(w, code, err)
		return
	}
	httpx.WriteJSON(w, started)
}

// TicketStarted is a ticket session started, as POST /api/sessions/ticket answers it.
type TicketStarted struct {
	Name      string `json:"name"`
	Key       string `json:"key"`
	SessionID string `json:"sessionId"`
	Workspace string `json:"workspace"`
}

// ticketExists is a ticket session that exists already; dead tells whether its claude exited.
type ticketExists struct {
	name string
	dead bool
}

func (e *ticketExists) Error() string {
	msg := "session " + e.name + " already exists"
	if e.dead {
		msg += " and its claude exited"
	}
	return msg
}

// ticketStart is a ticket launch that passed the checks StartTicket makes before it looks at the
// sessions: the launch, the session id it takes, where it starts and its workspace.
type ticketStart struct {
	l                   ticketLaunch
	sid, cwd, workspace string
}

// newTicketStart checks a launch as StartTicket does before it looks at the sessions: the input, the
// first prompt the ticket operation words for the session id it takes, ticket_cwd, and whether the
// launch fits a tmux call. code is the HTTP status of a failure.
func (tm *Terminals) newTicketStart(in TicketInput, cols, rows int) (ticketStart, int, error) {
	sid := textx.NewUUID()
	l, err := newTicketLaunch(tm.S.Cfg, in, sid)
	switch {
	case errors.Is(err, errTicketPrompt):
		return ticketStart{}, http.StatusInternalServerError, err
	case err != nil:
		return ticketStart{}, http.StatusBadRequest, err
	}
	cwd := tm.S.Cfg.EffectiveTicketCwd()
	if fi, err := os.Stat(cwd); err != nil || !fi.IsDir() {
		return ticketStart{}, http.StatusInternalServerError, fmt.Errorf("ticket_cwd %s is not a directory", cwd)
	}
	st := ticketStart{l: l, sid: sid, cwd: cwd, workspace: filepath.Join(tm.S.Cfg.EffectiveSpacesDir(), l.key)}
	// Until the session has its name, the longest it can get stands in for it: a launch that fits
	// with it fits whatever the session is called, in a new session or in its pane.
	longest := numberedName(NameStem(l.key), maxNameNumber)
	if err := tm.ticketSession(l, longest, st.sid, cwd, st.workspace, cols, rows).fits(); errors.Is(err, errCommandTooLong) {
		return ticketStart{}, http.StatusBadRequest, fmt.Errorf("the ticket prompt and the extra instructions are too long: %w", err)
	}
	return st, http.StatusOK, nil
}

// CheckTicket is what StartTicket would refuse a launch for, found without starting anything: its
// HTTP status and error, a *ticketExists while the ticket has its own session that replace would not
// restart; nil when it would start. A route that must do something first checks with it.
func (tm *Terminals) CheckTicket(in TicketInput, replace bool, cols, rows int) (int, error) {
	st, code, err := tm.newTicketStart(in, cols, rows)
	if err != nil {
		return code, err
	}
	list, err := tm.Sessions()
	if err != nil {
		return http.StatusInternalServerError, err
	}
	if own := ticketSessionOf(list, st.l.key); own != nil && (!own.Dead || !replace) {
		return http.StatusConflict, &ticketExists{name: own.Name, dead: own.Dead}
	}
	return http.StatusOK, nil
}

// StartTicket is the launcher of every ticket session, a Jira ticket's or a no-ticket item's: claude
// on the ticket's first prompt (plus the extra instructions) in a new session, the ticket's next
// Claude session name (<KEY>-<n>), from ticket_cwd, tagged with the key, the ticket role and its
// workspace, <spaces_dir>/<KEY>. A ticket that has its own session already (ticketSessionOf) is a
// *ticketExists; with replace, one whose claude exited takes the launch in its pane and keeps its
// name. code is the HTTP status of a failure.
func (tm *Terminals) StartTicket(in TicketInput, replace bool, cols, rows int) (TicketStarted, int, error) {
	st, code, err := tm.newTicketStart(in, cols, rows)
	if err != nil {
		return TicketStarted{}, code, err
	}
	l, sid, cwd, workspace := st.l, st.sid, st.cwd, st.workspace
	tm.Mu.Lock()
	defer tm.Mu.Unlock()
	list, err := tm.Sessions()
	if err != nil {
		return TicketStarted{}, http.StatusInternalServerError, err
	}
	if own := ticketSessionOf(list, l.key); own != nil {
		if !own.Dead || !replace {
			return TicketStarted{}, http.StatusConflict, &ticketExists{name: own.Name, dead: own.Dead}
		}
		tm.keepStartPick(sid, l.pick)
		return tm.relaunchTicket(own.Name, l, sid, cwd, workspace)
	}
	name, err := tm.ClaudeName(l.key, sessionNamesIn(list))
	if err != nil {
		return TicketStarted{}, http.StatusInternalServerError, err
	}
	tm.keepStartPick(sid, l.pick)
	switch err := tm.Tmux.NewSession(tm.ticketSession(l, name, sid, cwd, workspace, cols, rows)); {
	case errors.Is(err, errSessionExists):
		return TicketStarted{}, http.StatusConflict, &ticketExists{name: name}
	case err != nil:
		return TicketStarted{}, http.StatusInternalServerError, err
	}
	return TicketStarted{Name: name, Key: l.key, SessionID: sid, Workspace: workspace}, http.StatusOK, nil
}

// relaunchTicket starts a ticket launch in the dead pane of the ticket's own session, which keeps its
// name; the session's tag then names the new conversation. The caller holds tm.mu.
func (tm *Terminals) relaunchTicket(name string, l ticketLaunch, sid, cwd, workspace string) (TicketStarted, int, error) {
	argv, standIn := l.argv(sid, name, tm.S.Cfg.TicketCommand, tm.Claude)
	launch := ""
	if standIn {
		launch = LaunchJSON(argv)
	}
	switch _, err := tm.Tmux.Run(RespawnCommands(name, cwd, argv, sid, launch)...); {
	case errors.Is(err, errCommandTooLong):
		return TicketStarted{}, http.StatusBadRequest, fmt.Errorf("the ticket prompt and the extra instructions are too long: %w", err)
	case errors.Is(err, errPaneActive): // its claude came back meanwhile
		return TicketStarted{}, http.StatusConflict, &ticketExists{name: name}
	case err != nil:
		return TicketStarted{}, http.StatusInternalServerError, err
	}
	return TicketStarted{Name: name, Key: l.key, SessionID: sid, Workspace: workspace}, http.StatusOK, nil
}

// WriteStartError answers a ticket session that did not start with code, or with 409 {name, error,
// dead} when the session exists.
func WriteStartError(w http.ResponseWriter, code int, err error) {
	var exists *ticketExists
	if errors.As(err, &exists) {
		ticketConflict(w, exists.name, exists.dead)
		return
	}
	httpx.HTTPErr(w, code, err)
}

// ticketSession is the session of a ticket launch, named name. Only a stand-in's launch is kept, for
// a resume to rerun; claude resumes with --resume, and leaving its launch out, which holds the
// prompt, keeps the prompt to one copy in the tmux call.
func (tm *Terminals) ticketSession(l ticketLaunch, name, sid, cwd, workspace string, cols, rows int) NewSessionCmd {
	argv, standIn := l.argv(sid, name, tm.S.Cfg.TicketCommand, tm.Claude)
	var launch []string
	if standIn {
		launch = argv
	}
	return NewSessionCmd{Name: name, Dir: cwd, Cols: cols, Rows: rows, Env: AgentEnv, Argv: argv,
		Tags: SessionTags(workspace, l.key, keys.SessionClaude, TicketRole, sid, launch), KeepDead: true}
}

// ticketConflict is the 409 of a ticket session that exists; dead tells whether its claude exited,
// so that starting it again with replace would restart it.
func ticketConflict(w http.ResponseWriter, name string, dead bool) {
	msg := (&ticketExists{name: name, dead: dead}).Error()
	writeJSONStatus(w, http.StatusConflict, map[string]any{"name": name, "error": msg, "dead": dead})
}

// handleKill is DELETE /api/sessions?name=: KillSession, which forgets the conversation's pick too.
func (tm *Terminals) handleKill(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	name := v.Get("name")
	if !SessionNameRe.MatchString(name) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	switch err := tm.KillSession(name); {
	case errors.Is(err, ErrNoSession):
		httpx.HTTPErr(w, http.StatusNotFound, err)
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
	default:
		httpx.WriteJSON(w, map[string]bool{"ok": true})
	}
}

// handleClear is POST /api/sessions/clear?name=: forget the pane's scrollback.
func (tm *Terminals) handleClear(w http.ResponseWriter, r *http.Request) {
	tm.sessionCommand(w, r, func(name string) []string { return []string{"clear-history", "-t", TargetPane(name)} })
}

// sessionCommand runs the tmux command cmd builds for the session named by ?name=.
func (tm *Terminals) sessionCommand(w http.ResponseWriter, r *http.Request, cmd func(name string) []string) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	name := v.Get("name")
	if !SessionNameRe.MatchString(name) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	switch _, err := tm.Tmux.Run(cmd(name)); {
	case errors.Is(err, ErrNoSession):
		httpx.HTTPErr(w, http.StatusNotFound, err)
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
	default:
		httpx.WriteJSON(w, map[string]bool{"ok": true})
	}
}

// handleResume is POST /api/sessions/resume?name=: restart claude in a claude session whose pane
// is dead, on the same conversation, from the directory the conversation lives in. It answers 409
// {error:"no-conversation"} when claude never wrote that conversation (it quit before the first
// prompt), which claude --resume would refuse, and 409 {error:"no-directory", dir} when the
// conversation's directory is gone.
func (tm *Terminals) handleResume(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	name := v.Get("name")
	if !SessionNameRe.MatchString(name) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	// One resume at a time: two at once would both see the pane dead and both respawn it.
	tm.Mu.Lock()
	defer tm.Mu.Unlock()
	if code, err := tm.ResumePane(name); err != nil {
		writeResumeError(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]string{"name": name})
}

// ResumePane restarts claude in the dead pane of session name on its conversation, from the
// directory the conversation lives in, keeping the session's name and tags; a ticket session started
// from a ticket_command reruns its launch instead. code is the HTTP status of a failure, 409 for a
// *ResumeRefusal. The caller holds tm.mu.
func (tm *Terminals) ResumePane(name string) (int, error) {
	s, err := tm.Session(name)
	switch {
	case errors.Is(err, ErrNoSession):
		return http.StatusNotFound, err
	case err != nil:
		return http.StatusInternalServerError, err
	case s.Kind != keys.SessionClaude:
		return http.StatusBadRequest, fmt.Errorf("%s is not a claude session", name)
	case !s.Dead:
		return http.StatusConflict, fmt.Errorf("claude is still running in %s", name)
	}
	rerun := rerunsLaunch(s, len(tm.S.Cfg.TicketCommand) > 0)
	argv, err := resumeArgv(s, rerun, tm.SessionMode(s.ClaudeSession), tm.Claude)
	if err != nil {
		return http.StatusConflict, err
	}
	dir := ""
	if !rerun {
		if dir, err = tm.conversationDirOf(s.ClaudeSession); err != nil {
			return http.StatusConflict, err
		}
	}
	switch _, err := tm.Tmux.Run(RespawnCommands(name, dir, argv, s.ClaudeSession, "")...); {
	case errors.Is(err, errPaneActive):
		return http.StatusConflict, fmt.Errorf("claude is still running in %s", name)
	case errors.Is(err, ErrNoSession):
		return http.StatusNotFound, err
	case err != nil:
		return http.StatusInternalServerError, err
	}
	return http.StatusOK, nil
}

// RespawnCommands start argv in the dead pane of session name, in the agents' environment and from
// dir unless that is "" (tmux takes a '#' in it for a format), then tag the session with
// conversation id and, for a stand-in, its launch. Without -k tmux refuses a pane whose program runs
// again after all (errPaneActive) instead of killing it.
func RespawnCommands(name, dir string, argv []string, id, launch string) [][]string {
	respawn := []string{"respawn-pane", "-t", TargetPane(name)}
	for _, e := range AgentEnv {
		respawn = append(respawn, "-e", e)
	}
	if dir != "" {
		respawn = append(respawn, "-c", strings.ReplaceAll(dir, "#", "##"))
	}
	cmds := [][]string{append(append(respawn, "--"), argv...), {"set-option", "-t", TargetPane(name), "@cb_claude_session", id}}
	if launch != "" {
		cmds = append(cmds, []string{"set-option", "-t", TargetPane(name), "@cb_launch", launch})
	}
	return cmds
}

// rerunsLaunch reports whether resuming s reruns its launch instead of claude --resume: a ticket
// session started from a ticket_command, so that testing with a stand-in never starts claude.
func rerunsLaunch(s termSession, ticketCommand bool) bool {
	return ticketCommand && s.Role == TicketRole
}

// resumeArgv restarts claude, run by claudeCmd, on the session's conversation under the session's
// name in permission mode mode, or reruns the session's launch.
func resumeArgv(s termSession, rerun bool, mode string, claudeCmd []string) ([]string, error) {
	if rerun {
		var argv []string
		if err := json.Unmarshal([]byte(s.launch), &argv); err != nil || len(argv) < 2 {
			return nil, fmt.Errorf("%s has no command to rerun", s.Name)
		}
		return argv, nil
	}
	if !UUIDRe.MatchString(s.ClaudeSession) {
		return nil, fmt.Errorf("%s has no claude session to resume", s.Name)
	}
	return WithArgs(claudeCmd, slices.Concat([]string{"--resume", s.ClaudeSession, "-n", s.Name}, ModeArgs(mode), []string{"--settings", InProcessTeammates})...), nil
}

// ResumeRefusal is why claude --resume cannot continue a conversation: claude never wrote it
// (NoConversation), or the directory it lives in, dir, is gone (NoDirectory).
type ResumeRefusal struct {
	Reason, Dir string `json:"-"`
}

func (e *ResumeRefusal) Error() string {
	if e.Reason == NoDirectory {
		return "the conversation's directory, " + e.Dir + ", is gone, and claude --resume only continues it from there"
	}
	return "claude never wrote that conversation: it exited before the first prompt"
}

// writeResumeError answers a resume that did not happen with code, or with 409 {error, detail,
// dir?} for a conversation that cannot be resumed.
func writeResumeError(w http.ResponseWriter, code int, err error) {
	var refusal *ResumeRefusal
	if errors.As(err, &refusal) {
		body := map[string]string{"error": refusal.Reason, "detail": refusal.Error()}
		if refusal.Dir != "" {
			body["dir"] = refusal.Dir
		}
		writeJSONStatus(w, http.StatusConflict, body)
		return
	}
	httpx.HTTPErr(w, code, err)
}

// TranscriptOf finds conversation id's transcript, which claude writes from the first prompt on to
// <claude_projects_dir>/<its directory as a slug>/<id>.jsonl: its path, "" when claude never wrote
// it. known is false when the projects dir cannot be read, which tells nothing.
func (tm *Terminals) TranscriptOf(id string) (path string, known bool) {
	dir := tm.S.Cfg.EffectiveClaudeProjectsDir()
	ents, err := os.ReadDir(dir)
	if err != nil {
		return "", false
	}
	for _, e := range ents {
		p := filepath.Join(dir, e.Name(), id+".jsonl")
		if fi, err := os.Stat(p); err == nil && fi.Mode().IsRegular() {
			return p, true
		}
	}
	return "", true
}

// conversationDirOf is the directory conversation id lives in, where claude --resume continues it
// (ConversationDir), "" when nothing tells: a projects dir that cannot be read, or a transcript that
// names none, gives claude its try. A conversation claude never wrote, or whose directory is gone,
// is a *ResumeRefusal.
func (tm *Terminals) conversationDirOf(id string) (string, error) {
	path, known := tm.TranscriptOf(id)
	switch {
	case !known:
		return "", nil
	case path == "":
		return "", &ResumeRefusal{Reason: NoConversation}
	}
	dir := ConversationDir(path)
	if dir != "" && !fsx.IsDir(dir) {
		return "", &ResumeRefusal{Reason: NoDirectory, Dir: dir}
	}
	return dir, nil
}

// handleResumeClaude is POST /api/sessions/resume-claude {id, cwd?, ticket?, cols, rows}: a new
// claude session continuing conversation id, one whose claude ended outside Workbench's tmux (after
// a reboot, say). It runs in the directory the conversation lives in, as claude --resume refuses
// another, the one its transcript is filed under, else cwd; that must be inside a root resumeDir
// takes. The session is tagged with the ticket and shows in its workspace (resumeWorkspace), and is
// named <base>-<n>: base the ticket, else the workspace's stem. It answers {name, workspace}; 409
// {name, error} when a live session is on that conversation already, 409 {error:"no-conversation"}
// when claude never wrote it and 409 {error:"no-directory", dir} when its directory is gone. With a
// ticket_command, that stand-in runs instead of claude, with an empty {prompt}. Started, or found
// running already, it settles the restart's row of the conversation (how "route").
func (tm *Terminals) handleResumeClaude(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	ticket := ""
	if t := v.Get("ticket"); t != "" {
		key, ok := ParseTicketKey(t)
		if !ok {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("not a ticket key or Jira link: %q", t))
			return
		}
		ticket = key
	}
	cols, rows := TermSize(v.Get("cols"), v.Get("rows"))
	id := v.Get("id")
	tm.Mu.Lock()
	defer tm.Mu.Unlock()
	res, code, err := tm.ResumeConversation(Resume{ID: id, Cwd: v.Get("cwd"), Ticket: ticket}, cols, rows)
	var on *OnConversation
	switch {
	case errors.As(err, &on):
		tm.restartResumed(id, on.Name)
		writeJSONStatus(w, http.StatusConflict, map[string]string{"name": on.Name, "error": on.Error()})
	case err != nil:
		writeResumeError(w, code, err)
	default:
		tm.restartResumed(id, res.Name)
		httpx.WriteJSON(w, res)
	}
}

// restartResumed settles the restart's row of conversation id, running in session name now, as the
// route resumed it (or found it running).
func (tm *Terminals) restartResumed(id, name string) {
	if r := RestartOf(tm.S); r != nil {
		r.Resumed(id, name, "route")
	}
}

// resumed is a conversation resumed in a new session, as POST /api/sessions/resume-claude answers it.
type resumed struct {
	Name      string `json:"name"`
	Workspace string `json:"workspace"` // the workspace it is tagged with, which shows it
}

// OnConversation is a live session on the conversation a resume asked for.
type OnConversation struct {
	Name string `json:"-"`
}

func (e *OnConversation) Error() string {
	return "session " + e.Name + " is on that conversation already"
}

// CarryOnPrompt is what a session the restart cut off in the middle of a turn is told as it resumes,
// when the user asks it to carry on.
const CarryOnPrompt = "This Mac restarted and ended your session in the middle of a turn. Carry on from where you stopped. The tool call that was running may not have finished: check what it left behind before you run it again."

// Resume is a conversation to resume in a new session: its id, the directory it ran in (the one its
// transcript is filed under wins), its ticket, the session's role ("" is TicketRole with a ticket,
// else AdhocRole), its workspace (used when it is an existing directory, else the one resumeWorkspace
// finds) and a prompt to start on ("" sends none).
type Resume struct {
	ID        string
	Cwd       string
	Ticket    string
	Role      string
	Workspace string
	Prompt    string
}

// resumeLocks hold one resume at a time on a server, from its look at the sessions to its new one:
// the server's two *Terminals each have their own Mu, so two of them could both find no session on a
// conversation and both start one.
var resumeLocks serverpkg.PerServer // *server -> *sync.Mutex

func resumeLock(s *serverpkg.Server) *sync.Mutex {
	l, _ := resumeLocks.LoadOrStore(s, &sync.Mutex{})
	return l.(*sync.Mutex)
}

// resumeListed is called once a resume has looked at the sessions; tests use it to start a second
// one there.
var resumeListed func()

// ResumeConversation starts claude --resume c.ID in a new session, as POST /api/sessions/resume-claude
// describes it, on c.Prompt when there is one. code is the HTTP status of a failure: an
// *OnConversation or a *ResumeRefusal is a 409. The caller holds tm.mu.
func (tm *Terminals) ResumeConversation(c Resume, cols, rows int) (resumed, int, error) {
	id, cwd, ticket := c.ID, c.Cwd, c.Ticket
	if !UUIDRe.MatchString(id) {
		return resumed{}, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id)
	}
	path, known := tm.TranscriptOf(id)
	if known && path == "" {
		return resumed{}, http.StatusConflict, &ResumeRefusal{Reason: NoConversation}
	}
	if path != "" {
		if d := ConversationDir(path); d != "" {
			if !fsx.IsDir(d) {
				return resumed{}, http.StatusConflict, &ResumeRefusal{Reason: NoDirectory, Dir: d}
			}
			cwd = d
		}
	}
	cwd, dir, err := tm.resumeDir(cwd)
	if err != nil {
		return resumed{}, http.StatusBadRequest, err
	}
	lock := resumeLock(tm.S)
	lock.Lock()
	defer lock.Unlock()
	list, err := tm.Sessions()
	if err != nil {
		return resumed{}, http.StatusInternalServerError, err
	}
	if resumeListed != nil {
		resumeListed()
	}
	for _, s := range list {
		if s.ClaudeSession == id && !s.Dead {
			return resumed{}, http.StatusConflict, &OnConversation{Name: s.Name}
		}
	}
	workspace := c.Workspace
	if workspace == "" || !fsx.IsDir(workspace) {
		workspace = tm.resumeWorkspace(cwd, ticket)
	}
	base, role, display := ticket, TicketRole, ticket
	if ticket == "" {
		base, _ = tm.SessionBase(workspace)
		role, display = AdhocRole, id[:8]
	}
	role = cmp.Or(c.Role, role)
	name, err := tm.ClaudeName(base, sessionNamesIn(list))
	if err != nil {
		return resumed{}, http.StatusInternalServerError, err
	}
	args := slices.Concat([]string{"--resume", id, "-n", name}, ModeArgs(tm.SessionMode(id)), []string{"--settings", InProcessTeammates})
	if c.Prompt != "" {
		args = append(args, PromptArgs(c.Prompt)...)
	}
	argv := WithArgs(tm.Claude, args...)
	if len(tm.S.Cfg.TicketCommand) > 0 {
		argv = FillTicketCommand(tm.S.Cfg.TicketCommand, display, id, c.Prompt)
	}
	err = tm.Tmux.NewSession(NewSessionCmd{Name: name, Dir: dir, Cols: cols, Rows: rows, Env: AgentEnv, Argv: argv,
		Tags: SessionTags(workspace, ticket, keys.SessionClaude, role, id, argv), KeepDead: true})
	if err != nil {
		return resumed{}, http.StatusInternalServerError, err
	}
	return resumed{Name: name, Workspace: workspace}, http.StatusOK, nil
}

// resumeDir checks the directory a resumed conversation runs in: an existing directory inside the
// main clones or spaces_dir once symlinks are resolved, or, without clones_dir, inside spaces_dir or
// a project. It returns it as given and resolved.
func (tm *Terminals) resumeDir(cwd string) (string, string, error) {
	if !filepath.IsAbs(cwd) || textx.HasControlChar(cwd) {
		return "", "", errors.New("cwd must be an absolute path")
	}
	cwd = filepath.Clean(cwd)
	real, err := existingDir(cwd)
	if err != nil {
		return "", "", err
	}
	roots := tm.resumeRoots()
	for _, root := range roots {
		if !filepath.IsAbs(root) {
			continue
		}
		if r, err := filepath.EvalSymlinks(root); err == nil && Within(r, real) {
			return cwd, real, nil
		}
	}
	return "", "", fmt.Errorf("%s is outside %s", cwd, textx.AndList(roots))
}

// resumeRoots are the folders a resumed conversation may run in: the main clones and spaces_dir;
// without clones_dir, spaces_dir and the folders of the projects outside it.
func (tm *Terminals) resumeRoots() []string {
	spaces := tm.S.Cfg.EffectiveSpacesDir()
	if tm.SrcDir != "" {
		return []string{tm.SrcDir, spaces}
	}
	var projects []string
	tm.S.Mu.Lock()
	for _, p := range tm.S.Projects {
		if path := filepath.Clean(p.Cfg.Path); filepath.IsAbs(path) && !Within(spaces, path) {
			projects = append(projects, path)
		}
	}
	tm.S.Mu.Unlock()
	slices.Sort(projects)
	return append([]string{spaces}, slices.Compact(projects)...)
}

// resumeWorkspace is the workspace a conversation resumed from directory cwd shows in: its ticket's
// space while that exists, else the project holding cwd, else cwd.
func (tm *Terminals) resumeWorkspace(cwd, ticket string) string {
	if ws := filepath.Join(tm.S.Cfg.EffectiveSpacesDir(), ticket); ticket != "" && fsx.IsDir(ws) {
		return ws
	}
	best := ""
	tm.S.Mu.Lock()
	for _, p := range tm.S.Projects {
		if path := p.Cfg.Path; filepath.IsAbs(path) && Within(path, cwd) && len(path) > len(best) {
			best = path
		}
	}
	tm.S.Mu.Unlock()
	return cmp.Or(best, cwd)
}

// keepStartPick records conversation id's explicit permission mode (keepPick), logging a failure: the
// session starts anyway, on its mode, and a later resume would then take Settings'.
func (tm *Terminals) keepStartPick(id, pick string) {
	if err := tm.keepPick(id, pick); err != nil {
		slog.Warn("cannot keep the session's permission mode", "conversation", id, "mode", pick, "error", err)
	}
}

// setClaudeSession points a Workbench claude session's @cb_claude_session at conversation id, so
// that resuming the session continues the conversation claude is on: /clear and /resume inside
// claude move it to another. The dashboard calls it with the id Claude's session registry shows.
// Sessions of other kinds are left alone; a missing one is ErrNoSession.
func (tm *Terminals) setClaudeSession(name, id string) error {
	if !SessionNameRe.MatchString(name) || !UUIDRe.MatchString(id) {
		return fmt.Errorf("bad session name %q or claude session id %q", name, id)
	}
	before := ""
	if s, err := tm.Session(name); err == nil && s.Kind == keys.SessionClaude {
		before = s.ClaudeSession
	}
	_, err := tm.Tmux.Run([]string{"has-session", "-t", TargetSession(name)},
		[]string{"if-shell", "-F", "-t", TargetPane(name), "#{==:#{@cb_kind}," + keys.SessionClaude + "}",
			"set-option -t " + TargetPane(name) + " @cb_claude_session " + id})
	// the session's explicit permission mode lasts for its life, whichever conversation it is on
	if pick := tm.pickOf(before); err == nil && pick != "" && before != id {
		tm.keepStartPick(id, pick)
	}
	return err
}

// writeJSONStatus is WriteJSON with a status other than 200.
func writeJSONStatus(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// maxPaste bounds the text POST /api/sessions/paste types into a session.
const maxPaste = 512 << 10

// handlePaste is POST /api/sessions/paste {name, text}, Send to Claude Code: the text goes into the
// session's pane as one bracketed paste, so the program (claude) takes it into its input as one
// piece, and nothing presses Enter. tmux brackets a paste only while the program asks for
// bracketed paste, and else each newline would act as Enter, so the check and the paste run in one
// tmux call (pasteCommands) and a pane that does not take pastes gets nothing: 409 {error, reason},
// reason "nobracket" (claude still starting, a shell running a command), "mode" (a tmux mode tmux
// could not leave) or "dead" (the program exited). The text is cleaned first (SanitizePaste). A
// paste is input to the session, as keys typed into its terminal are (InputLog).
func (tm *Terminals) handlePaste(w http.ResponseWriter, r *http.Request) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("send {name, text} as JSON"))
		return
	}
	var in struct {
		Name string `json:"name"`
		Text string `json:"text"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 8*maxPaste)).Decode(&in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	text := SanitizePaste(in.Text)
	switch {
	case !SessionNameRe.MatchString(in.Name):
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	case text == "":
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("nothing to paste"))
		return
	case len(text) > maxPaste:
		httpx.HTTPErr(w, http.StatusRequestEntityTooLarge, fmt.Errorf("the text is larger than %d bytes", maxPaste))
		return
	}
	switch s, err := tm.Session(in.Name); {
	case errors.Is(err, ErrNoSession):
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	case s.Dead:
		writeJSONStatus(w, http.StatusConflict, map[string]string{"error": "the program in " + in.Name + " has exited", "reason": "dead"})
		return
	}
	buf := "cbpaste-" + textx.RandomHex(8)
	ctx, cancel := context.WithTimeout(r.Context(), tmuxTimeout)
	defer cancel()
	load := tm.Tmux.Command(ctx, "load-buffer", "-b", buf, "-")
	load.Stdin = strings.NewReader(text)
	if out, err := load.CombinedOutput(); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, tmuxError("load-buffer", strings.TrimSpace(string(out)), err))
		return
	}
	out, err := tm.Tmux.Run(pasteCommands(in.Name, buf, tm.PasteRaw())...)
	if err != nil {
		_, _ = tm.Tmux.Run([]string{"delete-buffer", "-b", buf})
		code := http.StatusInternalServerError
		if errors.Is(err, ErrNoSession) {
			code = http.StatusNotFound
		}
		httpx.HTTPErr(w, code, err)
		return
	}
	if mode, refused := strings.CutPrefix(strings.TrimSpace(out), "cb-nopaste "); refused {
		reason, msg := "nobracket", "the program in "+in.Name+" does not take pastes right now (no bracketed paste)"
		if mode == "1" {
			reason, msg = "mode", in.Name+" is in a tmux mode that would take the paste"
		}
		writeJSONStatus(w, http.StatusConflict, map[string]string{"error": msg, "reason": reason})
		return
	}
	InputLogOf(tm.S).Note(in.Name, time.Now())
	httpx.WriteJSON(w, map[string]bool{"ok": true})
}

// pasteCommands paste tmux buffer buf into session name's pane, in one tmux call. First the pane
// leaves copy mode, which a wheel scroll in the browser enters: tmux then reads copy mode's screen
// for the program's bracketed-paste flag, and would paste without brackets. Then the buffer is
// pasted, bracketed (-p), only while the program asks for bracketed paste and the pane is in no
// mode; else the buffer is dropped and "cb-nopaste <pane_in_mode>" printed. -r keeps line feeds,
// which the default would turn into CRs, and with raw -S keeps tabs, which tmux 3.7 and later would
// turn into "\t" (the text holds no other control characters).
func pasteCommands(name, buf string, raw bool) [][]string {
	t := TargetPane(name)
	flags := "-p -r"
	if raw {
		flags += " -S"
	}
	return [][]string{
		{"if-shell", "-F", "-t", t, "#{pane_in_mode}", "send-keys -t " + t + " -X cancel"},
		{"if-shell", "-F", "-t", t, "#{&&:#{bracket_paste_flag},#{!:#{pane_in_mode}}}",
			"paste-buffer " + flags + " -d -b " + buf + " -t " + t,
			"delete-buffer -b " + buf + " ; display-message -p -t " + t + " 'cb-nopaste #{pane_in_mode}'"},
	}
}

// tmuxPasteRaw caches PasteRaw's answer per tmux binary.
var tmuxPasteRaw sync.Map

// PasteRaw reports whether paste-buffer needs -S to paste a tab as it is: tmux 3.7 and later pass
// a paste through vis(3) unless given -S, which older versions do not know. tmux -V tells, once.
func (tm *Terminals) PasteRaw() bool {
	if raw, ok := tmuxPasteRaw.Load(tm.Tmux.Bin); ok {
		return raw.(bool)
	}
	ctx, cancel := context.WithTimeout(context.Background(), tmuxTimeout)
	defer cancel()
	out, err := tm.Tmux.Command(ctx, "-V").Output()
	if err != nil {
		return true
	}
	raw := tmuxVersionAtLeast(string(out), 3, 7)
	tmuxPasteRaw.Store(tm.Tmux.Bin, raw)
	return raw
}

var tmuxVersionRe = regexp.MustCompile(`^(\d+)\.(\d+)`)

// tmuxVersionAtLeast reports whether tmux -V's output names version major.minor or later. A build
// without a release number (next-3.8, master, openbsd-7.6) counts as the latest.
func tmuxVersionAtLeast(v string, major, minor int) bool {
	v = strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(v), "tmux "), "next-")
	m := tmuxVersionRe.FindStringSubmatch(v)
	if m == nil {
		return true
	}
	a, _ := strconv.Atoi(m[1])
	b, _ := strconv.Atoi(m[2])
	return a > major || a == major && b >= minor
}

// SanitizePaste keeps what a program can take as pasted text: valid UTF-8, LF line ends (CRLF and
// lone CRs become LFs), tabs and printable characters. Escape and the other control characters go,
// so the text can neither end the bracketed paste early nor drive the terminal.
func SanitizePaste(s string) string {
	s = strings.ToValidUTF8(s, "�")
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' || r >= 0x20 && r != 0x7f && (r < 0x80 || r >= 0xa0) {
			return r
		}
		return -1
	}, s)
}

// ConversationDir is the directory claude --resume continues a conversation from, the one its
// transcript is filed under: <claude_projects_dir>/<the directory, every character but a letter or
// digit made '-'>/. Of the directories the transcript names, its newest line's comes first (a /cd
// moves a conversation), then its first line's, which is the answer too when neither is the
// folder's.
func ConversationDir(path string) string {
	first, folder := transcriptCwd(path), filepath.Base(filepath.Dir(path))
	for _, dir := range []string{newestCwd(path), first} {
		if dir != "" && NonSlugChar.ReplaceAllString(dir, "-") == folder {
			return dir
		}
	}
	return first
}
