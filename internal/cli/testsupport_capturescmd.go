//go:build darwin || linux

package cli

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// capturesEnv is the example profile's config file (TestConfig) whose spaces_dir holds the spaces of
// PROJ-1024 and AB-12, whose ledger has them and PROJ-1036, which has no space, and a folder of
// captures to move from, as artifact_dirs holds those of before captures moved to the spaces; qa is
// PROJ-1024's folder of captures, in its docs folder.
type capturesEnv struct {
	t                              *testing.T
	dir, Spaces, tickets, From, qa string            `json:"-"`
	Cfg                            *configpkg.Config `json:"-"`
}

func NewCapturesEnv(t *testing.T) *capturesEnv {
	t.Helper()
	cfg := configpkg.TestConfig(t)
	dir := filepath.Dir(filepath.Dir(cfg.Path))
	e := &capturesEnv{t: t, dir: dir, Spaces: cfg.EffectiveSpacesDir(), tickets: cfg.EffectiveTicketsDir(), From: filepath.Join(dir, "captures"), Cfg: cfg}
	e.qa = filepath.Join(e.Spaces, "PROJ-1024", cfg.EffectiveSpaceDocsFolder(), configpkg.SpaceCapturesFolder)
	for _, d := range []string{filepath.Join(e.Spaces, "PROJ-1024", "web"), filepath.Join(e.Spaces, "AB-12", "app"), e.From} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []string{"PROJ-1024", "AB-12", "PROJ-1036"} {
		testkit.WriteFile(t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "status": "implementing"}`, key))
	}
	return e
}

// Capture writes a capture name in the folder to move from, modified at.
func (e *capturesEnv) Capture(name string, at time.Time) string {
	e.t.Helper()
	path := filepath.Join(e.From, name)
	testkit.WriteStamped(e.t, path, "bytes of "+name, at)
	return path
}

// Run runs `workbench captures args…` with the env's config, as WORKBENCH_CONFIG names it.
func (e *capturesEnv) Run(args ...string) testkit.WalkCmdRun {
	e.t.Helper()
	var out, errOut bytes.Buffer
	env := map[string]string{configpkg.AgentConfigEnv: e.Cfg.Path, "HOME": e.dir}
	code := capturesCmd{getenv: func(k string) string { return env[k] }, out: &out, errOut: &errOut}.run(args)
	return testkit.WalkCmdRun{Code: code, Out: out.String(), ErrOut: errOut.String()}
}
