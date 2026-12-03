//go:build darwin || linux

package jira

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// NewEpicEnv is a ticket env whose twg is StandInEpicTwg, and whose ledger has, beside T-1 to T-5,
// DEMO-30, a story of the epic DEMO-1, DEMO-31, a sub-task of DEMO-1's story DEMO-32, DEMO-40, of the
// epic DEMO-9 by its Epic Link, and nt-notes, a no-ticket item, its Jira settings the example
// profile's (exampleJira). Its To Do lane holds DEMO-11, a story of DEMO-1, DEMO-13, another sub-task
// of DEMO-32, DEMO-2, an epic, and DEMO-12. The To Do lane and the epics are cached under its root,
// and fetched only when a test asks.
func NewEpicEnv(t *testing.T) (e *TicketEnv, twgLog string) {
	t.Helper()
	e = NewTicketEnv(t)
	e.exampleJira()
	data, err := filepath.Abs(filepath.Join("testdata", "jira", "epics"))
	if err != nil {
		t.Fatal(err)
	}
	twgLog = filepath.Join(e.Root, "twg.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), testkit.StandInEpicTwg, "@DATA@", data, "@LOG@", twgLog, "@TMP@", e.Root, "@TODO@", e.Srv.Cfg.EffectiveJiraTodoJQL())
	e.Srv.Cfg.TwgCLI = "twg"
	JiraOpsOf(e.Srv).AutoFetch = false
	JiraOpsOf(e.Srv).CachePath, JiraOpsOf(e.Srv).TreePath = filepath.Join(e.Root, "cache", "todo.json"), filepath.Join(e.Root, "cache", "epics.json")
	for key, status := range map[string]string{"DEMO-30": "implementing", "DEMO-31": "research", "DEMO-40": "in-review", "nt-notes": "parked"} {
		testkit.WriteFile(t, filepath.Join(e.Tickets, key+".json"), fmt.Sprintf(`{"key": %q, "status": %q, "updated": "2026-10-15T09:00:00Z"}`, key, status))
	}
	return e, twgLog
}

// FixtureIssues reads issues of testdata/jira/epics as a get of them prints them.
func FixtureIssues(t *testing.T, keys ...string) []TwgIssue {
	t.Helper()
	var parts []string
	for _, k := range keys {
		data, err := os.ReadFile(filepath.Join("testdata", "jira", "epics", "issue-"+k+".json"))
		if err != nil {
			t.Fatal(err)
		}
		parts = append(parts, string(data))
	}
	found, err := TwgIssues([]byte(`{"data":[` + strings.Join(parts, ",") + `]}`))
	if err != nil || len(found) != len(keys) {
		t.Fatalf("%v: %d issues, %v", keys, len(found), err)
	}
	return found
}
