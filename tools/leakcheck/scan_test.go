package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// reported answers the files the lines of a run's stdout name.
func reported(out string) []string {
	var files []string
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if file, _, ok := strings.Cut(line, ":"); ok {
			files = append(files, file)
		}
	}
	return slices.Compact(files)
}

func TestTreeReadsLinesPathsBinariesAndImages(t *testing.T) {
	root := writeFiles(t, t.TempDir(), map[string]string{
		"docs/notes.md":                 "first line\nsee ForbiddenTerm here\r\n",
		"assets/forbiddenterm-logo.svg": "<svg/>\n",
		"bin/blob.dat":                  "\x00\x01junk\tforbiddenterm junk\x00forbid",
		"docs/shot.png":                 pngData,
		"main.go":                       "package main\n",
	})
	code, out, errOut := tree(t, denyLists(t, termDeny, nil), root)
	want := "assets/forbiddenterm-logo.svg: pattern #1 in the path\n" +
		"bin/blob.dat:@2: pattern #1: junk forbiddenterm junk\n" +
		"docs/notes.md:2: pattern #1: see ForbiddenTerm here\n" +
		"docs/shot.png: image not reviewed, sha256 " + sum(pngData) + "\n"
	if code != 1 || out != want {
		t.Errorf("exit %d, stdout:\n%s\nwant exit 1 and:\n%s", code, out, want)
	}
	mustContain(t, "stderr", errOut, "leakcheck: 3 matches on 3 locations in 3 files (1 on paths), 1 image not reviewed: read 5 files")
}

func TestTreeOfNoTermIsClean(t *testing.T) {
	root := writeFiles(t, t.TempDir(), map[string]string{"main.go": "package main\n", "README.md": "Allowed words only.\n"})
	code, out, errOut := tree(t, denyLists(t, termDeny, nil), root)
	if code != 0 || out != "" || !strings.HasPrefix(errOut, "leakcheck: clean: read 2 files") {
		t.Errorf("exit %d, stdout %q, stderr %q", code, out, errOut)
	}
}

// TestTreeExcludesContentsNotPaths: exclude.txt keeps a file's contents from being read, globs as
// documented, but never its path.
func TestTreeExcludesContentsNotPaths(t *testing.T) {
	root := writeFiles(t, t.TempDir(), map[string]string{
		"web/vendor/lib.min.js":       "var a='forbiddenterm';\n",
		"web/vendor/mermaid/x.js":     "forbiddenterm\n",
		"web/vendor/forbiddenterm.js": "var b;\n",
		"lib/web/vendor/copy.js":      "forbiddenterm\n",
		"web/app.js":                  "forbiddenterm\n",
	})
	all := []string{"lib/web/vendor/copy.js", "web/app.js", "web/vendor/forbiddenterm.js", "web/vendor/lib.min.js", "web/vendor/mermaid/x.js"}
	outside := []string{"lib/web/vendor/copy.js", "web/app.js", "web/vendor/forbiddenterm.js"}
	tests := []struct {
		exclude string
		want    []string
	}{
		{"", all},
		{"# web/vendor/**\n", all},
		{"web/vendor/**\n", outside},
		{"/web/vendor/\n", outside},
		{"web/vendor\n", outside},
		{"**/vendor/**\n", []string{"web/app.js", "web/vendor/forbiddenterm.js"}},
		{"web/vendor/*.js\n", []string{"lib/web/vendor/copy.js", "web/app.js", "web/vendor/forbiddenterm.js", "web/vendor/mermaid/x.js"}},
		{"web/*/lib.min.js\nweb/vendor/mermaid/?.js\n", outside},
	}
	for _, tt := range tests {
		t.Run(strings.TrimSpace(tt.exclude), func(t *testing.T) {
			lists := denyLists(t, termDeny, map[string]string{"exclude.txt": tt.exclude})
			_, out, _ := tree(t, lists, root)
			if got := reported(out); !slices.Equal(got, tt.want) {
				t.Errorf("files reported %q, want %q\n%s", got, tt.want, out)
			}
			if !strings.Contains(out, "web/vendor/forbiddenterm.js: pattern #1 in the path") {
				t.Errorf("the path of an excluded file went unread:\n%s", out)
			}
		})
	}
}

// TestTreeImagesNeedAReview: an image passes once the sha256 of its contents is listed, whatever
// the case of its extension; one exclude.txt names is not looked at.
func TestTreeImagesNeedAReview(t *testing.T) {
	logo := pngData + "logo"
	root := writeFiles(t, t.TempDir(), map[string]string{"docs/shot.png": pngData, "docs/Logo.PNG": logo, "docs/icon.svg": "<svg/>\n", "web/vendor/icon.png": pngData + "icon"})
	lists := denyLists(t, termDeny, map[string]string{
		"exclude.txt":         "web/vendor/**\n",
		"images-reviewed.txt": "# looked at each\n" + strings.ToUpper(sum(pngData)) + " docs/shot.png the review dialog\n",
	})
	code, out, _ := tree(t, lists, root)
	if want := "docs/Logo.PNG: image not reviewed, sha256 " + sum(logo) + "\n"; code != 1 || out != want {
		t.Errorf("exit %d, stdout %q; want exit 1 and %q", code, out, want)
	}
	writeFiles(t, lists, map[string]string{"images-reviewed.txt": sum(pngData) + " docs/shot.png\n" + sum(logo) + " docs/Logo.PNG\n"})
	if code, out, _ := tree(t, lists, root); code != 0 || out != "" {
		t.Errorf("with both reviewed: exit %d, stdout %q", code, out)
	}
}

// TestTreeReadsWhatGitLists: at the top of a work tree, what git ls-files -co --exclude-standard
// lists: no ignored file, every untracked one, and no file the work tree no longer holds. A folder
// below the top is walked, its ignored files read too.
func TestTreeReadsWhatGitLists(t *testing.T) {
	r := newRepo(t)
	r.commit("Add the app", map[string]string{".gitignore": "build/\n*.log\n", "main.go": "package main\n", "gone.txt": "forbiddenterm\n"})
	if err := os.Remove(filepath.Join(r.dir, "gone.txt")); err != nil {
		t.Fatal(err)
	}
	writeFiles(t, r.dir, map[string]string{"build/out.txt": "forbiddenterm\n", "run.log": "forbiddenterm\n", "notes.txt": "forbiddenterm\n", "sub/build/out.txt": "forbiddenterm\n"})
	lists := denyLists(t, termDeny, nil)
	code, out, errOut := tree(t, lists, r.dir)
	if want := "notes.txt:1: pattern #1: forbiddenterm\n"; code != 1 || out != want {
		t.Errorf("exit %d, stdout %q; want exit 1 and %q", code, out, want)
	}
	mustContain(t, "stderr", errOut, "read 3 files")
	if _, out, _ := tree(t, lists, filepath.Join(r.dir, "sub")); out != "build/out.txt:1: pattern #1: forbiddenterm\n" {
		t.Errorf("below the top, stdout %q", out)
	}
}

// TestTreeWalksOutsideGit: outside a work tree, every file but .git, node_modules folders and the
// root .gitignore's build outputs.
func TestTreeWalksOutsideGit(t *testing.T) {
	root := writeFiles(t, t.TempDir(), map[string]string{
		".gitignore":              "/workbench\n*.log\n",
		".git/config":             "forbiddenterm\n",
		"node_modules/x/index.js": "forbiddenterm\n",
		"workbench":               "forbiddenterm\n",
		"run.log":                 "forbiddenterm\n",
		"tools/workbench":         "forbiddenterm\n",
		"main.go":                 "package main\n",
	})
	code, out, errOut := tree(t, denyLists(t, termDeny, nil), root)
	if want := "tools/workbench:1: pattern #1: forbiddenterm\n"; code != 1 || out != want {
		t.Errorf("exit %d, stdout %q; want exit 1 and %q", code, out, want)
	}
	mustContain(t, "stderr", errOut, "read 3 files")
}

func TestExcerptsShowTheMatchOfALongLine(t *testing.T) {
	line := strings.Repeat("é", 100) + " forbiddenterm " + strings.Repeat("x", 300)
	root := writeFiles(t, t.TempDir(), map[string]string{"min.js": line + "\n"})
	_, out, _ := tree(t, denyLists(t, termDeny, nil), root)
	text := strings.TrimPrefix(strings.TrimSpace(out), "min.js:1: pattern #1: ")
	if !strings.HasPrefix(text, "…é") || !strings.Contains(text, " forbiddenterm ") || !strings.HasSuffix(text, "x…") || len(text) > 200 {
		t.Errorf("excerpt %q", text)
	}
}
