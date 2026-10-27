//go:build darwin || linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"image/png"
	"maps"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// Comments on QA captures in a ticket's review: their spots and annotated copies, what they refuse,
// how they go outdated, the rounds that send them and the feedback file's sections for them.

// The feedback file's words for comments on captures, as a ticket's session reads them.
const (
	mediaOnlyWords     = "The reviewer is still reviewing the code: change what these comments need, and say in the hand-off which files you changed."
	mediaIntroWords    = "These comments are on QA captures, not on lines of code. Each names the capture, the spot the reviewer marked in pixels from its top left, and an annotated copy, the whole capture with that spot drawn in pink: open the annotated copy with Read. Change the code each comment needs, capture that state's after evidence again under the same name on the redeployed build, and answer each comment by capture name in the hand-off's Review round section."
	mediaOutdatedWords = "The captures these comments were left on were taken again since, or are gone: each annotated copy shows what the reviewer saw. Check whether each comment still applies."
)

// mediaPNG is DEMO-7's after capture in these tests: a 200×100 PNG of one grey.
func mediaPNG(t *testing.T) []byte { return encodePNG(t, annotateBase(200, 100)) }

// mediaCaptures makes a captures folder the review env's artifact_dirs, holding DEMO-7's captures:
// an after PNG, a GIF, an MP4, a WebP, and a PNG whose bytes are none. It returns the folder.
func (e *reviewEnv) mediaCaptures(t *testing.T) string {
	t.Helper()
	captures := filepath.Join(e.root, "captures")
	e.srv.cfg.ArtifactDirs = []string{captures}
	for name, data := range map[string][]byte{"demo-7_after_invoice.png": mediaPNG(t), "demo-7_live_flow.gif": testImage(t, "gif", 40, 20),
		"demo-7_after_clip.mp4": testMP4, "demo-7_after_shot.webp": testWebP, "demo-7_after_fake.png": []byte("not a png")} {
		writeStamped(t, filepath.Join(captures, name), string(data), artifactsAt)
	}
	return captures
}

// mediaBody is a request adding a comment on a capture in DEMO-7's workspace: a box on its after PNG,
// media's fields set over it, a nil one taken out.
func (e *reviewEnv) mediaBody(media map[string]any, body string) map[string]any {
	m := map[string]any{"key": "DEMO-7", "name": "demo-7_after_invoice.png", "shape": shapeBox, "x": 0.1, "y": 0.2, "w": 0.5, "h": 0.3}
	maps.Copy(m, media)
	maps.DeleteFunc(m, func(_ string, v any) bool { return v == nil })
	return map[string]any{"workspace": e.ws, "kind": commentMedia, "media": m, "body": body}
}

// still keeps a w×h PNG for DEMO-7's review, in its space's attachments, as the page uploads the
// still of a frame.
func (e *reviewEnv) still(t *testing.T, w, h int) attachment {
	t.Helper()
	return keepImageFor(t, e.srv.cfg, "DEMO-7", encodePNG(t, annotateBase(w, h)))
}

// oneRepoTicket gives the env a ticket, DEMO-8, awaiting review, whose workspace is one repo whose
// branch changed main.go, and a capture of it, demo-8_after_home.png. It returns the workspace.
func (e *reviewEnv) oneRepoTicket(t *testing.T) string {
	t.Helper()
	ws := filepath.Join(e.spaces, "DEMO-8")
	writeFile(t, filepath.Join(ws, "main.go"), reviewBaseGo)
	git(t, ws, "init", "-q", "-b", "main")
	git(t, ws, "add", "-A")
	git(t, ws, "commit", "-q", "-m", "base")
	git(t, ws, "checkout", "-q", "-b", "me/DEMO-8")
	writeFile(t, filepath.Join(ws, "main.go"), reviewNewGo)
	writeFile(t, filepath.Join(e.tickets, "DEMO-8.json"), `{"key": "DEMO-8", "title": "One repo", "status": "awaiting-review"}`+"\n")
	e.srv.mu.Lock()
	e.srv.projects["demo-8"] = newProject(&projectConfig{ID: "demo-8", Name: "DEMO-8", Path: ws, Auto: true}, e.srv)
	e.srv.mu.Unlock()
	captures := filepath.Join(e.root, "captures")
	e.srv.cfg.ArtifactDirs = []string{captures}
	writeStamped(t, filepath.Join(captures, "demo-8_after_home.png"), string(mediaPNG(t)), artifactsAt)
	return ws
}

// A comment on a capture keeps where the capture was found, its type, size, mtime and sum, the width
// and height of the image its spot is on, the spot rounded, and an annotated copy kept as an
// attachment of its ticket's review, in its space's docs folder's attachments, which ticket clean
// removes; a frame of a GIF or a video keeps its time, frame and still, one kept in docs_dir's
// attachments, as before stills went to the space, taken too. A comment on lines has no kind and no
// media in its JSON.
func TestMediaCommentCreate(t *testing.T) {
	e := newReviewEnv(t)
	captures := e.mediaCaptures(t)
	capture := mediaPNG(t)
	sum := sha256.Sum256(capture)
	box := e.comment(t, e.mediaBody(map[string]any{"x": 0.123456789}, "  Use sentence case.  "))
	if box.Kind != commentMedia || box.File != "" || box.Side != "" || box.Start != 0 || box.End != 0 || box.Anchor != "" || box.Hunk != "" ||
		box.Status != reviewDraft || box.Round != 0 || box.Body != "Use sentence case." || len(box.ID) != 8 || box.Created.IsZero() {
		t.Errorf("the comment: %+v", box)
	}
	got := box.Media
	if !got.Modified.Equal(artifactsAt) {
		t.Errorf("modified %v, want %v", got.Modified, artifactsAt)
	}
	got.Modified = time.Time{}
	want := reviewMedia{Key: "DEMO-7", Name: "demo-7_after_invoice.png", Path: filepath.Join(captures, "demo-7_after_invoice.png"), Type: "image/png",
		Size: int64(len(capture)), Sum: "sha256:" + hex.EncodeToString(sum[:]), Width: 200, Height: 100, Shape: shapeBox, X: 0.12346, Y: 0.2, W: 0.5, H: 0.3,
		Annotated: got.Annotated, AnnotatedURL: got.AnnotatedURL}
	if got != want {
		t.Errorf("its media: %+v\nwant %+v", got, want)
	}
	kept, err := attachmentOf(e.srv.cfg, "DEMO-7", got.Annotated)
	if err != nil || kept.URL != got.AnnotatedURL || kept.Type != "image/png" || !strings.HasPrefix(got.AnnotatedURL, "/api/attachments/DEMO-7/") ||
		filepath.Dir(filepath.Dir(got.Annotated)) != filepath.Join(e.docs, attachmentsFolder) {
		t.Fatalf("the annotated copy %s: %+v, %v", got.Annotated, kept, err)
	}
	copied, err := png.Decode(bytes.NewReader([]byte(readText(t, got.Annotated))))
	if err != nil || copied.Bounds().Dx() != 200 || copied.Bounds().Dy() != 100 {
		t.Fatalf("the annotated copy: %v, %v", copied, err)
	}
	// The box covers x 25 to 124, y 20 to 49: its ring starts two pixels out.
	if c, want := copied.At(23, 30), annotateRing; !nearly(c, want) {
		t.Errorf("the copy's ring: %v", c)
	}
	if c := copied.At(25, 30); !nearly(c, annotateGrey) {
		t.Errorf("the copy inside the box: %v", c)
	}

	point := e.comment(t, e.mediaBody(map[string]any{"shape": shapePoint, "x": 0.5, "y": 0.5, "w": nil, "h": nil}, "Here."))
	if m := point.Media; m.Shape != shapePoint || m.X != 0.5 || m.Y != 0.5 || m.W != 0 || m.H != 0 || m.Annotated == got.Annotated {
		t.Errorf("a point: %+v", m)
	}

	still := e.still(t, 40, 20)
	frame := e.comment(t, e.mediaBody(map[string]any{"name": "demo-7_live_flow.gif", "time": 4.20049, "frame": 37, "still": still.Path}, "The car."))
	gifSum := sha256.Sum256(testImage(t, "gif", 40, 20))
	if m := frame.Media; m.Type != "image/gif" || m.Time == nil || *m.Time != 4.2 || m.Frame == nil || *m.Frame != 37 || m.Still != still.Path ||
		m.Width != 40 || m.Height != 20 || m.Sum != "sha256:"+hex.EncodeToString(gifSum[:]) {
		t.Errorf("a GIF's frame: %+v", m)
	}
	clip := e.comment(t, e.mediaBody(map[string]any{"name": "demo-7_after_clip.mp4", "time": 12.5, "still": still.Path}, "A video's frame."))
	if m := clip.Media; m.Type != "video/mp4" || m.Time == nil || *m.Time != 12.5 || m.Frame != nil || m.Still != still.Path {
		t.Errorf("a video's frame: %+v", m)
	}
	webp := e.comment(t, e.mediaBody(map[string]any{"name": "demo-7_after_shot.webp", "still": still.Path}, "A WebP."))
	if m := webp.Media; m.Type != "image/webp" || m.Time != nil || m.Still != still.Path || m.Width != 40 {
		t.Errorf("a WebP: %+v", m)
	}
	before := keepImage(t, e.srv.cfg, encodePNG(t, annotateBase(40, 20)))
	if m := e.comment(t, e.mediaBody(map[string]any{"name": "demo-7_after_shot.webp", "still": before.Path}, "Of before.")).Media; m.Still != before.Path {
		t.Errorf("a still of docs_dir's: %+v", m)
	}

	v := e.get(t, e.ws)
	if c := commentOf(t, v, frame.ID); c.Kind != commentMedia || c.Media.Annotated != frame.Media.Annotated || *c.Media.Frame != 37 {
		t.Errorf("the review lists %+v", c)
	}
	rec := call(t, e.mux, "POST", "/api/reviews/comments", map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"media"`) || strings.Contains(rec.Body.String(), `"kind"`) {
		t.Errorf("a comment on lines: %d %s", rec.Code, rec.Body)
	}
	if s := e.rv.summary(e.ws); s == nil || s.Open != 7 || s.Drafts != 7 {
		t.Errorf("the card's summary: %+v", s)
	}
}

// A comment on a capture is refused, with nothing kept, unless its workspace is its ticket's, its
// capture is one of the ticket's whose bytes are of its type, its spot lies on the image, its frame
// and still go with the capture's type, and its box covers two pixels each way.
func TestMediaCommentRefused(t *testing.T) {
	e := newReviewEnv(t)
	captures := e.mediaCaptures(t)
	writeStamped(t, filepath.Join(captures, "demo-7_after_vast.png"), string(pngClaiming(t, 20000, 20000)), artifactsAt)
	still := e.still(t, 40, 20)
	jpg := keepImage(t, e.srv.cfg, testImage(t, "jpeg", 4, 4))
	outside := filepath.Join(e.root, "still.png")
	writeFile(t, outside, string(encodePNG(t, annotateBase(40, 20))))
	if err := os.MkdirAll(filepath.Join(e.spaces, "DEMO-9"), 0o755); err != nil {
		t.Fatal(err)
	}
	another := keepImageFor(t, e.srv.cfg, "DEMO-9", encodePNG(t, annotateBase(40, 20)))
	gifFrame := func(more map[string]any) map[string]any {
		m := map[string]any{"name": "demo-7_live_flow.gif", "shape": shapePoint, "x": 0.5, "y": 0.5, "w": nil, "h": nil, "time": 1.5, "frame": 3, "still": still.Path}
		maps.Copy(m, more)
		return m
	}
	with := func(body map[string]any, k string, v any) map[string]any {
		body[k] = v
		if v == nil {
			delete(body, k)
		}
		return body
	}
	const badBox, badPoint, stillWords = "bad box ", "bad point ", "the still must be a PNG image kept in the attachments folder"
	for _, tc := range []struct {
		name string
		body map[string]any
		code int
		says string
	}{
		{"a workspace of no ticket", with(e.mediaBody(nil, "x"), "workspace", e.proj), http.StatusBadRequest,
			"comments on captures go in a ticket's workspace: " + e.proj + " is none"},
		{"another ticket's capture", e.mediaBody(map[string]any{"key": "DEMO-8", "name": "demo-8_after_x.png"}, "x"), http.StatusBadRequest,
			"DEMO-8's captures cannot be commented on in DEMO-7's review"},
		{"a key of no ticket", e.mediaBody(map[string]any{"key": "x_y"}, "x"), http.StatusBadRequest, `bad ticket key "x_y"`},
		{"no media", with(e.mediaBody(nil, "x"), "media", nil), http.StatusBadRequest,
			"a comment on a capture names it and its spot: media {key, name, shape, x, y, w, h}"},
		{"a kind of no comment", with(e.mediaBody(nil, "x"), "kind", "x"), http.StatusBadRequest, `bad kind "x": media or doc, or none for lines of a file`},
		{"an unknown capture", e.mediaBody(map[string]any{"name": "demo-7_after_nothing.png"}, "x"), http.StatusNotFound, "not a capture of DEMO-7"},
		{"another key's name", e.mediaBody(map[string]any{"name": "demo-8_after_x.png"}, "x"), http.StatusNotFound, "not a capture of DEMO-7"},
		{"bytes of no PNG", e.mediaBody(map[string]any{"name": "demo-7_after_fake.png"}, "x"), http.StatusUnsupportedMediaType, "its bytes are not a PNG image"},
		{"x at 1", e.mediaBody(map[string]any{"x": 1}, "x"), http.StatusBadRequest, badBox},
		{"no width", e.mediaBody(map[string]any{"w": 0}, "x"), http.StatusBadRequest, badBox},
		{"past the right edge", e.mediaBody(map[string]any{"x": 0.6, "w": 0.5}, "x"), http.StatusBadRequest, badBox},
		{"above the top", e.mediaBody(map[string]any{"y": -0.1}, "x"), http.StatusBadRequest, badBox},
		{"a point with a width", e.mediaBody(map[string]any{"shape": shapePoint, "h": nil}, "x"), http.StatusBadRequest, badPoint},
		{"a point off the image", e.mediaBody(map[string]any{"shape": shapePoint, "x": 1.5, "w": nil, "h": nil}, "x"), http.StatusBadRequest, badPoint},
		{"a circle", e.mediaBody(map[string]any{"shape": "circle"}, "x"), http.StatusBadRequest, `bad shape "circle": box or point`},
		{"a time on a PNG", e.mediaBody(map[string]any{"time": 1}, "x"), http.StatusBadRequest, "a time goes with a GIF or a video"},
		{"a frame on a video", e.mediaBody(gifFrame(map[string]any{"name": "demo-7_after_clip.mp4"}), "x"), http.StatusBadRequest, "a frame goes with a GIF"},
		{"a time too late", e.mediaBody(gifFrame(map[string]any{"time": 86401}), "x"), http.StatusBadRequest, "bad time 86401: seconds from 0 to 86400"},
		{"a frame before the first", e.mediaBody(gifFrame(map[string]any{"frame": -1}), "x"), http.StatusBadRequest, "bad frame -1: from 0 to 100000"},
		{"a GIF without its still", e.mediaBody(gifFrame(map[string]any{"still": nil}), "x"), http.StatusBadRequest, "this capture needs the still of the frame you commented on"},
		{"a WebP without its still", e.mediaBody(map[string]any{"name": "demo-7_after_shot.webp"}, "x"), http.StatusBadRequest, "this capture needs the still of the frame you commented on"},
		{"a PNG with a still", e.mediaBody(map[string]any{"still": still.Path}, "x"), http.StatusBadRequest, "a still goes with a GIF, a video or a WebP image"},
		{"a still outside the attachments", e.mediaBody(gifFrame(map[string]any{"still": outside}), "x"), http.StatusBadRequest, stillWords},
		{"a still that is no PNG", e.mediaBody(gifFrame(map[string]any{"still": jpg.Path}), "x"), http.StatusBadRequest, stillWords},
		{"another ticket's still", e.mediaBody(gifFrame(map[string]any{"still": another.Path}), "x"), http.StatusBadRequest, stillWords},
		{"a box under 2 pixels", e.mediaBody(map[string]any{"x": 0.5, "y": 0.5, "w": 0.004, "h": 0.4}, "x"), http.StatusBadRequest, "draw a bigger box, or drop a point"},
		{"an image too big to draw on", e.mediaBody(map[string]any{"name": "demo-7_after_vast.png"}, "x"), http.StatusBadRequest,
			"cannot draw on the capture: it is 20000×20000, more than 100 megapixels"},
		{"an empty body", e.mediaBody(nil, " \n "), http.StatusBadRequest, "the comment is empty"},
	} {
		rec := call(t, e.mux, "POST", "/api/reviews/comments", tc.body)
		if rec.Code != tc.code || !strings.HasPrefix(strings.TrimSpace(rec.Body.String()), tc.says) {
			t.Errorf("%s: %d %q, want %d %q", tc.name, rec.Code, rec.Body, tc.code, tc.says)
		}
	}
	if v := e.get(t, e.ws); len(v.Comments) != 0 {
		t.Errorf("a refused comment was kept: %+v", v.Comments)
	}
	shared, _ := filepath.Glob(filepath.Join(e.docsDir, attachmentsFolder, "*", "*"))
	space, _ := filepath.Glob(filepath.Join(e.docs, attachmentsFolder, "*", "*"))
	if len(shared) != 1 || len(space) != 1 {
		t.Errorf("a refused comment kept an annotated copy: %q, %q", shared, space)
	}

	// A spot of numbers JSON cannot carry is refused all the same.
	for _, in := range []mediaRequest{{Shape: shapeBox, X: math.NaN(), Y: 0.1, W: 0.1, H: 0.1}, {Shape: shapeBox, X: 0.1, Y: 0.1, W: math.Inf(1), H: 0.1},
		{Shape: shapePoint, X: 0.5, Y: math.NaN()}} {
		if _, err := spotOf(in); err == nil {
			t.Errorf("spotOf(%+v) took it", in)
		}
	}
}

// A draft's spot moves, getting an annotated copy of its own; a comment's lines, capture and frame
// do not change, and a comment on lines has no spot to move. A view taken before the move keeps the
// spot it saw: the review stored is a copy, its media no pointer the move changed.
func TestMediaCommentUpdate(t *testing.T) {
	e := newReviewEnv(t)
	captures := e.mediaCaptures(t)
	c := e.comment(t, e.mediaBody(nil, "Fix."))
	e.rv.mu.Lock()
	before := e.rv.load(e.ws)
	e.rv.mu.Unlock()

	moved := e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "media": map[string]any{"shape": shapeBox, "x": 0.3, "y": 0.4, "w": 0.2, "h": 0.2}})
	if m := moved.Media; m.X != 0.3 || m.Y != 0.4 || m.W != 0.2 || m.Annotated == c.Media.Annotated || m.Path != c.Media.Path || m.Sum != c.Media.Sum ||
		m.Width != 200 || moved.Status != reviewDraft || moved.Body != "Fix." {
		t.Errorf("moved: %+v", moved)
	}
	if _, err := attachmentOf(e.srv.cfg, "DEMO-7", moved.Media.Annotated); err != nil {
		t.Errorf("the new copy: %v", err)
	}
	if was := before.Comments[0].Media; was.X != 0.1 || was.Annotated != c.Media.Annotated {
		t.Errorf("the review loaded before the move changed: %+v", was)
	}
	if m := e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "media": map[string]any{"x": 0.25, "y": 0.75, "w": 0.1, "h": 0.1}}).Media; m.Shape != shapeBox || m.X != 0.25 {
		t.Errorf("a move naming no shape keeps the comment's: %+v", m)
	}
	pointed := e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "media": map[string]any{"shape": shapePoint, "x": 0.5, "y": 0.5}, "body": "Fix it."})
	if m := pointed.Media; m.Shape != shapePoint || m.W != 0 || m.H != 0 || pointed.Body != "Fix it." {
		t.Errorf("moved to a point: %+v", pointed)
	}

	line := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	still := e.still(t, 40, 20)
	for _, tc := range []struct {
		name string
		body map[string]any
		code int
		says string
	}{
		{"lines on a capture", map[string]any{"id": c.ID, "start": 1}, http.StatusBadRequest, "a comment on a capture has no lines"},
		{"an anchor on a capture", map[string]any{"id": c.ID, "anchor": "x"}, http.StatusBadRequest, "a comment on a capture has no lines"},
		{"a spot on lines", map[string]any{"id": line.ID, "media": map[string]any{"shape": shapePoint, "x": 0.5, "y": 0.5}}, http.StatusBadRequest, "a comment on lines has no spot"},
		{"a bad spot", map[string]any{"id": c.ID, "media": map[string]any{"shape": shapeBox, "x": 1, "y": 0, "w": 0.1, "h": 0.1}}, http.StatusBadRequest, "bad box "},
		{"another capture", map[string]any{"id": c.ID, "media": map[string]any{"name": "demo-7_live_flow.gif", "x": 0.5, "y": 0.5}}, http.StatusBadRequest,
			"a comment keeps its capture: comment on another capture anew"},
		{"a frame", map[string]any{"id": c.ID, "media": map[string]any{"x": 0.5, "y": 0.5, "time": 2}}, http.StatusBadRequest,
			"a comment keeps its frame: comment on another frame anew"},
		{"a still", map[string]any{"id": c.ID, "media": map[string]any{"x": 0.5, "y": 0.5, "still": still.Path}}, http.StatusBadRequest,
			"a comment keeps its frame: comment on another frame anew"},
	} {
		tc.body["workspace"] = e.ws
		rec := call(t, e.mux, "POST", "/api/reviews/comments/update", tc.body)
		if rec.Code != tc.code || !strings.HasPrefix(strings.TrimSpace(rec.Body.String()), tc.says) {
			t.Errorf("%s: %d %q, want %d %q", tc.name, rec.Code, rec.Body, tc.code, tc.says)
		}
	}

	// A resolved comment moves once reopened; one whose capture changed since does not.
	e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "status": "resolved"})
	move := map[string]any{"workspace": e.ws, "id": c.ID, "media": map[string]any{"shape": shapePoint, "x": 0.2, "y": 0.2}}
	if rec := call(t, e.mux, "POST", "/api/reviews/comments/update", move); rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != "reopen the comment to move it" {
		t.Errorf("a resolved comment moved: %d %s", rec.Code, rec.Body)
	}
	e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "status": "open"})
	writeStamped(t, filepath.Join(captures, "demo-7_after_invoice.png"), string(encodePNG(t, annotateBase(200, 101))), artifactsAt.Add(time.Minute))
	if rec := call(t, e.mux, "POST", "/api/reviews/comments/update", move); rec.Code != http.StatusConflict ||
		strings.TrimSpace(rec.Body.String()) != "the capture changed since this comment: comment on it anew" {
		t.Errorf("a comment on a capture changed moved: %d %s", rec.Code, rec.Body)
	}
	if got := commentOf(t, e.get(t, e.ws), c.ID); got.Status != reviewOutdated {
		t.Fatalf("after the capture changed: %+v", got)
	}
	if rec := call(t, e.mux, "POST", "/api/reviews/comments/update", move); rec.Code != http.StatusBadRequest ||
		strings.TrimSpace(rec.Body.String()) != "the capture changed since this comment: comment on it anew" {
		t.Errorf("an outdated comment moved: %d %s", rec.Code, rec.Body)
	}
}

// Two versions of a comment on a capture are in the same place only with the same spot, frame and
// status, and the capture as they last found it: reanchor leaves alone a comment a request changed
// meanwhile.
func TestSamePlaceMedia(t *testing.T) {
	at, later := 1.5, 2.5
	base := reviewComment{Kind: commentMedia, Status: reviewDraft, Media: reviewMedia{Shape: shapeBox, X: 0.1, Y: 0.2, W: 0.3, H: 0.4, Size: 10,
		Modified: artifactsAt, Time: &at}}
	if !samePlace(base, base) {
		t.Error("a comment is not in its own place")
	}
	same := base
	same.Media.Time, same.Media.Modified = &[]float64{1.5}[0], artifactsAt.In(time.FixedZone("CEST", 2*3600))
	if !samePlace(base, same) {
		t.Error("equal times in other places are not the same")
	}
	for name, change := range map[string]func(*reviewComment){
		"x": func(c *reviewComment) { c.Media.X = 0.2 }, "y": func(c *reviewComment) { c.Media.Y = 0.1 }, "w": func(c *reviewComment) { c.Media.W = 0.5 },
		"h": func(c *reviewComment) { c.Media.H = 0.5 }, "shape": func(c *reviewComment) { c.Media.Shape = shapePoint },
		"path": func(c *reviewComment) { c.Media.Path = "/elsewhere/demo-7_after_invoice.png" },
		"size": func(c *reviewComment) { c.Media.Size = 11 }, "mtime": func(c *reviewComment) { c.Media.Modified = artifactsAt.Add(time.Nanosecond) },
		"gone": func(c *reviewComment) { c.Media.Gone = captureChanged }, "time": func(c *reviewComment) { c.Media.Time = &later },
		"frame": func(c *reviewComment) { c.Media.Frame = new(int) }, "status": func(c *reviewComment) { c.Status = reviewOutdated },
	} {
		c := base
		change(&c)
		if samePlace(base, c) || samePlace(c, base) {
			t.Errorf("a comment whose %s changed is in the same place", name)
		}
	}
}

// A comment on a capture goes outdated once its capture's bytes change, or the capture is gone or no
// regular file, and is open again once the bytes are back; the same bytes written again are no
// change, their size and mtime recorded. Its sum stays that of what was commented on.
func TestMediaCommentOutdated(t *testing.T) {
	e := newReviewEnv(t)
	captures := e.mediaCaptures(t)
	path := filepath.Join(captures, "demo-7_after_invoice.png")
	original, other := mediaPNG(t), encodePNG(t, annotateBase(201, 100))
	c := e.comment(t, e.mediaBody(nil, "Fix."))
	resolved := e.comment(t, e.mediaBody(map[string]any{"x": 0.6, "w": 0.2}, "Fine."))
	e.update(t, map[string]any{"workspace": e.ws, "id": resolved.ID, "status": "resolved"})
	check := func(of, status, gone string, modified time.Time) {
		t.Helper()
		v := e.get(t, e.ws)
		got := commentOf(t, v, c.ID)
		if got.Status != status || got.Media.Gone != gone || !got.Media.Modified.Equal(modified) || got.Media.Sum != c.Media.Sum {
			t.Errorf("%s: status %s, gone %q, modified %v, sum %s; want %s, %q, %v", of, got.Status, got.Media.Gone, got.Media.Modified, got.Media.Sum, status, gone, modified)
		}
		if r := commentOf(t, v, resolved.ID); r.Status != reviewResolved || r.Media.Gone != "" {
			t.Errorf("%s: the resolved comment %+v", of, r)
		}
	}
	check("unchanged", reviewDraft, "", artifactsAt)
	writeStamped(t, path, string(original), artifactsAt.Add(time.Minute))
	check("the same bytes again", reviewDraft, "", artifactsAt.Add(time.Minute))
	writeStamped(t, path, string(other), artifactsAt.Add(2*time.Minute))
	check("other bytes", reviewOutdated, captureChanged, artifactsAt.Add(time.Minute))
	if s := e.rv.summary(e.ws); s == nil || s.Outdated != 1 || s.Open != 0 {
		t.Errorf("the card's summary: %+v", s)
	}
	writeStamped(t, path, string(original), artifactsAt.Add(3*time.Minute))
	check("the bytes back", reviewDraft, "", artifactsAt.Add(3*time.Minute))
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	check("gone", reviewOutdated, captureMissing, artifactsAt.Add(3*time.Minute))
	elsewhere := filepath.Join(e.root, "elsewhere.png")
	writeStamped(t, elsewhere, string(original), artifactsAt.Add(3*time.Minute))
	if err := os.Symlink(elsewhere, path); err != nil {
		t.Fatal(err)
	}
	check("a symlink in its place", reviewOutdated, captureMissing, artifactsAt.Add(3*time.Minute))
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	writeStamped(t, path, string(original), artifactsAt.Add(3*time.Minute))
	check("the capture back", reviewDraft, "", artifactsAt.Add(3*time.Minute))
	if err := os.Chmod(captures, 0o777|os.ModeSticky); err != nil {
		t.Fatal(err)
	}
	serverUID = func() int { return os.Geteuid() + 1 }
	t.Cleanup(func() { serverUID = os.Geteuid })
	check("another user's file of its name, size and time, in a folder anyone may write in", reviewOutdated, captureMissing, artifactsAt.Add(3*time.Minute))
}

// A comment on a capture follows the capture its name finds, the space's <docs folder>/qa before
// artifact_dirs, as the Artifacts tab's listing last read the folders: one taken again there, its copy
// in artifact_dirs left as it was, is outdated as one taken again in its place is; the same bytes there
// are the capture moved, the comment open again at its new path, which the feedback file names, and
// the copy left behind no longer counts.
func TestMediaCommentFollowsItsName(t *testing.T) {
	e := newReviewEnv(t)
	captures := e.mediaCaptures(t)
	name := "demo-7_after_invoice.png"
	moved := filepath.Join(e.docs, spaceCapturesFolder, name)
	original, other := mediaPNG(t), encodePNG(t, annotateBase(201, 100))
	c := e.comment(t, e.mediaBody(nil, "Fix."))
	check := func(of, status, gone, path string) {
		t.Helper()
		if rec := call(t, e.mux, "GET", "/api/artifacts?key=DEMO-7", nil); rec.Code != http.StatusOK {
			t.Fatalf("the listing: %d %s", rec.Code, rec.Body)
		}
		got := commentOf(t, e.get(t, e.ws), c.ID)
		if got.Status != status || got.Media.Gone != gone || got.Media.Path != path || got.Media.Sum != c.Media.Sum {
			t.Errorf("%s: status %s, gone %q, path %s; want %s, %q, %s", of, got.Status, got.Media.Gone, got.Media.Path, status, gone, path)
		}
	}
	check("in artifact_dirs", reviewDraft, "", filepath.Join(captures, name))
	writeStamped(t, moved, string(other), artifactsAt.Add(time.Minute))
	check("taken again in the space", reviewOutdated, captureChanged, filepath.Join(captures, name))
	writeStamped(t, moved, string(original), artifactsAt.Add(2*time.Minute))
	check("the same bytes in the space", reviewDraft, "", moved)
	if err := os.Remove(filepath.Join(captures, name)); err != nil {
		t.Fatal(err)
	}
	check("its copy in artifact_dirs gone", reviewDraft, "", moved)
	e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "scope": map[string]any{"media": true}})
	if md := readText(t, filepath.Join(e.docs, "DEMO-7-feedback-1.md")); !strings.Contains(md, "- Capture: `"+moved+"`") {
		t.Errorf("the feedback names the capture where it is:\n%s", md)
	}
}

// The feedback file's sections for comments on captures: each by its capture's name and its spot in
// pixels, with the capture's path, the still of a frame and the annotated copy; the outdated ones
// apart, saying why; a round of captures alone saying the code is still being reviewed.
func TestFeedbackMarkdownMedia(t *testing.T) {
	at, frame := 4.2, 37
	const dir = "/home/me/notes/docs/attachments/2026-10-20/"
	doc := feedbackDoc{Round: 2, Title: "PROJ-1024", Workspace: "/home/me/code/spaces/PROJ-1024", Covers: "the screenshots and videos", CodeLeftOut: true,
		Summary: "The drawer first.",
		Media: []reviewComment{
			{Kind: commentMedia, Round: 2, Body: "## Why\nThe total leaves the frame here.", Media: reviewMedia{Name: "proj-1003_live_greenhouse_first_bloom_tour.gif",
				Path: "/home/me/captures/proj-1003_live_greenhouse_first_bloom_tour.gif", Type: "image/gif", Width: 1280, Height: 800, Shape: shapePoint,
				X: 0.5, Y: 0.5025, Time: &at, Frame: &frame, Still: dir + "3b0e0c61a8f94b2d97e5c1d0a6b4f2c1.png", Annotated: dir + "a41f2d9c07e3b85a6c1d2e3f4a5b6c7d.png"}},
			{Kind: commentMedia, Round: 1, Body: "Use sentence case, \"Payment terms\", as the ticket wrote it; the other drawer sections can follow in their own ticket.",
				Media: reviewMedia{Name: "proj-1024_after_account_overview.png", Path: "/home/me/captures/proj-1024_after_account_overview.png", Type: "image/png",
					Width: 664, Height: 1504, Shape: shapeBox, X: 0.02711, Y: 0.55785, W: 0.94277, H: 0.04654, Annotated: dir + "5d0e9a51c2f3a7b4e8d1c6f09a2b3c4d.png"}},
			{Kind: commentMedia, Round: 2, Body: "Too close to the edge.", Media: reviewMedia{Name: "proj-1024_after_account_overview.png",
				Path: "/home/me/captures/proj-1024_after_account_overview.png", Type: "image/png", Width: 664, Height: 1504, Shape: shapePoint, X: 1, Y: 1,
				Annotated: dir + "0d0e9a51c2f3a7b4e8d1c6f09a2b3c4d.png"}},
		},
		MediaOutdated: []reviewComment{
			{Kind: commentMedia, Round: 1, Body: "Wrong date.", Media: reviewMedia{Name: "proj-1024_after_invoice_due_date.png", Path: "/home/me/captures/proj-1024_after_invoice_due_date.png",
				Type: "image/png", Width: 1440, Height: 900, Shape: shapeBox, X: 0.5, Y: 0, W: 0.5, H: 1, Gone: captureChanged, Annotated: dir + "1d0e9a51c2f3a7b4e8d1c6f09a2b3c4d.png"}},
			{Kind: commentMedia, Round: 2, Body: "Where did this go?", Media: reviewMedia{Name: "proj-1024_after_flow.webm", Path: "/home/me/captures/proj-1024_after_flow.webm",
				Type: "video/webm", Width: 1920, Height: 1080, Shape: shapePoint, X: 0.25, Y: 0.75, Time: &at, Gone: captureMissing,
				Still: dir + "2d0e9a51c2f3a7b4e8d1c6f09a2b3c4d.png", Annotated: dir + "3d0e9a51c2f3a7b4e8d1c6f09a2b3c4d.png"}},
		},
	}
	want := readText(t, filepath.Join("testdata", "reviews", "feedback-media.md"))
	if got := feedbackMarkdown(doc); got != want {
		t.Errorf("feedback:\n%s\nwant:\n%s", got, want)
	}
	// recorded before the hand-off, it answers in the round's report while there is no hand-off
	doc.Early = true
	early := strings.NewReplacer(mediaOnlyWords, codeLeftOutEarlyWords, mediaIntroWords, mediaIntroEarlyWords).Replace(want)
	if got := feedbackMarkdown(doc); got != early || early == want {
		t.Errorf("feedback recorded before the hand-off:\n%s\nwant:\n%s", got, early)
	}
}

// The words of a spot and its frame, and of a path as a code span.
func TestMediaWords(t *testing.T) {
	for _, tc := range []struct {
		m    reviewMedia
		want string
	}{
		{reviewMedia{Width: 664, Height: 1504, Shape: shapeBox, X: 0.02711, Y: 0.55785, W: 0.94277, H: 0.04654}, "box 18,839 to 643,908"},
		{reviewMedia{Width: 200, Height: 100, Shape: shapeBox, X: 0.995, Y: 0, W: 0.005, H: 1}, "box 199,0 to 199,99"},
		{reviewMedia{Width: 1280, Height: 800, Shape: shapePoint, X: 1, Y: 0}, "point at 1279,0"},
		{reviewMedia{Width: 10, Height: 10, Shape: shapePoint, X: 0.5, Y: 0.5, Time: &[]float64{59.96}[0]}, "point at 5,5, at 1:00.0"},
		{reviewMedia{Width: 10, Height: 10, Shape: shapePoint, X: 0.5, Y: 0.5, Time: &[]float64{3725.25}[0], Frame: &[]int{0}[0]}, "point at 5,5, frame 0, at 62:05.3"},
	} {
		if got := tc.m.spotWords(); got != tc.want {
			t.Errorf("%+v: %q, want %q", tc.m, got, tc.want)
		}
	}
	for path, want := range map[string]string{"/a/b.png": "`/a/b.png`", "/a/odd`dir/b.png": "`` /a/odd`dir/b.png ``", "/a/``/b": "``` /a/``/b ```"} {
		if got := codeSpan(path); got != want {
			t.Errorf("codeSpan(%q) = %q, want %q", path, got, want)
		}
	}
}

// A round covering the screenshots and videos sends the comments on captures alone, says so in its
// feedback file and its prompt, and leaves the comments on code drafts and the reviewer's edits for
// a round of their own; nothing is left being reviewed by file. A comment it sent keeps its spot,
// and goes again, still open, with the next round of everything.
func TestSubmitMediaScope(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	e.mediaCaptures(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	line := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	still := e.still(t, 40, 20)
	box := e.comment(t, e.mediaBody(nil, "Use sentence case."))
	frame := e.comment(t, e.mediaBody(map[string]any{"name": "demo-7_live_flow.gif", "shape": shapePoint, "x": 0.5, "y": 0.5, "w": nil, "h": nil,
		"time": 4.2, "frame": 37, "still": still.Path}, "## Why\nThe car leaves."))
	e.save(t, "demo-7", filepath.Join(e.ws, "web", "main.go"), reviewNewGo+"// reviewed\n")

	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "scope": map[string]any{"media": true}})
	path := filepath.Join(e.docs, "DEMO-7-feedback-1.md")
	want := "DEMO-7 review feedback, round 1 (covers the screenshots and videos): read " + path + " and address every comment " +
		"(research, implement, QA as /ticket does), keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section " +
		"answering each comment and set the ticket awaiting-review again."
	if !res.OK || res.Round != 1 || res.Delivered != submitTyped || res.Queued || res.Prompt != want || res.Status != "implementing" {
		t.Fatalf("round 1 = %+v\nwant the prompt %q", res, want)
	}
	if got := typedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q", got[0])
	}
	wantMD := "# Review feedback, round 1 — DEMO-7\n\n" +
		"Workspace: `" + e.ws + "`; the paths below are relative to it.\n\n" +
		"This round covers: the screenshots and videos.\n\n" +
		mediaOnlyWords + "\n\n" +
		"## Comments on screenshots and videos\n\n" + mediaIntroWords + "\n\n" +
		"### demo-7_after_invoice.png: box 20,20 to 119,49\n_200×100 PNG._\n" +
		"- Capture: `" + box.Media.Path + "`\n- Annotated copy: `" + box.Media.Annotated + "`\n\nUse sentence case.\n\n" +
		"### demo-7_live_flow.gif: point at 20,10, frame 37, at 0:04.2\n_40×20 GIF._\n" +
		"- Capture: `" + frame.Media.Path + "`\n- Frame still: `" + still.Path + "`\n- Annotated copy: `" + frame.Media.Annotated + "`\n\n" +
		"### Why\nThe car leaves.\n"
	if md := readText(t, path); md != wantMD {
		t.Errorf("the feedback:\n%s\nwant:\n%s", md, wantMD)
	}
	v := e.get(t, e.ws)
	for _, id := range []string{box.ID, frame.ID} {
		if c := commentOf(t, v, id); c.Status != reviewSubmitted || c.Round != 1 {
			t.Errorf("a comment on a capture after round 1: %+v", c)
		}
	}
	if c := commentOf(t, v, line.ID); c.Status != reviewDraft || c.Round != 0 {
		t.Errorf("the comment on code stays a draft: %+v", c)
	}
	if !slices.Equal(v.Edited, []string{"web/main.go"}) {
		t.Errorf("the edits left for a round of their own: %q", v.Edited)
	}
	if r := roundOf(t, v, 1); !reflect.DeepEqual(r.Scope, &reviewScope{Media: true}) || !slices.Equal(r.Comments, []string{box.ID, frame.ID}) {
		t.Errorf("round 1 = %+v", r)
	}
	if rec := call(t, e.mux, "POST", "/api/reviews/comments/update", map[string]any{"workspace": e.ws, "id": box.ID,
		"media": map[string]any{"shape": shapePoint, "x": 0.5, "y": 0.5}}); rec.Code != http.StatusBadRequest ||
		strings.TrimSpace(rec.Body.String()) != "a comment sent to the agent keeps its spot" {
		t.Errorf("moving a comment sent: %d %s", rec.Code, rec.Body)
	}

	clock.add(31 * time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	md := readText(t, filepath.Join(e.docs, "DEMO-7-feedback-2.md"))
	if !res.OK || res.Round != 2 || !strings.HasPrefix(res.Prompt, "DEMO-7 review feedback, round 2: read ") {
		t.Fatalf("round 2 = %+v", res)
	}
	for _, s := range []string{"## Comments\n\n### web/main.go:6-6\n", "## Comments on screenshots and videos\n\n" + mediaIntroWords + "\n\n",
		"### demo-7_after_invoice.png: box 20,20 to 119,49\n_200×100 PNG. Still open from round 1._\n", "## Reviewer edits\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("round 2's feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, mediaOnlyWords) || strings.Contains(md, "This round covers") {
		t.Errorf("round 2's feedback says it covers part of the review:\n%s", md)
	}
}

// A round of everything sends the comments on code and on captures together, each in its section.
func TestSubmitEverythingSendsMedia(t *testing.T) {
	e := newReviewEnv(t)
	e.mediaCaptures(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	line := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	media := e.comment(t, e.mediaBody(nil, "Use sentence case."))
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.OK || res.Round != 1 {
		t.Fatalf("round 1 = %+v", res)
	}
	md := readText(t, filepath.Join(e.docs, "DEMO-7-feedback-1.md"))
	comments, onCaptures := strings.Index(md, "## Comments\n\n### web/main.go:6-6\n"), strings.Index(md, "## Comments on screenshots and videos\n")
	if comments < 0 || onCaptures < comments || !strings.Contains(md, "Use sentence case.") || strings.Contains(md, mediaOnlyWords) {
		t.Errorf("the feedback:\n%s", md)
	}
	v := e.get(t, e.ws)
	for _, id := range []string{line.ID, media.ID} {
		if c := commentOf(t, v, id); c.Status != reviewSubmitted || c.Round != 1 {
			t.Errorf("after round 1: %+v", c)
		}
	}
}

// An approval commits files: it never covers the screenshots and videos alone, nor with files.
func TestApproveMediaScopeRefused(t *testing.T) {
	e := newReviewEnv(t)
	e.mediaCaptures(t)
	c := e.comment(t, e.mediaBody(nil, "Fix."))
	for _, scope := range []map[string]any{{"media": true}, {"media": true, "repos": []string{"web"}}} {
		rec := call(t, e.mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.ws, "verdict": "approve", "scope": scope})
		if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) !=
			"an approval commits files: approve everything, or pick repos or files; comments on captures go with a round asking for changes" {
			t.Errorf("approving %v: %d %s", scope, rec.Code, rec.Body)
		}
	}
	if v := e.get(t, e.ws); len(v.Rounds) != 0 || commentOf(t, v, c.ID).Status != reviewDraft {
		t.Errorf("a refused approval was recorded: %+v", v)
	}
}

// In a workspace that is one repo, approving its root repo resolves the comments on its code and
// leaves those on captures open: their empty file is in no repo a scope names.
func TestApproveRepoScopeLeavesMedia(t *testing.T) {
	e := newReviewEnv(t)
	ws := e.oneRepoTicket(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-8-claude", "DEMO-8", ws, claudeIdle)
	line := e.comment(t, map[string]any{"workspace": ws, "file": "main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	media := e.comment(t, map[string]any{"workspace": ws, "kind": commentMedia, "body": "Here.",
		"media": map[string]any{"key": "DEMO-8", "name": "demo-8_after_home.png", "shape": shapePoint, "x": 0.5, "y": 0.5}})
	if res := e.submit(t, map[string]any{"workspace": ws, "verdict": "approve", "scope": map[string]any{"repos": []string{""}}}); !res.OK || res.Round != 1 {
		t.Fatalf("approving the root repo = %+v", res)
	}
	v := e.get(t, ws)
	if c := commentOf(t, v, line.ID); c.Status != reviewResolved {
		t.Errorf("the comment on code: %+v", c)
	}
	if c := commentOf(t, v, media.ID); c.Status != reviewDraft {
		t.Errorf("the comment on a capture: %+v", c)
	}
	if r := roundOf(t, v, 1); !slices.Equal(r.Comments, []string{line.ID}) {
		t.Errorf("round 1 resolved %q", r.Comments)
	}
}

// There, a round asking for changes of the root repo sends the comments on its code alone.
func TestChangesRepoScopeLeavesMedia(t *testing.T) {
	e := newReviewEnv(t)
	ws := e.oneRepoTicket(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-8-claude", "DEMO-8", ws, claudeIdle)
	line := e.comment(t, map[string]any{"workspace": ws, "file": "main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	media := e.comment(t, map[string]any{"workspace": ws, "kind": commentMedia, "body": "Here.",
		"media": map[string]any{"key": "DEMO-8", "name": "demo-8_after_home.png", "shape": shapePoint, "x": 0.5, "y": 0.5}})
	if res := e.submit(t, map[string]any{"workspace": ws, "verdict": "changes", "scope": map[string]any{"repos": []string{""}}}); !res.OK || res.Round != 1 {
		t.Fatalf("round 1 = %+v", res)
	}
	md := readText(t, filepath.Join(e.docsDir, "DEMO-8-feedback-1.md"))
	if !strings.Contains(md, "### main.go:6-6\n") || strings.Contains(md, "screenshots and videos") || strings.Contains(md, "Here.") {
		t.Errorf("the feedback:\n%s", md)
	}
	v := e.get(t, ws)
	if c := commentOf(t, v, line.ID); c.Status != reviewSubmitted {
		t.Errorf("the comment on code: %+v", c)
	}
	if c := commentOf(t, v, media.ID); c.Status != reviewDraft || c.Round != 0 {
		t.Errorf("the comment on a capture: %+v", c)
	}
}

// An approval of everything resolves the comments on captures with the rest.
func TestApproveEverythingResolvesMedia(t *testing.T) {
	e := newReviewEnv(t)
	e.mediaCaptures(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	line := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Fine."})
	media := e.comment(t, e.mediaBody(nil, "Fine too."))
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve"}); !res.OK || res.Status != "pr-open" {
		t.Fatalf("approving everything = %+v", res)
	}
	v := e.get(t, e.ws)
	for _, id := range []string{line.ID, media.ID} {
		if c := commentOf(t, v, id); c.Status != reviewResolved {
			t.Errorf("after the approval: %+v", c)
		}
	}
	if r := roundOf(t, v, 1); !slices.Equal(r.Comments, []string{line.ID, media.ID}) {
		t.Errorf("round 1 resolved %q", r.Comments)
	}
}

// A scope of the screenshots and videos alone is a scope, which covers the comments on captures and
// no file, words itself so, and leaves no file still being reviewed.
func TestScopeOfMediaOnly(t *testing.T) {
	ws := t.TempDir()
	media := &reviewScope{Media: true}
	if got, err := scopeOf(ws, &reviewScope{Media: true}); err != nil || !reflect.DeepEqual(got, media) {
		t.Errorf("scopeOf(media) = %+v, %v", got, err)
	}
	if got, err := scopeOf(ws, &reviewScope{Media: true, Repos: []string{"b", "a"}}); err != nil || !reflect.DeepEqual(got, &reviewScope{Repos: []string{"a", "b"}, Media: true}) {
		t.Errorf("scopeOf(media and repos) = %+v, %v", got, err)
	}
	if !sameScope(media, &reviewScope{Media: true}) || sameScope(media, nil) || sameScope(media, &reviewScope{}) ||
		sameScope(&reviewScope{Repos: []string{"a"}, Media: true}, &reviewScope{Repos: []string{"a"}}) {
		t.Error("sameScope does not tell the screenshots and videos")
	}
	set := &changeSet{repos: []string{""}, files: map[string]string{"main.go": ""}}
	onCapture := reviewComment{Kind: commentMedia}
	onCode := reviewComment{File: "main.go"}
	root := &reviewScope{Repos: []string{""}}
	for _, tc := range []struct {
		scope   *reviewScope
		c       reviewComment
		covered bool
	}{
		{nil, onCapture, true}, {nil, onCode, true}, {media, onCapture, true}, {media, onCode, false}, {root, onCapture, false}, {root, onCode, true},
		{&reviewScope{Repos: []string{""}, Media: true}, onCapture, true},
	} {
		if got := tc.scope.coversComment(tc.c, set.repoOf); got != tc.covered {
			t.Errorf("%+v covers %+v: %v", tc.scope, tc.c, got)
		}
	}
	if got := coverage(media, set, false); got != "the screenshots and videos" {
		t.Errorf("coverage = %q", got)
	}
	if got := coverage(&reviewScope{Repos: []string{"web"}, Media: true}, nil, true); got != "web and the screenshots and videos" {
		t.Errorf("coverage of a repo and the captures = %q", got)
	}
	if got := (&review{}).rest(media, set); got != nil {
		t.Errorf("rest after the captures alone = %q", got)
	}
}
