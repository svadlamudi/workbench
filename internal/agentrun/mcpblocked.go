package agentrun

import (
	"fmt"
	"slices"
	"strings"
)

// MCPServer is an MCP server as claude's init line lists it: its name and whether it connected
// (connected, needs-auth, failed, pending, disabled).
type MCPServer struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}

// MCPBlocked is the error of a turn stopped on its init line because the MCP server its tools
// need is signed out or failed: no model turn could have reached them.
type MCPBlocked struct {
	Server, Status string
}

func (e MCPBlocked) Error() string {
	if e.Status == "failed" {
		return fmt.Sprintf("the MCP server %s failed to connect: run /mcp in a Claude Code terminal, reconnect it, then try again", e.Server)
	}
	return fmt.Sprintf("the MCP server %s needs you to sign in: run /mcp in a Claude Code terminal, sign in to it, then try again", e.Server)
}

// MCPBlockedBy is the server that keeps a turn from every one of tools: of the servers that serve
// one of them, none connected and the first, in the init line's order, needs-auth or failed. A
// server pending, disabled or missing blocks nothing: it may connect yet.
func MCPBlockedBy(servers []MCPServer, tools []string) (MCPBlocked, bool) {
	var blocked *MCPServer
	for i, s := range servers {
		prefix := "mcp__" + agentRuleCharRe.ReplaceAllString(s.Name, "_") + "__"
		if !slices.ContainsFunc(tools, func(t string) bool { return strings.HasPrefix(t, prefix) }) {
			continue
		}
		switch s.Status {
		case "connected":
			return MCPBlocked{}, false
		case "needs-auth", "failed":
			if blocked == nil {
				blocked = &servers[i]
			}
		}
	}
	if blocked == nil {
		return MCPBlocked{}, false
	}
	return MCPBlocked{Server: blocked.Name, Status: blocked.Status}, true
}
