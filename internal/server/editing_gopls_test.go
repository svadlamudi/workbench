package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/lsp"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// These tests drive a real gopls through Workbench's API, on throwaway Go modules. They are skipped
// with -short or when gopls is not installed.

const (
	goplsA = "package m\n\n// Answer is the answer.\nfunc Answer() int { return 42 }\n"
	goplsB = "package m\n\nfunc useAnswer() int { return Answer() }\n"
	// goplsShifted is a.go with three lines typed above Answer, which moves from line 3 to line 6
	goplsShifted = "package m\n\n\n\n\n// Answer is the answer.\nfunc Answer() int { return 42 }\n"
)

// goplsModule makes a throwaway module of files (paths relative to its root) and a server listening
// on loopback, so it edits, with a project on the module. The project and its gopls stop when the
// test ends.
func goplsModule(t *testing.T, files map[string]string) (*http.ServeMux, string, *Project) {
	t.Helper()
	if testing.Short() {
		t.Skip("starts gopls")
	}
	if _, err := exec.LookPath("gopls"); err != nil {
		if _, err := os.Stat(filepath.Join(os.Getenv("HOME"), "go", "bin", "gopls")); err != nil {
			t.Skip("gopls is not installed")
		}
	}
	// Nothing to download, and no go.work or flags from around the temporary directory
	t.Setenv("GOPROXY", "off")
	t.Setenv("GOWORK", "off")
	t.Setenv("GOFLAGS", "")
	t.Setenv("GOTOOLCHAIN", "local")
	root, err := filepath.EvalSymlinks(t.TempDir()) // macOS's temporary directories are behind a symlink
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(root, "go.mod"), "module example.com/m\n\ngo 1.25\n")
	for name, content := range files {
		testkit.WriteFile(t, filepath.Join(root, name), content)
	}
	s := &Server{Cfg: &configpkg.Config{Listen: "127.0.0.1:7878"}, Projects: map[string]*Project{}}
	p := NewProject(&configpkg.ProjectConfig{ID: "p", Name: "p", Path: root}, s)
	s.Projects["p"] = p
	mux := http.NewServeMux()
	s.Routes(mux, http.NotFoundHandler())
	t.Cleanup(func() {
		l := p.goplsIfRunning()
		p.Stop()
		waitGoplsExit(t, l)
	})
	return mux, root, p
}

// waitGoplsExit waits for a stopping gopls to exit, and kills it if it takes too long.
func waitGoplsExit(t *testing.T, l *lsp.LSPClient) {
	if l == nil {
		return
	}
	select {
	case <-l.Dead:
	case <-time.After(15 * time.Second):
		t.Log("gopls did not exit; killing it")
		_ = l.Cmd.Process.Kill()
		<-l.Dead
	}
}

func goplsUpload(t *testing.T, mux *http.ServeMux, path, client string, v int, text string) {
	t.Helper()
	rec := testkit.EditReq(mux, "POST", "buffer", url.Values{"path": {path}, "client": {client}, "v": {strconv.Itoa(v)}}, text, testkit.PlainUTF8)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"kept":true`) {
		t.Fatalf("POST /api/buffer: code = %d, body = %s", rec.Code, rec.Body)
	}
}

// answerLine asks where the Answer that b.go calls is declared, as client sees the files, and
// returns its line in a.go.
func answerLine(t *testing.T, mux *http.ServeMux, root, client string) int {
	t.Helper()
	line := strings.Split(goplsB, "\n")[2]
	char := strings.Index(line, "return Answer") + len("return ")
	q := url.Values{"path": {filepath.Join(root, "b.go")}, "line": {"2"}, "char": {strconv.Itoa(char)}, "client": {client}}
	rec := testkit.EditReq(mux, "GET", "definition", q, "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/definition: code = %d, body = %s", rec.Code, rec.Body)
	}
	var locs []locOut
	if err := json.Unmarshal(rec.Body.Bytes(), &locs); err != nil {
		t.Fatal(err)
	}
	if len(locs) != 1 || locs[0].Path != filepath.Join(root, "a.go") {
		t.Fatalf("definition of Answer: %+v", locs)
	}
	return locs[0].Line
}

// Unsaved buffers reach gopls per client: each client's answers come from its own text, a request
// at a version Workbench doesn't hold is refused, and a closed buffer leaves gopls at once, so even
// a query from another file sees the disk again.
func TestGopls_BuffersPerClient(t *testing.T) {
	mux, root, _ := goplsModule(t, map[string]string{"a.go": goplsA, "b.go": goplsB})
	pa := filepath.Join(root, "a.go")
	a, b := editClient("A"), editClient("B")
	if got := answerLine(t, mux, root, a); got != 3 {
		t.Fatalf("on disk: Answer at line %d, want 3", got)
	}
	goplsUpload(t, mux, pa, a, 2, goplsShifted)
	for _, step := range []struct {
		client string
		want   int
	}{{a, 6}, {b, 3}, {a, 6}} {
		if got := answerLine(t, mux, root, step.client); got != step.want {
			t.Errorf("client %s: Answer at line %d, want %d", step.client, got, step.want)
		}
	}

	hover := func(v string) *httptest.ResponseRecorder {
		return testkit.EditReq(mux, "GET", "hover", url.Values{"path": {pa}, "line": {"6"}, "char": {"6"}, "client": {a}, "v": {v}}, "", "")
	}
	if rec := hover("2"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Answer is the answer") {
		t.Errorf("hover at the buffer's version: code = %d, body = %s", rec.Code, rec.Body)
	}
	if rec := hover("3"); rec.Code != http.StatusConflict {
		t.Errorf("hover at a version Workbench doesn't hold: code = %d, want 409", rec.Code)
	}

	if rec := testkit.EditReq(mux, "DELETE", "buffer", url.Values{"path": {pa}, "client": {a}}, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/buffer: code = %d", rec.Code)
	}
	if got := answerLine(t, mux, root, a); got != 3 {
		t.Errorf("after closing the buffer: Answer at line %d, want 3", got)
	}
}

// A gopls started again (after a crash, the idle reaper or max_gopls) has the buffers before it
// answers anything: the first answer after a restart comes from the client's text.
func TestGopls_RestartKeepsBuffers(t *testing.T) {
	mux, root, p := goplsModule(t, map[string]string{"a.go": goplsA, "b.go": goplsB})
	a := editClient("A")
	goplsUpload(t, mux, filepath.Join(root, "a.go"), a, 2, goplsShifted)
	if got := answerLine(t, mux, root, a); got != 6 {
		t.Fatalf("Answer at line %d, want 6", got)
	}
	for i := range 3 {
		old := p.goplsIfRunning()
		p.stopGopls()
		waitGoplsExit(t, old)
		if got := answerLine(t, mux, root, a); got != 6 {
			t.Fatalf("restart %d: Answer at line %d, want the buffer's 6", i+1, got)
		}
	}
}

// diagPoller follows /api/diagnostics as a page does, keeping the latest entry of each file.
type diagPoller struct {
	t      *testing.T
	mux    *http.ServeMux
	client string
	seq    int64
	epoch  string
	files  map[string]diagFile
}

func newDiagPoller(t *testing.T, mux *http.ServeMux, client string) *diagPoller {
	d := &diagPoller{t: t, mux: mux, client: client, files: map[string]diagFile{}}
	d.poll(0)
	return d
}

func (d *diagPoller) poll(wait int) {
	d.t.Helper()
	q := url.Values{"since": {strconv.FormatInt(d.seq, 10)}, "epoch": {d.epoch}, "wait": {strconv.Itoa(wait)}, "client": {d.client}}
	res := editGetDiagnostics(d.t, d.mux, q)
	if res.Reset {
		clear(d.files)
	}
	d.seq, d.epoch = res.Seq, res.Epoch
	for _, f := range res.Files {
		d.files[f.Path] = f
	}
}

// until polls until the latest entry of path satisfies cond, and returns it.
func (d *diagPoller) until(path, what string, cond func(diagFile) bool) diagFile {
	d.t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for {
		if f, ok := d.files[path]; ok && cond(f) {
			return f
		}
		if time.Now().After(deadline) {
			d.t.Fatalf("%s: no diagnostics %s; the latest: %+v", filepath.Base(path), what, d.files[path])
		}
		d.poll(5)
	}
}

func diagText(f diagFile) string {
	var parts []string
	for _, d := range f.Diagnostics {
		parts = append(parts, string(d))
	}
	return strings.Join(parts, "\n")
}

// gopls's diagnostics come through the long poll labelled with what they describe: a client's buffer
// at its version, or the file on disk; diagnostics computed under a client's buffers carry its view.
func TestGopls_DiagnosticsFollowBuffers(t *testing.T) {
	mux, root, _ := goplsModule(t, map[string]string{"a.go": goplsA, "b.go": goplsB})
	pa, pb := filepath.Join(root, "a.go"), filepath.Join(root, "b.go")
	a := editClient("A")
	poll := newDiagPoller(t, mux, a)

	broken := "package m\n\n// Answer is the answer.\nfunc Answer() int { return \"x\" }\n"
	goplsUpload(t, mux, pa, a, 2, broken)
	e := poll.until(pa, "of A's broken buffer", func(f diagFile) bool { return f.Version == 2 && len(f.Diagnostics) > 0 })
	if e.Client != a || e.View != a || e.Hash != lsp.ContentHash([]byte(broken)) || !strings.Contains(diagText(e), "cannot use") {
		t.Errorf("a.go: %+v", e)
	}

	renamed := "package m\n\n// Answer2 is the answer.\nfunc Answer2() int { return 42 }\n"
	goplsUpload(t, mux, pa, a, 3, renamed)
	poll.until(pa, "of version 3, without errors", func(f diagFile) bool { return f.Version == 3 && len(f.Diagnostics) == 0 })
	e = poll.until(pb, "of b.go calling the renamed function", func(f diagFile) bool { return len(f.Diagnostics) > 0 })
	if e.View != a || e.Version != 0 || e.Client != "" || !strings.Contains(diagText(e), "undefined: Answer") {
		t.Errorf("b.go under A's buffer: %+v", e)
	}

	if rec := testkit.EditReq(mux, "DELETE", "buffer", url.Values{"path": {pa}, "client": {a}}, "", ""); rec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/buffer: code = %d", rec.Code)
	}
	e = poll.until(pa, "of the disk", func(f diagFile) bool { return f.Version == 0 && f.Hash == lsp.ContentHash([]byte(goplsA)) })
	if len(e.Diagnostics) != 0 || e.View != "" || e.Client != "" {
		t.Errorf("a.go on disk: %+v", e)
	}
	poll.until(pb, "of b.go, fine again", func(f diagFile) bool { return len(f.Diagnostics) == 0 && f.View == "" })
}

func goplsFormat(t *testing.T, mux *http.ServeMux, path, client string, v int, text string) formatResp {
	t.Helper()
	rec := testkit.EditReq(mux, "POST", "format", url.Values{"path": {path}, "client": {client}, "v": {strconv.Itoa(v)}}, text, testkit.PlainUTF8)
	var res formatResp
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("POST /api/format: code = %d, body = %s", rec.Code, rec.Body)
	}
	return res
}

// Format on save organizes imports, then gofmts, as edits of the buffer; gopls has the client's
// buffer back afterwards. A buffer that doesn't parse gets no edits and an error.
func TestGopls_Format(t *testing.T) {
	mux, root, p := goplsModule(t, map[string]string{"a.go": "package m\n"})
	pa := filepath.Join(root, "a.go")
	a := editClient("A")
	goplsUpload(t, mux, pa, a, 2, "package m // typing\n")

	text := "package m\n\nfunc Upper(s string) string {\nreturn strings.ToUpper(s)\n}\n"
	want := "package m\n\nimport \"strings\"\n\nfunc Upper(s string) string {\n\treturn strings.ToUpper(s)\n}\n"
	res := goplsFormat(t, mux, pa, a, 3, text)
	if res.Error != "" || res.Version != 3 || res.Hash != lsp.ContentHash([]byte(want)) {
		t.Fatalf("format = %+v", res)
	}
	if out, err := applyEdits([]byte(text), res.Edits); err != nil || string(out) != want {
		t.Errorf("edits give %q, %v", out, err)
	}
	out := []byte(text)
	for _, step := range res.Steps {
		var err error
		if out, err = applyEdits(out, step); err != nil {
			t.Fatal(err)
		}
	}
	if string(out) != want || len(res.Steps) != 2 {
		t.Errorf("%d steps give %q", len(res.Steps), out)
	}
	if doc, ok := p.goplsIfRunning().DocOf(pa); !ok || doc.Owner != a || doc.Label != 2 {
		t.Errorf("gopls has %+v after formatting, want A's buffer 2", doc)
	}

	res = goplsFormat(t, mux, pa, a, 4, "package m\n\nfunc f( {\n}\n")
	if len(res.Edits) != 0 || len(res.Steps) != 0 || res.Error == "" {
		t.Errorf("a syntax error: %+v", res)
	}
}

// Saving writes the buffer and gopls mirrors the file again, so another client already sees the
// saved text; a later edit on disk by someone else (a Claude session) reaches gopls before the next
// answer, although gopls has the file open.
func TestGopls_SaveAndEditsOnDisk(t *testing.T) {
	mux, root, p := goplsModule(t, map[string]string{"a.go": goplsA, "b.go": goplsB})
	pa := filepath.Join(root, "a.go")
	a, b := editClient("A"), editClient("B")
	goplsUpload(t, mux, pa, a, 2, goplsShifted)
	if got := answerLine(t, mux, root, a); got != 6 {
		t.Fatalf("Answer at line %d, want 6", got)
	}
	if rec := testkit.EditPut(mux, pa, lsp.ContentHash([]byte(goplsA)), goplsShifted, "client", a, "version", "2"); rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/file: code = %d, body = %s", rec.Code, rec.Body)
	}
	if testkit.ReadText(t, pa) != goplsShifted || p.editing().has(a, pa, 2) {
		t.Fatal("the save did not write the buffer, or kept it")
	}
	if got := answerLine(t, mux, root, b); got != 6 {
		t.Errorf("another client after the save: Answer at line %d, want 6", got)
	}

	testkit.WriteFile(t, pa, "package m\n\nfunc Answer() int { return 42 } // moved up by someone else\n")
	if got := answerLine(t, mux, root, b); got != 2 {
		t.Errorf("after an edit on disk: Answer at line %d, want 2", got)
	}
}

// gopls refuses whole-file semantic tokens above 100 KB, but serves ranges of such a file, encoded
// from the start of the file; a range past the end is clamped to it.
func TestGopls_SemanticTokensOfBigFiles(t *testing.T) {
	var big strings.Builder
	big.WriteString("package m\n\n")
	for i := range 4000 {
		fmt.Fprintf(&big, "func f%d() int { return %d }\n", i, i)
	}
	if big.Len() <= 100000 {
		t.Fatalf("big.go is only %d bytes", big.Len())
	}
	mux, root, _ := goplsModule(t, map[string]string{"big.go": big.String()})
	a := editClient("A")
	semantic := func(extra ...string) (*httptest.ResponseRecorder, []int) {
		q := url.Values{"path": {filepath.Join(root, "big.go")}, "client": {a}}
		for i := 0; i+1 < len(extra); i += 2 {
			q.Set(extra[i], extra[i+1])
		}
		rec := testkit.EditReq(mux, "GET", "semantic", q, "", "")
		var res struct {
			Data   []int      `json:"data"`
			Legend lsp.Legend `json:"legend"`
		}
		if rec.Code == http.StatusOK && (json.Unmarshal(rec.Body.Bytes(), &res) != nil || len(res.Legend.TokenTypes) == 0) {
			t.Fatalf("semantic %v: body %.300s", extra, rec.Body)
		}
		return rec, res.Data
	}

	if rec, _ := semantic(); rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "too large") {
		t.Errorf("whole file: code = %d, body = %.300s", rec.Code, rec.Body)
	}
	// line 2000 is f1998's, whose first token is its func keyword at column 0
	if rec, data := semantic("start", "2000", "end", "2010"); rec.Code != http.StatusOK || len(data) < 5 || data[0] != 2000 || data[1] != 0 {
		t.Errorf("lines 2000-2009: code = %d, data = %.20v", rec.Code, data)
	}
	if rec, data := semantic("start", "3990", "end", "99999"); rec.Code != http.StatusOK || len(data) == 0 || data[0] != 3990 {
		t.Errorf("a range past the end: code = %d, body = %.300s", rec.Code, rec.Body)
	}
}
