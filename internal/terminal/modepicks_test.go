package terminal

import (
	"cmp"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

var runMode = regexp.MustCompile(`(?m)^--permission-mode\n(\w+)$`)

// An explicit permission mode lasts for the session's life: a session started with one resumes,
// resumes by its conversation, restarts with another model and comes back after Workbench restarts in
// it, whatever Settings says by then; one started on Settings' mode does each in Settings' mode as it
// is at that time. A mode the restart menu picks is the session's own from then on, and follows the
// session onto another conversation.
func TestSessionModeLastsForItsLife(t *testing.T) {
	for _, tc := range []struct {
		name, pick, want string
	}{
		{"started on Settings' mode", "", "acceptEdits"},
		{"started with plan picked in the dialog", "plan", "plan"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := configpkg.TicketsConfig(t, nil)
			cfg.TicketDefaults.PermissionMode = "auto"
			tm, mux := NewTestTerminals(t, cfg)
			claude, record := testkit.ClaudeStandIn(t, "3")
			tm.Claude = claude
			in := map[string]any{"ticket": "PROJ-40"}
			if tc.pick != "" {
				in["permissionMode"] = tc.pick
			}
			rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", in)
			if rec.Code != http.StatusOK {
				t.Fatalf("start: %d %s", rec.Code, rec.Body)
			}
			started := testkit.Decode[map[string]string](t, rec)
			name, sid := started["name"], started["sessionId"]
			// ran waits for the nth claude run and for its session to exit, and answers its mode
			ran := func(n int, session string) string {
				t.Helper()
				if !testkit.Eventually(5*time.Second, func() bool {
					s, err := tm.Session(session)
					return len(testkit.Runs(record)) == n && err == nil && s.Dead
				}) {
					t.Fatalf("run %d: %q", n, testkit.Runs(record))
				}
				m := runMode.FindStringSubmatch(testkit.Runs(record)[n-1])
				if m == nil {
					return ""
				}
				return m[1]
			}
			call := func(path string, body map[string]any) *httptest.ResponseRecorder {
				t.Helper()
				rec := testkit.Call(t, mux, "POST", path, body)
				if rec.Code != http.StatusOK {
					t.Fatalf("%s %v: %d %s", path, body, rec.Code, rec.Body)
				}
				return rec
			}

			got := []string{ran(1, name)}
			tm.S.Cfg.TicketDefaults.PermissionMode = "acceptEdits" // Settings changes after the start
			testkit.WriteTranscript(t, tm.S.Cfg.ClaudeProjectsDir, sid)
			call("/api/sessions/resume", map[string]any{"name": name})
			got = append(got, ran(2, name))
			call("/api/sessions/relaunch", map[string]any{"name": name, "model": "opus"})
			got = append(got, ran(3, name))
			tm.S.Projects["code"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "code", Path: tm.SrcDir}}
			other := testkit.Decode[map[string]string](t, call("/api/sessions/resume-claude", map[string]any{"id": sid, "cwd": tm.SrcDir, "ticket": "PROJ-40"}))["name"]
			got = append(got, ran(4, other))
			restarted := &Terminals{S: tm.S} // Workbench restarted: the picks are read back from disk
			got = append(got, restarted.SessionMode(sid))
			if want := []string{cmp.Or(tc.pick, "auto"), tc.want, tc.want, tc.want, tc.want}; !slices.Equal(got, want) {
				t.Errorf("start, resume, model restart, resume-claude, after a restart: %q, want %q", got, want)
			}

			// the restart menu's Permissions: the session's own mode from then on
			call("/api/sessions/relaunch", map[string]any{"name": name, "permissionMode": "bypassPermissions"})
			picked := []string{ran(5, name)}
			tm.S.Cfg.TicketDefaults.PermissionMode = "default"
			call("/api/sessions/resume", map[string]any{"name": name})
			picked = append(picked, ran(6, name))
			const next = "905e1297-e8ea-4c89-a4cf-9f5d821e262f"
			if err := tm.setClaudeSession(name, next); err != nil {
				t.Fatal(err)
			}
			picked = append(picked, tm.SessionMode(next))
			if want := []string{"bypassPermissions", "bypassPermissions", "bypassPermissions"}; !slices.Equal(picked, want) {
				t.Errorf("relaunched with a mode, resumed, moved to another conversation: %q, want %q", picked, want)
			}
		})
	}
}

// The picks do not pile up: killing a session forgets its conversation's pick at once, and the sweep at
// start removes a pick older than PickMaxAge that neither a session (alive or dead) nor the ledger
// knows; a younger one, or one a session or a ticket still knows, stays.
func TestPicksPruned(t *testing.T) {
	tm, mux := NewTestTerminals(t, configpkg.TicketsConfig(t, nil))
	now := time.Now()
	ws := testkit.RealTempDir(t)
	type row struct {
		name, id string
		age      time.Duration
		session  bool // a tmux session is on the conversation
		ledger   bool // a ticket in the ledger knows the conversation
		killed   bool // its session is killed (DELETE /api/sessions)
		kept     bool
	}
	rows := []row{
		{name: "young, no session knows it", id: "11111111-1111-4111-8111-111111111111", age: 24 * time.Hour, kept: true},
		{name: "old, kept while its session is alive", id: "22222222-2222-4222-8222-222222222222", age: 40 * 24 * time.Hour, session: true, kept: true},
		{name: "old, kept while its ticket is in the ledger", id: "33333333-3333-4333-8333-333333333333", age: 40 * 24 * time.Hour, ledger: true, kept: true},
		{name: "pruned by age: old, no session knows it", id: "44444444-4444-4444-8444-444444444444", age: 40 * 24 * time.Hour},
		{name: "pruned on clean-up: its session killed", id: "55555555-5555-4555-8555-555555555555", age: time.Hour, session: true, killed: true},
	}
	for i, r := range rows {
		KeepPick(t, tm, r.id, "plan")
		at := now.Add(-r.age)
		if err := os.Chtimes(filepath.Join(tm.pickDir(), r.id), at, at); err != nil {
			t.Fatal(err)
		}
		if r.session {
			name := fmt.Sprintf("pick-%d", i)
			if err := tm.Tmux.NewSession(NewSessionCmd{Name: name, Dir: ws, Cols: 80, Rows: 24, Argv: testkit.Sleeper, KeepDead: true,
				Tags: SessionTags(ws, "", keys.SessionClaude, AdhocRole, r.id, nil)}); err != nil {
				t.Fatal(err)
			}
			if r.killed {
				if rec := testkit.Call(t, mux, "DELETE", "/api/sessions?name="+name, nil); rec.Code != http.StatusOK {
					t.Fatalf("kill %s: %d %s", name, rec.Code, rec.Body)
				}
			}
		}
	}
	gone := tm.SweepPicks(now, func(id string) bool {
		return slices.ContainsFunc(rows, func(r row) bool { return r.ledger && r.id == id })
	})
	for _, r := range rows {
		if kept := tm.pickOf(r.id) == "plan"; kept != r.kept {
			t.Errorf("%s: kept %v, want %v", r.name, kept, r.kept)
		}
	}
	if !slices.Equal(gone, []string{rows[3].id}) {
		t.Errorf("the sweep removed %q, want the old one no session knows", gone)
	}
}
