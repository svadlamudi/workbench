//go:build darwin || linux

package today

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/ledger"
	reviewpkg "github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickets"
)

// A stack group's sessions, prompts and live processes are its ticket's, as its space's are.
func TestStackGroupIsItsTicketsSpace(t *testing.T) {
	spaces, parent, group := testkit.StackSpaces(t)
	s := server.ServerWith(&configpkg.Config{SpacesDir: spaces})
	s.Projects["acme-12-stack-g2"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "acme-12-stack-g2", Path: group}}
	s.Projects["beta-3-stack"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "beta-3-stack", Path: filepath.Join(spaces, "BETA-3-stack")}}
	tm := &terminal.Terminals{S: s}
	for _, tc := range []struct{ workspace, base, ticket string }{
		{group, "ACME-12", "ACME-12"},
		{filepath.Join(group, "api"), "ACME-12", "ACME-12"},
		{parent, "ACME-12", "ACME-12"},
		{filepath.Join(spaces, "BETA-3-stack"), "BETA-3-stack", "BETA-3-stack"},
	} {
		if base, ticket := tm.SessionBase(tc.workspace); base != tc.base || ticket != tc.ticket {
			t.Errorf("sessionBase(%s) = %q, %q; want %q, %q", tc.workspace, base, ticket, tc.base, tc.ticket)
		}
	}

	b := &tickets.DashBuild{SpacesDir: spaces, Known: map[string]bool{"ACME-12": true, "BETA-3": true}}
	for cwd, want := range map[string]string{
		filepath.Join(group, "api"): "ACME-12", group: "ACME-12", filepath.Join(spaces, "BETA-3-stack", "G1", "api"): "",
	} {
		if key, _ := b.TicketOf(&board.DashSession{CWD: cwd}); key != want {
			t.Errorf("the board's ticket of %s: %q, want %q", cwd, key, want)
		}
	}

	for path, want := range map[string]string{group: "ACME-12", filepath.Join(group, "api"): "ACME-12", filepath.Join(spaces, "BETA-3-stack", "G1"): ""} {
		if got := journalpkg.JournalSpaceKey(path, spaces); got != want {
			t.Errorf("journalSpaceKey(%s) = %q, want %q", path, got, want)
		}
		if got := todayPromptKey(todayPrompt{project: path}, spaces, nil); got != want {
			t.Errorf("todayPromptKey(%s) = %q, want %q", path, got, want)
		}
	}

	live := ledger.LiveTicketsOf([]ledger.ClaudeProc{{SessionID: "s1", CWD: filepath.Join(group, "api")}}, nil, nil, spaces, "")
	if !live["ACME-12"] || live["ACME-12-stack"] || len(live) != 1 {
		t.Errorf("live tickets: %v", live)
	}
}

// A review of a stack group is its ticket's: its rounds go to the ticket and its feedback files are
// named by its key, and the Today page counts its rounds as the ticket's.
func TestStackGroupReviewIsItsTickets(t *testing.T) {
	e := reviewpkg.NewReviewEnv(t)
	group := filepath.Join(e.Spaces, "DEMO-7-stack", "G2")
	testkit.MkStackRepo(t, filepath.Join(group, "web"), false)
	if tk, ok, _, err := e.Rv.TicketOf(group); !ok || err != nil || tk.Key != "DEMO-7" {
		t.Errorf("the group's ticket: %+v %v %v", tk, ok, err)
	}
	if tk, ok, _, _ := e.Rv.TicketOf(filepath.Join(e.Spaces, "DEMO-7-stack")); !ok || tk.Key != "DEMO-7" {
		t.Errorf("the stack's ticket: %+v %v", tk, ok)
	}
	if tk, ok, _, _ := e.Rv.TicketOf(e.Proj); ok {
		t.Errorf("a project of no ticket: %+v", tk)
	}
	for ws, want := range map[string]string{group: "DEMO-7", e.WS: "DEMO-7", e.Proj: "proj"} {
		if got := e.Rv.FeedbackStem(ws); got != want {
			t.Errorf("feedbackStem(%s) = %q, want %q", ws, got, want)
		}
	}

	dir := filepath.Join(e.Root, "reviews-today")
	data, _ := json.Marshal(reviewpkg.Review{Workspace: group, Rounds: []reviewpkg.ReviewRound{{N: 1}}})
	testkit.WriteFile(t, filepath.Join(dir, strings.Repeat("a", 64)+".json"), string(data))
	rounds, why := NewTodayDigester(e.Srv).readRounds(dir, e.Spaces)
	if why != "" || len(rounds) != 1 || rounds[0].key != "DEMO-7" {
		t.Errorf("the Today page's rounds: %+v %q", rounds, why)
	}
}
