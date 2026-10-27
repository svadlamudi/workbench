package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const zeroID = "0000000000000000000000000000000000000000"

// prePush runs push mode as git runs the pre-push hook for a push of HEAD to ref on the remote
// public, whose tip there is remoteTip (zeroID for a ref the remote lacks).
func (r *repo) prePush(lists, ref, remoteTip string) (int, string, string) {
	r.t.Helper()
	stdin := "refs/heads/main " + r.git("rev-parse", "HEAD") + " " + ref + " " + remoteTip + "\n"
	return leakcheck(r.t, nil, stdin, "push", "-root", r.dir, "-denylist", lists, "public", "https://example.invalid/public.git")
}

// TestPushReadsEveryCommitANewRemoteLacks: the publish pushes upstream's history and one commit of
// the public identity to a new remote; an image only that history holds must be reviewed too.
func TestPushReadsEveryCommitANewRemoteLacks(t *testing.T) {
	r := newRepo(t)
	first := r.commit("Add the code browser", map[string]string{"README.md": "A code browser.\n", "docs/screenshot.png": pngData})
	r.git("rm", "-q", "docs/screenshot.png")
	r.commit("Drop the screenshot", nil)
	r.author = identity
	r.commit("Workbench, grown out of the code browser", map[string]string{
		"NOTICE": "Workbench (https://github.com/termowner/workbench).\n",
		"go.mod": "module github.com/termowner/workbench\n",
	})
	lists := denyLists(t, identityDeny, nil)
	code, out, errOut := r.prePush(lists, "refs/heads/main", zeroID)
	if want := first[:7] + " docs/screenshot.png: image not reviewed, sha256 " + sum(pngData) + "\n"; code != 1 || out != want {
		t.Errorf("exit %d, stdout %q; want exit 1 and %q", code, out, want)
	}
	mustContain(t, "stderr", errOut, "read 3 commits of the push to public", "push refused")
	writeFiles(t, lists, map[string]string{"images-reviewed.txt": sum(pngData) + " docs/screenshot.png upstream's, in its history only\n"})
	if code, out, errOut := r.prePush(lists, "refs/heads/main", zeroID); code != 0 || out != "" {
		t.Errorf("with the image reviewed: exit %d, stdout %q, stderr %q", code, out, errOut)
	}
}

// TestPushRefusesTermsInCommits: messages, author and committer fields, paths, added lines and the
// pushed ref's name are each read; the identity passes only as the exact fields it is allowed in.
func TestPushRefusesTermsInCommits(t *testing.T) {
	notice := map[string]string{"NOTICE": "Workbench (https://github.com/termowner/workbench).\n"}
	tests := []struct {
		name              string
		author, committer string
		ref, message      string
		files             map[string]string
		want              string
	}{
		{"the allowed identity, notice and module path", identity, "", "refs/heads/main", "Add the notice", notice, ""},
		{"an author name", "Term Termowner <t@corp.example>", identity, "refs/heads/main", "Add the notice", notice, "author name: pattern #1: Term Termowner"},
		{"a committer email", identity, "termowner <termowner@corp.example>", "refs/heads/main", "Add the notice", notice, "committer email: pattern #1: termowner@corp.example"},
		{"a trailer naming the identity", identity, "", "refs/heads/main", "Fix the walk\n\nSigned-off-by: " + identity, notice, "message:3: pattern #1: Signed-off-by: " + identity},
		{"a path", identity, "", "refs/heads/main", "Add notes", map[string]string{"docs/termowner-notes.md": "notes\n"}, "docs/termowner-notes.md: pattern #1 in the path"},
		{"an added line", identity, "", "refs/heads/main", "Add the app", map[string]string{"main.go": "// by termowner\n"}, "main.go:1: pattern #1: // by termowner"},
		{"the pushed ref's name", identity, "", "refs/heads/termowner-fix", "Add the notice", notice, "ref: pattern #1: refs/heads/termowner-fix"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newRepo(t)
			r.author, r.committer = tt.author, tt.committer
			id := r.commit(tt.message, tt.files)[:7]
			code, out, errOut := r.prePush(denyLists(t, identityDeny, nil), tt.ref, zeroID)
			switch {
			case tt.want == "" && (code != 0 || out != ""):
				t.Errorf("exit %d, stdout %q, stderr %q; want a clean push", code, out, errOut)
			case tt.want != "" && (code != 1 || !strings.Contains(out, id+" "+tt.want+"\n")):
				t.Errorf("exit %d, stdout:\n%s\nwant exit 1 and %q", code, out, id+" "+tt.want)
			}
		})
	}
}

// TestPushAllowsAFullNameAndAddressExactly: an identity of a full name and a plain address passes
// as the author's and committer's fields, each exactly, and nowhere else: not in a trailer, not in
// a line of a file.
func TestPushAllowsAFullNameAndAddressExactly(t *testing.T) {
	lists := denyLists(t, `(?i)termowner
(^|[^A-Za-z])Term([^a-z]|$)
!^Term Termowner$
!^termowner@mail\.example$
`, nil)
	r := newRepo(t)
	r.author = "Term Termowner <termowner@mail.example>"
	r.commit("Add the notice", map[string]string{"NOTICE": "Workbench, a code browser.\n"})
	if code, out, errOut := r.prePush(lists, "refs/heads/main", zeroID); code != 0 || out != "" {
		t.Fatalf("exit %d, stdout %q, stderr %q; want a clean push", code, out, errOut)
	}
	id := r.commit("Credit the author\n\nSigned-off-by: Term Termowner <termowner@mail.example>", map[string]string{"NOTICE": "Modified by Term Termowner.\n"})[:7]
	code, out, _ := r.prePush(lists, "refs/heads/main", zeroID)
	if code != 1 {
		t.Errorf("exit %d, want 1", code)
	}
	mustContain(t, "stdout", out,
		id+" message:3: pattern #2: Signed-off-by: Term Termowner <termowner@mail.example>",
		id+" message:3: pattern #1: Signed-off-by: Term Termowner <termowner@mail.example>",
		id+" NOTICE:1: pattern #2: Modified by Term Termowner.",
		id+" NOTICE:1: pattern #1: Modified by Term Termowner.")
	if strings.Contains(out, " name: ") || strings.Contains(out, " email: ") {
		t.Errorf("an allowed field was reported:\n%s", out)
	}
}

// TestPushReadsWholeTrees: a pushed commit's whole tree is read, files it does not touch included.
func TestPushReadsWholeTrees(t *testing.T) {
	r := newRepo(t)
	onRemote := r.commit("Add notes", map[string]string{"notes.txt": "by termowner\n"})
	pushed := r.commit("Add the app", map[string]string{"main.go": "package main\n"})
	code, out, _ := r.prePush(denyLists(t, identityDeny, nil), "refs/heads/main", onRemote)
	if want := pushed[:7] + " notes.txt:1: pattern #1: by termowner\n"; code != 1 || out != want {
		t.Errorf("exit %d, stdout %q; want exit 1 and %q", code, out, want)
	}
}

// TestPushSkipsCommitsTheRemoteHas: the commits read are those after the remote's tip, or, for a
// new branch or a tip unknown here, those no remote-tracking branch of the remote holds.
func TestPushSkipsCommitsTheRemoteHas(t *testing.T) {
	tests := []struct {
		name     string
		tracking bool
		ref, tip string
		want     int
	}{
		{"an update after the remote's tip", false, "refs/heads/main", "first", 0},
		{"a new branch from a commit the remote's main holds", true, "refs/heads/topic", zeroID, 0},
		{"a tip unknown here, the remote's main known", true, "refs/heads/main", "1234567890123456789012345678901234567890", 0},
		{"a new branch of a new remote", false, "refs/heads/main", zeroID, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newRepo(t)
			first := r.commit("Fix the walk for termowner", map[string]string{"README.md": "A code browser.\n"})
			r.commit("Add the app", map[string]string{"main.go": "package main\n"})
			if tt.tracking {
				r.git("update-ref", "refs/remotes/public/main", first)
			}
			tip := strings.Replace(tt.tip, "first", first, 1)
			code, out, _ := r.prePush(denyLists(t, identityDeny, nil), tt.ref, tip)
			if code != tt.want {
				t.Errorf("exit %d, want %d; stdout:\n%s", code, tt.want, out)
			}
			if tt.want == 1 && !strings.Contains(out, first[:7]+" message:1: pattern #1: Fix the walk for termowner") {
				t.Errorf("stdout lacks the first commit's message:\n%s", out)
			}
		})
	}
}

// TestVendoredContentsInBothModes: a vendored file's contents pass once exclude.txt names its
// folder, in tree and push mode alike; a file named after a term there fails in both.
func TestVendoredContentsInBothModes(t *testing.T) {
	r := newRepo(t)
	id := r.commit("Vendor a library", map[string]string{
		"web/vendor/lib.min.js":       "var a='forbiddenterm';\n",
		"web/vendor/forbiddenterm.js": "var b;\n",
		"web/app.js":                  "var c;\n",
	})[:7]
	excluded := denyLists(t, termDeny, map[string]string{"exclude.txt": "web/vendor/**\n"})
	included := denyLists(t, termDeny, nil)
	path := "web/vendor/forbiddenterm.js: pattern #1 in the path\n"
	line := "web/vendor/lib.min.js:1: pattern #1: var a='forbiddenterm';\n"
	for _, tt := range []struct {
		name, lists, want string
	}{
		{"excluded", excluded, path},
		{"read", included, path + line},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if _, out, _ := tree(t, tt.lists, r.dir); out != tt.want {
				t.Errorf("tree mode, stdout:\n%s\nwant:\n%s", out, tt.want)
			}
			want := id + " " + strings.ReplaceAll(strings.TrimSuffix(tt.want, "\n"), "\n", "\n"+id+" ") + "\n"
			if _, out, _ := r.prePush(tt.lists, "refs/heads/main", zeroID); out != want {
				t.Errorf("push mode, stdout:\n%s\nwant:\n%s", out, want)
			}
		})
	}
}

func TestPushReadsAnnotatedTags(t *testing.T) {
	r := newRepo(t)
	r.commit("Add the app", map[string]string{"main.go": "package main\n"})
	r.git("update-ref", "refs/remotes/public/main", "HEAD")
	r.committer = "Term Termowner <t@corp.example>"
	r.git("tag", "-a", "v1.0", "-m", "Release 1.0")
	tag := r.git("rev-parse", "v1.0")
	stdin := "refs/tags/v1.0 " + tag + " refs/tags/v1.0 " + zeroID + "\n"
	code, out, errOut := leakcheck(t, nil, stdin, "push", "-root", r.dir, "-denylist", denyLists(t, identityDeny, nil), "public", "https://example.invalid/public.git")
	if want := tag[:7] + " tagger name: pattern #1: Term Termowner\n"; code != 1 || out != want {
		t.Errorf("exit %d, stdout %q; want exit 1 and %q", code, out, want)
	}
	mustContain(t, "stderr", errOut, "read 0 commits")
}

func TestPushOfADeletionReadsNothing(t *testing.T) {
	r := newRepo(t)
	head := r.commit("Add notes", map[string]string{"notes.txt": "by termowner\n"})
	stdin := "(delete) " + zeroID + " refs/heads/termowner-old " + head + "\n"
	code, out, errOut := leakcheck(t, nil, stdin, "push", "-root", r.dir, "-denylist", denyLists(t, identityDeny, nil), "public", "https://example.invalid/public.git")
	if code != 0 || out != "" || !strings.Contains(errOut, "clean: read 0 commits") {
		t.Errorf("exit %d, stdout %q, stderr %q", code, out, errOut)
	}
}

// TestPrePushHookRunsTheGuard pushes to a bare repository through .githooks/pre-push, with a
// stand-in for go that runs this test binary as the tool: the hook must hand the guard git's
// arguments and stdin, so a refused push leaves the remote as it was.
func TestPrePushHookRunsTheGuard(t *testing.T) {
	hooks, err := filepath.Abs(filepath.Join("..", "..", ".githooks"))
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(hooks, "pre-push"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&0o111 == 0 {
		t.Fatal(".githooks/pre-push is not executable, so git would skip it and let every push through (make hooks sets the bit)")
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	bin := writeFiles(t, t.TempDir(), map[string]string{"go": `#!/bin/sh
[ "$1 $2" = "run ./tools/leakcheck" ] || { echo "go $*: not the leak guard" >&2; exit 3; }
shift 2
LEAKCHECK_RUN_AS_TOOL=1 exec "$LEAKCHECK_TEST_BINARY" "$@"
`})
	if err := os.Chmod(filepath.Join(bin, "go"), 0o755); err != nil {
		t.Fatal(err)
	}
	remote := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", "--bare", remote).CombinedOutput(); err != nil {
		t.Fatalf("git init --bare: %v\n%s", err, out)
	}
	r := newRepo(t)
	r.git("config", "core.hooksPath", hooks)
	r.git("remote", "add", "public", remote)
	clean := r.commit("Add the app", map[string]string{"main.go": "package main\n"})
	r.commit("Add notes", map[string]string{"notes.txt": "by termowner\n"})
	env := []string{"PATH=" + bin + string(os.PathListSeparator) + os.Getenv("PATH"), "LEAKCHECK_TEST_BINARY=" + self, "WORKBENCH_DENYLIST=" + denyLists(t, identityDeny, nil)}
	out, err := r.run(env, "push", "-q", "public", "main")
	if err == nil {
		t.Fatalf("the push went through:\n%s", out)
	}
	mustContain(t, "the refused push's output", out, "notes.txt:1: pattern #1: by termowner", "push refused")
	if heads, _ := exec.Command("git", "-C", remote, "for-each-ref", "refs/heads").Output(); len(heads) > 0 {
		t.Errorf("the remote got %s", heads)
	}
	r.git("reset", "-q", "--hard", clean)
	if out, err := r.run(env, "push", "-q", "public", "main"); err != nil {
		t.Fatalf("the clean push failed: %v\n%s", err, out)
	}
	if got, _ := exec.Command("git", "-C", remote, "rev-parse", "refs/heads/main").Output(); strings.TrimSpace(string(got)) != clean {
		t.Errorf("the remote's main is %q, want %s", got, clean)
	}
}
