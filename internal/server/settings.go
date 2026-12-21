package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
)

// SettingRow is one setting of GET /api/settings: where the Settings page shows it, its value and
// default, the file it comes from, and whether the page may change it.
type SettingRow struct {
	Key      string `json:"key"`
	Section  string `json:"section"`
	Label    string `json:"label"`
	Value    any    `json:"value"`
	Default  any    `json:"default,omitempty"`
	Source   string `json:"source"`
	File     string `json:"file,omitempty"`
	Editable bool   `json:"editable"`
	Restart  bool   `json:"restart,omitempty"`
}

// writableSetting is a config.json key the Settings page may write: its section and label, the
// default shown beside it, whether it takes a restart, and the check a new value passes.
type writableSetting struct {
	section, label string
	def            any
	restart        bool
	check          func(raw json.RawMessage) error
}

const maxSettingText = 2000

func stringCheck(parse func(string) error) func(json.RawMessage) error {
	return func(raw json.RawMessage) error {
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return fmt.Errorf("want a string")
		}
		if len(s) > maxSettingText {
			return fmt.Errorf("at most %d bytes", maxSettingText)
		}
		if parse == nil || s == "" {
			return nil
		}
		return parse(s)
	}
}

func durationCheck(parse func(string) (time.Duration, error)) func(json.RawMessage) error {
	return stringCheck(func(s string) error { _, err := parse(s); return err })
}

func modelName(s string) error {
	if strings.ContainsAny(s, " \t\n") {
		return fmt.Errorf("%q: a model name has no spaces", s)
	}
	return nil
}

func refreshEvery(s string) (time.Duration, error) {
	if s == "0" {
		return 0, nil
	}
	d, err := time.ParseDuration(s)
	if err == nil && d < time.Minute {
		err = fmt.Errorf("%q: at least 1m", s)
	}
	return d, err
}

func typeCheck(field string) func(json.RawMessage) error {
	return func(raw json.RawMessage) error {
		f, ok := configField(field)
		if !ok {
			return fmt.Errorf("unknown setting")
		}
		v := reflect.New(f.Type)
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(v.Interface()); err != nil {
			return fmt.Errorf("want %s", f.Type)
		}
		if td, ok := v.Interface().(*configpkg.TicketDefaults); ok {
			return td.Check()
		}
		return nil
	}
}

// writableSettings are the keys POST /api/settings takes; any other key is refused.
var writableSettings = map[string]writableSetting{
	"refresh_every":       {"Advanced", "Refresh the Board every", "30m", true, durationCheck(refreshEvery)},
	"watch_pr_feedback":   {"Advanced", "Read PR feedback every", "", true, durationCheck(configpkg.ParseWatchPRFeedback)},
	"walkthrough_timeout": {"Advanced", "Walkthrough time limit", "20m", false, durationCheck(configpkg.ParseWalkthroughTimeout)},
	"auto_walkthrough":    {"Advanced", "Write the walkthrough at hand-off", true, false, typeCheck("auto_walkthrough")},
	"auto_close_out":      {"Advanced", "Close out merged tickets automatically", true, false, typeCheck("auto_close_out")},
	"fresh_rounds":        {"Advanced", "Each round starts a fresh conversation", false, false, typeCheck("fresh_rounds")},
	"review_orgs":         {"Advanced", "GitHub orgs the Review board lists", nil, false, typeCheck("review_orgs")},
	"review_teams":        {"Advanced", "Review board teams", nil, false, typeCheck("review_teams")},
	"agent_model":         {"Agents", "Agent pane model", "", false, stringCheck(modelName)},
	"codex_model":         {"Agents", "Codex model", "", false, stringCheck(modelName)},
	"codex_cmd":           {"Agents", "Codex binary", nil, false, typeCheck("codex_cmd")},
	"task_model":          {"Today", "Model that tidies tasks", "", false, stringCheck(modelName)},
	"day_start":           {"Today", "Day starts at", "08:00", false, durationCheck(configpkg.ParseDayStart)},
	"ticket_defaults":     {"Agents", "Ticket defaults", nil, false, typeCheck("ticket_defaults")},
	"ui":                  {"Look & keys", "Preferences seed for new browsers", nil, false, typeCheck("ui")},
	"jira_todo_jql":       {"Connections", "Board to-do JQL", nil, false, stringCheck(nil)},
	"max_gopls":           {"Advanced", "gopls processes at once", nil, true, typeCheck("max_gopls")},
}

// settingSections place the settings the page shows but does not write.
var settingSections = map[string]string{
	"jira_rest": "Connections", "twg_cli": "Connections", "slack": "Connections", "jira_team": "Connections", "jira_workflow": "Connections", "jira_fields": "Connections",
	"clones_dir": "Workspaces", "spaces_dir": "Workspaces", "tickets_dir": "Workspaces", "ticket_cwd": "Workspaces", "docs_dir": "Workspaces", "space_docs_folder": "Workspaces",
	"space_local_files": "Workspaces", "granular_repos": "Workspaces", "dev_env": "Workspaces", "ticket_cli": "Workspaces",
	"projects": "Projects", "discover": "Projects", "hidden": "Projects",
	"agent_plugins": "Agents", "claude_config_dir": "Agents", "operations": "Agents",
	"remote_control": "Advanced",
}

// hiddenSettings are never listed: the login secrets.
var hiddenSettings = []string{"password", "secret"}

func configField(key string) (reflect.StructField, bool) {
	for i := range configpkg.ConfigType.NumField() {
		f := configpkg.ConfigType.Field(i)
		if configpkg.IsSetting(f) && configpkg.JSONName(f) == key {
			return f, true
		}
	}
	return reflect.StructField{}, false
}

func settingLabel(key string) string {
	words := strings.ReplaceAll(key, "_", " ")
	return strings.ToUpper(words[:1]) + words[1:]
}

// SettingsRows is GET /api/settings's list: every printed setting but the secrets, by section then key.
func (s *Server) SettingsRows() []SettingRow {
	printed := s.PrintedConfig()
	c := s.Cfg
	rows := make([]SettingRow, 0, len(printed))
	for key, entry := range printed {
		if slices.Contains(hiddenSettings, key) || entry.Source == "derived" {
			continue
		}
		row := SettingRow{Key: key, Section: "Advanced", Label: settingLabel(key), Value: entry.Value, Source: entry.Source}
		if sec, ok := settingSections[key]; ok {
			row.Section = sec
		}
		w, writable := writableSettings[key]
		if writable {
			row.Section, row.Label, row.Default, row.Restart = w.section, w.label, w.def, w.restart
		}
		switch {
		case entry.Source == configpkg.SourceConfig:
			row.File = c.Path
		case entry.Source == configpkg.SourceProfile:
			row.File = c.ProfileFile
		}
		row.Editable = writable && entry.Source != configpkg.SourceProfile && !strings.HasPrefix(entry.Source, configpkg.SourcePlugin)
		rows = append(rows, row)
	}
	slices.SortFunc(rows, func(a, b SettingRow) int { return strings.Compare(a.Section+"\x00"+a.Key, b.Section+"\x00"+b.Key) })
	return rows
}

func (s *Server) handleSettings(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, map[string]any{"file": s.Cfg.Path, "profile": s.Cfg.ProfileFile, "settings": s.SettingsRows()})
}

// ApplySettings checks every key of kv against writableSettings, writes them all to config.json in
// one write (other keys and their order kept) and sets them on the running config. A key the
// profile or the ticket plugin owns is refused: Workbench never writes those.
func (s *Server) ApplySettings(kv map[string]json.RawMessage) error {
	c := s.Cfg
	for _, key := range slices.Sorted(maps.Keys(kv)) {
		ws, ok := writableSettings[key]
		if !ok {
			return fmt.Errorf("%s: not a setting the Settings page writes", key)
		}
		if src := c.SettingSource(key); src == configpkg.SourceProfile || strings.HasPrefix(src, configpkg.SourcePlugin) {
			return fmt.Errorf("%s: set by the %s, which Workbench does not write", key, src)
		}
		if isNull(kv[key]) {
			continue
		}
		if err := ws.check(kv[key]); err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
	}
	values := map[string]any{}
	for key, raw := range kv {
		if isNull(raw) {
			values[key] = nil
			continue
		}
		values[key] = raw
	}
	if err := s.writeLive(c, kv, values); err != nil {
		return err
	}
	s.settingsWritten(slices.Sorted(maps.Keys(kv)))
	return nil
}

// writeLive writes values into config.json and sets the running config's fields of kv, under the
// server's lock.
func (s *Server) writeLive(c *configpkg.Config, kv map[string]json.RawMessage, values map[string]any) error {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	if err := c.WriteKeys(values); err != nil {
		return err
	}
	for key, raw := range kv {
		setLive(c, key, raw)
	}
	return nil
}

func isNull(raw json.RawMessage) bool {
	t := bytes.TrimSpace(raw)
	return len(t) == 0 || bytes.Equal(t, []byte("null")) || bytes.Equal(t, []byte(`""`))
}

// setLive sets the running config's field of key to raw ("" or null: its zero value) and records
// config.json as its source.
func setLive(c *configpkg.Config, key string, raw json.RawMessage) {
	if key == "day_start" {
		var v string
		_ = json.Unmarshal(raw, &v)
		c.SetDayStart(v)
	} else if f, ok := configField(key); ok {
		field := reflect.ValueOf(c).Elem().FieldByIndex(f.Index)
		v := reflect.New(f.Type)
		if !isNull(raw) {
			_ = json.Unmarshal(raw, v.Interface())
		}
		field.Set(v.Elem())
	}
	if c.Sources == nil {
		c.Sources = map[string]string{}
	}
	if isNull(raw) {
		delete(c.Sources, key)
	} else {
		c.Sources[key] = configpkg.SourceConfig
	}
}

func (s *Server) handleSettingsWrite(w http.ResponseWriter, r *http.Request) {
	var kv map[string]json.RawMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&kv); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	if len(kv) == 0 {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("no settings to write"))
		return
	}
	if err := s.ApplySettings(kv); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	s.handleSettings(w, r)
}

func registerSettings(s *Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/settings", s.handleSettings)
	mux.HandleFunc("POST /api/settings", s.handleSettingsWrite)
}

func init() { RouteRegistrars = append(RouteRegistrars, registerSettings) }
