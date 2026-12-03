//go:build darwin || linux

package walkthrough

import (
	"bufio"
	"bytes"
	"compress/flate"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	tourpkg "github.com/svadlamudi/workbench/internal/tour"
)

// walkAnswer is what testdata/walkthrough/ask.jsonl answers.
const walkAnswer = "`shout` is called from [main](main.go:12) and defined in [util.go](util.go:6-8)."

// walkSteps are the steps of the walkthrough in testdata/walkthrough/generate.jsonl and fix.jsonl.
var walkSteps = []tourpkg.TourStep{
	{Title: "greet", File: "main.go", Lines: "5-8", Note: "`greet` builds the greeting: [the return](L7) joins the name."},
	{Title: "shout", File: "util.go", Lines: "5-8", Note: "`shout` upper-cases its input at [L7](L7) and adds `!`."},
	{Title: "main", File: "main.go", Lines: "10-13,12", Note: "`main` prints both; [shout](util.go:6) comes from the new file. Try it:\n\n```sh\ngo run .\n```"},
}

// walkThread is the thread testdata/walkthrough/codex.sh starts.
const walkThread = "0199f1c2-7a3e-7d10-9b8e-5c4d3e2f1a0c"

func decodeEncodedTour(t *testing.T, encoded string) tourpkg.Tour {
	t.Helper()
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	var tr tourpkg.Tour
	if err := json.NewDecoder(flate.NewReader(bytes.NewReader(data))).Decode(&tr); err != nil {
		t.Fatal(err)
	}
	return tr
}

// A generation streams claude's progress as it happens, validates and saves the walkthrough, and is
// then the project's current one.
func TestWalkthrough_GenerateValidateSaveCurrent(t *testing.T) {
	e := NewWalkEnv(t)
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Fatalf("current before any walkthrough: code %d", code)
	}
	e.MakeGate()
	job := e.start(false)

	srv := httptest.NewServer(e.Mux)
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/api/walkthrough/events?job=" + job)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	var body strings.Builder
	for !strings.Contains(body.String(), `"type":"tool"`) && sc.Scan() {
		body.WriteString(sc.Text() + "\n")
	}
	if !strings.Contains(body.String(), `"name":"Read","detail":"main.go"`) {
		t.Fatalf("no Read event while claude still runs:\n%s", body.String())
	}
	e.Release()
	for sc.Scan() {
		body.WriteString(sc.Text() + "\n")
	}
	events := agentrun.ParseSSE(t, body.String())

	done := events[len(events)-1].Ev
	if done.Type != "done" || done.OK == nil || !*done.OK || done.Error != "" {
		t.Fatalf("done = %+v", done)
	}
	want := tourpkg.Tour{Title: "Greeting and shouting", Project: "proj", Steps: walkSteps}
	if !reflect.DeepEqual(*done.Tour, want) {
		t.Errorf("tour = %+v\nwant %+v", *done.Tour, want)
	}
	if got := decodeEncodedTour(t, done.Encoded); !reflect.DeepEqual(got, want) {
		t.Errorf("encoded tour = %+v", got)
	}
	for i, ev := range events {
		if ev.ID != i+1 {
			t.Fatalf("event %d has id %d", i, ev.ID)
		}
	}
	if text := agentrun.TextOf(events); !strings.HasPrefix(text, "I'll read the changed files first.\n\nHere is the walkthrough.\n\n```json\n{") || !strings.HasSuffix(text, "}\n```") {
		t.Errorf("text = %q", text)
	}
	wantTools := []agentrun.WalkEvent{{Type: "tool", Name: "Read", Detail: "main.go"}, {Type: "tool", Name: "Grep", Detail: "func shout", Glob: "*.go"}}
	if tools := agentrun.EventsOf(events, "tool"); !reflect.DeepEqual(tools, wantTools) {
		t.Errorf("tools = %+v, want %+v", tools, wantTools)
	}
	if want := []string{"Collecting the changes", "Starting Claude", "Claude is reading the changes", "Checking the walkthrough", "Saved the walkthrough"}; !reflect.DeepEqual(agentrun.StatusesOf(events), want) {
		t.Errorf("statuses = %q, want %q", agentrun.StatusesOf(events), want)
	}

	calls := e.Calls()
	if len(calls) != 1 {
		t.Fatalf("claude ran %d times", len(calls))
	}
	args := calls[0]
	sid := testkit.ArgAfter(args, "--session-id")
	if args[0] != "cwd="+e.Root || !terminal.UUIDRe.MatchString(sid) {
		t.Errorf("claude ran in %s with session %q", args[0], sid)
	}
	prompt := testkit.ArgAfter(args, "--")
	for _, s := range []string{"- main.go (modified)", "- util.go (new, not in git yet)", "- .: branch me/T-1, compared with main",
		"--- a/main.go\n+++ b/main.go", "+func greet(name string) string {"} {
		if !strings.Contains(prompt, s) {
			t.Errorf("prompt lacks %q:\n%s", s, prompt)
		}
	}

	code, cur := e.current()
	if code != http.StatusOK || cur.Stale || cur.SessionID != sid || cur.Encoded != done.Encoded || !reflect.DeepEqual(*cur.Tour, want) || cur.Fingerprint == "" {
		t.Fatalf("current: code %d, %+v", code, cur)
	}
	if time.Since(cur.GeneratedAt) > time.Minute {
		t.Errorf("generatedAt = %v", cur.GeneratedAt)
	}
	if done.SessionID != cur.SessionID || done.GeneratedAt == nil || !done.GeneratedAt.Equal(cur.GeneratedAt) {
		t.Errorf("done names the walkthrough %q at %v, current %q at %v", done.SessionID, done.GeneratedAt, cur.SessionID, cur.GeneratedAt)
	}
	saved := tourpkg.ListTours(e.Cfg)
	if len(saved) != 1 || saved[0].Project != "proj" || saved[0].Encoded != done.Encoded || saved[0].Steps != 3 {
		t.Errorf("saved tours = %+v", saved)
	}
	if _, err := os.Stat(filepath.Join(e.Dir, "cfg", "walkthroughs", "proj.json")); err != nil {
		t.Errorf("no record: %v", err)
	}

	rec := e.Post("generate", map[string]any{"project": "proj"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"current":{`) {
		t.Errorf("generate with a current walkthrough: code %d, %s", rec.Code, rec.Body)
	}
	if again := e.Events(e.start(true), ""); agentrun.EventsOf(again, "done")[0].OK == nil {
		t.Error("forced generation did not finish")
	}
	if n := len(e.Calls()); n != 2 {
		t.Errorf("claude ran %d times, want 2", n)
	}
}

// claude runs in print mode, restricted, with read-only tools, and the prompt comes after -- so the
// tool lists cannot swallow it. While Jira or GitHub is on it reads them through the gate, a PR
// space's turn too, which runs no git; the settings forwarded go in a file.
func TestWalkArgs(t *testing.T) {
	cfg := &configpkg.Config{Examples: &configpkg.ExamplesConfig{File: "worker/jobs/run.go"}, Tools: &configpkg.ToolsFound{}}
	args := walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testkit.TestSessionID}, resume: true, prompt: "--weird prompt"})
	want := []string{"-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--resume", testkit.TestSessionID,
		"--restricted", "--permission-mode", "dontAsk", "--strict-mcp-config", "--tools", "Read,Grep,Glob,Bash",
		"--allowedTools", "Read", "Grep", "Glob", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(git status:*)",
		"Bash(git merge-base:*)", "Bash(git rev-parse:*)",
		"--disallowedTools", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch",
		"--append-system-prompt", WalkSystemPrompt, "--", "--weird prompt"}
	if !reflect.DeepEqual(args, want) {
		t.Errorf("args = %q", args)
	}
	if got := testkit.ArgAfter(walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testkit.TestSessionID}}), "--session-id"); got != testkit.TestSessionID {
		t.Errorf("a first turn has --session-id %q", got)
	}
	// a PR space's turn has no shell, so no git rule that writes the file --output names, and refuses
	// Bash bare, which a skill's grant would otherwise run
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testkit.TestSessionID}, prompt: "p", noShell: true})
	allowed, denied := slices.Index(args, "--allowedTools"), slices.Index(args, "--disallowedTools")
	if testkit.ArgAfter(args, "--tools") != "Read,Grep,Glob" || !slices.Equal(args[allowed+1:denied], []string{"Read", "Grep", "Glob"}) ||
		!slices.Equal(testkit.ValuesAfter(args, "--disallowedTools"), slices.Concat(agentrun.WalkDenied, []string{"Bash"})) {
		t.Errorf("a PR space's args = %q", args)
	}
	// the model and effort go before the tool lists, which would take them for theirs
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{model: "claude-opus-5-5", effort: "high", sessionID: testkit.TestSessionID}})
	tools := slices.Index(args, "--allowedTools")
	if m, e := slices.Index(args, "--model"), slices.Index(args, "--effort"); m < 0 || e < 0 || args[m+1] != "claude-opus-5-5" || args[e+1] != "high" ||
		m > tools || e > tools {
		t.Errorf("args = %q", args)
	}
	// a question with images has its prompt on stdin, nowhere in the command line
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testkit.TestSessionID}, resume: true, prompt: "--weird prompt",
		images: []agentrun.AgentImage{{Path: "/p/attachments/2026-10-19/a.png", URL: "/api/attachments/2026-10-19/a.png", Type: "image/png"}}})
	if want := append(slices.Clone(want[:len(want)-2]), "--input-format", "stream-json"); !reflect.DeepEqual(args, want) {
		t.Errorf("with images, args = %q", args)
	}
	// a walkthrough of code's rules name a file as the examples give one, its repo's folder first
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testkit.TestSessionID, WalkTarget: tourpkg.WalkTarget{Mode: tourpkg.WalkModeCode}}, noShell: true})
	if rules := testkit.ArgAfter(args, "--append-system-prompt"); rules != WalkSystemPromptOf(cfg, tourpkg.WalkModeCode) ||
		!strings.Contains(rules, "name a file with its repo's folder first (worker/jobs/run.go).") || strings.Contains(rules, "{example_file}") {
		t.Errorf("a walkthrough of code's rules:\n%s", rules)
	}
	// the forwarded settings' file holds the effort too, after the model, before the lists
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{model: "claude-opus-5-5", effort: "high", sessionID: testkit.TestSessionID}, settings: "/data/claude-settings/settings-1.json"})
	if i := slices.Index(args, "--settings"); i < 0 || args[i+1] != "/data/claude-settings/settings-1.json" || args[i-2] != "--effort" || i > slices.Index(args, "--allowedTools") ||
		slices.Contains(args, `{"env":{"CLAUDE_CODE_EFFORT_LEVEL":"high"}}`) {
		t.Errorf("with settings forwarded, args = %q", args)
	}

	// GitHub on: the gate's reads, git's in a workspace, none in a PR space; the rules say which
	cfg.Tools = &configpkg.ToolsFound{GH: true}
	gate := agentrun.AgentGateRules(cfg)
	if len(gate) == 0 || slices.ContainsFunc(gate, func(r string) bool { return strings.Contains(r, " twg ") }) {
		t.Fatalf("the gate's rules %q", gate)
	}
	for _, noShell := range []bool{false, true} {
		args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testkit.TestSessionID}, noShell: noShell})
		base, deny := walkAllowed, slices.Concat(agentrun.WalkDenied, agentrun.AgentReadDenied)
		if noShell { // the gate's reads alone: git and gh, which Claude Code would run unasked, refused
			base, deny = WalkPRAllowed, slices.Concat(agentrun.WalkDenied, agentrun.AgentReadDenied, agentrun.AgentGateOnlyDenied)
		}
		rules := testkit.ArgAfter(args, "--append-system-prompt")
		if testkit.ArgAfter(args, "--tools") != "Read,Grep,Glob,Bash" || !slices.Equal(testkit.ValuesAfter(args, "--allowedTools"), slices.Concat(base, gate)) ||
			!slices.Equal(testkit.ValuesAfter(args, "--disallowedTools"), deny) || !strings.Contains(rules, "Besides reading the code, you may run only these commands") ||
			!strings.Contains(rules, "GitHub's with gh") || strings.Contains(rules, "{agent_read}") || strings.Contains(rules, "git diff, git log") == noShell {
			t.Errorf("GitHub on, no shell %v: args %q", noShell, args)
		}
	}
}

// The rules of a walkthrough of code render as their goldens in testdata/prompts:
// walk_code_rules.configured.golden with the example profile's examples,
// walk_code_rules.default.golden with none.
func TestWalkCodeRulesGoldens(t *testing.T) {
	for name, cfg := range map[string]*configpkg.Config{"configured": configpkg.ExampleConfig(t), "default": configpkg.BareConfig(t)} {
		testkit.CheckGolden(t, filepath.Join("prompts", "walk_code_rules."+name+".golden"), WalkSystemPromptOf(cfg, tourpkg.WalkModeCode)+"\n")
	}
}

// Codex runs exec in its read-only sandbox with the walkthrough rules as developer instructions,
// the model and effort asked for and its MCP servers off; a later turn resumes its thread.
func TestWalkCodexArgs(t *testing.T) {
	args := agentrun.CodexArgs(CodexReadOnly, "gpt-6-astra", "ultra", WalkSystemPrompt, "/w", "", "the prompt", []string{"goland"}, nil)
	want := []string{"exec", "--json", "-s", "read-only", "-C", "/w", "--skip-git-repo-check", "-m", "gpt-6-astra",
		"-c", `model_reasoning_effort="ultra"`, "-c", "developer_instructions=" + agentrun.TomlString(WalkSystemPrompt),
		"-c", "mcp_servers.goland.enabled=false", "--", "the prompt"}
	if !slices.Equal(args, want) {
		t.Errorf("args:\n%q\nwant:\n%q", args, want)
	}
	if args := agentrun.CodexArgs(CodexReadOnly, "", "", WalkSystemPrompt, "/w", walkThread, "p", nil, nil); slices.Contains(args, "-m") ||
		!slices.Equal(args[len(args)-4:], []string{"resume", walkThread, "--", "p"}) {
		t.Errorf("a later turn: %q", args)
	}
}

// The launcher is the one place a shell parses anything; pin it.
func TestWalkLauncher(t *testing.T) {
	want := `unset CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN ` +
		`CLAUDE_CODE_SSE_PORT CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_EXECPATH CLAUDE_CODE_SESSION_ATTENDED CLAUDE_PID CLAUDE_EFFORT ` +
		`GIT_OPTIONAL_LOCKS; exec "$@"`
	wt := newWalkthroughs(server.ServerWith(&configpkg.Config{LoginShell: "/bin/sh"}))
	if want := []string{"/bin/sh", "-lic", want, "sh"}; !reflect.DeepEqual(wt.launch, want) {
		t.Errorf("launch = %q", wt.launch)
	}
	if !slices.Contains(wt.Env, keys.NoAutoUpdate) || slices.ContainsFunc(wt.Env, func(kv string) bool { return strings.HasPrefix(kv, "CLAUDECODE=") }) {
		t.Errorf("env = %q", wt.Env)
	}
	if got := (&configpkg.Config{}).EffectiveWalkthroughCmd(); !reflect.DeepEqual(got, []string{"claude"}) {
		t.Errorf("default walkthroughCmd = %q", got)
	}
	got := (&configpkg.Config{WalkthroughCmd: []string{"~/bin/fake-claude", "--x"}}).EffectiveWalkthroughCmd()
	if want := []string{filepath.Join(os.Getenv("HOME"), "bin", "fake-claude"), "--x"}; !reflect.DeepEqual(got, want) {
		t.Errorf("walkthroughCmd = %q, want %q", got, want)
	}
}

// Steps that fail the check go back to claude once, in the same conversation.
func TestWalkthrough_FixesInvalidStepsOnce(t *testing.T) {
	e := NewWalkEnv(t, "WT_GENERATE=generate-invalid")
	events := e.generate()
	done := agentrun.EventsOf(events, "done")[0]
	if !reflect.DeepEqual(done.Tour.Steps, walkSteps) {
		t.Errorf("steps = %+v", done.Tour.Steps)
	}
	calls := e.Calls()
	if len(calls) != 2 {
		t.Fatalf("claude ran %d times, want 2", len(calls))
	}
	if got := testkit.ArgAfter(calls[1], "--resume"); got != e.sessionID {
		t.Errorf("the fix resumed %q, want %q", got, e.sessionID)
	}
	fix := testkit.ArgAfter(calls[1], "--")
	for _, s := range []string{"The walkthrough JSON has problems:\n- step 2 (shout): lines \"5-40\" out of range, util.go has 8 lines\n",
		"- step 3 (main): cannot read " + filepath.Join(e.Root, "missing.go")} {
		if !strings.Contains(fix, s) {
			t.Errorf("fix prompt lacks %q:\n%s", s, fix)
		}
	}
	if !slices.ContainsFunc(agentrun.StatusesOf(events), func(s string) bool { return strings.HasPrefix(s, "Asking Claude to fix: step 2 (shout)") }) {
		t.Errorf("statuses = %q", agentrun.StatusesOf(events))
	}
	if _, cur := e.current(); cur.SessionID != e.sessionID || len(cur.Tour.Steps) != 3 || cur.Dropped != nil {
		t.Errorf("current = %+v", cur)
	}
}

// Steps still failing after the fix are dropped, and the walkthrough tells which; a walkthrough with
// none left fails.
func TestWalkthrough_DropsStepsStillInvalid(t *testing.T) {
	e := NewWalkEnv(t, "WT_GENERATE=generate-invalid", "WT_FIX=fix-invalid")
	events := e.generate()
	if done := agentrun.EventsOf(events, "done")[0]; !reflect.DeepEqual(done.Tour.Steps, walkSteps[:2]) {
		t.Errorf("steps = %+v", done.Tour.Steps)
	}
	problem := "step 3 (main): cannot read " + filepath.Join(e.Root, "missing.go")
	if want := "Dropped " + problem; !slices.Contains(agentrun.StatusesOf(events), want) {
		t.Errorf("statuses = %q, want %q", agentrun.StatusesOf(events), want)
	}
	if _, cur := e.current(); !slices.Equal(cur.Dropped, []string{problem}) || len(cur.Tour.Steps) != 2 {
		t.Errorf("current: dropped %q, %d steps", cur.Dropped, len(cur.Tour.Steps))
	}

	e = NewWalkEnv(t, "WT_GENERATE=generate-invalid", "WT_FIX=generate-invalid")
	testkit.WriteFile(t, filepath.Join(e.Root, "main.go"), "package main\n") // every step fails now
	testkit.WriteFile(t, filepath.Join(e.Root, "util.go"), "package main\n")
	done := agentrun.EventsOf(e.Events(e.start(false), ""), "done")[0]
	if done.OK == nil || *done.OK || !strings.Contains(done.Error, "no step of the walkthrough is valid") {
		t.Errorf("done = %+v", done)
	}
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Errorf("a failed generation left a walkthrough: code %d", code)
	}
}

// A question continues the walkthrough's conversation, its answer streaming in.
func TestWalkthrough_AskStreamsAnswer(t *testing.T) {
	e := NewWalkEnv(t)
	e.generate()
	moved := "6ba7b810-9dad-41d1-80b4-00c04fd430c8"
	e.Wt.Env = append(e.Wt.Env, "WT_NEW_SESSION="+moved) // claude continues under a new id
	rec := e.Post("ask", map[string]any{"project": "proj", "question": "Where is shout called?",
		"step": map[string]any{"index": 1, "title": "shout", "file": "util.go", "lines": "5-8"}})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	ref := testkit.Decode[map[string]string](t, rec)
	if ref["kind"] != WalkAsk {
		t.Errorf("ask answered %v", ref)
	}
	events := e.Events(ref["job"], "")
	done := events[len(events)-1].Ev
	if done.OK == nil || !*done.OK || done.Answer != walkAnswer || done.Tour != nil {
		t.Fatalf("done = %+v", done)
	}
	if got := agentrun.TextOf(events); got != walkAnswer {
		t.Errorf("streamed %q", got)
	}
	if tools := agentrun.EventsOf(events, "tool"); len(tools) != 1 || tools[0].Name != "Bash" || tools[0].Detail != "git log --oneline -3" {
		t.Errorf("tools = %+v", tools)
	}
	if want := []string{"Starting Claude", "Claude is thinking"}; !reflect.DeepEqual(agentrun.StatusesOf(events), want) {
		t.Errorf("statuses = %q", agentrun.StatusesOf(events))
	}
	args := e.Calls()[1]
	if got := testkit.ArgAfter(args, "--resume"); got != e.sessionID {
		t.Errorf("the question resumed %q, want %q", got, e.sessionID)
	}
	if prompt := testkit.ArgAfter(args, "--"); !strings.HasPrefix(prompt, "The reviewer asks about the walkthrough, looking at step 2 \"shout\" (util.go:5-8):\n\nWhere is shout called?\n\n") {
		t.Errorf("prompt = %q", prompt)
	}
	if _, cur := e.current(); cur.SessionID != moved {
		t.Errorf("sessionId = %q after claude moved the conversation to %q", cur.SessionID, moved)
	}
}

func TestWalkthrough_AskNeedsAConversationAndAQuestion(t *testing.T) {
	e := NewWalkEnv(t)
	rec := e.Post("ask", map[string]any{"project": "proj", "question": "Why?"})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "generate the walkthrough first") {
		t.Errorf("ask without a walkthrough: code %d, %s", rec.Code, rec.Body)
	}
	e.generate()
	for _, body := range []map[string]any{
		{"project": "proj", "question": "  "},
		{"project": "proj", "question": strings.Repeat("x", walkMaxQuestion+1)},
		{"project": "nope", "question": "Why?"},
	} {
		if rec := e.Post("ask", body); rec.Code != http.StatusBadRequest {
			t.Errorf("ask %v: code %d, %s", body, rec.Code, rec.Body)
		}
	}
	if n := len(e.Calls()); n != 1 {
		t.Errorf("claude ran %d times, want 1", n)
	}
}

// One generation runs per project at a time; asking for another attaches to it.
func TestWalkthrough_SingleFlightPerProject(t *testing.T) {
	e := NewWalkEnv(t)
	e.MakeGate()
	job := e.start(false)
	for _, force := range []bool{false, true} {
		rec := e.Post("generate", map[string]any{"project": "proj", "force": force})
		if ref := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict || ref["job"] != job || ref["kind"] != WalkGenerate {
			t.Errorf("second generation (force %v): code %d, %v", force, rec.Code, ref)
		}
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(e.Calls()) == 1 }) {
		t.Fatal("claude did not start")
	}
	e.Release()
	e.Events(job, "")
	next := e.start(true)
	if next == job {
		t.Error("a new generation reused the finished job")
	}
	if done := agentrun.EventsOf(e.Events(next, ""), "done")[0]; done.OK == nil || !*done.OK {
		t.Errorf("the next generation: %+v", done)
	}
}

// Cancelling stops claude's whole process group and records nothing.
func TestWalkthrough_Cancel(t *testing.T) {
	e := NewWalkEnv(t)
	e.MakeGate()
	job := e.start(false)
	var pid int
	if !testkit.Eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(e.pids)
		pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		return pid > 0
	}) {
		t.Fatal("claude did not start")
	}
	if rec := e.Post("cancel", map[string]any{"job": job}); rec.Code != http.StatusOK {
		t.Fatalf("cancel: code %d, %s", rec.Code, rec.Body)
	}
	done := agentrun.EventsOf(e.Events(job, ""), "done")[0]
	if done.OK == nil || *done.OK || done.Error != "cancelled" {
		t.Errorf("done = %+v", done)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) }) {
		t.Errorf("claude (pid %d) still runs", pid)
	}
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Errorf("a cancelled generation left a walkthrough: code %d", code)
	}
	if rec := e.Post("cancel", map[string]any{"job": "nope"}); rec.Code != http.StatusNotFound {
		t.Errorf("cancel of an unknown job: code %d", rec.Code)
	}
	if rec := e.Post("cancel", map[string]any{"job": job}); rec.Code != http.StatusOK {
		t.Errorf("cancel of a finished job: code %d", rec.Code)
	}
}

// Workbench stopping ends a generation's claude, which runs in a process group of its own, before
// Workbench is gone; a generation started after that runs nothing.
func TestWalkthrough_StopsWithWorkbench(t *testing.T) {
	e := NewWalkEnv(t)
	e.MakeGate()
	job := e.start(false)
	var pid int
	if !testkit.Eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(e.pids)
		pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		return pid > 0
	}) {
		t.Fatal("claude did not start")
	}
	e.Wt.stop(time.Now().Add(10 * time.Second))
	if done := agentrun.EventsOf(e.Events(job, ""), "done")[0]; done.OK == nil || *done.OK || done.Error != "cancelled" {
		t.Errorf("done = %+v", done)
	}
	if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Errorf("claude (pid %d) outlived Workbench: %v", pid, err)
	}
	if err := os.Remove(e.pids); err != nil {
		t.Fatal(err)
	}
	if done := agentrun.EventsOf(e.Events(e.start(true), ""), "done")[0]; done.OK == nil || *done.OK || done.Error != "cancelled" {
		t.Errorf("a generation while Workbench stops: %+v", done)
	}
	if _, err := os.Stat(e.pids); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("claude started while Workbench stops: %v", err)
	}
}

func TestWalkthrough_Timeout(t *testing.T) {
	e := NewWalkEnv(t)
	e.MakeGate()
	e.Wt.generateTimeout = 300 * time.Millisecond
	done := agentrun.EventsOf(e.Events(e.start(false), ""), "done")[0]
	if done.OK == nil || *done.OK || done.Error != "claude did not finish within 300ms" {
		t.Errorf("done = %+v", done)
	}
}

func TestWalkthrough_ClaudeFailures(t *testing.T) {
	for stream, want := range map[string]string{
		"error": "claude failed: API Error: 529 Overloaded",
		"crash": "claude ended without an answer (exit status 3): [oh-my-zsh] The github plugin is deprecated. / error: unknown option --frobnicate",
	} {
		e := NewWalkEnv(t, "WT_GENERATE="+stream)
		done := agentrun.EventsOf(e.Events(e.start(false), ""), "done")[0]
		if done.OK == nil || *done.OK || done.Error != want {
			t.Errorf("%s: done = %+v, want error %q", stream, done, want)
		}
	}
}

// A generation runs with the agent, model and effort asked for, which the walkthrough records and the
// questions about it keep; the defaults leave both flags out, and bad settings start nothing.
func TestWalkthrough_Settings(t *testing.T) {
	e := NewWalkEnv(t)
	rec := e.Post("generate", map[string]any{"project": "proj", "agent": "Claude", "model": " claude-opus-5-5 ", "effort": "HIGH"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	if done := agentrun.EventsOf(e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""), "done")[0]; done.OK == nil || !*done.OK {
		t.Fatalf("done = %+v", done)
	}
	if args := e.Calls()[0]; testkit.ArgAfter(args, "--model") != "claude-opus-5-5" || testkit.ArgAfter(args, "--effort") != "high" {
		t.Errorf("claude ran %q", args)
	}
	_, cur := e.current()
	if cur.Agent != AgentClaude || cur.Model != "claude-opus-5-5" || cur.Effort != "high" {
		t.Errorf("current = %+v", cur)
	}
	rec = e.Post("ask", map[string]any{"project": "proj", "question": "Why?"})
	e.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
	if args := e.Calls()[1]; testkit.ArgAfter(args, "--resume") != cur.SessionID || testkit.ArgAfter(args, "--model") != "claude-opus-5-5" || testkit.ArgAfter(args, "--effort") != "high" {
		t.Errorf("the question ran %q", args)
	}
	e.Events(e.start(true), "")
	if args := e.Calls()[2]; slices.Contains(args, "--model") || slices.Contains(args, "--effort") {
		t.Errorf("the defaults ran %q", args)
	}
	if _, cur := e.current(); cur.Agent != AgentClaude || cur.Model != "" || cur.Effort != "" {
		t.Errorf("current = %+v", cur)
	}
	for _, body := range []map[string]any{
		{"project": "proj", "agent": "gemini"},
		{"project": "proj", "model": "opus; rm -rf ~"},
		{"project": "proj", "model": "--dangerously-skip-permissions"},
		{"project": "proj", "effort": "ultra"},
		{"project": "proj", "agent": "codex", "effort": "minimal"},
	} {
		if rec := e.Post("generate", body); rec.Code != http.StatusBadRequest {
			t.Errorf("generate %v: code %d, %s", body, rec.Code, rec.Body)
		}
	}
	if n := len(e.Calls()); n != 3 {
		t.Errorf("ran %d times, want 3", n)
	}
}

// Codex writes a walkthrough as claude does: codex exec in its read-only sandbox, the walkthrough
// read from its last message, checked, fixed in its thread and asked about there.
func TestWalkthrough_Codex(t *testing.T) {
	e := NewWalkEnv(t, "WT_GENERATE=codex-invalid")
	rec := e.Post("generate", map[string]any{"project": "proj", "agent": "codex", "model": "gpt-6-astra", "effort": "xhigh"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	events := e.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
	done := events[len(events)-1].Ev
	if done.OK == nil || !*done.OK || done.Tour.Title != "Greeting and shouting" || !reflect.DeepEqual(done.Tour.Steps, walkSteps) {
		t.Fatalf("done = %+v", done)
	}
	for _, s := range []string{"Starting Codex", "Codex is reading the changes", "Reading the diff",
		`Asking Codex to fix: step 2 (shout): lines "5-40" out of range, util.go has 8 lines`, "Codex is fixing the walkthrough", "Saved the walkthrough"} {
		if !slices.Contains(agentrun.StatusesOf(events), s) {
			t.Errorf("statuses %q lack %q", agentrun.StatusesOf(events), s)
		}
	}
	if tools := agentrun.EventsOf(events, "tool"); len(tools) == 0 || tools[0].Name != "Read" || tools[0].Detail != "main.go" {
		t.Errorf("tools = %+v", tools)
	}
	calls := e.Calls()
	if len(calls) != 2 {
		t.Fatalf("codex ran %d times, want 2", len(calls))
	}
	args := calls[0]
	if args[0] != "cwd="+e.Root || !slices.Equal(args[1:8], []string{"exec", "--json", "-s", "read-only", "-C", e.Root, "--skip-git-repo-check"}) ||
		testkit.ArgAfter(args, "-m") != "gpt-6-astra" || !slices.Contains(args, `model_reasoning_effort="xhigh"`) ||
		!slices.Contains(args, "mcp_servers.goland.enabled=false") || slices.Contains(args, "resume") {
		t.Errorf("the first turn ran %q", args)
	}
	var rules string
	for _, a := range args {
		if s, ok := strings.CutPrefix(a, "developer_instructions="); ok {
			if err := json.Unmarshal([]byte(s), &rules); err != nil {
				t.Fatal(err)
			}
		}
	}
	if rules != WalkSystemPrompt {
		t.Errorf("developer instructions %q", rules)
	}
	if prompt := testkit.ArgAfter(args, "--"); !strings.Contains(prompt, "- main.go (modified)") || !strings.Contains(prompt, "- util.go (new, not in git yet)") {
		t.Errorf("prompt = %q", prompt)
	}
	fix := calls[1]
	if i := slices.Index(fix, "resume"); i < 0 || fix[i+1] != walkThread || testkit.ArgAfter(fix, "-m") != "gpt-6-astra" ||
		!strings.HasPrefix(testkit.ArgAfter(fix, "--"), "The walkthrough JSON has problems") {
		t.Errorf("the fix ran %q", fix)
	}
	_, cur := e.current()
	if cur.Agent != agentrun.AgentCodex || cur.Model != "gpt-6-astra" || cur.Effort != "xhigh" || cur.SessionID != walkThread || cur.Stale {
		t.Fatalf("current = %+v", cur)
	}

	rec = e.Post("ask", map[string]any{"project": "proj", "question": "Where is shout called?"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	events = e.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
	if done := events[len(events)-1].Ev; done.OK == nil || !*done.OK || done.Answer != walkAnswer {
		t.Errorf("done = %+v", done)
	}
	if want := []string{"Starting Codex", "Codex is thinking"}; !reflect.DeepEqual(agentrun.StatusesOf(events), want) {
		t.Errorf("statuses = %q", agentrun.StatusesOf(events))
	}
	ask := e.Calls()[2]
	if i := slices.Index(ask, "resume"); i < 0 || ask[i+1] != walkThread || testkit.ArgAfter(ask, "-m") != "gpt-6-astra" ||
		!slices.Contains(ask, `model_reasoning_effort="xhigh"`) {
		t.Errorf("the question ran %q", ask)
	}

	// codex does not run while its MCP servers cannot be listed
	e.Wt.Env = append(e.Wt.Env, "WT_MCP_FAIL=1")
	rec = e.Post("generate", map[string]any{"project": "proj", "agent": "codex", "force": true})
	done = agentrun.EventsOf(e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""), "done")[0]
	if done.OK == nil || *done.OK || !strings.Contains(done.Error, "codex mcp list failed") || !strings.Contains(done.Error, "MCP servers cannot be turned off") ||
		len(e.Calls()) != 3 {
		t.Errorf("done = %+v, %d runs", done, len(e.Calls()))
	}
}

// A generation cut off at its time limit can be finished: its conversation resumed with its model
// and effort and asked for the walkthrough now, which is checked and saved as a generation's.
func TestWalkthrough_FinishNow(t *testing.T) {
	e := NewWalkEnv(t)
	e.MakeGate()
	e.Wt.generateTimeout = 300 * time.Millisecond
	rec := e.Post("generate", map[string]any{"project": "proj", "model": "claude-fable-5-1", "effort": "max"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	done := agentrun.EventsOf(e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""), "done")[0]
	if done.OK == nil || *done.OK || done.Error != "claude did not finish within 300ms" || !done.Finishable {
		t.Fatalf("done = %+v", done)
	}
	if err := os.Remove(e.gate); err != nil {
		t.Fatal(err)
	}
	session := testkit.ArgAfter(e.Calls()[0], "--session-id")
	rec = e.Post("finish", map[string]any{"project": "proj"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("finish: code %d, %s", rec.Code, rec.Body)
	}
	ref := testkit.Decode[map[string]string](t, rec)
	if ref["kind"] != WalkGenerate {
		t.Errorf("finish answered %v", ref)
	}
	events := e.Events(ref["job"], "")
	done = events[len(events)-1].Ev
	if done.OK == nil || !*done.OK || !reflect.DeepEqual(done.Tour.Steps, walkSteps) {
		t.Fatalf("done = %+v", done)
	}
	if want := []string{"Asking Claude to finish from what it read", "Starting Claude", "Claude is writing the walkthrough", "Checking the walkthrough",
		"Saved the walkthrough"}; !reflect.DeepEqual(agentrun.StatusesOf(events), want) {
		t.Errorf("statuses = %q", agentrun.StatusesOf(events))
	}
	args := e.Calls()[1]
	if testkit.ArgAfter(args, "--resume") != session || testkit.ArgAfter(args, "--model") != "claude-fable-5-1" || testkit.ArgAfter(args, "--effort") != "max" ||
		testkit.ArgAfter(args, "--") != walkFinishPrompt {
		t.Errorf("the finish ran %q", args)
	}
	if _, cur := e.current(); cur.SessionID != session || cur.Model != "claude-fable-5-1" || cur.Effort != "max" || cur.Stale {
		t.Errorf("current = %+v", cur)
	}
	if rec := e.Post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "ran out of time") {
		t.Errorf("a second finish: code %d, %s", rec.Code, rec.Body)
	}
}

// A finish that fails can be tried again, unless claude lost the conversation; one cut off again can
// be finished again; a new generation leaves nothing to finish; and Codex's finish resumes its thread.
func TestWalkthrough_FinishFailures(t *testing.T) {
	e := NewWalkEnv(t)
	if rec := e.Post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict {
		t.Errorf("finish before any run: code %d", rec.Code)
	}
	env := e.Wt.Env
	cutOff := func(body map[string]any) {
		t.Helper()
		e.Wt.Env = env
		e.MakeGate()
		e.Wt.generateTimeout = 300 * time.Millisecond
		rec := e.Post("generate", body)
		if done := agentrun.EventsOf(e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""), "done")[0]; !done.Finishable {
			t.Fatalf("a run cut off: %+v", done)
		}
		if err := os.Remove(e.gate); err != nil {
			t.Fatal(err)
		}
	}
	finish := func(extra ...string) agentrun.WalkEvent {
		t.Helper()
		e.Wt.Env = slices.Concat(env, extra)
		rec := e.Post("finish", map[string]any{"project": "proj"})
		if rec.Code != http.StatusAccepted {
			t.Fatalf("finish: code %d, %s", rec.Code, rec.Body)
		}
		return agentrun.EventsOf(e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""), "done")[0]
	}
	cutOff(map[string]any{"project": "proj"})
	if d := finish("WT_FINISH=error"); d.OK == nil || *d.OK || d.Error != "claude failed: API Error: 529 Overloaded" || !d.Finishable {
		t.Errorf("a failed finish: %+v", d)
	}
	e.MakeGate()
	e.Wt.finishTimeout = 300 * time.Millisecond
	if d := finish("WT_FINISH=generate"); d.Error != "claude did not finish within 300ms" || !d.Finishable {
		t.Errorf("a finish cut off: %+v", d)
	}
	if err := os.Remove(e.gate); err != nil {
		t.Fatal(err)
	}
	if d := finish("WT_NO_CONVERSATION=1"); !strings.Contains(d.Error, "No conversation found") || d.Finishable {
		t.Errorf("a finish of a conversation claude lost: %+v", d)
	}
	if rec := e.Post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict {
		t.Errorf("finish after the conversation was lost: code %d", rec.Code)
	}

	cutOff(map[string]any{"project": "proj"})
	e.Wt.generateTimeout = time.Minute
	e.Events(e.start(true), "")
	if rec := e.Post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict {
		t.Errorf("finish after a new generation: code %d", rec.Code)
	}

	cutOff(map[string]any{"project": "proj", "agent": "codex", "effort": "low", "force": true})
	runs := len(e.Calls())
	if d := finish(); d.OK == nil || !*d.OK {
		t.Fatalf("Codex's finish: %+v", d)
	}
	args := e.Calls()[runs]
	if i := slices.Index(args, "resume"); i < 0 || args[i+1] != walkThread || testkit.ArgAfter(args, "--") != walkFinishPrompt ||
		!slices.Contains(args, `model_reasoning_effort="low"`) {
		t.Errorf("Codex's finish ran %q", args)
	}
	if _, cur := e.current(); cur.Agent != agentrun.AgentCodex || cur.SessionID != walkThread || cur.Effort != "low" {
		t.Errorf("current = %+v", cur)
	}
}

// walkthrough_timeout is a duration from 2m to 60m, 20m when unset; anything else keeps Workbench
// from starting.
func TestWalkthroughTimeoutConfig(t *testing.T) {
	for in, want := range map[string]time.Duration{"": 20 * time.Minute, "2m": 2 * time.Minute, "45m": 45 * time.Minute, "1h": time.Hour} {
		if got, err := configpkg.ParseWalkthroughTimeout(in); err != nil || got != want {
			t.Errorf("parseWalkthroughTimeout(%q) = %v, %v; want %v", in, got, err, want)
		}
		if got := (&configpkg.Config{WalkthroughTimeout: in}).EffectiveWalkthroughTimeout(); got != want {
			t.Errorf("walkthroughTimeout(%q) = %v, want %v", in, got, want)
		}
	}
	for _, in := range []string{"90s", "61m", "2h", "-5m", "0", "20", "twenty"} {
		if _, err := configpkg.ParseWalkthroughTimeout(in); err == nil || !strings.Contains(err.Error(), "walkthrough_timeout") {
			t.Errorf("parseWalkthroughTimeout(%q) took it: %v", in, err)
		}
	}
	path := filepath.Join(t.TempDir(), "config.json")
	testkit.WriteFile(t, path, `{"password": "p", "secret": "s", "walkthrough_timeout": "90s"}`)
	if _, err := configpkg.LoadConfig(path); err == nil || !strings.Contains(err.Error(), `walkthrough_timeout "90s" is not between 2m and 60m`) {
		t.Errorf("loadConfig with 90s: %v", err)
	}
	testkit.WriteFile(t, path, `{"password": "p", "secret": "s", "walkthrough_timeout": "30m"}`)
	cfg, err := configpkg.LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if wt := newWalkthroughs(server.ServerWith(cfg)); wt.generateTimeout != 30*time.Minute || wt.finishTimeout != walkFinishTimeout || wt.turnTimeout != walkTurnTimeout {
		t.Errorf("timeouts %v, %v, %v", wt.generateTimeout, wt.finishTimeout, wt.turnTimeout)
	}
}

// A walkthrough goes stale when the change set moves on, not when the changes are committed.
func TestWalkthrough_StaleAfterChangesMove(t *testing.T) {
	e := NewWalkEnv(t)
	e.generate()
	_, before := e.current()
	testkit.Git(t, e.Root, "add", "-A")
	testkit.Git(t, e.Root, "commit", "-q", "-m", "greet and shout")
	if _, cur := e.current(); cur.Stale || cur.Fingerprint != before.Fingerprint {
		t.Fatalf("stale after a commit: %+v", cur)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "util.go"), testkit.WalkUtil+"\n// whisper is next.\n")
	if _, cur := e.current(); !cur.Stale || cur.Fingerprint != before.Fingerprint {
		t.Fatalf("not stale after an edit: %+v", cur)
	}
	rec := e.Post("generate", map[string]any{"project": "proj"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate with a stale walkthrough: code %d, %s", rec.Code, rec.Body)
	}
	e.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
	if _, cur := e.current(); cur.Stale || cur.Fingerprint == before.Fingerprint {
		t.Errorf("after regenerating: %+v", cur)
	}
}

// A late subscriber gets the events so far; a reconnecting one only those it missed, and 204 once
// it has seen done.
func TestWalkthrough_ReplayForLateSubscribers(t *testing.T) {
	e := NewWalkEnv(t)
	all := e.generate()
	if replay := e.Events(e.Wt.lastJob(t), ""); !reflect.DeepEqual(replay, all) {
		t.Errorf("replay differs:\n%+v\n%+v", replay, all)
	}
	if rest := e.Events(e.Wt.lastJob(t), "3"); !reflect.DeepEqual(rest, all[3:]) {
		t.Errorf("after id 3: %+v", rest)
	}
	for _, last := range []string{strconv.Itoa(len(all)), "999"} {
		req := httptest.NewRequest("GET", "/api/walkthrough/events?job="+e.Wt.lastJob(t), nil)
		req.Header.Set("Last-Event-ID", last)
		rec := httptest.NewRecorder()
		e.Mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Errorf("Last-Event-ID %s: code %d", last, rec.Code)
		}
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/walkthrough/events?job=nope", nil); rec.Code != http.StatusNotFound {
		t.Errorf("unknown job: code %d", rec.Code)
	}
}

func TestWalkthrough_FinishedJobsExpire(t *testing.T) {
	e := NewWalkEnv(t)
	e.Wt.keep = 50 * time.Millisecond
	job := e.start(false)
	e.Events(job, "")
	if !testkit.Eventually(5*time.Second, func() bool { return e.Wt.Job(job) == nil }) {
		t.Error("the finished job was kept")
	}
}

// A record for another directory under the same project id is no walkthrough of this one.
func TestWalkthrough_RecordOfAnotherDirectory(t *testing.T) {
	e := NewWalkEnv(t)
	e.generate()
	m, err := tourpkg.LoadWalkMeta(e.Cfg, "proj", e.Root, tourpkg.WalkTarget{})
	if err != nil {
		t.Fatal(err)
	}
	m.Path = filepath.Join(e.Dir, "elsewhere")
	if err := tourpkg.SaveWalkMeta(e.Cfg, m); err != nil {
		t.Fatal(err)
	}
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Errorf("current: code %d", code)
	}
	if _, err := tourpkg.WalkMetaPath(e.Cfg, "../x", e.Root, tourpkg.WalkTarget{}); err == nil {
		t.Error("a project id with a slash names a record")
	}
	for _, target := range []tourpkg.WalkTarget{{Mode: tourpkg.WalkModeCode, Conversation: "../c", Answer: "0000000b"}, {Mode: tourpkg.WalkModeCode, Conversation: "c", Answer: ""},
		{Mode: tourpkg.WalkModeCode, Conversation: "c", Answer: "a/b"}} {
		if _, err := tourpkg.WalkMetaPath(e.Cfg, "proj", e.Root, target); err == nil {
			t.Errorf("%+v names a record", target)
		}
	}
}

// In a PR space, whose code, CLAUDE.md files among it, is the PR author's, claude runs no git on any
// turn: git diff, log and show write any file their --output names. Its shell runs the reads of Jira
// and GitHub through the gate alone, and with both off it has none. Elsewhere it keeps the git
// commands that look.
func TestWalkthrough_PRSpaceHasNoShell(t *testing.T) {
	t.Run("gate", func(t *testing.T) { walkPRSpaceTurns(t, true) })
	t.Run("off", func(t *testing.T) { walkPRSpaceTurns(t, false) })
}

// walkPRSpaceTurns runs a PR space's generation and question and a workspace's generation, Jira and
// GitHub on (gate) or off, and checks each turn's tools.
func walkPRSpaceTurns(t *testing.T, gate bool) {
	e := NewWalkEnv(t)
	if !gate {
		e.Cfg.Tools = &configpkg.ToolsFound{}
	}
	e.Cfg.SpacesDir = e.Dir
	pr := filepath.Join(e.Dir, "pr-proj-7")
	testkit.WriteFile(t, filepath.Join(pr, "main.go"), testkit.WalkMainBase)
	testkit.Git(t, pr, "init", "-q", "-b", "main")
	testkit.Git(t, pr, "add", "-A")
	testkit.Git(t, pr, "commit", "-q", "-m", "init")
	testkit.WriteFile(t, filepath.Join(pr, "main.go"), testkit.WalkMainNew)
	testkit.WriteFile(t, filepath.Join(pr, "util.go"), testkit.WalkUtil)
	testkit.WriteFile(t, filepath.Join(pr, spaces.AskspaceMarker), `{"kind": "pr", "url": "https://github.com/acme/proj/pull/7", "trees": [], "created": "2026-10-19T13:30:00Z"}`)
	p := server.NewProject(&configpkg.ProjectConfig{ID: "pr-proj-7", Name: "pr-proj-7", Path: pr}, e.Wt.S)
	e.Wt.S.Projects["pr-proj-7"] = p
	t.Cleanup(p.Stop)

	for _, step := range []struct {
		route string
		body  map[string]any
	}{
		{"generate", map[string]any{"project": "pr-proj-7"}},
		{"ask", map[string]any{"project": "pr-proj-7", "question": "Where is shout called?"}},
	} {
		rec := e.Post(step.route, step.body)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("%s: code %d, %s", step.route, rec.Code, rec.Body)
		}
		if events := e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""); agentrun.EventsOf(events, "done")[0].OK == nil {
			t.Fatalf("%s failed: %+v", step.route, agentrun.EventsOf(events, "done")[0])
		}
	}
	e.generate()

	turns := map[string]int{}
	reads := agentrun.AgentGateRules(e.Cfg)
	if (len(reads) > 0) != gate {
		t.Fatalf("the gate's rules %q", reads)
	}
	for _, c := range e.Calls() {
		cwd, tools, allowed := strings.TrimPrefix(c[0], "cwd="), testkit.ArgAfter(c, "--tools"), testkit.ValuesAfter(c, "--allowedTools")
		git := slices.ContainsFunc(allowed, func(a string) bool { return strings.HasPrefix(a, "Bash(git ") })
		turns[cwd]++
		if want := cwd != pr; git != want || (tools == "Read,Grep,Glob,Bash") != (want || gate) || !slices.Contains(c, "--restricted") {
			t.Errorf("a turn in %s has --tools %q and git rules %v: %q", cwd, tools, git, c)
		}
		if cwd == pr && !slices.Equal(allowed, slices.Concat(WalkPRAllowed, reads)) {
			t.Errorf("a PR space's turn allowed %q", allowed)
		}
	}
	if turns[pr] != 2 || turns[e.Root] != 1 {
		t.Errorf("turns by directory: %v", turns)
	}
}

func TestWalkthrough_UnknownProject(t *testing.T) {
	e := NewWalkEnv(t)
	for _, rec := range []*httptest.ResponseRecorder{
		e.Post("generate", map[string]any{"project": "nope"}),
		testkit.Call(t, e.Mux, "GET", "/api/walkthrough/current?project=nope", nil),
	} {
		if rec.Code != http.StatusBadRequest {
			t.Errorf("code %d, %s", rec.Code, rec.Body)
		}
	}
}

var walkthroughRoutes = []string{
	"POST /api/walkthrough/generate", "POST /api/walkthrough/finish", "GET /api/walkthrough/current", "GET /api/walkthrough/events",
	"POST /api/walkthrough/ask", "POST /api/walkthrough/cancel",
}

func TestRegisterWalkthroughs_OnlyLoopbackUnlessAllowed(t *testing.T) {
	for _, tc := range []struct {
		listen string
		allow  bool
		want   bool
	}{
		{"127.0.0.1:7878", false, true},
		{"0.0.0.0:7878", false, false},
		{"0.0.0.0:7878", true, true},
		{"", false, false},
	} {
		mux := http.NewServeMux()
		registerWalkthroughs(server.ServerWith(&configpkg.Config{Listen: tc.listen, AllowRemoteTerminals: tc.allow}), mux)
		for _, route := range walkthroughRoutes {
			method, path, _ := strings.Cut(route, " ")
			if _, pattern := mux.Handler(httptest.NewRequest(method, path, nil)); (pattern == route) != tc.want {
				t.Errorf("listen %q, allow_remote_terminals %v: %s registered = %v", tc.listen, tc.allow, route, pattern == route)
			}
		}
	}
}

func TestWalkthroughRoutes_RefuseCrossOriginPosts(t *testing.T) {
	e := NewWalkEnv(t)
	req := httptest.NewRequest("POST", "/api/walkthrough/generate?project=proj", nil)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden || len(e.Calls()) != 0 {
		t.Errorf("code %d, %d claude runs", rec.Code, len(e.Calls()))
	}
}

// Form values work as well as a JSON body.
func TestReadWalkRequest_FormValues(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/walkthrough/generate?project=p&force=1&question=why&job=j", nil)
	got, err := readWalkRequest(req)
	if err != nil || !reflect.DeepEqual(got, WalkRequest{Project: "p", Force: true, Question: "why", Job: "j"}) {
		t.Errorf("got %+v, %v", got, err)
	}
	if _, err := readWalkRequest(httptest.NewRequest("POST", "/x?force=maybe", nil)); err == nil {
		t.Error("bad force accepted")
	}
}

func TestWalkAskPrompt_WithoutStep(t *testing.T) {
	if got := walkAskPrompt("Why?", nil); !strings.HasPrefix(got, "The reviewer asks about the walkthrough:\n\nWhy?\n\nAnswer briefly") {
		t.Errorf("prompt = %q", got)
	}
}

func TestWalkStepClean(t *testing.T) {
	st := (&walkStep{Index: -3, Title: "a\nb\tc", File: strings.Repeat("é", walkMaxStepField), Lines: " 1-2 "}).clean()
	if st.Index != 0 || st.Title != "a b c" || st.Lines != "1-2" || len(st.File) > walkMaxStepField || !strings.HasPrefix(st.File, "éé") {
		t.Errorf("clean = %+v", st)
	}
	if (*walkStep)(nil).clean() != nil {
		t.Error("no step became one")
	}
}

// ---- the stream ----

// streamOf feeds lines to a WalkStream and returns the job's events.
func streamOf(t *testing.T, root string, lines ...string) (*agentrun.WalkStream, []agentrun.WalkEvent) {
	t.Helper()
	j := &agentrun.WalkJob{Changed: make(chan struct{})}
	st := &agentrun.WalkStream{Job: j, Root: root, Started: "up", SessionID: "asked", Deltas: map[string]bool{}, Tools: map[string]bool{}}
	w := &agentrun.LineWriter{Line: st.Line}
	for _, l := range lines {
		_, _ = w.Write([]byte(l))
	}
	w.Flush()
	var events []agentrun.WalkEvent
	for _, data := range j.Events {
		var ev agentrun.WalkEvent
		if err := json.Unmarshal(data, &ev); err != nil {
			t.Fatal(err)
		}
		events = append(events, ev)
	}
	return st, events
}

func TestWalkStream_TextOnceAndToolsWithDetails(t *testing.T) {
	st, events := streamOf(t, "/w",
		"\x1b]1337;CurrentDir=/w\x07{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"s-1\"}\n",
		`{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}}}`+"\n",
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}}`+"\n"+
			`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}}`+"\n",
		`{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Hello"}]}}`+"\n",
		`{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/w/a/b.go"}}]}}`+"\n",
		`{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/w/a/b.go"}}]}}`+"\n",
		`{"type":"assistant","message":{"id":"m2","content":[{"type":"tool_use","id":"t2","name":"Grep","input":{"pattern":"x+","path":"/elsewhere"}}]}}`+"\n",
		`{"type":"assistant","message":{"id":"m3","content":[{"type":"text","text":"Done."}]}}`+"\n",
		`{"type":"assistant","message":{"id":"m4","content":[{"type":"text","text":"subagent"}]},"parent_tool_use_id":"t9"}`+"\n",
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"sub"}},"parent_tool_use_id":"t9"}`+"\n",
		"not json\n",
		`{"type":"result","subtype":"success","is_error":false,"result":"Hello\n\nDone.","session_id":"s-2"}`, // no newline at the end
	)
	want := []agentrun.WalkEvent{
		{Type: "status", Text: "up"},
		{Type: "text", Delta: "Hel"},
		{Type: "text", Delta: "lo"},
		{Type: "tool", Name: "Read", Detail: "a/b.go"},
		{Type: "tool", Name: "Grep", Detail: "x+", Path: "/elsewhere"},
		{Type: "text", Delta: "\n\nDone."},
	}
	if !reflect.DeepEqual(events, want) {
		t.Errorf("events = %+v\nwant %+v", events, want)
	}
	if st.SessionID != "s-1" || st.Result == nil || st.Result.SessionID != "s-2" || st.Result.Result != "Hello\n\nDone." {
		t.Errorf("session %q, result %+v", st.SessionID, st.Result)
	}
}

// The result line tells what the run cost, how long it took and its turns; a field of an
// unexpected type leaves the others read.
func TestWalkStream_CostFields(t *testing.T) {
	st, _ := streamOf(t, "/w", `{"type":"result","subtype":"success","is_error":false,"duration_ms":5400,"num_turns":3,"result":"Done.","session_id":"s-1","total_cost_usd":0.04}`+"\n")
	if r := st.Result; r == nil || r.TotalCostUSD != 0.04 || r.DurationMs != 5400 || r.NumTurns != 3 || r.Result != "Done." {
		t.Errorf("result %+v", st.Result)
	}
	st, _ = streamOf(t, "/w", `{"type":"result","subtype":"success","duration_ms":"soon","num_turns":2,"result":"Done.","total_cost_usd":0.5}`+"\n")
	if r := st.Result; r == nil || r.DurationMs != 0 || r.NumTurns != 2 || r.TotalCostUSD != 0.5 || r.Result != "Done." {
		t.Errorf("a result with a duration of another type: %+v", st.Result)
	}
}

// A search's tool event has its pattern as detail, with its path from the workspace root (none for
// the root itself) and its glob beside it.
func TestToolEvent(t *testing.T) {
	for _, tc := range []struct {
		name, input string
		want        agentrun.WalkEvent
	}{
		{"Read", `{"file_path":"/w/a/b.go","limit":20}`, agentrun.WalkEvent{Detail: "a/b.go"}},
		{"Bash", `{"command":"git -C /w diff --stat"}`, agentrun.WalkEvent{Detail: "git -C /w diff --stat"}},
		{"Grep", `{"pattern":"handleRequest","path":"/w","glob":"*.md"}`, agentrun.WalkEvent{Detail: "handleRequest", Glob: "*.md"}},
		{"Grep", `{"pattern":"TODO","path":"/w/worker/server/","glob":"*.go"}`, agentrun.WalkEvent{Detail: "TODO", Path: "worker/server", Glob: "*.go"}},
		{"Grep", `{"pattern":"x+","path":"/elsewhere"}`, agentrun.WalkEvent{Detail: "x+", Path: "/elsewhere"}},
		{"Grep", `{"pattern":"y","path":"./worker"}`, agentrun.WalkEvent{Detail: "y", Path: "worker"}},
		{"Grep", `{"pattern":"z","path":"."}`, agentrun.WalkEvent{Detail: "z"}},
		{"Glob", `{"pattern":"**/*.go","path":"/w/a"}`, agentrun.WalkEvent{Detail: "**/*.go", Path: "a"}},
		{"Glob", `{"pattern":"*.md"}`, agentrun.WalkEvent{Detail: "*.md"}},
		{"Skill", `{"skill":"acme-observability:logs","args":"502s on api"}`, agentrun.WalkEvent{Detail: "acme-observability:logs"}},
		{"Skill", `{"command":"acme-standards:styleguide"}`, agentrun.WalkEvent{Detail: "acme-standards:styleguide"}},
		{"Skill", `{}`, agentrun.WalkEvent{}},
		{"mcp__plugin_acme-observability_logs__search", `{"index":"logs-*","query":"error 502 api","size":50}`, agentrun.WalkEvent{Detail: "error 502 api"}},
		{"mcp__tracker__get_issue", `{"key":"PROJ-123","fields":["summary"]}`, agentrun.WalkEvent{Detail: "PROJ-123"}},
		// an MCP tool's path and glob are what it asks, not where a search of the workspace looked
		{"mcp__files__find", `{"glob":"*.go","path":"/w/worker"}`, agentrun.WalkEvent{Detail: "/w/worker"}},
		{"mcp__plugin_acme-observability_logs-stage__search", `{"query":"` + strings.Repeat("é", textx.SnippetLen+5) + `"}`, agentrun.WalkEvent{Detail: strings.Repeat("é", textx.SnippetLen) + "…"}},
		{"mcp__plugin_acme-observability_logs__status", `{}`, agentrun.WalkEvent{}},
	} {
		tc.want.Type, tc.want.Name = "tool", tc.name
		if got := agentrun.ToolEvent("/w", tc.name, json.RawMessage(tc.input)); got != tc.want {
			t.Errorf("toolEvent(%s, %s) = %+v, want %+v", tc.name, tc.input, got, tc.want)
		}
	}
}

// An MCP call's detail is its input's most telling field, else its first short string or number.
func TestMCPDetail(t *testing.T) {
	long := strings.Repeat("é", agentrun.MCPShort+1)
	for _, tc := range []struct{ input, want string }{
		{`{"index":"logs-*","query":"error 502 api"}`, "error 502 api"},
		{`{"q":"x","jql":"project = PROJ ORDER BY updated DESC"}`, "project = PROJ ORDER BY updated DESC"},
		{`{"sql":"  SELECT id\nFROM agents  "}`, "SELECT id\nFROM agents"},
		{`{"owner":"acme","repo":"api","number":175}`, "175"},
		{`{"id":42}`, "42"},
		{`{"path":"docs/a.md","key":"PROJ-7"}`, "PROJ-7"},
		{`{"query":"` + long + `"}`, long},
		{`{"query":{"match":{"message":"502"}},"index":"logs-*"}`, "logs-*"},
		{`{"query":"","limit":20}`, "20"},
		{`{"verbose":true,"note":null,"body":"` + long + `","tags":["a"],"filter":{"a":"b"},"channel":"C123","ts":"1700000000.000100"}`, "C123"},
		{`{"title":"` + long[:len(long)-2] + `"}`, long[:len(long)-2]},
		{`{"body":"` + long + `"}`, ""},
		{`{}`, ""},
		{`[]`, ""},
		{`"query"`, ""},
		{`null`, ""},
		{``, ""},
		{`{"query":`, ""},
		{`{"channel":"C9","query":`, "C9"},
	} {
		if got := agentrun.MCPDetail(json.RawMessage(tc.input)); got != tc.want {
			t.Errorf("mcpDetail(%s) = %q, want %q", tc.input, got, tc.want)
		}
	}
}

// An MCP call and a skill come through the stream with their details, as an answer keeps them.
func TestWalkStream_MCPAndSkillCalls(t *testing.T) {
	_, events := streamOf(t, "/w",
		`{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Skill","input":{"skill":"acme-observability:logs"}}]}}`+"\n",
		`{"type":"assistant","message":{"id":"m2","content":[{"type":"tool_use","id":"t2","name":"mcp__plugin_acme-observability_logs__search","input":{"query":"error 502 api","from":"now-1h"}}]}}`+"\n",
	)
	want := []agentrun.WalkEvent{
		{Type: "tool", Name: "Skill", Detail: "acme-observability:logs"},
		{Type: "tool", Name: "mcp__plugin_acme-observability_logs__search", Detail: "error 502 api"},
	}
	if !reflect.DeepEqual(events, want) {
		t.Errorf("events = %+v\nwant %+v", events, want)
	}
}

// A line split across writes is read whole.
func TestLineWriter_SplitWrites(t *testing.T) {
	var lines []string
	w := &agentrun.LineWriter{Line: func(b []byte) { lines = append(lines, string(b)) }}
	for _, s := range []string{"ab", "c\nd", "e\n\nf"} {
		_, _ = w.Write([]byte(s))
	}
	w.Flush()
	if want := []string{"abc", "de", "", "f"}; !reflect.DeepEqual(lines, want) {
		t.Errorf("lines = %q", lines)
	}
}

func TestTailWriter(t *testing.T) {
	var tw agentrun.TailWriter
	_, _ = tw.Write([]byte(strings.Repeat("x\n", agentrun.WalkStderrTail)))
	_, _ = tw.Write([]byte("\x1b[31mone\x1b[0m\ntwo\n\x1b]0;title\x07three\n\n"))
	if got := tw.String(); got != "one / two / three" {
		t.Errorf("String = %q", got)
	}
	if len(tw.Buf) > 2*agentrun.WalkStderrTail {
		t.Errorf("kept %d bytes", len(tw.Buf))
	}
}

// ---- checking ----

func TestWalkCheck(t *testing.T) {
	root := t.TempDir()
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "1\n2\n3\n")
	outside := filepath.Join(t.TempDir(), "o.go")
	testkit.WriteFile(t, outside, "1\n")
	step := func(file, lines string) string {
		data, _ := json.Marshal(tourpkg.TourStep{Title: "s", File: file, Lines: lines})
		return string(data)
	}
	for _, tc := range []struct {
		name, answer string
		steps        []tourpkg.TourStep
		problems     []string
		err          string
	}{
		{name: "fenced, after other blocks", answer: "x ```json\n{\"steps\":[]}\n``` and\n```json\n{\"title\":\"T\",\"steps\":[" + step(filepath.Join(root, "a.go"), "1-2") + "]}\n```\n",
			steps: []tourpkg.TourStep{{Title: "s", File: "a.go", Lines: "1-2"}}},
		{name: "bare object", answer: "Here: {\"title\":\"T\",\"steps\":[" + step("a.go", "3") + "]} done",
			steps: []tourpkg.TourStep{{Title: "s", File: "a.go", Lines: "3"}}},
		{name: "problems", answer: "```json\n{\"title\":\"T\",\"steps\":[" + step("a.go", "2-9") + "," + step("../x/a.go", "") + "," + step(outside, "1") + "]}\n```",
			steps: []tourpkg.TourStep{{Title: "s", File: "a.go", Lines: "2-9"}, {Title: "s", File: "../x/a.go"}, {Title: "s", File: outside, Lines: "1"}},
			problems: []string{`step 1 (s): lines "2-9" out of range, a.go has 3 lines`, "step 2 (s): cannot read " + filepath.Join(filepath.Dir(root), "x", "a.go"),
				"step 3 (s): " + outside + " is outside the workspace"}},
		{name: "no JSON", answer: "Sorry, no.", err: "the answer has no walkthrough JSON"},
		{name: "unknown field", answer: "```json\n{\"title\":\"T\",\"steps\":[{\"file\":\"a.go\",\"line\":2}]}\n```", err: `invalid walkthrough JSON: json: unknown field "line"`},
		{name: "no steps", answer: "{\"title\":\"T\",\"steps\":[]}", err: "the walkthrough has no steps"},
	} {
		tr, problems, err := walkCheck(root, "proj", tc.answer)
		if tc.err != "" {
			if err == nil || err.Error() != tc.err {
				t.Errorf("%s: err = %v, want %q", tc.name, err, tc.err)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: %v", tc.name, err)
			continue
		}
		var texts []string
		for _, p := range problems {
			texts = append(texts, p.text)
		}
		if !reflect.DeepEqual(tr.Steps, tc.steps) || !reflect.DeepEqual(texts, tc.problems) || tr.Project != "proj" || tr.Title != "T" {
			t.Errorf("%s: steps %+v, problems %q", tc.name, tr.Steps, texts)
		}
	}
}

func TestDropSteps(t *testing.T) {
	steps := []tourpkg.TourStep{{Title: "a"}, {Title: "b"}, {Title: "c"}}
	if got := dropSteps(steps, []walkProblem{{step: 0}, {step: 2}}); !reflect.DeepEqual(got, []tourpkg.TourStep{{Title: "b"}}) {
		t.Errorf("got %+v", got)
	}
}

// The prompt names the repos with changes and their files, and carries the diff with paths from the
// workspace root, cut at a line.
func TestWalkGeneratePrompt_ReposOfAWorkspace(t *testing.T) {
	testkit.GitEnv(t)
	ws := t.TempDir()
	for _, repo := range []string{"api", "web"} {
		dir := filepath.Join(ws, repo)
		testkit.WriteFile(t, filepath.Join(dir, "x.txt"), "old\n")
		testkit.Git(t, dir, "init", "-q", "-b", "main")
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", "init")
	}
	testkit.WriteFile(t, filepath.Join(ws, "api", "x.txt"), "new\n")
	pc := &gitpkg.ProjectChanges{
		Files: []*gitpkg.FileDiff{{Rel: "api/x.txt", Repo: "api", Status: "M"}},
		Repos: []gitpkg.RepoInfo{{Path: "api", Base: "main", Branch: "main"}, {Path: "web", Base: "main", Branch: "main"}},
	}
	prompt := walkGeneratePrompt(t.Context(), ws, pc)
	for _, s := range []string{"- api: branch main, compared with main\n", "- api/x.txt (modified)\n", "--- a/api/x.txt\n+++ b/api/x.txt\n", "-old\n+new\n</diff>"} {
		if !strings.Contains(prompt, s) {
			t.Errorf("prompt lacks %q:\n%s", s, prompt)
		}
	}
	if strings.Contains(prompt, "- web:") {
		t.Errorf("prompt names a repo without changes:\n%s", prompt)
	}

	testkit.WriteFile(t, filepath.Join(ws, "api", "x.txt"), strings.Repeat("a long line of new text\n", walkMaxDiff/10))
	diff, cut := WalkDiff(t.Context(), ws, pc.Repos[:1])
	if !cut || len(diff) > walkMaxDiff || !strings.HasSuffix(diff, "\n") {
		t.Errorf("cut %v, %d bytes, ends %q", cut, len(diff), diff[len(diff)-10:])
	}
	if prompt := walkGeneratePrompt(t.Context(), ws, &gitpkg.ProjectChanges{}); !strings.Contains(prompt, "no changes against its base") {
		t.Errorf("prompt without changes = %q", prompt)
	}
}

// Files deleted against the base are changes too: they name their repo and are listed, and the diff
// shows them.
func TestWalkGeneratePrompt_DeletedFiles(t *testing.T) {
	testkit.GitEnv(t)
	ws := t.TempDir()
	dir := filepath.Join(ws, "web")
	testkit.WriteFile(t, filepath.Join(dir, "x.txt"), "old\n")
	testkit.Git(t, dir, "init", "-q", "-b", "main")
	testkit.Git(t, dir, "add", "-A")
	testkit.Git(t, dir, "commit", "-q", "-m", "init")
	if err := os.Remove(filepath.Join(dir, "x.txt")); err != nil {
		t.Fatal(err)
	}
	pc := &gitpkg.ProjectChanges{
		Repos:   []gitpkg.RepoInfo{{Path: "web", Base: "main", Branch: "main"}},
		Deleted: []gitpkg.DeletedFile{{Repo: "web", Rel: "web/x.txt", Path: filepath.Join(dir, "x.txt")}},
	}
	prompt := walkGeneratePrompt(t.Context(), ws, pc)
	for _, s := range []string{"- web: branch main, compared with main\n", "- web/x.txt (deleted)\n", "--- a/web/x.txt\n+++ /dev/null\n", "-old\n"} {
		if !strings.Contains(prompt, s) {
			t.Errorf("prompt lacks %q:\n%s", s, prompt)
		}
	}
	if strings.Contains(prompt, "no changes against its base") {
		t.Errorf("a deletion counted as no change:\n%s", prompt)
	}
}

// A file deleted against the base, or brought back, changes the fingerprint.
func TestWalkFingerprint_DeletedFiles(t *testing.T) {
	none := walkFingerprint(&gitpkg.ProjectChanges{})
	gone := walkFingerprint(&gitpkg.ProjectChanges{Deleted: []gitpkg.DeletedFile{{Rel: "gone.go"}}})
	other := walkFingerprint(&gitpkg.ProjectChanges{Deleted: []gitpkg.DeletedFile{{Rel: "other.go"}}})
	if none == gone || gone == other || none == other {
		t.Errorf("fingerprints %s, %s, %s", none, gone, other)
	}
	if again := walkFingerprint(&gitpkg.ProjectChanges{Deleted: []gitpkg.DeletedFile{{Rel: "gone.go"}}}); again != gone {
		t.Errorf("the same change set: %s, then %s", gone, again)
	}
}

// A question about the walkthrough may carry images, checked as the Agent tab's: claude gets them on
// stdin with the prompt, codex as files after the thread it resumes. A question of images alone
// says so.
func TestWalkthrough_AskWithImages(t *testing.T) {
	e := NewWalkEnv(t)
	e.Cfg.DocsDir = filepath.Join(e.Dir, "docs")
	if err := os.Mkdir(e.Cfg.DocsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	script, err := filepath.Abs(filepath.Join("testdata", "walkthrough", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	argv, env, stdin := testkit.StdinRecorder(t, e.Dir, script)
	e.Cfg.WalkthroughCmd = argv
	e.Wt.Env = append(e.Wt.Env, env...)
	e.generate()
	pngData := testkit.TestImage(t, "png", 3, 2)
	png := review.KeepImage(t, e.Cfg, pngData)
	ask := func(body map[string]any) agentrun.WalkEvent {
		t.Helper()
		rec := e.Post("ask", body)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
		}
		events := e.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
		return events[len(events)-1].Ev
	}
	if done := ask(map[string]any{"project": "proj", "question": "Is this what step 2 draws?", "images": []string{png.Path}}); done.OK == nil || !*done.OK {
		t.Fatalf("done = %+v", done)
	}
	args := e.Calls()[1]
	if testkit.ArgAfter(args, "--resume") != e.sessionID || slices.Contains(args, "--") || !slices.Equal(args[len(args)-2:], []string{"--input-format", "stream-json"}) {
		t.Errorf("the question ran %q", args)
	}
	records := stdin()
	if len(records) != 2 || records[0] != "" {
		t.Fatalf("stdin records %q", records)
	}
	blocks := testkit.ReadClaudeStdin(t, records[1]).Message.Content
	if len(blocks) != 2 || blocks[0].Type != "image" || blocks[0].Source == nil || blocks[0].Source.MediaType != "image/png" ||
		blocks[0].Source.Data != base64.StdEncoding.EncodeToString(pngData) ||
		!strings.HasPrefix(blocks[1].Text, "The reviewer asks about the walkthrough:\n\nIs this what step 2 draws?\n\n") {
		t.Errorf("stdin %+v", blocks)
	}
	if done := ask(map[string]any{"project": "proj", "images": []string{png.Path}}); done.OK == nil || !*done.OK {
		t.Fatalf("a question of images alone: %+v", done)
	}
	if blocks := testkit.ReadClaudeStdin(t, stdin()[2]).Message.Content; len(blocks) != 2 || !strings.Contains(blocks[1].Text, ":\n\n"+AgentImagesOnly+"\n\n") {
		t.Errorf("stdin of a question of images alone: %+v", blocks)
	}

	// refused as the Agent tab refuses them, running nothing
	outside := filepath.Join(e.Dir, "shot.png")
	testkit.WriteFile(t, outside, string(pngData))
	var nine []string
	for range agentrun.AgentMaxImages + 1 {
		nine = append(nine, png.Path)
	}
	for name, body := range map[string]map[string]any{
		"outside":  {"project": "proj", "question": "x", "images": []string{outside}},
		"too many": {"project": "proj", "question": "x", "images": nine},
		"nothing":  {"project": "proj", "question": " ", "images": []string{}},
	} {
		if rec := e.Post("ask", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: code %d, %s", name, rec.Code, rec.Body)
		}
	}
	if n := len(e.Calls()); n != 3 {
		t.Errorf("claude ran %d times, want 3", n)
	}

	// codex reads them itself
	cx := NewWalkEnv(t)
	cx.Cfg.DocsDir = e.Cfg.DocsDir
	if rec := cx.Post("generate", map[string]any{"project": "proj", "agent": "codex"}); rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	} else {
		cx.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
	}
	rec := cx.Post("ask", map[string]any{"project": "proj", "question": "And this?", "images": []string{png.Path}})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	cx.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
	calls := cx.Calls()
	args = calls[len(calls)-1]
	if i := slices.Index(args, "resume"); i < 0 || !slices.Equal(args[i:i+4], []string{"resume", walkThread, "-i", png.Path}) ||
		!strings.HasPrefix(testkit.ArgAfter(args, "--"), "The reviewer asks about the walkthrough:\n\nAnd this?") {
		t.Errorf("codex's question ran %q", args)
	}
}

// The fingerprint of a walkthrough of code covers its steps' files, each once, and nothing else; a
// step's file gone changes it.
func TestWalkCodeFingerprint(t *testing.T) {
	root := t.TempDir()
	testkit.WriteFile(t, filepath.Join(root, "a.go"), "package a\n")
	testkit.WriteFile(t, filepath.Join(root, "b.go"), "package b\n")
	testkit.WriteFile(t, filepath.Join(root, "c.go"), "package c\n")
	tr := &tourpkg.Tour{Steps: []tourpkg.TourStep{{File: "a.go"}, {File: "b.go"}, {File: "a.go"}}}
	was := walkCodeFingerprint(root, tr)
	if got := walkCodeFingerprint(root, &tourpkg.Tour{Steps: []tourpkg.TourStep{{File: "b.go"}, {File: "a.go"}}}); got != was {
		t.Errorf("the same files in another order: %s, was %s", got, was)
	}
	testkit.WriteFile(t, filepath.Join(root, "c.go"), "package c // changed\n")
	if got := walkCodeFingerprint(root, tr); got != was {
		t.Error("a file no step shows changed it")
	}
	testkit.WriteFile(t, filepath.Join(root, "b.go"), "package b // changed\n")
	changed := walkCodeFingerprint(root, tr)
	if changed == was {
		t.Error("a step's file changed and the fingerprint did not")
	}
	if err := os.Remove(filepath.Join(root, "b.go")); err != nil {
		t.Fatal(err)
	}
	if got := walkCodeFingerprint(root, tr); got == changed || got == was {
		t.Error("a step's file gone left the fingerprint as it was")
	}
}

// While a generation runs, GET /api/walkthrough/current names its job, so that a Walkthrough tab
// follows a run that another page, `workbench walkthrough` or the fallback of a ticket come to await
// review started: alone, 200 rather than 204, before the first walkthrough, and beside the one there.
func TestWalkthroughCurrentNamesTheRunningGeneration(t *testing.T) {
	e := NewWalkEnv(t)
	e.MakeGate()
	job := e.start(false)
	rec := testkit.Call(t, e.Mux, "GET", "/api/walkthrough/current?project=proj", nil)
	if rec.Code != http.StatusOK || rec.Body.String() != `{"running":{"job":"`+job+`","kind":"generate"}}`+"\n" {
		t.Fatalf("current while the first walkthrough is written: code %d, %s", rec.Code, rec.Body)
	}
	e.Release()
	e.Events(job, "")
	if code, cur := e.current(); code != http.StatusOK || cur.Running != nil || cur.Tour == nil {
		t.Fatalf("current once written: code %d, %+v", code, cur)
	}
	e.MakeGate()
	again := e.start(true)
	if code, cur := e.current(); code != http.StatusOK || cur.Tour == nil || cur.Running["job"] != again || cur.Running["kind"] != WalkGenerate {
		t.Errorf("current while it is written again: code %d, %+v", code, cur)
	}
	e.Release()
	e.Events(again, "")
}
