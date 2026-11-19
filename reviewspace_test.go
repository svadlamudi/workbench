//go:build darwin || linux

package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// reviewFixture is a review space's world: the clones of widget and gadget, widget's pull requests 7
// (against main) and 9 (against release/2) and gadget's 12, each forked from its base, which then
// moved on.
type reviewFixture struct {
	e                        *askspaceEnv
	widget, gadget           string // the working repos
	widgetClone, gadgetClone string
	fork7, fork9, fork12     string
	head7, head9, head12     string
	link7, link9, link12     string
}

func newReviewFixture(t *testing.T) *reviewFixture {
	t.Helper()
	f := &reviewFixture{e: newAskspaceEnv(t)}
	e := f.e
	f.widget, f.widgetClone = e.repo(t, "widget", "main")
	f.gadget, f.gadgetClone = e.repo(t, "gadget", "main")

	f.fork7 = revParse(t, f.widget, "main")
	git(t, f.widget, "checkout", "-q", "-b", "seven")
	f.head7 = askspaceCommitFile(t, f.widget, "token.go", "package main\n\nfunc refresh() {}\n")
	e.push(t, "widget", f.widget, f.head7, "refs/pull/7/head")

	git(t, f.widget, "checkout", "-q", "-b", "release/2", "main")
	f.fork9 = askspaceCommitFile(t, f.widget, "release.go", "package main\n")
	e.push(t, "widget", f.widget, "release/2", "refs/heads/release/2")
	git(t, f.widget, "checkout", "-q", "-b", "nine")
	f.head9 = askspaceCommitFile(t, f.widget, "fix.go", "package main\n")
	e.push(t, "widget", f.widget, f.head9, "refs/pull/9/head")

	git(t, f.widget, "checkout", "-q", "main")
	askspaceCommitFile(t, f.widget, "later.go", "package main\n") // main moves on after the PRs forked
	e.push(t, "widget", f.widget, "main", "refs/heads/main")

	f.fork12 = revParse(t, f.gadget, "main")
	git(t, f.gadget, "checkout", "-q", "-b", "twelve")
	f.head12 = askspaceCommitFile(t, f.gadget, "api.go", "package main\n")
	e.push(t, "gadget", f.gadget, f.head12, "refs/pull/12/head")

	f.link7 = e.pr(t, "widget", 7, "Bound the token refresh", "main", f.head7)
	f.link9 = e.pr(t, "widget", 9, "Fix the release", "release/2", f.head9)
	f.link12 = e.pr(t, "gadget", 12, "Call the new API", "main", f.head12)
	return f
}

// review opens the review space of key with links.
func (f *reviewFixture) review(t *testing.T, key string, links ...string) askspaceAnswer {
	t.Helper()
	return askspaceAnswerOf(t, f.e.open(t, map[string]any{"kind": "review", "key": key, "urls": links}))
}

// A review space: a detached worktree per pull request at its head, <repo>-<n>, two of them of one
// clone, each fetched as refs/workbench/pr/<n>, the marker listing each PR with its base and fork
// and each tree by its folder. Each worktree's changes are its own PR's, against its own fork under
// its own base's name, as the Changes view, a review tab's base version and a walkthrough take them;
// the space as a whole names no base. It is a PR space to the walkthrough, its journal line names
// its ticket, and GET /api/askspaces lists it with its key and PRs.
func TestReviewSpace(t *testing.T) {
	f := newReviewFixture(t)
	e := f.e
	a := f.review(t, "ABC-12", f.link7, f.link9, f.link12, f.link7)
	root := filepath.Join(e.spaces, "review-abc-12")
	wantResults := []askspaceResult{
		{Name: "widget-7", Path: filepath.Join(root, "widget-7"), Head: f.head7, Outcome: askspaceAdded},
		{Name: "widget-9", Path: filepath.Join(root, "widget-9"), Head: f.head9, Outcome: askspaceAdded},
		{Name: "gadget-12", Path: filepath.Join(root, "gadget-12"), Head: f.head12, Outcome: askspaceAdded},
	}
	if a.Path != root || !a.New || a.Project != "review-abc-12" || !reflect.DeepEqual(a.Results, wantResults) {
		t.Fatalf("answer %+v", a)
	}
	wantMark := askspaceMark{Kind: askspaceKindReview, Key: "ABC-12", Title: "Bound the token refresh", Created: rfc3339(askspaceClock),
		PRs: []askspaceReviewPR{
			{URL: f.link7, Repo: "acme/widget", Number: 7, Title: "Bound the token refresh", State: "OPEN", Base: "origin/main", Fork: f.fork7, Dir: "widget-7", Head: f.head7},
			{URL: f.link9, Repo: "acme/widget", Number: 9, Title: "Fix the release", State: "OPEN", Base: "origin/release/2", Fork: f.fork9, Dir: "widget-9", Head: f.head9},
			{URL: f.link12, Repo: "acme/gadget", Number: 12, Title: "Call the new API", State: "OPEN", Base: "origin/main", Fork: f.fork12, Dir: "gadget-12", Head: f.head12},
		},
		Trees: []askspaceTree{{Name: "gadget", Dir: "gadget-12", Branch: "main", Head: f.head12}, {Name: "widget", Dir: "widget-7", Branch: "main", Head: f.head7},
			{Name: "widget", Dir: "widget-9", Branch: "release/2", Head: f.head9}}}
	if m, err := askspaceReadMark(root); err != nil || !reflect.DeepEqual(m, wantMark) {
		t.Errorf("marker %+v, %v", m, err)
	}
	for dir, head := range map[string]string{"widget-7": f.head7, "widget-9": f.head9, "gadget-12": f.head12} {
		if got := revParse(t, filepath.Join(root, dir), "HEAD"); got != head {
			t.Errorf("%s: at %s, want %s", dir, got, head)
		}
		if out, err := exec.Command("git", "-C", filepath.Join(root, dir), "symbolic-ref", "-q", "HEAD").Output(); err == nil {
			t.Errorf("%s is on %s, want it detached", dir, out)
		}
	}
	for clone, refs := range map[string][]string{f.widgetClone: {askspacePRRef(7) + "=" + f.head7, askspacePRRef(9) + "=" + f.head9}, f.gadgetClone: {askspacePRRef(12) + "=" + f.head12}} {
		got := askspaceRefs(t, clone)
		for _, ref := range refs {
			if !slices.Contains(got, ref) {
				t.Errorf("%s lacks %s: %q", clone, ref, got)
			}
		}
	}

	p := e.srv.projects[a.Project]
	p.index()
	pc := p.changes("")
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
	if diff, _ := walkDiff(t.Context(), root, pc.Repos); !strings.Contains(diff, "widget-9/fix.go") || strings.Contains(diff, "release.go") || strings.Contains(diff, "later.go") {
		t.Errorf("the walkthrough's diff:\n%s", diff)
	}
	tf, err := resolveToolFile(p, filepath.Join(root, "widget-9", "release.go"))
	if err != nil {
		t.Fatal(err)
	}
	if res, err := fileBaseOf(t.Context(), tf, true, ""); err != nil || res.Commit != f.fork9 || res.Label != "origin/release/2" || res.Content != "package main\n" {
		t.Errorf("widget-9's base version: %+v, %v", res, err)
	}
	if base, label := e.srv.workspaceBase(root); base != "" || label != "" {
		t.Errorf("the space names the base %q (%q) as a whole", base, label)
	}
	if !askspacePR(e.spaces, root) {
		t.Error("a review space is no PR space to the walkthrough")
	}
	if lines := e.journal(t); len(lines) != 1 || lines[0]["key"] != "ABC-12" || lines[0]["to"] != "created" || lines[0]["path"] != root {
		t.Errorf("journal %v", lines)
	}
	listed := decode[[]askspaceListed](t, call(t, e.mux, "GET", "/api/askspaces", nil))
	if len(listed) != 1 || listed[0].Kind != askspaceKindReview || listed[0].Key != "ABC-12" || len(listed[0].PRs) != 3 || listed[0].Project != "review-abc-12" {
		t.Errorf("listed %+v", listed)
	}
}

// A review space's marker keeps each PR's author as gh read it, its login and profile name. GET
// /api/askspaces lists a PR whose marker names none (a space made before Workbench kept them) with
// the author the review list holds for it, without asking GitHub or writing the marker; a PR the
// review list lacks stays without one.
func TestReviewSpaceAuthors(t *testing.T) {
	f := newReviewFixture(t)
	e := f.e
	e.answerPR(t, "widget", 7, map[string]any{"title": "Bound the token refresh", "state": "OPEN", "baseRefName": "main", "headRefOid": f.head7, "mergeCommit": nil,
		"author": map[string]any{"login": "ana-dev", "name": "Ana Lee", "is_bot": false}})
	f.review(t, "ABC-12", f.link7, f.link9, f.link12)
	root := filepath.Join(e.spaces, "review-abc-12")
	authors := func(prs []askspaceReviewPR) (out []string) {
		for _, pr := range prs {
			out = append(out, pr.Author+"/"+pr.AuthorName)
		}
		return out
	}
	m, err := askspaceReadMark(root)
	if err != nil || !slices.Equal(authors(m.PRs), []string{"ana-dev/Ana Lee", "/", "/"}) {
		t.Fatalf("the marker's authors %q, %v", authors(m.PRs), err)
	}
	listed := decode[[]askspaceListed](t, call(t, e.mux, "GET", "/api/askspaces", nil))
	if len(listed) != 1 || !slices.Equal(authors(listed[0].PRs), []string{"ana-dev/Ana Lee", "/", "/"}) {
		t.Fatalf("listed without a review list: %+v", listed)
	}

	held := &reviewsPayload{PRs: []reviewsPR{{Repo: "acme/widget", Number: 7, Author: "someone-else"}, {Repo: "Acme/Widget", Number: 9, Author: "bo-dev"}},
		Merged: []reviewsPR{{Repo: "acme/other", Number: 12, Author: "not-this-one"}}}
	reviewListsBySrv.Store(e.srv, &reviewListOps{s: e.srv, held: held})
	t.Cleanup(func() { reviewListsBySrv.Delete(e.srv) })
	calls := len(e.ghCalls(t))
	listed = decode[[]askspaceListed](t, call(t, e.mux, "GET", "/api/askspaces", nil))
	if len(listed) != 1 || !slices.Equal(authors(listed[0].PRs), []string{"ana-dev/Ana Lee", "bo-dev/", "/"}) {
		t.Errorf("listed with the review list: %q", authors(listed[0].PRs))
	}
	if n := len(e.ghCalls(t)); n != calls {
		t.Errorf("listing ran gh %d times", n-calls)
	}
	if m, _ := askspaceReadMark(root); !slices.Equal(authors(m.PRs), []string{"ana-dev/Ana Lee", "/", "/"}) {
		t.Errorf("listing wrote the marker: %q", authors(m.PRs))
	}
}

// Opened again, a review space adds the PRs asked for that it lacks, and brings every PR it holds
// up to date as a PR space's worktree is: one force-pushed follows its new head while clean, one with
// uncommitted changes stays where it was, and so does its PR's entry's head, which names the commit
// its worktree is at. The PRs it holds need not be asked
// for again.
func TestReviewSpaceReopen(t *testing.T) {
	f := newReviewFixture(t)
	e := f.e
	a := f.review(t, "ABC-12", f.link7, f.link9)
	git(t, f.widget, "checkout", "-q", "-b", "seven-again", "main")
	head7 := askspaceCommitFile(t, f.widget, "token.go", "package main\n\nfunc refresh(n int) {}\n")
	e.push(t, "widget", f.widget, head7, "refs/pull/7/head")
	e.pr(t, "widget", 7, "Bound the token refresh", "main", head7)
	git(t, f.widget, "checkout", "-q", "nine")
	head9 := askspaceCommitFile(t, f.widget, "fix2.go", "package main\n")
	e.push(t, "widget", f.widget, head9, "refs/pull/9/head")
	e.pr(t, "widget", 9, "Fix the release", "release/2", head9)
	writeFile(t, filepath.Join(a.Path, "widget-9", "fix.go"), "package main\n\n// mine\n")

	again := f.review(t, "ABC-12", f.link12)
	got := map[string]string{}
	for _, r := range again.Results {
		got[r.Name] = r.Outcome + " " + r.Note
	}
	want := map[string]string{"widget-7": "updated ", "widget-9": "kept has uncommitted changes", "gadget-12": "created "}
	if again.New || !reflect.DeepEqual(got, want) {
		t.Fatalf("opened again: %+v", again)
	}
	m, err := askspaceReadMark(a.Path)
	if err != nil {
		t.Fatal(err)
	}
	var dirs []string
	for _, pr := range m.PRs {
		dirs = append(dirs, pr.Dir+"@"+pr.Head[:7])
	}
	if want := []string{"widget-7@" + head7[:7], "widget-9@" + f.head9[:7], "gadget-12@" + f.head12[:7]}; !slices.Equal(dirs, want) || m.Refreshed != rfc3339(askspaceClock) {
		t.Errorf("PRs %q, want %q, refreshed %q", dirs, want, m.Refreshed)
	}
	if tr := m.treeAt("widget-7"); tr == nil || tr.Head != head7 {
		t.Errorf("widget-7's tree %+v", tr)
	}
	if lines := e.journal(t); len(lines) != 2 || lines[1]["to"] != "refreshed" {
		t.Errorf("journal %v", lines)
	}
}

// Cleaning a review space up takes each PR's ref with its worktree, but leaves one another space
// still holds a worktree of: a PR space of one of its PRs.
func TestReviewSpaceCleanUp(t *testing.T) {
	f := newReviewFixture(t)
	e := f.e
	a := f.review(t, "ABC-12", f.link7, f.link9, f.link12)
	pr7 := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": f.link7}))
	writeFile(t, filepath.Join(a.Path, "gadget-12", "api.go"), "package main\n\n// mine\n")

	rec := e.remove(t, a.Path, false)
	if got := decode[map[string]any](t, rec); rec.Code != http.StatusConflict || !reflect.DeepEqual(got["dirty"], []any{"gadget-12"}) {
		t.Fatalf("remove while gadget-12 has changes: %d %s", rec.Code, rec.Body)
	}
	if rec := e.remove(t, a.Path, true); rec.Code != http.StatusOK {
		t.Fatalf("forced: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Lstat(a.Path); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the space is still there: %v", err)
	}
	prRefs := func(clone string) []string {
		return slices.DeleteFunc(askspaceRefs(t, clone), func(r string) bool { return !strings.HasPrefix(r, askspacePRRefs+"/") })
	}
	if got := prRefs(f.widgetClone); !slices.Equal(got, []string{askspacePRRef(7) + "=" + f.head7}) {
		t.Errorf("widget's PR refs %q, want pr-widget-7's alone", got)
	}
	if got := prRefs(f.gadgetClone); len(got) != 0 {
		t.Errorf("gadget's PR refs %q", got)
	}
	if trees := askspaceWorktrees(t, f.widgetClone); len(trees) != 2 || trees[1] != filepath.Join(pr7.Path, "widget") {
		t.Errorf("widget records %q", trees)
	}
	if lines := e.journal(t); len(lines) != 3 || lines[2]["to"] != "removed" || lines[2]["key"] != "ABC-12" {
		t.Errorf("journal %v", lines)
	}
}

// What a review space's request refuses, before anything is fetched or made; a new space none of
// whose PRs could be placed is removed again, and one where some could keeps those, the others'
// results saying why.
func TestReviewSpaceRefusals(t *testing.T) {
	f := newReviewFixture(t)
	e := f.e
	refs := askspaceRefs(t, f.widgetClone)
	many := make([]string, maxAskspacePRs+1)
	for i := range many {
		many[i] = "https://github.com/acme/widget/pull/" + strconv.Itoa(i+100)
	}
	squat := filepath.Join(e.spaces, "review-abc-99")
	writeFile(t, filepath.Join(squat, "mine.txt"), "mine\n")
	for _, c := range []struct {
		name string
		body map[string]any
		code int
		want string
	}{
		{"no key", map[string]any{"kind": "review", "urls": []string{f.link7}}, http.StatusBadRequest, "bad ticket key"},
		{"a key that is none", map[string]any{"kind": "review", "key": "../x", "urls": []string{f.link7}}, http.StatusBadRequest, "bad ticket key"},
		{"no PRs", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{" "}}, http.StatusBadRequest, "1 or more links"},
		{"too many PRs", map[string]any{"kind": "review", "key": "ABC-12", "urls": many}, http.StatusBadRequest, "41 pull requests, at most 40"},
		{"a link that is no PR", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.link7, "https://github.com/acme/widget/issues/3"}}, http.StatusBadRequest, "not a pull request link"},
		{"two PRs in one folder", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.link7, "https://github.com/other/widget/pull/7"}}, http.StatusBadRequest, "would share the folder widget-7"},
		{"a repo with no clone", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.link7, "https://github.com/acme/nowhere/pull/5"}}, http.StatusNotFound, "no clone of nowhere"},
		{"a folder of the space's name that is none", map[string]any{"kind": "review", "key": "ABC-99", "urls": []string{f.link7}}, http.StatusConflict, "is no space Workbench made"},
		{"no PR could be placed", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{"https://github.com/acme/widget/pull/404"}}, http.StatusBadGateway, "the review space was not made"},
	} {
		if rec := e.open(t, c.body); rec.Code != c.code || !strings.Contains(errorOf(t, rec), c.want) {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
	}
	if names := dirNames(e.spaces); !slices.Equal(names, []string{"review-abc-99"}) || !slices.Equal(dirNames(squat), []string{"mine.txt"}) {
		t.Errorf("a refusal made or changed something: %q", names)
	}
	if got := askspaceRefs(t, f.widgetClone); !slices.Equal(got, refs) {
		t.Errorf("a refusal fetched into the clone: %q", got)
	}

	a := f.review(t, "ABC-12", f.link7, "https://github.com/acme/widget/pull/404")
	if len(a.Results) != 2 || a.Results[0].Outcome != askspaceAdded || a.Results[1].Outcome != askspaceFailed || !strings.Contains(a.Results[1].Note, "Could not resolve") {
		t.Errorf("one PR of two failed: %+v", a.Results)
	}
	if len(a.PRs) != 1 || a.PRs[0].Number != 7 {
		t.Errorf("the marker lists %+v", a.PRs)
	}

	e.srv.cfg.tools = &toolsFound{twg: true}
	if rec := e.open(t, map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.link9}}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("GitHub off: %d %s", rec.Code, rec.Body)
	}
}

// reviewSpacePR maps a file of a review space, by its path from the workspace or absolute, to its
// PR's entry and its path in the repo; a file of no PR's worktree, a worktree's folder itself, a path
// out of the space, and any other workspace map to none. reviewSpacePRs gives the space's key and
// PRs in the marker's order, and nothing for any other folder.
func TestReviewSpacePR(t *testing.T) {
	spaces := realTempDir(t)
	root := filepath.Join(spaces, "review-abc-12")
	writeFile(t, filepath.Join(root, askspaceMarker), `{"kind": "review", "key": "ABC-12", "prs": [
		{"url": "https://github.com/acme/api/pull/175", "repo": "acme/api", "number": 175, "dir": "api-175"},
		{"url": "https://github.com/acme/web/pull/12", "repo": "acme/web", "number": 12, "dir": "web-12"}], "trees": []}`)
	for file, want := range map[string]string{
		"api-175/pkg/x.go":                        "175 pkg/x.go",
		"web-12/README.md":                        "12 README.md",
		"./api-175//pkg/../cmd/main.go":           "175 cmd/main.go",
		filepath.Join(root, "web-12", "src/a.ts"): "12 src/a.ts",
		"api-175":                       "",
		"api-175/":                      "",
		"api-178/x.go":                  "",
		"../review-abc-12/api-175/x.go": "",
		"api-175/../../x.go":            "",
		filepath.Join(spaces, "elsewhere", "x.go"): "",
		"": "",
	} {
		pr, inRepo, ok := reviewSpacePR(spaces, root, file)
		got := ""
		if ok {
			got = strconv.Itoa(pr.Number) + " " + inRepo
		}
		if got != want {
			t.Errorf("%q: %q, want %q", file, got, want)
		}
	}
	if key, prs, ok := reviewSpacePRs(spaces, root); !ok || key != "ABC-12" || len(prs) != 2 || prs[0].Dir != "api-175" || prs[1].Number != 12 {
		t.Errorf("reviewSpacePRs: %q %+v %v", key, prs, ok)
	}
	pr := filepath.Join(spaces, "pr-api-175")
	writeFile(t, filepath.Join(pr, askspaceMarker), `{"kind": "pr", "url": "https://github.com/acme/api/pull/175", "number": 175, "trees": []}`)
	if _, _, ok := reviewSpacePR(spaces, pr, "api/x.go"); ok {
		t.Error("a PR space is no review space")
	}
	if _, _, ok := reviewSpacePRs(spaces, pr); ok {
		t.Error("reviewSpacePRs of a PR space")
	}
	if _, _, ok := reviewSpacePRs(spaces, filepath.Join(root, "api-175")); ok {
		t.Error("reviewSpacePRs of a worktree of the space")
	}
	if _, _, ok := reviewSpacePR(realTempDir(t), root, "api-175/x.go"); ok {
		t.Error("a review space outside spaces_dir")
	}
}

// Only a review space's marker names its repos' bases: a folder review-<key> directly in spaces_dir
// whose marker is of kind review, each PR's fork a commit's id under its folder. A PR whose fork is
// none keeps the default bases; a PR space, a review marker in a folder of another name, or one
// outside spaces_dir names none.
func TestReviewSpaceBases(t *testing.T) {
	spaces := realTempDir(t)
	s := serverWith(&config{SpacesDir: spaces})
	fork := strings.Repeat("0f", 20)
	mark := `{"kind": "review", "key": "ABC-12", "prs": [{"dir": "api-175", "base": "origin/main", "fork": "` + fork + `"},
		{"dir": "web-12", "base": "origin/main", "fork": "HEAD"}, {"dir": "../x-1", "base": "origin/main", "fork": "` + fork + `"}], "trees": []}`
	root := filepath.Join(spaces, "review-abc-12")
	writeFile(t, filepath.Join(root, askspaceMarker), mark)
	if got, want := s.workspaceRepoBases(root), map[string]namedBase{"api-175": {Base: fork, Label: "origin/main"}}; !reflect.DeepEqual(got, want) {
		t.Errorf("a review space: %+v", got)
	}
	for _, other := range []string{filepath.Join(spaces, "pr-api-175"), filepath.Join(spaces, "abc-12"), filepath.Join(realTempDir(t), "review-abc-12")} {
		writeFile(t, filepath.Join(other, askspaceMarker), mark)
		if got := s.workspaceRepoBases(other); got != nil {
			t.Errorf("%s: %+v", other, got)
		}
	}
	if got := s.workspaceRepoBases(filepath.Join(root, "api-175")); got != nil {
		t.Errorf("a worktree of the space: %+v", got)
	}
}

// Run reviewer starts a Claude session of the review space at the space's root, never in a worktree,
// on the review_prs operation's message naming each PR, its worktree and its fork; a path that is no
// review space is refused and starts nothing.
func TestReviewSpaceRunReviewer(t *testing.T) {
	f := newReviewFixture(t)
	e := f.e
	a := f.review(t, "ABC-12", f.link7, f.link12)
	record := filepath.Join(t.TempDir(), "claude-runs")
	e.srv.cfg.ClaudeSessionsDir = t.TempDir()
	tm := &terminals{s: e.srv, tmux: startTestTmux(t), shell: sleeper, codex: sleeper, host: "test-host",
		claude: []string{"/bin/sh", "-c", `printf '%s\n' "$(pwd -P)" "$@" ---- >> "$0"; exec sleep 300`, record}}
	e.as.ops().term = tm
	e.mux.HandleFunc("POST /api/askspaces/review/run", e.as.handle(e.as.handleRunReviewer))

	for _, path := range []string{filepath.Join(a.Path, "widget-7"), e.spaces, "review-abc-12"} {
		if rec := call(t, e.mux, "POST", "/api/askspaces/review/run", map[string]any{"path": path}); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	rec := call(t, e.mux, "POST", "/api/askspaces/review/run", map[string]any{"path": a.Path, "cols": 120, "rows": 40})
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	name := decode[map[string]string](t, rec)["name"]
	var run string
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if data, err := os.ReadFile(record); err == nil && strings.Contains(string(data), "----") {
			run = string(data)
			break
		}
	}
	args := strings.Split(strings.TrimSuffix(run, "\n----\n"), "\n")
	if len(args) < 8 || args[0] != a.Path || !slices.Contains(args, "--session-id") || !slices.Contains(args, name) {
		t.Fatalf("%s ran %q", name, args)
	}
	if msg := strings.Join(args[7:], "\n"); !strings.HasPrefix(msg, "Review the pull requests of ABC-12 (“Bound the token refresh”)") ||
		!strings.Contains(msg, "- widget#7 “Bound the token refresh” ("+f.link7+") in widget-7/, compared with origin/main at "+f.fork7) ||
		!strings.Contains(msg, "gadget#12") {
		t.Errorf("the reviewer's message:\n%s", msg)
	}
	if got := mustTmux(t, tm.tmux, "display-message", "-p", "-t", targetPane(name), "#{@cb_workspace} #{@cb_kind} #{@cb_role} [#{@cb_launch}]"); got != a.Path+" claude adhoc []" {
		t.Errorf("tags %q", got)
	}
}

// reviewPRsFixture are a review space's pull requests as its marker lists them: one forked from its
// base, one whose fork git found none of.
var reviewPRsFixture = []askspaceReviewPR{
	{URL: "https://github.com/acme/api/pull/175", Repo: "acme/api", Number: 175, Title: "Retry the invoice export", Base: "origin/main",
		Fork: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432", Dir: "api-175"},
	{URL: "https://github.com/acme/web/pull/12", Repo: "acme/web", Number: 12, Title: "Show the retry", Base: "origin/release/2", Dir: "web-12"},
}

// The reviewer's message as the review_prs operation words it: the built-in, which names each PR, its
// worktree and its diff, reads the issue and the PRs where Jira and GitHub are on, and writes nothing,
// renders as its goldens, testdata/prompts/review_prs.configured.golden and .default.golden.
func TestReviewPRsPrompt(t *testing.T) {
	checkPromptGoldens(t, "review_prs", func(c *config) []promptCase {
		space := filepath.Join(c.spacesDir(), "review-abc-12")
		return []promptCase{
			{"two PRs", func() (string, error) {
				return c.reviewPRsMessage("ABC-12", space, "Retry the export", reviewPRsFixture)
			}},
			{"a no-ticket item, one PR, no title", func() (string, error) {
				return c.reviewPRsMessage("nt-export", filepath.Join(c.spacesDir(), "review-nt-export"), "", reviewPRsFixture[1:])
			}},
		}
	})
}

// review_prs takes the forms every operation takes: a skill, typed with the PRs' links, then the
// drafts note; a template, inline or a prompt file, with its own placeholders, not a ticket session's
// folders, the note its {drafts}; and none, the built-in. -print-prompt prints it, and GET
// /api/profile names it.
func TestReviewPRsOperation(t *testing.T) {
	c := exampleConfig(t)
	space := "/home/me/code/spaces/review-abc-12"
	note := c.opEnvOf(keyOf("ABC-12")).draftsNote(space, reviewPRLines(reviewPRsFixture))
	for _, tc := range []struct {
		op, want string
	}{
		{"/reviewer", "/reviewer https://github.com/acme/api/pull/175 https://github.com/acme/web/pull/12\n\n" + note},
		{"Review {urls}.[[ {drafts}]]", "Review https://github.com/acme/api/pull/175 https://github.com/acme/web/pull/12. " + note},
		{"Review {prs} of {key} ({title}) in {space}: {urls}, folders {dirs}.[[ Read them with {gh}.]]",
			"Review api#175 and web#12 of ABC-12 (Retry the export) in " + space + ": https://github.com/acme/api/pull/175 https://github.com/acme/web/pull/12, folders api-175, web-12. Read them with gh."},
		{"@prompts/review-prs.md", "Review ABC-12 (abc-12)."},
	} {
		writeFile(t, filepath.Join(c.profileAt, "prompts", "review-prs.md"), "Review {key} ({key_lower}).\n")
		c.Operations = &operationsConfig{ReviewPRs: opValue{Text: tc.op}}
		if got, err := c.reviewPRsMessage("ABC-12", space, "Retry the export", reviewPRsFixture); err != nil || got != tc.want {
			t.Errorf("%s: %q, %v", tc.op, got, err)
		}
	}
	for op, want := range map[string]string{"Review {key} in {docs}": "{docs} is not a placeholder here", "/reviewer!": "is not a skill"} {
		if _, err := parseOperation("review_prs", opValue{Text: op}); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v", op, err)
		}
	}
	c.Operations = &operationsConfig{ReviewPRs: opValue{Text: "/reviewer"}}
	if got, err := c.printPrompt("review_prs"); err != nil || !strings.HasPrefix(got, "# review_prs, a review space\n/reviewer {url}\n\nRun the reviewer's full review, --full,") {
		t.Errorf("-print-prompt: %q, %v", got, err)
	}
	if got := c.operations().info()["reviewPrs"]; !reflect.DeepEqual(got, opInfo{Mode: "skill", Skills: []string{"/reviewer"}, Label: "/reviewer"}) {
		t.Errorf("info %+v", got)
	}
	c.Operations = nil
	if got, err := c.printPrompt("review_prs"); err != nil || !strings.Contains(got, "- {repo}#{n} “{pr_title}” ({url}) in {dir}/, compared with {base} at {fork}") {
		t.Errorf("-print-prompt of the built-in: %q, %v", got, err)
	}
}

// The folders a ticket's review space and its PRs' worktrees take, and the keys it refuses, as
// web/askspaceutil.js spells them too.
func TestReviewSpaceNames(t *testing.T) {
	var fx struct {
		Reviews []struct {
			Key, Name, Canonical string
		} `json:"reviews"`
		ReviewDirs []struct {
			URL, Dir string
		} `json:"reviewDirs"`
	}
	data, err := os.ReadFile(filepath.Join("testdata", "askspace", "names.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &fx); err != nil {
		t.Fatal(err)
	}
	for _, c := range fx.Reviews {
		key, err := askspaceRevKey(c.Key)
		switch {
		case c.Name == "" && err == nil:
			t.Errorf("%q: took it as %s", c.Key, key)
		case c.Name == "":
		case err != nil:
			t.Errorf("%q: %v", c.Key, err)
		case askspaceRevName(key) != c.Name || key != cmp.Or(c.Canonical, c.Key) || askspaceKindOf(c.Name) != askspaceKindReview:
			t.Errorf("%q: %s %s", c.Key, key, askspaceRevName(key))
		}
	}
	for _, c := range fx.ReviewDirs {
		if pr, err := askspaceTargetOf(c.URL); err != nil || pr.dir() != c.Dir || !askspaceSlugDir(pr.dir()) {
			t.Errorf("%q: %q, %v", c.URL, pr.dir(), err)
		}
	}
}

// The drafts note names the running workbench by its path, the config's path before it when it is not
// the default one, and plain workbench when the path is unknown; the space as a shell word; each PR's
// folder; and the files and the author the drafts go with.
func TestReviewPRsDraftsNote(t *testing.T) {
	c := exampleConfig(t)
	prs := reviewPRLines(reviewPRsFixture)
	note := c.opEnvOf(keyOf("ABC-12")).draftsNote("/home/me/code/spaces/review-abc-12", prs)
	for _, s := range []string{
		"`" + c.binary + " review /home/me/code/spaces/review-abc-12 --open`",
		"`" + c.binary + " review /home/me/code/spaces/review-abc-12 --author reviewer --comments <file>`",
		"--author reviewer --resolve <id>,<id>",
		"under $TMPDIR, never in this space",
		"the PR folders: api#175 in api-175/ and web#12 in web-12/.",
		"Write nothing to GitHub or Jira.",
	} {
		if !strings.Contains(note, s) {
			t.Errorf("the note lacks %q:\n%s", s, note)
		}
	}
	c.path = "/home/me/other config/config.json"
	if note := c.opEnvOf(keyOf("ABC-12")).draftsNote("/home/me/my spaces/review-abc-12", prs[1:]); !strings.Contains(note,
		"`WORKBENCH_CONFIG='/home/me/other config/config.json' "+c.binary+" review '/home/me/my spaces/review-abc-12' --open`") ||
		!strings.Contains(note, "the PR folders: web#12 in web-12/.") {
		t.Errorf("another config, a space with a space:\n%s", note)
	}
	c.binary = ""
	if note := c.opEnvOf(keyOf("ABC-12")).draftsNote("/s/review-abc-12", prs); !strings.Contains(note, "`workbench review /s/review-abc-12 --open`") {
		t.Errorf("no binary known:\n%s", note)
	}
}
