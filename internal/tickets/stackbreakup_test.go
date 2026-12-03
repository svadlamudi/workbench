//go:build darwin || linux

package tickets

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// breakupEnv is a ticket env with ACME-12's space: api and web worktrees on me/ACME-12, api with a
// commit adding cache.go and changing README, then cache_test.go staged, store.go untracked and
// README's change made again on top; web with README deleted and ui.js untracked. GitHub is off.
type breakupEnv struct {
	*jira.TicketEnv
	space, stack string
}

func newBreakupEnv(t *testing.T) *breakupEnv {
	t.Helper()
	e := &breakupEnv{TicketEnv: jira.NewTicketEnv(t)}
	e.space, e.stack = filepath.Join(e.Spaces, "ACME-12"), filepath.Join(e.Spaces, "ACME-12-stack")
	for _, repo := range []string{"api", "web"} {
		testkit.Git(t, filepath.Join(e.Src, repo), "worktree", "add", "-q", "-b", "me/ACME-12", filepath.Join(e.space, repo))
	}
	api, web := filepath.Join(e.space, "api"), filepath.Join(e.space, "web")
	testkit.WriteFile(t, filepath.Join(api, "cache.go"), "package api\n\n// cache\n")
	testkit.WriteFile(t, filepath.Join(api, "README"), "x\ny\n")
	testkit.Git(t, api, "add", "-A")
	testkit.Git(t, api, "commit", "-q", "-m", "cache")
	testkit.WriteFile(t, filepath.Join(api, "cache_test.go"), "package api\n")
	testkit.Git(t, api, "add", "cache_test.go")
	testkit.WriteFile(t, filepath.Join(api, "store.go"), "package api\n\n// store\n")
	testkit.WriteFile(t, filepath.Join(api, "README"), "x\ny\nz\n")
	if err := os.Remove(filepath.Join(web, "README")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(web, "ui.js"), "ui()\n")
	testkit.WriteFile(t, filepath.Join(e.space, "go.work"), "go 1.25\n\nuse (\n\t./api\n\t./web\n)\n")
	e.Srv.Cfg.Tools = &config.ToolsFound{}
	e.O.Env = append(e.O.Env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com",
		"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com")
	return e
}

func (e *breakupEnv) breakup(t *testing.T, body map[string]any) (int, breakupAnswer) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup", body)
	return rec.Code, testkit.Decode[breakupAnswer](t, rec)
}

func piece(title string, files ...string) map[string]any {
	return map[string]any{"title": title, "files": files}
}

// The changes list every file changed since the fork from main, committed, staged, unstaged and
// untracked, with lines; the workspace's index and working tree stay as they were.
func TestBreakupChanges(t *testing.T) {
	e := newBreakupEnv(t)
	api := filepath.Join(e.space, "api")
	before := testkit.GitOut(t, api, "status", "--porcelain")
	rec := testkit.Call(t, e.Mux, "GET", "/api/stacks/breakup?ws="+e.space, nil)
	got := testkit.Decode[breakupChanges](t, rec)
	if rec.Code != http.StatusOK || got.Key != "ACME-12" || got.Root != e.stack || got.Next != "G1" || got.Prefix != "me/ACME-12-" || len(got.Groups) != 0 {
		t.Fatalf("changes: %d %+v", rec.Code, got)
	}
	var files []string
	for _, f := range got.Files {
		files = append(files, f.Status+" "+f.Path)
	}
	want := []string{"M api/README", "A api/cache.go", "A api/cache_test.go", "A api/store.go", "D web/README", "A web/ui.js"}
	if !reflect.DeepEqual(files, want) {
		t.Errorf("files %q, want %q", files, want)
	}
	if f := got.Files[0]; f.Add != 2 || f.Del != 0 || f.Repo != "api" {
		t.Errorf("README: %+v", f)
	}
	if len(got.Repos) != 2 || got.Repos[0].Repo != "api" || got.Repos[0].Branch != "me/ACME-12" || got.Repos[0].Base != "main" || got.Repos[0].Files != 4 {
		t.Errorf("repos %+v", got.Repos)
	}
	if after := testkit.GitOut(t, api, "status", "--porcelain"); after != before {
		t.Errorf("status changed:\n%s\nwas\n%s", after, before)
	}
}

// Stacked pieces: each a group with a worktree per repo it changes, on its own branch, one commit of
// its files as the workspace has them; a later piece's branch starts on the last earlier one that
// changed the repo, recorded as its workbench-base; the workspace stays as it was.
func TestBreakupStacked(t *testing.T) {
	e := newBreakupEnv(t)
	api := filepath.Join(e.space, "api")
	before := testkit.GitOut(t, api, "status", "--porcelain")
	code, got := e.breakup(t, map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{
		piece("Add the token cache", "api/cache.go", "api/cache_test.go", "web/ui.js"),
		piece("Add the store", "api/store.go", "api/README", "web/README"),
	}})
	if code != http.StatusOK || got.Key != "ACME-12" || got.Mode != "stacked" || len(got.Groups) != 2 || got.Error != "" {
		t.Fatalf("breakup: %d %+v", code, got)
	}
	g1, g2 := got.Groups[0], got.Groups[1]
	if g1.ID != "G1" || g1.Branch != "me/ACME-12-add-the-token-cache" || !reflect.DeepEqual(g1.Repos, []string{"api", "web"}) || g1.Files != 3 || g1.Project == "" ||
		g2.ID != "G2" || g2.Branch != "me/ACME-12-add-the-store" || !reflect.DeepEqual(g2.Bases, map[string]string{"api": g1.Branch, "web": g1.Branch}) {
		t.Fatalf("groups %+v", got.Groups)
	}
	g1api, g2api := filepath.Join(e.stack, "G1", "api"), filepath.Join(e.stack, "G2", "api")
	if s := testkit.GitOut(t, g1api, "log", "--format=%s", "main..HEAD"); s != "Add the token cache" {
		t.Errorf("G1 api log %q", s)
	}
	if s := testkit.GitOut(t, g2api, "log", "--format=%s", "main..HEAD"); s != "Add the store\nAdd the token cache" {
		t.Errorf("G2 api log %q", s)
	}
	if s := testkit.GitOut(t, g1api, "show", "--name-status", "--format=", "HEAD"); s != "A\tcache.go\nA\tcache_test.go" {
		t.Errorf("G1 api commit %q", s)
	}
	if s := testkit.GitOut(t, g2api, "show", "--name-status", "--format=", "HEAD"); s != "M\tREADME\nA\tstore.go" {
		t.Errorf("G2 api commit %q", s)
	}
	if s := testkit.ReadText(t, filepath.Join(g2api, "README")); s != "x\ny\nz\n" {
		t.Errorf("G2 README %q", s)
	}
	if testkit.Exists(filepath.Join(e.stack, "G2", "web", "README")) || !testkit.Exists(filepath.Join(e.stack, "G2", "web", "ui.js")) {
		t.Error("G2 web: README should be gone, ui.js from G1 there")
	}
	if s := testkit.GitOut(t, g2api, "config", "--get", "branch.me/ACME-12-add-the-store.workbench-base"); s != g1.Branch {
		t.Errorf("workbench-base %q", s)
	}
	if s := testkit.GitOut(t, g1api, "status", "--porcelain"); s != "" {
		t.Errorf("G1 api not clean: %q", s)
	}
	if s := testkit.ReadText(t, filepath.Join(e.stack, "G1", "go.work")); s != "go 1.25\n\nuse (\n\t./api\n\t./web\n)\n" {
		t.Errorf("G1 go.work %q", s)
	}
	if after := testkit.GitOut(t, api, "status", "--porcelain"); after != before {
		t.Errorf("the workspace changed:\n%s\nwas\n%s", after, before)
	}
	if b := stackLocalBase(g2api, g2.Branch); b != g1.Branch {
		t.Errorf("stackLocalBase %q", b)
	}
	bases := stackRepoBases(e.Srv, filepath.Join(e.stack, "G2"))
	if want := (map[string]server.NamedBase{"api": {Base: g1.Branch, Label: g1.Branch}, "web": {Base: g1.Branch, Label: g1.Branch}}); !reflect.DeepEqual(bases, want) {
		t.Errorf("bases %+v", bases)
	}
	rec := testkit.Call(t, e.Mux, "GET", "/api/stacks?ws="+e.space, nil)
	st := testkit.Decode[stackAnswer](t, rec)
	if len(st.Groups) != 2 || st.Groups[0].On != "" || st.Groups[1].On != "G1" || st.Groups[1].OnBranch != g1.Branch {
		t.Errorf("stack: %d %+v", rec.Code, st.Groups)
	}
}

// Separate pieces all start where the workspace forked from main, record no base, and count on from
// the stack's groups; files in no piece are noted.
func TestBreakupSeparate(t *testing.T) {
	e := newBreakupEnv(t)
	testkit.Git(t, filepath.Join(e.Src, "api"), "worktree", "add", "-q", "-b", "me/ACME-12-old", filepath.Join(e.stack, "G3", "api"))
	code, got := e.breakup(t, map[string]any{"ws": e.space, "mode": "separate", "pieces": []any{
		piece("Cache", "api/cache.go"),
		map[string]any{"title": "Store", "slug": "Store Layer!", "files": []string{"api/store.go"}},
	}})
	if code != http.StatusOK || len(got.Groups) != 2 || got.Groups[0].ID != "G4" || got.Groups[1].ID != "G5" || got.Groups[1].Branch != "me/ACME-12-store-layer" {
		t.Fatalf("breakup: %d %+v", code, got)
	}
	if !slices.Contains(got.Notes, "4 changed files in no piece stay in the workspace alone") {
		t.Errorf("notes %q", got.Notes)
	}
	main := testkit.GitOut(t, filepath.Join(e.Src, "api"), "rev-parse", "main")
	for _, g := range []string{"G4", "G5"} {
		if p := testkit.GitOut(t, filepath.Join(e.stack, g, "api"), "rev-parse", "HEAD^"); p != main {
			t.Errorf("%s starts on %s, not main %s", g, p, main)
		}
	}
	if _, err := exec.Command("git", "-C", filepath.Join(e.stack, "G5", "api"), "config", "--get", "branch.me/ACME-12-store-layer.workbench-base").Output(); err == nil {
		t.Error("a separate piece records a base")
	}
}

// Refusals change nothing: a file the changes lack, one in two pieces, a piece with no file, a bad
// mode, a group's path, a branch a repo has already.
func TestBreakupRefused(t *testing.T) {
	e := newBreakupEnv(t)
	testkit.Git(t, filepath.Join(e.Src, "web"), "branch", "me/ACME-12-ui")
	cases := []struct {
		name string
		body map[string]any
		code int
		says string
	}{
		{"unknown file", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("A", "api/nope.go")}}, 400, "did not change"},
		{"twice", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("A", "api/cache.go"), piece("B", "api/cache.go")}}, 400, "piece 1 and piece 2"},
		{"empty", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("A")}}, 400, "has no file"},
		{"mode", map[string]any{"ws": e.space, "mode": "chained", "pieces": []any{piece("A", "api/cache.go")}}, 400, "mode must be"},
		{"group", map[string]any{"ws": filepath.Join(e.stack, "G1"), "mode": "stacked", "pieces": []any{piece("A", "api/cache.go")}}, 400, "broken up no further"},
		{"collision", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("UI", "web/ui.js")}}, 409, "web: me/ACME-12-ui"},
	}
	for _, c := range cases {
		rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup", c.body)
		if rec.Code != c.code || !strings.Contains(rec.Body.String(), c.says) {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body.String())
		}
	}
	if testkit.Exists(e.stack) {
		t.Error("a refusal made the stack's folder")
	}
}

// A step that fails undoes every piece made before it: web's commits cannot be signed, so the second
// piece fails and the first one's worktree and branch go too.
func TestBreakupUndo(t *testing.T) {
	e := newBreakupEnv(t)
	web := filepath.Join(e.Src, "web")
	testkit.Git(t, web, "config", "commit.gpgsign", "true")
	testkit.Git(t, web, "config", "gpg.program", "/usr/bin/false")
	code, got := e.breakup(t, map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("Cache", "api/cache.go"), piece("UI", "web/ui.js")}})
	if code != http.StatusBadGateway || !strings.Contains(got.Error, "G2 web: cannot commit") || len(got.Groups) != 0 {
		t.Fatalf("breakup: %d %+v", code, got)
	}
	if testkit.Exists(e.stack) {
		t.Error("the stack's folder stays")
	}
	for repo, branch := range map[string]string{"api": "me/ACME-12-cache", "web": "me/ACME-12-ui"} {
		if _, err := exec.Command("git", "-C", filepath.Join(e.Src, repo), "rev-parse", "--verify", "--quiet", "refs/heads/"+branch).Output(); err == nil {
			t.Errorf("%s keeps %s", repo, branch)
		}
	}
}

// A proposal keeps the files the changes have, each once, drops pieces left empty, titles one that has
// none and puts the files it left out in a last piece; the prompt lists every file.
func TestBreakupPropose(t *testing.T) {
	e := newBreakupEnv(t)
	a := agentrun.UseFakeAgentHost(e.Srv)
	script, err := filepath.Abs(filepath.Join("testdata", "breakup", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(e.Root, "claude.log")
	e.Srv.Cfg.AgentCmd = []string{"/bin/sh", script}
	a.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + e.Root, "AG_LOG=" + log}
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", map[string]any{"ws": e.space, "mode": "separate", "count": 3, "instructions": "cache first"})
	got := testkit.Decode[breakupProposal](t, rec)
	want := breakupProposal{Note: "Split by layer; check the build.", Pieces: []breakupProposed{
		{Title: "Add the token cache", Files: []string{"api/cache.go"}, Why: "The cache alone."},
		{Title: "Part 2", Files: []string{"web/README"}, Why: "Docs."},
		{Title: breakupRestTitle, Files: []string{"api/README", "api/cache_test.go", "api/store.go", "web/ui.js"}, Why: "The files the proposal left out."},
	}}
	if rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Fatalf("proposal: %d\n%+v\nwant\n%+v", rec.Code, got, want)
	}
	prompt := testkit.ReadText(t, log)
	for _, s := range []string{"Mode: separate", "Pieces asked for: 3", "<instructions>\ncache first\n</instructions>", "A api/store.go +3 -0", "D web/README +0 -1", "+// store", "--tools\x1f\x1f"} {
		if !strings.Contains(prompt, s) {
			t.Errorf("the call lacks %q:\n%s", s, prompt)
		}
	}
	a.Env = append(a.Env, "BK_STREAM=error")
	if rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", map[string]any{"ws": e.space, "mode": "stacked"}); rec.Code != http.StatusBadGateway {
		t.Errorf("error stream: %d %s", rec.Code, rec.Body.String())
	}
}

func TestBreakupSlug(t *testing.T) {
	for in, want := range map[string]string{
		"Add the token cache":  "add-the-token-cache",
		"  Fix: API/v2 (beta)": "fix-api-v2-beta",
		"Ünïcode only ✓":       "n-code-only",
		"!!!":                  "",
		"Move every widget sync handler into its own package now": "move-every-widget-sync-handler-into-its",
	} {
		if got := breakupSlug(in); got != want {
			t.Errorf("breakupSlug(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestBreakupIDs(t *testing.T) {
	root := t.TempDir()
	for _, d := range []string{"G2", "G10", "logs", "G11x"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if got := breakupIDs(root, 2); !reflect.DeepEqual(got, []string{"G11", "G12"}) {
		t.Errorf("ids %q", got)
	}
	if got := breakupIDs(filepath.Join(root, "none"), 1); !reflect.DeepEqual(got, []string{"G1"}) {
		t.Errorf("ids of no stack %q", got)
	}
}

func TestBreakupPatchChunks(t *testing.T) {
	diff := "diff --git a/x.go b/x.go\nindex 1..2\n--- a/x.go\n+++ b/x.go\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/d i r/y z b/d i r/y z\nnew file\n"
	got := breakupPatchChunks("api", diff)
	if len(got) != 2 || !strings.HasPrefix(got["api/x.go"], "diff --git a/x.go") || !strings.HasSuffix(got["api/x.go"], "+b\n") || got["api/d i r/y z"] == "" {
		t.Errorf("chunks %q", got)
	}
}

func TestBreakupProposalCheckCaps(t *testing.T) {
	var p breakupProposal
	var files []string
	for i := range breakupMaxPieces + 3 {
		f := "api/f" + string(rune('a'+i))
		files = append(files, f)
		p.Pieces = append(p.Pieces, breakupProposed{Title: "T", Files: []string{f}})
	}
	got := p.check(files)
	if len(got.Pieces) != breakupMaxPieces || len(got.Pieces[breakupMaxPieces-1].Files) != 4 {
		t.Errorf("pieces %d, last %q", len(got.Pieces), got.Pieces[len(got.Pieces)-1].Files)
	}
}
