package main

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// A server goes with the test that made it, every registrar main runs having made its routes: each
// feature keeps its state on the server (serverpkg.PerServer), not in a package's map keyed by it. It
// goes though the startup that registering the terminals runs stalls, as a loaded machine has stalled
// it past the 10s the test's stop once gave it: the stop waits the startup out, so that nothing holds
// the server, or writes the tmux config under the test's HOME, once it returned.
func TestAServerGoesWithItsTest(t *testing.T) {
	for _, stall := range []time.Duration{0, 20 * time.Second} {
		t.Run(fmt.Sprintf("startup stalled %v", stall), func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			t.Setenv("XDG_DATA_HOME", "")
			if !testkit.Gone(t, "its routes made", func(t *testing.T) *serverpkg.Server {
				s := serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-gone-" + textx.RandomHex(6), TicketsDir: t.TempDir(), SpacesDir: t.TempDir()})
				if stall > 0 {
					terminal.StallStartup(t, s, stall)
				}
				s.Routes(http.NewServeMux(), http.NotFoundHandler())
				t.Cleanup(func() { testkit.StopFeatures(t, s.StopFeatures) })
				return s
			}) {
				t.Error("a server whose routes were made stays after its test")
			}
		})
	}
}
