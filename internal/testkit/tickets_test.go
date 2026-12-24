//go:build darwin || linux

package testkit

import (
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestMain(m *testing.M) { Main(m) }

// Clones copied from the one template each read as one made by init, add, commit and remote add:
// clean to git's plumbing, with no refresh first, one commit on main, and their own origin.
func TestCloneAtCopiesAMadeClone(t *testing.T) {
	GitEnv(t)
	root := t.TempDir()
	for _, tc := range []struct{ name, origin string }{
		{"web", "git@github.com:example/web.git"},
		{"api", "https://github.com/example/api.git"},
	} {
		dir := filepath.Join(root, tc.name)
		CloneAt(t, dir, tc.origin)
		for args, want := range map[string]string{
			"diff-files --name-only":           "",
			"diff-index --name-only HEAD":      "",
			"rev-list --count main":            "1",
			"remote get-url origin":            tc.origin,
			"ls-files":                         "README",
			"symbolic-ref --short HEAD":        "main",
			"config --get remote.origin.fetch": "+refs/heads/*:refs/remotes/origin/*",
		} {
			out, err := exec.Command("git", append([]string{"-C", dir}, strings.Fields(args)...)...).CombinedOutput()
			if got := strings.TrimSpace(string(out)); err != nil || got != want {
				t.Errorf("%s: git %s = %q %v, want %q", tc.name, args, got, err, want)
			}
		}
	}
}

// A clone is its own: a commit, a file and a remote of one are not in another made from the same
// template before or after, and the template keeps its one commit.
func TestCloneAtClonesAreTheirOwn(t *testing.T) {
	GitEnv(t)
	root := t.TempDir()
	a, b := filepath.Join(root, "a"), filepath.Join(root, "b")
	CloneAt(t, a, "https://github.com/example/a.git")
	CloneAt(t, b, "https://github.com/example/b.git")
	WriteFile(t, filepath.Join(a, "more"), "y\n")
	Git(t, a, "add", "-A")
	Git(t, a, "commit", "-q", "-m", "more")
	Git(t, a, "remote", "add", "up", "https://github.com/example/up.git")
	c := filepath.Join(root, "c")
	CloneAt(t, c, "https://github.com/example/c.git")
	template, err := cloneTemplate()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ dir, args, want string }{
		{a, "rev-list --count main", "2"},
		{a, "remote", "origin\nup"},
		{b, "rev-list --count main", "1"},
		{b, "ls-files", "README"},
		{b, "status --porcelain", ""},
		{b, "remote", "origin"},
		{b, "remote get-url origin", "https://github.com/example/b.git"},
		{c, "rev-list --count main", "1"},
		{c, "remote", "origin"},
		{template, "rev-list --count main", "1"},
		{template, "remote", ""},
	} {
		out, err := exec.Command("git", append([]string{"-C", tc.dir}, strings.Fields(tc.args)...)...).CombinedOutput()
		if got := strings.TrimSpace(string(out)); err != nil || got != tc.want {
			t.Errorf("%s: git %s = %q %v, want %q", filepath.Base(tc.dir), tc.args, got, err, tc.want)
		}
	}
}

// A clone holds every dir and file of the template with its mode, the objects git wrote read-only.
func TestCloneAtKeepsTheModes(t *testing.T) {
	GitEnv(t)
	dir := filepath.Join(t.TempDir(), "web")
	CloneAt(t, dir, "https://github.com/example/web.git")
	template, err := cloneTemplate()
	if err != nil {
		t.Fatal(err)
	}
	want, got := modesUnder(t, filepath.Join(template, ".git", "objects")), modesUnder(t, filepath.Join(dir, ".git", "objects"))
	if len(want) == 0 || !maps.Equal(got, want) {
		t.Errorf("objects' modes = %v, want %v", got, want)
	}
	for path, mode := range got {
		if !strings.HasSuffix(path, "/") && mode != 0o444 {
			t.Errorf("%s is %v, want read-only as git wrote it", path, mode)
		}
	}
}

// modesUnder maps each dir (with a trailing /) and file under root to its permission bits.
func modesUnder(t *testing.T, root string) map[string]fs.FileMode {
	t.Helper()
	modes := map[string]fs.FileMode{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		if d.IsDir() {
			rel += "/"
		}
		modes[rel] = info.Mode().Perm()
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return modes
}

// copyTree refuses a link, a symlinked HEAD say, rather than copy what it points at as a file.
func TestCopyTreeRefusesALink(t *testing.T) {
	src := t.TempDir()
	WriteFile(t, filepath.Join(src, ".git", "refs", "heads", "main"), "x\n")
	if err := os.Symlink("refs/heads/main", filepath.Join(src, ".git", "HEAD")); err != nil {
		t.Fatal(err)
	}
	err := copyTree(filepath.Join(t.TempDir(), "dst"), src)
	if want := "clone template: .git/HEAD is not a file or dir"; err == nil || err.Error() != want {
		t.Errorf("copyTree = %v, want %q", err, want)
	}
}
