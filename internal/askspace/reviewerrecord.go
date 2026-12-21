package askspace

import (
	"log/slog"
	"path/filepath"
	"time"

	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
)

// noteReviewer records on a review space's mark the session its reviewer runs in, so the reviewer
// flow tells a space whose first pass ran from one never started. A space busy with a refresh keeps
// its mark as it is: the next run records it.
func (a *Askspaces) noteReviewer(root, session string) {
	name := filepath.Base(root)
	if !a.Claim(name) {
		return
	}
	defer a.Release(name)
	m, err := spacespkg.AskspaceReadMark(root)
	if err != nil {
		return
	}
	m.Reviewer, m.ReviewerAt = session, time.Now().UTC().Format(time.RFC3339)
	if err := askspaceWriteMark(root, m); err != nil {
		slog.Warn("cannot record the reviewer on the review space", "space", root, "error", err)
	}
}
