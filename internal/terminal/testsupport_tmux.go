//go:build darwin || linux

package terminal

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/textx"
)

// StartTestTmux returns a TmuxCtl for a private server (socket cbt-names-<random>) with the embedded
// config. The server is killed and its socket removed when the test ends; without tmux the test
// is skipped.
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
	t.Cleanup(func() {
		_ = tc.Command(context.Background(), "kill-server").Run()
		_ = os.Remove(filepath.Join("/tmp", "tmux-"+strconv.Itoa(os.Getuid()), tc.Socket))
	})
	return tc
}

func MustTmux(t *testing.T, tc *TmuxCtl, args ...string) string {
	t.Helper()
	out, err := tc.Run(args)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimRight(out, "\n")
}
