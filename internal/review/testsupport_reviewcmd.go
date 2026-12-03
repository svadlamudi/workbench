//go:build darwin || linux

package review

import (
	"encoding/json"
	"net"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// ServeReviews serves the review env's Workbench on a port of its own, which its config, written for
// the command, listens on, behind the server's guards, with a password.
func (e *ReviewEnv) ServeReviews(t *testing.T) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	e.Srv.Cfg.Listen, e.Srv.Cfg.Password, e.Srv.Cfg.Secret = l.Addr().String(), testkit.ReviewCmdPassword, "review-test-secret"
	srv := httptest.NewUnstartedServer(e.Srv.Handler(e.Mux))
	srv.Listener.Close()
	srv.Listener = l
	srv.Start()
	t.Cleanup(srv.Close)
	config.WriteTestConfig(t, e.Srv.Cfg)
}

// ReviewSpace makes DEMO-7's review space in the env's spaces, review-demo-7, holding the worktree
// of acme/widget#7, widget-7, whose head changed main.go's sixth line since its fork, which its marker
// names; Workbench discovers it as a project, as it does every space. It answers the space's path.
func (e *ReviewEnv) ReviewSpace(t *testing.T) string {
	t.Helper()
	space := filepath.Join(e.Spaces, "review-demo-7")
	repo := filepath.Join(space, "widget-7")
	testkit.WriteFile(t, filepath.Join(repo, "main.go"), testkit.ReviewBaseGo)
	testkit.Git(t, repo, "init", "-q", "-b", "main")
	testkit.Git(t, repo, "add", "-A")
	testkit.Git(t, repo, "commit", "-q", "-m", "base")
	fork := gitpkg.RevParse(t, repo, "HEAD")
	testkit.WriteFile(t, filepath.Join(repo, "main.go"), testkit.ReviewNewGo)
	testkit.Git(t, repo, "commit", "-q", "-am", "the change")
	head := gitpkg.RevParse(t, repo, "HEAD")
	mark, err := json.Marshal(spaces.AskspaceMark{Kind: spaces.AskspaceKindReview, Key: "DEMO-7", Title: "Review me", Created: "2026-11-01T09:00:00Z",
		PRs: []config.AskspaceReviewPR{{URL: "https://github.com/acme/widget/pull/7", Repo: "acme/widget", Number: 7, Title: "Log it", State: "OPEN",
			Base: "origin/main", Fork: fork, Dir: "widget-7", Head: head}},
		Trees: []spaces.AskspaceTree{{Name: "widget", Dir: "widget-7", Branch: "main", Head: head}}})
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(space, spaces.AskspaceMarker), string(mark))
	e.Srv.Discover()
	if e.Rv.projectAt(space) == nil {
		t.Fatalf("Workbench did not discover %s", space)
	}
	return space
}
