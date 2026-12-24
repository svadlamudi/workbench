//go:build darwin || linux

package terminal

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// A test's tmux server does not outlive its test binary, however the binary ends: a test timeout
// ends it without its cleanups (timeout), and a job a test left running can start the server again
// after the test's cleanup killed it (late).
func TestTestTmuxEndsWithItsBinary(t *testing.T) {
	if how := os.Getenv("CBT_TMUX_REAP"); how != "" {
		tmuxReapChild(t, how)
		return
	}
	if FindTmux() == "" {
		t.Skip("tmux is not installed")
	}
	for _, how := range []string{"timeout", "late"} {
		t.Run(how, func(t *testing.T) {
			out := filepath.Join(t.TempDir(), "socket")
			c := exec.Command(os.Args[0], "-test.run=^TestTestTmuxEndsWithItsBinary$", "-test.count=1")
			c.Env = append(os.Environ(), "CBT_TMUX_REAP="+how, "CBT_TMUX_REAP_OUT="+out)
			ran, _ := c.CombinedOutput()
			data, err := os.ReadFile(out)
			socket := strings.TrimSpace(string(data))
			if err != nil || socket == "" {
				t.Fatalf("the test binary named no socket: %v\n%s", err, ran)
			}
			alive := func() bool { return exec.Command(FindTmux(), "-L", socket, "ls").Run() == nil }
			t.Cleanup(func() { _ = exec.Command(FindTmux(), "-L", socket, "kill-server").Run() })
			if !testkit.Eventually(10*time.Second, func() bool { return !alive() }) {
				t.Errorf("the server at %s outlived its test binary:\n%s", socket, ran)
			}
		})
	}
}

// tmuxReapChild is the test binary of TestTestTmuxEndsWithItsBinary: its test's server holds a
// session, then the binary ends as how says.
func tmuxReapChild(t *testing.T, how string) {
	var tc *TmuxCtl
	if how == "late" { // runs after StartTestTmux's cleanups, its dir gone: the server starts again
		t.Cleanup(func() {
			if out, err := exec.Command(FindTmux(), "-L", tc.Socket, "-f", "/dev/null", "new-session", "-d", "-s", "late", "sleep 300").CombinedOutput(); err != nil {
				t.Errorf("the late session: %v %s", err, out)
			}
		})
	}
	tc = StartTestTmux(t)
	MustTmux(t, tc, "new-session", "-d", "-s", "held", "sleep 300")
	testkit.WriteFile(t, os.Getenv("CBT_TMUX_REAP_OUT"), tc.Socket)
	if how == "timeout" {
		os.Exit(3) // as a test timeout ends the binary: no cleanup runs
	}
}
