//go:build darwin || linux

package main

import (
	"bufio"
	"bytes"
	"compress/flate"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

const walkMainBase = "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"hello, world\")\n}\n"
const walkMainNew = "package main\n\nimport \"fmt\"\n\n// greet says hello to name.\nfunc greet(name string) string {\n\treturn \"hello, \" + name\n}\n\n" +
	"func main() {\n\tfmt.Println(greet(\"world\"))\n\tfmt.Println(shout(\"bye\"))\n}\n"
const walkUtil = "package main\n\nimport \"strings\"\n\n// shout upper-cases s and adds an exclamation mark.\nfunc shout(s string) string {\n\treturn strings.ToUpper(s) + \"!\"\n}\n"

// walkAnswer is what testdata/walkthrough/ask.jsonl answers.
const walkAnswer = "`shout` is called from [main](main.go:12) and defined in [util.go](util.go:6-8)."

// walkSteps are the steps of the walkthrough in testdata/walkthrough/generate.jsonl and fix.jsonl.
var walkSteps = []tourStep{
	{Title: "greet", File: "main.go", Lines: "5-8", Note: "`greet` builds the greeting: [the return](L7) joins the name."},
	{Title: "shout", File: "util.go", Lines: "5-8", Note: "`shout` upper-cases its input at [L7](L7) and adds `!`."},
	{Title: "main", File: "main.go", Lines: "10-13,12", Note: "`main` prints both; [shout](util.go:6) comes from the new file. Try it:\n\n```sh\ngo run .\n```"},
}

// walkThread is the thread testdata/walkthrough/codex.sh starts.
const walkThread = "0199f1c2-7a3e-7d10-9b8e-5c4d3e2f1a0c"

// walkEnv serves the walkthrough routes for project "proj": a repo on branch me/T-1 with main.go
// changed since main and util.go untracked. testdata/walkthrough/claude.sh plays claude, and
// codex.sh codex.
type walkEnv struct {
	t               *testing.T
	dir, root       string
	log, pids, gate string
	cfg             *config
	wt              *walkthroughs
	mux             *http.ServeMux
	sessionID       string // of the last generation, once generate ran
}

func newWalkEnv(t *testing.T, env ...string) *walkEnv {
	t.Helper()
	gitEnv(t)
	dir := realTempDir(t)
	e := &walkEnv{t: t, dir: dir, root: filepath.Join(dir, "proj"), log: filepath.Join(dir, "claude.log"),
		pids: filepath.Join(dir, "claude.pids"), gate: filepath.Join(dir, "gate")}
	writeFile(t, filepath.Join(e.root, "main.go"), walkMainBase)
	git(t, e.root, "init", "-q", "-b", "main")
	git(t, e.root, "add", "-A")
	git(t, e.root, "commit", "-q", "-m", "init")
	git(t, e.root, "checkout", "-q", "-b", "me/T-1")
	writeFile(t, filepath.Join(e.root, "main.go"), walkMainNew)
	writeFile(t, filepath.Join(e.root, "util.go"), walkUtil)
	script, err := filepath.Abs(filepath.Join("testdata", "walkthrough", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	e.cfg = &config{Listen: "127.0.0.1:7878", path: filepath.Join(dir, "cfg", "config.json"), SpacesDir: filepath.Join(dir, "ws"),
		WalkthroughCmd: []string{"/bin/sh", script}, CodexCmd: []string{"/bin/sh", filepath.Join(filepath.Dir(script), "codex.sh")},
		Examples: &examplesConfig{File: "api/server.go"}}
	s := serverWith(e.cfg)
	p := newProject(&projectConfig{ID: "proj", Name: "proj", Path: e.root}, s)
	s.projects["proj"] = p
	t.Cleanup(p.stop)
	e.wt = newWalkthroughs(s)
	e.wt.launch = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	e.wt.env = append([]string{"PATH=/usr/bin:/bin", "HOME=" + dir, "WT_LOG=" + e.log, "WT_PIDS=" + e.pids, "WT_GATE=" + e.gate}, env...)
	e.mux = http.NewServeMux()
	e.wt.routes(e.mux)
	t.Cleanup(e.stopJobs) // runs before the temporary directories go
	return e
}

// stopJobs cancels the jobs still running and waits for them to end.
func (e *walkEnv) stopJobs() {
	e.wt.mu.Lock()
	var running []*walkJob
	for _, j := range e.wt.running {
		running = append(running, j)
	}
	e.wt.mu.Unlock()
	for _, j := range running {
		j.cancel()
		if !eventually(10*time.Second, func() bool { _, _, done, _ := j.since(0); return done }) {
			e.t.Errorf("job %s did not end", j.id)
		}
	}
}

// post sends a JSON body to a walkthrough route.
func (e *walkEnv) post(route string, body any) *httptest.ResponseRecorder {
	e.t.Helper()
	return call(e.t, e.mux, "POST", "/api/walkthrough/"+route, body)
}

// start starts a generation and returns its job.
func (e *walkEnv) start(force bool) string {
	e.t.Helper()
	rec := e.post("generate", map[string]any{"project": "proj", "force": force})
	if rec.Code != http.StatusAccepted {
		e.t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	ref := decode[map[string]string](e.t, rec)
	if ref["kind"] != walkGenerate || ref["job"] == "" {
		e.t.Fatalf("generate answered %v", ref)
	}
	return ref["job"]
}

// generate makes the project's walkthrough and returns the job's events.
func (e *walkEnv) generate() []sseEvent {
	e.t.Helper()
	events := e.events(e.start(true), "")
	if done := events[len(events)-1].ev; done.OK == nil || !*done.OK {
		e.t.Fatalf("generation failed: %+v", done)
	}
	e.sessionID = argAfter(e.calls()[0], "--session-id")
	return events
}

// sseEvent is an event of the stream, with its id.
type sseEvent struct {
	id int
	ev walkEvent
}

// events reads a job's event stream until it ends, sending lastID as Last-Event-ID; a job still
// running when it ends after 30s fails the test.
func (e *walkEnv) events(job, lastID string) []sseEvent {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req := httptest.NewRequest("GET", "/api/walkthrough/events?"+url.Values{"job": {job}}.Encode(), nil).WithContext(ctx)
	if lastID != "" {
		req.Header.Set("Last-Event-ID", lastID)
	}
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("events: code %d, %s", rec.Code, rec.Body)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/event-stream" {
		e.t.Fatalf("content type %q", ct)
	}
	events := parseSSE(e.t, rec.Body.String())
	if len(events) == 0 || events[len(events)-1].ev.Type != "done" {
		e.t.Fatalf("the stream did not end with done:\n%s", rec.Body)
	}
	return events
}

// parseSSE reads server-sent events: id and data lines, a blank line ending each event.
func parseSSE(t *testing.T, body string) []sseEvent {
	t.Helper()
	var events []sseEvent
	var cur sseEvent
	for line := range strings.SplitSeq(body, "\n") {
		switch {
		case strings.HasPrefix(line, "id: "):
			cur.id, _ = strconv.Atoi(strings.TrimPrefix(line, "id: "))
		case strings.HasPrefix(line, "data: "):
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &cur.ev); err != nil {
				t.Fatalf("bad event %q: %v", line, err)
			}
		case line == "" && cur.ev.Type != "":
			events = append(events, cur)
			cur = sseEvent{}
		}
	}
	return events
}

func (e *walkEnv) current() (int, walkCurrent) {
	e.t.Helper()
	return e.currentOf("proj", walkTarget{})
}

// currentOf is a project's walkthrough of target as GET /api/walkthrough/current answers it.
func (e *walkEnv) currentOf(project string, target walkTarget) (int, walkCurrent) {
	e.t.Helper()
	q := url.Values{"project": {project}, "mode": {target.Mode}, "conversation": {target.Conversation}, "answer": {target.Answer}}
	rec := call(e.t, e.mux, "GET", "/api/walkthrough/current?"+q.Encode(), nil)
	var cur walkCurrent
	if rec.Code == http.StatusOK {
		cur = decode[walkCurrent](e.t, rec)
	} else if body := rec.Body.String(); rec.Code == http.StatusNoContent && body != "" {
		e.t.Fatalf("204 body %q", body)
	}
	return rec.Code, cur
}

// calls reads the stand-in's log: the directory (cwd=...) and the arguments of each call.
func (e *walkEnv) calls() [][]string {
	e.t.Helper()
	data, err := os.ReadFile(e.log)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		e.t.Fatal(err)
	}
	var calls [][]string
	for rec := range strings.SplitSeq(strings.TrimSuffix(string(data), "\x1e"), "\x1e") {
		calls = append(calls, strings.Split(strings.TrimSuffix(rec, "\x1f"), "\x1f"))
	}
	return calls
}

// argAfter is the argument following flag.
func argAfter(args []string, flag string) string {
	if i := slices.Index(args, flag); i >= 0 && i+1 < len(args) {
		return args[i+1]
	}
	return ""
}

// release lets the stand-in waiting at its gate go on, and removes the gate for later runs.
func (e *walkEnv) release() {
	e.t.Helper()
	if err := os.WriteFile(e.gate, []byte("go\n"), 0o600); err != nil {
		e.t.Fatal(err)
	}
	if err := os.Remove(e.gate); err != nil {
		e.t.Fatal(err)
	}
}

func (e *walkEnv) makeGate() {
	e.t.Helper()
	if err := syscall.Mkfifo(e.gate, 0o600); err != nil {
		e.t.Fatal(err)
	}
}

func decodeEncodedTour(t *testing.T, encoded string) tour {
	t.Helper()
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	var tr tour
	if err := json.NewDecoder(flate.NewReader(bytes.NewReader(data))).Decode(&tr); err != nil {
		t.Fatal(err)
	}
	return tr
}

func eventsOf(events []sseEvent, typ string) []walkEvent {
	var out []walkEvent
	for _, e := range events {
		if e.ev.Type == typ {
			out = append(out, e.ev)
		}
	}
	return out
}

func textOf(events []sseEvent) string {
	var b strings.Builder
	for _, e := range eventsOf(events, "text") {
		b.WriteString(e.Delta)
	}
	return b.String()
}

func statusesOf(events []sseEvent) []string {
	var out []string
	for _, e := range eventsOf(events, "status") {
		out = append(out, e.Text)
	}
	return out
}

// A generation streams claude's progress as it happens, validates and saves the walkthrough, and is
// then the project's current one.
func TestWalkthrough_GenerateValidateSaveCurrent(t *testing.T) {
	e := newWalkEnv(t)
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Fatalf("current before any walkthrough: code %d", code)
	}
	e.makeGate()
	job := e.start(false)

	srv := httptest.NewServer(e.mux)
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
	e.release()
	for sc.Scan() {
		body.WriteString(sc.Text() + "\n")
	}
	events := parseSSE(t, body.String())

	done := events[len(events)-1].ev
	if done.Type != "done" || done.OK == nil || !*done.OK || done.Error != "" {
		t.Fatalf("done = %+v", done)
	}
	want := tour{Title: "Greeting and shouting", Project: "proj", Steps: walkSteps}
	if !reflect.DeepEqual(*done.Tour, want) {
		t.Errorf("tour = %+v\nwant %+v", *done.Tour, want)
	}
	if got := decodeEncodedTour(t, done.Encoded); !reflect.DeepEqual(got, want) {
		t.Errorf("encoded tour = %+v", got)
	}
	for i, ev := range events {
		if ev.id != i+1 {
			t.Fatalf("event %d has id %d", i, ev.id)
		}
	}
	if text := textOf(events); !strings.HasPrefix(text, "I'll read the changed files first.\n\nHere is the walkthrough.\n\n```json\n{") || !strings.HasSuffix(text, "}\n```") {
		t.Errorf("text = %q", text)
	}
	wantTools := []walkEvent{{Type: "tool", Name: "Read", Detail: "main.go"}, {Type: "tool", Name: "Grep", Detail: "func shout", Glob: "*.go"}}
	if tools := eventsOf(events, "tool"); !reflect.DeepEqual(tools, wantTools) {
		t.Errorf("tools = %+v, want %+v", tools, wantTools)
	}
	if want := []string{"Collecting the changes", "Starting Claude", "Claude is reading the changes", "Checking the walkthrough", "Saved the walkthrough"}; !reflect.DeepEqual(statusesOf(events), want) {
		t.Errorf("statuses = %q, want %q", statusesOf(events), want)
	}

	calls := e.calls()
	if len(calls) != 1 {
		t.Fatalf("claude ran %d times", len(calls))
	}
	args := calls[0]
	sid := argAfter(args, "--session-id")
	if args[0] != "cwd="+e.root || !uuidRe.MatchString(sid) {
		t.Errorf("claude ran in %s with session %q", args[0], sid)
	}
	prompt := argAfter(args, "--")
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
	saved := listTours(e.cfg)
	if len(saved) != 1 || saved[0].Project != "proj" || saved[0].Encoded != done.Encoded || saved[0].Steps != 3 {
		t.Errorf("saved tours = %+v", saved)
	}
	if _, err := os.Stat(filepath.Join(e.dir, "cfg", "walkthroughs", "proj.json")); err != nil {
		t.Errorf("no record: %v", err)
	}

	rec := e.post("generate", map[string]any{"project": "proj"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"current":{`) {
		t.Errorf("generate with a current walkthrough: code %d, %s", rec.Code, rec.Body)
	}
	if again := e.events(e.start(true), ""); eventsOf(again, "done")[0].OK == nil {
		t.Error("forced generation did not finish")
	}
	if n := len(e.calls()); n != 2 {
		t.Errorf("claude ran %d times, want 2", n)
	}
}

// claude runs in print mode, restricted, with read-only tools, and the prompt comes after -- so the
// tool lists cannot swallow it. While Jira or GitHub is on it reads them through the gate, a PR
// space's turn too, which runs no git; the settings forwarded go in a file.
func TestWalkArgs(t *testing.T) {
	cfg := &config{Examples: &examplesConfig{File: "worker/jobs/run.go"}, tools: &toolsFound{}}
	args := walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testSessionID}, resume: true, prompt: "--weird prompt"})
	want := []string{"-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--resume", testSessionID,
		"--restricted", "--permission-mode", "dontAsk", "--strict-mcp-config", "--tools", "Read,Grep,Glob,Bash",
		"--allowedTools", "Read", "Grep", "Glob", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(git status:*)",
		"Bash(git merge-base:*)", "Bash(git rev-parse:*)",
		"--disallowedTools", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch",
		"--append-system-prompt", walkSystemPrompt, "--", "--weird prompt"}
	if !reflect.DeepEqual(args, want) {
		t.Errorf("args = %q", args)
	}
	if got := argAfter(walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testSessionID}}), "--session-id"); got != testSessionID {
		t.Errorf("a first turn has --session-id %q", got)
	}
	// a PR space's turn has no shell, so no git rule that writes the file --output names, and refuses
	// Bash bare, which a skill's grant would otherwise run
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testSessionID}, prompt: "p", noShell: true})
	allowed, denied := slices.Index(args, "--allowedTools"), slices.Index(args, "--disallowedTools")
	if argAfter(args, "--tools") != "Read,Grep,Glob" || !slices.Equal(args[allowed+1:denied], []string{"Read", "Grep", "Glob"}) ||
		!slices.Equal(valuesAfter(args, "--disallowedTools"), slices.Concat(walkDenied, []string{"Bash"})) {
		t.Errorf("a PR space's args = %q", args)
	}
	// the model and effort go before the tool lists, which would take them for theirs
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{model: "claude-opus-5-5", effort: "high", sessionID: testSessionID}})
	tools := slices.Index(args, "--allowedTools")
	if m, e := slices.Index(args, "--model"), slices.Index(args, "--effort"); m < 0 || e < 0 || args[m+1] != "claude-opus-5-5" || args[e+1] != "high" ||
		m > tools || e > tools {
		t.Errorf("args = %q", args)
	}
	// a question with images has its prompt on stdin, nowhere in the command line
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testSessionID}, resume: true, prompt: "--weird prompt",
		images: []agentImage{{Path: "/p/attachments/2026-10-19/a.png", URL: "/api/attachments/2026-10-19/a.png", Type: "image/png"}}})
	if want := append(slices.Clone(want[:len(want)-2]), "--input-format", "stream-json"); !reflect.DeepEqual(args, want) {
		t.Errorf("with images, args = %q", args)
	}
	// a walkthrough of code's rules name a file as the examples give one, its repo's folder first
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testSessionID, walkTarget: walkTarget{Mode: walkModeCode}}, noShell: true})
	if rules := argAfter(args, "--append-system-prompt"); rules != walkSystemPromptOf(cfg, walkModeCode) ||
		!strings.Contains(rules, "name a file with its repo's folder first (worker/jobs/run.go).") || strings.Contains(rules, "{example_file}") {
		t.Errorf("a walkthrough of code's rules:\n%s", rules)
	}
	// the forwarded settings' file holds the effort too, after the model, before the lists
	args = walkArgs(cfg, walkTurn{walkRun: walkRun{model: "claude-opus-5-5", effort: "high", sessionID: testSessionID}, settings: "/data/claude-settings/settings-1.json"})
	if i := slices.Index(args, "--settings"); i < 0 || args[i+1] != "/data/claude-settings/settings-1.json" || args[i-2] != "--effort" || i > slices.Index(args, "--allowedTools") ||
		slices.Contains(args, `{"env":{"CLAUDE_CODE_EFFORT_LEVEL":"high"}}`) {
		t.Errorf("with settings forwarded, args = %q", args)
	}

	// GitHub on: the gate's reads, git's in a workspace, none in a PR space; the rules say which
	cfg.tools = &toolsFound{gh: true}
	gate := agentGateRules(cfg)
	if len(gate) == 0 || slices.ContainsFunc(gate, func(r string) bool { return strings.Contains(r, " twg ") }) {
		t.Fatalf("the gate's rules %q", gate)
	}
	for _, noShell := range []bool{false, true} {
		args = walkArgs(cfg, walkTurn{walkRun: walkRun{sessionID: testSessionID}, noShell: noShell})
		base, deny := walkAllowed, slices.Concat(walkDenied, agentReadDenied)
		if noShell { // the gate's reads alone: git and gh, which Claude Code would run unasked, refused
			base, deny = walkPRAllowed, slices.Concat(walkDenied, agentReadDenied, agentGateOnlyDenied)
		}
		rules := argAfter(args, "--append-system-prompt")
		if argAfter(args, "--tools") != "Read,Grep,Glob,Bash" || !slices.Equal(valuesAfter(args, "--allowedTools"), slices.Concat(base, gate)) ||
			!slices.Equal(valuesAfter(args, "--disallowedTools"), deny) || !strings.Contains(rules, "Besides reading the code, you may run only these commands") ||
			!strings.Contains(rules, "GitHub's with gh") || strings.Contains(rules, "{agent_read}") || strings.Contains(rules, "git diff, git log") == noShell {
			t.Errorf("GitHub on, no shell %v: args %q", noShell, args)
		}
	}
}

// The rules of a walkthrough of code render as their goldens in testdata/prompts:
// walk_code_rules.configured.golden with the example profile's examples,
// walk_code_rules.default.golden with none.
func TestWalkCodeRulesGoldens(t *testing.T) {
	for name, cfg := range map[string]*config{"configured": exampleConfig(t), "default": bareConfig(t)} {
		checkGolden(t, filepath.Join("prompts", "walk_code_rules."+name+".golden"), walkSystemPromptOf(cfg, walkModeCode)+"\n")
	}
}

// Codex runs exec in its read-only sandbox with the walkthrough rules as developer instructions,
// the model and effort asked for and its MCP servers off; a later turn resumes its thread.
func TestWalkCodexArgs(t *testing.T) {
	args := codexArgs(codexReadOnly, "gpt-6-astra", "ultra", walkSystemPrompt, "/w", "", "the prompt", []string{"goland"}, nil)
	want := []string{"exec", "--json", "-s", "read-only", "-C", "/w", "--skip-git-repo-check", "-m", "gpt-6-astra",
		"-c", `model_reasoning_effort="ultra"`, "-c", "developer_instructions=" + tomlString(walkSystemPrompt),
		"-c", "mcp_servers.goland.enabled=false", "--", "the prompt"}
	if !slices.Equal(args, want) {
		t.Errorf("args:\n%q\nwant:\n%q", args, want)
	}
	if args := codexArgs(codexReadOnly, "", "", walkSystemPrompt, "/w", walkThread, "p", nil, nil); slices.Contains(args, "-m") ||
		!slices.Equal(args[len(args)-4:], []string{"resume", walkThread, "--", "p"}) {
		t.Errorf("a later turn: %q", args)
	}
}

// The launcher is the one place a shell parses anything; pin it.
func TestWalkLauncher(t *testing.T) {
	want := `unset CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN ` +
		`CLAUDE_CODE_SSE_PORT CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_EXECPATH CLAUDE_CODE_SESSION_ATTENDED CLAUDE_PID CLAUDE_EFFORT ` +
		`GIT_OPTIONAL_LOCKS; exec "$@"`
	wt := newWalkthroughs(serverWith(&config{LoginShell: "/bin/sh"}))
	if want := []string{"/bin/sh", "-lic", want, "sh"}; !reflect.DeepEqual(wt.launch, want) {
		t.Errorf("launch = %q", wt.launch)
	}
	if !slices.Contains(wt.env, noAutoUpdate) || slices.ContainsFunc(wt.env, func(kv string) bool { return strings.HasPrefix(kv, "CLAUDECODE=") }) {
		t.Errorf("env = %q", wt.env)
	}
	if got := (&config{}).walkthroughCmd(); !reflect.DeepEqual(got, []string{"claude"}) {
		t.Errorf("default walkthroughCmd = %q", got)
	}
	got := (&config{WalkthroughCmd: []string{"~/bin/fake-claude", "--x"}}).walkthroughCmd()
	if want := []string{filepath.Join(os.Getenv("HOME"), "bin", "fake-claude"), "--x"}; !reflect.DeepEqual(got, want) {
		t.Errorf("walkthroughCmd = %q, want %q", got, want)
	}
}

// Steps that fail the check go back to claude once, in the same conversation.
func TestWalkthrough_FixesInvalidStepsOnce(t *testing.T) {
	e := newWalkEnv(t, "WT_GENERATE=generate-invalid")
	events := e.generate()
	done := eventsOf(events, "done")[0]
	if !reflect.DeepEqual(done.Tour.Steps, walkSteps) {
		t.Errorf("steps = %+v", done.Tour.Steps)
	}
	calls := e.calls()
	if len(calls) != 2 {
		t.Fatalf("claude ran %d times, want 2", len(calls))
	}
	if got := argAfter(calls[1], "--resume"); got != e.sessionID {
		t.Errorf("the fix resumed %q, want %q", got, e.sessionID)
	}
	fix := argAfter(calls[1], "--")
	for _, s := range []string{"The walkthrough JSON has problems:\n- step 2 (shout): lines \"5-40\" out of range, util.go has 8 lines\n",
		"- step 3 (main): cannot read " + filepath.Join(e.root, "missing.go")} {
		if !strings.Contains(fix, s) {
			t.Errorf("fix prompt lacks %q:\n%s", s, fix)
		}
	}
	if !slices.ContainsFunc(statusesOf(events), func(s string) bool { return strings.HasPrefix(s, "Asking Claude to fix: step 2 (shout)") }) {
		t.Errorf("statuses = %q", statusesOf(events))
	}
	if _, cur := e.current(); cur.SessionID != e.sessionID || len(cur.Tour.Steps) != 3 || cur.Dropped != nil {
		t.Errorf("current = %+v", cur)
	}
}

// Steps still failing after the fix are dropped, and the walkthrough tells which; a walkthrough with
// none left fails.
func TestWalkthrough_DropsStepsStillInvalid(t *testing.T) {
	e := newWalkEnv(t, "WT_GENERATE=generate-invalid", "WT_FIX=fix-invalid")
	events := e.generate()
	if done := eventsOf(events, "done")[0]; !reflect.DeepEqual(done.Tour.Steps, walkSteps[:2]) {
		t.Errorf("steps = %+v", done.Tour.Steps)
	}
	problem := "step 3 (main): cannot read " + filepath.Join(e.root, "missing.go")
	if want := "Dropped " + problem; !slices.Contains(statusesOf(events), want) {
		t.Errorf("statuses = %q, want %q", statusesOf(events), want)
	}
	if _, cur := e.current(); !slices.Equal(cur.Dropped, []string{problem}) || len(cur.Tour.Steps) != 2 {
		t.Errorf("current: dropped %q, %d steps", cur.Dropped, len(cur.Tour.Steps))
	}

	e = newWalkEnv(t, "WT_GENERATE=generate-invalid", "WT_FIX=generate-invalid")
	writeFile(t, filepath.Join(e.root, "main.go"), "package main\n") // every step fails now
	writeFile(t, filepath.Join(e.root, "util.go"), "package main\n")
	done := eventsOf(e.events(e.start(false), ""), "done")[0]
	if done.OK == nil || *done.OK || !strings.Contains(done.Error, "no step of the walkthrough is valid") {
		t.Errorf("done = %+v", done)
	}
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Errorf("a failed generation left a walkthrough: code %d", code)
	}
}

// A question continues the walkthrough's conversation, its answer streaming in.
func TestWalkthrough_AskStreamsAnswer(t *testing.T) {
	e := newWalkEnv(t)
	e.generate()
	moved := "6ba7b810-9dad-41d1-80b4-00c04fd430c8"
	e.wt.env = append(e.wt.env, "WT_NEW_SESSION="+moved) // claude continues under a new id
	rec := e.post("ask", map[string]any{"project": "proj", "question": "Where is shout called?",
		"step": map[string]any{"index": 1, "title": "shout", "file": "util.go", "lines": "5-8"}})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	ref := decode[map[string]string](t, rec)
	if ref["kind"] != walkAsk {
		t.Errorf("ask answered %v", ref)
	}
	events := e.events(ref["job"], "")
	done := events[len(events)-1].ev
	if done.OK == nil || !*done.OK || done.Answer != walkAnswer || done.Tour != nil {
		t.Fatalf("done = %+v", done)
	}
	if got := textOf(events); got != walkAnswer {
		t.Errorf("streamed %q", got)
	}
	if tools := eventsOf(events, "tool"); len(tools) != 1 || tools[0].Name != "Bash" || tools[0].Detail != "git log --oneline -3" {
		t.Errorf("tools = %+v", tools)
	}
	if want := []string{"Starting Claude", "Claude is thinking"}; !reflect.DeepEqual(statusesOf(events), want) {
		t.Errorf("statuses = %q", statusesOf(events))
	}
	args := e.calls()[1]
	if got := argAfter(args, "--resume"); got != e.sessionID {
		t.Errorf("the question resumed %q, want %q", got, e.sessionID)
	}
	if prompt := argAfter(args, "--"); !strings.HasPrefix(prompt, "The reviewer asks about the walkthrough, looking at step 2 \"shout\" (util.go:5-8):\n\nWhere is shout called?\n\n") {
		t.Errorf("prompt = %q", prompt)
	}
	if _, cur := e.current(); cur.SessionID != moved {
		t.Errorf("sessionId = %q after claude moved the conversation to %q", cur.SessionID, moved)
	}
}

func TestWalkthrough_AskNeedsAConversationAndAQuestion(t *testing.T) {
	e := newWalkEnv(t)
	rec := e.post("ask", map[string]any{"project": "proj", "question": "Why?"})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "generate the walkthrough first") {
		t.Errorf("ask without a walkthrough: code %d, %s", rec.Code, rec.Body)
	}
	e.generate()
	for _, body := range []map[string]any{
		{"project": "proj", "question": "  "},
		{"project": "proj", "question": strings.Repeat("x", walkMaxQuestion+1)},
		{"project": "nope", "question": "Why?"},
	} {
		if rec := e.post("ask", body); rec.Code != http.StatusBadRequest {
			t.Errorf("ask %v: code %d, %s", body, rec.Code, rec.Body)
		}
	}
	if n := len(e.calls()); n != 1 {
		t.Errorf("claude ran %d times, want 1", n)
	}
}

// One generation runs per project at a time; asking for another attaches to it.
func TestWalkthrough_SingleFlightPerProject(t *testing.T) {
	e := newWalkEnv(t)
	e.makeGate()
	job := e.start(false)
	for _, force := range []bool{false, true} {
		rec := e.post("generate", map[string]any{"project": "proj", "force": force})
		if ref := decode[map[string]string](t, rec); rec.Code != http.StatusConflict || ref["job"] != job || ref["kind"] != walkGenerate {
			t.Errorf("second generation (force %v): code %d, %v", force, rec.Code, ref)
		}
	}
	if !eventually(5*time.Second, func() bool { return len(e.calls()) == 1 }) {
		t.Fatal("claude did not start")
	}
	e.release()
	e.events(job, "")
	next := e.start(true)
	if next == job {
		t.Error("a new generation reused the finished job")
	}
	if done := eventsOf(e.events(next, ""), "done")[0]; done.OK == nil || !*done.OK {
		t.Errorf("the next generation: %+v", done)
	}
}

// Cancelling stops claude's whole process group and records nothing.
func TestWalkthrough_Cancel(t *testing.T) {
	e := newWalkEnv(t)
	e.makeGate()
	job := e.start(false)
	var pid int
	if !eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(e.pids)
		pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		return pid > 0
	}) {
		t.Fatal("claude did not start")
	}
	if rec := e.post("cancel", map[string]any{"job": job}); rec.Code != http.StatusOK {
		t.Fatalf("cancel: code %d, %s", rec.Code, rec.Body)
	}
	done := eventsOf(e.events(job, ""), "done")[0]
	if done.OK == nil || *done.OK || done.Error != "cancelled" {
		t.Errorf("done = %+v", done)
	}
	if !eventually(5*time.Second, func() bool { return errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) }) {
		t.Errorf("claude (pid %d) still runs", pid)
	}
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Errorf("a cancelled generation left a walkthrough: code %d", code)
	}
	if rec := e.post("cancel", map[string]any{"job": "nope"}); rec.Code != http.StatusNotFound {
		t.Errorf("cancel of an unknown job: code %d", rec.Code)
	}
	if rec := e.post("cancel", map[string]any{"job": job}); rec.Code != http.StatusOK {
		t.Errorf("cancel of a finished job: code %d", rec.Code)
	}
}

// Workbench stopping ends a generation's claude, which runs in a process group of its own, before
// Workbench is gone; a generation started after that runs nothing.
func TestWalkthrough_StopsWithWorkbench(t *testing.T) {
	e := newWalkEnv(t)
	e.makeGate()
	job := e.start(false)
	var pid int
	if !eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(e.pids)
		pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		return pid > 0
	}) {
		t.Fatal("claude did not start")
	}
	e.wt.stop(time.Now().Add(10 * time.Second))
	if done := eventsOf(e.events(job, ""), "done")[0]; done.OK == nil || *done.OK || done.Error != "cancelled" {
		t.Errorf("done = %+v", done)
	}
	if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Errorf("claude (pid %d) outlived Workbench: %v", pid, err)
	}
	if err := os.Remove(e.pids); err != nil {
		t.Fatal(err)
	}
	if done := eventsOf(e.events(e.start(true), ""), "done")[0]; done.OK == nil || *done.OK || done.Error != "cancelled" {
		t.Errorf("a generation while Workbench stops: %+v", done)
	}
	if _, err := os.Stat(e.pids); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("claude started while Workbench stops: %v", err)
	}
}

func TestWalkthrough_Timeout(t *testing.T) {
	e := newWalkEnv(t)
	e.makeGate()
	e.wt.generateTimeout = 300 * time.Millisecond
	done := eventsOf(e.events(e.start(false), ""), "done")[0]
	if done.OK == nil || *done.OK || done.Error != "claude did not finish within 300ms" {
		t.Errorf("done = %+v", done)
	}
}

func TestWalkthrough_ClaudeFailures(t *testing.T) {
	for stream, want := range map[string]string{
		"error": "claude failed: API Error: 529 Overloaded",
		"crash": "claude ended without an answer (exit status 3): [oh-my-zsh] The github plugin is deprecated. / error: unknown option --frobnicate",
	} {
		e := newWalkEnv(t, "WT_GENERATE="+stream)
		done := eventsOf(e.events(e.start(false), ""), "done")[0]
		if done.OK == nil || *done.OK || done.Error != want {
			t.Errorf("%s: done = %+v, want error %q", stream, done, want)
		}
	}
}

// A generation runs with the agent, model and effort asked for, which the walkthrough records and the
// questions about it keep; the defaults leave both flags out, and bad settings start nothing.
func TestWalkthrough_Settings(t *testing.T) {
	e := newWalkEnv(t)
	rec := e.post("generate", map[string]any{"project": "proj", "agent": "Claude", "model": " claude-opus-5-5 ", "effort": "HIGH"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	if done := eventsOf(e.events(decode[map[string]string](t, rec)["job"], ""), "done")[0]; done.OK == nil || !*done.OK {
		t.Fatalf("done = %+v", done)
	}
	if args := e.calls()[0]; argAfter(args, "--model") != "claude-opus-5-5" || argAfter(args, "--effort") != "high" {
		t.Errorf("claude ran %q", args)
	}
	_, cur := e.current()
	if cur.Agent != agentClaude || cur.Model != "claude-opus-5-5" || cur.Effort != "high" {
		t.Errorf("current = %+v", cur)
	}
	rec = e.post("ask", map[string]any{"project": "proj", "question": "Why?"})
	e.events(decode[map[string]string](t, rec)["job"], "")
	if args := e.calls()[1]; argAfter(args, "--resume") != cur.SessionID || argAfter(args, "--model") != "claude-opus-5-5" || argAfter(args, "--effort") != "high" {
		t.Errorf("the question ran %q", args)
	}
	e.events(e.start(true), "")
	if args := e.calls()[2]; slices.Contains(args, "--model") || slices.Contains(args, "--effort") {
		t.Errorf("the defaults ran %q", args)
	}
	if _, cur := e.current(); cur.Agent != agentClaude || cur.Model != "" || cur.Effort != "" {
		t.Errorf("current = %+v", cur)
	}
	for _, body := range []map[string]any{
		{"project": "proj", "agent": "gemini"},
		{"project": "proj", "model": "opus; rm -rf ~"},
		{"project": "proj", "model": "--dangerously-skip-permissions"},
		{"project": "proj", "effort": "ultra"},
		{"project": "proj", "agent": "codex", "effort": "minimal"},
	} {
		if rec := e.post("generate", body); rec.Code != http.StatusBadRequest {
			t.Errorf("generate %v: code %d, %s", body, rec.Code, rec.Body)
		}
	}
	if n := len(e.calls()); n != 3 {
		t.Errorf("ran %d times, want 3", n)
	}
}

// Codex writes a walkthrough as claude does: codex exec in its read-only sandbox, the walkthrough
// read from its last message, checked, fixed in its thread and asked about there.
func TestWalkthrough_Codex(t *testing.T) {
	e := newWalkEnv(t, "WT_GENERATE=codex-invalid")
	rec := e.post("generate", map[string]any{"project": "proj", "agent": "codex", "model": "gpt-6-astra", "effort": "xhigh"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	events := e.events(decode[map[string]string](t, rec)["job"], "")
	done := events[len(events)-1].ev
	if done.OK == nil || !*done.OK || done.Tour.Title != "Greeting and shouting" || !reflect.DeepEqual(done.Tour.Steps, walkSteps) {
		t.Fatalf("done = %+v", done)
	}
	for _, s := range []string{"Starting Codex", "Codex is reading the changes", "Reading the diff",
		`Asking Codex to fix: step 2 (shout): lines "5-40" out of range, util.go has 8 lines`, "Codex is fixing the walkthrough", "Saved the walkthrough"} {
		if !slices.Contains(statusesOf(events), s) {
			t.Errorf("statuses %q lack %q", statusesOf(events), s)
		}
	}
	if tools := eventsOf(events, "tool"); len(tools) == 0 || tools[0].Name != "Read" || tools[0].Detail != "main.go" {
		t.Errorf("tools = %+v", tools)
	}
	calls := e.calls()
	if len(calls) != 2 {
		t.Fatalf("codex ran %d times, want 2", len(calls))
	}
	args := calls[0]
	if args[0] != "cwd="+e.root || !slices.Equal(args[1:8], []string{"exec", "--json", "-s", "read-only", "-C", e.root, "--skip-git-repo-check"}) ||
		argAfter(args, "-m") != "gpt-6-astra" || !slices.Contains(args, `model_reasoning_effort="xhigh"`) ||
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
	if rules != walkSystemPrompt {
		t.Errorf("developer instructions %q", rules)
	}
	if prompt := argAfter(args, "--"); !strings.Contains(prompt, "- main.go (modified)") || !strings.Contains(prompt, "- util.go (new, not in git yet)") {
		t.Errorf("prompt = %q", prompt)
	}
	fix := calls[1]
	if i := slices.Index(fix, "resume"); i < 0 || fix[i+1] != walkThread || argAfter(fix, "-m") != "gpt-6-astra" ||
		!strings.HasPrefix(argAfter(fix, "--"), "The walkthrough JSON has problems") {
		t.Errorf("the fix ran %q", fix)
	}
	_, cur := e.current()
	if cur.Agent != agentCodex || cur.Model != "gpt-6-astra" || cur.Effort != "xhigh" || cur.SessionID != walkThread || cur.Stale {
		t.Fatalf("current = %+v", cur)
	}

	rec = e.post("ask", map[string]any{"project": "proj", "question": "Where is shout called?"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	events = e.events(decode[map[string]string](t, rec)["job"], "")
	if done := events[len(events)-1].ev; done.OK == nil || !*done.OK || done.Answer != walkAnswer {
		t.Errorf("done = %+v", done)
	}
	if want := []string{"Starting Codex", "Codex is thinking"}; !reflect.DeepEqual(statusesOf(events), want) {
		t.Errorf("statuses = %q", statusesOf(events))
	}
	ask := e.calls()[2]
	if i := slices.Index(ask, "resume"); i < 0 || ask[i+1] != walkThread || argAfter(ask, "-m") != "gpt-6-astra" ||
		!slices.Contains(ask, `model_reasoning_effort="xhigh"`) {
		t.Errorf("the question ran %q", ask)
	}

	// codex does not run while its MCP servers cannot be listed
	e.wt.env = append(e.wt.env, "WT_MCP_FAIL=1")
	rec = e.post("generate", map[string]any{"project": "proj", "agent": "codex", "force": true})
	done = eventsOf(e.events(decode[map[string]string](t, rec)["job"], ""), "done")[0]
	if done.OK == nil || *done.OK || !strings.Contains(done.Error, "codex mcp list failed") || !strings.Contains(done.Error, "MCP servers cannot be turned off") ||
		len(e.calls()) != 3 {
		t.Errorf("done = %+v, %d runs", done, len(e.calls()))
	}
}

// A generation cut off at its time limit can be finished: its conversation resumed with its model
// and effort and asked for the walkthrough now, which is checked and saved as a generation's.
func TestWalkthrough_FinishNow(t *testing.T) {
	e := newWalkEnv(t)
	e.makeGate()
	e.wt.generateTimeout = 300 * time.Millisecond
	rec := e.post("generate", map[string]any{"project": "proj", "model": "claude-fable-5-1", "effort": "max"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	done := eventsOf(e.events(decode[map[string]string](t, rec)["job"], ""), "done")[0]
	if done.OK == nil || *done.OK || done.Error != "claude did not finish within 300ms" || !done.Finishable {
		t.Fatalf("done = %+v", done)
	}
	if err := os.Remove(e.gate); err != nil {
		t.Fatal(err)
	}
	session := argAfter(e.calls()[0], "--session-id")
	rec = e.post("finish", map[string]any{"project": "proj"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("finish: code %d, %s", rec.Code, rec.Body)
	}
	ref := decode[map[string]string](t, rec)
	if ref["kind"] != walkGenerate {
		t.Errorf("finish answered %v", ref)
	}
	events := e.events(ref["job"], "")
	done = events[len(events)-1].ev
	if done.OK == nil || !*done.OK || !reflect.DeepEqual(done.Tour.Steps, walkSteps) {
		t.Fatalf("done = %+v", done)
	}
	if want := []string{"Asking Claude to finish from what it read", "Starting Claude", "Claude is writing the walkthrough", "Checking the walkthrough",
		"Saved the walkthrough"}; !reflect.DeepEqual(statusesOf(events), want) {
		t.Errorf("statuses = %q", statusesOf(events))
	}
	args := e.calls()[1]
	if argAfter(args, "--resume") != session || argAfter(args, "--model") != "claude-fable-5-1" || argAfter(args, "--effort") != "max" ||
		argAfter(args, "--") != walkFinishPrompt {
		t.Errorf("the finish ran %q", args)
	}
	if _, cur := e.current(); cur.SessionID != session || cur.Model != "claude-fable-5-1" || cur.Effort != "max" || cur.Stale {
		t.Errorf("current = %+v", cur)
	}
	if rec := e.post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "ran out of time") {
		t.Errorf("a second finish: code %d, %s", rec.Code, rec.Body)
	}
}

// A finish that fails can be tried again, unless claude lost the conversation; one cut off again can
// be finished again; a new generation leaves nothing to finish; and Codex's finish resumes its thread.
func TestWalkthrough_FinishFailures(t *testing.T) {
	e := newWalkEnv(t)
	if rec := e.post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict {
		t.Errorf("finish before any run: code %d", rec.Code)
	}
	env := e.wt.env
	cutOff := func(body map[string]any) {
		t.Helper()
		e.wt.env = env
		e.makeGate()
		e.wt.generateTimeout = 300 * time.Millisecond
		rec := e.post("generate", body)
		if done := eventsOf(e.events(decode[map[string]string](t, rec)["job"], ""), "done")[0]; !done.Finishable {
			t.Fatalf("a run cut off: %+v", done)
		}
		if err := os.Remove(e.gate); err != nil {
			t.Fatal(err)
		}
	}
	finish := func(extra ...string) walkEvent {
		t.Helper()
		e.wt.env = slices.Concat(env, extra)
		rec := e.post("finish", map[string]any{"project": "proj"})
		if rec.Code != http.StatusAccepted {
			t.Fatalf("finish: code %d, %s", rec.Code, rec.Body)
		}
		return eventsOf(e.events(decode[map[string]string](t, rec)["job"], ""), "done")[0]
	}
	cutOff(map[string]any{"project": "proj"})
	if d := finish("WT_FINISH=error"); d.OK == nil || *d.OK || d.Error != "claude failed: API Error: 529 Overloaded" || !d.Finishable {
		t.Errorf("a failed finish: %+v", d)
	}
	e.makeGate()
	e.wt.finishTimeout = 300 * time.Millisecond
	if d := finish("WT_FINISH=generate"); d.Error != "claude did not finish within 300ms" || !d.Finishable {
		t.Errorf("a finish cut off: %+v", d)
	}
	if err := os.Remove(e.gate); err != nil {
		t.Fatal(err)
	}
	if d := finish("WT_NO_CONVERSATION=1"); !strings.Contains(d.Error, "No conversation found") || d.Finishable {
		t.Errorf("a finish of a conversation claude lost: %+v", d)
	}
	if rec := e.post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict {
		t.Errorf("finish after the conversation was lost: code %d", rec.Code)
	}

	cutOff(map[string]any{"project": "proj"})
	e.wt.generateTimeout = time.Minute
	e.events(e.start(true), "")
	if rec := e.post("finish", map[string]any{"project": "proj"}); rec.Code != http.StatusConflict {
		t.Errorf("finish after a new generation: code %d", rec.Code)
	}

	cutOff(map[string]any{"project": "proj", "agent": "codex", "effort": "low", "force": true})
	runs := len(e.calls())
	if d := finish(); d.OK == nil || !*d.OK {
		t.Fatalf("Codex's finish: %+v", d)
	}
	args := e.calls()[runs]
	if i := slices.Index(args, "resume"); i < 0 || args[i+1] != walkThread || argAfter(args, "--") != walkFinishPrompt ||
		!slices.Contains(args, `model_reasoning_effort="low"`) {
		t.Errorf("Codex's finish ran %q", args)
	}
	if _, cur := e.current(); cur.Agent != agentCodex || cur.SessionID != walkThread || cur.Effort != "low" {
		t.Errorf("current = %+v", cur)
	}
}

// walkthrough_timeout is a duration from 2m to 60m, 20m when unset; anything else keeps Workbench
// from starting.
func TestWalkthroughTimeoutConfig(t *testing.T) {
	for in, want := range map[string]time.Duration{"": 20 * time.Minute, "2m": 2 * time.Minute, "45m": 45 * time.Minute, "1h": time.Hour} {
		if got, err := parseWalkthroughTimeout(in); err != nil || got != want {
			t.Errorf("parseWalkthroughTimeout(%q) = %v, %v; want %v", in, got, err, want)
		}
		if got := (&config{WalkthroughTimeout: in}).walkthroughTimeout(); got != want {
			t.Errorf("walkthroughTimeout(%q) = %v, want %v", in, got, want)
		}
	}
	for _, in := range []string{"90s", "61m", "2h", "-5m", "0", "20", "twenty"} {
		if _, err := parseWalkthroughTimeout(in); err == nil || !strings.Contains(err.Error(), "walkthrough_timeout") {
			t.Errorf("parseWalkthroughTimeout(%q) took it: %v", in, err)
		}
	}
	path := filepath.Join(t.TempDir(), "config.json")
	writeFile(t, path, `{"password": "p", "secret": "s", "walkthrough_timeout": "90s"}`)
	if _, err := loadConfig(path); err == nil || !strings.Contains(err.Error(), `walkthrough_timeout "90s" is not between 2m and 60m`) {
		t.Errorf("loadConfig with 90s: %v", err)
	}
	writeFile(t, path, `{"password": "p", "secret": "s", "walkthrough_timeout": "30m"}`)
	cfg, err := loadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if wt := newWalkthroughs(serverWith(cfg)); wt.generateTimeout != 30*time.Minute || wt.finishTimeout != walkFinishTimeout || wt.turnTimeout != walkTurnTimeout {
		t.Errorf("timeouts %v, %v, %v", wt.generateTimeout, wt.finishTimeout, wt.turnTimeout)
	}
}

// A walkthrough goes stale when the change set moves on, not when the changes are committed.
func TestWalkthrough_StaleAfterChangesMove(t *testing.T) {
	e := newWalkEnv(t)
	e.generate()
	_, before := e.current()
	git(t, e.root, "add", "-A")
	git(t, e.root, "commit", "-q", "-m", "greet and shout")
	if _, cur := e.current(); cur.Stale || cur.Fingerprint != before.Fingerprint {
		t.Fatalf("stale after a commit: %+v", cur)
	}
	writeFile(t, filepath.Join(e.root, "util.go"), walkUtil+"\n// whisper is next.\n")
	if _, cur := e.current(); !cur.Stale || cur.Fingerprint != before.Fingerprint {
		t.Fatalf("not stale after an edit: %+v", cur)
	}
	rec := e.post("generate", map[string]any{"project": "proj"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate with a stale walkthrough: code %d, %s", rec.Code, rec.Body)
	}
	e.events(decode[map[string]string](t, rec)["job"], "")
	if _, cur := e.current(); cur.Stale || cur.Fingerprint == before.Fingerprint {
		t.Errorf("after regenerating: %+v", cur)
	}
}

// A late subscriber gets the events so far; a reconnecting one only those it missed, and 204 once
// it has seen done.
func TestWalkthrough_ReplayForLateSubscribers(t *testing.T) {
	e := newWalkEnv(t)
	all := e.generate()
	if replay := e.events(e.wt.lastJob(t), ""); !reflect.DeepEqual(replay, all) {
		t.Errorf("replay differs:\n%+v\n%+v", replay, all)
	}
	if rest := e.events(e.wt.lastJob(t), "3"); !reflect.DeepEqual(rest, all[3:]) {
		t.Errorf("after id 3: %+v", rest)
	}
	for _, last := range []string{strconv.Itoa(len(all)), "999"} {
		req := httptest.NewRequest("GET", "/api/walkthrough/events?job="+e.wt.lastJob(t), nil)
		req.Header.Set("Last-Event-ID", last)
		rec := httptest.NewRecorder()
		e.mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Errorf("Last-Event-ID %s: code %d", last, rec.Code)
		}
	}
	if rec := call(t, e.mux, "GET", "/api/walkthrough/events?job=nope", nil); rec.Code != http.StatusNotFound {
		t.Errorf("unknown job: code %d", rec.Code)
	}
}

// lastJob is the id of the job that started last.
func (wt *walkthroughs) lastJob(t *testing.T) string {
	t.Helper()
	wt.mu.Lock()
	defer wt.mu.Unlock()
	if len(wt.jobs) != 1 {
		t.Fatalf("%d jobs, want 1", len(wt.jobs))
	}
	for id := range wt.jobs {
		return id
	}
	return ""
}

func TestWalkthrough_FinishedJobsExpire(t *testing.T) {
	e := newWalkEnv(t)
	e.wt.keep = 50 * time.Millisecond
	job := e.start(false)
	e.events(job, "")
	if !eventually(5*time.Second, func() bool { return e.wt.job(job) == nil }) {
		t.Error("the finished job was kept")
	}
}

// A record for another directory under the same project id is no walkthrough of this one.
func TestWalkthrough_RecordOfAnotherDirectory(t *testing.T) {
	e := newWalkEnv(t)
	e.generate()
	m, err := loadWalkMeta(e.cfg, "proj", e.root, walkTarget{})
	if err != nil {
		t.Fatal(err)
	}
	m.Path = filepath.Join(e.dir, "elsewhere")
	if err := saveWalkMeta(e.cfg, m); err != nil {
		t.Fatal(err)
	}
	if code, _ := e.current(); code != http.StatusNoContent {
		t.Errorf("current: code %d", code)
	}
	if _, err := walkMetaPath(e.cfg, "../x", e.root, walkTarget{}); err == nil {
		t.Error("a project id with a slash names a record")
	}
	for _, target := range []walkTarget{{Mode: walkModeCode, Conversation: "../c", Answer: "0000000b"}, {Mode: walkModeCode, Conversation: "c", Answer: ""},
		{Mode: walkModeCode, Conversation: "c", Answer: "a/b"}} {
		if _, err := walkMetaPath(e.cfg, "proj", e.root, target); err == nil {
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
	e := newWalkEnv(t)
	if !gate {
		e.cfg.tools = &toolsFound{}
	}
	e.cfg.SpacesDir = e.dir
	pr := filepath.Join(e.dir, "pr-proj-7")
	writeFile(t, filepath.Join(pr, "main.go"), walkMainBase)
	git(t, pr, "init", "-q", "-b", "main")
	git(t, pr, "add", "-A")
	git(t, pr, "commit", "-q", "-m", "init")
	writeFile(t, filepath.Join(pr, "main.go"), walkMainNew)
	writeFile(t, filepath.Join(pr, "util.go"), walkUtil)
	writeFile(t, filepath.Join(pr, askspaceMarker), `{"kind": "pr", "url": "https://github.com/acme/proj/pull/7", "trees": [], "created": "2026-10-19T13:30:00Z"}`)
	p := newProject(&projectConfig{ID: "pr-proj-7", Name: "pr-proj-7", Path: pr}, e.wt.s)
	e.wt.s.projects["pr-proj-7"] = p
	t.Cleanup(p.stop)

	for _, step := range []struct {
		route string
		body  map[string]any
	}{
		{"generate", map[string]any{"project": "pr-proj-7"}},
		{"ask", map[string]any{"project": "pr-proj-7", "question": "Where is shout called?"}},
	} {
		rec := e.post(step.route, step.body)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("%s: code %d, %s", step.route, rec.Code, rec.Body)
		}
		if events := e.events(decode[map[string]string](t, rec)["job"], ""); eventsOf(events, "done")[0].OK == nil {
			t.Fatalf("%s failed: %+v", step.route, eventsOf(events, "done")[0])
		}
	}
	e.generate()

	turns := map[string]int{}
	reads := agentGateRules(e.cfg)
	if (len(reads) > 0) != gate {
		t.Fatalf("the gate's rules %q", reads)
	}
	for _, c := range e.calls() {
		cwd, tools, allowed := strings.TrimPrefix(c[0], "cwd="), argAfter(c, "--tools"), valuesAfter(c, "--allowedTools")
		git := slices.ContainsFunc(allowed, func(a string) bool { return strings.HasPrefix(a, "Bash(git ") })
		turns[cwd]++
		if want := cwd != pr; git != want || (tools == "Read,Grep,Glob,Bash") != (want || gate) || !slices.Contains(c, "--restricted") {
			t.Errorf("a turn in %s has --tools %q and git rules %v: %q", cwd, tools, git, c)
		}
		if cwd == pr && !slices.Equal(allowed, slices.Concat(walkPRAllowed, reads)) {
			t.Errorf("a PR space's turn allowed %q", allowed)
		}
	}
	if turns[pr] != 2 || turns[e.root] != 1 {
		t.Errorf("turns by directory: %v", turns)
	}
}

func TestWalkthrough_UnknownProject(t *testing.T) {
	e := newWalkEnv(t)
	for _, rec := range []*httptest.ResponseRecorder{
		e.post("generate", map[string]any{"project": "nope"}),
		call(t, e.mux, "GET", "/api/walkthrough/current?project=nope", nil),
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
		registerWalkthroughs(serverWith(&config{Listen: tc.listen, AllowRemoteTerminals: tc.allow}), mux)
		for _, route := range walkthroughRoutes {
			method, path, _ := strings.Cut(route, " ")
			if _, pattern := mux.Handler(httptest.NewRequest(method, path, nil)); (pattern == route) != tc.want {
				t.Errorf("listen %q, allow_remote_terminals %v: %s registered = %v", tc.listen, tc.allow, route, pattern == route)
			}
		}
	}
}

func TestWalkthroughRoutes_RefuseCrossOriginPosts(t *testing.T) {
	e := newWalkEnv(t)
	req := httptest.NewRequest("POST", "/api/walkthrough/generate?project=proj", nil)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden || len(e.calls()) != 0 {
		t.Errorf("code %d, %d claude runs", rec.Code, len(e.calls()))
	}
}

// Form values work as well as a JSON body.
func TestReadWalkRequest_FormValues(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/walkthrough/generate?project=p&force=1&question=why&job=j", nil)
	got, err := readWalkRequest(req)
	if err != nil || !reflect.DeepEqual(got, walkRequest{Project: "p", Force: true, Question: "why", Job: "j"}) {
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

// streamOf feeds lines to a walkStream and returns the job's events.
func streamOf(t *testing.T, root string, lines ...string) (*walkStream, []walkEvent) {
	t.Helper()
	j := &walkJob{changed: make(chan struct{})}
	st := &walkStream{job: j, root: root, started: "up", sessionID: "asked", deltas: map[string]bool{}, tools: map[string]bool{}}
	w := &lineWriter{line: st.line}
	for _, l := range lines {
		_, _ = w.Write([]byte(l))
	}
	w.flush()
	var events []walkEvent
	for _, data := range j.events {
		var ev walkEvent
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
	want := []walkEvent{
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
	if st.sessionID != "s-1" || st.result == nil || st.result.SessionID != "s-2" || st.result.Result != "Hello\n\nDone." {
		t.Errorf("session %q, result %+v", st.sessionID, st.result)
	}
}

// The result line tells what the run cost, how long it took and its turns; a field of an
// unexpected type leaves the others read.
func TestWalkStream_CostFields(t *testing.T) {
	st, _ := streamOf(t, "/w", `{"type":"result","subtype":"success","is_error":false,"duration_ms":5400,"num_turns":3,"result":"Done.","session_id":"s-1","total_cost_usd":0.04}`+"\n")
	if r := st.result; r == nil || r.TotalCostUSD != 0.04 || r.DurationMs != 5400 || r.NumTurns != 3 || r.Result != "Done." {
		t.Errorf("result %+v", st.result)
	}
	st, _ = streamOf(t, "/w", `{"type":"result","subtype":"success","duration_ms":"soon","num_turns":2,"result":"Done.","total_cost_usd":0.5}`+"\n")
	if r := st.result; r == nil || r.DurationMs != 0 || r.NumTurns != 2 || r.TotalCostUSD != 0.5 || r.Result != "Done." {
		t.Errorf("a result with a duration of another type: %+v", st.result)
	}
}

// A search's tool event has its pattern as detail, with its path from the workspace root (none for
// the root itself) and its glob beside it.
func TestToolEvent(t *testing.T) {
	for _, tc := range []struct {
		name, input string
		want        walkEvent
	}{
		{"Read", `{"file_path":"/w/a/b.go","limit":20}`, walkEvent{Detail: "a/b.go"}},
		{"Bash", `{"command":"git -C /w diff --stat"}`, walkEvent{Detail: "git -C /w diff --stat"}},
		{"Grep", `{"pattern":"handleRequest","path":"/w","glob":"*.md"}`, walkEvent{Detail: "handleRequest", Glob: "*.md"}},
		{"Grep", `{"pattern":"TODO","path":"/w/worker/server/","glob":"*.go"}`, walkEvent{Detail: "TODO", Path: "worker/server", Glob: "*.go"}},
		{"Grep", `{"pattern":"x+","path":"/elsewhere"}`, walkEvent{Detail: "x+", Path: "/elsewhere"}},
		{"Grep", `{"pattern":"y","path":"./worker"}`, walkEvent{Detail: "y", Path: "worker"}},
		{"Grep", `{"pattern":"z","path":"."}`, walkEvent{Detail: "z"}},
		{"Glob", `{"pattern":"**/*.go","path":"/w/a"}`, walkEvent{Detail: "**/*.go", Path: "a"}},
		{"Glob", `{"pattern":"*.md"}`, walkEvent{Detail: "*.md"}},
		{"Skill", `{"skill":"acme-observability:logs","args":"502s on api"}`, walkEvent{Detail: "acme-observability:logs"}},
		{"Skill", `{"command":"acme-standards:styleguide"}`, walkEvent{Detail: "acme-standards:styleguide"}},
		{"Skill", `{}`, walkEvent{}},
		{"mcp__plugin_acme-observability_logs__search", `{"index":"logs-*","query":"error 502 api","size":50}`, walkEvent{Detail: "error 502 api"}},
		{"mcp__tracker__get_issue", `{"key":"PROJ-123","fields":["summary"]}`, walkEvent{Detail: "PROJ-123"}},
		// an MCP tool's path and glob are what it asks, not where a search of the workspace looked
		{"mcp__files__find", `{"glob":"*.go","path":"/w/worker"}`, walkEvent{Detail: "/w/worker"}},
		{"mcp__plugin_acme-observability_logs-stage__search", `{"query":"` + strings.Repeat("é", snippetLen+5) + `"}`, walkEvent{Detail: strings.Repeat("é", snippetLen) + "…"}},
		{"mcp__plugin_acme-observability_logs__status", `{}`, walkEvent{}},
	} {
		tc.want.Type, tc.want.Name = "tool", tc.name
		if got := toolEvent("/w", tc.name, json.RawMessage(tc.input)); got != tc.want {
			t.Errorf("toolEvent(%s, %s) = %+v, want %+v", tc.name, tc.input, got, tc.want)
		}
	}
}

// An MCP call's detail is its input's most telling field, else its first short string or number.
func TestMCPDetail(t *testing.T) {
	long := strings.Repeat("é", mcpShort+1)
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
		if got := mcpDetail(json.RawMessage(tc.input)); got != tc.want {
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
	want := []walkEvent{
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
	w := &lineWriter{line: func(b []byte) { lines = append(lines, string(b)) }}
	for _, s := range []string{"ab", "c\nd", "e\n\nf"} {
		_, _ = w.Write([]byte(s))
	}
	w.flush()
	if want := []string{"abc", "de", "", "f"}; !reflect.DeepEqual(lines, want) {
		t.Errorf("lines = %q", lines)
	}
}

func TestTailWriter(t *testing.T) {
	var tw tailWriter
	_, _ = tw.Write([]byte(strings.Repeat("x\n", walkStderrTail)))
	_, _ = tw.Write([]byte("\x1b[31mone\x1b[0m\ntwo\n\x1b]0;title\x07three\n\n"))
	if got := tw.String(); got != "one / two / three" {
		t.Errorf("String = %q", got)
	}
	if len(tw.buf) > 2*walkStderrTail {
		t.Errorf("kept %d bytes", len(tw.buf))
	}
}

// ---- checking ----

func TestWalkCheck(t *testing.T) {
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "a.go"), "1\n2\n3\n")
	outside := filepath.Join(t.TempDir(), "o.go")
	writeFile(t, outside, "1\n")
	step := func(file, lines string) string {
		data, _ := json.Marshal(tourStep{Title: "s", File: file, Lines: lines})
		return string(data)
	}
	for _, tc := range []struct {
		name, answer string
		steps        []tourStep
		problems     []string
		err          string
	}{
		{name: "fenced, after other blocks", answer: "x ```json\n{\"steps\":[]}\n``` and\n```json\n{\"title\":\"T\",\"steps\":[" + step(filepath.Join(root, "a.go"), "1-2") + "]}\n```\n",
			steps: []tourStep{{Title: "s", File: "a.go", Lines: "1-2"}}},
		{name: "bare object", answer: "Here: {\"title\":\"T\",\"steps\":[" + step("a.go", "3") + "]} done",
			steps: []tourStep{{Title: "s", File: "a.go", Lines: "3"}}},
		{name: "problems", answer: "```json\n{\"title\":\"T\",\"steps\":[" + step("a.go", "2-9") + "," + step("../x/a.go", "") + "," + step(outside, "1") + "]}\n```",
			steps: []tourStep{{Title: "s", File: "a.go", Lines: "2-9"}, {Title: "s", File: "../x/a.go"}, {Title: "s", File: outside, Lines: "1"}},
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
	steps := []tourStep{{Title: "a"}, {Title: "b"}, {Title: "c"}}
	if got := dropSteps(steps, []walkProblem{{step: 0}, {step: 2}}); !reflect.DeepEqual(got, []tourStep{{Title: "b"}}) {
		t.Errorf("got %+v", got)
	}
}

// The prompt names the repos with changes and their files, and carries the diff with paths from the
// workspace root, cut at a line.
func TestWalkGeneratePrompt_ReposOfAWorkspace(t *testing.T) {
	gitEnv(t)
	ws := t.TempDir()
	for _, repo := range []string{"api", "web"} {
		dir := filepath.Join(ws, repo)
		writeFile(t, filepath.Join(dir, "x.txt"), "old\n")
		git(t, dir, "init", "-q", "-b", "main")
		git(t, dir, "add", "-A")
		git(t, dir, "commit", "-q", "-m", "init")
	}
	writeFile(t, filepath.Join(ws, "api", "x.txt"), "new\n")
	pc := &projectChanges{
		Files: []*fileDiff{{Rel: "api/x.txt", Repo: "api", Status: "M"}},
		Repos: []repoInfo{{Path: "api", Base: "main", Branch: "main"}, {Path: "web", Base: "main", Branch: "main"}},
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

	writeFile(t, filepath.Join(ws, "api", "x.txt"), strings.Repeat("a long line of new text\n", walkMaxDiff/10))
	diff, cut := walkDiff(t.Context(), ws, pc.Repos[:1])
	if !cut || len(diff) > walkMaxDiff || !strings.HasSuffix(diff, "\n") {
		t.Errorf("cut %v, %d bytes, ends %q", cut, len(diff), diff[len(diff)-10:])
	}
	if prompt := walkGeneratePrompt(t.Context(), ws, &projectChanges{}); !strings.Contains(prompt, "no changes against its base") {
		t.Errorf("prompt without changes = %q", prompt)
	}
}

// Files deleted against the base are changes too: they name their repo and are listed, and the diff
// shows them.
func TestWalkGeneratePrompt_DeletedFiles(t *testing.T) {
	gitEnv(t)
	ws := t.TempDir()
	dir := filepath.Join(ws, "web")
	writeFile(t, filepath.Join(dir, "x.txt"), "old\n")
	git(t, dir, "init", "-q", "-b", "main")
	git(t, dir, "add", "-A")
	git(t, dir, "commit", "-q", "-m", "init")
	if err := os.Remove(filepath.Join(dir, "x.txt")); err != nil {
		t.Fatal(err)
	}
	pc := &projectChanges{
		Repos:   []repoInfo{{Path: "web", Base: "main", Branch: "main"}},
		Deleted: []deletedFile{{Repo: "web", Rel: "web/x.txt", Path: filepath.Join(dir, "x.txt")}},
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
	none := walkFingerprint(&projectChanges{})
	gone := walkFingerprint(&projectChanges{Deleted: []deletedFile{{Rel: "gone.go"}}})
	other := walkFingerprint(&projectChanges{Deleted: []deletedFile{{Rel: "other.go"}}})
	if none == gone || gone == other || none == other {
		t.Errorf("fingerprints %s, %s, %s", none, gone, other)
	}
	if again := walkFingerprint(&projectChanges{Deleted: []deletedFile{{Rel: "gone.go"}}}); again != gone {
		t.Errorf("the same change set: %s, then %s", gone, again)
	}
}

// A question about the walkthrough may carry images, checked as the Agent tab's: claude gets them on
// stdin with the prompt, codex as files after the thread it resumes. A question of images alone
// says so.
func TestWalkthrough_AskWithImages(t *testing.T) {
	e := newWalkEnv(t)
	e.cfg.DocsDir = filepath.Join(e.dir, "docs")
	if err := os.Mkdir(e.cfg.DocsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	script, err := filepath.Abs(filepath.Join("testdata", "walkthrough", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	argv, env, stdin := stdinRecorder(t, e.dir, script)
	e.cfg.WalkthroughCmd = argv
	e.wt.env = append(e.wt.env, env...)
	e.generate()
	pngData := testImage(t, "png", 3, 2)
	png := keepImage(t, e.cfg, pngData)
	ask := func(body map[string]any) walkEvent {
		t.Helper()
		rec := e.post("ask", body)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
		}
		events := e.events(decode[map[string]string](t, rec)["job"], "")
		return events[len(events)-1].ev
	}
	if done := ask(map[string]any{"project": "proj", "question": "Is this what step 2 draws?", "images": []string{png.Path}}); done.OK == nil || !*done.OK {
		t.Fatalf("done = %+v", done)
	}
	args := e.calls()[1]
	if argAfter(args, "--resume") != e.sessionID || slices.Contains(args, "--") || !slices.Equal(args[len(args)-2:], []string{"--input-format", "stream-json"}) {
		t.Errorf("the question ran %q", args)
	}
	records := stdin()
	if len(records) != 2 || records[0] != "" {
		t.Fatalf("stdin records %q", records)
	}
	blocks := readClaudeStdin(t, records[1]).Message.Content
	if len(blocks) != 2 || blocks[0].Type != "image" || blocks[0].Source == nil || blocks[0].Source.MediaType != "image/png" ||
		blocks[0].Source.Data != base64.StdEncoding.EncodeToString(pngData) ||
		!strings.HasPrefix(blocks[1].Text, "The reviewer asks about the walkthrough:\n\nIs this what step 2 draws?\n\n") {
		t.Errorf("stdin %+v", blocks)
	}
	if done := ask(map[string]any{"project": "proj", "images": []string{png.Path}}); done.OK == nil || !*done.OK {
		t.Fatalf("a question of images alone: %+v", done)
	}
	if blocks := readClaudeStdin(t, stdin()[2]).Message.Content; len(blocks) != 2 || !strings.Contains(blocks[1].Text, ":\n\n"+agentImagesOnly+"\n\n") {
		t.Errorf("stdin of a question of images alone: %+v", blocks)
	}

	// refused as the Agent tab refuses them, running nothing
	outside := filepath.Join(e.dir, "shot.png")
	writeFile(t, outside, string(pngData))
	var nine []string
	for range agentMaxImages + 1 {
		nine = append(nine, png.Path)
	}
	for name, body := range map[string]map[string]any{
		"outside":  {"project": "proj", "question": "x", "images": []string{outside}},
		"too many": {"project": "proj", "question": "x", "images": nine},
		"nothing":  {"project": "proj", "question": " ", "images": []string{}},
	} {
		if rec := e.post("ask", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: code %d, %s", name, rec.Code, rec.Body)
		}
	}
	if n := len(e.calls()); n != 3 {
		t.Errorf("claude ran %d times, want 3", n)
	}

	// codex reads them itself
	cx := newWalkEnv(t)
	cx.cfg.DocsDir = e.cfg.DocsDir
	if rec := cx.post("generate", map[string]any{"project": "proj", "agent": "codex"}); rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	} else {
		cx.events(decode[map[string]string](t, rec)["job"], "")
	}
	rec := cx.post("ask", map[string]any{"project": "proj", "question": "And this?", "images": []string{png.Path}})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	cx.events(decode[map[string]string](t, rec)["job"], "")
	calls := cx.calls()
	args = calls[len(calls)-1]
	if i := slices.Index(args, "resume"); i < 0 || !slices.Equal(args[i:i+4], []string{"resume", walkThread, "-i", png.Path}) ||
		!strings.HasPrefix(argAfter(args, "--"), "The reviewer asks about the walkthrough:\n\nAnd this?") {
		t.Errorf("codex's question ran %q", args)
	}
}

// The main space's code the code walkthrough tests tour, which testdata/walkthrough/code.jsonl's
// steps name: api's refresh loop and its client, and worker's token endpoint.
const (
	walkAPIRefresh = "package auth\n\nimport \"time\"\n\n// Refresher renews the agent's token before it expires.\ntype Refresher struct {\n\tclient *Client\n\tevery  time.Duration\n}\n\n" +
		"// Run renews the token every r.every until stop closes.\nfunc (r *Refresher) Run(stop <-chan struct{}) {\n\ttick := time.NewTicker(r.every)\n\tdefer tick.Stop()\n" +
		"\tfor {\n\t\tselect {\n\t\tcase <-tick.C:\n\t\t\tr.client.Renew()\n\t\tcase <-stop:\n\t\t\treturn\n\t\t}\n\t}\n}\n"
	walkAPIClient = "package auth\n\n// Client talks to worker's token endpoint.\ntype Client struct{ base string }\n\n// Renew asks worker for a new token.\n" +
		"func (c *Client) Renew() error {\n\treturn post(c.base+\"/api/token\", nil)\n}\n"
	walkWorkerToken = "package api\n\nimport \"net/http\"\n\n// handleToken issues an agent a new token.\nfunc handleToken(w http.ResponseWriter, r *http.Request) {\n" +
		"\tif r.Method != http.MethodPost {\n\t\thttp.Error(w, \"POST only\", http.StatusMethodNotAllowed)\n\t\treturn\n\t}\n\tw.Write([]byte(`{\"token\":\"t\"}`))\n}\n"
	walkFirstAnswer  = "api renews its token in [Run](api/auth/refresh.go:12-23), which calls [Renew](api/auth/client.go:7-9)."
	walkSecondAnswer = "worker answers in [handleToken](worker/api/token.go:6-12)."
)

// walkCodeSteps are the steps of testdata/walkthrough/code.jsonl's walkthrough.
var walkCodeSteps = []tourStep{
	{Title: "The refresh loop", File: "api/auth/refresh.go", Lines: "11-23,18", Note: "`Run` renews the token on every tick: [the call](L18) goes to the client."},
	{Title: "The call to worker", File: "api/auth/client.go", Lines: "6-9", Note: "`Renew` posts to worker's [token endpoint](worker/api/token.go:6)."},
	{Title: "worker's token endpoint", File: "worker/api/token.go", Lines: "5-12", Note: "`handleToken` takes the POST and [answers the token](L11)."},
}

// codeWalkEnv is a walkthrough env with the main space, the project main: api and worker, each a
// repo at one commit, and the server's agents holding a question's conversation there, asked twice
// and answered, whose answers a walkthrough of code tours; testdata/walkthrough/code.jsonl plays its
// claude. It answers the env, the conversation and the main space's root.
func newCodeWalkEnv(t *testing.T) (*walkEnv, *agentConv, string) {
	t.Helper()
	e := newWalkEnv(t, "WT_GENERATE=code")
	root := filepath.Join(e.dir, askspaceMainName)
	for repo, files := range map[string]map[string]string{"api": {"auth/refresh.go": walkAPIRefresh, "auth/client.go": walkAPIClient, "README.md": "# api\n"},
		"worker": {"api/token.go": walkWorkerToken}} {
		dir := filepath.Join(root, repo)
		for name, content := range files {
			writeFile(t, filepath.Join(dir, name), content)
		}
		git(t, dir, "init", "-q", "-b", "main")
		git(t, dir, "add", "-A")
		git(t, dir, "commit", "-q", "-m", "init")
	}
	p := newProject(&projectConfig{ID: askspaceMainName, Name: askspaceMainName, Path: root}, e.wt.s)
	e.wt.s.projects[askspaceMainName] = p
	t.Cleanup(p.stop)
	ag := newAgents(e.wt.s)
	agentsBySrv.Store(e.wt.s, ag)
	t.Cleanup(func() { agentsBySrv.Delete(e.wt.s) })
	at := time.Date(2026, 10, 21, 9, 0, 0, 0, time.UTC)
	c := &agentConv{ID: newUUID(), Title: "How does a token refresh reach worker?", Created: at, Updated: at, Agent: agentClaude, Scope: askspaceMainName, Root: root,
		Kind: agentKindQuestion, ClaudeSession: newUUID(), Messages: []agentMessage{
			{ID: "0000000a", Role: agentUser, Text: "How does a token refresh reach worker?", At: at},
			{ID: "0000000b", Role: agentAnswer, Text: walkFirstAnswer, At: at},
			{ID: "0000000c", Role: agentUser, Text: "And on worker's side?", At: at},
			{ID: "0000000d", Role: agentAnswer, Text: walkSecondAnswer, At: at},
		}}
	ag.mu.Lock()
	ag.conversations()[c.ID] = c
	ag.mu.Unlock()
	return e, c, root
}

// A walkthrough of code (mode code) tours what an answer of a question's conversation is about:
// its prompt holds the question, the answer and the conversation before it, and the workspace's
// repos, and no diff; its claude reads and searches, its shell the gate's reads alone, with the code
// tour's rules. Its job names the answer it tours and the question that answer answers. Each
// answer's walkthrough is recorded apart from the changes' and from the other answers': the changes'
// survives it, and each stays current while its steps' files are unchanged, so asked again for an
// answer while another's is current writes that one's, and asked again for one already written
// answers it as current. Questions about a step go on in the conversation of the walkthrough they
// name.
func TestWalkthrough_Code(t *testing.T) {
	e, c, root := newCodeWalkEnv(t)
	generate := func(body map[string]any) map[string]string {
		t.Helper()
		rec := e.post("generate", body)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("generate %v: code %d, %s", body, rec.Code, rec.Body)
		}
		ref := decode[map[string]string](t, rec)
		if done := eventsOf(e.events(ref["job"], ""), "done")[0]; done.OK == nil || !*done.OK {
			t.Fatalf("generate %v: done %+v", body, done)
		}
		return ref
	}
	first := walkTarget{Mode: walkModeCode, Conversation: c.ID, Answer: "0000000b"}
	last := walkTarget{Mode: walkModeCode, Conversation: c.ID, Answer: "0000000d"}

	// the workspace's walkthrough of its changes, which the walkthroughs of code leave as it is
	generate(map[string]any{"project": askspaceMainName})
	_, changes := e.currentOf(askspaceMainName, walkTarget{})

	// a walkthrough of code of the conversation's last answer
	rec := e.post("generate", map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	ref := decode[map[string]string](t, rec)
	if want := map[string]string{"job": ref["job"], "kind": walkGenerate, "mode": walkModeCode, "conversation": c.ID, "answer": "0000000d", "topic": "And on worker's side?"}; !reflect.DeepEqual(ref, want) {
		t.Errorf("generate answered %v, want %v", ref, want)
	}
	events := e.events(ref["job"], "")
	done := events[len(events)-1].ev
	if done.OK == nil || !*done.OK {
		t.Fatalf("done %+v", done)
	}
	if want := (tour{Title: "From api's refresh to worker's token", Project: askspaceMainName, Steps: walkCodeSteps}); !reflect.DeepEqual(*done.Tour, want) {
		t.Errorf("tour %+v", *done.Tour)
	}
	if got := statusesOf(events); !slices.Equal(got, []string{"Reading the workspace", "Starting Claude", "Claude is reading the code", "Checking the walkthrough", "Saved the walkthrough"}) {
		t.Errorf("statuses %q", got)
	}
	args := e.calls()[1]
	rules := argAfter(args, "--append-system-prompt")
	if args[0] != "cwd="+root || argAfter(args, "--tools") != "Read,Grep,Glob,Bash" || !strings.HasPrefix(rules, walkSystemPromptOf(e.cfg, walkModeCode)+"\n\nBesides reading the code, you may run only these commands, each on its own: the reads of Jira and GitHub") ||
		!strings.Contains(rules, "nor any other command: no git.") {
		t.Errorf("ran %q", args)
	}
	if got := valuesAfter(args, "--allowedTools"); !slices.Equal(got, slices.Concat([]string{"Read", "Grep", "Glob"}, agentGateRules(e.cfg))) {
		t.Errorf("allowed %q", got)
	}
	prompt := argAfter(args, "--")
	for _, want := range []string{
		"Write a walkthrough of the code that answers the question below, for someone learning how it works. Nothing changed:",
		"Repos, each a folder of the workspace root:\n- api: at main\n- worker: at main\n",
		"Earlier in the conversation:\n<earlier>\nThe user asked: How does a token refresh reach worker?\nThe answer: " + walkFirstAnswer + "\n</earlier>\n",
		"The question:\n<question>\nAnd on worker's side?\n</question>\n",
		"<answer>\n" + walkSecondAnswer + "\n</answer>\n",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, prompt)
		}
	}
	if strings.Contains(prompt, "<diff>") {
		t.Errorf("the prompt has a diff:\n%s", prompt)
	}
	code, cur := e.currentOf(askspaceMainName, last)
	if code != http.StatusOK || cur.walkTarget != (walkTarget{Mode: walkModeCode, Conversation: c.ID, Answer: "0000000d", Topic: "And on worker's side?"}) || cur.Stale {
		t.Fatalf("current %d %+v", code, cur)
	}
	if code, now := e.currentOf(askspaceMainName, walkTarget{}); code != http.StatusOK || now.Encoded != changes.Encoded || now.SessionID != changes.SessionID || now.Mode != walkModeChanges {
		t.Errorf("the walkthrough of the changes after one of code: %d %+v", code, now.walkTarget)
	}

	// the first answer, while the last's is current, gets a walkthrough of its own, which replaces
	// none; the last again is the one there is
	generate(map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000b"})
	if prompt := argAfter(e.calls()[2], "--"); !strings.Contains(prompt, "<question>\nHow does a token refresh reach worker?\n</question>") ||
		!strings.Contains(prompt, "<answer>\n"+walkFirstAnswer+"\n</answer>") || strings.Contains(prompt, "<earlier>") {
		t.Errorf("the first answer's prompt:\n%s", prompt)
	}
	if _, cur := e.currentOf(askspaceMainName, first); cur.Answer != "0000000b" || cur.Topic != "How does a token refresh reach worker?" {
		t.Errorf("the first answer's walkthrough %+v", cur.walkTarget)
	}
	if rec := e.post("generate", map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000d"}); rec.Code != http.StatusOK ||
		decode[map[string]*walkCurrent](t, rec)["current"].Encoded != cur.Encoded || len(e.calls()) != 3 {
		t.Errorf("the last answer again: code %d, %d runs, %s", rec.Code, len(e.calls()), rec.Body)
	}

	// an edit of a file no step shows leaves a walkthrough of code current, one of a step's file
	// makes it stale
	writeFile(t, filepath.Join(root, "api", "README.md"), "# api, renamed\n")
	if _, cur := e.currentOf(askspaceMainName, last); cur.Stale {
		t.Error("an edit of a file no step shows made the walkthrough stale")
	}
	writeFile(t, filepath.Join(root, "worker", "api", "token.go"), walkWorkerToken+"\n// handleToken is routed in server.go.\n")
	if _, cur := e.currentOf(askspaceMainName, last); !cur.Stale {
		t.Error("an edit of a step's file left the walkthrough current")
	}

	// a question about a step goes on in the conversation of the walkthrough it names: of the last
	// answer with its rules and no shell, of the changes with theirs
	for _, tc := range []struct {
		target  walkTarget
		session string
		rules   string
	}{{last, cur.SessionID, walkSystemPromptOf(e.cfg, walkModeCode)}, {walkTarget{}, changes.SessionID, walkSystemPrompt}} {
		rec := e.post("ask", map[string]any{"project": askspaceMainName, "question": "Why a ticker?", "mode": tc.target.Mode, "conversation": tc.target.Conversation,
			"answer": tc.target.Answer, "step": map[string]any{"index": 0, "title": "The refresh loop", "file": "api/auth/refresh.go", "lines": "11-23"}})
		if rec.Code != http.StatusAccepted {
			t.Fatalf("ask %+v: code %d, %s", tc.target, rec.Code, rec.Body)
		}
		e.events(decode[map[string]string](t, rec)["job"], "")
		calls := e.calls()
		if args := calls[len(calls)-1]; argAfter(args, "--resume") != tc.session || !strings.HasPrefix(argAfter(args, "--append-system-prompt"), tc.rules+"\n\nBesides reading the code") {
			t.Errorf("the question about %+v ran %q", tc.target, args)
		}
	}
	if args := e.calls()[3]; argAfter(args, "--tools") != "Read,Grep,Glob,Bash" || slices.ContainsFunc(valuesAfter(args, "--allowedTools"), func(a string) bool { return strings.HasPrefix(a, "Bash(git") }) {
		t.Errorf("the question about a walkthrough of code has --tools %q", argAfter(args, "--tools"))
	}
}

// A walkthrough of code needs an answer of a question's conversation of the workspace that came
// whole: no conversation, one of another workspace or none at all is 404, one with no such answer
// 409, and a mode the routes do not know 400, as is a walkthrough of code that names no answer to
// show or to ask about. Nothing runs.
func TestWalkthrough_CodeNeedsAnAnswer(t *testing.T) {
	e, c, _ := newCodeWalkEnv(t)
	ag := agentsOf(e.wt.s)
	at := time.Date(2026, 10, 21, 9, 0, 0, 0, time.UTC)
	elsewhere := &agentConv{ID: newUUID(), Scope: "proj", Root: e.root, Kind: agentKindQuestion, Messages: []agentMessage{
		{ID: "0000000e", Role: agentUser, Text: "q", At: at}, {ID: "0000000f", Role: agentAnswer, Text: "a", At: at}}}
	unanswered := &agentConv{ID: newUUID(), Scope: askspaceMainName, Root: c.Root, Kind: agentKindQuestion, Messages: []agentMessage{
		{ID: "00000010", Role: agentUser, Text: "q", At: at}, {ID: "00000011", Role: agentAnswer, Error: "stopped", At: at}}}
	ag.mu.Lock()
	ag.conversations()[elsewhere.ID] = elsewhere
	ag.conversations()[unanswered.ID] = unanswered
	ag.mu.Unlock()
	for name, tc := range map[string]struct {
		body map[string]any
		code int
	}{
		"a mode unknown":           {map[string]any{"project": askspaceMainName, "mode": "quiz"}, http.StatusBadRequest},
		"no conversation":          {map[string]any{"project": askspaceMainName, "mode": "code"}, http.StatusBadRequest},
		"an unknown conversation":  {map[string]any{"project": askspaceMainName, "mode": "code", "conversation": newUUID()}, http.StatusNotFound},
		"another workspace's":      {map[string]any{"project": askspaceMainName, "mode": "code", "conversation": elsewhere.ID}, http.StatusNotFound},
		"an answer that failed":    {map[string]any{"project": askspaceMainName, "mode": "code", "conversation": unanswered.ID}, http.StatusConflict},
		"a question, not answered": {map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000c"}, http.StatusConflict},
		"an answer of none":        {map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0badf00d"}, http.StatusConflict},
	} {
		if rec := e.post("generate", tc.body); rec.Code != tc.code {
			t.Errorf("%s: code %d, want %d: %s", name, rec.Code, tc.code, rec.Body)
		}
	}
	for _, q := range []string{"mode=quiz", "mode=code&conversation=" + c.ID} {
		if rec := call(t, e.mux, "GET", "/api/walkthrough/current?project="+askspaceMainName+"&"+q, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("current?%s: code %d, %s", q, rec.Code, rec.Body)
		}
	}
	if rec := e.post("ask", map[string]any{"project": askspaceMainName, "question": "Why?", "mode": "code", "conversation": c.ID}); rec.Code != http.StatusBadRequest {
		t.Errorf("a question about a walkthrough of code of no answer: code %d, %s", rec.Code, rec.Body)
	}
	agentsBySrv.Delete(e.wt.s)
	if rec := e.post("generate", map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID}); rec.Code != http.StatusNotFound {
		t.Errorf("without the agent routes: code %d, %s", rec.Code, rec.Body)
	}
	if n := len(e.calls()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
}

// While a generation runs, asking for another answer's walkthrough is 409 with what the running one
// writes, its answer and topic, which the page tells the user.
func TestWalkthrough_CodeWhileAnotherRuns(t *testing.T) {
	e, c, _ := newCodeWalkEnv(t)
	e.makeGate()
	rec := e.post("generate", map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000b"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	running := decode[map[string]string](t, rec)
	rec = e.post("generate", map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusConflict || !reflect.DeepEqual(got, running) || got["topic"] != "How does a token refresh reach worker?" {
		t.Errorf("another answer while one runs: code %d, %v, the running one %v", rec.Code, got, running)
	}
	e.release()
	e.events(running["job"], "")
}

// Codex writes a walkthrough of code in its read-only sandbox, the code tour's rules its developer
// instructions and its own web search off, and answers a question about a step so too.
func TestWalkthrough_CodeCodex(t *testing.T) {
	e, c, root := newCodeWalkEnv(t)
	e.wt.env = append(e.wt.env, "WT_GENERATE=codex-code")
	rec := e.post("generate", map[string]any{"project": askspaceMainName, "mode": "code", "conversation": c.ID, "agent": "codex"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	if done := eventsOf(e.events(decode[map[string]string](t, rec)["job"], ""), "done")[0]; done.OK == nil || !*done.OK || !reflect.DeepEqual(done.Tour.Steps, walkCodeSteps) {
		t.Fatalf("done %+v", done)
	}
	rec = e.post("ask", map[string]any{"project": askspaceMainName, "question": "Why a ticker?", "mode": "code", "conversation": c.ID, "answer": "0000000d"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	if done := eventsOf(e.events(decode[map[string]string](t, rec)["job"], ""), "done")[0]; done.OK == nil || !*done.OK {
		t.Fatalf("ask: done %+v", done)
	}
	calls := e.calls()
	if len(calls) != 2 || !slices.Contains(calls[1], "resume") {
		t.Fatalf("codex ran %q", calls)
	}
	for _, args := range calls {
		var rules string
		for _, a := range args {
			if s, ok := strings.CutPrefix(a, "developer_instructions="); ok {
				if err := json.Unmarshal([]byte(s), &rules); err != nil {
					t.Fatal(err)
				}
			}
		}
		if args[0] != "cwd="+root || argAfter(args, "-s") != codexReadOnly || !slices.Contains(args, `web_search="disabled"`) || rules != walkSystemPromptOf(e.cfg, walkModeCode) {
			t.Errorf("codex ran %q", args)
		}
	}
}

// The fingerprint of a walkthrough of code covers its steps' files, each once, and nothing else; a
// step's file gone changes it.
func TestWalkCodeFingerprint(t *testing.T) {
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "a.go"), "package a\n")
	writeFile(t, filepath.Join(root, "b.go"), "package b\n")
	writeFile(t, filepath.Join(root, "c.go"), "package c\n")
	tr := &tour{Steps: []tourStep{{File: "a.go"}, {File: "b.go"}, {File: "a.go"}}}
	was := walkCodeFingerprint(root, tr)
	if got := walkCodeFingerprint(root, &tour{Steps: []tourStep{{File: "b.go"}, {File: "a.go"}}}); got != was {
		t.Errorf("the same files in another order: %s, was %s", got, was)
	}
	writeFile(t, filepath.Join(root, "c.go"), "package c // changed\n")
	if got := walkCodeFingerprint(root, tr); got != was {
		t.Error("a file no step shows changed it")
	}
	writeFile(t, filepath.Join(root, "b.go"), "package b // changed\n")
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

// A walkthrough of code's prompt: a question of images alone says so, as its images go to no
// walkthrough; the conversation before it is cut from its start to walkMaxEarlier bytes; the answer
// is cut at walkMaxAnswer; a workspace without repos lists none.
func TestWalkCodePrompt(t *testing.T) {
	long := strings.Repeat("a", walkMaxEarlier/2)
	qa := agentAnswered{question: agentMessage{Role: agentUser, Images: []agentImage{{Path: "/p/a.png"}}},
		answer:  agentMessage{Role: agentAnswer, Text: strings.Repeat("x", walkMaxAnswer+10)},
		earlier: []agentMessage{{Role: agentUser, Text: "first"}, {Role: agentAnswer, Text: long}, {Role: agentUser, Text: "second"}, {Role: agentAnswer, Text: long}}}
	prompt := walkCodePrompt(qa, nil)
	if !strings.Contains(prompt, "<question>\n"+walkImagesOnly+"\n</question>") || strings.Contains(prompt, "Repos, each") {
		t.Errorf("prompt:\n%.400s", prompt)
	}
	earlier := prompt[strings.Index(prompt, "<earlier>"):strings.Index(prompt, "</earlier>")]
	if strings.Contains(earlier, "first") || !strings.Contains(earlier, "The user asked: second\nThe answer: "+long+"\n") {
		t.Errorf("the earlier conversation kept %d bytes, from %q", len(earlier), earlier[:40])
	}
	if answer := prompt[strings.Index(prompt, "<answer>\n")+len("<answer>\n") : strings.Index(prompt, "\n</answer>")]; len(answer) != walkMaxAnswer {
		t.Errorf("the answer is %d bytes, want %d", len(answer), walkMaxAnswer)
	}
}

// While a generation runs, GET /api/walkthrough/current names its job, so that a Walkthrough tab
// follows a run that another page, `workbench walkthrough` or the fallback of a ticket come to await
// review started: alone, 200 rather than 204, before the first walkthrough, and beside the one there.
func TestWalkthroughCurrentNamesTheRunningGeneration(t *testing.T) {
	e := newWalkEnv(t)
	e.makeGate()
	job := e.start(false)
	rec := call(t, e.mux, "GET", "/api/walkthrough/current?project=proj", nil)
	if rec.Code != http.StatusOK || rec.Body.String() != `{"running":{"job":"`+job+`","kind":"generate"}}`+"\n" {
		t.Fatalf("current while the first walkthrough is written: code %d, %s", rec.Code, rec.Body)
	}
	e.release()
	e.events(job, "")
	if code, cur := e.current(); code != http.StatusOK || cur.Running != nil || cur.Tour == nil {
		t.Fatalf("current once written: code %d, %+v", code, cur)
	}
	e.makeGate()
	again := e.start(true)
	if code, cur := e.current(); code != http.StatusOK || cur.Tour == nil || cur.Running["job"] != again || cur.Running["kind"] != walkGenerate {
		t.Errorf("current while it is written again: code %d, %+v", code, cur)
	}
	e.release()
	e.events(again, "")
}
