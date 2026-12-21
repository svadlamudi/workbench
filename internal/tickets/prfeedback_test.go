//go:build darwin || linux

package tickets

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/github"
)

// No query a gh call sends writes to GitHub: every one is a read-only query, and no code builds a
// mutation but the PRs tab's thread writes (ghthread.go), which go through the write gate.
func TestPRQueriesAreReadOnly(t *testing.T) {
	t.Parallel()
	for name, q := range map[string]string{"prQuery": github.PRQuery, "prFeedbackQuery": github.PRFeedbackQuery, "prThreadsQuery": github.PRThreadsQuery, "inboxQuery": github.InboxQuery,
		"trackSearchQuery": trackSearchQuery, "findArgs": strings.TrimPrefix(github.FindArgs("DEMO-7", []string{"me/DEMO-7"})[4], "query=")} {
		if !strings.HasPrefix(q, "query(") && !strings.HasPrefix(q, "fragment ") || strings.Contains(strings.ToLower(q), "mutation") {
			t.Errorf("%s is no read-only query: %.60q", name, q)
		}
	}
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	mutation := regexp.MustCompile(`(?i)\bmutation\b`)
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "ghthread.go" { // the PRs tab's thread writes, through the write gate alone
			continue
		}
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(data), "\n") {
			if code, _, _ := strings.Cut(line, "//"); mutation.MatchString(code) {
				t.Errorf("%s:%d: %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
	if args := github.GHFeedbackArgs("ghe.example.com", "team", "app", 3); !slices.Equal(args[:5], []string{"gh", "api", "graphql", "--hostname", "ghe.example.com"}) ||
		!slices.Contains(args, "query="+github.PRFeedbackQuery) || !slices.Contains(args, "number=3") {
		t.Errorf("args %q", args)
	}
	if args := github.GHThreadsArgs("github.com", "team", "app", 3, "Y3Vyc29yOjE="); !slices.Contains(args, "query="+github.PRThreadsQuery) ||
		!slices.Equal(args[len(args)-2:], []string{"-f", "after=Y3Vyc29yOjE="}) {
		t.Errorf("a page's args %q", args)
	}
}
