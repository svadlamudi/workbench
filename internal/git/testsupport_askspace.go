//go:build darwin || linux

package git

import (
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// AskspaceCommitFile commits a file in work and answers the commit.
func AskspaceCommitFile(t *testing.T, work, file, content string) string {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(work, file), content)
	testkit.Git(t, work, "add", "-A")
	testkit.Git(t, work, "commit", "-q", "-m", "change "+file)
	return RevParse(t, work, "HEAD")
}
