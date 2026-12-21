package config

import (
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// A view of a config says the tickets dir the config says, where it is set, where the defaults give
// it and where the ticket plugin's config does; a save into the config after leaves the view as it is.
func TestTicketsDirView(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	team := testkit.RealTempDir(t)
	testkit.WriteFile(t, filepath.Join(team, "team.json"), `{}`)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"tickets_dir": "/h/ledger", "team_dir": "`+team+`"}`)
	for _, tc := range []struct {
		name string
		c    *Config
		want string
	}{
		{"set", &Config{TicketsDir: "/t", Sources: map[string]string{"tickets_dir": SourceConfig}}, "/t"},
		{"by the defaults", &Config{Builtin: &SettingDefaults{TicketsDir: "/d"}}, "/d"},
		{"by the ticket plugin", &Config{ClaudeConfigDir: claude}, "/h/ledger"},
	} {
		view := tc.c.TicketsDirView()
		if got := [2]string{view.EffectiveTicketsDir(), tc.c.EffectiveTicketsDir()}; got != [2]string{tc.want, tc.want} {
			t.Errorf("%s: the view's tickets dir and the config's = %q, want %q", tc.name, got, tc.want)
		}
	}
	c := &Config{TicketsDir: "/t", Sources: map[string]string{"tickets_dir": SourceConfig}}
	view := c.TicketsDirView()
	c.Sources["refresh_every"], c.TicketsDir = SourceConfig, "/moved"
	if _, ok := view.Sources["refresh_every"]; ok || view.EffectiveTicketsDir() != "/t" {
		t.Errorf("a save into the config reached the view: %v %s", view.Sources, view.EffectiveTicketsDir())
	}
}
