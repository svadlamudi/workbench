package tickets

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// A file's part of a -U0 diff read into its hunks, numbered in order: a count left out is one, a
// no-newline marker is no line, a binary file has its header alone.
func TestBreakupParseFile(t *testing.T) {
	t.Parallel()
	head := "diff --git a/f.go b/f.go\n--- a/f.go\n+++ b/f.go\n"
	type hunk struct {
		N        int
		Old, New [2]int
		Add, Del int
		Head     string
		Lines    int
		Line     string
	}
	for _, c := range []struct {
		name, chunk, header string
		want                []hunk
		numbered            string
	}{
		{"a count left out is one; no-newline markers are no lines", head + "@@ -3 +3 @@ func g()\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n", head,
			[]hunk{{1, [2]int{3, 1}, [2]int{3, 1}, 1, 1, "func g()", 0, "#1 @@ -3 +3 @@ func g()"}},
			head + "#1 @@ -3 +3 @@ func g()\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n"},
		{"a deletion and an insertion, numbered in order, their lines numbered to be cut", head + "@@ -5,2 +4,0 @@\n-x\n-y\n@@ -9,0 +8,3 @@ type T\n+p\n+q\n+r\n", head,
			[]hunk{{1, [2]int{5, 2}, [2]int{4, 0}, 0, 2, "", 2, "#1 @@ -5,2 +4,0 @@"}, {2, [2]int{9, 0}, [2]int{8, 3}, 3, 0, "type T", 3, "#2 @@ -9,0 +8,3 @@ type T"}},
			head + "#1 @@ -5,2 +4,0 @@ can be cut\n   1 -x\n   2 -y\n#2 @@ -9,0 +8,3 @@ type T can be cut\n   1 +p\n   2 +q\n   3 +r\n"},
		{"one line added: not to be cut", head + "@@ -9,0 +10 @@\n+p\n", head,
			[]hunk{{1, [2]int{9, 0}, [2]int{10, 1}, 1, 0, "", 0, "#1 @@ -9,0 +10 @@"}}, head + "#1 @@ -9,0 +10 @@\n+p\n"},
		{"a binary file: its header alone", "diff --git a/b.png b/b.png\nBinary files a/b.png and b/b.png differ\n", "diff --git a/b.png b/b.png\nBinary files a/b.png and b/b.png differ\n", nil,
			"diff --git a/b.png b/b.png\nBinary files a/b.png and b/b.png differ\n"},
	} {
		fd := breakupParseFile("api/f.go", c.chunk)
		var got []hunk
		for _, h := range fd.Hunks {
			got = append(got, hunk{h.N, h.Old, h.New, h.Add, h.Del, h.Head, h.Lines, h.line()})
		}
		if fd.Header != c.header || !reflect.DeepEqual(got, c.want) || fd.numbered() != c.numbered {
			t.Errorf("%s: header %q hunks %+v, want %q %+v\nnumbered %q", c.name, fd.Header, got, c.header, c.want, fd.numbered())
		}
	}
	id := func(path, chunk string) string { return breakupParseFile(path, head+chunk).Hunks[0].ID }
	base := id("api/f.go", "@@ -3 +3 @@\n-a\n+b\n")
	for _, c := range []struct {
		name, path, chunk string
		same              bool
	}{
		{"the same change further down the new file", "api/f.go", "@@ -3 +9 @@ func g()\n-a\n+b\n", true},
		{"another file", "api/g.go", "@@ -3 +3 @@\n-a\n+b\n", false},
		{"another place in the old file", "api/f.go", "@@ -4 +3 @@\n-a\n+b\n", false},
		{"other lines added", "api/f.go", "@@ -3 +3 @@\n-a\n+c\n", false},
		{"other lines removed", "api/f.go", "@@ -3 +3 @@\n-c\n+b\n", false},
	} {
		if got := id(c.path, c.chunk); (got == base) != c.same || !regexp.MustCompile(`^h[0-9a-f]{10}$`).MatchString(got) {
			t.Errorf("%s: id %s against %s, same %v", c.name, got, base, c.same)
		}
	}
}

// A commit in a test's repo starts no maintenance: detached, it could repack after the commit returns
// and write into .git while the test's TempDir is removed.
func TestTestRepoCommitStartsNoMaintenance(t *testing.T) {
	dir := testkit.NewRepo(t, map[string]string{"a.txt": "hello\n"})
	testkit.WriteFile(t, filepath.Join(dir, "a.txt"), "world\n")
	trace := filepath.Join(t.TempDir(), "trace.json")
	c := exec.Command("git", "-C", dir, "commit", "-qam", "change")
	c.Env = append(os.Environ(), "GIT_TRACE2_EVENT="+trace)
	if out, err := c.CombinedOutput(); err != nil {
		t.Fatalf("commit: %v %s", err, out)
	}
	var started []string
	for line := range strings.Lines(testkit.ReadText(t, trace)) {
		var ev struct {
			Event string   `json:"event"`
			Argv  []string `json:"argv"`
		}
		if json.Unmarshal([]byte(line), &ev) == nil && ev.Event == "child_start" {
			started = append(started, strings.Join(ev.Argv, " "))
		}
	}
	if len(started) != 0 {
		t.Errorf("the commit started %q", started)
	}
}

// The hunks come from one pinned diff call: a repo's config that sets no prefixes, context, colour,
// an external diff, another algorithm or a textconv moves none of them; a file the cap cuts is left
// out whole.
func TestBreakupHunks(t *testing.T) {
	lines := func(n int, f func(int) string) string {
		var b strings.Builder
		for i := 1; i <= n; i++ {
			b.WriteString(f(i) + "\n")
		}
		return b.String()
	}
	dir := testkit.NewRepo(t, map[string]string{"a.txt": "hello\n", "m.go": lines(10, func(i int) string { return fmt.Sprintf("l%d", i) }), ".gitattributes": "*.txt diff=up\n"})
	for _, kv := range [][2]string{{"diff.noprefix", "true"}, {"diff.mnemonicPrefix", "true"}, {"diff.context", "7"}, {"color.diff", "always"}, {"color.ui", "always"},
		{"diff.external", "/bin/false"}, {"diff.algorithm", "patience"}, {"diff.up.textconv", "tr a-z A-Z"}, {"diff.renames", "copies"}, {"diff.relative", "true"}} {
		testkit.Git(t, dir, "config", kv[0], kv[1])
	}
	testkit.WriteFile(t, filepath.Join(dir, "a.txt"), "world\n")
	testkit.WriteFile(t, filepath.Join(dir, "m.go"), lines(10, func(i int) string {
		if i == 2 || i == 8 {
			return fmt.Sprintf("L%d", i)
		}
		return fmt.Sprintf("l%d", i)
	}))
	testkit.WriteFile(t, filepath.Join(dir, "new.go"), "package x\n")
	testkit.Git(t, dir, "add", "-A")
	testkit.Git(t, dir, "commit", "-q", "-m", "change")
	show := func(files map[string]breakupFileDiff) []string {
		var out []string
		for path, fd := range files {
			for _, h := range fd.Hunks {
				out = append(out, path+" "+h.line()+" | "+strings.ReplaceAll(h.Body, "\n", "⏎"))
			}
		}
		slices.Sort(out)
		return out
	}
	ctx := context.Background()
	files, n, err := breakupHunks(ctx, dir, "r", "HEAD~1", "HEAD^{tree}", 1<<20)
	want := []string{
		"r/a.txt #1 @@ -1 +1 @@ | -hello⏎+world⏎",
		"r/m.go #1 @@ -2 +2 @@ l1 | -l2⏎+L2⏎",
		"r/m.go #2 @@ -8 +8 @@ l7 | -l8⏎+L8⏎",
		"r/new.go #1 @@ -0,0 +1 @@ | +package x⏎",
	}
	if got := show(files); err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("hunks under the repo's config: %v\n%q\nwant\n%q", err, got, want)
	}
	files, _, err = breakupHunks(ctx, dir, "r", "HEAD~1", "HEAD^{tree}", n-3)
	if got := show(files); err != nil || !reflect.DeepEqual(got, want[:3]) {
		t.Errorf("cut 3 bytes short: %v\n%q\nwant\n%q", err, got, want[:3])
	}
}
