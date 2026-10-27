package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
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

func TestParseBlamePorcelain(t *testing.T) {
	sha1, sha2 := strings.Repeat("a", 40), strings.Repeat("0", 40)
	out := sha1 + " 21 40 2\nauthor Ann\nauthor-mail <ann@x.io>\nauthor-time 1757441347\nsummary Refactor\nfilename db/m.go\n\tvar a\n" +
		sha1 + " 22 41\n\tvar b\n" +
		sha2 + " 42 42 1\nauthor Not Committed Yet\nauthor-time 1760000000\nsummary Version of db/m.go from db/m.go\nfilename db/m.go\n\tvar c\n" +
		strings.Repeat("b", 64) + " 1 43 1\nauthor Sha256\n\tvar d\n"
	res := parseBlamePorcelain(out)
	want := []blameLine{{39, sha1, 20}, {40, sha1, 21}, {41, sha2, 41}, {42, strings.Repeat("b", 64), 0}}
	if !reflect.DeepEqual(res.Lines, want) {
		t.Fatalf("lines = %+v", res.Lines)
	}
	if c := res.Commits[sha1]; c == nil || c.Author != "Ann" || c.Mail != "ann@x.io" || c.Time != 1757441347 || c.Summary != "Refactor" || c.File != "db/m.go" {
		t.Fatalf("commit = %+v", c)
	}
}

func TestParseLineLog(t *testing.T) {
	out := "\x1eabc\x1fAnn\x1fann@x.io\x1f1700000000\x1fFix it\n\ndiff --git a/f b/f\n@@ -1 +1 @@\n-a\n+b\n\x1edef\x1fBob\x1fb@x.io\x1f1600000000\x1fAdd\n\ndiff --git a/f b/f\n"
	got := parseLineLog(out)
	if len(got) != 2 || got[0].Commit != "abc" || got[0].Subject != "Fix it" || !strings.HasPrefix(got[0].Patch, "diff --git") ||
		strings.HasSuffix(got[0].Patch, "\n") || got[1].Time != 1600000000 || got[1].Mail != "b@x.io" {
		t.Fatalf("got %+v", got)
	}
}

func TestGithubWebURL(t *testing.T) {
	for in, want := range map[string]string{
		"git@github.com:acme/worker.git":      "https://github.com/acme/worker",
		"https://github.com/acme/worker.git":  "https://github.com/acme/worker",
		"https://github.com/acme/worker/":     "https://github.com/acme/worker",
		"ssh://git@github.com/acme/worker":    "https://github.com/acme/worker",
		"ssh://git@github.com:22/acme/worker": "https://github.com/acme/worker",
		"https://tok@github.com/acme/web":     "https://github.com/acme/web",
		"git@gitlab.com:x/y.git":              "",
		"https://github.com/only-org":         "",
		"/srv/git/worker.git":                 "",
		"":                                    "",
	} {
		if got := githubWebURL(in); got != want {
			t.Errorf("githubWebURL(%q) = %q, want %q", in, got, want)
		}
	}
}

// Working-file lines map onto HEAD's through the -U0 hunks of git diff HEAD.
func TestHeadRange(t *testing.T) {
	diff := "@@ -0,0 +1,2 @@\n+a\n+b\n" + // two lines added at the top
		"@@ -3 +5 @@\n-3\n+three\n" + // HEAD's line 3 changed
		"@@ -6,2 +7,0 @@\n-6\n-7\n" + // HEAD's lines 6-7 removed after working line 7
		"@@ -9,0 +10,1 @@\n+x\n" // a line added after HEAD's line 9
	hunks := parseHunkSpans(diff)
	for _, tc := range []struct{ a, b, wantA, wantB int }{
		{3, 3, 1, 1},    // unchanged line below the addition
		{1, 2, 1, 0},    // only added lines: empty
		{2, 5, 1, 3},    // from inside the addition to the changed line
		{5, 5, 3, 3},    // the changed line
		{7, 8, 5, 8},    // across the removal
		{10, 10, 10, 9}, // the added line near the end: empty
		{11, 11, 10, 10},
	} {
		if a, b := headRange(hunks, tc.a, tc.b); a != tc.wantA || b != tc.wantB {
			t.Errorf("headRange(%d, %d) = %d, %d; want %d, %d", tc.a, tc.b, a, b, tc.wantA, tc.wantB)
		}
	}
}

func TestBlame(t *testing.T) {
	gitEnv(t)
	_, mux, root := newTestServer(t)
	repo := filepath.Join(root, "r")
	git(t, root, "init", "-q", "-b", "main", repo)
	path := filepath.Join(repo, "f.txt")
	writeFile(t, path, "l1\nl2\nl3\n")
	git(t, repo, "add", "-A")
	git(t, repo, "commit", "-q", "-m", "one", "--author", "Ann <ann@example.com>")
	c1 := gitRevParse(t, repo, "HEAD")
	writeFile(t, path, "l1\nL2\nl3\n")
	git(t, repo, "commit", "-q", "-am", "two", "--author", "Bob <bob@example.com>")
	c2 := gitRevParse(t, repo, "HEAD")
	writeFile(t, path, "top\nl1\nL2\nl3\n")

	res := decodeGitJSON[blameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(path, "0", "3"), "", ""))
	if want := []blameLine{{0, notCommitted, 0}, {1, c1, 0}, {2, c2, 1}, {3, c1, 2}}; !reflect.DeepEqual(res.Lines, want) {
		t.Errorf("lines %+v, want %+v", res.Lines, want)
	}
	if a, b := res.Commits[c1], res.Commits[c2]; a == nil || a.Author != "Ann" || a.Mail != "ann@example.com" || a.Summary != "one" || b == nil || b.Author != "Bob" {
		t.Errorf("commits %+v %+v", a, b)
	}

	// Unsaved text: the editor's lines, the inserted one uncommitted.
	res = decodeGitJSON[blameResult](t, gitInfoReq(t, mux, "POST", "/api/git/blame", lineRangeQuery(path, "2", "3"), "text/plain", "top\nl1\nNEW\nL2\nl3\n"))
	if len(res.Lines) != 2 || res.Lines[0].Commit != notCommitted || res.Lines[1].Commit != c2 || res.Lines[1].Line != 3 {
		t.Errorf("unsaved text: %+v", res.Lines)
	}

	// The end is clamped to the file; a start past it is refused.
	res = decodeGitJSON[blameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(path, "2", "99"), "", ""))
	if len(res.Lines) != 2 || res.Lines[1].Line != 3 {
		t.Errorf("clamped end: %+v", res.Lines)
	}

	// A file git does not track is all uncommitted.
	writeFile(t, filepath.Join(repo, "new.txt"), "a\nb\n")
	res = decodeGitJSON[blameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(filepath.Join(repo, "new.txt"), "0", "5"), "", ""))
	if want := []blameLine{{0, notCommitted, 0}, {1, notCommitted, 1}}; !reflect.DeepEqual(res.Lines, want) || res.Commits[notCommitted] == nil {
		t.Errorf("untracked file: %+v", res)
	}

	fresh := filepath.Join(root, "fresh")
	git(t, root, "init", "-q", "-b", "main", fresh)
	writeFile(t, filepath.Join(fresh, "f.txt"), "x\n")
	res = decodeGitJSON[blameResult](t, gitInfoReq(t, mux, "GET", "/api/git/blame", lineRangeQuery(filepath.Join(fresh, "f.txt"), "0", "0"), "", ""))
	if len(res.Lines) != 1 || res.Lines[0].Commit != notCommitted {
		t.Errorf("repo without commits: %+v", res)
	}

	writeFile(t, filepath.Join(root, "loose.txt"), "x\n")
	writeFile(t, filepath.Join(repo, "sub", "s.txt"), "x\n")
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
	gitEnv(t)
	_, mux, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "main")
	path := filepath.Join(root, "f.txt")
	writeFile(t, path, "1\n2\n3\n4\n5\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "create")
	c1 := gitRevParse(t, root, "HEAD")
	writeFile(t, path, "1\n2\nthree\n4\n5\n")
	git(t, root, "commit", "-q", "-am", "three")
	c2 := gitRevParse(t, root, "HEAD")
	writeFile(t, path, "1\n2\nthree\n4\nfive\n")
	git(t, root, "commit", "-q", "-am", "five")

	commits := func(res historyResult) []string {
		var list []string
		for _, c := range res.Commits {
			list = append(list, c.Commit)
		}
		return list
	}
	res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "2", "2"), "", ""))
	if !reflect.DeepEqual(commits(res), []string{c2, c1}) || res.Start != 2 || res.End != 2 || res.Mapped || res.Truncated || res.Uncommitted {
		t.Errorf("history of line 3: %+v", res)
	}
	if c := res.Commits[0]; c.Subject != "three" || c.Author != "t" || c.Time == 0 || !strings.Contains(c.Patch, "+three") {
		t.Errorf("entry %+v", c)
	}
	q := lineRangeQuery(path, "2", "2")
	q.Set("limit", "1")
	if res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", q, "", "")); !reflect.DeepEqual(commits(res), []string{c2}) || !res.Truncated {
		t.Errorf("limit 1: %+v", res)
	}

	// The end is clamped to the file; a start past it is refused.
	if res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "3", "99"), "", "")); res.Start != 3 || res.End != 4 || res.Mapped || len(res.Commits) != 2 {
		t.Errorf("end past the file: %+v", res)
	}
	if rec := gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "5", "6"), "", ""); rec.Code != http.StatusBadRequest {
		t.Errorf("start past the file: %d %s", rec.Code, rec.Body)
	}

	// Uncommitted lines above the range: the range is mapped onto HEAD's lines.
	writeFile(t, path, "a\nb\n1\n2\nthree\n4\nfive\n")
	res = decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "4", "4"), "", ""))
	if !reflect.DeepEqual(commits(res), []string{c2, c1}) || res.Start != 2 || res.End != 2 || !res.Mapped {
		t.Errorf("mapped onto HEAD: %+v", res)
	}
	if res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "1", "4"), "", "")); res.Start != 0 || res.End != 2 || !res.Mapped {
		t.Errorf("from added lines into HEAD's: %+v", res)
	}
	if res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "0", "1"), "", "")); !res.Uncommitted || len(res.Commits) != 0 || res.Start != -1 {
		t.Errorf("only uncommitted lines: %+v", res)
	}

	// A deleted file's lines are HEAD's.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "2", "2"), "", "")); !reflect.DeepEqual(commits(res), []string{c2, c1}) || res.Mapped {
		t.Errorf("deleted file: %+v", res)
	}
	if res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(path, "4", "40"), "", "")); res.Start != 4 || res.End != 4 || len(res.Commits) != 2 {
		t.Errorf("deleted file, end past HEAD's lines: %+v", res)
	}

	writeFile(t, filepath.Join(root, "new.txt"), "x\n")
	if res := decodeGitJSON[historyResult](t, gitInfoReq(t, mux, "GET", "/api/git/history", lineRangeQuery(filepath.Join(root, "new.txt"), "0", "0"), "", "")); !res.Uncommitted || len(res.Commits) != 0 {
		t.Errorf("untracked file: %+v", res)
	}
}

func TestRemote(t *testing.T) {
	gitEnv(t)
	_, mux, root := newTestServer(t)
	git(t, root, "init", "-q", "-b", "main")
	path := filepath.Join(root, "dir", "a b.go")
	writeFile(t, path, "package dir\n")
	git(t, root, "add", "-A")
	git(t, root, "commit", "-q", "-m", "init")
	c1 := gitRevParse(t, root, "HEAD")
	git(t, root, "remote", "add", "origin", "git@github.com:acme/worker.git")
	git(t, root, "update-ref", "refs/remotes/origin/main", c1)
	git(t, root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	remote := func(p string) gitRemoteResp {
		return decodeGitJSON[gitRemoteResp](t, gitInfoReq(t, mux, "GET", "/api/git/remote", url.Values{"path": {p}}, "", ""))
	}
	const web = "https://github.com/acme/worker"

	ri := remote(path)
	if ri.Web != web || !ri.Pushed || ri.RefKind != "commit" || ri.Ref != c1 || ri.Blob != web+"/blob/"+c1+"/dir/a%20b.go" ||
		ri.Branch != "main" || ri.Head != c1 || ri.Default != "main" || ri.Upstream != "" || !ri.Tracked || ri.Dirty || ri.Rel != "dir/a b.go" || ri.Remote != "origin" {
		t.Errorf("pushed main: %+v", ri)
	}

	git(t, root, "checkout", "-q", "-b", "me/PROJ-1")
	writeFile(t, path, "package dir // v2\n")
	git(t, root, "commit", "-q", "-am", "v2")
	git(t, root, "update-ref", "refs/remotes/origin/me/PROJ-1", c1)
	git(t, root, "config", "branch.me/PROJ-1.remote", "origin")
	git(t, root, "config", "branch.me/PROJ-1.merge", "refs/heads/me/PROJ-1")
	if ri := remote(path); ri.Pushed || ri.RefKind != "branch" || ri.Ref != "me/PROJ-1" || ri.Upstream != "origin/me/PROJ-1" ||
		ri.Blob != web+"/blob/me/PROJ-1/dir/a%20b.go" {
		t.Errorf("unpushed commit on a branch with an upstream: %+v", ri)
	}

	git(t, root, "checkout", "-q", "-b", "solo")
	if ri := remote(path); ri.RefKind != "default" || ri.Ref != "main" || ri.Upstream != "" {
		t.Errorf("unpushed branch without an upstream: %+v", ri)
	}

	git(t, root, "checkout", "-q", "--detach", c1)
	writeFile(t, path, "package dir // edited\n")
	writeFile(t, filepath.Join(root, "dir", "new.go"), "package dir\n")
	if ri := remote(path); ri.Branch != "" || !ri.Pushed || ri.RefKind != "commit" || !ri.Dirty || !ri.Tracked {
		t.Errorf("detached, pushed, edited: %+v", ri)
	}
	if ri := remote(filepath.Join(root, "dir", "new.go")); ri.Tracked || !ri.Dirty {
		t.Errorf("untracked file: %+v", ri)
	}

	git(t, root, "remote", "set-url", "origin", "https://gitlab.com/x/y.git")
	if ri := remote(path); ri.Web != "" || ri.Blob != "" || ri.Ref != c1 {
		t.Errorf("remote elsewhere: %+v", ri)
	}
}

// The tools' git prints its messages untranslated, which the endpoints read, and matches characters
// of a UTF-8 character type: the server's when it has one, else C.UTF-8.
func TestGitToolEnviron(t *testing.T) {
	for _, tc := range []struct{ all, ctype, lang, want string }{
		{"de_DE.UTF-8", "fr_FR.UTF-8", "en_US.UTF-8", "de_DE.UTF-8"},
		{"", "fr_FR.UTF-8", "en_US.UTF-8", "fr_FR.UTF-8"},
		{"", "", "en_US.utf8", "en_US.utf8"},
		{"", "", "", "C.UTF-8"},
		{"C", "", "", "C.UTF-8"},
		{"", "", "en_US.ISO8859-1", "C.UTF-8"},
	} {
		t.Setenv("LC_ALL", tc.all)
		t.Setenv("LC_CTYPE", tc.ctype)
		t.Setenv("LANG", tc.lang)
		t.Setenv("LANGUAGE", "de")
		t.Setenv("GIT_DIR", "/elsewhere")
		env := gitToolEnviron()
		var ctypes []string
		for _, kv := range env {
			switch k, _, _ := strings.Cut(kv, "="); k {
			case "LC_CTYPE":
				ctypes = append(ctypes, kv)
			case "LC_ALL", "LANGUAGE", "GIT_DIR":
				t.Errorf("%+v: environment has %s", tc, kv)
			}
		}
		if !reflect.DeepEqual(ctypes, []string{"LC_CTYPE=" + tc.want}) {
			t.Errorf("%+v: %q, want LC_CTYPE=%s", tc, ctypes, tc.want)
		}
		for _, want := range []string{"LC_MESSAGES=C", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0"} {
			if !slices.Contains(env, want) {
				t.Errorf("%+v: environment lacks %s", tc, want)
			}
		}
	}
}
