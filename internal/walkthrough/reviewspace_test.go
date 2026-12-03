//go:build darwin || linux

package walkthrough

import (
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/askspace"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// A review space: a detached worktree per pull request at its head, <repo>-<n>, two of them of one
// clone, each fetched as refs/workbench/pr/<n>, the marker listing each PR with its base and fork
// and each tree by its folder. Each worktree's changes are its own PR's, against its own fork under
// its own base's name, as the Changes view, a review tab's base version and a walkthrough take them;
// the space as a whole names no base. It is a PR space to the walkthrough, its journal line names
// its ticket, and GET /api/askspaces lists it with its key and PRs.
func TestReviewSpace(t *testing.T) {
	f := askspace.NewReviewFixture(t)
	e := f.E
	a := f.Review(t, "ABC-12", f.Link7, f.Link9, f.Link12, f.Link7)
	root := filepath.Join(e.Spaces, "review-abc-12")
	wantResults := []askspace.AskspaceResult{
		{Name: "widget-7", Path: filepath.Join(root, "widget-7"), Head: f.Head7, Outcome: askspace.AskspaceAdded},
		{Name: "widget-9", Path: filepath.Join(root, "widget-9"), Head: f.Head9, Outcome: askspace.AskspaceAdded},
		{Name: "gadget-12", Path: filepath.Join(root, "gadget-12"), Head: f.Head12, Outcome: askspace.AskspaceAdded},
	}
	if a.Path != root || !a.New || a.Project != "review-abc-12" || !reflect.DeepEqual(a.Results, wantResults) {
		t.Fatalf("answer %+v", a)
	}
	wantMark := spaces.AskspaceMark{Kind: spaces.AskspaceKindReview, Key: "ABC-12", Title: "Bound the token refresh", Created: timex.RFC3339(testkit.AskspaceClock),
		PRs: []config.AskspaceReviewPR{
			{URL: f.Link7, Repo: "acme/widget", Number: 7, Title: "Bound the token refresh", State: "OPEN", Base: "origin/main", Fork: f.Fork7, Dir: "widget-7", Head: f.Head7},
			{URL: f.Link9, Repo: "acme/widget", Number: 9, Title: "Fix the release", State: "OPEN", Base: "origin/release/2", Fork: f.Fork9, Dir: "widget-9", Head: f.Head9},
			{URL: f.Link12, Repo: "acme/gadget", Number: 12, Title: "Call the new API", State: "OPEN", Base: "origin/main", Fork: f.Fork12, Dir: "gadget-12", Head: f.Head12},
		},
		Trees: []spaces.AskspaceTree{{Name: "gadget", Dir: "gadget-12", Branch: "main", Head: f.Head12}, {Name: "widget", Dir: "widget-7", Branch: "main", Head: f.Head7},
			{Name: "widget", Dir: "widget-9", Branch: "release/2", Head: f.Head9}}}
	if m, err := spaces.AskspaceReadMark(root); err != nil || !reflect.DeepEqual(m, wantMark) {
		t.Errorf("marker %+v, %v", m, err)
	}
	for dir, head := range map[string]string{"widget-7": f.Head7, "widget-9": f.Head9, "gadget-12": f.Head12} {
		if got := git.RevParse(t, filepath.Join(root, dir), "HEAD"); got != head {
			t.Errorf("%s: at %s, want %s", dir, got, head)
		}
		if out, err := exec.Command("git", "-C", filepath.Join(root, dir), "symbolic-ref", "-q", "HEAD").Output(); err == nil {
			t.Errorf("%s is on %s, want it detached", dir, out)
		}
	}
	for clone, refs := range map[string][]string{f.WidgetClone: {askspace.AskspacePRRef(7) + "=" + f.Head7, askspace.AskspacePRRef(9) + "=" + f.Head9}, f.GadgetClone: {askspace.AskspacePRRef(12) + "=" + f.Head12}} {
		got := testkit.AskspaceRefs(t, clone)
		for _, ref := range refs {
			if !slices.Contains(got, ref) {
				t.Errorf("%s lacks %s: %q", clone, ref, got)
			}
		}
	}

	p := e.Srv.Projects[a.Project]
	p.Index()
	pc := p.Changes("")
	var changed, bases []string
	for _, fd := range pc.Files {
		changed = append(changed, fd.Rel)
	}
	for _, r := range pc.Repos {
		bases = append(bases, r.Path+"@"+r.Base)
	}
	if want := []string{filepath.Join("gadget-12", "api.go"), filepath.Join("widget-7", "token.go"), filepath.Join("widget-9", "fix.go")}; !slices.Equal(changed, want) {
		t.Errorf("changes %q, want each PR's own", changed)
	}
	if want := []string{"gadget-12@origin/main", "widget-7@origin/main", "widget-9@origin/release/2"}; !slices.Equal(bases, want) {
		t.Errorf("bases %q", bases)
	}
	if diff, _ := WalkDiff(t.Context(), root, pc.Repos); !strings.Contains(diff, "widget-9/fix.go") || strings.Contains(diff, "release.go") || strings.Contains(diff, "later.go") {
		t.Errorf("the walkthrough's diff:\n%s", diff)
	}
	tf, err := server.ResolveToolFile(p, filepath.Join(root, "widget-9", "release.go"))
	if err != nil {
		t.Fatal(err)
	}
	if res, err := server.FileBaseOf(t.Context(), tf, true, ""); err != nil || res.Commit != f.Fork9 || res.Label != "origin/release/2" || res.Content != "package main\n" {
		t.Errorf("widget-9's base version: %+v, %v", res, err)
	}
	if base, label := e.Srv.WorkspaceBase(root); base != "" || label != "" {
		t.Errorf("the space names the base %q (%q) as a whole", base, label)
	}
	if !spaces.AskspacePR(e.Spaces, root) {
		t.Error("a review space is no PR space to the walkthrough")
	}
	if lines := e.Journal(t); len(lines) != 1 || lines[0]["key"] != "ABC-12" || lines[0]["to"] != "created" || lines[0]["path"] != root {
		t.Errorf("journal %v", lines)
	}
	listed := testkit.Decode[[]askspace.AskspaceListed](t, testkit.Call(t, e.Mux, "GET", "/api/askspaces", nil))
	if len(listed) != 1 || listed[0].Kind != spaces.AskspaceKindReview || listed[0].Key != "ABC-12" || len(listed[0].PRs) != 3 || listed[0].Project != "review-abc-12" {
		t.Errorf("listed %+v", listed)
	}
}
