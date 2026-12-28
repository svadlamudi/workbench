//go:build darwin || linux

package askspace

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// workspaceOf makes the workspace name in the spaces dir with a worktree of repo on a branch of its
// own, cut from the commit origin holds, and the go.work the workspace tool writes beside it.
func (e *AskspaceEnv) workspaceOf(t *testing.T, name, repo string) (root, tree string) {
	t.Helper()
	root = filepath.Join(e.Spaces, name)
	tree = filepath.Join(root, repo)
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.Git(t, filepath.Join(e.src, repo), "worktree", "add", "-q", "-b", name, tree)
	testkit.WriteFile(t, filepath.Join(root, "go.work"), "go 1.24\n")
	return root, tree
}

func (e *AskspaceEnv) cleanupWorkspace(t *testing.T, body map[string]any) (int, workspaceCleanupLine) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/workspaces/cleanup", body)
	var line workspaceCleanupLine
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &line); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, line
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func (e *AskspaceEnv) hasBranch(t *testing.T, repo, branch string) bool {
	t.Helper()
	return exists(filepath.Join(e.src, repo, ".git", "refs", "heads", branch))
}

// A clean workspace previews as removable, naming its worktree, and the run removes the worktree
// and the folder while the branch stays in the clone.
func TestWorkspaceCleanupClean(t *testing.T) {
	e := NewAskspaceEnv(t)
	e.Repo(t, "api", "main")
	root, tree := e.workspaceOf(t, "nt-tidy", "api")
	code, line := e.cleanupWorkspace(t, map[string]any{"path": root, "dryRun": true})
	if code != http.StatusOK || !line.OK || len(line.Trees) != 1 || line.Trees[0] != (workspaceTree{Name: "api", Branch: "nt-tidy"}) || len(line.Others) != 0 {
		t.Fatalf("preview: %d %+v", code, line)
	}
	if !exists(tree) {
		t.Fatal("the preview removed the worktree")
	}
	code, line = e.cleanupWorkspace(t, map[string]any{"path": root})
	if code != http.StatusOK || !line.OK {
		t.Fatalf("run: %d %+v", code, line)
	}
	if exists(root) || !e.hasBranch(t, "api", "nt-tidy") {
		t.Fatalf("folder left %v, branch kept %v", exists(root), e.hasBranch(t, "api", "nt-tidy"))
	}
}

// Uncommitted files block the cleanup, counted, until Force, which removes them with the folder.
func TestWorkspaceCleanupDirty(t *testing.T) {
	e := NewAskspaceEnv(t)
	e.Repo(t, "api", "main")
	root, tree := e.workspaceOf(t, "nt-dirty", "api")
	testkit.WriteFile(t, filepath.Join(tree, "a.txt"), "a\n")
	testkit.WriteFile(t, filepath.Join(tree, "b.txt"), "b\n")
	for _, dry := range []bool{true, false} {
		code, line := e.cleanupWorkspace(t, map[string]any{"path": root, "dryRun": dry})
		if code != http.StatusOK || line.OK || !line.Forceable || line.Trees[0].Dirty != 2 || line.Reason != "api has 2 uncommitted files" {
			t.Fatalf("dryRun %v: %d %+v", dry, code, line)
		}
		if !exists(filepath.Join(tree, "a.txt")) {
			t.Fatalf("dryRun %v: blocked, yet the file went", dry)
		}
	}
	if code, line := e.cleanupWorkspace(t, map[string]any{"path": root, "force": true}); code != http.StatusOK || !line.OK || exists(root) {
		t.Fatalf("forced: %d %+v, folder left %v", code, line, exists(root))
	}
	if !e.hasBranch(t, "api", "nt-dirty") {
		t.Fatal("the branch went with the worktree")
	}
}

// Commits no remote branch holds block the cleanup; forced, the worktree goes and the branch keeps them.
func TestWorkspaceCleanupUnpushed(t *testing.T) {
	e := NewAskspaceEnv(t)
	e.Repo(t, "api", "main")
	root, tree := e.workspaceOf(t, "nt-ahead", "api")
	testkit.WriteFile(t, filepath.Join(tree, "a.txt"), "a\n")
	testkit.Git(t, tree, "add", "-A")
	testkit.Git(t, tree, "commit", "-q", "-m", "local only")
	code, line := e.cleanupWorkspace(t, map[string]any{"path": root})
	if code != http.StatusOK || line.OK || !line.Forceable || line.Trees[0].Unpushed != 1 || line.Reason != "api has 1 commit no remote branch holds" || !exists(tree) {
		t.Fatalf("blocked: %d %+v", code, line)
	}
	if code, line := e.cleanupWorkspace(t, map[string]any{"path": root, "force": true}); code != http.StatusOK || !line.OK || exists(root) || !e.hasBranch(t, "api", "nt-ahead") {
		t.Fatalf("forced: %d %+v", code, line)
	}
}

// Other files of the folder block it too, named, while what the tools write there does not.
func TestWorkspaceCleanupOtherFiles(t *testing.T) {
	e := NewAskspaceEnv(t)
	e.Repo(t, "api", "main")
	root, _ := e.workspaceOf(t, "nt-notes", "api")
	testkit.WriteFile(t, filepath.Join(root, "notes.md"), "keep\n")
	code, line := e.cleanupWorkspace(t, map[string]any{"path": root})
	if code != http.StatusOK || line.OK || !line.Forceable || strings.Join(line.Others, ",") != "notes.md" || !exists(filepath.Join(root, "api")) {
		t.Fatalf("blocked: %d %+v", code, line)
	}
}

// The route is for a workspace folder of the spaces dir only: nothing outside it, no ask space, no
// stack, and no ticket of the Board, which its own Clean Up removes.
func TestWorkspaceCleanupRefused(t *testing.T) {
	e := NewAskspaceEnv(t)
	terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) { c.TicketsDir = filepath.Join(e.Root, "tickets") })
	e.Repo(t, "api", "main")
	outside := filepath.Join(e.Root, "elsewhere", "nt-out")
	testkit.Git(t, filepath.Join(e.src, "api"), "worktree", "add", "-q", "-b", "nt-out", filepath.Join(outside, "api"))
	ticket, _ := e.workspaceOf(t, "ABC-12", "api")
	testkit.WriteFile(t, filepath.Join(e.Srv.Cfg.TicketsDir, "ABC-12.json"), `{"key":"ABC-12","status":"in-progress"}`)
	stack, _ := e.workspaceOf(t, "ABC-12-stack", "api")
	nested, _ := e.workspaceOf(t, "nt-top", "api")
	if err := os.MkdirAll(filepath.Join(e.Spaces, "main"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct{ path, want string }{
		"outside the spaces dir": {outside, "no workspace of the spaces folder"},
		"the spaces dir itself":  {e.Spaces, "no workspace of the spaces folder"},
		"a dot-dot path":         {filepath.Join(e.Spaces, "nt-top", "..", "..", "elsewhere", "nt-out"), "no workspace of the spaces folder"},
		"a worktree inside one":  {filepath.Join(nested, "api"), "no workspace of the spaces folder"},
		"a relative path":        {"nt-top", "no workspace of the spaces folder"},
		"a missing folder":       {filepath.Join(e.Spaces, "nt-gone"), "no workspace folder"},
		"the main space":         {filepath.Join(e.Spaces, "main"), "ask space"},
		"a ticket's stack":       {stack, "no workspace to clean up"},
		"a Board ticket's space": {ticket, "ticket on the Board"},
	} {
		for _, force := range []bool{false, true} {
			rec := testkit.Call(t, e.Mux, "POST", "/api/workspaces/cleanup", map[string]any{"path": c.path, "force": force})
			if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), c.want) {
				t.Errorf("%s (force %v): %d %s", name, force, rec.Code, rec.Body)
			}
		}
	}
	for _, kept := range []string{filepath.Join(outside, "api"), filepath.Join(ticket, "api"), filepath.Join(stack, "api"), filepath.Join(nested, "api")} {
		if !exists(kept) {
			t.Errorf("%s was removed", kept)
		}
	}
}

// A refusal names the folder's own way out, which the client opens in this dialog's place: a ledger
// ticket's Clean Up (one past the Board's days too) or an ask space's Clean Up Space…. A ticket entry
// that cannot be read is a failure with the ledger's status, never worded as a refusal.
func TestWorkspaceCleanupRefusalNamesItsWayOut(t *testing.T) {
	e := NewAskspaceEnv(t)
	terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) { c.TicketsDir = filepath.Join(e.Root, "tickets") })
	e.Repo(t, "api", "main")
	old, _ := e.workspaceOf(t, "ABC-12", "api")
	testkit.WriteFile(t, filepath.Join(e.Srv.Cfg.TicketsDir, "ABC-12.json"), `{"key":"ABC-12","status":"done","completed":"2026-01-05"}`)
	written, _ := e.workspaceOf(t, "ABC-13", "api")
	testkit.WriteFile(t, filepath.Join(e.Srv.Cfg.TicketsDir, "ABC-13.json"), `{"key":`)
	main := filepath.Join(e.Spaces, "main")
	if err := os.MkdirAll(main, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		path string
		code int
		want map[string]string
	}{
		"a done ticket's space":        {old, http.StatusBadRequest, map[string]string{"error": "ABC-12 is a ticket on the Board: its own Clean Up removes it", "ticket": "ABC-12"}},
		"the main space":               {main, http.StatusBadRequest, map[string]string{"error": "main is an ask space: Clean Up Space… removes it", "askspace": main}},
		"a ticket entry being written": {written, http.StatusConflict, map[string]string{"error": "could not read the ledger entry of ABC-13: the ledger entry of ABC-13 is being written; try again"}},
	} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/workspaces/cleanup", map[string]any{"path": c.path, "dryRun": true})
		var got map[string]string
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != c.code || !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %d %s, want %d %v", name, rec.Code, rec.Body, c.code, c.want)
		}
	}
	for _, kept := range []string{filepath.Join(old, "api"), filepath.Join(written, "api")} {
		if !exists(kept) {
			t.Errorf("%s was removed", kept)
		}
	}
}

// A workspace being cleaned up is held: a second cleanup of it is told so and removes nothing.
func TestWorkspaceCleanupHeld(t *testing.T) {
	e := NewAskspaceEnv(t)
	e.Repo(t, "api", "main")
	root, tree := e.workspaceOf(t, "nt-held", "api")
	if !e.As.Claim("nt-held") {
		t.Fatal("cannot claim it")
	}
	code, line := e.cleanupWorkspace(t, map[string]any{"path": root, "force": true})
	e.As.Release("nt-held")
	if code != http.StatusOK || line.OK || line.Forceable || !strings.Contains(line.Reason, "being made, refreshed or removed") || !exists(tree) {
		t.Fatalf("%d %+v", code, line)
	}
}
