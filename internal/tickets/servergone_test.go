package tickets

import (
	"testing"

	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// A finished check's and a finished proposal's events stay readable for a keep, on a timer that
// holds them weakly: the server of a test whose job ended goes with its test, not a keep later.
func TestServerGoesWhileAJobIsKept(t *testing.T) {
	for _, c := range []struct {
		name string
		made func(t *testing.T) *serverpkg.Server
	}{
		{"a check ended", func(t *testing.T) *serverpkg.Server {
			e := newCheckEnv(t)
			e.wait(t, e.create(t, "stacked", threeGroups...))
			return e.Srv
		}},
		{"a proposal ended", func(t *testing.T) *serverpkg.Server {
			e, _, _ := proposeEnv(t)
			e.events(t, e.propose(t, map[string]any{"ws": e.space, "mode": "stacked"}))
			return e.Srv
		}},
	} {
		if !testkit.Gone(t, c.name, c.made) {
			t.Errorf("%s: its server stays after its test", c.name)
		}
	}
}
