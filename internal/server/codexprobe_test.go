package server

import (
	"net/http"
	"path/filepath"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func codexProbeConfig(t *testing.T) *configpkg.Config {
	t.Helper()
	return &configpkg.Config{LoginShell: standInShell(t, t.TempDir(), `shift; script=$1; shift; exec /bin/sh -c "$script" "$@"`)}
}

func TestProbeCodex(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	fakeBin(t, bin, map[string]string{"codex": `echo "codex-cli 1.2.3"`, "mycodex": `echo "codex-cli 9.9.9"`})
	env := []string{"PATH=" + bin + ":/usr/bin:/bin", "HOME=" + dir}

	c := codexProbeConfig(t)
	c.CodexModel = "gpt-5"
	got := ProbeCodex(c, env, 10*time.Second)
	if !got.Found || got.Path != filepath.Join(bin, "codex") || got.Version != "codex-cli 1.2.3" || got.Model != "gpt-5" || got.Install != CodexInstall || got.Failed != "" {
		t.Errorf("codex on the PATH: %+v", got)
	}

	c.CodexCmd = []string{filepath.Join(bin, "mycodex")}
	if got := ProbeCodex(c, env, 10*time.Second); !got.Found || got.Path != c.CodexCmd[0] || got.Version != "codex-cli 9.9.9" || len(got.Cmd) != 1 {
		t.Errorf("a configured binary: %+v", got)
	}

	c.CodexCmd = []string{filepath.Join(bin, "nosuch")}
	if got := ProbeCodex(c, env, 10*time.Second); got.Found || got.Path != "" || got.Version != "" || got.Failed != "" {
		t.Errorf("a binary that is not there: %+v", got)
	}

	c.CodexCmd = nil
	if got := ProbeCodex(c, []string{"PATH=/usr/bin:/bin", "HOME=" + dir}, 10*time.Second); got.Found || got.Cmd == nil || got.Install == "" {
		t.Errorf("no codex installed: %+v", got)
	}
}

func TestCodexStatusRoute(t *testing.T) {
	s, mux, _ := NewTestServer(t)
	dir := t.TempDir()
	fakeBin(t, dir, map[string]string{"codex": `echo "codex-cli 1.2.3"`})
	s.Cfg.LoginShell = codexProbeConfig(t).LoginShell
	s.Cfg.CodexCmd = []string{filepath.Join(dir, "codex")}
	rec := testkit.Call(t, mux, "GET", "/api/agents/codex", nil)
	got := testkit.Decode[CodexStatus](t, rec)
	if rec.Code != http.StatusOK || !got.Found || got.Version != "codex-cli 1.2.3" || got.Path != s.Cfg.CodexCmd[0] {
		t.Errorf("GET /api/agents/codex: %d %+v", rec.Code, got)
	}

	raw := []byte(`["` + filepath.Join(dir, "codex") + `"]`)
	if err := writableSettings["codex_cmd"].check(raw); err != nil {
		t.Errorf("codex_cmd takes a command: %v", err)
	}
	if err := writableSettings["codex_cmd"].check([]byte(`"codex"`)); err == nil {
		t.Error("codex_cmd took a plain string")
	}
}
