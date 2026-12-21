package terminal

import (
	"net/http"
	"path/filepath"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestLaunchFlags(t *testing.T) {
	for launch, want := range map[string][2]string{
		`["claude","--model","opus","--permission-mode","plan","go"]`: {"opus", "plan"},
		`["claude","--model","sonnet"]`:                               {"sonnet", ""},
		`["claude","--model"]`:                                        {"", ""},
		`["claude"]`:                                                  {"", ""},
		``:                                                            {"", ""},
		`not json`:                                                    {"", ""},
	} {
		if model, mode := LaunchFlags(launch); model != want[0] || mode != want[1] {
			t.Errorf("LaunchFlags(%q) = %q, %q, want %v", launch, model, mode, want)
		}
	}
}

// Relaunch restarts a running claude on its conversation with the model and permission mode asked
// for, and the session then reports them.
func TestSessionsAPI_Relaunch(t *testing.T) {
	projects := t.TempDir()
	tm, mux := NewTestTerminals(t, &configpkg.Config{ClaudeProjectsDir: projects, SpacesDir: testkit.RealTempDir(t)})
	claude, record := testkit.ClaudeStandIn(t, "")
	tm.Claude = claude
	ws := testkit.RealTempDir(t)
	testkit.WriteFile(t, filepath.Join(projects, NonSlugChar.ReplaceAllString(ws, "-"), testkit.TestSessionID+".jsonl"),
		`{"type":"user","cwd":"`+ws+`","message":{"role":"user","content":"hi"}}`+"\n")
	start := func(name, kind, conv string) {
		t.Helper()
		if err := tm.Tmux.NewSession(NewSessionCmd{Name: name, Dir: ws, Cols: 80, Rows: 24, Argv: []string{"/bin/sh", "-c", "exec sleep 300"}, KeepDead: true,
			Tags: SessionTags(ws, "", kind, AdhocRole, conv, []string{"claude", "--model", "sonnet"})}); err != nil {
			t.Fatal(err)
		}
	}
	start("ws-1", keys.SessionClaude, testkit.TestSessionID)
	start("ws-sh", keys.SessionShell, "")
	const unwritten = "905e1297-e8ea-4c89-a4cf-9f5d821e262f"
	start("ws-2", keys.SessionClaude, unwritten)
	if s, err := tm.Session("ws-1"); err != nil || s.Model != "sonnet" || s.PermissionMode != "" {
		t.Fatalf("the session before: %+v, %v", s, err)
	}

	rec := testkit.Call(t, mux, "POST", "/api/sessions/relaunch", map[string]any{"name": "ws-1", "model": "opus", "permissionMode": "plan"})
	if rec.Code != http.StatusOK {
		t.Fatalf("relaunch: %d %s", rec.Code, rec.Body)
	}
	want := "--resume\n" + testkit.TestSessionID + "\n-n\nws-1\n--settings\n" + InProcessTeammates + "\n--model\nopus\n--permission-mode\nplan\nenv truecolor 1\n"
	if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 1 && r[0] == want }) {
		t.Fatalf("claude ran with %q, want %q", testkit.Runs(record), want)
	}
	if s, err := tm.Session("ws-1"); err != nil || s.Dead || s.Model != "opus" || s.PermissionMode != "plan" || s.ClaudeSession != testkit.TestSessionID {
		t.Errorf("the relaunched session %+v, %v", s, err)
	}

	if rec := testkit.Call(t, mux, "POST", "/api/sessions/relaunch", map[string]any{"name": "ws-2", "model": "haiku"}); rec.Code != http.StatusOK {
		t.Fatalf("relaunch before the first prompt: %d %s", rec.Code, rec.Body)
	}
	// no mode picked: Settings', auto while unset
	fresh := "--session-id\n" + unwritten + "\n-n\nws-2\n--settings\n" + InProcessTeammates + "\n--model\nhaiku\n--permission-mode\nauto\nenv truecolor 1\n"
	if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 2 && r[1] == fresh }) {
		t.Fatalf("a conversation not written yet starts afresh: %q, want %q", testkit.Runs(record), fresh)
	}

	got := testkit.Decode[sessionLaunch](t, testkit.Call(t, mux, "GET", "/api/sessions/launch?name=ws-1", nil))
	if want := (sessionLaunch{Name: "ws-1", Model: "opus", PermissionMode: "plan"}); got != want {
		t.Errorf("GET launch = %+v, want %+v", got, want)
	}
	if got := testkit.Decode[sessionLaunch](t, testkit.Call(t, mux, "GET", "/api/sessions/launch?name=ws-sh", nil)); !got.Fixed {
		t.Errorf("a shell's launch is fixed: %+v", got)
	}
	if rec := testkit.Call(t, mux, "GET", "/api/sessions/launch?name=nosuch", nil); rec.Code != http.StatusNotFound {
		t.Errorf("launch of no session: %d", rec.Code)
	}

	for _, tc := range []struct {
		body map[string]any
		code int
	}{
		{map[string]any{"name": "ws-1", "permissionMode": "everything"}, http.StatusBadRequest},
		{map[string]any{"name": "ws-1", "model": "no such model"}, http.StatusBadRequest},
		{map[string]any{"name": "ws-sh", "model": "opus"}, http.StatusBadRequest},
		{map[string]any{"name": "nosuch", "model": "opus"}, http.StatusNotFound},
		{map[string]any{"name": "a:b"}, http.StatusBadRequest},
	} {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions/relaunch", tc.body); rec.Code != tc.code {
			t.Errorf("%v: %d, want %d (%s)", tc.body, rec.Code, tc.code, rec.Body)
		}
	}
	if len(testkit.Runs(record)) != 2 {
		t.Errorf("a refused relaunch ran claude: %q", testkit.Runs(record))
	}
}

// A ticket session that a ticket_command stands in for keeps its launch: Workbench does not word it.
func TestSessionsAPI_RelaunchStandIn(t *testing.T) {
	cmd, _ := testkit.FakeClaude(t, "")
	_, mux := NewTestTerminals(t, configpkg.TicketsConfig(t, cmd))
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-7"}); rec.Code != http.StatusOK {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/relaunch", map[string]any{"name": "PROJ-7-1", "model": "opus"}); rec.Code != http.StatusConflict {
		t.Errorf("a stand-in: %d, want 409 (%s)", rec.Code, rec.Body)
	}
	if got := testkit.Decode[sessionLaunch](t, testkit.Call(t, mux, "GET", "/api/sessions/launch?name=PROJ-7-1", nil)); !got.Fixed {
		t.Errorf("a stand-in's launch is fixed: %+v", got)
	}
}
