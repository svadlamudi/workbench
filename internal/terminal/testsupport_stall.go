//go:build darwin || linux

package terminal

import (
	"sync/atomic"
	"testing"
	"time"

	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// StallStartup has the startup that registering s's terminals runs (the first Ready, which writes the
// tmux config under the cache, then the sweep of old permission picks) stall for d before it begins,
// as a loaded machine has stalled it past the 10s a test's stop once gave it, without the test waiting
// d. A stop of s whose deadline is d or more away would wait the stall out, so the startup goes on as
// the stop begins; a stop with a sooner deadline returns with the startup stalled, which then stays
// stalled for good rather than write into a folder the test is removing. t fails if it ends with the
// startup still stalled: its stop returned before the startup's write.
func StallStartup(t *testing.T, s *serverpkg.Server, d time.Duration) {
	t.Helper()
	deadline := make(chan time.Time, 1)
	s.OnStop(func(at time.Time) { deadline <- at })
	var past atomic.Bool
	stall := func(of *serverpkg.Server) {
		if of != s {
			return
		}
		if time.Until(<-deadline) < d {
			select {}
		}
		past.Store(true)
	}
	startupStall.Store(&stall)
	t.Cleanup(func() {
		startupStall.CompareAndSwap(&stall, nil)
		if !past.Load() {
			t.Errorf("the server's stop returned while its terminals' startup, stalled %v, had yet to write the tmux config under the cache", d)
		}
	})
}
