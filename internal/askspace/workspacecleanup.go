package askspace

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

// workspaceGenerated are the files the workspace tool writes beside a workspace's worktrees, which
// it writes again for the next one: they go with the folder, unforced, as an ask space's leftovers do.
var workspaceGenerated = []string{"go.work", "go.work.sum"}

// workspaceCleanupRequest is what POST /api/workspaces/cleanup takes: the workspace's folder, whether
// to remove what it would lose too (uncommitted changes, commits no remote branch holds, other files
// of the folder, a terminal at work), and whether it is a preview.
type workspaceCleanupRequest struct {
	Path   string `json:"path"`
	Force  bool   `json:"force"`
	DryRun bool   `json:"dryRun"`
}

// workspaceTree is a worktree of the workspace as the dialog lists it: its folder's name, its branch
// ("" detached), how many files have uncommitted changes and how many commits no remote branch holds.
type workspaceTree struct {
	Name       string `json:"name"`
	Branch     string `json:"branch"`
	Dirty      int    `json:"dirty"`
	Unpushed   int    `json:"unpushed"`
	Unreadable bool   `json:"unreadable,omitempty"`
}

// workspaceCleanupLine is the route's answer: whether the workspace was (or, previewed, would be)
// cleaned up, or why not, and whether Force gets past that; the terminals that go or went; its
// worktrees and their state; and what else its folder holds.
type workspaceCleanupLine struct {
	Path       string                 `json:"path"`
	OK         bool                   `json:"ok"`
	Reason     string                 `json:"reason,omitempty"`
	Forceable  bool                   `json:"forceable,omitempty"`
	AtWork     bool                   `json:"atWork,omitempty"`
	Sessions   []string               `json:"sessions"`
	Killed     []string               `json:"killed"`
	Trees      []workspaceTree        `json:"trees"`
	Others     []string               `json:"others"`
	Belongings []tickettool.Belonging `json:"belongings"`
}

// workspaceRefusal is a folder of the spaces dir the route is not for because it has a way out of
// its own: its ticket's Clean Up (ticket, the key) or its ask space's Clean Up Space… (askspace),
// which the client opens in this dialog's place. Its 400 body says so: {error, ticket | askspace}.
type workspaceRefusal struct {
	msg      string
	ticket   string
	askspace string
}

func (r *workspaceRefusal) Error() string { return r.msg }

func (r *workspaceRefusal) body() map[string]string {
	out := map[string]string{"error": r.msg}
	if r.ticket != "" {
		out["ticket"] = r.ticket
	}
	if r.askspace != "" {
		out["askspace"] = r.askspace
	}
	return out
}

// workspaceRoot checks the folder a workspace cleanup is asked for: a real folder directly in the
// spaces dir that is no ask space, no ticket's stack, no shelf, no project of the config and no
// ticket's space on the Board, each of which has its own way out or none (a *workspaceRefusal names
// the way out). Its code is the status of a failure: 400 for a folder it is not for, the ledger's
// own when a ticket's entry cannot be read.
func (a *Askspaces) workspaceRoot(path string) (string, int, error) {
	dir := a.S.Cfg.EffectiveSpacesDir()
	root := filepath.Clean(path)
	name := filepath.Base(root)
	if !filepath.IsAbs(path) || !filepath.IsAbs(dir) || filepath.Dir(root) != filepath.Clean(dir) {
		return "", http.StatusBadRequest, fmt.Errorf("%s is no workspace of the spaces folder", fsx.TildePath(path))
	}
	if fi, err := os.Lstat(root); err != nil || !fi.IsDir() {
		return "", http.StatusBadRequest, fmt.Errorf("%s is no workspace folder", fsx.TildePath(path))
	}
	if _, ok := spaces.AskspaceRoot(dir, root); ok || spaces.AskspaceKindOf(name) != "" {
		return "", http.StatusBadRequest, &workspaceRefusal{msg: name + " is an ask space: Clean Up Space… removes it", askspace: root}
	}
	if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_") || strings.EqualFold(name, "archive") || strings.HasSuffix(name, ledger.StackSuffix) {
		return "", http.StatusBadRequest, fmt.Errorf("%s is no workspace to clean up", name)
	}
	a.S.Mu.Lock()
	configured := false
	for _, p := range a.S.Projects {
		configured = configured || (!p.Cfg.Auto && filepath.Clean(p.Cfg.Path) == root)
	}
	a.S.Mu.Unlock()
	if configured {
		return "", http.StatusBadRequest, fmt.Errorf("%s is a project of the config, not a workspace to clean up", name)
	}
	if o := a.Ops(); o != nil {
		_, code, err := o.LedgerEntry(name)
		switch {
		case err == nil:
			return "", http.StatusBadRequest, &workspaceRefusal{msg: name + " is a ticket on the Board: its own Clean Up removes it", ticket: name}
		case code != http.StatusNotFound && code != http.StatusBadRequest:
			return "", code, fmt.Errorf("could not read the ledger entry of %s: %w", name, err)
		}
	}
	return root, 0, nil
}

// handleWorkspaceCleanup is POST /api/workspaces/cleanup {path, force, dryRun}: previews, or runs,
// the cleanup of a workspace that is no ask space and no Board ticket's. 400 for a folder it is not
// for, naming the ticket or the ask space whose own Clean Up it has (workspaceRefusal); the ledger's
// status when the folder's ticket entry cannot be read; else the line (workspaceCleanupLine), ok
// false with the reason when it was held back.
func (a *Askspaces) handleWorkspaceCleanup(w http.ResponseWriter, r *http.Request) {
	var in workspaceCleanupRequest
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	root, code, err := a.workspaceRoot(in.Path)
	if ref := (*workspaceRefusal)(nil); errors.As(err, &ref) {
		httpx.WriteJSONCode(w, http.StatusBadRequest, ref.body())
		return
	}
	if err != nil {
		askspaceFail(w, code, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteJSON(w, a.cleanupWorkspace(context.WithoutCancel(r.Context()), root, in.Force, in.DryRun))
}

// cleanupWorkspace previews, or with dryRun false runs, the cleanup of the workspace at root, held
// as an ask space's is so that nothing else removes it meanwhile: its terminals end by name, each
// worktree goes with git worktree remove (its branch stays in the clone), then the folder.
func (a *Askspaces) cleanupWorkspace(ctx context.Context, root string, force, dryRun bool) workspaceCleanupLine {
	line := workspaceCleanupLine{Path: root, Sessions: []string{}, Killed: []string{}, Trees: []workspaceTree{}, Others: []string{}, Belongings: []tickettool.Belonging{}}
	name := filepath.Base(root)
	if !a.Claim(name) {
		line.Reason = name + " is being made, refreshed or removed"
		return line
	}
	defer a.Release(name)
	pre := a.preflight(ctx, name, root)
	if pre.refused != "" {
		line.Reason = pre.refused
		return line
	}
	line.Sessions = askspaceList(slices.Clone(pre.names))
	held, others := a.holdings(ctx, root)
	others = slices.DeleteFunc(others, func(n string) bool { return slices.Contains(workspaceGenerated, n) })
	line.Others = askspaceList(others)
	var why []string
	for _, h := range held {
		t := workspaceTreeOf(ctx, h)
		line.Trees = append(line.Trees, t)
		switch {
		case t.Unreadable:
			why = append(why, "git cannot read "+t.Name)
		case t.Dirty > 0 && t.Unpushed > 0:
			why = append(why, fmt.Sprintf("%s has %s and %s", t.Name, dirtyText(t.Dirty), unpushedText(t.Unpushed)))
		case t.Dirty > 0:
			why = append(why, fmt.Sprintf("%s has %s", t.Name, dirtyText(t.Dirty)))
		case t.Unpushed > 0:
			why = append(why, fmt.Sprintf("%s has %s", t.Name, unpushedText(t.Unpushed)))
		}
	}
	if len(others) > 0 {
		why = append(why, "the folder also holds "+spaces.TaskspaceJoin(others))
	}
	if pre.atWork != "" {
		why, line.AtWork = append([]string{pre.atWork}, why...), true
	}
	if len(why) > 0 && !force {
		line.Reason, line.Forceable = strings.Join(why, "; "), true
		if dryRun && pre.end != nil {
			line.Belongings = askspaceBelongings(pre.end.Preview(true))
		}
		return line
	}
	if dryRun {
		line.OK = true
		if pre.end != nil {
			line.Belongings = askspaceBelongings(pre.end.Preview(true))
		}
		return line
	}
	res := tickettool.CleanResult{Steps: []writes.CLIStep{}, Killed: []string{}}
	if pre.ender != nil && !pre.ender.KillNamed(pre.names, &res) {
		line.Killed = res.Killed
		line.Reason = "cannot end its terminals, so nothing was removed: " + textx.BlockedText(res.Steps[len(res.Steps)-1].Output)
		return line
	}
	line.Killed = res.Killed
	for _, h := range held {
		if err := a.removeTree(ctx, h, force); err != nil {
			line.Reason = err.Error()
			slog.Warn("cannot clean up a workspace", "workspace", name, "error", err)
			return line
		}
	}
	if err := workspaceRemoveRoot(root, force); err != nil {
		line.Reason = fmt.Sprintf("the worktrees are gone, but not %s: %v", fsx.TildePath(root), err)
		slog.Warn("cannot clean up a workspace", "workspace", name, "error", err)
		return line
	}
	if pre.end != nil {
		pre.end.End(ctx, &res)
	}
	a.S.Discover()
	line.OK = true
	if res.Ended != nil {
		line.Belongings = res.Ended
	}
	slog.Info("cleaned up a workspace", "workspace", name, "killed", res.Killed, "forced", force)
	return line
}

// workspaceTreeOf reads a worktree's state for the dialog: its branch, the files git status names and
// the commits of HEAD no remote branch holds. One git cannot read counts as unreadable, which blocks.
func workspaceTreeOf(ctx context.Context, h askspaceHeld) workspaceTree {
	t := workspaceTree{Name: filepath.Base(h.dir), Unreadable: h.clone == ""}
	if t.Unreadable {
		return t
	}
	t.Branch, _ = tickettool.GitRead(ctx, h.dir, "symbolic-ref", "--quiet", "--short", "HEAD")
	status, err := tickettool.GitRead(ctx, h.dir, "status", "--porcelain")
	ahead, err2 := tickettool.GitRead(ctx, h.dir, "rev-list", "--count", "HEAD", "--not", "--remotes")
	n, err3 := strconv.Atoi(ahead)
	if err != nil || err2 != nil || err3 != nil {
		t.Unreadable = true
		return t
	}
	if status != "" {
		t.Dirty = strings.Count(status, "\n") + 1
	}
	t.Unpushed = n
	return t
}

func dirtyText(n int) string {
	if n == 1 {
		return "1 uncommitted file"
	}
	return strconv.Itoa(n) + " uncommitted files"
}

func unpushedText(n int) string {
	if n == 1 {
		return "1 commit no remote branch holds"
	}
	return strconv.Itoa(n) + " commits no remote branch holds"
}

// workspaceRemoveRoot removes a workspace's folder once its worktrees are gone: whatever it holds
// when forced, else what the tools left there (askspaceLeftovers, workspaceGenerated) and the folder,
// which must hold nothing else by then.
func workspaceRemoveRoot(root string, force bool) error {
	if force {
		return os.RemoveAll(root)
	}
	gone := append(slices.Clone(askspaceLeftovers), workspaceGenerated...)
	for _, name := range fsx.DirNames(root) {
		if !slices.Contains(gone, name) {
			return fmt.Errorf("it holds %s", name)
		}
	}
	for _, name := range gone {
		if err := os.RemoveAll(filepath.Join(root, name)); err != nil {
			return err
		}
	}
	if err := os.Remove(root); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// askspaceBelongings is belongings as a JSON list, [] for none.
func askspaceBelongings(b []tickettool.Belonging) []tickettool.Belonging {
	if b == nil {
		return []tickettool.Belonging{}
	}
	return b
}
