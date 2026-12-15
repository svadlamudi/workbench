package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// pluginConfigTool installs the ticket plugin in a Claude Code config folder of its own. Its tool
// prints config.json beside it to `ticket config`, counting its runs in runs, taking 2s while slow is
// there; with no config.json it exits 1 with two lines on stderr, as the tool does for a team it cannot
// find. Like a tool without it, it fails `config --files --json`. It answers the config folder and the
// plugin's folder.
func pluginConfigTool(t *testing.T) (claude, dir string) {
	t.Helper()
	return pluginTool(t, `#!/bin/sh
here=$(dirname "$0")
[ "$1" = config ] || exit 2
[ "$2" = --files ] && exit 1
echo run >>"$here/runs"
[ -f "$here/slow" ] && sleep 2
[ -f "$here/config.json" ] || { echo "ticket: team acme-team is neither a folder nor an installed plugin" >&2; echo "ticket: run /ticket:setup" >&2; exit 1; }
cat "$here/config.json"
`)
}

// pluginTool installs the ticket plugin, whose bin/ticket is script.
func pluginTool(t *testing.T, script string) (claude, dir string) {
	t.Helper()
	claude = testkit.RealTempDir(t)
	dir = writeInstalled(t, claude, time.Now(), pluginInstall{ID: "ticket@workbench", Scope: "user", Version: "0.1.0", Updated: "2026-12-01T10:00:00Z", Tool: true})[0]
	testkit.WriteFile(t, filepath.Join(dir, "bin", "ticket"), script)
	return claude, dir
}

func pluginRuns(t *testing.T, dir string) int {
	t.Helper()
	data, _ := os.ReadFile(filepath.Join(dir, "bin", "runs"))
	return strings.Count(string(data), "run")
}

// userConfig is the plugin's user config, where its tool finds it in Workbench's environment.
func userConfig() string { return filepath.Join(os.Getenv("HOME"), ".config", "ticket", "config.json") }

// touch moves a file's time on, as an edit does.
func touch(t *testing.T, path string, by time.Duration) {
	t.Helper()
	at := time.Now().Add(by)
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

// refreshed reads c's config once, which starts the refresh a change calls for, and waits for it.
func refreshed(t *testing.T, c *Config) {
	t.Helper()
	c.TicketPluginConfig()
	SettleTicketPluginConfig(t)
}

// With the ticket tool the plugin's, the settings neither file sets come from `ticket config`: the
// folders, the space's docs folder and local files, the repos marked granular, the dev env's name;
// -print-config's source is plugin, and -check-config lists them.
func TestTicketPluginConfigSettings(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	team, session := testkit.RealTempDir(t), testkit.RealTempDir(t)
	testkit.WriteFile(t, filepath.Join(team, "team.json"), `{}`)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{
  "tickets_dir": "/h/ledger", "spaces_dir": "/h/code/spaces", "src_dir": "/h/code", "docs_dir": "/h/ledger/docs",
  "session_dir": "`+session+`", "team_dir": "`+team+`",
  "space": {"docs": "notes", "local_files": ["notes/", ".envrc"]},
  "repos": {"Worker": {"granular": true}, "api": {"granular": true}, "web": {"granular": false}, "docs": {}},
  "dev_env": {"name": "dev", "hosts": "{env}-{app}.dev.example.com"}}`)
	c := &Config{ClaudeConfigDir: claude}
	for _, tc := range []struct {
		key  string
		got  any
		want any
	}{
		{"tickets_dir", c.EffectiveTicketsDir(), "/h/ledger"},
		{"spaces_dir", c.EffectiveSpacesDir(), "/h/code/spaces"},
		{"clones_dir", c.EffectiveClonesDir(), "/h/code"},
		{"docs_dir", c.EffectiveDocsDir(), "/h/ledger/docs"},
		{"ticket_cwd", c.EffectiveTicketCwd(), session},
		{"space_docs_folder", c.EffectiveSpaceDocsFolder(), "notes"},
		{"space_local_files", c.EffectiveSpaceLocalFiles(), []string{"notes/", ".envrc"}},
		{"granular_repos", c.EffectiveGranularRepos(), []string{"api", "worker"}},
	} {
		if !reflect.DeepEqual(tc.got, tc.want) || c.SettingSource(tc.key) != SourcePlugin {
			t.Errorf("%s: %v from %s, want %v from the plugin", tc.key, tc.got, c.SettingSource(tc.key), tc.want)
		}
	}
	env := c.EffectiveDevEnv()
	if env == nil || env.Name != "dev" || env.WaitCmd != defaultWaitCmd || len(env.Windows) != 1 || c.SettingSource("dev_env") != SourcePlugin {
		t.Errorf("dev_env: %+v from %s", env, c.SettingSource("dev_env"))
	}
	if got := strings.Join(TicketPluginConfigReport(c), "\n"); got != "from the ticket plugin's config: tickets_dir, spaces_dir, clones_dir, docs_dir, "+
		"ticket_cwd, space_docs_folder, space_local_files, granular_repos, dev_env.name" {
		t.Errorf("report: %q", got)
	}
	if got := c.SettingSource("login_shell"); got != SourceDefault {
		t.Errorf("a setting the plugin has none of: %s", got)
	}

	// The user's config, the team's team.json and installed_plugins.json, Workbench's and the tool's,
	// each run it again when they change; nothing else does.
	refreshed(t, c)
	testkit.WriteFile(t, userConfig(), `{}`)
	refreshed(t, c)
	touch(t, filepath.Join(team, "team.json"), time.Hour)
	refreshed(t, c)
	touch(t, filepath.Join(claude, claudeInstalledFile), 2*time.Hour)
	refreshed(t, c)
	testkit.WriteFile(t, filepath.Join(os.Getenv("HOME"), ".claude", claudeInstalledFile), `{}`)
	refreshed(t, c)
	if runs := pluginRuns(t, dir); runs != 5 {
		t.Errorf("ticket config ran %d times, want 5: once, then on each change of the four files", runs)
	}
	want := []string{userConfig(), filepath.Join(os.Getenv("HOME"), ".claude", claudeInstalledFile), filepath.Join(claude, claudeInstalledFile), filepath.Join(team, "team.json")}
	if files := watchedFiles(filepath.Join(dir, "bin", "ticket")); !slices.Equal(files, want) {
		t.Errorf("a tool without --files --json watched %v, want the fallback %v", files, want)
	}
}

// A team pack installed or updated, the user's config left as it is, reaches Workbench: the pack's
// install changes installed_plugins.json.
func TestTicketPluginConfigPackInstalled(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	testkit.WriteFile(t, userConfig(), `{"team": "acme"}`)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"space": {"docs": "ticket-docs"}}`)
	c := &Config{ClaudeConfigDir: claude}
	if got := c.EffectiveSpaceDocsFolder(); got != "ticket-docs" {
		t.Fatalf("before the pack: %s", got)
	}
	for i, docs := range []string{"notes", "papers"} {
		testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"space": {"docs": "`+docs+`"}}`)
		touch(t, filepath.Join(claude, claudeInstalledFile), time.Duration(i+1)*time.Hour)
		refreshed(t, c)
		if got := c.EffectiveSpaceDocsFolder(); got != docs {
			t.Errorf("after the pack's install %d: %s, want %s", i, got, docs)
		}
	}
}

// While a refresh runs, every getter answers at once with the last config; the refresh's result
// follows.
func TestTicketPluginConfigNoGetterWaits(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"spaces_dir": "/h/old"}`)
	c := &Config{ClaudeConfigDir: claude}
	if got := c.EffectiveSpacesDir(); got != "/h/old" {
		t.Fatalf("first: %s", got)
	}
	testkit.WriteFile(t, filepath.Join(dir, "bin", "slow"), "")
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"spaces_dir": "/h/new"}`)
	testkit.WriteFile(t, userConfig(), `{}`)
	var wg sync.WaitGroup
	took := make(chan time.Duration, 8)
	for range 8 {
		wg.Go(func() {
			start := time.Now()
			if got := c.EffectiveSpacesDir(); got != "/h/old" {
				t.Errorf("during the refresh: %s", got)
			}
			took <- time.Since(start)
		})
	}
	wg.Wait()
	close(took)
	for d := range took {
		if d > time.Second {
			t.Errorf("a getter waited %v on a refresh that takes 2s", d)
		}
	}
	SettleTicketPluginConfig(t)
	if got := c.EffectiveSpacesDir(); got != "/h/new" {
		t.Errorf("after the refresh: %s", got)
	}
}

// A tool that outlives the timeout, a child of it holding its output, is stopped with its children.
func TestTicketPluginConfigTimeout(t *testing.T) {
	LookUpTicketPlugin(t)
	timeout, delay := ticketConfigTimeout, ticketConfigWaitDelay
	ticketConfigTimeout, ticketConfigWaitDelay = 500*time.Millisecond, 500*time.Millisecond
	t.Cleanup(func() { ticketConfigTimeout, ticketConfigWaitDelay = timeout, delay })
	claude, dir := pluginTool(t, "#!/bin/sh\n(sleep 3; echo child >\"$(dirname \"$0\")/child\") &\nsleep 30\n")
	start := time.Now()
	_, err := (&Config{ClaudeConfigDir: claude}).TicketPluginConfig()
	if took := time.Since(start); took > 2500*time.Millisecond || err == nil || !strings.Contains(err.Error(), "timed out after 500ms") {
		t.Fatalf("after %v: %v", took, err)
	}
	time.Sleep(3 * time.Second)
	if _, err := os.Stat(filepath.Join(dir, "bin", "child")); err == nil {
		t.Error("the tool's child outlived it")
	}
}

// A failed run is run again a minute later, files unchanged, in the background.
func TestTicketPluginConfigRetriesAFailure(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	c := &Config{ClaudeConfigDir: claude}
	if _, err := c.TicketPluginConfig(); err == nil {
		t.Fatal("no failure")
	}
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"spaces_dir": "/h/spaces"}`)
	refreshed(t, c)
	if _, err := c.TicketPluginConfig(); err == nil {
		t.Error("a failure run again within the minute")
	}
	retry := ticketConfigRetry
	ticketConfigRetry = 0
	t.Cleanup(func() { ticketConfigRetry = retry })
	refreshed(t, c)
	if got, source := c.EffectiveSpacesDir(), c.SettingSource("spaces_dir"); got != "/h/spaces" || source != SourcePlugin {
		t.Errorf("after the retry: %s from %s", got, source)
	}
	if runs := pluginRuns(t, dir); runs != 2 {
		t.Errorf("ticket config ran %d times, want 2", runs)
	}
}

// The tool runs in Workbench's environment, from the home folder: a TICKET_ variable of Workbench's
// own process does not reach it.
func TestTicketPluginConfigEnvironment(t *testing.T) {
	LookUpTicketPlugin(t)
	t.Setenv("TICKET_ROOT", "/elsewhere/ledger")
	claude, _ := pluginTool(t, "#!/bin/sh\n[ \"$2\" = --files ] && exit 1\necho \"{\\\"tickets_dir\\\": \\\"${TICKET_ROOT:-/h/ledger}\\\", \\\"session_dir\\\": \\\"$PWD\\\"}\"\n")
	c := &Config{ClaudeConfigDir: claude}
	if got := c.EffectiveTicketsDir(); got != "/h/ledger" {
		t.Errorf("tickets_dir with TICKET_ROOT in Workbench's environment: %s", got)
	}
	if got := c.EffectiveTicketCwd(); got != os.Getenv("HOME") {
		t.Errorf("the tool ran from %s, not the home folder", got)
	}
}

// `ticket config --files --json` names the files to watch: a change of one runs `config` again.
func TestTicketPluginConfigFilesListed(t *testing.T) {
	LookUpTicketPlugin(t)
	watched := filepath.Join(testkit.RealTempDir(t), "team.json")
	testkit.WriteFile(t, watched, `{}`)
	claude, dir := pluginTool(t, `#!/bin/sh
here=$(dirname "$0")
if [ "$2" = --files ]; then echo '{"user": "`+watched+`", "team_json": null, "plugins": "", "claude_dir": "/h/.claude"}'; exit 0; fi
echo run >>"$here/runs"
echo '{"spaces_dir": "/h/spaces"}'
`)
	c := &Config{ClaudeConfigDir: claude}
	c.EffectiveSpacesDir()
	touch(t, filepath.Join(claude, claudeInstalledFile), time.Hour)
	refreshed(t, c)
	touch(t, watched, time.Hour)
	refreshed(t, c)
	if runs := pluginRuns(t, dir); runs != 2 {
		t.Errorf("ticket config ran %d times, want 2: once, then on a change of the file --files listed", runs)
	}
	if files := watchedFiles(filepath.Join(dir, "bin", "ticket")); !slices.Equal(files, []string{watched}) {
		t.Errorf("watched %v, want only what --files listed", files)
	}
}

// watchedFiles are the files whose change runs tool's config again.
func watchedFiles(tool string) []string {
	ticketConfigs.Lock()
	defer ticketConfigs.Unlock()
	if st := ticketConfigs.byTool[tool]; st != nil {
		return slices.Clone(st.files)
	}
	return nil
}

// A relative folder and a reserved dev env name are left out, as Workbench's own would be refused, and
// are a -check-config problem; the rest is taken.
func TestTicketPluginConfigRelativeAndReserved(t *testing.T) {
	LookUpTicketPlugin(t)
	for _, name := range []string{"sessions", "archive", NoTicketPrefix + "x"} {
		t.Run(name, func(t *testing.T) {
			claude, dir := pluginConfigTool(t)
			testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"tickets_dir": "ledger", "spaces_dir": "code/ws", "src_dir": "/h/code",
  "session_dir": "code", "dev_env": {"name": "`+name+`"}}`)
			c := &Config{ClaudeConfigDir: claude}
			if c.EffectiveTicketsDir() != filepath.Join(DataDir(), "tickets") || c.EffectiveSpacesDir() != filepath.Join(DataDir(), "spaces") ||
				c.EffectiveTicketCwd() != os.Getenv("HOME") || c.EffectiveDevEnv() != nil || c.EffectiveClonesDir() != "/h/code" {
				t.Errorf("taken: %s %s %s %+v %s", c.EffectiveTicketsDir(), c.EffectiveSpacesDir(), c.EffectiveTicketCwd(), c.EffectiveDevEnv(), c.EffectiveClonesDir())
			}
			problem := TicketPluginConfigProblem(c)
			for _, want := range []string{`tickets_dir: "ledger" is not an absolute path`, `spaces_dir: "code/ws" is not an absolute path`,
				`session_dir: "code" is not an absolute path`, `dev_env.name "` + name + `" is not a name such as dev`} {
				if !strings.Contains(problem, want) {
					t.Errorf("the problem lacks %q:\n%s", want, problem)
				}
			}
		})
	}
	bad := &Config{DevEnv: &DevEnvConfig{Name: "sessions"}, TicketCLI: "/bin/true"}
	if err := bad.checkDevEnv(); err == nil || err.Error() != checkDevEnvName("sessions").Error() {
		t.Errorf("Workbench's own dev_env.name sessions: %v", err)
	}
}

// A session_dir that is not a folder leaves ticket sessions starting in ~, and -check-config says so.
func TestTicketPluginConfigSessionDirGone(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"session_dir": "/h/gone"}`)
	c := &Config{ClaudeConfigDir: claude}
	if got, source := c.EffectiveTicketCwd(), c.SettingSource("ticket_cwd"); got != os.Getenv("HOME") || source != SourceDefault {
		t.Errorf("ticket_cwd: %s from %s", got, source)
	}
	if got := strings.Join(TicketPluginConfigReport(c), "\n"); got != "ticket_cwd: the ticket plugin's session_dir /h/gone is not a folder: ticket sessions start in ~" {
		t.Errorf("report: %q", got)
	}
}

// Its output is capped: stdout at 1 MB, a failure's stderr at its first 20 lines.
func TestTicketPluginConfigOutputCapped(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, _ := pluginTool(t, "#!/bin/sh\n[ \"$2\" = --files ] && exit 1\nhead -c 2000000 /dev/zero | tr '\\0' ' '\n")
	if _, err := (&Config{ClaudeConfigDir: claude}).TicketPluginConfig(); err == nil || !strings.Contains(err.Error(), "printed more than 1048576 bytes") {
		t.Errorf("2 MB of stdout: %v", err)
	}
	claude, _ = pluginTool(t, "#!/bin/sh\ni=1; while [ $i -le 30 ]; do echo \"line $i\" >&2; i=$((i+1)); done\nexit 1\n")
	_, err := (&Config{ClaudeConfigDir: claude}).TicketPluginConfig()
	if err == nil || !strings.HasPrefix(err.Error(), "line 1\nline 2\n") || !strings.HasSuffix(err.Error(), "line 20\n… 10 more lines") {
		t.Errorf("30 lines of stderr: %v", err)
	}
}

// A setting either file sets wins over the plugin's, even set empty, as does a built-in default; a
// ticket_cli set by hand is no plugin's, so none of its config is taken.
func TestTicketPluginConfigHandSetWins(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"tickets_dir": "/h/ledger", "spaces_dir": "/h/code/spaces",
  "src_dir": "/h/code", "space": {"docs": "notes", "local_files": ["notes/"]}, "repos": {"api": {"granular": true}}, "dev_env": {"name": "dev"}}`)
	c := &Config{ClaudeConfigDir: claude, TicketsDir: "/mine/tickets", SpaceLocalFiles: []string{}, Sources: map[string]string{
		"tickets_dir": SourceConfig, "clones_dir": SourceProfile, "space_local_files": SourceConfig, "dev_env": SourceProfile}}
	c.Builtin = &SettingDefaults{SpacesDir: "/built/in/ws"}
	if got := c.EffectiveTicketsDir(); got != "/mine/tickets" || c.SettingSource("tickets_dir") != SourceConfig {
		t.Errorf("tickets_dir set: %s from %s", got, c.SettingSource("tickets_dir"))
	}
	if got := c.EffectiveClonesDir(); got != "" || c.SettingSource("clones_dir") != SourceProfile {
		t.Errorf("clones_dir set empty: %q from %s", got, c.SettingSource("clones_dir"))
	}
	if got := c.EffectiveSpacesDir(); got != "/built/in/ws" || c.SettingSource("spaces_dir") != SourceDefault {
		t.Errorf("spaces_dir of a built-in default: %s from %s", got, c.SettingSource("spaces_dir"))
	}
	if got := c.EffectiveSpaceLocalFiles(); len(got) != 0 {
		t.Errorf("space_local_files set empty: %v", got)
	}
	if env := c.EffectiveDevEnv(); env != nil {
		t.Errorf("dev_env set to none: %+v", env)
	}
	if got := c.EffectiveSpaceDocsFolder(); got != "notes" || c.SettingSource("space_docs_folder") != SourcePlugin {
		t.Errorf("space_docs_folder unset: %s from %s", got, c.SettingSource("space_docs_folder"))
	}

	c = &Config{ClaudeConfigDir: claude, TicketCLI: "/opt/tix", Sources: map[string]string{"ticket_cli": SourceConfig}}
	if got := c.EffectiveSpaceDocsFolder(); got != "ticket-docs" || c.SettingSource("space_docs_folder") != SourceDefault {
		t.Errorf("space_docs_folder with ticket_cli set by hand: %s from %s", got, c.SettingSource("space_docs_folder"))
	}
	if pc, err := c.TicketPluginConfig(); pc != nil || err != nil || TicketPluginConfigReport(c) != nil || TicketPluginConfigProblem(c) != "" {
		t.Errorf("ticket_cli set by hand reads the plugin's config: %+v %v", pc, err)
	}
}

// When `ticket config` exits non-zero, Workbench keeps its own settings and built-in defaults for every
// key it would have taken; the source of those keys is the failure's first line, and -check-config
// has a problem in the tool's words. A value Workbench would refuse is left out, and a problem, while
// the rest are taken.
func TestTicketPluginConfigFailures(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	c := &Config{ClaudeConfigDir: claude, SpacesDir: "/mine/spaces", Sources: map[string]string{"spaces_dir": SourceConfig}}
	c.Builtin = &SettingDefaults{SpaceDocsFolder: "built-in-docs"}
	failed := SourcePlugin + " (failed: ticket: team acme-team is neither a folder nor an installed plugin)"
	for _, tc := range []struct{ key, got, want, source string }{
		{"tickets_dir", c.EffectiveTicketsDir(), filepath.Join(DataDir(), "tickets"), failed},
		{"clones_dir", c.EffectiveClonesDir(), "", failed},
		{"ticket_cwd", c.EffectiveTicketCwd(), os.Getenv("HOME"), failed},
		{"spaces_dir", c.EffectiveSpacesDir(), "/mine/spaces", SourceConfig},
		{"space_docs_folder", c.EffectiveSpaceDocsFolder(), "built-in-docs", SourceDefault},
		{"login_shell", "", "", SourceDefault},
	} {
		if tc.got != tc.want || c.SettingSource(tc.key) != tc.source {
			t.Errorf("%s when ticket config fails: %q from %q, want %q from %q", tc.key, tc.got, c.SettingSource(tc.key), tc.want, tc.source)
		}
	}
	if c.EffectiveDevEnv() != nil || c.EffectiveGranularRepos() == nil || len(c.EffectiveGranularRepos()) != 0 || c.SettingSource("dev_env") != failed {
		t.Errorf("dev_env and granular_repos when ticket config fails: %+v %v from %s", c.EffectiveDevEnv(), c.EffectiveGranularRepos(), c.SettingSource("dev_env"))
	}
	want := "the ticket plugin's config: `ticket config` failed: ticket: team acme-team is neither a folder nor an installed plugin\n" +
		"  ticket: run /ticket:setup\n" +
		"  Fix the plugin's setup (`ticket config --check`, or /ticket:setup); until then Workbench keeps its own settings for the folders"
	if got := TicketPluginConfigProblem(c); got != want {
		t.Errorf("problem:\n%s\nwant\n%s", got, want)
	}
	if got := TicketPluginConfigReport(c); got != nil {
		t.Errorf("report beside the problem: %q", got)
	}
	if p := TicketPluginConfigProblem(&Config{ClaudeConfigDir: claude, TicketCLI: "/opt/tix", Sources: map[string]string{"ticket_cli": SourceConfig}}); p != "" {
		t.Errorf("a problem of the plugin's config with ticket_cli set by hand: %q", p)
	}
	if runs := pluginRuns(t, dir); runs != 1 {
		t.Errorf("a failed ticket config ran %d times, want once until its inputs change", runs)
	}

	c = &Config{ClaudeConfigDir: claude}
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), "not json")
	testkit.WriteFile(t, userConfig(), `{}`)
	refreshed(t, c)
	if _, err := c.TicketPluginConfig(); err == nil || !strings.Contains(err.Error(), "printed no config") {
		t.Errorf("config not JSON: %v", err)
	}

	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"tickets_dir": "/h/t", "space": {"docs": "../up", "local_files": ["/abs"]},
  "repos": {"bad name!": {"granular": true}}, "dev_env": {"name": "Not A Name"}}`)
	touch(t, userConfig(), time.Hour)
	refreshed(t, c)
	if got := c.EffectiveTicketsDir(); got != "/h/t" {
		t.Errorf("tickets_dir beside refused values: %s", got)
	}
	if c.EffectiveSpaceDocsFolder() != "ticket-docs" || c.EffectiveSpaceLocalFiles() != nil || len(c.EffectiveGranularRepos()) != 0 || c.EffectiveDevEnv() != nil {
		t.Errorf("refused values taken: %q %v %v %+v", c.EffectiveSpaceDocsFolder(), c.EffectiveSpaceLocalFiles(), c.EffectiveGranularRepos(), c.EffectiveDevEnv())
	}
	if got := strings.Join(TicketPluginConfigReport(c), "\n"); got != "from the ticket plugin's config: tickets_dir" {
		t.Errorf("report: %q", got)
	}
	problem := TicketPluginConfigProblem(c)
	for _, want := range []string{"the ticket plugin's config: space.docs: ", "; space.local_files: ", "; repos: ", `; dev_env.name "Not A Name" is not a name such as dev`,
		": Workbench leaves these out and keeps its own"} {
		if !strings.Contains(problem, want) {
			t.Errorf("problem lacks %q:\n%s", want, problem)
		}
	}
}

// A dev_env the plugin's config sets to null is no dev env, which Workbench takes when its own files set
// none: the queue is off, from the plugin. A dev_env either file sets wins.
func TestTicketPluginConfigNoDevEnv(t *testing.T) {
	LookUpTicketPlugin(t)
	claude, dir := pluginConfigTool(t)
	testkit.WriteFile(t, filepath.Join(dir, "bin", "config.json"), `{"tickets_dir": "/h/ledger", "dev_env": null}`)
	c := &Config{ClaudeConfigDir: claude}
	if env := c.EffectiveDevEnv(); env != nil || c.SettingSource("dev_env") != SourcePlugin {
		t.Errorf("dev_env null in the plugin's config: %+v from %s", env, c.SettingSource("dev_env"))
	}
	if got := strings.Join(TicketPluginConfigReport(c), "\n"); got != "from the ticket plugin's config: tickets_dir, dev_env (none)" {
		t.Errorf("report: %q", got)
	}
	c = &Config{ClaudeConfigDir: claude, DevEnv: &DevEnvConfig{Name: "shared"}, Sources: map[string]string{"dev_env": SourceProfile}}
	if env := c.EffectiveDevEnv(); env == nil || env.Name != "shared" || c.SettingSource("dev_env") != SourceProfile {
		t.Errorf("dev_env set by the profile beside the plugin's null: %+v from %s", env, c.SettingSource("dev_env"))
	}
}

// The plugin's own bin/ticket, run against a home folder of the test's: Workbench takes what the tool
// merges from its defaults, the user's config and the team pack it names, and a pack installed or
// updated later, the user's config unchanged.
func TestTicketPluginConfigRealTool(t *testing.T) {
	LookUpTicketPlugin(t)
	_, here, _, _ := runtime.Caller(0)
	plugin := filepath.Join(filepath.Dir(here), "..", "..", "plugin")
	home := os.Getenv("HOME")
	claude := filepath.Join(home, ".claude")
	install := func(at time.Time, entries map[string]string) {
		t.Helper()
		listed := map[string][]map[string]string{}
		for id, path := range entries {
			listed[id] = []map[string]string{{"scope": "user", "installPath": path, "version": filepath.Base(path), "lastUpdated": at.Format(time.RFC3339)}}
		}
		data, err := json.Marshal(map[string]any{"version": 2, "plugins": listed})
		if err != nil {
			t.Fatal(err)
		}
		testkit.WriteFile(t, filepath.Join(claude, claudeInstalledFile), string(data))
		touch(t, filepath.Join(claude, claudeInstalledFile), time.Until(at))
	}
	src := testkit.RealTempDir(t)
	testkit.WriteFile(t, userConfig(), `{"team": "ticket-acme", "src_dir": "`+src+`"}`)
	install(time.Now(), map[string]string{"ticket@workbench": plugin})
	c := &Config{ClaudeConfigDir: claude}
	if _, err := c.TicketPluginConfig(); err == nil || !strings.Contains(err.Error(), "ticket-acme") {
		t.Fatalf("a team not installed: %v", err)
	}
	tool := filepath.Join(plugin, "bin", "ticket")
	plugins := filepath.Join(claude, claudeInstalledFile)
	if files := watchedFiles(tool); !slices.Equal(files, []string{userConfig(), plugins}) {
		t.Errorf("watched with the team not found: %v, want the user's config and installed_plugins.json, as --files --json lists them", files)
	}

	pack := filepath.Join(claude, "plugins", "cache", "acme-plugins", "ticket-acme", "1.0.0")
	testkit.WriteFile(t, filepath.Join(pack, "team.json"), `{"space": {"docs": "notes", "local_files": ["notes/"]},
  "repos": {"api": {"granular": true}, "web": {}}, "dev_env": {"name": "stage"}}`)
	install(time.Now().Add(time.Hour), map[string]string{"ticket@workbench": plugin, "ticket-acme@acme-plugins": pack})
	refreshed(t, c)
	if _, err := c.TicketPluginConfig(); err != nil {
		t.Fatalf("with the pack: %v", err)
	}
	for _, tc := range []struct {
		key  string
		got  any
		want any
	}{
		{"clones_dir", c.EffectiveClonesDir(), src},
		{"spaces_dir", c.EffectiveSpacesDir(), filepath.Join(src, "ws")},
		{"tickets_dir", c.EffectiveTicketsDir(), filepath.Join(home, ".claude", "tickets")},
		{"ticket_cwd", c.EffectiveTicketCwd(), src},
		{"space_docs_folder", c.EffectiveSpaceDocsFolder(), "notes"},
		{"space_local_files", c.EffectiveSpaceLocalFiles(), []string{"notes/"}},
		{"granular_repos", c.EffectiveGranularRepos(), []string{"api"}},
	} {
		if !reflect.DeepEqual(tc.got, tc.want) {
			t.Errorf("%s: %v, want %v", tc.key, tc.got, tc.want)
		}
	}
	if env := c.EffectiveDevEnv(); env == nil || env.Name != "stage" {
		t.Errorf("dev_env: %+v", env)
	}
	if files := watchedFiles(tool); !slices.Equal(files, []string{userConfig(), filepath.Join(pack, "team.json"), plugins}) {
		t.Errorf("watched with the pack: %v", files)
	}

	update := filepath.Join(claude, "plugins", "cache", "acme-plugins", "ticket-acme", "1.1.0")
	testkit.WriteFile(t, filepath.Join(update, "team.json"), `{"space": {"docs": "papers"}}`)
	install(time.Now().Add(2*time.Hour), map[string]string{"ticket@workbench": plugin, "ticket-acme@acme-plugins": update})
	refreshed(t, c)
	if got := c.EffectiveSpaceDocsFolder(); got != "papers" {
		t.Errorf("after the pack's update: %s", got)
	}
}

// The ticket tool never sees the CLAUDE_CODE_SESSION_ID of a Claude session Workbench was started from:
// its start would register that session. The ticket routes run the tool in the same environment
// (CLIEnvironment) through the same GroupCommand.
func TestTicketToolGetsNoClaudeSession(t *testing.T) {
	LookUpTicketPlugin(t)
	t.Setenv("CLAUDE_CODE_SESSION_ID", "7e0b1d0a-0000-4000-8000-000000000001")
	t.Setenv("CLAUDECODE", "1")
	_, dir := pluginTool(t, "#!/bin/sh\necho \"session=${CLAUDE_CODE_SESSION_ID:-none} claudecode=${CLAUDECODE:-none}\"\n")
	c := &Config{}
	for _, kv := range c.CLIEnvironment(os.Getenv) {
		if strings.HasPrefix(kv, "CLAUDE") {
			t.Errorf("CLIEnvironment holds %s", kv)
		}
	}
	out, err := c.ticketToolRun().run(filepath.Join(dir, "bin", "ticket"), "start", "PROJ-1")
	if err != nil || strings.TrimSpace(string(out)) != "session=none claudecode=none" {
		t.Errorf("the tool saw %q, %v", out, err)
	}
}
