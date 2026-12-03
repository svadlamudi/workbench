package agent

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// fullTurn asks in the conversation and returns the command line its turn ran.
func (e *agentsEnv) fullTurn(id string) []string {
	e.t.Helper()
	n := len(e.calls())
	if done := e.stream(id, e.ask(id, "Fix the failing test").Turn); !*done[len(done)-1].Ev.OK {
		e.t.Fatalf("the turn failed: %+v", done[len(done)-1].Ev)
	}
	return e.calls()[n]
}

func TestAgentFullAccessByDefault(t *testing.T) {
	e := newAgentsEnv(t)
	pid, root := e.addWorkspace()
	task, _ := e.taskSpace()
	for _, c := range []struct{ name, scope, want, gone string }{
		{"the board", "", "board assistant", "Never open a browser, change a file"},
		{"Today", agentScopeToday, "Today", "Never open a browser, change a file"},
		{"a workspace", pid, agentFullWorkspace, "Never change a file"},
		{"a task space", task, "task assistant", "You change nothing outside this folder"},
	} {
		body := map[string]any{"scope": c.scope}
		if c.scope == "" {
			body = map[string]any{}
		}
		conv := e.view(e.post("sessions", body), http.StatusOK)
		if conv.ReadOnly {
			t.Errorf("%s: a new chat is read-only", c.name)
		}
		args := e.fullTurn(conv.ID)
		if testkit.ArgAfter(args, "--permission-mode") != "auto" || testkit.ArgAfter(args, "--permission-prompts") != "none" {
			t.Errorf("%s ran %q", c.name, args)
		}
		for _, flag := range []string{"--restricted", "--tools", "--allowedTools", "--disallowedTools", "--strict-mcp-config", "--plugin-dir", "--settings"} {
			if slices.Contains(args, flag) {
				t.Errorf("%s ran %s: %q", c.name, flag, args)
			}
		}
		rules := testkit.ArgAfter(args, "--append-system-prompt")
		for _, want := range []string{c.want, agentFullClaudeTools, agentFullLast} {
			if !strings.Contains(rules, want) {
				t.Errorf("%s: the rules lack %q", c.name, want)
			}
		}
		for _, gone := range []string{c.gone, "You change nothing yourself", "Never claim you did something: you propose it"} {
			if strings.Contains(rules, gone) {
				t.Errorf("%s: the rules still say %q", c.name, gone)
			}
		}
		if c.scope == pid && !slices.Contains(args, root) {
			t.Errorf("a workspace's turn cannot read its workspace: %q", args)
		}
	}
}

func TestAgentFullAccessToggle(t *testing.T) {
	e := newAgentsEnv(t)
	c := e.create()
	if args := e.fullTurn(c.ID); testkit.ArgAfter(args, "--permission-mode") != "auto" {
		t.Fatalf("ran %q", args)
	}
	if v := e.view(e.post("settings", map[string]any{"id": c.ID, "readOnly": true}), http.StatusOK); !v.ReadOnly {
		t.Fatal("the chat did not turn read-only")
	}
	if got := e.list(); len(got) != 1 || !got[0].ReadOnly {
		t.Errorf("listed %+v", got)
	}
	if args := e.fullTurn(c.ID); testkit.ArgAfter(args, "--permission-mode") != "dontAsk" || !slices.Contains(args, "--restricted") || testkit.ArgAfter(args, "--resume") != c.ClaudeSession {
		t.Errorf("a read-only turn ran %q", args)
	}
	e.view(e.post("settings", map[string]any{"id": c.ID, "readOnly": false}), http.StatusOK)
	if args := e.fullTurn(c.ID); testkit.ArgAfter(args, "--permission-mode") != "auto" {
		t.Errorf("back to full access ran %q", args)
	}
}

func TestAgentQuestionStaysReadOnly(t *testing.T) {
	e := newAgentsEnv(t)
	pid, _ := e.addWorkspace()
	c := e.view(e.post("sessions", map[string]any{"scope": pid, "kind": agentKindQuestion}), http.StatusOK)
	if args := e.fullTurn(c.ID); testkit.ArgAfter(args, "--permission-mode") != "dontAsk" || !slices.Contains(args, "--restricted") {
		t.Errorf("a question ran %q", args)
	}
}

func TestAgentCodexFullAccess(t *testing.T) {
	e := newAgentsEnv(t)
	pid, root := e.addWorkspace()
	c := e.view(e.post("sessions", map[string]any{"scope": pid, "agent": "codex"}), http.StatusOK)
	args := e.fullTurn(c.ID)
	if testkit.ArgAfter(args, "-s") != agentrun.CodexWorkspaceWrite || testkit.ArgAfter(args, "-C") != root || !slices.Contains(args, "sandbox_workspace_write.network_access=true") ||
		slices.Contains(args, "sandbox_workspace_write.network_access=false") {
		t.Errorf("ran %q", args)
	}
	var rules string
	for _, a := range args {
		if s, ok := strings.CutPrefix(a, "developer_instructions="); ok {
			_ = json.Unmarshal([]byte(s), &rules)
		}
	}
	if !strings.Contains(rules, agentFullCodexTools) || strings.Contains(rules, "read-only sandbox") {
		t.Errorf("the developer instructions:\n%s", rules)
	}
}
