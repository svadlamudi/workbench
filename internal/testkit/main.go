// Package testkit holds the test helpers that several packages' tests share.
package testkit

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// Main runs a package's tests from the module's root, where testdata, examples and web are, whatever
// folder the test binary starts in: tmux runs it as a pane program in a test's own. With
// CB_PASTE_DUMPER set the binary is the paste dumper instead (pasteDumper).
func Main(m *testing.M) {
	if mode := os.Getenv("CB_PASTE_DUMPER"); mode != "" {
		pasteDumper(mode)
	}
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		panic("testkit: no source path to find the module's root by")
	}
	if err := os.Chdir(filepath.Join(filepath.Dir(file), "..", "..")); err != nil {
		panic(err)
	}
	os.Exit(m.Run())
}
