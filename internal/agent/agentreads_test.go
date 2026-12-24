//go:build darwin || linux

package agent

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// The agents' environment names the config Workbench runs on, by its absolute path, whose twg the gate
// runs; the gate reads it and writes nothing, a file that is not there naming the default twg.
func TestAgentReadConfig(t *testing.T) {
	dir := testkit.RealTempDir(t)
	a := newAgents(server.ServerWith(&configpkg.Config{Path: filepath.Join(dir, "cfg", "config.json")}))
	if want := configpkg.AgentConfigEnv + "=" + filepath.Join(dir, "cfg", "config.json"); !slices.Contains(a.env, want) {
		t.Errorf("the agents' environment %q lacks %s", a.env, want)
	}
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if got, want := agentrun.AgentConfigVar(filepath.Join("cfg", "config.json")), configpkg.AgentConfigEnv+"="+filepath.Join(wd, "cfg", "config.json"); got != want {
		t.Errorf("a relative config: %s, want %s", got, want)
	}
	if got := agentrun.AgentConfigVar(""); got != configpkg.AgentConfigEnv+"=" {
		t.Errorf("no config: %s", got)
	}
	testkit.WriteFile(t, filepath.Join(dir, "config.json"), `{"twg_cli": "~/bin/twg"}`)
	if cfg, err := configpkg.ReadConfig(filepath.Join(dir, "config.json")); err != nil || cfg.EffectiveTwgCLI() != filepath.Join(os.Getenv("HOME"), "bin", "twg") || cfg.Password != "" {
		t.Errorf("read %+v, %v", cfg, err)
	}
	if data := testkit.ReadText(t, filepath.Join(dir, "config.json")); data != `{"twg_cli": "~/bin/twg"}` {
		t.Errorf("the config became %s", data)
	}
	if cfg, err := configpkg.ReadConfig(filepath.Join(dir, "none.json")); err != nil || cfg.EffectiveTwgCLI() != "twg" {
		t.Errorf("a missing config read %+v, %v", cfg, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "none.json")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("reading a missing config made one: %v", err)
	}
	testkit.WriteFile(t, filepath.Join(dir, "bad.json"), `{"twg_cli": `)
	if _, err := configpkg.ReadConfig(filepath.Join(dir, "bad.json")); err == nil {
		t.Error("read a broken config")
	}
	testkit.WriteFile(t, filepath.Join(dir, "profile", "profile.json"), `{"twg_cli": "/opt/readonly/twg",}`)
	getenv := func(k string) string {
		return map[string]string{configpkg.AgentConfigEnv: filepath.Join(dir, "none.json")}[k]
	}
	if cfg, err := agentrun.AgentReadConfig(getenv); err == nil {
		t.Errorf("a profile that does not parse read as twg %s, its twg_cli left out", cfg.EffectiveTwgCLI())
	}
}

// gh's browser stays shut whatever form gh is given, -ccw or any the gate misses: the agents run
// claude, and so the commands it runs, in an environment whose GH_BROWSER opens nothing, and the gate
// sets it for gh besides.
func TestAgentNoBrowser(t *testing.T) {
	e := newAgentsEnv(t)
	a := newAgents(server.ServerWith(e.cfg))
	a.launch, a.board, a.now = e.a.launch, e.a.board, e.a.now
	a.env = append(a.env, "AG_LOG="+e.log, "AG_GATE="+e.gate.Path(), "HOME="+e.dir)
	mux := http.NewServeMux()
	a.routes(mux)
	t.Cleanup(func() { a.stop(time.Now().Add(10 * time.Second)) })
	rec := testkit.Call(t, mux, "POST", "/api/agent/sessions", map[string]any{})
	c := testkit.Decode[agentView](t, rec)
	rec = testkit.Call(t, mux, "POST", "/api/agent/ask", map[string]any{"id": c.ID, "text": "Which PRs wait on me?"})
	v := testkit.Decode[agentView](t, rec)
	if rec.Code != http.StatusAccepted || !testkit.Eventually(30*time.Second, func() bool { a.mu.Lock(); defer a.mu.Unlock(); return a.running[c.ID] == nil }) {
		t.Fatalf("ask: %d %+v", rec.Code, v)
	}
	if got := testkit.ReadText(t, e.log+".browser"); got != strings.TrimPrefix(agentrun.AgentNoBrowser, "GH_BROWSER=") {
		t.Errorf("the agent's commands get GH_BROWSER %q", got)
	}
}
