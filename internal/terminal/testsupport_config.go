//go:build darwin || linux

package terminal

import (
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// SetConfig changes s's running config mid-test as the Settings page does, under the server's lock,
// once its terminals' startup sweep, which reads the config, has ended: a write before it would race
// with that read.
func SetConfig(t testing.TB, s *serverpkg.Server, set func(c *configpkg.Config)) {
	t.Helper()
	if v, ok := startupSweeps.Load(s); ok {
		select {
		case <-v.(chan struct{}):
		case <-time.After(30 * time.Second):
			t.Fatal("the terminals' startup sweep never ended")
		}
	}
	s.Mu.Lock()
	defer s.Mu.Unlock()
	set(s.Cfg)
}
