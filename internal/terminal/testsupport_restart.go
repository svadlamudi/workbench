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
