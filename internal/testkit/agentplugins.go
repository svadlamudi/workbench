//go:build darwin || linux

package testkit

// The observability plugin of the fixtures: two MCP servers in its .mcp.json and a skill that reads
// its own references.
const (
	PluginObsManifest = `{"name": "acme-observability", "version": "1.4.0"}`
	PluginObsMCP      = `{"mcpServers": {"logs": {"type": "http", "url": "https://logs.example.com/mcp"}, "logs-stage": {"type": "http", "url": "https://logs-stage.example.com/mcp"}}}`
	PluginObsSkill    = "---\nname: logs\ndescription: Search the logs of api, web and worker.\n---\nRead references/queries.md first.\n"
)
