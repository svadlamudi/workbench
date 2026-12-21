package writes

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sampleRoot(t *testing.T) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "PROJ-12-sample")
	if err := os.MkdirAll(filepath.Join(root, "api", "cmd"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, SampleMarker), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestIsSampleFindsTheMarkerAbove(t *testing.T) {
	root := sampleRoot(t)
	cases := map[string]bool{root: true, filepath.Join(root, "api", "cmd"): true, filepath.Dir(root): false, "": false}
	for dir, want := range cases {
		if got := IsSample(dir); got != want {
			t.Errorf("IsSample(%q) = %v, want %v", dir, got, want)
		}
	}
	if err := RefuseSample(root); err != ErrSample {
		t.Errorf("RefuseSample = %v, want ErrSample", err)
	}
}

func TestSampleGuardRefusesWritesNamingTheSample(t *testing.T) {
	root := sampleRoot(t)
	reached := 0
	guard := SampleGuard(func() []string { return []string{root, "PROJ-12"} }, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached++ }))
	cases := []struct {
		method, path, body string
		want               int
	}{
		{"POST", "/api/github/comment", `{"root":"` + root + `"}`, http.StatusForbidden},
		{"POST", "/api/tickets/push", `{"key":"PROJ-12"}`, http.StatusForbidden},
		{"POST", "/api/jira/assign?key=PROJ-12", `{}`, http.StatusForbidden},
		{"POST", "/api/tickets/push", `{"key":"PROJ-123"}`, http.StatusOK},
		{"POST", "/api/files/save", `{"root":"` + root + `"}`, http.StatusOK},
		{"GET", "/api/github/pr?key=PROJ-12", ``, http.StatusOK},
		{"POST", "/api/tickets/push", strings.Repeat("x", MaxWriteBody+1), http.StatusRequestEntityTooLarge},
	}
	for _, c := range cases {
		w := httptest.NewRecorder()
		guard.ServeHTTP(w, httptest.NewRequest(c.method, c.path, strings.NewReader(c.body)))
		if w.Code != c.want {
			t.Errorf("%s %s %.40s: %d, want %d", c.method, c.path, c.body, w.Code, c.want)
		}
	}
	if reached != 3 {
		t.Errorf("reached the handler %d times, want 3", reached)
	}
}

func TestSampleGuardPassesEverythingWithoutASample(t *testing.T) {
	reached := false
	guard := SampleGuard(func() []string { return nil }, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = true }))
	guard.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/tickets/push", strings.NewReader(`{"key":"PROJ-12"}`)))
	if !reached {
		t.Error("a write was refused with no sample workspace")
	}
}
