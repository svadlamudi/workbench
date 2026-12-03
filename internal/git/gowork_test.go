package git

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// A directory of repos gets a go.work of their modules in Workbench's cache, under
// $XDG_CACHE_HOME when that is set; one that cannot be written leaves gopls without it.
func TestSyntheticGoWork(t *testing.T) {
	testkit.GitEnv(t)
	cache, root := t.TempDir(), t.TempDir()
	t.Setenv("XDG_CACHE_HOME", cache)
	for _, repo := range []string{"lib", "app"} {
		dir := filepath.Join(root, repo)
		testkit.Git(t, root, "init", "-q", "-b", "main", dir)
		testkit.WriteFile(t, filepath.Join(dir, "go.mod"), "module example.com/"+repo+"\n\ngo 1.25\n")
	}
	path := SyntheticGoWork("qa-201", root)
	if path != filepath.Join(cache, "workbench", "gowork", "qa-201", "go.work") {
		t.Fatalf("go.work at %q", path)
	}
	data, err := os.ReadFile(path)
	if want := "go 1.25\n\nuse (\n\t" + filepath.Join(root, "app") + "\n\t" + filepath.Join(root, "lib") + "\n)\n"; err != nil || !strings.HasSuffix(string(data), want) {
		t.Errorf("go.work %q, %v; want it to end %q", data, err, want)
	}
	t.Setenv("XDG_CACHE_HOME", filepath.Join(root, "app", "go.mod")) // a file, so no directory goes under it
	if path := SyntheticGoWork("qa-201", root); path != "" {
		t.Errorf("go.work at %q in a cache that cannot be written", path)
	}
}
