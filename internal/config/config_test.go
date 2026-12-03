package config

import (
	"encoding/json"
	"errors"
	"go/scanner"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestLoadConfig_CreatesTheFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "workbench", "config.json")
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if c.Listen != "127.0.0.1:7878" || c.Password == "" || c.Secret == "" {
		t.Fatalf("got %+v", c)
	}
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, want 0600", fi.Mode().Perm())
	}
	text := testkit.ReadText(t, path)
	for _, key := range []string{"hosts", "max_gopls", "tmux_socket", "ticket_cwd", "spaces_dir", "tickets_dir", "claude_sessions_dir", "claude_projects_dir", "allow_remote_terminals", "ticket_command", "refresh_every", "terminal_claude_cmd", "terminal_codex_cmd", "day_start", "task_model", "jira_rest", "artifact_dirs", "granular_repos",
		"docs_dir", "ticket_cli", "login_shell", "clones_dir", "ticket_reads", "space_docs_folder", "space_local_files", "brief_ref", "texts", "operations", "dev_env",
		"jira_workflow", "jira_fields", "pr_announce", "examples", "profile_dir", "agent_plugins", "claude_config_dir"} {
		if strings.Contains(text, `"`+key+`"`) {
			t.Errorf("new config has %s:\n%s", key, text)
		}
	}
	again, err := LoadConfig(path)
	if err != nil || again.Password != c.Password || again.Secret != c.Secret {
		t.Errorf("reload = %+v, %v", again, err)
	}
	testkit.AssertOnlyFile(t, filepath.Dir(path), "config.json")
}

func TestLoadConfig_SavesOnlyWhenItFillsAPasswordOrSecret(t *testing.T) {
	for _, tc := range []struct {
		name, content string
		rewrite       bool
	}{
		{"complete and hand-edited", "{\n\t\"password\": \"pw\", \"secret\": \"s\",\n\t\"some_future_key\": true\n}\n", false},
		{"defaults left out", `{"password":"pw","secret":"s"}`, false},
		{"no password", `{"secret":"s","listen":"127.0.0.1:9"}`, true},
		{"no secret", `{"password":"pw"}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := testkit.WriteConfigFile(t, tc.content)
			c, err := LoadConfig(path)
			if err != nil {
				t.Fatal(err)
			}
			text := testkit.ReadText(t, path)
			if rewritten := text != tc.content; rewritten != tc.rewrite {
				t.Fatalf("rewritten = %v, want %v; file:\n%s", rewritten, tc.rewrite, text)
			}
			if again, err := LoadConfig(path); err != nil || again.Password != c.Password || again.Secret != c.Secret || again.Listen != c.Listen {
				t.Errorf("reload = %+v, %v; want %+v", again, err, c)
			}
			testkit.AssertOnlyFile(t, filepath.Dir(path), "config.json")
		})
	}
}

func TestLoadConfig_InvalidJSONIsLeftAlone(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":`)
	if _, err := LoadConfig(path); err == nil {
		t.Fatal("no error for invalid JSON")
	}
	if text := testkit.ReadText(t, path); text != `{"password":` {
		t.Errorf("file changed to %q", text)
	}
}

func TestLoadConfig_WorkbenchKeys(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","hosts":["devbox"],"max_gopls":4,"tmux_socket":"cbt-x",
		"ticket_cwd":"/w","spaces_dir":"/s","tickets_dir":"/t","claude_sessions_dir":"/cs","claude_projects_dir":"/cp",
		"allow_remote_terminals":true,"ticket_command":["/bin/echo","{key}","{session_id}"]}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	got := []any{c.Hosts, c.EffectiveMaxGopls(), c.EffectiveTmuxSocket(), c.EffectiveTicketCwd(), c.EffectiveSpacesDir(), c.EffectiveTicketsDir(), c.EffectiveClaudeSessionsDir(), c.EffectiveClaudeProjectsDir(), c.AllowRemoteTerminals, c.TicketCommand}
	want := []any{[]string{"devbox"}, 4, "cbt-x", "/w", "/s", "/t", "/cs", "/cp", true, []string{"/bin/echo", "{key}", "{session_id}"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

// refresh_every is off unless set, at least 5m when on, and anything else stops Workbench from
// starting.
func TestLoadConfig_RefreshEvery(t *testing.T) {
	for value, want := range map[string]time.Duration{"": 0, "0": 0, "0s": 0, "5m": 5 * time.Minute, "30m": 30 * time.Minute, "1h30m": 90 * time.Minute} {
		c, err := LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","refresh_every":"`+value+`"}`))
		if err != nil || c.EffectiveRefreshEvery() != want {
			t.Errorf("refresh_every %q: %v, %v, want %s", value, c, err, want)
		}
	}
	for _, value := range []string{"4m59s", "1m", "-30m", "soon", "30"} {
		path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","refresh_every":"`+value+`"}`)
		if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "refresh_every") {
			t.Errorf("refresh_every %q: %v, want an error naming refresh_every", value, err)
		}
		if (&Config{RefreshEvery: value}).EffectiveRefreshEvery() != 0 {
			t.Errorf("refresh_every %q refreshes in the background", value)
		}
	}
	if c, err := LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)); err != nil || c.EffectiveRefreshEvery() != 0 {
		t.Errorf("without refresh_every: %v, %v", c, err)
	}
}

// day_start is 08:00 unless set, a time before noon when set, and anything else stops Workbench
// from starting: a time from noon on as a day begins before noon, the rest as no time of day.
func TestLoadConfig_DayStart(t *testing.T) {
	for value, want := range map[string]time.Duration{"": 8 * time.Hour, "08:00": 8 * time.Hour, "04:00": 4 * time.Hour, "00:00": 0,
		"07:30": 7*time.Hour + 30*time.Minute, "11:59": 11*time.Hour + 59*time.Minute} {
		c, err := LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","day_start":"`+value+`"}`))
		if err != nil || c.EffectiveDayStart() != want {
			t.Errorf("day_start %q: %v, %v, want %s", value, c, err, want)
		}
	}
	const afternoon, noTime = "a day begins before noon", "is not a time"
	for value, why := range map[string]string{"12:00": afternoon, "13:30": afternoon, "19:59": afternoon, "20:00": afternoon, "23:59": afternoon,
		"24:00": noTime, "8:00": noTime, "08:60": noTime, "08:00:00": noTime, "8am": noTime, "-01:00": noTime, " 08:00": noTime, "0800": noTime} {
		path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","day_start":"`+value+`"}`)
		if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "day_start") || !strings.Contains(err.Error(), why) {
			t.Errorf("day_start %q: %v, want an error naming day_start that says %q", value, err, why)
		}
		if got := (&Config{DayStart: value}).EffectiveDayStart(); got != 8*time.Hour {
			t.Errorf("day_start %q starts the day at %s, want the default", value, got)
		}
	}
	if c, err := LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)); err != nil || c.EffectiveDayStart() != 8*time.Hour || c.DayStartText() != "08:00" {
		t.Errorf("without day_start: %v, %v", c, err)
	}
	if got := (&Config{DayStart: "04:05"}).DayStartText(); got != "04:05" {
		t.Errorf("dayStartText = %q", got)
	}
}

// Today settings write day_start into the config file as it is on disk, not as Workbench loaded it:
// a hand edit made since the start and a key Workbench does not know stay, in their order, indented
// as save indents the file; "" takes day_start out, and a file without it gets it last. A file gone
// is written whole, and one that no longer parses is left as it is. The config's own day_start is
// SetDayStart's to change.
func TestConfigWriteDayStart(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","task_model":"claude-haiku-5-5"}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	write := func(value, want string) {
		t.Helper()
		if err := c.WriteDayStart(value); err != nil {
			t.Fatalf("day_start %q: %v", value, err)
		}
		if got := testkit.ReadText(t, path); got != want {
			t.Errorf("day_start %q wrote:\n%s\nwant:\n%s", value, got, want)
		}
	}
	const kept = `  "password": "pw",
  "task_model": "claude-sonnet-5",
  "my_note": {
    "keep": [
      1,
      2
    ]
  }`
	testkit.WriteFile(t, path, "{\n\t\"secret\": \"s\", \"day_start\": \"06:00\", \"password\": \"pw\",\n\t\"task_model\": \"claude-sonnet-5\", \"my_note\": {\"keep\": [1, 2]}, \"day_start\": \"06:30\"\n}\n")
	write("07:30", "{\n  \"secret\": \"s\",\n  \"day_start\": \"07:30\",\n"+kept+"\n}")
	write("", "{\n  \"secret\": \"s\",\n"+kept+"\n}")
	write("05:00", "{\n  \"secret\": \"s\",\n"+kept+",\n  \"day_start\": \"05:00\"\n}")
	if got := c.DayStartText(); got != "08:00" {
		t.Errorf("writing the file made day_start %s", got)
	}
	if again, err := LoadConfig(path); err != nil || again.DayStartText() != "05:00" || again.TaskModel != "claude-sonnet-5" {
		t.Errorf("the file written loads as %+v, %v", again, err)
	}
	testkit.AssertOnlyFile(t, filepath.Dir(path), "config.json")

	for _, broken := range []string{"", `{"password": "pw",`, `["password"]`, "null", `{"password": "pw"} {}`, `{"password": "pw"} x`} {
		testkit.WriteFile(t, path, broken)
		if err := c.WriteDayStart("07:30"); err == nil || !strings.Contains(err.Error(), "does not parse") || testkit.ReadText(t, path) != broken {
			t.Errorf("a file of %q: %v, left %q", broken, err, testkit.ReadText(t, path))
		}
	}

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := c.WriteDayStart("07:30"); err != nil {
		t.Fatal(err)
	}
	if again, err := LoadConfig(path); err != nil || again.Password != "pw" || again.Secret != "s" || again.TaskModel != "claude-haiku-5-5" || again.DayStartText() != "07:30" {
		t.Errorf("a file gone is written as %+v, %v", again, err)
	}
}

// task_model is Haiku 5.5 unless set, and a model id when set.
func TestLoadConfig_TaskModel(t *testing.T) {
	c, err := LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`))
	if err != nil || c.EffectiveTaskModel() != "claude-haiku-5-5" {
		t.Errorf("without task_model: %v, %v", c, err)
	}
	if c, err = LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","task_model":"claude-sonnet-5-5"}`)); err != nil || c.EffectiveTaskModel() != "claude-sonnet-5-5" {
		t.Errorf("task_model set: %v, %v", c, err)
	}
	for _, value := range []string{"haiku; rm -rf ~", "--dangerously-skip-permissions", "a b", strings.Repeat("m", 65)} {
		path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","task_model":"`+value+`"}`)
		if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "task_model") {
			t.Errorf("task_model %q: %v, want an error naming task_model", value, err)
		}
	}
}

// jira_rest is left out unless set; set, it is a site's host name, an email address and either a
// Keychain item's service name or a command that prints the token, and anything else stops Workbench
// from starting.
func TestLoadConfig_JiraREST(t *testing.T) {
	for _, content := range []string{`{"password":"pw","secret":"s"}`, `{"password":"pw","secret":"s","jira_rest":null}`} {
		if c, err := LoadConfig(testkit.WriteConfigFile(t, content)); err != nil || c.EffectiveJiraREST() != nil {
			t.Errorf("%s: %v, %v", content, c, err)
		}
	}
	valid := JiraRESTConfig{Site: "example.atlassian.net", Email: "you@example.com", Keychain: "workbench-jira"}
	with := func(field, value string) JiraRESTConfig {
		r := valid
		switch field {
		case "site":
			r.Site = value
		case "email":
			r.Email = value
		case "keychain":
			r.Keychain = value
		}
		return r
	}
	load := func(r JiraRESTConfig) (*Config, error) {
		data, _ := json.Marshal(map[string]any{"password": "pw", "secret": "s", "jira_rest": r})
		return LoadConfig(testkit.WriteConfigFile(t, string(data)))
	}
	byCommand := JiraRESTConfig{Site: "example.atlassian.net", Email: "you@example.com", TokenCommand: []string{"~/bin/jira-token", "--site", "{site}", "{email}"}}
	for _, r := range []JiraRESTConfig{valid, with("site", "Example.Atlassian.NET"), with("site", "jira.example.co.uk"),
		with("email", "first.last+jira@mail.example.com"), with("keychain", "com.example.workbench_jira"), byCommand} {
		if c, err := load(r); err != nil || c.EffectiveJiraREST() == nil || !reflect.DeepEqual(*c.EffectiveJiraREST(), r) {
			t.Errorf("jira_rest %+v: %v, %v", r, c, err)
		}
	}
	for field, values := range map[string][]string{
		"site": {"", "https://example.atlassian.net", "example.atlassian.net/", "example.atlassian.net:443", "example",
			"you@example.atlassian.net", "example site.atlassian.net", "-example.atlassian.net", "example.atlassian.net.", strings.Repeat("a", 64) + ".net"},
		"email":    {"", "you", "you@", "@example.com", "you@example", "Jo <you@example.com>", "you@example.com ", "y:ou@example.com", `"you"@example.com`, "you@example.com/x"},
		"keychain": {"", "-w", "workbench jira", "workbench/jira", ".hidden", strings.Repeat("k", 129)},
	} {
		for _, value := range values {
			r := with(field, value)
			if _, err := load(r); err == nil || !strings.Contains(err.Error(), "jira_rest."+field) {
				t.Errorf("jira_rest.%s %q: %v, want an error naming jira_rest.%s", field, value, err, field)
			}
			if (&Config{JiraREST: &r}).EffectiveJiraREST() != nil {
				t.Errorf("jira_rest.%s %q is used", field, value)
			}
		}
	}
	both := byCommand
	both.Keychain = "workbench-jira"
	for _, r := range []JiraRESTConfig{both, {Site: byCommand.Site, Email: byCommand.Email, TokenCommand: []string{"jira-token", "{token}"}}} {
		if _, err := load(r); err == nil || !strings.Contains(err.Error(), "jira_rest") {
			t.Errorf("jira_rest %+v: %v, want an error naming jira_rest", r, err)
		}
	}
	if got := byCommand.EffectiveTokenCommand(); !slices.Equal(got, []string{filepath.Join(os.Getenv("HOME"), "bin", "jira-token"), "--site", "example.atlassian.net", "you@example.com"}) {
		t.Errorf("tokenCommand = %q", got)
	}
	if valid.EffectiveTokenCommand() != nil {
		t.Errorf("a Keychain item runs a command: %q", valid.EffectiveTokenCommand())
	}
}

// granular_repos is the built-in default's list unless set; set, it names repos as GitHub names them,
// kept in lower case and once each, none meaning every repo rebases, and anything else stops
// Workbench from starting.
func TestLoadConfig_GranularRepos(t *testing.T) {
	builtin := &SettingDefaults{GranularList: []string{"api", "worker"}}
	if got := (&Config{Builtin: builtin}).EffectiveGranularRepos(); !slices.Equal(got, []string{"api", "worker"}) {
		t.Errorf("unset: %q", got)
	}
	if got := (&Config{Builtin: &SettingDefaults{}}).EffectiveGranularRepos(); len(got) != 0 {
		t.Errorf("the generic default: %q", got)
	}
	for content, want := range map[string][]string{
		`{"password":"pw","secret":"s","granular_repos":["api","Worker","x.y_z","API"]}`: {"api", "worker", "x.y_z"},
		`{"password":"pw","secret":"s","granular_repos":[]}`:                             {},
		`{"password":"pw","secret":"s","granular_repos":null}`:                           {},
	} {
		c, err := LoadConfig(testkit.WriteConfigFile(t, content))
		if err != nil || !slices.Equal(c.EffectiveGranularRepos(), want) {
			t.Errorf("%s: %q, %v", content, c.EffectiveGranularRepos(), err)
		}
	}
	for _, value := range []string{`[""]`, `["../api"]`, `["acme/api"]`, `["api worker"]`, `["."]`, `[".."]`, `["api;rm"]`, `"api"`} {
		path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","granular_repos":`+value+`}`)
		if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "granular_repos") {
			t.Errorf("granular_repos %s: %v, want an error naming granular_repos", value, err)
		}
	}
	if got := (&Config{GranularRepos: []string{"../x"}, Builtin: builtin}).EffectiveGranularRepos(); !slices.Equal(got, []string{"api", "worker"}) {
		t.Errorf("a granular_repos loadConfig refuses gives %q, want the default", got)
	}
}

// artifact_dirs is the temp directory unless set, /tmp with its link resolved (macOS's /private/tmp);
// set, its folders keep their order, ~ expanded and cleaned, without relative ones and repeats,
// maxArtifactDirs at most.
func TestArtifactDirs(t *testing.T) {
	home := os.Getenv("HOME")
	tmp, err := filepath.EvalSymlinks("/tmp")
	if err != nil {
		t.Fatal(err)
	}
	if got := (&Config{}).EffectiveArtifactDirs(); !slices.Equal(got, []string{tmp}) {
		t.Errorf("the default: %q, want %q", got, tmp)
	}
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","artifact_dirs":["~/captures","relative/dir","/srv/captures/","~/captures","/srv/./captures",
		"~","~other/x","/a","/b","/c","/d","/e","/f"]}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{filepath.Join(home, "captures"), "/srv/captures", home, "/a", "/b", "/c", "/d", "/e"}
	if got := c.EffectiveArtifactDirs(); !slices.Equal(got, want) || len(want) != maxArtifactDirs {
		t.Errorf("artifact_dirs: %q\nwant %q", got, want)
	}
	if got := (&Config{ArtifactDirs: []string{"captures"}}).EffectiveArtifactDirs(); len(got) != 0 {
		t.Errorf("relative folders alone: %q", got)
	}
}

// No string of Workbench's code names Downloads: it reads ~/Downloads only when the user puts it in
// artifact_dirs, as macOS asks every build again for access to it.
func TestNoCodeNamesDownloads(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		fset := token.NewFileSet()
		var s scanner.Scanner
		s.Init(fset.AddFile(f, fset.Base(), len(src)), src, nil, 0)
		for pos, tok, lit := s.Scan(); tok != token.EOF; pos, tok, lit = s.Scan() {
			if tok == token.STRING && strings.Contains(lit, "Downloads") {
				t.Errorf("%s: %s", fset.Position(pos), lit)
			}
		}
	}
}

// The accessors fill in what the files leave out: the built-in defaults, where they set a value, and
// else the accessors' own, the folders in Workbench's data folder; ~ is the home folder.
func TestConfigDefaults(t *testing.T) {
	home := os.Getenv("HOME")
	t.Setenv("XDG_DATA_HOME", "")
	data := filepath.Join(home, ".local", "share", "workbench")
	builtin := &SettingDefaults{TicketCwd: "~/code", SpacesDir: "~/code/spaces", TicketsDir: "~/tickets", DocsPath: "~/notes/docs", SpaceDocsFolder: "notes"}
	given, generic := Config{Builtin: builtin}, Config{Builtin: &SettingDefaults{}}
	tilde := Config{TicketCwd: "~/w", SpacesDir: "~/s", MaxGopls: -1, Builtin: builtin}
	for _, tc := range []struct{ name, got, want string }{
		{"tmuxSocket", generic.EffectiveTmuxSocket(), "workbench"},
		{"ticketCwd", given.EffectiveTicketCwd(), filepath.Join(home, "code")},
		{"spacesDir", given.EffectiveSpacesDir(), filepath.Join(home, "code", "spaces")},
		{"ticketsDir", given.EffectiveTicketsDir(), filepath.Join(home, "tickets")},
		{"docs", given.EffectiveDocsDir(), filepath.Join(home, "notes", "docs")},
		{"spaceDocsFolder", given.EffectiveSpaceDocsFolder(), "notes"},
		{"generic ticketCwd", generic.EffectiveTicketCwd(), home},
		{"generic spacesDir", generic.EffectiveSpacesDir(), filepath.Join(data, "spaces")},
		{"generic ticketsDir", generic.EffectiveTicketsDir(), filepath.Join(data, "tickets")},
		{"generic docs", generic.EffectiveDocsDir(), filepath.Join(data, "docs")},
		{"generic spaceDocsFolder", generic.EffectiveSpaceDocsFolder(), "ticket-docs"},
		{"generic ticketCLI", generic.EffectiveTicketCLI(), ""},
		{"generic clonesDir", generic.EffectiveClonesDir(), ""},
		{"claudeSessionsDir", generic.EffectiveClaudeSessionsDir(), filepath.Join(home, ".claude", "sessions")},
		{"claudeProjectsDir", generic.EffectiveClaudeProjectsDir(), filepath.Join(home, ".claude", "projects")},
		{"ticketCwd with ~", tilde.EffectiveTicketCwd(), filepath.Join(home, "w")},
		{"spacesDir with ~", tilde.EffectiveSpacesDir(), filepath.Join(home, "s")},
	} {
		if tc.got != tc.want {
			t.Errorf("%s = %q, want %q", tc.name, tc.got, tc.want)
		}
	}
	if generic.EffectiveMaxGopls() != 3 || tilde.EffectiveMaxGopls() != 3 {
		t.Errorf("maxGopls = %d and %d, want 3", generic.EffectiveMaxGopls(), tilde.EffectiveMaxGopls())
	}
	t.Setenv("XDG_DATA_HOME", "/xdg/data")
	if got := generic.EffectiveSpacesDir(); got != "/xdg/data/workbench/spaces" {
		t.Errorf("with XDG_DATA_HOME, spacesDir = %q", got)
	}
}

// Without tmux_socket the terminals' server goes on the default socket, unless a server still answers
// on the socket of before the rename, or asking it failed, as a server that does not answer in time
// makes it: that start keeps the old socket, so that the terminals running there keep working.
// tmux_socket wins, and no server is asked then.
func TestSettleTmuxSocket(t *testing.T) {
	legacy := WithLegacyTmuxSocket(t, "cbt-rn-legacy")
	for _, tc := range []struct {
		name, set string
		live      bool
		err       error
		want      string
		asks      []string
	}{
		{"no server on the old socket", "", false, nil, DefaultTmuxSocket, []string{legacy}},
		{"a server on the old socket", "", true, nil, legacy, []string{legacy}},
		{"asking the old socket failed", "", false, errors.New("tmux list-sessions: signal: killed"), legacy, []string{legacy}},
		{"tmux_socket set", "cbt-rn-set", true, nil, "cbt-rn-set", nil},
	} {
		var asked []string
		c := &Config{TmuxSocket: tc.set}
		c.SettleTmuxSocket(func(socket string) (bool, error) {
			asked = append(asked, socket)
			return tc.live, tc.err
		})
		if got := c.EffectiveTmuxSocket(); got != tc.want || !slices.Equal(asked, tc.asks) {
			t.Errorf("%s: socket %q after asking about %v, want %q after %v", tc.name, got, asked, tc.want, tc.asks)
		}
	}
}

// A start on the default config path, as main makes one, whose file is missing while the folder of
// before the rename still holds a config, stops and says to move that folder, moving and making
// nothing itself. Another config path, no old config, or the config moved, start as before: moved, it
// is the old config that loads.
func TestLoadConfig_LeftBehind(t *testing.T) {
	home := t.TempDir()
	getenv := func(k string) string { return map[string]string{"HOME": home}[k] }
	path := DefaultConfigPath(getenv)
	old := filepath.Join(home, ".config", legacyNameConfigDir)
	testkit.WriteFile(t, filepath.Join(old, "config.json"), `{"password":"pw","secret":"s"}`)
	if _, err := LoadConfigEnv(path, getenv); err == nil || !strings.Contains(err.Error(), "mv "+old+" "+filepath.Dir(path)) {
		t.Fatalf("with the old config left behind: %v", err)
	}
	if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
		t.Errorf("the start made or moved the config's folder: %v", err)
	}
	if _, err := LoadConfigEnv(filepath.Join(home, "elsewhere", "config.json"), getenv); err != nil {
		t.Errorf("another config path: %v", err)
	}
	if err := os.Rename(old, filepath.Dir(path)); err != nil {
		t.Fatal(err)
	}
	if c, err := LoadConfigEnv(path, getenv); err != nil || c.Password != "pw" {
		t.Errorf("once moved: %v, the old config loaded: %v", err, err == nil && c.Password == "pw")
	}

	fresh := t.TempDir()
	freshenv := func(k string) string { return map[string]string{"HOME": fresh}[k] }
	if _, err := LoadConfigEnv(DefaultConfigPath(freshenv), freshenv); err != nil {
		t.Errorf("without an old config: %v", err)
	}
	if _, err := os.Stat(DefaultConfigPath(freshenv)); err != nil {
		t.Errorf("without an old config, no config was made: %v", err)
	}
}

// save changes the state alone, key by key: a key Workbench does not know, a setting and a hand edit
// made since the start stay as the file has them, in their order.
func TestSaveKeepsUnknownKeys(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","spaces_dir":"/s","some_future_key":{"x":[1]},"projects":[]}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	c.Projects = append(c.Projects, &ProjectConfig{ID: "app", Name: "app", Path: "/src/app"})
	testkit.WriteFile(t, path, `{"password":"pw","secret":"s","spaces_dir":"/elsewhere","some_future_key":{"x":[1]},"projects":[],"hand_edit":true}`)
	if err := c.Save(); err != nil {
		t.Fatal(err)
	}
	want := `{
  "password": "pw",
  "secret": "s",
  "spaces_dir": "/elsewhere",
  "some_future_key": {
    "x": [
      1
    ]
  },
  "projects": [
    {
      "id": "app",
      "name": "app",
      "path": "/src/app"
    }
  ],
  "hand_edit": true,
  "listen": "127.0.0.1:7878",
  "discover": [],
  "hidden": []
}`
	if got := testkit.ReadText(t, path); got != want {
		t.Errorf("saved:\n%s\nwant:\n%s", got, want)
	}
	testkit.AssertOnlyFile(t, filepath.Dir(path), "config.json")
}

// save writes a state key where the file spells it in another case, under the setting's own name: a
// setting is never written twice, so the config reads the same every time.
func TestSaveKeepsOneSpellingOfASetting(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"Password":"pw","Secret":"s","Listen":"127.0.0.1:7000","Projects":[{"id":"a","name":"a","path":"/src/a"}],"Hidden":[],"Day_Start":"07:00"}`)
	c, err := LoadConfig(path)
	if err != nil || len(c.Projects) != 1 || c.Listen != "127.0.0.1:7000" {
		t.Fatalf("%+v, %v", c, err)
	}
	c.Projects = append(c.Projects, &ProjectConfig{ID: "b", Name: "b", Path: "/src/b"})
	c.Hidden = append(c.Hidden, "/src/old")
	if err := c.Save(); err != nil {
		t.Fatal(err)
	}
	if err := c.WriteDayStart("06:30"); err != nil {
		t.Fatal(err)
	}
	var keys []string
	members, err := jsonMembers([]byte(testkit.ReadText(t, path)))
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range members {
		keys = append(keys, m.name)
	}
	if want := []string{"password", "secret", "listen", "projects", "hidden", "day_start", "discover"}; !slices.Equal(keys, want) {
		t.Errorf("saved keys %q, want %q:\n%s", keys, want, testkit.ReadText(t, path))
	}
	for range 20 {
		again, err := ReadConfig(path)
		if err != nil || len(again.Projects) != 2 || !slices.Equal(again.Hidden, []string{"/src/old"}) || again.DayStartText() != "06:30" {
			t.Fatalf("read again: %+v, %v", again, err)
		}
	}
}

// No setting of the profile reaches config.json: neither a save of the state nor one that writes a
// file gone whole, which keeps config.json's own settings.
func TestSaveKeepsProfileValuesOut(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","tickets_dir":"/t"}`)
	testkit.WriteProfile(t, path, `{"space_docs_folder":"notes","tickets_dir":"/p","dev_env":{"name":"dev"},"ticket_cli":"/bin/tix"}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	c.Hidden = append(c.Hidden, "/src/old")
	if err := c.Save(); err != nil {
		t.Fatal(err)
	}
	text := testkit.ReadText(t, path)
	for _, key := range []string{"space_docs_folder", "dev_env", "ticket_cli"} {
		if strings.Contains(text, `"`+key+`"`) {
			t.Errorf("the profile's %s was saved:\n%s", key, text)
		}
	}
	if !strings.Contains(text, `"/src/old"`) || !strings.Contains(text, `"tickets_dir": "/t"`) {
		t.Errorf("saved:\n%s", text)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := c.Save(); err != nil {
		t.Fatal(err)
	}
	again, err := LoadConfig(path)
	if err != nil || again.EffectiveTicketsDir() != "/t" || again.Password != "pw" || again.Sources["space_docs_folder"] != SourceProfile || again.Sources["dev_env"] != SourceProfile {
		t.Errorf("a file gone is written as %s, loading %+v, %v", testkit.ReadText(t, path), again, err)
	}
	if text := testkit.ReadText(t, path); strings.Contains(text, "space_docs_folder") || strings.Contains(text, "dev_env") {
		t.Errorf("a file gone is written with the profile's settings:\n%s", text)
	}
}

// profile.json gives the settings config.json leaves out, key by key at the top level: config.json wins
// a key both set, a block whole. It sets no key of config.json's own and none that no setting has,
// at any depth; config.json's unknown keys are only warned of.
func TestProfileLayering(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","tickets_dir":"/c/tickets","dev_env":{"name":"qa"},"ticket_cli":"/bin/tix"}`)
	testkit.WriteProfile(t, path, `{"spaces_dir":"/p/spaces","tickets_dir":"/p/tickets","dev_env":{"name":"dev","windows":[{"match":"","reason":"deploy + test","stop":"Stop on {env}.","redo":"redo it.","go_on":"go on."}]},
		"jira_workflow":{"path":["To Do","In Progress","In Review","Ready to Ship"],"merged_status":"Ready to Ship"}}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	env := c.EffectiveDevEnv()
	got := []any{c.EffectiveSpacesDir(), c.EffectiveTicketsDir(), env.Name, env.Window("deploy + test"), c.EffectiveJiraWorkflow().Merged, c.Sources["spaces_dir"], c.Sources["tickets_dir"], c.Sources["dev_env"]}
	want := []any{"/p/spaces", "/c/tickets", "qa", defaultDevEnvWindow, "Ready to Ship", SourceProfile, SourceConfig, SourceConfig}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}

	for content, wantErr := range map[string]string{
		`{"listen":"127.0.0.1:9"}`:                   `may not set "listen": it belongs in config.json`,
		`{"password":"x"}`:                           `may not set "password"`,
		`{"profile_dir":"/x"}`:                       `may not set "profile_dir"`,
		`{"session_commands":{"ticket":"/ticket"}}`:  `unknown key "session_commands"`,
		`{"dev_env":{"name":"dev","windws":[]}}`:     `unknown key "dev_env.windws"`,
		`{"dev_env":{"windows":[{"mtch":""}]}}`:      `unknown key "dev_env.windows[0].mtch"`,
		`{"operations":{"commit":"/commit"}}`:        `"commit" is no operation: an approval runs approve`,
		`{"ticket_reads":"board"}`:                   "cannot unmarshal",
		`["not","an","object"]`:                      "cannot unmarshal",
		`{"tickets_dir":"/p"`:                        "unexpected end",
		`{"jira_workflow":{"merged_status":"Done"}}`: "jira_workflow.path holds 0 statuses",
	} {
		profile := testkit.WriteProfile(t, path, content)
		if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), wantErr) || !strings.Contains(err.Error(), profile) {
			t.Errorf("profile %s: %v, want an error naming %s that says %s", content, err, profile, wantErr)
		}
	}

	os.RemoveAll(filepath.Dir(testkit.WriteProfile(t, path, "{}")))
	testkit.WriteFile(t, path, `{"password":"pw","secret":"s","session_commands":{"ticket":"/ticket"},"dev_env":{"nmae":"dev"},"Tickets_Dir":"/case"}`)
	c, err = LoadConfig(path)
	if err != nil || !slices.Equal(c.unknown, []string{"dev_env.nmae", "session_commands"}) || c.EffectiveTicketsDir() != "/case" {
		t.Errorf("unknown keys of config.json: %v, %v", c, err)
	}
	problems, err := CheckProblems(path)
	if err != nil || len(problems) != 2 || !strings.Contains(problems[0], `unknown key "dev_env.nmae"`) {
		t.Errorf("-check-config: %q, %v", problems, err)
	}
}

// profile_dir moves the profile; a relative one, or a profile folder that is a file, stops the start.
func TestLoadConfig_ProfileFolder(t *testing.T) {
	elsewhere := t.TempDir()
	testkit.WriteFile(t, filepath.Join(elsewhere, "profile.json"), `{"space_docs_folder":"notes"}`)
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","profile_dir":"`+elsewhere+`"}`)
	if c, err := LoadConfig(path); err != nil || c.EffectiveSpaceDocsFolder() != "notes" || c.ProfileFile != filepath.Join(elsewhere, "profile.json") {
		t.Errorf("profile_dir: %v, %v", c, err)
	}
	for content, wantErr := range map[string]string{
		`{"password":"pw","secret":"s","profile_dir":"rel/dir"}`: "profile_dir",
		`{"password":"pw","secret":"s","profile_dir":5}`:         "profile_dir",
	} {
		if _, err := LoadConfig(testkit.WriteConfigFile(t, content)); err == nil || !strings.Contains(err.Error(), wantErr) {
			t.Errorf("%s: %v", content, err)
		}
	}
	path = testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)
	testkit.WriteFile(t, filepath.Join(filepath.Dir(path), "profile"), "a file")
	if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), "is not a folder") {
		t.Errorf("a profile that is a file: %v", err)
	}
	path = testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)
	if c, err := LoadConfig(path); err != nil || c.ProfileFile != "" || c.ProfileAt != filepath.Join(filepath.Dir(path), "profile") {
		t.Errorf("no profile folder: %+v, %v", c, err)
	}
}

// ReadConfig, which the subcommands read the config with, merges the profile as a start does, but
// neither checks nor writes anything.
func TestReadConfigReadsTheProfile(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"refresh_every":"soon"}`)
	testkit.WriteProfile(t, path, `{"space_docs_folder":"notes","spaces_dir":"/p/spaces"}`)
	c, err := ReadConfig(path)
	if err != nil || c.EffectiveSpaceDocsFolder() != "notes" || c.EffectiveSpacesDir() != "/p/spaces" || c.Password != "" {
		t.Errorf("readConfig: %+v, %v", c, err)
	}
	if text := testkit.ReadText(t, path); text != `{"refresh_every":"soon"}` {
		t.Errorf("readConfig wrote %s", text)
	}
	if c, err := ReadConfig(filepath.Join(t.TempDir(), "none.json")); err != nil || c.EffectiveSpacesDir() == "" {
		t.Errorf("a missing config: %v, %v", c, err)
	}
	if _, err := ReadConfig(testkit.WriteConfigFile(t, `{"password":`)); err == nil {
		t.Error("a config that does not parse reads")
	}
}

// A profile that cannot be read whole fails ReadConfig as it fails a start, rather than leaving its
// settings out: the subcommands would work with the built-in folders and operations, which the server
// does not. A value the profile gets wrong is not ReadConfig's to check.
func TestReadConfigRefusesABrokenProfile(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)
	for _, content := range []string{
		`{"space_docs_folder":"notes","spaces_dir":"/p/spaces",}`,
		`{"space_docs_folder":"notes","listen":"127.0.0.1:9"}`,
		`{"space_docs_folder":"notes","session_commands":{"ticket":"/ticket"}}`,
		`{"space_docs_folder":"notes","ticket_reads":"board"}`,
		`{"space_docs_folder":"notes","Space_Docs_Folder":"other"}`,
	} {
		profile := testkit.WriteProfile(t, path, content)
		if c, err := ReadConfig(path); err == nil || !strings.Contains(err.Error(), profile) {
			t.Errorf("profile %s: %+v, %v, want an error naming %s", content, c, err, profile)
		}
	}
	testkit.WriteProfile(t, path, `{"space_docs_folder":"notes","refresh_every":"soon"}`)
	if c, err := ReadConfig(path); err != nil || c.EffectiveSpaceDocsFolder() != "notes" {
		t.Errorf("a value the profile gets wrong: %+v, %v", c, err)
	}
	os.RemoveAll(filepath.Dir(testkit.WriteProfile(t, path, "{}")))
	testkit.WriteFile(t, filepath.Join(filepath.Dir(path), "profile"), "a file")
	if _, err := ReadConfig(path); err == nil || !strings.Contains(err.Error(), "is not a folder") {
		t.Errorf("a profile folder that is a file: %v", err)
	}
}

// A setting a file spells twice, in any case, reads as the last spelling in the file, every time. The
// strict profile.json refuses it; config.json's is warned of at a start and fails -check-config.
func TestSettingSetTwice(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s"}`)
	profile := testkit.WriteProfile(t, path, `{"space_docs_folder":"AAA","SPACE_DOCS_FOLDER":"BBB"}`)
	want := profile + `: "space_docs_folder" is set more than once (as "space_docs_folder" and "SPACE_DOCS_FOLDER"): keep one`
	if _, err := LoadConfig(path); err == nil || err.Error() != want {
		t.Errorf("profile.json: %v, want %s", err, want)
	}
	os.RemoveAll(filepath.Dir(profile))
	testkit.WriteFile(t, path, `{"password":"pw","secret":"s","ticket_cli":"/bin/tix","ticket_reads":["board"],"Ticket_Reads":["board --json"]}`)
	for range 20 {
		c, err := LoadConfig(path)
		if err != nil || !slices.Equal(c.EffectiveTicketReads(), []string{"board --json"}) {
			t.Fatalf("config.json: %v, %v", c.EffectiveTicketReads(), err)
		}
	}
	problems, err := CheckProblems(path)
	want = path + `: "ticket_reads" is set more than once (as "ticket_reads" and "Ticket_Reads"): keep one`
	if err != nil || !slices.Equal(problems, []string{want}) {
		t.Errorf("-check-config: %q, %v", problems, err)
	}
}

// -check-config lists every problem in one run: those of profile.json's keys that do not read, and those
// of the values of the keys that do, each operation's and each of dev_env's.
func TestCheckConfigListsEveryProblem(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","operations":{"commit":"/commit"}}`)
	profile := testkit.WriteProfile(t, path, `{"listen":"127.0.0.1:9","granular_repos":["a b"],"ticket_reads":["board"],"texts":{"ui.no_such":"x","ui.status_exited":"{key}"},
		"dev_env":{"name":"Dev!","windows":[{"match":"A"},{"match":"b","stop":"{kee}"}]}}`)
	testkit.WriteFile(t, filepath.Join(filepath.Dir(profile), "prompts", "board.md"), "the board")
	problems, err := CheckProblems(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		profile + ` may not set "listen"`,
		profile + `: granular_repos "a b"`,
		profile + `: ticket_reads needs ticket_cli`,
		profile + `: "ui.no_such" is no text`,
		profile + `: texts["ui.status_exited"]: {key} is not a placeholder here`,
		profile + `: dev_env.name "Dev!"`,
		profile + `: dev_env.windows[0].match "A" is not in lower case`,
		profile + `: dev_env.windows[1].stop "{kee}"`,
		profile + `: dev_env.windows has 0 windows whose match is ""`,
		path + `: "commit" is no operation: an approval runs approve`,
	} {
		if !slices.ContainsFunc(problems, func(p string) bool { return strings.HasPrefix(p, want) }) {
			t.Errorf("-check-config does not say %s:\n%s", want, strings.Join(problems, "\n"))
		}
	}
	testkit.WriteFile(t, path, `{"password":"pw","secret":"s","ticket_cli":"/bin/tix","operations":{"ticket":"@prompts/missing.md","review_round":"Round {kee}.","board":"@prompts/board.md"}}`)
	testkit.WriteProfile(t, path, `{}`)
	problems, err = CheckProblems(path)
	if err != nil || len(problems) != 3 || !strings.Contains(problems[0], "operations.ticket") || !strings.Contains(problems[1], "operations.review_round: {kee}") ||
		!strings.Contains(problems[2], "operations.board is only named to the agents") {
		t.Errorf("each operation's problem: %q, %v", problems, err)
	}
}

// config.json's operations.commit and draft_pr are named apart, as profile.json's are: a start warns
// that it ignores them and keeps the built-in approval, -check-config says what an approval runs.
func TestConfigNamesTheOldOperations(t *testing.T) {
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","operations":{"ticket":"/ticket","commit":"/commit","draft_pr":"/draft-pr"}}`)
	problems, err := CheckProblems(path)
	want := []string{
		path + `: "commit" is no operation: an approval runs approve, e.g. "approve": ["/commit", "/draft-pr"]`,
		path + `: "draft_pr" is no operation: an approval runs approve, e.g. "approve": ["/commit", "/draft-pr"]`,
	}
	if err != nil || !slices.Equal(problems, want) {
		t.Errorf("-check-config: %q, %v", problems, err)
	}
	if got := unknownKeyWarning("operations.commit"); got != `"commit" is no operation: an approval runs approve, e.g. "approve": ["/commit", "/draft-pr"]; operations.commit is ignored` {
		t.Errorf("the start's warning: %s", got)
	}
	if got := unknownKeyWarning("no_such_setting"); got != `unknown key "no_such_setting" is ignored` {
		t.Errorf("the start's warning of another key: %s", got)
	}
}

// Each setting a file sets is checked as a start loads it, a problem naming the file, the setting and
// what would do.
func TestLoadConfig_Settings(t *testing.T) {
	long := func(n int) string { return strings.Repeat("x", n) }
	cases := []struct{ settings, want string }{
		{`"login_shell":"bin/sh"`, "login_shell \"bin/sh\" is not an absolute path"},
		{`"login_shell":"/no/such/sh"`, "login_shell"},
		{`"login_shell":"/bin/cat"`, "is not one of sh, bash, zsh, ksh, dash"},
		{`"clones_dir":"code"`, "clones_dir \"code\" is not an absolute path"},
		{`"spaces_dir":"spaces"`, "spaces_dir"},
		{`"ticket_cwd":"code"`, "ticket_cwd"},
		{`"tickets_dir":"tickets"`, "tickets_dir"},
		{`"docs_dir":"docs"`, "docs_dir"},
		{`"ticket_cli":"bin/tix"`, "ticket_cli"},
		{`"ticket_cli":"/bin/tix","ticket_reads":["board; rm -rf ~"]`, "ticket_reads \"board; rm -rf ~\" is not a command"},
		{`"ticket_cli":"/bin/tix","ticket_reads":["` + long(65) + `"]`, "ticket_reads"},
		{`"ticket_cli":"/bin/tix","ticket_reads":` + `["a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p","q"]`, "more than 16"},
		{`"ticket_cli":"","ticket_reads":["board"]`, "ticket_reads needs ticket_cli"},
		{`"space_docs_folder":"../up"`, "space_docs_folder"},
		{`"space_docs_folder":"a/b"`, "space_docs_folder"},
		{`"space_local_files":["/abs"]`, "space_local_files \"/abs\""},
		{`"space_local_files":["a/../../b"]`, "space_local_files"},
		{`"brief_ref":"notes/{kee}-brief.md"`, "{kee} is not a placeholder here; it takes {key} and {brief}"},
		{`"brief_ref":"` + long(201) + `"`, "brief_ref is 201 bytes"},
		{`"brief_ref":"[[notes]]"`, "without a placeholder"},
		{`"jira_team":"00000000-0000-4000-8000-000000000001","jira_fields":{}`, "jira_team needs jira_fields.team"},
		{`"jira_fields":{"team":"custom_1"}`, "jira_fields.team \"custom_1\""},
		{`"jira_fields":{"epic_link":"customfield_x"}`, "jira_fields.epic_link"},
		{`"texts":{"ui.no_such":"x"}`, "\"ui.no_such\" is no text Workbench has"},
		{`"texts":{"ui.status_exited":"{key} exited"}`, "{key} is not a placeholder here; it takes none"},
		{`"texts":{"agent.workflow":"{workflow}"}`, "{workflow} is not a placeholder here"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"Dev!"}`, "dev_env.name \"Dev!\""},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"sessions"}`, "dev_env.name \"sessions\""},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"nt-env"}`, "dev_env.name \"nt-env\""},
		{`"ticket_cli":"","dev_env":{"name":"dev"}`, "dev_env needs ticket_cli"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","windows":[{"match":"a"}]}`, "exactly one is the fallback"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","windows":[{"match":""},{"match":""}]}`, "has 2 windows whose match is \"\""},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","windows":[{"match":"Base"},{"match":""}]}`, "is not in lower case"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","windows":[{"match":"","stop":"Stop {kee}."}]}`, "{kee} is not a placeholder here; it takes {env} and {key}"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","windows":[{"match":"","redo":"` + long(501) + `"}]}`, "more than 500 characters"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","windows":[{"match":"","reason":"say \"hi\""}]}`, "would read in double quotes"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","wait_cmd":"{cli} wait {ticket}"}`, "dev_env.wait_cmd"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","rejoin_cmd":"{cli} lock {key} {reason}"}`, "dev_env.rejoin_cmd"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","release_cmd":"[[{cli}"}`, "dev_env.release_cmd"},
		{`"ticket_cli":"/bin/tix","dev_env":{"name":"dev","windows":[` + strings.Repeat(`{"match":"a"},`, 8) + `{"match":""}]}`, "more than 8"},
		{`"jira_workflow":{"path":["A","B"]}`, "neither review_status nor merged_status"},
		{`"jira_workflow":{"merged_status":"B","path":["A"]}`, "holds 1 statuses"},
		{`"jira_workflow":{"merged_status":"B","path":["A","B","C"]}`, "ends at \"C\", not at merged_status \"B\""},
		{`"jira_workflow":{"merged_status":"C","path":["A","b","B","C"]}`, "names a status twice"},
		{`"jira_workflow":{"review_status":"X","merged_status":"C","path":["A","B","C"]}`, "review_status \"X\" is not on"},
		{`"jira_workflow":{"review_status":"b","merged_status":"B","path":["A","B"]}`, "review_status \"b\" is not before"},
		{`"jira_workflow":{"past_merged":["D"]}`, "past_merged needs merged_status"},
		{`"jira_workflow":{"merged_status":"C","path":["A","C"],"past_merged":["A"]}`, "past_merged names a status of the path"},
		{`"jira_workflow":{"merged_status":"C","path":["A","C"],"past_merged":["D"],"staged_status":"E"}`, "staged_status \"E\" is not one of past_merged"},
		{`"jira_workflow":{"staged_status":"E"}`, "staged_status needs merged_status"},
		{`"jira_workflow":{"start_status":"In \"Progress\""}`, "holds a quote"},
		{`"jira_workflow":{"reopen_statuses":[""]}`, "reopen_statuses"},
		{`"pr_announce":{"label":"` + long(201) + `"}`, "pr_announce.label"},
		{`"pr_announce":{"header":"{key} {name}"}`, "pr_announce.header"},
		{`"pr_announce":{"order":["acme/api"]}`, "pr_announce.order \"acme/api\""},
		{`"pr_announce":{"names":{"a b":"AB"}}`, "pr_announce.names"},
		{`"pr_announce":{"names":{"api":"` + long(65) + `"}}`, "pr_announce.names[\"api\"]"},
		{`"examples":{"issue_key":"proj-1"}`, "examples.issue_key \"proj-1\""},
		{`"examples":{"repo":"api"}`, "examples.repo"},
		{`"examples":{"file":"../server.go"}`, "examples.file"},
		{`"examples":{"custom_field":"field_1"}`, "examples.custom_field"},
	}
	for _, tc := range cases {
		path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s",`+tc.settings+`}`)
		if _, err := LoadConfig(path); err == nil || !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), path) {
			t.Errorf("%s: %v, want an error naming %s that says %s", tc.settings, err, path, tc.want)
		}
	}
	for _, settings := range []string{`"login_shell":"/bin/sh"`, `"ticket_cli":"","dev_env":{}`, `"ticket_cli":"~/bin/tix","ticket_reads":["board","board --json","ls"]`,
		`"space_local_files":["go.work","ticket-docs/"]`, `"brief_ref":"notes/{key}-brief.md"`, `"jira_workflow":{"reopen_statuses":[]}`,
		`"texts":{"ui.status_exited":"Gone before it wrote the ledger"}`, `"examples":{"issue_key":"OPS-7","repo":"acme/web"}`} {
		if _, err := LoadConfig(testkit.WriteConfigFile(t, `{"password":"pw","secret":"s",`+settings+`}`)); err != nil {
			t.Errorf("%s: %v", settings, err)
		}
	}
}

// The login shell is login_shell, else the built-in default, else $SHELL when it is a shell Workbench
// runs programs through, else /bin/sh; argv0 is its name.
func TestLoginShell(t *testing.T) {
	generic := &Config{Builtin: &SettingDefaults{}}
	for shell, want := range map[string]string{"/bin/sh": "/bin/sh", "": "/bin/sh", "sh": "/bin/sh", "/no/such/bash": "/bin/sh", "/bin/cat": "/bin/sh"} {
		t.Setenv("SHELL", shell)
		if got := generic.EffectiveLoginShell(); got != want {
			t.Errorf("SHELL %q: %q, want %q", shell, got, want)
		}
	}
	t.Setenv("SHELL", "/bin/sh")
	c := &Config{LoginShell: "/opt/bin/bash", Builtin: &SettingDefaults{LoginShell: "/bin/ksh"}}
	if got := c.LoginExec(); !slices.Equal(got, []string{"/opt/bin/bash", "-lc", `exec "$@"`, "bash"}) || c.ShellName() != "bash" {
		t.Errorf("login_shell set: %q", got)
	}
	if got := (&Config{Builtin: &SettingDefaults{LoginShell: "/bin/ksh"}}).EffectiveLoginShell(); got != "/bin/ksh" {
		t.Errorf("the built-in default: %q", got)
	}
}

// The To Do lane's query leaves out the issues in the merged status, when the workflow has one;
// jira_todo_jql replaces it.
func TestJiraTodoJQL(t *testing.T) {
	merged := &Config{Builtin: &SettingDefaults{}, JiraWorkflow: &JiraWorkflowConfig{Path: []string{"To Do", "Ready to Ship"}, MergedStatus: "Ready to Ship"}}
	for _, tc := range []struct {
		c    *Config
		want string
	}{
		{merged, `assignee = currentUser() AND statusCategory != Done AND status NOT IN ("Ready to Ship") ORDER BY priority DESC, updated DESC`},
		{&Config{Builtin: &SettingDefaults{}}, `assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC`},
		{&Config{JiraTodoJQL: "project = PROJ", Builtin: &SettingDefaults{}}, "project = PROJ"},
	} {
		if got := tc.c.EffectiveJiraTodoJQL(); got != tc.want {
			t.Errorf("jiraTodoJQL = %q, want %q", got, tc.want)
		}
	}
}

// A key set empty in a file stays empty, where one left out takes its built-in default: the ticket
// tool and the clones turn off so, a list empties.
func TestSettingSetEmpty(t *testing.T) {
	builtin := &SettingDefaults{TicketCLI: "~/bin/tix", ClonesDir: "~/code", TicketReads: []string{"board"}, SpaceLocalFiles: []string{"go.work"}}
	unset := &Config{Builtin: builtin}
	if unset.EffectiveTicketCLI() == "" || unset.EffectiveClonesDir() == "" || len(unset.EffectiveTicketReads()) != 1 || len(unset.EffectiveSpaceLocalFiles()) != 1 {
		t.Errorf("unset: %q %q %q %q", unset.EffectiveTicketCLI(), unset.EffectiveClonesDir(), unset.EffectiveTicketReads(), unset.EffectiveSpaceLocalFiles())
	}
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","ticket_cli":"","clones_dir":"","ticket_reads":[],"space_local_files":null}`)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	c.Builtin = builtin
	if c.EffectiveTicketCLI() != "" || c.EffectiveClonesDir() != "" || len(c.EffectiveTicketReads()) != 0 || len(c.EffectiveSpaceLocalFiles()) != 0 || c.ToolName() != "" {
		t.Errorf("set empty: %q %q %q %q", c.EffectiveTicketCLI(), c.EffectiveClonesDir(), c.EffectiveTicketReads(), c.EffectiveSpaceLocalFiles())
	}
}
