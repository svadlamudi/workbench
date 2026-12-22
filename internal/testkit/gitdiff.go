package testkit

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// NewRepo creates a git repo on branch main with one commit holding the given files.
func NewRepo(t *testing.T, files map[string]string) string {
	t.Helper()
	GitEnv(t)
	dir := t.TempDir()
	Git(t, dir, "init", "-q", "-b", "main")
	for name, content := range files {
		WriteFile(t, filepath.Join(dir, name), content)
	}
	Git(t, dir, "add", "-A")
	Git(t, dir, "commit", "-q", "-m", "init")
	return dir
}

// gitEnv isolates git from the user's config and gives commits an author. It turns off the
// maintenance a commit starts: detached, it can repack after the commit returns and write into .git
// while the test's TempDir is removed.
var gitEnv = [][2]string{{"GIT_CONFIG_GLOBAL", os.DevNull}, {"GIT_CONFIG_NOSYSTEM", "1"}, {"GIT_AUTHOR_NAME", "t"},
	{"GIT_AUTHOR_EMAIL", "t@example.com"}, {"GIT_COMMITTER_NAME", "t"}, {"GIT_COMMITTER_EMAIL", "t@example.com"},
	{"GIT_CONFIG_COUNT", "1"}, {"GIT_CONFIG_KEY_0", "maintenance.auto"}, {"GIT_CONFIG_VALUE_0", "false"}}

// GitEnv gives the test gitEnv. Main gives it the whole test binary, so that a test that runs git can
// run beside others (a parallel test cannot set the environment): GitEnv then sets nothing.
func GitEnv(t testing.TB) {
	for _, kv := range gitEnv {
		if os.Getenv(kv[0]) != kv[1] {
			t.Setenv(kv[0], kv[1])
		}
	}
}

func Git(t testing.TB, dir string, args ...string) {
	t.Helper()
	if out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func WriteFile(t testing.TB, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
