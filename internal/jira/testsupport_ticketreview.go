//go:build darwin || linux

package jira

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// ReviewEntry writes a ledger entry of a ticket in status whose repos record prs, open, with jira_sync
// reading its issue in jiraStatus.
func (e *TicketEnv) ReviewEntry(t *testing.T, key, status, jiraStatus string, prs ...string) {
	t.Helper()
	var repos []string
	for i, pr := range prs {
		repos = append(repos, fmt.Sprintf(`"repo%d": {"branch": "me/%s", "worktree": "", "pr": %q, "commit": "", "state": "OPEN", "ci": "green", "merged_at": null}`, i, key, pr))
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Ship it", "status": %q, "completed": null, "repos": {%s}, "sessions": {}, `+
		`"jira_sync": {"status": %q, "category": "indeterminate", "summary": "Ship it", "checked": "2026-10-20T10:00:00Z"}}`, key, status, strings.Join(repos, ", "), jiraStatus))
}
