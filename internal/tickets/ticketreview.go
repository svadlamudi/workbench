//go:build darwin || linux

package tickets

import (
	"path/filepath"

	"github.com/svadlamudi/workbench/internal/config"
)

const reviewNotesFile = "jira-review.json" // the review notes, beside the merge notes

// reviewNotesPath is where a server configured from a file keeps the review notes.
func reviewNotesPath(getenv func(string) string) string {
	return filepath.Join(filepath.Dir(config.TodoCachePath(getenv)), reviewNotesFile)
}
