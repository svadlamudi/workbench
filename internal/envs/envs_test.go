package envs

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// envEnv is a server with a ticket space, DEMO-7, and a project of no ticket, proj.
type envEnv struct {
	mux             *http.ServeMux
	cfg             *configpkg.Config
	space, proj     string
	configDir, docs string
}

func newEnvEnv(t *testing.T) *envEnv {
	t.Helper()
	root := testkit.RealTempDir(t)
	e := &envEnv{space: filepath.Join(root, "ws", "DEMO-7"), proj: filepath.Join(root, "proj"), configDir: filepath.Join(root, "config")}
	for _, d := range []string{e.space, e.proj} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.cfg = &configpkg.Config{SpacesDir: filepath.Join(root, "ws"), SpaceDocsFolder: "ticket-docs", Path: filepath.Join(e.configDir, "config.json")}
	e.docs = filepath.Join(e.space, "ticket-docs")
	s := serverpkg.ServerWith(e.cfg)
	s.Projects["proj"] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: "proj", Name: "proj", Path: e.proj}, s)
	e.mux = http.NewServeMux()
	s.Routes(e.mux, http.NotFoundHandler())
	return e
}

type answer struct {
	Workspace string   `json:"workspace"`
	Key       string   `json:"key"`
	File      string   `json:"file"`
	Env       *Env     `json:"env"`
	Removed   []string `json:"removed"`
	Envs      []Env    `json:"envs"`
}

func (e *envEnv) call(t *testing.T, method, path string, body any) (int, answer, string) {
	t.Helper()
	var r *http.Request
	if body != nil {
		data, _ := json.Marshal(body)
		r = httptest.NewRequest(method, path, strings.NewReader(string(data)))
	} else {
		r = httptest.NewRequest(method, path, nil)
	}
	w := httptest.NewRecorder()
	e.mux.ServeHTTP(w, r)
	var a answer
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
			t.Fatalf("%s %s: %v\n%s", method, path, err, w.Body)
		}
	}
	return w.Code, a, w.Body.String()
}

func newReq(method, path string) *http.Request { return httptest.NewRequest(method, path, nil) }
func newRec() *httptest.ResponseRecorder       { return httptest.NewRecorder() }

func (e *envEnv) get(t *testing.T, ws string) answer {
	t.Helper()
	code, a, raw := e.call(t, http.MethodGet, "/api/envs?"+url.Values{"workspace": {ws}}.Encode(), nil)
	if code != http.StatusOK {
		t.Fatalf("GET %s: %d %s", ws, code, raw)
	}
	return a
}

func (e *envEnv) set(t *testing.T, ws string, p map[string]any) (int, answer, string) {
	t.Helper()
	return e.call(t, http.MethodPost, "/api/envs/set", map[string]any{"workspace": ws, "env": p})
}

func ptr(s string) *string { return &s }

// A ticket space keeps its envs in its docs folder, made as they are first set, so that the ticket
// tool's clean removes them with the space; each set changes only what it gives.
func TestSetKeepsTicketEnvsInItsSpace(t *testing.T) {
	e := newEnvEnv(t)
	if a := e.get(t, e.space); a.Key != "DEMO-7" || len(a.Envs) != 0 || a.Envs == nil {
		t.Fatalf("before: %+v", a)
	}
	code, a, raw := e.set(t, e.space, map[string]any{"name": "sandbox", "kind": "sandbox", "status": "creating", "author": "ticket",
		"links": []Link{{"Web", "https://e1.example.test"}}, "fields": []Field{{"Region", "us-east"}}})
	if code != http.StatusOK || a.Env == nil || a.Env.Status != "creating" || a.Env.Created.IsZero() || a.Key != "DEMO-7" {
		t.Fatalf("set: %d %+v %s", code, a, raw)
	}
	file := filepath.Join(e.docs, "env", "envs.json")
	if a.File != file {
		t.Errorf("file %s, want %s", a.File, file)
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatal(err)
	}
	code, a, raw = e.set(t, e.space, map[string]any{"name": "sandbox", "status": "ready", "tone": "ok",
		"links":    []Link{{"Web", "https://e1-web.example.test"}, {"Mail", "https://mail.example.test"}},
		"deployed": []Deploy{{App: "api", Commit: "abc1234", At: "2026-12-04T10:00:00Z"}}})
	if code != http.StatusOK {
		t.Fatalf("second set: %d %s", code, raw)
	}
	got := a.Env
	if got.Kind != "sandbox" || got.Status != "ready" || got.Author != "ticket" || len(got.Links) != 2 || got.Links[0].URL != "https://e1-web.example.test" ||
		len(got.Fields) != 1 || len(got.Deployed) != 1 {
		t.Errorf("the merge: %+v", got)
	}
	// An item with an empty value removes its label's; clear empties a field.
	_, a, _ = e.set(t, e.space, map[string]any{"name": "sandbox", "links": []Link{{"Mail", ""}}, "clear": []string{"fields"}})
	if len(a.Env.Links) != 1 || len(a.Env.Fields) != 0 || a.Env.Status != "ready" {
		t.Errorf("removing: %+v", a.Env)
	}
	// replace starts afresh, keeping when it was created.
	_, a, _ = e.set(t, e.space, map[string]any{"name": "sandbox", "replace": true, "status": "gone"})
	if a.Env.Kind != "" || len(a.Env.Links) != 0 || a.Env.Status != "gone" || a.Env.Created.IsZero() {
		t.Errorf("replace: %+v", a.Env)
	}
	if v := e.get(t, e.space); len(v.Envs) != 1 || v.Envs[0].Status != "gone" {
		t.Errorf("read back: %+v", v)
	}
}

// A workspace of no ticket keeps its envs in the config dir, a file per workspace; removing the last
// env removes its file.
func TestOtherWorkspacesUseTheConfigDir(t *testing.T) {
	e := newEnvEnv(t)
	code, a, raw := e.set(t, e.proj, map[string]any{"name": "local", "kind": "local", "url": "http://localhost:8080",
		"commands": []Command{{"Logs", "docker compose logs -f"}}})
	if code != http.StatusOK || a.Key != "" || !strings.HasPrefix(a.File, filepath.Join(e.configDir, "envs", "proj-")) {
		t.Fatalf("set: %d %+v %s", code, a, raw)
	}
	e.set(t, e.proj, map[string]any{"name": "staging", "status": "ok"})
	code, a, raw = e.call(t, http.MethodPost, "/api/envs/remove", map[string]any{"workspace": e.proj, "name": "local"})
	if code != http.StatusOK || len(a.Removed) != 1 || len(a.Envs) != 1 || a.Envs[0].Name != "staging" {
		t.Fatalf("remove: %d %+v %s", code, a, raw)
	}
	if code, _, _ := e.call(t, http.MethodPost, "/api/envs/remove", map[string]any{"workspace": e.proj, "name": "local"}); code != http.StatusNotFound {
		t.Errorf("removing a gone env: %d", code)
	}
	code, a, _ = e.call(t, http.MethodPost, "/api/envs/remove", map[string]any{"workspace": e.proj, "all": true})
	if code != http.StatusOK || len(a.Envs) != 0 {
		t.Fatalf("remove all: %d %+v", code, a)
	}
	if ents, _ := os.ReadDir(filepath.Join(e.configDir, "envs")); len(ents) != 0 {
		t.Errorf("files left: %v", ents)
	}
}

// What is refused: a workspace that is no project nor ticket space, bad names, URLs that are no
// web page's, times, secrets in fields, and more envs than a workspace keeps.
func TestRefusals(t *testing.T) {
	e := newEnvEnv(t)
	cases := []struct {
		ws   string
		env  map[string]any
		want string
	}{
		{"/nowhere", map[string]any{"name": "a"}, "neither a project nor a ticket workspace"},
		{"relative", map[string]any{"name": "a"}, "absolute path"},
		{e.space, map[string]any{"name": "Bad Name"}, "bad name"},
		{e.space, map[string]any{"name": "a", "url": "javascript:alert(1)"}, "not an http or https URL"},
		{e.space, map[string]any{"name": "a", "links": []Link{{"x", "file:///etc/passwd"}}}, "not an http or https URL"},
		{e.space, map[string]any{"name": "a", "expires": "tomorrow"}, "RFC 3339"},
		{e.space, map[string]any{"name": "a", "tone": "red"}, "bad tone"},
		{e.space, map[string]any{"name": "a", "kind": "Sand Box"}, "bad kind"},
		{e.space, map[string]any{"name": "a", "fields": []Field{{"Admin password", "hunter2"}}}, "names a secret"},
		{e.space, map[string]any{"name": "a", "fields": []Field{{"API key", "k"}}}, "names a secret"},
		{e.space, map[string]any{"name": "a", "status": "two\nlines"}, "not one line"},
		{e.space, map[string]any{"name": "a", "clear": []string{"name"}}, "cannot clear"},
		{e.space, map[string]any{"name": "a", "deployed": []Deploy{{App: "API", Commit: "x"}}}, "bad app"},
		{e.space, map[string]any{"name": "a", "author": "Me"}, "bad author"},
	}
	for _, c := range cases {
		code, _, raw := e.set(t, c.ws, c.env)
		if code == http.StatusOK || !strings.Contains(raw, c.want) {
			t.Errorf("%s %v: %d %s, want %q", c.ws, c.env, code, raw, c.want)
		}
	}
	if code, _, raw := e.call(t, http.MethodPost, "/api/envs/set", map[string]any{"workspace": e.space, "env": map[string]any{"name": "a"}, "extra": 1}); code != http.StatusBadRequest {
		t.Errorf("an unknown key: %d %s", code, raw)
	}
	// "Tokens" names no secret as a label of its own word only: "Broken pipes" passes.
	if code, _, raw := e.set(t, e.space, map[string]any{"name": "ok", "fields": []Field{{"Passive checks", "on"}, {"Tokenizer", "bpe"}}}); code != http.StatusOK {
		t.Errorf("a field that names no secret: %d %s", code, raw)
	}
	for i := 1; i < MaxEnvs; i++ {
		if code, _, raw := e.set(t, e.space, map[string]any{"name": "e" + string(rune('a'+i))}); code != http.StatusOK {
			t.Fatalf("env %d: %d %s", i, code, raw)
		}
	}
	if code, _, raw := e.set(t, e.space, map[string]any{"name": "toomany"}); code != http.StatusConflict {
		t.Errorf("one more than MaxEnvs: %d %s", code, raw)
	}
	if code, _, _ := e.set(t, e.space, map[string]any{"name": "ok", "status": "still fine"}); code != http.StatusOK {
		t.Errorf("changing one kept at the cap: %d", code)
	}
}

// A ticket space removed meanwhile is not made again by a set.
func TestSetNeverMakesAGoneSpace(t *testing.T) {
	e := newEnvEnv(t)
	st := &Store{S: serverpkg.ServerWith(e.cfg), Now: time.Now}
	file, base := st.place(e.space)
	if err := os.RemoveAll(e.space); err != nil {
		t.Fatal(err)
	}
	if err := mkdirIn(base, filepath.Dir(file)); err == nil {
		t.Fatal("mkdirIn made the folders of a gone space")
	}
	if _, err := os.Stat(e.space); !os.IsNotExist(err) {
		t.Errorf("the space came back: %v", err)
	}
}

func TestApplyUpsertsByLabel(t *testing.T) {
	cur := Env{Name: "x", Deployed: []Deploy{{App: "api", Commit: "a"}, {App: "web", Commit: "b"}}}
	next, err := Apply(cur, Patch{Name: "x", Deployed: []Deploy{{App: "web", Commit: "c"}, {App: "worker", Commit: "d"}, {App: "api"}}, Status: ptr("up")})
	if err != nil {
		t.Fatal(err)
	}
	if len(next.Deployed) != 2 || next.Deployed[0].App != "web" || next.Deployed[0].Commit != "c" || next.Deployed[1].App != "worker" || next.Status != "up" {
		t.Errorf("deploys: %+v", next)
	}
	if len(cur.Deployed) != 2 || cur.Deployed[1].Commit != "b" {
		t.Errorf("Apply changed its input: %+v", cur)
	}
}
