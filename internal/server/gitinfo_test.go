package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func gitInfoReq(t *testing.T, mux *http.ServeMux, method, api string, q url.Values, contentType, body string) *httptest.ResponseRecorder {
	t.Helper()
	if q.Get("project") == "" {
		q.Set("project", "p")
	}
	req := httptest.NewRequest(method, api+"?"+q.Encode(), strings.NewReader(body))
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func decodeGitJSON[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if rec.Code != http.StatusOK {
		t.Fatalf("code %d: %s", rec.Code, rec.Body)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("%v in %s", err, rec.Body)
	}
	return v
}

func lineRangeQuery(path, start, end string) url.Values {
	return url.Values{"path": {path}, "start": {start}, "end": {end}}
}

func TestBlame(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	repo := filepath.Join(root, "r")
	testkit.Git(t, root, "init", "-q", "-b", "main", repo)
	path := filepath.Join(repo, "f.txt")
	testkit.WriteFile(t, path, "l1\nl2\nl3\n")
	testkit.Git(t, repo, "add", "-A")
	testkit.Git(t, repo, "commit", "-q", "-m", "one", "--author", "Ann <ann@example.com>")
	c1 := gitRevParse(t, repo, "HEAD")
	testkit.WriteFile(t, path, "l1\nL2\nl3\n")
	testkit.Git(t, repo, "commit", "-q", "-am", "two", "--author", "Bob <bob@example.com>")
	c2 := gitRevParse(t, repo, "HEAD")
	testkit.WriteFile(t, path, "top\nl1\nL2\nl3\n")

	res := decodeGitJSON[gitpkg.BlameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(path, "0", "3"), "", ""))
	if want := []gitpkg.BlameLine{{Line: 0, Commit: gitpkg.NotCommitted, Orig: 0}, {Line: 1, Commit: c1, Orig: 0}, {Line: 2, Commit: c2, Orig: 1}, {Line: 3, Commit: c1, Orig: 2}}; !reflect.DeepEqual(res.Lines, want) {
		t.Errorf("lines %+v, want %+v", res.Lines, want)
	}
	if a, b := res.Commits[c1], res.Commits[c2]; a == nil || a.Author != "Ann" || a.Mail != "ann@example.com" || a.Summary != "one" || b == nil || b.Author != "Bob" {
		t.Errorf("commits %+v %+v", a, b)
	}

	// Unsaved text: the editor's lines, the inserted one uncommitted.
	res = decodeGitJSON[gitpkg.BlameResult](t, gitInfoReq(t, mux, "POST", "/api/git/blame", lineRangeQuery(path, "2", "3"), "text/plain", "top\nl1\nNEW\nL2\nl3\n"))
	if len(res.Lines) != 2 || res.Lines[0].Commit != gitpkg.NotCommitted || res.Lines[1].Commit != c2 || res.Lines[1].Line != 3 {
		t.Errorf("unsaved text: %+v", res.Lines)
	}

	// The end is clamped to the file; a start past it is refused.
	res = decodeGitJSON[gitpkg.BlameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(path, "2", "99"), "", ""))
	if len(res.Lines) != 2 || res.Lines[1].Line != 3 {
		t.Errorf("clamped end: %+v", res.Lines)
	}

	// A file git does not track is all uncommitted.
	testkit.WriteFile(t, filepath.Join(repo, "new.txt"), "a\nb\n")
	res = decodeGitJSON[gitpkg.BlameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(filepath.Join(repo, "new.txt"), "0", "5"), "", ""))
	if want := []gitpkg.BlameLine{{Line: 0, Commit: gitpkg.NotCommitted, Orig: 0}, {Line: 1, Commit: gitpkg.NotCommitted, Orig: 1}}; !reflect.DeepEqual(res.Lines, want) || res.Commits[gitpkg.NotCommitted] == nil {
		t.Errorf("untracked file: %+v", res)
	}

	fresh := filepath.Join(root, "fresh")
	testkit.Git(t, root, "init", "-q", "-b", "main", fresh)
	testkit.WriteFile(t, filepath.Join(fresh, "f.txt"), "x\n")
	res = decodeGitJSON[gitpkg.BlameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(filepath.Join(fresh, "f.txt"), "0", "0"), "", ""))
	if len(res.Lines) != 1 || res.Lines[0].Commit != gitpkg.NotCommitted {
		t.Errorf("repo without commits: %+v", res)
	}

	testkit.WriteFile(t, filepath.Join(root, "loose.txt"), "x\n")
	testkit.WriteFile(t, filepath.Join(repo, "sub", "s.txt"), "x\n")
	for _, tc := range []struct {
		name, method, contentType string
		q                         url.Values
		code                      int
	}{
		{"start past the end", "GET", "", lineRangeQuery(path, "4", "4"), http.StatusBadRequest},
		{"end before start", "GET", "", lineRangeQuery(path, "2", "1"), http.StatusBadRequest},
		{"too many lines", "GET", "", lineRangeQuery(path, "0", "99999"), http.StatusBadRequest},
		{"form body", "POST", "application/x-www-form-urlencoded", lineRangeQuery(path, "0", "0"), http.StatusUnsupportedMediaType},
		{"outside the project", "GET", "", lineRangeQuery(filepath.Join(t.TempDir(), "x.txt"), "0", "0"), http.StatusForbidden},
		{"not in a repo", "GET", "", lineRangeQuery(filepath.Join(root, "loose.txt"), "0", "0"), http.StatusBadRequest},
		{"missing file", "GET", "", lineRangeQuery(filepath.Join(repo, "gone.txt"), "0", "0"), http.StatusNotFound},
		{"a directory", "GET", "", lineRangeQuery(filepath.Join(repo, "sub"), "0", "0"), http.StatusBadRequest},
	} {
		if rec := gitInfoReq(t, mux, tc.method, "/api/git/blame", tc.q, tc.contentType, "x=1"); rec.Code != tc.code {
			t.Errorf("%s: %d %s, want %d", tc.name, rec.Code, rec.Body, tc.code)
		}
	}
}

func TestHistory(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	path := filepath.Join(root, "f.txt")
	testkit.WriteFile(t, path, "1\n2\n3\n4\n5\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "create")
	c1 := gitRevParse(t, root, "HEAD")
	testkit.WriteFile(t, path, "1\n2\nthree\n4\n5\n")
	testkit.Git(t, root, "commit", "-q", "-am", "three")
	c2 := gitRevParse(t, root, "HEAD")
	testkit.WriteFile(t, path, "1\n2\nthree\n4\nfive\n")
	testkit.Git(t, root, "commit", "-q", "-am", "five")

	commits := func(res gitpkg.HistoryResult) []string {
		var list []string
		for _, c := range res.Commits {
			list = append(list, c.Commit)
		}
		return list
	}
	res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "2", "2"), "", ""))
	if !reflect.DeepEqual(commits(res), []string{c2, c1}) || res.Start != 2 || res.End != 2 || res.Mapped || res.Truncated || res.Uncommitted {
		t.Errorf("history of line 3: %+v", res)
	}
	if c := res.Commits[0]; c.Subject != "three" || c.Author != "t" || c.Time == 0 || !strings.Contains(c.Patch, "+three") {
		t.Errorf("entry %+v", c)
	}
	q := lineRangeQuery(path, "2", "2")
	q.Set("limit", "1")
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", q, "", "")); !reflect.DeepEqual(commits(res), []string{c2}) || !res.Truncated {
		t.Errorf("limit 1: %+v", res)
	}

	// The end is clamped to the file; a start past it is refused.
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "3", "99"), "", "")); res.Start != 3 || res.End != 4 || res.Mapped || len(res.Commits) != 2 {
		t.Errorf("end past the file: %+v", res)
	}
	if rec := gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "5", "6"), "", ""); rec.Code != http.StatusBadRequest {
		t.Errorf("start past the file: %d %s", rec.Code, rec.Body)
	}

	// Uncommitted lines above the range: the range is mapped onto HEAD's lines.
	testkit.WriteFile(t, path, "a\nb\n1\n2\nthree\n4\nfive\n")
	res = decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "4", "4"), "", ""))
	if !reflect.DeepEqual(commits(res), []string{c2, c1}) || res.Start != 2 || res.End != 2 || !res.Mapped {
		t.Errorf("mapped onto HEAD: %+v", res)
	}
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "1", "4"), "", "")); res.Start != 0 || res.End != 2 || !res.Mapped {
		t.Errorf("from added lines into HEAD's: %+v", res)
	}
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "0", "1"), "", "")); !res.Uncommitted || len(res.Commits) != 0 || res.Start != -1 {
		t.Errorf("only uncommitted lines: %+v", res)
	}

	// A deleted file's lines are HEAD's.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "2", "2"), "", "")); !reflect.DeepEqual(commits(res), []string{c2, c1}) || res.Mapped {
		t.Errorf("deleted file: %+v", res)
	}
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "4", "40"), "", "")); res.Start != 4 || res.End != 4 || len(res.Commits) != 2 {
		t.Errorf("deleted file, end past HEAD's lines: %+v", res)
	}

	testkit.WriteFile(t, filepath.Join(root, "new.txt"), "x\n")
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(filepath.Join(root, "new.txt"), "0", "0"), "", "")); !res.Uncommitted || len(res.Commits) != 0 {
		t.Errorf("untracked file: %+v", res)
	}
}

// The history maps a range onto HEAD's lines with a diff against the work tree, which refreshes the
// index it reads for a touched file: it reads a copy, so the user's index is neither locked nor
// rewritten.
func TestHistoryLeavesTheIndexAlone(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	path := filepath.Join(root, "f.txt")
	testkit.WriteFile(t, path, "1\n2\n3\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "create")
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
	index := filepath.Join(root, ".git", "index")
	before, err := os.Stat(index)
	if err != nil {
		t.Fatal(err)
	}
	if res := decodeGitJSON[gitpkg.HistoryResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "1", "1"), "", "")); res.Start != 1 || res.Mapped || len(res.Commits) != 1 {
		t.Errorf("a touched file's history: %+v", res)
	}
	if after, err := os.Stat(index); err != nil || !os.SameFile(before, after) || !after.ModTime().Equal(before.ModTime()) {
		t.Errorf("the index was rewritten: %v", err)
	}
}

func TestRemote(t *testing.T) {
	testkit.GitEnv(t)
	_, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	path := filepath.Join(root, "dir", "a b.go")
	testkit.WriteFile(t, path, "package dir\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	c1 := gitRevParse(t, root, "HEAD")
	testkit.Git(t, root, "remote", "add", "origin", "git@github.com:acme/worker.git")
	testkit.Git(t, root, "update-ref", "refs/remotes/origin/main", c1)
	testkit.Git(t, root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	remote := func(p string) gitpkg.GitRemoteResp {
		return decodeGitJSON[gitpkg.GitRemoteResp](t, gitInfoReq(t, mux, "GET", "/api/git/remote", url.Values{"path": {p}}, "", ""))
	}
	const web = "https://github.com/acme/worker"

	ri := remote(path)
	if ri.Web != web || !ri.Pushed || ri.RefKind != "commit" || ri.Ref != c1 || ri.Blob != web+"/blob/"+c1+"/dir/a%20b.go" ||
		ri.Branch != "main" || ri.Head != c1 || ri.Default != "main" || ri.Upstream != "" || !ri.Tracked || ri.Dirty || ri.Rel != "dir/a b.go" || ri.Remote != "origin" {
		t.Errorf("pushed main: %+v", ri)
	}

	testkit.Git(t, root, "checkout", "-q", "-b", "me/PROJ-1")
	testkit.WriteFile(t, path, "package dir // v2\n")
	testkit.Git(t, root, "commit", "-q", "-am", "v2")
	testkit.Git(t, root, "update-ref", "refs/remotes/origin/me/PROJ-1", c1)
	testkit.Git(t, root, "config", "branch.me/PROJ-1.remote", "origin")
	testkit.Git(t, root, "config", "branch.me/PROJ-1.merge", "refs/heads/me/PROJ-1")
	if ri := remote(path); ri.Pushed || ri.RefKind != "branch" || ri.Ref != "me/PROJ-1" || ri.Upstream != "origin/me/PROJ-1" ||
		ri.Blob != web+"/blob/me/PROJ-1/dir/a%20b.go" {
		t.Errorf("unpushed commit on a branch with an upstream: %+v", ri)
	}

	testkit.Git(t, root, "checkout", "-q", "-b", "solo")
	if ri := remote(path); ri.RefKind != "default" || ri.Ref != "main" || ri.Upstream != "" {
		t.Errorf("unpushed branch without an upstream: %+v", ri)
	}

	testkit.Git(t, root, "checkout", "-q", "--detach", c1)
	testkit.WriteFile(t, path, "package dir // edited\n")
	testkit.WriteFile(t, filepath.Join(root, "dir", "new.go"), "package dir\n")
	if ri := remote(path); ri.Branch != "" || !ri.Pushed || ri.RefKind != "commit" || !ri.Dirty || !ri.Tracked {
		t.Errorf("detached, pushed, edited: %+v", ri)
	}
	if ri := remote(filepath.Join(root, "dir", "new.go")); ri.Tracked || !ri.Dirty {
		t.Errorf("untracked file: %+v", ri)
	}

	testkit.Git(t, root, "remote", "set-url", "origin", "https://gitlab.com/x/y.git")
	if ri := remote(path); ri.Web != "" || ri.Blob != "" || ri.Ref != c1 {
		t.Errorf("remote elsewhere: %+v", ri)
	}
}
