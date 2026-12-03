//go:build darwin || linux

package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// cleanupSpacesEnv is an ask space env whose ticket routes run terminals on a test tmux, with two PR
// spaces of widget: pr-widget-5 with an idle shell opened for it, and pr-widget-6 with a shell at work
// (sleep) in it.
func cleanupSpacesEnv(t *testing.T) (*askspaceEnv, *tmuxCtl, string, string) {
	t.Helper()
	e := newAskspaceEnv(t)
	tool := ticketToolOf(e.srv)
	o := newTicketOps(e.srv)
	o.login, o.env, o.srcDir = tool.login, tool.env, tool.srcDir
	ticketsBySrv.Store(e.srv, o)
	tc := startTestTmux(t)
	e.as.ops().term = &terminals{s: e.srv, tmux: tc, shell: testShell(t), host: "test-host"}
	work, _ := e.repo(t, "widget", "main")
	var paths []string
	for _, n := range []int{5, 6} {
		head := askspaceCommitFile(t, work, "x"+strconv.Itoa(n)+".go", "package main\n")
		e.push(t, "widget", work, head, "refs/pull/"+strconv.Itoa(n)+"/head")
		paths = append(paths, askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": e.pr(t, "widget", n, "X", "main", head)})).Path)
	}
	spaceTerminal(t, tc, "pr-5-sh", paths[0], e.root, testShell(t)...)
	spaceTerminal(t, tc, "pr-6-sh", paths[1], paths[1], sleeper...)
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("pr-6-sh"), "#{pane_current_command}") == "sleep"
	}) {
		t.Fatal("pr-6-sh does not run sleep")
	}
	return e, tc, paths[0], paths[1]
}

// spaceTerminal starts a terminal opened for the workspace space, its shell started in dir.
func spaceTerminal(t *testing.T, tc *tmuxCtl, name, space, dir string, argv ...string) {
	t.Helper()
	tags := [][2]string{{"@cb_kind", sessionShell}, {"@cb_workspace", space}}
	if err := tc.newSession(newSessionCmd{name: name, dir: dir, cols: 80, rows: 24, argv: argv, tags: tags, keepDead: true}); err != nil {
		t.Fatal(err)
	}
}

// cleanupSpaces posts to POST /api/askspaces/cleanup and reads the lines of its answer.
func (e *askspaceEnv) cleanupSpaces(t *testing.T, body map[string]any) []askspaceCleanupLine {
	t.Helper()
	rec := call(t, e.mux, "POST", "/api/askspaces/cleanup", body)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/x-ndjson" {
		t.Fatalf("cleanup: %d %s", rec.Code, rec.Body)
	}
	var lines []askspaceCleanupLine
	for dec := json.NewDecoder(rec.Body); dec.More(); {
		var line askspaceCleanupLine
		if err := dec.Decode(&line); err != nil {
			t.Fatal(err)
		}
		lines = append(lines, line)
	}
	return lines
}

func tmuxHas(t *testing.T, tc *tmuxCtl, name string) bool {
	t.Helper()
	_, err := tc.run([]string{"has-session", "-t", targetSession(name)})
	return err == nil
}

// A dry run says of each space whether it can be cleaned up and, if not, why, which terminals go and
// which worktrees, changing nothing: a space with a terminal at work, a path that is no ask space,
// and the main space are left alone.
func TestAskspaceCleanupDryRun(t *testing.T) {
	e, tc, idle, busy := cleanupSpacesEnv(t)
	askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "main", "repos": []string{"widget"}}))
	main := filepath.Join(e.spaces, "main")
	lines := e.cleanupSpaces(t, map[string]any{"paths": []string{idle, busy, e.root, main, idle}, "dryRun": true})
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
	e, tc, idle, busy := cleanupSpacesEnv(t)
	writeFile(t, filepath.Join(idle, ".claude", "scheduled_tasks.lock"), "{}")
	writeFile(t, filepath.Join(idle, ".DS_Store"), "")
	lines := e.cleanupSpaces(t, map[string]any{"paths": []string{idle, busy}})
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

	mustTmux(t, tc, "kill-session", "-t", targetSession("pr-6-sh"))
	writeFile(t, filepath.Join(busy, "widget", "x6.go"), "package main // changed\n")
	l := e.cleanupSpaces(t, map[string]any{"paths": []string{busy}})[0]
	if l.OK || !l.Forceable || l.Reason != "widget has uncommitted changes: Force removes them too" || !slices.Equal(l.Trees, []string{"widget"}) {
		t.Errorf("a dirty worktree: %+v", l)
	}
	if _, err := os.Stat(filepath.Join(busy, "widget", "x6.go")); err != nil {
		t.Error(err)
	}
	writeFile(t, filepath.Join(busy, "notes.txt"), "mine")
	if l := e.cleanupSpaces(t, map[string]any{"paths": []string{busy}, "force": []string{busy}})[0]; !l.OK {
		t.Errorf("forced: %+v", l)
	}
	if _, err := os.Lstat(busy); !os.IsNotExist(err) {
		t.Errorf("%s stays forced: %v", busy, err)
	}
}

// Force never cleans up a space at work: its terminal's work is no worktree's to lose.
func TestAskspaceCleanupForceLeavesWork(t *testing.T) {
	e, tc, _, busy := cleanupSpacesEnv(t)
	l := e.cleanupSpaces(t, map[string]any{"paths": []string{busy}, "force": []string{busy}})[0]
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

// The route takes JSON naming 1 to maxAskspaceCleanups spaces, and refuses a field it does not know,
// which would make a preview misspelt a run.
func TestAskspaceCleanupRequest(t *testing.T) {
	e := newAskspaceEnv(t)
	for name, body := range map[string]map[string]any{
		"no paths":      {"dryRun": true},
		"a misspelling": {"paths": []string{"/x"}, "dry_run": true},
		"too many": {"paths": func() []string {
			var ps []string
			for i := range maxAskspaceCleanups + 1 {
				ps = append(ps, "/x/"+string(rune('a'+i%26))+strings.Repeat("y", i))
			}
			return ps
		}()},
	} {
		if rec := call(t, e.mux, "POST", "/api/askspaces/cleanup", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
}

// manyPaths are n distinct paths.
func manyPaths(n int) []string {
	var ps []string
	for i := range n {
		ps = append(ps, "/x/"+strconv.Itoa(i))
	}
	return ps
}
