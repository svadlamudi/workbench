//go:build darwin || linux

package terminal

import (
	"net/http"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// NewTestTerminals serves the session routes against a private tmux server, for a server with
// cfg (listening on 127.0.0.1:7878 unless cfg says otherwise, with its own empty transcripts dir and
// session registry, and its main clones in a temporary folder unless it names theirs). claude is a
// harmless stand-in that waits.
func NewTestTerminals(t *testing.T, cfg *configpkg.Config) (*Terminals, *http.ServeMux) {
	t.Helper()
	if cfg.Listen == "" {
		cfg.Listen = "127.0.0.1:7878"
	}
	if cfg.ClaudeProjectsDir == "" {
		cfg.ClaudeProjectsDir = t.TempDir()
	}
	if cfg.ClaudeSessionsDir == "" {
		cfg.ClaudeSessionsDir = t.TempDir()
	}
	if cfg.ClonesDir == "" {
		cfg.ClonesDir = testkit.RealTempDir(t)
	}
	tm := &Terminals{S: server.ServerWith(cfg), Tmux: StartTestTmux(t), Shell: testkit.TestShell(t), Host: "test-host",
		Claude: []string{"/bin/sh", "-c", "exec sleep 300", "claude"}, Codex: []string{"/bin/sh", "-c", "exec sleep 300", "codex"}, SrcDir: cfg.EffectiveClonesDir()}
	mux := http.NewServeMux()
	tm.Routes(mux)
	return tm, mux
}

// KeepPick records conversation id's explicit permission mode, as a start that names one does.
func KeepPick(t *testing.T, tm *Terminals, id, mode string) {
	t.Helper()
	if err := tm.keepPick(id, mode); err != nil {
		t.Fatal(err)
	}
}
