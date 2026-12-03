//go:build darwin || linux

package agent

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	tourpkg "github.com/svadlamudi/workbench/internal/tour"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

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
var walkCodeSteps = []tourpkg.TourStep{
	{Title: "The refresh loop", File: "api/auth/refresh.go", Lines: "11-23,18", Note: "`Run` renews the token on every tick: [the call](L18) goes to the client."},
	{Title: "The call to worker", File: "api/auth/client.go", Lines: "6-9", Note: "`Renew` posts to worker's [token endpoint](worker/api/token.go:6)."},
	{Title: "worker's token endpoint", File: "worker/api/token.go", Lines: "5-12", Note: "`handleToken` takes the POST and [answers the token](L11)."},
}

// codeWalkEnv is a walkthrough env with the main space, the project main: api and worker, each a
// repo at one commit, and the server's agents holding a question's conversation there, asked twice
// and answered, whose answers a walkthrough of code tours; testdata/walkthrough/code.jsonl plays its
// claude. It answers the env, the conversation and the main space's root.
func newCodeWalkEnv(t *testing.T) (*walkthrough.WalkEnv, *agentConv, string) {
	t.Helper()
	e := walkthrough.NewWalkEnv(t, "WT_GENERATE=code")
	root := filepath.Join(e.Dir, spaces.AskspaceMainName)
	for repo, files := range map[string]map[string]string{"api": {"auth/refresh.go": walkAPIRefresh, "auth/client.go": walkAPIClient, "README.md": "# api\n"},
		"worker": {"api/token.go": walkWorkerToken}} {
		dir := filepath.Join(root, repo)
		for name, content := range files {
			testkit.WriteFile(t, filepath.Join(dir, name), content)
		}
		testkit.Git(t, dir, "init", "-q", "-b", "main")
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", "init")
	}
	p := server.NewProject(&config.ProjectConfig{ID: spaces.AskspaceMainName, Name: spaces.AskspaceMainName, Path: root}, e.Wt.S)
	e.Wt.S.Projects[spaces.AskspaceMainName] = p
	t.Cleanup(p.Stop)
	ag := newAgents(e.Wt.S)
	agentrun.AgentsBySrv.Store(e.Wt.S, ag)
	t.Cleanup(func() { agentrun.AgentsBySrv.Delete(e.Wt.S) })
	at := time.Date(2026, 10, 21, 9, 0, 0, 0, time.UTC)
	c := &agentConv{ID: textx.NewUUID(), Title: "How does a token refresh reach worker?", Created: at, Updated: at, Agent: walkthrough.AgentClaude, Scope: spaces.AskspaceMainName, Root: root,
		Kind: agentKindQuestion, ClaudeSession: textx.NewUUID(), Messages: []agentrun.AgentMessage{
			{ID: "0000000a", Role: agentUser, Text: "How does a token refresh reach worker?", At: at},
			{ID: "0000000b", Role: walkthrough.AgentAnswer, Text: walkFirstAnswer, At: at},
			{ID: "0000000c", Role: agentUser, Text: "And on worker's side?", At: at},
			{ID: "0000000d", Role: walkthrough.AgentAnswer, Text: walkSecondAnswer, At: at},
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
		rec := e.Post("generate", body)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("generate %v: code %d, %s", body, rec.Code, rec.Body)
		}
		ref := testkit.Decode[map[string]string](t, rec)
		if done := agentrun.EventsOf(e.Events(ref["job"], ""), "done")[0]; done.OK == nil || !*done.OK {
			t.Fatalf("generate %v: done %+v", body, done)
		}
		return ref
	}
	first := tourpkg.WalkTarget{Mode: tourpkg.WalkModeCode, Conversation: c.ID, Answer: "0000000b"}
	last := tourpkg.WalkTarget{Mode: tourpkg.WalkModeCode, Conversation: c.ID, Answer: "0000000d"}

	// the workspace's walkthrough of its changes, which the walkthroughs of code leave as it is
	generate(map[string]any{"project": spaces.AskspaceMainName})
	_, changes := e.CurrentOf(spaces.AskspaceMainName, tourpkg.WalkTarget{})

	// a walkthrough of code of the conversation's last answer
	rec := e.Post("generate", map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	ref := testkit.Decode[map[string]string](t, rec)
	if want := map[string]string{"job": ref["job"], "kind": walkthrough.WalkGenerate, "mode": tourpkg.WalkModeCode, "conversation": c.ID, "answer": "0000000d", "topic": "And on worker's side?"}; !reflect.DeepEqual(ref, want) {
		t.Errorf("generate answered %v, want %v", ref, want)
	}
	events := e.Events(ref["job"], "")
	done := events[len(events)-1].Ev
	if done.OK == nil || !*done.OK {
		t.Fatalf("done %+v", done)
	}
	if want := (tourpkg.Tour{Title: "From api's refresh to worker's token", Project: spaces.AskspaceMainName, Steps: walkCodeSteps}); !reflect.DeepEqual(*done.Tour, want) {
		t.Errorf("tour %+v", *done.Tour)
	}
	if got := agentrun.StatusesOf(events); !slices.Equal(got, []string{"Reading the workspace", "Starting Claude", "Claude is reading the code", "Checking the walkthrough", "Saved the walkthrough"}) {
		t.Errorf("statuses %q", got)
	}
	args := e.Calls()[1]
	rules := testkit.ArgAfter(args, "--append-system-prompt")
	if args[0] != "cwd="+root || testkit.ArgAfter(args, "--tools") != "Read,Grep,Glob,Bash" || !strings.HasPrefix(rules, walkthrough.WalkSystemPromptOf(e.Cfg, tourpkg.WalkModeCode)+"\n\nBesides reading the code, you may run only these commands, each on its own: the reads of Jira and GitHub") ||
		!strings.Contains(rules, "nor any other command: no git.") {
		t.Errorf("ran %q", args)
	}
	if got := testkit.ValuesAfter(args, "--allowedTools"); !slices.Equal(got, slices.Concat([]string{"Read", "Grep", "Glob"}, agentrun.AgentGateRules(e.Cfg))) {
		t.Errorf("allowed %q", got)
	}
	prompt := testkit.ArgAfter(args, "--")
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
	code, cur := e.CurrentOf(spaces.AskspaceMainName, last)
	if code != http.StatusOK || cur.WalkTarget != (tourpkg.WalkTarget{Mode: tourpkg.WalkModeCode, Conversation: c.ID, Answer: "0000000d", Topic: "And on worker's side?"}) || cur.Stale {
		t.Fatalf("current %d %+v", code, cur)
	}
	if code, now := e.CurrentOf(spaces.AskspaceMainName, tourpkg.WalkTarget{}); code != http.StatusOK || now.Encoded != changes.Encoded || now.SessionID != changes.SessionID || now.Mode != walkthrough.WalkModeChanges {
		t.Errorf("the walkthrough of the changes after one of code: %d %+v", code, now.WalkTarget)
	}

	// the first answer, while the last's is current, gets a walkthrough of its own, which replaces
	// none; the last again is the one there is
	generate(map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000b"})
	if prompt := testkit.ArgAfter(e.Calls()[2], "--"); !strings.Contains(prompt, "<question>\nHow does a token refresh reach worker?\n</question>") ||
		!strings.Contains(prompt, "<answer>\n"+walkFirstAnswer+"\n</answer>") || strings.Contains(prompt, "<earlier>") {
		t.Errorf("the first answer's prompt:\n%s", prompt)
	}
	if _, cur := e.CurrentOf(spaces.AskspaceMainName, first); cur.Answer != "0000000b" || cur.Topic != "How does a token refresh reach worker?" {
		t.Errorf("the first answer's walkthrough %+v", cur.WalkTarget)
	}
	if rec := e.Post("generate", map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000d"}); rec.Code != http.StatusOK ||
		testkit.Decode[map[string]*walkthrough.WalkCurrent](t, rec)["current"].Encoded != cur.Encoded || len(e.Calls()) != 3 {
		t.Errorf("the last answer again: code %d, %d runs, %s", rec.Code, len(e.Calls()), rec.Body)
	}

	// an edit of a file no step shows leaves a walkthrough of code current, one of a step's file
	// makes it stale
	testkit.WriteFile(t, filepath.Join(root, "api", "README.md"), "# api, renamed\n")
	if _, cur := e.CurrentOf(spaces.AskspaceMainName, last); cur.Stale {
		t.Error("an edit of a file no step shows made the walkthrough stale")
	}
	testkit.WriteFile(t, filepath.Join(root, "worker", "api", "token.go"), walkWorkerToken+"\n// handleToken is routed in server.go.\n")
	if _, cur := e.CurrentOf(spaces.AskspaceMainName, last); !cur.Stale {
		t.Error("an edit of a step's file left the walkthrough current")
	}

	// a question about a step goes on in the conversation of the walkthrough it names: of the last
	// answer with its rules and no shell, of the changes with theirs
	for _, tc := range []struct {
		target  tourpkg.WalkTarget
		session string
		rules   string
	}{{last, cur.SessionID, walkthrough.WalkSystemPromptOf(e.Cfg, tourpkg.WalkModeCode)}, {tourpkg.WalkTarget{}, changes.SessionID, walkthrough.WalkSystemPrompt}} {
		rec := e.Post("ask", map[string]any{"project": spaces.AskspaceMainName, "question": "Why a ticker?", "mode": tc.target.Mode, "conversation": tc.target.Conversation,
			"answer": tc.target.Answer, "step": map[string]any{"index": 0, "title": "The refresh loop", "file": "api/auth/refresh.go", "lines": "11-23"}})
		if rec.Code != http.StatusAccepted {
			t.Fatalf("ask %+v: code %d, %s", tc.target, rec.Code, rec.Body)
		}
		e.Events(testkit.Decode[map[string]string](t, rec)["job"], "")
		calls := e.Calls()
		if args := calls[len(calls)-1]; testkit.ArgAfter(args, "--resume") != tc.session || !strings.HasPrefix(testkit.ArgAfter(args, "--append-system-prompt"), tc.rules+"\n\nBesides reading the code") {
			t.Errorf("the question about %+v ran %q", tc.target, args)
		}
	}
	if args := e.Calls()[3]; testkit.ArgAfter(args, "--tools") != "Read,Grep,Glob,Bash" || slices.ContainsFunc(testkit.ValuesAfter(args, "--allowedTools"), func(a string) bool { return strings.HasPrefix(a, "Bash(git") }) {
		t.Errorf("the question about a walkthrough of code has --tools %q", testkit.ArgAfter(args, "--tools"))
	}
}

// A walkthrough of code needs an answer of a question's conversation of the workspace that came
// whole: no conversation, one of another workspace or none at all is 404, one with no such answer
// 409, and a mode the routes do not know 400, as is a walkthrough of code that names no answer to
// show or to ask about. Nothing runs.
func TestWalkthrough_CodeNeedsAnAnswer(t *testing.T) {
	e, c, _ := newCodeWalkEnv(t)
	ag := agentsOf(e.Wt.S)
	at := time.Date(2026, 10, 21, 9, 0, 0, 0, time.UTC)
	elsewhere := &agentConv{ID: textx.NewUUID(), Scope: "proj", Root: e.Root, Kind: agentKindQuestion, Messages: []agentrun.AgentMessage{
		{ID: "0000000e", Role: agentUser, Text: "q", At: at}, {ID: "0000000f", Role: walkthrough.AgentAnswer, Text: "a", At: at}}}
	unanswered := &agentConv{ID: textx.NewUUID(), Scope: spaces.AskspaceMainName, Root: c.Root, Kind: agentKindQuestion, Messages: []agentrun.AgentMessage{
		{ID: "00000010", Role: agentUser, Text: "q", At: at}, {ID: "00000011", Role: walkthrough.AgentAnswer, Error: "stopped", At: at}}}
	ag.mu.Lock()
	ag.conversations()[elsewhere.ID] = elsewhere
	ag.conversations()[unanswered.ID] = unanswered
	ag.mu.Unlock()
	for name, tc := range map[string]struct {
		body map[string]any
		code int
	}{
		"a mode unknown":           {map[string]any{"project": spaces.AskspaceMainName, "mode": "quiz"}, http.StatusBadRequest},
		"no conversation":          {map[string]any{"project": spaces.AskspaceMainName, "mode": "code"}, http.StatusBadRequest},
		"an unknown conversation":  {map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": textx.NewUUID()}, http.StatusNotFound},
		"another workspace's":      {map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": elsewhere.ID}, http.StatusNotFound},
		"an answer that failed":    {map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": unanswered.ID}, http.StatusConflict},
		"a question, not answered": {map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000c"}, http.StatusConflict},
		"an answer of none":        {map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0badf00d"}, http.StatusConflict},
	} {
		if rec := e.Post("generate", tc.body); rec.Code != tc.code {
			t.Errorf("%s: code %d, want %d: %s", name, rec.Code, tc.code, rec.Body)
		}
	}
	for _, q := range []string{"mode=quiz", "mode=code&conversation=" + c.ID} {
		if rec := testkit.Call(t, e.Mux, "GET", "/api/walkthrough/current?project="+spaces.AskspaceMainName+"&"+q, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("current?%s: code %d, %s", q, rec.Code, rec.Body)
		}
	}
	if rec := e.Post("ask", map[string]any{"project": spaces.AskspaceMainName, "question": "Why?", "mode": "code", "conversation": c.ID}); rec.Code != http.StatusBadRequest {
		t.Errorf("a question about a walkthrough of code of no answer: code %d, %s", rec.Code, rec.Body)
	}
	agentrun.AgentsBySrv.Delete(e.Wt.S)
	if rec := e.Post("generate", map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID}); rec.Code != http.StatusNotFound {
		t.Errorf("without the agent routes: code %d, %s", rec.Code, rec.Body)
	}
	if n := len(e.Calls()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
}

// While a generation runs, asking for another answer's walkthrough is 409 with what the running one
// writes, its answer and topic, which the page tells the user.
func TestWalkthrough_CodeWhileAnotherRuns(t *testing.T) {
	e, c, _ := newCodeWalkEnv(t)
	e.MakeGate()
	rec := e.Post("generate", map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID, "answer": "0000000b"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	running := testkit.Decode[map[string]string](t, rec)
	rec = e.Post("generate", map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict || !reflect.DeepEqual(got, running) || got["topic"] != "How does a token refresh reach worker?" {
		t.Errorf("another answer while one runs: code %d, %v, the running one %v", rec.Code, got, running)
	}
	e.Release()
	e.Events(running["job"], "")
}

// Codex writes a walkthrough of code in its read-only sandbox, the code tour's rules its developer
// instructions and its own web search off, and answers a question about a step so too.
func TestWalkthrough_CodeCodex(t *testing.T) {
	e, c, root := newCodeWalkEnv(t)
	e.Wt.Env = append(e.Wt.Env, "WT_GENERATE=codex-code")
	rec := e.Post("generate", map[string]any{"project": spaces.AskspaceMainName, "mode": "code", "conversation": c.ID, "agent": "codex"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	if done := agentrun.EventsOf(e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""), "done")[0]; done.OK == nil || !*done.OK || !reflect.DeepEqual(done.Tour.Steps, walkCodeSteps) {
		t.Fatalf("done %+v", done)
	}
	rec = e.Post("ask", map[string]any{"project": spaces.AskspaceMainName, "question": "Why a ticker?", "mode": "code", "conversation": c.ID, "answer": "0000000d"})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("ask: code %d, %s", rec.Code, rec.Body)
	}
	if done := agentrun.EventsOf(e.Events(testkit.Decode[map[string]string](t, rec)["job"], ""), "done")[0]; done.OK == nil || !*done.OK {
		t.Fatalf("ask: done %+v", done)
	}
	calls := e.Calls()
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
		if args[0] != "cwd="+root || testkit.ArgAfter(args, "-s") != walkthrough.CodexReadOnly || !slices.Contains(args, `web_search="disabled"`) || rules != walkthrough.WalkSystemPromptOf(e.Cfg, tourpkg.WalkModeCode) {
			t.Errorf("codex ran %q", args)
		}
	}
}

// A walkthrough of code's prompt: a question of images alone says so, as its images go to no
// walkthrough; the conversation before it is cut from its start to WalkMaxEarlier bytes; the answer
// is cut at WalkMaxAnswer; a workspace without repos lists none.
func TestWalkCodePrompt(t *testing.T) {
	long := strings.Repeat("a", walkthrough.WalkMaxEarlier/2)
	qa := agentrun.AgentAnswered{Question: agentrun.AgentMessage{Role: agentUser, Images: []agentrun.AgentImage{{Path: "/p/a.png"}}},
		Answer:  agentrun.AgentMessage{Role: walkthrough.AgentAnswer, Text: strings.Repeat("x", walkthrough.WalkMaxAnswer+10)},
		Earlier: []agentrun.AgentMessage{{Role: agentUser, Text: "first"}, {Role: walkthrough.AgentAnswer, Text: long}, {Role: agentUser, Text: "second"}, {Role: walkthrough.AgentAnswer, Text: long}}}
	prompt := walkthrough.WalkCodePrompt(qa, nil)
	if !strings.Contains(prompt, "<question>\n"+walkthrough.WalkImagesOnly+"\n</question>") || strings.Contains(prompt, "Repos, each") {
		t.Errorf("prompt:\n%.400s", prompt)
	}
	earlier := prompt[strings.Index(prompt, "<earlier>"):strings.Index(prompt, "</earlier>")]
	if strings.Contains(earlier, "first") || !strings.Contains(earlier, "The user asked: second\nThe answer: "+long+"\n") {
		t.Errorf("the earlier conversation kept %d bytes, from %q", len(earlier), earlier[:40])
	}
	if answer := prompt[strings.Index(prompt, "<answer>\n")+len("<answer>\n") : strings.Index(prompt, "\n</answer>")]; len(answer) != walkthrough.WalkMaxAnswer {
		t.Errorf("the answer is %d bytes, want %d", len(answer), walkthrough.WalkMaxAnswer)
	}
}
