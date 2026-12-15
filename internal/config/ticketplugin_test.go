package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// pluginInstall is an entry of installed_plugins.json the tests write.
type pluginInstall struct {
	ID, Scope, Version, Updated string
	Tool                        bool // its bin/ticket is there, executable
}

// writeInstalled writes the plugins of installs into the Claude Code config folder claudeDir, each in
// plugins/cache/<marketplace>/<name>/<version>, and lists them in installed_plugins.json, whose time
// it sets to at; it answers each install's folder.
func writeInstalled(t *testing.T, claudeDir string, at time.Time, installs ...pluginInstall) []string {
	t.Helper()
	listed, dirs := map[string][]map[string]string{}, []string(nil)
	for _, in := range installs {
		name, market, _ := strings.Cut(in.ID, "@")
		dir := filepath.Join(claudeDir, "plugins", "cache", market, name, in.Version)
		testkit.WriteFile(t, filepath.Join(dir, ".claude-plugin", "plugin.json"), `{"name": "`+name+`"}`)
		if in.Tool {
			testkit.WriteFile(t, filepath.Join(dir, "bin", "ticket"), "#!/bin/sh\n")
			if err := os.Chmod(filepath.Join(dir, "bin", "ticket"), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		listed[in.ID] = append(listed[in.ID], map[string]string{"scope": in.Scope, "installPath": dir, "version": in.Version, "lastUpdated": in.Updated})
		dirs = append(dirs, dir)
	}
	data, err := json.Marshal(map[string]any{"version": 2, "plugins": listed})
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(claudeDir, claudeInstalledFile)
	testkit.WriteFile(t, file, string(data))
	if err := os.Chtimes(file, at, at); err != nil {
		t.Fatal(err)
	}
	return dirs
}

// Unset, ticket_cli is the installed ticket plugin's bin/ticket: the user's install updated last, of
// any marketplace, whose tool is there; a hand-set ticket_cli wins, and one set empty keeps the tool
// off. The lookup follows installs, updates and removals.
func TestTicketCLIFromPlugin(t *testing.T) {
	LookUpTicketPlugin(t)
	claude := testkit.RealTempDir(t)
	c := &Config{ClaudeConfigDir: claude}
	if cli, source := c.EffectiveTicketCLI(), c.TicketCLISource(); cli != "" || source != SourceDefault {
		t.Errorf("nothing installed: %q from %s", cli, source)
	}
	if got := TicketCLIReport(c); len(got) != 1 || got[0] != "ticket_cli: not set, and Claude Code's config "+claude+" installs no ticket plugin: the ticket tool is off" {
		t.Errorf("the report with nothing installed: %q", got)
	}

	start := time.Now().Add(-time.Hour)
	dirs := writeInstalled(t, claude, start,
		pluginInstall{ID: "ticket@workbench", Scope: "user", Version: "0.1.0", Updated: "2026-12-01T10:00:00.000Z", Tool: true},
		pluginInstall{ID: "ticket@acme-plugins", Scope: "project", Version: "0.3.0", Updated: "2026-12-05T10:00:00.000Z", Tool: true},
		pluginInstall{ID: "ticket-acme@acme-plugins", Scope: "user", Version: "0.1.0", Updated: "2026-12-06T10:00:00.000Z", Tool: true},
		pluginInstall{ID: "ticket@other", Scope: "user", Version: "0.9.0", Updated: "2026-12-06T10:00:00.000Z"})
	tool := filepath.Join(dirs[0], "bin", "ticket")
	if cli, source := c.EffectiveTicketCLI(), c.TicketCLISource(); cli != tool || source != SourcePlugin || c.ToolName() != "ticket" {
		t.Errorf("one user install with its tool: %q from %s, named %q", cli, source, c.ToolName())
	}
	if got := TicketCLIReport(c); len(got) != 1 || got[0] != "ticket_cli: the ticket plugin's "+tool+" (ticket@workbench 0.1.0)" {
		t.Errorf("the report of the plugin: %q", got)
	}

	dirs = writeInstalled(t, claude, start.Add(time.Minute),
		pluginInstall{ID: "ticket@workbench", Scope: "user", Version: "0.2.0", Updated: "2026-12-07T09:00:00.000Z", Tool: true},
		pluginInstall{ID: "ticket@acme-plugins", Scope: "user", Version: "1.0.0", Updated: "2026-12-04T10:00:00.000Z", Tool: true})
	if cli := c.EffectiveTicketCLI(); cli != filepath.Join(dirs[0], "bin", "ticket") {
		t.Errorf("after an update, of two marketplaces: %q, want the one updated last", cli)
	}
	if err := os.Remove(filepath.Join(dirs[0], "bin", "ticket")); err != nil {
		t.Fatal(err)
	}
	if cli := c.EffectiveTicketCLI(); cli != filepath.Join(dirs[1], "bin", "ticket") {
		t.Errorf("the newest install's tool gone: %q, want the other's", cli)
	}

	for _, tc := range []struct {
		name, cli, source string
		sources           map[string]string
		want              string
	}{
		{name: "set in config.json", cli: "~/bin/tix", sources: map[string]string{"ticket_cli": SourceConfig}, want: filepath.Join(os.Getenv("HOME"), "bin", "tix"), source: SourceConfig},
		{name: "set in profile.json", cli: "/opt/tix", sources: map[string]string{"ticket_cli": SourceProfile}, want: "/opt/tix", source: SourceProfile},
		{name: "set empty", sources: map[string]string{"ticket_cli": SourceConfig}, want: "", source: SourceConfig},
	} {
		c := &Config{ClaudeConfigDir: claude, TicketCLI: tc.cli, Sources: tc.sources}
		if cli, source := c.EffectiveTicketCLI(), c.TicketCLISource(); cli != tc.want || source != tc.source {
			t.Errorf("%s: %q from %s, want %q from %s", tc.name, cli, source, tc.want, tc.source)
		}
		if got := TicketCLIReport(c); got != nil {
			t.Errorf("%s: a report %q", tc.name, got)
		}
	}

	if err := os.Remove(filepath.Join(claude, claudeInstalledFile)); err != nil {
		t.Fatal(err)
	}
	if cli := c.EffectiveTicketCLI(); cli != "" {
		t.Errorf("installed_plugins.json gone: %q", cli)
	}
}

// In tests, ticket_cli never falls back to the plugins of the machine they run on.
func TestTicketCLINoLookupInTests(t *testing.T) {
	claude := testkit.RealTempDir(t)
	writeInstalled(t, claude, time.Now(), pluginInstall{ID: "ticket@workbench", Scope: "user", Version: "0.1.0", Tool: true})
	c := &Config{ClaudeConfigDir: claude}
	if cli := c.EffectiveTicketCLI(); cli != "" || TicketCLIReport(c) != nil {
		t.Errorf("a test saw the installed plugin: %q", cli)
	}
}
