//go:build darwin || linux

package agentrun

import "testing"

// A turn is blocked only by the servers that serve its own tools, matched by Claude Code's tool
// naming, when none of them connected and one is signed out or failed; a server missing, pending or
// not listed at all blocks nothing.
func TestMCPBlockedBy(t *testing.T) {
	ctxTools := []string{"mcp__plugin_acme-ctx_ctx__slack-thread", "mcp__plugin_acme-ctx_ctx__slack-history"}
	srv := func(name, status string) MCPServer { return MCPServer{Name: name, Status: status} }
	for _, tc := range []struct {
		name    string
		servers []MCPServer
		tools   []string
		want    MCPBlocked
		blocked bool
	}{
		{"signed out", []MCPServer{srv("plugin:acme-ctx:ctx", "needs-auth")}, ctxTools, MCPBlocked{"plugin:acme-ctx:ctx", "needs-auth"}, true},
		{"connected", []MCPServer{srv("plugin:acme-ctx:ctx", "connected")}, ctxTools, MCPBlocked{}, false},
		{"failed", []MCPServer{srv("plugin:acme-ctx:ctx", "failed")}, ctxTools, MCPBlocked{"plugin:acme-ctx:ctx", "failed"}, true},
		{"pending", []MCPServer{srv("plugin:acme-ctx:ctx", "pending")}, ctxTools, MCPBlocked{}, false},
		{"server missing", []MCPServer{}, ctxTools, MCPBlocked{}, false},
		{"no init line", nil, ctxTools, MCPBlocked{}, false},
		{"another server signed out, ours connected", []MCPServer{srv("plugin:acme-docs:docs", "needs-auth"), srv("plugin:acme-ctx:ctx", "connected")}, ctxTools, MCPBlocked{}, false},
		{"another server signed out, ours missing", []MCPServer{srv("plugin:acme-docs:docs", "needs-auth")}, ctxTools, MCPBlocked{}, false},
		{"a look-alike prefix", []MCPServer{srv("plugin:acme-ctx:ctx2", "needs-auth")}, ctxTools, MCPBlocked{}, false},
		{"a connector", []MCPServer{srv("claude.ai Chat", "needs-auth")}, []string{"mcp__claude_ai_Chat__chat_add_reaction"}, MCPBlocked{"claude.ai Chat", "needs-auth"}, true},
		{"two servers, one connected", []MCPServer{srv("plugin:acme-ctx:ctx", "needs-auth"), srv("plugin:acme-b:b", "connected")},
			[]string{ctxTools[0], "mcp__plugin_acme-b_b__read"}, MCPBlocked{}, false},
		{"two servers, both signed out", []MCPServer{srv("plugin:acme-ctx:ctx", "needs-auth"), srv("plugin:acme-b:b", "needs-auth")},
			[]string{ctxTools[0], "mcp__plugin_acme-b_b__read"}, MCPBlocked{"plugin:acme-ctx:ctx", "needs-auth"}, true},
		{"no tools needed", []MCPServer{srv("plugin:acme-ctx:ctx", "needs-auth")}, nil, MCPBlocked{}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got, blocked := MCPBlockedBy(tc.servers, tc.tools); got != tc.want || blocked != tc.blocked {
				t.Errorf("MCPBlockedBy = %+v %v, want %+v %v", got, blocked, tc.want, tc.blocked)
			}
		})
	}
}

// The error names the server and what to do about it, in claude's own command.
func TestMCPBlockedError(t *testing.T) {
	for _, tc := range []struct {
		in   MCPBlocked
		want string
	}{
		{MCPBlocked{"plugin:acme-ctx:ctx", "needs-auth"}, "the MCP server plugin:acme-ctx:ctx needs you to sign in: run /mcp in a Claude Code terminal, sign in to it, then try again"},
		{MCPBlocked{"plugin:acme-ctx:ctx", "failed"}, "the MCP server plugin:acme-ctx:ctx failed to connect: run /mcp in a Claude Code terminal, reconnect it, then try again"},
	} {
		if got := tc.in.Error(); got != tc.want {
			t.Errorf("%+v: %q, want %q", tc.in, got, tc.want)
		}
	}
}
