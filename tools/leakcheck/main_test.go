package main

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The tests use synthetic terms only: forbiddenterm, and termowner, a public identity whose handle
// the deny-list refuses everywhere but in the exact fields and the repository path it allows.
const (
	termDeny     = "(?i)forbiddenterm\n"
	identityDeny = `(?i)termowner
!^termowner$
!^123\+termowner@users\.noreply\.github\.com$
!github\.com/termowner/workbench(\.git)?([^A-Za-z0-9_.-]|$)
`
	identity = "termowner <123+termowner@users.noreply.github.com>"
	upstream = "Ann Upstream <ann@upstream.example>"
	pngData  = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"
)

// repo is a test's git repository, whose commits are by author, and by committer once that is set.
type repo struct {
	t                 *testing.T
	dir               string
	author, committer string
}

// TestMain runs the test binary as the tool itself when the hook test's stand-in for go asks it to.
// Otherwise it keeps every test's git to the test's own repositories: away from the machine's git
// config, and from the repository a hook running the tests would point git at (GIT_DIR and the
// other variables git rev-parse --local-env-vars names).
func TestMain(m *testing.M) {
	if os.Getenv("LEAKCHECK_RUN_AS_TOOL") == "1" {
		os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr, os.Getenv))
	}
	out, err := exec.Command("git", "rev-parse", "--local-env-vars").Output()
	if err != nil {
		fmt.Fprintln(os.Stderr, "git rev-parse --local-env-vars:", err)
		os.Exit(2)
	}
	for _, name := range strings.Fields(string(out)) {
		os.Unsetenv(name)
	}
	os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	os.Exit(m.Run())
}

// leakcheck runs the tool with args and stdin, in an environment holding env alone, and answers its
// exit status, stdout and stderr.
func leakcheck(t *testing.T, env map[string]string, stdin string, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := run(args, strings.NewReader(stdin), &stdout, &stderr, func(k string) string { return env[k] })
	return code, stdout.String(), stderr.String()
}

// tree runs tree mode on root against the deny-list folder lists.
func tree(t *testing.T, lists, root string) (int, string, string) {
	t.Helper()
	return leakcheck(t, nil, "", "tree", "-root", root, "-denylist", lists)
}

// writeFiles writes files, slash paths under dir to their contents, and answers dir.
func writeFiles(t *testing.T, dir string, files map[string]string) string {
	t.Helper()
	for name, data := range files {
		full := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// denyLists writes a deny-list folder: deny.txt, and the other lists files names.
func denyLists(t *testing.T, deny string, files map[string]string) string {
	t.Helper()
	dir := writeFiles(t, t.TempDir(), files)
	return writeFiles(t, dir, map[string]string{"deny.txt": deny})
}

func newRepo(t *testing.T) *repo {
	t.Helper()
	r := &repo{t: t, dir: t.TempDir(), author: upstream}
	r.git("init", "-q", "-b", "main")
	return r
}

// git runs git in the repo and answers its output, trimmed.
func (r *repo) git(args ...string) string {
	r.t.Helper()
	out, err := r.run(nil, args...)
	if err != nil {
		r.t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(out)
}

// run runs git in the repo with env added to the test's environment, as the repo's author and
// committer.
func (r *repo) run(env []string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", r.dir}, args...)...)
	author, authorEmail, _ := strings.Cut(strings.TrimSuffix(r.author, ">"), " <")
	committer, committerEmail, _ := strings.Cut(strings.TrimSuffix(cmp.Or(r.committer, r.author), ">"), " <")
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME="+author, "GIT_AUTHOR_EMAIL="+authorEmail,
		"GIT_COMMITTER_NAME="+committer, "GIT_COMMITTER_EMAIL="+committerEmail)
	cmd.Env = append(cmd.Env, env...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// commit writes files and commits every change of the work tree, and answers the commit's id.
func (r *repo) commit(message string, files map[string]string) string {
	r.t.Helper()
	writeFiles(r.t, r.dir, files)
	r.git("add", "-A")
	r.git("commit", "-q", "--allow-empty", "-m", message)
	return r.git("rev-parse", "HEAD")
}

func sum(data string) string {
	h := sha256.Sum256([]byte(data))
	return hex.EncodeToString(h[:])
}

func mustContain(t *testing.T, what, got string, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(got, want) {
			t.Errorf("%s lacks %q:\n%s", what, want, got)
		}
	}
}

func TestDenyListSyntax(t *testing.T) {
	deny := `# synthetic terms only
   # an indented comment

(api|web)#[0-9]
!allowed forbiddenterm
(?i)forbiddenterm
`
	lists := denyLists(t, deny, nil)
	root := writeFiles(t, t.TempDir(), map[string]string{"notes.txt": "see web#12\nan allowed forbiddenterm here\nForbiddenTerm\n# a comment holding no term\n"})
	code, out, _ := tree(t, lists, root)
	want := "notes.txt:1: pattern #1: see web#12\nnotes.txt:3: pattern #2: ForbiddenTerm\n"
	if code != 1 || out != want {
		t.Errorf("exit %d, stdout:\n%s\nwant exit 1 and:\n%s", code, out, want)
	}
}

func TestPatternsMatchCaseAsWritten(t *testing.T) {
	lists := denyLists(t, "ForbiddenTerm\n(?i)otherterm\n", nil)
	root := writeFiles(t, t.TempDir(), map[string]string{"a.txt": "forbiddenterm\nForbiddenTerm\nOTHERTERM\n"})
	_, out, _ := tree(t, lists, root)
	if want := "a.txt:2: pattern #1: ForbiddenTerm\na.txt:3: pattern #2: OTHERTERM\n"; out != want {
		t.Errorf("stdout:\n%s\nwant:\n%s", out, want)
	}
}

// TestAllowSpans: a match passes only inside an allow match on the same line, so the repository's
// own path passes, a sibling repository does not, and the anchored identity passes on a line that
// is exactly the handle but not inside a longer one.
func TestAllowSpans(t *testing.T) {
	lists := denyLists(t, identityDeny, nil)
	root := writeFiles(t, t.TempDir(), map[string]string{"notes.txt": `module github.com/termowner/workbench
git clone https://github.com/termowner/workbench.git
see github.com/termowner/workbench-profile
by termowner, at github.com/termowner/workbench
termowner
by termowner
`})
	_, out, _ := tree(t, lists, root)
	want := "notes.txt:3: pattern #1: see github.com/termowner/workbench-profile\n" +
		"notes.txt:4: pattern #1: by termowner, at github.com/termowner/workbench\n" +
		"notes.txt:6: pattern #1: by termowner\n"
	if out != want {
		t.Errorf("stdout:\n%s\nwant:\n%s", out, want)
	}
}

func TestSetupErrorsFailClosed(t *testing.T) {
	tests := []struct {
		name  string
		lists map[string]string
		stdin string
		args  []string
		want  string
	}{
		{"no deny-list in the folder", map[string]string{"exclude.txt": "web/vendor/**\n"}, "", []string{"tree"}, "no deny-list"},
		{"no deny-list in push mode", map[string]string{}, "", []string{"push", "public", "url"}, "no deny-list"},
		{"a pattern RE2 refuses", map[string]string{"deny.txt": "forbidden(?=term)\n"}, "", []string{"tree"}, "deny.txt:1:"},
		{"only comments", map[string]string{"deny.txt": "# forbiddenterm\n\n"}, "", []string{"tree"}, "holds no deny pattern"},
		{"a pattern that matches the empty text", map[string]string{"deny.txt": "(?i)x*\n"}, "", []string{"tree"}, "matches the empty text"},
		{"an allow line without a pattern", map[string]string{"deny.txt": termDeny + "!\n"}, "", []string{"tree"}, "deny.txt:2: an allow line without a pattern"},
		{"a reviewed image without its sha256", map[string]string{"deny.txt": termDeny, "images-reviewed.txt": "docs/shot.png looked at\n"}, "", []string{"tree"}, "images-reviewed.txt:1:"},
		{"pre-push input git never writes", map[string]string{"deny.txt": termDeny}, "refs/heads/main\n", []string{"push", "public", "url"}, "want <local ref>"},
		{"an unknown mode", map[string]string{"deny.txt": termDeny}, "", []string{"scan"}, "usage:"},
		{"push without its remote", map[string]string{"deny.txt": termDeny}, "", []string{"push"}, "usage:"},
		{"an unknown flag", map[string]string{"deny.txt": termDeny}, "", []string{"tree", "-baseline", "b.txt"}, "flag provided but not defined"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			lists := writeFiles(t, t.TempDir(), tt.lists)
			args := append([]string{tt.args[0], "-root", t.TempDir(), "-denylist", lists}, tt.args[1:]...)
			code, out, errOut := leakcheck(t, nil, tt.stdin, args...)
			if code != 2 || out != "" {
				t.Errorf("exit %d, stdout %q; want exit 2 and nothing on stdout", code, out)
			}
			mustContain(t, "stderr", errOut, tt.want)
		})
	}
}

// TestDenyListFolder: the flag names the folder or its deny-list file, else WORKBENCH_DENYLIST does,
// else it is ~/.config/workbench/leakcheck; exclude.txt is read beside the deny-list either way.
func TestDenyListFolder(t *testing.T) {
	home := t.TempDir()
	atHome := writeFiles(t, filepath.Join(home, ".config", "workbench", "leakcheck"), map[string]string{"deny.txt": termDeny})
	custom := denyLists(t, termDeny, map[string]string{"exclude.txt": "web/vendor/**\n"})
	root := writeFiles(t, t.TempDir(), map[string]string{"web/vendor/lib.js": "forbiddenterm\n", "docs/a.md": "forbiddenterm\n"})
	skipped := "contents of 1 skipped by exclude.txt (deny-list in " + custom + ")"
	tests := []struct {
		name string
		env  map[string]string
		flag []string
		want []string
	}{
		{"the flag names the folder", map[string]string{"HOME": home}, []string{"-denylist", custom}, []string{skipped}},
		{"the flag names the deny-list file", map[string]string{"HOME": home}, []string{"-denylist", filepath.Join(custom, "deny.txt")}, []string{skipped}},
		{"the variable names the folder", map[string]string{"WORKBENCH_DENYLIST": custom, "HOME": home}, nil, []string{skipped}},
		{"the folder under HOME", map[string]string{"HOME": home}, nil, []string{"web/vendor/lib.js:1: pattern #1: forbiddenterm", "(deny-list in " + atHome + ")"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			code, out, errOut := leakcheck(t, tt.env, "", append([]string{"tree", "-root", root}, tt.flag...)...)
			mustContain(t, "stdout and stderr", out+errOut, append(tt.want, "docs/a.md:1: pattern #1: forbiddenterm")...)
			if code != 1 {
				t.Errorf("exit %d, want 1", code)
			}
		})
	}
	code, _, errOut := leakcheck(t, nil, "", "tree", "-root", root)
	if code != 2 || !strings.Contains(errOut, "HOME is not set") {
		t.Errorf("without HOME: exit %d, stderr %q; want exit 2 and HOME is not set", code, errOut)
	}
}

func TestHelpPrintsUsage(t *testing.T) {
	for _, args := range [][]string{{"-h"}, {"tree", "-h"}, {"push", "-help"}} {
		code, out, _ := leakcheck(t, nil, "", args...)
		if code != 0 || !strings.HasPrefix(out, "usage: go run ./tools/leakcheck tree") {
			t.Errorf("%q: exit %d, stdout %q", args, code, out)
		}
	}
}
