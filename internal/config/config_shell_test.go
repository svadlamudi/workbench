package config

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestTicketDefaultsCheck(t *testing.T) {
	ok := []TicketDefaults{{}, {Agent: "codex", Plan: "light", QAEnv: "sandbox", PermissionMode: "acceptEdits", MaxPasses: 9}, {MaxPasses: MaxPassesLimit}}
	for _, td := range ok {
		if err := td.Check(); err != nil {
			t.Errorf("%+v: %v", td, err)
		}
	}
	bad := map[string]TicketDefaults{
		"agent":           {Agent: "gpt"},
		"plan":            {Plan: "huge"},
		"permission_mode": {PermissionMode: "yolo"},
		"max_passes":      {MaxPasses: MaxPassesLimit + 1},
	}
	for want, td := range bad {
		if err := td.Check(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%+v: %v, want an error naming %s", td, err, want)
		}
	}
	if got := (TicketDefaults{}).Passes(); got != DefaultMaxPasses {
		t.Errorf("unset passes = %d", got)
	}
}

func TestLoadConfig_ShellFields(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","setup_done":true,"ticket_defaults":{"agent":"claude","plan":"high","max_passes":5},"ui":{"ws.nav":"tabs"}}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if !c.SetupDone || c.TicketDefaults.Plan != "high" || c.TicketDefaults.Passes() != 5 || c.UI["ws.nav"] != "tabs" {
		t.Errorf("loaded %+v %+v %v", c.SetupDone, c.TicketDefaults, c.UI)
	}
	testkit.WriteFile(t, path, `{"password":"pw","secret":"s","ticket_defaults":{"plan":"huge"}}`)
	if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "ticket_defaults") {
		t.Errorf("a bad plan loads: %v", err)
	}
}

func TestIsSetupDone(t *testing.T) {
	dir := t.TempDir()
	c := &Config{}
	if c.IsSetupDone("") || c.IsSetupDone(dir) {
		t.Error("an empty config with an empty ledger is set up")
	}
	testkit.WriteFile(t, filepath.Join(dir, "PROJ-12.json"), "{}")
	if !c.IsSetupDone(dir) {
		t.Error("a ledger with a ticket is not set up")
	}
	if !(&Config{Projects: []*ProjectConfig{{Path: "/w/api"}}}).IsSetupDone("") || !(&Config{SetupDone: true}).IsSetupDone("") {
		t.Error("projects or setup_done are not set up")
	}
}

func TestConfigWriteKeys(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, path, "{\"secret\": \"s\", \"password\": \"pw\", \"day_start\": \"06:00\"}\n")
	if err := c.WriteKeys(map[string]any{"setup_done": true, "ticket_defaults": TicketDefaults{Agent: "codex", MaxPasses: 3}, "day_start": ""}); err != nil {
		t.Fatal(err)
	}
	want := "{\n  \"secret\": \"s\",\n  \"password\": \"pw\",\n  \"setup_done\": true,\n  \"ticket_defaults\": {\n    \"agent\": \"codex\",\n    \"max_passes\": 3\n  }\n}"
	if got := testkit.ReadText(t, path); got != want {
		t.Errorf("wrote:\n%s\nwant:\n%s", got, want)
	}
	again, err := LoadConfig(path)
	if err != nil || !again.SetupDone || again.TicketDefaults.Agent != "codex" || again.DayStart != "" {
		t.Errorf("reloaded %+v, %v", again, err)
	}
	if err := c.WriteKeys(map[string]any{"ui": nil, "setup_done": nil}); err != nil {
		t.Fatal(err)
	}
	if got := testkit.ReadText(t, path); strings.Contains(got, "setup_done") {
		t.Errorf("nil left the key: %s", got)
	}
	testkit.WriteFile(t, path, `{"password": "pw",`)
	if err := c.WriteKeys(map[string]any{"setup_done": true}); err == nil || !strings.Contains(err.Error(), "does not parse") {
		t.Errorf("a broken file: %v", err)
	}
}
