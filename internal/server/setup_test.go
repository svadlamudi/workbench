package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/writes"
)

func fakeBin(t *testing.T, dir string, tools map[string]string) {
	t.Helper()
	for name, body := range tools {
		path := filepath.Join(dir, name)
		testkit.WriteFile(t, path, "#!/bin/sh\n"+body+"\n")
		if err := os.Chmod(path, 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func TestProbeSetupFindsTools(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	fakeBin(t, bin, map[string]string{
		"git":    `echo "git version 2.47.0"`,
		"gh":     `[ "$1 $2" = "config get" ] && echo alex`,
		"claude": "exit 0",
	})
	testkit.WriteFile(t, filepath.Join(dir, ".claude.json"), "{}")
	c := &configpkg.Config{Path: filepath.Join(dir, "config.json"), LoginShell: standInShell(t, t.TempDir(), `shift; script=$1; shift; exec /bin/sh -c "$script" "$@"`)}
	p := ProbeSetup(c, []string{"PATH=" + bin + ":/usr/bin:/bin", "HOME=" + dir}, 10*time.Second)
	want := SetupProbe{Git: ToolProbe{true, "2.47.0"}, GH: ToolProbe{true, "alex"}, Claude: ToolProbe{true, "signed in"}}
	if p.Git != want.Git || p.GH != want.GH || p.Claude != want.Claude || p.Codex.Found || p.Twg.Found || p.Failed != "" {
		t.Errorf("probe = %+v, want %+v", p, want)
	}
	slow := &configpkg.Config{Path: c.Path, LoginShell: standInShell(t, t.TempDir(), "sleep 5")}
	if p := ProbeSetup(slow, nil, 300*time.Millisecond); p.Failed == "" || p.Git.Found {
		t.Errorf("a probe that timed out: %+v", p)
	}
}

func TestProbeSetupLooksAtTheConfiguredAgentsFirst(t *testing.T) {
	dir := t.TempDir()
	onPath, own := filepath.Join(dir, "bin"), filepath.Join(dir, "own")
	fakeBin(t, onPath, map[string]string{"git": `echo "git version 2.47.0"`})
	fakeBin(t, own, map[string]string{"agent": "exit 0", "codex-cli": "exit 0"})
	shell := standInShell(t, t.TempDir(), `shift; script=$1; shift; exec /bin/sh -c "$script" "$@"`)
	env := []string{"PATH=" + onPath + ":/usr/bin:/bin", "HOME=" + dir}
	for _, tc := range []struct {
		name              string
		agent, codex      []string
		wantClaude, wantX bool
	}{
		{"configured paths off the PATH", []string{filepath.Join(own, "agent"), "--flag"}, []string{filepath.Join(own, "codex-cli")}, true, true},
		{"nothing configured, nothing on the PATH", nil, nil, false, false},
		{"a configured path that is not there", []string{filepath.Join(own, "gone")}, []string{filepath.Join(own, "gone")}, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := &configpkg.Config{Path: filepath.Join(dir, "config.json"), LoginShell: shell, AgentCmd: tc.agent, CodexCmd: tc.codex}
			p := ProbeSetup(c, env, 10*time.Second)
			if p.Claude.Found != tc.wantClaude || p.Codex.Found != tc.wantX || !p.Git.Found || p.Failed != "" {
				t.Errorf("probe = %+v, want claude %v and codex %v", p, tc.wantClaude, tc.wantX)
			}
		})
	}
}

func TestSetupFinishWritesDefaults(t *testing.T) {
	s, mux := loadedServer(t, `{"password":"pw","secret":"s","extra":"kept"}`)
	if s.Cfg.IsSetupDone(s.Cfg.EffectiveTicketsDir()) {
		t.Skip("the test HOME has a ledger")
	}
	code, body := call(t, mux, "POST", "/api/setup/finish", `{"ticket_defaults":{"agent":"claude","plan":"high","qa_env":"sandbox","permission_mode":"auto","max_passes":6},"ui":{"ui.density":"compact"}}`)
	if code != 200 {
		t.Fatalf("finish: %d %s", code, body)
	}
	var onDisk map[string]any
	if err := json.Unmarshal([]byte(testkit.ReadText(t, s.Cfg.Path)), &onDisk); err != nil {
		t.Fatal(err)
	}
	if onDisk["setup_done"] != true || onDisk["extra"] != "kept" || onDisk["ui"].(map[string]any)["ui.density"] != "compact" {
		t.Errorf("config.json = %v", onDisk)
	}
	if !s.Cfg.SetupDone || s.Cfg.TicketDefaults.Passes() != 6 || s.Cfg.TicketDefaults.PermissionMode != "auto" {
		t.Errorf("not live: %+v", s.Cfg.TicketDefaults)
	}
	if code, body := call(t, mux, "POST", "/api/setup/finish", `{"ticket_defaults":{"max_passes":99}}`); code != 400 {
		t.Errorf("a bad max_passes: %d %s", code, body)
	}
}

func withJira(t *testing.T, status int, answer string) *[]string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if r.URL.Path != "/rest/api/3/myself" || !ok || user != "alex@example.com" || pass != "tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(srv.Close)
	stored := &[]string{}
	oldURL, oldStore := jiraSiteURL, storeJiraToken
	jiraSiteURL = func(string) string { return srv.URL }
	storeJiraToken = func(_ context.Context, service, email, token string) error {
		*stored = append(*stored, service+" "+email+" "+token)
		return nil
	}
	t.Cleanup(func() { jiraSiteURL, storeJiraToken = oldURL, oldStore })
	return stored
}

func TestSetupJiraValidates(t *testing.T) {
	stored := withJira(t, 200, `{"displayName":"Alex"}`)
	s, mux := loadedServer(t, `{"password":"pw","secret":"s"}`)
	code, body := call(t, mux, "POST", "/api/setup/jira", `{"site":"https://acme.atlassian.net/","email":"alex@example.com","token":"tok"}`)
	if code != 200 || !strings.Contains(body, `"name":"Alex"`) {
		t.Fatalf("connect: %d %s", code, body)
	}
	if len(*stored) != 1 || (*stored)[0] != "workbench-jira alex@example.com tok" {
		t.Errorf("kept %v", *stored)
	}
	if r := s.Cfg.JiraREST; r == nil || r.Site != "acme.atlassian.net" || r.Keychain != JiraKeychainService {
		t.Errorf("jira_rest = %+v", r)
	}
	if text := testkit.ReadText(t, s.Cfg.Path); strings.Contains(text, "tok\"") || !strings.Contains(text, "jira_rest") {
		t.Errorf("config.json:\n%s", text)
	}

	for body, want := range map[string]string{
		`{"site":"acme.atlassian.net","email":"alex@example.com","token":"wrong"}`: "refused",
		`{"site":"not a host","email":"alex@example.com","token":"tok"}`:           "host name",
		`{"site":"acme.atlassian.net","email":"alex","token":"tok"}`:               "email",
		`{"site":"acme.atlassian.net","email":"alex@example.com","token":""}`:      "token",
	} {
		_, mux := loadedServer(t, `{"password":"pw","secret":"s"}`)
		code, answer := call(t, mux, "POST", "/api/setup/jira", body)
		if code != 400 || !strings.Contains(answer, want) || strings.Contains(answer, "wrong") {
			t.Errorf("%s: %d %s, want 400 naming %s", body, code, answer, want)
		}
	}
	if len(*stored) != 1 {
		t.Errorf("a refused connect kept a token: %v", *stored)
	}
}

func TestSampleWorkspaceRefusesWrites(t *testing.T) {
	spaces := t.TempDir()
	s, mux := loadedServer(t, `{"password":"pw","secret":"s","spaces_dir":"`+spaces+`"}`)
	code, body := call(t, mux, "POST", "/api/setup/sample", "")
	if code != 200 {
		t.Fatalf("sample: %d %s", code, body)
	}
	root := filepath.Join(spaces, sampleDir)
	if s.SampleRoot() != root || !writes.IsSample(filepath.Join(root, "api")) {
		t.Fatalf("the sample at %q is not marked", s.SampleRoot())
	}
	for _, f := range []string{"api/export.go", "web/invoices.html", ".git"} {
		if f == ".git" {
			f = "api/.git"
		}
		if _, err := os.Stat(filepath.Join(root, f)); err != nil {
			t.Errorf("the sample lacks %s", f)
		}
	}
	if code, _ := call(t, mux, "POST", "/api/setup/sample", ""); code != 200 {
		t.Errorf("a second sample: %d", code)
	}

	reached := []string{}
	guarded := writes.SampleGuard(s.SampleNames, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = append(reached, r.URL.Path) }))
	for path, body := range map[string]string{
		"/api/github/pr/ready":   `{"root":"` + root + `"}`,
		"/api/jira/transition":   `{"key":"PROJ-12","to":"Done"}`,
		"/api/reviews/slack":     `{"workspace":"` + root + `/web"}`,
		"/api/tickets/submit":    `{"key":"PROJ-12"}`,
		"/api/jira/comment":      `{"key":"PROJ-99"}`,
		"/api/projects/settings": `{"root":"` + root + `"}`,
	} {
		rec := httptest.NewRecorder()
		guarded.ServeHTTP(rec, httptest.NewRequest("POST", path, strings.NewReader(body)))
		allowed := path == "/api/jira/comment" || path == "/api/projects/settings"
		if allowed != (rec.Code == 200) || !allowed && !strings.Contains(rec.Body.String(), "sample") {
			t.Errorf("%s %s: %d %s", path, body, rec.Code, rec.Body.String())
		}
	}
	if strings.Join(reached, " ") != "/api/jira/comment /api/projects/settings" && strings.Join(reached, " ") != "/api/projects/settings /api/jira/comment" {
		t.Errorf("reached %v", reached)
	}
}
