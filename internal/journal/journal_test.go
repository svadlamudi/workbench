//go:build darwin || linux

package journal

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// The servers the tests build never start a watcher of their own: it would read the user's ledger,
// sessions and terminals. The tests run theirs by hand.
func init() { JournalWatch = false }

// A move of one ticket names that one, wherever it went; of two that swapped places, the one that came
// forward.
func TestJournalMovedOf(t *testing.T) {
	for _, tc := range []struct{ before, after, moved string }{
		{"A B C", "A B C", ""},
		{"A B C", "C A B", "C"},
		{"A B C", "B C A", "A"},
		{"A B C D", "A D B C", "D"},
		{"A B C", "B A C", "B"},
		{"A B C D", "D C B A", "B C D"},
		{"", "", ""},
	} {
		moved := slices.Sorted(maps.Keys(journalMovedOf(strings.Fields(tc.before), strings.Fields(tc.after))))
		if got := strings.Join(moved, " "); got != tc.moved {
			t.Errorf("%s → %s: moved %q, want %q", tc.before, tc.after, got, tc.moved)
		}
	}
}

// A journal file ending in a torn line gets a line break before the next line.
func TestJournalAppendsAfterATornLine(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "2026-10.jsonl")
	testkit.WriteFile(t, path, `{"at":"2026-10-19T10:00:00Z","kind":"baseline"}`+"\n"+`{"at":"2026-10-19T10:00:30Z","ki`)
	line := JournalLine{At: "2026-10-19T14:00:00Z", Kind: JournalKindLock, Key: JournalStr("DEMO-1"), To: journalTaken}
	if err := JournalAppend(dir, line); err != nil {
		t.Fatal(err)
	}
	want := `{"at":"2026-10-19T10:00:00Z","kind":"baseline"}` + "\n" + `{"at":"2026-10-19T10:00:30Z","ki` + "\n" +
		`{"at":"2026-10-19T14:00:00Z","kind":"lock","key":"DEMO-1","to":"taken"}` + "\n"
	if data, _ := os.ReadFile(path); string(data) != want {
		t.Errorf("got %q", data)
	}
	november := JournalLine{At: "2026-11-01T00:00:00Z", Kind: JournalKindBaseline}
	if err := JournalAppend(dir, november); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(filepath.Join(dir, "2026-11.jsonl")); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("a new month's file: %v %v", fi, err)
	}
	if err := JournalAppend(""); err != nil {
		t.Errorf("a server without a config file: %v", err)
	}
}
