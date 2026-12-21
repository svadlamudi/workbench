//go:build darwin || linux

package jira

import (
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	terminalpkg "github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

// TicketEnv is a server with the ticket routes, working on a copy of testdata/tickets: main clones
// under src (web, api, docs), T-1's space holding a worktree of web, and stand-ins for the
// ticket CLI and gh.
type TicketEnv struct {
	Root, Src, Spaces, Tickets, Bin, CLILog, GHLog, gate string                 `json:"-"`
	Srv                                                  *serverpkg.Server      `json:"-"`
	Mux                                                  *http.ServeMux         `json:"-"`
	O                                                    *tickettool.TicketTool `json:"-"`
}

func NewTicketEnv(t *testing.T) *TicketEnv {
	t.Helper()
	testkit.GitEnv(t)
	root := testkit.RealTempDir(t)
	testkit.CacheHome(t, filepath.Join(root, "cache")) // where the terminals write their tmux config
	e := &TicketEnv{Root: root, Src: filepath.Join(root, "src"), Spaces: filepath.Join(root, "ws"), Bin: filepath.Join(root, "bin"),
		CLILog: filepath.Join(root, "ticket.log"), GHLog: filepath.Join(root, "gh.log"), gate: filepath.Join(root, "gate")}
	e.Tickets = testkit.CopyTicketFixtures(t, filepath.Join(root, "tickets"), e.Src, e.Spaces)
	web := filepath.Join(e.Src, "web")
	testkit.CloneAt(t, web, "git@github.com:example/web.git")
	testkit.CloneAt(t, filepath.Join(e.Src, "api"), "https://github.com/example/api.git")
	testkit.CloneAt(t, filepath.Join(e.Src, "docs"), "/srv/git/docs.git")
	testkit.Git(t, web, "worktree", "add", "-q", "-b", "me/T-1", filepath.Join(e.Spaces, "T-1", "web"))
	testkit.Git(t, web, "branch", "me/T-4")
	textx.WriteScript(t, filepath.Join(e.Bin, "ticket"), testkit.StandInTicket, "@DIR@", e.Tickets, "@LOG@", e.CLILog, "@GATE@", e.gate, "@WEB@", web,
		"@SPACES@", e.Spaces)
	textx.WriteScript(t, filepath.Join(e.Bin, "gh"), testkit.StandInGH, "@LOG@", e.GHLog)

	claude := filepath.Join(root, "claude")
	e.Srv = serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TicketsDir: e.Tickets, SpacesDir: e.Spaces, TicketCLI: filepath.Join(e.Bin, "ticket"),
		TmuxSocket: "cbt-names-" + textx.RandomHex(6), ClaudeSessionsDir: filepath.Join(claude, "sessions"), ClaudeProjectsDir: filepath.Join(claude, "projects")})
	e.Mux = http.NewServeMux()
	e.Srv.Routes(e.Mux, http.NotFoundHandler())
	if tickettool.TicketToolOf(e.Srv) == nil {
		registerLowJira(e.Srv, e.Mux)
	}
	e.O = tickettool.TicketToolOf(e.Srv)
	e.O.Login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	e.O.Env = []string{"PATH=" + e.Bin + ":/usr/bin:/bin", "HOME=" + root}
	e.O.SrcDir = e.Src
	// the server's own goroutines (the terminals' first Ready writes the tmux config under
	// XDG_CACHE_HOME) end before root is removed: cleanups run last first
	t.Cleanup(func() { e.Srv.StopFeatures(time.Now().Add(10 * time.Second)) })
	return e
}

// OpenGate makes the stand-in's board wait until release is called.
func (e *TicketEnv) OpenGate(t *testing.T) (release func()) {
	t.Helper()
	if err := syscall.Mkfifo(e.gate, 0o600); err != nil {
		t.Fatal(err)
	}
	return func() {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			f, err := os.OpenFile(e.gate, os.O_WRONLY, 0) // blocks until board opens it
			if err == nil {
				_, err = f.WriteString("go\n")
				f.Close()
			}
			done <- err
		}()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(30 * time.Second):
			t.Fatal("board never read the gate")
		}
		_ = os.Remove(e.gate)
	}
}

// NewCloseOutEnv is a ticket env without the fixture tickets, whose ticket CLI is StandInCloseOut and
// whose terminals are a private tmux server.
func NewCloseOutEnv(t *testing.T) (*TicketEnv, *terminalpkg.TmuxCtl) {
	t.Helper()
	e := NewTicketEnv(t)
	for _, key := range []string{"T-1", "T-2", "T-3", "T-4", "T-5"} {
		if err := os.Remove(filepath.Join(e.Tickets, key+".json")); err != nil {
			t.Fatal(err)
		}
	}
	textx.WriteScript(t, e.Srv.Cfg.TicketCLI, testkit.StandInCloseOut, "@DIR@", e.Tickets, "@LOG@", e.CLILog)
	tc := terminalpkg.StartTestTmux(t)
	e.O.Term = &terminalpkg.Terminals{S: e.Srv, Tmux: tc, Shell: testkit.TestShell(t), Host: "test-host"}
	return e, tc
}

// Ticket writes a ledger entry, with the Jira status and category of its jira_sync when given, read
// from Jira an hour ago.
func (e *TicketEnv) Ticket(t *testing.T, key, status, jira, category string) {
	t.Helper()
	e.TicketCompleted(t, key, status, jira, category, "2026-10-15")
}

// TicketCompleted writes a ledger entry as ticket does, completed on the given day.
func (e *TicketEnv) TicketCompleted(t *testing.T, key, status, jira, category, completed string) {
	t.Helper()
	sync := "null"
	if jira != "" {
		sync = fmt.Sprintf(`{"status": %q, "category": %q, "checked": %q}`, jira, category, timex.RFC3339(time.Now().Add(-time.Hour)))
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, key+".json"),
		fmt.Sprintf(`{"key": %q, "status": %q, "completed": %q, "jira_sync": %s}`, key, status, completed, sync))
}

// Terminal starts a session of the terminals for the ticket, tagged with its key, kind and space,
// running argv, and returns its pane's process.
func (e *TicketEnv) Terminal(t *testing.T, tc *terminalpkg.TmuxCtl, name, ticket, kind string, argv ...string) int {
	t.Helper()
	tags := [][2]string{{"@cb_ticket", ticket}, {"@cb_kind", kind}, {"@cb_workspace", filepath.Join(e.Spaces, ticket)}}
	if kind == keys.SessionClaude {
		tags = append(tags, [2]string{"@cb_role", terminalpkg.TicketRole})
	}
	if err := tc.NewSession(terminalpkg.NewSessionCmd{Name: name, Dir: e.Root, Cols: 80, Rows: 24, Argv: argv, Tags: tags, KeepDead: true}); err != nil {
		t.Fatal(err)
	}
	return terminalpkg.PanePID(t, tc, name)
}

// SessionNames lists the terminals' sessions by name.
func (e *TicketEnv) SessionNames(t *testing.T) []string {
	t.Helper()
	list, err := e.O.Term.Sessions()
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, s := range list {
		names = append(names, s.Name)
	}
	slices.Sort(names)
	return names
}

// Notes lists the tickets a refresh could not close out, as TicketOps keeps them.
func (e *TicketEnv) Notes() []string {
	e.O.Mu.Lock()
	defer e.O.Mu.Unlock()
	return slices.Sorted(maps.Keys(e.O.Notes))
}
