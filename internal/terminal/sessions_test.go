//go:build darwin || linux

package terminal

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

func listSessions(t *testing.T, mux http.Handler, workspace string) []termSession {
	t.Helper()
	rec := testkit.Call(t, mux, "GET", "/api/sessions?"+url.Values{"workspace": {workspace}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list: code %d, %s", rec.Code, rec.Body)
	}
	return testkit.Decode[[]termSession](t, rec)
}

// The script is the one place a shell parses anything; pin it.
func TestClaudeScript(t *testing.T) {
	want := `unset CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN ` +
		`CLAUDE_CODE_SSE_PORT CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_EXECPATH CLAUDE_CODE_SESSION_ATTENDED CLAUDE_PID CLAUDE_EFFORT ` +
		`GIT_OPTIONAL_LOCKS; exec claude "$@"`
	if configpkg.ClaudeScript != want {
		t.Errorf("claudeScript = %q", configpkg.ClaudeScript)
	}
}

func TestParseTicketKey(t *testing.T) {
	for in, want := range map[string]string{
		"PROJ-123":   "PROJ-123",
		" proj-123 ": "PROJ-123",
		"AB2-7":      "AB2-7",
		"https://example.atlassian.net/browse/PROJ-123":                                                   "PROJ-123",
		"https://example.atlassian.net/browse/proj-9/":                                                    "PROJ-9",
		"https://example.atlassian.net/browse/PROJ-123?focusedCommentId=1":                                "PROJ-123",
		"example.atlassian.net/browse/PROJ-5":                                                             "PROJ-5",
		"https://example.atlassian.net/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-42":        "PROJ-42",
		"https://example.atlassian.net/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-42&x=y#ab": "PROJ-42",
	} {
		if got, ok := ParseTicketKey(in); !ok || got != want {
			t.Errorf("parseTicketKey(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	for _, in := range []string{
		"", "PROJ", "PROJ-", "-123", "123-PROJ", "S-1", "PROJ-1 PROJ-2", "PROJ-1;", "PROJ_1", "$(id)-1",
		"https://example.atlassian.net/browse/", "https://github.com/acme/api/pull/104",
		"https://x/jira/software/projects/PROJ/boards/1", "https://x/browse/not-a-key!", "PROJ-123?x",
		"A" + strings.Repeat("B", 60) + "-1",
	} {
		if got, ok := ParseTicketKey(in); ok {
			t.Errorf("parseTicketKey(%q) accepted %q", in, got)
		}
	}
}

// A ticket's launch: its first prompt the ticket operation's message (the example profile's,
// /ticket) and the extra instructions, run by claude through the login shell, or by ticket_command.
func TestNewTicketLaunch(t *testing.T) {
	cfg := configpkg.TestConfig(t)
	sh := func(args ...string) []string {
		return append([]string{"/bin/sh", "-lic", configpkg.ClaudeScript, "claude", "--session-id", testkit.TestSessionID}, args...)
	}
	// Each launch's session is the first of its key's, <KEY>-1, which claude is named after too.
	// Settings' ticket_defaults.permission_mode (mode) is the start's, auto while unset, and a pick in the
	// dialog wins over it.
	for _, tc := range []struct {
		name     string
		mode     string
		in       TicketInput
		override []string
		prompt   string
		argv     []string
	}{
		{
			name:   "permission mode set to default in Settings",
			mode:   "default",
			in:     TicketInput{Ticket: "PROJ-123"},
			prompt: "/ticket:ticket PROJ-123",
			argv:   sh("-n", "PROJ-123-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "default", "/ticket:ticket PROJ-123"),
		},
		{
			name:   "permission mode set to auto in Settings",
			mode:   "auto",
			in:     TicketInput{Ticket: "PROJ-123"},
			prompt: "/ticket:ticket PROJ-123",
			argv:   sh("-n", "PROJ-123-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-123"),
		},
		{
			name:   "permission mode set to plan in Settings",
			mode:   "plan",
			in:     TicketInput{Ticket: "PROJ-123"},
			prompt: "/ticket:ticket PROJ-123",
			argv:   sh("-n", "PROJ-123-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "plan", "/ticket:ticket PROJ-123"),
		},
		{
			name:   "a permission mode picked in the dialog wins over Settings'",
			mode:   "plan",
			in:     TicketInput{Ticket: "PROJ-123", PermissionMode: " acceptEdits "},
			prompt: "/ticket:ticket PROJ-123",
			argv:   sh("-n", "PROJ-123-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "acceptEdits", "/ticket:ticket PROJ-123"),
		},
		{
			name:   "key only, the permission mode unset in Settings",
			in:     TicketInput{Ticket: "PROJ-123"},
			prompt: "/ticket:ticket PROJ-123",
			argv:   sh("-n", "PROJ-123-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-123"),
		},
		{
			name:   "key, model, effort and extra instructions",
			in:     TicketInput{Ticket: "proj-123", Model: " claude-opus-5-5[1m] ", Effort: "High", Extra: "\n  Only the backend.\nNo deploy;  \n"},
			prompt: "/ticket:ticket PROJ-123\n\nOnly the backend.\nNo deploy;",
			argv: sh("-n", "PROJ-123-1", "--settings", `{"env":{"CLAUDE_CODE_EFFORT_LEVEL":"high"},"teammateMode":"in-process"}`, "--model", "claude-opus-5-5[1m]",
				"--effort", "high", "--permission-mode", "auto", "/ticket:ticket PROJ-123\n\nOnly the backend.\nNo deploy;"),
		},
		{
			name:   "effort only",
			in:     TicketInput{Ticket: "PROJ-1", Effort: "max"},
			prompt: "/ticket:ticket PROJ-1",
			argv:   sh("-n", "PROJ-1-1", "--settings", `{"env":{"CLAUDE_CODE_EFFORT_LEVEL":"max"},"teammateMode":"in-process"}`, "--effort", "max", "--permission-mode", "auto", "/ticket:ticket PROJ-1"),
		},
		{
			name:   "review effort, after the message and before the extra instructions",
			in:     TicketInput{Ticket: "PROJ-9", Review: " Light ", Extra: "Only the copy."},
			prompt: "/ticket:ticket PROJ-9\n\nReview effort: light\n\nOnly the copy.",
			argv:   sh("-n", "PROJ-9-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-9\n\nReview effort: light\n\nOnly the copy."),
		},
		{
			name:   "review effort auto, which adds nothing",
			in:     TicketInput{Ticket: "PROJ-9", Review: "auto"},
			prompt: "/ticket:ticket PROJ-9",
			argv:   sh("-n", "PROJ-9-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-9"),
		},
		{
			name:   "plan options, after the review effort's line, one block",
			in:     TicketInput{Ticket: "PROJ-9", Review: "high", Plan: " Max ", Planner: "Codex", PlannerEffort: "XHigh", Extra: "Only the copy."},
			prompt: "/ticket:ticket PROJ-9\n\nReview effort: high\nPlan effort: max\nPlanner: codex at xhigh\n\nOnly the copy.",
			argv:   sh("-n", "PROJ-9-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-9\n\nReview effort: high\nPlan effort: max\nPlanner: codex at xhigh\n\nOnly the copy."),
		},
		{
			name:   "a planner alone, at its own effort",
			in:     TicketInput{Ticket: "PROJ-9", Planner: "fable"},
			prompt: "/ticket:ticket PROJ-9\n\nPlanner: fable",
			argv:   sh("-n", "PROJ-9-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-9\n\nPlanner: fable"),
		},
		{
			name:   "plan effort auto and the session, which add nothing",
			in:     TicketInput{Ticket: "PROJ-9", Plan: "auto", Planner: "session"},
			prompt: "/ticket:ticket PROJ-9",
			argv:   sh("-n", "PROJ-9-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-9"),
		},
		{
			name:   "browse link",
			in:     TicketInput{Ticket: "https://example.atlassian.net/browse/PROJ-77", Model: "opus"},
			prompt: "/ticket:ticket PROJ-77",
			argv:   sh("-n", "PROJ-77-1", "--settings", `{"teammateMode":"in-process"}`, "--model", "opus", "--permission-mode", "auto", "/ticket:ticket PROJ-77"),
		},
		{
			name:   "board link",
			in:     TicketInput{Ticket: "https://example.atlassian.net/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-78"},
			prompt: "/ticket:ticket PROJ-78",
			argv:   sh("-n", "PROJ-78-1", "--settings", `{"teammateMode":"in-process"}`, "--permission-mode", "auto", "/ticket:ticket PROJ-78"),
		},
		{
			name:     "ticket_command placeholders",
			in:       TicketInput{Ticket: "PROJ-5", Model: "opus", Extra: "say {key} and {prompt}"},
			override: []string{"/bin/sh", "/qa/fake-claude.sh", "{key}", "--sid={session_id}", "{prompt}"},
			prompt:   "/ticket:ticket PROJ-5\n\nsay {key} and {prompt}",
			argv:     []string{"/bin/sh", "/qa/fake-claude.sh", "PROJ-5", "--sid=" + testkit.TestSessionID, "/ticket:ticket PROJ-5\n\nsay {key} and {prompt}"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg.TicketDefaults.PermissionMode = tc.mode
			l, err := newTicketLaunch(cfg, tc.in, testkit.TestSessionID)
			if err != nil {
				t.Fatal(err)
			}
			argv, standIn := l.argv(testkit.TestSessionID, l.key+"-1", tc.override, cfg.ClaudeCommand())
			if l.prompt != tc.prompt || !reflect.DeepEqual(argv, tc.argv) || standIn != (tc.override != nil) {
				t.Errorf("prompt %q\nargv %q\nstand-in %v\nwant prompt %q\nwant argv %q", l.prompt, argv, standIn, tc.prompt, tc.argv)
			}
		})
	}
}

// A ticket prompt that starts with a dash (a prompt file's front matter, a list) goes to claude after
// "--", so that claude reads it as its prompt and not as an option; any other prompt as it always did.
func TestTicketLaunchOfADashLedPrompt(t *testing.T) {
	cfg := configpkg.TestConfig(t)
	testkit.WriteFile(t, filepath.Join(cfg.ProfileAt, "prompts", "ticket.md"), "---\ndescription: start a ticket\n---\nWork on {key} until it is ready for review.\n")
	for value, want := range map[string][]string{
		"@prompts/ticket.md":  {"--", "---\ndescription: start a ticket\n---\nWork on PROJ-1 until it is ready for review."},
		"- Work on {key}.":    {"--", "- Work on PROJ-1."},
		"Work on {key}, - ok": {"Work on PROJ-1, - ok"},
	} {
		cfg.Operations = &configpkg.OperationsConfig{Ticket: configpkg.OpValue{Text: value}}
		l, err := newTicketLaunch(cfg, TicketInput{Ticket: "PROJ-1"}, testkit.TestSessionID)
		if err != nil {
			t.Fatal(err)
		}
		argv, _ := l.argv(testkit.TestSessionID, "PROJ-1-1", nil, cfg.ClaudeCommand())
		if got := argv[len(argv)-len(want):]; !slices.Equal(got, want) || slices.Contains(argv[:len(argv)-len(want)], "--") {
			t.Errorf("%s: argv %q, want it to end %q", value, argv, want)
		}
	}
}

func TestNewTicketLaunchRejects(t *testing.T) {
	cfg := configpkg.TestConfig(t)
	for _, tc := range []struct {
		name string
		in   TicketInput
	}{
		{"no ticket", TicketInput{}},
		{"not a key", TicketInput{Ticket: "fix the bug"}},
		{"other link", TicketInput{Ticket: "https://github.com/acme/api/pull/104"}},
		{"model with a space", TicketInput{Ticket: "PROJ-1", Model: "opus --dangerously-skip-permissions"}},
		{"model with a quote", TicketInput{Ticket: "PROJ-1", Model: `opus"`}},
		{"model too long", TicketInput{Ticket: "PROJ-1", Model: strings.Repeat("a", 65)}},
		{"unknown effort", TicketInput{Ticket: "PROJ-1", Effort: "extreme"}},
		{"effort claude does not list", TicketInput{Ticket: "PROJ-1", Effort: "ultracode"}},
		{"unknown review effort", TicketInput{Ticket: "PROJ-1", Review: "thorough"}},
		{"an effort for a review effort", TicketInput{Ticket: "PROJ-1", Review: "xhigh"}},
		{"unknown plan effort", TicketInput{Ticket: "PROJ-1", Plan: "thorough"}},
		{"unknown planner", TicketInput{Ticket: "PROJ-1", Planner: "gemini"}},
		{"a planner effort without a planner", TicketInput{Ticket: "PROJ-1", PlannerEffort: "high"}},
		{"a planner effort for the session", TicketInput{Ticket: "PROJ-1", Planner: "session", PlannerEffort: "high"}},
		{"ultra for fable", TicketInput{Ticket: "PROJ-1", Planner: "fable", PlannerEffort: "ultra"}},
		{"unknown codex effort", TicketInput{Ticket: "PROJ-1", Planner: "codex", PlannerEffort: "minimal"}},
		{"extra too long", TicketInput{Ticket: "PROJ-1", Extra: strings.Repeat("x", MaxExtra+1)}},
		{"extra with NUL", TicketInput{Ticket: "PROJ-1", Extra: "a\x00b"}},
		{"extra not UTF-8", TicketInput{Ticket: "PROJ-1", Extra: "\xff"}},
	} {
		if l, err := newTicketLaunch(cfg, tc.in, testkit.TestSessionID); err == nil || errors.Is(err, errTicketPrompt) {
			t.Errorf("%s: %v, prompt %q", tc.name, err, l.prompt)
		}
	}
}

// The first prompt of a ticket's session, for a Jira key and a no-ticket item, with and without extra
// instructions, renders as its goldens: testdata/prompts/ticket_start.configured.golden with the
// example profile (its ticket operation, /ticket), ticket_start.default.golden with nothing configured
// (the built-in prompt).
func TestTicketStartGoldens(t *testing.T) {
	for name, cfg := range map[string]*configpkg.Config{"configured": configpkg.ExampleConfig(t), "default": configpkg.BareConfig(t)} {
		var b strings.Builder
		for i, in := range []TicketInput{{Ticket: "PROJ-1001"}, {Ticket: "proj-1001", Extra: "  Look at the export first.\n"}, {Ticket: "nt-export-csv"},
			{Ticket: "nt-export-csv", Extra: "Keep the CSV's columns."}} {
			l, err := newTicketLaunch(cfg, in, testkit.TestSessionID)
			if err != nil {
				t.Fatalf("%s %+v: %v", name, in, err)
			}
			if i > 0 {
				b.WriteString("\n")
			}
			b.WriteString("# " + in.Ticket + ", extra " + strconv.Quote(in.Extra) + "\n" + l.prompt + "\n")
		}
		testkit.CheckGolden(t, filepath.Join("prompts", "ticket_start."+name+".golden"), b.String())
	}
}

// A ticket's start whose first prompt the ticket operation cannot word fails as the config's fault,
// 500 naming its prompt file; one the extra instructions make too long, as the input's, 400.
func TestSessionsAPI_TicketPromptFails(t *testing.T) {
	cmd, record := testkit.FakeClaude(t, "")
	cfg := configpkg.TicketsConfig(t, cmd)
	cfg.Operations = &configpkg.OperationsConfig{Ticket: configpkg.OpValue{Text: "@prompts/ticket.md"}}
	prompt := filepath.Join(cfg.ProfileAt, "prompts", "ticket.md")
	_, mux := NewTestTerminals(t, cfg)
	testkit.WriteFile(t, prompt, "Start {kee}.")
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-1"}); rec.Code != http.StatusInternalServerError ||
		!strings.Contains(rec.Body.String(), prompt) {
		t.Errorf("a broken prompt file: %d %s", rec.Code, rec.Body)
	}
	testkit.WriteFile(t, prompt, strings.Repeat("Read the brief first. ", 300)+"Then start {key}.")
	rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-1", "extra": strings.Repeat("x", MaxExtra)})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "more than 12 KiB") {
		t.Errorf("a first prompt the extra instructions make too long: %d %s", rec.Code, rec.Body)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-1", "extra": "Short."}); rec.Code != http.StatusOK {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(record)
		return strings.HasSuffix(string(data), "Then start PROJ-1.\n\nShort.\n----\n")
	}) {
		data, _ := os.ReadFile(record)
		t.Errorf("the stand-in got %q", data)
	}
}

func TestAdhocArgv(t *testing.T) {
	cfg := &configpkg.Config{LoginShell: "/bin/sh"}
	shell := []string{"/bin/sh", "-l", "-i"}
	for _, tc := range []struct {
		kind, mode string
		want       []string
	}{
		{keys.SessionShell, "plan", shell},
		{keys.SessionClaude, "plan", []string{"/bin/sh", "-lic", configpkg.ClaudeScript, "claude", "--session-id", testkit.TestSessionID, "-n", "codebrowse-1", "--permission-mode", "plan", "--settings", `{"teammateMode":"in-process"}`}},
		{keys.SessionClaude, "", []string{"/bin/sh", "-lic", configpkg.ClaudeScript, "claude", "--session-id", testkit.TestSessionID, "-n", "codebrowse-1", "--settings", `{"teammateMode":"in-process"}`}},
		{keys.SessionCodex, "plan", []string{"/bin/sh", "-lic", "exec codex"}},
	} {
		if got := adhocArgv(tc.kind, "codebrowse-1", testkit.TestSessionID, tc.mode, shell, cfg.ClaudeCommand(), cfg.CodexCommand()); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s %q: %q, want %q", tc.kind, tc.mode, got, tc.want)
		}
	}
}

func TestResumeArgv(t *testing.T) {
	claudeCmd := (&configpkg.Config{LoginShell: "/bin/sh"}).ClaudeCommand()
	ticket := termSession{Name: "PROJ-1-2", Kind: keys.SessionClaude, Role: TicketRole, Ticket: "PROJ-1", ClaudeSession: testkit.TestSessionID,
		launch: `["/bin/sh","/qa/fake.sh","PROJ-1"]`}
	old := termSession{Name: "PROJ-1-claude", Kind: keys.SessionClaude, Role: TicketRole, Ticket: "PROJ-1", ClaudeSession: testkit.TestSessionID}
	adhoc := termSession{Name: "codebrowse-claude-2", Kind: keys.SessionClaude, Role: AdhocRole, ClaudeSession: testkit.TestSessionID}
	for _, tc := range []struct {
		name     string
		s        termSession
		override bool
		want     []string
	}{
		{"ticket", ticket, false, []string{"/bin/sh", "-lic", configpkg.ClaudeScript, "claude", "--resume", testkit.TestSessionID, "-n", "PROJ-1-2", "--permission-mode", "plan", "--settings", `{"teammateMode":"in-process"}`}},
		{"ticket named as before", old, false, []string{"/bin/sh", "-lic", configpkg.ClaudeScript, "claude", "--resume", testkit.TestSessionID, "-n", "PROJ-1-claude", "--permission-mode", "plan", "--settings", `{"teammateMode":"in-process"}`}},
		{"adhoc", adhoc, false, []string{"/bin/sh", "-lic", configpkg.ClaudeScript, "claude", "--resume", testkit.TestSessionID, "-n", "codebrowse-claude-2", "--permission-mode", "plan", "--settings", `{"teammateMode":"in-process"}`}},
		{"ticket from ticket_command", ticket, true, []string{"/bin/sh", "/qa/fake.sh", "PROJ-1"}},
	} {
		if got, err := resumeArgv(tc.s, rerunsLaunch(tc.s, tc.override), "plan", claudeCmd); err != nil || !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %q, %v; want %q", tc.name, got, err, tc.want)
		}
	}
	if rerunsLaunch(adhoc, true) {
		t.Error("an ad-hoc claude session reruns its launch instead of resuming")
	}
	noID := adhoc
	noID.ClaudeSession = "--print"
	badLaunch := ticket
	badLaunch.launch = `["one"]`
	for _, s := range []termSession{noID, badLaunch} {
		if got, err := resumeArgv(s, rerunsLaunch(s, true), "plan", claudeCmd); err == nil {
			t.Errorf("%+v: resumed with %q", s, got)
		}
	}
}

func TestLaunchJSON(t *testing.T) {
	if got := LaunchJSON([]string{"/bin/sh", `<a href="x">&</a>`, "line\nbreak"}); got != `["/bin/sh","<a href=\"x\">&</a>","line\nbreak"]` {
		t.Errorf("launchJSON = %s", got)
	}
	if tags := SessionTags("/w", "", keys.SessionClaude, TicketRole, testkit.TestSessionID, nil); slices.ContainsFunc(tags, func(tag [2]string) bool { return tag[0] == "@cb_launch" }) {
		t.Errorf("a launch nobody reruns is kept: %q", tags)
	}
}

func TestSessionDirs(t *testing.T) {
	tmp := t.TempDir() // on macOS a symlink away from where it resolves
	ws, outside := filepath.Join(tmp, "ws"), filepath.Join(tmp, "outside")
	for _, d := range []string{filepath.Join(ws, "worker", "db"), filepath.Join(outside, "secret")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	links := map[string]string{filepath.Join(ws, "escape"): outside, filepath.Join(ws, "db"): filepath.Join(ws, "worker", "db"),
		filepath.Join(tmp, "wslink"): ws}
	for link, target := range links {
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
	}
	real, err := filepath.EvalSymlinks(ws)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ workspace, cwd, want string }{
		{ws, "", real},
		{ws + "/", "", real},
		{ws, "worker/db", filepath.Join(real, "worker", "db")},
		{ws, filepath.Join(ws, "worker"), filepath.Join(real, "worker")},
		{ws, "worker/../worker", filepath.Join(real, "worker")},
		{ws, "db", filepath.Join(real, "worker", "db")}, // a symlink that stays inside
		{filepath.Join(tmp, "wslink"), "worker", filepath.Join(real, "worker")},
	} {
		gotWS, got, err := sessionDirs(tc.workspace, tc.cwd)
		if err != nil || got != tc.want || gotWS != filepath.Clean(tc.workspace) {
			t.Errorf("sessionDirs(%q, %q) = %q, %q, %v; want %q", tc.workspace, tc.cwd, gotWS, got, err, tc.want)
		}
	}
	for _, tc := range []struct{ workspace, cwd string }{
		{"", ""}, {"relative/ws", ""}, {ws, ".."}, {ws, "../" + filepath.Base(ws) + "x"}, {ws, "/etc"},
		{ws, "missing"}, {ws + "/worker\n", ""}, {ws, "worker\x1b"},
		{ws, "escape"}, {ws, "escape/secret"}, {ws, filepath.Join(ws, "escape")},
	} {
		if _, got, err := sessionDirs(tc.workspace, tc.cwd); err == nil {
			t.Errorf("sessionDirs(%q, %q) accepted %q", tc.workspace, tc.cwd, got)
		}
	}
}

func TestSessionBase(t *testing.T) {
	spaces := t.TempDir()
	s := server.ServerWith(&configpkg.Config{SpacesDir: spaces})
	s.Projects["codebrowse"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "codebrowse", Path: "/src/codebrowse"}}
	s.Projects["proj-1003"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "proj-1003", Path: filepath.Join(spaces, "PROJ-1003")}}
	tm := &Terminals{S: s}
	testkit.WriteFile(t, filepath.Join(spaces, "review-abc-12", spacespkg.AskspaceMarker), testkit.RvSpaceMarker)
	testkit.WriteFile(t, filepath.Join(spaces, "review-abc-13", "README.md"), "no marker")
	for _, tc := range []struct{ workspace, base, ticket string }{
		{filepath.Join(spaces, "PROJ-1003"), "PROJ-1003", "PROJ-1003"},
		{filepath.Join(spaces, "review-abc-12"), "review-abc-12", ""},
		{filepath.Join(spaces, "review-abc-13"), "review-abc-13", "review-abc-13"},
		{filepath.Join(spaces, "SPIKE"), "SPIKE", "SPIKE"},
		{filepath.Join(spaces, "with space"), "with-space", ""},
		{filepath.Join(spaces, "PROJ-1003", "web"), "web", ""},
		{"/src/codebrowse", "codebrowse", ""},
		{"/src/Other Repo", "other-repo", ""},
	} {
		if base, ticket := tm.SessionBase(tc.workspace); base != tc.base || ticket != tc.ticket {
			t.Errorf("sessionBase(%q) = %q, %q; want %q, %q", tc.workspace, base, ticket, tc.base, tc.ticket)
		}
	}
}

func TestRequestValues(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/sessions?kind=codex&cols=1", strings.NewReader(`{"kind":"shell","cols":120,"big":1e3,"x":true,"nested":{"a":1},"none":null}`))
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	v, err := httpx.RequestValues(req)
	if err != nil {
		t.Fatal(err)
	}
	if v.Get("kind") != "shell" || v.Get("cols") != "120" || v.Get("big") != "1e3" || v.Get("x") != "true" || v.Has("nested") || v.Has("none") {
		t.Errorf("JSON body: %v", v)
	}
	req = httptest.NewRequest("POST", "/api/sessions?kind=codex", strings.NewReader("workspace=%2Fw&cols=80"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if v, err := httpx.RequestValues(req); err != nil || v.Get("kind") != "codex" || v.Get("workspace") != "/w" || v.Get("cols") != "80" {
		t.Errorf("form body: %v, %v", v, err)
	}
	if v, err := httpx.RequestValues(httptest.NewRequest("DELETE", "/api/sessions?name=a-sh-1", nil)); err != nil || v.Get("name") != "a-sh-1" {
		t.Errorf("query: %v, %v", v, err)
	}
	req = httptest.NewRequest("POST", "/api/sessions", strings.NewReader(`{"kind":`))
	req.Header.Set("Content-Type", "application/json")
	if _, err := httpx.RequestValues(req); err == nil {
		t.Error("accepted broken JSON")
	}
}

func TestParseTermSessions(t *testing.T) {
	row := func(vals ...string) string { return strings.Join(vals, "\x1f") }
	out := strings.Join([]string{
		row("PROJ-1-claude", "claude", "ticket", "PROJ-1", "/ws/PROJ-1", testkit.TestSessionID, `["x","y"]`, "✳ Implement export", "claude", "/src/web", "0", "", "1", "1792000100", "1792000000", "1", "1"),
		row("cb-sh-1", "shell", "adhoc", "", "/src/cb", "", "", "test-host", "sh", "/src/cb", "0", "", "0", "1792000050", "1791999000", "1", "1"),
		row("cb-sh-1", "shell", "adhoc", "", "/src/cb", "", "", "other pane", "vim", "/src/cb", "0", "", "0", "1792000050", "1791999000", "1", "0"),
		row("done", "codex", "adhoc", "", "/src/cb", "", "", "", "", "", "1", "3", "0", "1792000060", "1792000001", "1", "1"),
		row("killed", "claude", "adhoc", "", "/src/cb", "", "", "", "", "", "1", "", "0", "1792000061", "1792000001", "1", "1"),
		row("too", "few"),
		"",
	}, "\n")
	three := 3
	want := []termSession{
		{Name: "cb-sh-1", Kind: "shell", Role: "adhoc", Workspace: "/src/cb", Command: "sh", Cwd: "/src/cb", Activity: 1792000050, Created: 1791999000},
		{Name: "PROJ-1-claude", Kind: "claude", Role: "ticket", Ticket: "PROJ-1", Workspace: "/ws/PROJ-1", ClaudeSession: testkit.TestSessionID,
			Title: "✳ Implement export", Command: "claude", Cwd: "/src/web", Attached: 1, Activity: 1792000100, Created: 1792000000, launch: `["x","y"]`},
		{Name: "done", Kind: "codex", Role: "adhoc", Workspace: "/src/cb", Dead: true, DeadStatus: &three, Activity: 1792000060, Created: 1792000001},
		{Name: "killed", Kind: "claude", Role: "adhoc", Workspace: "/src/cb", Dead: true, Activity: 1792000061, Created: 1792000001},
	}
	if got := parseTermSessions(out, "test-host"); !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
	if got := parseTermSessions("", "h"); got == nil || len(got) != 0 {
		t.Errorf("no output: %#v, want an empty list", got)
	}
}

func TestNewUUID(t *testing.T) {
	a, b := textx.NewUUID(), textx.NewUUID()
	if !UUIDRe.MatchString(a) || a == b || a[14] != '4' || !strings.ContainsRune("89ab", rune(a[19])) {
		t.Errorf("newUUID = %q, %q", a, b)
	}
}

// ---- the routes, against a private tmux server ----

func TestSessionsAPI_Shells(t *testing.T) {
	ws := testkit.RealTempDir(t)
	if err := os.Mkdir(filepath.Join(ws, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	tm, mux := NewTestTerminals(t, &configpkg.Config{})
	tm.S.Projects["cb"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "cb", Path: ws}}

	if got := listSessions(t, mux, ws); len(got) != 0 {
		t.Fatalf("no server yet, sessions %+v", got)
	}
	first := testkit.Decode[map[string]string](t, testkit.Call(t, mux, "POST", "/api/sessions", map[string]any{"kind": "shell", "workspace": ws, "cols": 100, "rows": 30}))
	second := testkit.Decode[map[string]string](t, testkit.Call(t, mux, "POST", "/api/sessions?"+url.Values{"kind": {"shell"}, "workspace": {ws}, "cwd": {"sub"}}.Encode(), nil))
	if first["name"] != "cb-sh-1" || second["name"] != "cb-sh-2" {
		t.Fatalf("names %q and %q, want cb-sh-1 and cb-sh-2", first["name"], second["name"])
	}
	var list []termSession
	if !testkit.Eventually(5*time.Second, func() bool {
		list = listSessions(t, mux, ws)
		return len(list) == 2 && list[1].Cwd == filepath.Join(ws, "sub")
	}) {
		t.Fatalf("sessions %+v", list)
	}
	if s := list[0]; s.Name != "cb-sh-1" || s.Kind != "shell" || s.Role != "adhoc" || s.Workspace != ws || s.Dead || s.Created == 0 {
		t.Errorf("session %+v", s)
	}
	if got := MustTmux(t, tm.Tmux, "display-message", "-p", "-t", TargetPane("cb-sh-1"), "#{window_width}x#{window_height} #{remain-on-exit} #{@cb_launch}"); got != "100x30 off "+LaunchJSON(tm.Shell) {
		t.Errorf("tmux sees %q", got)
	}
	if got := listSessions(t, mux, "/elsewhere"); len(got) != 0 {
		t.Errorf("another workspace's sessions: %+v", got)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/clear?name=cb-sh-2", nil); rec.Code != http.StatusOK {
		t.Errorf("clear: %d %s", rec.Code, rec.Body)
	}
	if rec := testkit.Call(t, mux, "DELETE", "/api/sessions?name=cb-sh-1", nil); rec.Code != http.StatusOK {
		t.Errorf("delete: %d %s", rec.Code, rec.Body)
	}
	for _, tc := range []struct {
		method, target string
		code           int
	}{
		{"DELETE", "/api/sessions?name=cb-sh-1", http.StatusNotFound},
		{"POST", "/api/sessions/clear?name=nosuch", http.StatusNotFound},
		{"DELETE", "/api/sessions?name=a.b", http.StatusBadRequest},
		{"POST", "/api/sessions/clear?name=", http.StatusBadRequest},
	} {
		if rec := testkit.Call(t, mux, tc.method, tc.target, nil); rec.Code != tc.code {
			t.Errorf("%s %s: %d, want %d", tc.method, tc.target, rec.Code, tc.code)
		}
	}
	if got := listSessions(t, mux, ws); len(got) != 1 || got[0].Name != "cb-sh-2" {
		t.Errorf("after delete: %+v", got)
	}
	third := testkit.Decode[map[string]string](t, testkit.Call(t, mux, "POST", "/api/sessions", map[string]any{"kind": "shell", "workspace": ws}))
	if third["name"] != "cb-sh-1" {
		t.Errorf("a freed name is reused first, got %q", third["name"])
	}
}

func TestSessionsAPI_CreateRejects(t *testing.T) {
	ws := t.TempDir()
	if err := os.Symlink(t.TempDir(), filepath.Join(ws, "escape")); err != nil {
		t.Fatal(err)
	}
	_, mux := NewTestTerminals(t, &configpkg.Config{})
	for _, body := range []map[string]any{
		{"kind": "vim", "workspace": ws},
		{"kind": "shell"},
		{"kind": "shell", "workspace": "relative"},
		{"kind": "shell", "workspace": ws, "cwd": "/etc"},
		{"kind": "shell", "workspace": ws, "cwd": "missing"},
		{"kind": "shell", "workspace": ws, "cwd": "escape"},
	} {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%v: %d %s", body, rec.Code, rec.Body)
		}
	}
}

func TestSessionsAPI_Ticket(t *testing.T) {
	cmd, record := testkit.FakeClaude(t, "")
	cfg := configpkg.TicketsConfig(t, cmd)
	spaces, cwd := cfg.EffectiveSpacesDir(), cfg.EffectiveTicketCwd()
	_, mux := NewTestTerminals(t, cfg)

	rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "https://example.atlassian.net/browse/proj-42",
		"cols": 120, "rows": 40, "model": "opus", "effort": "high", "review": "Light", "extra": "Backend only;"})
	if rec.Code != http.StatusOK {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	got := testkit.Decode[map[string]string](t, rec)
	if got["name"] != "PROJ-42-1" || got["key"] != "PROJ-42" || got["workspace"] != filepath.Join(spaces, "PROJ-42") || !UUIDRe.MatchString(got["sessionId"]) {
		t.Fatalf("response %v", got)
	}
	want := "PROJ-42\n" + got["sessionId"] + "\n/ticket:ticket PROJ-42\n\nReview effort: light\n\nBackend only;\n----\n"
	if !testkit.Eventually(5*time.Second, func() bool { data, _ := os.ReadFile(record); return string(data) == want }) {
		data, _ := os.ReadFile(record)
		t.Fatalf("the stand-in got %q, want %q", data, want)
	}
	list := listSessions(t, mux, filepath.Join(spaces, "PROJ-42"))
	if len(list) != 1 {
		t.Fatalf("sessions %+v", list)
	}
	if s := list[0]; s.Name != "PROJ-42-1" || s.Kind != "claude" || s.Role != "ticket" || s.Ticket != "PROJ-42" || s.ClaudeSession != got["sessionId"] || s.Cwd != cwd || s.Dead {
		t.Errorf("session %+v", s)
	}

	for _, body := range []map[string]any{{"ticket": "PROJ-42"}, {"ticket": "PROJ-42", "replace": true}} {
		again := testkit.Call(t, mux, "POST", "/api/sessions/ticket", body)
		if c := testkit.Decode[map[string]any](t, again); again.Code != http.StatusConflict || c["name"] != "PROJ-42-1" || c["dead"] != false {
			t.Errorf("%v while it runs: %d %s", body, again.Code, again.Body)
		}
	}
	for _, body := range []map[string]any{{"ticket": "nope"}, {"ticket": "PROJ-43", "effort": "ultracode"}, {"ticket": "PROJ-43", "model": "a b"}} {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%v: %d %s", body, rec.Code, rec.Body)
		}
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-43", "review": "thorough"}); rec.Code != http.StatusBadRequest ||
		!strings.Contains(rec.Body.String(), `invalid review effort "thorough", want one of auto, light, medium, high, max`) {
		t.Errorf("a review effort it does not take: %d %s", rec.Code, rec.Body)
	}
	for body, want := range map[string]string{
		`{"ticket": "PROJ-43", "plan": "thorough"}`:                           `invalid plan effort "thorough", want one of auto, light, medium, high, max`,
		`{"ticket": "PROJ-43", "planner": "gemini"}`:                          `invalid planner "gemini", want one of session, fable, codex`,
		`{"ticket": "PROJ-43", "plannerEffort": "high"}`:                      `a planner effort takes a planner, fable or codex: the session plans at its own effort`,
		`{"ticket": "PROJ-43", "planner": "session", "plannerEffort": "low"}`: `a planner effort takes a planner, fable or codex: the session plans at its own effort`,
		`{"ticket": "PROJ-43", "planner": "fable", "plannerEffort": "ultra"}`: `invalid planner effort "ultra" for fable, want one of low, medium, high, xhigh, max`,
	} {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", json.RawMessage(body)); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), want) {
			t.Errorf("%s: %d %s", body, rec.Code, rec.Body)
		}
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/resume?name=PROJ-42-1", nil); rec.Code != http.StatusConflict {
		t.Errorf("resume of a running session: %d %s", rec.Code, rec.Body)
	}
}

func TestSessionsAPI_TicketCwdMissing(t *testing.T) {
	cmd, _ := testkit.FakeClaude(t, "")
	cfg := configpkg.TicketsConfig(t, cmd)
	cfg.TicketCwd = filepath.Join(t.TempDir(), "missing")
	_, mux := NewTestTerminals(t, cfg)
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-1"}); rec.Code != http.StatusInternalServerError {
		t.Errorf("code %d, %s", rec.Code, rec.Body)
	}
}

func TestSessionsAPI_Resume(t *testing.T) {
	cmd, record := testkit.FakeClaude(t, "3")
	ws := t.TempDir()
	_, mux := NewTestTerminals(t, configpkg.TicketsConfig(t, cmd))
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-7"}); rec.Code != http.StatusOK {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}
	dead := func() bool {
		list := listSessions(t, mux, "")
		return len(list) == 1 && list[0].Dead && list[0].DeadStatus != nil && *list[0].DeadStatus == 3
	}
	if !testkit.Eventually(5*time.Second, dead) {
		t.Fatalf("the stand-in's pane is not dead with status 3: %+v", listSessions(t, mux, ""))
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/resume", map[string]any{"name": "PROJ-7-1"}); rec.Code != http.StatusOK {
		t.Fatalf("resume: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool { data, _ := os.ReadFile(record); return strings.Count(string(data), "----") == 2 }) {
		t.Fatal("resume did not rerun the stand-in")
	}
	if !testkit.Eventually(5*time.Second, dead) {
		t.Fatal("the rerun pane is not dead with status 3")
	}

	shell := testkit.Decode[map[string]string](t, testkit.Call(t, mux, "POST", "/api/sessions", map[string]any{"kind": "shell", "workspace": ws}))
	for _, tc := range []struct {
		target string
		code   int
	}{
		{"/api/sessions/resume?name=" + shell["name"], http.StatusBadRequest},
		{"/api/sessions/resume?name=nosuch", http.StatusNotFound},
		{"/api/sessions/resume?name=a:b", http.StatusBadRequest},
	} {
		if rec := testkit.Call(t, mux, "POST", tc.target, nil); rec.Code != tc.code {
			t.Errorf("%s: %d, want %d (%s)", tc.target, rec.Code, tc.code, rec.Body)
		}
	}
}

// A ticket whose claude exited is started again only on request: replace kills the dead session
// and launches the new options, and a live session is never replaced.
func TestSessionsAPI_TicketReplace(t *testing.T) {
	record := filepath.Join(t.TempDir(), "runs")
	cmd := []string{"/bin/sh", "-c", `printf '%s\n' "$@" ---- >> "$0"; case "$3" in *stay*) exec sleep 300;; esac; exit 1`,
		record, "{key}", "{session_id}", "{prompt}"}
	tm, mux := NewTestTerminals(t, configpkg.TicketsConfig(t, cmd))
	dead := func() bool { s, err := tm.Session("FAIL-1-1"); return err == nil && s.Dead }

	first := testkit.Decode[map[string]string](t, testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "FAIL-1", "extra": "opsu"}))
	if !testkit.Eventually(5*time.Second, dead) {
		t.Fatal("the first launch did not exit")
	}
	rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "FAIL-1", "extra": "opus"})
	if c := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || c["name"] != "FAIL-1-1" || c["dead"] != true {
		t.Fatalf("restart without replace: %d %s", rec.Code, rec.Body)
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "FAIL-1", "extra": "opus, stay", "replace": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("replace: %d %s", rec.Code, rec.Body)
	}
	second := testkit.Decode[map[string]string](t, rec)
	if second["name"] != "FAIL-1-1" || second["sessionId"] == first["sessionId"] {
		t.Fatalf("replace answered %v after %v", second, first)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 2 }) {
		t.Fatalf("runs %q", testkit.Runs(record))
	}
	if got := testkit.Runs(record)[1]; got != "FAIL-1\n"+second["sessionId"]+"\n/ticket:ticket FAIL-1\n\nopus, stay\n" {
		t.Errorf("the replacement ran with %q", got)
	}
	if s, err := tm.Session("FAIL-1-1"); err != nil || s.Dead || s.ClaudeSession != second["sessionId"] {
		t.Errorf("session %+v, %v", s, err)
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "FAIL-1", "replace": "true"})
	if c := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || c["dead"] != false {
		t.Errorf("replace of a live session: %d %s", rec.Code, rec.Body)
	}
	if len(testkit.Runs(record)) != 2 {
		t.Errorf("a live session was replaced: %q", testkit.Runs(record))
	}
}

// Without a ticket_command a ticket session runs claude, with truecolor, and keeps no launch: a
// resume uses --resume, so the prompt goes to tmux only once. Its permission mode is Settings'
// ticket_defaults.permission_mode, auto while unset, unless the dialog picks one.
func TestSessionsAPI_TicketRunsClaude(t *testing.T) {
	tm, mux := NewTestTerminals(t, configpkg.TicketsConfig(t, nil))
	claude, record := testkit.ClaudeStandIn(t, "")
	tm.Claude = claude
	for i, tc := range []struct {
		name, settings, pick, want string
	}{
		{"unset in Settings", "", "", "auto"},
		{"default in Settings", "default", "", "default"},
		{"auto in Settings", "auto", "", "auto"},
		{"plan in Settings", "plan", "", "plan"},
		{"picked in the dialog over Settings' plan", "plan", "bypassPermissions", "bypassPermissions"},
	} {
		tm.S.Cfg.TicketDefaults.PermissionMode = tc.settings
		key := fmt.Sprintf("PROJ-%d", 3+i)
		in := map[string]any{"ticket": key, "model": "opus", "effort": "high", "extra": "<b>&</b>"}
		if tc.pick != "" {
			in["permissionMode"] = tc.pick
		}
		rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", in)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: code %d, %s", tc.name, rec.Code, rec.Body)
		}
		sid := testkit.Decode[map[string]string](t, rec)["sessionId"]
		want := "--session-id\n" + sid + "\n-n\n" + key + "-1\n--settings\n" + SessionSettings("high") + "\n--model\nopus\n--effort\nhigh\n--permission-mode\n" + tc.want + "\n" +
			"/ticket:ticket " + key + "\n\n<b>&</b>\nenv truecolor 1\n"
		if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == i+1 && r[i] == want }) {
			t.Fatalf("%s: claude ran with %q, want %q", tc.name, testkit.Runs(record), want)
		}
		if got := MustTmux(t, tm.Tmux, "display-message", "-p", "-t", TargetPane(key+"-1"), "[#{@cb_launch}] #{@cb_kind} #{@cb_role}"); got != "[] claude ticket" {
			t.Errorf("%s: tags %q", tc.name, got)
		}
	}
}

// A launch too long for one tmux call is refused with 400 rather than tmux's "command too long",
// before anything changes: a replace keeps the session it would have replaced. That takes a
// ticket_command, whose @cb_launch carries the prompt a second time.
func TestSessionsAPI_TicketTooLongForTmux(t *testing.T) {
	cmd, _ := testkit.FakeClaude(t, "1")
	tm, mux := NewTestTerminals(t, configpkg.TicketsConfig(t, cmd))
	long := strings.Repeat(`say "x"`+"\n", MaxExtra/8)
	rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-4", "extra": long})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "too long") {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	if list, _ := tm.Sessions(); len(list) != 0 {
		t.Errorf("a session was created: %+v", list)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-4"}); rec.Code != http.StatusOK {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool { s, err := tm.Session("PROJ-4-1"); return err == nil && s.Dead }) {
		t.Fatal("the stand-in did not exit")
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "PROJ-4", "extra": long, "replace": true})
	if s, err := tm.Session("PROJ-4-1"); rec.Code != http.StatusBadRequest || err != nil || !s.Dead {
		t.Errorf("a replace too long: %d %s; session %+v, %v", rec.Code, rec.Body, s, err)
	}
}

// Resume continues the conversation claude wrote; one it never wrote (claude quit before the
// first prompt) is refused with 409 no-conversation, which claude --resume could not open.
func TestSessionsAPI_ResumeConversation(t *testing.T) {
	projects := t.TempDir()
	tm, mux := NewTestTerminals(t, &configpkg.Config{ClaudeProjectsDir: projects})
	claude, record := testkit.ClaudeStandIn(t, "3")
	tm.Claude = claude
	ws := testkit.RealTempDir(t)
	tm.S.Projects["cb"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "cb", Path: ws}}
	name := testkit.Decode[map[string]string](t, testkit.Call(t, mux, "POST", "/api/sessions", map[string]any{"kind": "claude", "workspace": ws}))["name"]
	dead := func() bool {
		s, err := tm.Session(name)
		return err == nil && s.Dead && s.DeadStatus != nil && *s.DeadStatus == 3
	}
	if name != "cb-1" || !testkit.Eventually(5*time.Second, dead) {
		t.Fatalf("session %q did not exit with status 3", name)
	}
	s, _ := tm.Session(name)
	if want := "--session-id\n" + s.ClaudeSession + "\n-n\ncb-1\n--permission-mode\nauto\n--settings\n" + InProcessTeammates + "\nenv truecolor 1\n"; !slices.Equal(testkit.Runs(record), []string{want}) {
		t.Fatalf("claude ran with %q, want %q", testkit.Runs(record), want)
	}

	rec := testkit.Call(t, mux, "POST", "/api/sessions/resume", map[string]any{"name": name})
	if rec.Code != http.StatusConflict || testkit.Decode[map[string]string](t, rec)["error"] != NoConversation {
		t.Fatalf("resume without a transcript: %d %s", rec.Code, rec.Body)
	}
	testkit.WriteTranscript(t, projects, s.ClaudeSession)
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/resume", map[string]any{"name": name}); rec.Code != http.StatusOK {
		t.Fatalf("resume: %d %s", rec.Code, rec.Body)
	}
	want := "--resume\n" + s.ClaudeSession + "\n-n\ncb-1\n--permission-mode\nauto\n--settings\n" + InProcessTeammates + "\nenv truecolor 1\n"
	if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 2 && r[1] == want }) {
		t.Fatalf("resumed with %q, want %q", testkit.Runs(record), want)
	}
}

// Two resumes at once: one restarts the pane, the other finds it running.
func TestSessionsAPI_ResumeOneAtATime(t *testing.T) {
	dir := testkit.RealTempDir(t)
	log := filepath.Join(dir, "log")
	gate := filepath.Join(dir, "go")
	script := `echo "start $$" >> "$1"; if [ -f "$2" ]; then exec sleep 300; fi; exit 3`
	tm, mux := NewTestTerminals(t, configpkg.TicketsConfig(t, []string{"/bin/sh", "-c", script, "sh", log, gate}))
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": "REV-7"}); rec.Code != http.StatusOK {
		t.Fatalf("ticket: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool { s, err := tm.Session("REV-7-1"); return err == nil && s.Dead }) {
		t.Fatal("the stand-in did not exit")
	}
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	codes := make([]int, 2)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Go(func() { codes[i] = testkit.Call(t, mux, "POST", "/api/sessions/resume?name=REV-7-1", nil).Code })
	}
	wg.Wait()
	slices.Sort(codes)
	if codes[0] != http.StatusOK || codes[1] != http.StatusConflict {
		t.Errorf("codes %v, want one 200 and one 409", codes)
	}
	time.Sleep(300 * time.Millisecond)
	if data, _ := os.ReadFile(log); strings.Count(string(data), "start") != 2 {
		t.Errorf("the stand-in ran %q, want the launch and one resume", data)
	}
}

// resume-claude continues a conversation whose claude ended outside Workbench's tmux, in the
// directory it ran in, tagged for its ticket.
func TestSessionsAPI_ResumeClaude(t *testing.T) {
	spaces, projects := testkit.RealTempDir(t), t.TempDir()
	tm, mux := NewTestTerminals(t, &configpkg.Config{SpacesDir: spaces, ClaudeProjectsDir: projects})
	claude, record := testkit.ClaudeStandIn(t, "")
	tm.Claude = claude
	web, ticketWS := filepath.Join(tm.SrcDir, "web"), filepath.Join(spaces, "PROJ-1019")
	for _, d := range []string{web, ticketWS} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	const other = "905e1297-e8ea-4c89-a4cf-9f5d821e262f"
	testkit.WriteTranscript(t, projects, testkit.TestSessionID)
	testkit.WriteTranscript(t, projects, other)

	rec := testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": testkit.TestSessionID, "cwd": web, "ticket": "proj-1019", "cols": 100, "rows": 30})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != "PROJ-1019-1" || got["workspace"] != ticketWS {
		t.Fatalf("resume-claude: %d %s", rec.Code, rec.Body)
	}
	want := "--resume\n" + testkit.TestSessionID + "\n-n\nPROJ-1019-1\n--permission-mode\nauto\n--settings\n" + InProcessTeammates + "\nenv truecolor 1\n"
	if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 1 && r[0] == want }) {
		t.Fatalf("claude ran with %q, want %q", testkit.Runs(record), want)
	}
	s, err := tm.Session("PROJ-1019-1")
	if err != nil || s.Kind != keys.SessionClaude || s.Role != TicketRole || s.Ticket != "PROJ-1019" || s.ClaudeSession != testkit.TestSessionID ||
		s.Workspace != ticketWS || s.Cwd != web || s.Dead {
		t.Errorf("session %+v, %v", s, err)
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": testkit.TestSessionID, "cwd": web, "ticket": "PROJ-1019"})
	if rec.Code != http.StatusConflict || testkit.Decode[map[string]string](t, rec)["name"] != "PROJ-1019-1" {
		t.Errorf("a second resume of a live conversation: %d %s", rec.Code, rec.Body)
	}

	tm.S.Projects["src"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "src", Path: tm.SrcDir}}
	tm.S.Cfg.TicketDefaults.PermissionMode = "plan" // Settings changed: the next resume takes it
	rec = testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": other, "cwd": tm.SrcDir})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != "src-1" || got["workspace"] != tm.SrcDir {
		t.Fatalf("resume-claude without a ticket: %d %s", rec.Code, rec.Body)
	}
	want = "--resume\n" + other + "\n-n\nsrc-1\n--permission-mode\nplan\n--settings\n" + InProcessTeammates + "\nenv truecolor 1\n"
	if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 2 && r[1] == want }) {
		t.Fatalf("claude ran with %q, want %q", testkit.Runs(record), want)
	}
	if s, err := tm.Session("src-1"); err != nil || s.Role != AdhocRole || s.Ticket != "" || s.Workspace != tm.SrcDir {
		t.Errorf("session %+v, %v", s, err)
	}

	escape := filepath.Join(tm.SrcDir, "escape")
	if err := os.Symlink(t.TempDir(), escape); err != nil {
		t.Fatal(err)
	}
	const unwritten = "1b4e28ba-2fa1-41d2-883f-0016d3cca427"
	for _, tc := range []struct {
		body map[string]any
		code int
	}{
		{map[string]any{"id": "not-a-uuid", "cwd": web}, http.StatusBadRequest},
		{map[string]any{"id": strings.ToUpper(other), "cwd": web}, http.StatusBadRequest},
		{map[string]any{"id": other, "cwd": "web"}, http.StatusBadRequest},
		{map[string]any{"id": other}, http.StatusBadRequest},
		{map[string]any{"id": other, "cwd": filepath.Join(web, "missing")}, http.StatusBadRequest},
		{map[string]any{"id": other, "cwd": t.TempDir()}, http.StatusBadRequest},
		{map[string]any{"id": other, "cwd": escape}, http.StatusBadRequest},
		{map[string]any{"id": other, "cwd": web, "ticket": "not a ticket"}, http.StatusBadRequest},
		{map[string]any{"id": unwritten, "cwd": web}, http.StatusConflict},
	} {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", tc.body); rec.Code != tc.code {
			t.Errorf("%v: %d %s, want %d", tc.body, rec.Code, rec.Body, tc.code)
		}
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": unwritten, "cwd": web})
	if testkit.Decode[map[string]string](t, rec)["error"] != NoConversation {
		t.Errorf("an unwritten conversation: %s", rec.Body)
	}
}

// A resumed conversation runs in the main clones or spaces_dir; without clones_dir, in spaces_dir or a
// project's folder outside it, the roots resume-claude's refusal names.
func TestResumeRoots(t *testing.T) {
	spaces := testkit.RealTempDir(t)
	tm := &Terminals{S: server.ServerWith(&configpkg.Config{SpacesDir: spaces}), SrcDir: "/c/code"}
	tm.S.Projects["b"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "b", Path: "/p/b"}}
	tm.S.Projects["a"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "a", Path: "/p/a/"}}
	tm.S.Projects["space"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "space", Path: filepath.Join(spaces, "PROJ-1")}}
	if got := tm.resumeRoots(); !slices.Equal(got, []string{"/c/code", spaces}) {
		t.Errorf("with clones_dir: %q", got)
	}
	tm.SrcDir = ""
	if got := tm.resumeRoots(); !slices.Equal(got, []string{spaces, "/p/a", "/p/b"}) {
		t.Errorf("without clones_dir: %q", got)
	}
}

// Without clones_dir resume-claude runs a conversation in a project's folder, and refuses a folder of
// no project, naming where it may run.
func TestSessionsAPI_ResumeClaudeWithoutClones(t *testing.T) {
	spaces, projects, proj := testkit.RealTempDir(t), t.TempDir(), testkit.RealTempDir(t)
	tm, mux := NewTestTerminals(t, &configpkg.Config{SpacesDir: spaces, ClaudeProjectsDir: projects})
	tm.SrcDir = ""
	tm.S.Projects["proj"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "proj", Path: proj}}
	claude, record := testkit.ClaudeStandIn(t, "")
	tm.Claude = claude
	testkit.WriteTranscript(t, projects, testkit.TestSessionID)
	outside := testkit.RealTempDir(t)
	rec := testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": testkit.TestSessionID, "cwd": outside})
	if want := outside + " is outside " + spaces + " and " + proj; rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), want) {
		t.Errorf("a folder of no project: %d %s, want %q", rec.Code, rec.Body, want)
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": testkit.TestSessionID, "cwd": proj})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != "proj-1" || got["workspace"] != proj {
		t.Fatalf("a project's folder: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 1 }) {
		t.Errorf("claude ran %q", testkit.Runs(record))
	}
}

// With a ticket_command, resume-claude runs that stand-in too, so testing never resumes a real
// conversation in claude.
func TestSessionsAPI_ResumeClaudeStandIn(t *testing.T) {
	cmd, record := testkit.FakeClaude(t, "")
	spaces, projects := testkit.RealTempDir(t), t.TempDir()
	tm, mux := NewTestTerminals(t, &configpkg.Config{TicketCommand: cmd, SpacesDir: spaces, ClaudeProjectsDir: projects})
	claude, claudeRecord := testkit.ClaudeStandIn(t, "")
	tm.Claude = claude
	testkit.WriteTranscript(t, projects, testkit.TestSessionID)
	rec := testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": testkit.TestSessionID, "cwd": spaces, "ticket": "PROJ-8"})
	if rec.Code != http.StatusOK {
		t.Fatalf("resume-claude: %d %s", rec.Code, rec.Body)
	}
	want := "PROJ-8\n" + testkit.TestSessionID + "\n\n----\n"
	if !testkit.Eventually(5*time.Second, func() bool { data, _ := os.ReadFile(record); return string(data) == want }) {
		data, _ := os.ReadFile(record)
		t.Fatalf("the stand-in got %q, want %q", data, want)
	}
	if got := testkit.Runs(claudeRecord); len(got) != 0 {
		t.Errorf("claude ran: %q", got)
	}
}

// ResumeConversation's Resume: its prompt goes to claude whole as its argument, after "--" when it
// starts with a dash, and to a ticket_command stand-in as {prompt}; a role and an existing workspace
// given are the session's tags. (No case's name holds a placeholder: the stand-in's record lies under
// the test's temporary folder, named after it, which FillTicketCommand would fill.)
func TestResumeConversationResume(t *testing.T) {
	id := testkit.TestSessionID
	for _, tc := range []struct {
		name      string
		standIn   bool
		resume    func(ws string) Resume
		want      func(ws string) string // what the stand-in recorded
		role, wsp func(ws string) string // the session's tags; nil leaves them unchecked
	}{
		{"no prompt: the stand-in's prompt empty", true,
			func(string) Resume { return Resume{ID: id, Ticket: "PROJ-8"} },
			func(string) string { return "PROJ-8\n" + id + "\n\n" }, nil, nil},
		{"carry on: the stand-in gets the prompt whole", true,
			func(string) Resume { return Resume{ID: id, Ticket: "PROJ-8", Prompt: CarryOnPrompt} },
			func(string) string { return "PROJ-8\n" + id + "\n" + CarryOnPrompt + "\n" }, nil, nil},
		{"a prompt starting with a dash goes after --", false,
			func(string) Resume { return Resume{ID: id, Ticket: "PROJ-8", Prompt: "- check the list"} },
			func(string) string {
				return "--resume\n" + id + "\n-n\nPROJ-8-1\n--permission-mode\nauto\n--settings\n" + InProcessTeammates + "\n--\n- check the list\nenv truecolor 1\n"
			}, nil, nil},
		{"role adhoc with a ticket", true,
			func(string) Resume { return Resume{ID: id, Ticket: "PROJ-8", Role: AdhocRole} },
			func(string) string { return "PROJ-8\n" + id + "\n\n" },
			func(string) string { return AdhocRole }, nil},
		{"an existing workspace is the session's", true,
			func(ws string) Resume { return Resume{ID: id, Ticket: "PROJ-8", Workspace: ws} },
			func(string) string { return "PROJ-8\n" + id + "\n\n" },
			func(string) string { return TicketRole }, func(ws string) string { return ws }},
		{"a workspace that is gone gives way to the one the resume finds", true,
			func(ws string) Resume { return Resume{ID: id, Ticket: "PROJ-8", Workspace: filepath.Join(ws, "gone")} },
			func(string) string { return "PROJ-8\n" + id + "\n\n" },
			nil, func(string) string { return "" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spaces, projects, ws := testkit.RealTempDir(t), t.TempDir(), testkit.RealTempDir(t)
			cfg := &configpkg.Config{SpacesDir: spaces, ClaudeProjectsDir: projects}
			var record string
			if tc.standIn {
				cfg.TicketCommand, record = testkit.FakeClaude(t, "")
			}
			tm, _ := NewTestTerminals(t, cfg)
			if !tc.standIn {
				tm.Claude, record = testkit.ClaudeStandIn(t, "")
			}
			testkit.WriteTranscript(t, projects, id)
			c := tc.resume(ws)
			c.Cwd = spaces
			tm.Mu.Lock()
			res, code, err := tm.ResumeConversation(c, 80, 24)
			tm.Mu.Unlock()
			if err != nil || res.Name != "PROJ-8-1" {
				t.Fatalf("resume: %+v %d %v", res, code, err)
			}
			want := []string{tc.want(ws)}
			if !testkit.Eventually(5*time.Second, func() bool { return slices.Equal(testkit.Runs(record), want) }) {
				t.Errorf("the stand-in got %q, want %q", testkit.Runs(record), want)
			}
			s, err := tm.Session("PROJ-8-1")
			if err != nil {
				t.Fatal(err)
			}
			if tc.role != nil && s.Role != tc.role(ws) {
				t.Errorf("role %q, want %q", s.Role, tc.role(ws))
			}
			if tc.wsp != nil && tc.wsp(ws) != "" && s.Workspace != tc.wsp(ws) {
				t.Errorf("workspace %q, want %q", s.Workspace, tc.wsp(ws))
			}
			if tc.wsp != nil && tc.wsp(ws) == "" && s.Workspace != spaces {
				t.Errorf("workspace %q, want the cwd %q", s.Workspace, spaces)
			}
		})
	}
}

// Two resumes of one conversation at once, through the server's two *Terminals (each with its own
// Mu): one starts the session, the other finds it running, never two sessions. The first is held
// right after its look at the sessions while the second starts; without the server's resume lock
// held there, the second looks too, before either has started one.
func TestResumeConversationOneAtATimeOnAServer(t *testing.T) {
	cmd, _ := testkit.FakeClaude(t, "")
	spaces, projects := testkit.RealTempDir(t), t.TempDir()
	tm, _ := NewTestTerminals(t, &configpkg.Config{TicketCommand: cmd, SpacesDir: spaces, ClaudeProjectsDir: projects})
	other := &Terminals{S: tm.S, Tmux: tm.Tmux, Shell: tm.Shell, Host: tm.Host, Claude: tm.Claude, Codex: tm.Codex, SrcDir: tm.SrcDir}
	testkit.WriteTranscript(t, projects, testkit.TestSessionID)
	c := Resume{ID: testkit.TestSessionID, Cwd: spaces, Ticket: "PROJ-8"}
	resume := func(on *Terminals) error {
		on.Mu.Lock()
		defer on.Mu.Unlock()
		_, _, err := on.ResumeConversation(c, 80, 24)
		return err
	}
	var calls sync.Mutex
	n, listed, second := 0, make(chan struct{}), make(chan error, 1)
	resumeListed = func() {
		calls.Lock()
		n++
		first := n == 1
		calls.Unlock()
		if !first {
			close(listed)
			return
		}
		go func() { second <- resume(other) }()
		if l := resumeLock(tm.S); l.TryLock() { // the lock not held: wait for the second to look too
			l.Unlock()
			<-listed
		}
	}
	t.Cleanup(func() { resumeListed = nil })
	err1 := resume(tm)
	err2 := <-second
	var on *OnConversation
	if err1 != nil || !errors.As(err2, &on) || on.Name != "PROJ-8-1" {
		t.Errorf("the first: %v; the second: %v, want it on PROJ-8-1", err1, err2)
	}
	list, err := tm.Sessions()
	if err != nil || len(list) != 1 {
		t.Errorf("sessions %+v, %v; want PROJ-8-1 alone", list, err)
	}
}

// The route settles the restart's row of the conversation it resumes, or finds running: how "route",
// as the session it runs in.
func TestSessionsAPI_ResumeClaudeSettlesRestart(t *testing.T) {
	cmd, _ := testkit.FakeClaude(t, "")
	spaces, projects := testkit.RealTempDir(t), t.TempDir()
	tm, mux := NewTestTerminals(t, &configpkg.Config{TicketCommand: cmd, SpacesDir: spaces, ClaudeProjectsDir: projects})
	const other = "905e1297-e8ea-4c89-a4cf-9f5d821e262f"
	r := RestartWith(t, tm.S, RestartRecord{Boot: 1, Sessions: []RestartSession{{ID: testkit.TestSessionID, Name: "PROJ-8-1"}, {ID: other, Name: "PROJ-9-1"}}})
	testkit.WriteTranscript(t, projects, testkit.TestSessionID)
	testkit.WriteTranscript(t, projects, other)
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": testkit.TestSessionID, "cwd": spaces, "ticket": "PROJ-8"}); rec.Code != http.StatusOK {
		t.Fatalf("resume-claude: %d %s", rec.Code, rec.Body)
	}
	rows := r.Record().Sessions
	if rows[0].How != "route" || rows[0].ResumedAs != "PROJ-8-1" || rows[0].Resumed == "" || rows[1].Resumed != "" {
		t.Errorf("rows %+v", rows)
	}
	if err := tm.Tmux.NewSession(NewSessionCmd{Name: "PROJ-9-4", Dir: spaces, Cols: 80, Rows: 24, Argv: []string{"/bin/sh", "-c", "exec sleep 300"},
		Tags: SessionTags(spaces, "PROJ-9", keys.SessionClaude, TicketRole, other, nil)}); err != nil {
		t.Fatal(err)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": other, "cwd": spaces, "ticket": "PROJ-9"}); rec.Code != http.StatusConflict {
		t.Fatalf("resume-claude of a live one: %d %s", rec.Code, rec.Body)
	}
	if row := r.Record().Sessions[1]; row.How != "route" || row.ResumedAs != "PROJ-9-4" {
		t.Errorf("the live one's row %+v", row)
	}
}

// The dashboard keeps a claude session's conversation id current; other sessions keep theirs.
func TestSetClaudeSession(t *testing.T) {
	tm, _ := NewTestTerminals(t, &configpkg.Config{})
	ws := t.TempDir()
	for name, kind := range map[string]string{"c": keys.SessionClaude, "sh": keys.SessionShell} {
		id := ""
		if kind == keys.SessionClaude {
			id = testkit.TestSessionID
		}
		if err := tm.Tmux.NewSession(NewSessionCmd{Name: name, Dir: ws, Cols: 80, Rows: 24, Argv: testkit.Sleeper,
			Tags: SessionTags(ws, "", kind, AdhocRole, id, nil)}); err != nil {
			t.Fatal(err)
		}
	}
	const next = "905e1297-e8ea-4c89-a4cf-9f5d821e262f"
	for _, name := range []string{"c", "sh"} {
		if err := tm.setClaudeSession(name, next); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if s, _ := tm.Session("c"); s.ClaudeSession != next {
		t.Errorf("claude session's conversation %q, want %q", s.ClaudeSession, next)
	}
	if s, _ := tm.Session("sh"); s.ClaudeSession != "" {
		t.Errorf("a shell got conversation %q", s.ClaudeSession)
	}
	for _, tc := range [][2]string{{"c", "--print"}, {"c", ""}, {"a:b", next}, {"c", next + " ; kill-server"}} {
		if err := tm.setClaudeSession(tc[0], tc[1]); err == nil {
			t.Errorf("setClaudeSession(%q, %q) accepted", tc[0], tc[1])
		}
	}
	if err := tm.setClaudeSession("nosuch", next); !errors.Is(err, ErrNoSession) {
		t.Errorf("a missing session: %v", err)
	}
}

// A resume runs in the directory the conversation lives in, as claude --resume refuses another,
// while the terminal stays in its workspace, or shows in its ticket's; one whose directory is gone
// is not resumed.
func TestSessionsAPI_ResumeWhereTheConversationLives(t *testing.T) {
	projects, spaces := t.TempDir(), testkit.RealTempDir(t)
	tm, mux := NewTestTerminals(t, &configpkg.Config{ClaudeProjectsDir: projects, SpacesDir: spaces})
	claude, record := testkit.ClaudeStandIn(t, "")
	tm.Claude = claude
	ws, web := testkit.RealTempDir(t), filepath.Join(tm.SrcDir, "web")
	if err := os.Mkdir(web, 0o755); err != nil {
		t.Fatal(err)
	}
	const other, third = "905e1297-e8ea-4c89-a4cf-9f5d821e262f", "1b4e28ba-2fa1-41d2-883f-0016d3cca427"
	gone, space := filepath.Join(tm.SrcDir, "gone"), filepath.Join(spaces, "PROJ-9")
	if err := os.Mkdir(space, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, conv := range map[string]string{"ws-1": testkit.TestSessionID, "ws-2": other} {
		if err := tm.Tmux.NewSession(NewSessionCmd{Name: name, Dir: ws, Cols: 80, Rows: 24, Argv: []string{"/bin/sh", "-c", "exit 0"}, KeepDead: true,
			Tags: SessionTags(ws, "", keys.SessionClaude, AdhocRole, conv, nil)}); err != nil {
			t.Fatal(err)
		}
		if !testkit.Eventually(5*time.Second, func() bool { s, err := tm.Session(name); return err == nil && s.Dead }) {
			t.Fatalf("%s did not exit", name)
		}
	}
	for conv, dir := range map[string]string{testkit.TestSessionID: web, other: gone, third: web} {
		testkit.WriteFile(t, filepath.Join(projects, NonSlugChar.ReplaceAllString(dir, "-"), conv+".jsonl"),
			`{"type":"user","cwd":"`+dir+`","message":{"role":"user","content":"hi"}}`+"\n")
	}

	if rec := testkit.Call(t, mux, "POST", "/api/sessions/resume", map[string]any{"name": "ws-1"}); rec.Code != http.StatusOK {
		t.Fatalf("resume: %d %s", rec.Code, rec.Body)
	}
	want := "--resume\n" + testkit.TestSessionID + "\n-n\nws-1\n--permission-mode\nauto\n--settings\n" + InProcessTeammates + "\nenv truecolor 1\n"
	if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 1 && r[0] == want }) {
		t.Fatalf("claude ran with %q, want %q", testkit.Runs(record), want)
	}
	if s, err := tm.Session("ws-1"); err != nil || s.Dead || s.Cwd != web || s.Workspace != ws || s.ClaudeSession != testkit.TestSessionID {
		t.Errorf("the resumed session %+v, %v", s, err)
	}

	rec := testkit.Call(t, mux, "POST", "/api/sessions/resume", map[string]any{"name": "ws-2"})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict || got["error"] != NoDirectory || got["dir"] != gone {
		t.Errorf("a gone directory: %d %v", rec.Code, got)
	}
	if s, err := tm.Session("ws-2"); err != nil || !s.Dead || len(testkit.Runs(record)) != 1 {
		t.Errorf("resumed after all: %+v, %v, %q", s, err, testkit.Runs(record))
	}

	rec = testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": third, "cwd": tm.SrcDir, "ticket": "PROJ-9"})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusOK || got["name"] != "PROJ-9-1" || got["workspace"] != space {
		t.Fatalf("resume-claude: %d %v", rec.Code, got)
	}
	if s, err := tm.Session("PROJ-9-1"); err != nil || s.Cwd != web || s.Workspace != space || s.Ticket != "PROJ-9" {
		t.Errorf("the session resumed for PROJ-9 %+v, %v", s, err)
	}
}

// The terminals run their shells, claude and codex through login_shell, and resume conversations in
// the main clones of clones_dir. terminal_claude_cmd and terminal_codex_cmd stand in for their claude
// and codex. A codex stand-in that is a program alone runs through sh's exec, as tmux would hand it
// to sh -c.
func TestTerminalStandIns(t *testing.T) {
	tm := NewTerminals(server.ServerWith(&configpkg.Config{LoginShell: "/bin/sh", ClonesDir: "/c/code"}))
	if !reflect.DeepEqual(tm.Shell, []string{"/bin/sh", "-l", "-i"}) || !reflect.DeepEqual(tm.Claude, []string{"/bin/sh", "-lic", configpkg.ClaudeScript, "claude"}) ||
		!reflect.DeepEqual(tm.Codex, []string{"/bin/sh", "-lic", "exec codex"}) || tm.SrcDir != "/c/code" {
		t.Errorf("configured: %q, %q, %q, %q", tm.Shell, tm.Claude, tm.Codex, tm.SrcDir)
	}
	if tm := NewTerminals(server.ServerWith(&configpkg.Config{LoginShell: "/bin/sh", Builtin: &configpkg.SettingDefaults{}})); tm.SrcDir != "" {
		t.Errorf("without clones_dir the terminals know main clones in %q", tm.SrcDir)
	}
	home := os.Getenv("HOME")
	tm = NewTerminals(server.ServerWith(&configpkg.Config{TerminalClaudeCmd: []string{"~/bin/fake-claude", "-x"}, TerminalCodexCmd: []string{"/bin/fake codex"}}))
	solo := []string{"/bin/sh", "-c", `exec "$0"`, "/bin/fake codex"}
	if !reflect.DeepEqual(tm.Claude, []string{filepath.Join(home, "bin/fake-claude"), "-x"}) || !reflect.DeepEqual(tm.Codex, solo) {
		t.Errorf("stand-ins: %q, %q", tm.Claude, tm.Codex)
	}
	argv := adhocArgv(keys.SessionCodex, "w-codex-1", "", "", nil, tm.Claude, tm.Codex)
	if !reflect.DeepEqual(argv, solo) {
		t.Errorf("a codex session runs %q", argv)
	}
	if _, err := (NewSessionCmd{Name: "w-codex-1", Dir: "/w", Cols: 80, Rows: 24, Argv: argv}).commands(); err != nil {
		t.Errorf("the codex session cannot start: %v", err)
	}
	if out, err := exec.Command(argv[0], append(argv[1:3], "echo", "ignored")...).Output(); err != nil || string(out) != "\n" {
		t.Errorf("sh's exec runs the program alone: %q, %v", out, err)
	}
	tm = NewTerminals(server.ServerWith(&configpkg.Config{TerminalCodexCmd: []string{"/bin/fake-codex", "--flag"}}))
	if !reflect.DeepEqual(tm.Codex, []string{"/bin/fake-codex", "--flag"}) {
		t.Errorf("a stand-in with arguments: %q", tm.Codex)
	}
}
