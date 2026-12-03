//go:build darwin || linux

package review

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

var testWebM = []byte("\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81\x01\x42\xf2\x81\x04\x42\xf3\x81\x08\x42\x82\x84webm\x42\x87\x81\x04\x42\x85\x81\x02")

// artifactEnv serves the artifact routes of a server whose artifact_dirs are two temporary folders,
// captures and recordings, with a docs_dir, a spaces_dir, whose spaces' docs folder is ticket-docs,
// and a thumbnail cache of its own.
type artifactEnv struct {
	t                                              *testing.T
	dir, captures, second, docsDir, spaces, thumbs string
	cfg                                            *configpkg.Config
	mux                                            *http.ServeMux
}

func newArtifactEnv(t *testing.T) *artifactEnv {
	t.Helper()
	dir := testkit.RealTempDir(t)
	t.Setenv("XDG_CACHE_HOME", filepath.Join(dir, "cache"))
	e := &artifactEnv{t: t, dir: dir, captures: filepath.Join(dir, "captures"), second: filepath.Join(dir, "recordings"), docsDir: filepath.Join(dir, "docs"),
		spaces: filepath.Join(dir, "ws"), thumbs: filepath.Join(dir, "cache", "workbench", "thumbs")}
	for _, d := range []string{e.captures, e.second, e.docsDir, e.spaces} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.cfg = &configpkg.Config{Listen: "127.0.0.1:7878", Path: filepath.Join(dir, "cfg", "config.json"), DocsDir: e.docsDir, SpacesDir: e.spaces,
		ArtifactDirs: []string{e.captures, e.second}, SpaceDocsFolder: "ticket-docs"}
	e.mux = http.NewServeMux()
	registerArtifacts(server.ServerWith(e.cfg), e.mux)
	return e
}

// capture writes data as a capture name in folder, modified at.
func (e *artifactEnv) capture(folder, name string, data []byte, at time.Time) string {
	e.t.Helper()
	path := filepath.Join(folder, name)
	testkit.WriteStamped(e.t, path, string(data), at)
	return path
}

func (e *artifactEnv) get(target string, header ...string) *httptest.ResponseRecorder {
	e.t.Helper()
	return e.request("GET", target, header...)
}

// request sends a request of method with header, name and value pairs.
func (e *artifactEnv) request(method, target string, header ...string) *httptest.ResponseRecorder {
	e.t.Helper()
	req := httptest.NewRequest(method, target, nil)
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	return rec
}

func (e *artifactEnv) list(key string) artifactList {
	e.t.Helper()
	rec := e.get("/api/artifacts?key=" + url.QueryEscape(key))
	if rec.Code != http.StatusOK {
		e.t.Fatalf("listing %s: %d %s", key, rec.Code, rec.Body)
	}
	return testkit.Decode[artifactList](e.t, rec)
}

// fileURL is the file route's address of key's capture name, with query's other parameters.
func fileURL(key, name string, query ...string) string {
	v := url.Values{"key": {key}, "name": {name}}
	for i := 0; i+1 < len(query); i += 2 {
		v.Set(query[i], query[i+1])
	}
	return "/api/artifacts/file?" + v.Encode()
}

// versionOf is the v a listing gives a capture of size bytes modified at.
func versionOf(at time.Time, size int) string {
	return strconv.FormatInt(at.UnixNano(), 10) + "-" + strconv.Itoa(size)
}

// pngClaiming is a PNG whose header says it is w×h, with no pixels after it.
func pngClaiming(t *testing.T, w, h int) []byte {
	t.Helper()
	data := testkit.TestImage(t, "png", 1, 1)
	binary.BigEndian.PutUint32(data[16:], uint32(w))
	binary.BigEndian.PutUint32(data[20:], uint32(h))
	binary.BigEndian.PutUint32(data[29:], crc32.ChecksumIEEE(data[12:29]))
	return data
}

func TestArtifactName(t *testing.T) {
	for _, tc := range []struct {
		key, name string
		ok        bool
	}{
		{"PROJ-1024", "proj-1024_after_account_overview.png", true},
		{"PROJ-1014", "proj1014_after_moss_wall.png", true},
		{"AB-12", "ab12_x.png", true},
		{"PROJ-1024", "proj-1024_after_account_overview.PNG", true},
		{"PROJ-1024", "PROJ-1024_AFTER_X.PNG", true},
		{"PROJ-1003", "proj-1003_after_r3_live_trellis-tied-dark.png", true},
		{"PROJ-1003", "proj-1003_live_greenhouse_first_bloom_tour.gif", true},
		{"PROJ-1024", "proj-1024_after_flow.mp4", true},
		{"PROJ-1024", "proj-1024_after_flow.webm", true},
		{"PROJ-1024", "proj-1024_after_flow.webp", true},
		{"PROJ-1024", "proj-1024_after_flow.jpeg", true},
		{"nt-update-own-account-billing-wording", "nt-update-own-account-billing-wording_before_flyout.png", true},
		{"PROJ-1024", "proj-1023_after_account_overview.png", false},
		{"nt-fix", "nt-fix-login_after_x.png", false},
		{"PROJ-1024", "proj-60_after_x.png", false},
		{"PROJ-60", "proj-1024_after_x.png", false},
		{"AB1-2", "ab12_x.png", false},
		{"PROJ-1024", "proj1024x_after_x.png", false},
		{"PROJ-1024", "../x.png", false},
		{"PROJ-1024", "proj-1024_../../x.png", false},
		{"PROJ-1024", "a/b.png", false},
		{"PROJ-1024", "proj-1024_a/b.png", false},
		{"PROJ-1024", ".hidden.png", false},
		{"PROJ-1024", "proj-1024_after x.png", false},
		{"PROJ-1024", "proj-1024_after\x01x.png", false},
		{"PROJ-1024", "proj-1024_after_logo.svg", false},
		{"PROJ-1024", "proj-1024_after_photo.heic", false},
		{"PROJ-1024", "proj-1024_after_flow.mov", false},
		{"PROJ-1024", "proj-1024_after_notes", false},
		{"PROJ-1024", "proj-1024_after_" + strings.Repeat("x", 200-len("proj-1024_after_.png")) + ".png", true},
		{"PROJ-1024", "proj-1024_after_" + strings.Repeat("x", 201-len("proj-1024_after_.png")) + ".png", false},
	} {
		if _, got := ArtifactName(tc.key, tc.name); got != tc.ok {
			t.Errorf("artifactName(%s, %q) = %v, want %v", tc.key, tc.name, got, tc.ok)
		}
	}
}

func TestArtifactKey(t *testing.T) {
	for key, want := range map[string]bool{"PROJ-1024": true, "AB1-2": true, "nt-update-own-account-billing-wording": true, "nt-fix": true,
		"a_b": false, "nt-2026": false, "proj-1024": false, "": false, "PROJ-1024/x": false, "NT-FIX": false, strings.Repeat("nt-x", 20): false} {
		if got := spacespkg.ArtifactKey(key); got != want {
			t.Errorf("artifactKey(%q) = %v, want %v", key, got, want)
		}
	}
}

// A listing names the captures of the key's six types in the folders, newest first: their bytes of
// their type, regular files within their cap, an earlier folder's name hiding a later folder's. It
// says why a name of the key's that looks like media is left out, which folders it cannot read, and
// gives the ticket's QA reports, feedback files and hand-off; a poll of a listing unchanged is a 304.
func TestArtifactsList(t *testing.T) {
	e := newArtifactEnv(t)
	at := func(s int) time.Time { return testkit.ArtifactsAt.Add(time.Duration(s) * time.Second) }
	pngData, jpg, gifData := testkit.TestImage(t, "png", 2, 3), testkit.TestImage(t, "jpeg", 4, 4), testkit.TestImage(t, "gif", 5, 2)
	e.capture(e.captures, "proj-1024_after_account_overview.png", pngData, at(8))
	e.capture(e.captures, "PROJ-1024_AFTER_UPPER.PNG", pngData, at(7))
	e.capture(e.captures, "proj-1024_after_flow.mp4", testkit.TestMP4, at(5))
	e.capture(e.captures, "proj-1024_after_flow.webp", testkit.TestWebP, at(4))
	e.capture(e.captures, "proj-1024_live_onboarding.gif", gifData, at(3))
	e.capture(e.captures, "proj-1024_after_flow.webm", testWebM, at(1))
	e.capture(e.captures, "proj-1024_before_account_overview.jpg", jpg, at(1))
	e.capture(e.captures, "proj1024_after_moss_wall.png", pngData, at(0))
	for _, name := range []string{"proj-1023_after_x.png", "proj-10240_after_x.png", "proj-1024_notes.txt", "notes.txt"} {
		e.capture(e.captures, name, pngData, at(9))
	}
	e.capture(e.captures, "proj-1024_after_vector.svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), at(9))
	e.capture(e.captures, "proj-1024_after_clip.mov", testkit.TestMP4, at(9))
	e.capture(e.captures, "proj-1024_after_fake.png", []byte("<html><script>alert(1)</script></html>"), at(9))
	e.capture(e.captures, "proj-1024_after_bad name.png", pngData, at(9))
	outside := e.capture(e.dir, "outside.png", pngData, at(9))
	if err := os.Symlink(outside, filepath.Join(e.captures, "proj-1024_after_link.png")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(e.captures, "proj-1024_after_dir.png"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(e.captures, "proj-1024_after_pipe.png"), 0o600); err != nil {
		t.Fatal(err)
	}
	huge := e.capture(e.captures, "proj-1024_after_huge.png", pngData, at(9))
	if err := os.Truncate(huge, 64<<20+1); err != nil {
		t.Fatal(err)
	}
	e.capture(e.second, "proj-1024_after_account_overview.png", pngData, at(9))
	e.capture(e.second, "proj-1024_after_second.png", pngData, at(6))
	locked, missing := filepath.Join(e.dir, "locked"), filepath.Join(e.dir, "missing")
	if err := os.Mkdir(locked, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(locked, 0o755) })
	e.cfg.ArtifactDirs = append(e.cfg.ArtifactDirs, locked, missing)

	doc := func(name, content string, mtime time.Time) {
		testkit.WriteStamped(t, filepath.Join(e.docsDir, name), content, mtime)
	}
	qa2 := testkit.ReadText(t, filepath.Join("testdata", "artifacts", "PROJ-1024-qa-2.md"))
	doc("PROJ-1024-qa-1.md", "# PROJ-1024 QA 1\n", time.Date(2026, 10, 20, 19, 40, 0, 0, time.UTC))
	doc("PROJ-1024-qa-2.md", qa2, time.Date(2026, 10, 20, 22, 41, 26, 0, time.UTC))
	doc("PROJ-1024-qa-01.md", "# a plan\n", time.Date(2026, 10, 20, 22, 0, 0, 0, time.UTC))
	doc("PROJ-1024-qa-.md", "# a plan\n", time.Date(2026, 10, 20, 22, 0, 0, 0, time.UTC))
	doc("PROJ-1024-feedback-1.md", "# Review feedback, round 1\n", time.Date(2026, 10, 20, 19, 51, 13, 615204837, time.UTC))
	doc("PROJ-1024-feedback-3.md", "# Review feedback, round 3\n", time.Date(2026, 10, 20, 21, 0, 0, 0, time.UTC))
	doc("PROJ-1024-approval-2.md", "# PROJ-1024 approval, round 2\n", time.Date(2026, 10, 20, 20, 0, 0, 0, time.UTC))
	doc("PROJ-1024-review.md", "# PROJ-1024 — hand-off\n", time.Date(2026, 10, 20, 22, 48, 27, 207319568, time.UTC))
	doc("PROJ-1024-plan.md", "# plan\n", time.Date(2026, 10, 20, 18, 0, 0, 0, time.UTC))
	doc("PROJ-10240-qa-1.md", "# PROJ-10240 QA 1\n", time.Date(2026, 10, 20, 18, 0, 0, 0, time.UTC))

	rec := e.get("/api/artifacts?key=PROJ-1024")
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/json" || rec.Header().Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("listing: %d %v %s", rec.Code, rec.Header(), rec.Body)
	}
	got := testkit.Decode[artifactList](t, rec)
	if got.Key != "PROJ-1024" || !slices.Equal(got.Folders, []string{e.captures, e.second, locked, missing}) || got.More {
		t.Errorf("listing's key %q, folders %q, more %v", got.Key, got.Folders, got.More)
	}
	if !slices.Equal(got.Unreadable, []string{locked + ": permission denied"}) {
		t.Errorf("unreadable %q", got.Unreadable)
	}
	var names []string
	for _, a := range got.Artifacts {
		names = append(names, a.Name)
	}
	wantNames := []string{"proj-1024_after_account_overview.png", "PROJ-1024_AFTER_UPPER.PNG", "proj-1024_after_second.png", "proj-1024_after_flow.mp4",
		"proj-1024_after_flow.webp", "proj-1024_live_onboarding.gif", "proj-1024_after_flow.webm", "proj-1024_before_account_overview.jpg",
		"proj1024_after_moss_wall.png"}
	if !slices.Equal(names, wantNames) {
		t.Fatalf("listed %q\nwant %q", names, wantNames)
	}
	name := "proj-1024_after_account_overview.png"
	wantFirst := artifactEntry{Name: name, Path: filepath.Join(e.captures, name),
		URL:    "/api/artifacts/file?key=PROJ-1024&name=" + name + "&v=" + versionOf(at(8), len(pngData)),
		Thumbs: true, Type: "image/png", Kind: "image", Size: int64(len(pngData)), Modified: "2026-10-20T19:45:19.402915736Z", Width: 2, Height: 3}
	if got.Artifacts[0] != wantFirst {
		t.Errorf("the newest capture: %+v\nwant %+v", got.Artifacts[0], wantFirst)
	}
	for _, a := range got.Artifacts {
		want := map[string][3]string{
			"proj-1024_after_flow.mp4":              {"video/mp4", "video", "false"},
			"proj-1024_after_flow.webm":             {"video/webm", "video", "false"},
			"proj-1024_after_flow.webp":             {"image/webp", "image", "false"},
			"proj-1024_live_onboarding.gif":         {"image/gif", "animation", "true"},
			"proj-1024_before_account_overview.jpg": {"image/jpeg", "image", "true"},
		}[a.Name]
		if want[0] != "" && (a.Type != want[0] || a.Kind != want[1] || strconv.FormatBool(a.Thumbs) != want[2]) {
			t.Errorf("%s: type %s, kind %s, thumbs %v; want %q", a.Name, a.Type, a.Kind, a.Thumbs, want)
		}
		if sized := a.Width > 0 && a.Height > 0; sized != a.Thumbs {
			t.Errorf("%s: %d×%d, thumbs %v", a.Name, a.Width, a.Height, a.Thumbs)
		}
	}
	if s := got.Artifacts[2]; s.Path != filepath.Join(e.second, "proj-1024_after_second.png") {
		t.Errorf("the second folder's capture: %+v", s)
	}
	wantSkipped := []artifactSkipped{
		{"proj-1024_after_bad name.png", e.captures, skipName},
		{"proj-1024_after_clip.mov", e.captures, skipType},
		{"proj-1024_after_dir.png", e.captures, skipNotFile},
		{"proj-1024_after_fake.png", e.captures, skipContent},
		{"proj-1024_after_huge.png", e.captures, skipLarge},
		{"proj-1024_after_link.png", e.captures, skipLink},
		{"proj-1024_after_pipe.png", e.captures, skipNotFile},
		{"proj-1024_after_vector.svg", e.captures, skipType},
		{"proj-1024_after_account_overview.png", e.second, skipShadowed},
	}
	if !slices.Equal(got.Skipped, wantSkipped) {
		t.Errorf("skipped %+v\nwant %+v", got.Skipped, wantSkipped)
	}
	if len(got.Reports) != 2 || got.Reports[0].Name != "PROJ-1024-qa-2.md" || got.Reports[0].Round != 2 || got.Reports[0].Markdown != qa2 ||
		got.Reports[0].Modified != "2026-10-20T22:41:26Z" || got.Reports[0].Truncated || got.Reports[1].Name != "PROJ-1024-qa-1.md" || got.Reports[1].Round != 1 {
		t.Errorf("reports %+v", got.Reports)
	}
	if !slices.Equal(got.Feedback, []feedbackFile{{"PROJ-1024-feedback-3.md", 3, "2026-10-20T21:00:00Z"},
		{"PROJ-1024-feedback-1.md", 1, "2026-10-20T19:51:13.615204837Z"}}) {
		t.Errorf("feedback %+v", got.Feedback)
	}
	if h := got.Handoff; h == nil || h.Name != "PROJ-1024-review.md" || h.Markdown != "# PROJ-1024 — hand-off\n" || h.Modified != "2026-10-20T22:48:27.207319568Z" {
		t.Errorf("handoff %+v", h)
	}
	if !strings.Contains(rec.Body.String(), `"handoff":{`) || !strings.Contains(rec.Body.String(), `"more":false`) {
		t.Errorf("the body: %s", rec.Body)
	}

	// The ETag is the body's: a poll of the same listing is a 304, a capture changed another listing.
	etag := rec.Header().Get("ETag")
	if !regexp.MustCompile(`^W/"[0-9a-f]{16}"$`).MatchString(etag) {
		t.Fatalf("ETag %q", etag)
	}
	if again := e.get("/api/artifacts?key=PROJ-1024", "If-None-Match", etag); again.Code != http.StatusNotModified || again.Body.Len() != 0 ||
		again.Header().Get("ETag") != etag {
		t.Errorf("a poll of the same listing: %d %q, ETag %q", again.Code, again.Body, again.Header().Get("ETag"))
	}
	if err := os.Chtimes(filepath.Join(e.captures, name), at(10), at(10)); err != nil {
		t.Fatal(err)
	}
	if changed := e.get("/api/artifacts?key=PROJ-1024", "If-None-Match", etag); changed.Code != http.StatusOK || changed.Header().Get("ETag") == etag {
		t.Errorf("a listing changed: %d, ETag %q", changed.Code, changed.Header().Get("ETag"))
	}

	// A ticket with nothing to show lists nothing, its lists empty rather than null.
	rec = e.get("/api/artifacts?key=PROJ-1")
	for _, part := range []string{`"artifacts":[]`, `"skipped":[]`, `"unreadable":["` + locked + `: permission denied"]`, `"reports":[]`, `"feedback":[]`, `"handoff":null`} {
		if !strings.Contains(rec.Body.String(), part) {
			t.Errorf("a ticket with nothing lacks %s: %s", part, rec.Body)
		}
	}
}

// A no-ticket key lists its own captures, never those of a longer key that starts with it, whose
// QA reports and hand-off are not its own either.
func TestArtifactsListNoTicket(t *testing.T) {
	e := newArtifactEnv(t)
	testkit.WriteFile(t, filepath.Join(e.dir, "tickets", "nt-fix-login.json"), `{"key": "nt-fix-login"}`)
	e.cfg.TicketsDir = filepath.Join(e.dir, "tickets")
	e.capture(e.captures, "nt-fix_after_x.png", testkit.TestImage(t, "png", 1, 1), testkit.ArtifactsAt)
	e.capture(e.captures, "nt-fix-login_after_x.png", testkit.TestImage(t, "png", 1, 1), testkit.ArtifactsAt)
	testkit.WriteFile(t, filepath.Join(e.docsDir, "nt-fix-login-qa-1.md"), "# nt-fix-login QA 1\n")
	testkit.WriteFile(t, filepath.Join(e.docsDir, "nt-fix-login-review.md"), "# login\n")
	testkit.WriteFile(t, filepath.Join(e.docsDir, "nt-fix-qa-1.md"), "# nt-fix QA 1\n")
	got := e.list("nt-fix")
	if len(got.Artifacts) != 1 || got.Artifacts[0].Name != "nt-fix_after_x.png" || len(got.Skipped) != 0 {
		t.Errorf("nt-fix's captures: %+v, skipped %+v", got.Artifacts, got.Skipped)
	}
	if len(got.Reports) != 1 || got.Reports[0].Name != "nt-fix-qa-1.md" || got.Handoff != nil {
		t.Errorf("nt-fix's reports %+v, hand-off %+v", got.Reports, got.Handoff)
	}
}

// A ticket with a space lists its space's captures, <space>/<docs folder>/qa, before artifact_dirs',
// which hold those of before the captures moved: the space's of a name hides theirs, the file route
// serves it, and the listing names the space's folder. Its QA reports and hand-off come from the
// space's docs folder, then docs_dir. A ticket without a space, or one whose docs folder is a link,
// lists artifact_dirs alone.
func TestArtifactsListSpace(t *testing.T) {
	e := newArtifactEnv(t)
	docs := e.cfg.EffectiveSpaceDocsFolder()
	at := func(s int) time.Time { return testkit.ArtifactsAt.Add(time.Duration(s) * time.Second) }
	before, after, old := testkit.TestImage(t, "png", 2, 3), testkit.TestImage(t, "png", 3, 2), testkit.TestImage(t, "jpeg", 4, 4)
	space := filepath.Join(e.spaces, "PROJ-1024")
	qa := filepath.Join(space, docs, configpkg.SpaceCapturesFolder)
	e.capture(qa, "proj-1024_before_account_overview.png", before, at(1))
	e.capture(qa, "proj-1024_after_account_overview.png", after, at(5))
	e.capture(e.captures, "proj-1024_after_account_overview.png", old, at(9))
	e.capture(e.captures, "proj-1024_live_onboarding.png", before, at(3))
	testkit.WriteStamped(t, filepath.Join(space, docs, "PROJ-1024-qa-2.md"), "# PROJ-1024 QA 2\n", at(6))
	testkit.WriteStamped(t, filepath.Join(space, docs, "PROJ-1024-review.md"), "# the hand-off\n", at(7))
	testkit.WriteStamped(t, filepath.Join(e.docsDir, "PROJ-1024-review.md"), "# the hand-off of before\n", at(8))
	testkit.WriteStamped(t, filepath.Join(e.docsDir, "PROJ-1024-qa-1.md"), "# PROJ-1024 QA 1\n", at(2))

	got := e.list("PROJ-1024")
	if got.SpaceFolder != qa || !slices.Equal(got.Folders, []string{qa, e.captures, e.second}) || len(got.Unreadable) != 0 {
		t.Errorf("space folder %q, folders %q, unreadable %q", got.SpaceFolder, got.Folders, got.Unreadable)
	}
	var listed []string
	for _, a := range got.Artifacts {
		listed = append(listed, strings.TrimPrefix(a.Path, e.dir+"/"))
	}
	want := []string{"ws/PROJ-1024/ticket-docs/qa/proj-1024_after_account_overview.png", "captures/proj-1024_live_onboarding.png",
		"ws/PROJ-1024/ticket-docs/qa/proj-1024_before_account_overview.png"}
	if !slices.Equal(listed, want) {
		t.Errorf("listed %q\nwant %q", listed, want)
	}
	if len(got.Skipped) != 1 || got.Skipped[0] != (artifactSkipped{Name: "proj-1024_after_account_overview.png", Folder: e.captures, Why: skipShadowed}) {
		t.Errorf("skipped %+v", got.Skipped)
	}
	if rec := e.get(fileURL("PROJ-1024", "proj-1024_after_account_overview.png")); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), after) {
		t.Errorf("the file route: %d, %d bytes", rec.Code, rec.Body.Len())
	}
	var reports []string
	for _, r := range got.Reports {
		reports = append(reports, strings.TrimPrefix(r.Path, e.dir+"/"))
	}
	if !slices.Equal(reports, []string{"ws/PROJ-1024/ticket-docs/PROJ-1024-qa-2.md", "docs/PROJ-1024-qa-1.md"}) || got.Handoff == nil ||
		got.Handoff.Markdown != "# the hand-off\n" {
		t.Errorf("reports %q, hand-off %+v", reports, got.Handoff)
	}

	if none := e.list("PROJ-1025"); none.SpaceFolder != "" || !slices.Equal(none.Folders, []string{e.captures, e.second}) {
		t.Errorf("a ticket without a space: %q, %q", none.SpaceFolder, none.Folders)
	}
	fresh := filepath.Join(e.spaces, "PROJ-1026")
	if err := os.MkdirAll(filepath.Join(fresh, "web"), 0o755); err != nil {
		t.Fatal(err)
	}
	freshQA := filepath.Join(fresh, docs, configpkg.SpaceCapturesFolder)
	if got := e.list("PROJ-1026"); got.SpaceFolder != freshQA || !slices.Equal(got.Folders, []string{freshQA, e.captures, e.second}) ||
		len(got.Unreadable) != 0 {
		t.Errorf("a space with no captures yet: %q, %q, unreadable %q", got.SpaceFolder, got.Folders, got.Unreadable)
	}
	if _, err := os.Lstat(filepath.Join(fresh, docs)); !os.IsNotExist(err) {
		t.Errorf("listing made the space's docs folder: %v", err)
	}

	elsewhere := filepath.Join(e.dir, "elsewhere")
	e.capture(filepath.Join(elsewhere, configpkg.SpaceCapturesFolder), "proj-1027_after_x.png", before, at(1))
	if err := os.MkdirAll(filepath.Join(e.spaces, "PROJ-1027"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, filepath.Join(e.spaces, "PROJ-1027", docs)); err != nil {
		t.Fatal(err)
	}
	linked := e.list("PROJ-1027")
	if linked.SpaceFolder != "" || len(linked.Artifacts) != 0 ||
		!slices.Equal(linked.Unreadable, []string{filepath.Join(e.spaces, "PROJ-1027", docs) + ": " + spacespkg.ErrNotOwnFolder.Error()}) {
		t.Errorf("a docs folder that is a link: space folder %q, %d captures, unreadable %q", linked.SpaceFolder, len(linked.Artifacts), linked.Unreadable)
	}
	if rec := e.get(fileURL("PROJ-1027", "proj-1027_after_x.png")); rec.Code != http.StatusNotFound {
		t.Errorf("a capture behind the link: %d", rec.Code)
	}
}

// In a folder anyone may write in, as /tmp is, a file named for a ticket that another user owns is no
// capture of it: the listing leaves it out, saying why, and the file route and findArtifact find none.
// The user's own file there is one, and a folder of the user's own takes a file whoever owns it.
func TestArtifactsOthersFiles(t *testing.T) {
	e := newArtifactEnv(t)
	if err := os.Chmod(e.second, 0o777|os.ModeSticky); err != nil {
		t.Fatal(err)
	}
	data := testkit.TestImage(t, "png", 2, 2)
	e.capture(e.second, "proj-1024_after_planted.png", data, testkit.ArtifactsAt)
	e.capture(e.captures, "proj-1024_after_own.png", data, testkit.ArtifactsAt.Add(time.Second))
	serverUID = func() int { return os.Geteuid() + 1 }
	t.Cleanup(func() { serverUID = os.Geteuid })

	got := e.list("PROJ-1024")
	if len(got.Artifacts) != 1 || got.Artifacts[0].Name != "proj-1024_after_own.png" {
		t.Errorf("listed %+v; want the private folder's alone", got.Artifacts)
	}
	if want := (artifactSkipped{Name: "proj-1024_after_planted.png", Folder: e.second, Why: skipOwner}); len(got.Skipped) != 1 || got.Skipped[0] != want {
		t.Errorf("skipped %+v", got.Skipped)
	}
	if rec := e.get(fileURL("PROJ-1024", "proj-1024_after_planted.png")); rec.Code != http.StatusNotFound {
		t.Errorf("another user's file served: %d", rec.Code)
	}
	if _, code, _ := findArtifact(e.cfg, "PROJ-1024", "proj-1024_after_planted.png"); code != http.StatusNotFound {
		t.Errorf("another user's file found: %d", code)
	}

	serverUID = os.Geteuid
	if got := e.list("PROJ-1024"); len(got.Artifacts) != 2 || len(got.Skipped) != 0 {
		t.Errorf("the user's own file in the open folder: %d listed, skipped %+v", len(got.Artifacts), got.Skipped)
	}
	if rec := e.get(fileURL("PROJ-1024", "proj-1024_after_planted.png")); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), data) {
		t.Errorf("the user's own file in the open folder: %d", rec.Code)
	}
}

// longAgo is the access time a watched folder is given, which listing it moves on.
var longAgo = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)

// folderWatch tells whether anything listed a folder since the watch began, by its access time, set
// long ago, which reading its entries moves on and a stat of it or of a file in it does not; on where
// the file system keeps access times, as a control folder showed. Its files' own are not watched: a
// scanner of new files may read them whatever the test does, and Workbench opens a capture only by a
// name it listed in its folder.
type folderWatch struct {
	t   *testing.T
	dir string
	on  bool
}

func watchFolder(t *testing.T, dir string) *folderWatch {
	t.Helper()
	control := filepath.Join(testkit.RealTempDir(t), "control")
	if err := os.Mkdir(control, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{control, dir} {
		fi, err := os.Lstat(d)
		if err == nil {
			err = os.Chtimes(d, longAgo, fi.ModTime())
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.ReadDir(control); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Lstat(control)
	return &folderWatch{t: t, dir: dir, on: err == nil && accessed(fi).After(longAgo)}
}

// unlisted fails the test when the folder was listed since the watch began.
func (w *folderWatch) unlisted() {
	w.t.Helper()
	if !w.on {
		w.t.Log("this file system keeps no access times: listings are not watched")
		return
	}
	if fi, err := os.Lstat(w.dir); err != nil || accessed(fi).After(longAgo) {
		w.t.Errorf("%s was listed (%v)", w.dir, err)
	}
}

// A default config reads no ~/Downloads, which macOS guards with a prompt that every build of
// Workbench must be allowed again: artifact_dirs is the temp directory, and the listing, the file
// route and findArtifact, for a ticket with a space and one without, find nothing of a Downloads
// holding their captures and never list it.
func TestDefaultConfigReadsNoDownloads(t *testing.T) {
	home := testkit.RealTempDir(t)
	t.Setenv("HOME", home)
	t.Setenv("XDG_CACHE_HOME", filepath.Join(home, ".cache"))
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, ".local", "share"))
	tmp, err := filepath.EvalSymlinks("/tmp")
	if err != nil {
		t.Fatal(err)
	}
	cfg := &configpkg.Config{Listen: "127.0.0.1:7878", Path: filepath.Join(home, ".config", "workbench", "config.json")}
	downloads := filepath.Join(home, "Downloads")
	qa := filepath.Join(cfg.EffectiveSpacesDir(), "WBDL-1", cfg.EffectiveSpaceDocsFolder(), configpkg.SpaceCapturesFolder)
	if err := os.MkdirAll(qa, 0o755); err != nil {
		t.Fatal(err)
	}
	captures := [][2]string{{"WBDL-1", "wbdl-1_after_watched.png"}, {"WBDL-2", "wbdl-2_after_watched.png"}}
	for _, c := range captures {
		testkit.WriteFile(t, filepath.Join(downloads, c[1]), string(testkit.TestImage(t, "png", 2, 2)))
	}
	watch := watchFolder(t, downloads)
	if got := cfg.EffectiveArtifactDirs(); !slices.Equal(got, []string{tmp}) {
		t.Fatalf("artifact_dirs by default: %q, want %q", got, tmp)
	}
	mux := http.NewServeMux()
	registerArtifacts(server.ServerWith(cfg), mux)
	for _, c := range captures {
		key, name := c[0], c[1]
		rec := testkit.Call(t, mux, "GET", "/api/artifacts?key="+key, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("listing %s: %d %s", key, rec.Code, rec.Body)
		}
		l := testkit.Decode[artifactList](t, rec)
		want := []string{tmp}
		if key == "WBDL-1" {
			want = []string{qa, tmp}
		}
		if !slices.Equal(l.Folders, want) || len(l.Artifacts) != 0 || len(l.Unreadable) != 0 {
			t.Errorf("%s: folders %q, captures %+v, unreadable %q", key, l.Folders, l.Artifacts, l.Unreadable)
		}
		if rec := testkit.Call(t, mux, "GET", fileURL(key, name), nil); rec.Code != http.StatusNotFound {
			t.Errorf("%s's capture in Downloads served: %d", key, rec.Code)
		}
		if _, code, _ := findArtifact(cfg, key, name); code != http.StatusNotFound {
			t.Errorf("%s's capture in Downloads found: %d", key, code)
		}
	}
	watch.unlisted()
}

// A listing names the newest maxArtifacts captures, and says more were left out.
func TestArtifactsListCap(t *testing.T) {
	e := newArtifactEnv(t)
	data := testkit.TestImage(t, "png", 1, 1)
	for i := range maxArtifacts + 1 {
		e.capture(e.captures, "proj-1_after_s"+strconv.Itoa(1000+i)+".png", data, testkit.ArtifactsAt.Add(time.Duration(i)*time.Second))
	}
	got := e.list("PROJ-1")
	if len(got.Artifacts) != maxArtifacts || !got.More || got.Artifacts[0].Name != "proj-1_after_s2000.png" ||
		got.Artifacts[maxArtifacts-1].Name != "proj-1_after_s1001.png" {
		t.Errorf("%d listed, more %v, from %s to %s", len(got.Artifacts), got.More, got.Artifacts[0].Name, got.Artifacts[len(got.Artifacts)-1].Name)
	}
}

// The file route serves a capture listed, as the type of its name and only when its bytes are of
// it, sandboxed, for this origin alone; the browser keeps it for good under the v of the file it
// has, and asks again otherwise. Nothing but a capture's exact name in a folder is served.
func TestArtifactFile(t *testing.T) {
	e := newArtifactEnv(t)
	pngData := testkit.TestImage(t, "png", 2, 3)
	name := "proj-1024_after_account_overview.png"
	path := e.capture(e.captures, name, pngData, testkit.ArtifactsAt)
	v := versionOf(testkit.ArtifactsAt, len(pngData))
	if got := e.list("PROJ-1024"); len(got.Artifacts) != 1 || got.Artifacts[0].URL != fileURL("PROJ-1024", name, "v", v) {
		t.Fatalf("listing: %+v", got.Artifacts)
	}

	rec := e.get(fileURL("PROJ-1024", name, "v", v))
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), pngData) {
		t.Fatalf("the capture: %d, %d bytes", rec.Code, rec.Body.Len())
	}
	etag := `"` + v + `"`
	for header, want := range map[string]string{"Content-Type": "image/png", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
		"Cross-Origin-Resource-Policy": "same-origin", "Content-Disposition": "inline; filename=" + name, "ETag": etag,
		"Cache-Control": "private, max-age=31536000, immutable", "Last-Modified": testkit.ArtifactsAt.Format(http.TimeFormat)} {
		if got := rec.Header().Get(header); got != want {
			t.Errorf("%s: %q, want %q", header, got, want)
		}
	}
	for _, query := range [][]string{nil, {"v", "1-2"}} {
		rec := e.get(fileURL("PROJ-1024", name, query...))
		if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "private, no-cache" || rec.Header().Get("ETag") != etag {
			t.Errorf("v %q: %d, Cache-Control %q, ETag %q", query, rec.Code, rec.Header().Get("Cache-Control"), rec.Header().Get("ETag"))
		}
	}
	if rec := e.get(fileURL("PROJ-1024", name), "If-None-Match", etag); rec.Code != http.StatusNotModified {
		t.Errorf("a revalidation: %d", rec.Code)
	}
	if rec := e.request("HEAD", fileURL("PROJ-1024", name)); rec.Code != http.StatusOK || rec.Body.Len() != 0 ||
		rec.Header().Get("Content-Length") != strconv.Itoa(len(pngData)) {
		t.Errorf("HEAD: %d, %d bytes, length %q", rec.Code, rec.Body.Len(), rec.Header().Get("Content-Length"))
	}
	if rec := e.get(fileURL("PROJ-1024", name), "Range", "bytes=0-3"); rec.Code != http.StatusPartialContent || !bytes.Equal(rec.Body.Bytes(), pngData[:4]) {
		t.Errorf("a range: %d %q", rec.Code, rec.Body)
	}
	if rec := e.get(fileURL("PROJ-1024", name), "Range", "bytes=99999-"); rec.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Errorf("a range past the end: %d", rec.Code)
	}
	if rec := e.request("POST", fileURL("PROJ-1024", name)); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST: %d", rec.Code)
	}
	legacy := "proj1024_after_moss_wall.png"
	e.capture(e.second, legacy, pngData, testkit.ArtifactsAt)
	if rec := e.get(fileURL("PROJ-1024", legacy)); rec.Code != http.StatusOK {
		t.Errorf("a capture of the second folder, named without the key's hyphen: %d %s", rec.Code, rec.Body)
	}

	e.capture(e.captures, "proj-1023_after_x.png", pngData, testkit.ArtifactsAt)
	e.capture(e.captures, "proj-1024_after_fake.png", []byte("<html><script>alert(1)</script></html>"), testkit.ArtifactsAt)
	if err := os.Mkdir(filepath.Join(e.captures, "proj-1024_after_dir.png"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(e.captures, "proj-1024_after_pipe.png"), 0o600); err != nil {
		t.Fatal(err)
	}
	e.capture(e.dir, "secret.png", pngData, testkit.ArtifactsAt)
	for _, tc := range []struct{ key, name string }{
		{"PROJ-1024", "proj-1024_after_nothing.png"}, {"PROJ-1024", "proj-1023_after_x.png"}, {"PROJ-1023", "proj-1024_after_account_overview.png"},
		{"PROJ-1024", "../secret.png"}, {"PROJ-1024", "proj-1024_after_../../secret.png"}, {"PROJ-1024", "proj-1024_x/../../secret.png"},
		{"PROJ-1024", "PROJ-1024_AFTER_ACCOUNT_OVERVIEW.PNG"}, {"PROJ-1024", "proj-1024_after_dir.png"}, {"PROJ-1024", "proj-1024_after_pipe.png"},
		{"PROJ-1024", ""},
	} {
		if rec := e.get(fileURL(tc.key, tc.name)); rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "" {
			t.Errorf("%s %q: %d %s, Cache-Control %q", tc.key, tc.name, rec.Code, rec.Body, rec.Header().Get("Cache-Control"))
		}
	}
	if rec := e.get(fileURL("PROJ-1024", "proj-1024_after_fake.png")); rec.Code != http.StatusUnsupportedMediaType ||
		strings.TrimSpace(rec.Body.String()) != "its bytes are not a PNG image" {
		t.Errorf("HTML named as a PNG: %d %q", rec.Code, rec.Body)
	}

	// A symlink swapped in after the listing is never followed.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.dir, "secret.png"), path); err != nil {
		t.Fatal(err)
	}
	if rec := e.get(fileURL("PROJ-1024", name, "v", v)); rec.Code != http.StatusNotFound {
		t.Errorf("a symlink swapped in: %d", rec.Code)
	}
}

// A thumbnail is a JPEG over white whose longest edge is at most the size asked, never enlarged, of
// a PNG, a JPEG or a GIF's first frame, kept in the cache folder and served from there after; no
// other type, nor an image too big to decode, gets one.
func TestArtifactThumb(t *testing.T) {
	e := newArtifactEnv(t)
	thumb := func(name string, size int) (*httptest.ResponseRecorder, image.Image) {
		t.Helper()
		rec := e.get(fileURL("PROJ-1024", name, "thumb", strconv.Itoa(size)))
		if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/jpeg" {
			t.Fatalf("%s at %d: %d %v %s", name, size, rec.Code, rec.Header(), rec.Body)
		}
		img, err := jpeg.Decode(bytes.NewReader(rec.Body.Bytes()))
		if err != nil {
			t.Fatalf("%s at %d: %v", name, size, err)
		}
		return rec, img
	}
	wide := e.capture(e.captures, "proj-1024_after_wide.png", testkit.TestImage(t, "png", 960, 600), testkit.ArtifactsAt)
	rec, img := thumb("proj-1024_after_wide.png", 480)
	if b := img.Bounds(); b.Dx() != 480 || b.Dy() != 300 {
		t.Errorf("960×600 at 480: %v", b)
	}
	v := versionOf(testkit.ArtifactsAt, int(fileSize(t, wide)))
	for header, want := range map[string]string{"ETag": `"` + v + `-t480"`, "Content-Disposition": "inline; filename=proj-1024_after_wide.png.jpg",
		"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "private, no-cache"} {
		if got := rec.Header().Get(header); got != want {
			t.Errorf("%s: %q, want %q", header, got, want)
		}
	}
	if rec := e.get(fileURL("PROJ-1024", "proj-1024_after_wide.png", "thumb", "480", "v", v)); rec.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Errorf("a thumbnail of the version listed: Cache-Control %q", rec.Header().Get("Cache-Control"))
	}
	e.capture(e.captures, "proj-1024_after_tall.jpg", testkit.TestImage(t, "jpeg", 300, 900), testkit.ArtifactsAt)
	if _, img := thumb("proj-1024_after_tall.jpg", 240); img.Bounds().Dx() != 80 || img.Bounds().Dy() != 240 {
		t.Errorf("300×900 at 240: %v", img.Bounds())
	}
	e.capture(e.captures, "proj-1024_after_small.png", testkit.TestImage(t, "png", 100, 50), testkit.ArtifactsAt)
	if _, img := thumb("proj-1024_after_small.png", 240); img.Bounds().Dx() != 100 || img.Bounds().Dy() != 50 {
		t.Errorf("100×50 at 240 is enlarged: %v", img.Bounds())
	}

	// A GIF's first frame, and transparency over white.
	red, blue := image.NewPaletted(image.Rect(0, 0, 10, 10), color.Palette{color.RGBA{R: 255, G: 0, B: 0, A: 255}}), image.NewPaletted(image.Rect(0, 0, 10, 10), color.Palette{color.RGBA{R: 0, G: 0, B: 255, A: 255}})
	var anim bytes.Buffer
	if err := gif.EncodeAll(&anim, &gif.GIF{Image: []*image.Paletted{red, blue}, Delay: []int{10, 10}}); err != nil {
		t.Fatal(err)
	}
	e.capture(e.captures, "proj-1024_live_flow.gif", anim.Bytes(), testkit.ArtifactsAt)
	if _, img := thumb("proj-1024_live_flow.gif", 240); !nearly(img.At(5, 5), color.RGBA{R: 255, G: 0, B: 0, A: 255}) {
		t.Errorf("a GIF's thumbnail at its centre: %v, want its first frame's red", img.At(5, 5))
	}
	e.capture(e.captures, "proj-1024_after_clear.png", testkit.EncodePNG(t, image.NewNRGBA(image.Rect(0, 0, 8, 8))), testkit.ArtifactsAt)
	if _, img := thumb("proj-1024_after_clear.png", 240); !nearly(img.At(4, 4), color.White) {
		t.Errorf("a transparent PNG's thumbnail: %v, want white", img.At(4, 4))
	}

	// Kept: the cache folder's file answers the next request.
	kept, _ := filepath.Glob(filepath.Join(e.thumbs, "*.jpg"))
	if len(kept) != 5 {
		t.Fatalf("thumbnails kept: %q", kept)
	}
	if fi, err := os.Stat(e.thumbs); err != nil || fi.Mode().Perm() != 0o700 {
		t.Errorf("the cache folder: %v %v", fi, err)
	}
	marker := testkit.TestImage(t, "jpeg", 7, 7)
	wideThumb := filepath.Join(e.thumbs, thumbName(wide, fileSize(t, wide), testkit.ArtifactsAt, 480))
	if err := os.WriteFile(wideThumb, marker, 0o600); err != nil {
		t.Fatal(err)
	}
	if rec := e.get(fileURL("PROJ-1024", "proj-1024_after_wide.png", "thumb", "480")); !bytes.Equal(rec.Body.Bytes(), marker) {
		t.Errorf("the second request made the thumbnail again: %d bytes", rec.Body.Len())
	}

	e.capture(e.captures, "proj-1024_after_flow.webp", testkit.TestWebP, testkit.ArtifactsAt)
	e.capture(e.captures, "proj-1024_after_flow.mp4", testkit.TestMP4, testkit.ArtifactsAt)
	e.capture(e.captures, "proj-1024_after_vast.png", pngClaiming(t, 20000, 20000), testkit.ArtifactsAt)
	e.capture(e.captures, "proj-1024_after_strip.png", pngClaimingDepth(t, 1, 40000, 8, pngGray), testkit.ArtifactsAt)
	e.capture(e.captures, "proj-1024_after_deep.png", pngClaimingDepth(t, 8000, 8000, 16, pngRGBA), testkit.ArtifactsAt)
	for _, tc := range []struct {
		name, thumb string
		code        int
		says        string
	}{
		{"proj-1024_after_flow.webp", "240", http.StatusUnsupportedMediaType, "no thumbnail for this type"},
		{"proj-1024_after_flow.mp4", "480", http.StatusUnsupportedMediaType, "no thumbnail for this type"},
		{"proj-1024_after_vast.png", "240", http.StatusUnsupportedMediaType, "no thumbnail of this capture: it is 20000×20000, more than 100 megapixels"},
		{"proj-1024_after_strip.png", "240", http.StatusUnsupportedMediaType, "no thumbnail of this capture: it is 1×40000, more than 32768 pixels on a side"},
		{"proj-1024_after_deep.png", "480", http.StatusUnsupportedMediaType, "no thumbnail of this capture: it is 8000×8000 at 8 bytes a pixel, more than 400 MB decoded"},
		{"proj-1024_after_wide.png", "500", http.StatusBadRequest, `bad thumb "500": 240, 480 or 960`},
		{"proj-1024_after_wide.png", "x", http.StatusBadRequest, `bad thumb "x": 240, 480 or 960`},
	} {
		if rec := e.get(fileURL("PROJ-1024", tc.name, "thumb", tc.thumb)); rec.Code != tc.code || strings.TrimSpace(rec.Body.String()) != tc.says {
			t.Errorf("%s at %s: %d %q, want %d %q", tc.name, tc.thumb, rec.Code, rec.Body, tc.code, tc.says)
		}
	}
	if kept, _ := filepath.Glob(filepath.Join(e.thumbs, "*.jpg")); len(kept) != 5 {
		t.Errorf("thumbnails kept after the refusals: %q", kept)
	}
	// the listing offers no thumbnail the route refuses: the page loads such a capture itself
	refused := map[string]bool{"proj-1024_after_flow.webp": true, "proj-1024_after_flow.mp4": true, "proj-1024_after_vast.png": true,
		"proj-1024_after_strip.png": true, "proj-1024_after_deep.png": true}
	for _, a := range e.list("PROJ-1024").Artifacts {
		if a.Thumbs == refused[a.Name] {
			t.Errorf("%s: thumbs %v", a.Name, a.Thumbs)
		}
	}
}

// The PNG colour types the tests' headers claim.
const (
	pngGray = 0
	pngRGBA = 6
)

// pngClaimingDepth is a PNG whose header says it is w×h of colour type ct at depth bits a channel,
// with no pixels after it.
func pngClaimingDepth(t *testing.T, w, h int, depth, ct byte) []byte {
	t.Helper()
	data := pngClaiming(t, w, h)
	data[24], data[25] = depth, ct
	binary.BigEndian.PutUint32(data[29:], crc32.ChecksumIEEE(data[12:29]))
	return data
}

// Workbench decodes an image within a side, a count of pixels and the bytes its pixels take decoded,
// which 16-bit colour doubles: what a header says, before anything is decoded.
func TestDrawable(t *testing.T) {
	for _, tc := range []struct {
		w, h  int
		model color.Model
		says  string // "" for an image decoded
	}{
		{10_000, 10_000, color.RGBAModel, ""},
		{10_000, 10_000, color.NRGBAModel, ""},
		{10_000, 10_000, color.Gray16Model, ""},
		{10_000, 10_000, color.YCbCrModel, ""},
		{10_000, 10_000, color.Palette{color.Black}, ""},
		{5_000, 5_000, nil, ""},
		{8_000, 8_000, nil, "it is 8000×8000 at 8 bytes a pixel, more than 400 MB decoded"},
		{7_000, 7_000, color.NRGBA64Model, ""},
		{8_000, 8_000, color.NRGBA64Model, "it is 8000×8000 at 8 bytes a pixel, more than 400 MB decoded"},
		{8_000, 8_000, color.RGBA64Model, "it is 8000×8000 at 8 bytes a pixel, more than 400 MB decoded"},
		{1, 100_000_000, color.GrayModel, "it is 1×100000000, more than 32768 pixels on a side"},
		{32_768, 3_000, color.GrayModel, ""},
		{20_000, 20_000, color.GrayModel, "it is 20000×20000, more than 100 megapixels"},
		{0, 5, color.GrayModel, "it has no pixels"},
	} {
		got := ""
		if err := drawable(image.Config{Width: tc.w, Height: tc.h, ColorModel: tc.model}); err != nil {
			got = err.Error()
		}
		if got != tc.says {
			t.Errorf("%d×%d %T: %q, want %q", tc.w, tc.h, tc.model, got, tc.says)
		}
	}
}

// boxScale gives each pixel the average of the premultiplied colour of the area it covers, whatever
// the image's type: a row at a time, as if the image were RGBA first.
func TestBoxScale(t *testing.T) {
	rnd := uint32(7)
	next := func() uint8 { rnd = rnd*1664525 + 1013904223; return uint8(rnd >> 24) }
	src := image.NewRGBA(image.Rect(0, 0, 37, 23))
	for i := 0; i < len(src.Pix); i += 4 {
		a := next()
		src.Pix[i+3] = a
		for c := range 3 {
			src.Pix[i+c] = uint8(uint32(next()) * uint32(a) / 255)
		}
	}
	size := image.Pt(10, 7)
	got := boxScale(src, size)
	sx, sy := 37.0/10, 23.0/7
	for y := range size.Y {
		for x := range size.X {
			var want [4]float64
			for j := range 23 {
				dy := math.Min(float64(j+1), float64(y+1)*sy) - math.Max(float64(j), float64(y)*sy)
				for i := range 37 {
					dx := math.Min(float64(i+1), float64(x+1)*sx) - math.Max(float64(i), float64(x)*sx)
					if dx <= 0 || dy <= 0 {
						continue
					}
					for c := range 4 {
						want[c] += float64(src.Pix[src.PixOffset(i, j)+c]) * dx * dy / (sx * sy)
					}
				}
			}
			for c := range 4 {
				if d := math.Abs(float64(got.Pix[got.PixOffset(x, y)+c]) - want[c]); d > 0.51 {
					t.Fatalf("pixel %d,%d channel %d: %d, want %.2f", x, y, c, got.Pix[got.PixOffset(x, y)+c], want[c])
				}
			}
		}
	}
	// another type of image scales as its RGBA does, and a span of a hundred million pixels is a span
	paletted := image.NewPaletted(image.Rect(3, 5, 40, 28), color.Palette{color.Transparent, color.RGBA{R: 200, G: 10, B: 10, A: 255}, color.NRGBA{R: 0, G: 0, B: 255, A: 128}})
	for i := range paletted.Pix {
		paletted.Pix[i] = next() % 3
	}
	if a, b := boxScale(paletted, size), boxScale(rgbaOf(paletted), size); !bytes.Equal(a.Pix, b.Pix) {
		t.Errorf("a paletted image scales otherwise than its RGBA")
	}
	spans := boxSpans(100_000_000, 240)
	for i, s := range spans {
		sum := s.firstShare
		if s.last > s.first {
			sum += s.lastShare + float64(s.last-s.first-1)*s.inner
		}
		if math.Abs(sum-1) > 1e-6 {
			t.Fatalf("span %d of %d: its shares add up to %v", i, len(spans), sum)
		}
	}
}

// A thumbnail holds no copy of the image it scales, which is all a large one's decoding costs.
func TestThumbnailHoldsNoCopy(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 4000, 3000))
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	if _, err := thumbnail(img, 480, orientNormal); err != nil {
		t.Fatal(err)
	}
	runtime.ReadMemStats(&after)
	if made, held := after.TotalAlloc-before.TotalAlloc, uint64(len(img.Pix)); made > held/8 {
		t.Errorf("a thumbnail of a %d-byte image allocated %d bytes", held, made)
	}
}

// The thumbnails made longest ago go once the folder holds too many of them or too many bytes;
// files of other names stay.
func TestPruneThumbs(t *testing.T) {
	dir := t.TempDir()
	var names []string
	for i := range 6 {
		name := thumbName("/x.png", 1, testkit.ArtifactsAt, i)
		testkit.WriteStamped(t, filepath.Join(dir, name), strings.Repeat("j", 10), testkit.ArtifactsAt.Add(time.Duration(i)*time.Minute))
		names = append(names, name)
	}
	testkit.WriteStamped(t, filepath.Join(dir, "notes.txt"), "mine", testkit.ArtifactsAt)
	pruneThumbs(dir, 3, 1000, 6, 1000)
	if left := fsx.DirNames(dir); len(left) != 7 {
		t.Errorf("under the limits: %q", left)
	}
	pruneThumbs(dir, 3, 1000, 5, 1000)
	if left := fsx.DirNames(dir); !slices.Equal(left, slices.Sorted(slices.Values(append(slices.Clone(names[3:]), "notes.txt")))) {
		t.Errorf("over the count: %q", left)
	}
	pruneThumbs(dir, 3, 15, 5, 25)
	if left := fsx.DirNames(dir); !slices.Equal(left, []string{names[5], "notes.txt"}) {
		t.Errorf("over the bytes: %q", left)
	}
}

// Elsewhere than the attachments are kept, GET /api/artifacts answers 403 saying why, as plain text,
// and the file route is no route: GET / takes its path, as the server's static files do.
func TestArtifactsRoutesOff(t *testing.T) {
	dir := t.TempDir()
	for name, c := range map[string]struct {
		cfg  *configpkg.Config
		says string // "" for a server that shows them
	}{
		"no config file":  {&configpkg.Config{Listen: "127.0.0.1:7878", DocsDir: dir}, "this server shows no QA captures: they need a server started with a config file"},
		"remote":          {&configpkg.Config{Listen: "0.0.0.0:7878", Path: filepath.Join(dir, "config.json"), DocsDir: dir}, "this server shows no QA captures: they need a loopback listen, or allow_remote_terminals"},
		"remote, allowed": {&configpkg.Config{Listen: "0.0.0.0:7878", AllowRemoteTerminals: true, Path: filepath.Join(dir, "config.json"), DocsDir: dir, SpacesDir: dir, ArtifactDirs: []string{dir}}, ""},
	} {
		mux := http.NewServeMux()
		mux.Handle("GET /", http.NotFoundHandler())
		registerArtifacts(server.ServerWith(c.cfg), mux)
		rec := testkit.Call(t, mux, "GET", "/api/artifacts?key=PROJ-1024", nil)
		_, pattern := mux.Handler(httptest.NewRequest("GET", fileURL("PROJ-1024", "proj-1024_after_x.png"), nil))
		switch {
		case c.says == "" && (rec.Code != http.StatusOK || pattern != "GET /api/artifacts/file"):
			t.Errorf("%s: %d %s, the file route %q", name, rec.Code, rec.Body, pattern)
		case c.says != "" && (rec.Code != http.StatusForbidden || strings.TrimSpace(rec.Body.String()) != c.says ||
			rec.Header().Get("Content-Type") != "text/plain; charset=utf-8" || pattern != "GET /"):
			t.Errorf("%s: %d %q %q, the file route %q", name, rec.Code, rec.Header().Get("Content-Type"), rec.Body, pattern)
		}
	}
}

// Refusals are plain text, as the server's other routes answer them, never JSON.
func TestArtifactsErrorsPlain(t *testing.T) {
	e := newArtifactEnv(t)
	e.capture(e.captures, "proj-1024_after_fake.png", []byte("not an image"), testkit.ArtifactsAt)
	for _, tc := range []struct {
		target string
		code   int
		says   string
	}{
		{"/api/artifacts?key=x_y", http.StatusBadRequest, `bad ticket key "x_y"`},
		{"/api/artifacts?key=nt-2026", http.StatusBadRequest, `bad ticket key "nt-2026"`},
		{fileURL("x_y", "x_y_after.png"), http.StatusBadRequest, `bad ticket key "x_y"`},
		{fileURL("PROJ-1024", "proj-1024_after_nothing.png"), http.StatusNotFound, "not a capture of PROJ-1024"},
		{fileURL("PROJ-1024", "proj-1024_after_fake.png"), http.StatusUnsupportedMediaType, "its bytes are not a PNG image"},
	} {
		rec := e.get(tc.target)
		if rec.Code != tc.code || strings.TrimSpace(rec.Body.String()) != tc.says || rec.Header().Get("Content-Type") != "text/plain; charset=utf-8" {
			t.Errorf("%s: %d %q %q, want %d %q", tc.target, rec.Code, rec.Header().Get("Content-Type"), rec.Body, tc.code, tc.says)
		}
	}
}

// nearly reports whether two colours differ by a JPEG's rounding at most.
func nearly(a, b color.Color) bool {
	ar, ag, ab, _ := a.RGBA()
	br, bg, bb, _ := b.RGBA()
	near := func(x, y uint32) bool { return max(x, y)-min(x, y) <= 12<<8 }
	return near(ar, br) && near(ag, bg) && near(ab, bb)
}

func fileSize(t *testing.T, path string) int64 {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return fi.Size()
}
