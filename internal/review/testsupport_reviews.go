//go:build darwin || linux

package review

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/lsp"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// ReviewEnv is a server with the review and ticket routes: DEMO-7's ticket workspace, ws/DEMO-7,
// whose web repo changed main.go on its branch, a project of no ticket, proj, the ledger with
// DEMO-7 awaiting review, a stand-in ticket CLI and an empty docs_dir. DEMO-7's round files go to
// docs, the docs folder of its space, which the first of them makes. Its session's operations are
// ReviewOperations. Until a test gives the ticket routes terminals of its own, a round they would
// start claude for starts a stand-in that exits.
type ReviewEnv struct {
	Root, Spaces, WS, Docs, Proj, docsDir, Tickets, CLILog string                 `json:"-"`
	Srv                                                    *serverpkg.Server      `json:"-"`
	Mux                                                    *http.ServeMux         `json:"-"`
	O                                                      *tickettool.TicketTool `json:"-"`
	Rv                                                     *Reviews               `json:"-"`
}

func NewReviewEnv(t *testing.T) *ReviewEnv {
	t.Helper()
	testkit.GitEnv(t)
	serverpkg.EditSetReindexDelay(t, time.Hour)
	root := testkit.RealTempDir(t)
	testkit.CacheHome(t, filepath.Join(root, "cache")) // where the terminals write their tmux config
	e := &ReviewEnv{Root: root, Spaces: filepath.Join(root, "ws"), Proj: filepath.Join(root, "proj"), docsDir: filepath.Join(root, "docs"),
		Tickets: filepath.Join(root, "tickets"), CLILog: filepath.Join(root, "ticket.log")}
	e.WS = filepath.Join(e.Spaces, "DEMO-7")
	repo := filepath.Join(e.WS, "web")
	testkit.WriteFile(t, filepath.Join(repo, "main.go"), testkit.ReviewBaseGo)
	testkit.Git(t, repo, "init", "-q", "-b", "main")
	testkit.Git(t, repo, "add", "-A")
	testkit.Git(t, repo, "commit", "-q", "-m", "base")
	testkit.Git(t, repo, "checkout", "-q", "-b", "me/DEMO-7")
	testkit.WriteFile(t, filepath.Join(repo, "main.go"), testkit.ReviewNewGo)
	testkit.WriteFile(t, filepath.Join(e.Proj, "notes.md"), "# Notes\n\nfirst\nsecond\n")
	if err := os.MkdirAll(e.docsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "DEMO-7.json"), `{"key": "DEMO-7", "title": "Review me", "status": "awaiting-review"}`+"\n")
	cli, twg := filepath.Join(root, "bin", "ticket"), filepath.Join(root, "bin", "twg")
	textx.WriteScript(t, cli, testkit.StandInReviewTicket, "@DIR@", e.Tickets, "@LOG@", e.CLILog)
	textx.WriteScript(t, twg, "#!/bin/sh\necho 'twg: not in these tests' >&2\nexit 1\n")
	claude := filepath.Join(root, "claude")
	ops := configpkg.ReviewOperations
	e.Srv = serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TicketsDir: e.Tickets, SpacesDir: e.Spaces, TicketCLI: cli, TwgCLI: twg, DocsDir: e.docsDir,
		SpaceDocsFolder: "ticket-docs", Operations: &ops, TicketCwd: root, TmuxSocket: "cbt-reviews-" + textx.RandomHex(4),
		ClaudeSessionsDir: filepath.Join(claude, "sessions"), ClaudeProjectsDir: filepath.Join(claude, "projects")})
	e.Srv.Cfg.Path = filepath.Join(root, "config", "config.json")
	e.Docs = filepath.Join(e.WS, e.Srv.Cfg.EffectiveSpaceDocsFolder())
	e.Srv.Projects["demo-7"] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: "demo-7", Name: "DEMO-7", Path: e.WS, Auto: true}, e.Srv)
	e.Srv.Projects["proj"] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: "proj", Name: "proj", Path: e.Proj}, e.Srv)
	e.Mux = http.NewServeMux()
	e.Srv.Routes(e.Mux, http.NotFoundHandler())
	t.Cleanup(func() { e.Srv.StopFeatures(time.Now().Add(10 * time.Second)) })
	if tickettool.TicketToolOf(e.Srv) == nil {
		github.RegisterLowTickets(e.Srv, e.Mux)
	}
	e.O = tickettool.TicketToolOf(e.Srv)
	e.O.Term.Claude = []string{"/bin/sh", "-c", "exit 0"}
	tmux := e.O.Term.Tmux
	t.Cleanup(func() {
		_ = tmux.Command(context.Background(), "kill-server").Run()
		_ = os.Remove(filepath.Join("/tmp", "tmux-"+strconv.Itoa(os.Getuid()), tmux.Socket))
	})
	e.O.Login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	e.O.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + root}
	e.O.SrcDir = filepath.Join(root, "src")
	jira.JiraOpsOf(e.Srv).AutoFetch = false
	e.Rv = serverpkg.ReviewsOf(e.Srv).(*Reviews)
	e.Rv.StopDispatch() // the tests send the queued rounds themselves (dispatchOnce)
	return e
}

// Terminals gives the ticket routes a private tmux server, cbt-reviews-<random>, whose claude is a
// stand-in recording its arguments in the file it returns.
func (e *ReviewEnv) Terminals(t *testing.T) (*terminal.TmuxCtl, string) {
	t.Helper()
	return e.terminalsOn(t, terminal.StartReviewTmux(t, "cbt-reviews-"+textx.RandomHex(4)))
}

// terminalsOn is terminals on the private tmux server tc.
func (e *ReviewEnv) terminalsOn(t *testing.T, tc *terminal.TmuxCtl) (*terminal.TmuxCtl, string) {
	t.Helper()
	record := filepath.Join(e.Root, "claude-args")
	e.O.Term = &terminal.Terminals{S: e.Srv, Tmux: tc, Shell: testkit.TestShell(t), Host: "test-host",
		Claude: []string{"/bin/sh", "-c", `printf '%s\n' "$@" > "$0.part" && mv "$0.part" "$0"; exec sleep 300`, record}}
	e.O.EnterDelay = 0
	return tc, record
}

// Session starts a claude session working in workspace, the ticket session of ticket when one is
// given, on conversation ReviewConv and running argv, and returns its pane's process; 0 once that
// exited.
func (e *ReviewEnv) Session(t *testing.T, tc *terminal.TmuxCtl, name, ticket, workspace string, argv ...string) int {
	t.Helper()
	return e.sessionSized(t, tc, name, ticket, workspace, terminal.DefaultCols, terminal.DefaultRows, argv...)
}

// sessionSized is session in a terminal of cols by rows.
func (e *ReviewEnv) sessionSized(t *testing.T, tc *terminal.TmuxCtl, name, ticket, workspace string, cols, rows int, argv ...string) int {
	t.Helper()
	tags := [][2]string{{"@cb_kind", keys.SessionClaude}, {"@cb_claude_session", testkit.ReviewConv}, {"@cb_workspace", workspace}, {"@cb_role", terminal.AdhocRole}}
	if ticket != "" {
		tags = append(tags[:3], [2]string{"@cb_role", terminal.TicketRole}, [2]string{"@cb_ticket", ticket})
	}
	if err := tc.NewSession(terminal.NewSessionCmd{Name: name, Dir: e.Root, Cols: cols, Rows: rows, Argv: argv, Tags: tags, KeepDead: true}); err != nil {
		t.Fatal(err)
	}
	pid, _ := strconv.Atoi(terminal.MustTmux(t, tc, "list-panes", "-t", terminal.TargetPane(name), "-F", "#{pane_pid}"))
	return pid
}

// Reader starts a claude session whose program writes the first line typed into it to the file it
// returns, registered in Claude's registry with status.
func (e *ReviewEnv) Reader(t *testing.T, tc *terminal.TmuxCtl, name, ticket, workspace, status string) (pid int, typed string) {
	t.Helper()
	typed = filepath.Join(e.Root, name+".typed")
	if pid = e.Session(t, tc, name, ticket, workspace, "/bin/sh", "-c", `IFS= read -r line; printf '%s\n' "$line" > "$0"; exec sleep 300`, typed); pid <= 0 {
		t.Fatalf("%s has no process", name)
	}
	e.Register(t, pid, status)
	return pid, typed
}

func (e *ReviewEnv) Register(t *testing.T, pid int, status string) {
	t.Helper()
	ledger.WriteProc(t, e.Srv.Cfg.ClaudeSessionsDir, pid, ledger.ClaudeProc{PID: pid, SessionID: testkit.ReviewConv, ProcStart: testkit.ProcStartOf(t, pid),
		Kind: "interactive", Status: status, WaitingFor: map[string]string{terminal.ClaudeWaiting: "permission prompt"}[status]})
}

func (e *ReviewEnv) Get(t *testing.T, ws string) ReviewView {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/reviews?"+url.Values{"workspace": {ws}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET review: %d %s", rec.Code, rec.Body)
	}
	return testkit.Decode[ReviewView](t, rec)
}

func (e *ReviewEnv) Comment(t *testing.T, body map[string]any) ReviewComment {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("comment %v: %d %s", body, rec.Code, rec.Body)
	}
	return testkit.Decode[ReviewComment](t, rec)
}

func (e *ReviewEnv) Update(t *testing.T, body map[string]any) ReviewComment {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/update", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("update %v: %d %s", body, rec.Code, rec.Body)
	}
	return testkit.Decode[ReviewComment](t, rec)
}

func (e *ReviewEnv) Submit(t *testing.T, body map[string]any) github.ReviewSent {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/submit", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("submit %v: %d %s", body, rec.Code, rec.Body)
	}
	return testkit.Decode[github.ReviewSent](t, rec)
}

// Save writes content over a workspace's file as the editor saves it, through PUT /api/file.
func (e *ReviewEnv) Save(t *testing.T, project, path, content string) {
	t.Helper()
	base := serverpkg.NewFileBase
	if data, err := os.ReadFile(path); err == nil {
		base = lsp.ContentHash(data)
	}
	if rec := testkit.EditPut(e.Mux, path, base, content, "project", project); rec.Code != http.StatusOK {
		t.Fatalf("save %s: %d %s", path, rec.Code, rec.Body)
	}
}

func CommentOf(t *testing.T, v ReviewView, id string) ReviewComment {
	t.Helper()
	for _, c := range v.Comments {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("no comment %s in %+v", id, v.Comments)
	return ReviewComment{}
}
