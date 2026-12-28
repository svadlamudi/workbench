//go:build darwin || linux

package terminal

import (
	"context"
	"errors"
	"testing"
	"time"

	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// RestartWith makes s's restart tracker one that holds rec as the restart on record, in memory, and
// never samples (its reads fail); the test's end takes it away.
func RestartWith(t *testing.T, s *serverpkg.Server, rec RestartRecord, live ...string) *Restart {
	t.Helper()
	never := errors.New("a test's tracker reads nothing")
	r := &Restart{Now: time.Now, loaded: true, st: restartState{Version: 1, Restart: &rec},
		Boot: func() (int64, error) { return 0, never }, Probe: func(context.Context) (restartProbe, error) { return restartProbe{}, never }}
	for _, name := range live {
		r.st.Live = append(r.st.Live, restartLive{Name: name})
	}
	Restarts.Store(s, r)
	t.Cleanup(func() { Restarts.Delete(s) })
	return r
}

// LiveNames are the sessions the tracker holds as running.
func (r *Restart) LiveNames() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var names []string
	for _, l := range r.st.Live {
		names = append(names, l.Name)
	}
	return names
}

// RestartSampled makes a tracker that holds rec as the restart on record, in memory, and whose
// samples read rec's boot and one tmux server running live() at that moment: for each row given, a
// Claude session in its active pane on the row's conversation, with its name, ticket and role. It
// samples only when the test calls Sample.
func RestartSampled(rec RestartRecord, live func() []RestartSession) *Restart {
	server := &tmuxIdentity{PID: 412, Start: rec.Boot + 40}
	return &Restart{Now: time.Now, loaded: true, st: restartState{Version: 1, Boot: rec.Boot, Tmux: server, Restart: &rec},
		Boot: func() (int64, error) { return rec.Boot, nil },
		Probe: func(context.Context) (restartProbe, error) {
			var panes []restartPane
			for _, s := range live() {
				panes = append(panes, restartPane{Session: s.Name, Kind: "claude", Role: s.Role, Ticket: s.Ticket, Workspace: s.Workspace,
					Cwd: s.Cwd, ClaudeSession: s.ID, WindowActive: true, PaneActive: true})
			}
			return restartProbe{Server: server, Panes: panes}, nil
		}}
}
