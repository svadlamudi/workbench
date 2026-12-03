//go:build darwin || linux

package review

import (
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// rewordEnv is a review env whose agents' claude is testdata/reword/claude.sh, logging to claude.log,
// playing the stream stream names.
type rewordEnv struct {
	*ReviewEnv
	a   *agentrun.FakeAgentHost
	log string
}

func newRewordEnv(t *testing.T) *rewordEnv {
	t.Helper()
	e := &rewordEnv{ReviewEnv: NewReviewEnv(t)}
	e.a = agentrun.UseFakeAgentHost(e.Srv)
	script, err := filepath.Abs(filepath.Join("testdata", "reword", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	e.Srv.Cfg.AgentCmd = []string{"/bin/sh", script}
	e.log = filepath.Join(e.Root, "claude.log")
	e.stream("answer")
	return e
}

// stream makes the stand-in play testdata/reword/<name>.jsonl.
func (e *rewordEnv) stream(name string) {
	e.a.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + e.Root, "AG_LOG=" + e.log, "RW_STREAM=" + name}
}

// calls are the stand-in's calls: the directory (cwd=...) and the arguments of each.
func (e *rewordEnv) calls(t *testing.T) [][]string {
	t.Helper()
	data, err := os.ReadFile(e.log)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var calls [][]string
	for rec := range strings.SplitSeq(strings.TrimSuffix(string(data), "\x1e"), "\x1e") {
		calls = append(calls, strings.Split(strings.TrimSuffix(rec, "\x1f"), "\x1f"))
	}
	return calls
}

// reword asks for a draft reworded: the code and the JSON answer, or a plain one as its error.
func (e *rewordEnv) reword(t *testing.T, id, instruction string) (int, map[string]string) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/reword", map[string]any{"workspace": e.WS, "id": id, "instruction": instruction})
	if !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		return rec.Code, map[string]string{"error": rec.Body.String()}
	}
	return rec.Code, testkit.Decode[map[string]string](t, rec)
}

// A reviewer's draft is reworded by claude without tools, agent_model at low effort, from the
// comment, the lines it is on and those around them, the other open comments and the instruction;
// the answer is the comment alone, and nothing is saved.
func TestReviewReword(t *testing.T) {
	e := newRewordEnv(t)
	e.Srv.Cfg.AgentModel = "claude-opus-5-5"
	draft := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 7, "author": "reviewer",
		"body": "Blocking: these two log lines are redundant, consider perhaps maybe merging them into one."})
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 3, "end": 3, "body": "Why slog here?"})

	code, got := e.reword(t, draft.ID, "Shorter")
	if code != http.StatusOK || got["text"] != "Log once here: `slog.Info(\"bye\")` repeats the line above." {
		t.Fatalf("code %d, %v", code, got)
	}
	if c := CommentOf(t, e.Get(t, e.WS), draft.ID); c.Body != draft.Body || c.Status != ReviewDraft {
		t.Errorf("rewording saved something: %+v", c)
	}
	calls := e.calls(t)
	if len(calls) != 1 {
		t.Fatalf("%d calls of claude", len(calls))
	}
	args := calls[0]
	if i := slices.Index(args, "--tools"); i < 0 || args[i+1] != "" || testkit.ArgAfter(args, "--model") != "claude-opus-5-5" || testkit.ArgAfter(args, "--effort") != "low" ||
		testkit.ArgAfter(args, "--system-prompt") != rewordRules || testkit.ArgAfter(args, "--permission-mode") != "dontAsk" || !slices.Contains(args, "--strict-mcp-config") ||
		!slices.Contains(args, "--no-session-persistence") || args[len(args)-2] != "--" {
		t.Errorf("args %q", args)
	}
	prompt := args[len(args)-1]
	for _, want := range []string{
		"The comment, on lines 6-7 of web/main.go, as the change has it, written by the agent reviewer, for the user to post as their own:\n<comment>\n" + draft.Body + "\n</comment>",
		"  3  import \"log/slog\"\n", "> 6  \tslog.Info(\"hi\")\n", "> 7  \tslog.Info(\"bye\")\n", "  8  }\n",
		"<others>\n«Why slog here?»\n</others>",
		"<instruction>\nShorter\n</instruction>",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, prompt)
		}
	}

	// a fence and a preamble around the comment are dropped; without agent_model claude's own model
	e.Srv.Cfg.AgentModel = ""
	e.stream("fenced")
	if code, got := e.reword(t, draft.ID, "As a question"); code != http.StatusOK || got["text"] != "Could this log once, rather than twice?" {
		t.Errorf("fenced: code %d, %v", code, got)
	}
	if args := e.calls(t)[1]; slices.Contains(args, "--model") {
		t.Errorf("without agent_model: args %q", args)
	}

	// claude failing, or answering no comment, is 502 with its words
	for stream, want := range map[string]string{"error": "claude failed: API Error: 529 overloaded", "empty": "the answer holds no comment"} {
		e.stream(stream)
		if code, got := e.reword(t, draft.ID, "Softer"); code != http.StatusBadGateway || !strings.Contains(got["error"], want) {
			t.Errorf("%s: code %d, %v", stream, code, got)
		}
	}
	costs := e.a.Tidied()
	if costs != 4 {
		t.Errorf("%d costs counted in the spend, want 4", costs)
	}
}

// A request refused runs no claude: an unknown comment is 404, one not a draft 409, no instruction or
// one over 1 KiB 400, and beyond the rewordings running at once 429.
func TestReviewRewordRefusals(t *testing.T) {
	e := newRewordEnv(t)
	draft := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Say why."})
	resolved := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "And here."})
	e.Update(t, map[string]any{"workspace": e.WS, "id": resolved.ID, "status": "resolved"})
	for name, c := range map[string]struct {
		id, instruction string
		code            int
	}{
		"unknown":        {"nope", "Shorter", http.StatusNotFound},
		"resolved":       {resolved.ID, "Shorter", http.StatusConflict},
		"no instruction": {draft.ID, " \n ", http.StatusBadRequest},
		"too long":       {draft.ID, strings.Repeat("x", rewordMaxInstruction+1), http.StatusBadRequest},
		"a NUL":          {draft.ID, "a\x00b", http.StatusBadRequest},
	} {
		if code, got := e.reword(t, c.id, c.instruction); code != c.code {
			t.Errorf("%s: code %d, want %d: %v", name, code, c.code, got)
		}
	}
	e.Rv.maxRewording = 0
	if code, _ := e.reword(t, draft.ID, "Shorter"); code != http.StatusTooManyRequests {
		t.Errorf("at the cap: code %d", code)
	}
	if calls := e.calls(t); len(calls) != 0 {
		t.Errorf("a refused request ran claude: %q", calls)
	}
}

// rewordAnswer keeps the comment alone: inside the tags, or past an announcing line and out of a
// Markdown fence; a suggestion's fence, or a fence inside the comment, is the comment's own.
func TestRewordAnswer(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"<rewrite>\nShorter now.\n</rewrite>", "Shorter now."},
		{"Here it is:\n<rewrite>\nNo close tag", "No close tag"},
		{"Here's the reworded comment:\n\nPlain words.", "Plain words."},
		{"```md\nFenced.\n```", "Fenced."},
		{"```suggestion\nx := 1\n```", "```suggestion\nx := 1\n```"},
		{"```\na\n```\nthen\n```\nb\n```", "```\na\n```\nthen\n```\nb\n```"},
		{"Why does this retry\nforever: a cap?", "Why does this retry\nforever: a cap?"},
		{"\r\n<rewrite>\r\nOne\r\nTwo\r\n</rewrite>\r\n", "One\nTwo"},
	} {
		if got, err := rewordAnswer(c.in); err != nil || got != c.want {
			t.Errorf("rewordAnswer(%q) = %q, %v; want %q", c.in, got, err, c.want)
		}
	}
	for _, in := range []string{"", "<rewrite></rewrite>", "```\n\n```"} {
		if got, err := rewordAnswer(in); err == nil {
			t.Errorf("rewordAnswer(%q) = %q, want an error", in, got)
		}
	}
}
