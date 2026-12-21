//go:build darwin || linux

package tickets

import (
	"cmp"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/web"
)

// fixture copies a testdata/local file to dir.
func fixture(t *testing.T, name, dir string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "local", name))
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(dir, name), string(data))
}

func TestNoTicketKeys(t *testing.T) {
	t.Parallel()
	long := "nt-" + strings.Repeat("a", keyspkg.MaxNoTicketKey-3)
	for _, key := range []string{"nt-fix-login", "nt-a", "nt-1a", "nt-item-2026", "nt-2026-2", "nt-12-34", long} {
		if !keyspkg.IsNoTicketKey(key) {
			t.Errorf("isNoTicketKey(%q) = false", key)
		}
		if got, ok := terminal.ParseTicketKey(" " + key + "\n"); !ok || got != key {
			t.Errorf("parseTicketKey(%q) = %q, %v", key, got, ok)
		}
		if got, ok := terminal.ParseJiraKey(key); ok {
			t.Errorf("parseJiraKey(%q) accepted %q", key, got)
		}
	}
	for _, key := range []string{"", "nt", "nt-", "nt--a", "nt-a-", "nt-A", "Nt-fix", "NT-FIX-LOGIN", "nt-fix_login", "nt-fix login",
		"nt-é", "nt-fix/x", "nt-2026", "nt-1", long + "a", "xnt-a", "PROJ-1"} {
		if keyspkg.IsNoTicketKey(key) {
			t.Errorf("isNoTicketKey(%q) = true", key)
		}
	}
	// A Jira-shaped key in lower case stays a Jira key, and an nt- key gets no Jira link.
	for in, want := range map[string]string{"nt-2026": "NT-2026", "proj-1": "PROJ-1"} {
		if got, ok := terminal.ParseTicketKey(in); !ok || got != want {
			t.Errorf("parseTicketKey(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	for _, in := range []string{"NT-FIX-LOGIN", "https://x.atlassian.net/browse/nt-fix", "https://x/boards/1?selectedIssue=nt-fix", "nt-Fix"} {
		if got, ok := terminal.ParseTicketKey(in); ok {
			t.Errorf("parseTicketKey(%q) accepted %q", in, got)
		}
	}
}

func TestNoTicketSlug(t *testing.T) {
	t.Parallel()
	slugs := map[string]string{
		strings.Repeat("x", 50):        strings.Repeat("x", 40),
		"a " + strings.Repeat("x", 45): "a-" + strings.Repeat("x", 38),
		strings.Repeat("7", 50):        "item-" + strings.Repeat("7", 35),
	}
	// The keys of testdata/local/keys.json, which the dialog's preview makes too (test/dashutil.test.js).
	data, err := os.ReadFile(filepath.Join("testdata", "local", "keys.json"))
	if err != nil {
		t.Fatal(err)
	}
	var keys map[string]string
	if err := json.Unmarshal(data, &keys); err != nil {
		t.Fatal(err)
	}
	for title, key := range keys {
		slugs[title] = strings.TrimPrefix(key, config.NoTicketPrefix)
	}
	for title, want := range slugs {
		got := noTicketSlug(title)
		if got != want {
			t.Errorf("noTicketSlug(%q) = %q, want %q", title, got, want)
		}
		if len(got) > maxSlug || !keyspkg.IsNoTicketKey(config.NoTicketPrefix+got) || !keyspkg.IsNoTicketKey(config.NoTicketPrefix+got+"-999") {
			t.Errorf("noTicketSlug(%q) = %q makes a bad key", title, got)
		}
	}
}

// The dialog's preview looks translit.json up a character at a time and lower-cases what it finds,
// so the server spells a title as it does only while each key is one character and each value ASCII.
func TestTranslitTable(t *testing.T) {
	t.Parallel()
	data, err := web.FS.ReadFile("translit.json")
	if err != nil {
		t.Fatal(err)
	}
	var table map[string]string
	if err := json.Unmarshal(data, &table); err != nil {
		t.Fatal(err)
	}
	for from, to := range table {
		if utf8.RuneCountInString(from) != 1 || strings.ContainsFunc(to, func(r rune) bool { return r > unicode.MaxASCII }) {
			t.Errorf("translit.json maps %q to %q, not a character to ASCII", from, to)
		}
	}
}

func TestLocalInputChecks(t *testing.T) {
	t.Parallel()
	if got := splitCriteria([]string{"- R-01: First\n\n2. Second\r\n* third ", "R-4) Fourth\tline", "  ", "r02: fifth", "R2D2 is a robot"}); !slices.Equal(got,
		[]string{"First", "Second", "third", "Fourth line", "fifth", "R2D2 is a robot"}) {
		t.Errorf("splitCriteria = %q", got)
	}
	if got, err := localCriteria([]string{strings.Repeat("c\n", MaxLocalCriteria)}); err != nil || len(got) != MaxLocalCriteria {
		t.Errorf("%d criteria: %d, %v", MaxLocalCriteria, len(got), err)
	}
	for _, values := range [][]string{{strings.Repeat("c\n", MaxLocalCriteria+1)}, {strings.Repeat("é", MaxLocalCriterion+1)}, {"a\x07b"}, {"a\u009bb"}} {
		if got, err := localCriteria(values); err == nil {
			t.Errorf("localCriteria(%.40q) = %q", values, got)
		}
	}
	if got, err := localCriteria([]string{strings.Repeat("é", MaxLocalCriterion)}); err != nil || len(got) != 1 {
		t.Errorf("a criterion of %d characters: %v", MaxLocalCriterion, err)
	}

	if got, err := LocalTitle("  Fix\tthe\n login  "); err != nil || got != "Fix the login" {
		t.Errorf("localTitle = %q, %v", got, err)
	}
	if got, err := LocalTitle(strings.Repeat("é", maxLocalTitle)); err != nil || got != strings.Repeat("é", maxLocalTitle) {
		t.Errorf("a title of %d characters: %v", maxLocalTitle, err)
	}
	for _, title := range []string{"", " \n\t ", strings.Repeat("a", maxLocalTitle+1), "a\x1b[31mb", "a\u0085b\u009b", "bad \xff utf-8"} {
		if got, err := LocalTitle(title); err == nil {
			t.Errorf("localTitle(%.40q) = %q", title, got)
		}
	}

	got, err := localGuidance("\r\n \n# One\r\nText\n```go\n# code\n## code\n```\n## Two\n### Three\n~~~~\n# in\n~~~\n# still in\n~~~~\n    # indented code\n#hashtag\n\n \n")
	want := "### One\nText\n```go\n# code\n## code\n```\n### Two\n### Three\n~~~~\n# in\n~~~\n# still in\n~~~~\n    # indented code\n#hashtag"
	if err != nil || got != want {
		t.Errorf("localGuidance = %q, %v\nwant %q", got, err, want)
	}
	if got, err := localGuidance("\tindented\n" + strings.Repeat("g", MaxLocalGuidance-10)); err != nil || !strings.HasPrefix(got, "\tindented\n") {
		t.Errorf("guidance of %d bytes: %v", MaxLocalGuidance, err)
	}
	for _, g := range []string{strings.Repeat("g", MaxLocalGuidance+1), "a\x00b", "a\x1bb", "bad \xff"} {
		if got, err := localGuidance(g); err == nil {
			t.Errorf("localGuidance(%.40q) = %.40q", g, got)
		}
	}
}

func TestBriefMarkdown(t *testing.T) {
	t.Parallel()
	want := testkit.ReadString(t, filepath.Join("testdata", "local", "brief.md"))
	guidance, err := localGuidance("Keep the change to the export dialog.\n\n## Background\nThe ticket's session reads this brief instead of a Jira issue.\n\n```md\n# not a heading of the brief\n```")
	if err != nil {
		t.Fatal(err)
	}
	in := localInput{title: "Fix the export copy", criteria: []string{"The dialog says Export CSV", "No user-facing text says download link"},
		guidance: guidance, launch: briefLaunch{model: "opus", effort: "high", review: "light"}}
	if got := briefMarkdown("nt-fix-the-export-copy", in); got != want {
		t.Errorf("brief:\n%s\nwant:\n%s", got, want)
	}
	if got := briefOptions(want); got != in.launch {
		t.Errorf("briefOptions = %+v", got)
	}
	if got := github.BriefTitle(want); got != "Fix the export copy" {
		t.Errorf("briefTitle = %q", got)
	}
	bare := briefMarkdown("nt-t", localInput{title: "T"})
	if bare != "# T\n\nKey: nt-t (no Jira ticket)\n\n## Acceptance criteria\n\n## Guidance\n" {
		t.Errorf("a bare brief: %q", bare)
	}
	if got := briefOptions(bare); got != (briefLaunch{}) {
		t.Errorf("briefOptions of a brief without options = %+v", got)
	}
	if got := briefOptions("## Options\n\n- Model: `sonnet`\n- Effort: ultracode\n- Review effort: thorough\n- Colour: red\n"); got != (briefLaunch{model: "sonnet"}) {
		t.Errorf("briefOptions keeps only what claude takes, and the review efforts it knows: %+v", got)
	}
	if got := briefOptions("## Options\n- Model: a b\n- effort: MAX\n- review effort: `Medium`\n## Later\n- Model: opus\n- Review effort: max\n"); got != (briefLaunch{effort: "max", review: "medium"}) {
		t.Errorf("briefOptions reads its own section: %+v", got)
	}
}

// A brief keeps the plan options its item starts with, plan effort then planner after the review
// effort, a planner's effort after "at", and briefOptions reads them back; auto and the session
// leave their lines out. Plan efforts, planners and planner efforts it does not know, an effort its
// planner lacks among them, it leaves out, the planner with its effort.
func TestBriefPlanOptions(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		launch briefLaunch
		lines  string
	}{
		{briefLaunch{review: "high", plan: "max", planner: "codex", plannerEffort: "xhigh"}, "- Review effort: high\n- Plan effort: max\n- Planner: codex at xhigh\n"},
		{briefLaunch{plan: "light"}, "- Plan effort: light\n"},
		{briefLaunch{planner: "fable"}, "- Planner: fable\n"},
		{briefLaunch{model: "opus", planner: "fable", plannerEffort: "max"}, "- Model: opus\n- Planner: fable at max\n"},
	} {
		md := briefMarkdown("nt-t", localInput{title: "T", launch: tc.launch})
		if !strings.HasSuffix(md, "## Options\n\n"+tc.lines) {
			t.Errorf("%+v: brief %q", tc.launch, md)
		}
		if got := briefOptions(md); got != tc.launch {
			t.Errorf("%+v: briefOptions = %+v", tc.launch, got)
		}
	}
	if md := briefMarkdown("nt-t", localInput{title: "T", launch: briefLaunch{plan: "auto", planner: "session"}}); strings.Contains(md, "Options") {
		t.Errorf("auto and the session: %q", md)
	}
	for md, want := range map[string]briefLaunch{
		"## Options\n- Plan effort: thorough\n- Planner: gemini\n":          {},
		"## Options\n- Plan effort: `High`\n- Planner: Codex at ULTRA\n":    {plan: "high", planner: "codex", plannerEffort: "ultra"},
		"## Options\n- Planner: fable at ultra\n":                           {},
		"## Options\n- Planner: fable at\n":                                 {},
		"## Options\n- Planner: session\n":                                  {planner: "session"},
		"## Options\n- Planner: session at high\n- Plan effort: auto\n":     {plan: "auto"},
		"## Options\n- Planner: codex at low\n## Later\n- Planner: fable\n": {planner: "codex", plannerEffort: "low"},
	} {
		if got := briefOptions(md); got != want {
			t.Errorf("briefOptions(%q) = %+v, want %+v", md, got, want)
		}
	}
}

func TestWriteNewFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "nt-x-brief.md")
	if err := fsx.WriteNewFile(path, []byte("first\n")); err != nil {
		t.Fatal(err)
	}
	if err := fsx.WriteNewFile(path, []byte("second\n")); !os.IsExist(err) {
		t.Errorf("a second write: %v", err)
	}
	if got := testkit.ReadString(t, path); got != "first\n" {
		t.Errorf("the file holds %q", got)
	}
	if fi, err := os.Stat(path); err != nil || fi.Mode().Perm() != 0o644 {
		t.Errorf("mode %v, %v", fi.Mode(), err)
	}
	if ents, _ := os.ReadDir(dir); len(ents) != 1 {
		t.Errorf("left behind: %v", ents)
	}
}

// A new item started at once: its brief, its ledger entry through `ticket start`, and its session
// launched like a Jira ticket's, which the board and the docs then show.
func TestLocalCreateStarts(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	got := e.item(t, map[string]any{"title": "Fix the export copy", "acs": []string{"The dialog says Export CSV", "- R-02: No user-facing text says download link"},
		"guidance": "Keep the change to the export dialog.\r\n\r\n## Background\r\nThe ticket's session reads this brief instead of a Jira issue.\n\n```md\n# not a heading of the brief\n```\n",
		"model":    "opus", "effort": "HIGH", "review": "Light", "cols": 100, "rows": 30})
	key := "nt-fix-the-export-copy"
	brief := filepath.Join(e.DocsDir, key+"-brief.md")
	if got.Key != key || got.Title != "Fix the export copy" || got.Brief != brief || !got.Started || got.Name != key+"-1" ||
		!terminal.UUIDRe.MatchString(got.SessionID) || got.Workspace != filepath.Join(e.Spaces, key) || got.Error != "" {
		t.Fatalf("item %+v", got)
	}
	if b := testkit.ReadString(t, brief); b != testkit.ReadString(t, filepath.Join("testdata", "local", "brief.md")) {
		t.Errorf("brief:\n%s", b)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"start " + key + " --title Fix the export copy --jira notes/" + key + "-brief.md"}) {
		t.Errorf("ticket calls %q", calls)
	}
	want := key + "\n" + got.SessionID + "\n/ticket " + key + "\n\nReview effort: light\n----\n"
	if !testkit.Eventually(5*time.Second, func() bool { data, _ := os.ReadFile(e.Record); return string(data) == want }) {
		data, _ := os.ReadFile(e.Record)
		t.Errorf("the stand-in got %q, want %q", data, want)
	}
	tags := terminal.MustTmux(t, e.tc, "display-message", "-p", "-t", terminal.TargetPane(got.Name), "#{@cb_ticket}|#{@cb_workspace}|#{@cb_role}|#{@cb_kind}|#{@cb_claude_session}|#{window_width}x#{window_height}")
	if tags != strings.Join([]string{key, got.Workspace, terminal.TicketRole, keyspkg.SessionClaude, got.SessionID, "100x30"}, "|") {
		t.Errorf("tags %q", tags)
	}

	_, tickets := ticketEnvDashboard(e.TicketEnv, t)
	if tk := tickets[key]; tk == nil || !tk.NoTicket || tk.JiraURL != nil || tk.Status != "research" || tk.Column != "in-progress" || tk.Title != "Fix the export copy" {
		t.Errorf("dashboard ticket %+v", tk)
	}
	docs := testkit.Decode[jira.TicketDocs](t, testkit.Call(t, e.Mux, "GET", "/api/tickets/docs?key="+key, nil))
	if docs.Brief == nil || docs.Brief.Name != key+"-brief.md" || docs.Brief.Markdown != testkit.ReadString(t, brief) || len(docs.Plans) != 0 {
		t.Errorf("docs %+v", docs)
	}

	again := e.item(t, map[string]any{"title": "fix THE export copy!", "start": false})
	if again.Key != key+"-2" || again.Started {
		t.Errorf("the same title again: %+v", again)
	}
	rec := e.post(t, map[string]any{"key": key})
	if c := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || c["name"] != key+"-1" || c["dead"] != false {
		t.Errorf("a start while it runs: %d %s", rec.Code, rec.Body)
	}
}

// An item not started waits in To Do; form values work as for the other session routes.
func TestLocalCreateTodo(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	got := e.item(t, map[string]any{"title": "Write the board docs", "acs": "First\nSecond", "start": false})
	key := "nt-write-the-board-docs"
	if got.Key != key || got.Started || got.Name != "" || got.SessionID != "" || got.Workspace != filepath.Join(e.Spaces, key) || got.Error != "" {
		t.Fatalf("item %+v", got)
	}
	if b := testkit.ReadString(t, got.Brief); b != "# Write the board docs\n\nKey: "+key+" (no Jira ticket)\n\n## Acceptance criteria\n\n- R-01: First\n- R-02: Second\n\n## Guidance\n" {
		t.Errorf("brief %q", b)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"start " + key + " --title Write the board docs --jira notes/" + key + "-brief.md",
		"set " + key + " status todo"}) {
		t.Errorf("ticket calls %q", calls)
	}
	if e.tc.HasSession(key + "-1") {
		t.Error("a session started")
	}
	if _, tickets := ticketEnvDashboard(e.TicketEnv, t); tickets[key] == nil || tickets[key].Status != keyspkg.StatusTodo || !tickets[key].NoTicket {
		t.Errorf("dashboard ticket %+v", tickets[key])
	}

	form := url.Values{"title": {"Form item"}, "acs": {"One\r\nTwo", "Three"}, "guidance": {"Hi"}, "start": {"false"}, "effort": {"max"}}
	req := httptest.NewRequest("POST", "/api/sessions/local", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("form: %d %s", rec.Code, rec.Body)
	}
	fi := testkit.Decode[LocalItem](t, rec)
	if b := testkit.ReadString(t, fi.Brief); fi.Key != "nt-form-item" || !strings.Contains(b, "- R-01: One\n- R-02: Two\n- R-03: Three\n\n## Guidance\n\nHi\n\n## Options\n\n- Effort: max\n") {
		t.Errorf("form item %+v, brief %q", fi, b)
	}
}

// What fails after the item exists leaves it in To Do with the error said; what fails before leaves
// nothing behind.
func TestLocalCreateFailures(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	for _, title := range []string{"fail-start", "no-entry"} {
		rec := e.post(t, map[string]any{"title": title})
		key := "nt-" + title
		if rec.Code != http.StatusInternalServerError {
			t.Errorf("%s: %d %s", title, rec.Code, rec.Body)
		}
		if _, err := os.Stat(filepath.Join(e.DocsDir, key+"-brief.md")); !os.IsNotExist(err) {
			t.Errorf("%s: the brief stayed: %v", title, err)
		}
		if e.tc.HasSession(key + "-1") {
			t.Errorf("%s: a session started", title)
		}
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); len(calls) != 2 || !strings.HasPrefix(calls[0], "start nt-fail-start ") || !strings.HasPrefix(calls[1], "start nt-no-entry ") {
		t.Errorf("ticket calls %q", calls)
	}

	// A pane command tmux cannot run: the item exists, so it waits in To Do and the answer says why.
	e.Srv.Cfg.TicketCommand = []string{"/nonexistent/claude"}
	got := e.item(t, map[string]any{"title": "Launch fails"})
	if got.Key != "nt-launch-fails" || got.Started || !strings.Contains(got.Error, "the session did not start") {
		t.Errorf("item %+v", got)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); calls[len(calls)-1] != "set nt-launch-fails status todo" {
		t.Errorf("ticket calls %q", calls)
	}

	// A status change that fails is said too.
	textx.WriteScript(t, e.Srv.Cfg.TicketCLI, "#!/bin/sh\ncase \"$1\" in set) echo 'ticket: the ledger is locked' >&2; exit 1 ;; esac\n"+
		"printf '{\"key\": \"%s\"}\\n' \"$2\" > "+textx.DashQuote(e.Tickets)+"/\"$2\".json\n")
	got = e.item(t, map[string]any{"title": "Status fails", "start": false})
	if got.Key != "nt-status-fails" || got.Error != "ticket set nt-status-fails status todo failed: ticket: the ledger is locked" {
		t.Errorf("item %+v", got)
	}

	// docs_dir is made with its first brief, unless it cannot be: in a folder that is there alone.
	e.Srv.Cfg.DocsDir = filepath.Join(e.Root, "made", "docs")
	if err := os.Mkdir(filepath.Join(e.Root, "made"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := e.item(t, map[string]any{"title": "New dir", "start": false}); got.Brief != filepath.Join(e.Root, "made", "docs", "nt-new-dir-brief.md") {
		t.Errorf("a docs_dir not there yet: %+v", got)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "a-file"), "x\n")
	e.Srv.Cfg.DocsDir = filepath.Join(e.Root, "a-file", "docs")
	if rec := e.post(t, map[string]any{"title": "No dir"}); rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "docs_dir") {
		t.Errorf("a docs_dir that cannot be made: %d %s", rec.Code, rec.Body)
	}
	e.Srv.Cfg.DocsDir, e.Srv.Cfg.TicketCwd = e.DocsDir, filepath.Join(e.Root, "missing")
	if rec := e.post(t, map[string]any{"title": "No cwd"}); rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "ticket_cwd") {
		t.Errorf("missing ticket_cwd: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(e.DocsDir, "nt-no-cwd-brief.md")); !os.IsNotExist(err) {
		t.Errorf("a brief was written: %v", err)
	}
}

func TestLocalValidation(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	fixture(t, "nt-fix-login.json", e.Tickets)
	fixture(t, "nt-fix-login-brief.md", e.DocsDir)
	for _, body := range []map[string]any{
		{}, {"title": "  "}, {"title": strings.Repeat("a", maxLocalTitle+1)}, {"title": "a\u0007b"},
		{"title": "ok", "acs": strings.Repeat("c\n", MaxLocalCriteria+1)}, {"title": "ok", "acs": []string{strings.Repeat("x", MaxLocalCriterion+1)}},
		{"title": "ok", "acs": 5}, {"title": "ok", "acs": []any{"a", 1}}, {"title": "ok", "guidance": strings.Repeat("g", MaxLocalGuidance+1)},
		{"title": "ok", "model": "a b"}, {"title": "ok", "effort": "ultracode"}, {"title": "ok", "review": "thorough"}, {"key": "nt-fix-login", "review": "xhigh"},
		{"title": "ok", "plan": "thorough"}, {"title": "ok", "planner": "gemini"}, {"title": "ok", "plannerEffort": "high"},
		{"title": "ok", "planner": "session", "plannerEffort": "high"}, {"title": "ok", "planner": "fable", "plannerEffort": "ultra"},
		{"key": "nt-fix-login", "planner": "codex", "plannerEffort": "huge"},
		{"title": "ok", "start": "maybe"}, {"title": "ok", "replace": "maybe"},
		{"key": "NT-FIX-LOGIN"}, {"key": "nt-2026"}, {"key": "PROJ-1"}, {"key": "nt-fix-login", "title": "x"},
		{"key": "nt-fix-login", "acs": []string{"x"}}, {"key": "nt-fix-login", "guidance": "x"}, {"key": "nt-fix-login", "start": false},
	} {
		if rec := e.post(t, body); rec.Code != http.StatusBadRequest {
			t.Errorf("%.80v: %d %s", body, rec.Code, rec.Body)
		}
	}
	big := e.post(t, map[string]any{"title": "ok", "guidance": strings.Repeat("g", maxLocalBody)})
	if big.Code != http.StatusBadRequest || !strings.Contains(big.Body.String(), "over") {
		t.Errorf("a body over the limit: %d %.100s", big.Code, big.Body)
	}
	req := httptest.NewRequest("POST", "/api/sessions/local", strings.NewReader(`{"title":"x"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin: %d", rec.Code)
	}
	if calls := testkit.Invocations(t, e.CLILog); len(calls) != 0 {
		t.Errorf("ticket calls %q", testkit.Joined(calls))
	}
	if ents, _ := os.ReadDir(e.DocsDir); len(ents) != 1 {
		t.Errorf("docs_dir holds %v", ents)
	}
}

// A key starts its item later: the model and effort default to the brief's, a parked item or one in
// the to-do lane moves to research, and an existing session answers as POST /api/sessions/ticket does.
func TestLocalStartExisting(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	fixture(t, "nt-fix-login.json", e.Tickets)
	fixture(t, "nt-fix-login-brief.md", e.DocsDir)
	e.Srv.Cfg.TicketCommand = nil
	claude, record := testkit.ClaudeStandIn(t, "3")
	e.O.Term.Claude = claude

	got := e.item(t, map[string]any{"key": "nt-fix-login", "model": "sonnet", "cols": 90, "rows": 30})
	if got.Key != "nt-fix-login" || got.Title != "Fix the login redirect" || got.Brief != filepath.Join(e.DocsDir, "nt-fix-login-brief.md") ||
		!got.Started || got.Name != "nt-fix-login-1" || !terminal.UUIDRe.MatchString(got.SessionID) || got.Workspace != filepath.Join(e.Spaces, "nt-fix-login") || got.Error != "" {
		t.Fatalf("item %+v", got)
	}
	want := "--session-id\n" + got.SessionID + "\n-n\nnt-fix-login-1\n--settings\n" + terminal.SessionSettings("high") + "\n--model\nsonnet\n--effort\nhigh\n" +
		"--permission-mode\nauto\n/ticket nt-fix-login\nenv truecolor 1\n"
	if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 1 && r[0] == want }) {
		t.Fatalf("claude ran with %q, want %q", testkit.Runs(record), want)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"set nt-fix-login status research"}) {
		t.Errorf("ticket calls %q", calls)
	}
	if _, tickets := ticketEnvDashboard(e.TicketEnv, t); tickets["nt-fix-login"].Status != "research" {
		t.Errorf("status %s", tickets["nt-fix-login"].Status)
	}

	if !testkit.Eventually(5*time.Second, func() bool { s, err := e.O.Term.Session("nt-fix-login-1"); return err == nil && s.Dead }) {
		t.Fatal("the stand-in did not exit")
	}
	rec := e.post(t, map[string]any{"key": "nt-fix-login"})
	if c := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusConflict || c["name"] != "nt-fix-login-1" || c["dead"] != true {
		t.Fatalf("a start after claude exited: %d %s", rec.Code, rec.Body)
	}
	again := e.item(t, map[string]any{"key": "nt-fix-login", "replace": true})
	if !again.Started || again.SessionID == got.SessionID {
		t.Errorf("replace: %+v", again)
	}
	if !testkit.Eventually(5*time.Second, func() bool { return len(testkit.Runs(record)) == 2 }) || !strings.Contains(testkit.Runs(record)[1], "--model\nopus\n--effort\nhigh\n") {
		t.Errorf("the replacement ran with %q", testkit.Runs(record))
	}
	if calls := testkit.Invocations(t, e.CLILog); len(calls) != 1 {
		t.Errorf("a research item's status changed: %q", testkit.Joined(calls))
	}

	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-later.json"), `{"key": "nt-later", "title": "Later", "status": "todo"}`)
	testkit.WriteFile(t, filepath.Join(e.DocsDir, "nt-later-brief.md"), "# Later\n")
	if later := e.item(t, map[string]any{"key": "nt-later"}); !later.Started || later.Error != "" {
		t.Errorf("an item in To Do: %+v", later)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); calls[len(calls)-1] != "set nt-later status research" {
		t.Errorf("ticket calls %q", calls)
	}

	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-no-brief.json"), `{"key": "nt-no-brief", "status": "parked"}`)
	if err := os.Symlink(filepath.Join(e.DocsDir, "nt-fix-login-brief.md"), filepath.Join(e.DocsDir, "nt-linked-brief.md")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-linked.json"), `{"key": "nt-linked", "status": "parked"}`)
	for _, key := range []string{"nt-nope", "nt-no-brief", "nt-linked"} {
		if rec := e.post(t, map[string]any{"key": key}); rec.Code != http.StatusNotFound {
			t.Errorf("%s: %d %s", key, rec.Code, rec.Body)
		}
	}
}

// An existing item starts in Settings' ticket_defaults.permission_mode, auto while unset; a mode the
// start picks, or its brief keeps from an earlier pick, wins over Settings'.
func TestLocalStartExistingPermissionMode(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, settings, pick, brief, want string
	}{
		{"unset in Settings", "", "", "", "auto"},
		{"default in Settings", "default", "", "", "default"},
		{"auto in Settings", "auto", "", "", "auto"},
		{"plan in Settings", "plan", "", "", "plan"},
		{"picked at the start over Settings' plan", "plan", "acceptEdits", "", "acceptEdits"},
		{"kept in the brief over Settings' plan", "plan", "", "bypassPermissions", "bypassPermissions"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := NewLocalEnv(t)
			fixture(t, "nt-fix-login.json", e.Tickets)
			fixture(t, "nt-fix-login-brief.md", e.DocsDir)
			if tc.brief != "" {
				brief := filepath.Join(e.DocsDir, "nt-fix-login-brief.md")
				testkit.WriteFile(t, brief, testkit.ReadString(t, brief)+"- Permission mode: "+tc.brief+"\n")
			}
			e.Srv.Cfg.TicketCommand = nil
			e.Srv.Cfg.TicketDefaults.PermissionMode = tc.settings
			claude, record := testkit.ClaudeStandIn(t, "3")
			e.O.Term.Claude = claude
			in := map[string]any{"key": "nt-fix-login", "cols": 90, "rows": 30}
			if tc.pick != "" {
				in["permissionMode"] = tc.pick
			}
			got := e.item(t, in)
			want := "--session-id\n" + got.SessionID + "\n-n\nnt-fix-login-1\n--settings\n" + terminal.SessionSettings("high") + "\n--model\nopus\n--effort\nhigh\n" +
				"--permission-mode\n" + tc.want + "\n/ticket nt-fix-login\nenv truecolor 1\n"
			if !testkit.Eventually(5*time.Second, func() bool { r := testkit.Runs(record); return len(r) == 1 && r[0] == want }) {
				t.Fatalf("claude ran with %q, want %q", testkit.Runs(record), want)
			}
			// a mode the start or the brief names lasts for the session's life; Settings' is read again
			e.Srv.Cfg.TicketDefaults.PermissionMode = "default"
			if got, want := e.O.Term.SessionMode(got.SessionID), cmp.Or(tc.pick, tc.brief, "default"); got != want {
				t.Errorf("its resumes take %q, want %q", got, want)
			}
		})
	}
}

// An item left waiting in To Do keeps its review effort in its brief's ## Options, auto leaving it out,
// and its later launch from the board starts on it, the request's own winning when it gives one.
func TestLocalReviewEffortKept(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	waiting := e.item(t, map[string]any{"title": "Fix the totals", "start": false, "review": "Medium"})
	if b := testkit.ReadString(t, waiting.Brief); waiting.Started || !strings.HasSuffix(b, "## Guidance\n\n## Options\n\n- Review effort: medium\n") {
		t.Errorf("item %+v, brief %q", waiting, b)
	}
	if b := testkit.ReadString(t, e.item(t, map[string]any{"title": "Fix the header", "start": false, "review": "auto"}).Brief); strings.Contains(b, "Options") {
		t.Errorf("a brief of review effort auto: %q", b)
	}
	other := e.item(t, map[string]any{"title": "Fix the footer", "start": false, "review": "light"})
	for _, tc := range []struct {
		body map[string]any
		want string
	}{
		{map[string]any{"key": waiting.Key}, "/ticket nt-fix-the-totals\n\nReview effort: medium\n----\n"},
		{map[string]any{"key": other.Key, "review": "max"}, "/ticket nt-fix-the-footer\n\nReview effort: max\n----\n"},
	} {
		got := e.item(t, tc.body)
		if !got.Started || got.Error != "" {
			t.Fatalf("%v: %+v", tc.body, got)
		}
		if !testkit.Eventually(5*time.Second, func() bool {
			data, _ := os.ReadFile(e.Record)
			return strings.Contains(string(data), got.SessionID+"\n"+tc.want)
		}) {
			data, _ := os.ReadFile(e.Record)
			t.Errorf("%v: the stand-in got %q, want %q", tc.body, data, tc.want)
		}
	}
}

// An item keeps its plan options in its brief as it does its review effort, and its later launch
// starts on them; the request's planner, the session too, wins with its own effort, none falling back
// to the brief's.
func TestLocalPlanOptionsKept(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	waiting := e.item(t, map[string]any{"title": "Fix the totals", "start": false, "review": "high", "plan": "Max", "planner": "Codex", "plannerEffort": "XHigh"})
	if b := testkit.ReadString(t, waiting.Brief); waiting.Started || !strings.HasSuffix(b, "## Options\n\n- Review effort: high\n- Plan effort: max\n- Planner: codex at xhigh\n") {
		t.Errorf("item %+v, brief %q", waiting, b)
	}
	other := e.item(t, map[string]any{"title": "Fix the footer", "start": false, "plan": "light", "planner": "fable", "plannerEffort": "max"})
	third := e.item(t, map[string]any{"title": "Fix the header", "start": false, "plan": "medium", "planner": "codex"})
	for _, tc := range []struct {
		body map[string]any
		want string
	}{
		{map[string]any{"key": waiting.Key}, "/ticket nt-fix-the-totals\n\nReview effort: high\nPlan effort: max\nPlanner: codex at xhigh\n----\n"},
		{map[string]any{"key": other.Key, "planner": "codex"}, "/ticket nt-fix-the-footer\n\nPlan effort: light\nPlanner: codex\n----\n"},
		{map[string]any{"key": third.Key, "plan": "high", "planner": "session"}, "/ticket nt-fix-the-header\n\nPlan effort: high\n----\n"},
	} {
		got := e.item(t, tc.body)
		if !got.Started || got.Error != "" {
			t.Fatalf("%v: %+v", tc.body, got)
		}
		if !testkit.Eventually(5*time.Second, func() bool {
			data, _ := os.ReadFile(e.Record)
			return strings.Contains(string(data), got.SessionID+"\n"+tc.want)
		}) {
			data, _ := os.ReadFile(e.Record)
			t.Errorf("%v: the stand-in got %q, want %q", tc.body, data, tc.want)
		}
	}
}

// An item whose brief is in its space's docs folder, put there by hand, starts from that brief, the
// space's before docs_dir's, as every reader of its docs takes it. A new item's brief goes to
// docs_dir, where it outlives the space.
func TestLocalBriefInSpace(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	e.Srv.Cfg.TicketCommand = nil
	claude, record := testkit.ClaudeStandIn(t, "3")
	e.O.Term.Claude = claude
	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-moved.json"), `{"key": "nt-moved", "title": "Moved", "status": "todo"}`)
	brief := filepath.Join(e.Spaces, "nt-moved", e.Srv.Cfg.EffectiveSpaceDocsFolder(), "nt-moved-brief.md")
	testkit.WriteFile(t, brief, "# Moved\n\nKey: nt-moved (no Jira ticket)\n\n## Options\n\n- Model: sonnet\n")
	testkit.WriteFile(t, filepath.Join(e.DocsDir, "nt-moved-brief.md"), "# Of before\n\n## Options\n\n- Model: opus\n")
	if got := e.item(t, map[string]any{"key": "nt-moved"}); !got.Started || got.Brief != brief || got.Error != "" {
		t.Fatalf("item %+v", got)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		r := testkit.Runs(record)
		return len(r) == 1 && strings.Contains(r[0], "--model\nsonnet\n")
	}) {
		t.Errorf("claude ran with %q", testkit.Runs(record))
	}

	item := e.item(t, map[string]any{"title": "Tidy the brief", "start": false})
	if item.Brief != filepath.Join(e.DocsDir, item.Key+"-brief.md") {
		t.Errorf("a new item's brief: %s", item.Brief)
	}
}

// A new key avoids every key in use: a space, a file of docs_dir, an archived entry, a tmux session
// tagged with it or named after it as before. Creations run one at a time, so two at once get two
// keys.
func TestLocalUniqueKeys(t *testing.T) {
	t.Parallel()
	e := NewLocalEnv(t)
	if err := os.MkdirAll(filepath.Join(e.Spaces, "nt-cleanup"), 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.DocsDir, "NT-CLEANUP-2-plan.md"), "a plan\n")
	testkit.WriteFile(t, filepath.Join(e.Tickets, "archive", "nt-cleanup-3.json"), `{"key": "nt-cleanup-3"}`)
	if err := e.tc.NewSession(terminal.NewSessionCmd{Name: "nt-cleanup-4-claude", Dir: e.Root, Cols: 80, Rows: 24, Argv: testkit.Sleeper}); err != nil {
		t.Fatal(err)
	}
	if err := e.tc.NewSession(terminal.NewSessionCmd{Name: "nt-cleanup-5-1", Dir: e.Root, Cols: 80, Rows: 24, Argv: testkit.Sleeper,
		Tags: terminal.SessionTags(filepath.Join(e.Spaces, "nt-cleanup-5"), "nt-cleanup-5", keyspkg.SessionClaude, terminal.TicketRole, "", nil)}); err != nil {
		t.Fatal(err)
	}
	if got := e.item(t, map[string]any{"title": "Cleanup", "start": false}); got.Key != "nt-cleanup-6" {
		t.Errorf("key %s", got.Key)
	}

	var wg sync.WaitGroup
	recs := make([]*httptest.ResponseRecorder, 4)
	for i := range recs {
		wg.Go(func() {
			req := httptest.NewRequest("POST", "/api/sessions/local", strings.NewReader(`{"title": "Same title", "start": false}`))
			req.Header.Set("Content-Type", "application/json")
			recs[i] = httptest.NewRecorder()
			e.Mux.ServeHTTP(recs[i], req)
		})
	}
	wg.Wait()
	var keys []string
	for _, rec := range recs {
		keys = append(keys, testkit.Decode[LocalItem](t, rec).Key)
	}
	slices.Sort(keys)
	if !slices.Equal(keys, []string{"nt-same-title", "nt-same-title-2", "nt-same-title-3", "nt-same-title-4"}) {
		t.Errorf("keys %q", keys)
	}
	for _, key := range keys {
		if b := testkit.ReadString(t, filepath.Join(e.DocsDir, key+"-brief.md")); !strings.Contains(b, "Key: "+key+" ") {
			t.Errorf("%s: brief %q", key, b)
		}
	}
	testkit.Invocations(t, e.CLILog) // fails on overlapping CLI commands
}

// The Jira routes refuse nt- keys, which name no Jira issue, before running anything.
func TestJiraRoutesRefuseNoTicketKeys(t *testing.T) {
	t.Parallel()
	e, twgLog := jira.NewJiraEnv(t)
	e.WithTerminals(t)
	fixture(t, "nt-fix-login.json", e.Tickets)
	for _, tc := range []struct{ method, target string }{
		{"POST", "/api/jira/start?key=nt-fix-login"},
		{"GET", "/api/jira/issue?key=nt-fix-login"},
	} {
		if rec := testkit.Call(t, e.Mux, tc.method, tc.target, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%s %s: %d %s", tc.method, tc.target, rec.Code, rec.Body)
		}
	}
	for _, body := range []map[string]any{{"key": "nt-fix-login"}, {"key": "nt-fix-login", "transition": true}} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/jira/start", body); rec.Code != http.StatusBadRequest ||
			!strings.Contains(rec.Body.String(), "/api/sessions/local") {
			t.Errorf("start %v: %d %s", body, rec.Code, rec.Body)
		}
	}
	if e.O.Term.Tmux.HasSession("nt-fix-login-1") {
		t.Error("a session started")
	}
	if calls := testkit.Invocations(t, twgLog); len(calls) != 0 {
		t.Errorf("twg calls %q", testkit.Joined(calls))
	}
}

// POST /api/sessions/ticket and resume-claude take nt- keys as they are.
func TestTicketSessionsTakeNoTicketKeys(t *testing.T) {
	t.Parallel()
	cmd, record := testkit.FakeClaude(t, "")
	cfg := config.TicketsConfig(t, cmd)
	spaces := cfg.EffectiveSpacesDir()
	tm, mux := terminal.NewTestTerminals(t, cfg)
	rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": " nt-fix-login "})
	if rec.Code != http.StatusOK {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	got := testkit.Decode[terminal.TicketStarted](t, rec)
	if got.Name != "nt-fix-login-1" || got.Key != "nt-fix-login" || got.Workspace != filepath.Join(spaces, "nt-fix-login") {
		t.Fatalf("response %+v", got)
	}
	want := "nt-fix-login\n" + got.SessionID + "\n/ticket:ticket nt-fix-login\n----\n"
	if !testkit.Eventually(5*time.Second, func() bool { data, _ := os.ReadFile(record); return string(data) == want }) {
		data, _ := os.ReadFile(record)
		t.Fatalf("the stand-in got %q, want %q", data, want)
	}
	if s, err := tm.Session("nt-fix-login-1"); err != nil || s.Ticket != "nt-fix-login" || s.Role != terminal.TicketRole {
		t.Errorf("session %+v, %v", s, err)
	}
	for _, ticket := range []string{"NT-FIX-LOGIN", "nt-Fix"} {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions/ticket", map[string]any{"ticket": ticket}); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", ticket, rec.Code, rec.Body)
		}
	}

	projects := tm.S.Cfg.ClaudeProjectsDir
	testkit.WriteTranscript(t, projects, testkit.TestSessionID)
	space := filepath.Join(spaces, "nt-other")
	if err := os.MkdirAll(space, 0o755); err != nil {
		t.Fatal(err)
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/resume-claude", map[string]any{"id": testkit.TestSessionID, "cwd": space, "ticket": "nt-other"})
	if rec.Code != http.StatusOK || testkit.Decode[map[string]string](t, rec)["name"] != "nt-other-1" {
		t.Fatalf("resume-claude: %d %s", rec.Code, rec.Body)
	}
	if s, err := tm.Session("nt-other-1"); err != nil || s.Ticket != "nt-other" || s.Workspace != space || s.Role != terminal.TicketRole {
		t.Errorf("resumed session %+v, %v", s, err)
	}
}

func TestLongerKeys(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	docsDir, tickets, spaces := filepath.Join(root, "docs"), filepath.Join(root, "tickets"), filepath.Join(root, "ws")
	for _, name := range []string{"nt-fix-brief.md", "nt-fix-login-brief.md", "nt-fix-login-plan.md", "nt-fixed-brief.md", "nt-fix-x-y-brief.md"} {
		testkit.WriteFile(t, filepath.Join(docsDir, name), "x\n")
	}
	testkit.WriteFile(t, filepath.Join(tickets, "nt-fix-ui.json"), "{}")
	testkit.WriteFile(t, filepath.Join(tickets, "NT-FIX-CAPS.json"), "{}")
	if err := os.MkdirAll(filepath.Join(spaces, "nt-fix-api"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := keyspkg.LongerKeys("nt-fix", docsDir, tickets, spaces); !slices.Equal(got, []string{"nt-fix-api", "nt-fix-login", "nt-fix-ui", "nt-fix-x-y"}) {
		t.Errorf("longerKeys = %q", got)
	}
	if got := keyspkg.LongerKeys("DEMO-1", docsDir, tickets, spaces); got != nil {
		t.Errorf("a Jira key: %q", got)
	}
	if got := fmt.Sprint(keyspkg.LongerKeys("nt-fix-login", docsDir, tickets, spaces)); got != "[]" {
		t.Errorf("nt-fix-login: %s", got)
	}
}
