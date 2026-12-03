//go:build darwin || linux

package testkit

import (
	"path/filepath"
	"testing"
)

// StackSpaces is a spaces_dir holding ACME-12's space and its stack's group G2 with an api worktree,
// and BETA-3-stack, a stack whose ticket has no space.
func StackSpaces(t *testing.T) (spaces, parent, group string) {
	t.Helper()
	spaces = filepath.Join(RealTempDir(t), "ws")
	parent, group = filepath.Join(spaces, "ACME-12"), filepath.Join(spaces, "ACME-12-stack", "G2")
	MkDirs(t, parent, filepath.Join(spaces, "BETA-3-stack", "G1", "api"))
	MkStackRepo(t, filepath.Join(group, "api"), false)
	return spaces, parent, group
}
