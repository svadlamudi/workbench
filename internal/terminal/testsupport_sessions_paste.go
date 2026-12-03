//go:build darwin || linux

package terminal

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// StartDumper starts a claude session whose pane program is the dumper in mode, and waits until it
// is ready: for bp, until tmux has seen it ask for bracketed paste. It returns the dumper's log.
func StartDumper(t *testing.T, tm *Terminals, name, mode string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := testkit.RealTempDir(t)
	log := filepath.Join(dir, name+".log")
	err = tm.Tmux.NewSession(NewSessionCmd{Name: name, Dir: dir, Cols: 80, Rows: 24, Env: []string{"CB_PASTE_DUMPER=" + mode},
		Argv: []string{exe, "-test.run=^$", "--", log}, Tags: [][2]string{{"@cb_kind", keys.SessionClaude}}, KeepDead: true})
	if err != nil {
		t.Fatal(err)
	}
	ready := func() bool {
		if _, err := os.Stat(log + ".ready"); err != nil {
			return false
		}
		return mode != "bp" || MustTmux(t, tm.Tmux, "display-message", "-p", "-t", TargetPane(name), "#{bracket_paste_flag}") == "1"
	}
	if !testkit.Eventually(10*time.Second, ready) {
		t.Fatalf("the dumper in %s did not get ready", name)
	}
	return log
}

// TypedThen types sentinel into the session with send-keys and returns everything the program read
// up to and including it: whatever reached the program before comes first.
func TypedThen(t *testing.T, tm *Terminals, name, log, sentinel string) string {
	t.Helper()
	MustTmux(t, tm.Tmux, "send-keys", "-t", TargetPane(name), "-l", sentinel)
	var got string
	if !testkit.Eventually(10*time.Second, func() bool {
		data, _ := os.ReadFile(log)
		got = string(data)
		return strings.HasSuffix(got, sentinel)
	}) {
		t.Fatalf("%s never read the sentinel; read %q", name, got)
	}
	return got
}

func PasteBuffersLeft(t *testing.T, tm *Terminals) string {
	t.Helper()
	return MustTmux(t, tm.Tmux, "list-buffers", "-F", "#{buffer_name}")
}
