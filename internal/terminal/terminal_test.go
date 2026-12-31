//go:build darwin || linux

package terminal

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

var terminalRoutes = []string{
	"GET /api/sessions", "POST /api/sessions", "DELETE /api/sessions", "POST /api/sessions/end", "POST /api/sessions/ticket",
	"POST /api/sessions/resume", "POST /api/sessions/resume-claude", "POST /api/sessions/clear", "POST /api/sessions/paste",
	"GET /api/terminal/ws",
}

func TestRegisterTerminals_OnlyLoopbackUnlessAllowed(t *testing.T) {
	for _, tc := range []struct {
		listen string
		allow  bool
		want   bool
	}{
		{"127.0.0.1:7878", false, true},
		{"localhost:7878", false, true},
		{"[::1]:7878", false, true},
		{"0.0.0.0:7878", false, false},
		{"[::]:7878", false, false},
		{"192.168.1.5:7878", false, false},
		{"0.0.0.0:7878", true, true},
		{"", false, false},
	} {
		mux := http.NewServeMux()
		s := server.ServerWith(&configpkg.Config{Listen: tc.listen, AllowRemoteTerminals: tc.allow})
		registerTerminals(s, mux)
		if got := claudeSessionTaggerFor(s) != nil; got != tc.want {
			t.Errorf("listen %q, allow_remote_terminals %v: claude session tagger = %v, want %v", tc.listen, tc.allow, got, tc.want)
		}
		for _, route := range terminalRoutes {
			method, path, _ := strings.Cut(route, " ")
			if _, pattern := mux.Handler(httptest.NewRequest(method, path, nil)); (pattern == route) != tc.want {
				t.Errorf("listen %q, allow_remote_terminals %v: %s registered = %v, want %v", tc.listen, tc.allow, route, pattern == route, tc.want)
			}
		}
	}
}

// A stop waits for what registering the terminals starts, the first Ready writing the tmux config
// under XDG_CACHE_HOME, however long a loaded machine stalls it: once the server stopped nothing
// writes there, so a test's temp dir holding the cache is removed whole.
func TestRegisterTerminals_StopWaitsForTheFirstReady(t *testing.T) {
	if FindTmux() == "" {
		t.Skip("no tmux")
	}
	cache := testkit.RealTempDir(t)
	t.Setenv("XDG_CACHE_HOME", cache)
	s := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TicketsDir: filepath.Join(cache, "tickets"), TmuxSocket: "cbt-stop-" + textx.RandomHex(6)})
	StallStartup(t, s, 20*time.Second)
	registerTerminals(s, http.NewServeMux())
	testkit.StopFeatures(t, s.StopFeatures)
	if _, err := os.Stat(tmuxConfPath(os.Getenv)); err != nil {
		t.Errorf("the stop returned before the first Ready wrote the tmux config: %v", err)
	}
}

// The startup sweep reads the config as it was when it ran, away from the Settings page's writes: a
// save while it reads (each records its key's source, which the tickets dir's lookup reads) is no
// race (go test -race tells).
func TestRegisterTerminals_SweepReadsAwayFromASettingsSave(t *testing.T) {
	if FindTmux() == "" {
		t.Skip("no tmux")
	}
	root := testkit.RealTempDir(t)
	t.Setenv("XDG_CACHE_HOME", filepath.Join(root, "cache"))
	path := filepath.Join(root, "cfg", "config.json")
	testkit.WriteFile(t, path, "{}")
	s := server.ServerWith(&configpkg.Config{Path: path, Listen: "127.0.0.1:7878", TicketsDir: filepath.Join(root, "tickets"), TmuxSocket: "cbt-sweep-" + textx.RandomHex(6)})
	registerTerminals(s, http.NewServeMux())
	if err := s.ApplySettings(map[string]json.RawMessage{"refresh_every": json.RawMessage(strconv.Quote("30m"))}); err != nil {
		t.Fatal(err)
	}
	s.StopFeatures(time.Now().Add(10 * time.Second))
	if got := [2]string{s.Cfg.RefreshEvery, s.Cfg.Sources["refresh_every"]}; got != [2]string{"30m", configpkg.SourceConfig} {
		t.Errorf("refresh_every after the save, and its source = %q", got)
	}
}

// Session mutations from another origin are refused even when nothing in front checks them.
func TestTerminalRoutes_RefuseCrossOriginMutations(t *testing.T) {
	ws := t.TempDir()
	_, mux := NewTestTerminals(t, &configpkg.Config{})
	for _, tc := range []struct {
		name    string
		headers map[string]string
		code    int
	}{
		{"another localhost port", map[string]string{"Sec-Fetch-Site": "same-site"}, http.StatusForbidden},
		{"another site", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
		{"origin mismatch", map[string]string{"Origin": "http://evil.example"}, http.StatusForbidden},
		{"same origin", map[string]string{"Sec-Fetch-Site": "same-origin"}, http.StatusOK},
		{"no browser headers", nil, http.StatusOK},
	} {
		req := httptest.NewRequest("POST", "/api/sessions?"+url.Values{"kind": {"shell"}, "workspace": {ws}}.Encode(), nil)
		for k, v := range tc.headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.code {
			t.Errorf("%s: code %d, want %d (%s)", tc.name, rec.Code, tc.code, strings.TrimSpace(rec.Body.String()))
		}
	}
}

func TestTermSize(t *testing.T) {
	for _, tc := range []struct {
		cols, rows string
		c, r       int
	}{
		{"120", "40", 120, 40}, {"2", "2", 2, 2}, {"1000", "1000", 1000, 1000},
		{"", "", 80, 24}, {"0", "0", 80, 24}, {"1", "40", 80, 24}, {"1001", "40", 80, 24}, {"x", "40", 80, 24}, {"-5", "40", 80, 24},
	} {
		if c, r := TermSize(tc.cols, tc.rows); c != tc.c || r != tc.r {
			t.Errorf("termSize(%q, %q) = %d, %d; want %d, %d", tc.cols, tc.rows, c, r, tc.c, tc.r)
		}
	}
}

func TestTerminalWS_Refusals(t *testing.T) {
	tm, mux := NewTestTerminals(t, &configpkg.Config{})
	if err := tm.Tmux.NewSession(NewSessionCmd{Name: "here", Dir: t.TempDir(), Cols: 80, Rows: 24, Argv: testkit.Sleeper}); err != nil {
		t.Fatal(err)
	}
	upgrade := http.Header{"Connection": {"Upgrade"}, "Upgrade": {"websocket"}, "Sec-Websocket-Version": {"13"}, "Sec-Websocket-Key": {"dGhlIHNhbXBsZSBub25jZQ=="}}
	for _, tc := range []struct {
		name, origin, session string
		upgrade               bool
		code                  int
	}{
		{"no origin", "", "here", true, http.StatusForbidden},
		{"another site", "http://evil.example", "here", true, http.StatusForbidden},
		{"another port", "http://localhost:3000", "here", true, http.StatusForbidden},
		{"bad name", "http://127.0.0.1:7878", "a.b", true, http.StatusBadRequest},
		{"no such session", "http://127.0.0.1:7878", "nosuch", true, http.StatusNotFound},
		{"prefix of a session", "http://localhost:7878", "her", true, http.StatusNotFound},
		{"not an upgrade", "http://127.0.0.1:7878", "here", false, http.StatusBadRequest},
	} {
		req := httptest.NewRequest("GET", "/api/terminal/ws?name="+url.QueryEscape(tc.session), nil)
		if tc.upgrade {
			for k, v := range upgrade {
				req.Header[k] = v
			}
		}
		if tc.origin != "" {
			req.Header.Set("Origin", tc.origin)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.code {
			t.Errorf("%s: code %d, want %d (%s)", tc.name, rec.Code, tc.code, strings.TrimSpace(rec.Body.String()))
		}
	}
}

// The terminal end to end, through the session cookie check: create a shell session with the
// API, attach a WebSocket, type, resize, detach, reattach, and see the close when the session
// is killed.
func TestTerminalE2E(t *testing.T) {
	srv := httptest.NewUnstartedServer(nil)
	addr := srv.Listener.Addr().String()
	tm, mux := NewTestTerminals(t, &configpkg.Config{Listen: addr, Password: "pw", Secret: "secret"})
	srv.Config.Handler = tm.S.Auth(mux)
	srv.Start()
	t.Cleanup(srv.Close)
	cookie := (&http.Cookie{Name: server.CookieName(tm.S.Cfg.Listen), Value: tm.S.SessionToken()}).String()
	header := http.Header{"Origin": {"http://" + addr}, "Cookie": {cookie}}
	api := func(method, path string, body any) map[string]any {
		t.Helper()
		data, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(string(data)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", cookie)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var v map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&v); err != nil || resp.StatusCode != http.StatusOK {
			t.Fatalf("%s %s: %d, %v", method, path, resp.StatusCode, err)
		}
		return v
	}
	tmux := func(args ...string) string { return MustTmux(t, tm.Tmux, args...) }
	screen := func() []string { return strings.Split(tmux("capture-pane", "-p", "-t", TargetPane("e2e-sh-1")), "\n") }
	onScreen := func(line string) bool { return slices.Contains(screen(), line) }
	clients := func() []string {
		out, _ := tm.Tmux.Run([]string{"list-clients", "-t", TargetSession("e2e-sh-1"), "-F", "#{client_width}x#{client_height} utf8=#{client_utf8}"})
		return strings.Fields(out)
	}

	ws := testkit.RealTempDir(t)
	tm.S.Projects["e2e"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "e2e", Path: ws}}
	name, _ := api("POST", "/api/sessions", map[string]any{"kind": "shell", "workspace": ws, "cols": 100, "rows": 30})["name"].(string)
	if name != "e2e-sh-1" {
		t.Fatalf("session %q", name)
	}
	wsPath := "/api/terminal/ws?name=" + name + "&cols=100&rows=30"
	if c, resp := server.DialWSTest(t, addr, wsPath, http.Header{"Origin": {"http://" + addr}}); c != nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("without the cookie: %v", resp.Status)
	}

	c, resp := server.DialWSTest(t, addr, wsPath, header)
	if c == nil {
		t.Fatalf("handshake: %s", resp.Status)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(clients()) == 2 }) {
		t.Fatal("no tmux client attached")
	}
	if got := clients(); got[0] != "100x30" || got[1] != "utf8=1" {
		t.Errorf("client %v, want 100x30 with UTF-8", got)
	}
	_ = c.Input("echo hi\r")
	if !testkit.Eventually(5*time.Second, func() bool { return onScreen("hi") && strings.Count(c.Output(), "hi") >= 2 }) {
		t.Fatalf("no hi: screen %q", screen())
	}
	_ = c.Input("echo ünï🚀\r")
	if !testkit.Eventually(5*time.Second, func() bool { return onScreen("ünï🚀") }) {
		t.Fatalf("no UTF-8 round trip: screen %q", screen())
	}

	_ = c.Control(map[string]any{"type": "resize", "cols": 90, "rows": 25})
	if !testkit.Eventually(5*time.Second, func() bool {
		return tmux("display-message", "-p", "-t", TargetPane(name), "#{window_width}x#{window_height}") == "90x25"
	}) {
		t.Fatal("the resize did not reach tmux")
	}
	_ = c.Input("stty size\r")
	if !testkit.Eventually(5*time.Second, func() bool { return onScreen("25 90") }) {
		t.Fatalf("the pane did not get the new size: screen %q", screen())
	}

	c.CloseWS()
	if !testkit.Eventually(5*time.Second, func() bool { return len(clients()) == 0 }) {
		t.Fatal("the tmux client stayed attached after the WebSocket closed")
	}
	if !tm.Tmux.HasSession(name) {
		t.Fatal("the session ended with its client")
	}
	if !testkit.Eventually(5*time.Second, func() bool { return !attachRunning(t, tm.Tmux.Socket) }) {
		t.Fatal("a tmux attach process was left behind")
	}

	c2, resp := server.DialWSTest(t, addr, wsPath, header)
	if c2 == nil {
		t.Fatalf("reattach: %s", resp.Status)
	}
	c2.WaitOutput(t, "hi", 5*time.Second) // tmux repaints the screen on attach
	_ = c2.Input("echo again\r")
	if !testkit.Eventually(5*time.Second, func() bool { return onScreen("again") }) {
		t.Fatalf("typing after reattaching: screen %q", screen())
	}

	api("DELETE", "/api/sessions?name="+name, nil)
	if code, reason := c2.WaitClosed(t, 5*time.Second); code != server.WSCloseNormal || reason != "terminal exited" {
		t.Errorf("close %d %q, want 1000 \"terminal exited\"", code, reason)
	}
}

// The wheel puts a shell's pane in tmux copy mode, where typed keys are lost. The page sends
// exit-copy-mode before it types, and the server leaves copy mode first; outside copy mode the
// message changes nothing.
func TestTerminalExitCopyMode(t *testing.T) {
	srv := httptest.NewUnstartedServer(nil)
	addr := srv.Listener.Addr().String()
	tm, mux := NewTestTerminals(t, &configpkg.Config{Listen: addr, Password: "pw", Secret: "secret"})
	srv.Config.Handler = tm.S.Auth(mux)
	srv.Start()
	t.Cleanup(srv.Close)
	ws := testkit.RealTempDir(t)
	if err := tm.Tmux.NewSession(NewSessionCmd{Name: "cm", Dir: ws, Cols: 80, Rows: 24, Argv: tm.Shell}); err != nil {
		t.Fatal(err)
	}
	header := http.Header{"Origin": {"http://" + addr}, "Cookie": {(&http.Cookie{Name: server.CookieName(tm.S.Cfg.Listen), Value: tm.S.SessionToken()}).String()}}
	c, resp := server.DialWSTest(t, addr, "/api/terminal/ws?name=cm&cols=80&rows=24", header)
	if c == nil {
		t.Fatalf("handshake: %s", resp.Status)
	}
	inMode := func() string {
		return MustTmux(t, tm.Tmux, "display-message", "-p", "-t", TargetPane("cm"), "#{pane_in_mode}")
	}
	onScreen := func(line string) bool {
		return slices.Contains(strings.Split(MustTmux(t, tm.Tmux, "capture-pane", "-p", "-t", TargetPane("cm")), "\n"), line)
	}
	_ = c.Input("seq 1 100\r")
	if !testkit.Eventually(5*time.Second, func() bool { return onScreen("100") }) {
		t.Fatal("the shell did not run seq")
	}
	MustTmux(t, tm.Tmux, "copy-mode", "-t", TargetPane("cm"))
	if inMode() != "1" {
		t.Fatal("the pane is not in copy mode")
	}
	_ = c.Control(map[string]any{"type": "exit-copy-mode"})
	_ = c.Input("echo left-copy-mode\r")
	if !testkit.Eventually(5*time.Second, func() bool { return onScreen("left-copy-mode") }) || inMode() != "0" {
		t.Fatalf("in mode %s, screen %q", inMode(), MustTmux(t, tm.Tmux, "capture-pane", "-p", "-t", TargetPane("cm")))
	}
	_ = c.Control(map[string]any{"type": "exit-copy-mode"})
	_ = c.Input("echo still-typing\r")
	if !testkit.Eventually(5*time.Second, func() bool { return onScreen("still-typing") }) {
		t.Fatal("typing after exit-copy-mode outside copy mode failed")
	}
}

// attachRunning reports whether a tmux client of the socket is still running.
func attachRunning(t *testing.T, socket string) bool {
	t.Helper()
	out, err := exec.Command("ps", "-axo", "command").Output()
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		if strings.Contains(line, "-L "+socket+" ") && strings.Contains(line, "attach-session") {
			return true
		}
	}
	return false
}
