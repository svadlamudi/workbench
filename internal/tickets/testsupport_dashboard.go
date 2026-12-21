package tickets

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// dashEnv is a synthetic Claude dir, ticket ledger and spaces dir, with the tmux panes, their screens
// (by pane id; another pane's cannot be read) and the process start times a test sets. screenReads
// lists the panes whose screen the dashboard read.
type dashEnv struct {
	root, sessions, projects, tickets, spaces string
	Srv                                       *serverpkg.Server `json:"-"`
	d                                         *dashboard
	panes                                     []board.TmuxPane
	screens                                   map[string]string
	screenReads                               []string
	starts                                    map[int]time.Time
}

func newDashEnv(t *testing.T) *dashEnv {
	t.Helper()
	root := t.TempDir()
	e := &dashEnv{root: root, sessions: filepath.Join(root, "claude", "sessions"),
		projects: filepath.Join(root, "claude", "projects"), spaces: filepath.Join(root, "ws")}
	for _, dir := range []string{e.sessions, e.projects, e.spaces} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.tickets = testkit.CopyTickets(t, e.spaces)
	e.Srv = &serverpkg.Server{Cfg: &configpkg.Config{TmuxSocket: "cbt-test", ClaudeSessionsDir: e.sessions, ClaudeProjectsDir: e.projects,
		TicketsDir: e.tickets, SpacesDir: e.spaces}, Projects: map[string]*serverpkg.Project{}}
	e.d = NewDashboard(e.Srv)
	e.d.panes = func(context.Context, string) ([]board.TmuxPane, error) { return slices.Clone(e.panes), nil }
	e.d.screen = func(_ context.Context, _, paneID string) (string, error) {
		e.screenReads = append(e.screenReads, paneID)
		if screen, ok := e.screens[paneID]; ok {
			return screen, nil
		}
		return "", errors.New("can't find pane: " + paneID)
	}
	e.d.hostTable = func(context.Context) (string, error) { return "", nil }
	e.d.started = func(_ context.Context, pids []int, _ time.Time) map[int]time.Time {
		out := map[int]time.Time{}
		for _, pid := range pids {
			if at, ok := e.starts[pid]; ok {
				out[pid] = at
			}
		}
		return out
	}
	return e
}

// transcript installs a fixture as the transcript of session id, last written at mtime.
func (e *dashEnv) transcript(t *testing.T, fixture, id string, mtime time.Time) {
	t.Helper()
	data, err := os.ReadFile(testkit.FixtureTranscript(fixture))
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteStamped(t, filepath.Join(e.projects, "-src-web", id+".jsonl"), string(data), mtime)
}

func (e *dashEnv) Build(days int) *DashPayload {
	e.d.Mu.Lock()
	defer e.d.Mu.Unlock()
	return e.d.Build(context.Background(), testkit.DashNow, days)
}

func (e *dashEnv) ws(key string) string { return filepath.Join(e.spaces, key) }

// profiled gives the env's server the example profile's settings and a ticket tool, tix: its dev env
// dev, whose files (dev.json, dev.lock) the ledger has, and its Jira workflow.
func (e *dashEnv) profiled(t *testing.T) *dashEnv {
	t.Helper()
	terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) {
		configpkg.WithExampleProfile(t, c)
		c.TicketCLI = filepath.Join(e.root, "bin", "tix")
	})
	return e
}

// DemoEnv fills the env: four live Claude processes, transcripts, hook state, two ticket spaces, two
// projects and the panes of the terminals' tmux server, for a server of the example profile (profiled).
func DemoEnv(t *testing.T) *dashEnv {
	t.Helper()
	e := newDashEnv(t)
	for _, dir := range []string{"DEMO-1/web", "DEMO-1/worker", "DEMO-3/worker", ".trash"} {
		if err := os.MkdirAll(filepath.Join(e.spaces, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	testkit.WriteFile(t, filepath.Join(e.spaces, "README.md"), "not a space")
	e.Srv.Projects["demo-1"] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: "demo-1", Name: "DEMO-1", Path: e.ws("DEMO-1"), Auto: true}, e.Srv)
	e.Srv.Projects["proj"] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: "proj", Name: "proj", Path: filepath.Join(e.root, "proj")}, e.Srv)

	ms := func(d time.Duration) int64 { return testkit.DashNow.Add(-d).UnixMilli() }
	pidA, startA := testkit.StartSleeper(t)
	pidB, startB := testkit.StartSleeper(t)
	pidC, startC := testkit.StartSleeper(t)
	shell, pidD, startD := testkit.StartShellChild(t)
	ledger.WriteProc(t, e.sessions, pidA, ledger.ClaudeProc{PID: pidA, SessionID: testkit.SidA, CWD: filepath.Join(e.root, "src", "web"),
		ProcStart: startA, Kind: "interactive", Name: "web-1", Status: terminal.ClaudeBusy, StatusUpdatedAt: ms(8 * time.Minute)})
	ledger.WriteProc(t, e.sessions, pidB, ledger.ClaudeProc{PID: pidB, SessionID: testkit.SidB, CWD: filepath.Join(e.root, "src", "web"),
		ProcStart: startB, Kind: "interactive", Name: "DEMO-1", Status: terminal.ClaudeWaiting, WaitingFor: "permission prompt",
		Tmux: "DEMO-1-claude:@1.%3", StatusUpdatedAt: ms(time.Minute)})
	ledger.WriteProc(t, e.sessions, pidC, ledger.ClaudeProc{PID: pidC, SessionID: testkit.SidC, CWD: filepath.Join(e.root, "proj", "sub"),
		ProcStart: startC, Kind: "bg", Status: terminal.ClaudeShell, Tmux: "gone:@9.%99", StatusUpdatedAt: ms(2 * time.Minute)})
	ledger.WriteProc(t, e.sessions, pidD, ledger.ClaudeProc{PID: pidD, SessionID: testkit.SidD, CWD: filepath.Join(e.root, "elsewhere"),
		ProcStart: startD, Kind: "interactive", Status: terminal.ClaudeIdle, StatusUpdatedAt: ms(29 * time.Minute)})
	testkit.WriteFile(t, filepath.Join(e.sessions, fmt.Sprintf("%d.0123abcd.key", pidA)), "key-file-secret")

	e.transcript(t, "ended.jsonl", testkit.SidA, testkit.DashNow.Add(-9*time.Minute))
	e.transcript(t, "asking.jsonl", testkit.SidB, testkit.DashNow.Add(-5*time.Minute))
	e.transcript(t, "interrupted.jsonl", testkit.SidD, testkit.DashNow.Add(-30*time.Minute))
	e.transcript(t, "tool-pending.jsonl", testkit.SidE, testkit.DashNow.Add(-20*time.Minute))
	e.transcript(t, "parallel.jsonl", testkit.SidG, testkit.DashNow.Add(-26*time.Hour))
	e.transcript(t, "responding.jsonl", testkit.SidK, testkit.DashNow.Add(-100*time.Hour))

	state := filepath.Join(e.tickets, ".state")
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-1", "passed"), "aaa\n", testkit.DashNow.Add(-3*time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-1", "blocked"), "bbb\n", testkit.DashNow.Add(-time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-1", "blocked.reason"), "DEMO-1 worktree checks failed:\n\n## [web] lint\n- web/a.ts:3 hoist the literal\n", testkit.DashNow.Add(-time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-3", "blocked"), "ccc\n", testkit.DashNow.Add(-26*time.Hour)) // a merged ticket's history

	sec := func(d time.Duration) int64 { return testkit.DashNow.Add(-d).Unix() }
	exit1 := 1
	e.panes = []board.TmuxPane{
		{Socket: "cbt-test", Session: "DEMO-1-claude", PaneID: "%3", Kind: "claude", Role: "ticket", Ticket: "DEMO-1",
			Workspace: e.ws("DEMO-1"), ClaudeSession: testkit.SidB, Command: "claude", Title: "✳ DEMO-1", Activity: sec(time.Minute), Active: true},
		{Socket: "cbt-test", Session: "DEMO-3-claude", PaneID: "%4", Kind: "claude", Role: "ticket", Ticket: "DEMO-3",
			Workspace: e.ws("DEMO-3"), ClaudeSession: testkit.SidE, Command: "claude", Dead: true, DeadStatus: &exit1, DeadTime: sec(10 * time.Minute), Active: true},
		{Socket: "cbt-test", Session: "NEW-9-claude", PaneID: "%5", Kind: "claude", Role: "ticket", Ticket: "NEW-9",
			Workspace: e.ws("NEW-9"), ClaudeSession: testkit.SidF, Command: "sh", Created: sec(2 * time.Second), Active: true},
		{Socket: "cbt-test", Session: "demo-1-sh-1", PaneID: "%6", Kind: "shell", Role: "adhoc", Workspace: e.ws("DEMO-1"),
			Command: "sh", Activity: sec(10 * time.Minute), Active: true},
		{Socket: "cbt-test", Session: "demo-1-sh-1", PaneID: "%9", Kind: "shell", Role: "adhoc", Workspace: e.ws("DEMO-1"), Command: "vim"},
		{Socket: "cbt-test", Session: "demo-1-codex-1", PaneID: "%7", Kind: "codex", Role: "adhoc", Workspace: e.ws("DEMO-1"),
			Command: "codex", Activity: sec(time.Second)},
		{Socket: "cbt-test", Session: "adhoc-sh-1", PaneID: "%8", Kind: "shell", PanePID: shell, Command: "sh", Active: true},
	}
	return e.profiled(t)
}
