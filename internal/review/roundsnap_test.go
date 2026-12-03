package review

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func snapRepo(t *testing.T, dir string, n int) string {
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
	if data, err := os.ReadFile(path); err != nil || json.Unmarshal(data, &c) != nil || c.Key != one+".."+two {
		t.Fatalf("round 1 to 2's cache: %v %+v", err, c)
	}
	c.Change.Files[0].Adds = 99
	data, _ := json.Marshal(c)
	testkit.WriteFile(t, path, string(data))
	if again := rv.diffRounds(context.Background(), ws, rounds, 1, 2); again.Repos[0].Files[0].Adds != 99 || first.Repos[0].Files[0].Adds != 1 {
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
