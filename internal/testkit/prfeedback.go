//go:build darwin || linux

package testkit

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// The PRs of DEMO-7's space in these tests, whose feedback testdata/prs/feedback-*.json answer.
const (
	PRWeb    = "https://github.com/example/web/pull/12"
	PRWorker = "https://github.com/example/worker/pull/7"
)

// FeedbackNow is when the tests read their PRs' feedback, before the budget their fixtures report
// resets.
var FeedbackNow = time.Date(2026, 10, 20, 15, 0, 0, 0, time.UTC)

// prOfArgs is the PR a gh api graphql call names, by its owner, repo and number fields.
func prOfArgs(argv []string) string {
	u := "https://github.com/"
	for i, a := range argv {
		switch {
		case a == "--hostname":
			u = "https://" + argv[i+1] + "/"
		case strings.HasPrefix(a, "owner="):
			u += strings.TrimPrefix(a, "owner=") + "/"
		case strings.HasPrefix(a, "repo="):
			u += strings.TrimPrefix(a, "repo=") + "/pull/"
		case strings.HasPrefix(a, "number="):
			u += strings.TrimPrefix(a, "number=")
		}
	}
	return u
}

// FeedbackGH plays gh for the PR routes: it answers each call by the PR it names, from answers, and
// lists the PRs asked for. A call that is no read-only gh api graphql query fails the test.
type FeedbackGH struct {
	t       *testing.T
	mu      sync.Mutex
	Asked   []string `json:"-"`
	answers map[string]InboxAnswer
}

func NewFeedbackGH(t *testing.T) *FeedbackGH {
	return &FeedbackGH{t: t, answers: map[string]InboxAnswer{
		PRWeb:    {Stdout: string(PRFixture(t, "feedback-web.json"))},
		PRWorker: {Stdout: string(PRFixture(t, "feedback-worker.json"))},
	}}
}

func (g *FeedbackGH) Run(_ context.Context, argv []string) ([]byte, []byte, error) {
	if len(argv) < 4 || !slices.Equal(argv[:3], []string{"gh", "api", "graphql"}) {
		g.t.Errorf("gh called with %q", argv)
	}
	for _, a := range argv {
		if strings.Contains(strings.ToLower(a), "mutation") {
			g.t.Errorf("a gh call holds a mutation: %q", a)
		}
	}
	pr := prOfArgs(argv)
	g.mu.Lock()
	g.Asked = append(g.Asked, pr)
	a, ok := g.answers[pr]
	g.mu.Unlock()
	if !ok {
		return nil, []byte("error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com"), errors.New("exit status 1")
	}
	return []byte(a.Stdout), []byte(a.Stderr), a.Err
}

func (g *FeedbackGH) Answer(pr string, a InboxAnswer) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.answers[pr] = a
}

func (g *FeedbackGH) Calls() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.Asked)
}

// PRLedger writes DEMO-7's ledger entry: its web and worker worktrees in its space, each with its
// PR, at status.
func PRLedger(t *testing.T, tickets, ws, status string) {
	t.Helper()
	WriteFile(t, filepath.Join(tickets, "DEMO-7.json"), fmt.Sprintf(`{"key": "DEMO-7", "title": "Export", "status": %q, "repos": {
  "web": {"branch": "me/DEMO-7", "worktree": %q, "pr": %q},
  "worker": {"branch": "me/DEMO-7", "worktree": %q, "pr": %q}}}`+"\n", status, filepath.Join(ws, "web"), PRWeb, filepath.Join(ws, "worker"), PRWorker))
}

// PRFiles gives DEMO-7's space the files its PRs' threads are on, but web/gone.js.
func PRFiles(t *testing.T, ws string) {
	t.Helper()
	WriteFile(t, filepath.Join(ws, "web", "web", "app.js"), "const x = 1;\nconst pageSize = 50;\nexport const rows = load(pageSize);\n")
	WriteFile(t, filepath.Join(ws, "web", "main.go"), "package main\n\nfunc main() {}\n")
	WriteFile(t, filepath.Join(ws, "worker", "api.go"), "package worker\n\nfunc API() { serve() }\n")
}
