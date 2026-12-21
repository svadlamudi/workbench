//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/askspace"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// cleanupSpacesEnv is an ask space env whose ticket routes run terminals on a test tmux, with two PR
// spaces of widget: pr-widget-5 with an idle shell opened for it, and pr-widget-6 with a shell at work
// (sleep) in it.
func cleanupSpacesEnv(t *testing.T) (*askspace.AskspaceEnv, *terminal.TmuxCtl, string, string) {
	t.Helper()
	e := askspace.NewAskspaceEnv(t)
	tool := tickettool.TicketToolOf(e.Srv)
	o := newTicketOps(e.Srv)
	o.Login, o.Env, o.SrcDir = tool.Login, tool.Env, tool.SrcDir
	tickettool.TicketsBySrv.Store(e.Srv, o)
	tc := terminal.StartTestTmux(t)
	e.As.Ops().Term = &terminal.Terminals{S: e.Srv, Tmux: tc, Shell: testkit.TestShell(t), Host: "test-host"}
	work, _ := e.Repo(t, "widget", "main")
	var paths []string
	for _, n := range []int{5, 6} {
		head := git.AskspaceCommitFile(t, work, "x"+strconv.Itoa(n)+".go", "package main\n")
		e.Push(t, "widget", work, head, "refs/pull/"+strconv.Itoa(n)+"/head")
		paths = append(paths, askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": e.PR(t, "widget", n, "X", "main", head)})).Path)
	}
	spaceTerminal(t, tc, "pr-5-sh", paths[0], e.Root, testkit.TestShell(t)...)
	spaceTerminal(t, tc, "pr-6-sh", paths[1], paths[1], testkit.Sleeper...)
	if !testkit.Eventually(5*time.Second, func() bool {
		return terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane("pr-6-sh"), "#{pane_current_command}") == "sleep"
	}) {
		t.Fatal("pr-6-sh does not run sleep")
	}
	return e, tc, paths[0], paths[1]
}

// spaceTerminal starts a terminal opened for the workspace space, its shell started in dir.
func spaceTerminal(t *testing.T, tc *terminal.TmuxCtl, name, space, dir string, argv ...string) {
	t.Helper()
	tags := [][2]string{{"@cb_kind", keys.SessionShell}, {"@cb_workspace", space}}
	if err := tc.NewSession(terminal.NewSessionCmd{Name: name, Dir: dir, Cols: 80, Rows: 24, Argv: argv, Tags: tags, KeepDead: true}); err != nil {
		t.Fatal(err)
	}
}

func tmuxHas(t *testing.T, tc *terminal.TmuxCtl, name string) bool {
	t.Helper()
	_, err := tc.Run([]string{"has-session", "-t", terminal.TargetSession(name)})
	return err == nil
}

// A dry run says of each space whether it can be cleaned up and, if not, why, which terminals go and
// which worktrees, changing nothing: a space with a terminal at work, a path that is no ask space,
// and the main space are left alone.
func TestAskspaceCleanupDryRun(t *testing.T) {
	t.Parallel()
	e, tc, idle, busy := cleanupSpacesEnv(t)
	askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget"}}))
	main := filepath.Join(e.Spaces, "main")
	lines := e.CleanupSpaces(t, map[string]any{"paths": []string{idle, busy, e.Root, main, idle}, "dryRun": true})
	if len(lines) != 4 {
		t.Fatalf("lines %+v", lines)
	}
	if l := lines[0]; !l.OK || !slices.Equal(l.Sessions, []string{"pr-5-sh"}) || !slices.Equal(l.Trees, []string{"widget"}) || len(l.Killed) != 0 {
		t.Errorf("the idle space: %+v", l)
	}
	if l := lines[1]; l.OK || !strings.Contains(l.Reason, "pr-6-sh") || !slices.Equal(l.Sessions, []string{"pr-6-sh"}) {
		t.Errorf("the space at work: %+v", l)
	}
	if l := lines[2]; l.OK || !strings.HasSuffix(l.Reason, "is no ask space") {
		t.Errorf("no space: %+v", l)
	}
	if l := lines[3]; l.OK || l.Reason != "main is no review or PR space" {
		t.Errorf("the main space: %+v", l)
	}
	for _, p := range []string{idle, busy, main} {
		if _, err := os.Stat(filepath.Join(p, "widget")); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	for _, name := range []string{"pr-5-sh", "pr-6-sh"} {
		if !tmuxHas(t, tc, name) {
			t.Errorf("%s killed", name)
		}
	}
}

// A run kills an idle space's terminals and removes it, worktrees and folder, with the .claude its
// sessions left; a space with a terminal at work stays whole, saying why, and so does one with a
// worktree that would lose something, forceable, until the request forces it.
func TestAskspaceCleanupRun(t *testing.T) {
	t.Parallel()
	e, tc, idle, busy := cleanupSpacesEnv(t)
	testkit.WriteFile(t, filepath.Join(idle, ".claude", "scheduled_tasks.lock"), "{}")
	testkit.WriteFile(t, filepath.Join(idle, ".DS_Store"), "")
	lines := e.CleanupSpaces(t, map[string]any{"paths": []string{idle, busy}})
	if len(lines) != 2 {
		t.Fatalf("lines %+v", lines)
	}
	if l := lines[0]; !l.OK || !slices.Equal(l.Killed, []string{"pr-5-sh"}) || !slices.Equal(l.Trees, []string{"widget"}) {
		t.Errorf("the idle space: %+v", l)
	}
	if _, err := os.Lstat(idle); !os.IsNotExist(err) {
		t.Errorf("%s stays: %v", idle, err)
	}
	if tmuxHas(t, tc, "pr-5-sh") {
		t.Error("pr-5-sh runs on")
	}
	if l := lines[1]; l.OK || len(l.Killed) != 0 {
		t.Errorf("the space at work: %+v", l)
	}
	if !tmuxHas(t, tc, "pr-6-sh") {
		t.Error("pr-6-sh killed")
	}

	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("pr-6-sh"))
	testkit.WriteFile(t, filepath.Join(busy, "widget", "x6.go"), "package main // changed\n")
	l := e.CleanupSpaces(t, map[string]any{"paths": []string{busy}})[0]
	if l.OK || !l.Forceable || l.Reason != "widget has uncommitted changes: Force removes them too" || !slices.Equal(l.Trees, []string{"widget"}) {
		t.Errorf("a dirty worktree: %+v", l)
	}
	if _, err := os.Stat(filepath.Join(busy, "widget", "x6.go")); err != nil {
		t.Error(err)
	}
	testkit.WriteFile(t, filepath.Join(busy, "notes.txt"), "mine")
	if l := e.CleanupSpaces(t, map[string]any{"paths": []string{busy}, "force": []string{busy}})[0]; !l.OK {
		t.Errorf("forced: %+v", l)
	}
	if _, err := os.Lstat(busy); !os.IsNotExist(err) {
		t.Errorf("%s stays forced: %v", busy, err)
	}
}

// Force never cleans up a space at work: its terminal's work is no worktree's to lose.
func TestAskspaceCleanupForceLeavesWork(t *testing.T) {
	t.Parallel()
	e, tc, _, busy := cleanupSpacesEnv(t)
	l := e.CleanupSpaces(t, map[string]any{"paths": []string{busy}, "force": []string{busy}})[0]
	if l.OK || l.Forceable || !strings.Contains(l.Reason, "pr-6-sh") {
		t.Errorf("the space at work, forced: %+v", l)
	}
	if !tmuxHas(t, tc, "pr-6-sh") {
		t.Error("pr-6-sh killed")
	}
	if _, err := os.Stat(filepath.Join(busy, "widget")); err != nil {
		t.Error(err)
	}
}

// removalPlan is the dry run of POST /api/askspaces/remove for the space at path.
func removalPlan(t *testing.T, e *askspace.AskspaceEnv, path string) map[string]any {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/askspaces/remove", map[string]any{"path": path, "dryRun": true})
	if rec.Code != 200 {
		t.Fatalf("plan: %d %s", rec.Code, rec.Body)
	}
	var plan map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &plan); err != nil {
		t.Fatal(err)
	}
	return plan
}

// The dialog's clean up shares the preflight: its dry run names the terminals that end and the one at
// work, removing nothing.
func TestAskspaceRemovePlanNamesTerminals(t *testing.T) {
	t.Parallel()
	e, tc, idle, busy := cleanupSpacesEnv(t)
	if p := removalPlan(t, e, idle); p["atWork"] != nil || len(p["sessions"].([]any)) != 1 || p["sessions"].([]any)[0] != "pr-5-sh" {
		t.Errorf("the idle space: %+v", p)
	}
	p := removalPlan(t, e, busy)
	if why, _ := p["atWork"].(string); !strings.Contains(why, "pr-6-sh") {
		t.Errorf("the space at work: %+v", p)
	}
	for _, path := range []string{idle, busy} {
		if _, err := os.Stat(filepath.Join(path, "widget")); err != nil {
			t.Error(err)
		}
	}
	if !tmuxHas(t, tc, "pr-5-sh") || !tmuxHas(t, tc, "pr-6-sh") {
		t.Error("a dry run killed a terminal")
	}
}

// Removing a space ends its idle terminal with it; one at work holds the space back, named, until
// Force, which ends the terminal before the folder goes, so no session is left in a removed folder.
func TestAskspaceRemoveEndsTerminals(t *testing.T) {
	t.Parallel()
	e, tc, idle, busy := cleanupSpacesEnv(t)
	if rec := e.Remove(t, idle, false); rec.Code != 200 {
		t.Fatalf("the idle space: %d %s", rec.Code, rec.Body)
	}
	if tmuxHas(t, tc, "pr-5-sh") {
		t.Error("pr-5-sh runs on in a removed folder")
	}
	rec := e.Remove(t, busy, false)
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), "pr-6-sh") || !strings.Contains(rec.Body.String(), `"atWork":true`) {
		t.Fatalf("the space at work: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(busy, "widget")); err != nil || !tmuxHas(t, tc, "pr-6-sh") {
		t.Errorf("a refused remove changed the space: %v", err)
	}
	if rec := e.Remove(t, busy, true); rec.Code != 200 || !strings.Contains(rec.Body.String(), "pr-6-sh") {
		t.Fatalf("forced: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Lstat(busy); !os.IsNotExist(err) {
		t.Errorf("%s stays forced: %v", busy, err)
	}
	if tmuxHas(t, tc, "pr-6-sh") {
		t.Error("pr-6-sh runs on in a removed folder")
	}
}
