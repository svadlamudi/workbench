package git

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestParseBlamePorcelain(t *testing.T) {
	sha1, sha2 := strings.Repeat("a", 40), strings.Repeat("0", 40)
	out := sha1 + " 21 40 2\nauthor Ann\nauthor-mail <ann@x.io>\nauthor-time 1757441347\nsummary Refactor\nfilename db/m.go\n\tvar a\n" +
		sha1 + " 22 41\n\tvar b\n" +
		sha2 + " 42 42 1\nauthor Not Committed Yet\nauthor-time 1760000000\nsummary Version of db/m.go from db/m.go\nfilename db/m.go\n\tvar c\n" +
		strings.Repeat("b", 64) + " 1 43 1\nauthor Sha256\n\tvar d\n"
	res := ParseBlamePorcelain(out)
	want := []BlameLine{{39, sha1, 20}, {40, sha1, 21}, {41, sha2, 41}, {42, strings.Repeat("b", 64), 0}}
	if !reflect.DeepEqual(res.Lines, want) {
		t.Fatalf("lines = %+v", res.Lines)
	}
	if c := res.Commits[sha1]; c == nil || c.Author != "Ann" || c.Mail != "ann@x.io" || c.Time != 1757441347 || c.Summary != "Refactor" || c.File != "db/m.go" {
		t.Fatalf("commit = %+v", c)
	}
}

func TestParseLineLog(t *testing.T) {
	out := "\x1eabc\x1fAnn\x1fann@x.io\x1f1700000000\x1fFix it\n\ndiff --git a/f b/f\n@@ -1 +1 @@\n-a\n+b\n\x1edef\x1fBob\x1fb@x.io\x1f1600000000\x1fAdd\n\ndiff --git a/f b/f\n"
	got := ParseLineLog(out)
	if len(got) != 2 || got[0].Commit != "abc" || got[0].Subject != "Fix it" || !strings.HasPrefix(got[0].Patch, "diff --git") ||
		strings.HasSuffix(got[0].Patch, "\n") || got[1].Time != 1600000000 || got[1].Mail != "b@x.io" {
		t.Fatalf("got %+v", got)
	}
}

func TestGithubWebURL(t *testing.T) {
	for in, want := range map[string]string{
		"git@github.com:acme/worker.git":      "https://github.com/acme/worker",
		"https://github.com/acme/worker.git":  "https://github.com/acme/worker",
		"https://github.com/acme/worker/":     "https://github.com/acme/worker",
		"ssh://git@github.com/acme/worker":    "https://github.com/acme/worker",
		"ssh://git@github.com:22/acme/worker": "https://github.com/acme/worker",
		"https://tok@github.com/acme/web":     "https://github.com/acme/web",
		"git@gitlab.com:x/y.git":              "",
		"https://github.com/only-org":         "",
		"/srv/git/worker.git":                 "",
		"":                                    "",
	} {
		if got := githubWebURL(in); got != want {
			t.Errorf("githubWebURL(%q) = %q, want %q", in, got, want)
		}
	}
}

// Working-file lines map onto HEAD's through the -U0 hunks of git diff HEAD.
func TestHeadRange(t *testing.T) {
	diff := "@@ -0,0 +1,2 @@\n+a\n+b\n" + // two lines added at the top
		"@@ -3 +5 @@\n-3\n+three\n" + // HEAD's line 3 changed
		"@@ -6,2 +7,0 @@\n-6\n-7\n" + // HEAD's lines 6-7 removed after working line 7
		"@@ -9,0 +10,1 @@\n+x\n" // a line added after HEAD's line 9
	hunks := ParseHunkSpans(diff)
	for _, tc := range []struct{ a, b, wantA, wantB int }{
		{3, 3, 1, 1},    // unchanged line below the addition
		{1, 2, 1, 0},    // only added lines: empty
		{2, 5, 1, 3},    // from inside the addition to the changed line
		{5, 5, 3, 3},    // the changed line
		{7, 8, 5, 8},    // across the removal
		{10, 10, 10, 9}, // the added line near the end: empty
		{11, 11, 10, 10},
	} {
		if a, b := HeadRange(hunks, tc.a, tc.b); a != tc.wantA || b != tc.wantB {
			t.Errorf("headRange(%d, %d) = %d, %d; want %d, %d", tc.a, tc.b, a, b, tc.wantA, tc.wantB)
		}
	}
}

// The tools' git prints its messages untranslated, which the endpoints read, and matches characters
// of a UTF-8 character type: the server's when it has one, else C.UTF-8.
func TestGitToolEnviron(t *testing.T) {
	for _, tc := range []struct{ all, ctype, lang, want string }{
		{"de_DE.UTF-8", "fr_FR.UTF-8", "en_US.UTF-8", "de_DE.UTF-8"},
		{"", "fr_FR.UTF-8", "en_US.UTF-8", "fr_FR.UTF-8"},
		{"", "", "en_US.utf8", "en_US.utf8"},
		{"", "", "", "C.UTF-8"},
		{"C", "", "", "C.UTF-8"},
		{"", "", "en_US.ISO8859-1", "C.UTF-8"},
	} {
		t.Setenv("LC_ALL", tc.all)
		t.Setenv("LC_CTYPE", tc.ctype)
		t.Setenv("LANG", tc.lang)
		t.Setenv("LANGUAGE", "de")
		t.Setenv("GIT_DIR", "/elsewhere")
		env := GitToolEnviron()
		var ctypes []string
		for _, kv := range env {
			switch k, _, _ := strings.Cut(kv, "="); k {
			case "LC_CTYPE":
				ctypes = append(ctypes, kv)
			case "LC_ALL", "LANGUAGE", "GIT_DIR":
				t.Errorf("%+v: environment has %s", tc, kv)
			}
		}
		if !reflect.DeepEqual(ctypes, []string{"LC_CTYPE=" + tc.want}) {
			t.Errorf("%+v: %q, want LC_CTYPE=%s", tc, ctypes, tc.want)
		}
		for _, want := range []string{"LC_MESSAGES=C", "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0"} {
			if !slices.Contains(env, want) {
				t.Errorf("%+v: environment lacks %s", tc, want)
			}
		}
	}
}
