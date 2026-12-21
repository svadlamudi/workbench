//go:build darwin || linux

package terminal

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestInterruptCommandsSendEsc(t *testing.T) {
	for twice, want := range map[bool][]string{
		false: {"send-keys", "-t", "=PROJ-12:", "Escape"},
		true:  {"send-keys", "-t", "=PROJ-12:", "Escape", "Escape"},
	} {
		if got := interruptCommands("PROJ-12", twice); !reflect.DeepEqual(got, [][]string{want}) {
			t.Errorf("twice %v: %q, want %q", twice, got, want)
		}
	}
}

const activityJSONL = `{"type":"user","message":{"role":"user","content":"Start PROJ-12"}}
{"type":"assistant","message":{"content":[{"type":"text","text":"Researching the export path.\nMore detail."}]}}
{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Task","input":{"description":"contracts"}},{"type":"tool_use","id":"t2","name":"Task","input":{"description":"docs"}},{"type":"tool_use","id":"t3","name":"Agent","input":{"description":"web"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"done"}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":"done"}]}}
{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"tool_use","id":"s1","name":"Write","input":{"file_path":"/side/chain.go"}}]}}
{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t4","name":"Edit","input":{"file_path":"/src/api/export.go"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t4","content":"ok"}]}}
{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t5","name":"Bash","input":{"command":"go test ./...\ngo vet","description":"Run the tests"}}]}}
not json
`

func TestParseActivity(t *testing.T) {
	got := ParseActivity(strings.NewReader(activityJSONL))
	want := Activity{Writing: "/src/api/export.go", Subagents: Subagents{Done: 2, Total: 3}, LastLine: "Bash Run the tests"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%+v, want %+v", got, want)
	}
	if got := ParseActivity(strings.NewReader(`{"type":"assistant","message":{"content":[{"type":"text","text":"All done.\n"}]}}`)); got.LastLine != "All done." || got.Writing != "" {
		t.Errorf("text only: %+v", got)
	}
}

func TestExitReason(t *testing.T) {
	for tail, want := range map[string]string{
		"API Error: 401 OAuth token has expired. Please run /login\n\nPane is dead (status 1)": "sign-in expired",
		"Claude usage limit reached. Your limit resets at 5pm":                                 "usage limit reached",
		"panic: boom\n\nPane is dead (status 2, Thu Dec 17)\n":                                 "panic: boom",
		"\nPane is dead (signal term, Thu Dec 17 05:21:\n01 2026)":                             "signal term",
		"Pane is dead (status 1, Thu Dec 17\n 05:21:01 2026)\n":                                "status 1",
		"": "",
	} {
		if got := ExitReason(tail); got != want {
			t.Errorf("%q: %q, want %q", tail, got, want)
		}
	}
}

func TestStartOptions(t *testing.T) {
	repos, qa, mode, stop, err := StartOptions(TicketInput{Repos: []string{"api", " web ", "api", ""}, StopAfter: "Research"}, configpkg.TicketDefaults{QAEnv: "sandbox", PermissionMode: "auto"})
	if err != nil || !slices.Equal(repos, []string{"api", "web"}) || qa != "sandbox" || mode != "auto" || stop != "research" {
		t.Errorf("%q %q %q %q %v", repos, qa, mode, stop, err)
	}
	for _, in := range []TicketInput{{Repos: []string{"../etc"}}, {QAEnv: "prod"}, {PermissionMode: "yolo"}, {StopAfter: "plan"}} {
		if _, _, _, _, err := StartOptions(in, configpkg.TicketDefaults{}); err == nil {
			t.Errorf("%+v: no error", in)
		}
	}
	if got := RepoList([]string{"api, web", "cli"}); !slices.Equal(got, []string{"api", "web", "cli"}) {
		t.Errorf("RepoList: %q", got)
	}
}

func TestTicketLaunchStartOptions(t *testing.T) {
	cfg := configpkg.TestConfig(t)
	cfg.TicketDefaults = configpkg.TicketDefaults{MaxPasses: 5}
	l, err := newTicketLaunch(cfg, TicketInput{Ticket: "PROJ-12", Repos: []string{"api", "web"}, QAEnv: "dev", PermissionMode: "auto", StopAfter: "research", Extra: "be brief"}, testkit.TestSessionID)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range []string{"Repos: api, web", "QA env: dev", "Stop after: research", "Max passes: 5"} {
		if !strings.Contains(l.prompt, "\n"+line+"\n") {
			t.Errorf("prompt lacks %q:\n%s", line, l.prompt)
		}
	}
	if !strings.HasSuffix(l.prompt, "Max passes: 5\n\nbe brief") {
		t.Errorf("extra not last:\n%s", l.prompt)
	}
	argv, _ := l.argv(testkit.TestSessionID, "PROJ-12-1", nil, cfg.ClaudeCommand())
	if i := slices.Index(argv, "--permission-mode"); i < 0 || argv[i+1] != "auto" {
		t.Errorf("argv %q lacks --permission-mode auto", argv)
	}
	plain, _ := newTicketLaunch(configpkg.TestConfig(t), TicketInput{Ticket: "PROJ-12"}, testkit.TestSessionID)
	if argv, _ := plain.argv(testkit.TestSessionID, "PROJ-12-1", nil, cfg.ClaudeCommand()); !slices.Equal(argv[slices.Index(argv, "--permission-mode")+1:][:1], []string{"auto"}) {
		t.Errorf("argv %q: a start that picks none and Settings unset is not auto", argv)
	}
}
