package main

import (
	"net/http"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// A server goes with the test that made it, every registrar main runs having made its routes: each
// feature keeps its state on the server (serverpkg.PerServer), not in a package's map keyed by it.
func TestAServerGoesWithItsTest(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_DATA_HOME", "")
	if !testkit.Gone(t, "its routes made", func(t *testing.T) *serverpkg.Server {
		s := serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-gone-" + textx.RandomHex(6), TicketsDir: t.TempDir(), SpacesDir: t.TempDir()})
		s.Routes(http.NewServeMux(), http.NotFoundHandler())
		t.Cleanup(func() { s.StopFeatures(time.Now().Add(10 * time.Second)) })
		return s
	}) {
		t.Error("a server whose routes were made stays after its test")
	}
}
