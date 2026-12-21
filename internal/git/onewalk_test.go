package git

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// twoWalkRepoChanges is GitRepoChanges as it was before one diff listed the files and their runs: a
// --name-status diff, then a -U0 patch. The cases below hold the new one to its output.
func twoWalkRepoChanges(dir, base string) *repoChanges {
	commit, label := GitBase(dir, base)
	if commit == "" {
		return nil
	}
	rc := &repoChanges{Base: label, Commit: commit, Files: map[string]*FileDiff{}}
	index := CopyIndex(dir)
	defer index.Remove()
	var deleted []string
	if out, err := gitOutputEnv(dir, index.Env, "diff", "--name-status", "-z", "--no-renames", commit); err == nil {
		fields := strings.Split(string(out), "\x00")
		for i := 0; i+1 < len(fields); i += 2 {
			rel := filepath.FromSlash(fields[i+1])
			switch fields[i] {
			case "A":
				rc.Files[rel] = &FileDiff{Status: "A", Changes: []LineChange{}}
			case "M", "T":
				rc.Files[rel] = &FileDiff{Status: "M", Changes: []LineChange{}}
			case "D":
				deleted = append(deleted, rel)
			}
		}
	}
	if len(rc.Files) > 0 {
		out, err := gitOutputEnv(dir, index.Env, "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "-U0", commit)
		if err == nil && len(out) <= maxDiffSize {
			for path, changes := range parsePatch(string(out)) {
				if d, ok := rc.Files[filepath.FromSlash(path)]; ok {
					d.Changes = changes
				}
			}
		}
	}
	if out, err := gitOutputEnv(dir, index.Env, "ls-files", "-o", "--exclude-standard", "-z"); err == nil {
		for _, f := range strings.Split(string(out), "\x00") {
			if f == "" || strings.HasSuffix(f, "/") {
				continue
			}
			rel := filepath.FromSlash(f)
			d := &FileDiff{Status: "A", Changes: []LineChange{}, Untracked: true}
			if n, id := UntrackedLines(filepath.Join(dir, rel)); n > 0 {
				d.Changes = append(d.Changes, LineChange{Kind: "add", Start: 0, End: n - 1, ID: id})
			}
			rc.Files[rel] = d
		}
	}
	for _, rel := range deleted {
		if rc.Files[rel] == nil {
			rc.Deleted = append(rc.Deleted, rel)
		}
	}
	return rc
}

// changesText is a change set in a line a file: "rel status runs", untracked files marked, then the
// deleted ones.
func changesText(rc *repoChanges) []string {
	if rc == nil {
		return nil
	}
	out := []string{}
	for rel, d := range rc.Files {
		u := ""
		if d.Untracked {
			u = " untracked"
		}
		out = append(out, fmt.Sprintf("%s %s%s %s", filepath.ToSlash(rel), d.Status, u, RunsString(d.Changes)))
	}
	sort.Strings(out)
	for _, rel := range rc.Deleted {
		out = append(out, filepath.ToSlash(rel)+" deleted")
	}
	return out
}

func TestGitRepoChanges_OneDiffAsTwo(t *testing.T) {
	testkit.GitEnv(t)
	git := testkit.Git
	write := func(t *testing.T, dir, rel, content string) { testkit.WriteFile(t, filepath.Join(dir, rel), content) }
	cases := []struct {
		name  string
		base  string
		setup func(t *testing.T, dir string)
		want  []string
	}{
		{"clean", "", func(t *testing.T, dir string) {}, []string{}},
		{"unstaged edit", "", func(t *testing.T, dir string) { write(t, dir, "a.go", "1\nTWO\n3\n") }, []string{"a.go M [{mod 1 1}]"}},
		{"staged edit", "", func(t *testing.T, dir string) {
			write(t, dir, "a.go", "0\n1\n2\n3\n")
			git(t, dir, "add", "a.go")
		}, []string{"a.go M [{add 0 0}]"}},
		{"staged then edited again", "", func(t *testing.T, dir string) {
			write(t, dir, "a.go", "0\n1\n2\n3\n")
			git(t, dir, "add", "a.go")
			write(t, dir, "a.go", "0\n1\n2\n3\n4\n")
		}, []string{"a.go M [{add 0 0} {add 4 4}]"}},
		{"untracked", "", func(t *testing.T, dir string) { write(t, dir, "new.go", "x\ny\n") }, []string{"new.go A untracked [{add 0 1}]"}},
		{"staged new", "", func(t *testing.T, dir string) {
			write(t, dir, "new.go", "x\n")
			git(t, dir, "add", "new.go")
		}, []string{"new.go A [{add 0 0}]"}},
		{"deleted in the tree", "", func(t *testing.T, dir string) { os.Remove(filepath.Join(dir, "b.txt")) }, []string{"b.txt deleted"}},
		{"deleted from the index only", "", func(t *testing.T, dir string) { git(t, dir, "rm", "-q", "--cached", "b.txt") }, []string{"b.txt A untracked [{add 0 0}]"}},
		{"renamed", "", func(t *testing.T, dir string) { git(t, dir, "mv", "b.txt", "c.txt") }, []string{"c.txt A [{add 0 0}]", "b.txt deleted"}},
		{"mode only", "", func(t *testing.T, dir string) { os.Chmod(filepath.Join(dir, "a.go"), 0o755) }, []string{"a.go M []"}},
		{"to a symlink", "", func(t *testing.T, dir string) {
			os.Remove(filepath.Join(dir, "b.txt"))
			os.Symlink("a.go", filepath.Join(dir, "b.txt"))
		}, []string{"b.txt M [{add 0 0}]"}}, // a type change is the old file out and the link in
		{"binary", "", func(t *testing.T, dir string) { write(t, dir, "bin.dat", "\x00\x01\x02 changed") }, []string{"bin.dat M []"}},
		{"odd names", "", func(t *testing.T, dir string) {
			write(t, dir, "sp ace.txt", "s2\n")
			write(t, dir, "naïve.txt", "n2\n")
			write(t, dir, "tab\there.txt", "t\n")
		}, []string{"naïve.txt M [{mod 0 0}]", "sp ace.txt M [{mod 0 0}]", "tab\there.txt A untracked [{add 0 0}]"}},
		{"committed since the base, and edited", "main", func(t *testing.T, dir string) {
			git(t, dir, "checkout", "-q", "-b", "feature")
			write(t, dir, "a.go", "1\n2\n3\n4\n")
			git(t, dir, "commit", "-qam", "four")
			write(t, dir, "a.go", "one\n2\n3\n4\n")
			os.Remove(filepath.Join(dir, "b.txt"))
		}, []string{"a.go M [{mod 0 0} {add 3 3}]", "b.txt deleted"}},
		{"only deleted", "", func(t *testing.T, dir string) {
			os.Remove(filepath.Join(dir, "b.txt"))
			os.Remove(filepath.Join(dir, "a.go"))
		}, []string{"a.go deleted", "b.txt deleted"}},
		{"submodule moved", "", func(t *testing.T, dir string) {
			sub := testkit.NewRepo(t, map[string]string{"s.go": "s\n"})
			git(t, dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub")
			git(t, dir, "commit", "-qm", "sub")
			write(t, dir, "sub/s.go", "s2\n")
			git(t, filepath.Join(dir, "sub"), "commit", "-qam", "s2")
		}, []string{"sub M [{mod 0 0}]"}},
		{"nested repo", "", func(t *testing.T, dir string) {
			nested := filepath.Join(dir, "nested")
			git(t, dir, "init", "-q", "-b", "main", nested)
			write(t, nested, "n.go", "n\n")
		}, []string{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n2\n3\n", "b.txt": "b\n", "sp ace.txt": "s\n", "naïve.txt": "n\n", "bin.dat": "\x00\x01\x02"})
			tc.setup(t, dir)
			got := changesText(GitRepoChanges(dir, tc.base))
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("got  %q\nwant %q", got, tc.want)
			}
			if old := GitRepoChanges(dir, tc.base); !reflect.DeepEqual(old, twoWalkRepoChanges(dir, tc.base)) {
				t.Errorf("one diff %+v differs from two: %q", old, changesText(twoWalkRepoChanges(dir, tc.base)))
			}
		})
	}
}

func TestSplitRawPatch(t *testing.T) {
	for _, tc := range []struct {
		name, out string
		raw       []rawEntry
		patch     string
	}{
		{"nothing", "", nil, ""},
		{"files and a patch", ":100644 100644 a b M\x00x.go\x00:000000 100644 0 c A\x00n.go\x00\x00diff --git a/x.go b/x.go\n", []rawEntry{{"M", "x.go"}, {"A", "n.go"}}, "diff --git a/x.go b/x.go\n"},
		{"a path with spaces", ":100644 000000 a 0 D\x00sp ace.go\x00\x00diff --git a/sp ace.go b/sp ace.go\n", []rawEntry{{"D", "sp ace.go"}}, "diff --git a/sp ace.go b/sp ace.go\n"},
		{"no patch", ":100644 100644 a b M\x00x.go\x00", []rawEntry{{"M", "x.go"}}, ""},
	} {
		raw, patch := splitRawPatch(tc.out)
		if !reflect.DeepEqual(raw, tc.raw) || patch != tc.patch {
			t.Errorf("%s: got %q %q, want %q %q", tc.name, raw, patch, tc.raw, tc.patch)
		}
	}
}

// One diff walks the tree where two did: GitRepoChanges runs one diff, then ls-files for the
// untracked files.
func TestGitRepoChanges_OneDiff(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.go": "1\n"})
	testkit.WriteFile(t, filepath.Join(dir, "a.go"), "2\n")
	walks := map[string]int{}
	for _, c := range gitCommands(t, func() { GitRepoChanges(dir, "") }) {
		for _, w := range []string{"diff", "ls-files"} {
			if slices.Contains(strings.Fields(c), w) {
				walks[w]++
			}
		}
	}
	if want := map[string]int{"diff": 1, "ls-files": 1}; !reflect.DeepEqual(walks, want) {
		t.Errorf("walks %v, want %v", walks, want)
	}
}
