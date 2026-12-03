//go:build darwin || linux

package agent

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// codexThread is the thread testdata/agent/codex.sh starts, and codexAnswerText what
// codex-answer.jsonl answers, its first message streamed before its #gate line.
const (
	codexThread     = "0199f1c2-7a3e-7d10-9b8e-5c4d3e2f1a0b"
	codexFirstChunk = "PROJ-12 waits for you: its session asks for a permission."
	codexAnswerText = codexFirstChunk + "\n\nPROJ-7 has had no activity for 4 days. Park it until the API work lands?\n\n" +
		"```cb-action\n{\"action\": \"set_status\", \"key\": \"PROJ-7\", \"status\": \"parked\"}\n```"
)

func TestCodexArgs(t *testing.T) {
	first := agentrun.CodexArgs(walkthrough.CodexReadOnly, "", "", "the \"rules\"\n", "/w/PROJ-12", "", "-- a prompt", nil, nil)
	want := []string{"exec", "--json", "-s", "read-only", "-C", "/w/PROJ-12", "--skip-git-repo-check", "-c", `developer_instructions="the \"rules\"\n"`, "--", "-- a prompt"}
	if !slices.Equal(first, want) {
		t.Errorf("a first turn:\n%q\nwant:\n%q", first, want)
	}
	// a later turn resumes the thread, with exec's own options before resume, which takes neither
	// -s nor -C
	next := agentrun.CodexArgs(walkthrough.CodexReadOnly, "gpt-6-astra", "xhigh", "r", "/w", codexThread, "p", []string{"goland", "my.server"}, nil)
	want = []string{"exec", "--json", "-s", "read-only", "-C", "/w", "--skip-git-repo-check", "-m", "gpt-6-astra", "-c", `model_reasoning_effort="xhigh"`,
		"-c", `developer_instructions="r"`, "-c", "mcp_servers.goland.enabled=false", "-c", `mcp_servers."my.server".enabled=false`,
		"resume", codexThread, "--", "p"}
	if !slices.Equal(next, want) {
		t.Errorf("a later turn:\n%q\nwant:\n%q", next, want)
	}
	// a task space's turn writes in its folder alone: not in /tmp or $TMPDIR, with no network for its
	// commands, searching the web live
	task := agentrun.CodexArgs(agentrun.CodexWorkspaceWrite, "", "", "r", "/ws/task-x", codexThread, "p", nil, nil)
	want = []string{"exec", "--json", "-s", "workspace-write", "-C", "/ws/task-x", "--skip-git-repo-check",
		"-c", "sandbox_workspace_write.network_access=false", "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
		"-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true", "-c", `web_search="live"`, "-c", `developer_instructions="r"`,
		"resume", codexThread, "--", "p"}
	if !slices.Equal(task, want) {
		t.Errorf("a task space's turn:\n%q\nwant:\n%q", task, want)
	}
	// a walkthrough of code or a briefing searches no web, whatever codex's config says; settings
	// go after a workspace-write sandbox's own
	offline := agentrun.CodexArgs(walkthrough.CodexReadOnly, "", "", "r", "/w", "", "p", nil, nil, walkthrough.CodexOffline...)
	want = []string{"exec", "--json", "-s", "read-only", "-C", "/w", "--skip-git-repo-check", "-c", `web_search="disabled"`, "-c", `developer_instructions="r"`, "--", "p"}
	if !slices.Equal(offline, want) {
		t.Errorf("an offline turn:\n%q\nwant:\n%q", offline, want)
	}
	if got := agentrun.CodexArgs(agentrun.CodexWorkspaceWrite, "", "", "r", "/w", "", "p", nil, nil, "x=1"); !slices.Equal(got[7:17], []string{"-c", "sandbox_workspace_write.network_access=false",
		"-c", "sandbox_workspace_write.exclude_slash_tmp=true", "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true", "-c", `web_search="live"`, "-c", "x=1"}) {
		t.Errorf("a task space's turn with a setting: %q", got)
	}
	// images go with -i each: exec's before its options, which end its list of images, and resume's
	// after the thread
	images := []string{"/p/attachments/2026-10-19/a.png", "/p/attachments/2026-10-19/b.webp"}
	first = agentrun.CodexArgs(walkthrough.CodexReadOnly, "gpt-6-astra", "", "r", "/w", "", "p", nil, images)
	want = []string{"exec", "--json", "-s", "read-only", "-C", "/w", "--skip-git-repo-check", "-i", images[0], "-i", images[1], "-m", "gpt-6-astra",
		"-c", `developer_instructions="r"`, "--", "p"}
	if !slices.Equal(first, want) {
		t.Errorf("a first turn with images:\n%q\nwant:\n%q", first, want)
	}
	next = agentrun.CodexArgs(walkthrough.CodexReadOnly, "", "", "r", "/w", codexThread, "p", []string{"goland"}, images[:1])
	want = []string{"exec", "--json", "-s", "read-only", "-C", "/w", "--skip-git-repo-check", "-c", `developer_instructions="r"`,
		"-c", "mcp_servers.goland.enabled=false", "resume", codexThread, "-i", images[0], "--", "p"}
	if !slices.Equal(next, want) {
		t.Errorf("a later turn with images:\n%q\nwant:\n%q", next, want)
	}
	if got := (&configpkg.Config{}).EffectiveCodexCmd(); !slices.Equal(got, []string{"codex"}) {
		t.Errorf("codexCmd %q", got)
	}
	home := os.Getenv("HOME")
	if got := (&configpkg.Config{CodexCmd: []string{"~/bin/codex", "-c", "x=1"}}).EffectiveCodexCmd(); !slices.Equal(got, []string{filepath.Join(home, "bin/codex"), "-c", "x=1"}) {
		t.Errorf("codexCmd %q", got)
	}
}

func TestCodexServerNames(t *testing.T) {
	out := []byte("\x1b]1337;RemoteHost=me@devbox\x07\x1b[?1h\x1b=" + `[{"name": "goland", "enabled": true}, {"name": "my.server", "enabled": false}]` + "\n")
	if got, err := agentrun.CodexServerNames(out); err != nil || !slices.Equal(got, []string{"goland", "my.server"}) {
		t.Errorf("names %q, %v", got, err)
	}
	if got, err := agentrun.CodexServerNames([]byte("[]")); err != nil || len(got) != 0 {
		t.Errorf("no servers: %q, %v", got, err)
	}
	for _, bad := range []string{"", "No MCP servers configured", "[{"} {
		if _, err := agentrun.CodexServerNames([]byte(bad)); err == nil {
			t.Errorf("%q read as a list", bad)
		}
	}
}

// codexConfigModel finds the model of codex's config: its profile's, else its own, never one of a
// table, a multi-line string, an array or a comment.
func TestCodexConfigModel(t *testing.T) {
	for name, tc := range map[string]struct{ toml, want string }{
		"top-level":         {"model = \"gpt-6-astra\"\n", "gpt-6-astra"},
		"literal, comments": {"# model = \"no\"\nmodel='gpt-6-astra' # the default\r\n", "gpt-6-astra"},
		"quoted key":        {`"model" = "gpt-6"`, "gpt-6"},
		"escapes":           {`model = "gpt-6"`, "gpt-6"},
		"none":              {"approval_policy = \"never\"\n", ""},
		"a table's":         {"[mcp_servers.goland]\nmodel = \"not-codex\"\n", ""},
		"an array table's":  {"[[hooks]]\nmodel = \"no\"\n", ""},
		"profile":           {"profile = \"deep\"\nmodel = \"gpt-6\"\n\n[profiles.fast]\nmodel = \"gpt-6-mini\"\n\n[ profiles . deep ] # mine\nmodel = \"gpt-6-astra\"\n", "gpt-6-astra"},
		"quoted profile":    {"profile = \"my deep\"\n[profiles.\"my deep\"]\nmodel = \"o9\"\n", "o9"},
		"profile, no model": {"profile = \"fast\"\nmodel = \"gpt-6\"\n[profiles.fast]\nmodel_reasoning_effort = \"low\"\n", "gpt-6"},
		"multi-line string": {"developer_instructions = \"\"\"\n[not a table]\nmodel = \"no\"\n\"\"\"\nmodel = \"gpt-6-astra\"\n", "gpt-6-astra"},
		"one-line triple":   {"notes = \"\"\"short\"\"\"\nmodel = \"yes\"\n", "yes"},
		"literal multi":     {"notes = '''\nmodel = \"no\"\n'''\nmodel = \"yes\"\n", "yes"},
		"multi-line array":  {"notify = [\n  \"say\",\n  [\"x]\"],\n]\nmodel = \"gpt-6-astra\"\n", "gpt-6-astra"},
		"inline table":      {"env = { A = \"[b]\", B = '}' }\nmodel = \"m\"\n", "m"},
		"not a string":      {"model = 5\n", ""},
		"unclosed":          {"model = \"gpt\n", ""},
	} {
		if got := codexConfigModel([]byte(tc.toml)); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
	t.Setenv("CODEX_HOME", "/opt/codex")
	if got := codexConfigPath(); got != "/opt/codex/config.toml" {
		t.Errorf("codexConfigPath %q", got)
	}
}

// TomlString writes the escapes a JSON string has too, so JSON reads its quoting back.
func TestTomlString(t *testing.T) {
	for _, s := range []string{"", "plain", `a "quoted" \ back\slash`, "lines\nand\ttabs\r", "nul\x00 bell\a del\x7f", "ünïcode ✓ and `fences`"} {
		quoted := agentrun.TomlString(s)
		var back string
		if err := json.Unmarshal([]byte(quoted), &back); err != nil || back != s {
			t.Errorf("tomlString(%q) = %s, read back %q, %v", s, quoted, back, err)
		}
		if strings.ContainsFunc(quoted, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
			t.Errorf("tomlString(%q) = %q holds a control character", s, quoted)
		}
	}
	if got := agentrun.TomlString("a\x7fb"); got != `"a\u007Fb"` {
		t.Errorf("DEL: %s", got)
	}
}

func TestCodexStream(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("testdata", "agent", "codex-answer.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	j := &agentrun.WalkJob{ID: "0123456789abcdef", Kind: "agent", Cancel: func() {}, Changed: make(chan struct{})}
	st := &agentrun.CodexStream{Job: j, Root: "/w", Started: "Codex is thinking", Tools: map[string]bool{}}
	w := &agentrun.LineWriter{Line: st.Line}
	stream := strings.NewReplacer("@THREAD@", codexThread, "@ROOT@", "/w", "#gate\n", "").Replace(string(data))
	_, _ = w.Write([]byte("\x1b]1337;CurrentDir=/w\x07" + stream))
	w.Flush()
	if !st.Begun || !st.Done || st.Thread != codexThread || st.Last != strings.TrimPrefix(codexAnswerText, codexFirstChunk+"\n\n") {
		t.Fatalf("stream ended %+v", st)
	}
	var got []agentrun.WalkEvent
	_, events, _, _ := j.Since(0)
	for _, raw := range events {
		var ev agentrun.WalkEvent
		if err := json.Unmarshal(raw, &ev); err != nil {
			t.Fatal(err)
		}
		got = append(got, ev)
	}
	want := []agentrun.WalkEvent{
		{Type: "status", Text: "Codex is thinking"},
		{Type: "status", Text: "Reading the board snapshot"},
		{Type: "tool", Name: "Read", Detail: "ticket-docs/PROJ-9-review.md"},
		{Type: "tool", Name: "Grep", Detail: "uncommitted", Path: "notes"},
		{Type: "text", Delta: codexFirstChunk},
		{Type: "status", Text: "stream disconnected before completion; reconnecting 1/5"},
		{Type: "text", Delta: "\n\n" + strings.TrimPrefix(codexAnswerText, codexFirstChunk+"\n\n")},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("events:\n%+v\nwant:\n%+v", got, want)
	}

	// a failed turn says why; an event of an unexpected shape leaves the rest read
	st = &agentrun.CodexStream{Job: j, Tools: map[string]bool{}}
	for _, line := range []string{
		`{"type":"thread.started","thread_id":"--not a thread"}`,
		`{"type":"item.completed","item":{"id":"i9","type":"file_change","changes":[{"path":"/w/x.go","kind":"update"}],"status":"completed"}}`,
		`{"type":"item.completed","item":{"id":"i10","type":"web_search","query":"codex exec resume"}}`,
		`{"type":"item.completed","item":{"id":"i11","type":"agent_message","text":7}}`,
		`{"type":"turn.failed","error":"usage limit reached"}`,
	} {
		st.Line([]byte(line))
	}
	if !st.Begun || st.Thread != "" || st.Done || st.Failure != "usage limit reached" {
		t.Errorf("a failed turn ended %+v", st)
	}
	_, events, _, _ = j.Since(len(want))
	var tools []string
	for _, raw := range events {
		var ev agentrun.WalkEvent
		_ = json.Unmarshal(raw, &ev)
		if ev.Type == "tool" {
			tools = append(tools, ev.Name+" "+ev.Detail)
		}
	}
	if !slices.Equal(tools, []string{"Edit /w/x.go", "WebSearch codex exec resume"}) {
		t.Errorf("tools %q", tools)
	}
}

func TestCodexCommandEvent(t *testing.T) {
	for command, want := range map[string]agentrun.WalkEvent{
		"/bin/sh -lc 'sed -n 1,80p worker/a.go'":   {Name: "Read", Detail: "worker/a.go"},
		`bash -lc "cat /w/worker/b.go"`:            {Name: "Read", Detail: "worker/b.go"},
		"nl -ba main.go":                           {Name: "Read", Detail: "main.go"},
		"/bin/sh -lc \"rg -n 'func main' worker\"": {Name: "Grep", Detail: "func main", Path: "worker"},
		"zsh -lc 'grep -rn TODO .'":                {Name: "Grep", Detail: "TODO"},
		"/bin/sh -lc 'git diff main -- x.go'":      {Name: "Bash", Detail: "git diff main -- x.go"},
		"/bin/sh -lc 'cat a.go | head'":            {Name: "Bash", Detail: "cat a.go | head"},
		"/bin/sh -lc 'sed s/a/b/ x.go'":            {Name: "Bash", Detail: "sed s/a/b/ x.go"},
		"/bin/sh -lc 'cat a.go b.go'":              {Name: "Bash", Detail: "cat a.go b.go"},
		"ls -la":                                   {Name: "Bash", Detail: "ls -la"},
		"echo 'unclosed":                           {Name: "Bash", Detail: "echo 'unclosed"},
	} {
		want.Type = "tool"
		if got := agentrun.CodexCommandEvent("/w", command); got != want {
			t.Errorf("codexCommandEvent(%q) = %+v, want %+v", command, got, want)
		}
	}
	for in, want := range map[string][]string{
		`a 'b c' "d \"e\" \$f" g\ h`: {"a", "b c", `d "e" $f`, "g h"},
		"  spaced\tout\n":            {"spaced", "out"},
		`''`:                         {""},
	} {
		if got, ok := agentrun.ShellWords(in); !ok || !slices.Equal(got, want) {
			t.Errorf("shellWords(%q) = %q, %v", in, got, ok)
		}
	}
	for _, in := range []string{`'open`, `"open`, `"\"`} {
		if _, ok := agentrun.ShellWords(in); ok {
			t.Errorf("shellWords(%q) took an unclosed quote", in)
		}
	}
	if got := agentrun.CodexHeading("**Planning the review**\n\nFirst I read the diff."); got != "Planning the review" {
		t.Errorf("heading %q", got)
	}
}

func TestAgentCodexTurn(t *testing.T) {
	e := newAgentsEnv(t)
	e.cfg.CodexModel = "gpt-6-astra"
	c := e.view(e.post("sessions", map[string]any{"readOnly": true, "agent": "codex", "effort": "high"}), http.StatusOK)
	v := e.ask(c.ID, "What needs my attention?")
	events := e.stream(c.ID, v.Turn)
	if got := agentrun.StatusesOf(events); !slices.Equal(got, []string{"Reading the board", "Starting Codex", "Codex is thinking", "Reading the board snapshot",
		"stream disconnected before completion; reconnecting 1/5"}) {
		t.Errorf("statuses %q", got)
	}
	tools := agentrun.EventsOf(events, "tool")
	if len(tools) != 2 || tools[0].Name != "Read" || tools[0].Detail != "ticket-docs/PROJ-9-review.md" || tools[1].Name != "Grep" || tools[1].Path != "notes" {
		t.Errorf("tools %+v", tools)
	}
	if got := agentrun.TextOf(events); got != codexAnswerText {
		t.Errorf("text %q", got)
	}
	if done := events[len(events)-1].Ev; done.OK == nil || !*done.OK || done.Answer != codexAnswerText {
		t.Fatalf("done %+v", done)
	}
	v = e.session(c.ID)
	if v.Thread != codexThread || !v.Begun || v.Running || !reflect.DeepEqual(roles(v.Messages), []string{agentUser, walkthrough.AgentAnswer}) {
		t.Fatalf("after the turn: %+v", v)
	}
	if a := v.Messages[1]; a.Text != codexAnswerText || len(a.Tools) != 2 || a.Error != "" {
		t.Errorf("answer %+v", a)
	}

	calls := e.calls()
	args := calls[0]
	if args[0] != "cwd="+e.cfg.TicketCwd {
		t.Errorf("ran in %s", args[0])
	}
	if !slices.Equal(args[1:8], []string{"exec", "--json", "-s", "read-only", "-C", e.cfg.TicketCwd, "--skip-git-repo-check"}) || slices.Contains(args, "resume") {
		t.Errorf("the first turn ran %q", args)
	}
	if testkit.ArgAfter(args, "-m") != "gpt-6-astra" || !slices.Contains(args, `model_reasoning_effort="high"`) {
		t.Errorf("model and effort: %q", args)
	}
	var rules string
	for _, a := range args {
		if s, ok := strings.CutPrefix(a, "developer_instructions="); ok {
			if err := json.Unmarshal([]byte(s), &rules); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, want := range []string{"board assistant", "read-only sandbox", e.cfg.TicketCLI + " board --json", "git log", "```cb-action\n{\"action\": \"set_status\"", "Never claim you did something"} {
		if !strings.Contains(rules, want) {
			t.Errorf("the developer instructions lack %q", want)
		}
	}
	if args[len(args)-2] != "--" || !strings.HasPrefix(args[len(args)-1], "<board>\nBoard at ") || !strings.HasSuffix(args[len(args)-1], "The user says:\nWhat needs my attention?") {
		t.Errorf("the prompt: %q", args[len(args)-2:])
	}

	// the next turn resumes the thread, at the effort it asks for
	v = e.view(e.post("ask", map[string]any{"id": c.ID, "text": "And then?", "effort": "ultra"}), http.StatusAccepted)
	e.stream(c.ID, v.Turn)
	args = e.calls()[1]
	if i := slices.Index(args, "resume"); i < 0 || args[i+1] != codexThread || slices.Index(args, "-s") > i || slices.Index(args, "-C") > i {
		t.Errorf("the second turn ran %q", args)
	}
	if !slices.Contains(args, `model_reasoning_effort="ultra"`) || e.session(c.ID).Effort != "ultra" {
		t.Errorf("the effort asked for: %q", args)
	}
	if rec := e.post("ask", map[string]any{"id": c.ID, "text": "x", "effort": "minimal"}); rec.Code != http.StatusBadRequest {
		t.Errorf("codex asked at minimal: code %d", rec.Code)
	}
}

func TestAgentCodexFailures(t *testing.T) {
	e := newAgentsEnv(t, "AG_CODEX=crash")
	c := e.view(e.post("sessions", map[string]any{"agent": "codex"}), http.StatusOK)
	done := e.stream(c.ID, e.ask(c.ID, "hello").Turn)
	if d := done[len(done)-1].Ev; *d.OK || !strings.Contains(d.Error, "codex ended without an answer (exit status 2): error: unexpected argument '--frobnicate'") {
		t.Errorf("a crash ended %+v", d)
	}
	if v := e.session(c.ID); v.Begun || v.Thread != "" {
		t.Fatalf("after a crash: %+v", v)
	}

	// a failed turn after the thread started: the retry resumes it
	e.a.env = slices.Concat(e.a.env[:len(e.a.env)-1], []string{"AG_CODEX=codex-failed"})
	v := e.view(e.post("ask", map[string]any{"id": c.ID, "retry": true}), http.StatusAccepted)
	done = e.stream(c.ID, v.Turn)
	if d := done[len(done)-1].Ev; *d.OK || d.Error != "codex failed: unexpected status 529 Overloaded" {
		t.Errorf("a failed turn ended %+v", d)
	}
	if tools := agentrun.EventsOf(done, "tool"); len(tools) != 1 || tools[0].Name != "goland.get_file_problems" {
		t.Errorf("tools %+v", tools)
	}
	v = e.session(c.ID)
	if last := v.Messages[len(v.Messages)-1]; !v.Begun || v.Thread != codexThread || last.Text != "Let me look at the diff." || last.Error == "" {
		t.Fatalf("after a failed turn: %+v", v)
	}
	if slices.Contains(e.calls()[1], "resume") {
		t.Errorf("the retry of a thread never started resumed: %q", e.calls()[1])
	}

	// a turn's MCP servers come off; codex never runs while they cannot be listed
	if last := e.calls()[len(e.calls())-1]; !slices.Contains(last, "mcp_servers.goland.enabled=false") {
		t.Errorf("the turn left goland's MCP server on: %q", last)
	}
	runs := len(e.calls())
	e.a.env = append(e.a.env, "AG_MCP_FAIL=1")
	v = e.view(e.post("ask", map[string]any{"id": c.ID, "retry": true}), http.StatusAccepted)
	done = e.stream(c.ID, v.Turn)
	if d := done[len(done)-1].Ev; *d.OK || !strings.Contains(d.Error, "codex mcp list failed") || !strings.Contains(d.Error, "Error: failed to load config") ||
		strings.Contains(d.Error, "\x1b") || len(e.calls()) != runs {
		t.Errorf("with codex mcp list failing: %+v, %d runs after %d", d, len(e.calls()), runs)
	}
	e.a.env = e.a.env[:len(e.a.env)-1]

	// a thread codex no longer has begins again
	e.a.env = slices.Concat(e.a.env[:len(e.a.env)-1], []string{"AG_NO_THREAD=1"})
	v = e.view(e.post("ask", map[string]any{"id": c.ID, "retry": true}), http.StatusAccepted)
	done = e.stream(c.ID, v.Turn)
	if d := done[len(done)-1].Ev; *d.OK || !strings.Contains(d.Error, "No saved session found with ID "+codexThread) {
		t.Errorf("a lost thread ended %+v", d)
	}
	if i := slices.Index(e.calls()[2], "resume"); i < 0 || e.calls()[2][i+1] != codexThread {
		t.Errorf("ran %q", e.calls()[2])
	}
	if v = e.session(c.ID); v.Begun || v.Thread != "" {
		t.Errorf("the thread codex lost is kept: %+v", v)
	}
	v = e.view(e.post("ask", map[string]any{"id": c.ID, "retry": true}), http.StatusAccepted)
	if done = e.stream(c.ID, v.Turn); !*done[len(done)-1].Ev.OK || slices.Contains(e.calls()[3], "resume") {
		t.Errorf("the thread begun again: %+v, %q", done[len(done)-1].Ev, e.calls()[3])
	}

	e.cfg.CodexModel = "gpt; rm -rf ~"
	done = e.stream(c.ID, e.ask(c.ID, "and now?").Turn)
	if d := done[len(done)-1].Ev; *d.OK || !strings.Contains(d.Error, `codex_model "gpt; rm -rf ~" is not a model name`) || len(e.calls()) != 4 {
		t.Errorf("a bad codex_model: %+v", d)
	}
}

func TestAgentCodexStop(t *testing.T) {
	e := newAgentsEnv(t)
	e.makeGate()
	c := e.view(e.post("sessions", map[string]any{"agent": "codex"}), http.StatusOK)
	v := e.ask(c.ID, "What needs my attention?")
	if !testkit.Eventually(10*time.Second, func() bool { return e.turnText(c.ID) == codexFirstChunk }) {
		t.Fatalf("streamed %q", e.turnText(c.ID))
	}
	if rec := e.post("stop", map[string]any{"id": c.ID}); rec.Code != http.StatusOK {
		t.Fatalf("stop: code %d", rec.Code)
	}
	if done := e.stream(c.ID, v.Turn); done[len(done)-1].Ev.Error != "stopped" {
		t.Errorf("done %+v", done[len(done)-1].Ev)
	}
	if v = e.session(c.ID); !v.Begun || v.Thread != codexThread || v.Messages[1].Text != codexFirstChunk {
		t.Errorf("after the stop: %+v", v)
	}
}

func TestAgentCodexWorkspace(t *testing.T) {
	e := newAgentsEnv(t)
	pid, root := e.addWorkspace()
	c := e.view(e.post("sessions", map[string]any{"readOnly": true, "scope": pid, "agent": "codex"}), http.StatusOK)
	v := e.view(e.post("ask", map[string]any{"id": c.ID, "text": "Explain this file", "context": map[string]any{"file": "util.go"}}), http.StatusAccepted)
	events := e.stream(c.ID, v.Turn)
	if got := agentrun.StatusesOf(events)[:3]; !slices.Equal(got, []string{"Reading the workspace", "Starting Codex", "Codex is thinking"}) {
		t.Errorf("statuses %q", got)
	}
	args := e.calls()[0]
	if args[0] != "cwd="+root || testkit.ArgAfter(args, "-C") != root || slices.Contains(args, "--add-dir") || slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "model_reasoning_effort") }) {
		t.Errorf("ran %q", args)
	}
	var rules string
	for _, a := range args {
		if s, ok := strings.CutPrefix(a, "developer_instructions="); ok {
			_ = json.Unmarshal([]byte(s), &rules)
		}
	}
	for _, want := range []string{"workspace assistant", "the workspace " + root + " of PROJ-12", "read-only sandbox", "git diff", `{"action": "open_file"`} {
		if !strings.Contains(rules, want) {
			t.Errorf("the developer instructions lack %q", want)
		}
	}
	if prompt := args[len(args)-1]; !strings.Contains(prompt, "<editor>\nThe user has util.go open.\n</editor>\n\nThe user says:\nExplain this file") {
		t.Errorf("the prompt:\n%s", prompt)
	}
}

// Codex writes in a task space through its workspace-write sandbox held to the folder, which is its
// working root, with the task space's rules.
func TestAgentCodexTaskSpace(t *testing.T) {
	e := newAgentsEnv(t)
	pid, root := e.taskSpace()
	c := e.view(e.post("sessions", map[string]any{"readOnly": true, "scope": pid, "agent": "codex"}), http.StatusOK)
	if done := e.stream(c.ID, e.ask(c.ID, "Do the task").Turn); !*done[len(done)-1].Ev.OK {
		t.Fatalf("done %+v", done[len(done)-1].Ev)
	}
	args := e.calls()[0]
	if args[0] != "cwd="+root || testkit.ArgAfter(args, "-s") != agentrun.CodexWorkspaceWrite || testkit.ArgAfter(args, "-C") != root {
		t.Errorf("ran %q", args)
	}
	for _, want := range agentrun.CodexWriteSettings {
		if !slices.Contains(args, want) {
			t.Errorf("no -c %s in %q", want, args)
		}
	}
	var rules string
	for _, a := range args {
		if s, ok := strings.CutPrefix(a, "developer_instructions="); ok {
			if err := json.Unmarshal([]byte(s), &rules); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, want := range []string{"task assistant of Workbench", "write in this folder alone", "web search tool", `{"action": "task_done"`} {
		if !strings.Contains(rules, want) {
			t.Errorf("the developer instructions lack %q", want)
		}
	}
	if prompt := args[len(args)-1]; !strings.HasPrefix(prompt, "<task_space>\nTask space task-invoice-csv in ") {
		t.Errorf("the prompt:\n%s", prompt)
	}
}

// A Codex question's images go to codex as files it reads itself, -i each: exec's on a first turn,
// resume's after the thread on a later one.
func TestAgentCodexImages(t *testing.T) {
	e := newAgentsEnv(t)
	png, gif := review.KeepImage(t, e.cfg, testkit.TestImage(t, "png", 3, 2)), review.KeepImage(t, e.cfg, testkit.TestImage(t, "gif", 2, 2))
	c := e.view(e.post("sessions", map[string]any{"readOnly": true, "agent": "codex"}), http.StatusOK)
	v := e.view(e.post("ask", map[string]any{"id": c.ID, "text": "What does this show?", "images": []string{png.Path, gif.Path}}), http.StatusAccepted)
	if done := e.stream(c.ID, v.Turn); !*done[len(done)-1].Ev.OK {
		t.Fatalf("done %+v", done[len(done)-1].Ev)
	}
	args := e.calls()[0]
	if !slices.Equal(args[1:12], []string{"exec", "--json", "-s", "read-only", "-C", e.cfg.TicketCwd, "--skip-git-repo-check", "-i", png.Path, "-i", gif.Path}) ||
		args[len(args)-2] != "--" || !strings.HasSuffix(args[len(args)-1], "The user says:\nWhat does this show?") {
		t.Errorf("the first turn ran %q", args)
	}
	if q := e.session(c.ID).Messages[0]; len(q.Images) != 2 || q.Images[1].Type != "image/gif" {
		t.Errorf("the question %+v", q)
	}

	// a later turn attaches its own after the thread it resumes; one of images alone says so
	v = e.view(e.post("ask", map[string]any{"id": c.ID, "images": []string{gif.Path}}), http.StatusAccepted)
	e.stream(c.ID, v.Turn)
	args = e.calls()[1]
	i := slices.Index(args, "resume")
	if i < 0 || !slices.Equal(args[i:], []string{"resume", codexThread, "-i", gif.Path, "--", args[len(args)-1]}) || slices.Index(args, "-i") != i+2 ||
		!strings.HasSuffix(args[len(args)-1], "The user says:\n"+walkthrough.AgentImagesOnly) {
		t.Errorf("the second turn ran %q", args)
	}
}
