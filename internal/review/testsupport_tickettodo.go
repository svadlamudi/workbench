//go:build darwin || linux

package review

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// todoEnv is a ticket env for POST /api/tickets/todo: no fixture tickets, StandInTodo as the ticket
// CLI, StandInTwg as twg, the example profile's Jira workflow, the terminals a private tmux server, a
// docs_dir, and a config file whose directory keeps the journal and the reviews.
type todoEnv struct {
	*jira.TicketEnv
	Tc     *terminal.TmuxCtl `json:"-"`
	TwgLog string            `json:"-"`
	Rv     *Reviews          `json:"-"`
}

func NewTodoEnv(t *testing.T) *todoEnv {
	t.Helper()
	e, twgLog := jira.NewJiraEnv(t)
	for _, key := range []string{"T-1", "T-2", "T-3", "T-4", "T-5"} {
		if err := os.Remove(filepath.Join(e.Tickets, key+".json")); err != nil {
			t.Fatal(err)
		}
	}
	textx.WriteScript(t, e.Srv.Cfg.TicketCLI, testkit.StandInTodo, "@DIR@", e.Tickets, "@LOG@", e.CLILog, "@SPACES@", e.Spaces)
	tc := terminal.StartTestTmux(t)
	e.O.Term = &terminal.Terminals{S: e.Srv, Tmux: tc, Shell: testkit.TestShell(t), Host: "test-host"}
	e.O.Now = func() time.Time { return testkit.TodoNow }
	e.Srv.Cfg.JiraWorkflow = config.ExampleJiraWorkflow(t)
	e.Srv.Cfg.DocsDir = filepath.Join(e.Root, "docs")
	if err := os.MkdirAll(e.Srv.Cfg.DocsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	terminal.SetConfig(t, e.Srv, func(c *config.Config) { c.Path = filepath.Join(e.Root, "cfg", "config.json") })
	rv := server.ReviewsOf(e.Srv).(*Reviews)
	rv.Dir = filepath.Join(e.Root, "cfg", "reviews")
	return &todoEnv{TicketEnv: e, Tc: tc, TwgLog: twgLog, Rv: rv}
}

// Reopened is the status StandInTwg has an issue in that is not in progress, the one an issue goes
// back to.
func (e *todoEnv) Reopened(t *testing.T) string {
	t.Helper()
	issue, err := jira.JiraOpsOf(e.Srv).GetIssue(context.Background(), "DEMO-13", "status")
	if err != nil {
		t.Fatal(err)
	}
	return issue.Status.Label()
}

// Entry writes a ledger entry of the status and the repos (a JSON object).
func (e *todoEnv) Entry(t *testing.T, key, status, repos string) {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(e.Tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Fix it", "status": %q, "completed": null, "repos": %s, "sessions": {}}`,
		key, status, repos))
}

// Space makes the ticket's space with a worktree in it, as its session would have.
func (e *todoEnv) Space(t *testing.T, key string) string {
	t.Helper()
	dir := filepath.Join(e.Spaces, key)
	testkit.WriteFile(t, filepath.Join(dir, "web", "README"), "x\n")
	return dir
}

// Shell starts a terminal of the ticket, a shell at its prompt or running argv, and waits until tmux
// sees command running in it.
func (e *todoEnv) Shell(t *testing.T, name, key, command string, argv ...string) {
	t.Helper()
	if len(argv) == 0 {
		argv = testkit.TestShell(t)
	}
	e.Terminal(t, e.Tc, name, key, keys.SessionShell, argv...)
	if !testkit.Eventually(10*time.Second, func() bool {
		out, _ := e.Tc.Run([]string{"display-message", "-p", "-t", terminal.TargetPane(name), "#{pane_current_command}"})
		return strings.TrimSpace(out) == command
	}) {
		t.Fatalf("%s never ran %s", name, command)
	}
}

// Review keeps a review of the workspace, with a round queued to reach its agent.
func (e *todoEnv) Review(t *testing.T, ws string) {
	t.Helper()
	e.Rv.Mu.Lock()
	defer e.Rv.Mu.Unlock()
	r := e.Rv.Fresh(ws)
	r.Comments = []ReviewComment{{ID: "c1", File: "web/README", Side: github.SideNew, Start: 1, End: 1, Anchor: "x", Body: "why?", Status: ReviewSubmitted, Round: 1}}
	r.Rounds = []ReviewRound{{N: 1, Verdict: journalpkg.VerdictChanges, Submitted: testkit.TodoNow, Comments: []string{"c1"}, QueuedAt: testkit.TodoNow}}
	r.Round = 2
	if err := e.Rv.Put(r); err != nil {
		t.Fatal(err)
	}
	e.Rv.Queued[ws], e.Rv.retryAt[ws] = true, testkit.TodoNow.Add(time.Minute)
}

// Forgotten reports whether the workspace's review is gone, from its file and from memory.
func (e *todoEnv) Forgotten(ws string) bool {
	_, err := os.Stat(e.Rv.File(ws))
	e.Rv.Mu.Lock()
	defer e.Rv.Mu.Unlock()
	_, kept := e.Rv.byWS[ws]
	return os.IsNotExist(err) && !kept && !e.Rv.Queued[ws] && e.Rv.retryAt[ws].IsZero()
}

// Journal is the lines the journal holds, as written.
func (e *todoEnv) Journal(t *testing.T) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(e.Root, "cfg", journalpkg.JournalDirName, testkit.TodoNow.Format("2006-01")+".jsonl"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return strings.Fields(string(data))
}

func (e *todoEnv) CLICalls(t *testing.T) []string {
	return testkit.Joined(testkit.Invocations(t, e.CLILog))
}
func (e *todoEnv) TwgCalls(t *testing.T) []string {
	return testkit.Joined(testkit.Invocations(t, e.TwgLog))
}
