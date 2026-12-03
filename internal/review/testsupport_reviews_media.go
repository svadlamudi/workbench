//go:build darwin || linux

package review

import (
	"maps"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// mediaCaptures makes a captures folder the review env's artifact_dirs, holding DEMO-7's captures:
// an after PNG, a GIF, an MP4, a WebP, and a PNG whose bytes are none. It returns the folder.
func (e *ReviewEnv) mediaCaptures(t *testing.T) string {
	t.Helper()
	captures := filepath.Join(e.Root, "captures")
	e.Srv.Cfg.ArtifactDirs = []string{captures}
	for name, data := range map[string][]byte{"demo-7_after_invoice.png": testkit.MediaPNG(t), "demo-7_live_flow.gif": testkit.TestImage(t, "gif", 40, 20),
		"demo-7_after_clip.mp4": testkit.TestMP4, "demo-7_after_shot.webp": testkit.TestWebP, "demo-7_after_fake.png": []byte("not a png")} {
		testkit.WriteStamped(t, filepath.Join(captures, name), string(data), testkit.ArtifactsAt)
	}
	return captures
}

// mediaBody is a request adding a comment on a capture in DEMO-7's workspace: a box on its after PNG,
// media's fields set over it, a nil one taken out.
func (e *ReviewEnv) mediaBody(media map[string]any, body string) map[string]any {
	m := map[string]any{"key": "DEMO-7", "name": "demo-7_after_invoice.png", "shape": shapeBox, "x": 0.1, "y": 0.2, "w": 0.5, "h": 0.3}
	maps.Copy(m, media)
	maps.DeleteFunc(m, func(_ string, v any) bool { return v == nil })
	return map[string]any{"workspace": e.WS, "kind": commentMedia, "media": m, "body": body}
}

// still keeps a w×h PNG for DEMO-7's review, in its space's attachments, as the page uploads the
// still of a frame.
func (e *ReviewEnv) still(t *testing.T, w, h int) spaces.Attachment {
	t.Helper()
	return keepImageFor(t, e.Srv.Cfg, "DEMO-7", testkit.EncodePNG(t, testkit.AnnotateBase(w, h)))
}

// oneRepoTicket gives the env a ticket, DEMO-8, awaiting review, whose workspace is one repo whose
// branch changed main.go, and a capture of it, demo-8_after_home.png. It returns the workspace.
func (e *ReviewEnv) oneRepoTicket(t *testing.T) string {
	t.Helper()
	ws := filepath.Join(e.Spaces, "DEMO-8")
	testkit.WriteFile(t, filepath.Join(ws, "main.go"), testkit.ReviewBaseGo)
	testkit.Git(t, ws, "init", "-q", "-b", "main")
	testkit.Git(t, ws, "add", "-A")
	testkit.Git(t, ws, "commit", "-q", "-m", "base")
	testkit.Git(t, ws, "checkout", "-q", "-b", "me/DEMO-8")
	testkit.WriteFile(t, filepath.Join(ws, "main.go"), testkit.ReviewNewGo)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-8.json"), `{"key": "DEMO-8", "title": "One repo", "status": "awaiting-review"}`+"\n")
	e.Srv.Mu.Lock()
	e.Srv.Projects["demo-8"] = server.NewProject(&config.ProjectConfig{ID: "demo-8", Name: "DEMO-8", Path: ws, Auto: true}, e.Srv)
	e.Srv.Mu.Unlock()
	captures := filepath.Join(e.Root, "captures")
	e.Srv.Cfg.ArtifactDirs = []string{captures}
	testkit.WriteStamped(t, filepath.Join(captures, "demo-8_after_home.png"), string(testkit.MediaPNG(t)), testkit.ArtifactsAt)
	return ws
}
