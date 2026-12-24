//go:build darwin || linux

package terminal

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/textx"
)

// StartTestTmux returns a TmuxCtl for a private server (socket cbt-names-<random>) with the embedded
// config. The server is killed and its socket removed when the test ends, and again once the test
// binary ends (testTmuxReaper); without tmux the test is skipped.
func StartTestTmux(t *testing.T) *TmuxCtl {
	t.Helper()
	bin := FindTmux()
	if bin == "" {
		t.Skip("tmux is not installed")
	}
	dir := t.TempDir()
	conf := filepath.Join(dir, "tmux.conf")
	if err := writeTmuxConf(conf); err != nil {
		t.Fatal(err)
	}
	env := (&configpkg.Config{LoginShell: "/bin/sh"}).TmuxEnvironment(os.Getenv, configpkg.SystemLocaleDirs)
	tc := &TmuxCtl{Bin: bin, Socket: "cbt-names-" + textx.RandomHex(6), conf: conf, env: env, dir: dir}
	if err := reapAtExit(tc.Socket); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = tc.Command(context.Background(), "kill-server").Run()
		_ = os.Remove(filepath.Join(testTmuxSockets(), tc.Socket))
	})
	return tc
}

func testTmuxSockets() string { return filepath.Join("/tmp", "tmux-"+strconv.Itoa(os.Getuid())) }

// testTmuxReaper kills the test binary's tmux servers once it ends, however it ends: a test timeout
// ends the binary without its cleanups, and a job a test left running can start a server after the
// test's cleanup killed it. It is a shell, started once and in its own process group, that waits for
// the binary to go, then kills the server of every socket listed in its file and removes the socket.
var testTmuxReaper = sync.OnceValues(func() (string, error) {
	list, err := os.CreateTemp("", "cbt-tmux-reap-")
	if err != nil {
		return "", err
	}
	if err := list.Close(); err != nil {
		return "", err
	}
	const reap = `while kill -0 "$1" 2>/dev/null; do sleep 1; done
while IFS= read -r s; do "$2" -L "$s" kill-server 2>/dev/null; rm -f "$3/$s"; done <"$0"
rm -f "$0"`
	c := exec.Command("/bin/sh", "-c", reap, list.Name(), strconv.Itoa(os.Getpid()), FindTmux(), testTmuxSockets())
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} // not stopped with the binary's group
	if err := c.Start(); err != nil {
		return "", fmt.Errorf("the tmux reaper: %w", err)
	}
	return list.Name(), c.Process.Release()
})

// reapAtExit has testTmuxReaper kill socket's server once the test binary ends.
func reapAtExit(socket string) error {
	list, err := testTmuxReaper()
	if err != nil {
		return err
	}
	f, err := os.OpenFile(list, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		return err
	}
	if _, err := f.WriteString(socket + "\n"); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

func MustTmux(t *testing.T, tc *TmuxCtl, args ...string) string {
	t.Helper()
	out, err := tc.Run(args)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimRight(out, "\n")
}
