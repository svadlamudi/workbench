//go:build darwin || linux

package main

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

// stackSpaces is a spaces_dir holding ACME-12's space and its stack's group G2 with an api worktree,
// and BETA-3-stack, a stack whose ticket has no space.
func stackSpaces(t *testing.T) (spaces, parent, group string) {
	t.Helper()
	spaces = filepath.Join(realTempDir(t), "ws")
	parent, group = filepath.Join(spaces, "ACME-12"), filepath.Join(spaces, "ACME-12-stack", "G2")
	mkDirs(t, parent, filepath.Join(spaces, "BETA-3-stack", "G1", "api"))
	mkStackRepo(t, filepath.Join(group, "api"), false)
	return spaces, parent, group
}

func TestStackTicketPath(t *testing.T) {
	spaces, parent, group := stackSpaces(t)
	for path, want := range map[string]string{
		group:                                       parent,
		filepath.Join(group, "api", "main.go"):      parent,
		filepath.Join(spaces, "ACME-12-stack"):      parent,
		filepath.Join(spaces, "ACME-12-stack", "x"): parent,
		parent:                       parent,
		filepath.Join(parent, "api"): filepath.Join(parent, "api"),
		filepath.Join(spaces, "BETA-3-stack", "G1"): filepath.Join(spaces, "BETA-3-stack", "G1"),
		filepath.Join(spaces, "BETA-3-stack"):       filepath.Join(spaces, "BETA-3-stack"),
		"/elsewhere/ACME-12-stack/G2":               "/elsewhere/ACME-12-stack/G2",
		"ACME-12-stack/G2":                          "ACME-12-stack/G2",
	} {
		if got := stackTicketPath(spaces, path); got != want {
			t.Errorf("stackTicketPath(%s) = %s, want %s", path, got, want)
		}
	}
}

// A stack group's sessions, prompts and live processes are its ticket's, as its space's are.
func TestStackGroupIsItsTicketsSpace(t *testing.T) {
	spaces, parent, group := stackSpaces(t)
	s := serverWith(&config{SpacesDir: spaces})
	s.projects["acme-12-stack-g2"] = &project{cfg: &projectConfig{ID: "acme-12-stack-g2", Path: group}}
	s.projects["beta-3-stack"] = &project{cfg: &projectConfig{ID: "beta-3-stack", Path: filepath.Join(spaces, "BETA-3-stack")}}
	tm := &terminals{s: s}
	for _, tc := range []struct{ workspace, base, ticket string }{
		{group, "ACME-12", "ACME-12"},
		{filepath.Join(group, "api"), "ACME-12", "ACME-12"},
		{parent, "ACME-12", "ACME-12"},
		{filepath.Join(spaces, "BETA-3-stack"), "BETA-3-stack", "BETA-3-stack"},
	} {
		if base, ticket := tm.sessionBase(tc.workspace); base != tc.base || ticket != tc.ticket {
			t.Errorf("sessionBase(%s) = %q, %q; want %q, %q", tc.workspace, base, ticket, tc.base, tc.ticket)
		}
	}

	b := &dashBuild{spacesDir: spaces, known: map[string]bool{"ACME-12": true, "BETA-3": true}}
	for cwd, want := range map[string]string{
		filepath.Join(group, "api"): "ACME-12", group: "ACME-12", filepath.Join(spaces, "BETA-3-stack", "G1", "api"): "",
	} {
		if key, _ := b.ticketOf(&dashSession{CWD: cwd}); key != want {
			t.Errorf("the board's ticket of %s: %q, want %q", cwd, key, want)
		}
	}

	for path, want := range map[string]string{group: "ACME-12", filepath.Join(group, "api"): "ACME-12", filepath.Join(spaces, "BETA-3-stack", "G1"): ""} {
		if got := journalSpaceKey(path, spaces); got != want {
			t.Errorf("journalSpaceKey(%s) = %q, want %q", path, got, want)
		}
		if got := todayPromptKey(todayPrompt{project: path}, spaces, nil); got != want {
			t.Errorf("todayPromptKey(%s) = %q, want %q", path, got, want)
		}
	}

	live := liveTicketsOf([]claudeProc{{SessionID: "s1", CWD: filepath.Join(group, "api")}}, nil, nil, spaces, "")
	if !live["ACME-12"] || live["ACME-12-stack"] || len(live) != 1 {
		t.Errorf("live tickets: %v", live)
	}
}

// A review of a stack group is its ticket's: its rounds go to the ticket and its feedback files are
// named by its key, and the Today page counts its rounds as the ticket's.
func TestStackGroupReviewIsItsTickets(t *testing.T) {
	e := newReviewEnv(t)
	group := filepath.Join(e.spaces, "DEMO-7-stack", "G2")
	mkStackRepo(t, filepath.Join(group, "web"), false)
	if tk, ok, _, err := e.rv.ticketOf(group); !ok || err != nil || tk.Key != "DEMO-7" {
		t.Errorf("the group's ticket: %+v %v %v", tk, ok, err)
	}
	if tk, ok, _, _ := e.rv.ticketOf(filepath.Join(e.spaces, "DEMO-7-stack")); !ok || tk.Key != "DEMO-7" {
		t.Errorf("the stack's ticket: %+v %v", tk, ok)
	}
	if tk, ok, _, _ := e.rv.ticketOf(e.proj); ok {
		t.Errorf("a project of no ticket: %+v", tk)
	}
	for ws, want := range map[string]string{group: "DEMO-7", e.ws: "DEMO-7", e.proj: "proj"} {
		if got := e.rv.feedbackStem(ws); got != want {
			t.Errorf("feedbackStem(%s) = %q, want %q", ws, got, want)
		}
	}

	dir := filepath.Join(e.root, "reviews-today")
	data, _ := json.Marshal(review{Workspace: group, Rounds: []reviewRound{{N: 1}}})
	writeFile(t, filepath.Join(dir, strings.Repeat("a", 64)+".json"), string(data))
	rounds, why := newTodayDigester(e.srv).readRounds(dir, e.spaces)
	if why != "" || len(rounds) != 1 || rounds[0].key != "DEMO-7" {
		t.Errorf("the Today page's rounds: %+v %q", rounds, why)
	}
}
