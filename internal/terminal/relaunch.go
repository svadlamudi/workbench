package terminal

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
)

// LaunchFlags reads the model and the permission mode a session's claude started with from its
// launch (@cb_launch, a JSON argv): "" for one the launch does not name, which is claude's default.
func LaunchFlags(launch string) (model, permissionMode string) {
	var argv []string
	if json.Unmarshal([]byte(launch), &argv) != nil {
		return "", ""
	}
	flag := func(name string) string {
		if i := slices.Index(argv, name); i >= 0 && i+1 < len(argv) {
			return argv[i+1]
		}
		return ""
	}
	return flag("--model"), flag("--permission-mode")
}

// relaunchInput is POST /api/sessions/relaunch's body: the session, and the model ("" for claude's
// default) and permission mode ("" for Settings', startMode) its claude restarts with.
type relaunchInput struct {
	Name           string `json:"name"`
	Model          string `json:"model"`
	PermissionMode string `json:"permissionMode"`
}

// relaunchArgv is claude resumed on the session's conversation with a model and a permission mode;
// fresh, for a conversation claude has not written yet, starts that conversation instead, which
// claude --resume would refuse.
func relaunchArgv(s termSession, model, mode string, fresh bool, claudeCmd []string) ([]string, error) {
	if !UUIDRe.MatchString(s.ClaudeSession) {
		return nil, fmt.Errorf("%s has no claude session to restart", s.Name)
	}
	argv := WithArgs(claudeCmd, "--resume", s.ClaudeSession, "-n", s.Name, "--settings", InProcessTeammates)
	if fresh {
		argv = adhocArgv(keys.SessionClaude, s.Name, s.ClaudeSession, "", nil, claudeCmd, nil)
	}
	if model != "" {
		argv = append(argv, "--model", model)
	}
	return append(argv, ModeArgs(mode)...), nil
}

// handleRelaunch is POST /api/sessions/relaunch {name, model, permissionMode}: restart claude in a
// claude session on the same conversation with another model or permission mode, which claude only
// takes at launch. A running claude is ended first, so the caller asks the user before. It answers
// 409 for a session a ticket_command stands in for, whose launch Workbench does not word.
func (tm *Terminals) handleRelaunch(w http.ResponseWriter, r *http.Request) {
	var in relaunchInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	if !SessionNameRe.MatchString(in.Name) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	model, _, err := LaunchOptions(in.Model, "")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	mode := strings.TrimSpace(in.PermissionMode)
	if mode != "" && !slices.Contains(PermissionModes, mode) {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("invalid permission mode %q, want one of %s", mode, strings.Join(PermissionModes, ", ")))
		return
	}
	tm.Mu.Lock()
	defer tm.Mu.Unlock()
	code, mode, err := tm.relaunchPane(in.Name, model, mode)
	if err != nil {
		writeResumeError(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]string{"name": in.Name, "model": model, "permissionMode": mode})
}

// relaunchPane respawns session name's pane, running or dead, with relaunchArgv, and tags the
// session with that launch so that LaunchFlags reads the new choices. A mode it is given (pick) is
// the session's own from then on (keepPick); without one the session keeps its own pick, else takes
// Settings' (SessionMode). It answers the mode it relaunched with. The caller holds tm.Mu.
func (tm *Terminals) relaunchPane(name, model, pick string) (int, string, error) {
	s, err := tm.Session(name)
	switch {
	case errors.Is(err, ErrNoSession):
		return http.StatusNotFound, "", err
	case err != nil:
		return http.StatusInternalServerError, "", err
	case s.Kind != keys.SessionClaude:
		return http.StatusBadRequest, "", fmt.Errorf("%s is not a claude session", name)
	case rerunsLaunch(s, len(tm.S.Cfg.TicketCommand) > 0):
		return http.StatusConflict, "", fmt.Errorf("%s runs the configured ticket_command, which sets its own model and permissions", name)
	}
	dir, err := tm.conversationDirOf(s.ClaudeSession)
	var refusal *ResumeRefusal
	fresh := errors.As(err, &refusal) && refusal.Reason == NoConversation
	if err != nil && !fresh {
		return http.StatusConflict, "", err
	}
	// a mode named here is the session's pick from now on; none keeps its own, else Settings'
	mode := cmp.Or(pick, tm.SessionMode(s.ClaudeSession))
	argv, err := relaunchArgv(s, model, mode, fresh, tm.Claude)
	if err != nil {
		return http.StatusConflict, "", err
	}
	cmds := RespawnCommands(name, dir, argv, s.ClaudeSession, LaunchJSON(argv))
	cmds[0] = slices.Insert(cmds[0], 1, "-k")
	switch _, err := tm.Tmux.Run(cmds...); {
	case errors.Is(err, ErrNoSession):
		return http.StatusNotFound, "", err
	case err != nil:
		return http.StatusInternalServerError, "", err
	}
	if pick != "" {
		tm.keepStartPick(s.ClaudeSession, pick)
	}
	return http.StatusOK, mode, nil
}

// sessionLaunch is GET /api/sessions/launch's answer: the model and permission mode a session's
// claude started with, and whether Workbench can restart it with others (Fixed says it cannot: not a
// claude session, or one a ticket_command stands in for).
type sessionLaunch struct {
	Name           string `json:"name"`
	Model          string `json:"model"`
	PermissionMode string `json:"permissionMode"`
	Fixed          bool   `json:"fixed"`
}

// handleLaunch is GET /api/sessions/launch?name=, what the Message agent menu marks as current.
func (tm *Terminals) handleLaunch(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	if !SessionNameRe.MatchString(name) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	s, err := tm.Session(name)
	switch {
	case errors.Is(err, ErrNoSession):
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	fixed := s.Kind != keys.SessionClaude || rerunsLaunch(s, len(tm.S.Cfg.TicketCommand) > 0) || !UUIDRe.MatchString(s.ClaudeSession)
	httpx.WriteJSON(w, sessionLaunch{Name: name, Model: s.Model, PermissionMode: s.PermissionMode, Fixed: fixed})
}
