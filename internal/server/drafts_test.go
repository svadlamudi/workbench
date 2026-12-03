package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/lsp"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// newDraftServer is newEditServer with a config file, whose directory keeps the drafts.
func newDraftServer(t *testing.T) (*Server, *http.ServeMux, string) {
	t.Helper()
	root := t.TempDir()
	s := &Server{Cfg: &configpkg.Config{Listen: "127.0.0.1:7878", Path: filepath.Join(t.TempDir(), "config.json")}, Projects: map[string]*Project{}}
	s.Projects["p"] = NewProject(&configpkg.ProjectConfig{ID: "p", Name: "p", Path: root}, s)
	mux := http.NewServeMux()
	s.Routes(mux, http.NotFoundHandler())
	return s, mux, root
}

func draftsDir(s *Server) string {
	return filepath.Join(filepath.Dir(s.Cfg.Path), "drafts")
}

func draftPut(mux *http.ServeMux, path, base, client, text string) *httptest.ResponseRecorder {
	return testkit.EditReq(mux, "PUT", "drafts", url.Values{"path": {path}, "base": {base}, "client": {client}}, text, testkit.PlainUTF8)
}

func draftDelete(t *testing.T, mux *http.ServeMux, client string, paths ...string) bool {
	t.Helper()
	q := url.Values{"path": paths}
	if client != "" {
		q.Set("client", client)
	}
	rec := testkit.EditReq(mux, "DELETE", "drafts", q, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/drafts: code = %d, body = %s", rec.Code, rec.Body)
	}
	var res struct{ OK bool }
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	return res.OK
}

func draftListOf(t *testing.T, mux *http.ServeMux, project string) []draftInfo {
	t.Helper()
	rec := testkit.EditReq(mux, "GET", "drafts", url.Values{"project": {project}}, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/drafts: code = %d, body = %s", rec.Code, rec.Body)
	}
	var list []draftInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	return list
}

// draftTextOf returns a draft with its text, and the answer's code.
func draftTextOf(t *testing.T, mux *http.ServeMux, path string) (draftInfo, int) {
	t.Helper()
	rec := testkit.EditReq(mux, "GET", "drafts/text", url.Values{"path": {path}}, "", "")
	var d draftInfo
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &d); err != nil {
			t.Fatal(err)
		}
	}
	return d, rec.Code
}

func TestDrafts_PutListTextDelete(t *testing.T) {
	_, mux, root := newDraftServer(t)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	base := lsp.ContentHash([]byte("package a\n"))
	a, b := editClient("a"), editClient("b")

	rec := draftPut(mux, path, base, a, "package a // edited\n")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT: code = %d, body = %s", rec.Code, rec.Body)
	}
	var put draftInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &put); err != nil {
		t.Fatal(err)
	}
	if put.Path != path || put.Base != base || put.Client != a || put.Size != len("package a // edited\n") || !put.Live || put.Text != nil || put.Updated.IsZero() {
		t.Errorf("PUT answered %+v", put)
	}
	if got := testkit.ReadText(t, path); got != "package a\n" {
		t.Errorf("the file changed: %q", got)
	}
	if list := draftListOf(t, mux, "p"); len(list) != 1 || list[0].Path != path || list[0].Client != a || list[0].Base != base || list[0].Text != nil {
		t.Fatalf("list = %+v", list)
	}
	d, code := draftTextOf(t, mux, path)
	if code != http.StatusOK || d.Text == nil || *d.Text != "package a // edited\n" || d.Base != base || d.Client != a {
		t.Fatalf("text: code %d, %+v", code, d)
	}

	// A delete of another client leaves the draft; the writer's removes it
	if draftDelete(t, mux, b, path) {
		t.Error("another client's delete removed the draft")
	}
	if len(draftListOf(t, mux, "p")) != 1 {
		t.Fatal("the draft went")
	}
	if !draftDelete(t, mux, a, path) {
		t.Error("the writer's delete removed nothing")
	}
	if list := draftListOf(t, mux, "p"); len(list) != 0 {
		t.Errorf("list after delete = %+v", list)
	}
	if _, code := draftTextOf(t, mux, path); code != http.StatusNotFound {
		t.Errorf("text after delete: code = %d, want 404", code)
	}

	// A delete naming no client removes whichever draft there is, several paths at once
	other := filepath.Join(root, "b.go")
	testkit.WriteFile(t, other, "package a\n")
	for _, p := range []string{path, other} {
		if rec := draftPut(mux, p, base, b, "x"); rec.Code != http.StatusOK {
			t.Fatalf("PUT %s: code = %d", p, rec.Code)
		}
	}
	if !draftDelete(t, mux, "", path, other) || len(draftListOf(t, mux, "p")) != 0 {
		t.Error("a delete naming no client kept drafts")
	}
	if draftDelete(t, mux, "", path) {
		t.Error("deleting no draft said ok")
	}
}

func TestDrafts_LastWriterWins(t *testing.T) {
	_, mux, root := newDraftServer(t)
	path := filepath.Join(root, "a.txt")
	testkit.WriteFile(t, path, "one\n")
	base := lsp.ContentHash([]byte("one\n"))
	a, b := editClient("a"), editClient("b")
	for _, w := range []struct{ client, text string }{{a, "from a\n"}, {b, "from b\n"}} {
		if rec := draftPut(mux, path, base, w.client, w.text); rec.Code != http.StatusOK {
			t.Fatalf("PUT by %s: code = %d, body = %s", w.client, rec.Code, rec.Body)
		}
	}
	d, _ := draftTextOf(t, mux, path)
	if d.Client != b || d.Text == nil || *d.Text != "from b\n" {
		t.Errorf("draft = %+v", d)
	}
	if list := draftListOf(t, mux, "p"); len(list) != 1 {
		t.Errorf("one path, one draft: %+v", list)
	}
	if draftDelete(t, mux, a, path) {
		t.Error("the overwritten client's delete removed the newer draft")
	}
}

// The draft routes take what PUT /api/file takes: a text body of at most 8 MiB, the parameters in
// the URL.
func TestDrafts_Limits(t *testing.T) {
	s, mux, root := newDraftServer(t)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	base := lsp.ContentHash([]byte("package a\n"))
	c := editClient("c")
	ok := url.Values{"path": {path}, "base": {base}, "client": {c}}
	with := func(k, v string) url.Values {
		q := url.Values{}
		for key, vals := range ok {
			q[key] = append([]string(nil), vals...)
		}
		q.Set(k, v)
		return q
	}
	for _, tc := range []struct {
		name        string
		q           url.Values
		body, ctype string
		want        int
	}{
		{"form body", ok, "package b\n", "application/x-www-form-urlencoded", http.StatusUnsupportedMediaType},
		{"json body", ok, `"package b"`, "application/json", http.StatusUnsupportedMediaType},
		{"latin-1", ok, "x", "text/plain; charset=iso-8859-1", http.StatusUnsupportedMediaType},
		{"too large", ok, strings.Repeat("x", git.MaxFileSize+1), testkit.PlainUTF8, http.StatusRequestEntityTooLarge},
		{"not utf-8", ok, "\xff\xfe\xfd", testkit.PlainUTF8, http.StatusBadRequest},
		{"missing base", with("base", ""), "x", testkit.PlainUTF8, http.StatusBadRequest},
		{"bad base", with("base", "abc"), "x", testkit.PlainUTF8, http.StatusBadRequest},
		{"bad client", with("client", "no spaces"), "x", testkit.PlainUTF8, http.StatusBadRequest},
		{"unknown project", with("project", "nope"), "x", testkit.PlainUTF8, http.StatusBadRequest},
	} {
		if rec := testkit.EditReq(mux, "PUT", "drafts", tc.q, tc.body, tc.ctype); rec.Code != tc.want {
			t.Errorf("%s: code = %d, want %d (%s)", tc.name, rec.Code, tc.want, strings.TrimSpace(rec.Body.String()))
		}
	}
	if ents, _ := os.ReadDir(draftsDir(s)); len(ents) != 0 {
		t.Errorf("refused drafts left files: %v", ents)
	}

	// The largest body PUT /api/file takes, and a draft of a file still to be created (base new)
	if rec := draftPut(mux, path, base, c, strings.Repeat("y", git.MaxFileSize)); rec.Code != http.StatusOK {
		t.Errorf("8 MiB: code = %d, body = %s", rec.Code, rec.Body)
	}
	if rec := draftPut(mux, filepath.Join(root, "new.go"), "new", c, "package a\n"); rec.Code != http.StatusOK {
		t.Errorf("new file: code = %d, body = %s", rec.Code, rec.Body)
	}
	if list := draftListOf(t, mux, "p"); len(list) != 2 || list[0].Size != git.MaxFileSize || list[1].Base != "new" {
		t.Errorf("list = %+v", list)
	}
	for _, q := range []url.Values{{"path": {"rel.go"}}, {}} {
		if rec := testkit.EditReq(mux, "GET", "drafts/text", q, "", ""); rec.Code != http.StatusBadRequest {
			t.Errorf("GET text %v: code = %d, want 400", q, rec.Code)
		}
		if rec := testkit.EditReq(mux, "DELETE", "drafts", q, "", ""); rec.Code != http.StatusBadRequest {
			t.Errorf("DELETE %v: code = %d, want 400", q, rec.Code)
		}
	}
	if rec := testkit.EditReq(mux, "DELETE", "drafts", url.Values{"path": {path}, "client": {"no spaces"}}, "", ""); rec.Code != http.StatusBadRequest {
		t.Errorf("DELETE with a bad client: code = %d, want 400", rec.Code)
	}
	if rec := testkit.EditReq(mux, "GET", "drafts", url.Values{"project": {"nope"}}, "", ""); rec.Code != http.StatusBadRequest {
		t.Errorf("GET list of an unknown project: code = %d, want 400", rec.Code)
	}
}

// A draft is refused wherever a save would be: outside the project, in .git, GOROOT or the module
// cache, through a symlink leading out.
func TestDrafts_PathChecks(t *testing.T) {
	s, mux, root := newDraftServer(t)
	goroot, modcache := filepath.Join(root, "goroot"), filepath.Join(root, "modcache")
	testkit.WriteFile(t, filepath.Join(goroot, "src", "fmt", "print.go"), "package fmt\n")
	testkit.WriteFile(t, filepath.Join(modcache, "example.com", "m@v1", "m.go"), "package m\n")
	testkit.WriteFile(t, filepath.Join(root, ".git", "config"), "[core]\n")
	outside := filepath.Join(t.TempDir(), "x.go")
	testkit.WriteFile(t, outside, "package x\n")
	if err := os.Symlink(outside, filepath.Join(root, "link.go")); err != nil {
		t.Fatal(err)
	}
	s.ReadRoots = []string{goroot, modcache}
	c := editClient("c")
	for _, path := range []string{
		"rel.go",
		outside,
		filepath.Join(root, ".git", "config"),
		filepath.Join(root, ".GIT", "hooks", "pre-commit"),
		filepath.Join(goroot, "src", "fmt", "print.go"),
		filepath.Join(modcache, "example.com", "m@v1", "m.go"),
		filepath.Join(root, "link.go"),
		filepath.Join(root, "missing-dir", "a.go"),
	} {
		if rec := draftPut(mux, path, "new", c, "x"); rec.Code != http.StatusForbidden {
			t.Errorf("%s: code = %d, want 403 (%s)", path, rec.Code, strings.TrimSpace(rec.Body.String()))
		}
	}
	if list := draftListOf(t, mux, "p"); len(list) != 0 {
		t.Errorf("refused paths have drafts: %+v", list)
	}
}

// Each draft is one file, replaced as a whole, which a restarted Workbench reads back; what is
// not a whole draft is removed.
func TestDrafts_AtomicFilesAndRestart(t *testing.T) {
	s, mux, root := newDraftServer(t)
	a, b := filepath.Join(root, "a.go"), filepath.Join(root, "sub", "b.md")
	testkit.WriteFile(t, a, "package a\n")
	testkit.WriteFile(t, b, "# b\n")
	c := editClient("c")
	for i, text := range []string{"package a // 1\n", "package a // 2\n"} {
		if rec := draftPut(mux, a, lsp.ContentHash([]byte("package a\n")), c, text); rec.Code != http.StatusOK {
			t.Fatalf("PUT %d: code = %d", i, rec.Code)
		}
	}
	if rec := draftPut(mux, b, "new", c, "# b\nwith a line\n"); rec.Code != http.StatusOK {
		t.Fatalf("PUT b: code = %d", rec.Code)
	}
	dir := draftsDir(s)
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(ents) != 2 {
		t.Fatalf("drafts dir holds %v, want two drafts", ents)
	}
	for _, e := range ents {
		if !regexp.MustCompile(`^[0-9a-f]{64}\.draft$`).MatchString(e.Name()) {
			t.Errorf("unexpected file %s", e.Name())
		}
		if fi, _ := e.Info(); fi.Mode().Perm() != 0o600 {
			t.Errorf("%s: mode %v, want 0600", e.Name(), fi.Mode().Perm())
		}
	}
	data, err := os.ReadFile(filepath.Join(dir, draftKey("p", a)+draftExt))
	if err != nil {
		t.Fatal(err)
	}
	line, text, _ := bytes.Cut(data, []byte("\n"))
	var m DraftMeta
	if err := json.Unmarshal(line, &m); err != nil || m.Project != "p" || m.Path != a || m.Client != c || m.Size != len(text) || string(text) != "package a // 2\n" {
		t.Errorf("draft file: header %s (%v), text %q", line, err, text)
	}

	// What a crash or a bad disk leaves behind: a temporary file, a torn draft, garbage, a header
	// naming another file. Files that are no drafts stay.
	torn := filepath.Join(dir, draftKey("p", b)+draftExt)
	tornData, _ := os.ReadFile(torn)
	if err := os.WriteFile(torn, tornData[:len(tornData)-3], 0o600); err != nil {
		t.Fatal(err)
	}
	garbage := filepath.Join(dir, strings.Repeat("ab", 32)+draftExt)
	misnamed := filepath.Join(dir, strings.Repeat("cd", 32)+draftExt)
	temp := filepath.Join(dir, "."+draftKey("p", a)+draftExt+".123.cbsave")
	notes := filepath.Join(dir, "notes.txt")
	for path, content := range map[string]string{garbage: "not json\n", misnamed: string(data), temp: "half", notes: "mine"} {
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	st := NewDraftStore(dir)
	list := st.list("p")
	if len(list) != 1 || list[0].Path != a {
		t.Fatalf("restarted store lists %+v, want a's draft only", list)
	}
	if _, txt, err := st.text("p", a); err != nil || string(txt) != "package a // 2\n" {
		t.Errorf("restarted store's text: %q, %v", txt, err)
	}
	for _, gone := range []string{torn, garbage, misnamed, temp} {
		if _, err := os.Stat(gone); !os.IsNotExist(err) {
			t.Errorf("%s was kept", filepath.Base(gone))
		}
	}
	if _, err := os.Stat(notes); err != nil {
		t.Errorf("a file that is no draft went: %v", err)
	}
}

func TestDraftStore_PrunesTheOldest(t *testing.T) {
	clock := time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)
	tick := func() time.Time { clock = clock.Add(time.Second); return clock }
	put := func(st *draftStore, name, text string) {
		t.Helper()
		if err := st.Put(DraftMeta{Project: "p", Path: "/w/" + name, Base: "new", Client: "c", Updated: tick(), Size: len(text)}, []byte(text)); err != nil {
			t.Fatal(err)
		}
	}
	paths := func(st *draftStore) string {
		var out []string
		for _, m := range st.list("p") {
			out = append(out, filepath.Base(m.Path))
		}
		return strings.Join(out, ",")
	}

	dir := t.TempDir()
	st := NewDraftStore(dir)
	st.maxCount = 3
	for i := 1; i <= 5; i++ {
		put(st, fmt.Sprintf("f%d", i), "x")
	}
	if got := paths(st); got != "f3,f4,f5" {
		t.Errorf("by count: kept %s, want f3,f4,f5", got)
	}
	// Writing an old draft again makes it the newest
	put(st, "f3", "x")
	put(st, "f6", "x")
	if got := paths(st); got != "f3,f5,f6" {
		t.Errorf("after rewriting f3: kept %s, want f3,f5,f6", got)
	}
	if ents, _ := os.ReadDir(dir); len(ents) != 3 {
		t.Errorf("pruned drafts left files: %d files", len(ents))
	}

	st = NewDraftStore(t.TempDir())
	st.maxTotal = 10
	put(st, "a", "aaaa")
	put(st, "b", "bbbb")
	put(st, "c", "cccc")
	if got := paths(st); got != "b,c" {
		t.Errorf("by size: kept %s, want b,c", got)
	}
	// One draft bigger than the cap is kept: it is the one just written
	put(st, "d", strings.Repeat("d", 20))
	if got := paths(st); got != "d" {
		t.Errorf("a big draft: kept %s, want d", got)
	}
}

// The routes write Workbench's state, so they refuse cross-origin requests themselves too, as the
// server's handler does; reading needs CORS, which is never allowed.
func TestDrafts_OriginChecks(t *testing.T) {
	_, mux, root := newDraftServer(t)
	path := filepath.Join(root, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	c := editClient("c")
	send := func(method, api string, q url.Values, body, site string) int {
		if !q.Has("project") {
			q.Set("project", "p")
		}
		req := httptest.NewRequest(method, "/api/"+api+"?"+q.Encode(), strings.NewReader(body))
		req.Header.Set("Content-Type", testkit.PlainUTF8)
		if site != "" {
			req.Header.Set("Sec-Fetch-Site", site)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec.Code
	}
	put := url.Values{"path": {path}, "base": {"new"}, "client": {c}}
	for _, site := range []string{"cross-site", "same-site"} {
		if code := send("PUT", "drafts", put, "x", site); code != http.StatusForbidden {
			t.Errorf("PUT %s: code = %d, want 403", site, code)
		}
	}
	if list := draftListOf(t, mux, "p"); len(list) != 0 {
		t.Fatalf("a cross-origin PUT left a draft: %+v", list)
	}
	if code := send("PUT", "drafts", put, "x", "same-origin"); code != http.StatusOK {
		t.Fatalf("PUT same-origin: code = %d", code)
	}
	if code := send("DELETE", "drafts", url.Values{"path": {path}}, "", "cross-site"); code != http.StatusForbidden {
		t.Errorf("DELETE cross-site: code = %d, want 403", code)
	}
	if code := send("GET", "drafts", url.Values{}, "", "cross-site"); code != http.StatusOK {
		t.Errorf("GET cross-site: code = %d, want 200", code)
	}
	if list := draftListOf(t, mux, "p"); len(list) != 1 {
		t.Errorf("a cross-origin DELETE removed the draft: %+v", list)
	}
}

// Drafts exist where editing does (a loopback listen, or allow_remote_terminals), on a server with
// a config file.
func TestDrafts_OnlyWhereEditingIs(t *testing.T) {
	for _, tc := range []struct {
		cfg  *configpkg.Config
		want int
	}{
		{&configpkg.Config{}, http.StatusMethodNotAllowed},
		{&configpkg.Config{Listen: "0.0.0.0:7878"}, http.StatusMethodNotAllowed},
		{&configpkg.Config{Listen: "127.0.0.1:7878"}, http.StatusMethodNotAllowed}, // no config file
		{&configpkg.Config{Listen: "0.0.0.0:7878", AllowRemoteTerminals: true}, http.StatusOK},
		{&configpkg.Config{Listen: "localhost:7878"}, http.StatusOK},
	} {
		root, cfgDir := t.TempDir(), t.TempDir()
		if tc.cfg.Listen != "127.0.0.1:7878" {
			tc.cfg.Path = filepath.Join(cfgDir, "config.json")
		}
		s := &Server{Cfg: tc.cfg, Projects: map[string]*Project{}}
		s.Projects["p"] = NewProject(&configpkg.ProjectConfig{ID: "p", Name: "p", Path: root}, s)
		mux := http.NewServeMux()
		s.Routes(mux, http.NotFoundHandler())
		path := filepath.Join(root, "a.go")
		testkit.WriteFile(t, path, "package a\n")
		if rec := draftPut(mux, path, "new", "c", "x"); rec.Code != tc.want {
			t.Errorf("listen %q remote %v config %q: code = %d, want %d", tc.cfg.Listen, tc.cfg.AllowRemoteTerminals, tc.cfg.Path, rec.Code, tc.want)
		}
		if tc.want != http.StatusOK {
			if rec := testkit.EditReq(mux, "GET", "drafts", url.Values{}, "", ""); rec.Code != http.StatusNotFound {
				t.Errorf("listen %q: GET /api/drafts code = %d, want 404 (the static files)", tc.cfg.Listen, rec.Code)
			}
			if _, err := os.Stat(filepath.Join(cfgDir, "drafts")); !os.IsNotExist(err) {
				t.Errorf("listen %q: a drafts dir was made", tc.cfg.Listen)
			}
		}
	}
}

// live tells a draft of a page that is still open from one a page left behind.
func TestDrafts_Live(t *testing.T) {
	_, mux, root := newDraftServer(t)
	a, b := filepath.Join(root, "a.go"), filepath.Join(root, "b.go")
	testkit.WriteFile(t, a, "package a\n")
	testkit.WriteFile(t, b, "package a\n")
	c := editClient("c")
	if rec := draftPut(mux, a, "new", c, "x"); rec.Code != http.StatusOK {
		t.Fatal(rec.Body)
	}
	if rec := draftPut(mux, b, "new", "", "y"); rec.Code != http.StatusOK {
		t.Fatal(rec.Body)
	}
	live := func() map[string]bool {
		res := map[string]bool{}
		for _, d := range draftListOf(t, mux, "p") {
			res[filepath.Base(d.Path)] = d.Live
		}
		return res
	}
	if got := live(); !got["a.go"] || got["b.go"] {
		t.Errorf("live = %v, want a.go live (its client wrote it just now), b.go not (no client)", got)
	}
	v, _ := clientsSeen.Load(c)
	v.(*atomic.Int64).Store(time.Now().Add(-draftLiveFor - time.Second).UnixNano())
	if got := live(); got["a.go"] {
		t.Errorf("live = %v after the client went quiet", got)
	}
}

// A project lists its own drafts: not those of another project, nor one outside its directory (of a
// project id since given to another directory).
func TestDrafts_ListLeavesOutOtherProjects(t *testing.T) {
	s, mux, root := newDraftServer(t)
	otherRoot := t.TempDir()
	s.Projects["q"] = NewProject(&configpkg.ProjectConfig{ID: "q", Name: "q", Path: otherRoot}, s)
	stale := DraftMeta{Project: "p", Path: "/elsewhere/x.go", Base: "new", Client: "c", Updated: time.Now(), Size: 1}
	header, _ := json.Marshal(stale)
	testkit.WriteFile(t, filepath.Join(draftsDir(s), draftKey("p", stale.Path)+draftExt), string(header)+"\nx")

	mine, theirs := filepath.Join(root, "a.go"), filepath.Join(otherRoot, "a.go")
	testkit.WriteFile(t, mine, "package a\n")
	testkit.WriteFile(t, theirs, "package a\n")
	c := editClient("c")
	if rec := draftPut(mux, mine, "new", c, "mine"); rec.Code != http.StatusOK {
		t.Fatal(rec.Body)
	}
	if rec := testkit.EditReq(mux, "PUT", "drafts", url.Values{"project": {"q"}, "path": {theirs}, "base": {"new"}, "client": {c}}, "theirs", testkit.PlainUTF8); rec.Code != http.StatusOK {
		t.Fatal(rec.Body)
	}
	if list := draftListOf(t, mux, "p"); len(list) != 1 || list[0].Path != mine {
		t.Errorf("p lists %+v", list)
	}
	if list := draftListOf(t, mux, "q"); len(list) != 1 || list[0].Path != theirs {
		t.Errorf("q lists %+v", list)
	}
	// Keyed by project and path: the same path in another project is another draft
	if d, code := draftTextOf(t, mux, theirs); code != http.StatusNotFound {
		t.Errorf("p's draft of q's file: code %d, %+v", code, d)
	}
}

// A workspace's draft of a document of docs_dir, which it edits as one of its own files, is listed
// with its drafts, so that a crash loses none of a plan's edits.
func TestDrafts_ListSharedDocs(t *testing.T) {
	s, mux, root := newDraftServer(t)
	docsDir := t.TempDir()
	s.Cfg.DocsDir = docsDir
	mine, plan := filepath.Join(root, "a.go"), filepath.Join(docsDir, "DEMO-7-plan.md")
	testkit.WriteFile(t, mine, "package a\n")
	testkit.WriteFile(t, plan, "# Plan\n")
	c := editClient("c")
	for path, text := range map[string]string{mine: "package a // edited", plan: "# Plan, edited"} {
		if rec := draftPut(mux, path, "new", c, text); rec.Code != http.StatusOK {
			t.Fatalf("%s: code %d, body %s", path, rec.Code, rec.Body)
		}
	}
	listed := map[string]bool{}
	for _, d := range draftListOf(t, mux, "p") {
		listed[d.Path] = true
	}
	if len(listed) != 2 || !listed[mine] || !listed[plan] {
		t.Errorf("p lists %v, want %s and %s", listed, mine, plan)
	}
	if d, code := draftTextOf(t, mux, plan); code != http.StatusOK || d.Text == nil || *d.Text != "# Plan, edited" {
		t.Errorf("the plan's draft: code %d, %+v", code, d)
	}
}
