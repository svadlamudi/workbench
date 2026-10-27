//go:build darwin || linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// attachNow is when the attachment tests keep their images: on 2026-10-19.
var attachNow = time.Date(2026, 10, 19, 9, 30, 0, 0, time.Local)

// testWebP is a 1×1 lossless WebP image, which the stdlib cannot encode.
var testWebP = []byte("RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f\x00\x00\x00\x10\x07\x10\x11\x11\x88\x88\xfe\x07\x00")

// testImage is a w×h image of a type the stdlib encodes: png, jpeg or gif.
func testImage(t *testing.T, kind string, w, h int) []byte {
	t.Helper()
	img := image.NewPaletted(image.Rect(0, 0, w, h), color.Palette{color.Black, color.White})
	img.SetColorIndex(0, 0, 1)
	var b bytes.Buffer
	var err error
	switch kind {
	case "png":
		err = png.Encode(&b, img)
	case "jpeg":
		err = jpeg.Encode(&b, img, nil)
	case "gif":
		err = gif.Encode(&b, img, nil)
	default:
		t.Fatalf("no %s images", kind)
	}
	if err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// attachEnv serves the attachment routes of a server whose docs_dir and spaces_dir are temporary
// directories, its spaces' docs folder ticket-docs.
type attachEnv struct {
	t        *testing.T
	dir      string
	cfg      *config
	mux      *http.ServeMux
	now      time.Time
	docsDir  string
	attached string // the attachments folder
	spaces   string
}

func newAttachEnv(t *testing.T) *attachEnv {
	t.Helper()
	dir := realTempDir(t)
	e := &attachEnv{t: t, dir: dir, now: attachNow, docsDir: filepath.Join(dir, "docs"), spaces: filepath.Join(dir, "ws")}
	if err := os.MkdirAll(e.docsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	e.cfg = &config{Listen: "127.0.0.1:7878", path: filepath.Join(dir, "cfg", "config.json"), DocsDir: e.docsDir, SpacesDir: e.spaces, SpaceDocsFolder: "ticket-docs"}
	e.attached = filepath.Join(e.docsDir, "attachments")
	e.mux = http.NewServeMux()
	(&attachments{cfg: e.cfg, now: func() time.Time { return e.now }}).register(e.mux)
	return e
}

// upload posts data as an image of type ctype.
func (e *attachEnv) upload(data []byte, ctype string) *httptest.ResponseRecorder {
	e.t.Helper()
	return e.uploadTo("/api/attachments", data, ctype)
}

// uploadFor posts data as a PNG image of the review of ticket key.
func (e *attachEnv) uploadFor(key string, data []byte) *httptest.ResponseRecorder {
	e.t.Helper()
	return e.uploadTo("/api/attachments?key="+key, data, "image/png")
}

func (e *attachEnv) uploadTo(url string, data []byte, ctype string) *httptest.ResponseRecorder {
	e.t.Helper()
	req := httptest.NewRequest("POST", url, bytes.NewReader(data))
	req.Header.Set("Content-Type", ctype)
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	return rec
}

// keep keeps data as an image on the env's day.
func (e *attachEnv) keep(data []byte) attachment {
	e.t.Helper()
	return e.keepFor("", data)
}

// keepFor keeps data as an image of the review of ticket key on the env's day.
func (e *attachEnv) keepFor(key string, data []byte) attachment {
	e.t.Helper()
	a, err := keepAttachment(e.cfg, key, data, e.now)
	if err != nil {
		e.t.Fatal(err)
	}
	return a
}

func (e *attachEnv) get(url string) *httptest.ResponseRecorder {
	e.t.Helper()
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, httptest.NewRequest("GET", url, nil))
	return rec
}

// nameOf is the name a kept image of data with extension ext has.
func nameOf(data []byte, ext string) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])[:attachHashLen] + ext
}

// An image posted is kept in the day's folder under its content's name, written whole, and answered
// with its path, URL, type, size and, where the stdlib reads them, its width and height.
func TestAttachmentsUpload(t *testing.T) {
	e := newAttachEnv(t)
	for _, c := range []struct {
		data          []byte
		header        string // the Content-Type the request names, which never decides
		typ, ext      string
		width, height int
	}{
		{data: testImage(t, "png", 3, 2), header: "image/png", typ: "image/png", ext: ".png", width: 3, height: 2},
		{data: testImage(t, "jpeg", 5, 4), header: "image/png", typ: "image/jpeg", ext: ".jpg", width: 5, height: 4},
		{data: testImage(t, "gif", 7, 1), header: "application/octet-stream", typ: "image/gif", ext: ".gif", width: 7, height: 1},
		{data: testWebP, header: "image/webp", typ: "image/webp", ext: ".webp"},
	} {
		rec := e.upload(c.data, c.header)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: code %d, %s", c.typ, rec.Code, rec.Body)
		}
		got := decode[attachment](t, rec)
		name := nameOf(c.data, c.ext)
		want := attachment{Path: filepath.Join(e.attached, "2026-10-19", name), URL: "/api/attachments/2026-10-19/" + name, Name: name, Type: c.typ,
			Size: int64(len(c.data)), Width: c.width, Height: c.height}
		if got != want {
			t.Errorf("%s: answered %+v\nwant %+v", c.typ, got, want)
		}
		if data, err := os.ReadFile(want.Path); err != nil || !bytes.Equal(data, c.data) {
			t.Errorf("%s: kept %d bytes, %v", c.typ, len(data), err)
		}
		if fi, err := os.Stat(want.Path); err != nil || fi.Mode().Perm() != 0o600 {
			t.Errorf("%s: kept with mode %v, %v", c.typ, fi.Mode(), err)
		}
	}
	if !attachNameRe.MatchString(nameOf(testWebP, ".webp")) {
		t.Error("the routes would not serve the names the images are kept by")
	}
	if left, _ := filepath.Glob(filepath.Join(e.attached, "2026-10-19", ".*")); len(left) != 0 {
		t.Errorf("temporary files left: %q", left)
	}
	ignore := filepath.Join(e.attached, ".gitignore")
	if data, err := os.ReadFile(ignore); err != nil || string(data) != "*\n" {
		t.Errorf("the folder's .gitignore: %q, %v", data, err)
	}
	if fi, err := os.Stat(ignore); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("the .gitignore's mode: %v, %v", fi.Mode(), err)
	}

	// the same bytes are the same file, on a later day too
	png := testImage(t, "png", 3, 2)
	e.now = attachNow.Add(48 * time.Hour)
	again := decode[attachment](t, e.upload(png, "image/png"))
	if again.Path != filepath.Join(e.attached, "2026-10-19", nameOf(png, ".png")) || again.URL != "/api/attachments/2026-10-19/"+nameOf(png, ".png") {
		t.Errorf("the same image on a later day: %+v", again)
	}
	other := decode[attachment](t, e.upload(testImage(t, "png", 4, 4), "image/png"))
	if !strings.HasPrefix(other.Path, filepath.Join(e.attached, "2026-10-21")+"/") {
		t.Errorf("another image on a later day: %+v", other)
	}
	if days, _ := filepath.Glob(filepath.Join(e.attached, "2026-*")); len(days) != 2 {
		t.Errorf("day folders %q", days)
	}
}

// docs_dir may lie in a git checkout: the images kept there stay out of git however it is told to
// add everything, docs_dir's other files going in as before; a .gitignore the folder has already is
// left as it is.
func TestAttachmentsOutOfGit(t *testing.T) {
	gitEnv(t)
	e := newAttachEnv(t)
	git(t, e.dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(e.docsDir, "PROJ-1-plan.md"), "# plan\n")
	e.keep(testImage(t, "png", 3, 2))
	e.now = attachNow.Add(24 * time.Hour)
	e.keep(testImage(t, "gif", 2, 2))
	git(t, e.dir, "add", "-A")
	git(t, e.dir, "add", "docs")
	out, err := gitOutput(e.dir, "ls-files")
	if err != nil {
		t.Fatal(err)
	}
	if files := strings.Fields(string(out)); len(files) != 1 || files[0] != "docs/PROJ-1-plan.md" {
		t.Errorf("git took %q", files)
	}
	if out, err := gitOutput(e.dir, "status", "--porcelain", "--untracked-files=all"); err != nil || strings.Contains(string(out), "attachments") {
		t.Errorf("git status lists the attachments: %s, %v", out, err)
	}

	mine := filepath.Join(e.attached, ".gitignore")
	writeFile(t, mine, "*.png\n")
	e.keep(testImage(t, "png", 5, 5))
	if data, _ := os.ReadFile(mine); string(data) != "*.png\n" {
		t.Errorf("a .gitignore of the folder's own became %q", data)
	}
}

// Only PNG, JPEG, GIF and WebP are kept, by their bytes whatever the header says, within the size
// limit, and where docs_dir can be made; nothing is kept for a request refused.
func TestAttachmentsRefused(t *testing.T) {
	e := newAttachEnv(t)
	for name, c := range map[string]struct {
		data  []byte
		ctype string
		code  int
	}{
		"svg":   {[]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), "image/svg+xml", http.StatusUnsupportedMediaType},
		"heic":  {[]byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic\x00\x00\x00\x00"), "image/heic", http.StatusUnsupportedMediaType},
		"html":  {[]byte("<html><script>alert(1)</script>"), "image/png", http.StatusUnsupportedMediaType},
		"bmp":   {[]byte("BM\x3a\x00\x00\x00\x00\x00\x00\x00\x36\x00\x00\x00"), "image/bmp", http.StatusUnsupportedMediaType},
		"empty": {nil, "image/png", http.StatusBadRequest},
	} {
		rec := e.upload(c.data, c.ctype)
		if rec.Code != c.code {
			t.Errorf("%s: code %d, want %d: %s", name, rec.Code, c.code, rec.Body)
		}
		if c.code == http.StatusUnsupportedMediaType && !strings.Contains(rec.Body.String(), "only PNG, JPEG, GIF and WebP images") {
			t.Errorf("%s: %s", name, rec.Body)
		}
	}
	big := append(testImage(t, "png", 1, 1), make([]byte, attachMaxSize)...)
	if rec := e.upload(big, "image/png"); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("an image over the limit: code %d", rec.Code)
	}
	req := httptest.NewRequest("POST", "/api/attachments", bytes.NewReader(big))
	req.ContentLength = -1 // sent in chunks: the limit holds as the body is read
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("a chunked image over the limit: code %d", rec.Code)
	}
	if _, err := os.Stat(e.attached); !os.IsNotExist(err) {
		t.Errorf("a refused request made the folder: %v", err)
	}

	// another site's page keeps nothing
	req = httptest.NewRequest("POST", "/api/attachments", bytes.NewReader(testWebP))
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("a cross-site POST: code %d", rec.Code)
	}

	// a file where docs_dir would be keeps nothing
	e.cfg.DocsDir = filepath.Join(e.dir, "notes", "docs")
	writeFile(t, filepath.Join(e.dir, "notes"), "a file\n")
	if rec := e.upload(testWebP, "image/webp"); rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "cannot make docs_dir "+e.cfg.DocsDir) {
		t.Errorf("docs_dir under a file: code %d, %s", rec.Code, rec.Body)
	}
}

// docs_dir is made as the first image kept there makes it: one the settings name only in a folder
// that is there, so that no folder is made in a checkout that is not; the built-in one, in the data
// folder, with its parents.
func TestAttachmentsMakeDocsDir(t *testing.T) {
	e := newAttachEnv(t)
	e.cfg.DocsDir = filepath.Join(e.dir, "notes", "docs")
	if err := os.Mkdir(filepath.Join(e.dir, "notes"), 0o755); err != nil {
		t.Fatal(err)
	}
	rec := e.upload(testWebP, "image/webp")
	if rec.Code != http.StatusOK {
		t.Fatalf("without docs_dir: code %d, %s", rec.Code, rec.Body)
	}
	if a := decode[attachment](t, rec); a.Path != filepath.Join(e.cfg.DocsDir, attachmentsFolder, "2026-10-19", nameOf(testWebP, ".webp")) || !ownDir(e.cfg.DocsDir) {
		t.Errorf("kept %+v", a)
	}

	e.cfg.DocsDir = filepath.Join(e.dir, "no-checkout", "docs")
	if rec := e.upload(testWebP, "image/webp"); rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "cannot make docs_dir "+e.cfg.DocsDir) {
		t.Errorf("a docs_dir in a checkout that is not there: code %d, %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(e.dir, "no-checkout")); !os.IsNotExist(err) {
		t.Errorf("made the checkout of docs_dir: %v", err)
	}

	t.Setenv("XDG_DATA_HOME", filepath.Join(e.dir, "data", "share"))
	e.cfg.DocsDir = ""
	rec = e.upload(testWebP, "image/webp")
	if a := decode[attachment](t, rec); rec.Code != http.StatusOK || !strings.HasPrefix(a.Path, filepath.Join(e.dir, "data", "share", "workbench", "docs", attachmentsFolder)+"/") {
		t.Errorf("the built-in docs_dir: code %d, %s", rec.Code, rec.Body)
	}
}

// A kept image is served as the type of its name, never sniffed, for the browser to keep; anything
// but a kept image's day and name, and a file not where its name says, is 404.
func TestAttachmentsServe(t *testing.T) {
	e := newAttachEnv(t)
	png := testImage(t, "png", 3, 2)
	a := e.keep(png)
	rec := e.get(a.URL)
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), png) {
		t.Fatalf("code %d, %d bytes", rec.Code, rec.Body.Len())
	}
	for header, want := range map[string]string{"Content-Type": "image/png", "X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, max-age=31536000, immutable", "Content-Security-Policy": "sandbox"} {
		if got := rec.Header().Get(header); got != want {
			t.Errorf("%s: %q, want %q", header, got, want)
		}
	}
	jpg := e.keep(testImage(t, "jpeg", 2, 2))
	if rec := e.get(jpg.URL); rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/jpeg" {
		t.Errorf("a JPEG: code %d, %q", rec.Code, rec.Header().Get("Content-Type"))
	}

	// a symlink of the folder to a file outside it, a day folder that is a symlink to a folder
	// holding a file of a kept image's name, a directory, and the names the folder never keeps
	secret := filepath.Join(e.dir, "secret.png")
	writeFile(t, secret, string(png))
	writeFile(t, filepath.Join(e.dir, a.Name), string(png))
	name := nameOf([]byte("planted"), ".png")
	if err := os.Symlink(secret, filepath.Join(e.attached, "2026-10-19", name)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(e.dir, filepath.Join(e.attached, "2026-10-20")); err != nil {
		t.Fatal(err)
	}
	dirName := nameOf([]byte("dir"), ".gif")
	if err := os.Mkdir(filepath.Join(e.attached, "2026-10-19", dirName), 0o700); err != nil {
		t.Fatal(err)
	}
	upper := strings.ToUpper(a.Name[:attachHashLen]) + ".png"
	writeFile(t, filepath.Join(e.attached, "2026-10-19", upper), string(png))
	svg := a.Name[:attachHashLen] + ".svg"
	writeFile(t, filepath.Join(e.attached, "2026-10-19", svg), "<svg/>")
	for _, url := range []string{
		"/api/attachments/2026-10-19/" + name, "/api/attachments/2026-10-20/" + a.Name, "/api/attachments/2026-10-19/" + dirName,
		"/api/attachments/2026-10-19/" + upper, "/api/attachments/2026-10-19/" + svg, "/api/attachments/2026-10-18/" + a.Name,
		"/api/attachments/19-10-2026/" + a.Name, "/api/attachments/2026-10-19/..%2F..%2Fsecret.png", "/api/attachments/..%2F2026-10-19/" + a.Name,
	} {
		if rec := e.get(url); rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "" {
			t.Errorf("%s: code %d, Cache-Control %q", url, rec.Code, rec.Header().Get("Cache-Control"))
		}
	}
}

// attachmentOf takes a kept image's path, as docs_dir names the folder or with its symlinks
// resolved, and nothing else.
func TestAttachmentOf(t *testing.T) {
	e := newAttachEnv(t)
	png := testImage(t, "png", 3, 2)
	a := e.keep(png)
	want := attachment{Path: a.Path, URL: a.URL, Name: a.Name, Type: "image/png", Size: int64(len(png))}
	link := filepath.Join(e.dir, "docs-link")
	if err := os.Symlink(e.docsDir, link); err != nil {
		t.Fatal(err)
	}
	day := filepath.Join(e.attached, "2026-10-19")
	for _, path := range []string{a.Path, day + "/../2026-10-19/" + a.Name, day + "//" + a.Name} {
		if got, err := attachmentOf(e.cfg, "", path); err != nil || got != want {
			t.Errorf("attachmentOf(%q) = %+v, %v", path, got, err)
		}
	}
	// docs_dir named through a symlink: the path resolved is the folder's too, answered as configured
	linked := &config{DocsDir: link}
	for _, path := range []string{filepath.Join(link, "attachments", "2026-10-19", a.Name), a.Path} {
		got, err := attachmentOf(linked, "", path)
		if err != nil || got.Path != filepath.Join(link, "attachments", "2026-10-19", a.Name) || got.URL != a.URL {
			t.Errorf("through a symlinked docs_dir, attachmentOf(%q) = %+v, %v", path, got, err)
		}
	}

	outside := filepath.Join(e.dir, a.Name)
	writeFile(t, outside, string(png))
	planted := filepath.Join(day, nameOf([]byte("planted"), ".png"))
	if err := os.Symlink(outside, planted); err != nil {
		t.Fatal(err)
	}
	inbound := filepath.Join(e.dir, "inbound.png")
	if err := os.Symlink(a.Path, inbound); err != nil {
		t.Fatal(err)
	}
	notes := filepath.Join(e.docsDir, "PROJ-1-plan.md")
	writeFile(t, notes, "# plan\n")
	for _, path := range []string{
		"", "attachments/2026-10-19/" + a.Name, outside, planted, inbound, notes, e.attached, day,
		filepath.Join(e.attached, a.Name), filepath.Join(day, "x", a.Name), day + "/../../" + a.Name,
		filepath.Join(day, nameOf([]byte("gone"), ".png")), filepath.Join(e.attached, "today", a.Name),
	} {
		if got, err := attachmentOf(e.cfg, "", path); err == nil {
			t.Errorf("attachmentOf(%q) took it: %+v", path, got)
		}
	}
}

// The images of a ticket's review, kept for its key, go to its space's docs folder's attachments while
// it has a space, the folders made as needed and given no .gitignore; they are served under the key's
// own route, and taken back for that ticket alone. A ticket without a space, no key, a space whose docs
// folder or attachments is a link, and a space that is a git checkout keep them in docs_dir's; a key of
// no ticket is refused.
func TestAttachmentsOfATicketSpace(t *testing.T) {
	e := newAttachEnv(t)
	docs := e.cfg.spaceDocsFolder()
	space := filepath.Join(e.spaces, "PROJ-9")
	if err := os.MkdirAll(space, 0o755); err != nil {
		t.Fatal(err)
	}
	png := testImage(t, "png", 3, 2)
	rec := e.uploadFor("PROJ-9", png)
	if rec.Code != http.StatusOK {
		t.Fatalf("an upload for PROJ-9: %d %s", rec.Code, rec.Body)
	}
	a := decode[attachment](t, rec)
	folder := filepath.Join(space, docs, attachmentsFolder)
	want := attachment{Path: filepath.Join(folder, "2026-10-19", nameOf(png, ".png")), URL: "/api/attachments/PROJ-9/2026-10-19/" + nameOf(png, ".png"),
		Name: nameOf(png, ".png"), Type: "image/png", Size: int64(len(png)), Width: 3, Height: 2}
	if a != want {
		t.Fatalf("kept %+v\nwant %+v", a, want)
	}
	if _, err := os.Lstat(filepath.Join(folder, ".gitignore")); !os.IsNotExist(err) {
		t.Errorf("the space's folder got a .gitignore: %v", err)
	}
	if _, err := os.Stat(e.attached); !os.IsNotExist(err) {
		t.Errorf("docs_dir's folder was made: %v", err)
	}
	if again := e.keepFor("PROJ-9", png); again != want {
		t.Errorf("the same bytes again: %+v", again)
	}

	if rec := e.get(a.URL); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), png) || rec.Header().Get("Content-Security-Policy") != "sandbox" {
		t.Errorf("served: code %d, %d bytes, %v", rec.Code, rec.Body.Len(), rec.Header())
	}
	for _, url := range []string{"/api/attachments/2026-10-19/" + a.Name, "/api/attachments/PROJ-8/2026-10-19/" + a.Name,
		"/api/attachments/x_y/2026-10-19/" + a.Name, "/api/attachments/..%2Fws%2FPROJ-9/2026-10-19/" + a.Name} {
		if rec := e.get(url); rec.Code != http.StatusNotFound {
			t.Errorf("%s: code %d", url, rec.Code)
		}
	}
	if got, err := attachmentOf(e.cfg, "PROJ-9", a.Path); err != nil || got != (attachment{Path: a.Path, URL: a.URL, Name: a.Name, Type: "image/png", Size: a.Size}) {
		t.Errorf("attachmentOf for PROJ-9 = %+v, %v", got, err)
	}
	for _, key := range []string{"", "PROJ-8"} {
		if got, err := attachmentOf(e.cfg, key, a.Path); err == nil {
			t.Errorf("attachmentOf for %q took PROJ-9's: %+v", key, got)
		}
	}

	gif := testImage(t, "gif", 2, 2)
	if err := os.MkdirAll(filepath.Join(e.spaces, "PROJ-7"), 0o755); err != nil {
		t.Fatal(err)
	}
	elsewhere := filepath.Join(e.dir, "elsewhere")
	if err := os.MkdirAll(elsewhere, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, filepath.Join(e.spaces, "PROJ-7", docs)); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(e.spaces, "PROJ-6", docs), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, filepath.Join(e.spaces, "PROJ-6", docs, attachmentsFolder)); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(e.spaces, "PROJ-5", ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"PROJ-8", "", "PROJ-7", "PROJ-6", "PROJ-5"} {
		if got := e.keepFor(key, gif); got.Path != filepath.Join(e.attached, "2026-10-19", nameOf(gif, ".gif")) || got.URL != "/api/attachments/2026-10-19/"+nameOf(gif, ".gif") {
			t.Errorf("for %q: %+v", key, got)
		}
	}
	if ents, _ := os.ReadDir(elsewhere); len(ents) != 0 {
		t.Errorf("an image went through a link: %v", ents)
	}
	if _, err := os.Stat(filepath.Join(e.spaces, "PROJ-5", docs)); !os.IsNotExist(err) {
		t.Errorf("a git checkout's docs folder was made: %v", err)
	}
	if rec := e.uploadFor("x_y", png); rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != `bad ticket key "x_y"` {
		t.Errorf("a key of no ticket: %d %s", rec.Code, rec.Body)
	}
}

// The routes exist where the agent and the terminals do, on a server with a config file; elsewhere,
// among all the server's routes, POST /api/attachments says why it keeps no image rather than the
// 405 of GET /, which takes its path.
func TestRegisterAttachments(t *testing.T) {
	dir := realTempDir(t)
	const noTerminals, noConfig = "a loopback listen, or allow_remote_terminals", "a server started with a config file"
	for name, c := range map[string]struct {
		cfg *config
		off string // why it keeps no images, "" for a server that keeps them
	}{
		"loopback":         {&config{Listen: "127.0.0.1:7878", path: filepath.Join(dir, "config.json"), DocsDir: dir}, ""},
		"remote":           {&config{Listen: "0.0.0.0:7878", path: filepath.Join(dir, "config.json"), DocsDir: dir}, noTerminals},
		"remote, allowed":  {&config{Listen: "0.0.0.0:7878", AllowRemoteTerminals: true, path: filepath.Join(dir, "config.json"), DocsDir: dir}, ""},
		"no config file":   {&config{Listen: "127.0.0.1:7878", DocsDir: dir}, noConfig},
		"the test servers": {&config{}, noTerminals},
	} {
		mux := http.NewServeMux()
		registerAttachments(serverWith(c.cfg), mux)
		_, kept := mux.Handler(httptest.NewRequest("GET", "/api/attachments/2026-10-19/"+nameOf(testWebP, ".webp"), nil))
		req := httptest.NewRequest("POST", "/api/attachments", bytes.NewReader(testWebP))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		switch {
		case c.off == "" && (rec.Code != http.StatusOK || kept == ""):
			t.Errorf("%s: an upload answered %d, %s; GET route %q", name, rec.Code, rec.Body, kept)
		case c.off != "" && (rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "keeps no images: they need "+c.off) || kept != ""):
			t.Errorf("%s: an upload answered %d, %s; GET route %q", name, rec.Code, rec.Body, kept)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "attachments")); err != nil {
		t.Errorf("the servers that keep images kept none: %v", err)
	}

	_, mux, _ := newTestServer(t)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("POST", "/api/attachments", bytes.NewReader(testWebP)))
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), noTerminals) {
		t.Errorf("among the server's routes: code %d, %s", rec.Code, rec.Body)
	}
}

// stdinRecorder writes a stand-in to dir that appends what it reads on stdin to stdin.log, a record
// per call ended by \036, then runs the shell script standin with its arguments. It returns the
// stand-in's argv, the environment it needs and a reader of its records.
func stdinRecorder(t *testing.T, dir, standin string) (argv, env []string, records func() []string) {
	t.Helper()
	script := filepath.Join(dir, "stdin-recorder.sh")
	writeFile(t, script, "#!/bin/sh\n{ cat; printf '\\036'; } >> \"$STDIN_LOG\"\nexec /bin/sh \"$STDIN_STANDIN\" \"$@\"\n")
	log := filepath.Join(dir, "stdin.log")
	return []string{"/bin/sh", script}, []string{"STDIN_LOG=" + log, "STDIN_STANDIN=" + standin}, func() []string {
		data, err := os.ReadFile(log)
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(strings.TrimSuffix(string(data), "\x1e"), "\x1e")
	}
}

// keepImage keeps data in the attachments folder of cfg, as POST /api/attachments does.
func keepImage(t *testing.T, cfg *config, data []byte) attachment {
	t.Helper()
	return keepImageFor(t, cfg, "", data)
}

// keepImageFor keeps data for the review of ticket key, as POST /api/attachments?key=KEY does.
func keepImageFor(t *testing.T, cfg *config, key string, data []byte) attachment {
	t.Helper()
	a, err := keepAttachment(cfg, key, data, attachNow)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

// claudeStdin is the line a claude stand-in read on stdin, as the test reads it.
type claudeStdin struct {
	Type    string `json:"type"`
	Message struct {
		Role    string `json:"role"`
		Content []struct {
			Type   string `json:"type"`
			Text   string `json:"text"`
			Source *struct {
				Type      string `json:"type"`
				MediaType string `json:"media_type"`
				Data      string `json:"data"`
			} `json:"source"`
		} `json:"content"`
	} `json:"message"`
}

// readClaudeStdin decodes a record of stdinRecorder: one line of JSON.
func readClaudeStdin(t *testing.T, record string) claudeStdin {
	t.Helper()
	if strings.Count(record, "\n") != 1 || !strings.HasSuffix(record, "\n") {
		t.Fatalf("stdin is not one line: %q", record)
	}
	var line claudeStdin
	if err := json.Unmarshal([]byte(record), &line); err != nil {
		t.Fatalf("stdin %q: %v", record, err)
	}
	return line
}
