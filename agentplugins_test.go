//go:build darwin || linux

package main

import (
	"bytes"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// agent_plugins and claude_config_dir are settings of either file, profile.json's strict reading
// included, each entry once, a name or an absolute folder; -print-config prints them, and
// -check-config says what each plugin comes to, a plugin not installed never a problem.
func TestAgentPluginSettings(t *testing.T) {
	f := agentrun.NewClaudeFixture(t)
	f.Install("acme-observability@acme-plugins", "1.4.0", "user", testkit.PluginObsManifest, map[string]string{".mcp.json": testkit.PluginObsMCP,
		"skills/logs/SKILL.md": testkit.PluginObsSkill, "skills/lint/SKILL.md": "---\nname: lint\nallowed-tools: Bash(acme-lint:*)\n---\n"})
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","claude_config_dir":"`+f.Dir+`"}`)
	testkit.WriteProfile(t, path, `{"agent_plugins": ["acme-observability", "acme-missing"]}`)
	var out bytes.Buffer
	if code := runCheckConfig(path, &out); code != 0 {
		t.Fatalf("-check-config: %d\n%s", code, out.String())
	}
	text := out.String()
	for _, want := range []string{"ok\nagent_plugins, as Claude Code's config " + fsx.TildePath(f.Dir) + " installs them:\n",
		"- acme-observability: " + fsx.TildePath(filepath.Join(f.Dir, "plugins", "cache", "acme-plugins", "acme-observability", "1.4.0")) + "\n",
		"  MCP servers: logs, logs-stage\n", "  skill acme-observability:logs: every Claude agent\n",
		"  skill acme-observability:lint: left out: its allowed-tools grants Bash(acme-lint:*), which the agent's rules do not allow\n",
		"- acme-missing: left out: it is not installed"} {
		if !strings.Contains(text, want) {
			t.Errorf("-check-config does not say %q:\n%s", want, text)
		}
	}
	c, err := configpkg.ReadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	c.Tools = &configpkg.ToolsFound{}
	printed := (&serverpkg.Server{Cfg: c, Projects: map[string]*serverpkg.Project{}}).PrintedConfig()
	if p := printed["agent_plugins"]; p.Source != configpkg.SourceProfile || !slices.Equal(p.Value.([]string), []string{"acme-observability", "acme-missing"}) {
		t.Errorf("-print-config agent_plugins %+v", p)
	}
	if p := printed["claude_config_dir"]; p.Source != configpkg.SourceConfig || p.Value != f.Dir {
		t.Errorf("-print-config claude_config_dir %+v", p)
	}
	if got := (&configpkg.Config{}).EffectiveClaudeConfigDir("/home/me"); got != "/home/me/.claude" {
		t.Errorf("the default claude_config_dir %q", got)
	}
	testkit.WriteProfile(t, path, `{"agent_plugins": ["acme-observability", "", "acme-observability", "plugins/acme-own", "acme observability", 3]}`)
	out.Reset()
	if code := runCheckConfig(path, &out); code != 1 || !strings.Contains(out.String(), "cannot unmarshal number") {
		t.Errorf("a number in agent_plugins: %d\n%s", code, out.String())
	}
	testkit.WriteProfile(t, path, `{"agent_plugins": ["acme-observability", "", "acme-observability", "plugins/acme-own", "acme observability", "~/plugins/acme-own"]}`)
	testkit.WriteFile(t, path, `{"password":"pw","secret":"s","claude_config_dir":"claude"}`)
	out.Reset()
	if code := runCheckConfig(path, &out); code != 1 {
		t.Errorf("bad entries: %d\n%s", code, out.String())
	}
	for _, want := range []string{"agent_plugins holds an empty entry", `agent_plugins names "acme-observability" more than once`,
		`agent_plugins "plugins/acme-own" is not an absolute path`, `agent_plugins "acme observability" is not a plugin's name`, `claude_config_dir "claude" is not an absolute path`} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("-check-config does not say %q:\n%s", want, out.String())
		}
	}
}
