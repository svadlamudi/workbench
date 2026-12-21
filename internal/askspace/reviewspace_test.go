//go:build darwin || linux

package askspace

import (
	"cmp"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// A review space's marker keeps each PR's author as gh read it, its login and profile name. GET
// /api/askspaces lists a PR whose marker names none (a space made before Workbench kept them) with
// the author the review list holds for it, without asking GitHub or writing the marker; a PR the
// review list lacks stays without one.
func TestReviewSpaceAuthors(t *testing.T) {
	f := NewReviewFixture(t)
	e := f.E
	e.answerPR(t, "widget", 7, map[string]any{"title": "Bound the token refresh", "state": "OPEN", "baseRefName": "main", "headRefOid": f.Head7, "mergeCommit": nil,
		"author": map[string]any{"login": "ana-dev", "name": "Ana Lee", "is_bot": false}})
	f.Review(t, "ABC-12", f.Link7, f.Link9, f.Link12)
	root := filepath.Join(e.Spaces, "review-abc-12")
	authors := func(prs []configpkg.AskspaceReviewPR) (out []string) {
		for _, pr := range prs {
			out = append(out, pr.Author+"/"+pr.AuthorName)
		}
		return out
	}
	m, err := spacespkg.AskspaceReadMark(root)
	if err != nil || !slices.Equal(authors(m.PRs), []string{"ana-dev/Ana Lee", "/", "/"}) {
		t.Fatalf("the marker's authors %q, %v", authors(m.PRs), err)
	}
	listed := testkit.Decode[[]AskspaceListed](t, testkit.Call(t, e.Mux, "GET", "/api/askspaces", nil))
	if len(listed) != 1 || !slices.Equal(authors(listed[0].PRs), []string{"ana-dev/Ana Lee", "/", "/"}) {
		t.Fatalf("listed without a review list: %+v", listed)
	}

	held := &review.ReviewsPayload{PRs: []review.ReviewsPR{{Repo: "acme/widget", Number: 7, Author: "someone-else"}, {Repo: "Acme/Widget", Number: 9, Author: "bo-dev"}},
		Merged: []review.ReviewsPR{{Repo: "acme/other", Number: 12, Author: "not-this-one"}}}
	review.ReviewListsBySrv.Store(e.Srv, &review.ReviewListOps{S: e.Srv, Held: held})
	t.Cleanup(func() { review.ReviewListsBySrv.Delete(e.Srv) })
	calls := len(e.ghCalls(t))
	listed = testkit.Decode[[]AskspaceListed](t, testkit.Call(t, e.Mux, "GET", "/api/askspaces", nil))
	if len(listed) != 1 || !slices.Equal(authors(listed[0].PRs), []string{"ana-dev/Ana Lee", "bo-dev/", "/"}) {
		t.Errorf("listed with the review list: %q", authors(listed[0].PRs))
	}
	if n := len(e.ghCalls(t)); n != calls {
		t.Errorf("listing ran gh %d times", n-calls)
	}
	if m, _ := spacespkg.AskspaceReadMark(root); !slices.Equal(authors(m.PRs), []string{"ana-dev/Ana Lee", "/", "/"}) {
		t.Errorf("listing wrote the marker: %q", authors(m.PRs))
	}
}

// Opened again, a review space adds the PRs asked for that it lacks, and brings every PR it holds
// up to date as a PR space's worktree is: one force-pushed follows its new head while clean, one with
// uncommitted changes stays where it was, and so does its PR's entry's head, which names the commit
// its worktree is at. The PRs it holds need not be asked
// for again.
func TestReviewSpaceReopen(t *testing.T) {
	f := NewReviewFixture(t)
	e := f.E
	a := f.Review(t, "ABC-12", f.Link7, f.Link9)
	testkit.Git(t, f.widget, "checkout", "-q", "-b", "seven-again", "main")
	head7 := gitpkg.AskspaceCommitFile(t, f.widget, "token.go", "package main\n\nfunc refresh(n int) {}\n")
	e.Push(t, "widget", f.widget, head7, "refs/pull/7/head")
	e.PR(t, "widget", 7, "Bound the token refresh", "main", head7)
	testkit.Git(t, f.widget, "checkout", "-q", "nine")
	head9 := gitpkg.AskspaceCommitFile(t, f.widget, "fix2.go", "package main\n")
	e.Push(t, "widget", f.widget, head9, "refs/pull/9/head")
	e.PR(t, "widget", 9, "Fix the release", "release/2", head9)
	testkit.WriteFile(t, filepath.Join(a.Path, "widget-9", "fix.go"), "package main\n\n// mine\n")

	again := f.Review(t, "ABC-12", f.Link12)
	got := map[string]string{}
	for _, r := range again.Results {
		got[r.Name] = r.Outcome + " " + r.Note
	}
	want := map[string]string{"widget-7": "updated ", "widget-9": "kept has uncommitted changes", "gadget-12": "created "}
	if again.New || !reflect.DeepEqual(got, want) {
		t.Fatalf("opened again: %+v", again)
	}
	m, err := spacespkg.AskspaceReadMark(a.Path)
	if err != nil {
		t.Fatal(err)
	}
	var dirs []string
	for _, pr := range m.PRs {
		dirs = append(dirs, pr.Dir+"@"+pr.Head[:7])
	}
	if want := []string{"widget-7@" + head7[:7], "widget-9@" + f.Head9[:7], "gadget-12@" + f.Head12[:7]}; !slices.Equal(dirs, want) || m.Refreshed != timex.RFC3339(testkit.AskspaceClock) {
		t.Errorf("PRs %q, want %q, refreshed %q", dirs, want, m.Refreshed)
	}
	if tr := m.TreeAt("widget-7"); tr == nil || tr.Head != head7 {
		t.Errorf("widget-7's tree %+v", tr)
	}
	if lines := e.Journal(t); len(lines) != 2 || lines[1]["to"] != "refreshed" {
		t.Errorf("journal %v", lines)
	}
}

// Cleaning a review space up takes each PR's ref with its worktree, but leaves one another space
// still holds a worktree of: a PR space of one of its PRs.
func TestReviewSpaceCleanUp(t *testing.T) {
	f := NewReviewFixture(t)
	e := f.E
	a := f.Review(t, "ABC-12", f.Link7, f.Link9, f.Link12)
	pr7 := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "pr", "url": f.Link7}))
	testkit.WriteFile(t, filepath.Join(a.Path, "gadget-12", "api.go"), "package main\n\n// mine\n")

	rec := e.Remove(t, a.Path, false)
	if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || !reflect.DeepEqual(got["dirty"], []any{"gadget-12"}) {
		t.Fatalf("remove while gadget-12 has changes: %d %s", rec.Code, rec.Body)
	}
	if rec := e.Remove(t, a.Path, true); rec.Code != http.StatusOK {
		t.Fatalf("forced: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Lstat(a.Path); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the space is still there: %v", err)
	}
	prRefs := func(clone string) []string {
		return slices.DeleteFunc(testkit.AskspaceRefs(t, clone), func(r string) bool { return !strings.HasPrefix(r, askspacePRRefs+"/") })
	}
	if got := prRefs(f.WidgetClone); !slices.Equal(got, []string{AskspacePRRef(7) + "=" + f.Head7}) {
		t.Errorf("widget's PR refs %q, want pr-widget-7's alone", got)
	}
	if got := prRefs(f.GadgetClone); len(got) != 0 {
		t.Errorf("gadget's PR refs %q", got)
	}
	if trees := askspaceWorktrees(t, f.WidgetClone); len(trees) != 2 || trees[1] != filepath.Join(pr7.Path, "widget") {
		t.Errorf("widget records %q", trees)
	}
	if lines := e.Journal(t); len(lines) != 3 || lines[2]["to"] != "removed" || lines[2]["key"] != "ABC-12" {
		t.Errorf("journal %v", lines)
	}
}

// What a review space's request refuses, before anything is fetched or made; a new space none of
// whose PRs could be placed is removed again, and one where some could keeps those, the others'
// results saying why.
func TestReviewSpaceRefusals(t *testing.T) {
	f := NewReviewFixture(t)
	e := f.E
	refs := testkit.AskspaceRefs(t, f.WidgetClone)
	many := make([]string, maxAskspacePRs+1)
	for i := range many {
		many[i] = "https://github.com/acme/widget/pull/" + strconv.Itoa(i+100)
	}
	squat := filepath.Join(e.Spaces, "review-abc-99")
	testkit.WriteFile(t, filepath.Join(squat, "mine.txt"), "mine\n")
	for _, c := range []struct {
		name string
		body map[string]any
		code int
		want string
	}{
		{"no key", map[string]any{"kind": "review", "urls": []string{f.Link7}}, http.StatusBadRequest, "bad ticket key"},
		{"a key that is none", map[string]any{"kind": "review", "key": "../x", "urls": []string{f.Link7}}, http.StatusBadRequest, "bad ticket key"},
		{"no PRs", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{" "}}, http.StatusBadRequest, "1 or more links"},
		{"too many PRs", map[string]any{"kind": "review", "key": "ABC-12", "urls": many}, http.StatusBadRequest, "41 pull requests, at most 40"},
		{"a link that is no PR", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.Link7, "https://github.com/acme/widget/issues/3"}}, http.StatusBadRequest, "not a pull request link"},
		{"two PRs in one folder", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.Link7, "https://github.com/other/widget/pull/7"}}, http.StatusBadRequest, "would share the folder widget-7"},
		{"a repo with no clone", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.Link7, "https://github.com/acme/nowhere/pull/5"}}, http.StatusNotFound, "no clone of nowhere"},
		{"a folder of the space's name that is none", map[string]any{"kind": "review", "key": "ABC-99", "urls": []string{f.Link7}}, http.StatusConflict, "is no space Workbench made"},
		{"guidance too long", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.Link7}, "guidance": strings.Repeat("x", 2001)}, http.StatusBadRequest, "at most 2000 bytes"},
		{"no PR could be placed", map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{"https://github.com/acme/widget/pull/404"}}, http.StatusBadGateway, "the review space was not made"},
	} {
		if rec := e.Open(t, c.body); rec.Code != c.code || !strings.Contains(testkit.ErrorOf(t, rec), c.want) {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
	}
	if names := fsx.DirNames(e.Spaces); !slices.Equal(names, []string{"review-abc-99"}) || !slices.Equal(fsx.DirNames(squat), []string{"mine.txt"}) {
		t.Errorf("a refusal made or changed something: %q", names)
	}
	if got := testkit.AskspaceRefs(t, f.WidgetClone); !slices.Equal(got, refs) {
		t.Errorf("a refusal fetched into the clone: %q", got)
	}

	a := f.Review(t, "ABC-12", f.Link7, "https://github.com/acme/widget/pull/404")
	if len(a.Results) != 2 || a.Results[0].Outcome != AskspaceAdded || a.Results[1].Outcome != askspaceFailed || !strings.Contains(a.Results[1].Note, "Could not resolve") {
		t.Errorf("one PR of two failed: %+v", a.Results)
	}
	if len(a.PRs) != 1 || a.PRs[0].Number != 7 {
		t.Errorf("the marker lists %+v", a.PRs)
	}

	e.Srv.Cfg.Tools = &configpkg.ToolsFound{Twg: true}
	if rec := e.Open(t, map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.Link9}}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("GitHub off: %d %s", rec.Code, rec.Body)
	}
}

// ReviewSpacePR maps a file of a review space, by its path from the workspace or absolute, to its
// PR's entry and its path in the repo; a file of no PR's worktree, a worktree's folder itself, a path
// out of the space, and any other workspace map to none. ReviewSpacePRs gives the space's key and
// PRs in the marker's order, and nothing for any other folder.
func TestReviewSpacePR(t *testing.T) {
	spaces := testkit.RealTempDir(t)
	root := filepath.Join(spaces, "review-abc-12")
	testkit.WriteFile(t, filepath.Join(root, spacespkg.AskspaceMarker), `{"kind": "review", "key": "ABC-12", "prs": [
		{"url": "https://github.com/acme/api/pull/175", "repo": "acme/api", "number": 175, "dir": "api-175"},
		{"url": "https://github.com/acme/web/pull/12", "repo": "acme/web", "number": 12, "dir": "web-12"}], "trees": []}`)
	for file, want := range map[string]string{
		"api-175/pkg/x.go":                        "175 pkg/x.go",
		"web-12/README.md":                        "12 README.md",
		"./api-175//pkg/../cmd/main.go":           "175 cmd/main.go",
		filepath.Join(root, "web-12", "src/a.ts"): "12 src/a.ts",
		"api-175":                       "",
		"api-175/":                      "",
		"api-178/x.go":                  "",
		"../review-abc-12/api-175/x.go": "",
		"api-175/../../x.go":            "",
		filepath.Join(spaces, "elsewhere", "x.go"): "",
		"": "",
	} {
		pr, inRepo, ok := review.ReviewSpacePR(spaces, root, file)
		got := ""
		if ok {
			got = strconv.Itoa(pr.Number) + " " + inRepo
		}
		if got != want {
			t.Errorf("%q: %q, want %q", file, got, want)
		}
	}
	if key, prs, ok := github.ReviewSpacePRs(spaces, root); !ok || key != "ABC-12" || len(prs) != 2 || prs[0].Dir != "api-175" || prs[1].Number != 12 {
		t.Errorf("reviewSpacePRs: %q %+v %v", key, prs, ok)
	}
	pr := filepath.Join(spaces, "pr-api-175")
	testkit.WriteFile(t, filepath.Join(pr, spacespkg.AskspaceMarker), `{"kind": "pr", "url": "https://github.com/acme/api/pull/175", "number": 175, "trees": []}`)
	if _, _, ok := review.ReviewSpacePR(spaces, pr, "api/x.go"); ok {
		t.Error("a PR space is no review space")
	}
	if _, _, ok := github.ReviewSpacePRs(spaces, pr); ok {
		t.Error("reviewSpacePRs of a PR space")
	}
	if _, _, ok := github.ReviewSpacePRs(spaces, filepath.Join(root, "api-175")); ok {
		t.Error("reviewSpacePRs of a worktree of the space")
	}
	if _, _, ok := review.ReviewSpacePR(testkit.RealTempDir(t), root, "api-175/x.go"); ok {
		t.Error("a review space outside spaces_dir")
	}
}

// Only a review space's marker names its repos' bases: a folder review-<key> directly in spaces_dir
// whose marker is of kind review, each PR's fork a commit's id under its folder. A PR whose fork is
// none keeps the default bases; a PR space, a review marker in a folder of another name, or one
// outside spaces_dir names none.
func TestReviewSpaceBases(t *testing.T) {
	spaces := testkit.RealTempDir(t)
	s := server.ServerWith(&configpkg.Config{SpacesDir: spaces})
	fork := strings.Repeat("0f", 20)
	mark := `{"kind": "review", "key": "ABC-12", "prs": [{"dir": "api-175", "base": "origin/main", "fork": "` + fork + `"},
		{"dir": "web-12", "base": "origin/main", "fork": "HEAD"}, {"dir": "../x-1", "base": "origin/main", "fork": "` + fork + `"}], "trees": []}`
	root := filepath.Join(spaces, "review-abc-12")
	testkit.WriteFile(t, filepath.Join(root, spacespkg.AskspaceMarker), mark)
	if got, want := s.WorkspaceRepoBases(root), map[string]server.NamedBase{"api-175": {Base: fork, Label: "origin/main"}}; !reflect.DeepEqual(got, want) {
		t.Errorf("a review space: %+v", got)
	}
	for _, other := range []string{filepath.Join(spaces, "pr-api-175"), filepath.Join(spaces, "abc-12"), filepath.Join(testkit.RealTempDir(t), "review-abc-12")} {
		testkit.WriteFile(t, filepath.Join(other, spacespkg.AskspaceMarker), mark)
		if got := s.WorkspaceRepoBases(other); got != nil {
			t.Errorf("%s: %+v", other, got)
		}
	}
	if got := s.WorkspaceRepoBases(filepath.Join(root, "api-175")); got != nil {
		t.Errorf("a worktree of the space: %+v", got)
	}
}

// Run reviewer starts a Claude session of the review space at the space's root, never in a worktree,
// on the review_prs operation's message naming each PR, its worktree and its fork, then the guidance
// the space keeps; a path that is no review space is refused and starts nothing.
func TestReviewSpaceRunReviewer(t *testing.T) {
	f := NewReviewFixture(t)
	e := f.E
	a := f.Review(t, "ABC-12", f.Link7, f.Link12)
	guided := map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.Link7, f.Link12}, "guidance": "  Focus on the migration;\nskip the generated code.\n"}
	if rec := e.Open(t, guided); rec.Code != http.StatusOK {
		t.Fatalf("a refresh with guidance: %d %s", rec.Code, rec.Body)
	}
	if rec := e.Open(t, map[string]any{"kind": "review", "key": "ABC-12", "urls": []string{f.Link7}}); rec.Code != http.StatusOK {
		t.Fatalf("a refresh without guidance: %d %s", rec.Code, rec.Body)
	}
	if m, err := spacespkg.AskspaceReadMark(a.Path); err != nil || m.Guidance != "Focus on the migration;\nskip the generated code." {
		t.Errorf("the mark keeps the guidance, trimmed, through a refresh without any: %q %v", m.Guidance, err)
	}
	record := filepath.Join(t.TempDir(), "claude-runs")
	e.Srv.Cfg.ClaudeSessionsDir = t.TempDir()
	tm := &terminal.Terminals{S: e.Srv, Tmux: terminal.StartTestTmux(t), Shell: testkit.Sleeper, Codex: testkit.Sleeper, Host: "test-host",
		Claude: []string{"/bin/sh", "-c", `printf '%s\n' "$(pwd -P)" "$@" ---- >> "$0"; exec sleep 300`, record}}
	e.As.Ops().Term = tm
	e.Mux.HandleFunc("POST /api/askspaces/review/run", e.As.Handle(e.As.handleRunReviewer))

	for _, path := range []string{filepath.Join(a.Path, "widget-7"), e.Spaces, "review-abc-12"} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/askspaces/review/run", map[string]any{"path": path}); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/askspaces/review/run", map[string]any{"path": a.Path, "cols": 120, "rows": 40})
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	name := testkit.Decode[map[string]string](t, rec)["name"]
	if m, err := spacespkg.AskspaceReadMark(a.Path); err != nil || m.Reviewer != name || m.ReviewerAt == "" {
		t.Errorf("the mark records the reviewer %q: %+v %v", name, m, err)
	}
	var run string
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if data, err := os.ReadFile(record); err == nil && strings.Contains(string(data), "----") {
			run = string(data)
			break
		}
	}
	args := strings.Split(strings.TrimSuffix(run, "\n----\n"), "\n")
	if len(args) < 8 || args[0] != a.Path || !slices.Contains(args, "--session-id") || !slices.Contains(args, name) {
		t.Fatalf("%s ran %q", name, args)
	}
	// a review space's claude starts in Settings' permission mode, auto while ticket_defaults sets none
	if i := slices.Index(args, "--permission-mode"); i < 0 || i+1 >= len(args) || args[i+1] != "auto" {
		t.Errorf("%s ran without --permission-mode auto: %q", name, args)
	}
	if msg := strings.Join(args[slices.Index(args, "--settings")+2:], "\n"); !strings.HasPrefix(msg, "Review the pull requests of ABC-12 (“Bound the token refresh”)") ||
		!strings.Contains(msg, "- widget#7 “Bound the token refresh” ("+f.Link7+") in widget-7/, compared with origin/main at "+f.Fork7) ||
		!strings.Contains(msg, "gadget#12") ||
		!strings.HasSuffix(msg, "Guidance for this review from the person who asked for it (follow it where it does not conflict with the steps above):\nFocus on the migration;\nskip the generated code.") {
		t.Errorf("the reviewer's message:\n%s", msg)
	}
	if got := terminal.MustTmux(t, tm.Tmux, "display-message", "-p", "-t", terminal.TargetPane(name), "#{@cb_workspace} #{@cb_kind} #{@cb_role} [#{@cb_launch}]"); got != a.Path+" claude adhoc []" {
		t.Errorf("tags %q", got)
	}
}

// reviewPRsFixture are a review space's pull requests as its marker lists them: one forked from its
// base, one whose fork git found none of.
var reviewPRsFixture = []configpkg.AskspaceReviewPR{
	{URL: "https://github.com/acme/api/pull/175", Repo: "acme/api", Number: 175, Title: "Retry the invoice export", Base: "origin/main",
		Fork: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432", Dir: "api-175"},
	{URL: "https://github.com/acme/web/pull/12", Repo: "acme/web", Number: 12, Title: "Show the retry", Base: "origin/release/2", Dir: "web-12"},
}

// The reviewer's message as the review_prs operation words it: the built-in, which names each PR, its
// worktree and its diff, reads the issue and the PRs where Jira and GitHub are on, and writes nothing,
// renders as its goldens, testdata/prompts/review_prs.configured.golden and .default.golden.
func TestReviewPRsPrompt(t *testing.T) {
	configpkg.CheckPromptGoldens(t, "review_prs", func(c *configpkg.Config) []testkit.PromptCase {
		space := filepath.Join(c.EffectiveSpacesDir(), "review-abc-12")
		return []testkit.PromptCase{
			{What: "two PRs", Render: func() (string, error) {
				return c.ReviewPRsMessage("ABC-12", space, "Retry the export", reviewPRsFixture)
			}},
			{What: "a no-ticket item, one PR, no title", Render: func() (string, error) {
				return c.ReviewPRsMessage("nt-export", filepath.Join(c.EffectiveSpacesDir(), "review-nt-export"), "", reviewPRsFixture[1:])
			}},
		}
	})
}

// review_prs takes the forms every operation takes: a skill, typed with the PRs' links, then the
// drafts note; a template, inline or a prompt file, with its own placeholders, not a ticket session's
// folders, the note its {drafts}; and none, the built-in. -print-prompt prints it, and GET
// /api/profile names it.
func TestReviewPRsOperation(t *testing.T) {
	c := configpkg.ExampleConfig(t)
	space := "/home/me/code/spaces/review-abc-12"
	note := c.OpEnvOf(configpkg.KeyOf("ABC-12")).DraftsNote(space, configpkg.ReviewPRLines(reviewPRsFixture))
	for _, tc := range []struct {
		op, want string
	}{
		{"/reviewer", "/reviewer https://github.com/acme/api/pull/175 https://github.com/acme/web/pull/12\n\n" + note},
		{"Review {urls}.[[ {drafts}]]", "Review https://github.com/acme/api/pull/175 https://github.com/acme/web/pull/12. " + note},
		{"Review {prs} of {key} ({title}) in {space}: {urls}, folders {dirs}.[[ Read them with {gh}.]]",
			"Review api#175 and web#12 of ABC-12 (Retry the export) in " + space + ": https://github.com/acme/api/pull/175 https://github.com/acme/web/pull/12, folders api-175, web-12. Read them with gh."},
		{"@prompts/review-prs.md", "Review ABC-12 (abc-12)."},
	} {
		testkit.WriteFile(t, filepath.Join(c.ProfileAt, "prompts", "review-prs.md"), "Review {key} ({key_lower}).\n")
		c.Operations = &configpkg.OperationsConfig{ReviewPRs: configpkg.OpValue{Text: tc.op}}
		if got, err := c.ReviewPRsMessage("ABC-12", space, "Retry the export", reviewPRsFixture); err != nil || got != tc.want {
			t.Errorf("%s: %q, %v", tc.op, got, err)
		}
	}
	for op, want := range map[string]string{"Review {key} in {docs}": "{docs} is not a placeholder here", "/reviewer!": "is not a skill"} {
		if _, err := configpkg.ParseOperation("review_prs", configpkg.OpValue{Text: op}); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v", op, err)
		}
	}
	c.Operations = &configpkg.OperationsConfig{ReviewPRs: configpkg.OpValue{Text: "/reviewer"}}
	if got, err := c.PrintPrompt("review_prs"); err != nil || !strings.HasPrefix(got, "# review_prs, a review space\n/reviewer {url}\n\nRun the reviewer's full review, --full,") {
		t.Errorf("-print-prompt: %q, %v", got, err)
	}
	if got := c.EffectiveOperations().Info()["reviewPrs"]; !reflect.DeepEqual(got, configpkg.OpInfo{Mode: "skill", Skills: []string{"/reviewer"}, Label: "/reviewer"}) {
		t.Errorf("info %+v", got)
	}
	c.Operations = nil
	if got, err := c.PrintPrompt("review_prs"); err != nil || !strings.Contains(got, "- {repo}#{n} “{pr_title}” ({url}) in {dir}/, compared with {base} at {fork}") {
		t.Errorf("-print-prompt of the built-in: %q, %v", got, err)
	}
}

// The folders a ticket's review space and its PRs' worktrees take, and the keys it refuses, as
// web/askspaceutil.js spells them too.
func TestReviewSpaceNames(t *testing.T) {
	var fx struct {
		Reviews []struct {
			Key, Name, Canonical string
		} `json:"reviews"`
		ReviewDirs []struct {
			URL, Dir string
		} `json:"reviewDirs"`
	}
	data, err := os.ReadFile(filepath.Join("testdata", "askspace", "names.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &fx); err != nil {
		t.Fatal(err)
	}
	for _, c := range fx.Reviews {
		key, err := askspaceRevKey(c.Key)
		switch {
		case c.Name == "" && err == nil:
			t.Errorf("%q: took it as %s", c.Key, key)
		case c.Name == "":
		case err != nil:
			t.Errorf("%q: %v", c.Key, err)
		case askspaceRevName(key) != c.Name || key != cmp.Or(c.Canonical, c.Key) || spacespkg.AskspaceKindOf(c.Name) != spacespkg.AskspaceKindReview:
			t.Errorf("%q: %s %s", c.Key, key, askspaceRevName(key))
		}
	}
	for _, c := range fx.ReviewDirs {
		if pr, err := spacespkg.AskspaceTargetOf(c.URL); err != nil || pr.Dir() != c.Dir || !askspaceSlugDir(pr.Dir()) {
			t.Errorf("%q: %q, %v", c.URL, pr.Dir(), err)
		}
	}
}

// The drafts note names the running workbench by its path, the config's path before it when it is not
// the default one, and plain workbench when the path is unknown; the space as a shell word; each PR's
// folder; and the files and the author the drafts go with.
func TestReviewPRsDraftsNote(t *testing.T) {
	c := configpkg.ExampleConfig(t)
	prs := configpkg.ReviewPRLines(reviewPRsFixture)
	note := c.OpEnvOf(configpkg.KeyOf("ABC-12")).DraftsNote("/home/me/code/spaces/review-abc-12", prs)
	for _, s := range []string{
		"`" + c.Binary + " review /home/me/code/spaces/review-abc-12 --open`",
		"`" + c.Binary + " review /home/me/code/spaces/review-abc-12 --author reviewer --comments <file>`",
		"--author reviewer --resolve <id>,<id>",
		"under $TMPDIR, never in this space",
		"the PR folders: api#175 in api-175/ and web#12 in web-12/.",
		"Write nothing to GitHub or Jira.",
	} {
		if !strings.Contains(note, s) {
			t.Errorf("the note lacks %q:\n%s", s, note)
		}
	}
	c.Path = "/home/me/other config/config.json"
	if note := c.OpEnvOf(configpkg.KeyOf("ABC-12")).DraftsNote("/home/me/my spaces/review-abc-12", prs[1:]); !strings.Contains(note,
		"`WORKBENCH_CONFIG='/home/me/other config/config.json' "+c.Binary+" review '/home/me/my spaces/review-abc-12' --open`") ||
		!strings.Contains(note, "the PR folders: web#12 in web-12/.") {
		t.Errorf("another config, a space with a space:\n%s", note)
	}
	c.Binary = ""
	if note := c.OpEnvOf(configpkg.KeyOf("ABC-12")).DraftsNote("/s/review-abc-12", prs); !strings.Contains(note, "`workbench review /s/review-abc-12 --open`") {
		t.Errorf("no binary known:\n%s", note)
	}
}

func TestReviewerGuidance(t *testing.T) {
	const head = "\n\nGuidance for this review from the person who asked for it (follow it where it does not conflict with the steps above):\n"
	cases := []struct {
		name, in, kept, msg, err string
	}{
		{name: "none", in: "", kept: "", msg: "Review."},
		{name: "spaces only", in: " \n\t ", kept: "", msg: "Review."},
		{name: "trimmed", in: "  skip the generated code\n", kept: "skip the generated code", msg: "Review." + head + "skip the generated code"},
		{name: "lines kept", in: "focus on the migration\nskip vendor/", kept: "focus on the migration\nskip vendor/", msg: "Review." + head + "focus on the migration\nskip vendor/"},
		{name: "at the limit", in: strings.Repeat("x", 2000), kept: strings.Repeat("x", 2000), msg: "Review." + head + strings.Repeat("x", 2000)},
		{name: "past the limit", in: strings.Repeat("x", 2001), err: "at most 2000 bytes"},
		{name: "a NUL", in: "a\x00b", err: "UTF-8 text"},
		{name: "not UTF-8", in: "a\xffb", err: "UTF-8 text"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			kept, err := askspaceGuidance(c.in)
			if c.err != "" {
				if err == nil || !strings.Contains(err.Error(), c.err) {
					t.Fatalf("err %v, want %q", err, c.err)
				}
				return
			}
			if err != nil || kept != c.kept {
				t.Fatalf("kept %q %v, want %q", kept, err, c.kept)
			}
			if got := reviewerGuidance("Review.", kept); got != c.msg {
				t.Errorf("message %q, want %q", got, c.msg)
			}
		})
	}
}
