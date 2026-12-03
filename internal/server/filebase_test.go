package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func getFileBase(t *testing.T, mux *http.ServeMux, path string, params ...string) (int, FileBaseResp) {
	t.Helper()
	q := url.Values{"project": {"p"}, "path": {path}}
	for i := 0; i+1 < len(params); i += 2 {
		q.Set(params[i], params[i+1])
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/file/base?"+q.Encode(), nil))
	var res FileBaseResp
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
			t.Fatalf("%s: %v in %s", path, err, rec.Body)
		}
	}
	return rec.Code, res
}

func gitRevParse(t *testing.T, dir, rev string) string {
	t.Helper()
	out, err := exec.Command("git", "-C", dir, "rev-parse", rev).Output()
	if err != nil {
		t.Fatalf("rev-parse %s: %v", rev, err)
	}
	return strings.TrimSpace(string(out))
}

func TestFileBase_ModifiedAddedDeletedBinary(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "a.txt"), "one\n")
	testkit.WriteFile(t, filepath.Join(root, "d", "gone.txt"), "bye\n")
	testkit.WriteFile(t, filepath.Join(root, "bin.dat"), "x\x00y")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	head := gitRevParse(t, root, "HEAD")
	testkit.WriteFile(t, filepath.Join(root, "a.txt"), "two\n")
	testkit.WriteFile(t, filepath.Join(root, "new.txt"), "fresh\n")
	testkit.WriteFile(t, filepath.Join(root, "staged.txt"), "staged\n")
	testkit.Git(t, root, "add", "staged.txt")
	if err := os.RemoveAll(filepath.Join(root, "d")); err != nil {
		t.Fatal(err)
	}

	code, mod := getFileBase(t, mux, filepath.Join(root, "a.txt"))
	if code != http.StatusOK || !mod.Exists || !mod.Working || mod.Content != "one\n" || mod.Commit != head || mod.Short != head[:8] ||
		mod.Label != "main" || mod.Repo == nil || *mod.Repo != "" || mod.Rel != "a.txt" || mod.Size != 4 || mod.Reason != "" {
		t.Errorf("modified file: %d %+v", code, mod)
	}
	for _, name := range []string{"new.txt", "staged.txt"} {
		if code, added := getFileBase(t, mux, filepath.Join(root, name)); code != http.StatusOK || added.Exists || !added.Working || added.Content != "" || added.Commit != head {
			t.Errorf("%s, not in the base: %d %+v", name, code, added)
		}
	}
	code, del := getFileBase(t, mux, filepath.Join(root, "d", "gone.txt"))
	if code != http.StatusOK || !del.Exists || del.Working || del.Content != "bye\n" || del.Rel != filepath.Join("d", "gone.txt") {
		t.Errorf("deleted file and directory: %d %+v", code, del)
	}
	code, bin := getFileBase(t, mux, filepath.Join(root, "bin.dat"))
	if code != http.StatusOK || !bin.Exists || !bin.Binary || bin.Large || bin.Content != "Binary file (3 bytes)" {
		t.Errorf("binary file: %d %+v", code, bin)
	}
	code, gone := getFileBase(t, mux, filepath.Join(root, "never", "was.txt"))
	if code != http.StatusOK || gone.Exists || gone.Working {
		t.Errorf("a file neither side has: %d %+v", code, gone)
	}
}

// The base is the fork point of the base branch, as /api/changes diffs against, or HEAD for
// uncommitted changes only.
func TestFileBase_ForkPointOfTheBase(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "f.txt"), "base\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "base")
	fork := gitRevParse(t, root, "HEAD")
	testkit.Git(t, root, "update-ref", "refs/remotes/origin/main", fork)
	testkit.Git(t, root, "checkout", "-q", "-b", "feature")
	testkit.WriteFile(t, filepath.Join(root, "f.txt"), "feature\n")
	testkit.Git(t, root, "commit", "-q", "-am", "feature")
	tip := gitRevParse(t, root, "HEAD")
	testkit.WriteFile(t, filepath.Join(root, "f.txt"), "working\n")
	path := filepath.Join(root, "f.txt")

	for _, tc := range []struct {
		base, content, commit, label string
	}{
		{"", "base\n", fork, "origin/main"},
		{"HEAD", "feature\n", tip, "HEAD"},
		{"main", "base\n", fork, "main"},
		{"-x", "base\n", fork, "origin/main"},
		{"no-such-branch", "base\n", fork, "origin/main"},
	} {
		code, res := getFileBase(t, mux, path, "base", tc.base)
		if code != http.StatusOK || res.Content != tc.content || res.Commit != tc.commit || res.Label != tc.label {
			t.Errorf("base %q: %d, content %q at %s (%s), want %q at %s (%s)", tc.base, code, res.Content, res.Commit, res.Label, tc.content, tc.commit, tc.label)
		}
	}
}

// A file a repo commits names no base, as only a PR space's marker does (askspace.go): a branch
// whose .workbench-base names HEAD gets its base version from the default base all the same.
func TestFileBase_RepoNamesNoBase(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "package a\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	fork := gitRevParse(t, root, "HEAD")
	testkit.Git(t, root, "checkout", "-q", "-b", "contributor")
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "package a\n\nfunc Backdoor() {}\n")
	testkit.WriteFile(t, filepath.Join(root, ".workbench-base"), "HEAD\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "tidy")

	if code, res := getFileBase(t, mux, filepath.Join(root, "a.go")); code != http.StatusOK || res.Content != "package a\n" || res.Commit != fork || res.Label != "main" {
		t.Errorf("no base asked for: %d, content %q at %s (%s)", code, res.Content, res.Commit, res.Label)
	}
}

func TestFileBase_LargeFile(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "big.txt"), strings.Repeat("x", 20))
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	old := FileBaseMax
	FileBaseMax = 10
	t.Cleanup(func() { FileBaseMax = old })
	code, res := getFileBase(t, mux, filepath.Join(root, "big.txt"))
	if code != http.StatusOK || !res.Exists || !res.Binary || !res.Large || res.Size != 20 || res.Content != "File too large to display (20 bytes)" {
		t.Errorf("large file: %d %+v", code, res)
	}
}

// Outside a repo, or in one without commits, there is no base: 200 with a reason.
func TestFileBase_WithoutABase(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.WriteFile(t, filepath.Join(root, "loose.txt"), "x\n")
	fresh := filepath.Join(root, "fresh")
	testkit.Git(t, root, "init", "-q", "-b", "main", fresh)
	testkit.WriteFile(t, filepath.Join(fresh, "f.txt"), "x\n")
	nested := filepath.Join(root, "nested")
	testkit.Git(t, root, "init", "-q", "-b", "main", nested)
	testkit.WriteFile(t, filepath.Join(nested, "n.txt"), "committed\n")
	testkit.Git(t, nested, "add", "-A")
	testkit.Git(t, nested, "commit", "-q", "-m", "init")

	code, loose := getFileBase(t, mux, filepath.Join(root, "loose.txt"))
	if code != http.StatusOK || loose.Commit != "" || loose.Reason != noRepoReason || loose.Repo != nil || !loose.Working || loose.Exists {
		t.Errorf("file outside any repo: %d %+v", code, loose)
	}
	code, unborn := getFileBase(t, mux, filepath.Join(fresh, "f.txt"))
	if code != http.StatusOK || unborn.Commit != "" || unborn.Reason != NoCommitsReason || unborn.Repo == nil || *unborn.Repo != "fresh" {
		t.Errorf("repo without commits: %d %+v", code, unborn)
	}
	code, n := getFileBase(t, mux, filepath.Join(nested, "n.txt"))
	if code != http.StatusOK || !n.Exists || n.Content != "committed\n" || n.Repo == nil || *n.Repo != "nested" || n.Rel != filepath.Join("nested", "n.txt") {
		t.Errorf("nested repo in a root that is no repo: %d %+v", code, n)
	}
}

// A symlinked file shows the base of the file it points at, the one the editor shows.
func TestFileBase_SymlinkedFile(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "AGENTS.md"), "v1\n")
	if err := os.Symlink("AGENTS.md", filepath.Join(root, "CLAUDE.md")); err != nil {
		t.Fatal(err)
	}
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	testkit.WriteFile(t, filepath.Join(root, "AGENTS.md"), "v2\n")
	code, res := getFileBase(t, mux, filepath.Join(root, "CLAUDE.md"))
	if code != http.StatusOK || !res.Exists || res.Content != "v1\n" || res.Rel != "CLAUDE.md" {
		t.Errorf("symlinked file: %d %+v", code, res)
	}
}

func TestFileBase_Refusals(t *testing.T) {
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "a.txt"), "x\n")
	outside := t.TempDir()
	testkit.WriteFile(t, filepath.Join(outside, "secret.txt"), "s\n")
	if err := os.Symlink(outside, filepath.Join(root, "escape")); err != nil {
		t.Fatal(err)
	}
	goroot := t.TempDir()
	testkit.WriteFile(t, filepath.Join(goroot, "src", "fmt", "print.go"), "package fmt\n")
	s.ReadRoots = []string{goroot}
	for _, tc := range []struct {
		name, path string
		code       int
	}{
		{"relative path", "a.txt", http.StatusBadRequest},
		{"outside the project", filepath.Join(outside, "secret.txt"), http.StatusForbidden},
		{"through a symlink to outside", filepath.Join(root, "escape", "secret.txt"), http.StatusForbidden},
		{"missing file through a symlink to outside", filepath.Join(root, "escape", "nope", "x.txt"), http.StatusForbidden},
		{"GOROOT, which GET /api/file serves", filepath.Join(goroot, "src", "fmt", "print.go"), http.StatusForbidden},
		{"dot-dot out of the project", filepath.Join(root, "..", filepath.Base(outside), "secret.txt"), http.StatusForbidden},
		{"a directory", root, http.StatusBadRequest},
	} {
		if code, _ := getFileBase(t, mux, tc.path); code != tc.code {
			t.Errorf("%s: %d, want %d", tc.name, code, tc.code)
		}
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/file/base?"+url.Values{"project": {"nope"}, "path": {filepath.Join(root, "a.txt")}}.Encode(), nil))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("unknown project: %d", rec.Code)
	}
}

func TestEvalSymlinksMissing(t *testing.T) {
	real := realTempDirForBase(t)
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(real, "here.txt"), "x")
	for _, tc := range []struct {
		path, want string
		exists     bool
	}{
		{filepath.Join(link, "here.txt"), filepath.Join(real, "here.txt"), true},
		{filepath.Join(link, "gone.txt"), filepath.Join(real, "gone.txt"), false},
		{filepath.Join(link, "a", "b", "c.txt"), filepath.Join(real, "a", "b", "c.txt"), false},
	} {
		got, exists, err := EvalSymlinksMissing(tc.path)
		if err != nil || got != tc.want || exists != tc.exists {
			t.Errorf("evalSymlinksMissing(%q) = %q, %v, %v; want %q, %v", tc.path, got, exists, err, tc.want, tc.exists)
		}
	}
	if _, _, err := EvalSymlinksMissing(filepath.Join(real, "here.txt", "under-a-file")); err == nil {
		t.Error("a path below a file resolved")
	}
}

func realTempDirForBase(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}
