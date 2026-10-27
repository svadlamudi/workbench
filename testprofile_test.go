package main

import (
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The configs tests run with. testConfig is the example profile (examples/profile) with its paths in
// temporary folders, for tests of behavior; exampleConfig and bareConfig are the example profile and
// no profile at all, the generic defaults, in a home of fixed paths, so that what they render is the
// same on every machine, for goldens (checkGolden). writeTestConfig writes a test's config for a
// subcommand to read.

var update = flag.Bool("update", false, "rewrite the goldens under testdata with what the tests render")

const (
	// exampleProfile is the example profile as the repo ships it.
	exampleProfile = "examples/profile"
	// fakeHome is the home of exampleConfig and bareConfig: no folder of the machine's.
	fakeHome = "/home/me"
)

// testConfig is a config of the example profile, every integration on, its folders in a temporary
// one, dir: clones in dir/code, spaces in dir/code/spaces, the ledger in dir/tickets, docs in
// dir/notes/docs. Its programs are in dir/bin, where a test writes the stand-ins it runs: the ticket
// tool tix, twg, claude, codex and workbench; none is there to begin with, so no test reaches a real
// one. It loads as a start loads it.
func testConfig(t *testing.T) *config {
	t.Helper()
	dir := realTempDir(t)
	bin := filepath.Join(dir, "bin")
	for _, d := range []string{bin, filepath.Join(dir, "code", "spaces"), filepath.Join(dir, "tickets"), filepath.Join(dir, "notes", "docs")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "cfg", "config.json")
	copyProfile(t, filepath.Join(dir, "cfg", "profile"))
	writeJSONFile(t, path, map[string]any{"password": "pw", "secret": "s", "listen": "127.0.0.1:7878", "login_shell": "/bin/sh",
		"clones_dir": filepath.Join(dir, "code"), "spaces_dir": filepath.Join(dir, "code", "spaces"), "tickets_dir": filepath.Join(dir, "tickets"),
		"ticket_cli": filepath.Join(bin, "tix"), "ticket_cwd": filepath.Join(dir, "code"), "docs_dir": filepath.Join(dir, "notes", "docs"),
		"artifact_dirs": []string{filepath.Join(dir, "captures")}, "twg_cli": filepath.Join(bin, "twg"),
		"agent_cmd": []string{filepath.Join(bin, "claude")}, "walkthrough_cmd": []string{filepath.Join(bin, "claude")},
		"terminal_claude_cmd": []string{filepath.Join(bin, "claude")}, "terminal_codex_cmd": []string{filepath.Join(bin, "codex")},
		"codex_cmd": []string{filepath.Join(bin, "codex")}})
	c, err := loadConfigEnv(path, func(k string) string { return map[string]string{"HOME": dir}[k] })
	if err != nil {
		t.Fatal(err)
	}
	c.binary = filepath.Join(bin, "workbench")
	return c
}

// exampleConfig is a config of the example profile as its README installs it, config-additions.json
// in config.json, under fakeHome: twg and gh found, the running workbench /home/me/bin/workbench, the
// config at its default path.
func exampleConfig(t *testing.T) *config {
	t.Helper()
	dir := fixedHome(t)
	data, err := os.ReadFile(filepath.Join(exampleProfile, "config-additions.json"))
	if err != nil {
		t.Fatal(err)
	}
	var additions map[string]any
	if err := json.Unmarshal(data, &additions); err != nil {
		t.Fatal(err)
	}
	additions["listen"] = "127.0.0.1:7878"
	path := filepath.Join(dir, "config.json")
	copyProfile(t, filepath.Join(dir, "profile"))
	writeJSONFile(t, path, additions)
	c, _, problems, err := readSettings(path)
	if err != nil || len(problems) > 0 {
		t.Fatalf("the example profile does not load: %v %v", err, problems)
	}
	c.path, c.binary, c.tools = defaultConfigPath(os.Getenv), filepath.Join(fakeHome, "bin", "workbench"), &toolsFound{twg: true, gh: true}
	return c
}

// bareConfig is a config of nothing but the generic defaults under fakeHome: no profile, no ticket
// tool, and neither twg nor gh found.
func bareConfig(t *testing.T) *config {
	t.Helper()
	fixedHome(t)
	return &config{Listen: "127.0.0.1:7878", path: defaultConfigPath(os.Getenv), sources: map[string]string{}, builtin: &settingDefaults{},
		binary: filepath.Join(fakeHome, "bin", "workbench"), tools: &toolsFound{}}
}

// fixedHome makes HOME fakeHome, with no XDG folders and sh as SHELL, until the test ends, and
// answers a temporary folder for the files of a config.
func fixedHome(t *testing.T) string {
	t.Helper()
	t.Setenv("HOME", fakeHome)
	t.Setenv("XDG_DATA_HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("SHELL", "/bin/sh")
	return t.TempDir()
}

// copyProfile copies the example profile into dir.
func copyProfile(t *testing.T, dir string) {
	t.Helper()
	if err := os.CopyFS(dir, os.DirFS(exampleProfile)); err != nil {
		t.Fatal(err)
	}
}

// writeJSONFile writes v as JSON to path.
func writeJSONFile(t *testing.T, path string, v any) {
	t.Helper()
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, path, string(data))
}

// writeTestConfig writes every field of cfg into its file, for a subcommand of the test to read as the
// user's config: the settings too, which save leaves to the files that set them.
func writeTestConfig(t *testing.T, cfg *config) {
	t.Helper()
	data, err := cfg.marshal()
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, cfg.path, string(data))
}

// checkGolden compares got with the golden testdata/<name>, which go test -update rewrites.
func checkGolden(t *testing.T, name, got string) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *update {
		writeFile(t, path, got)
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (go test -run %s -update writes it)", err, t.Name())
	}
	if got != string(want) {
		t.Errorf("%s differs from what it renders (go test -run %s -update rewrites it):\n%s", path, t.Name(), firstDifference(string(want), got))
	}
}

// firstDifference shows where two texts part: the line of each, numbered.
func firstDifference(want, got string) string {
	w, g := strings.Split(want, "\n"), strings.Split(got, "\n")
	for i := range max(len(w), len(g)) {
		var wl, gl string
		if i < len(w) {
			wl = w[i]
		}
		if i < len(g) {
			gl = g[i]
		}
		if wl != gl {
			return "line " + strconv.Itoa(i+1) + "\n want: " + wl + "\n  got: " + gl
		}
	}
	return "the same lines"
}
