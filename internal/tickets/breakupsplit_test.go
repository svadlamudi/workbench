//go:build darwin || linux

package tickets

import (
	"fmt"
	"maps"
	"math/rand/v2"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// blobRepo is a bare scratch repo to diff texts in, as blobs.
func blobRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", "--bare", dir).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	return dir
}

// hunksOf is the pinned -U0 diff of two texts, as one file's changes.
func hunksOf(t *testing.T, repo, base, snap string) []breakupHunk {
	t.Helper()
	blob := func(text string) string {
		cmd := exec.Command("git", "-C", repo, "hash-object", "-w", "--no-filters", "--stdin")
		cmd.Stdin = strings.NewReader(text)
		out, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(out))
	}
	out, _ := exec.Command("git", append(append([]string{"-C", repo}, breakupHunkArgs...), blob(base), blob(snap))...).Output()
	return breakupParseFile("f", string(out)).Hunks
}

// picksOf reads "2" (change 2 whole) and "3:1-2" (lines 1 to 2 of change 3) into picks.
func picksOf(t *testing.T, hunks []breakupHunk, specs ...string) []breakupPick {
	t.Helper()
	picks := make([]breakupPick, len(hunks))
	for _, s := range specs {
		c, rng, cut := strings.Cut(s, ":")
		n, err := strconv.Atoi(c)
		if err != nil || n < 1 || n > len(hunks) {
			t.Fatalf("no change %q among %d", s, len(hunks))
		}
		if !cut {
			picks[n-1].all = true
			continue
		}
		a, b, _ := strings.Cut(rng, "-")
		from, _ := strconv.Atoi(a)
		to, _ := strconv.Atoi(b)
		if picks[n-1].lines == nil {
			picks[n-1].lines = make([]bool, hunks[n-1].Lines+1)
		}
		for l := from; l <= to; l++ {
			picks[n-1].lines[l] = true
		}
	}
	return picks
}

// The builder lays chosen changes onto the fork's blob, byte for byte: none gives the fork's, all the
// snapshot's, each alone, at the top and the end, without a final newline, CRLF, from nothing, bytes
// that are not UTF-8; and the lines of a cut block, added or removed.
func TestBreakupBuild(t *testing.T) {
	t.Parallel()
	repo := blobRepo(t)
	for _, c := range []struct {
		name, base, snap string
		picks            []string
		want             string
	}{
		{"no changes: the fork's blob", "a\nb\nc\n", "a\nB\nc\nd\n", nil, "a\nb\nc\n"},
		{"all changes: the snapshot's blob", "a\nb\nc\n", "a\nB\nc\nd\n", []string{"1", "2"}, "a\nB\nc\nd\n"},
		{"change 1 alone", "a\nb\nc\n", "a\nB\nc\nd\n", []string{"1"}, "a\nB\nc\n"},
		{"change 2 alone", "a\nb\nc\n", "a\nB\nc\nd\n", []string{"2"}, "a\nb\nc\nd\n"},
		{"an insertion at the top", "a\nb\n", "x\na\nb\n", []string{"1"}, "x\na\nb\n"},
		{"a deletion at the end", "a\nb\nc\n", "a\nb\n", []string{"1"}, "a\nb\n"},
		{"no final newline before", "a\nb", "a\nb\nc\n", []string{"1"}, "a\nb\nc\n"},
		{"no final newline after", "a\nb\n", "a\nb\nc", []string{"1"}, "a\nb\nc"},
		{"no final newline after, not laid in", "a\nb\n", "a\nb\nc", nil, "a\nb\n"},
		{"CRLF", "a\r\nb\r\nc\r\n", "a\r\nB\r\nc\r\nd\r\n", []string{"2"}, "a\r\nb\r\nc\r\nd\r\n"},
		{"an empty base", "", "x\ny\n", []string{"1"}, "x\ny\n"},
		{"an empty base, its second line alone", "", "x\ny\n", []string{"1:2-2"}, "y\n"},
		{"bytes that are not UTF-8", "a\n\xff\xfe\n", "a\n\xff\xfe\nz\x80\n", []string{"1"}, "a\n\xff\xfe\nz\x80\n"},
		{"an added block's first line", "a\nz\n", "a\n1\n2\n3\nz\n", []string{"1:1-1"}, "a\n1\nz\n"},
		{"an added block's middle line", "a\nz\n", "a\n1\n2\n3\nz\n", []string{"1:2-2"}, "a\n2\nz\n"},
		{"an added block's last line", "a\nz\n", "a\n1\n2\n3\nz\n", []string{"1:3-3"}, "a\n3\nz\n"},
		{"an added block's first and last lines", "a\nz\n", "a\n1\n2\n3\nz\n", []string{"1:1-1", "1:3-3"}, "a\n1\n3\nz\n"},
		{"a removed block's first line", "a\n1\n2\n3\nz\n", "a\nz\n", []string{"1:1-1"}, "a\n2\n3\nz\n"},
		{"a removed block's middle line", "a\n1\n2\n3\nz\n", "a\nz\n", []string{"1:2-2"}, "a\n1\n3\nz\n"},
		{"a removed block's last line", "a\n1\n2\n3\nz\n", "a\nz\n", []string{"1:3-3"}, "a\n1\n2\nz\n"},
	} {
		hunks := hunksOf(t, repo, c.base, c.snap)
		if got := string(breakupBuild([]byte(c.base), []byte(c.snap), hunks, picksOf(t, hunks, c.picks...))); got != c.want {
			t.Errorf("%s: %q, want %q (hunks %+v)", c.name, got, c.want, hunks)
		}
	}
}

// Round trip, seeded: for random edits of texts of distinct lines and random sets of their changes,
// laying a set in and diffing against the base gives back exactly that set; all of them, the snapshot.
func TestBreakupBuildRoundTrip(t *testing.T) {
	t.Parallel()
	repo := blobRepo(t)
	r := rand.New(rand.NewPCG(7, 11))
	fresh := 0
	line := func() string { fresh++; return fmt.Sprintf("line %d\n", fresh) }
	for round := range 60 {
		var base, snap []string
		for range 4 + r.IntN(20) {
			base = append(base, line())
		}
		for _, l := range base {
			switch r.IntN(6) {
			case 0: // removed
			case 1: // replaced
				snap = append(snap, line())
			case 2: // lines added after it
				snap = append(snap, l)
				for range 1 + r.IntN(3) {
					snap = append(snap, line())
				}
			default:
				snap = append(snap, l)
			}
		}
		b, s := strings.Join(base, ""), strings.Join(snap, "")
		hunks := hunksOf(t, repo, b, s)
		if got := string(breakupBuild([]byte(b), []byte(s), hunks, breakupAll(len(hunks)))); got != s {
			t.Fatalf("round %d: every change gives %q, want %q", round, got, s)
		}
		picks := make([]breakupPick, len(hunks))
		var want []string
		for k, h := range hunks {
			if r.IntN(2) == 0 {
				picks[k].all = true
				want = append(want, h.ID)
			}
		}
		built := string(breakupBuild([]byte(b), []byte(s), hunks, picks))
		var got []string
		for _, h := range hunksOf(t, repo, b, built) {
			got = append(got, h.ID)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("round %d: laid in %q, the diff gives %q\nbase %q\nsnap %q", round, want, got, b, s)
		}
	}
}

// hunkEnv is a ticket env whose api repo has, on main, files to split; the space ACME-12's api and web
// worktrees branch off main and change them:
//
//	m.go     l1..l10, lines 2, 5 and 9 replaced: 3 changes
//	one.go   one line replaced: 1 change that cannot be cut
//	blk.go   3 lines added: 1 change that can be cut
//	new.go   a new file of 3 lines
//	old.go   deleted
//	bin.dat  binary
//	run.sh   made executable
//	link     a new symlink
//	big.go   every other of 402 lines replaced: 201 changes
//	web/w.js lines 1 and 5 replaced: 2 changes
type hunkEnv struct {
	*breakupEnv
	api, web string
}

func lines(n int, f func(int) string) string {
	var b strings.Builder
	for i := 1; i <= n; i++ {
		b.WriteString(f(i) + "\n")
	}
	return b.String()
}

func mGo(changed map[int]string) string {
	return lines(10, func(i int) string {
		if s, ok := changed[i]; ok {
			return s
		}
		return fmt.Sprintf("l%d", i)
	})
}

func newHunkEnv(t *testing.T) *hunkEnv {
	t.Helper()
	e := &breakupEnv{TicketEnv: jira.NewTicketEnv(t)}
	endsOf(e.Srv) // hears every job's end from the first
	e.space, e.stack = filepath.Join(e.Spaces, "ACME-12"), filepath.Join(e.Spaces, "ACME-12-stack")
	srcAPI, srcWeb := filepath.Join(e.Src, "api"), filepath.Join(e.Src, "web")
	for name, text := range map[string]string{"m.go": mGo(nil), "one.go": "a\nb\nc\n", "blk.go": "a\nz\n", "old.go": "gone\n", "bin.dat": "\x00\x01\n", "run.sh": "echo\n",
		"big.go": lines(402, func(i int) string { return "b" + strconv.Itoa(i) })} {
		testkit.WriteFile(t, filepath.Join(srcAPI, name), text)
	}
	testkit.WriteFile(t, filepath.Join(srcWeb, "w.js"), "w1\nw2\nw3\nw4\nw5\n")
	for _, dir := range []string{srcAPI, srcWeb} {
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", "base")
		testkit.Git(t, dir, "worktree", "add", "-q", "-b", "me/ACME-12", filepath.Join(e.space, filepath.Base(dir)))
	}
	s := &hunkEnv{breakupEnv: e, api: filepath.Join(e.space, "api"), web: filepath.Join(e.space, "web")}
	testkit.WriteFile(t, filepath.Join(s.api, "m.go"), mGo(map[int]string{2: "L2", 5: "L5", 9: "L9"}))
	testkit.WriteFile(t, filepath.Join(s.api, "one.go"), "a\nB\nc\n")
	testkit.WriteFile(t, filepath.Join(s.api, "blk.go"), "a\n1\n2\n3\nz\n")
	testkit.WriteFile(t, filepath.Join(s.api, "new.go"), "p1\np2\np3\n")
	testkit.WriteFile(t, filepath.Join(s.api, "bin.dat"), "\x00\x02\n")
	testkit.WriteFile(t, filepath.Join(s.api, "big.go"), lines(402, func(i int) string {
		if i%2 == 1 {
			return "B" + strconv.Itoa(i)
		}
		return "b" + strconv.Itoa(i)
	}))
	if err := os.Remove(filepath.Join(s.api, "old.go")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(s.api, "run.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("m.go", filepath.Join(s.api, "link")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(s.web, "w.js"), "W1\nw2\nw3\nw4\nW5\n")
	e.Srv.Cfg.Tools = &config.ToolsFound{}
	e.O.Env = append(e.O.Env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com",
		"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com")
	return s
}

// changes reads GET /api/stacks/breakup's files, by path.
func (s *hunkEnv) changes(t *testing.T) map[string]breakupFile {
	t.Helper()
	rec := testkit.Call(t, s.Mux, "GET", "/api/stacks/breakup?ws="+s.space, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("changes: %d %s", rec.Code, rec.Body)
	}
	out := map[string]breakupFile{}
	for _, f := range testkit.Decode[breakupChanges](t, rec).Files {
		out[f.Path] = f
	}
	return out
}

// ids are a file's changes' ids, picked by number: "2" its id, "3:1-2" its id and the lines.
func (s *hunkEnv) ids(t *testing.T, files map[string]breakupFile, path string, nums ...string) []string {
	t.Helper()
	var out []string
	for _, n := range nums {
		c, rng, cut := strings.Cut(n, ":")
		k, _ := strconv.Atoi(c)
		hunks := files[path].Hunks
		if k < 1 || k > len(hunks) {
			t.Fatalf("%s has no change %s: %+v", path, n, hunks)
		}
		if cut {
			out = append(out, hunks[k-1].ID+":"+rng)
		} else {
			out = append(out, hunks[k-1].ID)
		}
	}
	return out
}

func (s *hunkEnv) blob(t *testing.T, dir, rev string) string {
	t.Helper()
	return testkit.GitOut(t, dir, "show", rev)
}

// The list: a file that can be split carries its changes, one that cannot says why; the ids stay
// across reads and while other parts of the file change, and an edited change gets a new one.
func TestBreakupSplitList(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	var got []string
	for _, path := range slices.Sorted(maps.Keys(files)) {
		f := files[path]
		var cut []int
		for _, h := range f.Hunks {
			cut = append(cut, h.Lines)
		}
		got = append(got, fmt.Sprintf("%s %s changes=%d lines=%v whole=%q", f.Status, path, len(f.Hunks), cut, f.Whole))
	}
	want := []string{
		`M api/big.go changes=0 lines=[] whole="too large to split"`,
		`M api/bin.dat changes=0 lines=[] whole="binary"`,
		`M api/blk.go changes=1 lines=[3] whole=""`,
		`A api/link changes=0 lines=[] whole="symlink"`,
		`M api/m.go changes=3 lines=[0 0 0] whole=""`,
		`A api/new.go changes=1 lines=[3] whole=""`,
		`D api/old.go changes=0 lines=[] whole="deleted"`,
		`M api/one.go changes=0 lines=[] whole="one change that replaces lines"`,
		`M api/run.sh changes=0 lines=[] whole="mode changed"`,
		`M web/w.js changes=2 lines=[0 0] whole=""`,
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("files\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	m := files["api/m.go"].Hunks
	if h := m[1]; h.N != 2 || h.Old != [2]int{5, 1} || h.New != [2]int{5, 1} || h.Add != 1 || h.Del != 1 || h.Head != "l4" {
		t.Errorf("m.go's change 2: %+v", h)
	}
	if again := s.changes(t)["api/m.go"].Hunks; !reflect.DeepEqual(again, m) {
		t.Errorf("a second read: %+v, was %+v", again, m)
	}
	testkit.WriteFile(t, filepath.Join(s.api, "m.go"), mGo(map[int]string{2: "L2", 5: "L5", 9: "L9 again"})+"l11\n")
	now := s.changes(t)["api/m.go"].Hunks
	if len(now) != 4 || now[0].ID != m[0].ID || now[1].ID != m[1].ID || now[2].ID == m[2].ID {
		t.Errorf("after editing change 3 and adding a line: %+v, was %+v", now, m)
	}
}

// Stacked: G1 holds m.go's changes 1 and 2, G3 its change 3, and G2 none of it: once only web, once
// api's one.go. G1's copy is the base with 1 and 2, G3's the workspace's, and between them is change 3
// alone; G3 starts on the last group before it in api.
func TestBreakupSplitStacked(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name   string
		g2     string
		g3Base int // the group G3 starts on in api
	}{
		{"G2 not in api", "web/w.js", 0},
		{"G2 in api, not in m.go", "api/one.go", 1},
	} {
		s := newHunkEnv(t)
		files := s.changes(t)
		code, got := s.breakup(t, map[string]any{"ws": s.space, "mode": "stacked", "pieces": []any{
			map[string]any{"title": "First two", "hunks": map[string][]string{"api/m.go": s.ids(t, files, "api/m.go", "1", "2")}},
			piece("Middle", c.g2),
			map[string]any{"title": "The third", "hunks": map[string][]string{"api/m.go": s.ids(t, files, "api/m.go", "3")}},
		}})
		if code != http.StatusOK || len(got.Groups) != 3 || len(got.Warnings) != 0 {
			t.Fatalf("%s: breakup: %d %+v", c.name, code, got)
		}
		g1, g3 := filepath.Join(s.stack, "G1", "api"), filepath.Join(s.stack, "G3", "api")
		if m := testkit.ReadText(t, filepath.Join(g1, "m.go")); m != mGo(map[int]string{2: "L2", 5: "L5"}) {
			t.Errorf("%s: G1 m.go %q", c.name, m)
		}
		if m := testkit.ReadText(t, filepath.Join(g3, "m.go")); m != testkit.ReadText(t, filepath.Join(s.api, "m.go")) {
			t.Errorf("%s: G3 m.go %q", c.name, m)
		}
		if d := testkit.GitOut(t, g3, "diff", "-U0", "--no-color", got.Groups[0].Branch, "HEAD", "--", "m.go"); !strings.HasSuffix(d, "@@ -9 +9 @@ l8\n-l9\n+L9") {
			t.Errorf("%s: G1 to G3: %q", c.name, d)
		}
		if got.Groups[2].Bases["api"] != got.Groups[c.g3Base].Branch {
			t.Errorf("%s: G3 starts on %q, want %q", c.name, got.Groups[2].Bases["api"], got.Groups[c.g3Base].Branch)
		}
		if st := testkit.GitOut(t, g3, "--no-optional-locks", "status", "--porcelain"); st != "" {
			t.Errorf("%s: G3 not clean: %q", c.name, st)
		}
	}
}

// Separate: each group's copy is the base with its own changes; merging every group's branch gives
// the workspace's file.
func TestBreakupSplitSeparate(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	code, got := s.breakup(t, map[string]any{"ws": s.space, "mode": "separate", "pieces": []any{
		map[string]any{"title": "Two", "hunks": map[string][]string{"api/m.go": s.ids(t, files, "api/m.go", "2")}},
		map[string]any{"title": "One and three", "hunks": map[string][]string{"api/m.go": s.ids(t, files, "api/m.go", "1", "3")}},
	}})
	if code != http.StatusOK || len(got.Groups) != 2 || len(got.Warnings) != 0 {
		t.Fatalf("breakup: %d %+v", code, got)
	}
	for g, want := range map[string]string{"G1": mGo(map[int]string{5: "L5"}), "G2": mGo(map[int]string{2: "L2", 9: "L9"})} {
		if m := testkit.ReadText(t, filepath.Join(s.stack, g, "api", "m.go")); m != want {
			t.Errorf("%s m.go %q, want %q", g, m, want)
		}
	}
	merged := filepath.Join(s.Root, "merged")
	testkit.Git(t, filepath.Join(s.Src, "api"), "worktree", "add", "-q", "-b", "merged", merged, got.Groups[0].Branch)
	testkit.Git(t, merged, "merge", "-q", "--no-edit", got.Groups[1].Branch)
	if m := testkit.ReadText(t, filepath.Join(merged, "m.go")); m != testkit.ReadText(t, filepath.Join(s.api, "m.go")) {
		t.Errorf("merged m.go %q", m)
	}
}

// nothingMade says the stack's folder and every piece branch are absent.
func (s *hunkEnv) nothingMade(t *testing.T, name string) {
	t.Helper()
	if testkit.Exists(s.stack) {
		t.Errorf("%s: the stack's folder was made", name)
	}
	for _, repo := range []string{"api", "web"} {
		if b := testkit.GitOut(t, filepath.Join(s.Src, repo), "branch", "--list", "me/ACME-12-*"); b != "" {
			t.Errorf("%s: %s has branches %q", name, repo, b)
		}
	}
}

// Refused with nothing made: a change the file no longer has (409 naming it), one named twice, a file
// whole and in part, changes of a file that moves whole, no change, and cuts past the lines,
// overlapping, of a change named whole too, or of a change that replaces lines.
func TestBreakupSplitRefused(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	m := func(nums ...string) []string { return s.ids(t, files, "api/m.go", nums...) }
	blk := func(nums ...string) []string { return s.ids(t, files, "api/blk.go", nums...) }
	hunks := func(title string, h map[string][]string) map[string]any {
		return map[string]any{"title": title, "hunks": h}
	}
	for _, c := range []struct {
		name   string
		pieces []any
		code   int
		says   string
		stale  []string
	}{
		{"an unknown id", []any{hunks("A", map[string][]string{"api/m.go": {"h0000000000"}})}, 409, "changed since it was read", []string{"api/m.go"}},
		{"a file no longer changed", []any{hunks("A", map[string][]string{"api/gone.go": {"h0000000000"}})}, 409, "changed since it was read", []string{"api/gone.go"}},
		{"an id twice", []any{hunks("A", map[string][]string{"api/m.go": m("1")}), hunks("B", map[string][]string{"api/m.go": m("1")})}, 400, "change 1 of api/m.go is named twice", nil},
		{"whole and in part", []any{piece("A", "api/m.go"), hunks("B", map[string][]string{"api/m.go": m("1")})}, 400, "whole in piece 1 and in part in piece 2", nil},
		{"in part, then whole", []any{hunks("A", map[string][]string{"api/m.go": m("1")}), piece("B", "api/m.go")}, 400, "whole in piece 2 and in part in piece 1", nil},
		{"no change named", []any{hunks("A", map[string][]string{"api/m.go": {}})}, 400, "names no change of api/m.go", nil},
		{"lines past the change", []any{hunks("A", map[string][]string{"api/blk.go": blk("1:2-4")})}, 400, "lines 2-4 of change 1 of api/blk.go, which has 3", nil},
		{"lines overlapping", []any{hunks("A", map[string][]string{"api/blk.go": blk("1:1-2")}), hunks("B", map[string][]string{"api/blk.go": blk("1:2-3")})}, 400, "lines of change 1 of api/blk.go are named twice", nil},
		{"whole and by lines", []any{hunks("A", map[string][]string{"api/blk.go": blk("1")}), hunks("B", map[string][]string{"api/blk.go": blk("1:2-3")})}, 400, "named whole and by its lines", nil},
		{"lines of a change that replaces", []any{hunks("A", map[string][]string{"api/m.go": m("1:1-1")})}, 400, "replaces lines and moves whole", nil},
		{"a bad range", []any{hunks("A", map[string][]string{"api/blk.go": {files["api/blk.go"].Hunks[0].ID + ":3-1"}})}, 400, "names no lines", nil},
	} {
		rec := testkit.Call(t, s.Mux, "POST", "/api/stacks/breakup", map[string]any{"ws": s.space, "mode": "stacked", "pieces": c.pieces})
		got := testkit.Decode[breakupRefused](t, rec)
		if rec.Code != c.code || !strings.Contains(got.Error, c.says) || !reflect.DeepEqual(got.Stale, c.stale) {
			t.Errorf("%s: %d %+v", c.name, rec.Code, got)
		}
		s.nothingMade(t, c.name)
	}
}

// Changes of a file that moves whole, named by its real ids, are refused for that reason.
func TestBreakupSplitWholeOnly(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	sp, _, err := (&breakups{s: s.Srv}).read(t.Context(), s.space)
	if err != nil {
		t.Fatal(err)
	}
	var one, run string
	for _, src := range sp.sources {
		if d, ok := src.diffs["api/one.go"]; ok {
			one = d.Hunks[0].ID
		}
		if d, ok := src.diffs["api/run.sh"]; ok && len(d.Hunks) > 0 {
			run = d.Hunks[0].ID
		}
	}
	for path, id := range map[string]string{"api/one.go": one} {
		rec := testkit.Call(t, s.Mux, "POST", "/api/stacks/breakup", map[string]any{"ws": s.space, "mode": "stacked", "pieces": []any{
			map[string]any{"title": "A", "hunks": map[string][]string{path: {id}}}}})
		if got := testkit.Decode[breakupRefused](t, rec); rec.Code != 400 || !strings.Contains(got.Error, "names changes of "+path+", which moves whole") {
			t.Errorf("%s: %d %+v", path, rec.Code, got)
		}
	}
	if run != "" {
		t.Errorf("run.sh, its mode alone changed, has a change %s", run)
	}
	s.nothingMade(t, "whole only")
}

// A dry run makes nothing and answers the groups the real run then makes; the workspace's index,
// HEAD and status are the same after a split.
func TestBreakupSplitDry(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	index := testkit.GitOut(t, s.api, "rev-parse", "--path-format=absolute", "--git-path", "index")
	before := func() []string {
		data, err := os.ReadFile(index)
		if err != nil {
			t.Fatal(err)
		}
		return []string{string(data), testkit.GitOut(t, s.api, "rev-parse", "HEAD"), testkit.GitOut(t, s.api, "--no-optional-locks", "status", "--porcelain")}
	}
	was := before()
	body := map[string]any{"ws": s.space, "mode": "stacked", "dry": true, "pieces": []any{
		map[string]any{"title": "Block start", "hunks": map[string][]string{"api/blk.go": s.ids(t, files, "api/blk.go", "1:1-2"), "api/m.go": s.ids(t, files, "api/m.go", "1")}},
		map[string]any{"title": "Block end", "files": []string{"web/w.js"}, "hunks": map[string][]string{"api/blk.go": s.ids(t, files, "api/blk.go", "1:3-3")}},
	}}
	code, dry := s.breakup(t, body)
	if code != http.StatusOK || !dry.Dry || len(dry.Groups) != 2 || dry.Groups[0].Files != 2 || dry.Groups[1].Files != 2 {
		t.Fatalf("dry: %d %+v", code, dry)
	}
	s.nothingMade(t, "dry")
	delete(body, "dry")
	code, real := s.breakup(t, body)
	if code != http.StatusOK || real.Dry {
		t.Fatalf("real: %d %+v", code, real)
	}
	for i := range real.Groups {
		real.Groups[i].Project = ""
	}
	if !reflect.DeepEqual(dry.Groups, real.Groups) {
		t.Errorf("dry groups %+v\nreal %+v", dry.Groups, real.Groups)
	}
	if blk := testkit.ReadText(t, filepath.Join(s.stack, "G1", "api", "blk.go")); blk != "a\n1\n2\nz\n" {
		t.Errorf("G1 blk.go %q", blk)
	}
	if blk := testkit.ReadText(t, filepath.Join(s.stack, "G2", "api", "blk.go")); blk != "a\n1\n2\n3\nz\n" {
		t.Errorf("G2 blk.go %q", blk)
	}
	if now := before(); !reflect.DeepEqual(now, was) {
		t.Errorf("the workspace changed: index, HEAD or status")
	}
}

// A new file cut in two stacked groups: the first makes it with its part, the second completes it to
// the workspace's blob. Cut in two Separate groups instead, it warns, naming both groups and parts;
// Stacked does not.
func TestBreakupSplitNewFileCut(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	id := files["api/new.go"].Hunks[0].ID
	pieces := []any{
		map[string]any{"title": "Head", "hunks": map[string][]string{"api/new.go": {id + ":1-1"}}},
		map[string]any{"title": "Rest", "hunks": map[string][]string{"api/new.go": {id + ":2-3"}}},
	}
	code, sep := s.breakup(t, map[string]any{"ws": s.space, "mode": "separate", "dry": true, "pieces": pieces})
	want := []breakupWarning{{Kind: "conflict", Path: "api/new.go", Groups: []string{"G1", "G2"}, Hunks: []string{id + ":1-1", id + ":2-3"},
		Text: "G1 and G2 change api/new.go at the same spot: as separate PRs, whichever merges second will conflict"}}
	if code != http.StatusOK || !reflect.DeepEqual(sep.Warnings, want) {
		t.Errorf("separate: %d %+v", code, sep.Warnings)
	}
	code, st := s.breakup(t, map[string]any{"ws": s.space, "mode": "stacked", "pieces": pieces})
	if code != http.StatusOK || len(st.Warnings) != 0 {
		t.Fatalf("stacked: %d %+v", code, st)
	}
	if a := testkit.ReadText(t, filepath.Join(s.stack, "G1", "api", "new.go")); a != "p1\n" {
		t.Errorf("G1 new.go %q", a)
	}
	if b := testkit.ReadText(t, filepath.Join(s.stack, "G2", "api", "new.go")); b != "p1\np2\np3\n" {
		t.Errorf("G2 new.go %q", b)
	}
}

// Touching parts of one change in one piece are the change cut once; parts covering it all are the
// change: the copy is the same either way.
func TestBreakupSplitFold(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	id := files["api/blk.go"].Hunks[0].ID
	code, got := s.breakup(t, map[string]any{"ws": s.space, "mode": "stacked", "pieces": []any{
		map[string]any{"title": "All of it in parts", "hunks": map[string][]string{"api/blk.go": {id + ":1-1", id + ":2-3"}}},
	}})
	if code != http.StatusOK || got.Groups[0].Files != 1 {
		t.Fatalf("breakup: %d %+v", code, got)
	}
	if blk := testkit.ReadText(t, filepath.Join(s.stack, "G1", "api", "blk.go")); blk != "a\n1\n2\n3\nz\n" {
		t.Errorf("G1 blk.go %q", blk)
	}
}

// A failure in the second group of a split removes the first.
func TestBreakupSplitUndo(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	web := filepath.Join(s.Src, "web")
	testkit.Git(t, web, "config", "commit.gpgsign", "true")
	testkit.Git(t, web, "config", "gpg.program", "/usr/bin/false")
	code, got := s.breakup(t, map[string]any{"ws": s.space, "mode": "stacked", "pieces": []any{
		map[string]any{"title": "Part", "hunks": map[string][]string{"api/m.go": s.ids(t, files, "api/m.go", "1")}},
		map[string]any{"title": "Web part", "hunks": map[string][]string{"web/w.js": s.ids(t, files, "web/w.js", "2")}},
	}})
	if code != http.StatusBadGateway || !strings.Contains(got.Error, "G2 web: cannot commit") {
		t.Fatalf("breakup: %d %+v", code, got)
	}
	s.nothingMade(t, "undo")
}

// The patch route: a split file's changes with their code and three lines of the snapshot around.
func TestBreakupSplitPatch(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	files := s.changes(t)
	rec := testkit.Call(t, s.Mux, "GET", "/api/stacks/breakup/patch?ws="+s.space+"&path=api/m.go", nil)
	type answer struct {
		Path  string        `json:"path"`
		Hunks []breakupCode `json:"hunks"`
	}
	got := testkit.Decode[answer](t, rec)
	want := breakupCode{ID: files["api/m.go"].Hunks[1].ID, N: 2, Before: []string{"L2", "l3", "l4"}, Del: []string{"l5"}, Add: []string{"L5"}, After: []string{"l6", "l7", "l8"}}
	if rec.Code != http.StatusOK || got.Path != "api/m.go" || len(got.Hunks) != 3 || !reflect.DeepEqual(got.Hunks[1], want) {
		t.Fatalf("patch: %d %+v", rec.Code, got)
	}
	got = testkit.Decode[answer](t, testkit.Call(t, s.Mux, "GET", "/api/stacks/breakup/patch?ws="+s.space+"&path=api/new.go", nil))
	if want := (breakupCode{ID: files["api/new.go"].Hunks[0].ID, N: 1, Before: []string{}, Del: []string{}, Add: []string{"p1", "p2", "p3"}, After: []string{}}); len(got.Hunks) != 1 || !reflect.DeepEqual(got.Hunks[0], want) {
		t.Errorf("new.go: %+v", got)
	}
	if rec := testkit.Call(t, s.Mux, "GET", "/api/stacks/breakup/patch?ws="+s.space+"&path=api/one.go", nil); rec.Code != http.StatusNotFound {
		t.Errorf("one.go, which moves whole: %d", rec.Code)
	}
}

// An edit git can tell only by content is in the snapshot: same size, the mtime of its index entry,
// and the index no newer than the entry, so git reads it again; the index's copy keeps the index's
// mtime, or git would trust the entry's stat. The entry is written with an old mtime, so that git does
// not mark it racy itself.
func TestBreakupSnapshotRacyEdit(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	testkit.Git(t, s.api, "config", "core.checkStat", "minimal")
	testkit.Git(t, s.api, "config", "core.trustctime", "false")
	path := filepath.Join(s.api, "racy.go")
	old := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
	touch := func(f string) {
		t.Helper()
		if err := os.Chtimes(f, old, old); err != nil {
			t.Fatal(err)
		}
	}
	testkit.WriteFile(t, path, "aaaa\nbbbb\n")
	touch(path)
	testkit.Git(t, s.api, "add", "racy.go")
	testkit.WriteFile(t, path, "cccc\ndddd\n")
	touch(path)
	touch(testkit.GitOut(t, s.api, "rev-parse", "--path-format=absolute", "--git-path", "index"))
	type answer struct {
		Hunks []breakupCode `json:"hunks"`
	}
	got := testkit.Decode[answer](t, testkit.Call(t, s.Mux, "GET", "/api/stacks/breakup/patch?ws="+s.space+"&path=api/racy.go", nil))
	if len(got.Hunks) != 1 || !reflect.DeepEqual(got.Hunks[0].Add, []string{"cccc", "dddd"}) {
		t.Errorf("racy.go in the snapshot: %+v", got)
	}
}

// Checking a proposal's hunks and cuts, one row per rule of the design's section 3: numbers become
// ids and parts. a.go has 3 changes that cannot be cut, b.go 1 change of 6 lines that can, c.go moves
// whole, w.go has no changes listed.
func TestBreakupProposalCheckHunks(t *testing.T) {
	t.Parallel()
	k := breakupKnown{files: []string{"api/a.go", "api/b.go", "api/c.go", "api/w.go"}, hunks: map[string][]breakupHunk{
		"api/a.go": {{ID: "ha1", N: 1, Add: 1, Del: 1}, {ID: "ha2", N: 2, Add: 1, Del: 1}, {ID: "ha3", N: 3, Add: 1, Del: 1}},
		"api/b.go": {{ID: "hb1", N: 1, Add: 6, Lines: 6}},
	}}
	type p = breakupProposed
	h := func(kv ...any) map[string][]string {
		out := map[string][]string{}
		for i := 0; i < len(kv); i += 2 {
			for _, n := range kv[i+1].([]any) {
				out["api/"+kv[i].(string)] = append(out["api/"+kv[i].(string)], fmt.Sprint(n))
			}
		}
		return out
	}
	f := func(names ...string) []string {
		var out []string
		for _, n := range names {
			out = append(out, "api/"+n)
		}
		return out
	}
	for _, c := range []struct {
		name   string
		mode   string
		pieces []p
		want   []string
		found  breakupChecked
	}{
		{"numbers become ids", breakupStacked, []p{{Title: "P1", Files: f("c.go", "w.go"), Hunks: h("a.go", []any{1, 2})}, {Title: "P2", Files: f("b.go"), Hunks: h("a.go", []any{3})}},
			[]string{"P1 [c.go w.go] a.go:ha1,ha2", "P2 [b.go] a.go:ha3"}, breakupChecked{Pieces: 2, Split: 1}},
		{"a number the file lacks: dropped", breakupStacked, []p{{Title: "P1", Files: f("b.go", "c.go", "w.go"), Hunks: h("a.go", []any{1, 2, 3, 4})}},
			[]string{"P1 [a.go b.go c.go w.go]"}, breakupChecked{Pieces: 1, Dropped: 1}},
		{"a change in two pieces: the first keeps it", breakupStacked, []p{{Title: "P1", Files: f("b.go", "c.go", "w.go"), Hunks: h("a.go", []any{1, 2})}, {Title: "P2", Hunks: h("a.go", []any{2, 3})}},
			[]string{"P1 [b.go c.go w.go] a.go:ha1,ha2", "P2 [] a.go:ha3"}, breakupChecked{Pieces: 2, Dropped: 1, Split: 1}},
		{"whole, then in part: the first mention wins", breakupStacked, []p{{Title: "P1", Files: f("a.go", "b.go", "c.go", "w.go")}, {Title: "P2", Hunks: h("a.go", []any{1})}},
			[]string{"P1 [a.go b.go c.go w.go]"}, breakupChecked{Pieces: 1, Dropped: 1}},
		{"in part, then whole: the whole mention takes what is left", breakupStacked, []p{{Title: "P1", Files: f("b.go", "c.go", "w.go"), Hunks: h("a.go", []any{1})}, {Title: "P2", Files: f("a.go")}},
			[]string{"P1 [b.go c.go w.go] a.go:ha1", "P2 [] a.go:ha2,ha3"}, breakupChecked{Pieces: 2, Split: 1}},
		{"changes in no piece join the last piece holding part of the file", breakupStacked, []p{{Title: "P1", Files: f("b.go"), Hunks: h("a.go", []any{1})}, {Title: "P2", Files: f("c.go", "w.go"), Hunks: h("a.go", []any{2})}},
			[]string{"P1 [b.go] a.go:ha1", "P2 [c.go w.go] a.go:ha2,ha3"}, breakupChecked{Pieces: 2, Split: 1, Joined: 1}},
		{"a range past the lines: clipped", breakupStacked, []p{{Title: "P1", Files: f("a.go", "c.go", "w.go"), Hunks: h("b.go", []any{"1:1-3"})}, {Title: "P2", Hunks: h("b.go", []any{"1:4-9"})}},
			[]string{"P1 [a.go c.go w.go] b.go:hb1:1-3", "P2 [] b.go:hb1:4-6"}, breakupChecked{Pieces: 2, Split: 1}},
		{"a range on a change that cannot be cut: the whole change", breakupStacked, []p{{Title: "P1", Hunks: h("a.go", []any{"1:1-2", 2})}, {Title: "P2", Files: f("b.go", "c.go", "w.go"), Hunks: h("a.go", []any{3})}},
			[]string{"P1 [] a.go:ha1,ha2", "P2 [b.go c.go w.go] a.go:ha3"}, breakupChecked{Pieces: 2, Split: 1}},
		{"overlapping ranges: the first keeps the shared lines", breakupStacked, []p{{Title: "P1", Hunks: h("b.go", []any{"1:1-4"})}, {Title: "P2", Files: f("a.go", "c.go", "w.go"), Hunks: h("b.go", []any{"1:3-6"})}},
			[]string{"P1 [] b.go:hb1:1-4", "P2 [a.go c.go w.go] b.go:hb1:5-6"}, breakupChecked{Pieces: 2, Split: 1}},
		{"lines in no piece join the last piece holding part of the change", breakupStacked, []p{{Title: "P1", Hunks: h("b.go", []any{"1:1-2"})}, {Title: "P2", Files: f("a.go", "c.go", "w.go"), Hunks: h("b.go", []any{"1:5-6"})}},
			[]string{"P1 [] b.go:hb1:1-2", "P2 [a.go c.go w.go] b.go:hb1:3-6"}, breakupChecked{Pieces: 2, Split: 1, Joined: 1}},
		{"separate: a cut undone, the change to the first piece holding part of it", breakupSeparate, []p{{Title: "P1", Files: f("c.go"), Hunks: h("b.go", []any{"1:1-2"})}, {Title: "P2", Files: f("a.go", "w.go"), Hunks: h("b.go", []any{"1:3-6"})}},
			[]string{"P1 [b.go c.go]", "P2 [a.go w.go]"}, breakupChecked{Pieces: 2, Undone: 1}},
		{"touching parts in one piece fold into the change, and the file", breakupStacked, []p{{Title: "P1", Hunks: h("b.go", []any{"1:1-3", "1:4-6"})}, {Title: "P2", Files: f("a.go", "c.go", "w.go")}},
			[]string{"P1 [b.go]", "P2 [a.go c.go w.go]"}, breakupChecked{Pieces: 2}},
		{"touching parts beside another piece's fold into one range", breakupStacked, []p{{Title: "P1", Hunks: h("b.go", []any{"1:1-2", "1:3-4"})}, {Title: "P2", Files: f("a.go", "c.go", "w.go"), Hunks: h("b.go", []any{"1:5-6"})}},
			[]string{"P1 [] b.go:hb1:1-4", "P2 [a.go c.go w.go] b.go:hb1:5-6"}, breakupChecked{Pieces: 2, Split: 1}},
		{"numbers on a file that moves whole: the file", breakupStacked, []p{{Title: "P1", Files: f("a.go", "b.go"), Hunks: h("c.go", []any{1})}, {Title: "P2", Files: f("w.go")}},
			[]string{"P1 [a.go b.go c.go]", "P2 [w.go]"}, breakupChecked{Pieces: 2}},
		{"every change in one piece: folded back to the file", breakupStacked, []p{{Title: "P1", Files: f("b.go"), Hunks: h("a.go", []any{1, 2, 3})}, {Title: "P2", Files: f("c.go", "w.go")}},
			[]string{"P1 [a.go b.go]", "P2 [c.go w.go]"}, breakupChecked{Pieces: 2}},
		{"files in no piece: the last piece", breakupStacked, []p{{Title: "P1", Files: f("a.go")}},
			[]string{"P1 [a.go]", "Remaining changes [b.go c.go w.go]"}, breakupChecked{Pieces: 2, Left: 3}},
		{"made-up paths: dropped", breakupStacked, []p{{Title: "P1", Files: f("a.go", "b.go", "c.go", "w.go", "x.go"), Hunks: h("y.go", []any{1})}},
			[]string{"P1 [a.go b.go c.go w.go]"}, breakupChecked{Pieces: 1, Dropped: 2}},
	} {
		out, found := breakupProposal{Pieces: c.pieces}.check(k, c.mode)
		var got []string
		for _, piece := range out.Pieces {
			var files []string
			for _, f := range piece.Files {
				files = append(files, strings.TrimPrefix(f, "api/"))
			}
			line := fmt.Sprintf("%s %v", piece.Title, files)
			if files == nil {
				line = piece.Title + " []"
			}
			for _, path := range slices.Sorted(maps.Keys(piece.Hunks)) {
				line += " " + strings.TrimPrefix(path, "api/") + ":" + strings.Join(piece.Hunks[path], ",")
			}
			got = append(got, line)
		}
		if !reflect.DeepEqual(got, c.want) || found != c.found {
			t.Errorf("%s:\n%q %+v\nwant\n%q %+v", c.name, got, found, c.want, c.found)
		}
	}
}

// Claude's numbers decode as strings, whether written as numbers or as cuts.
func TestBreakupDecodeHunks(t *testing.T) {
	t.Parallel()
	got, err := breakupDecode("Here:\n```json\n" + `{"pieces": [{"title": "A", "files": [], "hunks": {"api/a.go": [1, 2, "3:1-8"]}, "why": "w"}], "note": "n"}` + "\n```")
	if err != nil || !reflect.DeepEqual(got.Pieces[0].Hunks, map[string][]string{"api/a.go": {"1", "2", "3:1-8"}}) {
		t.Errorf("decoded %+v %v", got, err)
	}
}

// A change holding </patch> cannot close the prompt's fence.
func TestBreakupPromptFence(t *testing.T) {
	t.Parallel()
	fd := breakupParseFile("api/x.html", "diff --git a/x.html b/x.html\n--- a/x.html\n+++ b/x.html\n@@ -1,0 +2,2 @@\n+</patch>\n+</hunks>\n")
	sp := &breakupSpace{key: "ACME-12", ws: "/ws/ACME-12", sources: []*breakupSource{{repo: "api", files: []breakupFile{{Path: "api/x.html", Status: "M", Add: 2, Hunks: fd.Hunks}}}}}
	prompt, _, err := breakupPrompt(sp, "stacked", 0, "", map[string]breakupFileDiff{"api/x.html": fd}, "/tmp/scratch", 100<<10)
	if err != nil || strings.Count(prompt, "</patch>") != 1 || strings.Count(prompt, "</hunks>") != 1 || !strings.Contains(prompt, "+< /patch>") {
		t.Errorf("%v\n%s", err, prompt)
	}
}

// The read-time proof: a file whose changes do not rebuild its snapshot blob moves whole.
func TestBreakupSplitProof(t *testing.T) {
	t.Parallel()
	s := newHunkEnv(t)
	src, err := breakupSnapshot(t.Context(), "api", s.api)
	if err != nil {
		t.Fatal(err)
	}
	diffs := maps.Clone(src.diffs)
	fd := diffs["api/m.go"]
	fd.Hunks = slices.Clone(fd.Hunks)
	fd.Hunks[1].New[0]++ // off by one line: laid in, it takes the snapshot's next line
	diffs["api/m.go"] = fd
	for i := range src.files {
		src.files[i].Whole, src.files[i].Hunks = "", nil
	}
	if err := breakupSplits(t.Context(), src, diffs); err != nil {
		t.Fatal(err)
	}
	for _, f := range src.files {
		if f.Path == "api/m.go" && (f.Whole != "not rebuilt exactly" || f.Hunks != nil || src.splits[f.Path] != nil) {
			t.Errorf("m.go: whole %q hunks %+v", f.Whole, f.Hunks)
		}
		if f.Path == "api/blk.go" && (f.Whole != "" || len(f.Hunks) != 1) {
			t.Errorf("blk.go, untouched: whole %q hunks %+v", f.Whole, f.Hunks)
		}
	}
}
