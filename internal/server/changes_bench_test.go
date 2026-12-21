package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// BenchmarkChangesUnmoved is GET /api/changes of a project of three repos, 200 files each with 8 of
// them changed, that nothing moves between reads: a switch back to a workspace.
func BenchmarkChangesUnmoved(b *testing.B) {
	testkit.GitEnv(b)
	s, mux, root := NewTestServer(b)
	for _, repo := range []string{"", "api", "web"} {
		dir := filepath.Join(root, repo)
		testkit.Git(b, root, "init", "-q", "-b", "main", dir)
		for i := range 200 {
			testkit.WriteFile(b, filepath.Join(dir, "pkg", fmt.Sprintf("f%03d.go", i)), fmt.Sprintf("package pkg\n\nconst N%d = %d\n", i, i))
		}
		testkit.Git(b, dir, "add", "-A")
		testkit.Git(b, dir, "commit", "-q", "-m", "init")
		for i := range 8 {
			testkit.WriteFile(b, filepath.Join(dir, "pkg", fmt.Sprintf("f%03d.go", i*20)), fmt.Sprintf("package pkg\n\nconst N%d = %d\n\nvar M%d = %d\n", i, i+1, i, i))
		}
		testkit.WriteFile(b, filepath.Join(dir, "new.go"), "package pkg\n")
	}
	s.Projects["p"].Index()
	get := func() {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/changes?project=p", nil))
		if rec.Code != http.StatusOK {
			b.Fatalf("%d %s", rec.Code, rec.Body)
		}
	}
	get()
	b.ResetTimer()
	for b.Loop() {
		get()
	}
}
