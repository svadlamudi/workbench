//go:build darwin || linux

package terminal

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
)

// StartReviewTmux returns a TmuxCtl for a private server on socket with the embedded config, killed
// when the test ends; without tmux the test is skipped.
func StartReviewTmux(t *testing.T, socket string) *TmuxCtl {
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
	tc := &TmuxCtl{Bin: bin, Socket: socket, conf: conf, env: env, dir: dir}
	t.Cleanup(func() {
		_ = tc.Command(context.Background(), "kill-server").Run()
		_ = os.Remove(filepath.Join("/tmp", "tmux-"+strconv.Itoa(os.Getuid()), tc.Socket))
	})
	return tc
}
