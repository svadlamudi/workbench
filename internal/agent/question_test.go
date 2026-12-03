//go:build darwin || linux

package agent

import (
	"maps"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// mainSpace makes the main space, ws/main, the project main: a repo per clone, api and worker, each
// at one commit, and its marker naming them.
func (e *agentsEnv) mainSpace() string {
	e.t.Helper()
	testkit.GitEnv(e.t)
	root := filepath.Join(e.dir, "ws", spaces.AskspaceMainName)
	for _, repo := range []string{"api", "worker"} {
		dir := filepath.Join(root, repo)
		testkit.WriteFile(e.t, filepath.Join(dir, "main.go"), "package main\n\nfunc main() {}\n")
		testkit.Git(e.t, dir, "init", "-q", "-b", "main")
		testkit.Git(e.t, dir, "add", "-A")
		testkit.Git(e.t, dir, "commit", "-q", "-m", "init")
	}
	testkit.WriteFile(e.t, filepath.Join(root, spaces.AskspaceMarker), `{"kind": "main", "trees": [{"name": "api", "dir": "api", "branch": "main"}, `+
		`{"name": "worker", "dir": "worker", "branch": "main"}], "created": "2026-10-16T09:00:00Z"}`)
	e.serve(e.a, spaces.AskspaceMainName, root)
	return root
}

// A question's conversation (Ask a Question) is asked in a workspace: its turns read and explain
// only, with reading and searching, and a shell for the reads of Jira and GitHub through the gate
// alone (no git and no ticket CLI), restricted, with the question's rules and the workspace's
// snapshot. It proposes nothing, and the questions of every workspace list together.
func TestAgentQuestion(t *testing.T) {
	e := newAgentsEnv(t)
	e.cfg.Examples = &configpkg.ExamplesConfig{File: "worker/jobs/run.go"}
	root := e.mainSpace()
	c := e.view(e.post("sessions", map[string]any{"scope": spaces.AskspaceMainName, "kind": "question"}), http.StatusOK)
	if c.Kind != agentKindQuestion || c.Root != root {
		t.Fatalf("created %+v", c.agentConv)
	}
	events := e.stream(c.ID, e.ask(c.ID, "How does a token refresh reach worker?").Turn)
	if got := agentrun.StatusesOf(events); !slices.Equal(got, []string{"Reading the workspace", "Starting Claude", "Claude is thinking"}) {
		t.Errorf("statuses %q", got)
	}
	if done := events[len(events)-1].Ev; !*done.OK {
		t.Fatalf("done %+v", done)
	}
	if v := e.session(c.ID); v.Title != "How does a token refresh reach worker?" {
		t.Errorf("titled %q", v.Title)
	}
	args := e.calls()[0]
	if args[0] != "cwd="+root || testkit.ArgAfter(args, "--permission-mode") != "dontAsk" || !slices.Contains(args, "--strict-mcp-config") || !slices.Contains(args, "--restricted") {
		t.Errorf("ran %q", args)
	}
	if got := testkit.ArgAfter(args, "--tools"); got != "Read,Grep,Glob,WebSearch,WebFetch,Bash" {
		t.Errorf("--tools %q", got)
	}
	gate := agentrun.AgentGateRules(e.cfg)
	if got := testkit.ValuesAfter(args, "--allowedTools"); !slices.Equal(got, slices.Concat([]string{"Read", "Grep", "Glob", "WebSearch", "WebFetch"}, gate)) || len(gate) == 0 {
		t.Errorf("allowed %q", got)
	}
	if got := testkit.ValuesAfter(args, "--disallowedTools"); !slices.Equal(got, slices.Concat([]string{"Edit", "Write", "NotebookEdit"}, agentrun.AgentReadDenied,
		[]string{"Bash(git:*)", "Bash(gh:*)", "Bash(rm:*)", "Bash(rmdir:*)", "Bash(mv:*)", "Bash(cp:*)", "Bash(sed:*)", "Bash(mkdir:*)", "Bash(touch:*)"})) {
		t.Errorf("disallowed %q", got)
	}
	if slices.ContainsFunc(testkit.ValuesAfter(args, "--allowedTools"), func(a string) bool {
		return strings.HasPrefix(a, "Bash(") && !slices.Contains(gate, a) || strings.HasPrefix(a, "Write(")
	}) {
		t.Errorf("a question's claude may run or write something besides the gate's reads: %q", args)
	}
	var dirs []string
	for i, a := range args {
		if a == "--add-dir" {
			dirs = append(dirs, args[i+1])
		}
	}
	if want := []string{root}; !slices.Equal(dirs, want) {
		t.Errorf("added dirs %q, want %q", dirs, want)
	}
	rules := testkit.ArgAfter(args, "--append-system-prompt")
	for _, want := range []string{"code guide of Workbench", "the workspace " + root + ", which is your working directory", "You change nothing yourself",
		"```cb-action", `{"action": "nudge_session", "key": "KEY", "text": "..."} sends a message`, `{"action": "jira_comment", "key": "KEY", "body": "..."}`, "[name](path/to/file.go:42)", "with its repo's folder first (worker/jobs/run.go:42)", "and run only these commands, each on its own: the reads of Jira and GitHub",
		"Never run a command that changes Jira or GitHub, nor any other command: no git."} {
		if !strings.Contains(rules, want) {
			t.Errorf("the rules lack %q:\n%s", want, rules)
		}
	}
	if strings.Contains(rules, e.cfg.TicketCLI) || strings.Contains(rules, `"action": "set_status"`) || strings.Contains(rules, `"action": "open_review"`) {
		t.Errorf("a question's rules offer the ticket CLI or a workspace's own actions:\n%s", rules)
	}
	prompt := args[len(args)-1]
	for _, want := range []string{
		"<workspace>\nWorkspace main in " + root + ", at 2026-10-16 16:45 UTC.\n",
		"Repos:\n- api: branch main",
		"</workspace>\n\nThe user says:\nHow does a token refresh reach worker?",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, prompt)
		}
	}

	// it proposes opening a file, a message to a session and the writes, as cards: their outcomes are
	// taken, those of the board's and a workspace's own actions not
	for action, code := range map[string]int{"open_file": http.StatusOK, "nudge_session": http.StatusOK, "set_status": http.StatusBadRequest, "start_ticket": http.StatusBadRequest} {
		body := map[string]any{"action": action, "path": "api/main.go", "key": "PROJ-1", "text": "x", "status": "parked"}
		if rec := e.post("applied", map[string]any{"id": c.ID, "ref": "0123abcd.0", "action": body, "ok": true}); rec.Code != code {
			t.Errorf("an outcome of %s in a question: code %d, want %d", action, rec.Code, code)
		}
	}

	// the questions of every workspace list together, newest first; a workspace's other chats do not
	chat := e.view(e.post("sessions", map[string]any{"scope": spaces.AskspaceMainName}), http.StatusOK)
	pid, _ := e.addWorkspace()
	other := e.view(e.post("sessions", map[string]any{"scope": pid, "kind": "question"}), http.StatusOK)
	ids := func(list []agentrun.AgentSummary) []string {
		var out []string
		for _, s := range list {
			out = append(out, s.ID)
		}
		return out
	}
	listed := func(q url.Values) []agentrun.AgentSummary {
		t.Helper()
		rec := testkit.Call(t, e.mux, "GET", "/api/agent/sessions?"+q.Encode(), nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("list %v: code %d, %s", q, rec.Code, rec.Body)
		}
		return testkit.Decode[[]agentrun.AgentSummary](t, rec)
	}
	if got := ids(listed(url.Values{"kind": {"question"}})); !slices.Equal(got, []string{other.ID, c.ID}) {
		t.Errorf("the questions %q, want %q", got, []string{other.ID, c.ID})
	}
	if got := listed(url.Values{"kind": {"question"}, "scope": {spaces.AskspaceMainName}}); len(got) != 1 || got[0].ID != c.ID || got[0].Kind != agentKindQuestion || got[0].Root != root {
		t.Errorf("the main space's questions %+v", got)
	}
	if got := ids(e.listScope(spaces.AskspaceMainName)); !slices.Equal(got, []string{chat.ID, c.ID}) {
		t.Errorf("the main space's chats %q", got)
	}

	// a question is asked in a workspace, and no other kind is started here
	for _, body := range []map[string]any{{"kind": "question"}, {"scope": agentScopeToday, "kind": "question"}, {"scope": spaces.AskspaceMainName, "kind": "briefing"},
		{"scope": spaces.AskspaceMainName, "kind": "quiz"}} {
		if rec := e.post("sessions", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%v: code %d, %s", body, rec.Code, rec.Body)
		}
	}
}

// A question asked in a task space reads only, as anywhere: its claude gets the question's tools,
// never the task space's writing ones.
func TestAgentQuestionInTaskSpace(t *testing.T) {
	e := newAgentsEnv(t)
	pid, root := e.taskSpace()
	c := e.view(e.post("sessions", map[string]any{"scope": pid, "kind": "question"}), http.StatusOK)
	e.stream(c.ID, e.ask(c.ID, "What does the RFC say?").Turn)
	args := e.calls()[0]
	if args[0] != "cwd="+root || testkit.ArgAfter(args, "--permission-mode") != "dontAsk" || testkit.ArgAfter(args, "--tools") != "Read,Grep,Glob,WebSearch,WebFetch,Bash" ||
		slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "Write(") || strings.HasPrefix(a, "Edit(") }) {
		t.Errorf("a question in a task space ran %q", args)
	}
	if rules := testkit.ArgAfter(args, "--append-system-prompt"); !strings.Contains(rules, "code guide") || strings.Contains(rules, "task assistant") {
		t.Errorf("rules:\n%s", rules)
	}
}

// Codex answers a question in its read-only sandbox, its own web search live, with the question's
// rules for codex.
func TestAgentQuestionCodex(t *testing.T) {
	e := newAgentsEnv(t)
	root := e.mainSpace()
	c := e.view(e.post("sessions", map[string]any{"scope": spaces.AskspaceMainName, "kind": "question", "agent": "codex"}), http.StatusOK)
	if done := e.stream(c.ID, e.ask(c.ID, "Where does api start?").Turn); !*done[len(done)-1].Ev.OK {
		t.Fatalf("done %+v", done[len(done)-1].Ev)
	}
	args := e.calls()[0]
	if args[0] != "cwd="+root || testkit.ArgAfter(args, "-s") != "read-only" || !slices.Contains(args, `web_search="live"`) {
		t.Errorf("codex ran %q", args)
	}
	instructions := ""
	for i, a := range args {
		if a == "-c" && strings.HasPrefix(args[i+1], "developer_instructions=") {
			instructions = args[i+1]
		}
	}
	for _, want := range []string{"code guide of Workbench", "You run in a read-only sandbox", "git blame"} {
		if !strings.Contains(instructions, want) {
			t.Errorf("the instructions lack %q: %s", want, instructions)
		}
	}
}

// The answer a walkthrough of code tours: the one named, else the last that came whole, past those
// that failed or stopped, with the question it answers, as a title its topic, else the
// conversation's title for a question of images alone; none in another workspace. A question's
// conversation lists as toured while it has such an answer.
func TestAgentAnswered(t *testing.T) {
	e := newAgentsEnv(t)
	root := e.mainSpace()
	conv := func(title, kind string, msgs ...agentrun.AgentMessage) *agentConv {
		c := &agentConv{ID: textx.NewUUID(), Title: title, Created: agentNow, Updated: agentNow, Agent: walkthrough.AgentClaude, Scope: spaces.AskspaceMainName, Root: root, Kind: kind, Messages: msgs}
		e.a.mu.Lock()
		e.a.conversations()[c.ID] = c
		e.a.mu.Unlock()
		return c
	}
	asked := func(id, text string) agentrun.AgentMessage {
		return agentrun.AgentMessage{ID: id, Role: agentUser, Text: text, At: agentNow}
	}
	answer := func(id, text, err string) agentrun.AgentMessage {
		return agentrun.AgentMessage{ID: id, Role: walkthrough.AgentAnswer, Text: text, Error: err, At: agentNow}
	}
	c := conv("Token renewal", agentKindQuestion, asked("0000000a", "How does api renew its token?\nIn detail, please."), answer("0000000b", "On a ticker.", ""),
		asked("0000000c", "And when worker answers 502?"), answer("0000000d", "Half an answer", "stopped"))
	shot := conv("A screenshot", agentKindQuestion, agentrun.AgentMessage{ID: "0000000e", Role: agentUser, Images: []agentrun.AgentImage{{Path: "/p/a.png"}}, At: agentNow},
		answer("0000000f", "It shows a 401.", ""))
	failed := conv("Nothing yet", agentKindQuestion, asked("00000010", "Why?"), answer("00000011", "", "claude failed"))
	chat := conv("A chat", "", asked("00000012", "Hi"), answer("00000013", "Hello.", ""))

	got, code, err := e.a.Answered(c.ID, "", root)
	if err != nil || got.Answer.ID != "0000000b" || got.Question.ID != "0000000a" || got.Topic != "How does api renew its token?" || len(got.Earlier) != 0 {
		t.Errorf("the last that came whole: %d %v %+v", code, err, got)
	}
	if _, code, _ := e.a.Answered(c.ID, "0000000d", root); code != http.StatusConflict {
		t.Errorf("an answer named that stopped: code %d", code)
	}
	if got, _, err := e.a.Answered(shot.ID, "", root); err != nil || got.Topic != "A screenshot" {
		t.Errorf("a question of images alone: %v, topic %q", err, got.Topic)
	}
	if _, code, _ := e.a.Answered(c.ID, "", filepath.Join(e.dir, "elsewhere")); code != http.StatusNotFound {
		t.Errorf("another workspace: code %d", code)
	}
	toured := map[string]bool{}
	for _, s := range e.listScope(spaces.AskspaceMainName) {
		toured[s.ID] = s.Toured
	}
	if want := map[string]bool{c.ID: true, shot.ID: true, failed.ID: false, chat.ID: false}; !maps.Equal(toured, want) {
		t.Errorf("toured %v, want %v", toured, want)
	}
}

// A question's rules render as their goldens in testdata/prompts, for claude and for codex:
// question_rules.configured.golden with the example profile's examples, Jira and GitHub on,
// question_rules.default.golden with none. The gate, the test binary's agent-read, reads <gate>.
func TestAgentQuestionRulesGoldens(t *testing.T) {
	for name, cfg := range map[string]*configpkg.Config{"configured": configpkg.ExampleConfig(t), "default": configpkg.BareConfig(t)} {
		root := filepath.Join(testkit.FakeHome, "code", "spaces", "PROJ-1001")
		got := "# claude\n" + agentQuestionRules(cfg, walkthrough.AgentClaude, root, "PROJ-1001", agentProjects{main: []string{"PROJ"}}) + "\n\n# codex\n" + agentQuestionRules(cfg, agentrun.AgentCodex, root, "PROJ-1001", agentProjects{main: []string{"PROJ"}}) + "\n"
		testkit.CheckGolden(t, filepath.Join("prompts", "question_rules."+name+".golden"), strings.ReplaceAll(got, agentrun.AgentGate(), "<gate>"))
	}
}
