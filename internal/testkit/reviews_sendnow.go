//go:build darwin || linux

package testkit

import (
	"os"
	"sync/atomic"
	"testing"
)

// Claudes whose registry entry Claude left stale, read off their transcripts and screens, and Send
// Now typing into a claude at work.

// ScreenSockets numbers the private tmux servers of these tests, cbt-sn-<pid><n>.
var ScreenSockets atomic.Int32

// The terminal of a drawn session is wider than any line of testdata/screens, which tmux would wrap.
const DrawnCols, DrawnRows = 120, 40

func NothingTyped(t *testing.T, path, what string) {
	t.Helper()
	if data, _ := os.ReadFile(path); len(data) != 0 {
		t.Fatalf("%s: claude got %q", what, data)
	}
}
