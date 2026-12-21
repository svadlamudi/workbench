//go:build darwin || linux

package tickets

import (
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
)

// NewJiraMergeEnv is a close-out env (StandInCloseOut as the ticket CLI, a private tmux server) whose
// twg is StandInWorkflow, logging to twgLog, with a config file whose directory keeps the journal and
// the merge notes in a file of the env's cache. `ticket board --refresh` leaves the ledger's Jira
// statuses as they are: ReadsJira stands in for its read of Jira.
func NewJiraMergeEnv(t *testing.T) (e *jira.TicketEnv, twgLog string) {
	t.Helper()
	e, _ = jira.NewCloseOutEnv(t)
	twgLog = filepath.Join(e.Root, "twg.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), config.StandInWorkflow, "@LOG@", twgLog, "@TMP@", e.Root)
	e.Srv.Cfg.TwgCLI, e.Srv.Cfg.JiraWorkflow = "twg", config.ExampleFlow.Config()
	terminal.SetConfig(t, e.Srv, func(c *config.Config) { c.Path = filepath.Join(e.Root, "cfg", "config.json") })
	jira.JiraOpsOf(e.Srv).AutoFetch = false
	TicketOpsOf(e.Srv).Merges.Path = filepath.Join(e.Root, "cache", mergeNotesFile)
	return e, twgLog
}

// untimedNotes is the env's merge notes, their times left out.
func TicketEnvUntimedNotes(e *jira.TicketEnv) map[string]config.MergeNote {
	notes := TicketOpsOf(e.Srv).Merges.All()
	for key, n := range notes {
		n.At = ""
		notes[key] = n
	}
	return notes
}
