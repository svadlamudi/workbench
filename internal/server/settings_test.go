package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func loadedServer(t *testing.T, config string) (*Server, *http.ServeMux) {
	t.Helper()
	c, err := configpkg.LoadConfig(testkit.WriteConfigFile(t, config))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Cfg: c, Projects: map[string]*Project{}}
	mux := http.NewServeMux()
	registerSettings(s, mux)
	registerSetup(s, mux)
	return s, mux
}

func call(t *testing.T, mux *http.ServeMux, method, path, body string) (int, string) {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

func rowsByKey(t *testing.T, body string) map[string]SettingRow {
	t.Helper()
	var got struct{ Settings []SettingRow }
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatal(err)
	}
	out := map[string]SettingRow{}
	for _, r := range got.Settings {
		out[r.Key] = r
	}
	return out
}

func TestSettingsListsSources(t *testing.T) {
	s, mux := loadedServer(t, `{"password":"pw","secret":"s","refresh_every":"15m","agent_model":"opus"}`)
	code, body := call(t, mux, "GET", "/api/settings", "")
	if code != 200 {
		t.Fatalf("GET /api/settings: %d %s", code, body)
	}
	rows := rowsByKey(t, body)
	want := map[string]struct {
		source, section string
		editable        bool
		file            string
	}{
		"refresh_every":  {"config", "Advanced", true, s.Cfg.Path},
		"agent_model":    {"config", "Agents", true, s.Cfg.Path},
		"fresh_rounds":   {"default", "Advanced", true, ""},
		"auto_close_out": {"default", "Advanced", true, ""},
		"clones_dir":     {"default", "Workspaces", false, ""},
	}
	for key, w := range want {
		r, ok := rows[key]
		if !ok || r.Source != w.source || r.Section != w.section || r.Editable != w.editable || r.File != w.file {
			t.Errorf("%s: %+v, want %+v", key, r, w)
		}
	}
	for _, secret := range hiddenSettings {
		if _, ok := rows[secret]; ok {
			t.Errorf("%s is listed", secret)
		}
	}
	if !rows["refresh_every"].Restart {
		t.Error("refresh_every does not say it takes a restart")
	}
}

func TestSettingsWriteKeepsOtherKeys(t *testing.T) {
	s, mux := loadedServer(t, `{"zeta":1,"password":"pw","secret":"s","agent_model":"opus","listen":"127.0.0.1:7878"}`)
	code, body := call(t, mux, "POST", "/api/settings", `{"fresh_rounds":true,"agent_model":"","ticket_defaults":{"plan":"high","max_passes":6}}`)
	if code != 200 {
		t.Fatalf("POST: %d %s", code, body)
	}
	text := testkit.ReadText(t, s.Cfg.Path)
	for _, want := range []string{`"zeta": 1`, `"fresh_rounds": true`, `"max_passes": 6`} {
		if !strings.Contains(strings.ReplaceAll(text, `":1`, `": 1`), want) {
			t.Errorf("config.json lacks %s:\n%s", want, text)
		}
	}
	if strings.Contains(text, "agent_model") {
		t.Errorf("an empty value kept its key:\n%s", text)
	}
	if strings.Index(text, "zeta") > strings.Index(text, "password") {
		t.Errorf("the keys' order changed:\n%s", text)
	}
	if s.Cfg.FreshRounds == nil || !*s.Cfg.FreshRounds || s.Cfg.AgentModel != "" || s.Cfg.TicketDefaults.Passes() != 6 {
		t.Errorf("not live: fresh %v model %q passes %d", s.Cfg.FreshRounds, s.Cfg.AgentModel, s.Cfg.TicketDefaults.Passes())
	}
	if rows := rowsByKey(t, body); rows["fresh_rounds"].Source != "config" || rows["agent_model"].Source != "default" {
		t.Errorf("sources after the write: %+v %+v", rows["fresh_rounds"], rows["agent_model"])
	}
}

func TestSettingsWriteRefuses(t *testing.T) {
	cases := map[string]string{
		`{"password":"x"}`:                                "not a setting",
		`{"listen":"0.0.0.0:1"}`:                          "not a setting",
		`{"refresh_every":"soon"}`:                        "refresh_every",
		`{"ticket_defaults":{"plan":"huge"}}`:             "ticket_defaults",
		`{"fresh_rounds":"yes"}`:                          "fresh_rounds",
		`{"ticket_defaults":{"unknown_field":1}}`:         "ticket_defaults",
		`{"agent_model":"two words","fresh_rounds":true}`: "agent_model",
	}
	for body, want := range cases {
		s, mux := loadedServer(t, `{"password":"pw","secret":"s"}`)
		before := testkit.ReadText(t, s.Cfg.Path)
		code, answer := call(t, mux, "POST", "/api/settings", body)
		if code != 400 || !strings.Contains(answer, want) {
			t.Errorf("%s: %d %s, want 400 naming %s", body, code, answer, want)
		}
		if after := testkit.ReadText(t, s.Cfg.Path); after != before {
			t.Errorf("%s: the refused write changed config.json:\n%s", body, after)
		}
	}
}
