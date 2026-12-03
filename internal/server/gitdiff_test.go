package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// newRepoProject makes a project whose root is a repo with a nested repo inside, both with changes.
func newRepoProject(t *testing.T) (*Server, *http.ServeMux, string) {
	t.Helper()
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "b.go"), "1\n")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "1\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	testkit.WriteFile(t, filepath.Join(root, "b.go"), "1\n2\n")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "one\n")
	nested := filepath.Join(root, "nested")
	testkit.Git(t, root, "init", "-q", "-b", "main", nested)
	testkit.WriteFile(t, filepath.Join(nested, "n.go"), "1\n")
	testkit.Git(t, nested, "add", "-A")
	testkit.Git(t, nested, "commit", "-q", "-m", "init")
	testkit.Git(t, nested, "branch", "dev")
	testkit.WriteFile(t, filepath.Join(nested, "n.go"), "")
	s.Projects["p"].Index()
	return s, mux, root
}

func TestProjectChanges(t *testing.T) {
	s, _, root := newRepoProject(t)
	pc := s.Projects["p"].Changes("")
	var got []string
	for _, f := range pc.Files {
		got = append(got, f.Rel+" "+f.Status+" "+gitpkg.RunsString(f.Changes))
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
	testkit.Git(t, nested, "checkout", "-q", "dev")
	testkit.WriteFile(t, filepath.Join(nested, "new.go"), "1\n")
	clean := filepath.Join(root, "clean")
	testkit.Git(t, root, "init", "-q", "-b", "main", clean)
	testkit.WriteFile(t, filepath.Join(clean, "c.go"), "1\n")
	testkit.Git(t, clean, "add", "-A")
	testkit.Git(t, clean, "commit", "-q", "-m", "init")
	testkit.Git(t, root, "init", "-q", "-b", "main", filepath.Join(root, "fresh"))
	s.Projects["p"].Index()

	pc := s.Projects["p"].Changes("")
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
	wantRepos := []gitpkg.RepoInfo{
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
// one's changes are against, which the server keeps for WalkDiff.
func shownRepos(repos []gitpkg.RepoInfo) []gitpkg.RepoInfo {
	out := slices.Clone(repos)
	for i := range out {
		out[i].Commit = ""
	}
	return out
}

func TestProjectChanges_WorkspaceOfWorktrees(t *testing.T) {
	// Like a ticket workspace: a plain directory holding linked worktrees of other clones
	s, _, root := NewTestServer(t)
	api, web := filepath.Join(root, "api"), filepath.Join(root, "web")
	testkit.Git(t, testkit.NewRepo(t, map[string]string{"a.go": "1\n", "b.go": "1\n"}), "worktree", "add", "-q", "-b", "feature", api)
	testkit.Git(t, testkit.NewRepo(t, map[string]string{"w.go": "1\n"}), "worktree", "add", "-q", "-b", "other", web)
	testkit.WriteFile(t, filepath.Join(api, "a.go"), "2\n")
	testkit.Git(t, api, "commit", "-q", "-am", "feature work")
	testkit.WriteFile(t, filepath.Join(api, "b.go"), "2\n")
	testkit.WriteFile(t, filepath.Join(api, "new.go"), "1\n")
	s.Projects["p"].Index()

	pc := s.Projects["p"].Changes("")
	var got []string
	for _, f := range pc.Files {
		got = append(got, fmt.Sprintf("%s %s repo=%s untracked=%v", f.Rel, f.Status, f.Repo, f.Untracked))
	}
	want := []string{"api/a.go M repo=api untracked=false", "api/b.go M repo=api untracked=false", "api/new.go A repo=api untracked=true"}
	wantRepos := []gitpkg.RepoInfo{{Path: "api", Base: "main", Branch: "feature", Dirty: true, Ahead: 1}, {Path: "web", Base: "main", Branch: "other"}}
	if pc.Base != "main" || !reflect.DeepEqual(got, want) || !reflect.DeepEqual(shownRepos(pc.Repos), wantRepos) {
		t.Fatalf("base %q, files %v\nrepos %+v", pc.Base, got, pc.Repos)
	}
}

// A file a repo commits names no base, as only a PR space's marker does (askspace.go): a branch
// whose .workbench-base names HEAD shows its committed changes when no base is chosen.
func TestProjectChanges_RepoNamesNoBase(t *testing.T) {
	testkit.GitEnv(t)
	s, _, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "package a\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	testkit.Git(t, root, "checkout", "-q", "-b", "contributor")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "package a\n\nfunc Backdoor() {}\n")
	testkit.WriteFile(t, filepath.Join(root, ".workbench-base"), "HEAD\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "tidy")
	s.Projects["p"].Index()
	pc := s.Projects["p"].Changes("")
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
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "1\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	// The branch starts at origin/main, which has moved on since the local main was last updated
	testkit.Git(t, root, "checkout", "-q", "-b", "feature")
	testkit.Git(t, root, "commit", "-q", "--allow-empty", "-m", "merged upstream")
	testkit.Git(t, root, "update-ref", "refs/remotes/origin/main", "HEAD")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "2\n")
	testkit.Git(t, root, "commit", "-q", "-am", "feature work")
	testkit.Git(t, root, "commit", "-q", "--allow-empty", "-m", "more feature work")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "3\n")
	clean := filepath.Join(root, "clean")
	testkit.Git(t, root, "init", "-q", "-b", "main", clean)
	testkit.WriteFile(t, filepath.Join(clean, "c.go"), "1\n")
	testkit.Git(t, clean, "add", "-A")
	testkit.Git(t, clean, "commit", "-q", "-m", "init")
	s.Projects["p"].Index()

	for _, tc := range []struct{ base, root, clean string }{{"", "origin/main", "main"}, {"HEAD", "HEAD", "HEAD"}, {"main", "main", "main"}} {
		want := []gitpkg.RepoInfo{{Path: "", Base: tc.root, Branch: "feature", Dirty: true, Ahead: 2}, {Path: "clean", Base: tc.clean, Branch: "main"}}
		if got := shownRepos(s.Projects["p"].Changes(tc.base).Repos); !reflect.DeepEqual(got, want) {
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
	testkit.GitEnv(t)
	s, _, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "trunk")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "1\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	testkit.Git(t, root, "commit", "-q", "--allow-empty", "-m", "more")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "2\n")
	s.Projects["p"].Index()
	for _, tc := range []struct{ base, label string }{{"", "HEAD"}, {"HEAD", "HEAD"}, {"trunk~1", "trunk~1"}} {
		want := gitpkg.RepoInfo{Path: "", Base: tc.label, Branch: "trunk", Dirty: true}
		if got := shownRepos(s.Projects["p"].Changes(tc.base).Repos); len(got) != 1 || got[0] != want {
			t.Errorf("base %q: repos %+v, want %+v", tc.base, got, want)
		}
	}
}

func TestHandleChanges_RepoFields(t *testing.T) {
	_, mux, root := newRepoProject(t)
	testkit.WriteFile(t, filepath.Join(root, "nested", "new.go"), "1\n")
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
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "1\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "one\n")
	testkit.WriteFile(t, filepath.Join(root, "new.go"), "1\n")
	get := func() (pc gitpkg.ProjectChanges, raw string) {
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

	old := ChangesIndexWait
	ChangesIndexWait = 10 * time.Millisecond
	t.Cleanup(func() { ChangesIndexWait = old })
	s.Mu.Lock()
	s.Projects["q"] = NewProject(&config.ProjectConfig{ID: "q", Name: "q", Path: root}, s)
	s.Projects["q"].started.Do(func() {}) // its index never runs
	s.Mu.Unlock()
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
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	for _, name := range []string{"keep.go", "gone.go", "old name.go", "sub/cached.go"} {
		testkit.WriteFile(t, filepath.Join(root, name), name+"\n")
	}
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	testkit.Git(t, root, "checkout", "-q", "-b", "feature")
	testkit.Git(t, root, "rm", "-q", "gone.go")
	testkit.Git(t, root, "commit", "-q", "-m", "drop gone.go")
	testkit.Git(t, root, "mv", "old name.go", "new name.go")
	testkit.Git(t, root, "rm", "-q", "--cached", "sub/cached.go")
	nested := filepath.Join(root, "nested")
	testkit.Git(t, root, "init", "-q", "-b", "main", nested)
	testkit.WriteFile(t, filepath.Join(nested, "n.go"), "1\n")
	testkit.WriteFile(t, filepath.Join(nested, "x.go"), "1\n")
	testkit.Git(t, nested, "add", "-A")
	testkit.Git(t, nested, "commit", "-q", "-m", "init")
	if err := os.Remove(filepath.Join(nested, "x.go")); err != nil {
		t.Fatal(err)
	}
	s.Projects["p"].Index()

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
	p := NewProject(&config.ProjectConfig{ID: "p", Path: t.TempDir()}, nil)
	if body, err := json.Marshal(p.Changes("")); err != nil || string(body) != `{"base":"","files":[],"repos":[],"deleted":[]}` {
		t.Fatalf("got %s, %v", body, err)
	}
}
