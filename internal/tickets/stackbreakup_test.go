//go:build darwin || linux

package tickets

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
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
	endsOf(e.Srv) // hears every job's end from the first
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

// breakup makes pieces as Create does and answers as the route did before the making was a job: a
// refusal as it came; a making, once it ended, its result: 200 done, 502 failed.
func (e *breakupEnv) breakup(t *testing.T, body map[string]any) (int, breakupAnswer) {
	t.Helper()
	code, _, raw := e.made(t, body)
	var ans breakupAnswer
	if err := json.Unmarshal(raw, &ans); err != nil {
		t.Fatalf("breakup: %d %s: %v", code, raw, err)
	}
	return code, ans
}

// made posts a Create: a refusal answers its status, no record and its body; a making started answers
// once it ended, with its record and result, 200 done or stopped, 502 failed.
func (e *breakupEnv) made(t *testing.T, body map[string]any) (int, *activity.Record, []byte) {
	t.Helper()
	ends := endsOf(e.Srv)
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup", body)
	if rec.Code != http.StatusAccepted {
		return rec.Code, nil, rec.Body.Bytes()
	}
	r := ends.wait(t, testkit.Decode[struct {
		Job activity.Record `json:"job"`
	}](t, rec).Job.ID)
	if r.State == activity.StateFailed {
		return http.StatusBadGateway, &r, r.Job.Result
	}
	return http.StatusOK, &r, r.Job.Result
}

func piece(title string, files ...string) map[string]any {
	return map[string]any{"title": title, "files": files}
}

// The changes list every file changed since the fork from main, committed, staged, unstaged and
// untracked, with lines; the workspace's index and working tree stay as they were.
func TestBreakupChanges(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
	e := newBreakupEnv(t)
	api := filepath.Join(e.space, "api")
	before := testkit.GitOut(t, api, "status", "--porcelain")
	code, _, raw := e.made(t, map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{
		piece("Add the token cache", "api/cache.go", "api/cache_test.go", "web/ui.js"),
		piece("Add the store", "api/store.go", "api/README", "web/README"),
	}})
	var got breakupAnswer
	if err := json.Unmarshal(raw, &got); err != nil || code != http.StatusOK || got.Key != "ACME-12" || got.Mode != "stacked" || len(got.Groups) != 2 || got.Error != "" {
		t.Fatalf("breakup: %d %s", code, raw)
	}
	if !strings.Contains(string(raw), `"notes":[]`) { // every file placed: no notes, as a list
		t.Errorf("notes not an empty list: %s", raw)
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
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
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

// proposeEnv is newBreakupEnv with the fake claude of testdata/breakup, logging its calls to log.
func proposeEnv(t *testing.T) (*breakupEnv, *agentrun.FakeAgentHost, string) {
	t.Helper()
	e := newBreakupEnv(t)
	a := agentrun.UseFakeAgentHost(e.Srv)
	script, err := filepath.Abs(filepath.Join("testdata", "breakup", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(e.Root, "claude.log")
	e.Srv.Cfg.AgentCmd = []string{"/bin/sh", script}
	a.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + e.Root, "AG_LOG=" + log}
	return e, a, log
}

// propose starts a proposal and returns its job's record id.
func (e *breakupEnv) propose(t *testing.T, body map[string]any) string {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", body)
	got := testkit.Decode[struct {
		Job activity.Record `json:"job"`
	}](t, rec)
	if rec.Code != http.StatusAccepted || got.Job.ID == "" {
		t.Fatalf("propose: %d %s", rec.Code, rec.Body)
	}
	return got.Job.ID
}

// events reads a proposal's events to its done event.
func (e *breakupEnv) events(t *testing.T, job string) []agentrun.WalkEvent {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	rec := httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/stacks/breakup/events?"+url.Values{"job": {job}}.Encode(), nil).WithContext(ctx))
	var out []agentrun.WalkEvent
	for _, ev := range agentrun.ParseSSE(t, rec.Body.String()) {
		out = append(out, ev.Ev)
	}
	if len(out) == 0 || out[len(out)-1].Type != "done" {
		t.Fatalf("events of %s end without done: %d %s", job, rec.Code, rec.Body)
	}
	return out
}

// secondsRe is a time in seconds in a step's line, which the machine's speed sets.
var secondsRe = regexp.MustCompile(`\b\d+s\b`)

// steps are a proposal's step, status and tool events as "name: text" (seconds as Ns), its text events
// as "text".
func steps(events []agentrun.WalkEvent) []string {
	var out []string
	for _, ev := range events {
		switch ev.Type {
		case "step":
			out = append(out, ev.Name+": "+secondsRe.ReplaceAllString(ev.Text, "Ns"))
		case "tool":
			out = append(out, "tool: "+ev.Text)
		case "status":
			out = append(out, "status: "+ev.Text)
		case "text":
			out = append(out, "text")
		}
	}
	return out
}

// A proposal runs as a job: its steps stream as they start and learn their numbers, and done carries
// the pieces: the files the changes have, each once, pieces left empty dropped, one with no title
// titled, the files it left out in a last piece. The prompt lists every file; the call streams.
func TestBreakupPropose(t *testing.T) {
	t.Parallel()
	e, a, log := proposeEnv(t)
	first := e.propose(t, map[string]any{"ws": e.space, "mode": "separate", "count": 3, "instructions": "cache first"})
	events := e.events(t, first)
	wantSteps := []string{
		"read: Reading the changes",
		"read: Reading the changes: 6 files, +10 −1, in 2 repos",
		"fit: What Claude gets: the diffs of all 6 files",
		"ask: Asking Claude",
		"status: Starting Claude",
		"status: Waiting for its answer",
		"text",
		"ask: Asking Claude: answered in Ns",
		"check: Checking the answer",
		"check: Checking the answer: 2 groups proposed; 4 files left out went into Remaining changes; 3 made up or doubled, dropped",
	}
	if got := steps(events); !reflect.DeepEqual(got, wantSteps) {
		t.Errorf("steps\n%q\nwant\n%q", got, wantSteps)
	}
	done := events[len(events)-1]
	var got breakupProposal
	if done.OK == nil || !*done.OK || done.Data == nil || json.Unmarshal(*done.Data, &got) != nil {
		t.Fatalf("done: %+v", done)
	}
	want := breakupProposal{Note: "Split by layer; check the build.", Pieces: []breakupProposed{
		{Title: "Add the token cache", Files: []string{"api/cache.go"}, Why: "The cache alone."},
		{Title: "Part 2", Files: []string{"web/README"}, Why: "Docs."},
		{Title: breakupRestTitle, Files: []string{"api/README", "api/cache_test.go", "api/store.go", "web/ui.js"}, Why: "The files the proposal left out."},
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("proposal\n%+v\nwant\n%+v", got, want)
	}
	call := lastCall(t, log)
	for _, s := range []string{"Mode: separate", "Pieces asked for: 3", "<instructions>\ncache first\n</instructions>", "A api/store.go +3 -0", "D web/README +0 -1", "+// store",
		"M api/README +2 -0 · 1 change, can be cut\n", "D web/README +0 -1 · whole only\n",
		"<hunks>\napi/README\n#1 @@ -1,0 +2,2 @@ x +2 · can be cut\n", "/<repo>/<path>.patch; the workspace's repos are " + e.space + "/<repo>."} {
		if !strings.Contains(call.stdin, s) {
			t.Errorf("the prompt lacks %q:\n%s", s, call.stdin)
		}
	}
	for _, rule := range []string{`"hunks": {"repo/path": [1, 2, "3:1-8"]}`, `In mode "separate" never cut`, `marked "can be cut"`, "Read a file's patch before you split it"} {
		if !strings.Contains(call.args[len(call.args)-1], rule) {
			t.Errorf("the rules lack %q", rule)
		}
	}
	if want := "./api/README.patch ./api/cache.go.patch ./api/cache_test.go.patch ./api/store.go.patch ./web/README.patch ./web/ui.js.patch "; call.patches != want {
		t.Errorf("the patches Claude may read: %q, want %q", call.patches, want)
	}
	if want := "--- a/README\n+++ b/README\n#1 @@ -1,0 +2,2 @@ x can be cut\n   1 +y\n   2 +z"; !strings.HasSuffix(call.readme, want) {
		t.Errorf("api/README.patch, numbered as the prompt's hunks:\n%s\nwant it to end\n%s", call.readme, want)
	}
	if testkit.Exists(call.cwd) {
		t.Errorf("the scratch folder %s stays after the job", call.cwd)
	}
	// its done is said before the runner ends its record: until then a proposal joins it
	endsOf(e.Srv).wait(t, first)
	a.Env = append(a.Env, "BK_STREAM=error")
	failed := e.events(t, e.propose(t, map[string]any{"ws": e.space, "mode": "stacked"}))
	if done := failed[len(failed)-1]; done.OK == nil || *done.OK || done.Error != "claude failed: API Error: 529 overloaded" {
		t.Errorf("error stream: %+v", done)
	}
	if call := lastCall(t, log); call.cwd == "" || testkit.Exists(call.cwd) {
		t.Errorf("the scratch folder %q stays after a failure", call.cwd)
	}
}

// claudeCall is one call of the fake claude: its directory, arguments, stdin, and the patches its
// directory held.
type claudeCall struct {
	cwd, stdin, patches, readme string
	args                        []string
}

// lastCall reads the fake claude's last call from its log.
func lastCall(t *testing.T, log string) claudeCall {
	t.Helper()
	calls := strings.Split(strings.TrimSuffix(testkit.ReadText(t, log), "\x1e"), "\x1e")
	var c claudeCall
	for _, f := range strings.Split(strings.TrimSuffix(calls[len(calls)-1], "\x1f"), "\x1f") {
		switch {
		case strings.HasPrefix(f, "cwd="):
			c.cwd = strings.TrimPrefix(f, "cwd=")
		case strings.HasPrefix(f, "stdin="):
			c.stdin = strings.TrimPrefix(f, "stdin=")
		case strings.HasPrefix(f, "patches="):
			c.patches = strings.TrimPrefix(f, "patches=")
		case strings.HasPrefix(f, "readme="):
			c.readme = strings.TrimPrefix(f, "readme=")
		default:
			c.args = append(c.args, f)
		}
	}
	return c
}

// Claude runs read-only: its directory the scratch folder of patches, the workspace's repos added, the
// read and search tools alone, everything else refused, no settings or MCP servers of the user's, the
// prompt on stdin; what it reads and searches streams in plain words.
func TestBreakupProposeTools(t *testing.T) {
	t.Parallel()
	e, a, log := proposeEnv(t)
	a.Env = append(a.Env, "BK_STREAM=tools")
	events := e.events(t, e.propose(t, map[string]any{"ws": e.space, "mode": "stacked"}))
	got := steps(events)
	at := slices.Index(got, "ask: Asking Claude")
	if at < 0 || len(got) < at+9 {
		t.Fatalf("steps %q", got)
	}
	want := []string{"status: Starting Claude", "status: Waiting for its answer", "tool: Reading the diff of api/cache.go", "tool: Reading api/store.go",
		"tool: Searching for TokenCache in api", "tool: Looking for **/*.go", "tool: Searching for cache in the diffs of web", "text",
		"ask: Asking Claude: answered in Ns after 2 reads and 3 searches"}
	if !reflect.DeepEqual(got[at+1:at+10], want) {
		t.Errorf("Claude at work\n%q\nwant\n%q", got[at+1:at+10], want)
	}
	call := lastCall(t, log)
	scratch := call.cwd
	if !strings.Contains(filepath.Base(scratch), "workbench-breakup-") {
		t.Fatalf("claude ran in %s, not a scratch folder", scratch)
	}
	args := strings.Join(call.args[slices.Index(call.args, "-p"):], " ")
	wantArgs := "-p --include-partial-messages --output-format stream-json --verbose --no-session-persistence --restricted --strict-mcp-config --permission-mode dontAsk " +
		"--tools Read,Grep,Glob --effort medium --settings {\"env\":{\"CLAUDE_CODE_EFFORT_LEVEL\":\"medium\"}} --allowedTools Read Grep Glob --disallowedTools Edit Write NotebookEdit WebFetch WebSearch Bash Task Agent " +
		"--add-dir " + filepath.Join(e.space, "api") + " " + filepath.Join(e.space, "web") + " --system-prompt " + breakupRules
	if args != wantArgs {
		t.Errorf("claude's arguments\n%s\nwant\n%s", args, wantArgs)
	}
	if !strings.Contains(call.stdin, "Workspace: ACME-12") || slices.Contains(call.args, "--") {
		t.Errorf("the prompt is not on stdin alone: stdin %q", call.stdin[:min(len(call.stdin), 40)])
	}
	if testkit.Exists(scratch) {
		t.Errorf("the scratch folder %s stays after the job", scratch)
	}
}

// A proposal is refused at once, nothing started, for a bad request and for a ws that is no workspace
// that breaks up; events of a job no proposal has are 404, and cancel is gone (Stop is the store's).
func TestBreakupProposeRefused(t *testing.T) {
	t.Parallel()
	e, _, _ := proposeEnv(t)
	missing := filepath.Join(e.Spaces, "ACME-99")
	for _, c := range []struct {
		name string
		body map[string]any
		code int
		err  string
	}{
		{"a mode it lacks", map[string]any{"ws": e.space, "mode": "sideways"}, http.StatusBadRequest, `mode must be "stacked" or "separate"`},
		{"too many pieces", map[string]any{"ws": e.space, "mode": "stacked", "count": breakupMaxPieces + 1}, http.StatusBadRequest, "count must be 0 (Claude decides) to 20"},
		{"a relative path", map[string]any{"ws": "ACME-12", "mode": "stacked"}, http.StatusBadRequest, "ws must be a workspace's absolute path"},
		{"a workspace that is not there", map[string]any{"ws": missing, "mode": "stacked"}, http.StatusBadRequest, missing + " is no workspace in " + e.Spaces},
		{"a group of a stack", map[string]any{"ws": filepath.Join(e.stack, "G1"), "mode": "stacked"}, http.StatusBadRequest, "a group of a stack is broken up no further: break up the ticket's own space, or split the group off first"},
	} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", c.body)
		if got := testkit.Decode[breakupRefused](t, rec); rec.Code != c.code || got.Error != c.err {
			t.Errorf("%s: %d %q, want %d %q", c.name, rec.Code, got.Error, c.code, c.err)
		}
	}
	if _, _, recs := activity.Of(e.Srv).List(); len(recs) != 0 {
		t.Errorf("a refusal made records: %+v", recs)
	}
	for _, c := range []struct {
		method, path string
		code         int
	}{{"GET", "/api/stacks/breakup/events?job=nope", http.StatusNotFound}, {"POST", "/api/stacks/breakup/cancel", http.StatusMethodNotAllowed}} {
		if rec := testkit.Call(t, e.Mux, c.method, c.path, map[string]any{"job": "nope"}); rec.Code != c.code {
			t.Errorf("%s %s: %d, want %d", c.method, c.path, rec.Code, c.code)
		}
	}
}

// Claude's text streams while it writes; a second proposal for the workspace joins the running one, and
// a making of it is refused while it runs; Stop ends it stopped, its events done "cancelled", and the
// next proposal is a new job.
func TestBreakupProposeStop(t *testing.T) {
	t.Parallel()
	e, a, log := proposeEnv(t)
	a.Env = append(a.Env, "BK_STREAM=hold")
	ends := endsOf(e.Srv)
	job := e.propose(t, map[string]any{"ws": e.space, "mode": "stacked"})

	srv := httptest.NewServer(e.Mux)
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/api/stacks/breakup/events?job=" + job)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	var body strings.Builder
	for !strings.Contains(body.String(), `"delta":"the split:"`) && sc.Scan() {
		body.WriteString(sc.Text() + "\n")
	}
	if texts := agentrun.EventsOf(agentrun.ParseSSE(t, body.String()), "text"); len(texts) != 2 || texts[0].Delta+texts[1].Delta != "Here is the split:" {
		t.Fatalf("no streamed text while claude writes:\n%s", body.String())
	}
	if r, _, _ := activity.JobsOf(e.Srv).Get(job); r.Job == nil || r.Job.Step != "Asking Claude" {
		t.Errorf("the step line while Claude writes: %+v", r.Job)
	}

	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup/propose", map[string]any{"ws": e.space + "/", "mode": "separate"})
	joined := testkit.Decode[struct {
		Job    activity.Record `json:"job"`
		Joined bool            `json:"joined"`
	}](t, rec)
	if rec.Code != http.StatusOK || !joined.Joined || joined.Job.ID != job {
		t.Errorf("a second proposal: %d %+v, want 200 joined to %s", rec.Code, joined, job)
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("Cache", "api/cache.go")}})
	if got := testkit.Decode[breakupRefused](t, rec); rec.Code != http.StatusConflict || got.Error != e.space+" is busy: suggesting groups" {
		t.Errorf("a making while it runs: %d %q", rec.Code, got.Error)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+job+"/stop", nil); rec.Code >= 300 {
		t.Fatalf("stop: %d %s", rec.Code, rec.Body)
	}
	for sc.Scan() {
		body.WriteString(sc.Text() + "\n")
	}
	events := agentrun.ParseSSE(t, body.String())
	if done := events[len(events)-1].Ev; done.Type != "done" || done.OK == nil || *done.OK || done.Error != "cancelled" || done.Data != nil {
		t.Errorf("done after stop: %+v", done)
	}
	if r := ends.wait(t, job); r.State != activity.StateStopped || r.Text != "Stopped: no groups suggested" || !r.Seen || !r.Can.Retry || r.Can.Stop {
		t.Errorf("stopped: %+v", r)
	}
	next := e.propose(t, map[string]any{"ws": e.space, "mode": "stacked"})
	if next == job {
		t.Error("a proposal after the stop got the stopped one's job")
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+next+"/stop", nil); rec.Code >= 300 {
		t.Fatalf("stop the next: %d", rec.Code)
	}
	if done := e.events(t, next); done[len(done)-1].Error != "cancelled" {
		t.Errorf("the next one's done: %+v", done[len(done)-1])
	}
	ends.wait(t, next)
	if call := lastCall(t, log); call.cwd == "" || testkit.Exists(call.cwd) {
		t.Errorf("the scratch folder %q stays after a stop", call.cwd)
	}
}

// The step lines: the changes read, what Claude gets, and what checking its answer found.
func TestBreakupStepLines(t *testing.T) {
	t.Parallel()
	for n, want := range map[int]string{0: "0", 999: "999", 1000: "1,000", 12034: "12,034", 1234567: "1,234,567"} {
		if got := thousands(n); got != want {
			t.Errorf("thousands(%d) = %q, want %q", n, got, want)
		}
	}
	for _, c := range []struct {
		fit  breakupFit
		want string
	}{
		{breakupFit{Files: 5, Hunked: 5, Hunks: 9, Patched: 5}, "What Claude gets: the diffs of all 5 files"},
		{breakupFit{Files: 278, Hunked: 278, Hunks: 1325, Patched: 31}, "What Claude gets: where each of the 278 files changes (1,325 hunks), and the whole diffs of the 31 smallest; it reads the rest as it needs"},
		{breakupFit{Files: 3, Hunked: 1, Hunks: 1, Binary: 2, HunksCut: true}, "What Claude gets: where the 1 file changes (1 hunk, the longest lists cut); it reads the diffs as it needs; 2 binary"},
		{breakupFit{Files: 7, Hunked: 5, Hunks: 6, Patched: 5, Binary: 2}, "What Claude gets: the diffs of all 5 files; 2 binary"},
	} {
		if got := c.fit.line(); got != c.want {
			t.Errorf("%+v: %q, want %q", c.fit, got, c.want)
		}
	}
	for _, c := range []struct {
		found breakupChecked
		want  string
	}{
		{breakupChecked{Pieces: 3}, "Checking the answer: 3 groups proposed; every file placed once"},
		{breakupChecked{Pieces: 1}, "Checking the answer: 1 group proposed; every file placed once"},
		{breakupChecked{Pieces: 16, Left: 1, Dropped: 2}, "Checking the answer: 15 groups proposed; 1 file left out went into Remaining changes; 2 made up or doubled, dropped"},
		{breakupChecked{Pieces: 20, Left: 3, Folded: 4}, "Checking the answer: 20 groups proposed; 3 files left out went into Remaining changes; 4 past 20 folded into the last"},
		{breakupChecked{Pieces: 3, Split: 2}, "Checking the answer: 3 groups proposed; 2 files split across groups; every change placed once"},
		{breakupChecked{Pieces: 2, Split: 1, Joined: 2, Undone: 1}, "Checking the answer: 2 groups proposed; 1 file split across groups; 2 changes left out joined their file's last group; 1 cut undone: separate groups cannot share a block"},
	} {
		if got := c.found.line(); got != c.want {
			t.Errorf("%+v: %q, want %q", c.found, got, c.want)
		}
	}
}

func TestBreakupSlug(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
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
	t.Parallel()
	diff := "diff --git a/x.go b/x.go\nindex 1..2\n--- a/x.go\n+++ b/x.go\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/d i r/y z b/d i r/y z\nnew file\n"
	got := breakupPatchChunks("api", diff)
	if len(got) != 2 || !strings.HasPrefix(got["api/x.go"], "diff --git a/x.go") || !strings.HasSuffix(got["api/x.go"], "+b\n") || got["api/d i r/y z"] != "diff --git a/d i r/y z b/d i r/y z\nnew file\n" {
		t.Errorf("chunks %q", got)
	}
}

func TestBreakupProposalCheckCaps(t *testing.T) {
	t.Parallel()
	var p breakupProposal
	var files []string
	for i := range breakupMaxPieces + 3 {
		f := "api/f" + string(rune('a'+i))
		files = append(files, f)
		p.Pieces = append(p.Pieces, breakupProposed{Title: "T", Files: []string{f}})
	}
	got, found := p.check(breakupKnown{files: files}, breakupStacked)
	if len(got.Pieces) != breakupMaxPieces || len(got.Pieces[breakupMaxPieces-1].Files) != 4 || found != (breakupChecked{Pieces: breakupMaxPieces, Folded: 3}) {
		t.Errorf("pieces %d, last %q, found %+v", len(got.Pieces), got.Pieces[len(got.Pieces)-1].Files, found)
	}
}

// The prompt lists every file, marked by how it can be split, and where each changes, its hunks
// marked and cut to fit the budget, then whole patches, the smallest first, while they fit (a file
// past the diffs read, gone.go, has none and stops nothing); and where the rest can be read.
func TestBreakupPromptShape(t *testing.T) {
	t.Parallel()
	patch := func(path string, hunks, body int) breakupFileDiff {
		var b strings.Builder
		fmt.Fprintf(&b, "diff --git a/%[1]s b/%[1]s\n--- a/%[1]s\n+++ b/%[1]s\n", path)
		for i := range hunks {
			fmt.Fprintf(&b, "@@ -%d,0 +%d,%d @@ func f%d()\n%s", i*10+1, i*10+2, body, i, strings.Repeat("+x\n", body))
		}
		return breakupParseFile(path, b.String())
	}
	diffs := map[string]breakupFileDiff{"api/big.go": patch("big.go", 3, 40), "api/small.go": patch("small.go", 1, 1), "web/mid.js": patch("mid.js", 2, 5)}
	sp := &breakupSpace{key: "ACME-12", ws: "/ws/ACME-12", sources: []*breakupSource{
		{repo: "api", files: []breakupFile{{Path: "api/big.go", Status: "M", Add: 120, Hunks: diffs["api/big.go"].Hunks}, {Path: "api/logo.png", Status: "A", Binary: true},
			{Path: "api/small.go", Status: "A", Add: 1}, {Path: "api/gone.go", Status: "D", Del: 1, Whole: "deleted"}}},
		{repo: "web", files: []breakupFile{{Path: "web/mid.js", Status: "M", Add: 10, Hunks: diffs["web/mid.js"].Hunks}}},
	}}
	allHunks := "api/big.go\n#1 @@ -1,0 +2,40 @@ func f0() +40 · can be cut\n#2 @@ -11,0 +12,40 @@ func f1() +40 · can be cut\n#3 @@ -21,0 +22,40 @@ func f2() +40 · can be cut\n" +
		"api/small.go\n#1 @@ -1,0 +2 @@ func f0() +1\n" +
		"api/gone.go\n" +
		"web/mid.js\n#1 @@ -1,0 +2,5 @@ func f0() +5 · can be cut\n#2 @@ -11,0 +12,5 @@ func f1() +5 · can be cut\n"
	small, mid, big := diffs["api/small.go"].numbered(), diffs["web/mid.js"].numbered(), diffs["api/big.go"].numbered()
	for _, c := range []struct {
		name    string
		budget  int
		hunks   string
		patched []string
		fit     breakupFit
	}{
		{"room for all: every patch whole, the smallest first", 100 << 10, allHunks, []string{"small.go", "mid.js", "big.go"},
			breakupFit{Files: 5, Hunked: 4, Hunks: 6, Patched: 3, Binary: 1, PatchBytes: len(allHunks) + len(small+mid+big)}},
		{"room for two: the two smallest", len(allHunks) + len(small+mid), allHunks, []string{"small.go", "mid.js"},
			breakupFit{Files: 5, Hunked: 4, Hunks: 6, Patched: 2, Binary: 1, PatchBytes: len(allHunks) + len(small+mid)}},
		{"room for hunks alone", len(allHunks), allHunks, nil, breakupFit{Files: 5, Hunked: 4, Hunks: 6, Binary: 1, PatchBytes: len(allHunks)}},
		{"too little for every hunk: each file's list cut, every file still there", 80,
			"api/big.go\n#1 @@ -1,0 +2,40 @@ func f0() +40 · can be cut\n… 2 more\napi/small.go\n#1 @@ -1,0 +2 @@ func f0() +1\napi/gone.go\nweb/mid.js\n#1 @@ -1,0 +2,5 @@ func f0() +5 · can be cut\n… 1 more\n", nil,
			breakupFit{Files: 5, Hunked: 4, Hunks: 3, Binary: 1, HunksCut: true, PatchBytes: 193}},
	} {
		prompt, fit, err := breakupPrompt(sp, "stacked", 0, "", diffs, "/tmp/scratch", c.budget)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		files := "<files>\nM api/big.go +120 -0 · 3 changes\nA api/logo.png binary · whole only\nA api/small.go +1 -0 · whole only\nD api/gone.go +0 -1 · whole only\nM web/mid.js +10 -0 · 2 changes\n</files>\n"
		hunks := "<hunks>\n" + c.hunks + "</hunks>\n"
		_, inPatch, _ := strings.Cut(prompt, "<patch>\n")
		inPatch, _, _ = strings.Cut(inPatch, "</patch>")
		var patched []string
		for _, m := range regexp.MustCompile(`(?m)^diff --git a/(\S+)`).FindAllStringSubmatch(inPatch, -1) {
			patched = append(patched, m[1])
		}
		if !strings.Contains(prompt, files) || !strings.Contains(prompt, hunks) || !reflect.DeepEqual(patched, c.patched) || fit != c.fit {
			t.Errorf("%s:\n%s\npatched %q, want %q\nfit %+v, want %+v", c.name, prompt, patched, c.patched, fit, c.fit)
		}
		if len(c.patched) > 0 && !strings.Contains(inPatch, "+++ b/small.go\n#1 @@ -1,0 +2 @@ func f0()\n+x\n") {
			t.Errorf("%s: the whole patches are not numbered as the hunks:\n%s", c.name, inPatch)
		}
		if !strings.Contains(prompt, "Every file's whole patch is /tmp/scratch/<repo>/<path>.patch; the workspace's repos are /ws/ACME-12/<repo>.") {
			t.Errorf("%s: the prompt does not say where the rest is", c.name)
		}
	}
}

// Claude's reads and searches in plain words, wherever the paths point.
func TestBreakupToolWords(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	scratch, ws := filepath.Join(root, "scratch"), filepath.Join(root, "ws", "ACME-12")
	for _, d := range []string{scratch, ws} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(scratch, alias); err != nil {
		t.Fatal(err)
	}
	real, err := filepath.EvalSymlinks(scratch)
	if err != nil {
		t.Fatal(err)
	}
	var n breakupToolCount
	words := breakupToolWords(alias, ws, &n)
	for _, c := range []struct{ ev, want agentrun.WalkEvent }{
		{agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: "api/x.go.patch"}, agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: "api/x.go.patch", Text: "Reading the diff of api/x.go"}},
		{agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: filepath.Join(real, "web/y.js.patch")}, agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: filepath.Join(real, "web/y.js.patch"), Text: "Reading the diff of web/y.js"}},
		{agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: filepath.Join(ws, "api/x.go")}, agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: filepath.Join(ws, "api/x.go"), Text: "Reading api/x.go"}},
		{agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: "/etc/hosts"}, agentrun.WalkEvent{Type: "tool", Name: "Read", Detail: "/etc/hosts", Text: "Reading /etc/hosts"}},
		{agentrun.WalkEvent{Type: "tool", Name: "Grep", Detail: "TokenCache", Path: filepath.Join(ws, "api")}, agentrun.WalkEvent{Type: "tool", Name: "Grep", Detail: "TokenCache", Path: filepath.Join(ws, "api"), Text: "Searching for TokenCache in api"}},
		{agentrun.WalkEvent{Type: "tool", Name: "Grep", Detail: "cache", Path: "web"}, agentrun.WalkEvent{Type: "tool", Name: "Grep", Detail: "cache", Path: "web", Text: "Searching for cache in the diffs of web"}},
		{agentrun.WalkEvent{Type: "tool", Name: "Glob", Detail: "**/*.go"}, agentrun.WalkEvent{Type: "tool", Name: "Glob", Detail: "**/*.go", Text: "Looking for **/*.go"}},
		{agentrun.WalkEvent{Type: "tool", Name: "Bash", Detail: "ls"}, agentrun.WalkEvent{Type: "tool", Name: "Bash", Detail: "ls", Text: "Using Bash"}},
		{agentrun.WalkEvent{Type: "status", Text: "Waiting"}, agentrun.WalkEvent{Type: "status", Text: "Waiting"}},
	} {
		if got := words(c.ev); got != c.want {
			t.Errorf("%+v: %+v, want %+v", c.ev, got, c.want)
		}
	}
	if r, s := n.reads.Load(), n.searches.Load(); r != 4 || s != 3 {
		t.Errorf("counted %d reads and %d searches, want 4 and 3", r, s)
	}
	if got := n.line(52 * time.Second); got != "Asking Claude: answered in 52s after 4 reads and 3 searches" {
		t.Errorf("line %q", got)
	}
}
