//go:build darwin || linux

package main

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
)

// Session kinds (@cb_kind) and roles (@cb_role).
const (
	sessionShell  = "shell"
	sessionClaude = "claude"
	sessionCodex  = "codex"
	ticketRole    = "ticket"
	adhocRole     = "adhoc"
)

const (
	// claudeScript runs claude from an interactive login shell, which gives it the user's PATH and
	// what the shell's files export, CLAUDE_CONFIG_DIR among them, but not what a parent Claude Code
	// leaked. Its arguments arrive as "$@", never through the shell's parser.
	claudeScript = `unset CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_MESSAGING_SOCKET ` +
		`CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_SSE_PORT CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_EXECPATH ` +
		`CLAUDE_CODE_SESSION_ATTENDED CLAUDE_PID CLAUDE_EFFORT GIT_OPTIONAL_LOCKS; exec claude "$@"`
	// inProcessTeammates keeps Claude's agent teams inside claude: under tmux they would split the
	// pane, and a session's pane is a browser terminal.
	inProcessTeammates = `{"teammateMode":"in-process"}`
	// effortEnv is claude's effort as an environment variable. Set by the env of the user's settings,
	// it outranks --effort and claude's own environment; only a launch's --settings outranks it.
	effortEnv = "CLAUDE_CODE_EFFORT_LEVEL"
	// noAutoUpdate keeps oh-my-zsh, where the login shell runs it, from asking to update and so
	// swallowing an agent's start.
	noAutoUpdate = "DISABLE_AUTO_UPDATE=true"
	// maxExtra bounds the extra instructions. The prompt travels once in the tmux call creating a
	// ticket session, which then fits tmux's one-message limit (maxTmuxCommand) with room to
	// spare, the ticket operation's message at its cap too (maxTicketStart);
	// TestTicketLaunchFitsTmux tries the largest launch on tmux.
	maxExtra = 8 << 10
	// noConversation is the error of a resume of a conversation claude never wrote, which claude
	// --resume would refuse with "No conversation found".
	noConversation = "no-conversation"
	// noDirectory is the error of a resume of a conversation whose directory is gone: claude --resume
	// only continues a conversation from the directory it lives in.
	noDirectory = "no-directory"
	// reviewAuto is the review effort the ticket operation picks itself, as none does.
	reviewAuto = "auto"
)

var (
	jiraKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+$`)
	modelRe   = regexp.MustCompile(`^[A-Za-z0-9._\[\]-]{1,64}$`)
	uuidRe    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	// effortLevels are the values claude --help lists for --effort.
	effortLevels = []string{"low", "medium", "high", "xhigh", "max"}
	// reviewEfforts are the review efforts a ticket session starts with: auto, which leaves the review
	// to the ticket operation's own judgment, then the levels, lightest first.
	reviewEfforts = []string{reviewAuto, "light", "medium", "high", "max"}
	// kindSuffix lists the kinds of ad-hoc sessions, and names shells and codex <base>-<suffix>-<n>;
	// claude sessions are <base>-<n> (sessionnames.go).
	kindSuffix = map[string]string{sessionShell: "sh", sessionClaude: "claude", sessionCodex: "codex"}
	// agentEnv is the session environment of claude and codex: no oh-my-zsh update prompt, and
	// truecolor, which claude lowers to 256 colours under tmux unless CLAUDE_CODE_TMUX_TRUECOLOR
	// is set, although this tmux passes RGB on to xterm.js.
	agentEnv = []string{noAutoUpdate, "COLORTERM=truecolor", "CLAUDE_CODE_TMUX_TRUECOLOR=1"}
)

// claudeCommand is the pane command running claude, before claude's arguments: claudeScript in an
// interactive login shell.
func (c *config) claudeCommand() []string {
	return []string{c.loginShell(), "-lic", claudeScript, "claude"}
}

// codexCommand runs codex as claudeCommand runs claude.
func (c *config) codexCommand() []string { return []string{c.loginShell(), "-lic", "exec codex"} }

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

	launch string // @cb_launch, the pane command as a JSON array
}

// termSessionFields are read for every pane with one list-panes call, separated by \x1f: tmux
// strips control characters from titles and prints the separator as is.
var termSessionFields = []string{"session_name", "@cb_kind", "@cb_role", "@cb_ticket", "@cb_workspace",
	"@cb_claude_session", "@cb_launch", "pane_title", "pane_current_command", "pane_current_path", "pane_dead",
	"pane_dead_status", "session_attached", "window_activity", "session_created", "window_active", "pane_active"}

// sessions lists the server's sessions, each with its active pane. No server means no sessions.
func (tm *terminals) sessions() ([]termSession, error) {
	parts := make([]string, len(termSessionFields))
	for i, f := range termSessionFields {
		parts[i] = "#{" + f + "}"
	}
	out, err := tm.tmux.run([]string{"list-panes", "-a", "-F", strings.Join(parts, "\x1f")})
	if errors.Is(err, errNoSession) {
		return []termSession{}, nil
	}
	if err != nil {
		return nil, err
	}
	return parseTermSessions(out, tm.host), nil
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

// session finds one session by name.
func (tm *terminals) session(name string) (termSession, error) {
	list, err := tm.sessions()
	if err != nil {
		return termSession{}, err
	}
	for _, s := range list {
		if s.Name == name {
			return s, nil
		}
	}
	return termSession{}, errNoSession
}

// handleList is GET /api/sessions, optionally only those of ?workspace=<path>.
func (tm *terminals) handleList(w http.ResponseWriter, r *http.Request) {
	list, err := tm.sessions()
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	if ws := r.FormValue("workspace"); ws != "" {
		ws = filepath.Clean(ws)
		list = slices.DeleteFunc(list, func(s termSession) bool { return s.Workspace != ws })
	}
	writeJSON(w, list)
}

// handleCreate is POST /api/sessions {kind, workspace, cwd?, cols, rows}: an ad-hoc shell,
// claude or codex session working in the workspace, named <base>-sh-<n>, <base>-<n> or
// <base>-codex-<n>.
func (tm *terminals) handleCreate(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	kind := v.Get("kind")
	suffix, ok := kindSuffix[kind]
	if !ok {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("unknown session kind %q", kind))
		return
	}
	workspace, cwd, err := sessionDirs(v.Get("workspace"), v.Get("cwd"))
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	cols, rows := termSize(v.Get("cols"), v.Get("rows"))
	tm.mu.Lock()
	defer tm.mu.Unlock()
	base, ticket := tm.sessionBase(workspace)
	name, err := tm.adhocName(kind, base, suffix)
	if err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	claudeSession := ""
	if kind == sessionClaude {
		claudeSession = newUUID()
	}
	argv := adhocArgv(kind, name, claudeSession, tm.shell, tm.claude, tm.codex)
	n := newSessionCmd{name: name, dir: cwd, cols: cols, rows: rows, argv: argv,
		tags: sessionTags(workspace, ticket, kind, adhocRole, claudeSession, argv), keepDead: kind != sessionShell}
	if n.keepDead {
		n.env = agentEnv
	}
	if err := tm.tmux.newSession(n); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]string{"name": name})
}

// sessionDirs checks a session's workspace and working directory: the workspace is an absolute
// path, and the working directory (the workspace by default; relative to it) an existing
// directory inside it, also once symlinks are resolved. It returns the workspace as given, which
// names its project, and the working directory resolved, which is the one checked.
func sessionDirs(workspace, cwd string) (string, string, error) {
	if !filepath.IsAbs(workspace) {
		return "", "", errors.New("workspace must be an absolute path")
	}
	if hasControlChar(workspace + cwd) {
		return "", "", errors.New("control character in a path")
	}
	workspace = filepath.Clean(workspace)
	if cwd == "" {
		cwd = workspace
	} else if !filepath.IsAbs(cwd) {
		cwd = filepath.Join(workspace, cwd)
	}
	cwd = filepath.Clean(cwd)
	if !within(workspace, cwd) {
		return "", "", errors.New("cwd is outside the workspace")
	}
	real, err := existingDir(cwd)
	if err != nil {
		return "", "", err
	}
	if realWS, err := filepath.EvalSymlinks(workspace); err != nil || !within(realWS, real) {
		return "", "", errors.New("cwd is outside the workspace once symlinks are resolved")
	}
	return workspace, real, nil
}

// within reports whether path is dir or inside it; both are clean absolute paths.
func within(dir, path string) bool {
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

func hasControlChar(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return r < 0x20 || r == 0x7f })
}

// sessionBase is the stem of a workspace's session names, with its ticket: the key of a ticket
// space, <spaces_dir>/<KEY>, or of a group of its stack (stackTicketPath), else the workspace's project
// id.
func (tm *terminals) sessionBase(workspace string) (base, ticket string) {
	spaces := tm.s.cfg.spacesDir()
	if space := stackTicketPath(spaces, workspace); filepath.Dir(space) == filepath.Clean(spaces) {
		if key := filepath.Base(space); sessionNameRe.MatchString(key) {
			return key, key
		}
	}
	tm.s.mu.Lock()
	for _, p := range tm.s.projects {
		if p.cfg.Path == workspace {
			base = p.cfg.ID
		}
	}
	tm.s.mu.Unlock()
	return cmp.Or(base, slugify(filepath.Base(workspace))), ""
}

// adhocName names an ad-hoc session of a kind: a claude session the next of base's Claude sessions,
// another kind <base>-<suffix>-<n>. The caller holds tm.mu.
func (tm *terminals) adhocName(kind, base, suffix string) (string, error) {
	if kind != sessionClaude {
		return tm.freeName(base, suffix)
	}
	list, err := tm.sessions()
	if err != nil {
		return "", err
	}
	return tm.claudeName(base, sessionNamesIn(list))
}

// freeName returns <base>-<suffix>-<n> with the smallest n no session has. The caller holds tm.mu.
func (tm *terminals) freeName(base, suffix string) (string, error) {
	out, err := tm.tmux.run([]string{"list-sessions", "-F", "#{session_name}"})
	if err != nil && !errors.Is(err, errNoSession) {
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
// run claude and codex. claude gets a known session id, so the session can be resumed once it exits.
func adhocArgv(kind, name, claudeSession string, shell, claudeCmd, codexCmd []string) []string {
	switch kind {
	case sessionClaude:
		return withArgs(claudeCmd, "--session-id", claudeSession, "-n", name, "--settings", inProcessTeammates)
	case sessionCodex:
		return slices.Clone(codexCmd)
	}
	return slices.Clone(shell)
}

// withArgs is a pane command followed by more arguments.
func withArgs(cmd []string, args ...string) []string {
	return append(slices.Clone(cmd), args...)
}

// sessionTags are the user options that tell the workbench what a session is. launch, the pane
// command a resume may rerun, is kept only when given.
func sessionTags(workspace, ticket, kind, role, claudeSession string, launch []string) [][2]string {
	tags := [][2]string{
		{"@cb_workspace", workspace}, {"@cb_ticket", ticket}, {"@cb_kind", kind}, {"@cb_role", role},
		{"@cb_claude_session", claudeSession}, {"@cb_created", strconv.FormatInt(time.Now().Unix(), 10)},
	}
	if launch != nil {
		tags = append(tags, [2]string{"@cb_launch", launchJSON(launch)})
	}
	return tags
}

// launchJSON encodes a pane command for @cb_launch. It leaves <, > and & as they are, which
// json.Marshal would make six bytes each: the call setting it must fit one tmux message.
func launchJSON(argv []string) string {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(argv)
	return strings.TrimSuffix(b.String(), "\n")
}

// ticketInput is what the New Ticket Session dialog sends.
type ticketInput struct {
	Ticket string // a Jira key or link, or a no-ticket key (nt-<slug>)
	Model  string // optional, claude --model
	Effort string // optional, claude --effort
	Review string // optional, the review effort (reviewEfforts); "" is auto
	Extra  string // optional instructions after the ticket operation's message
}

// ticketLaunch is a checked ticket session: its key, claude's model and effort, and the first prompt.
type ticketLaunch struct {
	key, model, effort, prompt string
}

// errTicketPrompt is a first prompt the ticket operation cannot word, whatever the input: its prompt
// file gone or wrong, or its message over its cap.
var errTicketPrompt = errors.New("the ticket operation cannot word the first prompt")

// newTicketLaunch checks the dialog's input, the key, the model and effort, the review effort and
// the extra instructions, and words the first prompt of the session sessionID: the ticket operation's
// message (ticketMessage), its review effort's line, then the extra instructions. A message the extra
// instructions alone make too long is the input's error; any other the config's, errTicketPrompt.
func newTicketLaunch(cfg *config, in ticketInput, sessionID string) (ticketLaunch, error) {
	key, ok := parseTicketKey(in.Ticket)
	if !ok {
		return ticketLaunch{}, fmt.Errorf("not a ticket key, Jira link or nt- key: %q", in.Ticket)
	}
	model, effort, err := launchOptions(in.Model, in.Effort)
	if err != nil {
		return ticketLaunch{}, err
	}
	review, err := reviewOption(in.Review)
	if err != nil {
		return ticketLaunch{}, err
	}
	extra := strings.TrimSpace(in.Extra)
	if len(extra) > maxExtra || strings.ContainsRune(extra, 0) || !utf8.ValidString(extra) {
		return ticketLaunch{}, fmt.Errorf("extra instructions must be UTF-8 text of at most %d bytes", maxExtra)
	}
	prompt, err := cfg.ticketMessage(key, review, extra, sessionID)
	switch {
	case err == nil:
		return ticketLaunch{key: key, model: model, effort: effort, prompt: prompt}, nil
	case extra != "":
		if _, alone := cfg.ticketMessage(key, review, "", sessionID); alone == nil {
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
		return fillTicketCommand(ticketCommand, l.key, sessionID, l.prompt), true
	}
	args := []string{"--session-id", sessionID, "-n", name, "--settings", sessionSettings(l.effort)}
	if l.model != "" {
		args = append(args, "--model", l.model)
	}
	if l.effort != "" {
		args = append(args, "--effort", l.effort)
	}
	return withArgs(claudeCmd, append(args, promptArgs(l.prompt)...)...), false
}

// promptArgs are claude's arguments of a prompt to start on: the prompt, after "--" when it starts
// with a dash, as a template or a prompt file's text may (front matter, a list), which claude would
// take for an option and exit on. One that does not stays the plain argument it always was.
func promptArgs(prompt string) []string {
	if strings.HasPrefix(prompt, "-") {
		return []string{"--", prompt}
	}
	return []string{prompt}
}

// sessionSettings is a ticket session's --settings: its agent teams in process, and given an effort,
// that effort as effortEnv, so that it wins over one the user's settings give every claude.
func sessionSettings(effort string) string {
	if effort == "" {
		return inProcessTeammates
	}
	b, _ := json.Marshal(map[string]any{"teammateMode": "in-process", "env": map[string]string{effortEnv: effort}})
	return string(b)
}

// effortArgs are the flags of a print-mode claude's effort: --effort, and --settings giving it as
// effortEnv, which a user's settings would otherwise override; none without an effort.
func effortArgs(effort string) []string {
	if effort == "" {
		return nil
	}
	b, _ := json.Marshal(map[string]any{"env": map[string]string{effortEnv: effort}})
	return []string{"--effort", effort, "--settings", string(b)}
}

// launchOptions checks a ticket session's claude --model and --effort, both optional, and returns
// them trimmed, the effort in lower case.
func launchOptions(model, effort string) (string, string, error) {
	model, effort = strings.TrimSpace(model), strings.ToLower(strings.TrimSpace(effort))
	if model != "" && !modelRe.MatchString(model) {
		return "", "", fmt.Errorf("invalid model %q", model)
	}
	if effort != "" && !slices.Contains(effortLevels, effort) {
		return "", "", fmt.Errorf("invalid effort %q, want one of %s", effort, strings.Join(effortLevels, ", "))
	}
	return model, effort, nil
}

// reviewOption checks a ticket session's review effort, optional, and returns it trimmed, in lower
// case: "", auto or a level of reviewEfforts.
func reviewOption(review string) (string, error) {
	review = strings.ToLower(strings.TrimSpace(review))
	if review != "" && !slices.Contains(reviewEfforts, review) {
		return "", fmt.Errorf("invalid review effort %q, want one of %s", review, strings.Join(reviewEfforts, ", "))
	}
	return review, nil
}

// fillTicketCommand is a ticket_command with its placeholders filled in.
func fillTicketCommand(cmd []string, key, sessionID, prompt string) []string {
	fill := strings.NewReplacer("{key}", key, "{session_id}", sessionID, "{prompt}", prompt)
	argv := make([]string, len(cmd))
	for i, a := range cmd {
		argv[i] = fill.Replace(a)
	}
	return argv
}

// parseTicketKey takes a ticket key: a no-ticket key (nt-<slug>) as it is, in lower case only, else
// a Jira key as parseJiraKey reads one.
func parseTicketKey(s string) (string, bool) {
	if key := strings.TrimSpace(s); isNoTicketKey(key) {
		return key, true
	}
	return parseJiraKey(s)
}

// parseJiraKey takes a Jira key from a bare key in any case, a browse link
// (.../browse/PROJ-123) or a board link (...?selectedIssue=PROJ-123).
func parseJiraKey(s string) (string, bool) {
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
	return key, jiraKeyRe.MatchString(key) && len(key) <= maxNoTicketKey
}

// handleTicket is POST /api/sessions/ticket {ticket, cols, rows, model?, effort?, review?, extra?,
// replace?}: Claude Code on the ticket's first prompt in a new session <KEY>-<n>, from ticket_cwd.
// When the ticket has its own session already it answers 409 {name, error, dead} with that session's
// name, dead telling whether its claude exited; with replace, one whose claude exited starts again
// with the new options in its pane, keeping its name.
func (tm *terminals) handleTicket(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	replace, _ := strconv.ParseBool(v.Get("replace"))
	cols, rows := termSize(v.Get("cols"), v.Get("rows"))
	in := ticketInput{Ticket: v.Get("ticket"), Model: v.Get("model"), Effort: v.Get("effort"), Review: v.Get("review"), Extra: v.Get("extra")}
	started, code, err := tm.startTicket(in, replace, cols, rows)
	if err != nil {
		writeStartError(w, code, err)
		return
	}
	writeJSON(w, started)
}

// ticketStarted is a ticket session started, as POST /api/sessions/ticket answers it.
type ticketStarted struct {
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

// ticketStart is a ticket launch that passed the checks startTicket makes before it looks at the
// sessions: the launch, the session id it takes, where it starts and its workspace.
type ticketStart struct {
	l                   ticketLaunch
	sid, cwd, workspace string
}

// newTicketStart checks a launch as startTicket does before it looks at the sessions: the input, the
// first prompt the ticket operation words for the session id it takes, ticket_cwd, and whether the
// launch fits a tmux call. code is the HTTP status of a failure.
func (tm *terminals) newTicketStart(in ticketInput, cols, rows int) (ticketStart, int, error) {
	sid := newUUID()
	l, err := newTicketLaunch(tm.s.cfg, in, sid)
	switch {
	case errors.Is(err, errTicketPrompt):
		return ticketStart{}, http.StatusInternalServerError, err
	case err != nil:
		return ticketStart{}, http.StatusBadRequest, err
	}
	cwd := tm.s.cfg.ticketCwd()
	if fi, err := os.Stat(cwd); err != nil || !fi.IsDir() {
		return ticketStart{}, http.StatusInternalServerError, fmt.Errorf("ticket_cwd %s is not a directory", cwd)
	}
	st := ticketStart{l: l, sid: sid, cwd: cwd, workspace: filepath.Join(tm.s.cfg.spacesDir(), l.key)}
	// Until the session has its name, the longest it can get stands in for it: a launch that fits
	// with it fits whatever the session is called, in a new session or in its pane.
	longest := numberedName(nameStem(l.key), maxNameNumber)
	if err := tm.ticketSession(l, longest, st.sid, cwd, st.workspace, cols, rows).fits(); errors.Is(err, errCommandTooLong) {
		return ticketStart{}, http.StatusBadRequest, fmt.Errorf("the ticket prompt and the extra instructions are too long: %w", err)
	}
	return st, http.StatusOK, nil
}

// checkTicket is what startTicket would refuse a launch for, found without starting anything: its
// HTTP status and error, a *ticketExists while the ticket has its own session that replace would not
// restart; nil when it would start. A route that must do something first checks with it.
func (tm *terminals) checkTicket(in ticketInput, replace bool, cols, rows int) (int, error) {
	st, code, err := tm.newTicketStart(in, cols, rows)
	if err != nil {
		return code, err
	}
	list, err := tm.sessions()
	if err != nil {
		return http.StatusInternalServerError, err
	}
	if own := ticketSessionOf(list, st.l.key); own != nil && (!own.Dead || !replace) {
		return http.StatusConflict, &ticketExists{name: own.Name, dead: own.Dead}
	}
	return http.StatusOK, nil
}

// startTicket is the launcher of every ticket session, a Jira ticket's or a no-ticket item's: claude
// on the ticket's first prompt (plus the extra instructions) in a new session, the ticket's next
// Claude session name (<KEY>-<n>), from ticket_cwd, tagged with the key, the ticket role and its
// workspace, <spaces_dir>/<KEY>. A ticket that has its own session already (ticketSessionOf) is a
// *ticketExists; with replace, one whose claude exited takes the launch in its pane and keeps its
// name. code is the HTTP status of a failure.
func (tm *terminals) startTicket(in ticketInput, replace bool, cols, rows int) (ticketStarted, int, error) {
	st, code, err := tm.newTicketStart(in, cols, rows)
	if err != nil {
		return ticketStarted{}, code, err
	}
	l, sid, cwd, workspace := st.l, st.sid, st.cwd, st.workspace
	tm.mu.Lock()
	defer tm.mu.Unlock()
	list, err := tm.sessions()
	if err != nil {
		return ticketStarted{}, http.StatusInternalServerError, err
	}
	if own := ticketSessionOf(list, l.key); own != nil {
		if !own.Dead || !replace {
			return ticketStarted{}, http.StatusConflict, &ticketExists{name: own.Name, dead: own.Dead}
		}
		return tm.relaunchTicket(own.Name, l, sid, cwd, workspace)
	}
	name, err := tm.claudeName(l.key, sessionNamesIn(list))
	if err != nil {
		return ticketStarted{}, http.StatusInternalServerError, err
	}
	switch err := tm.tmux.newSession(tm.ticketSession(l, name, sid, cwd, workspace, cols, rows)); {
	case errors.Is(err, errSessionExists):
		return ticketStarted{}, http.StatusConflict, &ticketExists{name: name}
	case err != nil:
		return ticketStarted{}, http.StatusInternalServerError, err
	}
	return ticketStarted{Name: name, Key: l.key, SessionID: sid, Workspace: workspace}, http.StatusOK, nil
}

// relaunchTicket starts a ticket launch in the dead pane of the ticket's own session, which keeps its
// name; the session's tag then names the new conversation. The caller holds tm.mu.
func (tm *terminals) relaunchTicket(name string, l ticketLaunch, sid, cwd, workspace string) (ticketStarted, int, error) {
	argv, standIn := l.argv(sid, name, tm.s.cfg.TicketCommand, tm.claude)
	launch := ""
	if standIn {
		launch = launchJSON(argv)
	}
	switch _, err := tm.tmux.run(respawnCommands(name, cwd, argv, sid, launch)...); {
	case errors.Is(err, errCommandTooLong):
		return ticketStarted{}, http.StatusBadRequest, fmt.Errorf("the ticket prompt and the extra instructions are too long: %w", err)
	case errors.Is(err, errPaneActive): // its claude came back meanwhile
		return ticketStarted{}, http.StatusConflict, &ticketExists{name: name}
	case err != nil:
		return ticketStarted{}, http.StatusInternalServerError, err
	}
	return ticketStarted{Name: name, Key: l.key, SessionID: sid, Workspace: workspace}, http.StatusOK, nil
}

// writeStartError answers a ticket session that did not start with code, or with 409 {name, error,
// dead} when the session exists.
func writeStartError(w http.ResponseWriter, code int, err error) {
	var exists *ticketExists
	if errors.As(err, &exists) {
		ticketConflict(w, exists.name, exists.dead)
		return
	}
	httpErr(w, code, err)
}

// ticketSession is the session of a ticket launch, named name. Only a stand-in's launch is kept, for
// a resume to rerun; claude resumes with --resume, and leaving its launch out, which holds the
// prompt, keeps the prompt to one copy in the tmux call.
func (tm *terminals) ticketSession(l ticketLaunch, name, sid, cwd, workspace string, cols, rows int) newSessionCmd {
	argv, standIn := l.argv(sid, name, tm.s.cfg.TicketCommand, tm.claude)
	var launch []string
	if standIn {
		launch = argv
	}
	return newSessionCmd{name: name, dir: cwd, cols: cols, rows: rows, env: agentEnv, argv: argv,
		tags: sessionTags(workspace, l.key, sessionClaude, ticketRole, sid, launch), keepDead: true}
}

// ticketConflict is the 409 of a ticket session that exists; dead tells whether its claude exited,
// so that starting it again with replace would restart it.
func ticketConflict(w http.ResponseWriter, name string, dead bool) {
	msg := (&ticketExists{name: name, dead: dead}).Error()
	writeJSONStatus(w, http.StatusConflict, map[string]any{"name": name, "error": msg, "dead": dead})
}

// handleKill is DELETE /api/sessions?name=.
func (tm *terminals) handleKill(w http.ResponseWriter, r *http.Request) {
	tm.sessionCommand(w, r, func(name string) []string { return []string{"kill-session", "-t", targetSession(name)} })
}

// handleClear is POST /api/sessions/clear?name=: forget the pane's scrollback.
func (tm *terminals) handleClear(w http.ResponseWriter, r *http.Request) {
	tm.sessionCommand(w, r, func(name string) []string { return []string{"clear-history", "-t", targetPane(name)} })
}

// sessionCommand runs the tmux command cmd builds for the session named by ?name=.
func (tm *terminals) sessionCommand(w http.ResponseWriter, r *http.Request, cmd func(name string) []string) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	name := v.Get("name")
	if !sessionNameRe.MatchString(name) {
		httpErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	switch _, err := tm.tmux.run(cmd(name)); {
	case errors.Is(err, errNoSession):
		httpErr(w, http.StatusNotFound, err)
	case err != nil:
		httpErr(w, http.StatusInternalServerError, err)
	default:
		writeJSON(w, map[string]bool{"ok": true})
	}
}

// handleResume is POST /api/sessions/resume?name=: restart claude in a claude session whose pane
// is dead, on the same conversation, from the directory the conversation lives in. It answers 409
// {error:"no-conversation"} when claude never wrote that conversation (it quit before the first
// prompt), which claude --resume would refuse, and 409 {error:"no-directory", dir} when the
// conversation's directory is gone.
func (tm *terminals) handleResume(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	name := v.Get("name")
	if !sessionNameRe.MatchString(name) {
		httpErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	// One resume at a time: two at once would both see the pane dead and both respawn it.
	tm.mu.Lock()
	defer tm.mu.Unlock()
	if code, err := tm.resumePane(name); err != nil {
		writeResumeError(w, code, err)
		return
	}
	writeJSON(w, map[string]string{"name": name})
}

// resumePane restarts claude in the dead pane of session name on its conversation, from the
// directory the conversation lives in, keeping the session's name and tags; a ticket session started
// from a ticket_command reruns its launch instead. code is the HTTP status of a failure, 409 for a
// *resumeRefusal. The caller holds tm.mu.
func (tm *terminals) resumePane(name string) (int, error) {
	s, err := tm.session(name)
	switch {
	case errors.Is(err, errNoSession):
		return http.StatusNotFound, err
	case err != nil:
		return http.StatusInternalServerError, err
	case s.Kind != sessionClaude:
		return http.StatusBadRequest, fmt.Errorf("%s is not a claude session", name)
	case !s.Dead:
		return http.StatusConflict, fmt.Errorf("claude is still running in %s", name)
	}
	rerun := rerunsLaunch(s, len(tm.s.cfg.TicketCommand) > 0)
	argv, err := resumeArgv(s, rerun, tm.claude)
	if err != nil {
		return http.StatusConflict, err
	}
	dir := ""
	if !rerun {
		if dir, err = tm.conversationDirOf(s.ClaudeSession); err != nil {
			return http.StatusConflict, err
		}
	}
	switch _, err := tm.tmux.run(respawnCommands(name, dir, argv, s.ClaudeSession, "")...); {
	case errors.Is(err, errPaneActive):
		return http.StatusConflict, fmt.Errorf("claude is still running in %s", name)
	case errors.Is(err, errNoSession):
		return http.StatusNotFound, err
	case err != nil:
		return http.StatusInternalServerError, err
	}
	return http.StatusOK, nil
}

// respawnCommands start argv in the dead pane of session name, in the agents' environment and from
// dir unless that is "" (tmux takes a '#' in it for a format), then tag the session with
// conversation id and, for a stand-in, its launch. Without -k tmux refuses a pane whose program runs
// again after all (errPaneActive) instead of killing it.
func respawnCommands(name, dir string, argv []string, id, launch string) [][]string {
	respawn := []string{"respawn-pane", "-t", targetPane(name)}
	for _, e := range agentEnv {
		respawn = append(respawn, "-e", e)
	}
	if dir != "" {
		respawn = append(respawn, "-c", strings.ReplaceAll(dir, "#", "##"))
	}
	cmds := [][]string{append(append(respawn, "--"), argv...), {"set-option", "-t", targetPane(name), "@cb_claude_session", id}}
	if launch != "" {
		cmds = append(cmds, []string{"set-option", "-t", targetPane(name), "@cb_launch", launch})
	}
	return cmds
}

// rerunsLaunch reports whether resuming s reruns its launch instead of claude --resume: a ticket
// session started from a ticket_command, so that testing with a stand-in never starts claude.
func rerunsLaunch(s termSession, ticketCommand bool) bool {
	return ticketCommand && s.Role == ticketRole
}

// resumeArgv restarts claude, run by claudeCmd, on the session's conversation under the session's
// name, or reruns the session's launch.
func resumeArgv(s termSession, rerun bool, claudeCmd []string) ([]string, error) {
	if rerun {
		var argv []string
		if err := json.Unmarshal([]byte(s.launch), &argv); err != nil || len(argv) < 2 {
			return nil, fmt.Errorf("%s has no command to rerun", s.Name)
		}
		return argv, nil
	}
	if !uuidRe.MatchString(s.ClaudeSession) {
		return nil, fmt.Errorf("%s has no claude session to resume", s.Name)
	}
	return withArgs(claudeCmd, "--resume", s.ClaudeSession, "-n", s.Name, "--settings", inProcessTeammates), nil
}

// resumeRefusal is why claude --resume cannot continue a conversation: claude never wrote it
// (noConversation), or the directory it lives in, dir, is gone (noDirectory).
type resumeRefusal struct {
	reason, dir string
}

func (e *resumeRefusal) Error() string {
	if e.reason == noDirectory {
		return "the conversation's directory, " + e.dir + ", is gone, and claude --resume only continues it from there"
	}
	return "claude never wrote that conversation: it exited before the first prompt"
}

// writeResumeError answers a resume that did not happen with code, or with 409 {error, detail,
// dir?} for a conversation that cannot be resumed.
func writeResumeError(w http.ResponseWriter, code int, err error) {
	var refusal *resumeRefusal
	if errors.As(err, &refusal) {
		body := map[string]string{"error": refusal.reason, "detail": refusal.Error()}
		if refusal.dir != "" {
			body["dir"] = refusal.dir
		}
		writeJSONStatus(w, http.StatusConflict, body)
		return
	}
	httpErr(w, code, err)
}

// transcriptOf finds conversation id's transcript, which claude writes from the first prompt on to
// <claude_projects_dir>/<its directory as a slug>/<id>.jsonl: its path, "" when claude never wrote
// it. known is false when the projects dir cannot be read, which tells nothing.
func (tm *terminals) transcriptOf(id string) (path string, known bool) {
	dir := tm.s.cfg.claudeProjectsDir()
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
// (conversationDir), "" when nothing tells: a projects dir that cannot be read, or a transcript that
// names none, gives claude its try. A conversation claude never wrote, or whose directory is gone,
// is a *resumeRefusal.
func (tm *terminals) conversationDirOf(id string) (string, error) {
	path, known := tm.transcriptOf(id)
	switch {
	case !known:
		return "", nil
	case path == "":
		return "", &resumeRefusal{reason: noConversation}
	}
	dir := conversationDir(path)
	if dir != "" && !isDir(dir) {
		return "", &resumeRefusal{reason: noDirectory, dir: dir}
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
// ticket_command, that stand-in runs instead of claude, with an empty {prompt}.
func (tm *terminals) handleResumeClaude(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	ticket := ""
	if t := v.Get("ticket"); t != "" {
		key, ok := parseTicketKey(t)
		if !ok {
			httpErr(w, http.StatusBadRequest, fmt.Errorf("not a ticket key or Jira link: %q", t))
			return
		}
		ticket = key
	}
	cols, rows := termSize(v.Get("cols"), v.Get("rows"))
	tm.mu.Lock()
	defer tm.mu.Unlock()
	res, code, err := tm.resumeConversation(v.Get("id"), v.Get("cwd"), ticket, cols, rows)
	var on *onConversation
	switch {
	case errors.As(err, &on):
		writeJSONStatus(w, http.StatusConflict, map[string]string{"name": on.name, "error": on.Error()})
	case err != nil:
		writeResumeError(w, code, err)
	default:
		writeJSON(w, res)
	}
}

// resumed is a conversation resumed in a new session, as POST /api/sessions/resume-claude answers it.
type resumed struct {
	Name      string `json:"name"`
	Workspace string `json:"workspace"` // the workspace it is tagged with, which shows it
}

// onConversation is a live session on the conversation a resume asked for.
type onConversation struct{ name string }

func (e *onConversation) Error() string {
	return "session " + e.name + " is on that conversation already"
}

// resumeConversation starts claude --resume id in a new session, as POST /api/sessions/resume-claude
// describes it. code is the HTTP status of a failure: an *onConversation or a *resumeRefusal is a
// 409. The caller holds tm.mu.
func (tm *terminals) resumeConversation(id, cwd, ticket string, cols, rows int) (resumed, int, error) {
	if !uuidRe.MatchString(id) {
		return resumed{}, http.StatusBadRequest, fmt.Errorf("not a claude session id: %q", id)
	}
	path, known := tm.transcriptOf(id)
	if known && path == "" {
		return resumed{}, http.StatusConflict, &resumeRefusal{reason: noConversation}
	}
	if path != "" {
		if d := conversationDir(path); d != "" {
			if !isDir(d) {
				return resumed{}, http.StatusConflict, &resumeRefusal{reason: noDirectory, dir: d}
			}
			cwd = d
		}
	}
	cwd, dir, err := tm.resumeDir(cwd)
	if err != nil {
		return resumed{}, http.StatusBadRequest, err
	}
	list, err := tm.sessions()
	if err != nil {
		return resumed{}, http.StatusInternalServerError, err
	}
	for _, s := range list {
		if s.ClaudeSession == id && !s.Dead {
			return resumed{}, http.StatusConflict, &onConversation{name: s.Name}
		}
	}
	workspace := tm.resumeWorkspace(cwd, ticket)
	base, role, display := ticket, ticketRole, ticket
	if ticket == "" {
		base, _ = tm.sessionBase(workspace)
		role, display = adhocRole, id[:8]
	}
	name, err := tm.claudeName(base, sessionNamesIn(list))
	if err != nil {
		return resumed{}, http.StatusInternalServerError, err
	}
	argv := withArgs(tm.claude, "--resume", id, "-n", name, "--settings", inProcessTeammates)
	if len(tm.s.cfg.TicketCommand) > 0 {
		argv = fillTicketCommand(tm.s.cfg.TicketCommand, display, id, "")
	}
	err = tm.tmux.newSession(newSessionCmd{name: name, dir: dir, cols: cols, rows: rows, env: agentEnv, argv: argv,
		tags: sessionTags(workspace, ticket, sessionClaude, role, id, argv), keepDead: true})
	if err != nil {
		return resumed{}, http.StatusInternalServerError, err
	}
	return resumed{Name: name, Workspace: workspace}, http.StatusOK, nil
}

// resumeDir checks the directory a resumed conversation runs in: an existing directory inside the
// main clones or spaces_dir once symlinks are resolved, or, without clones_dir, inside spaces_dir or
// a project. It returns it as given and resolved.
func (tm *terminals) resumeDir(cwd string) (string, string, error) {
	if !filepath.IsAbs(cwd) || hasControlChar(cwd) {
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
		if r, err := filepath.EvalSymlinks(root); err == nil && within(r, real) {
			return cwd, real, nil
		}
	}
	return "", "", fmt.Errorf("%s is outside %s", cwd, andList(roots))
}

// resumeRoots are the folders a resumed conversation may run in: the main clones and spaces_dir;
// without clones_dir, spaces_dir and the folders of the projects outside it.
func (tm *terminals) resumeRoots() []string {
	spaces := tm.s.cfg.spacesDir()
	if tm.srcDir != "" {
		return []string{tm.srcDir, spaces}
	}
	var projects []string
	tm.s.mu.Lock()
	for _, p := range tm.s.projects {
		if path := filepath.Clean(p.cfg.Path); filepath.IsAbs(path) && !within(spaces, path) {
			projects = append(projects, path)
		}
	}
	tm.s.mu.Unlock()
	slices.Sort(projects)
	return append([]string{spaces}, slices.Compact(projects)...)
}

// resumeWorkspace is the workspace a conversation resumed from directory cwd shows in: its ticket's
// space while that exists, else the project holding cwd, else cwd.
func (tm *terminals) resumeWorkspace(cwd, ticket string) string {
	if ws := filepath.Join(tm.s.cfg.spacesDir(), ticket); ticket != "" && isDir(ws) {
		return ws
	}
	best := ""
	tm.s.mu.Lock()
	for _, p := range tm.s.projects {
		if path := p.cfg.Path; filepath.IsAbs(path) && within(path, cwd) && len(path) > len(best) {
			best = path
		}
	}
	tm.s.mu.Unlock()
	return cmp.Or(best, cwd)
}

// setClaudeSession points a Workbench claude session's @cb_claude_session at conversation id, so
// that resuming the session continues the conversation claude is on: /clear and /resume inside
// claude move it to another. The dashboard calls it with the id Claude's session registry shows.
// Sessions of other kinds are left alone; a missing one is errNoSession.
func (tm *terminals) setClaudeSession(name, id string) error {
	if !sessionNameRe.MatchString(name) || !uuidRe.MatchString(id) {
		return fmt.Errorf("bad session name %q or claude session id %q", name, id)
	}
	_, err := tm.tmux.run([]string{"has-session", "-t", targetSession(name)},
		[]string{"if-shell", "-F", "-t", targetPane(name), "#{==:#{@cb_kind}," + sessionClaude + "}",
			"set-option -t " + targetPane(name) + " @cb_claude_session " + id})
	return err
}

// writeJSONStatus is writeJSON with a status other than 200.
func writeJSONStatus(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// newUUID returns a random (version 4) UUID.
func newUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// requestValues returns a request's parameters: the string, number and boolean fields of a JSON
// object body over the query string, or else the query string and form fields, as app.js's
// api() sends them.
func requestValues(r *http.Request) (url.Values, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		if err := r.ParseForm(); err != nil {
			return nil, err
		}
		return r.Form, nil
	}
	var body map[string]any
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.UseNumber()
	if err := dec.Decode(&body); err != nil {
		return nil, fmt.Errorf("bad JSON body: %w", err)
	}
	v := r.URL.Query()
	for k, x := range body {
		switch x := x.(type) {
		case string:
			v.Set(k, x)
		case json.Number:
			v.Set(k, x.String())
		case bool:
			v.Set(k, strconv.FormatBool(x))
		}
	}
	return v, nil
}

// maxPaste bounds the text POST /api/sessions/paste types into a session.
const maxPaste = 512 << 10

// handlePaste is POST /api/sessions/paste {name, text}, Send to Claude Code: the text goes into the
// session's pane as one bracketed paste, so the program (claude) takes it into its input as one
// piece, and nothing presses Enter. tmux brackets a paste only while the program asks for
// bracketed paste, and else each newline would act as Enter, so the check and the paste run in one
// tmux call (pasteCommands) and a pane that does not take pastes gets nothing: 409 {error, reason},
// reason "nobracket" (claude still starting, a shell running a command), "mode" (a tmux mode tmux
// could not leave) or "dead" (the program exited). The text is cleaned first (sanitizePaste). A
// paste is input to the session, as keys typed into its terminal are (inputLog).
func (tm *terminals) handlePaste(w http.ResponseWriter, r *http.Request) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		httpErr(w, http.StatusUnsupportedMediaType, errors.New("send {name, text} as JSON"))
		return
	}
	var in struct {
		Name string `json:"name"`
		Text string `json:"text"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 8*maxPaste)).Decode(&in); err != nil {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	text := sanitizePaste(in.Text)
	switch {
	case !sessionNameRe.MatchString(in.Name):
		httpErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	case text == "":
		httpErr(w, http.StatusBadRequest, errors.New("nothing to paste"))
		return
	case len(text) > maxPaste:
		httpErr(w, http.StatusRequestEntityTooLarge, fmt.Errorf("the text is larger than %d bytes", maxPaste))
		return
	}
	switch s, err := tm.session(in.Name); {
	case errors.Is(err, errNoSession):
		httpErr(w, http.StatusNotFound, err)
		return
	case err != nil:
		httpErr(w, http.StatusInternalServerError, err)
		return
	case s.Dead:
		writeJSONStatus(w, http.StatusConflict, map[string]string{"error": "the program in " + in.Name + " has exited", "reason": "dead"})
		return
	}
	buf := "cbpaste-" + randomHex(8)
	ctx, cancel := context.WithTimeout(r.Context(), tmuxTimeout)
	defer cancel()
	load := tm.tmux.command(ctx, "load-buffer", "-b", buf, "-")
	load.Stdin = strings.NewReader(text)
	if out, err := load.CombinedOutput(); err != nil {
		httpErr(w, http.StatusInternalServerError, tmuxError("load-buffer", strings.TrimSpace(string(out)), err))
		return
	}
	out, err := tm.tmux.run(pasteCommands(in.Name, buf, tm.pasteRaw())...)
	if err != nil {
		_, _ = tm.tmux.run([]string{"delete-buffer", "-b", buf})
		code := http.StatusInternalServerError
		if errors.Is(err, errNoSession) {
			code = http.StatusNotFound
		}
		httpErr(w, code, err)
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
	inputLogOf(tm.s).note(in.Name, time.Now())
	writeJSON(w, map[string]bool{"ok": true})
}

// pasteCommands paste tmux buffer buf into session name's pane, in one tmux call. First the pane
// leaves copy mode, which a wheel scroll in the browser enters: tmux then reads copy mode's screen
// for the program's bracketed-paste flag, and would paste without brackets. Then the buffer is
// pasted, bracketed (-p), only while the program asks for bracketed paste and the pane is in no
// mode; else the buffer is dropped and "cb-nopaste <pane_in_mode>" printed. -r keeps line feeds,
// which the default would turn into CRs, and with raw -S keeps tabs, which tmux 3.7 and later would
// turn into "\t" (the text holds no other control characters).
func pasteCommands(name, buf string, raw bool) [][]string {
	t := targetPane(name)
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

// tmuxPasteRaw caches pasteRaw's answer per tmux binary.
var tmuxPasteRaw sync.Map

// pasteRaw reports whether paste-buffer needs -S to paste a tab as it is: tmux 3.7 and later pass
// a paste through vis(3) unless given -S, which older versions do not know. tmux -V tells, once.
func (tm *terminals) pasteRaw() bool {
	if raw, ok := tmuxPasteRaw.Load(tm.tmux.bin); ok {
		return raw.(bool)
	}
	ctx, cancel := context.WithTimeout(context.Background(), tmuxTimeout)
	defer cancel()
	out, err := tm.tmux.command(ctx, "-V").Output()
	if err != nil {
		return true
	}
	raw := tmuxVersionAtLeast(string(out), 3, 7)
	tmuxPasteRaw.Store(tm.tmux.bin, raw)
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

// sanitizePaste keeps what a program can take as pasted text: valid UTF-8, LF line ends (CRLF and
// lone CRs become LFs), tabs and printable characters. Escape and the other control characters go,
// so the text can neither end the bracketed paste early nor drive the terminal.
func sanitizePaste(s string) string {
	s = strings.ToValidUTF8(s, "�")
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' || r >= 0x20 && r != 0x7f && (r < 0x80 || r >= 0xa0) {
			return r
		}
		return -1
	}, s)
}
