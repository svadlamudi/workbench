package review

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func snapRepo(t testing.TB, dir string, n int) string {
	t.Helper()
	ref, err := roundRef(context.Background(), dir, n)
	if err != nil {
		t.Fatal(err)
	}
	c, err := snapshotCommit(context.Background(), dir, ref, "snap")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestSnapshotTakesTheWorkTreeAndLeavesTheIndexAlone(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "one\n", "gone.go": "x\n", ".gitignore": "*.log\n"})
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "one\ntwo\n")
	testkit.WriteFile(t, filepath.Join(dir, "staged.go"), "s\n")
	testkit.Git(t, dir, "add", "staged.go")
	testkit.WriteFile(t, filepath.Join(dir, "new.go"), "n\n")
	testkit.WriteFile(t, filepath.Join(dir, "debug.log"), "ignored\n")
	testkit.WriteFile(t, filepath.Join(dir, "big.bin"), strings.Repeat("x", roundSnapMaxUntracked+1))
	if err := os.Remove(filepath.Join(dir, "gone.go")); err != nil {
		t.Fatal(err)
	}
	status := testkit.GitOut(t, dir, "status", "--porcelain")

	c := snapRepo(t, dir, 3)

	if got := testkit.GitOut(t, dir, "status", "--porcelain"); got != status {
		t.Fatalf("status changed:\n%s\nwant\n%s", got, status)
	}
	if got := testkit.GitOut(t, dir, "ls-tree", "--name-only", c); got != ".gitignore\na.go\nnew.go\nstaged.go" {
		t.Fatalf("snapshot holds %q", got)
	}
	if got := testkit.GitOut(t, dir, "show", c+":a.go"); got != "one\ntwo" {
		t.Fatalf("a.go is %q", got)
	}
	if got := testkit.GitOut(t, dir, "rev-parse", c+"^"); got != testkit.GitOut(t, dir, "rev-parse", "HEAD") {
		t.Fatalf("parent %s is not HEAD", got)
	}
	ref, _ := roundRef(context.Background(), dir, 3)
	if !strings.HasPrefix(ref, RoundRefPrefix) || testkit.GitOut(t, dir, "rev-parse", ref) != c {
		t.Fatalf("ref %s does not keep %s", ref, c)
	}
}

func TestSnapshotBeforeTheFirstCommit(t *testing.T) {
	testkit.GitEnv(t)
	dir := t.TempDir()
	testkit.Git(t, dir, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "a\n")
	c := snapRepo(t, dir, 1)
	if got := testkit.GitOut(t, dir, "ls-tree", "--name-only", c); got != "a.go" {
		t.Fatalf("snapshot holds %q", got)
	}
}

func TestDiffRoundsBetweenAnyTwo(t *testing.T) {
	ws := t.TempDir()
	testkit.GitEnv(t)
	dir := filepath.Join(ws, "api")
	testkit.Git(t, ws, "init", "-q", "-b", "main", "api")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\n2\n3\n")
	testkit.WriteFile(t, filepath.Join(dir, "b.go"), "b\n")
	testkit.Git(t, dir, "add", "-A")
	testkit.Git(t, dir, "commit", "-q", "-m", "init")

	one := snapRepo(t, dir, 1)
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\ntwo\n3\n")
	testkit.WriteFile(t, filepath.Join(dir, "c.go"), "c\n")
	two := snapRepo(t, dir, 2)
	if err := os.Remove(filepath.Join(dir, "b.go")); err != nil {
		t.Fatal(err)
	}
	three := snapRepo(t, dir, 3)
	rounds := []ReviewRound{
		{N: 1, Snapshots: map[string]string{"api": one}},
		{N: 2, Snapshots: map[string]string{"api": two}},
		{N: 3, Snapshots: map[string]string{"api": three}},
		{N: 4},
	}
	rv := &Reviews{}
	type row struct {
		rel, status string
		adds, dels  int
	}
	rows := func(ch RoundChanges) []row {
		var out []row
		for _, f := range ch.Repos[0].Files {
			out = append(out, row{f.Rel, f.Status, f.Adds, f.Dels})
		}
		return out
	}
	if got, want := rows(rv.diffRounds(context.Background(), ws, rounds, 1, 2)), []row{{"api/a.go", "M", 1, 1}, {"api/c.go", "A", 1, 0}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("1 to 2: %+v, want %+v", got, want)
	}
	if got, want := rows(rv.diffRounds(context.Background(), ws, rounds, 1, 3)), []row{{"api/a.go", "M", 1, 1}, {"api/b.go", "D", 0, 1}, {"api/c.go", "A", 1, 0}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("1 to 3: %+v, want %+v", got, want)
	}
	testkit.WriteFile(t, filepath.Join(dir, "d.go"), "d\n")
	if got, want := rows(rv.diffRounds(context.Background(), ws, rounds, 3, 0)), []row{{"api/d.go", "A", 1, 0}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("3 to now: %+v, want %+v", got, want)
	}
	if none := rv.diffRounds(context.Background(), ws, rounds, 3, 4); none.None != "Round 4 went out before Workbench kept a snapshot of the code with each round" || len(none.Repos) != 0 {
		t.Fatalf("a round with no snapshot answers %+v", none)
	}
	gone := rv.diffRounds(context.Background(), ws, []ReviewRound{{N: 1, Snapshots: map[string]string{"api": strings.Repeat("0", 40)}}}, 1, 0)
	if gone.Repos[0].Error == "" {
		t.Fatal("a snapshot gone from the repo says nothing")
	}
}

func TestRoundChangesAreCachedUntilTheWorkTreeMoves(t *testing.T) {
	ws := t.TempDir()
	testkit.GitEnv(t)
	dir := filepath.Join(ws, "api")
	testkit.Git(t, ws, "init", "-q", "-b", "main", "api")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\n")
	testkit.Git(t, dir, "add", "-A")
	testkit.Git(t, dir, "commit", "-q", "-m", "init")
	one := snapRepo(t, dir, 1)
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
	two := snapRepo(t, dir, 2)
	rounds := []ReviewRound{{N: 1, Snapshots: map[string]string{"api": one}}, {N: 2, Snapshots: map[string]string{"api": two}}}
	rv := &Reviews{Dir: t.TempDir()}
	cache := rv.RoundCache(ws)

	// two rounds' snapshots are cached for good: the cached answer is what comes back
	first := rv.diffRounds(context.Background(), ws, rounds, 1, 2)
	path := RoundCacheFile(cache, 1, 2, "api")
	var c cachedRepoChange
	if data, err := os.ReadFile(path); err != nil || json.Unmarshal(data, &c) != nil || c.Key != "v2 "+one+".."+two {
		t.Fatalf("round 1 to 2's cache: %v %+v", err, c)
	}
	c.Change.Files[0].Adds = 99
	data, _ := json.Marshal(c)
	testkit.WriteFile(t, path, string(data))
	// in memory the answer stands as read; a server started again reads the cache on disk
	if kept := rv.diffRounds(context.Background(), ws, rounds, 1, 2); kept.Repos[0].Files[0].Adds != 1 {
		t.Fatalf("round 1 to 2 not kept in memory: %+v", kept)
	}
	restarted := &Reviews{Dir: rv.Dir}
	if again := restarted.diffRounds(context.Background(), ws, rounds, 1, 2); again.Repos[0].Files[0].Adds != 99 || first.Repos[0].Files[0].Adds != 1 {
		t.Fatalf("round 1 to 2 read again: %+v", again)
	}

	// up to now: cached while the work tree stands, read again once it moves
	if now := rv.diffRounds(context.Background(), ws, rounds, 2, 0); len(now.Repos[0].Files) != 0 {
		t.Fatalf("round 2 to now: %+v", now)
	}
	testkit.WriteFile(t, filepath.Join(dir, "b.go"), "new\n")
	if moved := rv.diffRounds(context.Background(), ws, rounds, 2, 0); len(moved.Repos[0].Files) != 1 || moved.Repos[0].Files[0].Path != "b.go" {
		t.Fatalf("round 2 after a new file: %+v", moved)
	}
	testkit.WriteFile(t, filepath.Join(dir, "b.go"), "newer\nlonger\n")
	if moved := rv.diffRounds(context.Background(), ws, rounds, 2, 0); len(moved.Repos[0].Files) != 1 || moved.Repos[0].Files[0].Adds != 2 {
		t.Fatalf("round 2 after the file changed: %+v", moved)
	}
}

func TestDropSnapshotsDeletesWorkbenchRefsAlone(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "a\n"})
	c := snapRepo(t, dir, 1)
	ref, _ := roundRef(context.Background(), dir, 1)
	testkit.Git(t, dir, "update-ref", "refs/heads/keep", c)
	common := testkit.GitOut(t, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	n, err := DropSnapshots(context.Background(), []snapRef{
		{Git: common, Ref: ref},
		{Git: common, Ref: "refs/heads/keep"},
		{Git: filepath.Join(t.TempDir(), "gone.git"), Ref: RoundRefPrefix + "x/1"},
	})
	if n != 1 || err != nil {
		t.Fatalf("dropped %d: %v", n, err)
	}
	if refs := testkit.GitOut(t, dir, "for-each-ref", "--format=%(refname)"); refs != "refs/heads/keep\nrefs/heads/main" {
		t.Fatalf("refs left: %q", refs)
	}
}

// The commits between two rounds run from the head the older snapshot was taken on to the newer
// one's (or HEAD now), newest first; from the base they are the branch's own up to the round.
func TestDiffRoundsListsTheCommitsBetween(t *testing.T) {
	ws := t.TempDir()
	testkit.GitEnv(t)
	dir := filepath.Join(ws, "api")
	testkit.Git(t, ws, "init", "-q", "-b", "main", "api")
	commit := func(text, subject string) {
		t.Helper()
		testkit.WriteFile(t, filepath.Join(dir, "a.go"), text)
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", subject)
	}
	commit("1\n", "init")
	one := snapRepo(t, dir, 1)
	commit("2\n", "return the error")
	commit("3\n", "test a failing writer")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "3\nwip\n")
	two := snapRepo(t, dir, 2)
	commit("4\n", "stream the rows")
	rounds := []ReviewRound{{N: 1, Snapshots: map[string]string{"api": one}}, {N: 2, Snapshots: map[string]string{"api": two}}}
	rv := &Reviews{}
	subjects := func(ch RoundChanges) []string {
		out := []string{}
		for _, c := range ch.Repos[0].Commits {
			if c.SHA == "" || c.Short == "" || c.At.IsZero() {
				t.Errorf("a commit lacks its sha or time: %+v", c)
			}
			out = append(out, c.Subject)
		}
		return out
	}
	if got, want := subjects(rv.diffRounds(context.Background(), ws, rounds, 1, 2)), []string{"test a failing writer", "return the error"}; !reflect.DeepEqual(got, want) {
		t.Errorf("1 to 2: %q, want %q", got, want)
	}
	if got, want := subjects(rv.diffRounds(context.Background(), ws, rounds, 2, 0)), []string{"stream the rows"}; !reflect.DeepEqual(got, want) {
		t.Errorf("2 to now: %q, want %q", got, want)
	}
	if got := subjects(rv.diffRounds(context.Background(), ws, rounds, 1, 1)); len(got) != 0 {
		t.Errorf("a round against itself lists %q", got)
	}
}

// A merge from the base branch between two rounds is none of the round's change: the files only the
// base changed are left out and counted, a file both changed stays, and the base's commits are not
// listed. Without a merge nothing is left out.
func TestDiffRoundsLeavesOutTheBaseBranchMergedInBetween(t *testing.T) {
	ws := t.TempDir()
	testkit.GitEnv(t)
	dir := filepath.Join(ws, "api")
	testkit.Git(t, ws, "init", "-q", "-b", "main", "api")
	write := func(files map[string]string, subject string) {
		t.Helper()
		for name, text := range files {
			testkit.WriteFile(t, filepath.Join(dir, name), text)
		}
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", subject)
	}
	write(map[string]string{"own.go": "1\n", "both.go": "a\nb\nc\n", "up1.go": "1\n", "up2.go": "1\n"}, "init")
	testkit.Git(t, dir, "checkout", "-q", "-b", "ticket")
	write(map[string]string{"own.go": "2\n"}, "the ticket's first change")
	one := snapRepo(t, dir, 1)
	write(map[string]string{"own.go": "3\n"}, "answer round 1")
	plain := snapRepo(t, dir, 2)
	testkit.Git(t, dir, "checkout", "-q", "main")
	write(map[string]string{"up1.go": "2\n", "up2.go": "2\n", "both.go": "A\nb\nc\n", "up3.go": "new\n"}, "main moves: one")
	write(map[string]string{"up1.go": "3\n"}, "main moves: two")
	testkit.Git(t, dir, "checkout", "-q", "ticket")
	testkit.Git(t, dir, "merge", "-q", "--no-ff", "-m", "Merge main", "main")
	write(map[string]string{"own.go": "4\n", "both.go": "A\nb\nC\n"}, "answer round 2")
	three := snapRepo(t, dir, 3)
	rounds := []ReviewRound{{N: 1, Snapshots: map[string]string{"api": one}}, {N: 2, Snapshots: map[string]string{"api": plain}}, {N: 3, Snapshots: map[string]string{"api": three}}}
	rv := &Reviews{}
	type row struct {
		path       string
		adds, dels int
	}
	read := func(from, to int) ([]row, *roundMerged, []string) {
		rc := rv.diffRounds(context.Background(), ws, rounds, from, to).Repos[0]
		if rc.Error != "" {
			t.Fatalf("%d to %d: %s", from, to, rc.Error)
		}
		rows, subjects := []row{}, []string{}
		for _, f := range rc.Files {
			rows = append(rows, row{f.Path, f.Adds, f.Dels})
		}
		for _, c := range rc.Commits {
			subjects = append(subjects, c.Subject)
		}
		return rows, rc.Merged, subjects
	}
	rows, merged, subjects := read(2, 3)
	if want := []row{{"both.go", 2, 2}, {"own.go", 1, 1}}; !reflect.DeepEqual(rows, want) {
		t.Errorf("2 to 3 lists %+v, want the ticket's files alone %+v", rows, want)
	}
	if merged == nil || merged.Files != 3 || merged.Commits != 2 || merged.Base != "main" {
		t.Errorf("2 to 3 left out %+v, want 3 files of 2 commits of main", merged)
	}
	if want := []string{"answer round 2", "Merge main"}; !reflect.DeepEqual(subjects, want) {
		t.Errorf("2 to 3 lists the commits %q, want %q", subjects, want)
	}
	if rows, merged, _ := read(2, 0); merged == nil || merged.Files != 3 || len(rows) != 2 {
		t.Errorf("2 to now: %+v, left out %+v", rows, merged)
	}
	if rows, merged, subjects := read(1, 2); merged != nil || !reflect.DeepEqual(rows, []row{{"own.go", 1, 1}}) || !reflect.DeepEqual(subjects, []string{"answer round 1"}) {
		t.Errorf("1 to 2, no merge between: %+v %+v %q", rows, merged, subjects)
	}
	// one side no longer shows where it forked from main: main's files stay in the list, and it says so
	rev, err := exec.Command("git", "-C", dir, "rev-parse", "main").Output()
	if err != nil {
		t.Fatal(err)
	}
	mainAt := strings.TrimSpace(string(rev))
	mixed := &roundRepoChange{Repo: "api", From: plain, To: three, upTo: mainAt}
	diffRepoRound(context.Background(), dir, mixed)
	if mixed.Error != "" || mixed.Merged == nil || !mixed.Merged.Mixed || mixed.Merged.Files != 0 || len(mixed.Files) != 5 {
		t.Errorf("a side with no fork point: %d files, merged %+v, error %q; want all 5 files and Mixed", len(mixed.Files), mixed.Merged, mixed.Error)
	}
}

// Both heads of a round already in the base branch (the ticket merged into it with a merge commit,
// the work tree moved on while on the ticket's branch): the base's files cannot be told from the
// ticket's, and the answer says so. Work done on the base itself, or no base movement, is plain.
func TestDiffRoundsSaysWhenTheBaseCannotBeToldApart(t *testing.T) {
	type setup func(t *testing.T, dir string) string
	write := func(t *testing.T, dir string, files map[string]string, subject string) {
		t.Helper()
		for name, text := range files {
			testkit.WriteFile(t, filepath.Join(dir, name), text)
		}
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", subject)
	}
	rows := []struct {
		name  string
		setup setup
		want  *roundMerged
	}{
		{"merged into main, the ticket branch fast-forwarded to it", func(t *testing.T, dir string) string {
			testkit.Git(t, dir, "checkout", "-q", "-b", "ticket")
			write(t, dir, map[string]string{"own.go": "2\n"}, "the ticket's change")
			one := snapRepo(t, dir, 1)
			testkit.Git(t, dir, "checkout", "-q", "main")
			testkit.Git(t, dir, "merge", "-q", "--no-ff", "-m", "Merge ticket", "ticket")
			write(t, dir, map[string]string{"up3.go": "new\n"}, "main moves")
			testkit.Git(t, dir, "checkout", "-q", "ticket")
			testkit.Git(t, dir, "merge", "-q", "--ff-only", "main")
			return one
		}, &roundMerged{Base: "main", Mixed: true}},
		{"the same history worked on main itself", func(t *testing.T, dir string) string {
			write(t, dir, map[string]string{"own.go": "2\n"}, "the change")
			one := snapRepo(t, dir, 1)
			write(t, dir, map[string]string{"up3.go": "new\n"}, "main moves")
			return one
		}, nil},
		{"no base movement", func(t *testing.T, dir string) string {
			testkit.Git(t, dir, "checkout", "-q", "-b", "ticket")
			write(t, dir, map[string]string{"own.go": "2\n"}, "the ticket's change")
			one := snapRepo(t, dir, 1)
			write(t, dir, map[string]string{"up3.go": "new\n"}, "more of the ticket")
			return one
		}, nil},
	}
	for _, r := range rows {
		t.Run(r.name, func(t *testing.T) {
			ws := t.TempDir()
			testkit.GitEnv(t)
			dir := filepath.Join(ws, "api")
			testkit.Git(t, ws, "init", "-q", "-b", "main", "api")
			write(t, dir, map[string]string{"own.go": "1\n"}, "init")
			one := r.setup(t, dir)
			rc := (&Reviews{}).diffRounds(context.Background(), ws, []ReviewRound{{N: 1, Snapshots: map[string]string{"api": one}}}, 1, 0).Repos[0]
			if rc.Error != "" {
				t.Fatal(rc.Error)
			}
			if !reflect.DeepEqual(rc.Merged, r.want) {
				t.Errorf("merged %+v, want %+v", rc.Merged, r.want)
			}
			if !slices.ContainsFunc(rc.Files, func(f roundFileChange) bool { return f.Path == "up3.go" }) {
				t.Errorf("up3.go is not listed: %+v", rc.Files)
			}
		})
	}
}

// An answer cached before the base branch was told apart is read again once.
func TestRoundChangesCachedBeforeTheMergedRuleAreReadAgain(t *testing.T) {
	ws := t.TempDir()
	testkit.GitEnv(t)
	dir := filepath.Join(ws, "api")
	testkit.Git(t, ws, "init", "-q", "-b", "main", "api")
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\n")
	testkit.Git(t, dir, "add", "-A")
	testkit.Git(t, dir, "commit", "-q", "-m", "init")
	one := snapRepo(t, dir, 1)
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
	two := snapRepo(t, dir, 2)
	rv := &Reviews{Dir: t.TempDir()}
	path := RoundCacheFile(rv.RoundCache(ws), 1, 2, "api")
	data, _ := json.Marshal(cachedRepoChange{Key: one + ".." + two, Change: roundRepoChange{Repo: "api", Files: []roundFileChange{{Rel: "api/stale.go"}}}})
	testkit.WriteFile(t, path, string(data))
	got := rv.diffRounds(context.Background(), ws, []ReviewRound{{N: 1, Snapshots: map[string]string{"api": one}}, {N: 2, Snapshots: map[string]string{"api": two}}}, 1, 2)
	for _, f := range got.Repos[0].Files {
		if f.Rel == "api/stale.go" {
			t.Fatalf("the stale answer came back: %+v", got.Repos[0].Files)
		}
	}
	var c cachedRepoChange
	if raw, err := os.ReadFile(path); err != nil || json.Unmarshal(raw, &c) != nil || !strings.HasPrefix(c.Key, "v2 ") {
		t.Fatalf("the cache on disk: %v %+v", err, c.Key)
	}
}

// A diff of two rounds is kept in memory until HEAD, its branch or the base moves: the rounds'
// snapshots never change. Read again, it comes from the cache on disk, made to say 99 here.
func TestRoundDiffsKeptUntilTheirStateMoves(t *testing.T) {
	cases := []struct {
		name string
		move func(t *testing.T, dir string)
		want int // the adds answered: 1 kept in memory, 99 read again
	}{
		{"nothing moved", func(*testing.T, string) {}, 1},
		{"an untracked file: two rounds do not see the work tree", func(t *testing.T, dir string) { testkit.WriteFile(t, filepath.Join(dir, "new.go"), "x\n") }, 1},
		{"a commit moves HEAD", func(t *testing.T, dir string) {
			testkit.WriteFile(t, filepath.Join(dir, "c.go"), "c\n")
			testkit.Git(t, dir, "add", "-A")
			testkit.Git(t, dir, "commit", "-q", "-m", "c")
		}, 99},
		{"another branch checked out", func(t *testing.T, dir string) { testkit.Git(t, dir, "checkout", "-q", "-b", "other") }, 99},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ws := t.TempDir()
			testkit.GitEnv(t)
			dir := filepath.Join(ws, "api")
			testkit.Git(t, ws, "init", "-q", "-b", "main", "api")
			testkit.WriteFile(t, filepath.Join(dir, "a.go"), "1\n")
			testkit.Git(t, dir, "add", "-A")
			testkit.Git(t, dir, "commit", "-q", "-m", "init")
			one := snapRepo(t, dir, 1)
			testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
			two := snapRepo(t, dir, 2)
			testkit.Git(t, dir, "checkout", "-q", "--", ".")
			rounds := []ReviewRound{{N: 1, Snapshots: map[string]string{"api": one}}, {N: 2, Snapshots: map[string]string{"api": two}}}
			rv := &Reviews{Dir: t.TempDir()}
			if first := rv.diffRounds(context.Background(), ws, rounds, 1, 2); len(first.Repos) != 1 || len(first.Repos[0].Files) != 1 {
				t.Fatalf("first read: %+v", first)
			}
			path := RoundCacheFile(rv.RoundCache(ws), 1, 2, "api")
			var c cachedRepoChange
			if data, err := os.ReadFile(path); err != nil || json.Unmarshal(data, &c) != nil {
				t.Fatalf("no cache on disk: %v", err)
			}
			c.Change.Files[0].Adds = 99
			data, _ := json.Marshal(c)
			testkit.WriteFile(t, path, string(data))
			tc.move(t, dir)
			if got := rv.diffRounds(context.Background(), ws, rounds, 1, 2).Repos[0].Files[0].Adds; got != tc.want {
				t.Fatalf("adds %d, want %d", got, tc.want)
			}
		})
	}
}

// roundStateKey moves with the base branch's commit, and with the work tree only when asked to.
func TestRoundStateKey(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "a\n"})
	testkit.Git(t, dir, "branch", "base")
	key := func(label string, work bool) string {
		k, ok := roundStateKey(context.Background(), dir, label, work)
		if !ok {
			t.Fatalf("no key for %q", label)
		}
		return k
	}
	before, beforeWork := key("base", false), key("base", true)
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "edited\n")
	if key("base", false) != before || key("base", true) == beforeWork {
		t.Fatal("an edit moves the work tree's key alone")
	}
	testkit.Git(t, dir, "update-ref", "refs/heads/base", testkit.GitOut(t, dir, "commit-tree", "-m", "b", "-p", "HEAD", "HEAD^{tree}"))
	if key("base", false) == before {
		t.Fatal("the base branch moved, the key did not")
	}
	if _, ok := roundStateKey(context.Background(), dir, "gone", false); ok {
		t.Fatal("a base that is no commit gives a key")
	}
}

// BenchmarkRoundChanges times GET /api/reviews/rounds/changes's read of a review space's 8 repos:
// cold (nothing kept, in memory or on disk), on disk only (a server started again) and kept.
func BenchmarkRoundChanges(b *testing.B) {
	ws := b.TempDir()
	testkit.GitEnv(b)
	snaps := []map[string]string{{}, {}}
	for i := range 8 {
		repo := fmt.Sprintf("svc%d", i)
		dir := filepath.Join(ws, repo)
		testkit.Git(b, ws, "init", "-q", "-b", "main", repo)
		testkit.WriteFile(b, filepath.Join(dir, "a.go"), "1\n")
		testkit.Git(b, dir, "add", "-A")
		testkit.Git(b, dir, "commit", "-q", "-m", "init")
		for n := range 2 {
			testkit.WriteFile(b, filepath.Join(dir, "a.go"), fmt.Sprintf("round %d\n", n+1))
			snaps[n][repo] = snapRepo(b, dir, n+1)
		}
	}
	rounds := []ReviewRound{{N: 1, Snapshots: snaps[0]}, {N: 2, Snapshots: snaps[1]}}
	dir := b.TempDir()
	read := func(rv *Reviews, to int) {
		if got := rv.diffRounds(context.Background(), ws, rounds, 1, to); len(got.Repos) != 8 || got.Repos[0].Error != "" {
			b.Fatalf("read %+v", got)
		}
	}
	for _, to := range []int{2, 0} {
		name := map[int]string{2: "1to2", 0: "1toNow"}[to]
		b.Run(name+"/cold", func(b *testing.B) {
			for b.Loop() {
				b.StopTimer()
				_ = os.RemoveAll(dir)
				rv := &Reviews{Dir: dir}
				b.StartTimer()
				read(rv, to)
			}
		})
		b.Run(name+"/disk", func(b *testing.B) {
			read(&Reviews{Dir: dir}, to)
			for b.Loop() {
				read(&Reviews{Dir: dir}, to)
			}
		})
		b.Run(name+"/kept", func(b *testing.B) {
			rv := &Reviews{Dir: dir}
			read(rv, to)
			for b.Loop() {
				read(rv, to)
			}
		})
	}
}
