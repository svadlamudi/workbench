//go:build darwin || linux

package terminal

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

const convID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

// detailConversation is the transcript of conversation convID the session panel's tests read, as
// claude writes one: a prompt, tool calls and their results, a PR opened and linked, a slash
// command, a compaction, an image and an interruption, with what the panel leaves out (thinking, a
// skill's base directory, a sidechain, a task notification, a local command's output).
const detailConversation = `{"type":"permission-mode","permissionMode":"auto","sessionId":"cccccccc-cccc-4ccc-8ccc-cccccccccccc"}
{"type":"user","cwd":"/src/web","timestamp":"2026-10-15T10:00:00Z","origin":{"kind":"human"},"promptSource":"typed","message":{"role":"user","content":"Fix the **export** button\n\nIt breaks on empty lists."},"sessionId":"cccccccc-cccc-4ccc-8ccc-cccccccccccc"}
{"type":"user","isMeta":true,"timestamp":"2026-10-15T10:00:01Z","message":{"role":"user","content":[{"type":"text","text":"Base directory for this skill: /skills/ticket"}]}}
{"type":"assistant","timestamp":"2026-10-15T10:00:05Z","message":{"id":"msg_1","role":"assistant","content":[{"type":"thinking","thinking":"private thoughts"}]}}
{"type":"assistant","timestamp":"2026-10-15T10:00:06Z","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Looking at the export code first."}]}}
{"type":"assistant","timestamp":"2026-10-15T10:00:07Z","message":{"id":"msg_1","role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"/src/web/app/export.ts"}}]}}
{"type":"user","timestamp":"2026-10-15T10:00:08Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"export function exportRows() {}"}]},"toolUseResult":{"file":"/src/web/app/export.ts"}}
{"type":"assistant","timestamp":"2026-10-15T10:00:09Z","message":{"id":"msg_2","role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_2","name":"Bash","input":{"command":"set -euo pipefail; cd /src/web || exit 1; npm test\nnpm run lint","description":"Run the unit tests"}}]}}
{"type":"user","timestamp":"2026-10-15T10:00:10Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_2","content":"ok"}]}}
{"type":"assistant","isSidechain":true,"timestamp":"2026-10-15T10:00:11Z","message":{"id":"msg_s","role":"assistant","content":[{"type":"text","text":"A subagent's reply"}]}}
{"type":"assistant","timestamp":"2026-10-15T10:00:12Z","message":{"id":"msg_3","role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_3","name":"Bash","input":{"command":"gh pr create --fill"}}]}}
{"type":"user","timestamp":"2026-10-15T10:00:20Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_3","content":"https://github.com/example/web/pull/12\n"}]}}
{"type":"pr-link","prUrl":"https://github.com/example/web/pull/12","sessionId":"cccccccc-cccc-4ccc-8ccc-cccccccccccc"}
{"type":"assistant","timestamp":"2026-10-15T10:00:30Z","message":{"id":"msg_4","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"Fixed it and opened https://github.com/example/web/pull/12; see also https://github.com/example/api/pull/7."}]}}
{"type":"system","subtype":"turn_duration","timestamp":"2026-10-15T10:00:31Z","durationMs":31000}
{"type":"user","timestamp":"2026-10-15T10:01:00Z","origin":{"kind":"task-notification"},"message":{"role":"user","content":"<task-notification>\n<task-id>w1</task-id>\n</task-notification>"}}
{"type":"user","timestamp":"2026-10-15T10:02:00Z","message":{"role":"user","content":"<command-name>/ticket</command-name>\n            <command-message>ticket</command-message>\n            <command-args>PROJ-1</command-args>"}}
{"type":"user","timestamp":"2026-10-15T10:02:01Z","message":{"role":"user","content":"<local-command-stdout>ok</local-command-stdout>"}}
{"type":"system","subtype":"compact_boundary","timestamp":"2026-10-15T10:03:00Z","content":"Conversation compacted"}
{"type":"user","timestamp":"2026-10-15T10:03:01Z","message":{"role":"user","content":"This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation."}}
{"type":"user","timestamp":"2026-10-15T10:04:00Z","origin":{"kind":"human"},"message":{"role":"user","content":[{"type":"text","text":"[Image #1] and the api one"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}}
{"type":"assistant","timestamp":"2026-10-15T10:04:05Z","message":{"id":"msg_5","role":"assistant","stop_reason":"tool_use","content":[{"type":"text","text":"On it: https://github.com/example/api/pull/7"},{"type":"tool_use","id":"toolu_5","name":"mcp__claude-in-chrome__navigate","input":{"tabId":1,"url":"https://example.com/x"}}]}}
{"type":"user","timestamp":"2026-10-15T10:04:06Z","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}
`

// detailEnv serves the session panel's routes for a server listening on listen, over a projects dir
// holding the conversation fixture, with the ps table, the terminals' panes and the Show in commands
// a test sets.
type detailEnv struct {
	root, projects, sessions string
	sd                       *sessionDetail
	mux                      *http.ServeMux
	ps                       string
	panes                    []board.TmuxPane
	ran                      [][]string
	said                     string
}

func newDetailEnv(t *testing.T, listen string) *detailEnv {
	t.Helper()
	root := testkit.RealTempDir(t)
	e := &detailEnv{root: root, projects: filepath.Join(root, "claude", "projects"), sessions: filepath.Join(root, "claude", "sessions"), said: "found\n"}
	testkit.WriteFile(t, filepath.Join(e.projects, "-src-web", convID+".jsonl"), detailConversation)
	if err := os.MkdirAll(e.sessions, 0o755); err != nil {
		t.Fatal(err)
	}
	s := server.ServerWith(&configpkg.Config{Listen: listen, AllowRemoteTerminals: true, Hosts: []string{"devbox.example"}, TmuxSocket: "cbt-test",
		ClaudeProjectsDir: e.projects, ClaudeSessionsDir: e.sessions})
	e.sd = newSessionDetail(s)
	e.sd.table = func(context.Context) (string, error) { return e.ps, nil }
	e.sd.panes = func(context.Context, string) ([]board.TmuxPane, error) { return e.panes, nil }
	e.sd.run = func(_ context.Context, argv []string) (string, error) {
		e.ran = append(e.ran, argv)
		return e.said, nil
	}
	e.mux = http.NewServeMux()
	e.mux.HandleFunc("GET /api/sessions/transcript", e.sd.handleTranscript)
	e.mux.HandleFunc("POST /api/sessions/focus", e.sd.handleFocus)
	return e
}

func (e *detailEnv) transcript(t *testing.T, query string) (int, conversation, string) {
	t.Helper()
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/sessions/transcript?"+query, nil))
	var c conversation
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &c); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, c, rec.Body.String()
}

func TestRegisterSessionDetail_OnlyWhereTerminalsAre(t *testing.T) {
	for _, tc := range []struct {
		listen string
		allow  bool
		want   bool
	}{
		{"127.0.0.1:7878", false, true},
		{"0.0.0.0:7878", false, false},
		{"0.0.0.0:7878", true, true},
	} {
		mux := http.NewServeMux()
		registerSessionDetail(server.ServerWith(&configpkg.Config{Listen: tc.listen, AllowRemoteTerminals: tc.allow}), mux)
		for _, route := range []string{"GET /api/sessions/transcript", "POST /api/sessions/focus"} {
			method, path, _ := strings.Cut(route, " ")
			if _, pattern := mux.Handler(httptest.NewRequest(method, path, nil)); (pattern == route) != tc.want {
				t.Errorf("listen %q, allow %v: %s registered %v, want %v", tc.listen, tc.allow, route, pattern != "", tc.want)
			}
		}
	}
}

func TestSessionTranscript(t *testing.T) {
	e := newDetailEnv(t, "127.0.0.1:7878")
	code, c, body := e.transcript(t, "id="+convID)
	if code != http.StatusOK {
		t.Fatalf("%d %s", code, body)
	}
	type msg struct{ role, text, tools string }
	var got []msg
	for _, m := range c.Messages {
		var tools []string
		for _, tl := range m.Tools {
			tools = append(tools, tl.Name+": "+tl.Detail)
		}
		got = append(got, msg{m.Role, m.Text, strings.Join(tools, "; ")})
	}
	want := []msg{
		{"user", "Fix the **export** button\n\nIt breaks on empty lists.", ""},
		{"assistant", "Looking at the export code first.", "Read: /src/web/app/export.ts; Bash: Run the unit tests; Bash: gh pr create --fill"},
		{"assistant", "Fixed it and opened https://github.com/example/web/pull/12; see also https://github.com/example/api/pull/7.", ""},
		{"user", "/ticket PROJ-1", ""},
		{"note", "Conversation compacted", ""},
		{"note", "Continued from an earlier conversation", ""},
		{"user", "[Image #1] and the api one", ""},
		{"assistant", "On it: https://github.com/example/api/pull/7", "mcp__claude-in-chrome__navigate: https://example.com/x"},
		{"note", "Interrupted", ""},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("messages:\n%q\nwant:\n%q", got, want)
	}
	if c.ID != convID || c.CWD != "/src/web" || c.More || c.Messages[0].At != "2026-10-15T10:00:00Z" || c.Size == 0 || c.Modified == "" {
		t.Errorf("conversation %+v", c)
	}
	if want := []string{"https://github.com/example/api/pull/7", "https://github.com/example/web/pull/12"}; !slices.Equal(c.PRs, want) {
		t.Errorf("prs %q, want the one mentioned last first: %q", c.PRs, want)
	}
	for _, leak := range []string{"private thoughts", "Base directory", "subagent", "exportRows", "task-notification", "local-command"} {
		if strings.Contains(body, leak) {
			t.Errorf("the answer holds %q: %s", leak, body)
		}
	}

	if _, last, _ := e.transcript(t, "id="+convID+"&limit=3"); len(last.Messages) != 3 || !last.More || last.Messages[0].Text != "[Image #1] and the api one" {
		t.Errorf("limit 3: %+v", last)
	}
	unchanged := url.Values{"id": {convID}, "size": {fmt.Sprint(c.Size)}, "modified": {c.Modified}}.Encode()
	if code, _, body := e.transcript(t, unchanged); code != http.StatusOK || !strings.Contains(body, `"unchanged":true`) || strings.Contains(body, "messages") {
		t.Errorf("unchanged: %d %s", code, body)
	}

	testkit.AppendTranscript(t, filepath.Join(e.projects, "-src-web", convID+".jsonl"),
		`{"type":"user","timestamp":"2026-10-15T10:05:00Z","origin":{"kind":"human"},"message":{"content":"Review https://github.com/example/web/pull/12 again, and https://github.com/example/docs/pull/3"}}`+"\n"+
			`{"type":"assistant","timestamp":"2026-10-15T10:05:01Z","message":{"id":"m6","content":[{"type":"text","text":"Half`)
	_, next, body := e.transcript(t, unchanged)
	if strings.Contains(body, `"unchanged"`) || next.Messages[len(next.Messages)-1].Role != "user" {
		t.Fatalf("after an append: %s", body)
	}
	if want := []string{"https://github.com/example/docs/pull/3", "https://github.com/example/web/pull/12", "https://github.com/example/api/pull/7"}; !slices.Equal(next.PRs, want) {
		t.Errorf("prs after an append %q, want %q", next.PRs, want)
	}
}

func TestSessionTranscriptLongTexts(t *testing.T) {
	e := newDetailEnv(t, "127.0.0.1:7878")
	long := strings.Repeat("é", convText+10)
	path := filepath.Join(e.projects, "-src-web", convID+".jsonl")
	tools := ""
	for i := range convTools + 5 {
		tools += fmt.Sprintf(`{"type":"tool_use","id":"t%d","name":"Read","input":{"file_path":"/f%d"}},`, i, i)
	}
	testkit.WriteFile(t, path, `{"type":"user","message":{"content":"`+long+`"}}`+"\n"+
		`{"type":"assistant","message":{"id":"m","content":[`+strings.TrimSuffix(tools, ",")+`]}}`+"\n")
	_, c, body := e.transcript(t, "id="+convID)
	if len(c.Messages) != 2 {
		t.Fatalf("%s", body)
	}
	if u := c.Messages[0]; !u.Truncated || u.Text != strings.Repeat("é", convText)+"…" {
		t.Errorf("long prompt: truncated %v, %d runes", u.Truncated, len([]rune(u.Text)))
	}
	if a := c.Messages[1]; len(a.Tools) != convTools || a.ToolsMore != 5 || a.Tools[0].Detail != "/f5" {
		t.Errorf("tools: %d kept, %d more, first %+v", len(a.Tools), a.ToolsMore, a.Tools[0])
	}
}

// The request names a session id, which only the index of claude_projects_dir turns into a file.
func TestSessionTranscriptStaysInTheProjectsDir(t *testing.T) {
	e := newDetailEnv(t, "127.0.0.1:7878")
	outside := testkit.RealTempDir(t)
	const linked, fileLinked = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
	testkit.WriteFile(t, filepath.Join(outside, linked+".jsonl"), `{"type":"user","message":{"content":"secret"}}`+"\n")
	testkit.WriteFile(t, filepath.Join(outside, fileLinked+".jsonl"), `{"type":"user","message":{"content":"secret"}}`+"\n")
	if err := os.Symlink(outside, filepath.Join(e.projects, "-elsewhere")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, fileLinked+".jsonl"), filepath.Join(e.projects, "-src-web", fileLinked+".jsonl")); err != nil {
		t.Fatal(err)
	}
	for query, want := range map[string]int{
		"id=" + linked:     http.StatusNotFound,
		"id=" + fileLinked: http.StatusNotFound,
		"id=ffffffff-ffff-4fff-8fff-ffffffffffff":                                       http.StatusNotFound,
		"id=" + url.QueryEscape("../-src-web/"+convID):                                  http.StatusBadRequest,
		"id=" + url.QueryEscape(filepath.Join(e.projects, "-src-web", convID+".jsonl")): http.StatusBadRequest,
		"id=":                         http.StatusBadRequest,
		"id=" + convID + "&limit=0":   http.StatusBadRequest,
		"id=" + convID + "&limit=201": http.StatusBadRequest,
		"id=" + convID + "&limit=x":   http.StatusBadRequest,
	} {
		if code, _, body := e.transcript(t, query); code != want || strings.Contains(body, "secret") {
			t.Errorf("%s: %d %s, want %d", query, code, body, want)
		}
	}
	if e.sd.index.ByID[linked] == "" {
		t.Error("the index left out the linked project dir: the containment check was not tried")
	}
}

// focusEnv is a detail env with a live claude registered, the ps table showing it in host, which
// is a line of the table after "<pid> <ppid> <tty> claude".
func focusEnv(t *testing.T, listen, host string) (*detailEnv, int) {
	t.Helper()
	e := newDetailEnv(t, listen)
	pid, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.sessions, pid, ledger.ClaudeProc{PID: pid, SessionID: convID, ProcStart: start, Kind: "interactive", Status: ClaudeIdle, Tmux: "work:@1.%7"})
	e.ps = fmt.Sprintf("%d 1 %s\n", pid, host)
	return e, pid
}

// focus posts a Show in request from remote, addressed to 127.0.0.1:7878 unless headers name
// another Host.
func (e *detailEnv) focus(t *testing.T, body map[string]any, remote string, headers map[string]string) (int, focusResult, string) {
	t.Helper()
	data, _ := json.Marshal(body)
	req := httptest.NewRequest("POST", "/api/sessions/focus", strings.NewReader(string(data)))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr, req.Host = remote, "127.0.0.1:7878"
	for k, v := range headers {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	var res focusResult
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, res, rec.Body.String()
}

func TestSessionFocus(t *testing.T) {
	const local = "127.0.0.1:50000"
	for _, tc := range []struct {
		name, host, focus, app, last string
		found                        bool
	}{
		{"JetBrains", "ttys026 claude __CFBundleIdentifier=com.jetbrains.goland TERMINAL_EMULATOR=JetBrains-JediTerm", FocusApp, "GoLand", "com.jetbrains.goland", false},
		{"iTerm2", "ttys003 claude TERM_PROGRAM=iTerm.app ITERM_SESSION_ID=w0t1p0:0B7F0D4E-6C1A-4B1E-9F3A-2C9E8E5D7A11", focusExact, "iTerm2", "0B7F0D4E-6C1A-4B1E-9F3A-2C9E8E5D7A11", true},
		{"Terminal", "ttys007 claude TERM_PROGRAM=Apple_Terminal __CFBundleIdentifier=com.apple.Terminal", focusExact, "Terminal", "/dev/ttys007", true},
	} {
		e, pid := focusEnv(t, "127.0.0.1:7878", tc.host)
		code, res, body := e.focus(t, map[string]any{"pid": pid}, local, nil)
		if code != http.StatusOK || !res.OK || res.Focus != tc.focus || res.App != tc.app || res.DryRun {
			t.Errorf("%s: %d %s", tc.name, code, body)
			continue
		}
		if len(e.ran) != 1 || e.ran[0][len(e.ran[0])-1] != tc.last || slices.Contains(e.ran[0], fmt.Sprint(pid)) {
			t.Errorf("%s: ran %q", tc.name, e.ran)
		}
		if (res.Found != nil) != (tc.focus == focusExact) || res.Found != nil && *res.Found != tc.found {
			t.Errorf("%s: found %v", tc.name, res.Found)
		}
		if tc.name == "iTerm2" && (e.ran[0][0] != "osascript" || !slices.Contains(e.ran[0], `if unique id of s is item 1 of argv then`)) {
			t.Errorf("iTerm2 argv %q", e.ran[0])
		}
	}

	e, pid := focusEnv(t, "127.0.0.1:7878", "ttys003 claude TERM_PROGRAM=iTerm.app ITERM_SESSION_ID=w0t1p0:0B7F0D4E-6C1A-4B1E-9F3A-2C9E8E5D7A11")
	e.said = "missing\n"
	if code, res, body := e.focus(t, map[string]any{"id": convID}, local, nil); code != http.StatusOK || res.Found == nil || *res.Found {
		t.Errorf("a closed iTerm2 session, by id: %d %s", code, body)
	}
	e.panes = []board.TmuxPane{{Session: "adhoc-claude-1", PaneID: "%1", PanePID: pid, Kind: "claude"}}
	if code, _, body := e.focus(t, map[string]any{"pid": pid}, local, nil); code != http.StatusConflict || !strings.Contains(body, `"name":"adhoc-claude-1"`) {
		t.Errorf("a session in Workbench's terminals: %d %s", code, body)
	}
	if len(e.ran) != 1 {
		t.Errorf("ran %q", e.ran)
	}
}

func TestSessionFocusOtherTmuxRunsNothing(t *testing.T) {
	e, pid := focusEnv(t, "127.0.0.1:7878", "ttys011 claude TERM_PROGRAM=tmux TMUX=/private/tmp/tmux-501/default,900,4 TMUX_PANE=%7")
	code, res, body := e.focus(t, map[string]any{"pid": pid}, "127.0.0.1:50000", nil)
	if code != http.StatusOK || res.Focus != focusNone || res.Attach != "tmux -S /private/tmp/tmux-501/default attach -t =work" || len(e.ran) != 0 {
		t.Errorf("%d %s, ran %q", code, body, e.ran)
	}
}

func TestSessionFocusDryRun(t *testing.T) {
	t.Setenv("CB_REVEAL_DRYRUN", "1")
	e, pid := focusEnv(t, "127.0.0.1:7878", "ttys026 claude __CFBundleIdentifier=com.jetbrains.goland")
	code, res, body := e.focus(t, map[string]any{"pid": pid}, "[::1]:50000", map[string]string{"Host": "localhost:7878"})
	if code != http.StatusOK || !res.DryRun || !slices.Equal(res.Argv, []string{"open", "-b", "com.jetbrains.goland"}) || len(e.ran) != 0 {
		t.Errorf("%d %s, ran %q", code, body, e.ran)
	}
}

func TestSessionFocusRefusals(t *testing.T) {
	const host = "ttys026 claude __CFBundleIdentifier=com.jetbrains.goland"
	e, pid := focusEnv(t, "127.0.0.1:7878", host)
	for _, tc := range []struct {
		name    string
		body    map[string]any
		remote  string
		headers map[string]string
		code    int
	}{
		{"from another machine", map[string]any{"pid": pid}, "192.0.2.7:50000", nil, http.StatusForbidden},
		{"from another site", map[string]any{"pid": pid}, "127.0.0.1:50000", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
		{"by the name others use", map[string]any{"pid": pid}, "127.0.0.1:50000", map[string]string{"Host": "devbox.example"}, http.StatusForbidden},
		{"through a proxy on this machine", map[string]any{"pid": pid}, "127.0.0.1:50000", map[string]string{"X-Forwarded-For": "192.0.2.7"}, http.StatusForbidden},
		{"an unknown pid", map[string]any{"pid": reapedPID(t)}, "127.0.0.1:50000", nil, http.StatusNotFound},
		{"an unknown conversation", map[string]any{"id": "ffffffff-ffff-4fff-8fff-ffffffffffff"}, "127.0.0.1:50000", nil, http.StatusNotFound},
		{"a pid that is no number", map[string]any{"pid": "1; rm -rf ~"}, "127.0.0.1:50000", nil, http.StatusBadRequest},
		{"init", map[string]any{"pid": 1}, "127.0.0.1:50000", nil, http.StatusBadRequest},
		{"no session named", map[string]any{"id": "../x"}, "127.0.0.1:50000", nil, http.StatusBadRequest},
	} {
		if code, _, body := e.focus(t, tc.body, tc.remote, tc.headers); code != tc.code {
			t.Errorf("%s: %d %s, want %d", tc.name, code, body, tc.code)
		}
	}
	remote, rpid := focusEnv(t, "0.0.0.0:7878", host) // a listener others reach, with remote terminals allowed
	if code, _, body := remote.focus(t, map[string]any{"pid": rpid}, "127.0.0.1:50000", nil); code != http.StatusForbidden {
		t.Errorf("off a loopback listener: %d %s", code, body)
	}
	if len(e.ran)+len(remote.ran) != 0 {
		t.Errorf("refused requests ran %q %q", e.ran, remote.ran)
	}
}
