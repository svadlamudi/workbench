//go:build darwin || linux

package review

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// The made-up tools of the Slack tests: a plugin's MCP server that reads Slack, and a claude.ai
// connector that reacts.
const (
	slReadThread  = "mcp__plugin_acme-ctx_ctx__slack-thread"
	slReadHistory = "mcp__plugin_acme-ctx_ctx__slack-history"
	slReact       = "mcp__claude_ai_Chat__chat_add_reaction"
	slLink        = "https://acme.slack.com/archives/C0123ABCD/p1700000000123456"
	slAPI12       = "https://github.com/acme/api/pull/12"
	slWeb7        = "https://github.com/acme/web/pull/7"
)

// slackEnv is a server whose agents' claude is testdata/slack/claude.sh, logging to claude.log, with
// slack set to the plugin acme-ctx's read tools (agent_plugins its folder) and the connector's reaction.
type slackEnv struct {
	srv  *serverpkg.Server
	mux  *http.ServeMux
	a    *agentrun.FakeAgentHost
	sl   *reviewSlack
	root string
	log  string
	plug string
}

// newSlackEnv sets slack up on srv, whose routes mux serves, the stand-in claude logging into root.
func newSlackEnv(t *testing.T, srv *serverpkg.Server, mux *http.ServeMux, root string) *slackEnv {
	t.Helper()
	e := &slackEnv{srv: srv, mux: mux, a: agentrun.UseFakeAgentHost(srv), sl: slackOf(srv), root: root, log: filepath.Join(root, "slack-claude.log")}
	if e.sl == nil {
		t.Fatal("no Slack routes on the server")
	}
	script, err := filepath.Abs(filepath.Join("testdata", "slack", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	e.plug = agentrun.WritePlugin(t, filepath.Join(root, "plugins", "ctx"), `{"name": "acme-ctx"}`, map[string]string{".mcp.json": `{"mcpServers": {"ctx": {"type": "http", "url": "https://ctx.example.com/mcp"}}}`})
	srv.Cfg.AgentCmd = []string{"/bin/sh", script}
	srv.Cfg.AgentPlugins = []string{e.plug}
	srv.Cfg.Slack = &configpkg.SlackConfig{ReadTools: []string{slReadThread, slReadHistory}, ReactTool: slReact}
	e.streams("message", "done")
	return e
}

// streams has the stand-in play read-<read>.jsonl for a read (the Nth of a list for the Nth read
// from now) and react-<react>.jsonl for a reaction.
func (e *slackEnv) streams(read, react string) {
	os.Remove(e.log + ".reads")
	e.a.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + e.root, "AG_LOG=" + e.log, "SL_READ=" + read, "SL_REACT=" + react, agentrun.AgentConnectorsEnv + "=true"}
}

// calls are the stand-in's calls: its directory (cwd=...), the connectors' variable (connectors=...)
// and its arguments, each.
func (e *slackEnv) calls(t *testing.T) [][]string {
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

// post posts body to path: the code and the JSON answer.
func (e *slackEnv) post(t *testing.T, path string, body any) (int, map[string]any) {
	t.Helper()
	rec := testkit.Call(t, e.mux, "POST", path, body)
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		out = map[string]any{"error": strings.TrimSpace(rec.Body.String())}
	}
	return rec.Code, out
}

// mark is the message of l as kept.
func (e *slackEnv) mark(t *testing.T, link string) slackMark {
	t.Helper()
	l, err := slackLinkOf(link)
	if err != nil {
		t.Fatal(err)
	}
	e.sl.mu.Lock()
	defer e.sl.mu.Unlock()
	m, ok := e.sl.mark(l.id())
	if !ok {
		t.Fatalf("no message %s kept", link)
	}
	return m
}

// A Slack message's link is read as Slack spells a permalink: its channel and timestamp, a reply's
// thread, the other parameters dropped; anything else is refused.
func TestSlackLinkOf(t *testing.T) {
	for in, want := range map[string]slackLink{
		slLink: {Link: slLink, Channel: "C0123ABCD", TS: "1700000000.123456"},
		"  https://Acme.Slack.com/archives/C0123ABCD/p1700000000123456?cid=C0123ABCD#x ": {Link: slLink, Channel: "C0123ABCD", TS: "1700000000.123456"},
		slLink + "?thread_ts=1699999999.000100&cid=C0123ABCD": {Link: slLink + "?thread_ts=1699999999.000100&cid=C0123ABCD", Channel: "C0123ABCD",
			TS: "1700000000.123456", Thread: "1699999999.000100"},
		slLink + "?thread_ts=1700000000.123456":                            {Link: slLink, Channel: "C0123ABCD", TS: "1700000000.123456"},
		"https://acme.enterprise.slack.com/archives/G01/p1700000000000001": {Link: "https://acme.enterprise.slack.com/archives/G01/p1700000000000001", Channel: "G01", TS: "1700000000.000001"},
	} {
		if got, err := slackLinkOf(in); err != nil || got != want {
			t.Errorf("%q: %+v %v, want %+v", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "PROJ-1", "http://acme.slack.com/archives/C0123ABCD/p1700000000123456", "https://slack.com.evil.example/archives/C1/p1700000000123456",
		"https://acme.slack.com/archives/c0123/p1700000000123456", "https://acme.slack.com/archives/C0123ABCD/1700000000123456",
		"https://acme.slack.com/archives/C0123ABCD/p1700000000123456?thread_ts=now", "https://u@acme.slack.com/archives/C0123ABCD/p1700000000123456",
		"https://acme.slack.com:8443/archives/C0123ABCD/p1700000000123456"} {
		if l, err := slackLinkOf(bad); err == nil {
			t.Errorf("%q is taken: %+v", bad, l)
		}
	}
}

// The read turn's answer is the text between its tags, its error in its words, nothing else; a
// message's PRs are its GitHub links, each once whatever their case; a reaction is added only on
// <done/>.
func TestSlackAnswers(t *testing.T) {
	for answer, want := range map[string]string{
		"Sure:\n<message>\nhi <https://x|y>\n</message>\nDone.": "hi <https://x|y>",
		"<message>\nquoted </message> inside\n</message>":       "quoted </message> inside",
		"<message>\ncut short":                                  "cut short",
	} {
		if got, err := slackMessageText(answer); err != nil || got != want {
			t.Errorf("%q: %q %v, want %q", answer, got, err, want)
		}
	}
	for answer, want := range map[string]string{"<error>not_in_channel</error>": "could not be read: not_in_channel", "<message>\n \n</message>": "empty",
		"I could not find it.": "holds no message"} {
		if _, err := slackMessageText(answer); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v, want %q", answer, err, want)
		}
	}
	text := "PROJ-1 <https://github.com/acme/api/pull/12|api#12>, https://github.com/acme/api/pull/12/files, HTTPS://GITHUB.COM/ACME/API/pull/12, https://github.com/acme/web/pull/7#discussion_r1"
	if got := slackLinkedPRs(text); !slices.Equal(got, []string{slAPI12, slWeb7}) {
		t.Errorf("PRs %q", got)
	}
	bare := "[PROJ-42] Store it\n• github.com/acme/api/pull/12\n• www.github.com/acme/web/pull/7, notgithub.com/x/y/pull/1 https://example.com/github.com/x/y/pull/2"
	if got := slackLinkedPRs(bare); !slices.Equal(got, []string{slAPI12, slWeb7}) {
		t.Errorf("PRs of links without https:// %q", got)
	}
	if slackReacted("<done/>") != nil || slackReacted("<error>missing_scope</error>") == nil || slackReacted("Done!") == nil {
		t.Error("a reaction's answers are misread")
	}
	for _, tc := range []struct {
		res  github.GithubPosted
		ask  *github.GithubReviewAsk
		want bool
	}{
		{github.GithubPosted{OK: true, Event: "comment", Posted: 1}, nil, true},
		{github.GithubPosted{OK: true, Event: "approve", Folded: 1}, &github.GithubReviewAsk{Event: "approve"}, true},
		{github.GithubPosted{OK: true, Event: "approve"}, &github.GithubReviewAsk{Event: "approve", Body: "LGTM"}, true},
		{github.GithubPosted{OK: true, Event: "request_changes"}, &github.GithubReviewAsk{Event: "request_changes"}, true},
		{github.GithubPosted{OK: true, Event: "approve"}, &github.GithubReviewAsk{Event: "approve", Body: "  "}, false},
		{github.GithubPosted{OK: true, Event: "approve"}, nil, false},
	} {
		if got := slackCommented(tc.res, tc.ask); got != tc.want {
			t.Errorf("%+v %+v: commented %v", tc.res, tc.ask, got)
		}
	}
}

// slack is checked as a start checks it: MCP tools of a plugin or a connector, each once, a reaction
// tool only with read tools, reactions spelled as Slack spells them; set, it fills in the reactions,
// and without read tools it is off.
func TestSlackConfig(t *testing.T) {
	for _, s := range []*configpkg.SlackConfig{nil, {ReadTools: []string{slReadThread}}, {ReadTools: []string{slReadThread, slReadHistory}, ReactTool: slReact, Looking: "eyes", Commented: "white_check_mark"}} {
		if err := s.Check(); err != nil {
			t.Errorf("%+v: %v", s, err)
		}
	}
	for want, s := range map[string]*configpkg.SlackConfig{
		"not an MCP tool":          {ReadTools: []string{"Read"}},
		"read_tools[0]":            {ReadTools: []string{"mcp__plugin_acme-ctx_ctx"}},
		"slack.react_tool":         {ReadTools: []string{slReadThread}, ReactTool: "mcp__slack__add_reaction"},
		"named twice":              {ReadTools: []string{slReadThread, slReadThread}},
		"needs slack.read_tools":   {ReactTool: slReact},
		"slack.looking \":eyes:\"": {ReadTools: []string{slReadThread}, Looking: ":eyes:"},
		"more than 8":              {ReadTools: []string{"mcp__claude_ai_A__1", "mcp__claude_ai_A__2", "mcp__claude_ai_A__3", "mcp__claude_ai_A__4", "mcp__claude_ai_A__5", "mcp__claude_ai_A__6", "mcp__claude_ai_A__7", "mcp__claude_ai_A__8", "mcp__claude_ai_A__9"}},
	} {
		if err := s.Check(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%+v: %v, want %q", s, err, want)
		}
	}
	c := &configpkg.Config{Builtin: &configpkg.SettingDefaults{}, Slack: &configpkg.SlackConfig{ReadTools: []string{slReadThread}}}
	if s := c.EffectiveSlack(); s == nil || s.Looking != "eyes" || s.Commented != "memo" || s.ReactTool != "" {
		t.Errorf("the defaults: %+v", s)
	}
	for _, c := range []*configpkg.Config{{Builtin: &configpkg.SettingDefaults{}}, {Builtin: &configpkg.SettingDefaults{}, Slack: &configpkg.SlackConfig{Looking: "eyes"}}} {
		if c.EffectiveSlack() != nil {
			t.Errorf("%+v has Slack", c.Slack)
		}
	}
}

// Add Slack PRs reads the message with a restricted claude turn allowed the read tools alone, the
// plugin that serves them loaded and the connectors kept out; it answers the message's text and PRs and
// keeps the message in slack.json. The reaction goes in a turn allowed the reaction tool alone, the
// connectors on for it, once: asked again it is there already.
func TestSlackReadAndLook(t *testing.T) {
	r := NewReviewEnv(t)
	e := newSlackEnv(t, r.Srv, r.Mux, r.Root)

	code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink + "?cid=C0123ABCD"})
	wantText := ":pr: [PROJ-12]: Export invoices\nApi: <https://github.com/acme/api/pull/12|acme/api#12>\nWeb: https://github.com/acme/web/pull/7"
	if code != http.StatusOK || got["text"] != wantText || got["link"] != slLink || got["channel"] != "C0123ABCD" || got["ts"] != "1700000000.123456" || got["react"] != true ||
		!slices.Equal(anyStrings(got["prs"]), []string{slAPI12, slWeb7}) {
		t.Fatalf("read: %d %v", code, got)
	}
	calls := e.calls(t)
	if len(calls) != 1 {
		t.Fatalf("%d calls of claude", len(calls))
	}
	args := calls[0]
	if args[1] != "connectors=false" || !slices.Contains(args, "--restricted") || slices.Contains(args, "--setting-sources") || testkit.ArgAfter(args, "--permission-mode") != "dontAsk" ||
		testkit.ArgAfter(args, "--tools") != "" || testkit.ArgAfter(args, "--model") != configpkg.DefaultTaskModel || testkit.ArgAfter(args, "--effort") != "low" ||
		testkit.ArgAfter(args, "--plugin-dir") != e.plug || slices.Contains(args, "--strict-mcp-config") || !slices.Contains(args, "--no-session-persistence") ||
		testkit.ArgAfter(args, "--system-prompt") != slackReadRules || args[len(args)-2] != "--" {
		t.Errorf("read args %q", args)
	}
	if i := slices.Index(args, "--allowedTools"); i < 0 || !slices.Equal(args[i+1:i+3], []string{slReadThread, slReadHistory}) || args[i+3] != "--system-prompt" {
		t.Errorf("the read turn's tools: %q", args)
	}
	if prompt := args[len(args)-1]; !strings.Contains(prompt, slLink) || !strings.Contains(prompt, "channel C0123ABCD, timestamp 1700000000.123456") {
		t.Errorf("read prompt %q", prompt)
	}
	if m := e.mark(t, slLink); !slices.Equal(m.PRs, []string{slAPI12, slWeb7}) || m.Read.IsZero() || !m.Looking.IsZero() {
		t.Errorf("kept %+v", m)
	}
	var st slackState
	if err := json.Unmarshal([]byte(testkit.ReadText(t, filepath.Join(r.Root, "config", "reviews", slackStateFile))), &st); err != nil || len(st.Messages) != 1 ||
		st.Messages[0].Link != slLink {
		t.Errorf("slack.json: %+v %v", st, err)
	}

	code, got = e.post(t, "/api/reviews/slack/react", map[string]string{"link": slLink})
	if code != http.StatusOK || got["added"] != true || got["already"] != false {
		t.Fatalf("react: %d %v", code, got)
	}
	args = e.calls(t)[1]
	if args[1] != "connectors=true" || slices.Contains(args, "--restricted") || slices.Contains(args, "--strict-mcp-config") || testkit.ArgAfter(args, "--setting-sources") != "user" ||
		testkit.ArgAfter(args, "--tools") != "" || testkit.ArgAfter(args, "--permission-mode") != "dontAsk" ||
		slices.Contains(args, "--plugin-dir") || testkit.ArgAfter(args, "--allowedTools") != slReact || testkit.ArgAfter(args, "--system-prompt") != slackReactRules ||
		!strings.Contains(args[len(args)-1], "Add the reaction eyes to this Slack message: "+slLink) {
		t.Errorf("react args %q", args)
	}
	if m := e.mark(t, slLink); m.Looking.IsZero() {
		t.Errorf("the reaction was not recorded: %+v", m)
	}
	if code, got = e.post(t, "/api/reviews/slack/react", map[string]string{"link": slLink}); code != http.StatusOK || got["already"] != true || len(e.calls(t)) != 2 {
		t.Errorf("react again: %d %v, %d calls", code, got, len(e.calls(t)))
	}

	// read again, the message keeps its reaction
	if code, _ = e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusOK || e.mark(t, slLink).Looking.IsZero() {
		t.Errorf("read again: %d %+v", code, e.mark(t, slLink))
	}
	costs := e.a.Tidied()
	if costs != 3 {
		t.Errorf("%d costs counted in the spend, want 3", costs)
	}
}

// A read whose turn called no tool and answered no message, as when the plugin's MCP server had not
// connected yet, is asked again once: the second answer stands, and a second such answer is 502. A
// turn that called its tool and failed is not asked again.
func TestSlackReadRetry(t *testing.T) {
	r := NewReviewEnv(t)
	e := newSlackEnv(t, r.Srv, r.Mux, r.Root)
	e.streams("notools,message", "done")
	if code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusOK || len(e.calls(t)) != 2 ||
		!slices.Equal(anyStrings(got["prs"]), []string{slAPI12, slWeb7}) {
		t.Errorf("asked again: %d %v, %d calls", code, got, len(e.calls(t)))
	}
	e.streams("notools", "done")
	if code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusBadGateway || len(e.calls(t)) != 4 ||
		!strings.Contains(got["error"].(string), "holds no message") {
		t.Errorf("twice without a tool: %d %v, %d calls", code, got, len(e.calls(t)))
	}
	e.streams("unread", "done")
	if code, _ := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusBadGateway || len(e.calls(t)) != 5 {
		t.Errorf("a read that called its tool and failed: %d, %d calls", code, len(e.calls(t)))
	}
}

// A read whose MCP server is signed out or failed stops on claude's init line: 424 with the server,
// in one call of claude (no asking again), nothing kept; a stand-in that hangs after its init line
// proves claude is stopped there and not left to its timeout. A server connected, missing, not
// listed, or another server signed out reads as before. A reaction through a signed-out connector
// is 502 in the same words and is not recorded.
func TestSlackNeedsSignIn(t *testing.T) {
	const (
		needsAuth = "the MCP server plugin:acme-ctx:ctx needs you to sign in: run /mcp in a Claude Code terminal, sign in to it, then try again"
		failed    = "the MCP server plugin:acme-ctx:ctx failed to connect: run /mcp in a Claude Code terminal, reconnect it, then try again"
	)
	for _, tc := range []struct {
		stream  string
		code    int
		err     string
		status  string
		calls   int
		timeout time.Duration
	}{
		{stream: "needsauth", code: http.StatusFailedDependency, err: needsAuth, status: "needs-auth", calls: 1},
		{stream: "failed", code: http.StatusFailedDependency, err: failed, status: "failed", calls: 1},
		{stream: "connected", code: http.StatusOK, calls: 1},
		{stream: "message", code: http.StatusOK, calls: 1},
		{stream: "notools,message", code: http.StatusOK, calls: 2},
		{stream: "noinit", code: http.StatusOK, calls: 1},
		{stream: "needsauth-other", code: http.StatusOK, calls: 1},
		{stream: "needsauth-hang", code: http.StatusFailedDependency, err: needsAuth, status: "needs-auth", calls: 1, timeout: 20 * time.Second},
	} {
		t.Run(tc.stream, func(t *testing.T) {
			r := NewReviewEnv(t)
			e := newSlackEnv(t, r.Srv, r.Mux, r.Root)
			if tc.timeout > 0 {
				e.sl.timeout = tc.timeout
			}
			e.streams(tc.stream, "done")
			code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink})
			if n := len(e.calls(t)); code != tc.code || n != tc.calls {
				t.Fatalf("%d %v, %d calls of claude; want %d, %d calls", code, got, n, tc.code, tc.calls)
			}
			e.sl.mu.Lock()
			kept := len(e.sl.marks)
			e.sl.mu.Unlock()
			if tc.code == http.StatusOK {
				if !slices.Equal(anyStrings(got["prs"]), []string{slAPI12, slWeb7}) || kept != 1 {
					t.Errorf("read: %v, %d kept", got, kept)
				}
				return
			}
			mcp, _ := got["mcp"].(map[string]any)
			if got["error"] != tc.err || mcp["server"] != "plugin:acme-ctx:ctx" || mcp["status"] != tc.status || kept != 0 {
				t.Errorf("blocked: %v, %d kept", got, kept)
			}
		})
	}

	r := NewReviewEnv(t)
	e := newSlackEnv(t, r.Srv, r.Mux, r.Root)
	e.streams("message", "needsauth")
	if code, _ := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusOK {
		t.Fatalf("read: %d", code)
	}
	if code, got := e.post(t, "/api/reviews/slack/react", map[string]string{"link": slLink}); code != http.StatusBadGateway ||
		got["error"] != "cannot add :eyes: to the Slack message: the MCP server claude.ai Chat needs you to sign in: run /mcp in a Claude Code terminal, sign in to it, then try again" ||
		!e.mark(t, slLink).Looking.IsZero() || len(e.calls(t)) != 2 {
		t.Errorf("react signed out: %d %v, %d calls", code, got, len(e.calls(t)))
	}
}

// What a read or a reaction cannot do: a message linking no PR is 422 with its text and kept nowhere,
// one claude cannot read 502 in its words, a reaction refused 502 and not recorded, a reaction to a
// message never read 404, a bad link 400; with no read tools both routes are 503 and run no claude, and
// without a reaction tool a read says so and a reaction is 503. A read tool no loaded plugin serves
// fails before claude runs.
func TestSlackRefusals(t *testing.T) {
	r := NewReviewEnv(t)
	e := newSlackEnv(t, r.Srv, r.Mux, r.Root)
	other := "https://acme.slack.com/archives/C0123ABCD/p1700000000999999"

	e.streams("nopr", "done")
	if code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": other}); code != http.StatusUnprocessableEntity || got["text"] != "Lunch at noon?" ||
		!strings.Contains(got["error"].(string), "links no pull request") {
		t.Errorf("no PR: %d %v", code, got)
	}
	if code, _ := e.post(t, "/api/reviews/slack/react", map[string]string{"link": other}); code != http.StatusNotFound {
		t.Errorf("a reaction to a message not kept: %d", code)
	}
	e.streams("unread", "done")
	if code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusBadGateway || !strings.Contains(got["error"].(string), "channel_not_found") {
		t.Errorf("unread: %d %v", code, got)
	}
	e.streams("message", "refused")
	if code, _ := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusOK {
		t.Fatalf("read: %d", code)
	}
	if code, got := e.post(t, "/api/reviews/slack/react", map[string]string{"link": slLink}); code != http.StatusBadGateway ||
		got["error"] != "cannot add :eyes: to the Slack message: missing_scope" || !e.mark(t, slLink).Looking.IsZero() {
		t.Errorf("refused: %d %v", code, got)
	}
	if code, _ := e.post(t, "/api/reviews/slack", map[string]string{"link": "https://example.com/x"}); code != http.StatusBadRequest {
		t.Errorf("a bad link: %d", code)
	}
	runs := len(e.calls(t))

	e.srv.Cfg.Slack.ReactTool = ""
	if code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusOK || got["react"] != false {
		t.Errorf("no reaction tool: %d %v", code, got)
	}
	if code, _ := e.post(t, "/api/reviews/slack/react", map[string]string{"link": slLink}); code != http.StatusServiceUnavailable {
		t.Errorf("a reaction without its tool: %d", code)
	}
	e.srv.Cfg.Slack = nil
	for _, path := range []string{"/api/reviews/slack", "/api/reviews/slack/react"} {
		if code, got := e.post(t, path, map[string]string{"link": slLink}); code != http.StatusServiceUnavailable || !strings.Contains(got["error"].(string), "slack.read_tools") {
			t.Errorf("%s off: %d %v", path, code, got)
		}
	}
	e.srv.Cfg.Slack = &configpkg.SlackConfig{ReadTools: []string{"mcp__plugin_acme-other_ctx__slack-thread"}}
	if code, got := e.post(t, "/api/reviews/slack", map[string]string{"link": slLink}); code != http.StatusBadGateway || !strings.Contains(got["error"].(string), "no plugin agent_plugins loads") {
		t.Errorf("a tool of no plugin: %d %v", code, got)
	}
	if n := len(e.calls(t)); n != runs+1 {
		t.Errorf("%d more calls of claude, want the one read", n-runs)
	}
}

// A review Submit to GitHub… posts with comments adds the commented reaction to each message the
// board read its PR from, in the background and once; a review that says nothing, an approval with
// no words, adds none.
func TestSlackCommentedOnReview(t *testing.T) {
	g := github.NewGHReviewEnv(t)
	e := newSlackEnv(t, g.Srv, g.Mux, g.Root)
	webMsg := "https://acme.slack.com/archives/C0123ABCD/p1700000000000009"
	e.sl.mu.Lock()
	for link, prs := range map[string][]string{slLink: {testkit.RvSvc175, testkit.RvSvc178}, webMsg: {testkit.RvWeb9}} {
		l, _ := slackLinkOf(link)
		e.sl.keep(l, prs)
	}
	e.sl.mu.Unlock()

	ghReviewEnvDrafts(g)
	if code, _, body, _ := ghReviewEnvPost(g, t, map[string]any{"ids": []string{}, "reviews": []map[string]any{{"url": testkit.RvWeb9, "event": "approve"}}}); code != http.StatusOK {
		t.Fatalf("approve: %d %s", code, body)
	}
	e.sl.bg.Wait()
	if n := len(e.calls(t)); n != 0 {
		t.Errorf("an approval with nothing in it ran claude %d times", n)
	}

	ghReviewEnvDrafts(g, rvDraft("d1", "svc-175/pkg/x.go", github.SideNew, 12, 12, "Why new()?"))
	if code, _, body, _ := ghReviewEnvPost(g, t, map[string]any{"ids": []string{"d1"}}); code != http.StatusOK {
		t.Fatalf("post: %d %s", code, body)
	}
	e.sl.bg.Wait()
	calls := e.calls(t)
	if len(calls) != 1 || testkit.ArgAfter(calls[0], "--allowedTools") != slReact || !strings.Contains(calls[0][len(calls[0])-1], "Add the reaction memo to this Slack message: "+slLink) {
		t.Fatalf("calls %q", calls)
	}
	if m := e.mark(t, slLink); m.Commented.IsZero() || !m.Looking.IsZero() {
		t.Errorf("after the review: %+v", m)
	}
	if m := e.mark(t, webMsg); !m.Commented.IsZero() {
		t.Errorf("the other message: %+v", m)
	}

	ghReviewEnvDrafts(g)
	if code, _, body, _ := ghReviewEnvPost(g, t, map[string]any{"ids": []string{}, "reviews": []map[string]any{{"url": testkit.RvSvc178, "event": "request_changes", "body": "Not yet."},
		{"url": testkit.RvWeb9, "event": "comment", "body": "One thing."}}}); code != http.StatusOK {
		t.Fatalf("request changes: %d %s", code, body)
	}
	e.sl.bg.Wait()
	calls = e.calls(t)
	if len(calls) != 2 || !strings.Contains(calls[1][len(calls[1])-1], webMsg) || e.mark(t, webMsg).Commented.IsZero() {
		t.Errorf("once per message: calls %q", calls)
	}
}

// The messages kept are those read or reacted to within slackKeep, at most slackMaxKept, the latest.
func TestSlackPrune(t *testing.T) {
	now := time.Date(2026, 11, 19, 12, 0, 0, 0, time.UTC)
	marks := []slackMark{
		{slackLink: slackLink{Channel: "C1", TS: "1.1"}, Read: now.Add(-40 * 24 * time.Hour)},
		{slackLink: slackLink{Channel: "C1", TS: "1.2"}, Read: now.Add(-40 * 24 * time.Hour), Commented: now.Add(-time.Hour)},
		{slackLink: slackLink{Channel: "C1", TS: "1.3"}, Read: now.Add(-2 * time.Hour)},
	}
	got := slackPrune(marks, now)
	if len(got) != 2 || got[0].TS != "1.3" || got[1].TS != "1.2" {
		t.Errorf("pruned %+v", got)
	}
	var many []slackMark
	for i := range slackMaxKept + 3 {
		many = append(many, slackMark{slackLink: slackLink{Channel: "C1", TS: "2." + string(rune('a'+i%26))}, Read: now.Add(-time.Duration(i) * time.Minute)})
	}
	if got := slackPrune(many, now); len(got) != slackMaxKept || !got[len(got)-1].Read.Equal(now) {
		t.Errorf("%d kept, the last read %v", len(got), got[len(got)-1].Read)
	}
}

// anyStrings is a JSON array of strings as encoding/json decodes it into any.
func anyStrings(v any) []string {
	var out []string
	for _, x := range v.([]any) {
		out = append(out, x.(string))
	}
	return out
}
