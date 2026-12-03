//go:build darwin || linux

package askspace

import (
	"cmp"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// askspaceStatus is a checkout's state: its branch, its commit and its changes.
func askspaceStatus(t *testing.T, dir string) string {
	t.Helper()
	var state []string
	for _, args := range [][]string{{"symbolic-ref", "HEAD"}, {"rev-parse", "HEAD"}, {"status", "--porcelain"}} {
		out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).Output()
		if err != nil {
			t.Fatal(err)
		}
		state = append(state, string(out))
	}
	return strings.Join(state, "")
}

// askspaceWorktrees lists the worktrees a clone records, its own first.
func askspaceWorktrees(t *testing.T, clone string) []string {
	t.Helper()
	out, err := exec.Command("git", "-C", clone, "worktree", "list", "--porcelain").Output()
	if err != nil {
		t.Fatal(err)
	}
	var trees []string
	for line := range strings.SplitSeq(string(out), "\n") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok {
			trees = append(trees, p)
		}
	}
	return trees
}

// A PR space: the confirm dialog's lookup, then a detached worktree of the clone at the PR's head,
// fetched as refs/workbench/pr/<n> with its base, and its marker naming its fork, the commit its
// changes are compared with when no base is asked for, under its base's name: they are the PR's.
// The journal's line, a project discovery made at once, and nothing else written. Opened again it
// follows the PR's head, even force-pushed, while clean; with uncommitted changes it stays, and says
// so. Cleaning it up is refused while dirty, then forced, and takes the PR's ref with it.
func TestAskspacePR(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")
	fork := gitpkg.RevParse(t, work, "main")
	testkit.Git(t, work, "checkout", "-q", "-b", "feature")
	head := gitpkg.AskspaceCommitFile(t, work, "token.go", "package main\n\nfunc refresh() {}\n")
	e.Push(t, "widget", work, head, "refs/pull/7/head")
	testkit.Git(t, work, "checkout", "-q", "main")
	gitpkg.AskspaceCommitFile(t, work, "later.go", "package main\n") // main moves on after the PR forked
	e.Push(t, "widget", work, "main", "refs/heads/main")
	link := e.PR(t, "widget", 7, "Bound\tthe token\nrefresh", "main", head)
	cloneRefs, cloneStatus := testkit.AskspaceRefs(t, clone), askspaceStatus(t, clone)

	rec := e.lookup(t, link)
	if rec.Code != http.StatusOK {
		t.Fatalf("lookup: %d %s", rec.Code, rec.Body)
	}
	root := filepath.Join(e.Spaces, "pr-widget-7")
	dir := filepath.Join(root, "widget")
	want := askspaceLookup{URL: link, Ref: "widget#7", Repo: "acme/widget", Number: 7, Title: "Bound the token refresh", State: "OPEN", Base: "origin/main",
		Head: head, Clone: clone, Path: root, Worktree: dir}
	if got := testkit.Decode[askspaceLookup](t, rec); got != want {
		t.Errorf("lookup %+v", got)
	}
	if _, err := os.Lstat(root); !errors.Is(err, fs.ErrNotExist) || !slices.Equal(testkit.AskspaceRefs(t, clone), cloneRefs) {
		t.Fatalf("the lookup changed something: %v", err)
	}

	a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	created := timex.RFC3339(testkit.AskspaceClock)
	tree := spacespkg.AskspaceTree{Name: "widget", Dir: "widget", Branch: "main", Head: head}
	wantMark := spacespkg.AskspaceMark{Kind: "pr", URL: link, Repo: "acme/widget", Number: 7, Title: "Bound the token refresh", State: "OPEN", Base: "origin/main",
		Fork: fork, Trees: []spacespkg.AskspaceTree{tree}, Created: created}
	if !reflect.DeepEqual(a, askspaceAnswer{AskspaceMark: wantMark, Path: root, Project: "pr-widget-7", New: true,
		Results: []AskspaceResult{{Name: "widget", Path: dir, Head: head, Outcome: AskspaceAdded}}}) {
		t.Errorf("answer %+v", a)
	}
	if got := gitpkg.RevParse(t, dir, "HEAD"); got != head {
		t.Errorf("the worktree is at %s, want the PR's head %s", got, head)
	}
	if _, err := exec.Command("git", "-C", dir, "symbolic-ref", "-q", "HEAD").Output(); err == nil {
		t.Error("the worktree is on a branch, want it detached")
	}
	if m, err := spacespkg.AskspaceReadMark(root); err != nil || !reflect.DeepEqual(m, wantMark) {
		t.Errorf("marker %+v, %v", m, err)
	}
	if names := fsx.DirNames(root); !slices.Equal(names, []string{spacespkg.AskspaceMarker, "widget"}) {
		t.Errorf("the space holds %q", names)
	}
	// The clone gained the PR's ref and origin's main: no other ref changed.
	wantRefs := slices.DeleteFunc(slices.Clone(cloneRefs), func(r string) bool { return strings.HasPrefix(r, "refs/remotes/origin/main=") })
	wantRefs = append(wantRefs, "refs/remotes/origin/main="+gitpkg.RevParse(t, work, "main"), "refs/workbench/pr/7="+head)
	gotRefs := testkit.AskspaceRefs(t, clone)
	slices.Sort(wantRefs)
	slices.Sort(gotRefs)
	if !slices.Equal(gotRefs, wantRefs) {
		t.Errorf("the clone's refs %q, want %q", gotRefs, wantRefs)
	}
	if askspaceStatus(t, clone) != cloneStatus {
		t.Errorf("the clone's checkout changed: %q", askspaceStatus(t, clone))
	}
	p := e.Srv.Projects["pr-widget-7"]
	if p == nil || p.Cfg.Path != root {
		t.Fatalf("no project for the space: %v", e.Srv.Projects)
	}
	p.Index()
	for _, base := range []string{"", "origin/main"} {
		pc := p.Changes(base)
		var changed []string
		for _, f := range pc.Files {
			changed = append(changed, f.Rel+" "+f.Status)
		}
		if !slices.Equal(changed, []string{filepath.Join("widget", "token.go") + " A"}) || len(pc.Deleted) != 0 || pc.Base != "origin/main" {
			t.Errorf("changes against %q: %q, deleted %v, base %q: want the PR's alone", base, changed, pc.Deleted, pc.Base)
		}
	}
	if repos := p.Changes("").Repos; len(repos) != 1 || repos[0].Base != "origin/main" || repos[0].Commit != fork {
		t.Errorf("the worktree is compared with %+v, want its fork %s", repos, fork)
	}
	want0 := map[string]any{"at": created, "kind": "askspace", "to": "created", "path": root, "url": link}
	if lines := e.Journal(t); len(lines) != 1 || !reflect.DeepEqual(lines[0], want0) {
		t.Errorf("journal %v", lines)
	}
	for _, c := range e.ghCalls(t) {
		if !slices.Equal(c, []string{"pr", "view", link, "--json", "number,title,state,baseRefName,headRefOid,author,mergeCommit"}) {
			t.Errorf("gh ran %q", c)
		}
	}
	if n := len(e.ghCalls(t)); n != 2 {
		t.Errorf("gh ran %d times, want once for the lookup and once for the start", n)
	}
	if !slices.Equal(fsx.DirNames(e.Root), []string{"answers", "bin", "cfg", "gh.log", "remotes", "src", "work", "ws"}) || !slices.Equal(fsx.DirNames(e.Spaces), []string{"pr-widget-7"}) {
		t.Errorf("written outside the space: %q, %q", fsx.DirNames(e.Root), fsx.DirNames(e.Spaces))
	}

	// A force push: the PR's new head is no descendant of the old one, and the clean worktree follows it.
	testkit.Git(t, work, "checkout", "-q", "feature")
	testkit.Git(t, work, "commit", "-q", "--amend", "-m", "bound the token refresh, take 2")
	head2 := gitpkg.RevParse(t, work, "HEAD")
	e.Push(t, "widget", work, head2, "refs/pull/7/head")
	e.PR(t, "widget", 7, "Bound the token refresh", "main", head2)
	a = AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	if a.New || a.Refreshed != created || len(a.Results) != 1 || a.Results[0] != (AskspaceResult{Name: "widget", Path: dir, Head: head2, Outcome: AskspaceMoved}) {
		t.Errorf("refresh: %+v", a)
	}
	if got := gitpkg.RevParse(t, dir, "HEAD"); got != head2 {
		t.Errorf("after the refresh the worktree is at %s, want %s", got, head2)
	}
	if lines := e.Journal(t); len(lines) != 2 || lines[1]["to"] != "refreshed" || lines[1]["url"] != link {
		t.Errorf("journal %v", lines)
	}

	// At the head already: nothing moves.
	a = AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	if a.Results[0].Outcome != askspaceCurrent {
		t.Errorf("open at the head: %+v", a.Results)
	}

	// Uncommitted changes: the worktree stays where it is, and the answer says why.
	testkit.WriteFile(t, filepath.Join(dir, "notes.txt"), "mine\n")
	head3 := gitpkg.AskspaceCommitFile(t, work, "token.go", "package main\n\nfunc refresh() { /* v3 */ }\n")
	e.Push(t, "widget", work, head3, "refs/pull/7/head")
	e.PR(t, "widget", 7, "Bound the token refresh", "main", head3)
	rec = e.lookup(t, link)
	if l := testkit.Decode[askspaceLookup](t, rec); !l.Exists || l.Kept != "has uncommitted changes" || l.Head != head3 {
		t.Errorf("lookup of a dirty space: %+v", l)
	}
	a = AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	if r := a.Results[0]; r.Outcome != askspaceKept || r.Note != "has uncommitted changes" || r.Head != head2 || gitpkg.RevParse(t, dir, "HEAD") != head2 {
		t.Errorf("dirty refresh: %+v", r)
	}
	if m, _ := spacespkg.AskspaceReadMark(root); m.Trees[0].Head != head2 {
		t.Errorf("the marker says the worktree is at %s, want %s where it stayed", m.Trees[0].Head, head2)
	}

	// Cleaning up: refused while dirty, then forced.
	rec = e.Remove(t, root, false)
	if rec.Code != http.StatusConflict || !reflect.DeepEqual(testkit.Decode[map[string]any](t, rec)["dirty"], []any{"widget"}) {
		t.Fatalf("remove of a dirty space: %d %s", rec.Code, rec.Body)
	}
	if !fsx.IsDir(dir) {
		t.Fatal("the refused removal removed the worktree")
	}
	rec = e.Remove(t, root, true)
	if rec.Code != http.StatusOK || testkit.Decode[map[string]string](t, rec)["path"] != root {
		t.Fatalf("forced remove: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Lstat(root); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the space is still there: %v", err)
	}
	if trees := askspaceWorktrees(t, clone); len(trees) != 1 {
		t.Errorf("the clone still records %q", trees)
	}
	if refs := testkit.AskspaceRefs(t, clone); slices.ContainsFunc(refs, func(r string) bool { return strings.HasPrefix(r, askspacePRRefs+"/") }) {
		t.Errorf("the PR's ref stays: %q", refs)
	}
	if _, ok := e.Srv.Projects["pr-widget-7"]; ok {
		t.Error("the space is still a project")
	}
	if lines := e.Journal(t); len(lines) != 5 || lines[4]["to"] != "removed" || lines[4]["path"] != root || lines[4]["url"] != link {
		t.Errorf("journal %v", lines)
	}
	if askspaceStatus(t, clone) != cloneStatus || !fsx.IsDir(clone) {
		t.Error("the removal touched the clone's checkout")
	}
}

// A PR against another branch than main is compared with its fork from origin/<its base>, the
// project's default base, so that its changes are its own and not those of the branch; a review
// tab's base version, asked for without a base, is the file at that fork too.
func TestAskspacePRBase(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")
	testkit.Git(t, work, "checkout", "-q", "-b", "release/2")
	fork := gitpkg.AskspaceCommitFile(t, work, "release.go", "package main\n")
	e.Push(t, "widget", work, "release/2", "refs/heads/release/2")
	testkit.Git(t, work, "checkout", "-q", "-b", "fix")
	testkit.WriteFile(t, filepath.Join(work, "release.go"), "package main\n\n// fixed\n")
	head := gitpkg.AskspaceCommitFile(t, work, "fix.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/9/head")
	link := e.PR(t, "widget", 9, "Fix the release", "release/2", head)

	a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	if a.Base != "origin/release/2" || a.Fork != fork {
		t.Errorf("base %q, fork %s, want %s", a.Base, a.Fork, fork)
	}
	if got := gitpkg.RevParse(t, clone, "refs/remotes/origin/release/2"); got != gitpkg.RevParse(t, work, "release/2") {
		t.Errorf("origin/release/2 is %s", got)
	}
	p := e.Srv.Projects[a.Project]
	p.Index()
	for _, base := range []string{"", a.Base} {
		var changed []string
		for _, f := range p.Changes(base).Files {
			changed = append(changed, f.Rel)
		}
		if !slices.Equal(changed, []string{filepath.Join("widget", "fix.go"), filepath.Join("widget", "release.go")}) {
			t.Errorf("changes against %q: %q", base, changed)
		}
	}
	f, err := server.ResolveToolFile(p, filepath.Join(a.Path, "widget", "release.go"))
	if err != nil {
		t.Fatal(err)
	}
	res, err := server.FileBaseOf(t.Context(), f, true, "")
	if err != nil || res.Content != "package main\n" || res.Commit != fork || res.Label != "origin/release/2" {
		t.Errorf("the base version asked for without a base: %+v, %v", res, err)
	}

	// A fork the clone lacks leaves the default bases, shown by their own name.
	mark, err := spacespkg.AskspaceReadMark(a.Path)
	if err != nil {
		t.Fatal(err)
	}
	mark.Fork = strings.Repeat("0f", 20)
	if err := askspaceWriteMark(a.Path, mark); err != nil {
		t.Fatal(err)
	}
	if got := AskspaceChanged(t, e, a); got != "origin/main: fix.go release.go" {
		t.Errorf("a fork the clone lacks: %s", got)
	}
}

// The PR's head is fetched into refs/workbench/pr/<n>, which no fetch of origin's branches updates
// or prunes: a branch of origin named pr/<n> stays as it was, and once a fetch --prune of the clone
// ran, a clean space of a fork's PR, whose head no branch of origin holds, cleans up without Force,
// taking its ref along.
func TestAskspacePRRef(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")
	testkit.Git(t, work, "checkout", "-q", "-b", "pr/7")
	branch := gitpkg.AskspaceCommitFile(t, work, "branch.go", "package main\n")
	e.Push(t, "widget", work, branch, "refs/heads/pr/7")
	testkit.Git(t, clone, "fetch", "-q", "origin")
	testkit.Git(t, work, "checkout", "-q", "-b", "seven", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "seven.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/7/head")
	AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": e.PR(t, "widget", 7, "Beside a branch pr/7", "main", head)}))
	if got := gitpkg.RevParse(t, clone, "refs/remotes/origin/pr/7"); got != branch {
		t.Errorf("origin's branch pr/7 moved to %s, want %s", got, branch)
	}
	if got := gitpkg.RevParse(t, clone, AskspacePRRef(7)); got != head {
		t.Errorf("%s is %s, want the PR's head %s", AskspacePRRef(7), got, head)
	}

	testkit.Git(t, work, "checkout", "-q", "-b", "fork", "main")
	head = gitpkg.AskspaceCommitFile(t, work, "token.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/8/head")
	a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": e.PR(t, "widget", 8, "From a fork", "main", head)}))
	testkit.Git(t, clone, "fetch", "-q", "--prune", "origin")
	if rec := e.Remove(t, a.Path, false); rec.Code != http.StatusOK {
		t.Fatalf("clean up after a pruning fetch: %d %s", rec.Code, rec.Body)
	}
	refs := testkit.AskspaceRefs(t, clone)
	if slices.Contains(refs, AskspacePRRef(8)+"="+head) || !slices.Contains(refs, AskspacePRRef(7)+"="+gitpkg.RevParse(t, work, "seven")) ||
		!slices.Contains(refs, "refs/remotes/origin/pr/7="+branch) {
		t.Errorf("the clone's refs after cleaning pr-widget-8 up: %q", refs)
	}
}

// A space made before the rename to Workbench, its marker and its PR's ref under their names of then,
// is a space all the same: a PR space, whose walkthroughs run no git and whose fork is its base, and
// whose head the old ref holds, so that it cleans up without Force, taking its marker and that ref
// along. Opened again, it is brought up to date under the new names, and its clean up takes both refs.
func TestAskspaceLegacyNames(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")
	fork := gitpkg.RevParse(t, work, "main")
	legacy := func(n int, head string) askspaceAnswer {
		t.Helper()
		e.Push(t, "widget", work, head, "refs/pull/"+strconv.Itoa(n)+"/head")
		a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": e.PR(t, "widget", n, "From a fork", "main", head)}))
		if err := os.Rename(filepath.Join(a.Path, spacespkg.AskspaceMarker), filepath.Join(a.Path, spacespkg.LegacyNameAskspaceMarker)); err != nil {
			t.Fatal(err)
		}
		testkit.Git(t, clone, "update-ref", legacyNameAskspacePRRefs+"/"+strconv.Itoa(n), head)
		testkit.Git(t, clone, "update-ref", "-d", AskspacePRRef(n))
		return a
	}
	prRefs := func() []string {
		t.Helper()
		return slices.DeleteFunc(testkit.AskspaceRefs(t, clone), func(r string) bool {
			return strings.HasPrefix(r, "refs/heads/") || strings.HasPrefix(r, "refs/remotes/")
		})
	}

	testkit.Git(t, work, "checkout", "-q", "-b", "seven")
	a := legacy(7, gitpkg.AskspaceCommitFile(t, work, "seven.go", "package main\n"))
	if !spacespkg.AskspacePR(e.Spaces, a.Path) {
		t.Error("a PR space of before the rename is no PR space")
	}
	if base, label := askspaceBase(e.Srv, a.Path); base != fork || label != "origin/main" {
		t.Errorf("its base is %q (%q), want its fork %s", base, label, fork)
	}
	if rec := e.Remove(t, a.Path, false); rec.Code != http.StatusOK {
		t.Fatalf("clean up: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Lstat(a.Path); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the space is still there: %v", err)
	}
	if refs := prRefs(); len(refs) != 0 {
		t.Errorf("the clean up left %q", refs)
	}

	testkit.Git(t, work, "checkout", "-q", "-b", "eight", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "eight.go", "package main\n")
	a = legacy(8, head)
	refreshed := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": a.URL}))
	if refreshed.New || len(refreshed.Results) != 1 || refreshed.Results[0].Outcome != askspaceCurrent {
		t.Errorf("opened again: %+v", refreshed)
	}
	if names := fsx.DirNames(a.Path); !slices.Equal(names, []string{spacespkg.AskspaceMarker, "widget"}) {
		t.Errorf("the space holds %q, want the new marker alone beside its worktree", names)
	}
	if refs, want := prRefs(), []string{legacyNameAskspacePRRefs + "/8=" + head, AskspacePRRef(8) + "=" + head}; !slices.Equal(refs, want) {
		t.Errorf("the clone's PR refs %q, want %q", refs, want)
	}
	if rec := e.Remove(t, a.Path, false); rec.Code != http.StatusOK {
		t.Fatalf("clean up once opened again: %d %s", rec.Code, rec.Body)
	}
	if refs := prRefs(); len(refs) != 0 {
		t.Errorf("the clean up left %q", refs)
	}
}

// Only a PR space's marker names a workspace's base: a folder directly in spaces_dir, named as a PR
// space, holding a marker of kind pr whose fork is a commit's id. A folder of that name without a
// marker, a marker elsewhere, the main space's, or a fork that is no commit's id names none.
func TestAskspaceBase(t *testing.T) {
	spaces := testkit.RealTempDir(t)
	s := server.ServerWith(&configpkg.Config{SpacesDir: spaces})
	fork := strings.Repeat("0f", 20)
	space := func(dir, mark string) string {
		t.Helper()
		if mark == "" {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			return dir
		}
		testkit.WriteFile(t, filepath.Join(dir, spacespkg.AskspaceMarker), mark)
		return dir
	}
	pr := space(filepath.Join(spaces, "pr-widget-7"), `{"kind": "pr", "base": "origin/main", "fork": "`+fork+`"}`)
	if base, label := s.WorkspaceBase(pr); base != fork || label != "origin/main" {
		t.Errorf("a PR space: %q %q", base, label)
	}
	for _, root := range []string{
		space(filepath.Join(spaces, "pr-widget-8"), ""),
		space(filepath.Join(spaces, "pr-widget-9"), `{"kind": "pr", "base": "origin/main", "fork": "HEAD"}`),
		space(filepath.Join(spaces, "main"), `{"kind": "main", "fork": "`+fork+`"}`),
		space(filepath.Join(spaces, "widget"), `{"kind": "pr", "fork": "`+fork+`"}`),
		space(filepath.Join(testkit.RealTempDir(t), "pr-widget-7"), `{"kind": "pr", "fork": "`+fork+`"}`),
		filepath.Join(pr, "widget"),
	} {
		if base, label := s.WorkspaceBase(root); base != "" || label != "" {
			t.Errorf("%s: %q %q", root, base, label)
		}
	}
}

// The main space: a detached worktree of each repo picked at its freshly fetched default branch
// (origin's HEAD: main or master), in one folder. Opened again, a clean worktree follows origin; one
// with uncommitted changes, or with commits of its own, stays, and the answer says so; a repo picked
// later joins the others.
func TestAskspaceMain(t *testing.T) {
	e := NewAskspaceEnv(t)
	widget, widgetClone := e.Repo(t, "widget", "main")
	gadget, gadgetClone := e.Repo(t, "gadget", "master")
	e.Repo(t, "gizmo", "main")
	newWidget := gitpkg.AskspaceCommitFile(t, widget, "new.go", "package main\n")
	e.Push(t, "widget", widget, "main", "refs/heads/main")

	rec := testkit.Call(t, e.Mux, "GET", "/api/askspaces/repos", nil)
	if got := testkit.Decode[map[string][]string](t, rec)["repos"]; !slices.Equal(got, []string{"gadget", "gizmo", "widget"}) {
		t.Errorf("repos %q", got)
	}
	a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget", " gadget ", "widget"}}))
	root := filepath.Join(e.Spaces, "main")
	gadgetHead := gitpkg.RevParse(t, gadget, "master")
	wantResults := []AskspaceResult{{Name: "widget", Path: filepath.Join(root, "widget"), Head: newWidget, Outcome: AskspaceAdded},
		{Name: "gadget", Path: filepath.Join(root, "gadget"), Head: gadgetHead, Outcome: AskspaceAdded}}
	wantTrees := []spacespkg.AskspaceTree{{Name: "gadget", Dir: "gadget", Branch: "master", Head: gadgetHead}, {Name: "widget", Dir: "widget", Branch: "main", Head: newWidget}}
	if !a.New || a.Project != "main" || a.Kind != "main" || a.Base != "" || !reflect.DeepEqual(a.Results, wantResults) || !reflect.DeepEqual(a.Trees, wantTrees) {
		t.Errorf("answer %+v", a)
	}
	if gitpkg.RevParse(t, filepath.Join(root, "widget"), "HEAD") != newWidget || gitpkg.RevParse(t, widgetClone, "refs/remotes/origin/main") != newWidget {
		t.Error("the widget worktree is not at the freshly fetched origin/main")
	}
	if a.Fork != "" {
		t.Errorf("the main space has a fork %s: its changes are against the default bases", a.Fork)
	}
	if names := fsx.DirNames(root); !slices.Equal(names, []string{spacespkg.AskspaceMarker, "gadget", "widget"}) {
		t.Errorf("the space holds %q", names)
	}

	// origin moves on: the clean worktree follows, the dirty one and the one with a commit of its own stay.
	widget2 := gitpkg.AskspaceCommitFile(t, widget, "newer.go", "package main\n")
	e.Push(t, "widget", widget, "main", "refs/heads/main")
	gadget2 := gitpkg.AskspaceCommitFile(t, gadget, "g.go", "package main\n")
	e.Push(t, "gadget", gadget, "master", "refs/heads/master")
	testkit.WriteFile(t, filepath.Join(root, "gadget", "README.md"), "edited\n")
	a = AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget", "gadget", "gizmo"}}))
	gizmoHead := gitpkg.RevParse(t, filepath.Join(e.src, "gizmo"), "refs/remotes/origin/main")
	wantResults = []AskspaceResult{{Name: "widget", Path: filepath.Join(root, "widget"), Head: widget2, Outcome: AskspaceMoved},
		{Name: "gadget", Path: filepath.Join(root, "gadget"), Head: gadgetHead, Outcome: askspaceKept, Note: "has uncommitted changes"},
		{Name: "gizmo", Path: filepath.Join(root, "gizmo"), Head: gizmoHead, Outcome: AskspaceAdded}}
	if a.New || !reflect.DeepEqual(a.Results, wantResults) {
		t.Errorf("refresh: %+v", a.Results)
	}
	if gitpkg.RevParse(t, gadgetClone, "refs/remotes/origin/master") != gadget2 || gitpkg.RevParse(t, filepath.Join(root, "gadget"), "HEAD") != gadgetHead {
		t.Error("the dirty gadget worktree moved, or its clone did not fetch")
	}
	testkit.Git(t, filepath.Join(root, "gadget"), "checkout", "-q", "--", "README.md")
	testkit.Git(t, filepath.Join(root, "widget"), "commit", "-q", "--allow-empty", "-m", "mine")
	gitpkg.AskspaceCommitFile(t, widget, "newest.go", "package main\n")
	e.Push(t, "widget", widget, "main", "refs/heads/main")
	a = AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget", "gadget"}}))
	if r := a.Results[0]; r.Outcome != askspaceKept || r.Note != "has commits of its own" {
		t.Errorf("a worktree with a commit of its own: %+v", r)
	}
	if r := a.Results[1]; r.Outcome != AskspaceMoved || r.Head != gadget2 {
		t.Errorf("the cleaned gadget worktree: %+v", r)
	}
	if m, _ := spacespkg.AskspaceReadMark(root); len(m.Trees) != 3 || m.Refreshed != timex.RFC3339(testkit.AskspaceClock) {
		t.Errorf("marker %+v", m)
	}
	var tos []any
	for _, l := range e.Journal(t) {
		if l["path"] != root || l["kind"] != "askspace" || l["url"] != nil {
			t.Errorf("journal line %v", l)
		}
		tos = append(tos, l["to"])
	}
	if !reflect.DeepEqual(tos, []any{"created", "refreshed", "refreshed"}) {
		t.Errorf("journal %v", tos)
	}
	if n := len(e.ghCalls(t)); n != 0 {
		t.Errorf("gh ran %d times for the main space", n)
	}

	// On a branch: the worktree is the user's now, and stays.
	testkit.Git(t, filepath.Join(root, "gadget"), "switch", "-q", "-c", "mine")
	a = AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"gadget"}}))
	if r := a.Results[0]; r.Outcome != askspaceKept || r.Note != "is on branch mine" {
		t.Errorf("a worktree on a branch: %+v", r)
	}

	// Cleaning up removes every worktree, but not without force while one holds a commit no ref
	// does; the clones stay.
	testkit.Git(t, filepath.Join(root, "gadget"), "switch", "-q", "--detach")
	rec = e.Remove(t, root, false)
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || !reflect.DeepEqual(got["commits"], []any{"widget"}) ||
		got["error"] != "widget has commits no branch holds: Force removes them too" {
		t.Fatalf("remove of a worktree with a commit of its own: %d %s", rec.Code, rec.Body)
	}
	if rec = e.Remove(t, root, true); rec.Code != http.StatusOK {
		t.Fatalf("forced remove: %d %s", rec.Code, rec.Body)
	}
	for _, clone := range []string{widgetClone, gadgetClone, filepath.Join(e.src, "gizmo")} {
		if trees := askspaceWorktrees(t, clone); len(trees) != 1 {
			t.Errorf("%s still records %q", clone, trees)
		}
	}
	if !slices.Equal(fsx.DirNames(e.Spaces), []string{}) || !slices.Equal(fsx.DirNames(e.src), []string{"gadget", "gizmo", "widget"}) {
		t.Errorf("spaces %q, clones %q", fsx.DirNames(e.Spaces), fsx.DirNames(e.src))
	}
}

// A space deleted by hand leaves its worktree recorded in the clone; opening it again clears that
// record and makes it anew.
func TestAskspaceDeletedByHand(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "x.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/3/head")
	link := e.PR(t, "widget", 3, "X", "main", head)
	AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	root := filepath.Join(e.Spaces, "pr-widget-3")
	if err := os.RemoveAll(root); err != nil {
		t.Fatal(err)
	}
	a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	if !a.New || a.Results[0].Outcome != AskspaceAdded || gitpkg.RevParse(t, filepath.Join(root, "widget"), "HEAD") != head {
		t.Errorf("made again: %+v", a)
	}
	if trees := askspaceWorktrees(t, clone); len(trees) != 2 || trees[1] != filepath.Join(root, "widget") {
		t.Errorf("the clone records %q", trees)
	}
}

// What the routes refuse, and that a refusal leaves everything as it was.
func TestAskspaceRefusals(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "x.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/5/head")
	link := e.PR(t, "widget", 5, "X", "main", head)
	_, other := e.Repo(t, "other", "main")
	testkit.Git(t, other, "remote", "set-url", "origin", "git@github.com:elsewhere/other.git")
	e.PR(t, "other", 6, "Y", "main", head)
	e.PR(t, "widget", 8, "Gone", "main", head) // refs/pull/8/head is not on origin
	e.PR(t, "widget", 11, "Odd base", "-x", head)
	e.Repo(t, "my_repo", "main")
	e.Repo(t, "my-repo", "main")
	squat := filepath.Join(e.Spaces, "pr-widget-12")
	testkit.WriteFile(t, filepath.Join(squat, "mine.txt"), "mine\n")
	e.PR(t, "widget", 12, "Squatted", "main", head)
	refs := testkit.AskspaceRefs(t, clone)

	for _, c := range []struct {
		name string
		body map[string]any
		code int
		want string
	}{
		{"no kind", map[string]any{"url": link}, http.StatusBadRequest, "bad kind"},
		{"a link that is no PR", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/issues/5"}, http.StatusBadRequest, "not a pull request link"},
		{"a PR's files tab", map[string]any{"kind": "pr", "url": link + "/files"}, http.StatusBadRequest, "not a pull request link"},
		{"no repo to fetch into", map[string]any{"kind": "pr", "url": "https://github.com/acme/nowhere/pull/5"}, http.StatusNotFound, "no clone of nowhere"},
		{"a clone of another repo", map[string]any{"kind": "pr", "url": "https://github.com/acme/other/pull/6"}, http.StatusConflict, "is elsewhere/other, not acme/other"},
		{"a PR gh cannot find", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/404"}, http.StatusBadGateway, "Could not resolve"},
		{"a PR origin lacks", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/8"}, http.StatusBadGateway, "cannot fetch"},
		{"a base branch that reads as an option", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/11"}, http.StatusBadGateway, "no branch name"},
		{"a folder of the space's name that is none", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/12"}, http.StatusConflict, "is no space Workbench made"},
		{"no repos", map[string]any{"kind": "main", "repos": []string{}}, http.StatusBadRequest, "pick a repo"},
		{"a repo with no clone", map[string]any{"kind": "main", "repos": []string{"widget", "../widget"}}, http.StatusBadRequest, "is no clone"},
		{"two repos in one folder", map[string]any{"kind": "main", "repos": []string{"my_repo", "my-repo"}}, http.StatusBadRequest, "would share the folder my-repo"},
	} {
		rec := e.Open(t, c.body)
		if rec.Code != c.code || !strings.Contains(testkit.ErrorOf(t, rec), c.want) {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
	}
	if names := fsx.DirNames(e.Spaces); !slices.Equal(names, []string{"pr-widget-12"}) || !slices.Equal(fsx.DirNames(squat), []string{"mine.txt"}) {
		t.Errorf("a refusal made or changed something: %q", names)
	}
	if got := testkit.AskspaceRefs(t, clone); !slices.Equal(got, refs) {
		t.Errorf("a refusal fetched into the clone: %q", got)
	}
	if lines := e.Journal(t); len(lines) != 0 {
		t.Errorf("journal %v", lines)
	}

	// Not JSON, a request of another site, a space being opened meanwhile
	req := httptest.NewRequest("POST", "/api/askspaces", strings.NewReader(`kind=pr`))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("a form: %d", rec.Code)
	}
	req = httptest.NewRequest("POST", "/api/askspaces", strings.NewReader(`{"kind":"pr","url":"`+link+`"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("another site's request: %d", rec.Code)
	}
	e.As.Claim("pr-widget-5")
	if rec := e.Open(t, map[string]any{"kind": "pr", "url": link}); rec.Code != http.StatusConflict || !strings.Contains(testkit.ErrorOf(t, rec), "being made") {
		t.Errorf("while being made: %d %s", rec.Code, rec.Body)
	}
	e.As.Release("pr-widget-5")
	if rec := e.lookup(t, "https://github.com/acme/other/pull/6"); rec.Code != http.StatusConflict {
		t.Errorf("lookup of a clone of another repo: %d %s", rec.Code, rec.Body)
	}
}

// While GitHub is off a PR space is refused, its lookup too, 503 before gh would run and with nothing
// fetched or made; a bad link is still a bad link, and a main space, which takes no gh, opens.
func TestAskspaceGitHubOff(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "x.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/5/head")
	link := e.PR(t, "widget", 5, "X", "main", head)
	refs := testkit.AskspaceRefs(t, clone)
	e.Srv.Cfg.Tools = &configpkg.ToolsFound{Twg: true}

	for name, rec := range map[string]*httptest.ResponseRecorder{"open": e.Open(t, map[string]any{"kind": "pr", "url": link}), "lookup": e.lookup(t, link)} {
		if rec.Code != http.StatusServiceUnavailable || testkit.ErrorOf(t, rec) != github.ErrGitHubOff.Error() {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	if rec := e.Open(t, map[string]any{"kind": "pr", "url": link + "/files"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad link: %d %s", rec.Code, rec.Body)
	}
	if calls := e.ghCalls(t); len(calls) != 0 {
		t.Errorf("gh ran: %q", calls)
	}
	if got := testkit.AskspaceRefs(t, clone); !slices.Equal(got, refs) || len(fsx.DirNames(e.Spaces)) != 0 {
		t.Errorf("refs %q, spaces %q", got, fsx.DirNames(e.Spaces))
	}
	if a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget"}})); a.Path != filepath.Join(e.Spaces, "main") {
		t.Errorf("the main space at %s", a.Path)
	}
}

// Without clones_dir there are no main clones: no repo to offer, and neither a PR space nor a main
// space to make, each refusal saying to set clones_dir.
func TestAskspaceWithoutClones(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, _ := e.Repo(t, "widget", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "x.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/5/head")
	link := e.PR(t, "widget", 5, "X", "main", head)
	e.As.Ops().SrcDir = ""

	if rec := testkit.Call(t, e.Mux, "GET", "/api/askspaces/repos", nil); strings.TrimSpace(rec.Body.String()) != `{"repos":[]}` {
		t.Errorf("repos offered: %d %s", rec.Code, rec.Body)
	}
	for name, c := range map[string]struct {
		body map[string]any
		code int
		want string
	}{
		"a PR space":   {map[string]any{"kind": "pr", "url": link}, http.StatusNotFound, "no clone of widget: " + ErrNoClones.Error()},
		"a main space": {map[string]any{"kind": "main", "repos": []string{"widget"}}, http.StatusBadRequest, "widget is no clone: " + ErrNoClones.Error()},
	} {
		if rec := e.Open(t, c.body); rec.Code != c.code || testkit.ErrorOf(t, rec) != c.want {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	if names := fsx.DirNames(e.Spaces); len(names) != 0 {
		t.Errorf("spaces made %q", names)
	}
}

// Cleaning up removes only an ask space: a real folder pr-<repo>-<n> or main directly in spaces_dir
// holding its marker. Without force it refuses a folder holding anything else; forced, it goes whole.
func TestAskspaceRemoveSafety(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, _ := e.Repo(t, "widget", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "x.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/5/head")
	a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": e.PR(t, "widget", 5, "X", "main", head)}))
	task := filepath.Join(e.Spaces, "task-notes")
	testkit.WriteFile(t, filepath.Join(task, "TASK.md"), "# notes\n")
	unmarked := filepath.Join(e.Spaces, "pr-widget-6")
	testkit.WriteFile(t, filepath.Join(unmarked, "keep.txt"), "keep\n")
	outside := filepath.Join(e.Root, "pr-widget-5")
	testkit.WriteFile(t, filepath.Join(outside, spacespkg.AskspaceMarker), `{"kind":"pr"}`)
	link := filepath.Join(e.Spaces, "pr-link-1")
	if err := os.Symlink(a.Path, link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{task, unmarked, outside, link, e.Spaces, e.Root, a.Path + "/widget", a.Path + "/../pr-widget-6", "pr-widget-5", ""} {
		if rec := e.Remove(t, path, true); rec.Code != http.StatusBadRequest {
			t.Errorf("remove %q: %d %s", path, rec.Code, rec.Body)
		}
	}
	for _, path := range []string{filepath.Join(task, "TASK.md"), filepath.Join(unmarked, "keep.txt"), filepath.Join(outside, spacespkg.AskspaceMarker), link, filepath.Join(a.Path, "widget", "x.go")} {
		if _, err := os.Lstat(path); err != nil {
			t.Errorf("%s: %v", path, err)
		}
	}

	testkit.WriteFile(t, filepath.Join(a.Path, "notes.md"), "mine\n")
	rec := e.Remove(t, a.Path, false)
	got := testkit.Decode[map[string]any](t, rec)
	if rec.Code != http.StatusConflict || !reflect.DeepEqual(got["others"], []any{"notes.md"}) || !reflect.DeepEqual(got["dirty"], []any{}) {
		t.Fatalf("remove with a file besides the worktree: %d %s", rec.Code, rec.Body)
	}
	if got["error"] != "the folder also holds notes.md: Force removes them too" {
		t.Errorf("error %q", got["error"])
	}
	if rec := e.Remove(t, a.Path, true); rec.Code != http.StatusOK {
		t.Fatalf("forced: %d %s", rec.Code, rec.Body)
	}
	if names := fsx.DirNames(e.Spaces); !slices.Equal(names, []string{"pr-link-1", "pr-widget-6", "task-notes"}) {
		t.Errorf("spaces left %q", names)
	}
}

// GET /api/askspaces lists the workspaces that are ask spaces, with their marks: neither a task
// space nor a folder named as a space without its marker.
func TestAskspaceList(t *testing.T) {
	e := NewAskspaceEnv(t)
	work, _ := e.Repo(t, "widget", "main")
	head := gitpkg.AskspaceCommitFile(t, work, "x.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/5/head")
	link := e.PR(t, "widget", 5, "X", "main", head)
	AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget"}}))
	testkit.WriteFile(t, filepath.Join(e.Spaces, "task-notes", "TASK.md"), "# notes\n")
	testkit.WriteFile(t, filepath.Join(e.Spaces, "pr-widget-6", "keep.txt"), "keep\n")
	e.Srv.Discover()

	rec := testkit.Call(t, e.Mux, "GET", "/api/askspaces", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var got []string
	for _, l := range testkit.Decode[[]AskspaceListed](t, rec) {
		got = append(got, l.Project+" "+l.Kind+" "+l.Path+" "+l.URL+" "+l.Base)
	}
	want := []string{"main main " + filepath.Join(e.Spaces, "main") + "  ", "pr-widget-5 pr " + filepath.Join(e.Spaces, "pr-widget-5") + " " + link + " origin/main"}
	if !slices.Equal(got, want) {
		t.Errorf("listed %q", got)
	}
}

// The routes exist where the terminals do.
func TestAskspaceRoutes(t *testing.T) {
	for listen, want := range map[string]int{"127.0.0.1:7878": http.StatusOK, "0.0.0.0:7878": http.StatusNotFound} {
		s := server.ServerWith(&configpkg.Config{Listen: listen, SpacesDir: t.TempDir()})
		mux := http.NewServeMux()
		registerAskspaces(s, mux)
		mux.Handle("/", http.NotFoundHandler())
		if rec := testkit.Call(t, mux, "GET", "/api/askspaces", nil); rec.Code != want {
			t.Errorf("listening on %s: %d", listen, rec.Code)
		}
	}
}

// The folder names a pull request's space and a repo's worktree take, as web/askspaceutil.js spells
// them too.
func TestAskspaceNames(t *testing.T) {
	var fx struct {
		PRs []struct {
			URL, Name, Ref, Canonical string
		} `json:"prs"`
		Repos []struct {
			Repo, Dir string
		} `json:"repos"`
	}
	data, err := os.ReadFile(filepath.Join("testdata", "askspace", "names.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &fx); err != nil {
		t.Fatal(err)
	}
	for _, c := range fx.PRs {
		pr, err := spacespkg.AskspaceTargetOf(c.URL)
		switch {
		case c.Name == "" && err == nil:
			t.Errorf("%q: took it as %s", c.URL, pr.Name())
		case c.Name == "":
		case err != nil:
			t.Errorf("%q: %v", c.URL, err)
		case pr.Name() != c.Name || pr.Ref() != c.Ref || pr.URL != cmp.Or(c.Canonical, c.URL) || !spacespkg.AskspacePRNameRe.MatchString(pr.Name()):
			t.Errorf("%q: %s %s %s", c.URL, pr.Name(), pr.Ref(), pr.URL)
		}
	}
	for _, c := range fx.Repos {
		if got := spacespkg.AskspaceSlug(c.Repo); got != c.Dir {
			t.Errorf("%q: %q, want %q", c.Repo, got, c.Dir)
		}
	}
}

// The base branches the routes fetch: names git takes that never read as an option or leave refs/.
func TestAskspaceBranch(t *testing.T) {
	for name, want := range map[string]bool{
		"main": true, "release/2.1": true, "feature/x_y-z": true, "v1.0": true, "_wip": true,
		"": false, "-x": false, ".hidden": false, "/main": false, "main/": false, "a..b": false, "a//b": false, "x.lock": false,
		"a/.b": false, "a/b.lock/c": false, "ends.": false, "has space": false, "a~1": false, "a^": false, "a:b": false, "@{u}": false,
		"refs/../../x": false, strings.Repeat("a", 201): false,
	} {
		if got := askspaceBranch(name); got != want {
			t.Errorf("%q: %v", name, got)
		}
	}
}
