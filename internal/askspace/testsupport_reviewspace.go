//go:build darwin || linux

package askspace

import (
	"testing"

	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// reviewFixture is a review space's world: the clones of widget and gadget, widget's pull requests 7
// (against main) and 9 (against release/2) and gadget's 12, each forked from its base, which then
// moved on.
type reviewFixture struct {
	E                        *AskspaceEnv `json:"-"`
	widget, gadget           string       // the working repos
	WidgetClone, GadgetClone string       `json:"-"`
	Fork7, Fork9, Fork12     string       `json:"-"`
	Head7, Head9, Head12     string       `json:"-"`
	Link7, Link9, Link12     string       `json:"-"`
}

func NewReviewFixture(t *testing.T) *reviewFixture {
	t.Helper()
	f := &reviewFixture{E: NewAskspaceEnv(t)}
	e := f.E
	f.widget, f.WidgetClone = e.Repo(t, "widget", "main")
	f.gadget, f.GadgetClone = e.Repo(t, "gadget", "main")

	f.Fork7 = gitpkg.RevParse(t, f.widget, "main")
	testkit.Git(t, f.widget, "checkout", "-q", "-b", "seven")
	f.Head7 = gitpkg.AskspaceCommitFile(t, f.widget, "token.go", "package main\n\nfunc refresh() {}\n")
	e.Push(t, "widget", f.widget, f.Head7, "refs/pull/7/head")

	testkit.Git(t, f.widget, "checkout", "-q", "-b", "release/2", "main")
	f.Fork9 = gitpkg.AskspaceCommitFile(t, f.widget, "release.go", "package main\n")
	e.Push(t, "widget", f.widget, "release/2", "refs/heads/release/2")
	testkit.Git(t, f.widget, "checkout", "-q", "-b", "nine")
	f.Head9 = gitpkg.AskspaceCommitFile(t, f.widget, "fix.go", "package main\n")
	e.Push(t, "widget", f.widget, f.Head9, "refs/pull/9/head")

	testkit.Git(t, f.widget, "checkout", "-q", "main")
	gitpkg.AskspaceCommitFile(t, f.widget, "later.go", "package main\n") // main moves on after the PRs forked
	e.Push(t, "widget", f.widget, "main", "refs/heads/main")

	f.Fork12 = gitpkg.RevParse(t, f.gadget, "main")
	testkit.Git(t, f.gadget, "checkout", "-q", "-b", "twelve")
	f.Head12 = gitpkg.AskspaceCommitFile(t, f.gadget, "api.go", "package main\n")
	e.Push(t, "gadget", f.gadget, f.Head12, "refs/pull/12/head")

	f.Link7 = e.PR(t, "widget", 7, "Bound the token refresh", "main", f.Head7)
	f.Link9 = e.PR(t, "widget", 9, "Fix the release", "release/2", f.Head9)
	f.Link12 = e.PR(t, "gadget", 12, "Call the new API", "main", f.Head12)
	return f
}

// Review opens the review space of key with links.
func (f *reviewFixture) Review(t *testing.T, key string, links ...string) askspaceAnswer {
	t.Helper()
	return AskspaceAnswerOf(t, f.E.Open(t, map[string]any{"kind": "review", "key": key, "urls": links}))
}
