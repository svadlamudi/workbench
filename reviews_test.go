//go:build darwin || linux

package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// main.go of DEMO-7's web repo, as its base commit has it and as its branch changed it.
const (
	reviewBaseGo = "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"hi\")\n}\n"
	reviewNewGo  = "package main\n\nimport \"log/slog\"\n\nfunc main() {\n\tslog.Info(\"hi\")\n\tslog.Info(\"bye\")\n}\n"
)

// amendLine is how an approval file tells the agent to fold a repo's changes into its commits: the
// granular repos' fixups squashed without moving the branch's base, the files still under review
// kept aside, and a force push that refuses to drop a commit fetched but never seen.
const amendLine = "amend. Fold these changes into the repo's commit (`git commit --amend`; in a repo with granular commits, fixup commits " +
	"squashed into the commits they belong to with `git rebase --autosquash --autostash $(git merge-base HEAD origin/main)`), then push " +
	"with `git push --force-with-lease --force-if-includes`. This approval is the reviewer's go-ahead for that force push."

// The conversation of DEMO-7's Claude session in the submit tests.
const reviewConv = "7e0b1d0a-0000-4000-8000-000000000007"

// reviewOperations are the review tests' operations, the example profile's: /ticket, whose Review
// rounds the built-in rounds defer to, and /commit and /draft-pr to approve.
var reviewOperations = operationsConfig{Ticket: opValue{Text: "/ticket"}, Approve: opValue{Skills: []string{"/commit", "/draft-pr"}}}

// approvedDemo7 is what DEMO-7's session is told of an approval of everything with no file to read.
const approvedDemo7 = "DEMO-7 has been reviewed and approved. Run /commit DEMO-7, then /draft-pr DEMO-7."

// promptCase is a message a golden of testdata/prompts holds: the case it is, and how it renders.
type promptCase struct {
	what   string
	render func() (string, error)
}

// checkPromptGoldens renders a builder's cases under the example profile and under no profile at all,
// each against its golden: testdata/prompts/<id>.configured.golden and <id>.default.golden.
func checkPromptGoldens(t *testing.T, id string, cases func(c *config) []promptCase) {
	t.Helper()
	for _, setup := range []string{"configured", "default"} {
		c := bareConfig(t)
		if setup == "configured" {
			c = exampleConfig(t)
		}
		var b strings.Builder
		for i, pc := range cases(c) {
			msg, err := pc.render()
			if err != nil {
				t.Fatalf("%s, %s: %v", id, pc.what, err)
			}
			if i > 0 {
				b.WriteString("\n")
			}
			b.WriteString("# " + pc.what + "\n" + msg + "\n")
		}
		checkGolden(t, filepath.Join("prompts", id+"."+setup+".golden"), b.String())
	}
}

// standInReviewTicket plays the ticket CLI: it logs each call's arguments (one per line, then ----)
// and acts out `ticket set KEY status S` on the ledger copy; `ticket set KEY next TEXT` and `ticket
// set KEY review R` are logged.
const standInReviewTicket = `#!/bin/sh
dir=@DIR@ log=@LOG@
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
case "$1 $3" in
"set status") sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json" ;;
"set next" | "set review") ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
echo "$2: $3=$4"
`

// reviewEnv is a server with the review and ticket routes: DEMO-7's ticket workspace, ws/DEMO-7,
// whose web repo changed main.go on its branch, a project of no ticket, proj, the ledger with
// DEMO-7 awaiting review, a stand-in ticket CLI and an empty docs_dir. DEMO-7's round files go to
// docs, the docs folder of its space, which the first of them makes. Its session's operations are
// reviewOperations. Until a test gives the ticket routes terminals of its own, a round they would
// start claude for starts a stand-in that exits.
type reviewEnv struct {
	root, spaces, ws, docs, proj, docsDir, tickets, cliLog string
	srv                                                    *server
	mux                                                    *http.ServeMux
	o                                                      *ticketTool
	rv                                                     *reviews
}

func newReviewEnv(t *testing.T) *reviewEnv {
	t.Helper()
	gitEnv(t)
	editSetReindexDelay(t, time.Hour)
	root := realTempDir(t)
	t.Setenv("XDG_CACHE_HOME", filepath.Join(root, "cache")) // where the terminals write their tmux config
	e := &reviewEnv{root: root, spaces: filepath.Join(root, "ws"), proj: filepath.Join(root, "proj"), docsDir: filepath.Join(root, "docs"),
		tickets: filepath.Join(root, "tickets"), cliLog: filepath.Join(root, "ticket.log")}
	e.ws = filepath.Join(e.spaces, "DEMO-7")
	repo := filepath.Join(e.ws, "web")
	writeFile(t, filepath.Join(repo, "main.go"), reviewBaseGo)
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "add", "-A")
	git(t, repo, "commit", "-q", "-m", "base")
	git(t, repo, "checkout", "-q", "-b", "me/DEMO-7")
	writeFile(t, filepath.Join(repo, "main.go"), reviewNewGo)
	writeFile(t, filepath.Join(e.proj, "notes.md"), "# Notes\n\nfirst\nsecond\n")
	if err := os.MkdirAll(e.docsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.tickets, "DEMO-7.json"), `{"key": "DEMO-7", "title": "Review me", "status": "awaiting-review"}`+"\n")
	cli, twg := filepath.Join(root, "bin", "ticket"), filepath.Join(root, "bin", "twg")
	writeScript(t, cli, standInReviewTicket, "@DIR@", e.tickets, "@LOG@", e.cliLog)
	writeScript(t, twg, "#!/bin/sh\necho 'twg: not in these tests' >&2\nexit 1\n")
	claude := filepath.Join(root, "claude")
	ops := reviewOperations
	e.srv = serverWith(&config{Listen: "127.0.0.1:7878", TicketsDir: e.tickets, SpacesDir: e.spaces, TicketCLI: cli, TwgCLI: twg, DocsDir: e.docsDir,
		SpaceDocsFolder: "ticket-docs", Operations: &ops, TicketCwd: root, TmuxSocket: "cbt-reviews-" + randomHex(4),
		ClaudeSessionsDir: filepath.Join(claude, "sessions"), ClaudeProjectsDir: filepath.Join(claude, "projects")})
	e.srv.cfg.path = filepath.Join(root, "config", "config.json")
	e.docs = filepath.Join(e.ws, e.srv.cfg.spaceDocsFolder())
	e.srv.projects["demo-7"] = newProject(&projectConfig{ID: "demo-7", Name: "DEMO-7", Path: e.ws, Auto: true}, e.srv)
	e.srv.projects["proj"] = newProject(&projectConfig{ID: "proj", Name: "proj", Path: e.proj}, e.srv)
	e.mux = http.NewServeMux()
	e.srv.routes(e.mux, http.NotFoundHandler())
	if ticketToolOf(e.srv) == nil {
		registerLowTickets(e.srv, e.mux)
	}
	e.o = ticketToolOf(e.srv)
	e.o.term.claude = []string{"/bin/sh", "-c", "exit 0"}
	tmux := e.o.term.tmux
	t.Cleanup(func() {
		_ = tmux.command(context.Background(), "kill-server").Run()
		_ = os.Remove(filepath.Join("/tmp", "tmux-"+strconv.Itoa(os.Getuid()), tmux.socket))
	})
	e.o.login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	e.o.env = []string{"PATH=/usr/bin:/bin", "HOME=" + root}
	e.o.srcDir = filepath.Join(root, "src")
	jiraOpsOf(e.srv).autoFetch = false
	e.rv = reviewsOf(e.srv).(*reviews)
	e.rv.stopDispatch() // the tests send the queued rounds themselves (dispatchOnce)
	return e
}

// startReviewTmux returns a tmuxCtl for a private server on socket with the embedded config, killed
// when the test ends; without tmux the test is skipped.
func startReviewTmux(t *testing.T, socket string) *tmuxCtl {
	t.Helper()
	bin := findTmux()
	if bin == "" {
		t.Skip("tmux is not installed")
	}
	dir := t.TempDir()
	conf := filepath.Join(dir, "tmux.conf")
	if err := writeTmuxConf(conf); err != nil {
		t.Fatal(err)
	}
	env := (&config{LoginShell: "/bin/sh"}).tmuxEnvironment(os.Getenv, systemLocaleDirs)
	tc := &tmuxCtl{bin: bin, socket: socket, conf: conf, env: env, dir: dir}
	t.Cleanup(func() {
		_ = tc.command(context.Background(), "kill-server").Run()
		_ = os.Remove(filepath.Join("/tmp", "tmux-"+strconv.Itoa(os.Getuid()), tc.socket))
	})
	return tc
}

// terminals gives the ticket routes a private tmux server, cbt-reviews-<random>, whose claude is a
// stand-in recording its arguments in the file it returns.
func (e *reviewEnv) terminals(t *testing.T) (*tmuxCtl, string) {
	t.Helper()
	return e.terminalsOn(t, startReviewTmux(t, "cbt-reviews-"+randomHex(4)))
}

// terminalsOn is terminals on the private tmux server tc.
func (e *reviewEnv) terminalsOn(t *testing.T, tc *tmuxCtl) (*tmuxCtl, string) {
	t.Helper()
	record := filepath.Join(e.root, "claude-args")
	e.o.term = &terminals{s: e.srv, tmux: tc, shell: testShell(t), host: "test-host",
		claude: []string{"/bin/sh", "-c", `printf '%s\n' "$@" > "$0"; exec sleep 300`, record}}
	e.o.enterDelay = 0
	return tc, record
}

// session starts a claude session working in workspace, the ticket session of ticket when one is
// given, on conversation reviewConv and running argv, and returns its pane's process; 0 once that
// exited.
func (e *reviewEnv) session(t *testing.T, tc *tmuxCtl, name, ticket, workspace string, argv ...string) int {
	t.Helper()
	return e.sessionSized(t, tc, name, ticket, workspace, defaultCols, defaultRows, argv...)
}

// sessionSized is session in a terminal of cols by rows.
func (e *reviewEnv) sessionSized(t *testing.T, tc *tmuxCtl, name, ticket, workspace string, cols, rows int, argv ...string) int {
	t.Helper()
	tags := [][2]string{{"@cb_kind", sessionClaude}, {"@cb_claude_session", reviewConv}, {"@cb_workspace", workspace}, {"@cb_role", adhocRole}}
	if ticket != "" {
		tags = append(tags[:3], [2]string{"@cb_role", ticketRole}, [2]string{"@cb_ticket", ticket})
	}
	if err := tc.newSession(newSessionCmd{name: name, dir: e.root, cols: cols, rows: rows, argv: argv, tags: tags, keepDead: true}); err != nil {
		t.Fatal(err)
	}
	pid, _ := strconv.Atoi(mustTmux(t, tc, "list-panes", "-t", targetPane(name), "-F", "#{pane_pid}"))
	return pid
}

// reader starts a claude session whose program writes the first line typed into it to the file it
// returns, registered in Claude's registry with status.
func (e *reviewEnv) reader(t *testing.T, tc *tmuxCtl, name, ticket, workspace, status string) (pid int, typed string) {
	t.Helper()
	typed = filepath.Join(e.root, name+".typed")
	if pid = e.session(t, tc, name, ticket, workspace, "/bin/sh", "-c", `IFS= read -r line; printf '%s\n' "$line" > "$0"; exec sleep 300`, typed); pid <= 0 {
		t.Fatalf("%s has no process", name)
	}
	e.register(t, pid, status)
	return pid, typed
}

func (e *reviewEnv) register(t *testing.T, pid int, status string) {
	t.Helper()
	writeProc(t, e.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: reviewConv, ProcStart: procStartOf(t, pid),
		Kind: "interactive", Status: status, WaitingFor: map[string]string{claudeWaiting: "permission prompt"}[status]})
}

// typedText waits for a reader to write what was typed into it.
func typedText(t *testing.T, path string) string {
	t.Helper()
	var data []byte
	if !eventually(5*time.Second, func() bool { data, _ = os.ReadFile(path); return len(data) > 0 }) {
		t.Fatalf("nothing was typed into %s", filepath.Base(path))
	}
	return strings.TrimSuffix(string(data), "\n")
}

func (e *reviewEnv) get(t *testing.T, ws string) reviewView {
	t.Helper()
	rec := call(t, e.mux, "GET", "/api/reviews?"+url.Values{"workspace": {ws}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET review: %d %s", rec.Code, rec.Body)
	}
	return decode[reviewView](t, rec)
}

func (e *reviewEnv) comment(t *testing.T, body map[string]any) reviewComment {
	t.Helper()
	rec := call(t, e.mux, "POST", "/api/reviews/comments", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("comment %v: %d %s", body, rec.Code, rec.Body)
	}
	return decode[reviewComment](t, rec)
}

func (e *reviewEnv) update(t *testing.T, body map[string]any) reviewComment {
	t.Helper()
	rec := call(t, e.mux, "POST", "/api/reviews/comments/update", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("update %v: %d %s", body, rec.Code, rec.Body)
	}
	return decode[reviewComment](t, rec)
}

func (e *reviewEnv) submit(t *testing.T, body map[string]any) reviewSent {
	t.Helper()
	rec := call(t, e.mux, "POST", "/api/reviews/submit", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("submit %v: %d %s", body, rec.Code, rec.Body)
	}
	return decode[reviewSent](t, rec)
}

// save writes content over a workspace's file as the editor saves it, through PUT /api/file.
func (e *reviewEnv) save(t *testing.T, project, path, content string) {
	t.Helper()
	base := newFileBase
	if data, err := os.ReadFile(path); err == nil {
		base = contentHash(data)
	}
	if rec := editPut(e.mux, path, base, content, "project", project); rec.Code != http.StatusOK {
		t.Fatalf("save %s: %d %s", path, rec.Code, rec.Body)
	}
}

func commentOf(t *testing.T, v reviewView, id string) reviewComment {
	t.Helper()
	for _, c := range v.Comments {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("no comment %s in %+v", id, v.Comments)
	return reviewComment{}
}

func TestReviewComments(t *testing.T) {
	e := newReviewEnv(t)
	rec := call(t, e.mux, "GET", "/api/reviews?"+url.Values{"workspace": {e.ws}}.Encode(), nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"comments":[],"rounds":[],"edited":[]`) {
		t.Fatalf("a workspace without a review: %d %s", rec.Code, rec.Body)
	}
	if v := e.get(t, e.ws); v.Workspace != e.ws || v.Key != "DEMO-7" || v.Round != 1 {
		t.Errorf("view = %+v", v)
	}
	if _, err := os.Stat(e.rv.dir); !os.IsNotExist(err) {
		t.Errorf("a GET kept a review: %v", err)
	}

	// Without an anchor, the comment takes its lines' text from the file.
	c := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 7,
		"hunk": "@@ -5,3 +5,4 @@\tfunc main() {\nmore", "body": "  Log the result.\r\n\r\nWith slog.  "})
	if c.Status != reviewDraft || c.Round != 0 || c.Anchor != "\tslog.Info(\"hi\")\n\tslog.Info(\"bye\")" || c.Body != "Log the result.\n\nWith slog." ||
		c.Hunk != "@@ -5,3 +5,4 @@ func main() {" || c.File != "web/main.go" || len(c.ID) != 8 || c.Created.IsZero() {
		t.Errorf("new comment = %+v", c)
	}
	// An absolute path inside the workspace is kept relative; a long anchor keeps the lines that fit.
	long := "first line\n" + strings.Repeat("x", reviewMaxAnchor) + "\nthird\n"
	c2 := e.comment(t, map[string]any{"workspace": e.ws, "file": filepath.Join(e.ws, "web", "main.go"), "side": "old", "start": 6, "end": 8,
		"anchor": long, "body": "Why?"})
	if c2.File != "web/main.go" || c2.Anchor != "first line" || c2.Side != sideOld {
		t.Errorf("clipped comment: file %q, anchor %q", c2.File, c2.Anchor)
	}

	c = e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "body": "Log the result with slog."})
	if c.Body != "Log the result with slog." || c.Start != 6 || c.Status != reviewDraft {
		t.Errorf("edited = %+v", c)
	}
	if c = e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "status": "resolved"}); c.Status != reviewResolved {
		t.Errorf("resolved = %+v", c)
	}
	if c = e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "status": "open"}); c.Status != reviewDraft {
		t.Errorf("reopened = %+v", c)
	}
	// Moved without an anchor, it takes its new lines' text.
	if c = e.update(t, map[string]any{"workspace": e.ws, "id": c.ID, "start": 5, "end": 5}); c.Start != 5 || c.End != 5 || c.Anchor != "func main() {" {
		t.Errorf("moved = %+v", c)
	}

	v := e.get(t, e.ws)
	if len(v.Comments) != 2 || v.Comments[0].ID != c.ID || v.Comments[1].ID != c2.ID {
		t.Errorf("comments in the order of their sides and lines: %+v", v.Comments)
	}
	if rec := call(t, e.mux, "POST", "/api/reviews/comments/delete", map[string]any{"workspace": e.ws, "id": c2.ID}); rec.Code != http.StatusOK ||
		strings.TrimSpace(rec.Body.String()) != `{"ok":true}` {
		t.Errorf("delete: %d %s", rec.Code, rec.Body)
	}
	for _, route := range []string{"/api/reviews/comments/delete", "/api/reviews/comments/update"} {
		if rec := call(t, e.mux, "POST", route, map[string]any{"workspace": e.ws, "id": c2.ID}); rec.Code != http.StatusNotFound {
			t.Errorf("%s of a comment gone: %d %s", route, rec.Code, rec.Body)
		}
	}
	if v := e.get(t, e.ws); len(v.Comments) != 1 || v.Comments[0].ID != c.ID {
		t.Errorf("after the delete: %+v", v.Comments)
	}
}

func TestReviewCommentsRefuseBadRequests(t *testing.T) {
	e := newReviewEnv(t)
	outside := filepath.Join(e.root, "outside")
	writeFile(t, filepath.Join(outside, "secret.go"), "package secret\n")
	if err := os.Symlink(outside, filepath.Join(e.ws, "web", "link")); err != nil {
		t.Fatal(err)
	}
	ok := map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 1, "end": 1, "body": "x"}
	with := func(k string, v any) map[string]any {
		m := map[string]any{}
		for k, v := range ok {
			m[k] = v
		}
		if v == nil {
			delete(m, k)
		} else {
			m[k] = v
		}
		return m
	}
	for _, tc := range []struct {
		name string
		body map[string]any
	}{
		{"relative workspace", with("workspace", "ws/DEMO-7")},
		{"unknown workspace", with("workspace", outside)},
		{"no workspace", with("workspace", nil)},
		{"file outside", with("file", "../../outside/secret.go")},
		{"absolute file outside", with("file", filepath.Join(outside, "secret.go"))},
		{"the workspace itself", with("file", ".")},
		{"in .git", with("file", "web/.git/config")},
		{"through a symlink out", with("file", "web/link/secret.go")},
		{"control character", with("file", "web/a\nb.go")},
		{"no file", with("file", nil)},
		{"bad side", with("side", "both")},
		{"line 0", with("start", 0)},
		{"end before start", with("end", 0)},
		{"no start", with("start", nil)},
		{"empty body", with("body", " \n ")},
		{"no body", with("body", nil)},
		{"long body", with("body", strings.Repeat("b", reviewMaxBody+1))},
		{"lines the file lacks", with("start", 40)},
		{"a line too long to keep", with("anchor", strings.Repeat("y", reviewMaxAnchor+1))},
	} {
		body := tc.body
		if tc.name == "lines the file lacks" {
			body = with("end", 41)
			body["start"] = 40
		}
		if rec := call(t, e.mux, "POST", "/api/reviews/comments", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", tc.name, rec.Code, rec.Body)
		}
	}
	req := httptest.NewRequest("POST", "/api/reviews/comments", strings.NewReader("{"))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("bad JSON: %d", rec.Code)
	}
	if rec := call(t, e.mux, "GET", "/api/reviews?"+url.Values{"workspace": {e.ws}, "base": {"-x"}}.Encode(), nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a base like an option: %d", rec.Code)
	}
	if rec := call(t, e.mux, "POST", "/api/reviews/comments/update", map[string]any{"workspace": e.ws, "id": "nope", "status": "resolved"}); rec.Code != http.StatusNotFound {
		t.Errorf("update of no comment: %d", rec.Code)
	}
	c := e.comment(t, ok)
	if rec := call(t, e.mux, "POST", "/api/reviews/comments/update", map[string]any{"workspace": e.ws, "id": c.ID, "status": "done"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad status: %d", rec.Code)
	}
	if v := e.get(t, e.ws); len(v.Comments) != 1 {
		t.Errorf("comments = %+v", v.Comments)
	}
}

func TestReviewCommentsCap(t *testing.T) {
	e := newReviewEnv(t)
	e.rv.maxComments = 2
	add := func(line int) *httptest.ResponseRecorder {
		return call(t, e.mux, "POST", "/api/reviews/comments", map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new",
			"start": line, "end": line, "body": "note " + strconv.Itoa(line)})
	}
	first := decode[reviewComment](t, add(1))
	add(3)
	if rec := add(4); rec.Code != http.StatusConflict {
		t.Fatalf("a comment beyond the cap: %d %s", rec.Code, rec.Body)
	}
	e.update(t, map[string]any{"workspace": e.proj, "id": first.ID, "status": "resolved"})
	if rec := add(4); rec.Code != http.StatusOK {
		t.Fatalf("a comment in place of a resolved one: %d %s", rec.Code, rec.Body)
	}
	v := e.get(t, e.proj)
	var lines []int
	for _, c := range v.Comments {
		lines = append(lines, c.Start)
	}
	if !slices.Equal(lines, []int{3, 4}) {
		t.Errorf("kept the comments on lines %v", lines)
	}
}

func TestReviewReanchor(t *testing.T) {
	e := newReviewEnv(t)
	notes := filepath.Join(e.proj, "notes.md")
	writeFile(t, notes, "alpha\nbeta\ngamma\ndelta\n\tepsilon\nzeta\n")
	add := func(start, end int) reviewComment {
		return e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": start, "end": end, "body": "on " + strconv.Itoa(start)})
	}
	moved, spaced, gone, resolved, kept := add(2, 3), add(5, 5), add(4, 4), add(1, 1), add(6, 6)
	e.update(t, map[string]any{"workspace": e.proj, "id": resolved.ID, "status": "resolved"})
	writeFile(t, filepath.Join(e.proj, "gone.md"), "one\ntwo\n")
	deleted := e.comment(t, map[string]any{"workspace": e.proj, "file": "gone.md", "side": "new", "start": 2, "end": 2, "body": "two?"})
	if err := os.Remove(filepath.Join(e.proj, "gone.md")); err != nil {
		t.Fatal(err)
	}

	writeFile(t, notes, "intro\nmore\nbeta\ngamma\n  epsilon\nzeta\n")
	v := e.get(t, e.proj)
	for _, tc := range []struct {
		c                  reviewComment
		start, end         int
		anchor, status, of string
	}{
		{moved, 3, 4, "beta\ngamma", reviewDraft, "moved down two lines"},
		{spaced, 5, 5, "  epsilon", reviewDraft, "found but for its indentation"},
		{gone, 4, 4, "delta", reviewOutdated, "its line deleted"},
		{resolved, 1, 1, "alpha", reviewResolved, "resolved, its line deleted"},
		{kept, 6, 6, "zeta", reviewDraft, "where it was"},
		{deleted, 2, 2, "two", reviewOutdated, "its file deleted"},
	} {
		got := commentOf(t, v, tc.c.ID)
		if got.Start != tc.start || got.End != tc.end || got.Anchor != tc.anchor || got.Status != tc.status {
			t.Errorf("%s: lines %d-%d %q %s, want %d-%d %q %s", tc.of, got.Start, got.End, got.Anchor, got.Status, tc.start, tc.end, tc.anchor, tc.status)
		}
	}
	// What a GET found is kept.
	if c := commentOf(t, newReviews(e.srv).view(e.proj), moved.ID); c.Start != 3 {
		t.Errorf("kept on line %d", c.Start)
	}

	// An outdated comment whose text comes back near its place is open again.
	writeFile(t, notes, "intro\ndelta\nbeta\ngamma\n  epsilon\nzeta\n")
	if c := commentOf(t, e.get(t, e.proj), gone.ID); c.Status != reviewDraft || c.Start != 2 {
		t.Errorf("back again: %+v", c)
	}

	// Text is looked for reviewReach lines above and below its place, no further.
	filler := strings.Repeat("filler\n", 2)
	writeFile(t, notes, filler+"target\n")
	near, far := add(3, 3), add(3, 3)
	writeFile(t, notes, filler+strings.Repeat("pad\n", reviewReach)+"target\n")
	if c := commentOf(t, e.get(t, e.proj), near.ID); c.Start != 3+reviewReach || c.Status != reviewDraft {
		t.Errorf("%d lines down: %+v", reviewReach, c)
	}
	e.update(t, map[string]any{"workspace": e.proj, "id": far.ID, "start": 3, "end": 3, "anchor": "target"})
	writeFile(t, notes, filler+strings.Repeat("pad\n", reviewReach+1)+"target\n")
	if c := commentOf(t, e.get(t, e.proj), far.ID); c.Status != reviewOutdated {
		t.Errorf("%d lines down: %+v", reviewReach+1, c)
	}
}

// The old side is the version of the commit the workspace's changes are against.
func TestReviewReanchorOldSide(t *testing.T) {
	e := newReviewEnv(t)
	old := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "old", "start": 6, "end": 6, "body": "Was Println."})
	if old.Anchor != "\tfmt.Println(\"hi\")" {
		t.Fatalf("anchor from the base version: %q", old.Anchor)
	}
	wrong := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "old", "start": 3, "end": 3, "anchor": "import \"log/slog\"", "body": "?"})
	v := e.get(t, e.ws)
	if c := commentOf(t, v, old.ID); c.Status != reviewDraft || c.Start != 6 {
		t.Errorf("on the base version: %+v", c)
	}
	if c := commentOf(t, v, wrong.ID); c.Status != reviewOutdated {
		t.Errorf("text the base version lacks: %+v", c)
	}
}

func TestReviewEditsRecorded(t *testing.T) {
	e := newReviewEnv(t)
	main := filepath.Join(e.ws, "web", "main.go")
	e.save(t, "demo-7", main, reviewNewGo+"// more\n")
	e.save(t, "demo-7", main, reviewNewGo+"// more still\n")
	e.save(t, "demo-7", filepath.Join(e.ws, "web", "util.go"), "package main\n")
	if v := e.get(t, e.ws); !slices.Equal(v.Edited, []string{"web/main.go", "web/util.go"}) {
		t.Errorf("edited in the ticket workspace: %q", v.Edited)
	}

	// Another workspace keeps the reviewer's edits once it has a review.
	notes := filepath.Join(e.proj, "notes.md")
	e.save(t, "proj", notes, "# Notes\n\nfirst\nsecond\nthird\n")
	if v := e.get(t, e.proj); len(v.Edited) != 0 {
		t.Errorf("edited without a review: %q", v.Edited)
	}
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why first?"})
	e.save(t, "proj", notes, "# Notes\n\nfirst\nsecond\nthird\nfourth\n")
	if v := e.get(t, e.proj); !slices.Equal(v.Edited, []string{"notes.md"}) {
		t.Errorf("edited in a review: %q", v.Edited)
	}
}

func TestReviewFeedbackMarkdown(t *testing.T) {
	doc := feedbackDoc{Round: 2, Title: "DEMO-7", Workspace: "/home/me/code/spaces/DEMO-7",
		Summary: "Close, but the error paths need work.\n\n# Overall\nKeep the API as it is.",
		Open: []reviewComment{
			{File: "web/main.go", Side: sideNew, Start: 3, End: 4, Anchor: "func main() {\n\tfmt.Println(\"hi\")", Body: "Use slog here, as the rest of the package does.", Round: 2},
			{File: "web/web/app.js", Side: sideNew, Start: 10, End: 10, Anchor: "const x = `a ``` b`;", Body: "## Why a template?\nPlain quotes do.", Round: 1},
			{File: "api/handler.go", Side: sideOld, Start: 7, End: 8, Anchor: "if err != nil {\n\treturn nil", Body: "This check is gone now; was that on purpose?", Round: 2},
		},
		Outdated: []reviewComment{{File: "web/old.go", Side: sideNew, Start: 5, End: 5, Anchor: "var legacy = true", Body: "Drop this flag.", Round: 1}},
		Edited:   []string{"web/main.go", "web/web/app.css"},
	}
	if got, want := feedbackMarkdown(doc), readText(t, filepath.Join("testdata", "reviews", "feedback.md")); got != want {
		t.Errorf("feedback:\n%s\nwant:\n%s", got, want)
	}
	if got := feedbackMarkdown(feedbackDoc{Round: 1, Title: "proj", Workspace: "/p", Summary: "Only this."}); got != "# Review feedback, round 1 — proj\n\nWorkspace: `/p`; the paths below are relative to it.\n\nOnly this.\n" {
		t.Errorf("a summary alone:\n%s", got)
	}
}

func TestReviewSubmitChangesTyped(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.terminals(t)
	_, typed := e.reader(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	c := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 7, "body": "Log once."})
	old := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "old", "start": 6, "end": 6, "body": "Keep Println?"})
	e.update(t, map[string]any{"workspace": e.ws, "id": old.ID, "status": "resolved"})
	e.save(t, "demo-7", filepath.Join(e.ws, "web", "main.go"), reviewNewGo+"// reviewed\n")

	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "One thing.", "cols": 100, "rows": 30})
	path := filepath.Join(e.docs, "DEMO-7-feedback-1.md")
	want := reviewSent{OK: true, Round: 1, Feedback: path, Delivered: submitTyped, Session: "DEMO-7-claude", Status: "implementing",
		Prompt: "DEMO-7 review feedback, round 1: read " + path + " and address every comment (research, implement, QA as /ticket does), " +
			"keep the reviewer's own edits, then update the hand-off with a \"Review round 1\" section answering each comment and set the ticket awaiting-review again."}
	if !reflect.DeepEqual(res, want) {
		t.Fatalf("submit = %+v\nwant %+v", res, want)
	}
	if got := typedText(t, typed); got != want.Prompt {
		t.Errorf("claude got %q", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing", "set DEMO-7 next address review round 1"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	md := readText(t, path)
	for _, s := range []string{"# Review feedback, round 1 — DEMO-7\n", "Workspace: `" + e.ws + "`", "One thing.", "### web/main.go:6-7\n",
		"```go\n\tslog.Info(\"hi\")\n\tslog.Info(\"bye\")\n```\n\nLog once.", "## Reviewer edits", "- web/main.go\n"} {
		if !strings.Contains(md, s) {
			t.Errorf("the feedback lacks %q:\n%s", s, md)
		}
	}
	if strings.Contains(md, "Keep Println?") {
		t.Errorf("the feedback has a resolved comment:\n%s", md)
	}

	v := e.get(t, e.ws)
	if got := commentOf(t, v, c.ID); got.Status != reviewSubmitted || got.Round != 1 {
		t.Errorf("the comment sent: %+v", got)
	}
	if v.Round != 2 || len(v.Edited) != 0 || len(v.Rounds) != 1 {
		t.Fatalf("after the round: %+v", v)
	}
	if r := v.Rounds[0]; r.N != 1 || r.Verdict != verdictChanges || r.Summary != "One thing." || !slices.Equal(r.Comments, []string{c.ID}) ||
		r.Feedback != path || r.Delivered != submitTyped || r.Submitted.IsZero() {
		t.Errorf("round = %+v", r)
	}

	// The round keeps the code as it went out, and what changed after it reads against the work tree.
	if snap := v.Rounds[0].Snapshots["web"]; snap == "" || gitOut(t, filepath.Join(e.ws, "web"), "show", snap+":main.go") != strings.TrimSpace(reviewNewGo+"// reviewed\n") {
		t.Fatalf("round 1's snapshots: %v", v.Rounds[0].Snapshots)
	}
	writeFile(t, filepath.Join(e.ws, "web", "main.go"), reviewNewGo)
	changes := decode[roundChanges](t, call(t, e.mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.ws}, "from": {"1"}, "to": {"now"}}.Encode(), nil))
	if changes.From != 1 || changes.To != 0 || len(changes.Repos) != 1 || changes.Repos[0].Repo != "web" || len(changes.Repos[0].Files) != 1 ||
		changes.Repos[0].Files[0].Rel != "web/main.go" || changes.Repos[0].Files[0].Dels != 1 {
		t.Errorf("round 1's changes: %+v", changes)
	}
	if rec := call(t, e.mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.ws}, "from": {"9"}}.Encode(), nil); rec.Code != http.StatusNotFound {
		t.Errorf("a round that is not there answers %d", rec.Code)
	}
	if rec := call(t, e.mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.ws}}.Encode(), nil); rec.Code != http.StatusBadRequest {
		t.Errorf("the base to now answers %d", rec.Code)
	}
	// round 1 from the base: the reviewed file as round 1 had it, against the branch it forked from
	base := decode[roundChanges](t, call(t, e.mux, "GET", "/api/reviews/rounds/changes?"+url.Values{"workspace": {e.ws}, "from": {"base"}, "to": {"1"}}.Encode(), nil))
	if len(base.Repos) != 1 || base.Repos[0].Error != "" || len(base.Repos[0].Files) != 1 || base.Repos[0].Files[0].Rel != "web/main.go" {
		t.Errorf("round 1 from the base: %+v", base)
	}
	// the file as round 1 had it, and as the base has it, read as GET /api/file/base answers
	file := func(round string) fileBaseResp {
		return decode[fileBaseResp](t, call(t, e.mux, "GET", "/api/reviews/rounds/file?"+url.Values{"workspace": {e.ws}, "round": {round}, "path": {filepath.Join(e.ws, "web", "main.go")}}.Encode(), nil))
	}
	if f := file("1"); !f.Exists || f.Content != reviewNewGo+"// reviewed\n" || f.Label != "Round 1" || !f.Working || f.Repo == nil || *f.Repo != "web" {
		t.Errorf("main.go at round 1: %+v", f)
	}
	if f := file("base"); !f.Exists || f.Content != reviewBaseGo || f.Label != "Base" {
		t.Errorf("main.go at the base: %+v", f)
	}
	if rec := call(t, e.mux, "GET", "/api/reviews/rounds/file?"+url.Values{"workspace": {e.ws}, "round": {"1"}, "path": {"/etc/passwd"}}.Encode(), nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a file outside the workspace answers %d", rec.Code)
	}
	if refs := v.Rounds[0].SnapRefs; len(refs) != 1 || !strings.HasPrefix(refs[0].Ref, roundRefPrefix) || !filepath.IsAbs(refs[0].Git) {
		t.Errorf("round 1's snapshot refs: %+v", refs)
	}
	if _, err := os.Stat(roundCacheFile(e.rv.roundCache(e.ws), 1, 0, "web")); err != nil {
		t.Errorf("round 1's changes are not cached: %v", err)
	}

	// The board sums the review up on the ticket's card.
	rec := call(t, e.mux, "GET", "/api/dashboard?days=3650", nil)
	board := decode[struct {
		Tickets []*dashTicket `json:"tickets"`
	}](t, rec)
	var card *dashTicket
	for _, tk := range board.Tickets {
		if tk.Key == "DEMO-7" {
			card = tk
		}
	}
	if card == nil || card.Status != "implementing" || card.Review == nil ||
		!reflect.DeepEqual(*card.Review, reviewSummary{Round: 2, Open: 1, Verdict: verdictChanges, Submitted: rfc3339(v.Rounds[0].Submitted)}) {
		t.Errorf("the card: %+v, review %+v", card, card.Review)
	}

	// A clean forgets the review, and with it the refs keeping its snapshots and its cache of changes.
	repo := filepath.Join(e.ws, "web")
	out := ticketOpsOf(e.srv).endReview(ticketEnds{key: "DEMO-7", space: e.ws}, nil)
	if len(out) != 1 || !strings.HasSuffix(out[0].Note, "; 1 code snapshot of its rounds deleted") {
		t.Errorf("the clean's review: %+v", out)
	}
	if refs := gitOut(t, repo, "for-each-ref", "--format=%(refname)", strings.TrimSuffix(roundRefPrefix, "/")); refs != "" {
		t.Errorf("snapshot refs left: %q", refs)
	}
	if _, err := os.Stat(e.rv.roundCache(e.ws)); !os.IsNotExist(err) {
		t.Errorf("the cache of changes is left: %v", err)
	}
}

// Without a ticket tool a round that reaches a ledger ticket's session, and an approval, go out as
// ever and change nothing in the ledger: no tool runs, and none fails.
func TestReviewRoundsWithoutATicketTool(t *testing.T) {
	e := newReviewEnv(t)
	e.srv.cfg.TicketCLI = ""
	clock := e.clock()
	tc, _ := e.terminals(t)
	_, typed := e.reader(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 7, "body": "Log once."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "cols": 100, "rows": 30})
	if !res.OK || res.Delivered != submitTyped || res.Status != "" || res.Output != "" || typedText(t, typed) != res.Prompt {
		t.Errorf("a round: %+v", res)
	}
	clock.add(e.rv.quiet + time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "cols": 100, "rows": 30})
	if !res.OK || res.Delivered != submitTyped || res.Status != "" || res.Output != "" || res.Prompt != approvedDemo7 {
		t.Errorf("an approval: %+v", res)
	}
	if _, err := os.Stat(e.cliLog); !os.IsNotExist(err) {
		t.Errorf("the ticket tool ran: %q", joined(invocations(t, e.cliLog)))
	}
}

func TestReviewSubmitConflictThenAgain(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.terminals(t)
	pid, typed := e.reader(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})

	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "Please look."})
	path := filepath.Join(e.docs, "DEMO-7-feedback-1.md")
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "busy" || res.Conflict.Name != "DEMO-7-claude" || res.Delivered != deliveredNone ||
		res.Round != 1 || res.Feedback != path || !strings.Contains(res.Prompt, path) || res.Status != "" || res.Session != "DEMO-7-claude" {
		t.Fatalf("a busy session: %+v", res)
	}
	if _, err := os.Stat(path); err != nil {
		t.Errorf("the feedback to paste: %v", err)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket changed although nothing was sent: %q", joined(calls))
	}
	if v := e.get(t, e.ws); v.Round != 2 || len(v.Rounds) != 1 || v.Rounds[0].Delivered != "" || v.Rounds[0].QueuedAt.IsZero() || v.Rounds[0].Attempts != 0 {
		t.Errorf("the round waiting to be sent: %+v", v)
	}
	e.register(t, pid, claudeWaiting)
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "Please look."}); res.Conflict == nil || res.Conflict.Reason != "waiting" ||
		res.Conflict.Detail != "permission prompt" || res.Round != 1 || !res.Queued {
		t.Errorf("a waiting session: %+v", res)
	}

	// Sent again with nothing new (the retry repeats the summary), the same round goes out.
	e.register(t, pid, claudeIdle)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "Please look."})
	if !res.OK || res.Round != 1 || res.Feedback != path || res.Delivered != submitTyped || res.Status != "implementing" {
		t.Fatalf("sent again: %+v", res)
	}
	if got := typedText(t, typed); got != res.Prompt {
		t.Errorf("claude got %q", got)
	}
	if _, err := os.Stat(filepath.Join(e.docs, "DEMO-7-feedback-2.md")); !os.IsNotExist(err) {
		t.Errorf("a second round was written: %v", err)
	}
	if v := e.get(t, e.ws); v.Round != 2 || len(v.Rounds) != 1 || v.Rounds[0].Delivered != submitTyped {
		t.Errorf("the round sent: %+v", v)
	}
}

func TestReviewSubmitResumes(t *testing.T) {
	e := newReviewEnv(t)
	tc, record := e.terminals(t)
	conv := filepath.Join(e.root, "conv")
	writeFile(t, filepath.Join(e.srv.cfg.ClaudeProjectsDir, "-conv", reviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+reviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	e.session(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "/bin/sh", "-c", "exit 0")
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("DEMO-7-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if !res.OK || res.Delivered != submitResumed || res.Session != "DEMO-7-claude" {
		t.Fatalf("a dead session: %+v", res)
	}
	var args []string
	if !eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(record)
		args = strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
		return len(data) > 0
	}) {
		t.Fatal("claude did not start")
	}
	if !slices.Equal(args, []string{"--resume", reviewConv, "-n", "DEMO-7-claude", "--settings", inProcessTeammates, res.Prompt}) {
		t.Errorf("claude ran with %q", args)
	}
}

// A ticket without a conversation to resume gets a new one; with one, never.
func TestReviewSubmitStartsWithoutAConversation(t *testing.T) {
	e := newReviewEnv(t)
	tc, record := e.terminals(t)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if !res.OK || res.Delivered != submitStarted || res.Session == "" {
		t.Fatalf("no conversation: %+v", res)
	}
	if ticket := mustTmux(t, tc, "display-message", "-p", "-t", targetPane(res.Session), "#{@cb_ticket}"); ticket != "DEMO-7" {
		t.Errorf("the new session's ticket: %q", ticket)
	}
	var data []byte
	if !eventually(5*time.Second, func() bool { data, _ = os.ReadFile(record); return len(data) > 0 }) {
		t.Fatal("claude did not start")
	}
	if args := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n"); len(args) != 7 || args[0] != "--session-id" || args[6] != res.Prompt {
		t.Errorf("claude ran with %q", args)
	}
}

// An approval is recorded as it is submitted, resolving every comment, and queued while the session
// cannot take it; Send Now then tells the session as POST /api/tickets/submit does, and the ticket
// is pr-open.
func TestReviewSubmitApprove(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.terminals(t)
	pid, typed := e.reader(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	draft := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Fine."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve"}); res.OK || !res.Queued || res.Conflict == nil ||
		res.Conflict.Reason != "busy" || res.Round != 1 || res.Feedback != "" || res.Prompt != approvedDemo7 || res.Session != "DEMO-7-claude" {
		t.Fatalf("approving to a busy session: %+v", res)
	}
	v := e.get(t, e.ws)
	if len(v.Rounds) != 1 || v.Rounds[0].Verdict != verdictApproved || v.Rounds[0].Delivered != "" || v.Rounds[0].QueuedAt.IsZero() ||
		v.Rounds[0].Prompt != approvedDemo7 || commentOf(t, v, draft.ID).Status != reviewResolved {
		t.Errorf("the approval waiting to be sent: %+v", v)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket changed although nothing was sent: %q", joined(calls))
	}
	if _, err := os.Stat(filepath.Join(e.docs, "DEMO-7-approval-1.md")); !os.IsNotExist(err) {
		t.Errorf("an approval of everything with nothing more to say wrote a file: %v", err)
	}

	e.register(t, pid, claudeIdle)
	code, res := e.deliver(t, map[string]any{"workspace": e.ws})
	want := reviewSent{OK: true, Round: 1, Delivered: submitTyped, Session: "DEMO-7-claude", Prompt: approvedDemo7, Status: "pr-open"}
	if code != http.StatusOK || !reflect.DeepEqual(res, want) {
		t.Fatalf("Send Now = %d %+v\nwant %+v", code, res, want)
	}
	if got := typedText(t, typed); got != approvedDemo7 {
		t.Errorf("claude got %q", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	v = e.get(t, e.ws)
	if v.Round != 2 || len(v.Rounds) != 1 || v.Rounds[0].Verdict != verdictApproved || v.Rounds[0].Feedback != "" || v.Rounds[0].Scope != nil ||
		!slices.Equal(v.Rounds[0].Comments, []string{draft.ID}) || v.Rounds[0].Delivered != submitTyped {
		t.Errorf("after the approval: %+v", v)
	}
	if s := e.rv.summary(e.ws); s == nil || !reflect.DeepEqual(*s, reviewSummary{Round: 2, Verdict: verdictApproved, Submitted: rfc3339(v.Rounds[0].Submitted)}) {
		t.Errorf("summary = %+v", s)
	}
}

// An approval of part of the work resolves the comments of its files and drops the reviewer's edits
// of them, keeps the updates of the repos it covers, and tells the session in its approval file to
// commit those files alone; once it went out the ticket is implementing, its review partial. The
// next one names nothing still being reviewed when the two cover every changed file.
func TestReviewApprovePart(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	e.workerRepo(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	web := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	worker := e.comment(t, map[string]any{"workspace": e.ws, "file": "worker/api.go", "side": "new", "start": 3, "end": 3, "body": "Serve what?"})
	e.save(t, "demo-7", filepath.Join(e.ws, "web", "main.go"), reviewNewGo+"// reviewed\n")
	e.save(t, "demo-7", filepath.Join(e.ws, "worker", "store.go"), "package worker\n\nfunc Store() { keep(); flush() }\n")

	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "summary": "# Web\nGood to go.",
		"scope": map[string]any{"repos": []string{"web"}}, "updates": map[string]string{"web": "amend", "worker": "follow-up", "": "amend"}})
	path := filepath.Join(e.docs, "DEMO-7-approval-1.md")
	want := "DEMO-7 has been approved in part, round 1 (covers web): read " + path + ", then run /commit DEMO-7 and " +
		"/draft-pr DEMO-7 for what it covers only, as /ticket's Review rounds say."
	if !res.OK || res.Round != 1 || res.Feedback != path || res.Delivered != submitTyped || res.Queued || res.Prompt != want || res.Status != "implementing" {
		t.Fatalf("approving web = %+v\nwant the prompt %q", res, want)
	}
	if got := typedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q", got[0])
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing",
		"set DEMO-7 next commit and open draft PRs for round 1 (covers web)", "set DEMO-7 review partial"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	wantMD := "# DEMO-7 approval, round 1\n\n" +
		"Approved in part: web (2 files).  \nStill being reviewed: worker (2 files).\n\n" +
		"## Files\n\nCommit these files only; leave every other change uncommitted:\n- web/extra.go\n- web/main.go\n\n" +
		"## Commits already on the branch\n\n- web: " + amendLine + "\n\n" +
		"## Summary\n\n### Web\nGood to go.\n"
	if md := readText(t, path); md != wantMD {
		t.Errorf("the approval file:\n%s\nwant:\n%s", md, wantMD)
	}
	v := e.get(t, e.ws)
	if c := commentOf(t, v, web.ID); c.Status != reviewResolved {
		t.Errorf("web's comment: %+v", c)
	}
	if c := commentOf(t, v, worker.ID); c.Status != reviewDraft {
		t.Errorf("worker's comment stays a draft: %+v", c)
	}
	if !slices.Equal(v.Edited, []string{"worker/store.go"}) {
		t.Errorf("the edits left for a later round: %q", v.Edited)
	}
	if r := roundOf(t, v, 1); r.Verdict != verdictApproved || !reflect.DeepEqual(r.Scope, &reviewScope{Repos: []string{"web"}}) ||
		!reflect.DeepEqual(r.Updates, map[string]string{"web": updateAmend}) || !slices.Equal(r.Comments, []string{web.ID}) ||
		r.Feedback != path || r.Prompt != want || r.Delivered != submitTyped || r.Summary != "# Web\nGood to go." || v.Round != 2 {
		t.Errorf("round 1 = %+v, drafting round %d", r, v.Round)
	}
	board := decode[struct {
		Tickets []*dashTicket `json:"tickets"`
	}](t, call(t, e.mux, "GET", "/api/dashboard?days=3650", nil))
	for _, tk := range board.Tickets {
		if tk.Key == "DEMO-7" && (tk.Review == nil || !tk.Review.Partial || tk.Review.Verdict != verdictApproved) {
			t.Errorf("the card's review: %+v", tk.Review)
		}
	}

	// The picked file's repo keeps its update; worker's other file stays out of the commit.
	clock.add(31 * time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"files": []string{"worker/api.go"}},
		"updates": map[string]string{"web": "amend", "worker": "follow-up"}})
	path = filepath.Join(e.docs, "DEMO-7-approval-2.md")
	if !res.OK || res.Round != 2 || res.Feedback != path ||
		!strings.HasPrefix(res.Prompt, "DEMO-7 has been approved in part, round 2 (covers worker/api.go): read "+path+", then run ") {
		t.Fatalf("approving worker/api.go = %+v", res)
	}
	wantMD = "# DEMO-7 approval, round 2\n\n" +
		"Approved in part: worker/api.go.  \nStill being reviewed: worker (1 file).\n\n" +
		"## Files\n\nCommit these files only; leave every other change uncommitted:\n- worker/api.go\n\n" +
		"## Commits already on the branch\n\n- worker: follow-up. Add new commits on top and push normally; no force push.\n"
	if md := readText(t, path); md != wantMD {
		t.Errorf("the second approval file:\n%s\nwant:\n%s", md, wantMD)
	}
	v = e.get(t, e.ws)
	if r := roundOf(t, v, 2); !reflect.DeepEqual(r.Updates, map[string]string{"worker": updateFollowUp}) || !slices.Equal(r.Comments, []string{worker.ID}) {
		t.Errorf("round 2 = %+v", r)
	}
	if !slices.Equal(v.Edited, []string{"worker/store.go"}) {
		t.Errorf("an edit the approval does not cover went: %q", v.Edited)
	}

	// With worker's other file approved too, nothing is left being reviewed.
	clock.add(31 * time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"files": []string{"worker/store.go"}},
		"updates": map[string]string{"web": "amend"}})
	md := readText(t, filepath.Join(e.docs, "DEMO-7-approval-3.md"))
	if !res.OK || res.Round != 3 || md != "# DEMO-7 approval, round 3\n\nApproved in part: worker/store.go.\n\n"+
		"## Files\n\nCommit these files only; leave every other change uncommitted:\n- worker/store.go\n" {
		t.Errorf("approving the last file = %+v, its file:\n%s", res, md)
	}
	if r := roundOf(t, e.get(t, e.ws), 3); r.Updates != nil {
		t.Errorf("round 3 kept the update of a repo it does not cover: %+v", r.Updates)
	}
	if v := e.get(t, e.ws); len(v.Edited) != 0 {
		t.Errorf("the approved edit is still listed: %q", v.Edited)
	}
}

// An approval of everything writes an approval file only when it has more to say: its updates, every
// one kept, or a summary.
func TestReviewApproveFile(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve"})
	if !res.OK || res.Round != 1 || res.Feedback != "" || res.Prompt != approvedDemo7 || res.Status != "pr-open" {
		t.Fatalf("a bare approval = %+v", res)
	}
	if names := dirNames(e.docs); len(names) != 0 {
		t.Errorf("a bare approval wrote %q", names)
	}

	clock.add(31 * time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "updates": map[string]string{"web": "follow-up", "": "amend"}})
	path := filepath.Join(e.docs, "DEMO-7-approval-2.md")
	want := "DEMO-7 has been reviewed and approved, round 2: read " + path + ", then run /commit DEMO-7, then /draft-pr DEMO-7."
	if !res.OK || res.Round != 2 || res.Feedback != path || res.Prompt != want || res.Status != "pr-open" {
		t.Fatalf("an approval with updates = %+v\nwant the prompt %q", res, want)
	}
	wantMD := "# DEMO-7 approval, round 2\n\nApproved: everything.\n\n## Commits already on the branch\n\n" +
		"- the workspace root: " + amendLine + "\n" +
		"- web: follow-up. Add new commits on top and push normally; no force push.\n"
	if md := readText(t, path); md != wantMD {
		t.Errorf("the approval file:\n%s\nwant:\n%s", md, wantMD)
	}

	clock.add(31 * time.Second)
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "summary": "Ship it."})
	path = filepath.Join(e.docs, "DEMO-7-approval-3.md")
	if md := readText(t, path); !res.OK || res.Round != 3 || res.Feedback != path ||
		md != "# DEMO-7 approval, round 3\n\nApproved: everything.\n\n## Summary\n\nShip it.\n" {
		t.Errorf("an approval with a summary = %+v, its file:\n%s", res, md)
	}
	if got := typedLines(t, typed, 3); got[1] != want || !strings.Contains(got[2], path) {
		t.Errorf("claude got %q", got)
	}
	v := e.get(t, e.ws)
	if r := roundOf(t, v, 2); !reflect.DeepEqual(r.Updates, map[string]string{"": updateAmend, "web": updateFollowUp}) || r.Feedback != filepath.Join(e.docs, "DEMO-7-approval-2.md") {
		t.Errorf("round 2 = %+v", r)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, slices.Repeat([]string{"set DEMO-7 status pr-open"}, 3)) {
		t.Errorf("ticket calls: %q", calls)
	}
	if s := e.rv.summary(e.ws); s == nil || s.Partial || s.Verdict != verdictApproved {
		t.Errorf("summary = %+v", s)
	}
}

// Updates go with an approval, each naming a repo of the workspace and how its changes reach its
// commits.
func TestReviewApproveRefusesBadUpdates(t *testing.T) {
	e := newReviewEnv(t)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	many := map[string]string{}
	for i := range reviewMaxScope + 1 {
		many[fmt.Sprintf("r%d", i)] = updateAmend
	}
	for _, tc := range []struct {
		name string
		body map[string]any
	}{
		{"updates with changes", map[string]any{"verdict": "changes", "summary": "x", "updates": map[string]string{"web": "amend"}}},
		{"a bad update", map[string]any{"verdict": "approve", "updates": map[string]string{"web": "squash"}}},
		{"an update that is no word", map[string]any{"verdict": "approve", "updates": map[string]any{"web": 1}}},
		{"a repo out of the workspace", map[string]any{"verdict": "approve", "updates": map[string]string{"../x": "amend"}}},
		{"a repo not clean", map[string]any{"verdict": "approve", "updates": map[string]string{"web/./x": "amend"}}},
		{"an absolute repo", map[string]any{"verdict": "approve", "updates": map[string]string{"/abs": "follow-up"}}},
		{"too many", map[string]any{"verdict": "approve", "updates": many}},
	} {
		tc.body["workspace"] = e.ws
		if rec := call(t, e.mux, "POST", "/api/reviews/submit", tc.body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", tc.name, rec.Code, rec.Body)
		}
	}
	if v := e.get(t, e.ws); len(v.Rounds) != 0 || v.Comments[0].Status != reviewDraft {
		t.Errorf("a refused round was recorded: %+v", v)
	}
	if names := dirNames(e.docs); len(names) != 0 {
		t.Errorf("a refused round wrote %q", names)
	}
}

// An approval of part of the work never waits for a round asking for changes that has not reached
// the agent: it queues behind it and goes out after it, as the dispatcher sends rounds. An approval
// of everything is still held back.
func TestReviewApprovePartQueues(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	e.workerRepo(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	changes := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes", "scope": map[string]any{"files": []string{"web/main.go"}}})
	if !changes.Queued || changes.Round != 1 {
		t.Fatalf("round 1 to a busy claude: %+v", changes)
	}
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve"}); res.OK || res.Conflict == nil || res.Conflict.Reason != "undelivered" ||
		!slices.Equal(res.Pending, []int{1}) || res.Round != 2 {
		t.Fatalf("approving everything with round 1 queued: %+v", res)
	}

	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"worker"}}})
	path := filepath.Join(e.docs, "DEMO-7-approval-2.md")
	if res.OK || !res.Queued || res.Conflict == nil || res.Conflict.Reason != "queued" || res.Conflict.Detail != "round 1 goes first" ||
		!slices.Equal(res.Ahead, []int{1}) || res.Round != 2 || res.Feedback != path || res.Session != "DEMO-7-claude" ||
		!strings.HasPrefix(res.Prompt, "DEMO-7 has been approved in part, round 2 (covers worker): read "+path) {
		t.Fatalf("approving worker behind round 1: %+v", res)
	}
	if md := readText(t, path); !strings.Contains(md, "Approved in part: worker (2 files).  \nStill being reviewed: web (1 file).\n") {
		t.Errorf("the approval file:\n%s", md)
	}
	if r := roundOf(t, e.get(t, e.ws), 2); r.Verdict != verdictApproved || r.Delivered != "" || r.QueuedAt.IsZero() {
		t.Errorf("round 2 waiting: %+v", r)
	}
	if s := e.rv.summary(e.ws); s == nil || !slices.Equal(s.Queued, []int{1, 2}) {
		t.Errorf("summary = %+v", s)
	}

	e.register(t, pid, claudeIdle)
	ctx := context.Background()
	e.rv.dispatchOnce(ctx)
	clock.add(31 * time.Second)
	e.rv.dispatchOnce(ctx)
	if got := typedLines(t, typed, 2); got[0] != changes.Prompt || got[1] != res.Prompt {
		t.Errorf("claude got %q", got)
	}
	if r := roundOf(t, e.get(t, e.ws), 2); r.Delivered != submitTyped || !r.QueuedAt.Equal(r.Submitted) {
		t.Errorf("round 2 sent: %+v", r)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing", "set DEMO-7 next address review round 1",
		"set DEMO-7 status implementing", "set DEMO-7 next commit and open draft PRs for round 2 (covers worker)", "set DEMO-7 review partial"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Approvals queued ahead of an approval of everything do not hold it back: it queues behind them,
// and each changes the ticket as it goes out.
func TestReviewApproveQueuesBehindAnApproval(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	part := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}})
	if !part.Queued || part.Round != 1 || part.Conflict == nil || part.Conflict.Reason != "busy" {
		t.Fatalf("approving web to a busy claude: %+v", part)
	}
	all := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve"})
	if all.OK || !all.Queued || all.Conflict == nil || all.Conflict.Reason != "queued" || !slices.Equal(all.Ahead, []int{1}) || all.Round != 2 ||
		all.Prompt != approvedDemo7 || all.Pending != nil {
		t.Fatalf("approving everything behind round 1: %+v", all)
	}

	e.register(t, pid, claudeIdle)
	ctx := context.Background()
	e.rv.dispatchOnce(ctx)
	clock.add(31 * time.Second)
	e.rv.dispatchOnce(ctx)
	if got := typedLines(t, typed, 2); got[0] != part.Prompt || got[1] != all.Prompt {
		t.Errorf("claude got %q", got)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing",
		"set DEMO-7 next commit and open draft PRs for round 1 (covers web)", "set DEMO-7 review partial", "set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Forced, an approval of everything takes every queued round off the queue, approvals among them.
func TestReviewApproveForcedDropsQueuedApprovals(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}}); !res.Queued || res.Round != 2 {
		t.Fatalf("approving web behind round 1: %+v", res)
	}
	e.register(t, pid, claudeIdle)
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "force": true})
	if !res.OK || res.Round != 3 || res.Delivered != submitTyped || res.Status != "pr-open" || res.Queued {
		t.Fatalf("approving everything anyway: %+v", res)
	}
	if got := typedLines(t, typed, 1); got[0] != approvedDemo7 {
		t.Errorf("claude got %q", got[0])
	}
	e.rv.dispatchOnce(context.Background())
	v := e.get(t, e.ws)
	for _, n := range []int{1, 2} {
		if r := roundOf(t, v, n); r.Delivered != "" || !r.QueuedAt.IsZero() {
			t.Errorf("round %d after the approval: %+v", n, r)
		}
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status pr-open"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Outside a ticket an approval of part of the work tells no agent: it is recorded and resolves the
// comments of its files, writing no file.
func TestReviewApprovePartWithoutATicket(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "proj-claude-1", "", e.proj, claudeIdle)
	writeFile(t, filepath.Join(e.proj, "todo.md"), "one\ntwo\n")
	notes := e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why first?"})
	todo := e.comment(t, map[string]any{"workspace": e.proj, "file": "todo.md", "side": "new", "start": 1, "end": 1, "body": "And this?"})
	e.save(t, "proj", filepath.Join(e.proj, "todo.md"), "one\ntwo\nthree\n")
	res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "approve", "summary": "Notes are fine.",
		"scope": map[string]any{"files": []string{"notes.md"}}, "updates": map[string]string{"": "amend"}})
	if want := (reviewSent{OK: true, Round: 1, Delivered: deliveredNone}); !reflect.DeepEqual(res, want) {
		t.Fatalf("approving notes.md = %+v\nwant %+v", res, want)
	}
	v := e.get(t, e.proj)
	if commentOf(t, v, notes.ID).Status != reviewResolved || commentOf(t, v, todo.ID).Status != reviewDraft || !slices.Equal(v.Edited, []string{"todo.md"}) {
		t.Errorf("after the approval: %+v", v)
	}
	if r := roundOf(t, v, 1); r.Feedback != "" || r.Prompt != "" || !reflect.DeepEqual(r.Updates, map[string]string{"": updateAmend}) || !r.QueuedAt.IsZero() {
		t.Errorf("round 1 = %+v", r)
	}
	if names := dirNames(e.docs); len(names) != 0 {
		t.Errorf("an approval outside a ticket wrote %q", names)
	}
	if at := inputLogOf(e.srv).at("proj-claude-1"); !at.IsZero() {
		t.Errorf("the idle claude terminal was typed into at %v", at)
	}
}

// failingTmux is a tmux that fails each command with an argument verb (list-panes, if-shell, a
// prompt's Enter) as a server going away would, and runs real for the others.
func failingTmux(t *testing.T, e *reviewEnv, real, verb string) string {
	t.Helper()
	bin := filepath.Join(e.root, "tmux-failing-"+verb)
	writeScript(t, bin, "#!/bin/sh\nfor a in \"$@\"; do [ \"$a\" = @VERB@ ] && { echo 'gone: boom' >&2; exit 1; }; done\nexec @REAL@ \"$@\"\n",
		"@VERB@", verb, "@REAL@", real)
	return bin
}

// An approval whose try to go out fails is recorded and stays queued, and says so rather than
// failing: a retry of the request would record a second approval. The dispatcher sends it once
// tmux works again, once.
func TestReviewApproveSendFails(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	real := tc.bin
	tc.bin = failingTmux(t, e, real, "list-panes")
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}},
		"updates": map[string]string{"web": "amend"}})
	tc.bin = real
	path := filepath.Join(e.docs, "DEMO-7-approval-1.md")
	if res.OK || !res.Queued || res.Round != 1 || res.Feedback != path || res.Delivered != deliveredNone || res.Conflict == nil ||
		res.Conflict.Reason != conflictFailed || !strings.Contains(res.Conflict.Detail, "gone: boom") ||
		!strings.HasPrefix(res.Prompt, "DEMO-7 has been approved in part, round 1 (covers web): read "+path) {
		t.Fatalf("approving web while tmux fails = %+v", res)
	}
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != "" || r.QueuedAt.IsZero() || r.Attempts != 1 || !strings.Contains(r.LastError, "gone: boom") {
		t.Errorf("round 1 after the failed try: %+v", r)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket changed although nothing was sent: %q", joined(calls))
	}

	clock.add(e.rv.every)
	ctx := context.Background()
	e.rv.dispatchOnce(ctx)
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	clock.add(time.Hour)
	e.rv.dispatchOnce(ctx)
	v := e.get(t, e.ws)
	if len(v.Rounds) != 1 || roundOf(t, v, 1).Delivered != submitTyped || !slices.Equal(dirNames(e.docs), []string{"DEMO-7-approval-1.md"}) {
		t.Errorf("after the dispatcher sent it: %+v, the space's docs folder %q", v.Rounds, dirNames(e.docs))
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing",
		"set DEMO-7 next commit and open draft PRs for round 1 (covers web)", "set DEMO-7 review partial"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A try that fails before the prompt is typed, as when its pane cannot leave copy mode, leaves the
// approval queued until it goes. One whose Enter fails has its text in claude's input already: it
// counts as sent, the failure its output, and is never typed again.
func TestReviewApproveTypingFails(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	real := tc.bin
	tc.bin = failingTmux(t, e, real, "if-shell")
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}})
	tc.bin = real
	if res.OK || !res.Queued || res.Round != 1 || res.Delivered != deliveredNone || res.Conflict == nil || res.Conflict.Reason != conflictFailed {
		t.Fatalf("approving web as its pane stays in copy mode = %+v", res)
	}
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != "" || r.QueuedAt.IsZero() || r.Attempts != 1 {
		t.Errorf("round 1 after the failed try: %+v", r)
	}
	clock.add(e.rv.quiet + time.Second)
	ctx := context.Background()
	e.rv.dispatchOnce(ctx)
	if got := typedLines(t, typed, 1); got[0] != res.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if calls := joined(invocations(t, e.cliLog)); len(calls) != 3 || calls[2] != "set DEMO-7 review partial" {
		t.Errorf("ticket calls once it went: %q", calls)
	}

	clock.add(e.rv.quiet + time.Second)
	tc.bin = failingTmux(t, e, real, "Enter")
	res = e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve"})
	tc.bin = real
	if res.OK || res.Queued || res.Round != 2 || res.Delivered != submitTyped || res.Session != "DEMO-7-claude" || res.Status != "" ||
		!strings.HasPrefix(res.Output, errNotEntered.Error()) {
		t.Fatalf("approving everything as its Enter fails = %+v", res)
	}
	clock.add(time.Hour)
	e.rv.dispatchOnce(ctx)
	if r := roundOf(t, e.get(t, e.ws), 2); r.Delivered != submitTyped || !r.QueuedAt.IsZero() {
		t.Errorf("round 2 typed: %+v", r)
	}
	if wss := e.rv.queuedWorkspaces(); len(wss) != 0 {
		t.Errorf("still queued: %q", wss)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 3 {
		t.Errorf("the ticket changed for a prompt not entered: %q", joined(calls))
	}
}

// An approval that meets a claude outside Workbench is left for the user to paste there: recorded,
// and not queued, so that Workbench does not resume the ticket's conversation on it again once that
// claude exits, after the session acted on it.
func TestReviewApproveForAClaudeOutside(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, record := e.partialTerminals(t)
	pid, start := startSleeper(t)
	writeProc(t, e.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: reviewConv, ProcStart: start, Kind: "interactive", Status: claudeIdle, CWD: e.ws})
	c := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Fine."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}})
	path := filepath.Join(e.docs, "DEMO-7-approval-1.md")
	if res.OK || res.Queued || res.Round != 1 || res.Feedback != path || res.Delivered != deliveredNone || res.Conflict == nil ||
		res.Conflict.Reason != conflictExternal || !strings.Contains(res.Prompt, path) {
		t.Fatalf("approving web for a claude outside Workbench = %+v", res)
	}
	v := e.get(t, e.ws)
	if r := roundOf(t, v, 1); r.Delivered != "" || !r.QueuedAt.IsZero() || commentOf(t, v, c.ID).Status != reviewResolved {
		t.Errorf("the approval left to paste: %+v", v)
	}

	// That claude exits, leaving a conversation to resume: nothing is sent.
	if err := os.Remove(filepath.Join(e.srv.cfg.ClaudeSessionsDir, strconv.Itoa(pid)+".json")); err != nil {
		t.Fatal(err)
	}
	conv := filepath.Join(e.root, "conv")
	writeFile(t, filepath.Join(e.srv.cfg.ClaudeProjectsDir, "-conv", reviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+reviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	e.session(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, "/bin/sh", "-c", "exit 0")
	if !eventually(5*time.Second, func() bool {
		return mustTmux(t, tc, "display-message", "-p", "-t", targetPane("DEMO-7-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}
	clock.add(time.Hour)
	e.rv.dispatchOnce(context.Background())
	if _, err := os.Stat(record); !os.IsNotExist(err) {
		t.Errorf("claude resumed on the approval: %v", err)
	}
	if wss := e.rv.queuedWorkspaces(); len(wss) != 0 {
		t.Errorf("still queued: %q", wss)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket changed for an approval Workbench did not send: %q", joined(calls))
	}
}

// Outside a ticket, an approval of part of the work after a round asking for changes that reached no
// claude terminal does not hide that round: an approval of everything still waits for it, until one
// goes anyway.
func TestReviewApprovePartKeepsAnUnsentRoundPending(t *testing.T) {
	e := newReviewEnv(t)
	writeFile(t, filepath.Join(e.proj, "todo.md"), "one\n")
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why first?"})
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"}); res.Round != 1 || res.Delivered != deliveredNone || res.Queued {
		t.Fatalf("round 1 with no claude terminal: %+v", res)
	}
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "approve", "scope": map[string]any{"files": []string{"todo.md"}}}); !res.OK || res.Round != 2 {
		t.Fatalf("approving todo.md: %+v", res)
	}
	res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "approve"})
	if res.OK || res.Conflict == nil || res.Conflict.Reason != "undelivered" || !slices.Equal(res.Pending, []int{1}) || res.Round != 3 {
		t.Fatalf("approving everything after it: %+v", res)
	}
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "approve", "force": true}); !res.OK || res.Round != 3 {
		t.Fatalf("approving everything anyway: %+v", res)
	}
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "approve"}); !res.OK || res.Conflict != nil || res.Round != 4 {
		t.Errorf("approving everything again: %+v", res)
	}
}

// Force takes nothing off the queue for an approval of part of the work: it queues behind the
// rounds queued, which stay.
func TestReviewApprovePartForcedKeepsTheQueue(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); !res.Queued || res.Round != 1 {
		t.Fatalf("round 1 to a busy claude: %+v", res)
	}
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "force": true, "scope": map[string]any{"repos": []string{"web"}}})
	if res.OK || !res.Queued || res.Round != 2 || !slices.Equal(res.Ahead, []int{1}) || res.Conflict == nil || res.Conflict.Reason != "queued" {
		t.Fatalf("approving web with force: %+v", res)
	}
	v := e.get(t, e.ws)
	for _, n := range []int{1, 2} {
		if r := roundOf(t, v, n); r.Delivered != "" || r.QueuedAt.IsZero() {
			t.Errorf("round %d after the forced approval: %+v", n, r)
		}
	}
}

// A review kept before approvals could cover part of the work still loads, its approval one of
// everything: what a later approval of part of it leaves being reviewed counts from there.
func TestReviewOldApprovalsCoverEverything(t *testing.T) {
	e := newReviewEnv(t)
	e.workerRepo(t)
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	writeFile(t, e.rv.file(e.ws), `{"workspace": "`+e.ws+`", "round": 3, "comments": [], "edited": [], "updated": "2026-10-02T10:00:00Z", "rounds": [
  {"n": 1, "verdict": "changes", "submitted": "2026-10-01T10:00:00Z", "summary": "", "comments": [], "feedback": "/x/DEMO-7-feedback-1.md",
   "scope": {"repos": ["worker"]}, "prompt": "p", "delivered": "typed", "deliveredAt": "2026-10-01T10:00:00Z"},
  {"n": 2, "verdict": "approved", "submitted": "2026-10-02T10:00:00Z", "summary": "Ship it.", "comments": [], "feedback": "", "delivered": "typed",
   "deliveredAt": "2026-10-02T10:00:00Z"}]}`)
	v := e.get(t, e.ws)
	if r := roundOf(t, v, 2); v.Round != 3 || len(v.Rounds) != 2 || r.Scope != nil || r.Updates != nil || r.Delivered != submitTyped {
		t.Fatalf("the old review: %+v", v)
	}
	if s := e.rv.summary(e.ws); s == nil || s.Partial || s.Verdict != verdictApproved || len(s.Queued) != 0 {
		t.Errorf("summary = %+v", s)
	}
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}})
	if md := readText(t, res.Feedback); res.Round != 3 || !strings.Contains(md, "Approved in part: web (2 files).  \nStill being reviewed: worker (2 files).\n") {
		t.Errorf("approving web after it = %+v, its file:\n%s", res, md)
	}
}

// An approval of part of the work that covers no changed file names what its scope does for the
// agent to commit: its repos, then its files.
func TestReviewApprovePartNamesItsScope(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	head := "Still being reviewed: web (1 file).\n\n## Files\n\n"
	for i, c := range []struct {
		scope map[string]any
		want  string
	}{
		{map[string]any{"repos": []string{"api"}}, "Approved in part: api.  \n" + head + "Commit the changes of these repos only; leave every other change uncommitted:\n- api\n"},
		{map[string]any{"repos": []string{"api"}, "files": []string{"web/old.go"}}, "Approved in part: api and web/old.go.  \n" + head +
			"Commit the changes of these repos and files only; leave every other change uncommitted:\n- api\n- web/old.go\n"},
		{map[string]any{"files": []string{"web/old.go"}}, "Approved in part: web/old.go.  \n" + head +
			"Commit these files only; leave every other change uncommitted:\n- web/old.go\n"},
	} {
		clock.add(e.rv.quiet + time.Second)
		res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": c.scope})
		want := fmt.Sprintf("# DEMO-7 approval, round %d\n\n", i+1) + c.want
		if md := readText(t, res.Feedback); !res.OK || res.Round != i+1 || md != want {
			t.Errorf("approving %v = %+v, its file:\n%s\nwant:\n%s", c.scope, res, md, want)
		}
	}
}

// Send Now sends a queued approval of part of the work as the dispatcher would: the ticket is
// implementing, with its next step and review partial.
func TestReviewSendNowApprovesPart(t *testing.T) {
	e := newReviewEnv(t)
	tc, _ := e.partialTerminals(t)
	pid, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeBusy)
	part := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "scope": map[string]any{"repos": []string{"web"}}})
	if !part.Queued || part.Round != 1 {
		t.Fatalf("approving web to a busy claude: %+v", part)
	}
	e.register(t, pid, claudeIdle)
	code, res := e.deliver(t, map[string]any{"workspace": e.ws, "round": 1})
	if code != http.StatusOK || !res.OK || res.Round != 1 || res.Delivered != submitTyped || res.Status != "implementing" || res.Prompt != part.Prompt || res.Queued {
		t.Fatalf("Send Now = %d %+v", code, res)
	}
	if got := typedLines(t, typed, 1); got[0] != part.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set DEMO-7 status implementing",
		"set DEMO-7 next commit and open draft PRs for round 1 (covers web)", "set DEMO-7 review partial"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// The review of a ticket workspace names the repos whose commit or PR the ticket's ledger records,
// by their directory there: those whose commits on the branch an approval may fold changes into.
func TestReviewCommittedRepos(t *testing.T) {
	e := newReviewEnv(t)
	writeFile(t, filepath.Join(e.tickets, "DEMO-7.json"), fmt.Sprintf(`{"key": "DEMO-7", "title": "Review me", "status": "awaiting-review", "repos": {
  "web": {"branch": "me/DEMO-7", "worktree": %q, "commit": "abc123"},
  "worker": {"branch": "me/DEMO-7", "worktree": %q},
  "api": {"pr": "https://github.com/acme/api/pull/7"},
  "old": {"worktree": "/elsewhere/old", "commit": "def456"},
  "whole": {"worktree": %q, "pr": "https://github.com/acme/whole/pull/1"}}}`+"\n", filepath.Join(e.ws, "web"), filepath.Join(e.ws, "worker"), e.ws))
	if v := e.get(t, e.ws); v.Key != "DEMO-7" || !slices.Equal(v.Committed, []string{"", "api", "web"}) {
		t.Errorf("a ticket workspace: key %q, committed %q", v.Key, v.Committed)
	}
	rec := call(t, e.mux, "GET", "/api/reviews?"+url.Values{"workspace": {e.proj}}.Encode(), nil)
	if !strings.Contains(rec.Body.String(), `"committed":[]`) {
		t.Errorf("a workspace of no ticket: %s", rec.Body)
	}
}

func TestReviewSubmitWithoutATicket(t *testing.T) {
	e := newReviewEnv(t)
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why first?"})
	res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"})
	path := filepath.Join(e.docsDir, "proj-feedback-1.md")
	want := reviewSent{OK: true, Round: 1, Feedback: path, Delivered: deliveredNone,
		Prompt: "proj review feedback, round 1: read " + path + " and address every comment, keep the reviewer's own edits, then answer each comment."}
	if !reflect.DeepEqual(res, want) {
		t.Fatalf("no terminal: %+v\nwant %+v", res, want)
	}
	if md := readText(t, path); !strings.HasPrefix(md, "# Review feedback, round 1 — proj\n") {
		t.Errorf("feedback:\n%s", md)
	}

	// The workspace's idle claude terminal active last gets the next round.
	tc, _ := e.terminals(t)
	e.reader(t, tc, "proj-claude-1", "", e.proj, claudeBusy)
	_, typed := e.reader(t, tc, "proj-claude-2", "", e.proj, claudeIdle)
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 4, "end": 4, "body": "And second?"})
	res = e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"})
	if !res.OK || res.Round != 2 || res.Delivered != submitTyped || res.Session != "proj-claude-2" || res.Status != "" {
		t.Fatalf("an idle terminal: %+v", res)
	}
	if got := typedText(t, typed); got != res.Prompt {
		t.Errorf("claude got %q", got)
	}
	if res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "approve"}); !res.OK || res.Round != 3 || res.Delivered != deliveredNone || res.Prompt != "" {
		t.Errorf("approved: %+v", res)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket CLI ran for a workspace of no ticket: %q", joined(calls))
	}
}

func TestReviewSubmitRefusals(t *testing.T) {
	e := newReviewEnv(t)
	for _, tc := range []struct {
		name string
		body map[string]any
		code int
	}{
		{"bad verdict", map[string]any{"workspace": e.ws, "verdict": "maybe"}, http.StatusBadRequest},
		{"nothing to send", map[string]any{"workspace": e.ws, "verdict": "changes"}, http.StatusBadRequest},
		{"long summary", map[string]any{"workspace": e.ws, "verdict": "changes", "summary": strings.Repeat("s", reviewMaxSummary+1)}, http.StatusBadRequest},
		{"unknown workspace", map[string]any{"workspace": e.root, "verdict": "changes", "summary": "x"}, http.StatusBadRequest},
	} {
		if rec := call(t, e.mux, "POST", "/api/reviews/submit", tc.body); rec.Code != tc.code {
			t.Errorf("%s: %d %s, want %d", tc.name, rec.Code, rec.Body, tc.code)
		}
	}

	e.o.claimSubmit("DEMO-7", "a submit of DEMO-7 is running")
	rec := call(t, e.mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.ws, "verdict": "changes", "summary": "x"})
	if got := decode[map[string]any](t, rec); rec.Code != http.StatusConflict || got["error"] != "submitting" || got["detail"] != "a submit of DEMO-7 is running" {
		t.Errorf("while the ticket's submit runs: %d %v", rec.Code, got)
	}
	e.o.releaseSubmit("DEMO-7")
	e.rv.claim(e.proj)
	if rec := call(t, e.mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.proj, "verdict": "changes", "summary": "x"}); rec.Code != http.StatusConflict {
		t.Errorf("while the workspace's submit runs: %d %s", rec.Code, rec.Body)
	}
	e.rv.release(e.proj)

	if err := os.Remove(e.docsDir); err != nil {
		t.Fatal(err)
	}
	writeFile(t, e.docsDir, "a file where docs_dir goes\n")
	if rec := call(t, e.mux, "POST", "/api/reviews/submit", map[string]any{"workspace": e.proj, "verdict": "changes", "summary": "x"}); rec.Code != http.StatusInternalServerError ||
		!strings.Contains(rec.Body.String(), "cannot make docs_dir "+e.docsDir) {
		t.Errorf("docs_dir a file: %d %s", rec.Code, rec.Body)
	}
	if v := e.get(t, e.proj); len(v.Rounds) != 0 {
		t.Errorf("a round was recorded: %+v", v.Rounds)
	}
}

// A round or an approval that its operation cannot word is refused (500) before its file is written:
// no round is recorded.
func TestReviewSubmitUnworded(t *testing.T) {
	e := newReviewEnv(t)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Hmm."})
	e.srv.cfg.Operations.ReviewRound = opValue{Text: "@prompts/review-round.md"}
	e.srv.cfg.Operations.Approve = opValue{Text: "@prompts/approve.md"}
	for _, tc := range []struct {
		body map[string]any
		op   string
	}{
		{map[string]any{"workspace": e.ws, "verdict": "changes"}, "review_round"},
		{map[string]any{"workspace": e.ws, "verdict": "approve"}, "approve"},
		{map[string]any{"workspace": e.ws, "verdict": "approve", "summary": "Ship it."}, "approve"},
	} {
		rec := call(t, e.mux, "POST", "/api/reviews/submit", tc.body)
		if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "operations."+tc.op+" names @prompts/") {
			t.Errorf("%v: %d %s", tc.body, rec.Code, rec.Body)
		}
	}
	if v := e.get(t, e.ws); len(v.Rounds) != 0 {
		t.Errorf("a round was recorded: %+v", v.Rounds)
	}
	if names := dirNames(e.docs); len(names) != 0 {
		t.Errorf("files were written: %q", names)
	}
}

// docs_dir is made by the first round file of a workspace of no ticket, in the folder that holds it.
func TestReviewMakesDocsDir(t *testing.T) {
	e := newReviewEnv(t)
	e.srv.cfg.DocsDir = filepath.Join(e.root, "notes", "docs")
	if err := os.Mkdir(filepath.Join(e.root, "notes"), 0o755); err != nil {
		t.Fatal(err)
	}
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 3, "end": 3, "body": "Why first?"})
	res := e.submit(t, map[string]any{"workspace": e.proj, "verdict": "changes"})
	path := filepath.Join(e.srv.cfg.DocsDir, "proj-feedback-1.md")
	if !res.OK || res.Feedback != path || !strings.HasPrefix(readText(t, path), "# Review feedback, round 1 — proj\n") {
		t.Errorf("round 1 without docs_dir: %+v", res)
	}
}

// A ticket workspace's round files go to its space's docs folder, which the first of them makes, and
// its prompt names the file there; the ticket's docs show them beside those of docs_dir, from before
// the docs moved. A space whose docs folder is a link leaves the rounds to docs_dir, as for a ticket
// without a space, and nothing is written through the link.
func TestReviewRoundsInTheSpace(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	writeFile(t, filepath.Join(e.docsDir, "DEMO-7-feedback-1.md"), "# Review feedback, round 1 — DEMO-7\n")
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"})
	path := filepath.Join(e.docs, "DEMO-7-feedback-2.md")
	if res.Round != 2 || res.Feedback != path || !strings.Contains(res.Prompt, "read "+path+" and address every comment") {
		t.Fatalf("round 2 = %+v", res)
	}
	if !strings.Contains(readText(t, path), "Log once.") || !slices.Equal(dirNames(e.docsDir), []string{"DEMO-7-feedback-1.md"}) {
		t.Errorf("round 2's file:\n%s\ndocs_dir %q", readText(t, path), dirNames(e.docsDir))
	}
	docs := decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-7", nil))
	var rounds []string
	for _, d := range docs.Feedback {
		rounds = append(rounds, strings.TrimPrefix(d.Path, e.root+"/"))
	}
	if !slices.Equal(rounds, []string{"ws/DEMO-7/ticket-docs/DEMO-7-feedback-2.md", "docs/DEMO-7-feedback-1.md"}) {
		t.Errorf("the docs' rounds %q", rounds)
	}

	if err := os.RemoveAll(e.docs); err != nil {
		t.Fatal(err)
	}
	elsewhere := t.TempDir()
	symlink(t, elsewhere, e.docs)
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "And once more."})
	clock.add(31 * time.Second)
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); res.Round != 3 || res.Feedback != filepath.Join(e.docsDir, "DEMO-7-feedback-3.md") {
		t.Errorf("round 3, its space's docs folder a link: %+v", res)
	}
	if names := dirNames(elsewhere); len(names) != 0 {
		t.Errorf("written through the link: %q", names)
	}
}

// A doc of a ticket workspace's docs folder, its hand-off, a plan or a walkthrough's record saved
// through the editor, is none of its changes, and no reviewer's edit, as it was none while the docs
// were in docs_dir; a file of a repo is one.
func TestReviewSpaceDocsAreNoEdits(t *testing.T) {
	e := newReviewEnv(t)
	handoff := filepath.Join(e.docs, "DEMO-7-review.md")
	writeFile(t, handoff, "# Hand-off\n")
	e.save(t, "demo-7", handoff, "# Hand-off, edited\n")
	e.save(t, "demo-7", filepath.Join(e.docs, "DEMO-7-notes-plan.md"), "# A new plan\n")
	record := filepath.Join(e.docs, spaceWalkFolder, walkChangesFile)
	writeFile(t, record, "{}\n")
	e.save(t, "demo-7", record, "{\"project\": \"demo-7\"}\n")
	e.save(t, "demo-7", filepath.Join(e.ws, "web", "util.go"), "package main\n")
	if v := e.get(t, e.ws); !slices.Equal(v.Edited, []string{"web/util.go"}) {
		t.Errorf("edited %q", v.Edited)
	}
}

// Feedback and approval files from before the review was kept here, or before the ticket's docs moved
// to its space, number its rounds on: those of docs_dir count with the space's. The rounds asking for
// changes and approving share the numbers.
func TestReviewRoundsFollowFeedbackFiles(t *testing.T) {
	e := newReviewEnv(t)
	clock := e.clock()
	writeFile(t, filepath.Join(e.docsDir, "DEMO-7-feedback-2.md"), "# Review feedback, round 2 — DEMO-7\n")
	if v := e.get(t, e.ws); v.Round != 3 {
		t.Errorf("round = %d", v.Round)
	}
	for name, want := range map[string]int{"DEMO-7-feedback-3.md": 3, "DEMO-7-feedback-12.md": 12, "DEMO-7-feedback-03.md": 0, "DEMO-7-feedback-x.md": 0,
		"DEMO-7-feedback-.md": 0, "DEMO-70-feedback-1.md": 0, "DEMO-7-feedback-3.txt": 0, "DEMO-7-feedback-1234567.md": 0} {
		if got := feedbackRound(name, "DEMO-7"); got != want {
			t.Errorf("feedbackRound(%s) = %d, want %d", name, got, want)
		}
	}
	for name, want := range map[string]int{"DEMO-7-approval-3.md": 3, "DEMO-7-approval-12.md": 12, "DEMO-7-approval-03.md": 0, "DEMO-7-approval-.md": 0,
		"DEMO-70-approval-1.md": 0, "DEMO-7-approval-3.txt": 0, "DEMO-7-feedback-3.md": 0} {
		if got := approvalRound(name, "DEMO-7"); got != want {
			t.Errorf("approvalRound(%s) = %d, want %d", name, got, want)
		}
	}
	writeFile(t, filepath.Join(e.docsDir, "DEMO-7-approval-4.md"), "# DEMO-7 approval, round 4\n")
	if v := e.get(t, e.ws); v.Round != 5 {
		t.Errorf("round after an approval file = %d", v.Round)
	}
	if n := nextFeedbackRound([]string{e.docsDir}, "DEMO-7", 5); n != 5 {
		t.Errorf("next round from 5: %d", n)
	}

	tc, _ := e.partialTerminals(t)
	e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "approve", "summary": "Fine so far."}); res.Round != 5 ||
		res.Feedback != filepath.Join(e.docs, "DEMO-7-approval-5.md") {
		t.Errorf("the approval = %+v", res)
	}
	writeFile(t, filepath.Join(e.docsDir, "DEMO-7-approval-7.md"), "# DEMO-7 approval, round 7\n")
	e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "One more thing."})
	clock.add(31 * time.Second)
	if res := e.submit(t, map[string]any{"workspace": e.ws, "verdict": "changes"}); res.Round != 8 ||
		res.Feedback != filepath.Join(e.docs, "DEMO-7-feedback-8.md") {
		t.Errorf("the round after it = %+v", res)
	}
}

// What is left being reviewed: the changed files no round with a scope, asking for changes or
// approving, covered since the last round without one.
func TestReviewRestAfterPartialApprovals(t *testing.T) {
	set := &changeSet{repos: []string{"", "worker", "web"},
		files: map[string]string{"worker/api.go": "worker", "worker/store.go": "worker", "web/main.go": "web", "notes.md": ""}}
	r := &review{Rounds: []reviewRound{
		{N: 1, Verdict: verdictChanges, Scope: &reviewScope{Files: []string{"worker/store.go"}}},
		{N: 2, Verdict: verdictApproved},
		{N: 3, Verdict: verdictApproved, Scope: &reviewScope{Repos: []string{"web"}}},
		{N: 4, Verdict: verdictChanges, Scope: &reviewScope{Files: []string{"worker/api.go"}}},
	}}
	if got := r.rest(&reviewScope{Files: []string{"notes.md"}}, set); !slices.Equal(got, []string{"worker/store.go"}) {
		t.Errorf("rest = %q", got)
	}
	// Without the approval of everything, round 1 counts too.
	r.Rounds = slices.Delete(r.Rounds, 1, 2)
	if got := r.rest(&reviewScope{Files: []string{"notes.md"}}, set); len(got) != 0 {
		t.Errorf("rest after scoped rounds alone = %q", got)
	}
}

// The ticket's docs list its review feedback and the approvals that wrote a file by round, apart from
// its plans.
func TestReviewDocsListFeedback(t *testing.T) {
	e := newReviewEnv(t)
	for _, name := range []string{"DEMO-7-review.md", "DEMO-7-plan.md", "DEMO-7-feedback-1.md", "DEMO-7-feedback-2.md", "DEMO-7-feedback-10.md",
		"DEMO-7-feedback-x.md", "DEMO-70-feedback-1.md", "DEMO-7-approval-3.md", "DEMO-7-approval-x.md"} {
		writeFile(t, filepath.Join(e.docsDir, name), "# "+name+"\n")
	}
	docs := decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-7", nil))
	var feedback, plans []string
	for _, d := range docs.Feedback {
		feedback = append(feedback, fmt.Sprintf("%s:%d", d.Name, d.Round))
	}
	for _, d := range docs.Plans {
		plans = append(plans, d.Name)
	}
	slices.Sort(plans)
	if !slices.Equal(feedback, []string{"DEMO-7-feedback-10.md:10", "DEMO-7-approval-3.md:3", "DEMO-7-feedback-2.md:2", "DEMO-7-feedback-1.md:1"}) ||
		!slices.Equal(plans, []string{"DEMO-7-approval-x.md", "DEMO-7-feedback-x.md", "DEMO-7-plan.md"}) || docs.Handoff == nil {
		t.Errorf("feedback %q, plans %q, handoff %v", feedback, plans, docs.Handoff)
	}
	if rec := call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-8", nil); !strings.Contains(rec.Body.String(), `"feedback":[]`) {
		t.Errorf("a ticket without feedback: %s", rec.Body)
	}
}

func TestReviewStore(t *testing.T) {
	e := newReviewEnv(t)
	c := e.comment(t, map[string]any{"workspace": e.ws, "file": "web/main.go", "side": "new", "start": 1, "end": 1, "body": "Kept."})
	if v := newReviews(e.srv).view(e.ws); len(v.Comments) != 1 || v.Comments[0] != c {
		t.Errorf("read back: %+v", v.Comments)
	}
	if fi, err := os.Stat(e.rv.file(e.ws)); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("the review's file: %v %v", fi, err)
	}

	// A broken file reads as no review.
	writeFile(t, e.rv.file(e.proj), "{")
	if v := newReviews(e.srv).view(e.proj); len(v.Comments) != 0 || v.Round != 1 {
		t.Errorf("a broken review: %+v", v)
	}
	writeFile(t, e.rv.file(e.proj), `{"workspace": "/elsewhere", "comments": [{"id": "x"}]}`)
	if v := newReviews(e.srv).view(e.proj); len(v.Comments) != 0 {
		t.Errorf("another workspace's review: %+v", v)
	}
	if err := os.Remove(e.rv.file(e.proj)); err != nil {
		t.Fatal(err)
	}

	// Beyond maxFiles, the reviews updated longest ago go.
	e.rv.maxFiles = 1
	if err := os.Chtimes(e.rv.file(e.ws), time.Now().Add(-time.Hour), time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	e.comment(t, map[string]any{"workspace": e.proj, "file": "notes.md", "side": "new", "start": 1, "end": 1, "body": "Newer."})
	if _, err := os.Stat(e.rv.file(e.ws)); !os.IsNotExist(err) {
		t.Errorf("the older review stayed: %v", err)
	}
	if v := e.get(t, e.ws); len(v.Comments) != 0 {
		t.Errorf("the older review is still in memory: %+v", v.Comments)
	}
	if v := e.get(t, e.proj); len(v.Comments) != 1 {
		t.Errorf("the newer review: %+v", v.Comments)
	}
}

func TestReviewRoutesNeedTerminals(t *testing.T) {
	for _, tc := range []struct {
		listen string
		want   bool
	}{{"127.0.0.1:7878", true}, {"0.0.0.0:7878", false}} {
		s := serverWith(&config{Listen: tc.listen, TmuxSocket: "cbt-reviews-" + randomHex(4)})
		mux := http.NewServeMux()
		s.routes(mux, http.NotFoundHandler())
		_, pattern := mux.Handler(httptest.NewRequest("POST", "/api/reviews/submit", nil))
		if got := reviewsOf(s) != nil; got != tc.want || (pattern == "POST /api/reviews/submit") != tc.want {
			t.Errorf("listen %s: reviews %v, route %q", tc.listen, got, pattern)
		}
	}
	e := newReviewEnv(t)
	for _, route := range []string{"/api/reviews/comments", "/api/reviews/submit"} {
		req := httptest.NewRequest("POST", route, strings.NewReader(`{"workspace": "`+e.ws+`", "verdict": "changes", "summary": "x"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		rec := httptest.NewRecorder()
		e.mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s from another site: %d", route, rec.Code)
		}
	}
}

func TestReviewHelpers(t *testing.T) {
	for _, tc := range []struct {
		lines  string
		start  int
		anchor string
		at     int
		text   string
	}{
		{"a\nb\nc", 2, "b", 2, "b"},
		{"a\nb\nc", 2, "b\n", 2, "b\n"},
		{"x\na\nb\nc", 2, "b\nc", 3, "b\nc"},
		{"a\r\nb\r\nc", 1, "b\r\nc", 2, "b\r\nc"},
		{"a\n  b  \nc", 2, "b", 2, "  b  "},
		{"b\nx\nb", 2, "b", 3, "b"},
		{"a\nb", 2, "z", 0, ""},
		{"a", 1, "a\nb", 0, ""},
	} {
		at, text, ok := locate(textLines(tc.lines), tc.start, tc.anchor)
		if at != tc.at || text != tc.text || ok != (tc.at > 0) {
			t.Errorf("locate(%q, %d, %q) = %d %q %v, want %d %q", tc.lines, tc.start, tc.anchor, at, text, ok, tc.at, tc.text)
		}
	}
	for file, want := range map[string]string{"a/b.go": "go", "x.YML": "yaml", "web/app.mjs": "js", "Makefile": "makefile", "sub/Dockerfile": "dockerfile",
		"README": "", "go.mod": "mod"} {
		if got := fenceLang(file); got != want {
			t.Errorf("fenceLang(%s) = %q, want %q", file, got, want)
		}
	}
	if got := hunkLine("@@ -1 +1 @@\tf()\x1b[0m\nnext"); got != "@@ -1 +1 @@ f() [0m" {
		t.Errorf("hunkLine = %q", got)
	}
	if got, ok := clipAnchor("a\n" + strings.Repeat("b", reviewMaxAnchor-2) + "\nc"); !ok || got != "a\n"+strings.Repeat("b", reviewMaxAnchor-2) {
		t.Errorf("clipAnchor kept %d bytes", len(got))
	}
}

// lowJira stands in for the ticket routes where a package's tests do not link them: the ticket tool
// and the Jira state over it.
type lowJira struct {
	*ticketTool
	jira *jiraOps
}

func (l lowJira) jiraState() *jiraOps { return l.jira }

// registerLowJira gives server s a ticket tool and its Jira state, and the Jira routes on mux, as the
// ticket routes would, without them.
func registerLowJira(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	tool := newTicketTool(s)
	l := lowJira{ticketTool: tool, jira: newJiraOps(tool)}
	ticketsBySrv.Store(s, l)
	l.jira.routes(mux)
}

// lowTickets is lowJira with the PR state too.
type lowTickets struct {
	lowJira
	prs *prOps
}

func (l lowTickets) prState() *prOps { return l.prs }

// registerLowTickets gives server s a ticket tool, its PR and Jira state, and their routes on mux, as
// the ticket routes would, without them.
func registerLowTickets(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	tool := newTicketTool(s)
	l := lowTickets{lowJira: lowJira{ticketTool: tool, jira: newJiraOps(tool)}, prs: newPROps(tool)}
	l.prs.jira, l.prs.merges, l.prs.reviews = l.jira, &mergeNotes{now: time.Now}, &mergeNotes{now: time.Now}
	ticketsBySrv.Store(s, l)
	l.jira.routes(mux)
	l.prs.routes(mux)
}
