package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// changesSaid is what a change set says, to compare reads: its base, each repo's branch, base, fork
// commit and commits ahead, each file's status and runs, and the files deleted.
func changesSaid(pc *gitpkg.ProjectChanges) string {
	var b strings.Builder
	fmt.Fprintf(&b, "base %s\n", pc.Base)
	for _, r := range pc.Repos {
		fmt.Fprintf(&b, "repo %q %s %s %s %d\n", r.Path, r.Branch, r.Base, r.Commit, r.Ahead)
	}
	for _, f := range pc.Files {
		fmt.Fprintf(&b, "file %s %s untracked %v %s\n", f.Rel, f.Status, f.Untracked, gitpkg.RunsString(f.Changes))
	}
	for _, d := range pc.Deleted {
		fmt.Fprintf(&b, "deleted %s\n", d.Rel)
	}
	return b.String()
}

// A repo that has not moved answers from the part kept: the same runs, not a read of them again; a
// caller changing its copy changes nothing kept.
func TestChangesKeptWhileTheRepoStands(t *testing.T) {
	s, _, _ := newRepoProject(t)
	p := s.Projects["p"]
	first, again := p.Changes(""), p.Changes("")
	if changesSaid(first) != changesSaid(again) {
		t.Fatalf("two reads differ:\n%s\n%s", changesSaid(first), changesSaid(again))
	}
	if &first.Files[0].Changes[0] != &again.Files[0].Changes[0] {
		t.Errorf("the second read read %s again", first.Files[0].Rel)
	}
	again.Files[0].Status = "X"
	if p.Changes("").Files[0].Status == "X" {
		t.Error("a caller's change of its copy reached the kept part")
	}
}

// Whatever moves a repo, the next read says what a project with nothing kept reads.
func TestChangesKeptGoWhenTheRepoMoves(t *testing.T) {
	cases := []struct {
		name  string
		setup func(t *testing.T, root string) // before the first read
		move  func(t *testing.T, root string)
	}{
		{"an edit of a changed file", nil, func(t *testing.T, root string) { testkit.WriteFile(t, filepath.Join(root, "b.go"), "1\n2\n3\n") }},
		{"an edit keeping the size", nil, func(t *testing.T, root string) { testkit.WriteFile(t, filepath.Join(root, "b.go"), "3\n2\n") }},
		{"an edit of an unchanged file", nil, func(t *testing.T, root string) {
			testkit.WriteFile(t, filepath.Join(root, "b.go"), "1\n")
		}},
		{"a new untracked file", nil, func(t *testing.T, root string) { testkit.WriteFile(t, filepath.Join(root, "c.go"), "1\n2\n") }},
		{"an untracked file added", func(t *testing.T, root string) { testkit.WriteFile(t, filepath.Join(root, "c.go"), "1\n2\n") },
			func(t *testing.T, root string) { testkit.Git(t, root, "add", "c.go") }},
		{"HEAD detached", nil, func(t *testing.T, root string) { testkit.Git(t, root, "checkout", "-q", "--detach") }},
		{"a commit", nil, func(t *testing.T, root string) { testkit.Git(t, root, "commit", "-q", "-am", "more") }},
		{"a fetch moved origin/main", nil, func(t *testing.T, root string) {
			testkit.Git(t, root, "update-ref", "refs/remotes/origin/main", "HEAD")
		}},
		{"another branch checked out", nil, func(t *testing.T, root string) { testkit.Git(t, root, "checkout", "-q", "-b", "feature") }},
		{"an edit in a nested repo", nil, func(t *testing.T, root string) { testkit.WriteFile(t, filepath.Join(root, "nested", "n.go"), "x\n") }},
		{"a nested repo's branch moved", nil, func(t *testing.T, root string) {
			testkit.Git(t, filepath.Join(root, "nested"), "commit", "-q", "-am", "emptied")
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, _, root := newRepoProject(t)
			p := s.Projects["p"]
			if c.setup != nil {
				c.setup(t, root)
			}
			before := changesSaid(p.Changes(""))
			c.move(t, root)
			got := changesSaid(p.Changes(""))
			unkept := NewProject(p.Cfg, s)
			unkept.Index()
			want := changesSaid(unkept.Changes(""))
			if got != want {
				t.Errorf("after the move:\n%s\nwant, as read with nothing kept:\n%s", got, want)
			}
			if got == before {
				t.Errorf("the move changed nothing the change set says:\n%s", got)
			}
		})
	}
}

// POST /api/changes/prefetch reads the changes behind its answer, so that the next read finds each
// repo kept; a stop waits for that read.
func TestChangesPrefetch(t *testing.T) {
	s, mux, _ := newRepoProject(t)
	p := s.Projects["p"]
	if rec := testkit.Call(t, mux, "POST", "/api/changes/prefetch?project=p", nil); rec.Code != http.StatusAccepted || rec.Body.Len() != 0 {
		t.Fatalf("prefetch: %d %s", rec.Code, rec.Body)
	}
	s.StopFeatures(time.Now().Add(10 * time.Second))
	if n := p.kept.Len(); n != 2 {
		t.Errorf("after the prefetch %d repos are kept, want both", n)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/changes/prefetch?project=nope", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("an unknown project: %d", rec.Code)
	}
	if rec := testkit.Call(t, mux, "GET", "/api/changes/prefetch?project=p", nil); rec.Code == http.StatusAccepted {
		t.Errorf("GET prefetched: %d", rec.Code)
	}
}
