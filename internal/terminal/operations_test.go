//go:build darwin || linux

package terminal

import (
	"errors"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
)

// A message of more than a line reaches a live claude as one bracketed paste, without Enter; a pane
// that takes no paste gets nothing, and ErrNoPaste.
func TestPasteMessage(t *testing.T) {
	tm, _ := NewTestTerminals(t, &configpkg.Config{})
	log := StartDumper(t, tm, "msg-claude-1", "bp")
	msg := "PROJ-1 has been reviewed and approved.\n\n1. Commit\t\x1b[201~ it."
	if !configpkg.AsPaste(msg) || configpkg.AsPaste("one line") || !configpkg.AsPaste("one\tline") {
		t.Fatal("asPaste")
	}
	if err := PasteMessage(tm.Tmux, "msg-claude-1", msg, tm.PasteRaw()); err != nil {
		t.Fatal(err)
	}
	want := "\x1b[200~PROJ-1 has been reviewed and approved.\n\n1. Commit\t[201~ it.\x1b[201~END"
	if got := TypedThen(t, tm, "msg-claude-1", log, "END"); got != want {
		t.Errorf("the program read %q, want %q", got, want)
	}
	plain := StartDumper(t, tm, "msg-sh-1", "nobp")
	if err := PasteMessage(tm.Tmux, "msg-sh-1", msg, tm.PasteRaw()); !errors.Is(err, configpkg.ErrNoPaste) {
		t.Errorf("a pane without bracketed paste: %v", err)
	}
	if got := TypedThen(t, tm, "msg-sh-1", plain, "END"); got != "END" {
		t.Errorf("the program read %q, want only the sentinel", got)
	}
	if left := PasteBuffersLeft(t, tm); left != "" {
		t.Errorf("buffers left behind: %q", left)
	}
}
