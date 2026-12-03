//go:build darwin || linux

package jira

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// NewFlowEnv is a ticket env whose Jira workflow is f, played by twg's stand-in, and whose To Do lane is
// fetched only when a test asks.
func NewFlowEnv(t *testing.T, f config.JiraFlow) (e *TicketEnv, twgLog string) {
	t.Helper()
	e = NewTicketEnv(t)
	twgLog = filepath.Join(e.Root, "twg.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), f.StandIn(), "@LOG@", twgLog, "@TMP@", e.Root)
	e.Srv.Cfg.TwgCLI = "twg"
	e.Srv.Cfg.JiraWorkflow = f.Config()
	JiraOpsOf(e.Srv).AutoFetch = false
	return e, twgLog
}

// InJira puts an issue in a status of the stand-in's workflow.
func (e *TicketEnv) InJira(t *testing.T, key, status string) {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(e.Root, "status-"+key), status+"\n")
}

// JiraStatus is an issue's status in the stand-in's workflow, ExampleFlow's first while it has none.
func (e *TicketEnv) JiraStatus(t *testing.T, key string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(e.Root, "status-"+key))
	if errors.Is(err, fs.ErrNotExist) {
		return config.ExampleFlow.Todo
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(data))
}

// MergeEntry writes a ledger entry of a ticket in status, with jira_sync as the ticket tool's board
// --refresh last read its issue: in jiraStatus, checked at checked.
func (e *TicketEnv) MergeEntry(t *testing.T, key, status, jiraStatus string, checked time.Time) {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(e.Tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Ship it", "status": %q, "completed": null, "repos": {}, "sessions": {}, `+
		`"jira_sync": {"status": %q, "category": "indeterminate", "summary": "Ship it", "checked": %q}}`, key, status, jiraStatus, timex.RFC3339(checked)))
}

// The twg calls of a walk.
func MergeRead(key string) string {
	return "jira workitem get " + key + " --fields " + mergeFields + " -o json"
}
