package testkit

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"time"
)

var LedgerNow = time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)

// CopyTickets copies the fixture ledger into a temp dir, pointing its worktrees into spaces.
func CopyTickets(t *testing.T, spaces string) string {
	t.Helper()
	src, dst := filepath.Join("testdata", "dashboard", "tickets"), t.TempDir()
	err := filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, path)
		if d.IsDir() {
			return os.MkdirAll(filepath.Join(dst, rel), 0o755)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dst, rel), bytes.ReplaceAll(data, []byte("{SPACES}"), []byte(spaces)), 0o644)
	})
	if err != nil {
		t.Fatal(err)
	}
	return dst
}

// WriteStamped writes a file last modified at mtime.
func WriteStamped(t *testing.T, path, content string, mtime time.Time) {
	t.Helper()
	WriteFile(t, path, content)
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
}
