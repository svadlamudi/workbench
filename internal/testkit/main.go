// Package testkit holds the test helpers that several packages' tests share.
package testkit

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/hangup"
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
	hangup.Keep() // a test binary under nohup: a closed terminal must still hang its program up
	realGitFirst()
	for _, kv := range gitEnv {
		os.Setenv(kv[0], kv[1])
	}
	code := m.Run()
	if binaryCache != "" {
		os.RemoveAll(binaryCache)
	}
	if cloneTemplateDir != "" {
		os.RemoveAll(cloneTemplateDir)
	}
	os.Exit(code)
}

// MainSharedCache is Main for a package whose tests share one XDG_CACHE_HOME, the binary's, so that
// those that need one (CacheHome) can run side by side: its tests write nothing there but the
// terminals' tmux config, the same for every test.
func MainSharedCache(m *testing.M) {
	cache, err := os.MkdirTemp("", "testkit-cache-")
	if err != nil {
		panic(err)
	}
	os.Setenv("XDG_CACHE_HOME", cache)
	binaryCache = cache
	Main(m)
}

// binaryCache is the XDG_CACHE_HOME MainSharedCache gives the whole test binary.
var binaryCache string

// CacheHome gives the test XDG_CACHE_HOME dir, where the terminals write their tmux config, unless
// the binary has one (MainSharedCache): a test can then run beside others (a parallel test cannot
// set the environment).
func CacheHome(t *testing.T, dir string) {
	t.Helper()
	if binaryCache != "" && os.Getenv("XDG_CACHE_HOME") == binaryCache {
		return
	}
	t.Setenv("XDG_CACHE_HOME", dir)
}

// realGitFirst puts the folder of the git that macOS's /usr/bin/git stands in for first on PATH, for
// the tests and the code they run: the stand-in asks xcrun for it on every run, which takes two to
// three times as long as git's own work in a test's small repo, and the tests run git thousands of
// times.
func realGitFirst() {
	if runtime.GOOS != "darwin" {
		return
	}
	if found, err := exec.LookPath("git"); err != nil || found != "/usr/bin/git" {
		return
	}
	out, err := exec.Command("xcrun", "--find", "git").Output()
	if err != nil {
		return
	}
	real := strings.TrimSpace(string(out))
	if st, err := os.Stat(real); err != nil || st.IsDir() || real == "/usr/bin/git" {
		return
	}
	os.Setenv("PATH", filepath.Dir(real)+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// StopFeatures runs stop, a test server's StopFeatures, with the test binary's deadline, so that it
// returns once the work the server's features started has ended, however long a loaded machine
// makes that: the cleanups after it remove the folders that work writes in (the terminals' first
// Ready writes the tmux config under HOME) and look for the server it holds. A deadline of its own
// would be a guess, which a startup stalled past 10s has beaten; a job that never ends runs into the
// binary's timeout, which dumps every goroutine.
func StopFeatures(t *testing.T, stop func(deadline time.Time)) {
	t.Helper()
	deadline, ok := t.Deadline()
	if !ok {
		deadline = time.Now().Add(24 * time.Hour)
	}
	stop(deadline)
}
