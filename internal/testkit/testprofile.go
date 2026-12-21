package testkit

import (
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The configs tests run with. TestConfig is the example profile (examples/profile) with its paths in
// temporary folders, for tests of behavior; ExampleConfig and BareConfig are the example profile and
// no profile at all, the generic defaults, in a home of fixed paths, so that what they render is the
// same on every machine, for goldens (CheckGolden). WriteTestConfig writes a test's config for a
// subcommand to read.

var Update = flag.Bool("update", false, "rewrite the goldens under testdata with what the tests render")

const (
	// ExampleProfile is the example profile as the repo ships it.
	ExampleProfile = "examples/profile"
	// FakeHome is the home of ExampleConfig and BareConfig: no folder of the machine's.
	FakeHome = "/home/me"
)

// FixedHome makes HOME FakeHome, with no XDG folders (not the cache MainSharedCache gives a test
// binary either) and sh as SHELL, until the test ends, and answers a temporary folder for the files
// of a config.
func FixedHome(t *testing.T) string {
	t.Helper()
	t.Setenv("HOME", FakeHome)
	t.Setenv("XDG_DATA_HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("XDG_CACHE_HOME", "")
	t.Setenv("SHELL", "/bin/sh")
	return t.TempDir()
}

// CopyProfile copies the example profile into dir.
func CopyProfile(t *testing.T, dir string) {
	t.Helper()
	if err := os.CopyFS(dir, os.DirFS(ExampleProfile)); err != nil {
		t.Fatal(err)
	}
}

// WriteJSONFile writes v as JSON to path.
func WriteJSONFile(t *testing.T, path string, v any) {
	t.Helper()
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	WriteFile(t, path, string(data))
}

// CheckGolden compares got with the golden testdata/<name>, which go test -update rewrites.
func CheckGolden(t *testing.T, name, got string) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *Update {
		WriteFile(t, path, got)
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (go test -run %s -update writes it)", err, t.Name())
	}
	if got != string(want) {
		t.Errorf("%s differs from what it renders (go test -run %s -update rewrites it):\n%s", path, t.Name(), FirstDifference(string(want), got))
	}
}

// FirstDifference shows where two texts part: the line of each, numbered.
func FirstDifference(want, got string) string {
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
