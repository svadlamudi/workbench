package review

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestRoundList(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want []int
	}{
		{"3", []int{3}},
		{"1,3,5-7", []int{1, 3, 5, 6, 7}},
		{"4-5, 2 ,5,4", []int{4, 5, 2}},
		{"1-64", nil}, // filled in below: 64 at most is fine
		{"0", nil},
		{"a", nil},
		{"3-1", nil},
		{"1-", nil},
		{"1,,2", nil},
		{"1-65", nil},
		{"1-40,41-65", nil},
	} {
		got, err := roundList(tc.in)
		want := tc.want
		if tc.in == "1-64" {
			for n := 1; n <= 64; n++ {
				want = append(want, n)
			}
		}
		if want == nil && err == nil || want != nil && (err != nil || !reflect.DeepEqual(got, want)) {
			t.Errorf("roundList(%q) = %v, %v; want %v", tc.in, got, err, want)
		}
	}
}

func TestNextSnapRound(t *testing.T) {
	snap := map[string]string{"api": "x"}
	rounds := []ReviewRound{{N: 1, Snapshots: snap}, {N: 2}, {N: 4, Snapshots: snap}, {N: 3, Snapshots: snap}}
	for n, want := range map[int]int{1: 3, 2: 3, 3: 4, 4: 0, 9: 0} {
		if got := nextSnapRound(rounds, n); got != want {
			t.Errorf("after round %d: %d, want %d", n, got, want)
		}
	}
}

// TestRoundBatchAnswersAsEachRoundAlone: a batch over two repos and five rounds (one with no
// snapshot) answers each round as GET ?from=n&to=<next round with a snapshot> does alone, the last up
// to the work tree, and keeps each round's repos as that read does.
func TestRoundBatchAnswersAsEachRoundAlone(t *testing.T) {
	ws := t.TempDir()
	testkit.GitEnv(t)
	snaps := map[int]map[string]string{}
	for _, repo := range []string{"api", "web"} {
		dir := filepath.Join(ws, repo)
		testkit.Git(t, ws, "init", "-q", "-b", "main", repo)
		testkit.WriteFile(t, filepath.Join(dir, "a.go"), "0\n")
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", "init")
		for _, n := range []int{1, 2, 4} {
			testkit.WriteFile(t, filepath.Join(dir, "a.go"), fmt.Sprintf("%d\n", n))
			testkit.WriteFile(t, filepath.Join(dir, fmt.Sprintf("r%d.go", n)), "new\n")
			if snaps[n] == nil {
				snaps[n] = map[string]string{}
			}
			snaps[n][repo] = snapRepo(t, dir, n)
		}
		testkit.WriteFile(t, filepath.Join(dir, "now.go"), "now\n")
	}
	rounds := []ReviewRound{{N: 1, Snapshots: snaps[1]}, {N: 2, Snapshots: snaps[2]}, {N: 3}, {N: 4, Snapshots: snaps[4]}}
	ns := []int{4, 1, 2, 3, 7}
	rv := &Reviews{Dir: t.TempDir()}
	got := rv.diffRoundBatch(context.Background(), ws, rounds, ns)
	alone := &Reviews{Dir: t.TempDir()}
	want := []RoundChanges{
		alone.diffRounds(context.Background(), ws, rounds, 4, 0),
		alone.diffRounds(context.Background(), ws, rounds, 1, 2),
		alone.diffRounds(context.Background(), ws, rounds, 2, 4),
		alone.diffRounds(context.Background(), ws, rounds, 3, 4),
		{From: 7, Repos: []roundRepoChange{}, Error: "no round 7"},
	}
	if !reflect.DeepEqual(got.Changes, want) {
		t.Fatalf("batch:\n%+v\nwant\n%+v", got.Changes, want)
	}
	if len(want[0].Repos) != 2 || len(want[0].Repos[0].Files) != 1 || want[0].Repos[0].Files[0].Rel != "api/now.go" || want[3].None == "" {
		t.Fatalf("the reads alone are not what the test means: %+v", want)
	}
	if n := rv.rounds.Len(); n != 6 {
		t.Fatalf("the batch kept %d repo rounds, want 6 (3 rounds diffed × 2 repos)", n)
	}
	if again := rv.diffRoundBatch(context.Background(), ws, rounds, ns); !reflect.DeepEqual(again, got) || rv.rounds.Len() != 6 {
		t.Fatalf("a second batch: %+v", again)
	}
	// the work tree moved: the last round's changes up to now are read again, the past rounds' kept
	testkit.WriteFile(t, filepath.Join(ws, "web", "later.go"), "later\n")
	moved := rv.diffRoundBatch(context.Background(), ws, rounds, ns)
	if files := moved.Changes[0].Repos[1].Files; len(files) != 2 || files[0].Rel != "web/later.go" || !reflect.DeepEqual(moved.Changes[1:], got.Changes[1:]) {
		t.Fatalf("after the work tree moved: %+v", moved.Changes[0])
	}
}

// BenchmarkRoundBatch is the Rounds pane opening on 40 rounds of 2 repos: one batch, against 40 reads
// of a round each, cold (nothing kept, on disk or in memory) and kept.
func BenchmarkRoundBatch(b *testing.B) {
	ws := b.TempDir()
	testkit.GitEnv(b)
	const n = 40
	rounds := make([]ReviewRound, n)
	for i := range rounds {
		rounds[i] = ReviewRound{N: i + 1, Snapshots: map[string]string{}}
	}
	for _, repo := range []string{"api", "web"} {
		dir := filepath.Join(ws, repo)
		testkit.Git(b, ws, "init", "-q", "-b", "main", repo)
		testkit.WriteFile(b, filepath.Join(dir, "a.go"), "0\n")
		testkit.Git(b, dir, "add", "-A")
		testkit.Git(b, dir, "commit", "-q", "-m", "init")
		for i := range n {
			testkit.WriteFile(b, filepath.Join(dir, "a.go"), fmt.Sprintf("%d\n", i+1))
			rounds[i].Snapshots[repo] = snapRepo(b, dir, i+1)
		}
	}
	ns := make([]int, n)
	for i := range ns {
		ns[i] = i + 1
	}
	each := func(rv *Reviews) {
		for _, r := range ns {
			rv.diffRounds(context.Background(), ws, rounds, r, nextSnapRound(rounds, r))
		}
	}
	batch := func(rv *Reviews) { rv.diffRoundBatch(context.Background(), ws, rounds, ns) }
	for _, c := range []struct {
		name string
		read func(*Reviews)
	}{{"each", each}, {"batch", batch}} {
		b.Run(c.name+"/cold", func(b *testing.B) {
			for b.Loop() {
				b.StopTimer()
				rv := &Reviews{Dir: b.TempDir()}
				b.StartTimer()
				c.read(rv)
			}
		})
		b.Run(c.name+"/kept", func(b *testing.B) {
			rv := &Reviews{Dir: b.TempDir()}
			c.read(rv)
			for b.Loop() {
				c.read(rv)
			}
		})
	}
}
