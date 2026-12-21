package envs

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func (e *envEnv) all(t *testing.T) AllEnvs {
	t.Helper()
	w := newRec()
	e.mux.ServeHTTP(w, newReq(http.MethodGet, "/api/envs/all"))
	var a AllEnvs
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &a) != nil {
		t.Fatalf("GET /api/envs/all: %d %s", w.Code, w.Body)
	}
	return a
}

func TestAllReadsEveryWorkspaceStore(t *testing.T) {
	e := newEnvEnv(t)
	if a := e.all(t); len(a.Workspaces) != 0 || a.Workspaces == nil || a.Sandboxes == nil {
		t.Fatalf("empty: %+v", a)
	}
	for ws, p := range map[string]map[string]any{
		e.space: {"name": "sandbox", "kind": "sandbox", "status": "ready", "url": "https://sb.example.test"},
		e.proj:  {"name": "local", "kind": "local", "status": "running"},
	} {
		if code, _, raw := e.set(t, ws, p); code != http.StatusOK {
			t.Fatalf("set %s: %d %s", ws, code, raw)
		}
	}
	a := e.all(t)
	if len(a.Workspaces) != 2 {
		t.Fatalf("workspaces: %+v", a.Workspaces)
	}
	byWS := map[string]WorkspaceEnvs{}
	for _, w := range a.Workspaces {
		byWS[w.Workspace] = w
	}
	if sp := byWS[e.space]; sp.Key != "DEMO-7" || len(sp.Envs) != 1 || sp.Envs[0].Name != "sandbox" || sp.Envs[0].URL != "https://sb.example.test" {
		t.Errorf("ticket space: %+v", sp)
	}
	if pr := byWS[e.proj]; pr.Key != "" || len(pr.Envs) != 1 || pr.Envs[0].Kind != "local" {
		t.Errorf("project: %+v", pr)
	}
}

func TestAllOverlaysLedgerSandboxes(t *testing.T) {
	e := newEnvEnv(t)
	ledger := filepath.Join(filepath.Dir(e.space), "..", "tickets")
	e.cfg.TicketsDir = ledger
	if err := os.MkdirAll(ledger, 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(ledger, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("DEMO-7.json", `{"key":"DEMO-7","title":"Export","sandbox":{"id":"sb-12","state":"created","expires":"2026-12-20T10:00:00Z",`+
		`"console_url":"https://sb-12.example.test","deployed":{"web":{"commit":"abc1234","at":"2026-12-17T09:00:00Z"},"api":{"commit":"def5678","at":"2026-12-17T08:00:00Z"}}}}`)
	write("DEMO-8.json", `{"key":"DEMO-8","title":"No sandbox"}`)
	write("DEMO-9.json", `{"key":"DEMO-9","title":"Bad url","sandbox":{"id":"sb-9","state":"creating","console_url":"javascript:alert(1)"}}`)
	a := e.all(t)
	if len(a.Sandboxes) != 2 {
		t.Fatalf("sandboxes: %+v", a.Sandboxes)
	}
	sb := a.Sandboxes[0]
	if sb.Key != "DEMO-7" || sb.Workspace != e.space || sb.Sandbox.ID != "sb-12" || sb.Sandbox.URL != "https://sb-12.example.test" ||
		len(sb.Sandbox.Deployed) != 2 || sb.Sandbox.Deployed[0].App != "api" {
		t.Errorf("DEMO-7: %+v", sb)
	}
	if bad := a.Sandboxes[1]; bad.Key != "DEMO-9" || bad.Sandbox.URL != "" || bad.Workspace != "" {
		t.Errorf("DEMO-9: %+v", bad)
	}
}
