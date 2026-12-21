package git

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestParseHunks(t *testing.T) {
	diff := "diff --git a/f b/f\n--- a/f\n+++ b/f\n" +
		"@@ -0,0 +1,2 @@\n+a\n+b\n" + // added at the top
		"@@ -5 +7 @@\n-x\n+y\n" + // one line changed
		"@@ -9,3 +10,0 @@\n-p\n-q\n-r\n" + // deleted below line 10
		"@@ -20,2 +21,4 @@\n-m\n-n\n+m\n+n\n+o\n+p\n" // changed block
	want := []LineChange{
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
	if got := noIDs(parseHunks("@@ -1,2 +0,0 @@\n-a\n-b\n")); !reflect.DeepEqual(got, []LineChange{{Kind: "del", Start: -1, End: -1}}) {
		t.Fatalf("got %+v", got)
	}
}

// fileChanges returns the changes of one file from GitRepoChanges, or nil.
// noIDs drops the review IDs and old lines, for comparing line runs only.
func noIDs(changes []LineChange) []LineChange {
	res := make([]LineChange, len(changes))
	for i, c := range changes {
		res[i] = LineChange{Kind: c.Kind, Start: c.Start, End: c.End}
	}
	return res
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
	dir := testkit.NewRepo(t, map[string]string{"a.go": strings.Join(lines, "\n") + "\n"})
	lines[50] = "FIFTY"
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), strings.Join(lines, "\n")+"\n")
	_, before := fileChanges(t, dir, "", "a.go")

	// A new line at the top moves the change down, but it is still the same change
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "top\n"+strings.Join(lines, "\n")+"\n")
	_, after := fileChanges(t, dir, "", "a.go")
	if len(before.Changes) != 1 || len(after.Changes) != 2 || after.Changes[1].Start != 51 || after.Changes[1].ID != before.Changes[0].ID {
		t.Fatalf("before %+v\nafter %+v", before.Changes, after.Changes)
	}

	// Untracked files get an ID that follows their content
	testkit.WriteFile(t, filepath.Join(dir, "new.go"), "1\n")
	_, n1 := fileChanges(t, dir, "", "new.go")
	testkit.WriteFile(t, filepath.Join(dir, "new.go"), "2\n")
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
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n2\n3\n4\n5\n6\n"})
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "ONE\n2\n3\n4\n5\nSIX\n")
	_, before := fileChanges(t, dir, "", "a.go")
	testkit.WriteFile(t, filepath.Join(dir, "b.go"), "new\n")
	testkit.Git(t, dir, "add", "b.go")
	_, after := fileChanges(t, dir, "", "a.go")
	if len(before.Changes) != 2 || !reflect.DeepEqual(before.Changes, after.Changes) {
		t.Fatalf("before %+v\nafter %+v", before.Changes, after.Changes)
	}
}

func fileChanges(t *testing.T, dir, base, rel string) (*repoChanges, *FileDiff) {
	t.Helper()
	rc := GitRepoChanges(dir, base)
	if rc == nil {
		return nil, nil
	}
	return rc, rc.Files[rel]
}

func TestGitRepoChanges_BranchAgainstMain(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n2\n3\n4\n"})
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\nTWO\n3\n4\n")
	testkit.Git(t, dir, "commit", "-q", "-am", "committed on the branch")

	// main moving on after the branch point must not show up
	testkit.Git(t, dir, "checkout", "-q", "main")
	testkit.WriteFile(t, filepath.Join(dir, "b.go"), "other\n")
	testkit.Git(t, dir, "add", "b.go")
	testkit.Git(t, dir, "commit", "-q", "-m", "later on main")
	testkit.Git(t, dir, "checkout", "-q", "feature")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\nTWO\n3\n4\n5\n") // and an uncommitted line

	rc, d := fileChanges(t, dir, "", "a.go")
	want := []LineChange{{Kind: "mod", Start: 1, End: 1}, {Kind: "add", Start: 4, End: 4}}
	if rc.Base != "main" || len(rc.Files) != 1 || d.Status != "M" || !reflect.DeepEqual(noIDs(d.Changes), want) {
		t.Fatalf("got %+v, a.go %+v", rc, d)
	}
}

func TestGitRepoChanges_OnMainShowsUncommitted(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n2\n"})
	if rc := GitRepoChanges(dir, ""); rc == nil || len(rc.Files) != 0 {
		t.Fatalf("clean repo: got %+v", rc)
	}
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\n")
	_, d := fileChanges(t, dir, "", "a.go")
	if d == nil || d.Status != "M" || !reflect.DeepEqual(noIDs(d.Changes), []LineChange{{Kind: "del", Start: 0, End: 0}}) {
		t.Fatalf("got %+v", d)
	}
}

func TestGitRepoChanges_Statuses(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"same.go": "1\n", "edit.go": "1\n", "sub/gone.go": "1\n", ".gitignore": "*.log\n"})
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.WriteFile(t, filepath.Join(dir, "edit.go"), "2\n")
	testkit.WriteFile(t, filepath.Join(dir, "sub", "added.go"), "1\n2\n")
	testkit.Git(t, dir, "add", "sub/added.go")
	testkit.Git(t, dir, "commit", "-q", "-am", "branch work")
	testkit.WriteFile(t, filepath.Join(dir, "new dir", "untracked file.go"), "1\n2\n3")
	testkit.WriteFile(t, filepath.Join(dir, "x.log"), "1\n")
	if err := os.Remove(filepath.Join(dir, "sub", "gone.go")); err != nil {
		t.Fatal(err)
	}
	rc := GitRepoChanges(dir, "")
	got := map[string]string{}
	for rel, d := range rc.Files {
		got[rel] = d.Status + RunsString(d.Changes)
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
	if rc := GitRepoChanges(t.TempDir(), ""); rc != nil {
		t.Fatalf("got %+v", rc)
	}
}

// A diff against the work tree refreshes the index it reads under index.lock, optional locks off or
// not. GitRepoChanges diffs on a copy, so the user's own git never finds the lock taken: the
// repo's index stays the same file, unchanged, a lock the user holds stops nothing, and the copy
// is gone afterwards.
func TestGitRepoChanges_LeavesTheIndexAlone(t *testing.T) {
	for _, linked := range []bool{false, true} {
		t.Run(fmt.Sprint("linked worktree ", linked), func(t *testing.T) {
			dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n", "b.go": "1\n"})
			index := filepath.Join(dir, ".git", "index")
			if linked {
				wt := filepath.Join(t.TempDir(), "wt")
				testkit.Git(t, dir, "worktree", "add", "-q", "-b", "wt", wt)
				dir, index = wt, filepath.Join(dir, ".git", "worktrees", "wt", "index")
			}
			tmp := t.TempDir()
			t.Setenv("TMPDIR", tmp)
			testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
			later := time.Now().Add(time.Hour)
			if err := os.Chtimes(filepath.Join(dir, "b.go"), later, later); err != nil {
				t.Fatal(err)
			}
			before, err := os.Stat(index)
			if err != nil {
				t.Fatal(err)
			}
			changed := func() {
				t.Helper()
				rc := GitRepoChanges(dir, "HEAD")
				if rc == nil || len(rc.Files) != 1 || rc.Files["a.go"] == nil || rc.Files["a.go"].Status != "M" {
					t.Fatalf("got %+v", rc)
				}
			}
			changed()
			after, err := os.Stat(index)
			if err != nil || !os.SameFile(before, after) || !after.ModTime().Equal(before.ModTime()) || after.Size() != before.Size() {
				t.Errorf("the index was rewritten: before %v %d, after %v %d, %v", before.ModTime(), before.Size(), after.ModTime(), after.Size(), err)
			}

			testkit.WriteFile(t, index+".lock", "the user's")
			changed()
			if data, err := os.ReadFile(index + ".lock"); err != nil || string(data) != "the user's" {
				t.Errorf("the user's lock: %q %v", data, err)
			}
			if left, _ := os.ReadDir(tmp); len(left) != 0 {
				t.Errorf("left in TMPDIR: %v", left)
			}
		})
	}
}

func TestGitRepoChanges_FallsBackToMaster(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	testkit.Git(t, dir, "branch", "-m", "main", "master")
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
	testkit.Git(t, dir, "commit", "-q", "-am", "change")
	if rc, d := fileChanges(t, dir, "", "a.go"); rc.Base != "master" || d == nil || d.Status != "M" {
		t.Fatalf("got %+v", rc)
	}
}

func TestGitRepoChanges_ChosenBase(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n2\n3\n"})
	testkit.Git(t, dir, "checkout", "-q", "-b", "release")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\n2\nthree\n")
	testkit.Git(t, dir, "commit", "-q", "-am", "release fix")
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "ONE\n2\nthree\n")
	testkit.Git(t, dir, "commit", "-q", "-am", "feature work")

	// Against release, only the feature commit shows; against main, both
	if rc, d := fileChanges(t, dir, "release", "a.go"); rc.Base != "release" || !reflect.DeepEqual(noIDs(d.Changes), []LineChange{{Kind: "mod", Start: 0, End: 0}}) {
		t.Fatalf("release: got %+v %+v", rc, d)
	}
	if rc, d := fileChanges(t, dir, "main", "a.go"); rc.Base != "main" || len(d.Changes) != 2 {
		t.Fatalf("main: got %+v %+v", rc, d)
	}

	// A base the repo does not have, or anything that looks like an option, falls back to the default
	out := filepath.Join(t.TempDir(), "pwned")
	for _, base := range []string{"nope", "--output=" + out, "-h"} {
		if rc := GitRepoChanges(dir, base); rc == nil || rc.Base != "main" {
			t.Fatalf("base %q: got %+v", base, rc)
		}
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("a base was passed to git as an option")
	}
}

func TestGitRepoChanges_StaleLocalMain(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	// The branch starts at origin/main, which has moved on since the local main was last updated
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.WriteFile(t, filepath.Join(dir, "merged.go"), "1\n")
	testkit.Git(t, dir, "add", "merged.go")
	testkit.Git(t, dir, "commit", "-q", "-m", "merged upstream")
	testkit.Git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
	testkit.Git(t, dir, "commit", "-q", "-am", "feature work")

	if rc := GitRepoChanges(dir, ""); rc.Base != "origin/main" || len(rc.Files) != 1 || rc.Files["a.go"] == nil {
		t.Fatalf("default: got %+v", rc)
	}
	// A base picked by hand is used as is
	if rc := GitRepoChanges(dir, "main"); rc.Base != "main" || len(rc.Files) != 2 {
		t.Fatalf("main: got %+v", rc)
	}
	// Once main catches up, the tie is named after origin/main
	testkit.Git(t, dir, "update-ref", "refs/heads/main", "refs/remotes/origin/main")
	if rc := GitRepoChanges(dir, ""); rc.Base != "origin/main" || len(rc.Files) != 1 {
		t.Fatalf("tie: got %+v", rc)
	}
}

func TestGitRepoChanges_OnMainAheadOfOrigin(t *testing.T) {
	// Commits on main that are not pushed yet don't count as changes, as without a remote
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	testkit.Git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
	testkit.Git(t, dir, "commit", "-q", "-am", "not pushed yet")
	if rc := GitRepoChanges(dir, ""); rc.Base != "main" || len(rc.Files) != 0 {
		t.Fatalf("got %+v", rc)
	}
}

func TestGitRepoChanges_AgainstHEADIsUncommittedOnly(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n", "b.go": "1\n"})
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
	testkit.Git(t, dir, "commit", "-q", "-am", "committed on the branch")
	testkit.WriteFile(t, filepath.Join(dir, "b.go"), "2\n")
	testkit.WriteFile(t, filepath.Join(dir, "new.go"), "1\n")
	rc := GitRepoChanges(dir, "HEAD")
	got := map[string]string{}
	for rel, d := range rc.Files {
		got[rel] = fmt.Sprintf("%s untracked=%v", d.Status, d.Untracked)
	}
	if want := map[string]string{"b.go": "M untracked=false", "new.go": "A untracked=true"}; rc.Base != "HEAD" || !reflect.DeepEqual(got, want) {
		t.Fatalf("base %q, got %v", rc.Base, got)
	}
	if rc := GitRepoChanges(dir, ""); len(rc.Files) != 3 {
		t.Fatalf("default base: %d files", len(rc.Files))
	}
}

func TestGitBase_MissingChosenBaseUsesTheMostRecentFork(t *testing.T) {
	// origin/main was last fetched before main moved on, and the branch starts from main
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	testkit.Git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	testkit.Git(t, dir, "commit", "-q", "--allow-empty", "-m", "on main")
	main := RevParse(t, dir, "main")
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.Git(t, dir, "commit", "-q", "--allow-empty", "-m", "feature work")
	for _, base := range []string{"", "nope"} {
		if commit, label := GitBase(dir, base); commit != main || label != "main" {
			t.Errorf("base %q: got %s %s, want %s main", base, commit, label, main)
		}
	}
}

func TestGitBase_IncomparableForkPointsKeepTheFirst(t *testing.T) {
	// The branch merged main and origin/main after they went separate ways
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	testkit.Git(t, dir, "checkout", "-q", "-b", "upstream")
	testkit.Git(t, dir, "commit", "-q", "--allow-empty", "-m", "upstream work")
	testkit.Git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	testkit.Git(t, dir, "checkout", "-q", "main")
	testkit.Git(t, dir, "commit", "-q", "--allow-empty", "-m", "local work")
	testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
	testkit.Git(t, dir, "merge", "-q", "--no-edit", "upstream")
	upstream := RevParse(t, dir, "upstream")
	if commit, label := GitBase(dir, ""); commit != upstream || label != "origin/main" {
		t.Fatalf("got %s %s, want %s origin/main", commit, label, upstream)
	}
}

// TestMergeBase_SameAsForkPoint backs GitBase running merge-base alone for the default bases: on
// every kind of repo it answers as forkPoint does, which checks the ref with rev-parse first.
func TestMergeBase_SameAsForkPoint(t *testing.T) {
	for _, tc := range []struct {
		name     string
		repo     func(t *testing.T) string
		resolved []string // the refs HEAD has a fork point with
	}{
		{"main only", func(t *testing.T) string {
			return testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
		}, []string{"main", "HEAD"}},
		{"branch from origin/main ahead of main", func(t *testing.T) string {
			dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
			testkit.Git(t, dir, "checkout", "-q", "-b", "feature")
			testkit.Git(t, dir, "commit", "-q", "--allow-empty", "-m", "merged upstream")
			testkit.Git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
			testkit.Git(t, dir, "commit", "-q", "--allow-empty", "-m", "feature work")
			return dir
		}, []string{"origin/main", "main", "HEAD"}},
		{"master and origin/master", func(t *testing.T) string {
			dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
			testkit.Git(t, dir, "branch", "-m", "main", "master")
			testkit.Git(t, dir, "update-ref", "refs/remotes/origin/master", "HEAD")
			return dir
		}, []string{"origin/master", "master", "HEAD"}},
		{"detached HEAD", func(t *testing.T) string {
			dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
			testkit.Git(t, dir, "checkout", "-q", "--detach")
			return dir
		}, []string{"main", "HEAD"}},
		{"history unrelated to main", func(t *testing.T) string {
			dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
			testkit.Git(t, dir, "checkout", "-q", "--orphan", "other")
			testkit.Git(t, dir, "commit", "-q", "-m", "unrelated")
			return dir
		}, []string{"HEAD"}},
		{"tags named like the bases", func(t *testing.T) string {
			dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
			testkit.Git(t, dir, "commit", "-q", "--allow-empty", "-m", "second")
			testkit.Git(t, dir, "tag", "main", "HEAD~1")               // shadows the branch, for both commands alike
			testkit.Git(t, dir, "tag", "origin/master", "HEAD^{tree}") // not a commit
			return dir
		}, []string{"main", "HEAD"}},
		{"no commit yet, origin/main fetched", func(t *testing.T) string {
			upstream := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
			dir := t.TempDir()
			testkit.Git(t, dir, "init", "-q", "-b", "main")
			testkit.Git(t, dir, "fetch", "-q", upstream, "main:refs/remotes/origin/main")
			return dir
		}, nil},
		{"not a repo", func(t *testing.T) string { return t.TempDir() }, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testkit.GitEnv(t)
			dir := tc.repo(t)
			for _, ref := range append(slices.Clone(DefaultBases), "HEAD", "nope") {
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
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	testkit.Git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	want := []string{"merge-base HEAD origin/main", "merge-base HEAD origin/master", "merge-base HEAD main", "merge-base HEAD master"}
	if got := gitCommands(t, func() { GitBase(dir, "") }); !reflect.DeepEqual(got, want) {
		t.Errorf("default bases ran %q, want %q", got, want)
	}
	// A base from the request is still checked with rev-parse first
	want = []string{"rev-parse --verify --quiet --end-of-options main^{commit}", "merge-base HEAD main"}
	if got := gitCommands(t, func() { GitBase(dir, "main") }); !reflect.DeepEqual(got, want) {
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

func TestGitBranches(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	testkit.Git(t, dir, "branch", "zeta")
	testkit.Git(t, dir, "branch", "alpha")
	testkit.Git(t, dir, "update-ref", "refs/remotes/origin/main", "HEAD")
	testkit.Git(t, dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	got := GitBranches(dir)
	want := []string{"alpha", "main", "zeta", "origin/main"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
