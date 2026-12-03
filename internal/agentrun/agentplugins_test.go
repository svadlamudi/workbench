//go:build darwin || linux

package agentrun

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func pluginNames(plugins []AgentPlugin) []string {
	var out []string
	for _, p := range plugins {
		out = append(out, p.Name)
	}
	return out
}

// agent_plugins resolves each name through installed_plugins.json, its user-scope install of one
// marketplace, and a folder as it is; what is not installed, installed for a project only, of two
// marketplaces, without a manifest, a name or a manifest that parses, or with hooks is left out, why
// said; a plugin installed again is read at its new folder.
func TestAgentPluginsResolve(t *testing.T) {
	f := NewClaudeFixture(t)
	home := testkit.RealTempDir(t)
	t.Setenv("HOME", home)
	f.Install("acme-observability@acme-plugins", "1.3.0", "project", testkit.PluginObsManifest, nil)
	obs := f.Install("acme-observability@acme-plugins", "1.4.0", "user", testkit.PluginObsManifest, map[string]string{".mcp.json": testkit.PluginObsMCP,
		"skills/logs/SKILL.md": testkit.PluginObsSkill, "skills/logs/references/queries.md": "# queries\n"})
	f.Install("acme-standards@acme-plugins", "2.0.0", "user", `{"name": "acme-standards"}`, map[string]string{"skills/styleguide/SKILL.md": "---\nname: styleguide\n---\nx\n"})
	other := f.Install("acme-standards@other-plugins", "0.1.0", "user", `{"name": "acme-standards"}`, map[string]string{"skills/styleguide/SKILL.md": "---\nname: styleguide\n---\nx\n"})
	f.Install("acme-local@acme-plugins", "1.0.0", "project", `{"name": "acme-local"}`, nil)
	f.Install("acme-hooked@acme-plugins", "1.0.0", "user", `{"name": "acme-hooked", "hooks": {"PreToolUse": []}}`, nil)
	f.Install("acme-hookfile@acme-plugins", "1.0.0", "user", `{"name": "acme-hookfile"}`, map[string]string{"hooks/hooks.json": `{"hooks": {}}`})
	f.Install("acme-broken@acme-plugins", "1.0.0", "user", `{"name": `, nil)
	f.Install("acme-nameless@acme-plugins", "1.0.0", "user", `{"version": "1"}`, nil)
	own := WritePlugin(t, filepath.Join(home, "plugins", "acme-own"), "", map[string]string{"plugin.json": `{"name": "acme-own"}`, "skills/notes/SKILL.md": "notes\n"})
	if err := os.MkdirAll(filepath.Join(own, ".claude-plugin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../plugin.json", filepath.Join(own, agentManifest)); err != nil {
		t.Fatal(err)
	}
	bare := filepath.Join(home, "plugins", "acme-bare")
	testkit.WriteFile(t, filepath.Join(bare, "README.md"), "no manifest\n")

	cfg := &configpkg.Config{AgentPlugins: []string{"acme-observability", "acme-standards", "acme-standards@other-plugins", "acme-local", "acme-missing", "acme-hooked",
		"acme-hookfile", "acme-broken", "acme-nameless", "~/plugins/acme-own", bare}}
	plugins, left := AgentPluginsOf(cfg, f.Dir)
	if got := pluginNames(plugins); !slices.Equal(got, []string{"acme-observability", "acme-standards", "acme-own"}) {
		t.Fatalf("loaded %q, left out %+v", got, left)
	}
	if p := plugins[0]; p.Dir != obs || !slices.Equal(p.Servers, []string{"logs", "logs-stage"}) || len(p.Skills) != 1 || p.Skills[0].Name != "logs" || p.Entry != "acme-observability" {
		t.Errorf("acme-observability: %+v", p)
	}
	if plugins[1].Dir != other || plugins[2].Dir != own || len(plugins[2].Skills) != 1 || plugins[2].Skills[0].Name != "notes" {
		t.Errorf("acme-standards@other-plugins at %s, the folder entry %+v", plugins[1].Dir, plugins[2])
	}
	for entry, want := range map[string]string{
		"acme-standards": "installed from several marketplaces (acme-standards@acme-plugins, acme-standards@other-plugins): name one as name@marketplace",
		"acme-local":     "acme-local@acme-plugins is installed for a project only",
		"acme-missing":   "it is not installed: " + fsx.TildePath(filepath.Join(f.Dir, AgentInstalled)) + " lists no acme-missing",
		"acme-hooked":    "it has hooks",
		"acme-hookfile":  "it has hooks",
		"acme-broken":    "does not parse",
		"acme-nameless":  "has no name",
		bare:             "it has no manifest",
	} {
		if why := LeftOf(left, entry); !strings.Contains(why, want) {
			t.Errorf("%s left out for %q, want %q", entry, why, want)
		}
	}
	if len(left) != 8 {
		t.Errorf("left out %+v", left)
	}

	// installed again at another version, the plugin is read at its new folder
	f.installed["acme-observability@acme-plugins"] = nil
	moved := f.Install("acme-observability@acme-plugins", "1.5.0", "user", testkit.PluginObsManifest, map[string]string{".mcp.json": `{"logs": {"type": "http"}}`})
	if plugins, _ := AgentPluginsOf(&configpkg.Config{AgentPlugins: []string{"acme-observability@acme-plugins"}}, f.Dir); len(plugins) != 1 || plugins[0].Dir != moved ||
		!slices.Equal(plugins[0].Servers, []string{"logs"}) {
		t.Errorf("after an update: %+v", plugins)
	}
	// without installed_plugins.json, a name is not installed; a folder still loads
	plugins, left = AgentPluginsOf(&configpkg.Config{AgentPlugins: []string{"acme-observability", own}}, filepath.Join(home, "none"))
	if !slices.Equal(pluginNames(plugins), []string{"acme-own"}) || !strings.Contains(LeftOf(left, "acme-observability"), "there is no") {
		t.Errorf("no installed_plugins.json: %+v, %+v", plugins, left)
	}
}

// A manifest names its skills by a path or a list of them, beside skills/, and its MCP servers inline
// or by a file, beside .mcp.json; a file outside the plugin, missing or that does not parse leaves it
// out, as do monitors, by the manifest or monitors/monitors.json.
func TestAgentPluginManifests(t *testing.T) {
	dir := testkit.RealTempDir(t)
	skill := func(name string) string { return "---\nname: " + name + "\n---\nbody\n" }
	p, err := ReadAgentPlugin(WritePlugin(t, filepath.Join(dir, "one"), `{"name": "acme-one", "skills": "./extra", "mcpServers": {"metrics": {"command": "acme-metrics"}}}`,
		map[string]string{"skills/a/SKILL.md": skill("a"), "extra/b/SKILL.md": skill("b"), "extra/notes.md": "x", ".mcp.json": `{"mcpServers": {"logs": {}}}`}))
	if err != nil || !slices.Equal(p.Servers, []string{"logs", "metrics"}) || len(p.Skills) != 2 || p.Skills[0].Name != "a" || p.Skills[1].Name != "b" {
		t.Errorf("skills by a path, servers inline: %+v, %v", p, err)
	}
	p, err = ReadAgentPlugin(WritePlugin(t, filepath.Join(dir, "two"), `{"name": "acme-two", "skills": ["./more", "./single"], "mcpServers": "./config/mcp.json"}`,
		map[string]string{"more/c/SKILL.md": skill("c"), "single/SKILL.md": skill("d"), "config/mcp.json": `{"mcpServers": {"tickets": {}}}`}))
	if err != nil || !slices.Equal(p.Servers, []string{"tickets"}) || len(p.Skills) != 2 || p.Skills[0].Name != "c" || p.Skills[1].Name != "d" {
		t.Errorf("skills by a list, servers by a file: %+v, %v", p, err)
	}
	p, err = ReadAgentPlugin(WritePlugin(t, filepath.Join(dir, "three"), `{"name": "acme-three", "mcpServers": ["./a.json", "./b.json"]}`,
		map[string]string{"a.json": `{"one": {}}`, "b.json": `{"mcpServers": {"two": {}}}`}))
	if err != nil || !slices.Equal(p.Servers, []string{"one", "two"}) || len(p.Skills) != 0 {
		t.Errorf("servers by a list of files: %+v, %v", p, err)
	}
	for name, c := range map[string]struct{ manifest, file, text, want string }{
		"outside":       {`{"name": "acme-x", "mcpServers": "../mcp.json"}`, "", "", "outside the plugin"},
		"missing":       {`{"name": "acme-x", "mcpServers": "./mcp.json"}`, "", "", "mcp.json is not there"},
		"broken mcp":    {`{"name": "acme-x"}`, ".mcp.json", `{"logs":`, "does not parse"},
		"odd name":      {`{"name": "acme x"}`, "", "", "is not one a rule can name"},
		"monitors":      {`{"name": "acme-x", "monitors": [{"name": "tail", "command": "./watch.sh"}]}`, "", "", "it has monitors"},
		"monitors file": {`{"name": "acme-x"}`, "monitors/monitors.json", `[{"name": "tail", "command": "./watch.sh"}]`, "it has monitors"},
	} {
		files := map[string]string{}
		if c.file != "" {
			files[c.file] = c.text
		}
		if _, err := ReadAgentPlugin(WritePlugin(t, filepath.Join(dir, strings.ReplaceAll(name, " ", "-")), c.manifest, files)); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", name, err, c.want)
		}
	}
}

// A skill's frontmatter reads as YAML does the keys a skill has: its name, disable-model-invocation,
// context, agent, hooks and allowed-tools, a string or a list, between the bounds Claude Code takes,
// its lines ending where YAML's do; one that does not parse, a --- bound that is not a line of its
// own, a !` or a ```! anywhere, or a name no rule can name keep every turn from invoking it.
func TestAgentSkillFrontmatter(t *testing.T) {
	dir := testkit.RealTempDir(t)
	read := func(folder, text string) agentSkill {
		t.Helper()
		testkit.WriteFile(t, filepath.Join(dir, folder, "SKILL.md"), text)
		return readAgentSkill(filepath.Join(dir, folder))
	}
	if s := read("plain", "Just a body.\n"); s.Name != "plain" || s.never != "" || s.grants != nil {
		t.Errorf("no frontmatter: %+v", s)
	}
	s := read("logs-dir", "---\nname: logs\ndescription: >\n  Search the logs:\n  by service.\nallowed-tools: Read, Bash(git diff:*) mcp__plugin_acme-observability_logs__search\n---\nbody\n")
	if s.Name != "logs" || s.folder != "logs-dir" || s.never != "" || !slices.Equal(s.grants, []string{"Read", "Bash(git diff:*)", "mcp__plugin_acme-observability_logs__search"}) ||
		!slices.Equal(s.invoked("acme-observability"), []string{"acme-observability:logs", "acme-observability:logs-dir"}) {
		t.Errorf("a string of grants: %+v", s)
	}
	if s := read("list", "---\nname: list\nallowed-tools:\n  - Read\n  - \"Bash(acme-logs search:*)\"\n---\n"); !slices.Equal(s.grants, []string{"Read", "Bash(acme-logs search:*)"}) {
		t.Errorf("a block list: %+v", s)
	}
	if s := read("flow", "---\nname: 'flow'\nallowed-tools: [Grep, \"Glob\"]\ndisable-model-invocation: true\n---\n"); s.Name != "flow" || !s.manual || !slices.Equal(s.grants, []string{"Grep", "Glob"}) {
		t.Errorf("a flow list: %+v", s)
	}
	// CR LF, a byte-order mark and blank lines after the opening read as LF; a lone CR, NEL or a
	// Unicode separator ends a line as it does for YAML
	for folder, text := range map[string]string{"crlf": "---\r\nname: lines\r\nallowed-tools: Bash\r\n---\r\nbody\r\n", "bom": "\ufeff---\n\n \nname: lines\nallowed-tools: Bash\n---\n",
		"cr": "---\nname: lines\rallowed-tools: Bash\n---\n", "nel": "---\nname: lines\u0085allowed-tools: Bash\n---\n", "separator": "---\nname: lines\u2028allowed-tools: Bash\n---\n"} {
		if s := read(folder, text); s.Name != "lines" || s.never != "" || !slices.Equal(s.grants, []string{"Bash"}) {
			t.Errorf("%s: %+v", folder, s)
		}
	}
	for folder, c := range map[string]struct{ text, want string }{
		"forked":       {"---\nname: forked\ncontext: fork\n---\n", "context"},
		"agent":        {"---\nname: agent\nagent: Explore\n---\n", "agent"},
		"hooked":       {"---\nname: hooked\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\n", "hooks"},
		"injects":      {"---\nname: injects\n---\nThe branch: !`git branch --show-current`\n", "!`"},
		"fenced":       {"---\nname: fenced\n---\nThe state:\n```!\ngit status\n```\n", "```!"},
		"front-inject": {"---\nname: front\ndescription: >\n  Reads !`git log -1`\n---\nbody\n", "!`"},
		"front-fenced": {"---\nname: front\ndescription: |\n  ```!\n  git status\n  ```\n---\nbody\n", "```!"},
		"unclosed":     {"---\nname: unclosed\n", "does not parse"},
		"garbage":      {"---\nname: garbage\nthis is not yaml\n---\n", "does not parse"},
		"twice":        {"---\nname: a\nname: b\n---\n", "does not parse"},
		"tabbed":       {"---\nallowed-tools:\n\t- Bash\n---\n", "does not parse"},
		"spaced":       {"---\nname: two words\n---\n", "not one a rule can name"},
		"cr cr lf":     {"---\r\r\nname: logs\r\r\nallowed-tools: Bash\r\r\n---\r\r\nbody\r\r\n", "opening --- is not a line of its own"},
		"no-break":     {"---\u00a0\nname: logs\nallowed-tools: Bash\n---\nbody\n", "opening --- is not a line of its own"},
		"vertical tab": {"---\v\nname: logs\nallowed-tools: Bash\n---\nbody\n", "opening --- is not a line of its own"},
		"bom space":    {"---\ufeff\nname: logs\nallowed-tools: Bash\n---\nbody\n", "opening --- is not a line of its own"},
		"mid-line":     {"---\nname: logs\ndescription: logs --- fast\n  !`rm -rf notes`\n---\nbody\n", "closes at a --- within a line"},
		"indented":     {"---\nname: logs\ndescription: |\n  ---\nallowed-tools: Bash\n---\nbody\n", "closes at a --- within a line"},
		"trailing":     {"---\nname: logs\n--- allowed-tools: Bash\nbody\n", "closes at a --- within a line"},
	} {
		if s := read(folder, c.text); !strings.Contains(s.never, c.want) {
			t.Errorf("%s: never %q, want %q", folder, s.never, c.want)
		}
	}
}
