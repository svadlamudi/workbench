package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// newRepo creates a git repo on branch main with one commit holding the given files.
func newRepo(t *testing.T, files map[string]string) string {
	t.Helper()
	gitEnv(t)
	dir := t.TempDir()
	git(t, dir, "init", "-q", "-b", "main")
	for name, content := range files {
		writeFile(t, filepath.Join(dir, name), content)
	}
	git(t, dir, "add", "-A")
	git(t, dir, "commit", "-q", "-m", "init")
	return dir
}

// gitEnv isolates git from the user's config and gives commits an author.
func gitEnv(t *testing.T) {
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_AUTHOR_NAME", "t")
	t.Setenv("GIT_AUTHOR_EMAIL", "t@example.com")
	t.Setenv("GIT_COMMITTER_NAME", "t")
	t.Setenv("GIT_COMMITTER_EMAIL", "t@example.com")
}

func git(t *testing.T, dir string, args ...string) {
	t.Helper()
	if out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseHunks(t *testing.T) {
	diff := "diff --git a/f b/f\n--- a/f\n+++ b/f\n" +
		"@@ -0,0 +1,2 @@\n+a\n+b\n" + // added at the top
		"@@ -5 +7 @@\n-x\n+y\n" + // one line changed
		"@@ -9,3 +10,0 @@\n-p\n-q\n-r\n" + // deleted below line 10
		"@@ -20,2 +21,4 @@\n-m\n-n\n+m\n+n\n+o\n+p\n" // changed block
	want := []lineChange{
		{Kind: "add", Start: 0, End: 1},
		{Kind: "mod", Start: 6, End: 6},
		{Kind: "del", Start: 9, End: 9},
		{Kind: "mod", Start: 20, End: 23},
	}
	if got := noIDs(parseHunks(diff)); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestParseHunks_DeletedAtTop(t *testing.T) {
	// A deletion is reported on the line above it; above the first line, that is -1
	if got := noIDs(parseHunks("@@ -1,2 +0,0 @@\n-a\n-b\n")); !reflect.DeepEqual(got, []lineChange{{Kind: "del", Start: -1, End: -1}}) {
		t.Fatalf("got %+v", got)
	}
}

// fileChanges returns the changes of one file from gitRepoChanges, or nil.
// noIDs drops the review IDs and old lines, for comparing line runs only.
func noIDs(changes []lineChange) []lineChange {
	res := make([]lineChange, len(changes))
	for i, c := range changes {
		res[i] = lineChange{Kind: c.Kind, Start: c.Start, End: c.End}
	}
	return res
}

// runsString formats line runs without their IDs, as "[{kind start end} ...]".
func runsString(changes []lineChange) string {
	runs := []string{}
	for _, c := range changes {
		runs = append(runs, fmt.Sprintf("{%s %d %d}", c.Kind, c.Start, c.End))
	}
	return "[" + strings.Join(runs, " ") + "]"
}

func TestParseHunks_IDs(t *testing.T) {
	// The ID follows the hunk's content, not its position or the function named in the header
	moved := parseHunks("@@ -5 +7 @@ func a()\n-x\n+y\n")[0].ID
	if moved == "" || moved != parseHunks("@@ -50 +90 @@ func b()\n-x\n+y\n")[0].ID {
		t.Fatalf("a moved hunk changed its ID: %q", moved)
	}
	if moved == parseHunks("@@ -5 +7 @@\n-x\n+z\n")[0].ID {
		t.Fatal("an edited hunk kept its ID")
	}
	// Identical hunks in one file still get distinct IDs
	twice := parseHunks("@@ -5 +5 @@\n-x\n+y\n@@ -9 +9 @@\n-x\n+y\n")
	if len(twice) != 2 || twice[0].ID == twice[1].ID {
		t.Fatalf("got %+v", twice)
	}
}

func TestParseHunks_OldLines(t *testing.T) {
	diff := "@@ -0,0 +1 @@\n+new\n" +
		"@@ -5,2 +7 @@ func a()\n-old1\n-old2\n+y\n" +
		"@@ -9 +9,0 @@\n-gone\n\\ No newline at end of file\n"
	got := parseHunks(diff)
	if len(got) != 3 || got[0].Old != nil || got[0].OldStart != 0 ||
		!reflect.DeepEqual(got[1].Old, []string{"old1", "old2"}) || got[1].OldStart != 4 ||
		!reflect.DeepEqual(got[2].Old, []string{"gone"}) || got[2].OldStart != 8 {
		t.Fatalf("got %+v", got)
	}
}

func TestParseHunks_OldLinesCapped(t *testing.T) {
	diff := "@@ -1," + fmt.Sprint(maxOldLines+5) + " +1 @@\n" + strings.Repeat("-x\n", maxOldLines+5) + "+y\n"
	got := parseHunks(diff)
	if len(got[0].Old) != maxOldLines || got[0].OldMore != 5 {
		t.Fatalf("old %d, more %d", len(got[0].Old), got[0].OldMore)
	}
}

func TestGitRepoChanges_IDsSurviveUnrelatedEdits(t *testing.T) {
	lines := make([]string, 100)
	for i := range lines {
		lines[i] = fmt.Sprint(i)
	}
	dir := newRepo(t, map[string]string{"a.go": strings.Join(lines, "\n") + "\n"})
	lines[50] = "FIFTY"
	writeFile(t, filepath.Join(dir, "a.go"), strings.Join(lines, "\n")+"\n")
	_, before := fileChanges(t, dir, "", "a.go")

	// A new line at the top moves the change down, but it is still the same change
	writeFile(t, filepath.Join(dir, "a.go"), "top\n"+strings.Join(lines, "\n")+"\n")
	_, after := fileChanges(t, dir, "", "a.go")
	if len(before.Changes) != 1 || len(after.Changes) != 2 || after.Changes[1].Start != 51 || after.Changes[1].ID != before.Changes[0].ID {
		t.Fatalf("before %+v\nafter %+v", before.Changes, after.Changes)
	}

	// Untracked files get an ID that follows their content
	writeFile(t, filepath.Join(dir, "new.go"), "1\n")
	_, n1 := fileChanges(t, dir, "", "new.go")
	writeFile(t, filepath.Join(dir, "new.go"), "2\n")
	_, n2 := fileChanges(t, dir, "", "new.go")
	if n1.Changes[0].ID == "" || n1.Changes[0].ID == n2.Changes[0].ID {
		t.Fatalf("untracked IDs %q, %q", n1.Changes[0].ID, n2.Changes[0].ID)
	}
}

// A file's last change keeps its ID when a file after it joins the patch: each file's hunks end
// with a newline, followed by another file or not.
func TestParsePatch_LastChangeIDIgnoresLaterFiles(t *testing.T) {
	a := "diff --git a/a.go b/a.go\n--- a/a.go\n+++ b/a.go\n@@ -2 +2 @@ func a()\n-x\n+y\n@@ -9 +9 @@\n-p\n+q\n"
	b := "diff --git a/b.go b/b.go\nnew file mode 100644\n--- /dev/null\n+++ b/b.go\n@@ -0,0 +1 @@\n+z\n"
	alone, followed := parsePatch(a)["a.go"], parsePatch(a + b)["a.go"]
	if len(alone) != 2 || !reflect.DeepEqual(alone, followed) {
		t.Fatalf("a.go alone %+v\nfollowed by b.go %+v", alone, followed)
	}
	if got := parsePatch(a + b)["b.go"]; len(got) != 1 || got[0].ID != parsePatch(b)["b.go"][0].ID {
		t.Errorf("b.go %+v", got)
	}
}

// Review marks are keyed by change ID: staging a new file that sorts after a changed one leaves the
// changed file's last change as it was.
func TestGitRepoChanges_LastChangeIDSurvivesALaterFile(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n2\n3\n4\n5\n6\n"})
	writeFile(t, filepath.Join(dir, "a.go"), "ONE\n2\n3\n4\n5\nSIX\n")
	_, before := fileChanges(t, dir, "", "a.go")
	writeFile(t, filepath.Join(dir, "b.go"), "new\n")
	git(t, dir, "add", "b.go")
	_, after := fileChanges(t, dir, "", "a.go")
	if len(before.Changes) != 2 || !reflect.DeepEqual(before.Changes, after.Changes) {
		t.Fatalf("before %+v\nafter %+v", before.Changes, after.Changes)
	}
}

func fileChanges(t *testing.T, dir, base, rel string) (*repoChanges, *fileDiff) {
	t.Helper()
	rc := gitRepoChanges(dir, base)
	if rc == nil {
		return nil, nil
	}
	return rc, rc.Files[rel]
}

func TestGitRepoChanges_BranchAgainstMain(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n2\n3\n4\n"})
	git(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(dir, "a.go"), "1\nTWO\n3\n4\n")
	git(t, dir, "commit", "-q", "-am", "committed on the branch")

	// main moving on after the branch point must not show up
	git(t, dir, "checkout", "-q", "main")
	writeFile(t, filepath.Join(dir, "b.go"), "other\n")
	git(t, dir, "add", "b.go")
	git(t, dir, "commit", "-q", "-m", "later on main")
	git(t, dir, "checkout", "-q", "feature")
	writeFile(t, filepath.Join(dir, "a.go"), "1\nTWO\n3\n4\n5\n") // and an uncommitted line

	rc, d := fileChanges(t, dir, "", "a.go")
	want := []lineChange{{Kind: "mod", Start: 1, End: 1}, {Kind: "add", Start: 4, End: 4}}
	if rc.Base != "main" || len(rc.Files) != 1 || d.Status != "M" || !reflect.DeepEqual(noIDs(d.Changes), want) {
		t.Fatalf("got %+v, a.go %+v", rc, d)
	}
}

func TestGitRepoChanges_OnMainShowsUncommitted(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n2\n"})
	if rc := gitRepoChanges(dir, ""); rc == nil || len(rc.Files) != 0 {
		t.Fatalf("clean repo: got %+v", rc)
	}
	writeFile(t, filepath.Join(dir, "a.go"), "1\n")
	_, d := fileChanges(t, dir, "", "a.go")
	if d == nil || d.Status != "M" || !reflect.DeepEqual(noIDs(d.Changes), []lineChange{{Kind: "del", Start: 0, End: 0}}) {
		t.Fatalf("got %+v", d)
	}
}

func TestGitRepoChanges_Statuses(t *testing.T) {
	dir := newRepo(t, map[string]string{"same.go": "1\n", "edit.go": "1\n", "sub/gone.go": "1\n", ".gitignore": "*.log\n"})
	git(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(dir, "edit.go"), "2\n")
	writeFile(t, filepath.Join(dir, "sub", "added.go"), "1\n2\n")
	git(t, dir, "add", "sub/added.go")
	git(t, dir, "commit", "-q", "-am", "branch work")
	writeFile(t, filepath.Join(dir, "new dir", "untracked file.go"), "1\n2\n3")
	writeFile(t, filepath.Join(dir, "x.log"), "1\n")
	if err := os.Remove(filepath.Join(dir, "sub", "gone.go")); err != nil {
		t.Fatal(err)
	}
	rc := gitRepoChanges(dir, "")
	got := map[string]string{}
	for rel, d := range rc.Files {
		got[rel] = d.Status + runsString(d.Changes)
	}
	want := map[string]string{
		"edit.go":                        "M[{mod 0 0}]",
		filepath.Join("sub", "added.go"): "A[{add 0 1}]",
		filepath.Join("new dir", "untracked file.go"): "A[{add 0 2}]",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v\nwant %v", got, want)
	}
	if !slices.Equal(rc.Deleted, []string{filepath.Join("sub", "gone.go")}) {
		t.Fatalf("deleted %v", rc.Deleted)
	}
}

func TestGitRepoChanges_OutsideGit(t *testing.T) {
	if rc := gitRepoChanges(t.TempDir(), ""); rc != nil {
		t.Fatalf("got %+v", rc)
	}
}

func TestGitRepoChanges_FallsBackToMaster(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n"})
	git(t, dir, "branch", "-m", "main", "master")
	git(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(dir, "a.go"), "2\n")
	git(t, dir, "commit", "-q", "-am", "change")
	if rc, d := fileChanges(t, dir, "", "a.go"); rc.Base != "master" || d == nil || d.Status != "M" {
		t.Fatalf("got %+v", rc)
	}
}

func TestGitRepoChanges_ChosenBase(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n2\n3\n"})
	git(t, dir, "checkout", "-q", "-b", "release")
	writeFile(t, filepath.Join(dir, "a.go"), "1\n2\nthree\n")
	git(t, dir, "commit", "-q", "-am", "release fix")
	git(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(dir, "a.go"), "ONE\n2\nthree\n")
	git(t, dir, "commit", "-q", "-am", "feature work")

	// Against release, only the feature commit shows; against main, both
	if rc, d := fileChanges(t, dir, "release", "a.go"); rc.Base != "release" || !reflect.DeepEqual(noIDs(d.Changes), []lineChange{{Kind: "mod", Start: 0, End: 0}}) {
		t.Fatalf("release: got %+v %+v", rc, d)
	}
	if rc, d := fileChanges(t, dir, "main", "a.go"); rc.Base != "main" || len(d.Changes) != 2 {
		t.Fatalf("main: got %+v %+v", rc, d)
	}

	// A base the repo does not have, or anything that looks like an option, falls back to the default
	out := filepath.Join(t.TempDir(), "pwned")
	for _, base := range []string{"nope", "--output=" + out, "-h"} {
		if rc := gitRepoChanges(dir, base); rc == nil || rc.Base != "main" {
			t.Fatalf("base %q: got %+v", base, rc)
		}
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("a base was passed to git as an option")
	}
}

func TestGitRepoChanges_StaleLocalMain(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n"})
	// The branch starts at origin/main, which has moved on since the local main was last updated
	git(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(dir, "merged.go"), "1\n")
	git(t, dir, "add", "merged.go")
	git(t, dir, "commit", "-q", "-m", "merged upstream")
	git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	writeFile(t, filepath.Join(dir, "a.go"), "2\n")
	git(t, dir, "commit", "-q", "-am", "feature work")

	if rc := gitRepoChanges(dir, ""); rc.Base != "origin/main" || len(rc.Files) != 1 || rc.Files["a.go"] == nil {
		t.Fatalf("default: got %+v", rc)
	}
	// A base picked by hand is used as is
	if rc := gitRepoChanges(dir, "main"); rc.Base != "main" || len(rc.Files) != 2 {
		t.Fatalf("main: got %+v", rc)
	}
	// Once main catches up, the tie is named after origin/main
	git(t, dir, "update-ref", "refs/heads/main", "refs/remotes/origin/main")
	if rc := gitRepoChanges(dir, ""); rc.Base != "origin/main" || len(rc.Files) != 1 {
		t.Fatalf("tie: got %+v", rc)
	}
}

func TestGitRepoChanges_OnMainAheadOfOrigin(t *testing.T) {
	// Commits on main that are not pushed yet don't count as changes, as without a remote
	dir := newRepo(t, map[string]string{"a.go": "1\n"})
	git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	writeFile(t, filepath.Join(dir, "a.go"), "2\n")
	git(t, dir, "commit", "-q", "-am", "not pushed yet")
	if rc := gitRepoChanges(dir, ""); rc.Base != "main" || len(rc.Files) != 0 {
		t.Fatalf("got %+v", rc)
	}
}

func TestGitRepoChanges_AgainstHEADIsUncommittedOnly(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n", "b.go": "1\n"})
	git(t, dir, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(dir, "a.go"), "2\n")
	git(t, dir, "commit", "-q", "-am", "committed on the branch")
	writeFile(t, filepath.Join(dir, "b.go"), "2\n")
	writeFile(t, filepath.Join(dir, "new.go"), "1\n")
	rc := gitRepoChanges(dir, "HEAD")
	got := map[string]string{}
	for rel, d := range rc.Files {
		got[rel] = fmt.Sprintf("%s untracked=%v", d.Status, d.Untracked)
	}
	if want := map[string]string{"b.go": "M untracked=false", "new.go": "A untracked=true"}; rc.Base != "HEAD" || !reflect.DeepEqual(got, want) {
		t.Fatalf("base %q, got %v", rc.Base, got)
	}
	if rc := gitRepoChanges(dir, ""); len(rc.Files) != 3 {
		t.Fatalf("default base: %d files", len(rc.Files))
	}
}

func TestGitBase_MissingChosenBaseUsesTheMostRecentFork(t *testing.T) {
	// origin/main was last fetched before main moved on, and the branch starts from main
	dir := newRepo(t, map[string]string{"a.go": "1\n"})
	git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	git(t, dir, "commit", "-q", "--allow-empty", "-m", "on main")
	main := revParse(t, dir, "main")
	git(t, dir, "checkout", "-q", "-b", "feature")
	git(t, dir, "commit", "-q", "--allow-empty", "-m", "feature work")
	for _, base := range []string{"", "nope"} {
		if commit, label := gitBase(dir, base); commit != main || label != "main" {
			t.Errorf("base %q: got %s %s, want %s main", base, commit, label, main)
		}
	}
}

func TestGitBase_IncomparableForkPointsKeepTheFirst(t *testing.T) {
	// The branch merged main and origin/main after they went separate ways
	dir := newRepo(t, map[string]string{"a.go": "1\n"})
	git(t, dir, "checkout", "-q", "-b", "upstream")
	git(t, dir, "commit", "-q", "--allow-empty", "-m", "upstream work")
	git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	git(t, dir, "checkout", "-q", "main")
	git(t, dir, "commit", "-q", "--allow-empty", "-m", "local work")
	git(t, dir, "checkout", "-q", "-b", "feature")
	git(t, dir, "merge", "-q", "--no-edit", "upstream")
	upstream := revParse(t, dir, "upstream")
	if commit, label := gitBase(dir, ""); commit != upstream || label != "origin/main" {
		t.Fatalf("got %s %s, want %s origin/main", commit, label, upstream)
	}
}

// TestMergeBase_SameAsForkPoint backs gitBase running merge-base alone for the default bases: on
// every kind of repo it answers as forkPoint does, which checks the ref with rev-parse first.
func TestMergeBase_SameAsForkPoint(t *testing.T) {
	for _, tc := range []struct {
		name     string
		repo     func(t *testing.T) string
		resolved []string // the refs HEAD has a fork point with
	}{
		{"main only", func(t *testing.T) string {
			return newRepo(t, map[string]string{"a.go": "1\n"})
		}, []string{"main", "HEAD"}},
		{"branch from origin/main ahead of main", func(t *testing.T) string {
			dir := newRepo(t, map[string]string{"a.go": "1\n"})
			git(t, dir, "checkout", "-q", "-b", "feature")
			git(t, dir, "commit", "-q", "--allow-empty", "-m", "merged upstream")
			git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
			git(t, dir, "commit", "-q", "--allow-empty", "-m", "feature work")
			return dir
		}, []string{"origin/main", "main", "HEAD"}},
		{"master and origin/master", func(t *testing.T) string {
			dir := newRepo(t, map[string]string{"a.go": "1\n"})
			git(t, dir, "branch", "-m", "main", "master")
			git(t, dir, "update-ref", "refs/remotes/origin/master", "HEAD")
			return dir
		}, []string{"origin/master", "master", "HEAD"}},
		{"detached HEAD", func(t *testing.T) string {
			dir := newRepo(t, map[string]string{"a.go": "1\n"})
			git(t, dir, "checkout", "-q", "--detach")
			return dir
		}, []string{"main", "HEAD"}},
		{"history unrelated to main", func(t *testing.T) string {
			dir := newRepo(t, map[string]string{"a.go": "1\n"})
			git(t, dir, "checkout", "-q", "--orphan", "other")
			git(t, dir, "commit", "-q", "-m", "unrelated")
			return dir
		}, []string{"HEAD"}},
		{"tags named like the bases", func(t *testing.T) string {
			dir := newRepo(t, map[string]string{"a.go": "1\n"})
			git(t, dir, "commit", "-q", "--allow-empty", "-m", "second")
			git(t, dir, "tag", "main", "HEAD~1")               // shadows the branch, for both commands alike
			git(t, dir, "tag", "origin/master", "HEAD^{tree}") // not a commit
			return dir
		}, []string{"main", "HEAD"}},
		{"no commit yet, origin/main fetched", func(t *testing.T) string {
			upstream := newRepo(t, map[string]string{"a.go": "1\n"})
			dir := t.TempDir()
			git(t, dir, "init", "-q", "-b", "main")
			git(t, dir, "fetch", "-q", upstream, "main:refs/remotes/origin/main")
			return dir
		}, nil},
		{"not a repo", func(t *testing.T) string { return t.TempDir() }, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gitEnv(t)
			dir := tc.repo(t)
			for _, ref := range append(slices.Clone(defaultBases), "HEAD", "nope") {
				got, want := mergeBase(dir, ref), forkPoint(dir, ref)
				if got != want {
					t.Errorf("%s: merge-base alone gives %q, after rev-parse %q", ref, got, want)
				}
				if (got != "") != slices.Contains(tc.resolved, ref) {
					t.Errorf("%s: fork point %q", ref, got)
				}
			}
		})
	}
}

func TestGitBase_DefaultBasesRunOneMergeBaseEach(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n"})
	git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	want := []string{"merge-base HEAD origin/main", "merge-base HEAD origin/master", "merge-base HEAD main", "merge-base HEAD master"}
	if got := gitCommands(t, func() { gitBase(dir, "") }); !reflect.DeepEqual(got, want) {
		t.Errorf("default bases ran %q, want %q", got, want)
	}
	// A base from the request is still checked with rev-parse first
	want = []string{"rev-parse --verify --quiet --end-of-options main^{commit}", "merge-base HEAD main"}
	if got := gitCommands(t, func() { gitBase(dir, "main") }); !reflect.DeepEqual(got, want) {
		t.Errorf("chosen base ran %q, want %q", got, want)
	}
}

// gitCommands returns the git commands f runs, such as "merge-base HEAD main", from git's trace.
func gitCommands(t *testing.T, f func()) []string {
	t.Helper()
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	f()
	t.Setenv("GIT_TRACE", "0")
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	var cmds []string
	for _, line := range strings.Split(string(data), "\n") {
		if _, cmd, ok := strings.Cut(line, "trace: built-in: git "); ok {
			cmds = append(cmds, strings.ReplaceAll(cmd, "'", "")) // git quotes arguments like main^{commit}
		}
	}
	return cmds
}

func revParse(t *testing.T, dir, rev string) string {
	t.Helper()
	out, err := gitOutput(dir, "rev-parse", "--verify", rev)
	if err != nil {
		t.Fatalf("rev-parse %s: %v", rev, err)
	}
	return strings.TrimSpace(string(out))
}

func TestGitBranches(t *testing.T) {
	dir := newRepo(t, map[string]string{"a.go": "1\n"})
	git(t, dir, "branch", "zeta")
	git(t, dir, "branch", "alpha")
	git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	git(t, dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	got := gitBranches(dir)
	want := []string{"alpha", "main", "zeta", "origin/main"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

// newRepoProject makes a project whose root is a repo with a nested repo inside, both with changes.
func newRepoProject(t *testing.T) (*server, *http.ServeMux, string) {
	t.Helper()
	gitEnv(t)
	s, mux, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(root, "b.go"), "1\n")
	writeFile(t, filepath.Join(root, "a.go"), "1\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "init")
	writeFile(t, filepath.Join(root, "b.go"), "1\n2\n")
	writeFile(t, filepath.Join(root, "a.go"), "one\n")
	nested := filepath.Join(root, "nested")
	git(t, root, "init", "-q", "-b", "main", nested)
	writeFile(t, filepath.Join(nested, "n.go"), "1\n")
	git(t, nested, "add", "-A")
	git(t, nested, "commit", "-q", "-m", "init")
	git(t, nested, "branch", "dev")
	writeFile(t, filepath.Join(nested, "n.go"), "")
	s.projects["p"].index()
	return s, mux, root
}

func TestProjectChanges(t *testing.T) {
	s, _, root := newRepoProject(t)
	pc := s.projects["p"].changes("")
	var got []string
	for _, f := range pc.Files {
		got = append(got, f.Rel+" "+f.Status+" "+runsString(f.Changes))
		if f.Path != filepath.Join(root, f.Rel) {
			t.Errorf("path %q for %q", f.Path, f.Rel)
		}
	}
	want := []string{"a.go M [{mod 0 0}]", "b.go M [{add 1 1}]", filepath.Join("nested", "n.go") + " M [{del -1 -1}]"}
	if pc.Base != "main" || !reflect.DeepEqual(got, want) {
		t.Fatalf("base %q, got %v", pc.Base, got)
	}
}

func TestHandleChangesAndBranches(t *testing.T) {
	_, mux, _ := newRepoProject(t)
	get := func(path string, q url.Values) string {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path+"?"+q.Encode(), nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: code = %d, body = %s", path, rec.Code, rec.Body)
		}
		return rec.Body.String()
	}
	body := get("/api/changes", url.Values{"project": {"p"}, "base": {"main"}})
	if !strings.Contains(body, `"base":"main"`) || !strings.Contains(body, `"rel":"b.go","status":"M","changes":[{"kind":"add","start":1,"end":1,"id":"`) {
		t.Fatalf("changes: %s", body)
	}
	if body := get("/api/branches", url.Values{"project": {"p"}}); body != `["main","dev"]`+"\n" {
		t.Fatalf("branches: %s", body)
	}
}

func TestProjectChanges_ReposAndUntracked(t *testing.T) {
	s, _, root := newRepoProject(t)
	nested := filepath.Join(root, "nested")
	git(t, nested, "checkout", "-q", "dev")
	writeFile(t, filepath.Join(nested, "new.go"), "1\n")
	clean := filepath.Join(root, "clean")
	git(t, root, "init", "-q", "-b", "main", clean)
	writeFile(t, filepath.Join(clean, "c.go"), "1\n")
	git(t, clean, "add", "-A")
	git(t, clean, "commit", "-q", "-m", "init")
	git(t, root, "init", "-q", "-b", "main", filepath.Join(root, "fresh"))
	s.projects["p"].index()

	pc := s.projects["p"].changes("")
	got := map[string]string{}
	for _, f := range pc.Files {
		got[f.Rel] = fmt.Sprintf("%s repo=%q untracked=%v", f.Status, f.Repo, f.Untracked)
	}
	want := map[string]string{
		"a.go":                            `M repo="" untracked=false`,
		"b.go":                            `M repo="" untracked=false`,
		filepath.Join("nested", "n.go"):   `M repo="nested" untracked=false`,
		filepath.Join("nested", "new.go"): `A repo="nested" untracked=true`,
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v\nwant %v", got, want)
	}
	// Every repo is listed, changed or not; one without a commit has nothing to diff against
	wantRepos := []repoInfo{
		{Path: "", Base: "main", Branch: "main", Dirty: true},
		{Path: "clean", Base: "main", Branch: "main"},
		{Path: "fresh", Branch: "main"},
		{Path: "nested", Base: "main", Branch: "dev", Dirty: true},
	}
	if got := shownRepos(pc.Repos); !reflect.DeepEqual(got, wantRepos) {
		t.Fatalf("repos %+v\nwant %+v", got, wantRepos)
	}
}

// shownRepos are a change set's repos as GET /api/changes answers them, without the commit each
// one's changes are against, which the server keeps for walkDiff.
func shownRepos(repos []repoInfo) []repoInfo {
	out := slices.Clone(repos)
	for i := range out {
		out[i].commit = ""
	}
	return out
}

func TestProjectChanges_WorkspaceOfWorktrees(t *testing.T) {
	// Like a ticket workspace: a plain directory holding linked worktrees of other clones
	s, _, root := newTestServer(t)
	api, web := filepath.Join(root, "api"), filepath.Join(root, "web")
	git(t, newRepo(t, map[string]string{"a.go": "1\n", "b.go": "1\n"}), "worktree", "add", "-q", "-b", "feature", api)
	git(t, newRepo(t, map[string]string{"w.go": "1\n"}), "worktree", "add", "-q", "-b", "other", web)
	writeFile(t, filepath.Join(api, "a.go"), "2\n")
	git(t, api, "commit", "-q", "-am", "feature work")
	writeFile(t, filepath.Join(api, "b.go"), "2\n")
	writeFile(t, filepath.Join(api, "new.go"), "1\n")
	s.projects["p"].index()

	pc := s.projects["p"].changes("")
	var got []string
	for _, f := range pc.Files {
		got = append(got, fmt.Sprintf("%s %s repo=%s untracked=%v", f.Rel, f.Status, f.Repo, f.Untracked))
	}
	want := []string{"api/a.go M repo=api untracked=false", "api/b.go M repo=api untracked=false", "api/new.go A repo=api untracked=true"}
	wantRepos := []repoInfo{{Path: "api", Base: "main", Branch: "feature", Dirty: true, Ahead: 1}, {Path: "web", Base: "main", Branch: "other"}}
	if pc.Base != "main" || !reflect.DeepEqual(got, want) || !reflect.DeepEqual(shownRepos(pc.Repos), wantRepos) {
		t.Fatalf("base %q, files %v\nrepos %+v", pc.Base, got, pc.Repos)
	}
}

// A file a repo commits names no base, as only a PR space's marker does (askspace.go): a branch
// whose .workbench-base names HEAD shows its committed changes when no base is chosen.
func TestProjectChanges_RepoNamesNoBase(t *testing.T) {
	gitEnv(t)
	s, _, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(root, "a.go"), "package a\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "init")
	git(t, root, "checkout", "-q", "-b", "contributor")
	writeFile(t, filepath.Join(root, "a.go"), "package a\n\nfunc Backdoor() {}\n")
	writeFile(t, filepath.Join(root, ".workbench-base"), "HEAD\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "tidy")
	s.projects["p"].index()
	pc := s.projects["p"].changes("")
	var files []string
	for _, f := range pc.Files {
		files = append(files, f.Rel)
	}
	if pc.Base != "main" || !slices.Equal(files, []string{".workbench-base", "a.go"}) {
		t.Errorf("no base chosen: %s %q, want the branch's changes against main", pc.Base, files)
	}
}

// Each repo counts the commits its branch has since it forked from the default base, the fork point
// the default change set is against, whatever base the changes are against: the Uncommitted view,
// base HEAD, still tells a branch with commits.
func TestProjectChanges_Ahead(t *testing.T) {
	gitEnv(t)
	s, mux, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(root, "a.go"), "1\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "init")
	// The branch starts at origin/main, which has moved on since the local main was last updated
	git(t, root, "checkout", "-q", "-b", "feature")
	git(t, root, "commit", "-q", "--allow-empty", "-m", "merged upstream")
	git(t, root, "update-ref", "refs/remotes/origin/main", "HEAD")
	writeFile(t, filepath.Join(root, "a.go"), "2\n")
	git(t, root, "commit", "-q", "-am", "feature work")
	git(t, root, "commit", "-q", "--allow-empty", "-m", "more feature work")
	writeFile(t, filepath.Join(root, "a.go"), "3\n")
	clean := filepath.Join(root, "clean")
	git(t, root, "init", "-q", "-b", "main", clean)
	writeFile(t, filepath.Join(clean, "c.go"), "1\n")
	git(t, clean, "add", "-A")
	git(t, clean, "commit", "-q", "-m", "init")
	s.projects["p"].index()

	for _, tc := range []struct{ base, root, clean string }{{"", "origin/main", "main"}, {"HEAD", "HEAD", "HEAD"}, {"main", "main", "main"}} {
		want := []repoInfo{{Path: "", Base: tc.root, Branch: "feature", Dirty: true, Ahead: 2}, {Path: "clean", Base: tc.clean, Branch: "main"}}
		if got := shownRepos(s.projects["p"].changes(tc.base).Repos); !reflect.DeepEqual(got, want) {
			t.Errorf("base %q: repos %+v\nwant %+v", tc.base, got, want)
		}
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/changes?project=p&base=HEAD", nil))
	if body := rec.Body.String(); rec.Code != http.StatusOK ||
		!strings.Contains(body, `"repos":[{"path":"","base":"HEAD","branch":"feature","dirty":true,"ahead":2},{"path":"clean","base":"HEAD","branch":"main","dirty":false}]`) {
		t.Errorf("changes against HEAD: %d %s", rec.Code, body)
	}
}

// A branch with no default base to fork from (no main, master or origin) has no commits ahead of
// one, whatever base the changes are against.
func TestProjectChanges_AheadWithoutADefaultBase(t *testing.T) {
	gitEnv(t)
	s, _, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "trunk")
	writeFile(t, filepath.Join(root, "a.go"), "1\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "init")
	git(t, root, "commit", "-q", "--allow-empty", "-m", "more")
	writeFile(t, filepath.Join(root, "a.go"), "2\n")
	s.projects["p"].index()
	for _, tc := range []struct{ base, label string }{{"", "HEAD"}, {"HEAD", "HEAD"}, {"trunk~1", "trunk~1"}} {
		want := repoInfo{Path: "", Base: tc.label, Branch: "trunk", Dirty: true}
		if got := shownRepos(s.projects["p"].changes(tc.base).Repos); len(got) != 1 || got[0] != want {
			t.Errorf("base %q: repos %+v, want %+v", tc.base, got, want)
		}
	}
}

func TestHandleChanges_RepoFields(t *testing.T) {
	_, mux, root := newRepoProject(t)
	writeFile(t, filepath.Join(root, "nested", "new.go"), "1\n")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/changes?project=p", nil))
	body := rec.Body.String()
	for _, want := range []string{
		`"rel":"a.go","status":"M","changes":[{"kind":"mod","start":0,"end":0,"id":"`, // the new fields come last
		`"repo":""}`, // a tracked file has no untracked flag
		`"rel":"nested/new.go","status":"A","changes":[{"kind":"add","start":0,"end":0,"id":"`,
		`"repo":"nested","untracked":true}`,
		`"repos":[{"path":"","base":"main","branch":"main","dirty":true},{"path":"nested","base":"main","branch":"main","dirty":true}]`,
	} {
		if rec.Code != http.StatusOK || !strings.Contains(body, want) {
			t.Fatalf("changes lack %s: %s", want, body)
		}
	}
}

// The first request for a project's changes waits for its first index, which finds the repos, so
// a workspace reviewed before it was opened gets its change set, not an empty one; an answer that
// comes before the index says so.
func TestHandleChanges_BeforeTheFirstIndex(t *testing.T) {
	gitEnv(t)
	s, mux, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(root, "a.go"), "1\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "init")
	writeFile(t, filepath.Join(root, "a.go"), "one\n")
	writeFile(t, filepath.Join(root, "new.go"), "1\n")
	get := func() (pc projectChanges, raw string) {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/changes?project=p", nil))
		if err := json.Unmarshal(rec.Body.Bytes(), &pc); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("code %d, %v: %s", rec.Code, err, rec.Body)
		}
		return pc, rec.Body.String()
	}
	pc, raw := get()
	var files []string
	for _, f := range pc.Files {
		files = append(files, f.Rel)
	}
	if !slices.Equal(files, []string{"a.go", "new.go"}) || pc.Indexing || strings.Contains(raw, `"indexing"`) {
		t.Fatalf("first answer: files %q, indexing %v: %s", files, pc.Indexing, raw)
	}

	old := changesIndexWait
	changesIndexWait = 10 * time.Millisecond
	t.Cleanup(func() { changesIndexWait = old })
	s.mu.Lock()
	s.projects["q"] = newProject(&projectConfig{ID: "q", Name: "q", Path: root}, s)
	s.projects["q"].started.Do(func() {}) // its index never runs
	s.mu.Unlock()
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/changes?project=q", nil))
	if body := rec.Body.String(); rec.Code != http.StatusOK || !strings.Contains(body, `"files":[]`) || !strings.Contains(body, `"indexing":true`) {
		t.Fatalf("before the index: code %d, %s", rec.Code, body)
	}
}

// Deleted files are listed apart from the changed ones, which are the files that can be opened: one
// removed in a commit of the branch, one renamed (its old name), one deleted without committing in a
// nested repo. A file only dropped from the index is still on disk, an untracked file.
func TestHandleChanges_Deleted(t *testing.T) {
	gitEnv(t)
	s, mux, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "main")
	for _, name := range []string{"keep.go", "gone.go", "old name.go", "sub/cached.go"} {
		writeFile(t, filepath.Join(root, name), name+"\n")
	}
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "init")
	git(t, root, "checkout", "-q", "-b", "feature")
	git(t, root, "rm", "-q", "gone.go")
	git(t, root, "commit", "-q", "-m", "drop gone.go")
	git(t, root, "mv", "old name.go", "new name.go")
	git(t, root, "rm", "-q", "--cached", "sub/cached.go")
	nested := filepath.Join(root, "nested")
	git(t, root, "init", "-q", "-b", "main", nested)
	writeFile(t, filepath.Join(nested, "n.go"), "1\n")
	writeFile(t, filepath.Join(nested, "x.go"), "1\n")
	git(t, nested, "add", "-A")
	git(t, nested, "commit", "-q", "-m", "init")
	if err := os.Remove(filepath.Join(nested, "x.go")); err != nil {
		t.Fatal(err)
	}
	s.projects["p"].index()

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/changes?project=p", nil))
	var body struct {
		Files []struct {
			Rel, Status string
			Untracked   bool
		} `json:"files"`
		Deleted []struct {
			Repo string `json:"repo"`
			Rel  string `json:"rel"`
			Path string `json:"path"`
		} `json:"deleted"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("code %d, %v: %s", rec.Code, err, rec.Body)
	}
	var files, deleted []string
	for _, f := range body.Files {
		files = append(files, fmt.Sprintf("%s %s untracked=%v", f.Rel, f.Status, f.Untracked))
	}
	for _, d := range body.Deleted {
		deleted = append(deleted, fmt.Sprintf("%s repo=%q", d.Rel, d.Repo))
		if d.Path != filepath.Join(root, d.Rel) {
			t.Errorf("path %q for %q", d.Path, d.Rel)
		}
	}
	wantFiles := []string{"new name.go A untracked=false", "sub/cached.go A untracked=true"}
	wantDeleted := []string{`gone.go repo=""`, `nested/x.go repo="nested"`, `old name.go repo=""`}
	if !slices.Equal(files, wantFiles) || !slices.Equal(deleted, wantDeleted) {
		t.Fatalf("files %q\nwant %q\ndeleted %q\nwant %q", files, wantFiles, deleted, wantDeleted)
	}
}

func TestProjectChanges_BeforeTheFirstIndex(t *testing.T) {
	p := newProject(&projectConfig{ID: "p", Path: t.TempDir()}, nil)
	if body, err := json.Marshal(p.changes("")); err != nil || string(body) != `{"base":"","files":[],"repos":[],"deleted":[]}` {
		t.Fatalf("got %s, %v", body, err)
	}
}
