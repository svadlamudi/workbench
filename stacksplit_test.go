//go:build darwin || linux

package main

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// standInStackGH plays gh pr list: the PRs of --repo's --head are the file gh/<owner>_<repo>@<branch,
// / as _> in the env's root, none without it.
const standInStackGH = `#!/bin/sh
dir=@DIR@ repo= head=
while [ $# -gt 0 ]; do
	case "$1" in
	--repo) repo=$2; shift ;;
	--head) head=$2; shift ;;
	esac
	shift
done
f="$dir/gh/$(printf '%s@%s' "$repo" "$head" | tr / _)"
if [ -f "$f" ]; then cat "$f"; else echo '[]'; fi
`

// splitEnv is a ticket env with ACME-12's space and stack: the env's clones api and web, the space's
// worktrees on me/ACME-12, group G3 (api on me/ACME-12-token-cache) and G4 (api and web on
// me/ACME-12-widget-sync, with a go.work naming them and the space's api), and a logs folder
// holding no worktree. ACME-12's ledger entry points its api at G4's.
type splitEnv struct {
	*ticketEnv
	space, stack, g3, g4 string
}

func newSplitEnv(t *testing.T) *splitEnv {
	t.Helper()
	e := &splitEnv{ticketEnv: newTicketEnv(t)}
	e.space, e.stack = filepath.Join(e.spaces, "ACME-12"), filepath.Join(e.spaces, "ACME-12-stack")
	e.g3, e.g4 = filepath.Join(e.stack, "G3"), filepath.Join(e.stack, "G4")
	for _, repo := range []string{"api", "web"} {
		clone := filepath.Join(e.src, repo)
		git(t, clone, "worktree", "add", "-q", "-b", "me/ACME-12", filepath.Join(e.space, repo))
		git(t, clone, "worktree", "add", "-q", "-b", "me/ACME-12-widget-sync", filepath.Join(e.g4, repo))
	}
	git(t, filepath.Join(e.src, "api"), "worktree", "add", "-q", "-b", "me/ACME-12-token-cache", filepath.Join(e.g3, "api"))
	writeFile(t, filepath.Join(e.stack, "logs", "run.log"), "x\n")
	writeFile(t, filepath.Join(e.g4, "go.work"), "go 1.25\n\nuse (\n\t"+filepath.Join(e.g4, "api")+"\n\t"+filepath.Join(e.g4, "web")+
		" // the UI\n\t"+filepath.Join(e.space, "api")+"\n)\n")
	writeFile(t, filepath.Join(e.g4, "go.work.sum"), "example.com/a v1.0.0 h1:aaa=\n")
	writeFile(t, filepath.Join(e.tickets, "ACME-12.json"), `{"key": "ACME-12", "status": "implementing", "repos": {`+
		`"api": {"branch": "me/ACME-12-widget-sync", "worktree": "`+filepath.Join(e.g4, "api")+`", "pr": "https://github.com/example/api/pull/250", "state": "OPEN"},`+
		`"web": {"branch": "me/ACME-12", "worktree": "`+filepath.Join(e.space, "web")+`"}}}`)
	writeScript(t, filepath.Join(e.bin, "gh"), standInStackGH, "@DIR@", e.root)
	e.srv.cfg.DocsDir = filepath.Join(e.root, "docs")
	return e
}

// pr has gh list a PR for a branch of example/<repo>.
func (e *splitEnv) pr(t *testing.T, repo, branch, url, state string) {
	t.Helper()
	writeFile(t, filepath.Join(e.root, "gh", "example_"+repo+"@"+strings.ReplaceAll(branch, "/", "_")),
		`[{"number":1,"url":"`+url+`","state":"`+state+`","mergedAt":null,"updatedAt":"2026-11-01T00:00:00Z"}]`)
}

func (e *splitEnv) split(t *testing.T, body map[string]any) (int, stackSplitAnswer, map[string]any) {
	t.Helper()
	rec := call(t, e.mux, "POST", "/api/stacks/split", body)
	return rec.Code, decode[stackSplitAnswer](t, rec), decode[map[string]any](t, rec)
}

func headOf(t *testing.T, dir string) string {
	t.Helper()
	out, err := exec.Command("git", "-C", dir, "rev-parse", "HEAD").Output()
	if err != nil {
		t.Fatalf("%s: %v", dir, err)
	}
	return strings.TrimSpace(string(out))
}

// worktreeAt reports whether git lists dir as a worktree of the clone.
func worktreeAt(t *testing.T, clone, dir string) bool {
	t.Helper()
	out, err := exec.Command("git", "-C", clone, "worktree", "list", "--porcelain").Output()
	if err != nil {
		t.Fatal(err)
	}
	return slices.Contains(strings.Split(string(out), "\n"), "worktree "+dir)
}

// A group split off to a new no-ticket item: its worktrees move, its go.work follows them, the ledger
// gets the ticket with each repo and its PR, a note and pr-open as one is open, the parent's api,
// which named G4's, is repointed at the parent's own space, never the new item's; G4's folder goes while the stack, holding G3 and logs, stays, and discovery makes the
// new space a workspace.
func TestStackSplitNewItem(t *testing.T) {
	e := newSplitEnv(t)
	e.pr(t, "api", "me/ACME-12-widget-sync", "https://github.com/example/api/pull/252", "OPEN")
	apiHead, webHead := headOf(t, filepath.Join(e.g4, "api")), headOf(t, filepath.Join(e.g4, "web"))
	code, got, _ := e.split(t, map[string]any{"ws": e.space, "group": "G4", "key": "nt-acme12-widget-sync", "title": "Widget sync"})
	target := filepath.Join(e.spaces, "nt-acme12-widget-sync")
	if code != http.StatusOK || got.Key != "nt-acme12-widget-sync" || got.Path != target || got.Project == "" ||
		!reflect.DeepEqual(got.Moved, []string{"api", "web"}) || !got.Ledger || len(got.Notes) != 0 || got.Created {
		t.Fatalf("split: %d %+v", code, got)
	}
	for _, repo := range []string{"api", "web"} {
		if !worktreeAt(t, filepath.Join(e.src, repo), filepath.Join(target, repo)) {
			t.Errorf("%s is no worktree at %s", repo, target)
		}
	}
	want := [][]string{
		{"start", "nt-acme12-widget-sync", "--title", "Widget sync", "--jira", e.srv.cfg.briefRef("nt-acme12-widget-sync")},
		{"repo", "nt-acme12-widget-sync", "api", "--branch", "me/ACME-12-widget-sync", "--worktree", filepath.Join(target, "api"),
			"--pr", "https://github.com/example/api/pull/252", "--commit", apiHead},
		{"repo", "nt-acme12-widget-sync", "web", "--branch", "me/ACME-12-widget-sync", "--worktree", filepath.Join(target, "web"), "--commit", webHead},
		{"set", "nt-acme12-widget-sync", "notes", "Split off from ACME-12's stack G4"},
		{"set", "nt-acme12-widget-sync", "status", "pr-open"},
		{"repo", "ACME-12", "api", "--worktree", filepath.Join(e.space, "api")},
	}
	if calls := invocations(t, e.cliLog); !reflect.DeepEqual(calls, want) {
		t.Errorf("ticket calls:\n%q\nwant\n%q", calls, want)
	}
	brief := "# Widget sync\n\nKey: nt-acme12-widget-sync (no Jira ticket)\n\n## Acceptance criteria\n\n## Guidance\n\n" +
		"Split off from ACME-12's stack G4.\n\n- api: branch me/ACME-12-widget-sync, PR https://github.com/example/api/pull/252\n- web: branch me/ACME-12-widget-sync\n"
	if got := readText(t, filepath.Join(e.root, "docs", "nt-acme12-widget-sync-brief.md")); got != brief {
		t.Errorf("brief:\n%s\nwant\n%s", got, brief)
	}
	if work, want := readText(t, filepath.Join(target, "go.work")), "go 1.25\n\nuse (\n\t"+filepath.Join(target, "api")+"\n\t"+
		filepath.Join(target, "web")+" // the UI\n\t"+filepath.Join(e.space, "api")+"\n)\n"; work != want {
		t.Errorf("go.work:\n%s\nwant\n%s", work, want)
	}
	if sum := readText(t, filepath.Join(target, "go.work.sum")); sum != "example.com/a v1.0.0 h1:aaa=\n" {
		t.Errorf("go.work.sum %q", sum)
	}
	if exists(e.g4) || !exists(e.g3) || !exists(filepath.Join(e.stack, "logs")) {
		t.Errorf("G4 there %v, G3 %v, logs %v", exists(e.g4), exists(e.g3), exists(filepath.Join(e.stack, "logs")))
	}
	if id := (&askspaces{s: e.srv}).projectOf(target); id != got.Project {
		t.Errorf("the project at %s is %q, the answer names %q", target, id, got.Project)
	}
}

// A split to a ticket the ledger has records only the repos, its notes and status left as they are,
// into its space, which holds other repos and a go.work that gains the group's use paths. Once the
// stack's last group went, and nothing else is left in it, the stack's folder goes too. The PR the
// parent's ledger records for the branch stands in when gh lists none.
func TestStackSplitExistingTicket(t *testing.T) {
	e := newSplitEnv(t)
	if err := os.RemoveAll(filepath.Join(e.stack, "logs")); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(e.spaces, "ACME-9")
	writeFile(t, filepath.Join(e.tickets, "ACME-9.json"), `{"key": "ACME-9", "status": "in-review", "repos": {"web": {"branch": "me/ACME-9", "worktree": "`+
		filepath.Join(target, "web")+`"}, "api": {"branch": "me/ACME-12-token-cache"}}}`)
	writeFile(t, filepath.Join(target, "web", "README"), "x\n")
	writeFile(t, filepath.Join(target, "go.work"), "go 1.25\n\nuse ./web\n")
	writeFile(t, filepath.Join(target, "go.work.sum"), "example.com/b v1.0.0 h1:bbb=\n")
	writeFile(t, filepath.Join(e.g3, "go.work"), "go 1.25\n\nuse ./api\n")
	code, got, _ := e.split(t, map[string]any{"ws": e.g4, "group": "G3", "key": "ACME-9"})
	if code != http.StatusOK || !reflect.DeepEqual(got.Moved, []string{"api"}) || !got.Ledger || got.Project == "" {
		t.Fatalf("split: %d %+v", code, got)
	}
	want := [][]string{{"repo", "ACME-9", "api", "--branch", "me/ACME-12-token-cache", "--worktree", filepath.Join(target, "api"),
		"--commit", headOf(t, filepath.Join(target, "api"))}}
	if calls := invocations(t, e.cliLog); !reflect.DeepEqual(calls, want) {
		t.Errorf("ticket calls:\n%q\nwant\n%q", calls, want)
	}
	if work := readText(t, filepath.Join(target, "go.work")); work != "go 1.25\n\nuse ./web\n\nuse (\n\t./api\n)\n" {
		t.Errorf("merged go.work:\n%s", work)
	}
	if sum := readText(t, filepath.Join(target, "go.work.sum")); sum != "example.com/b v1.0.0 h1:bbb=\n" {
		t.Errorf("go.work.sum %q", sum)
	}
	if exists(e.g3) || !exists(e.stack) {
		t.Fatalf("G3 there %v, the stack %v", exists(e.g3), exists(e.stack))
	}

	// the last group: its PR from the parent's ledger, which repoints the parent's api; the stack goes
	e.pr(t, "web", "me/ACME-12-widget-sync", "https://github.com/example/web/pull/77", "MERGED")
	code, got, _ = e.split(t, map[string]any{"ws": e.space, "group": "G4", "key": "nt-acme12-widget-sync"})
	nt := filepath.Join(e.spaces, "nt-acme12-widget-sync")
	if code != http.StatusOK || !got.Ledger || exists(e.stack) {
		t.Fatalf("split of the last group: %d %+v; the stack there %v", code, got, exists(e.stack))
	}
	calls := invocations(t, e.cliLog)[1:]
	want = [][]string{
		{"start", "nt-acme12-widget-sync", "--jira", e.srv.cfg.briefRef("nt-acme12-widget-sync")},
		{"repo", "nt-acme12-widget-sync", "api", "--branch", "me/ACME-12-widget-sync", "--worktree", filepath.Join(nt, "api"),
			"--pr", "https://github.com/example/api/pull/250", "--commit", headOf(t, filepath.Join(nt, "api"))},
		{"repo", "nt-acme12-widget-sync", "web", "--branch", "me/ACME-12-widget-sync", "--worktree", filepath.Join(nt, "web"),
			"--pr", "https://github.com/example/web/pull/77", "--commit", headOf(t, filepath.Join(nt, "web"))},
		{"set", "nt-acme12-widget-sync", "notes", "Split off from ACME-12's stack G4"},
		{"set", "nt-acme12-widget-sync", "status", "pr-open"},
		{"repo", "ACME-12", "api", "--worktree", filepath.Join(e.space, "api")},
	}
	if !reflect.DeepEqual(calls, want) {
		t.Errorf("ticket calls:\n%q\nwant\n%q", calls, want)
	}
}

// A target that holds a repo of the group already, or whose ticket records one for another branch and
// worktree, is refused naming the repos, and nothing moves.
func TestStackSplitCollisions(t *testing.T) {
	e := newSplitEnv(t)
	target := filepath.Join(e.spaces, "ACME-9")
	writeFile(t, filepath.Join(target, "api", "README"), "x\n")
	writeFile(t, filepath.Join(e.tickets, "ACME-9.json"), `{"key": "ACME-9", "status": "in-review", "repos": {"web": {"branch": "me/ACME-9", "worktree": "/elsewhere/web"}}}`)
	code, _, raw := e.split(t, map[string]any{"ws": e.space, "group": "G4", "key": "ACME-9"})
	if code != http.StatusConflict || raw["error"] != "ACME-9 has api, web already" || !reflect.DeepEqual(raw["collisions"], []any{"api", "web"}) {
		t.Errorf("collisions: %d %v", code, raw)
	}
	if !worktreeAt(t, filepath.Join(e.src, "api"), filepath.Join(e.g4, "api")) || exists(filepath.Join(target, "web")) || len(invocations(t, e.cliLog)) != 0 {
		t.Error("a refused split changed something")
	}
}

// Requests the route refuses before anything runs.
func TestStackSplitBadRequests(t *testing.T) {
	e := newSplitEnv(t)
	for _, c := range []struct {
		body map[string]any
		code int
		err  string
	}{
		{map[string]any{"ws": e.space, "group": "G4", "key": "acme-9"}, http.StatusBadRequest, `bad key "acme-9"`},
		{map[string]any{"ws": e.space, "group": "G4", "key": "nt-Widget"}, http.StatusBadRequest, `bad key "nt-Widget"`},
		{map[string]any{"ws": e.space, "group": "G4", "key": "nt-"}, http.StatusBadRequest, `bad key "nt-"`},
		{map[string]any{"ws": e.space, "group": "G4", "key": ""}, http.StatusBadRequest, `bad key ""`},
		{map[string]any{"ws": e.space, "group": "G4", "key": "ACME-9", "title": "two\nlines"}, http.StatusBadRequest, "title"},
		{map[string]any{"ws": e.space, "group": "../G4", "key": "ACME-9"}, http.StatusBadRequest, `bad group "../G4"`},
		{map[string]any{"ws": e.space, "group": "G9", "key": "ACME-9"}, http.StatusNotFound, "ACME-12's stack has no group G9"},
		{map[string]any{"ws": filepath.Join(e.spaces, "T-1"), "group": "G4", "key": "ACME-9"}, http.StatusNotFound, "T-1 has no stack"},
		{map[string]any{"ws": e.src, "group": "G4", "key": "ACME-9"}, http.StatusBadRequest, "is not a ticket's space"},
		{map[string]any{"ws": "ws/ACME-12", "group": "G4", "key": "ACME-9"}, http.StatusBadRequest, "is not a ticket's space"},
		{map[string]any{"ws": e.space, "group": "G4", "key": "ACME-9", "create": map[string]any{"project": "ACME", "type": "Task", "summary": "x"}},
			http.StatusBadRequest, "not both"},
		{map[string]any{"ws": e.space, "group": "G4", "create": map[string]any{"project": "ACME", "type": "Task", "summary": "x"}},
			http.StatusServiceUnavailable, errJiraOff.Error()},
	} {
		code, _, raw := e.split(t, c.body)
		if msg, _ := raw["error"].(string); code != c.code || !strings.Contains(msg, c.err) {
			t.Errorf("%v: %d %v, want %d %q", c.body, code, raw, c.code, c.err)
		}
	}
	if len(invocations(t, e.cliLog)) != 0 || !exists(filepath.Join(e.g4, "api")) {
		t.Error("a bad request changed something")
	}
}

// A terminal working in the group refuses the split, naming it; forced, the terminal is ended and the
// split goes through. An agent's answer running in the group refuses it likewise.
func TestStackSplitBusy(t *testing.T) {
	e := newSplitEnv(t)
	tc := startTestTmux(t)
	e.o.term = &terminals{s: e.srv, tmux: tc, shell: testShell(t), host: "test-host"}
	if err := tc.newSession(newSessionCmd{name: "ACME-12-g4", dir: filepath.Join(e.g4, "api"), cols: 80, rows: 24, argv: []string{"/bin/sleep", "600"}}); err != nil {
		t.Fatal(err)
	}
	if err := tc.newSession(newSessionCmd{name: "elsewhere", dir: e.space, cols: 80, rows: 24, argv: []string{"/bin/sleep", "600"}}); err != nil {
		t.Fatal(err)
	}
	body := map[string]any{"ws": e.space, "group": "G4", "key": "nt-acme12-widget-sync"}
	code, _, raw := e.split(t, body)
	if code != http.StatusConflict || raw["busy"] != true || !reflect.DeepEqual(raw["terminals"], []any{"ACME-12-g4"}) || raw["error"] != "G4 is in use: ACME-12-g4" {
		t.Fatalf("busy: %d %v", code, raw)
	}

	a := agentsOf(e.srv)
	a.mu.Lock()
	if a.convs == nil {
		a.convs = map[string]*agentConv{}
	}
	a.convs["c1"], a.running["c1"] = &agentConv{ID: "c1", Title: "Why the sync", Root: e.g4}, &walkJob{}
	a.mu.Unlock()
	code, _, raw = e.split(t, body)
	if code != http.StatusConflict || !reflect.DeepEqual(raw["runs"], []any{`the agent's answer in "Why the sync"`}) {
		t.Fatalf("an agent's answer: %d %v", code, raw)
	}
	a.mu.Lock()
	delete(a.running, "c1")
	a.mu.Unlock()

	body["force"] = true
	code, got, _ := e.split(t, body)
	if code != http.StatusOK || !reflect.DeepEqual(got.Notes, []string{"ended the terminals ACME-12-g4"}) {
		t.Fatalf("forced: %d %+v", code, got)
	}
	if tc.hasSession("ACME-12-g4") || !tc.hasSession("elsewhere") {
		t.Errorf("the group's terminal there %v, the other's %v", tc.hasSession("ACME-12-g4"), tc.hasSession("elsewhere"))
	}
}

// A parent whose own space holds no worktree of a repo its ledger pointed into the group keeps its
// entry as it is, which a note says; it is never pointed at the new ticket's worktree.
func TestStackSplitParentWithoutItsWorktree(t *testing.T) {
	e := newSplitEnv(t)
	git(t, filepath.Join(e.src, "api"), "worktree", "remove", filepath.Join(e.space, "api"))
	code, got, _ := e.split(t, map[string]any{"ws": e.space, "group": "G4", "key": "nt-acme12-widget-sync"})
	if code != http.StatusOK || !got.Ledger || !reflect.DeepEqual(got.Notes, []string{"ACME-12's ledger still names " + filepath.Join(e.g4, "api") + " for api"}) {
		t.Fatalf("split: %d %+v", code, got)
	}
	if calls := invocations(t, e.cliLog); slices.ContainsFunc(calls, func(c []string) bool { return c[0] == "repo" && c[1] == "ACME-12" }) {
		t.Errorf("the parent was repointed: %q", calls)
	}
}

// Without a ticket tool the worktrees move and the ledger stays as it is, which a note says.
func TestStackSplitNoTicketTool(t *testing.T) {
	e := newSplitEnv(t)
	e.srv.cfg.TicketCLI = ""
	code, got, _ := e.split(t, map[string]any{"ws": e.g3, "group": "G3", "key": "nt-acme12-token-cache"})
	if code != http.StatusOK || got.Ledger || !reflect.DeepEqual(got.Moved, []string{"api"}) || len(got.Notes) != 1 || !strings.Contains(got.Notes[0], "ticket_cli") {
		t.Fatalf("split: %d %+v", code, got)
	}
	if !worktreeAt(t, filepath.Join(e.src, "api"), filepath.Join(e.spaces, "nt-acme12-token-cache", "api")) || len(invocations(t, e.cliLog)) != 0 {
		t.Error("the worktree did not move, or the ticket tool ran")
	}
}

// A move that fails stops the split there (502): what moved is recorded and reported, the rest stays
// in the group, which keeps its folder.
func TestStackSplitPartialFailure(t *testing.T) {
	e := newSplitEnv(t)
	git(t, filepath.Join(e.src, "web"), "worktree", "lock", filepath.Join(e.g4, "web"))
	code, got, _ := e.split(t, map[string]any{"ws": e.space, "group": "G4", "key": "nt-acme12-widget-sync"})
	target := filepath.Join(e.spaces, "nt-acme12-widget-sync")
	if code != http.StatusBadGateway || !reflect.DeepEqual(got.Moved, []string{"api"}) || !strings.HasPrefix(got.Error, "web did not move: ") ||
		!strings.HasSuffix(got.Error, "; api did") || got.Path != target || !got.Ledger {
		t.Fatalf("split: %d %+v", code, got)
	}
	if !worktreeAt(t, filepath.Join(e.src, "api"), filepath.Join(target, "api")) || !worktreeAt(t, filepath.Join(e.src, "web"), filepath.Join(e.g4, "web")) {
		t.Error("api did not move, or web did")
	}
	if !slices.ContainsFunc(got.Notes, func(n string) bool { return strings.HasPrefix(n, e.g4+" stays, holding ") }) {
		t.Errorf("notes %q", got.Notes)
	}
	want := [][]string{
		{"start", "nt-acme12-widget-sync", "--jira", e.srv.cfg.briefRef("nt-acme12-widget-sync")},
		{"repo", "nt-acme12-widget-sync", "api", "--branch", "me/ACME-12-widget-sync", "--worktree", filepath.Join(target, "api"),
			"--pr", "https://github.com/example/api/pull/250", "--commit", headOf(t, filepath.Join(target, "api"))},
		{"set", "nt-acme12-widget-sync", "notes", "Split off from ACME-12's stack G4"},
		{"set", "nt-acme12-widget-sync", "status", "pr-open"},
		{"repo", "ACME-12", "api", "--worktree", filepath.Join(e.space, "api")},
	}
	if calls := invocations(t, e.cliLog); !reflect.DeepEqual(calls, want) {
		t.Errorf("ticket calls:\n%q\nwant\n%q", calls, want)
	}
	if work := readText(t, filepath.Join(target, "go.work")); !strings.Contains(work, filepath.Join(target, "api")) || !strings.Contains(work, filepath.Join(e.g4, "web")) {
		t.Errorf("go.work:\n%s", work)
	}

	// the first move failing leaves no target behind
	git(t, filepath.Join(e.src, "api"), "worktree", "lock", filepath.Join(e.g3, "api"))
	code, got, _ = e.split(t, map[string]any{"ws": e.space, "group": "G3", "key": "nt-acme12-token-cache"})
	if code != http.StatusBadGateway || len(got.Moved) != 0 || got.Ledger || exists(filepath.Join(e.spaces, "nt-acme12-token-cache")) {
		t.Errorf("nothing moved: %d %+v", code, got)
	}
}

// A new Jira ticket gets its page from jira_rest's site; with create the split makes the issue first,
// taking its key, summary and page.
func TestStackSplitJira(t *testing.T) {
	e := newSplitEnv(t)
	e.srv.cfg.JiraREST = &jiraRESTConfig{Site: "example.atlassian.net", Email: "me@example.com", Keychain: "workbench-jira"}
	code, got, _ := e.split(t, map[string]any{"ws": e.space, "group": "G3", "key": "ACME-30", "title": "Cache tokens"})
	if code != http.StatusOK || !got.Ledger {
		t.Fatalf("split: %d %+v", code, got)
	}
	if calls := invocations(t, e.cliLog); !reflect.DeepEqual(calls[0], []string{"start", "ACME-30", "--title", "Cache tokens", "--jira", "https://example.atlassian.net/browse/ACME-30"}) {
		t.Errorf("start %q", calls[0])
	}

	twg := jiraWriteEnv(t, e.ticketEnv)
	jiraEnvOn(t, e.ticketEnv)
	writeFile(t, filepath.Join(e.root, "space-ACME"), "")
	writeFile(t, filepath.Join(e.root, "next-key"), "ACME-40")
	writeFile(t, filepath.Join(e.spaces, "ACME-40", "api", "README"), "x\n")
	code, _, raw := e.split(t, map[string]any{"ws": e.space, "group": "G4", "create": map[string]any{"project": "ACME", "type": "Task", "summary": "Widget sync"}})
	if code != http.StatusConflict || raw["key"] != "ACME-40" || raw["created"] != true || !reflect.DeepEqual(raw["collisions"], []any{"api"}) {
		t.Errorf("a split refused once its issue was made: %d %v", code, raw)
	}
	writeFile(t, filepath.Join(e.root, "next-key"), "ACME-31")
	code, got, _ = e.split(t, map[string]any{"ws": e.space, "group": "G4", "create": map[string]any{"project": "ACME", "type": "Task", "summary": "Widget sync"}})
	if code != http.StatusOK || got.Key != "ACME-31" || !got.Created || got.Path != filepath.Join(e.spaces, "ACME-31") || !got.Ledger {
		t.Fatalf("split with create: %d %+v", code, got)
	}
	if calls := argsOf(standInCalls(t, twg)); !slices.ContainsFunc(calls, func(c []string) bool { return slices.Contains(c, "--summary=Widget sync") }) {
		t.Errorf("twg calls %q", calls)
	}
	if calls := invocations(t, e.cliLog); !reflect.DeepEqual(calls[len(calls)-6], []string{"start", "ACME-31", "--title", "Widget sync", "--jira", "https://example.atlassian.net/browse/ACME-31"}) {
		t.Errorf("ticket calls %q", calls)
	}
}

// jiraEnvOn has e run twg, without fetching the To Do lane on its own.
func jiraEnvOn(t *testing.T, e *ticketEnv) {
	t.Helper()
	e.srv.cfg.TwgCLI = "twg"
	jiraOpsOf(e.srv).autoFetch = false
}

func TestGoWorkMap(t *testing.T) {
	text := "go 1.25\n\nuse ./a // first\nuse (\n\t\"/g/b c\"\n\t`/g/d`\n\t/x/e\n)\nuse (/g/f)\nreplace x => /g/y\n"
	got, uses := goWorkMap(text, func(p string) string { return strings.Replace(p, "/g/", "/t/", 1) })
	want := "go 1.25\n\nuse ./a // first\nuse (\n\t\"/t/b c\"\n\t/t/d\n\t/x/e\n)\nuse (/t/f)\nreplace x => /g/y\n"
	if got != want || !reflect.DeepEqual(uses, []string{"./a", "/t/b c", "/t/d", "/x/e", "/t/f"}) {
		t.Errorf("got\n%s\nuses %q", got, uses)
	}
	if got := goWorkMerge("go 1.25\nuse /t/a", "/t", []string{"./a", "/t/b"}); got != "go 1.25\nuse /t/a\n\nuse (\n\t/t/b\n)\n" {
		t.Errorf("merge:\n%s", got)
	}
	if got := string(mergeLines([]byte("a 1\nb 2"), []byte("b 2\nc 3\n"))); got != "a 1\nb 2\nc 3\n" {
		t.Errorf("mergeLines %q", got)
	}
}
