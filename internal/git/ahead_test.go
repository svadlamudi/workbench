package git

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func gitIn(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=alex", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false"}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func commitFile(t *testing.T, dir, name, text string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, dir, "add", name)
	gitIn(t, dir, "commit", "-qm", "change "+name)
}

// newClone is a clone of a bare origin on main with one pushed commit, on a new branch PROJ-12.
func newClone(t *testing.T) string {
	t.Helper()
	root := testkit.RealTempDir(t)
	origin, clone := filepath.Join(root, "origin.git"), filepath.Join(root, "api")
	gitIn(t, root, "init", "-q", "--bare", "-b", "main", origin)
	gitIn(t, root, "clone", "-q", origin, clone)
	commitFile(t, clone, "a.txt", "a\n")
	gitIn(t, clone, "push", "-q", "origin", "HEAD:main")
	gitIn(t, clone, "checkout", "-qb", "PROJ-12")
	return clone
}

func TestAheadCountsUnpushedCommits(t *testing.T) {
	clone, ctx := newClone(t), context.Background()
	commitFile(t, clone, "b.txt", "b\n")
	commitFile(t, clone, "c.txt", "c\n")
	a, err := AheadOf(ctx, clone)
	if err != nil || a.Branch != "PROJ-12" || a.Pushed || a.Ahead != 2 || a.Dirty {
		t.Fatalf("never pushed: %+v %v", a, err)
	}
	a, out, err := Push(ctx, clone)
	if err != nil || !a.Pushed || a.Ahead != 0 || a.Upstream != "origin/PROJ-12" {
		t.Fatalf("after push: %+v %v\n%s", a, err, out)
	}
	commitFile(t, clone, "d.txt", "d\n")
	if a, err = AheadOf(ctx, clone); err != nil || a.Ahead != 1 || !a.Pushed {
		t.Fatalf("one more commit: %+v %v", a, err)
	}
}

func TestPushRefusesDirtyTree(t *testing.T) {
	clone, ctx := newClone(t), context.Background()
	commitFile(t, clone, "b.txt", "b\n")
	if err := os.WriteFile(filepath.Join(clone, "a.txt"), []byte("edited\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	a, _, err := Push(ctx, clone)
	if err == nil || !strings.Contains(err.Error(), "uncommitted changes") || !a.Dirty || a.Ahead != 1 {
		t.Fatalf("dirty push: %+v %v", a, err)
	}
	if b, _ := AheadOf(ctx, clone); b.Pushed {
		t.Fatalf("the dirty push went out: %+v", b)
	}
}

// AheadOf reads each way a branch can stand against its upstream as the separate reads did: the
// upstream's name, the commits ahead of it, an untracked file not making the tree dirty, an upstream
// gone counting against the remotes, and a detached HEAD refused.
func TestAheadOfEachStanding(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name    string
		arrange func(t *testing.T, clone string)
		want    Ahead
		err     error
	}{
		{"pushed, then one commit", func(t *testing.T, clone string) {
			gitIn(t, clone, "push", "-qu", "origin", "PROJ-12")
			commitFile(t, clone, "b.txt", "b\n")
		}, Ahead{Branch: "PROJ-12", Upstream: "origin/PROJ-12", Ahead: 1, Pushed: true}, nil},
		{"an untracked file is not dirty", func(t *testing.T, clone string) {
			gitIn(t, clone, "push", "-qu", "origin", "PROJ-12")
			testkit.WriteFile(t, filepath.Join(clone, "new.txt"), "n\n")
		}, Ahead{Branch: "PROJ-12", Upstream: "origin/PROJ-12", Pushed: true}, nil},
		{"a staged edit is dirty", func(t *testing.T, clone string) {
			testkit.WriteFile(t, filepath.Join(clone, "a.txt"), "edited\n")
			gitIn(t, clone, "add", "a.txt")
		}, Ahead{Branch: "PROJ-12", Dirty: true}, nil},
		{"its upstream gone", func(t *testing.T, clone string) {
			gitIn(t, clone, "push", "-qu", "origin", "PROJ-12")
			commitFile(t, clone, "b.txt", "b\n")
			gitIn(t, clone, "push", "-q", "origin", ":PROJ-12")
		}, Ahead{Branch: "PROJ-12", Ahead: 1}, nil},
		{"HEAD detached", func(t *testing.T, clone string) { gitIn(t, clone, "checkout", "-q", "--detach") }, Ahead{}, ErrDetached},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			clone := newClone(t)
			c.arrange(t, clone)
			got, err := AheadOf(ctx, clone)
			if got != c.want || err != c.err {
				t.Errorf("AheadOf = %+v, %v; want %+v, %v", got, err, c.want, c.err)
			}
		})
	}
}

// CommitsAhead lists what a push sends, newest first, at most max: past the upstream once pushed,
// else what no remote branch has; nothing when there is nothing to send.
func TestCommitsAhead(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name    string
		arrange func(t *testing.T, clone string) bool
		max     int
		want    []string
	}{
		{"never pushed: what no remote has", func(t *testing.T, clone string) bool {
			commitFile(t, clone, "b.txt", "b\n")
			commitFile(t, clone, "c.txt", "c\n")
			return false
		}, 5, []string{"change c.txt", "change b.txt"}},
		{"pushed: past the upstream, at most max", func(t *testing.T, clone string) bool {
			gitIn(t, clone, "push", "-qu", "origin", "PROJ-12")
			for _, f := range []string{"b.txt", "c.txt", "d.txt"} {
				commitFile(t, clone, f, f+"\n")
			}
			return true
		}, 2, []string{"change d.txt", "change c.txt"}},
		{"pushed, nothing new", func(t *testing.T, clone string) bool {
			gitIn(t, clone, "push", "-qu", "origin", "PROJ-12")
			return true
		}, 5, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			clone := newClone(t)
			pushed := c.arrange(t, clone)
			cs, err := CommitsAhead(ctx, clone, pushed, c.max)
			var got []string
			for _, x := range cs {
				if len(x.SHA) < 7 {
					t.Errorf("short sha %q", x.SHA)
				}
				got = append(got, x.Subject)
			}
			if err != nil || strings.Join(got, "|") != strings.Join(c.want, "|") {
				t.Errorf("CommitsAhead = %q, %v; want %q", got, err, c.want)
			}
		})
	}
}
