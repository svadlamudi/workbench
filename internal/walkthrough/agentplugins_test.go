//go:build darwin || linux

package walkthrough

import (
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// A walkthrough's claude loads the plugins too, restricted, with its settings forwarded and the
// connectors off.
func TestWalkthroughLoadsPlugins(t *testing.T) {
	e := NewWalkEnv(t)
	f := agentrun.NewClaudeFixture(t)
	obs := f.Install("acme-observability@acme-plugins", "1.4.0", "user", testkit.PluginObsManifest, map[string]string{".mcp.json": testkit.PluginObsMCP,
		"skills/logs/SKILL.md": testkit.PluginObsSkill})
	e.Cfg.AgentPlugins, e.Cfg.ClaudeConfigDir = []string{"acme-observability"}, f.Dir
	e.generate()
	args := e.Calls()[0]
	rules := testkit.ArgAfter(args, "--append-system-prompt")
	if !slices.Contains(args, "--restricted") || slices.Contains(args, "--strict-mcp-config") || testkit.ArgAfter(args, "--plugin-dir") != obs ||
		!slices.Contains(testkit.ValuesAfter(args, "--allowedTools"), "Skill(acme-observability:logs)") || !strings.HasPrefix(rules, WalkSystemPrompt) ||
		!strings.Contains(rules, "Your Claude Code plugins give you the skills acme-observability:logs") {
		t.Errorf("ran %q", args)
	}
	if got := strings.TrimSpace(testkit.ReadText(t, e.log+".connectors")); got != "false" {
		t.Errorf("ENABLE_CLAUDEAI_MCP_SERVERS %q", got)
	}
}
