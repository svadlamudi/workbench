//go:build darwin || linux

package terminal

import (
	"errors"
	"net/http"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerInterrupt) }

// registerInterrupt adds POST /api/sessions/interrupt where the terminals are.
func registerInterrupt(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	tm := NewTerminals(s)
	mux.HandleFunc("POST /api/sessions/interrupt", tm.handle(tm.handleInterrupt))
}

// interruptCommands are the tmux commands that press Esc in a session's pane, twice for Stop now:
// claude stops its turn on the first and leaves a running tool on the second.
func interruptCommands(name string, twice bool) [][]string {
	keys := []string{"send-keys", "-t", TargetPane(name), "Escape"}
	if twice {
		keys = append(keys, "Escape")
	}
	return [][]string{keys}
}

// handleInterrupt is POST /api/sessions/interrupt {name, twice}: Esc (Esc Esc with twice) to the
// session's pane. 404 for no such session, 409 for one whose program exited.
func (tm *Terminals) handleInterrupt(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	name, twice := v.Get("name"), v.Get("twice") == "true" || v.Get("twice") == "1"
	if !SessionNameRe.MatchString(name) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad session name"))
		return
	}
	switch s, err := tm.Session(name); {
	case errors.Is(err, ErrNoSession):
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	case s.Dead:
		writeJSONStatus(w, http.StatusConflict, map[string]string{"error": "the program in " + name + " has exited", "reason": "dead"})
		return
	}
	if _, err := tm.Tmux.Run(interruptCommands(name, twice)...); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"name": name, "twice": twice})
}
