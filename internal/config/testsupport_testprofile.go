package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// TestConfig is a config of the example profile, every integration on, its folders in a temporary
// one, dir: clones in dir/code, spaces in dir/code/spaces, the ledger in dir/tickets, docs in
// dir/notes/docs. Its programs are in dir/bin, where a test writes the stand-ins it runs: the ticket
// tool tix, twg, claude, codex and workbench; none is there to begin with, so no test reaches a real
// one. It loads as a start loads it.
func TestConfig(t *testing.T) *Config {
	t.Helper()
	dir := testkit.RealTempDir(t)
	bin := filepath.Join(dir, "bin")
	for _, d := range []string{bin, filepath.Join(dir, "code", "spaces"), filepath.Join(dir, "tickets"), filepath.Join(dir, "notes", "docs")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "cfg", "config.json")
	testkit.CopyProfile(t, filepath.Join(dir, "cfg", "profile"))
	testkit.WriteJSONFile(t, path, map[string]any{"password": "pw", "secret": "s", "listen": "127.0.0.1:7878", "login_shell": "/bin/sh",
		"clones_dir": filepath.Join(dir, "code"), "spaces_dir": filepath.Join(dir, "code", "spaces"), "tickets_dir": filepath.Join(dir, "tickets"),
		"ticket_cli": filepath.Join(bin, "tix"), "ticket_cwd": filepath.Join(dir, "code"), "docs_dir": filepath.Join(dir, "notes", "docs"),
		"artifact_dirs": []string{filepath.Join(dir, "captures")}, "twg_cli": filepath.Join(bin, "twg"),
		"agent_cmd": []string{filepath.Join(bin, "claude")}, "walkthrough_cmd": []string{filepath.Join(bin, "claude")},
		"terminal_claude_cmd": []string{filepath.Join(bin, "claude")}, "terminal_codex_cmd": []string{filepath.Join(bin, "codex")},
		"codex_cmd": []string{filepath.Join(bin, "codex")}})
	c, err := LoadConfigEnv(path, func(k string) string { return map[string]string{"HOME": dir}[k] })
	if err != nil {
		t.Fatal(err)
	}
	c.Binary = filepath.Join(bin, "workbench")
	return c
}

// ExampleConfig is a config of the example profile as its README installs it, config-additions.json
// in config.json, under FakeHome: twg and gh found, the running workbench /home/me/bin/workbench, the
// config at its default path.
func ExampleConfig(t *testing.T) *Config {
	t.Helper()
	dir := testkit.FixedHome(t)
	data, err := os.ReadFile(filepath.Join(testkit.ExampleProfile, "config-additions.json"))
	if err != nil {
		t.Fatal(err)
	}
	var additions map[string]any
	if err := json.Unmarshal(data, &additions); err != nil {
		t.Fatal(err)
	}
	additions["listen"] = "127.0.0.1:7878"
	path := filepath.Join(dir, "config.json")
	testkit.CopyProfile(t, filepath.Join(dir, "profile"))
	testkit.WriteJSONFile(t, path, additions)
	c, _, problems, err := ReadSettings(path)
	if err != nil || len(problems) > 0 {
		t.Fatalf("the example profile does not load: %v %v", err, problems)
	}
	c.Path, c.Binary, c.Tools = DefaultConfigPath(os.Getenv), filepath.Join(testkit.FakeHome, "bin", "workbench"), &ToolsFound{Twg: true, GH: true}
	return c
}

// BareConfig is a config of nothing but the generic defaults under FakeHome: no profile, no ticket
// tool, and neither twg nor gh found.
func BareConfig(t *testing.T) *Config {
	t.Helper()
	testkit.FixedHome(t)
	return &Config{Listen: "127.0.0.1:7878", Path: DefaultConfigPath(os.Getenv), Sources: map[string]string{}, Builtin: &SettingDefaults{},
		Binary: filepath.Join(testkit.FakeHome, "bin", "workbench"), Tools: &ToolsFound{}}
}

// WriteTestConfig writes every field of cfg into its file, for a subcommand of the test to read as the
// user's config: the settings too, which save leaves to the files that set them.
func WriteTestConfig(t *testing.T, cfg *Config) {
	t.Helper()
	data, err := cfg.marshal()
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, cfg.Path, string(data))
}
