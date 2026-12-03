package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/fstest"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/lsp"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// newEditServer is NewTestServer listening on loopback, where the editing routes exist.
func newEditServer(t *testing.T) (*Server, *http.ServeMux, string) {
	t.Helper()
	root := t.TempDir()
	s := &Server{Cfg: &configpkg.Config{Listen: "127.0.0.1:7878"}, Projects: map[string]*Project{}}
	s.Projects["p"] = NewProject(&configpkg.ProjectConfig{ID: "p", Name: "p", Path: root}, s)
	mux := http.NewServeMux()
	s.Routes(mux, http.NotFoundHandler())
	return s, mux, root
}

// newFakeEditProject wires a fake gopls into newEditServer's project as its running gopls.
func newFakeEditProject(t *testing.T, results map[string]any) (*Server, *http.ServeMux, string, *Project, *lsp.FakeLSP) {
	t.Helper()
	s, mux, root := newEditServer(t)
	p := s.Projects["p"]
	l, f := lsp.NewFakeLSP(t, p.editing().hooks(), results)
	p.lsp = l
	p.editing().started(l)
	return s, mux, root, p, f
}

// editClient returns a client id of its own for each test, since the clients Workbench heard from
// are kept process-wide.
func editClient(name string) string {
	return name + "-" + textx.RandomHex(4)
}

func editGetFile(t *testing.T, mux *http.ServeMux, path string) fileResp {
	t.Helper()
	rec := testkit.EditReq(mux, "GET", "file", url.Values{"path": {path}}, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/file code = %d, body = %s", rec.Code, rec.Body)
	}
	var f fileResp
	if err := json.Unmarshal(rec.Body.Bytes(), &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func editDecodeSaved(t *testing.T, rec *httptest.ResponseRecorder) savedFile {
	t.Helper()
	var st savedFile
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("body %q: %v", rec.Body, err)
	}
	return st
}

// editDirHolds fails if dir holds anything besides names, such as a leftover temporary file.
func editDirHolds(t *testing.T, dir string, names ...string) {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, e := range ents {
		got = append(got, e.Name())
	}
	if strings.Join(got, ",") != strings.Join(names, ",") {
		t.Errorf("dir holds %v, want %v", got, names)
	}
}

// editWaitUntil polls cond until it holds or timeout passes.
func editWaitUntil(timeout time.Duration, cond func() bool) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(10 * time.Millisecond)
	}
	return cond()
}

// caseInsensitive reports whether dir's file system ignores letter case, as macOS's do by default.
func caseInsensitive(t *testing.T, dir string) bool {
	t.Helper()
	probe := filepath.Join(dir, "CaseProbe")
	testkit.WriteFile(t, probe, "")
	defer os.Remove(probe)
	_, err := os.Stat(filepath.Join(dir, "caseprobe"))
	return err == nil
}

func TestSave_ReplacesFileKeepingMode(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "run.sh")
	testkit.WriteFile(t, path, "echo old\n")
	if err := os.Chmod(path, 0o750); err != nil {
		t.Fatal(err)
	}
	f := editGetFile(t, mux, path)
	if f.Hash != lsp.ContentHash([]byte("echo old\n")) || !f.Writable || f.Stamp == "" || f.ReadOnly != "" {
		t.Fatalf("file = %+v", f)
	}

	rec := testkit.EditPut(mux, path, f.Hash, "echo new\n")
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	st := editDecodeSaved(t, rec)
	if got := testkit.ReadText(t, path); got != "echo new\n" {
		t.Errorf("disk = %q", got)
	}
	if st.Hash != lsp.ContentHash([]byte("echo new\n")) || st.Stamp == f.Stamp || st.Path != path || !st.Exists || st.Unchanged {
		t.Errorf("saved = %+v", st)
	}
	if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o750 {
		t.Errorf("mode = %v, want 0750", fi.Mode().Perm())
	}
	if g := editGetFile(t, mux, path); g.Stamp != st.Stamp || g.Hash != st.Hash {
		t.Errorf("stamp/hash after save = %s/%s, the save said %s/%s", g.Stamp, g.Hash, st.Stamp, st.Hash)
	}
	testkit.AssertOnlyFile(t, root, "run.sh")

	// The old base is stale now
	if rec := testkit.EditPut(mux, path, f.Hash, "echo again\n"); rec.Code != http.StatusConflict {
		t.Fatalf("second save with the old base: code = %d, want 409", rec.Code)
	}
	testkit.AssertOnlyFile(t, root, "run.sh")
}

func TestSave_ConflictWhenChangedOnDisk(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	f := editGetFile(t, mux, path)
	testkit.WriteFile(t, path, "package a // edited by claude\n")

	rec := testkit.EditPut(mux, path, f.Hash, "package a // mine\n")
	if rec.Code != http.StatusConflict {
		t.Fatalf("code = %d, want 409", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("content type = %q", ct)
	}
	st := editDecodeSaved(t, rec)
	if !st.Exists || st.Hash != lsp.ContentHash([]byte("package a // edited by claude\n")) || st.Path != path || st.Stamp == f.Stamp {
		t.Errorf("conflict = %+v", st)
	}
	if got := testkit.ReadText(t, path); got != "package a // edited by claude\n" {
		t.Errorf("disk = %q, the save must not touch it", got)
	}

	// Saving over it on purpose names the current hash
	if rec := testkit.EditPut(mux, path, st.Hash, "package a // mine\n"); rec.Code != http.StatusOK || testkit.ReadText(t, path) != "package a // mine\n" {
		t.Errorf("overwrite: code = %d, disk = %q", rec.Code, testkit.ReadText(t, path))
	}
}

func TestSave_ConflictWhenDeletedOnDisk(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	f := editGetFile(t, mux, path)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	rec := testkit.EditPut(mux, path, f.Hash, "package a\n")
	if rec.Code != http.StatusConflict {
		t.Fatalf("code = %d, want 409", rec.Code)
	}
	if st := editDecodeSaved(t, rec); st.Exists || st.Hash != "" {
		t.Errorf("conflict = %+v", st)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("the save recreated the deleted file")
	}
	// Saving it again on purpose creates it
	if rec := testkit.EditPut(mux, path, NewFileBase, "package a\n"); rec.Code != http.StatusOK {
		t.Errorf("recreate: code = %d, body = %s", rec.Code, rec.Body)
	}
}

func TestSave_CreatesNewFile(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "pkg", "new.go")
	testkit.WriteFile(t, filepath.Join(root, "pkg", "old.go"), "package pkg\n")
	if err := os.Chmod(filepath.Join(root, "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	if rec := testkit.EditPut(mux, path, NewFileBase, "package pkg\n"); rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	if fi, err := os.Stat(path); err != nil || fi.Mode().Perm() != 0o644 {
		t.Fatalf("new file: %v, %v", fi, err)
	}
	if rec := testkit.EditPut(mux, path, NewFileBase, "package pkg // again\n"); rec.Code != http.StatusConflict {
		t.Errorf("creating an existing file: code = %d, want 409", rec.Code)
	}
	private := filepath.Join(root, "private")
	if err := os.Mkdir(private, 0o700); err != nil {
		t.Fatal(err)
	}
	if rec := testkit.EditPut(mux, filepath.Join(private, "secret.txt"), NewFileBase, "s\n"); rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	if fi, err := os.Stat(filepath.Join(private, "secret.txt")); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("new file in a private directory: %v, %v", fi.Mode(), err)
	}
	rec := testkit.EditPut(mux, filepath.Join(root, "missing", "x.go"), NewFileBase, "package x\n")
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "the directory does not exist") {
		t.Errorf("creating in a missing directory: code = %d, body = %s", rec.Code, rec.Body)
	}
}

func TestSave_WritesThroughSymlink(t *testing.T) {
	_, mux, root := newEditServer(t)
	target := filepath.Join(root, "AGENTS.md")
	link := filepath.Join(root, "CLAUDE.md")
	testkit.WriteFile(t, target, "old\n")
	if err := os.Symlink("AGENTS.md", link); err != nil {
		t.Fatal(err)
	}
	f := editGetFile(t, mux, link)
	if rec := testkit.EditPut(mux, link, f.Hash, "new\n"); rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	if fi, err := os.Lstat(link); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Fatal("the save replaced the symlink with a file")
	}
	if got := testkit.ReadText(t, target); got != "new\n" {
		t.Errorf("target = %q", got)
	}
	editDirHolds(t, root, "AGENTS.md", "CLAUDE.md")
}

func TestSave_RefusesPathsItMustNotWrite(t *testing.T) {
	s, mux, root := newEditServer(t)
	outside := filepath.Join(t.TempDir(), "secret.go")
	testkit.WriteFile(t, outside, "package secret\n")
	other := t.TempDir()
	s.Projects["q"] = NewProject(&configpkg.ProjectConfig{ID: "q", Name: "q", Path: other}, s)
	testkit.WriteFile(t, filepath.Join(other, "q.go"), "package q\n")
	mustSymlink := func(target, link string) {
		t.Helper()
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
	}
	mustSymlink(outside, filepath.Join(root, "escape.go"))
	mustSymlink(filepath.Join(root, "gone.go"), filepath.Join(root, "dangling.go"))
	goroot, modcache := filepath.Join(root, "goroot"), filepath.Join(root, "gomodcache")
	s.ReadRoots = []string{goroot, modcache}
	testkit.WriteFile(t, filepath.Join(goroot, "src", "fmt", "print.go"), "package fmt\n")
	testkit.WriteFile(t, filepath.Join(modcache, "dep@v1", "dep.go"), "package dep\n")
	testkit.WriteFile(t, filepath.Join(root, ".git", "config"), "[core]\n")
	testkit.WriteFile(t, filepath.Join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\n")
	testkit.WriteFile(t, filepath.Join(root, "wt", ".git"), "gitdir: /elsewhere\n")
	mustSymlink(filepath.Join(root, ".git", "hooks"), filepath.Join(root, "hooks"))
	testkit.WriteFile(t, filepath.Join(root, "locked.go"), "package a\n")
	if err := os.Chmod(filepath.Join(root, "locked.go"), 0o444); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(root, "ro", "x.go"), "package ro\n")
	if err := os.Chmod(filepath.Join(root, "ro"), 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(filepath.Join(root, "ro"), 0o755) })
	if err := syscall.Mkfifo(filepath.Join(root, "fifo"), 0o644); err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct{ path, reason string }{
		"outside":             {outside, "outside the project"},
		"symlink out":         {filepath.Join(root, "escape.go"), "outside the project"},
		"another project":     {filepath.Join(other, "q.go"), "outside the project"},
		"dangling symlink":    {filepath.Join(root, "dangling.go"), "dangling symlink"},
		"GOROOT":              {filepath.Join(goroot, "src", "fmt", "print.go"), "in GOROOT"},
		"module cache":        {filepath.Join(modcache, "dep@v1", "dep.go"), "in the module cache"},
		".git":                {filepath.Join(root, ".git", "config"), "inside .git"},
		".GIT":                {filepath.Join(root, ".GIT", "config"), "inside .git"},
		".Git hooks":          {filepath.Join(root, ".Git", "hooks", "pre-commit"), "inside .git"},
		"a worktree's .git":   {filepath.Join(root, "wt", ".git"), "inside .git"},
		"symlink into .git":   {filepath.Join(root, "hooks", "pre-commit"), "inside .git"},
		"read-only file":      {filepath.Join(root, "locked.go"), "the file is read-only"},
		"read-only directory": {filepath.Join(root, "ro", "new.go"), "the directory is read-only"},
		"not a regular file":  {filepath.Join(root, "fifo"), "not a regular file"},
		"relative":            {"relative.go", "path must be absolute"},
		"missing directory":   {filepath.Join(root, "nope", "x.go"), "the directory does not exist"},
		// raw paths, not filepath.Join's: the server must clean the .. itself
		"dot-dot into a parent": {root + "/../" + filepath.Base(filepath.Dir(outside)) + "/secret.go", "outside the project"},
		"dot-dot into .git":     {root + "/sub/../.git/config", "inside .git"},
	} {
		rec := testkit.EditPut(mux, tc.path, NewFileBase, "x\n")
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), tc.reason) {
			t.Errorf("%s: code = %d, body = %q, want 403 %q", name, rec.Code, strings.TrimSpace(rec.Body.String()), tc.reason)
		}
	}
	for path, want := range map[string]string{
		outside: "package secret\n", filepath.Join(goroot, "src", "fmt", "print.go"): "package fmt\n",
		filepath.Join(modcache, "dep@v1", "dep.go"): "package dep\n", filepath.Join(root, ".git", "config"): "[core]\n",
		filepath.Join(root, ".git", "hooks", "pre-commit"): "#!/bin/sh\n", filepath.Join(root, "locked.go"): "package a\n",
	} {
		if got := testkit.ReadText(t, path); got != want {
			t.Errorf("%s = %q, want %q", path, got, want)
		}
	}
	for path, reason := range map[string]string{
		filepath.Join(modcache, "dep@v1", "dep.go"): "in the module cache",
		filepath.Join(root, "locked.go"):            "the file is read-only",
		filepath.Join(root, ".git", "config"):       "inside .git",
	} {
		if f := editGetFile(t, mux, path); f.Writable || f.ReadOnly != reason {
			t.Errorf("GET %s: writable %v, readonly %q, want %q", path, f.Writable, f.ReadOnly, reason)
		}
	}
}

// On a case-insensitive file system (macOS's default) a path in other letter case names the same
// file: /proj/.GIT/config writes the repository's config, and a module cache spelled differently is
// still the module cache.
func TestSave_CaseVariantsOfReadOnlyPlaces(t *testing.T) {
	s, mux, root := newEditServer(t)
	if !caseInsensitive(t, root) {
		t.Skip("the temp directory's file system tells letter case apart")
	}
	modcache := filepath.Join(root, "gomodcache")
	s.ReadRoots = []string{"", modcache}
	testkit.WriteFile(t, filepath.Join(root, ".git", "config"), "[core]\n")
	testkit.WriteFile(t, filepath.Join(modcache, "dep@v1", "dep.go"), "package dep\n")
	for path, reason := range map[string]string{
		filepath.Join(root, ".GIT", "config"):                 "inside .git",
		filepath.Join(root, ".Git", "config"):                 "inside .git",
		filepath.Join(root, "GOMODCACHE", "dep@v1", "dep.go"): "in the module cache",
		filepath.Join(root, "GoModCache", "dep@v1", "new.go"): "in the module cache",
	} {
		if rec := testkit.EditPut(mux, path, NewFileBase, "x\n"); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), reason) {
			t.Errorf("%s: code = %d, body = %q, want 403 %q", path, rec.Code, strings.TrimSpace(rec.Body.String()), reason)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			continue // a new file: "new" above was its right base
		}
		if rec := testkit.EditPut(mux, path, lsp.ContentHash(data), "x\n"); rec.Code != http.StatusForbidden {
			t.Errorf("%s with the right base: code = %d, want 403", path, rec.Code)
		}
		if f := editGetFile(t, mux, path); f.Writable {
			t.Errorf("GET %s says writable", path)
		}
	}
	if testkit.ReadText(t, filepath.Join(root, ".git", "config")) != "[core]\n" || testkit.ReadText(t, filepath.Join(modcache, "dep@v1", "dep.go")) != "package dep\n" {
		t.Error("a case variant wrote a read-only file")
	}
	if _, err := os.Stat(filepath.Join(modcache, "dep@v1", "new.go")); err == nil {
		t.Error("a case variant created a file in the module cache")
	}
}

// Parameters come from the URL only: a form body is refused outright, never parsed into parameters
// (which would leave an empty body to write), and a text body that looks like a form is content.
func TestSave_FormBodiesNeverTruncate(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "a.txt")
	testkit.WriteFile(t, path, "keep me\n")
	base := lsp.ContentHash([]byte("keep me\n"))
	q := url.Values{"path": {path}, "base": {base}}
	var multi bytes.Buffer
	mw := multipart.NewWriter(&multi)
	_ = mw.WriteField("content", "x")
	_ = mw.Close()
	for _, api := range []string{"file", "buffer", "format"} {
		method := map[string]string{"file": "PUT"}[api]
		if method == "" {
			method = "POST"
		}
		qq := url.Values{"path": {path}, "base": {base}, "v": {"1"}}
		for ct, body := range map[string]string{
			"application/x-www-form-urlencoded": "content=x",
			mw.FormDataContentType():            multi.String(),
			"application/json":                  `"x"`,
			"text/plain;charset=ISO-8859-1":     "x",
		} {
			if rec := testkit.EditReq(mux, method, api, qq, body, ct); rec.Code != http.StatusUnsupportedMediaType {
				t.Errorf("%s /api/%s with %s: code = %d, want 415", method, api, ct, rec.Code)
			}
		}
	}
	if got := testkit.ReadText(t, path); got != "keep me\n" {
		t.Fatalf("disk = %q", got)
	}
	formish := "base=" + base + "&path=" + url.QueryEscape(filepath.Join(root, "b.txt"))
	if rec := testkit.EditReq(mux, "PUT", "file", q, formish, testkit.PlainUTF8); rec.Code != http.StatusOK || testkit.ReadText(t, path) != formish {
		t.Fatalf("a form-like text body: code = %d, disk = %q", rec.Code, testkit.ReadText(t, path))
	}
	if _, err := os.Stat(filepath.Join(root, "b.txt")); err == nil {
		t.Error("parameters were read from the body")
	}
	for _, ct := range []string{"", "application/octet-stream", "text/plain"} {
		base = lsp.ContentHash([]byte(testkit.ReadText(t, path)))
		body := "typed " + ct + "\n"
		if rec := testkit.EditReq(mux, "PUT", "file", url.Values{"path": {path}, "base": {base}}, body, ct); rec.Code != http.StatusOK || testkit.ReadText(t, path) != body {
			t.Errorf("content type %q: code = %d, body = %s", ct, rec.Code, rec.Body)
		}
	}
}

func TestSave_RefusesBadRequests(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "a.txt")
	testkit.WriteFile(t, path, "a\n")
	base := lsp.ContentHash([]byte("a\n"))
	for name, tc := range map[string]struct {
		rec  *httptest.ResponseRecorder
		want int
	}{
		"too large":      {testkit.EditPut(mux, path, base, strings.Repeat("x", git.MaxFileSize+1)), http.StatusRequestEntityTooLarge},
		"not utf-8":      {testkit.EditPut(mux, path, base, "caf\xe9\n"), http.StatusBadRequest},
		"nul byte":       {testkit.EditPut(mux, path, base, "a\x00b\n"), http.StatusBadRequest},
		"no base":        {testkit.EditPut(mux, path, "", "b\n"), http.StatusBadRequest},
		"no project":     {testkit.EditPut(mux, path, base, "b\n", "project", "nope"), http.StatusBadRequest},
		"bad client id":  {testkit.EditPut(mux, path, base, "b\n", "client", "a b"), http.StatusBadRequest},
		"bad version":    {testkit.EditPut(mux, path, base, "b\n", "version", "x"), http.StatusBadRequest},
		"wrong base":     {testkit.EditPut(mux, path, lsp.ContentHash([]byte("other")), "b\n"), http.StatusConflict},
		"not a file":     {testkit.EditPut(mux, root, base, "b\n"), http.StatusForbidden},
		"new on a file":  {testkit.EditPut(mux, path, NewFileBase, "b\n"), http.StatusConflict},
		"buffer v0":      {testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "v": {"0"}}, "x", testkit.PlainUTF8), http.StatusBadRequest},
		"stat relative":  {testkit.EditReq(mux, "GET", "stat", url.Values{"path": {"a.txt"}}, "", ""), http.StatusForbidden},
		"close relative": {testkit.EditReq(mux, "DELETE", "buffer", url.Values{"path": {"a.txt"}}, "", ""), http.StatusBadRequest},
	} {
		if tc.rec.Code != tc.want {
			t.Errorf("%s: code = %d, want %d (%s)", name, tc.rec.Code, tc.want, strings.TrimSpace(tc.rec.Body.String()))
		}
	}
	if got := testkit.ReadText(t, path); got != "a\n" {
		t.Errorf("disk = %q", got)
	}
	testkit.AssertOnlyFile(t, root, "a.txt")
}

func TestSave_KeepsBOMAndLineEndings(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "win.txt")
	testkit.WriteFile(t, path, "\xef\xbb\xbfone\r\ntwo\r\n")
	f := editGetFile(t, mux, path)
	if f.EOL != "crlf" || !f.BOM || !strings.HasPrefix(f.Content, "\xef\xbb\xbf") {
		t.Fatalf("file = %+v", f)
	}
	// Monaco's getValue() leaves the BOM out and keeps the model's CRLF
	rec := testkit.EditPut(mux, path, f.Hash, "one\r\ntwo\r\nthree\r\n")
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	want := "\xef\xbb\xbfone\r\ntwo\r\nthree\r\n"
	if got := testkit.ReadText(t, path); got != want {
		t.Errorf("disk = %q, want %q", got, want)
	}
	if st := editDecodeSaved(t, rec); st.Hash != lsp.ContentHash([]byte(want)) {
		t.Error("the hash is not of what was written")
	}
	// A body with its own BOM (getValue(undefined, true)) doesn't get a second one
	if rec := testkit.EditPut(mux, path, lsp.ContentHash([]byte(want)), "\xef\xbb\xbfone\n"); rec.Code != http.StatusOK || testkit.ReadText(t, path) != "\xef\xbb\xbfone\n" {
		t.Errorf("code = %d, disk = %q", rec.Code, testkit.ReadText(t, path))
	}
}

// Saving what the file already holds writes nothing, so its mtime, inode and git status stay.
func TestSave_SkipsUnchangedContent(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "a.txt")
	testkit.WriteFile(t, path, "\xef\xbb\xbfsame\n")
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	before, _ := os.Stat(path)
	f := editGetFile(t, mux, path)
	rec := testkit.EditPut(mux, path, f.Hash, "same\n") // without the BOM, as getValue() gives it
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	if st := editDecodeSaved(t, rec); !st.Unchanged || st.Hash != f.Hash || st.Stamp != f.Stamp {
		t.Errorf("saved = %+v, file = %+v", st, f)
	}
	after, _ := os.Stat(path)
	if !os.SameFile(before, after) || !after.ModTime().Equal(old) {
		t.Error("an unchanged save rewrote the file")
	}
}

func TestSave_ConcurrentSavesWithOneBase(t *testing.T) {
	_, mux, root := newEditServer(t)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	base := lsp.ContentHash([]byte("package a\n"))
	var wg sync.WaitGroup
	codes := make([]int, 8)
	for i := range codes {
		wg.Go(func() {
			codes[i] = testkit.EditPut(mux, path, base, "package a // "+strings.Repeat("x", i+1)+"\n").Code
		})
	}
	wg.Wait()
	ok := 0
	for _, c := range codes {
		switch c {
		case http.StatusOK:
			ok++
		case http.StatusConflict:
		default:
			t.Errorf("code = %d", c)
		}
	}
	if ok != 1 {
		t.Errorf("%d saves succeeded, want 1: %v", ok, codes)
	}
	testkit.AssertOnlyFile(t, root, "a.go")
}

func TestSave_ReindexesSoon(t *testing.T) {
	EditSetReindexDelay(t, 10*time.Millisecond)
	s, mux, root := newEditServer(t)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	p := s.Projects["p"]
	editGetFile(t, mux, path) // starts indexing
	if !editWaitUntil(5*time.Second, func() bool { _, v, _ := p.Status(); return v >= 1 }) {
		t.Fatal("no first index")
	}
	_, before, _ := p.Status()
	if rec := testkit.EditPut(mux, path, lsp.ContentHash([]byte("package a\n")), "package b\n"); rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	if !editWaitUntil(5*time.Second, func() bool { _, v, _ := p.Status(); return v > before }) {
		t.Error("no re-index after the save")
	}
}

// Editing exists only where terminals do: listening on loopback, or with allow_remote_terminals.
func TestEditing_OnlyWhereTerminalsAre(t *testing.T) {
	_, mux, root := NewTestServer(t) // no listen address: not loopback
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	base := lsp.ContentHash([]byte("package a\n"))
	if rec := testkit.EditPut(mux, path, base, "package b\n"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("PUT /api/file: code = %d, want 405", rec.Code)
	}
	for _, r := range [][2]string{{"POST", "buffer"}, {"DELETE", "buffer"}, {"POST", "format"}} {
		// GET / serves every path, so other methods are not allowed
		if rec := testkit.EditReq(mux, r[0], r[1], url.Values{"path": {path}, "v": {"1"}}, "x", testkit.PlainUTF8); rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("%s /api/%s: code = %d, want 405", r[0], r[1], rec.Code)
		}
	}
	if testkit.ReadText(t, path) != "package a\n" {
		t.Fatal("the file changed")
	}
	if f := editGetFile(t, mux, path); f.Writable || !strings.Contains(f.ReadOnly, "editing is off") || f.Hash != base {
		t.Errorf("file = %+v", f)
	}
	if rec := testkit.EditReq(mux, "GET", "stat", url.Values{"path": {path}}, "", ""); rec.Code != http.StatusOK {
		t.Errorf("GET /api/stat: code = %d", rec.Code)
	}
	if rec := testkit.EditReq(mux, "GET", "diagnostics", url.Values{}, "", ""); rec.Code != http.StatusOK {
		t.Errorf("GET /api/diagnostics: code = %d", rec.Code)
	}

	for _, tc := range []struct {
		cfg  *configpkg.Config
		want int
	}{
		{&configpkg.Config{Listen: "0.0.0.0:7878"}, http.StatusMethodNotAllowed},
		{&configpkg.Config{Listen: "0.0.0.0:7878", AllowRemoteTerminals: true}, http.StatusOK},
		{&configpkg.Config{Listen: "localhost:7878"}, http.StatusOK},
	} {
		root := t.TempDir()
		s := &Server{Cfg: tc.cfg, Projects: map[string]*Project{}}
		s.Projects["p"] = NewProject(&configpkg.ProjectConfig{ID: "p", Name: "p", Path: root}, s)
		mux := http.NewServeMux()
		s.Routes(mux, http.NotFoundHandler())
		path := filepath.Join(root, "a.go")
		testkit.WriteFile(t, path, "package a\n")
		if rec := testkit.EditPut(mux, path, base, "package b\n"); rec.Code != tc.want {
			t.Errorf("listen %s remote %v: code = %d, want %d", tc.cfg.Listen, tc.cfg.AllowRemoteTerminals, rec.Code, tc.want)
		}
	}
}

func TestFile_EditMetadata(t *testing.T) {
	s, mux, root := newEditServer(t)
	testkit.WriteFile(t, filepath.Join(root, "go.mod"), "module example.com/m\n\ngo 1.25\n")
	testkit.WriteFile(t, filepath.Join(root, "lf.go"), "package m\n")
	testkit.WriteFile(t, filepath.Join(root, "sub", "deep.go"), "package sub\n")
	testkit.WriteFile(t, filepath.Join(root, "crlf.txt"), "a\r\nb\r\n")
	testkit.WriteFile(t, filepath.Join(root, "mixed.txt"), "a\r\nb\n")
	testkit.WriteFile(t, filepath.Join(root, "cr.txt"), "a\rb\n")
	testkit.WriteFile(t, filepath.Join(root, "bom.txt"), "\xef\xbb\xbfa\n")
	testkit.WriteFile(t, filepath.Join(root, "gen.go"), "// Code generated by x. DO NOT EDIT.\n\npackage m\n")
	testkit.WriteFile(t, filepath.Join(root, "blob.bin"), "\x00\x01\x02")
	goroot := filepath.Join(root, "goroot")
	testkit.WriteFile(t, filepath.Join(goroot, "src", "go.mod"), "module std\n\ngo 1.27\n")
	testkit.WriteFile(t, filepath.Join(goroot, "src", "net", "http", "server.go"), "package http\n")
	s.ReadRoots = []string{goroot, ""}

	for name, want := range map[string]fileResp{
		"lf.go":                         {EOL: "lf", ImportPath: "example.com/m", Writable: true},
		"sub/deep.go":                   {EOL: "lf", ImportPath: "example.com/m/sub", Writable: true},
		"crlf.txt":                      {EOL: "crlf", Writable: true},
		"mixed.txt":                     {EOL: "mixed", Writable: true},
		"cr.txt":                        {EOL: "mixed", Writable: true},
		"bom.txt":                       {EOL: "lf", BOM: true, Writable: true},
		"gen.go":                        {EOL: "lf", ImportPath: "example.com/m", Generated: true, Writable: true},
		"goroot/src/net/http/server.go": {EOL: "lf", ImportPath: "net/http", ReadOnly: "in GOROOT"},
	} {
		path := filepath.Join(root, name)
		f := editGetFile(t, mux, path)
		data, _ := os.ReadFile(path)
		if f.EOL != want.EOL || f.BOM != want.BOM || f.ImportPath != want.ImportPath || f.Generated != want.Generated ||
			f.Writable != want.Writable || f.ReadOnly != want.ReadOnly || f.Hash != lsp.ContentHash(data) || f.Stamp == "" {
			t.Errorf("%s: %+v", name, f)
		}
	}
	if f := editGetFile(t, mux, filepath.Join(root, "blob.bin")); !f.Binary || f.Hash != "" || f.Writable || f.Stamp == "" {
		t.Errorf("blob.bin: %+v", f)
	}
}

func TestStat_ReportsChangedFiles(t *testing.T) {
	_, mux, root := newEditServer(t)
	a, b := filepath.Join(root, "a.go"), filepath.Join(root, "b.go")
	testkit.WriteFile(t, a, "package a\n")
	testkit.WriteFile(t, b, "package a\n")
	stat := func(q url.Values) map[string]statEntry {
		t.Helper()
		rec := testkit.EditReq(mux, "GET", "stat", q, "", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
		}
		var list []statEntry
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		res := map[string]statEntry{}
		for _, st := range list {
			res[st.Path] = st
		}
		return res
	}
	before := stat(url.Values{"path": {a, b}})
	if f := editGetFile(t, mux, a); before[a].Stamp != f.Stamp || !before[b].Exists || len(before) != 2 {
		t.Fatalf("stat %+v, file stamp %s", before, f.Stamp)
	}

	// An edit in place moves the stamp, and so does a replacement with the same size and mtime
	fiA, _ := os.Stat(a)
	testkit.WriteFile(t, a, "package a // edited\n")
	tmp := filepath.Join(root, "b.tmp")
	testkit.WriteFile(t, tmp, "package b\n") // same size as b.go
	fiB, _ := os.Stat(b)
	if err := os.Chtimes(tmp, fiB.ModTime(), fiB.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, b); err != nil {
		t.Fatal(err)
	}
	after := stat(url.Values{"path": {a, b}})
	if after[a].Stamp == before[a].Stamp || !after[a].Exists || after[a].Size == fiA.Size() {
		t.Errorf("a: %+v, before %+v", after[a], before[a])
	}
	if fi, _ := os.Stat(b); fi.Size() == fiB.Size() && fi.ModTime().Equal(fiB.ModTime()) && after[b].Stamp == before[b].Stamp {
		t.Errorf("a replaced file kept its stamp: %+v", after[b])
	}

	if err := os.Remove(b); err != nil {
		t.Fatal(err)
	}
	gone := stat(url.Values{"path": {b}})
	if gone[b].Exists || gone[b].Stamp != "" {
		t.Errorf("deleted b: %+v", gone[b])
	}

	// Several paths per value: newline-separated, or as URLSearchParams writes an array
	c := filepath.Join(root, "dir,with,commas", "c.go")
	testkit.WriteFile(t, c, "package c\n")
	if got := stat(url.Values{"paths": {a + "\n" + c, a + "," + b}}); len(got) != 3 || !got[c].Exists || !got[a].Exists || got[b].Exists {
		t.Errorf("paths: %+v", got)
	}

	// Paths outside every root are refused whether or not they exist, so stat can't probe the disk
	for _, path := range []string{"/etc/hosts", "/etc/no-such-file", filepath.Join(t.TempDir(), "x")} {
		if rec := testkit.EditReq(mux, "GET", "stat", url.Values{"path": {path}}, "", ""); rec.Code != http.StatusForbidden {
			t.Errorf("%s: code = %d, want 403", path, rec.Code)
		}
	}
	link := filepath.Join(root, "out")
	if err := os.Symlink(os.TempDir(), link); err != nil {
		t.Fatal(err)
	}
	if rec := testkit.EditReq(mux, "GET", "stat", url.Values{"path": {filepath.Join(link, "no-such-file")}}, "", ""); rec.Code != http.StatusForbidden {
		t.Errorf("a missing path behind a symlink out: code = %d, want 403", rec.Code)
	}
	many := url.Values{}
	for i := range maxStatPaths + 1 {
		many.Add("path", filepath.Join(root, strconv.Itoa(i)))
	}
	if rec := testkit.EditReq(mux, "GET", "stat", many, "", ""); rec.Code != http.StatusBadRequest {
		t.Errorf("%d paths: code = %d, want 400", maxStatPaths+1, rec.Code)
	}
}

// The documents of docs_dir, a ticket's plans and hand-off, open, save and poll in every workspace as
// its own files do (the Plan tab's Open in editor): the Markdown files right in the folder, their
// symlinks resolved, and nothing else there.
func TestSharedDocs_EditedInEveryWorkspace(t *testing.T) {
	s, mux, _ := newEditServer(t)
	docsDir := t.TempDir()
	s.Cfg.DocsDir = docsDir
	plan := filepath.Join(docsDir, "DEMO-7-export-plan.md")
	testkit.WriteFile(t, plan, "# Plan\n")
	if f := editGetFile(t, mux, plan); f.Content != "# Plan\n" || !f.Writable || f.ReadOnly != "" {
		t.Errorf("GET the plan: %+v", f)
	}
	if rec := testkit.EditPut(mux, plan, lsp.ContentHash([]byte("# Plan\n")), "# Plan\n\n- [x] Export\n"); rec.Code != http.StatusOK || testkit.ReadText(t, plan) != "# Plan\n\n- [x] Export\n" {
		t.Errorf("save the plan: code %d, body %s", rec.Code, rec.Body)
	}
	if rec := testkit.EditPut(mux, filepath.Join(docsDir, "DEMO-7-notes.md"), NewFileBase, "# Notes\n"); rec.Code != http.StatusOK {
		t.Errorf("a new document: code %d, body %s", rec.Code, rec.Body)
	}
	if rec := testkit.EditReq(mux, "GET", "stat", url.Values{"path": {plan, filepath.Join(docsDir, "DEMO-7-gone.md")}}, "", ""); rec.Code != http.StatusOK {
		t.Errorf("stat the plans: code %d, body %s", rec.Code, rec.Body)
	}

	outside := filepath.Join(t.TempDir(), "secret.md")
	testkit.WriteFile(t, outside, "outside\n")
	testkit.WriteFile(t, filepath.Join(docsDir, "notes.txt"), "not Markdown\n")
	testkit.WriteFile(t, filepath.Join(docsDir, "attachments", "a.md"), "in a folder of it\n")
	if err := os.Symlink(outside, filepath.Join(docsDir, "DEMO-7-link.md")); err != nil {
		t.Fatal(err)
	}
	for name, path := range map[string]string{
		"not Markdown":        filepath.Join(docsDir, "notes.txt"),
		"in a folder of it":   filepath.Join(docsDir, "attachments", "a.md"),
		"a symlink out of it": filepath.Join(docsDir, "DEMO-7-link.md"),
		"dot-dot out of it":   docsDir + "/../" + filepath.Base(filepath.Dir(outside)) + "/secret.md",
	} {
		if rec := testkit.EditReq(mux, "GET", "file", url.Values{"path": {path}}, "", ""); rec.Code != http.StatusForbidden {
			t.Errorf("GET %s: code %d", name, rec.Code)
		}
		if rec := testkit.EditPut(mux, path, NewFileBase, "x\n"); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "outside the project") {
			t.Errorf("save %s: code %d, body %q", name, rec.Code, rec.Body)
		}
		if rec := testkit.EditReq(mux, "GET", "stat", url.Values{"path": {path}}, "", ""); rec.Code != http.StatusForbidden {
			t.Errorf("stat %s: code %d", name, rec.Code)
		}
	}
	if testkit.ReadText(t, outside) != "outside\n" || testkit.ReadText(t, filepath.Join(docsDir, "notes.txt")) != "not Markdown\n" {
		t.Error("a refused save wrote a file")
	}
}

// The docs of a ticket's space, the Markdown files right in <spaces_dir>/<KEY>/<space_docs_folder>,
// open, save and poll in every workspace as docs_dir's do, the space being no project of theirs;
// nothing else of the space, its captures folder among it, nor a docs folder that is a link, nor an ask
// space's.
func TestSpaceDocs_EditedInEveryWorkspace(t *testing.T) {
	s, mux, _ := newEditServer(t)
	spaces := testkit.RealTempDir(t)
	s.Cfg.DocsDir, s.Cfg.SpacesDir, s.Cfg.SpaceDocsFolder = t.TempDir(), spaces, "ticket-docs"
	folder := s.Cfg.EffectiveSpaceDocsFolder()
	docs := filepath.Join(spaces, "DEMO-7", folder)
	plan := filepath.Join(docs, "DEMO-7-export-plan.md")
	testkit.WriteFile(t, plan, "# Plan\n")
	if f := editGetFile(t, mux, plan); f.Content != "# Plan\n" || !f.Writable || f.ReadOnly != "" {
		t.Errorf("GET the space's plan: %+v", f)
	}
	if rec := testkit.EditPut(mux, plan, lsp.ContentHash([]byte("# Plan\n")), "# Plan\n\n- [x] Export\n"); rec.Code != http.StatusOK || testkit.ReadText(t, plan) != "# Plan\n\n- [x] Export\n" {
		t.Errorf("save the space's plan: code %d, body %s", rec.Code, rec.Body)
	}
	if rec := testkit.EditPut(mux, filepath.Join(docs, "DEMO-7-review.md"), NewFileBase, "# Review\n"); rec.Code != http.StatusOK {
		t.Errorf("a new doc of the space: code %d, body %s", rec.Code, rec.Body)
	}
	if rec := testkit.EditReq(mux, "GET", "stat", url.Values{"path": {plan, filepath.Join(docs, "DEMO-7-gone.md")}}, "", ""); rec.Code != http.StatusOK {
		t.Errorf("stat the space's docs: code %d, body %s", rec.Code, rec.Body)
	}

	elsewhere := t.TempDir()
	testkit.WriteFile(t, filepath.Join(elsewhere, "DEMO-8-plan.md"), "# Elsewhere\n")
	if err := os.MkdirAll(filepath.Join(spaces, "DEMO-8"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, filepath.Join(spaces, "DEMO-8", folder)); err != nil {
		t.Fatal(err)
	}
	for name, path := range map[string]string{
		"not Markdown":                 filepath.Join(docs, "notes.txt"),
		"in its captures folder":       filepath.Join(docs, configpkg.SpaceCapturesFolder, "notes.md"),
		"beside the docs":              filepath.Join(spaces, "DEMO-7", "notes.md"),
		"a docs folder that is a link": filepath.Join(spaces, "DEMO-8", folder, "DEMO-8-plan.md"),
		"an ask space's":               filepath.Join(spaces, "main", folder, "main-plan.md"),
	} {
		if name != "a docs folder that is a link" {
			testkit.WriteFile(t, path, "kept\n")
		}
		if rec := testkit.EditReq(mux, "GET", "file", url.Values{"path": {path}}, "", ""); rec.Code != http.StatusForbidden {
			t.Errorf("GET %s: code %d", name, rec.Code)
		}
		if rec := testkit.EditPut(mux, path, NewFileBase, "x\n"); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "outside the project") {
			t.Errorf("save %s: code %d, body %q", name, rec.Code, rec.Body)
		}
		if rec := testkit.EditReq(mux, "GET", "stat", url.Values{"path": {path}}, "", ""); rec.Code != http.StatusForbidden {
			t.Errorf("stat %s: code %d", name, rec.Code)
		}
	}
	if testkit.ReadText(t, filepath.Join(elsewhere, "DEMO-8-plan.md")) != "# Elsewhere\n" {
		t.Error("a refused save wrote through the link")
	}
}

func TestApplyEdits(t *testing.T) {
	text := []byte("package a\n\nvar s = \"😀x\"\nfunc f() {}\n")
	for _, tc := range []struct {
		name  string
		edits []textEdit
		want  string
	}{
		{"insert after an astral rune (2 UTF-16 units)", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 2, Character: 11}, End: lsp.LSPPos{Line: 2, Character: 11}}, "y"}}, "package a\n\nvar s = \"😀yx\"\nfunc f() {}\n"},
		{"replace across lines", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 8}, End: lsp.LSPPos{Line: 2, Character: 3}}, "b\n\nconst"}}, "package b\n\nconst s = \"😀x\"\nfunc f() {}\n"},
		{"edits apply to the original positions", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 3, Character: 5}, End: lsp.LSPPos{Line: 3, Character: 6}}, "g"}, {lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 8}, End: lsp.LSPPos{Line: 0, Character: 9}}, "b"}}, "package b\n\nvar s = \"😀x\"\nfunc g() {}\n"},
		{"inserts at one position keep their order", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: 1, Character: 0}}, "// one\n"}, {lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: 1, Character: 0}}, "// two\n"}}, "package a\n// one\n// two\n\nvar s = \"😀x\"\nfunc f() {}\n"},
		{"a column past the line end means its end", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 99}, End: lsp.LSPPos{Line: 0, Character: 99}}, " // x"}}, "package a // x\n\nvar s = \"😀x\"\nfunc f() {}\n"},
		{"the end of the text", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 4, Character: 0}, End: lsp.LSPPos{Line: 4, Character: 0}}, "var t int\n"}}, "package a\n\nvar s = \"😀x\"\nfunc f() {}\nvar t int\n"},
	} {
		got, err := applyEdits(text, tc.edits)
		if err != nil || string(got) != tc.want {
			t.Errorf("%s: got %q, %v; want %q", tc.name, got, err, tc.want)
		}
	}
	for name, edits := range map[string][]textEdit{
		"line past the end": {{lsp.LSPRange{Start: lsp.LSPPos{Line: 9, Character: 0}, End: lsp.LSPPos{Line: 9, Character: 0}}, "x"}},
		"overlap":           {{lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 0}, End: lsp.LSPPos{Line: 0, Character: 5}}, "x"}, {lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 3}, End: lsp.LSPPos{Line: 0, Character: 7}}, "y"}},
		"backwards":         {{lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: 0, Character: 0}}, "x"}},
	} {
		if _, err := applyEdits(text, edits); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestLineEdits(t *testing.T) {
	for _, tc := range []struct {
		name, a, b string
		edits      []textEdit
	}{
		{"same", "a\nb\n", "a\nb\n", []textEdit{}},
		{"insert a line", "a\nc\n", "a\nb\nc\n", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: 1, Character: 0}}, "b\n"}}},
		{"delete a line", "a\nb\nc\n", "a\nc\n", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: 2, Character: 0}}, ""}}},
		{"two places", "import\n\nf() {\nx\n}\n", "import \"s\"\n\nf() {\n\tx\n}\n",
			[]textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 0}, End: lsp.LSPPos{Line: 1, Character: 0}}, "import \"s\"\n"}, {lsp.LSPRange{Start: lsp.LSPPos{Line: 3, Character: 0}, End: lsp.LSPPos{Line: 4, Character: 0}}, "\tx\n"}}},
		{"append to a last line without a newline", "a\nx😀", "a\nx😀\ny\n", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: 1, Character: 3}}, "x😀\ny\n"}}},
		{"from nothing", "", "a\n", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 0}, End: lsp.LSPPos{Line: 0, Character: 0}}, "a\n"}}},
		{"to nothing", "a\nb\n", "", []textEdit{{lsp.LSPRange{Start: lsp.LSPPos{Line: 0, Character: 0}, End: lsp.LSPPos{Line: 2, Character: 0}}, ""}}},
	} {
		got := lineEdits([]byte(tc.a), []byte(tc.b))
		if fmt.Sprint(got) != fmt.Sprint(tc.edits) {
			t.Errorf("%s: edits %v, want %v", tc.name, got, tc.edits)
		}
		if out, err := applyEdits([]byte(tc.a), got); err != nil || string(out) != tc.b {
			t.Errorf("%s: applied %q, %v", tc.name, out, err)
		}
	}

	// Random texts: the edits always produce b, in order and without overlaps
	rng := rand.New(rand.NewPCG(1, 2))
	text := func() string {
		var sb strings.Builder
		for range rng.IntN(30) {
			sb.WriteString(string(rune('a'+rng.IntN(4))) + "\n")
		}
		if rng.IntN(3) == 0 {
			sb.WriteString("tail")
		}
		return sb.String()
	}
	for i := range 500 {
		a, b := text(), text()
		edits := lineEdits([]byte(a), []byte(b))
		for k := 1; k < len(edits); k++ {
			if p, c := edits[k-1].Range.End, edits[k].Range.Start; p.Line > c.Line || p.Line == c.Line && p.Character > c.Character {
				t.Fatalf("case %d: edits out of order: %v", i, edits)
			}
		}
		if out, err := applyEdits([]byte(a), edits); err != nil || string(out) != b {
			t.Fatalf("case %d: %q -> %q: applied %q, %v (edits %v)", i, a, b, out, err, edits)
		}
	}

	// Beyond maxDiffLines changed lines, one edit replaces the block between the common ends
	var a, b strings.Builder
	a.WriteString("head\n")
	b.WriteString("head\n")
	for i := range maxDiffLines {
		fmt.Fprintf(&a, "x%d\n", i)
		fmt.Fprintf(&b, "\tx%d\n", i)
	}
	a.WriteString("tail\n")
	b.WriteString("tail\n")
	edits := lineEdits([]byte(a.String()), []byte(b.String()))
	if len(edits) != 1 || edits[0].Range != (lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: maxDiffLines + 1, Character: 0}}) {
		t.Errorf("big change: %d edits, first %v", len(edits), edits[0].Range)
	}
	if out, _ := applyEdits([]byte(a.String()), edits); string(out) != b.String() {
		t.Error("the big edit doesn't produce the text")
	}
}

func TestEOLOf(t *testing.T) {
	for in, want := range map[string]string{"": "", "a": "", "a\nb\n": "lf", "a\r\nb\r\n": "crlf", "a\r\nb\n": "mixed",
		"a\rb": "mixed", "a\r": "mixed", "a\r\nb\r": "mixed", "a\n\r\n": "mixed"} {
		if got := eolOf([]byte(in)); got != want {
			t.Errorf("eolOf(%q) = %q, want %q", in, got, want)
		}
	}
}

// The vendored Monaco build has its version in its path, so browsers may keep it for good; nothing
// else gets that, and neither do errors or directory listings.
func TestVendorMonaco_CachedForever(t *testing.T) {
	static := http.FileServerFS(fstest.MapFS{
		"vendor/monaco-0.57.0/vs/loader.js":    {Data: []byte("loader")},
		"vendor/monaco-0.57.0/vs/editor.css":   {Data: []byte("css")},
		"vendor/xterm-6.0.0/xterm.js":          {Data: []byte("xterm")},
		"app.js":                               {Data: []byte("app")},
		"vendor/monaco-0.57.0/vs/base/x/y.txt": {Data: []byte("y")},
	})
	s := ServerWith(&configpkg.Config{})
	mux := http.NewServeMux()
	s.Routes(mux, static)
	for path, want := range map[string]struct {
		code  int
		cache bool
	}{
		"/vendor/monaco-0.57.0/vs/loader.js":    {200, true},
		"/vendor/monaco-0.57.0/vs/editor.css":   {200, true},
		"/vendor/monaco-0.57.0/vs/base/x/y.txt": {200, true},
		"/vendor/monaco-0.57.0/vs/missing.js":   {404, false},
		"/vendor/monaco-0.57.0/vs/":             {200, false},
		"/vendor/xterm-6.0.0/xterm.js":          {200, false},
		"/app.js":                               {200, false},
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
		cc := rec.Header().Get("Cache-Control")
		if rec.Code != want.code || (cc == "public, max-age=31536000, immutable") != want.cache {
			t.Errorf("%s: code = %d, Cache-Control = %q, want %d cached %v", path, rec.Code, cc, want.code, want.cache)
		}
	}
}

// ---- buffers, views and gopls, with a fake gopls ----

func TestBuffer_ThroughTheAPI(t *testing.T) {
	_, mux, root, p, f := newFakeEditProject(t, map[string]any{"textDocument/hover": map[string]any{"contents": map[string]string{"kind": "markdown", "value": "doc"}}})
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	a, b := editClient("A"), editClient("B")
	at := func(client, v string) url.Values {
		return url.Values{"path": {path}, "line": {"2"}, "char": {"4"}, "client": {client}, "v": {v}}
	}
	buffer := func(client string, v int, text string) *httptest.ResponseRecorder {
		return testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {client}, "v": {strconv.Itoa(v)}}, text, testkit.PlainUTF8)
	}

	if rec := buffer(a, 3, "package a\n\nvar x = 1\n"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"kept":true`) {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n\nvar x = 1\n")
	if rec := testkit.EditReq(mux, "GET", "hover", at(a, "3"), "", ""); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "doc") {
		t.Fatalf("hover at the buffer's version: code = %d, body = %s", rec.Code, rec.Body)
	}
	f.Expect("textDocument/hover")
	for name, q := range map[string]url.Values{"an old version": at(a, "2"), "another client's": at(b, "3"), "no client": at("", "3")} {
		if rec := testkit.EditReq(mux, "GET", "hover", q, "", ""); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "buffer out of date") {
			t.Errorf("hover at %s version: code = %d, body = %s", name, rec.Code, rec.Body)
		}
	}

	buffer(a, 4, "package a\n\nvar x = \"s\"\n")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a\n\nvar x = \"s\"\n")
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": lsp.PathToURI(path), "version": 2, "diagnostics": lsp.OneDiag})
	res := editWaitDiagnostics(t, mux, 0, "", path)
	if len(res.Files) != 1 || res.Files[0].Version != 4 || res.Files[0].Client != a || res.Files[0].Hash != lsp.ContentHash([]byte("package a\n\nvar x = \"s\"\n")) {
		t.Errorf("diagnostics = %+v", res)
	}

	// The last upload wins even at a lower version: the page closed the file and opened it again
	if rec := buffer(a, 1, "package a // reopened\n"); !strings.Contains(rec.Body.String(), `"version":1`) {
		t.Errorf("upload after a reopen: %s", rec.Body)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 3, "package a // reopened\n")
	if !p.editing().has(a, path, 1) || p.editing().has(a, path, 4) {
		t.Error("the reopened file's buffer did not replace the old one")
	}

	// Closing the buffer gives gopls the file on disk at once, not when the file is next asked about
	if rec := testkit.EditReq(mux, "DELETE", "buffer", url.Values{"path": {path}, "client": {a}}, "", ""); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "true") {
		t.Fatalf("delete: code = %d, body = %s", rec.Code, rec.Body)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 4, "package a\n")
	if p.editing().has(a, path, 1) {
		t.Error("buffer still there")
	}
	if rec := testkit.EditReq(mux, "GET", "hover", at(a, "1"), "", ""); rec.Code != http.StatusConflict {
		t.Errorf("hover at a closed buffer's version: code = %d, want 409", rec.Code)
	}

	readme := filepath.Join(root, "README.md")
	testkit.WriteFile(t, readme, "# a\n")
	if rec := testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {readme}, "client": {a}, "v": {"1"}}, "# b\n", testkit.PlainUTF8); !strings.Contains(rec.Body.String(), `"kept":false`) {
		t.Errorf("non-Go buffer: %s", rec.Body)
	}
	// Requests about files gopls doesn't read carry no buffer to check
	if rec := testkit.EditReq(mux, "GET", "hover", url.Values{"path": {readme}, "line": {"0"}, "char": {"0"}, "client": {a}, "v": {"9"}}, "", ""); rec.Code != http.StatusOK {
		t.Errorf("hover in a non-Go file with v: code = %d", rec.Code)
	}
	f.Expect("textDocument/didOpen")
	f.Expect("textDocument/hover")
	f.Quiet()
}

// gopls holds one copy of each file, so it has the view of the client asking: its buffers, and the
// disk for files only other clients have buffers of. Two pages editing at once each get answers
// about their own text, and each keeps its buffer.
func TestBuffer_ViewsKeepClientsApart(t *testing.T) {
	_, mux, root, p, f := newFakeEditProject(t, nil)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	a, b := editClient("A"), editClient("B")
	hover := func(client, v string) int {
		rec := testkit.EditReq(mux, "GET", "hover", url.Values{"path": {path}, "line": {"0"}, "char": {"0"}, "client": {client}, "v": {v}}, "", "")
		return rec.Code
	}
	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {a}, "v": {"1"}}, "package a // A\n", testkit.PlainUTF8)
	lsp.ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a // A\n")

	if code := hover(b, ""); code != http.StatusOK {
		t.Fatalf("B's hover: %d", code)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a\n") // B shows the disk
	f.Expect("textDocument/hover")
	if code := hover(a, "1"); code != http.StatusOK {
		t.Fatalf("A's hover: %d", code)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 3, "package a // A\n")
	f.Expect("textDocument/hover")

	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {b}, "v": {"1"}}, "package a // B\n", testkit.PlainUTF8)
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 4, "package a // B\n")
	if code := hover(a, "1"); code != http.StatusOK {
		t.Fatalf("A's hover after B's upload: %d", code)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 5, "package a // A\n")
	f.Expect("textDocument/hover")
	if !p.editing().has(a, path, 1) || !p.editing().has(b, path, 1) {
		t.Error("a client lost its buffer")
	}
	f.Quiet()
}

// A page that went away without closing its buffers (a crash) never shapes another page's answers,
// not even about other files.
func TestBuffer_DeadPageNeverPoisonsAnother(t *testing.T) {
	_, mux, root, _, f := newFakeEditProject(t, nil)
	stale, other := filepath.Join(root, "a.go"), filepath.Join(root, "b.go")
	testkit.WriteFile(t, stale, "package a\n")
	testkit.WriteFile(t, other, "package a\n")
	dead, fresh := editClient("dead"), editClient("fresh")
	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {stale}, "client": {dead}, "v": {"9"}}, "package a\n\n\n// shifted\n", testkit.PlainUTF8)
	lsp.ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n\n\n// shifted\n")

	if rec := testkit.EditReq(mux, "GET", "references", url.Values{"path": {other}, "line": {"0"}, "char": {"8"}, "client": {fresh}}, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a\n") // the dead page's buffer leaves gopls first
	lsp.ExpectLSPURI(t, f, "textDocument/didOpen", other)
	f.Expect("textDocument/references")
	f.Quiet()
}

// A request without v says the client shows the file on disk: a buffer it left behind (an undo back
// to the saved text whose DELETE got lost) goes.
func TestBuffer_CleanRequestDropsTheClientsBuffer(t *testing.T) {
	_, mux, root, p, f := newFakeEditProject(t, nil)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	a := editClient("A")
	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {a}, "v": {"2"}}, "package a // typed\n", testkit.PlainUTF8)
	f.Expect("textDocument/didOpen")
	if rec := testkit.EditReq(mux, "GET", "hover", url.Values{"path": {path}, "line": {"0"}, "char": {"0"}, "client": {a}}, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("code = %d", rec.Code)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a\n")
	f.Expect("textDocument/hover")
	if p.editing().has(a, path, 2) {
		t.Error("the buffer survived")
	}
}

func TestBuffer_IdleClientsExpire(t *testing.T) {
	_, mux, root, p, f := newFakeEditProject(t, nil)
	pa, pb := filepath.Join(root, "a.go"), filepath.Join(root, "b.go")
	testkit.WriteFile(t, pa, "package a\n")
	testkit.WriteFile(t, pb, "package a\n")
	a, b := editClient("A"), editClient("B")
	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {pb}, "client": {b}, "v": {"1"}}, "package a // B\n", testkit.PlainUTF8)
	f.Expect("textDocument/didOpen")
	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {pa}, "client": {a}, "v": {"1"}}, "package a // A\n", testkit.PlainUTF8)
	lsp.ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a // A\n")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a\n") // b.go: A's view shows the disk

	v, _ := clientsSeen.Load(a)
	v.(*atomic.Int64).Store(time.Now().Add(-bufferIdleLimit - time.Minute).UnixNano())
	p.editing().expire(time.Now())
	if p.editing().has(a, pa, 1) || !p.editing().has(b, pb, 1) {
		t.Error("expired the wrong buffer")
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a\n") // a.go back to the disk at once
	f.Quiet()
}

// A page going away closes all of its buffers, in every project, with one keepalive request.
func TestBuffer_ClosingEverythingOfAPage(t *testing.T) {
	s, mux, root := newEditServer(t)
	other := t.TempDir()
	s.Projects["q"] = NewProject(&configpkg.ProjectConfig{ID: "q", Name: "q", Path: other}, s)
	a, b := editClient("A"), editClient("B")
	for _, path := range []string{filepath.Join(root, "a.go"), filepath.Join(root, "b.go"), filepath.Join(other, "q.go")} {
		testkit.WriteFile(t, path, "package a\n")
		noteClient(a)
		st := editOf(filepath.Dir(path))
		st.setBuffer(a, path, 3, []byte("package a // A\n"))
		st.setBuffer(b, path, 3, []byte("package a // B\n"))
	}
	if rec := testkit.EditReq(mux, "DELETE", "buffer", url.Values{"project": {""}, "client": {a}, "all": {"1"}}, "", ""); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "true") {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	for _, path := range []string{filepath.Join(root, "a.go"), filepath.Join(root, "b.go"), filepath.Join(other, "q.go")} {
		st := editOf(filepath.Dir(path))
		if st.has(a, path, 3) || !st.has(b, path, 3) {
			t.Errorf("%s: A's kept %v, B's kept %v", path, st.has(a, path, 3), st.has(b, path, 3))
		}
	}
	// A DELETE naming the version a page last uploaded keeps a newer one
	st := s.Projects["p"].editing()
	st.setBuffer(b, filepath.Join(root, "a.go"), 5, []byte("package a // B5\n"))
	if rec := testkit.EditReq(mux, "DELETE", "buffer", url.Values{"path": {filepath.Join(root, "a.go")}, "client": {b}, "v": {"4"}}, "", ""); !strings.Contains(rec.Body.String(), "false") || !st.has(b, filepath.Join(root, "a.go"), 5) {
		t.Errorf("DELETE v=4 of buffer 5: %s", rec.Body)
	}
	if rec := testkit.EditReq(mux, "DELETE", "buffer", url.Values{"path": {filepath.Join(root, "a.go")}, "client": {b}, "v": {"5"}}, "", ""); !strings.Contains(rec.Body.String(), "true") {
		t.Errorf("DELETE v=5: %s", rec.Body)
	}
}

func TestSave_UpdatesGopls(t *testing.T) {
	EditSetReindexDelay(t, time.Hour) // a re-index would tell the fake about the saved file too
	_, mux, root, p, f := newFakeEditProject(t, nil)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	a, b := editClient("A"), editClient("B")
	hash := func(s string) string { return lsp.ContentHash([]byte(s)) }
	buffer := func(client string, v int, text string) {
		testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {client}, "v": {strconv.Itoa(v)}}, text, testkit.PlainUTF8)
	}
	save := func(base, text string, extra ...string) {
		t.Helper()
		if rec := testkit.EditPut(mux, path, base, text, extra...); rec.Code != http.StatusOK {
			t.Fatalf("save: code = %d, body = %s", rec.Code, rec.Body)
		}
	}

	// Saving the buffer's own version: gopls has that text already and gets a didSave
	buffer(a, 3, "package a // 3\n")
	f.Expect("textDocument/didOpen")
	save(hash("package a\n"), "package a // 3\n", "client", a, "version", "3")
	f.Expect("textDocument/didSave")
	if p.editing().has(a, path, 3) {
		t.Error("the saved buffer is still there")
	}

	// The page typed on while the save was under way: its newer buffer stays
	buffer(a, 5, "package a // 5\n")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a // 5\n")
	save(hash("package a // 3\n"), "package a // 4\n", "client", a, "version", "4")
	f.Expect("workspace/didChangeWatchedFiles")
	if !p.editing().has(a, path, 5) {
		t.Error("the newer buffer was dropped")
	}

	// A save without a version is the page's latest text
	save(hash("package a // 4\n"), "package a // 8\n", "client", a)
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 3, "package a // 8\n")
	f.Expect("textDocument/didSave")

	// Another page's buffer stays, unless it holds the saved text
	buffer(b, 1, "package a // B\n")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 4, "package a // B\n")
	save(hash("package a // 8\n"), "package a // 9\n", "client", a, "version", "9")
	f.Expect("workspace/didChangeWatchedFiles")
	buffer(b, 2, "package a // 10\n")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 5, "package a // 10\n")
	save(hash("package a // 9\n"), "package a // 10\n", "client", a, "version", "10")
	f.Expect("textDocument/didSave")
	if p.editing().has(b, path, 2) {
		t.Error("a buffer holding the saved text survived")
	}
	f.Quiet()
}

func TestFormat_OrganizesImportsThenFormats(t *testing.T) {
	text := "package a\n\nfunc f() string {\nreturn strings.ToUpper(\"x\")\n}\n"
	imported := "package a\n\nimport \"strings\"\n\nfunc f() string {\nreturn strings.ToUpper(\"x\")\n}\n"
	formatted := "package a\n\nimport \"strings\"\n\nfunc f() string {\n\treturn strings.ToUpper(\"x\")\n}\n"
	_, mux, root, p, f := newFakeEditProject(t, nil)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	a := editClient("A")
	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {a}, "v": {"5"}}, "package a // older\n", testkit.PlainUTF8)
	lsp.ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a // older\n")
	importEdit := textEdit{lsp.LSPRange{Start: lsp.LSPPos{Line: 1, Character: 0}, End: lsp.LSPPos{Line: 1, Character: 0}}, "\nimport \"strings\"\n"}
	fmtEdit := textEdit{lsp.LSPRange{Start: lsp.LSPPos{Line: 5, Character: 0}, End: lsp.LSPPos{Line: 5, Character: 0}}, "\t"} // a line of the imported text
	f.SetResult("textDocument/codeAction", []map[string]any{{"title": "Organize Imports", "kind": "source.organizeImports",
		"edit": map[string]any{"documentChanges": []map[string]any{{"textDocument": map[string]any{"uri": lsp.PathToURI(path), "version": 1}, "edits": []textEdit{importEdit}}}}}})
	f.SetResult("textDocument/formatting", []textEdit{fmtEdit})

	rec := testkit.EditReq(mux, "POST", "format", url.Values{"path": {path}, "client": {a}, "v": {"6"}}, text, testkit.PlainUTF8)
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	var res formatResp
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Version != 6 || len(res.Steps) != 2 || res.Error != "" || res.Hash != lsp.ContentHash([]byte(formatted)) {
		t.Fatalf("format = %+v", res)
	}
	out := []byte(text)
	for _, step := range res.Steps {
		var err error
		if out, err = applyEdits(out, step); err != nil {
			t.Fatal(err)
		}
	}
	if string(out) != formatted {
		t.Errorf("applied steps give %q", out)
	}
	if out, err := applyEdits([]byte(text), res.Edits); err != nil || string(out) != formatted || len(res.Edits) != 2 {
		t.Errorf("applied edits give %q, %v (%d edits)", out, err, len(res.Edits))
	}
	// gopls formatted exactly the texts the steps apply to, then got the page's buffer back
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, text)
	f.Expect("textDocument/codeAction")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 3, imported)
	f.Expect("textDocument/formatting")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 4, "package a // older\n")
	f.Quiet()
	if !p.editing().has(a, path, 5) {
		t.Error("formatting replaced the page's buffer")
	}
}

// A buffer uploaded while a format runs waits, and is what gopls has afterwards.
func TestFormat_KeepsABufferUploadedMeanwhile(t *testing.T) {
	_, mux, root, p, f := newFakeEditProject(t, nil)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	a := editClient("A")
	release := f.HoldRequests("textDocument/codeAction")
	formatted := make(chan *httptest.ResponseRecorder)
	go func() {
		formatted <- testkit.EditReq(mux, "POST", "format", url.Values{"path": {path}, "client": {a}, "v": {"6"}}, "package a // 6\n", testkit.PlainUTF8)
	}()
	lsp.ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a // 6\n")
	f.Expect("textDocument/codeAction")
	uploaded := make(chan struct{})
	go func() {
		testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {a}, "v": {"7"}}, "package a // 7\n", testkit.PlainUTF8)
		close(uploaded)
	}()
	if !editWaitUntil(2*time.Second, func() bool { return p.editing().has(a, path, 7) }) {
		t.Fatal("the upload was not stored")
	}
	release()
	if rec := <-formatted; rec.Code != http.StatusOK {
		t.Fatalf("format: code = %d", rec.Code)
	}
	<-uploaded
	f.Expect("textDocument/formatting")
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a // 7\n")
	f.Quiet()
	if doc, _ := p.lsp.DocOf(path); doc.Owner != a || doc.Label != 7 {
		t.Errorf("gopls has %+v", doc)
	}
}

func TestFormat_LeavesCRLFAlone(t *testing.T) {
	_, mux, root, _, f := newFakeEditProject(t, nil)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\r\n")
	rec := testkit.EditReq(mux, "POST", "format", url.Values{"path": {path}, "v": {"2"}}, "package a\r\nfunc f() {\r\n}\r\n", testkit.PlainUTF8)
	var res formatResp
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil || rec.Code != http.StatusOK || len(res.Steps) != 0 || len(res.Edits) != 0 || !strings.Contains(res.Error, "CRLF") {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	f.Quiet()
}

func TestSemantic_RangesClampedToGoplsText(t *testing.T) {
	_, mux, root, _, f := newFakeEditProject(t, map[string]any{
		"textDocument/semanticTokens/range": map[string]any{"data": []int{2, 0, 4, 9, 0}},
		"textDocument/semanticTokens/full":  map[string]any{"data": []int{0, 0, 7, 9, 0}},
		"textDocument/inlayHint":            []any{},
	})
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n\n\n\n\n\n\n\n\n\n") // 10 lines
	a := editClient("A")
	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {a}, "v": {"2"}}, "package a\n\nvar x = 1", testkit.PlainUTF8) // 3 lines
	f.Expect("textDocument/didOpen")

	rec := testkit.EditReq(mux, "GET", "semantic", url.Values{"path": {path}, "client": {a}, "v": {"2"}, "start": {"1"}, "end": {"50"}}, "", "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"data":[2,0,4,9,0]`) {
		t.Fatalf("range: code = %d, body = %s", rec.Code, rec.Body)
	}
	if rng := f.Expect("textDocument/semanticTokens/range")["range"].(map[string]any); fmt.Sprint(rng) != "map[end:map[character:0 line:3] start:map[character:0 line:1]]" {
		t.Errorf("range sent = %v", rng)
	}
	if rec := testkit.EditReq(mux, "GET", "semantic", url.Values{"path": {path}, "client": {a}, "v": {"2"}}, "", ""); rec.Code != http.StatusOK {
		t.Errorf("full: code = %d", rec.Code)
	}
	f.Expect("textDocument/semanticTokens/full")
	for _, q := range []url.Values{{"start": {"5"}, "end": {"1"}}, {"start": {"-1"}, "end": {"3"}}, {"start": {"x"}, "end": {"3"}}} {
		q.Set("path", path)
		q.Set("client", a)
		q.Set("v", "2")
		if rec := testkit.EditReq(mux, "GET", "semantic", q, "", ""); rec.Code != http.StatusBadRequest {
			t.Errorf("%v: code = %d, want 400", q, rec.Code)
		}
	}

	// Hints span the lines of the text gopls has, which is shorter than the file here
	if rec := testkit.EditReq(mux, "GET", "hints", url.Values{"path": {path}, "client": {a}, "v": {"2"}}, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("hints: code = %d, body = %s", rec.Code, rec.Body)
	}
	if rng := f.Expect("textDocument/inlayHint")["range"].(map[string]any); fmt.Sprint(rng["end"]) != "map[character:0 line:3]" {
		t.Errorf("hints range = %v", rng)
	}
}

// ---- diagnostics ----

// editWaitDiagnostics long-polls /api/diagnostics until it returns path (or anything, for "").
func editWaitDiagnostics(t *testing.T, mux *http.ServeMux, since int64, epoch, path string) diagResult {
	t.Helper()
	q := url.Values{"since": {strconv.FormatInt(since, 10)}, "epoch": {epoch}, "wait": {"5"}}
	if path != "" {
		q.Set("path", path)
	}
	return editGetDiagnostics(t, mux, q)
}

func editGetDiagnostics(t *testing.T, mux *http.ServeMux, q url.Values) diagResult {
	t.Helper()
	rec := testkit.EditReq(mux, "GET", "diagnostics", q, "", "")
	var res diagResult
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s, %v", rec.Code, rec.Body, err)
	}
	return res
}

func TestDiagnostics_SinceAndWait(t *testing.T) {
	s, mux, _ := newEditServer(t)
	d := s.Projects["p"].editing().diags
	boom := []json.RawMessage{json.RawMessage(`{"message":"boom"}`)}
	d.put("/w/a.go", "", 0, "", "", boom)
	d.put("/w/b.go", "", 0, "", "", []json.RawMessage{})

	all := editWaitDiagnostics(t, mux, 0, "", "")
	if len(all.Files) != 1 || all.Files[0].Path != "/w/a.go" || all.Seq != 2 || all.Epoch == "" || all.Reset {
		t.Fatalf("first look = %+v", all)
	}

	start := time.Now()
	go func() {
		time.Sleep(50 * time.Millisecond)
		d.put("/w/b.go", "A", 3, "h", "A", boom)
	}()
	res := editWaitDiagnostics(t, mux, all.Seq, all.Epoch, "")
	if len(res.Files) != 1 || res.Files[0].Path != "/w/b.go" || res.Files[0].Version != 3 || res.Files[0].Client != "A" || res.Seq != 3 || time.Since(start) > 2*time.Second {
		t.Fatalf("long poll = %+v after %v", res, time.Since(start))
	}

	rec := testkit.EditReq(mux, "GET", "diagnostics", url.Values{"since": {"3"}, "epoch": {all.Epoch}}, "", "")
	if rec.Body.String() != `{"epoch":"`+all.Epoch+`","seq":3,"files":[]}`+"\n" {
		t.Errorf("nothing new = %s", rec.Body)
	}
	start = time.Now()
	if res := editGetDiagnostics(t, mux, url.Values{"since": {"3"}, "epoch": {all.Epoch}, "wait": {"1"}}); len(res.Files) != 0 || time.Since(start) < 900*time.Millisecond {
		t.Errorf("a wait without changes = %+v after %v", res, time.Since(start))
	}

	// A client from before a restart starts over
	if res := editWaitDiagnostics(t, mux, 3, "old", ""); !res.Reset || len(res.Files) != 2 {
		t.Errorf("other epoch = %+v", res)
	}

	// A stopped gopls clears what it reported
	d.clear()
	res = editWaitDiagnostics(t, mux, 3, all.Epoch, "")
	if len(res.Files) != 2 || len(res.Files[0].Diagnostics) != 0 || len(res.Files[1].Diagnostics) != 0 || res.Files[0].Diagnostics == nil {
		t.Errorf("after clear = %+v", res)
	}
	if res := editGetDiagnostics(t, mux, url.Values{"since": {"0"}}); len(res.Files) != 0 {
		t.Errorf("a new client after clear = %+v", res)
	}
}

// Only the running gopls's diagnostics count: a replaced or stopped one's are dropped, and its
// earlier ones cleared.
func TestDiagnostics_OnlyFromTheCurrentGopls(t *testing.T) {
	s, mux, root := newEditServer(t)
	st := s.Projects["p"].editing()
	file := filepath.Join(root, "x.go")
	publish := func(f *lsp.FakeLSP, msg string) {
		f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": lsp.PathToURI(file), "diagnostics": []map[string]any{{"range": lsp.LSPRange{}, "message": msg}}})
	}
	current := func() string {
		res := editGetDiagnostics(t, mux, url.Values{"since": {"0"}})
		if len(res.Files) == 0 {
			return ""
		}
		var d struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(res.Files[0].Diagnostics[0], &d)
		return d.Message
	}
	l1, f1 := lsp.NewFakeLSP(t, st.hooks(), nil)
	st.started(l1)
	publish(f1, "one")
	if !editWaitUntil(2*time.Second, func() bool { return current() == "one" }) {
		t.Fatal("no diagnostics from the gopls")
	}
	l2, f2 := lsp.NewFakeLSP(t, st.hooks(), nil)
	st.started(l2)
	if got := current(); got != "" {
		t.Errorf("after a new gopls started: %q", got)
	}
	publish(f1, "late")
	publish(f2, "two")
	if !editWaitUntil(2*time.Second, func() bool { return current() == "two" }) {
		t.Fatalf("diagnostics = %q", current())
	}
	l1.Stopped() // the old one exiting late changes nothing
	if got := current(); got != "two" {
		t.Errorf("after the old gopls exited: %q", got)
	}
	l2.Stopped()
	publish(f2, "dying")
	time.Sleep(50 * time.Millisecond)
	if got := current(); got != "" {
		t.Errorf("after the gopls stopped: %q", got)
	}
}

// A file's diagnostics depend on the other files, so they carry the client whose buffers gopls had
// when it computed them: a client skips diagnostics of another client's unsaved edits.
func TestDiagnostics_TaggedWithTheView(t *testing.T) {
	_, mux, root, p, f := newFakeEditProject(t, nil)
	pa, pb := filepath.Join(root, "a.go"), filepath.Join(root, "b.go")
	testkit.WriteFile(t, pa, "package a\n")
	testkit.WriteFile(t, pb, "package a\n")
	a, b := editClient("A"), editClient("B")
	publishB := func(msg string) {
		f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": lsp.PathToURI(pb), "diagnostics": []map[string]any{{"range": lsp.LSPRange{}, "message": msg}}})
	}
	entry := func(want string) diagFile {
		t.Helper()
		var got diagFile
		editWaitUntil(2*time.Second, func() bool {
			res := editGetDiagnostics(t, mux, url.Values{"since": {"0"}, "path": {pb}})
			if len(res.Files) == 1 && strings.Contains(string(res.Files[0].Diagnostics[0]), want) {
				got = res.Files[0]
				return true
			}
			return false
		})
		if got.Path == "" {
			t.Fatalf("no diagnostics %q", want)
		}
		return got
	}

	testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {pa}, "client": {a}, "v": {"3"}}, "package a // A's edit\n", testkit.PlainUTF8)
	f.Expect("textDocument/didOpen")
	publishB("under A's edit")
	if e := entry("under A's edit"); e.View != a || e.Client != "" || e.Version != 0 {
		t.Errorf("b.go under A's view: %+v", e)
	}
	// B shows the disk: gopls gets a.go from the disk back, and what follows is the disk's (b.go stays
	// unopened, so its diagnostics come without a version)
	if rec := testkit.EditReq(mux, "GET", "hover", url.Values{"path": {pa}, "line": {"0"}, "char": {"0"}, "client": {b}}, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("code = %d", rec.Code)
	}
	lsp.ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a\n")
	f.Expect("textDocument/hover")
	publishB("on the disk")
	if e := entry("on the disk"); e.View != "" {
		t.Errorf("b.go under B's view (no buffers): %+v", e)
	}
	if !p.editing().has(a, pa, 3) {
		t.Error("A lost its buffer")
	}
}

// A diagnostics poll keeps buffers alive: the polling client's when it names itself, else those of
// the paths it touches, whoever's they are.
func TestDiagnostics_PollKeepsBuffersAlive(t *testing.T) {
	s, mux, root := newEditServer(t)
	st := s.Projects["p"].editing()
	pa, pb := filepath.Join(root, "a.go"), filepath.Join(root, "b.go")
	a, b := editClient("A"), editClient("B")
	st.setBuffer(a, pa, 1, []byte("package a // A\n"))
	st.setBuffer(b, pb, 1, []byte("package a // B\n"))
	idle := func(clients ...string) {
		for _, c := range clients {
			noteClient(c)
			v, _ := clientsSeen.Load(c)
			v.(*atomic.Int64).Store(time.Now().Add(-bufferIdleLimit - time.Minute).UnixNano())
		}
	}

	idle(a, b)
	editGetDiagnostics(t, mux, url.Values{"touch": {pa}})
	st.expire(time.Now())
	if !st.has(a, pa, 1) || st.has(b, pb, 1) {
		t.Errorf("touch=a.go: A's kept %v (want true), B's kept %v (want false)", st.has(a, pa, 1), st.has(b, pb, 1))
	}

	st.setBuffer(b, pb, 1, []byte("package a // B\n"))
	idle(a, b)
	editGetDiagnostics(t, mux, url.Values{"client": {b}, "touch": {pa}}) // a named client touches only its own
	st.expire(time.Now())
	if st.has(a, pa, 1) || !st.has(b, pb, 1) {
		t.Errorf("client=B: A's kept %v (want false), B's kept %v (want true)", st.has(a, pa, 1), st.has(b, pb, 1))
	}
}

// A gopls that starts while clients have buffers (after a crash, the idle reaper or max_gopls) gets
// the view's buffers once it is initialized, before any request reaches it.
func TestEditState_GivesANewGoplsTheView(t *testing.T) {
	s, _, root := newEditServer(t)
	st := s.Projects["p"].editing()
	a, b := editClient("A"), editClient("B")
	noteClient(a)
	noteClient(b)
	pa, pb, notes := filepath.Join(root, "a.go"), filepath.Join(root, "b.go"), filepath.Join(root, "notes.md")
	testkit.WriteFile(t, pa, "package a\n")
	st.setBuffer(a, pa, 2, []byte("package a // unsaved\n"))
	st.setBuffer(a, notes, 1, []byte("# unsaved\n"))
	st.setBuffer(b, pb, 1, []byte("package a // B\n"))
	st.setView(a)

	// Without a request: once initialized
	l, f := lsp.NewFakeLSP(t, st.hooks(), nil)
	st.started(l)
	lsp.ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a // unsaved\n")
	f.Quiet()

	// A request reaching a gopls first still finds the view there: it waits for it (the race a
	// restart used to lose, answering from the disk)
	l2, f2 := lsp.NewFakeLSP(t, st.hooks(), map[string]any{"textDocument/hover": map[string]any{"contents": map[string]string{"value": "doc"}}})
	if err := l2.Call(t.Context(), pa, "textDocument/hover", textDocPos(pa, 0, 0), nil); err != nil {
		t.Fatal(err)
	}
	lsp.ExpectLSPDoc(t, f2, "textDocument/didOpen", 1, "package a // unsaved\n")
	f2.Expect("textDocument/hover")
	f2.Quiet()
}
