package testkit

import (
	"os"
	"path/filepath"
	"testing"
)

// MkStackRepo makes a folder that looks like a worktree to StackGroups: its .git a file, as a
// worktree's is, or a folder, as a clone's is.
func MkStackRepo(t *testing.T, dir string, clone bool) {
	t.Helper()
	if clone {
		if err := os.MkdirAll(filepath.Join(dir, ".git"), 0o755); err != nil {
			t.Fatal(err)
		}
		return
	}
	WriteFile(t, filepath.Join(dir, ".git"), "gitdir: /nowhere\n")
}

func MkDirs(t *testing.T, dirs ...string) {
	t.Helper()
	for _, d := range dirs {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
}
