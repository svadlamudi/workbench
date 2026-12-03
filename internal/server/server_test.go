package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

func getRaw(mux *http.ServeMux, path string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	q := url.Values{"project": {"p"}, "path": {path}}
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/raw?"+q.Encode(), nil))
	return rec
}

func TestHandleRaw_Image(t *testing.T) {
	_, mux, root := NewTestServer(t)
	png := []byte("\x89PNG\r\n\x1a\nfake")
	if err := os.WriteFile(filepath.Join(root, "shot.png"), png, 0o644); err != nil {
		t.Fatal(err)
	}
	rec := getRaw(mux, filepath.Join(root, "shot.png"))
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "image/png" {
		t.Errorf("content type = %q", ct)
	}
	if rec.Body.String() != string(png) {
		t.Errorf("body = %q", rec.Body)
	}
	if rec.Header().Get("Content-Security-Policy") != "sandbox" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("missing hardening headers: %v", rec.Header())
	}
}

func TestHandleRaw_SVG(t *testing.T) {
	_, mux, root := NewTestServer(t)
	if err := os.WriteFile(filepath.Join(root, "logo.svg"), []byte("<svg/>"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec := getRaw(mux, filepath.Join(root, "logo.svg"))
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/svg+xml" {
		t.Fatalf("code = %d, content type = %q", rec.Code, rec.Header().Get("Content-Type"))
	}
}

func TestHandleRaw_RejectsNonImage(t *testing.T) {
	_, mux, root := NewTestServer(t)
	if err := os.WriteFile(filepath.Join(root, "page.html"), []byte("<script>alert(1)</script>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if rec := getRaw(mux, filepath.Join(root, "page.html")); rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("code = %d, want 415", rec.Code)
	}
}

func TestHandleRaw_RejectsOutsideProject(t *testing.T) {
	_, mux, _ := NewTestServer(t)
	outside := filepath.Join(t.TempDir(), "secret.png")
	if err := os.WriteFile(outside, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if rec := getRaw(mux, outside); rec.Code != http.StatusForbidden {
		t.Fatalf("code = %d, want 403", rec.Code)
	}
}
