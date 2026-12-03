package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/testkit"
)

const mark, unmark = grepMarkStart, grepMarkEnd

func TestStripGrepMarksAndWindow(t *testing.T) {
	plain, ranges := stripGrepMarks([]byte("a" + mark + "bc" + unmark + "d" + mark + "é" + unmark + "\r"))
	if string(plain) != "abcdé" || !reflect.DeepEqual(ranges, [][2]int{{1, 3}, {4, 6}}) {
		t.Fatalf("plain %q, ranges %v", plain, ranges)
	}
	text, cut, col, out := matchWindow(plain, ranges, 0)
	if text != "abcdé" || cut != 0 || col != 1 || !reflect.DeepEqual(out, [][2]int{{1, 3}, {4, 5}}) {
		t.Fatalf("window %q cut %d col %d ranges %v", text, cut, col, out)
	}

	// A long line is cut around the first match on character boundaries; offsets count UTF-16 units.
	long := []byte(strings.Repeat("é", 300) + mark + "needle" + unmark + strings.Repeat("x", 600))
	plain, ranges = stripGrepMarks(long)
	text, cut, col, out = matchWindow(plain, ranges, 0)
	if len(text) > findMaxText || col != 300 || cut != 260 || !reflect.DeepEqual(out, [][2]int{{40, 46}}) || text[out[0][0]*2:out[0][0]*2+6] != "needle" {
		t.Fatalf("long line: len %d cut %d col %d ranges %v", len(text), cut, col, out)
	}

	// Bytes that are not UTF-8 count one unit each, as the U+FFFD they become.
	plain, ranges = stripGrepMarks([]byte("\xff\xfe" + mark + "x" + unmark))
	if text, _, col, out = matchWindow(plain, ranges, 0); text != "\uFFFD\uFFFDx" || col != 2 || !reflect.DeepEqual(out, [][2]int{{2, 3}}) {
		t.Fatalf("invalid UTF-8: %q col %d ranges %v", text, col, out)
	}

	// A match that splits a character (PCRE without UTF mode) widens to whole characters.
	plain, ranges = stripGrepMarks([]byte("\xc3" + mark + "\xa9" + unmark + "z"))
	if text, _, _, out = matchWindow(plain, ranges, 0); text != "éz" || !reflect.DeepEqual(out, [][2]int{{0, 1}}) {
		t.Fatalf("split character: %q ranges %v", text, out)
	}

	// Without paint (an empty match), the column comes from git's byte column.
	if _, _, col, out = matchWindow([]byte("ééx"), nil, 4); col != 2 || len(out) != 0 {
		t.Fatalf("unpainted: col %d ranges %v", col, out)
	}

	// A line full of matches keeps only the ranges the window shows, at most findMaxRanges.
	plain, ranges = stripGrepMarks([]byte(strings.Repeat(mark+"a"+unmark+"b", 5000)))
	if len(plain) != 10000 || len(ranges) > findMaxRanges+1 {
		t.Fatalf("dense line: %d bytes, %d ranges kept", len(plain), len(ranges))
	}
	text, cut, col, out = matchWindow(plain, ranges, 0)
	if len(text) != findMaxText || cut != 0 || col != 0 || len(out) != findMaxRanges || out[49] != [2]int{98, 99} {
		t.Fatalf("dense line: len %d cut %d col %d, %d ranges ending %v", len(text), cut, col, len(out), out[len(out)-1])
	}

	// A window that would end inside a character ends before it.
	plain, ranges = stripGrepMarks([]byte(mark + "x" + unmark + strings.Repeat("é", 400)))
	if text, _, _, out = matchWindow(plain, ranges, 0); len(text) != findMaxText-1 || !utf8.ValidString(text) || !reflect.DeepEqual(out, [][2]int{{0, 1}}) {
		t.Fatalf("window end inside a character: len %d ranges %v", len(text), out)
	}
}

func TestParseGrepLine(t *testing.T) {
	m, ok := parseGrepLine([]byte("db/a.go\x0012\x005\x00\tif " + mark + "CTX" + unmark + " == nil { " + mark + "ctx" + unmark + " = x }"))
	if !ok || m.Rel != "db/a.go" || m.Line != 11 || m.Col != 4 || m.Cut != 0 || m.Text != "\tif CTX == nil { ctx = x }" {
		t.Fatalf("got %+v", m)
	}
	if want := [][2]int{{4, 7}, {17, 20}}; !reflect.DeepEqual(m.Ranges, want) {
		t.Fatalf("ranges = %v, want %v", m.Ranges, want)
	}
	for _, bad := range []string{"garbage", "f\x00x\x001\x00t", "f\x000\x001\x00t"} {
		if _, ok := parseGrepLine([]byte(bad)); ok {
			t.Errorf("%q parsed", bad)
		}
	}
}

func TestParseMasksAndSearchDir(t *testing.T) {
	masks, err := parseMasks(" *.go, !*_test.go , ./cmd/*.go,/top.go,, ! ")
	want := []grepMask{{"*.go", false}, {"*_test.go", true}, {"cmd/*.go", false}, {"top.go", false}}
	if err != nil || !reflect.DeepEqual(masks, want) {
		t.Fatalf("masks %v, %v", masks, err)
	}
	for _, bad := range []string{"../x", "a/../b", "a\x01b", strings.Repeat("x", findMaxMask+1), strings.Repeat("a,", findMaxMasks+1)} {
		if _, err := parseMasks(bad); err == nil {
			t.Errorf("mask %q accepted", bad)
		}
	}
	for in, want := range map[string]string{"": "", ".": "", "a/b/": "a/b", "a//b": "a/b", "a/./b": "a/b", "a/b/..": "a"} {
		if got, err := searchDir(in); err != nil || got != want {
			t.Errorf("searchDir(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"/abs", "..", "../x", "a/../..", "a\nb"} {
		if _, err := searchDir(bad); err == nil {
			t.Errorf("dir %q accepted", bad)
		}
	}
}

func TestGrepPathspecs(t *testing.T) {
	masks := []grepMask{{"*.go", false}, {"*_test.go", true}, {"cmd/*.go", false}}
	got := grepPathspecs(masks, "app/[id]", []string{"app/[id]/repo"}, []string{"extra"})
	want := []string{`:(glob,icase)app/\[id]/**/*.go`, `:(exclude,glob,icase)app/\[id]/**/*_test.go`, `:(glob,icase)app/\[id]/cmd/*.go`,
		":(exclude,literal)app/[id]/repo", "extra"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("with masks:\n got %q\nwant %q", got, want)
	}
	if got := grepPathspecs([]grepMask{{"*_test.go", true}}, "", nil, nil); !reflect.DeepEqual(got, []string{":(exclude,glob,icase)**/*_test.go", "."}) {
		t.Errorf("exclude-only masks: %q", got)
	}
	if got := grepPathspecs(nil, "a b", nil, nil); !reflect.DeepEqual(got, []string{":(literal)a b"}) {
		t.Errorf("a directory without masks: %q", got)
	}
	if got := skipPathspecs("plain/node_modules/x"); !reflect.DeepEqual(got, []string{":(exclude,glob)**/.cache/**"}) {
		t.Errorf("searching inside node_modules: %q", got)
	}
}

// jobSummary is a grep job as "repo [no-index] pathspecs…", the pathspecs that keep AlwaysSkip out
// left aside.
func jobSummary(jobs []grepJob) []string {
	var list []string
	for _, j := range jobs {
		i := slices.Index(j.args, "--")
		specs := slices.DeleteFunc(slices.Clone(j.args[i+1:]), func(s string) bool { return strings.HasPrefix(s, ":(exclude,glob)**/") })
		mode := ""
		if slices.Contains(j.args, "--no-index") {
			mode = " no-index"
		}
		list = append(list, fmt.Sprintf("%q%s %s", j.repo, mode, strings.Join(specs, " ")))
	}
	return list
}

func TestGrepJobs(t *testing.T) {
	ws := []string{"a", "a/sub", "b"}
	for _, tc := range []struct {
		repos []string
		dir   string
		want  []string
	}{
		{ws, "", []string{`"" no-index . :(exclude,literal)a :(exclude,literal)a/sub :(exclude,literal)b`, `"a" .`, `"a/sub" .`, `"b" .`}},
		{ws, "a", []string{`"a" .`, `"a/sub" .`}},
		{ws, "a/x", []string{`"a" :(literal)x`}},
		{ws, "a/sub/y", []string{`"a/sub" :(literal)y`}},
		{ws, "plain", []string{`"" no-index :(literal)plain`}},
		{[]string{"", "nested"}, "", []string{`"" .`, `"nested" .`}},
		{[]string{"", "nested"}, "nested/x", []string{`"nested" :(literal)x`}},
		{[]string{"", "nested"}, "src", []string{`"" :(literal)src`}},
		{nil, "", []string{`"" no-index .`}},
	} {
		got := jobSummary(grepJobs("/ws", tc.repos, grepOpts{query: "q", engine: engineFixed, dir: tc.dir}))
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("repos %q, dir %q:\n got %q\nwant %q", tc.repos, tc.dir, got, tc.want)
		}
	}
	args := grepJobs("/ws", []string{""}, grepOpts{query: "-x", engine: enginePCRE, word: true})[0].args
	for _, want := range []string{"--untracked", "--no-recurse-submodules", "-i", "-w", "-P", "-e -x --", "--color=always", "color.grep.matchSelected=" + grepMarkColor} {
		if !strings.Contains(strings.Join(args, " "), want) {
			t.Errorf("args %q lack %q", args, want)
		}
	}
}

func TestFairQuotas(t *testing.T) {
	for _, tc := range []struct {
		counts []int
		limit  int
		want   []int
	}{
		{[]int{100, 2, 50}, 10, []int{4, 2, 4}},
		{[]int{0, 30, 3}, 10, []int{0, 7, 3}},
		{[]int{100, 100, 100}, 10, []int{3, 3, 4}},
		{[]int{5, 5}, 100, []int{5, 5}},
		{nil, 10, []int{}},
	} {
		if got := fairQuotas(tc.counts, tc.limit); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("fairQuotas(%v, %d) = %v, want %v", tc.counts, tc.limit, got, tc.want)
		}
	}
}

// newSearchWorkspace builds a ticket-space-like project: a root that is no repo, with files and a
// plain directory of its own, repos a (with nested repo a/sub) and b, ignored files, node_modules
// and a binary file, all holding "needle".
func newSearchWorkspace(t *testing.T) (*Server, *http.ServeMux, string) {
	t.Helper()
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	for name, content := range map[string]string{
		"root.txt":                  "root needle 123\n",
		".gitignore":                "skip/\n",
		"skip/s.go":                 "needle skipped\n",
		"plain/p.go":                "plain needle x\n",
		"plain/[id]/page.tsx":       "needle in brackets\n",
		"plain/node_modules/x/i.js": "needle nm\n",
		"node_modules/t.js":         "needle top nm\n",
	} {
		testkit.WriteFile(t, filepath.Join(root, name), content)
	}
	repo := func(rel string, files map[string]string) {
		dir := filepath.Join(root, rel)
		testkit.Git(t, root, "init", "-q", "-b", "main", dir)
		for name, content := range files {
			testkit.WriteFile(t, filepath.Join(dir, name), content)
		}
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", "init")
	}
	repo("a", map[string]string{"m.go": "func needle() { needle42 }\n\tx := \"é needle\"\n", "m_test.go": "needle in test\n", ".gitignore": "ignored.go\n"})
	repo("a/sub", map[string]string{"n.go": "nested needle\n"})
	repo("b", map[string]string{"m.go": "needle words: needles xneedle needle_x (needle)\n", "bin.dat": "needle\x00bin"})
	testkit.WriteFile(t, filepath.Join(root, "a", "ignored.go"), "needle ignored\n")
	testkit.WriteFile(t, filepath.Join(root, "a", "untracked.go"), "needle untracked\n")
	return s, mux, root
}

func findInFiles(t *testing.T, mux *http.ServeMux, params ...string) (int, grepResult, string) {
	t.Helper()
	q := url.Values{"project": {"p"}}
	for i := 0; i+1 < len(params); i += 2 {
		q.Set(params[i], params[i+1])
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/findinfiles?"+q.Encode(), nil))
	var res grepResult
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
			t.Fatalf("%v in %s", err, rec.Body)
		}
	}
	return rec.Code, res, rec.Body.String()
}

// hits lists a result's matches as rel:line, failing on a match that comes twice.
func hits(t *testing.T, res grepResult) []string {
	t.Helper()
	var list []string
	for _, m := range res.Matches {
		h := m.Rel + ":" + strconv.Itoa(m.Line)
		if slices.Contains(list, h) {
			t.Errorf("%s found twice", h)
		}
		list = append(list, h)
	}
	return list
}

func TestFindInFiles_Workspace(t *testing.T) {
	s, mux, root := newSearchWorkspace(t)
	s.Projects["p"].Index()
	for _, tc := range []struct {
		name   string
		params []string
		want   []string
	}{
		{"everything, once", []string{"q", "needle"},
			[]string{"a/m.go:0", "a/m.go:1", "a/m_test.go:0", "a/sub/n.go:0", "a/untracked.go:0", "b/m.go:0", "plain/[id]/page.tsx:0", "plain/p.go:0", "root.txt:0"}},
		// --max-depth would let the root's search into every repo here and list their matches twice.
		{"file masks", []string{"q", "needle", "mask", "*.GO, !*_test.go"},
			[]string{"a/m.go:0", "a/m.go:1", "a/sub/n.go:0", "a/untracked.go:0", "b/m.go:0", "plain/p.go:0"}},
		{"a repo and the repo inside it", []string{"q", "needle", "dir", "a"},
			[]string{"a/m.go:0", "a/m.go:1", "a/m_test.go:0", "a/sub/n.go:0", "a/untracked.go:0"}},
		{"the nested repo", []string{"q", "needle", "dir", "a/sub"}, []string{"a/sub/n.go:0"}},
		{"a plain directory of the root", []string{"q", "needle", "dir", "plain"}, []string{"plain/[id]/page.tsx:0", "plain/p.go:0"}},
		{"a directory named like a glob", []string{"q", "needle", "dir", "plain/[id]", "mask", "*.tsx"}, []string{"plain/[id]/page.tsx:0"}},
		{"inside node_modules on purpose", []string{"q", "needle", "dir", "plain/node_modules"}, []string{"plain/node_modules/x/i.js:0"}},
		{"match case", []string{"q", "NEEDLE", "case", "1"}, nil},
		{"ignore case", []string{"q", "NEEDLE", "dir", "a/sub"}, []string{"a/sub/n.go:0"}},
		{"PCRE", []string{"q", `needle(?=\d)`, "regex", "1"}, []string{"a/m.go:0"}},
	} {
		code, res, body := findInFiles(t, mux, tc.params...)
		if code != http.StatusOK {
			t.Errorf("%s: %d %s", tc.name, code, body)
			continue
		}
		if got := hits(t, res); !reflect.DeepEqual(got, tc.want) || res.Truncated || len(res.Errors) > 0 {
			t.Errorf("%s:\n got %q (truncated %v, errors %q)\nwant %q", tc.name, got, res.Truncated, res.Errors, tc.want)
		}
	}

	_, res, _ := findInFiles(t, mux, "q", "needle", "dir", "a")
	for _, m := range res.Matches {
		if m.Path != filepath.Join(root, filepath.FromSlash(m.Rel)) || !strings.HasPrefix(m.Rel, m.Repo+"/") {
			t.Errorf("match %+v: path or repo", m)
		}
		if m.Rel == "a/m.go" && m.Line == 1 && (m.Col != 9 || !reflect.DeepEqual(m.Ranges, [][2]int{{9, 15}}) || m.Text != "\tx := \"é needle\"") {
			t.Errorf("UTF-16 columns: %+v", m)
		}
	}
	if res.Engine != engineFixed || res.Files != 4 {
		t.Errorf("engine %q, files %d", res.Engine, res.Files)
	}

	_, res, _ = findInFiles(t, mux, "q", "needle", "dir", "b", "word", "1")
	if len(res.Matches) != 1 || !reflect.DeepEqual(res.Matches[0].Ranges, [][2]int{{0, 6}, {40, 46}}) {
		t.Errorf("whole words: %+v", res.Matches)
	}
	_, res, _ = findInFiles(t, mux, "q", `needle\d+`, "regex", "1")
	if len(res.Matches) != 1 || res.Engine != enginePCRE || res.Matches[0].Col != 16 || !reflect.DeepEqual(res.Matches[0].Ranges, [][2]int{{16, 24}}) {
		t.Errorf("regex ranges are git's: %+v, engine %q", res.Matches, res.Engine)
	}
}

func TestFindInFiles_Refusals(t *testing.T) {
	s, mux, root := newSearchWorkspace(t)
	s.Projects["p"].Index()
	outside := t.TempDir()
	testkit.WriteFile(t, filepath.Join(outside, "f.txt"), "needle\n")
	if err := os.Symlink(outside, filepath.Join(root, "out")); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		params []string
		code   int
		body   string
	}{
		{"no query", []string{"q", ""}, http.StatusBadRequest, "bad query"},
		{"two lines", []string{"q", "a\nb"}, http.StatusBadRequest, "bad query"},
		{"too long", []string{"q", strings.Repeat("x", findMaxQuery+1)}, http.StatusBadRequest, "bad query"},
		{"bad regex, in git's words", []string{"q", "needle(", "regex", "1"}, http.StatusBadRequest, "bad regular expression"},
		{"dir outside", []string{"q", "x", "dir", "../x"}, http.StatusBadRequest, "bad dir"},
		{"dir missing", []string{"q", "x", "dir", "nope"}, http.StatusBadRequest, "no directory"},
		{"dir through a symlink to outside", []string{"q", "x", "dir", "out"}, http.StatusBadRequest, "no directory"},
		{"a file, not a dir", []string{"q", "x", "dir", "root.txt"}, http.StatusBadRequest, "no directory"},
		{"bad mask", []string{"q", "x", "mask", "../*.go"}, http.StatusBadRequest, "bad file mask"},
		{"unknown project", []string{"q", "x", "project", "nope"}, http.StatusBadRequest, "unknown project"},
	} {
		code, _, body := findInFiles(t, mux, tc.params...)
		if code != tc.code || !strings.Contains(body, tc.body) {
			t.Errorf("%s: %d %q, want %d with %q", tc.name, code, body, tc.code, tc.body)
		}
	}
}

// Where git has no PCRE, regular expressions are POSIX ERE, checked by git as well.
func TestFindInFiles_ERE(t *testing.T) {
	s, mux, _ := newSearchWorkspace(t)
	s.Projects["p"].Index()
	grepNoPCRE.Store(true)
	t.Cleanup(func() { grepNoPCRE.Store(false) })
	code, res, body := findInFiles(t, mux, "q", "needle[0-9]+", "regex", "1")
	if code != http.StatusOK || res.Engine != engineERE || len(res.Matches) != 1 || !reflect.DeepEqual(res.Matches[0].Ranges, [][2]int{{16, 24}}) {
		t.Errorf("ERE: %d %s", code, body)
	}
	if code, _, body := findInFiles(t, mux, "q", "needle(", "regex", "1"); code != http.StatusBadRequest || !strings.Contains(body, "bad regular expression") {
		t.Errorf("bad ERE: %d %s", code, body)
	}
}

// A repo with many matches cannot crowd out the others: the limit is shared.
func TestGrepProject_SharesTheLimit(t *testing.T) {
	testkit.GitEnv(t)
	root := t.TempDir()
	for rel, lines := range map[string]int{"big": 30, "small": 3} {
		dir := filepath.Join(root, rel)
		testkit.Git(t, root, "init", "-q", "-b", "main", dir)
		testkit.WriteFile(t, filepath.Join(dir, "f.txt"), strings.Repeat("hit\n", lines))
	}
	o := grepOpts{query: "hit", engine: engineFixed}
	res := grepProject(context.Background(), root, []string{"big", "small"}, o, 10)
	var small int
	for _, m := range res.Matches {
		if m.Repo == "small" {
			small++
		}
	}
	if len(res.Matches) != 10 || small != 3 || !res.Truncated || res.Files != 2 {
		t.Fatalf("%d matches, %d from small, truncated %v, files %d", len(res.Matches), small, res.Truncated, res.Files)
	}
	if res := grepProject(context.Background(), root, []string{"big", "small"}, o, 100); len(res.Matches) != 33 || res.Truncated {
		t.Fatalf("under the limit: %d matches, truncated %v", len(res.Matches), res.Truncated)
	}
}

// Before the project's first index the search finds the repos itself, nested ones too, and says so.
func TestSearchRepos_BeforeTheFirstIndex(t *testing.T) {
	s, _, root := newSearchWorkspace(t)
	old := findIndexWait
	findIndexWait = 10 * time.Millisecond
	t.Cleanup(func() { findIndexWait = old })
	p := s.Projects["p"]
	repos, note := searchRepos(context.Background(), p)
	if !reflect.DeepEqual(repos, []string{"a", "a/sub", "b"}) || !strings.Contains(note, "still being indexed") {
		t.Fatalf("before the index: repos %q, note %q", repos, note)
	}
	res := grepProject(context.Background(), root, repos, grepOpts{query: "nested needle", engine: engineFixed}, 100)
	if got := hits(t, res); !reflect.DeepEqual(got, []string{"a/sub/n.go:0"}) {
		t.Fatalf("nested repo before the index: %q", got)
	}
	p.Index()
	if repos, note = searchRepos(context.Background(), p); !reflect.DeepEqual(repos, []string{"a", "a/sub", "b"}) || note != "" {
		t.Fatalf("after the index: repos %q, note %q", repos, note)
	}
}

// A root that is a repo searches its own files once: its git grep leaves the repo inside it to that
// repo's own, and a clone in a directory the root ignores is searched by neither, before the
// project's first index as after it.
func TestFindInFiles_RepoRoot(t *testing.T) {
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "top.txt"), "needle top\n")
	testkit.WriteFile(t, filepath.Join(root, ".gitignore"), "vendor/\n")
	testkit.Git(t, root, "add", "-A")
	testkit.Git(t, root, "commit", "-q", "-m", "init")
	for _, rel := range []string{"inner", "vendor/dep"} {
		dir := filepath.Join(root, rel)
		testkit.Git(t, root, "init", "-q", "-b", "main", dir)
		testkit.WriteFile(t, filepath.Join(dir, "f.go"), "needle in "+rel+"\n")
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", "init")
	}
	want := []string{"inner/f.go:0", "top.txt:0"}

	old := findIndexWait
	findIndexWait = 10 * time.Millisecond
	t.Cleanup(func() { findIndexWait = old })
	repos, note := searchRepos(context.Background(), s.Projects["p"])
	if !reflect.DeepEqual(repos, []string{"", "inner"}) || note == "" {
		t.Fatalf("before the index: repos %q, note %q", repos, note)
	}
	if got := hits(t, grepProject(context.Background(), root, repos, grepOpts{query: "needle", engine: engineFixed}, 100)); !reflect.DeepEqual(got, want) {
		t.Errorf("before the index: %q, want %q", got, want)
	}

	s.Projects["p"].Index()
	code, res, body := findInFiles(t, mux, "q", "needle")
	if got := hits(t, res); code != http.StatusOK || !reflect.DeepEqual(got, want) || len(res.Errors) > 0 {
		t.Errorf("after the index: %d %q (%s), want %q", code, got, body, want)
	}
	code, res, body = findInFiles(t, mux, "q", "needle", "mask", "*.go")
	if got := hits(t, res); code != http.StatusOK || !reflect.DeepEqual(got, []string{"inner/f.go:0"}) {
		t.Errorf("with a mask: %d %q (%s)", code, got, body)
	}
}

// A server started without a locale still searches characters, not bytes.
func TestFindInFiles_UnicodeWithoutALocale(t *testing.T) {
	for _, k := range []string{"LC_ALL", "LC_CTYPE", "LANG"} {
		t.Setenv(k, "")
	}
	testkit.GitEnv(t)
	s, mux, root := NewTestServer(t)
	testkit.Git(t, root, "init", "-q", "-b", "main")
	testkit.WriteFile(t, filepath.Join(root, "f.txt"), "un café au lait\n")
	probe := exec.Command("git", "grep", "--no-index", "-i", "-P", "-e", "CAFÉ", "--", "f.txt")
	probe.Dir, probe.Env = root, append(os.Environ(), "LC_CTYPE=C.UTF-8")
	if probe.Run() != nil {
		t.Skip("git finds no café for CAFÉ even with LC_CTYPE=C.UTF-8 (no such locale here)")
	}
	s.Projects["p"].Index()
	for _, regex := range []string{"", "1"} {
		code, res, body := findInFiles(t, mux, "q", "CAFÉ", "regex", regex)
		if code != http.StatusOK || len(res.Matches) != 1 || !reflect.DeepEqual(res.Matches[0].Ranges, [][2]int{{3, 7}}) {
			t.Errorf("regex %q: %d %s", regex, code, body)
		}
	}
}
