package envs

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

const loginsJSON = `[{"role": "partner", "email": "p@example.test", "password": "pw-one", "console_url": "https://e1.example.test", "extra": "dropped"},
	{"role": "admin", "email": "a@example.test", "password": "pw-two", "console_url": "javascript:alert(1)"},
	{"role": "no password", "email": "x@example.test"}]`

func writeLogins(t *testing.T, path, content string, mode os.FileMode) {
	t.Helper()
	testkit.WriteFile(t, path, content)
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
}

func (e *envEnv) creds(t *testing.T, ws, name string) (int, string) {
	t.Helper()
	r, w := newReq(http.MethodGet, "/api/envs/creds?"+url.Values{"workspace": {ws}, "name": {name}}.Encode()), newRec()
	e.mux.ServeHTTP(w, r)
	if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control %q", cc)
	}
	return w.Code, w.Body.String()
}

// An env names the file its tool keeps its logins in; the creds route reads it as the page asks, the
// env's own file never holding a password.
func TestCredsReadTheToolsFile(t *testing.T) {
	e := newEnvEnv(t)
	file := filepath.Join(t.TempDir(), "logins.json")
	if code, _, raw := e.set(t, e.space, map[string]any{"name": "sandbox", "credsFile": file}); code != http.StatusOK {
		t.Fatalf("set: %d %s", code, raw)
	}
	if code, body := e.creds(t, e.space, "sandbox"); code != http.StatusOK || !strings.Contains(body, `"missing":true`) {
		t.Errorf("a file not there yet: %d %s", code, body)
	}
	writeLogins(t, file, loginsJSON, 0o600)
	code, body := e.creds(t, e.space, "sandbox")
	want := `"logins":[{"label":"partner","user":"p@example.test","password":"pw-one","url":"https://e1.example.test"},{"label":"admin","user":"a@example.test","password":"pw-two"}]`
	if code != http.StatusOK || !strings.Contains(body, want) || strings.Contains(body, "dropped") {
		t.Errorf("the logins: %d %s", code, body)
	}
	if data, _ := os.ReadFile(filepath.Join(e.docs, "env", "envs.json")); strings.Contains(string(data), "pw-one") {
		t.Errorf("the env's file holds a password: %s", data)
	}
	writeLogins(t, file, `{"logins": [{"label": "ops", "user": "o", "password": "p"}]}`, 0o600)
	if code, body := e.creds(t, e.space, "sandbox"); code != http.StatusOK || !strings.Contains(body, `"label":"ops"`) {
		t.Errorf("an object of logins: %d %s", code, body)
	}
	if code, _ := e.creds(t, e.space, "nope"); code != http.StatusNotFound {
		t.Errorf("no such env: %d", code)
	}
	e.set(t, e.space, map[string]any{"name": "plain"})
	if code, _ := e.creds(t, e.space, "plain"); code != http.StatusNotFound {
		t.Errorf("an env without a file: %d", code)
	}
}

// What the reader refuses: a file others may read, a link, one not of logins, Workbench's own config,
// and a path that is not absolute at set time.
func TestCredsRefusals(t *testing.T) {
	e := newEnvEnv(t)
	dir := t.TempDir()
	open := filepath.Join(dir, "open.json")
	writeLogins(t, open, loginsJSON, 0o644)
	link := filepath.Join(dir, "link.json")
	private := filepath.Join(dir, "private.json")
	writeLogins(t, private, loginsJSON, 0o600)
	if err := os.Symlink(private, link); err != nil {
		t.Fatal(err)
	}
	notLogins := filepath.Join(dir, "config.json")
	writeLogins(t, notLogins, `{"password": "workbench's own"}`, 0o600)
	own := filepath.Join(e.configDir, "mine.json")
	writeLogins(t, own, loginsJSON, 0o600)
	for file, want := range map[string]string{open: "may be read by others", link: "not a regular file", notLogins: "holds no logins", own: "Workbench's own"} {
		if _, err := ReadLogins(file, e.configDir); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", filepath.Base(file), err, want)
		}
	}
	e.set(t, e.space, map[string]any{"name": "sb", "credsFile": open})
	if code, body := e.creds(t, e.space, "sb"); code != http.StatusUnprocessableEntity || !strings.Contains(body, "may be read by others") {
		t.Errorf("the route: %d %s", code, body)
	}
	for _, bad := range []string{"relative/logins.json", "/a/../b.json"} {
		if code, _, raw := e.set(t, e.space, map[string]any{"name": "sb", "credsFile": bad}); code != http.StatusBadRequest || !strings.Contains(raw, "clean absolute path") {
			t.Errorf("credsFile %q: %d %s", bad, code, raw)
		}
	}
	if code, a, _ := e.set(t, e.space, map[string]any{"name": "sb", "clear": []string{"creds"}}); code != http.StatusOK || a.Env.CredsFile != "" {
		t.Errorf("clear creds: %d %+v", code, a.Env)
	}
}
