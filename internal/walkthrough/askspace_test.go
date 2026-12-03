//go:build darwin || linux

package walkthrough

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/askspace"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// A merged PR is compared with where its head left its base as the base was when merged, the merge
// commit's first parent, which is fetched by its id: the base branch may be gone. Merged with a
// merge commit, GitHub's default, origin/main holds its head, and a space opened while it was open
// keeps its fork as origin/main moves on; a squash, and a stacked PR whose base branch was deleted
// after its merge, show their own commits too.
func TestAskspaceMergedPR(t *testing.T) {
	e := askspace.NewAskspaceEnv(t)
	work, clone := e.Repo(t, "widget", "main")

	fork := gitpkg.RevParse(t, work, "main")
	testkit.Git(t, work, "checkout", "-q", "-b", "feature")
	head := gitpkg.AskspaceCommitFile(t, work, "token.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/7/head")
	link := e.PR(t, "widget", 7, "Bound the token refresh", "main", head)
	a := askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	testkit.Git(t, work, "checkout", "-q", "main")
	gitpkg.AskspaceCommitFile(t, work, "later.go", "package main\n")
	testkit.Git(t, work, "merge", "-q", "--no-ff", "-m", "Merge pull request #7", "feature")
	e.Push(t, "widget", work, "main", "refs/heads/main")
	testkit.Git(t, clone, "fetch", "-q", "origin")
	if got := askspace.AskspaceChanged(t, e, a); got != "origin/main: token.go" {
		t.Errorf("opened while open, once merged and fetched: %s", got)
	}
	if diff, _ := WalkDiff(t.Context(), a.Path, e.Srv.Projects[a.Project].Changes("").Repos); !strings.Contains(diff, "+++ b/widget/token.go") {
		t.Errorf("the diff a walkthrough and the agent get, once merged and fetched: %q", diff)
	}
	e.Merged(t, "widget", 7, "main", head, gitpkg.RevParse(t, work, "main"))
	a = askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
	if got := askspace.AskspaceChanged(t, e, a); a.State != gitpkg.AskspaceMerged || a.Fork != fork || got != "origin/main: token.go" {
		t.Errorf("opened once merged: state %s, fork %s, want %s: %s", a.State, a.Fork, fork, got)
	}

	fork = gitpkg.RevParse(t, work, "main")
	testkit.Git(t, work, "checkout", "-q", "-b", "squashed")
	gitpkg.AskspaceCommitFile(t, work, "one.go", "package main\n")
	head = gitpkg.AskspaceCommitFile(t, work, "two.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/8/head")
	testkit.Git(t, work, "checkout", "-q", "main")
	testkit.Git(t, work, "merge", "-q", "--squash", "squashed")
	testkit.Git(t, work, "commit", "-q", "-m", "Squashed (#8)")
	e.Push(t, "widget", work, "main", "refs/heads/main")
	a = askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": e.Merged(t, "widget", 8, "main", head, gitpkg.RevParse(t, work, "main"))}))
	if got := askspace.AskspaceChanged(t, e, a); a.Fork != fork || got != "origin/main: one.go two.go" {
		t.Errorf("squashed: fork %s, want %s: %s", a.Fork, fork, got)
	}

	testkit.Git(t, work, "checkout", "-q", "-b", "stack")
	fork = gitpkg.AskspaceCommitFile(t, work, "stack.go", "package main\n")
	testkit.Git(t, work, "checkout", "-q", "-b", "stacked")
	head = gitpkg.AskspaceCommitFile(t, work, "stacked.go", "package main\n")
	e.Push(t, "widget", work, head, "refs/pull/9/head")
	testkit.Git(t, work, "checkout", "-q", "stack")
	testkit.Git(t, work, "merge", "-q", "--no-ff", "-m", "Merge pull request #9", "stacked")
	merge := gitpkg.RevParse(t, work, "stack")
	testkit.Git(t, work, "checkout", "-q", "main")
	testkit.Git(t, work, "merge", "-q", "--no-ff", "-m", "Merge pull request #10", "stack")
	e.Push(t, "widget", work, "main", "refs/heads/main") // stack itself is not on origin, deleted after the merge
	a = askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": e.Merged(t, "widget", 9, "stack", head, merge)}))
	if got := askspace.AskspaceChanged(t, e, a); a.Base != "origin/stack" || a.Fork != fork || got != "origin/stack: stacked.go" {
		t.Errorf("stacked on a branch gone: base %s, fork %s, want %s: %s", a.Base, a.Fork, fork, got)
	}
}

// No git hook runs on the PR's tree, neither the clone's own (a hook manager's, reading its commands
// from the worktree, would run the PR's) nor one the PR commits under a core.hooksPath relative to
// the worktree (husky's .husky/_): not as the space is made, brought up to date, its changes listed
// (a status or a diff refreshing the index runs post-index-change) or cleaned up. Plain git runs
// them, so they would.
func TestAskspaceNoHooks(t *testing.T) {
	for name, inPR := range map[string]bool{"the clone's hooks": false, "the PR's hooks under a relative core.hooksPath": true} {
		t.Run(name, func(t *testing.T) {
			e := askspace.NewAskspaceEnv(t)
			work, clone := e.Repo(t, "widget", "main")
			log := filepath.Join(e.Root, "hooks.log")
			hooks := filepath.Join(clone, ".git", "hooks")
			if inPR {
				testkit.Git(t, clone, "config", "core.hooksPath", ".husky/_")
				hooks = filepath.Join(work, ".husky", "_")
			}
			writeHooks := func() {
				for _, hook := range []string{"post-checkout", "post-index-change", "reference-transaction"} {
					textx.WriteScript(t, filepath.Join(hooks, hook), "#!/bin/sh\necho \"$0\" >> @LOG@\n", "@LOG@", log)
				}
			}
			testkit.Git(t, work, "checkout", "-q", "-b", "feature")
			if inPR {
				writeHooks()
			}
			head := gitpkg.AskspaceCommitFile(t, work, "token.go", "package main\n")
			e.Push(t, "widget", work, head, "refs/pull/7/head")
			link := e.PR(t, "widget", 7, "Innocent", "main", head)
			if !inPR {
				writeHooks()
			}
			ran := func(what string) {
				t.Helper()
				if data, err := os.ReadFile(log); err == nil {
					t.Errorf("%s ran %q", what, data)
				}
				_ = os.Remove(log)
			}
			// stale gives a file the PR leaves as it was another time, which a status, or a diff against
			// the fork, then refreshes in the index: before now, so that no entry is racily clean and
			// every refresh writes the index.
			stale := func(by time.Duration) {
				t.Helper()
				earlier := time.Now().Add(-by)
				if err := os.Chtimes(filepath.Join(e.Spaces, "pr-widget-7", "widget", "main.go"), earlier, earlier); err != nil {
					t.Fatal(err)
				}
			}

			a := askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link}))
			ran("making the space")
			head = gitpkg.AskspaceCommitFile(t, work, "later.go", "package main\n")
			e.Push(t, "widget", work, head, "refs/pull/7/head")
			e.PR(t, "widget", 7, "Innocent", "main", head)
			if r := askspace.AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": link})).Results[0]; r.Outcome != askspace.AskspaceMoved {
				t.Fatalf("refresh: %+v", r)
			}
			ran("bringing it up to date")
			p := e.Srv.Projects[a.Project]
			stale(time.Hour)
			p.Index()
			stale(2 * time.Hour)
			pc := p.Changes("")
			stale(3 * time.Hour)
			WalkDiff(t.Context(), a.Path, pc.Repos)
			ran("listing its changes")
			stale(4 * time.Hour)
			testkit.Git(t, filepath.Join(a.Path, "widget"), "status", "--porcelain")
			if data, err := os.ReadFile(log); err != nil || !strings.Contains(string(data), "post-index-change") {
				t.Fatalf("plain git status ran no hook: %q, %v", data, err)
			}
			_ = os.Remove(log)
			if rec := e.Remove(t, a.Path, false); rec.Code != http.StatusOK {
				t.Fatalf("clean up: %d %s", rec.Code, rec.Body)
			}
			ran("cleaning it up")
		})
	}
}
