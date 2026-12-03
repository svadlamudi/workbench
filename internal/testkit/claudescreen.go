package testkit

import (
	"path/filepath"
	"testing"
)

// ScreenFixture is a screen of Claude Code from testdata/screens: idle.txt, idle-narrow.txt (40
// columns) and trust.txt as claude 2.1.304 drew them in a tmux pane (its status line and folder
// renamed), the others written from what its code draws while it works and while it asks. A running
// turn's spinner line carries no hint in 2.1.304: "esc to interrupt" closes the footer's mode row when
// it fits (busy.txt), cut off in a narrow pane (busy-narrow.txt) and gone in vim mode (busy-vim.txt).
func ScreenFixture(t *testing.T, name string) string {
	t.Helper()
	return ReadText(t, filepath.Join("testdata", "screens", name))
}
