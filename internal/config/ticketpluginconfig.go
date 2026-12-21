package config

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/textx"
)

// When the ticket tool is the ticket plugin's, Workbench takes the folders and the workspace settings
// the plugin's config already holds, rather than have the user set them twice: `<plugin>/bin/ticket
// config` prints the config merged from the plugin's defaults, the team's team.json and the user's
// config.json. A setting either of Workbench's files sets, or a built-in default, wins over the plugin's.
//
// Workbench runs the tool as it runs every ticket command (GroupCommand: the login shell, the
// terminals' environment, from the home folder, in a process group of its own) so that it reads
// what the tool itself reads. No getter waits on the tool but the first: the last result is served
// while a refresh runs in the background, once a file the result came from changes, or a minute
// after a failure.

// The bounds of a run of `ticket config`; variables, so that tests shorten them.
var (
	ticketConfigTimeout   = 10 * time.Second // then its process group gets SIGTERM
	ticketConfigWaitDelay = 2 * time.Second  // then its pipes are closed, whoever holds them
	ticketConfigRetry     = time.Minute      // after which a failed run is run again
)

const (
	ticketConfigStdoutMax   = 1 << 20  // bytes of `ticket config` read
	ticketConfigStderrMax   = 64 << 10 // bytes of its stderr kept
	ticketConfigStderrLines = 20       // lines of its stderr -check-config and the log show
)

// TicketPluginConfig is what Workbench takes of the ticket plugin's config, by Workbench's key.
type TicketPluginConfig struct {
	Strings  map[string]string   // tickets_dir, spaces_dir, clones_dir, docs_dir, ticket_cwd, space_docs_folder, and dev_env for dev_env.name, "" for none
	Lists    map[string][]string // space_local_files, granular_repos
	Checks   map[string]string   // checks: each repo's build, by its name in lower case
	Problems []string            // the plugin's values Workbench leaves out, and why
}

// ticketToolConfig is `ticket config`'s JSON as far as Workbench reads it.
type ticketToolConfig struct {
	TicketsDir string `json:"tickets_dir"`
	SpacesDir  string `json:"spaces_dir"`
	SrcDir     string `json:"src_dir"`
	DocsDir    string `json:"docs_dir"`
	SessionDir string `json:"session_dir"`
	TeamDir    string `json:"team_dir"`
	Space      struct {
		Docs       string   `json:"docs"`
		LocalFiles []string `json:"local_files"`
	} `json:"space"`
	Repos  map[string]json.RawMessage `json:"repos"`
	DevEnv json.RawMessage            `json:"dev_env"` // null: no dev env
}

// fileStamp is a file's time and size, the zero stamp for one that is not there.
type fileStamp struct {
	mod  time.Time
	size int64
}

func stampOf(path string) fileStamp {
	fi, err := os.Stat(path)
	if err != nil {
		return fileStamp{}
	}
	return fileStamp{mod: fi.ModTime(), size: fi.Size()}
}

func stampsOf(files []string) []fileStamp {
	out := make([]fileStamp, len(files))
	for i, f := range files {
		out[i] = stampOf(f)
	}
	return out
}

// ticketToolRun is how Workbench runs the ticket tool: through the login shell, in the terminals'
// environment.
type ticketToolRun struct {
	login, env []string
}

func (c *Config) ticketToolRun() ticketToolRun {
	return ticketToolRun{login: c.LoginExec(), env: c.CLIEnvironment(os.Getenv)}
}

// GroupCommand runs argv through login, the login shell's exec of its arguments, in env, from env's
// HOME, in a process group of its own that ctx's end stops as a whole: SIGTERM to the group, then,
// waitDelay later, its pipes closed, whatever still holds them.
func GroupCommand(ctx context.Context, login, env []string, waitDelay time.Duration, argv ...string) *exec.Cmd {
	args := append(slices.Clone(login), argv...)
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Env, cmd.Dir = env, textx.EnvValue(env, "HOME")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM); errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return nil
	}
	cmd.WaitDelay = waitDelay
	return cmd
}

// cappedBuffer keeps the first max bytes written to it, and whether more came. It holds its buffer
// rather than embed it, so that io.Copy writes through Write, not the buffer's ReadFrom.
type cappedBuffer struct {
	buf  bytes.Buffer
	max  int
	over bool
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	if room := b.max - b.buf.Len(); len(p) > room {
		b.over = true
		b.buf.Write(p[:max(room, 0)])
		return len(p), nil
	}
	return b.buf.Write(p)
}

// run runs `tool args…` within ticketConfigTimeout: its stdout, capped at ticketConfigStdoutMax, or
// an error holding the first ticketConfigStderrLines lines of its stderr.
func (r ticketToolRun) run(tool string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), ticketConfigTimeout)
	defer cancel()
	stdout, stderr := &cappedBuffer{max: ticketConfigStdoutMax}, &cappedBuffer{max: ticketConfigStderrMax}
	cmd := GroupCommand(ctx, r.login, r.env, ticketConfigWaitDelay, append([]string{tool}, args...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, stdout, stderr
	err := cmd.Run()
	display := "ticket " + strings.Join(args, " ")
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Errorf("%s timed out after %s", display, ticketConfigTimeout)
	case err != nil:
		if msg := headLines(stderr.buf.String(), ticketConfigStderrLines); msg != "" {
			return nil, errors.New(msg)
		}
		return nil, fmt.Errorf("%s: %w", display, err)
	case stdout.over:
		return nil, fmt.Errorf("%s printed more than %d bytes", display, ticketConfigStdoutMax)
	}
	return stdout.buf.Bytes(), nil
}

// headLines is the first n lines of s, trimmed, with a last line saying how many more there were.
func headLines(s string, n int) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	if len(lines) <= n {
		return strings.TrimSpace(s)
	}
	return strings.Join(lines[:n], "\n") + fmt.Sprintf("\n… %d more lines", len(lines)-n)
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(s), "\n")
	return strings.TrimSpace(line)
}

// ticketConfigFiles are the files `ticket config` read, whose stamps say when to run it again: those
// `ticket config --files --json` names, the user's config (user), the team's team.json (team_json) and
// the installed_plugins.json a team pack is found in (plugins), which it lists even for a config that
// fails. Only a tool older than that option falls back on these: the user's config where the tool looks
// for it in Workbench's environment, the installed_plugins.json the tool and Workbench read a team pack
// and the plugin from, and the team's team.json, as the last config named its team_dir.
func (r ticketToolRun) ticketConfigFiles(tool, claudeDir, teamDir string) []string {
	if out, err := r.run(tool, "config", "--files", "--json"); err == nil {
		var listed map[string]any
		if json.Unmarshal(out, &listed) == nil {
			var files []string
			for _, key := range []string{"user", "team_json", "plugins"} {
				if f, ok := listed[key].(string); ok && f != "" {
					files = append(files, f)
				}
			}
			if len(files) > 0 {
				return files
			}
		}
	}
	home := textx.EnvValue(r.env, "HOME")
	files := []string{filepath.Join(home, ".config", "ticket", "config.json"), filepath.Join(home, ".claude", claudeInstalledFile)}
	if own := filepath.Join(claudeDir, claudeInstalledFile); !slices.Contains(files, own) {
		files = append(files, own)
	}
	if teamDir != "" {
		files = append(files, filepath.Join(teamDir, "team.json"))
	}
	return files
}

// ticketConfigState is what Workbench holds of one plugin tool's config: the last run's result, the
// files it came from with their stamps then, and the refresh in flight.
type ticketConfigState struct {
	loaded  bool
	files   []string
	stamps  []fileStamp
	teamDir string
	config  *TicketPluginConfig
	err     error
	at      time.Time
	running chan struct{} // closed when the refresh in flight ends; nil when none runs
}

// ticketConfigs holds each plugin tool's state; an update of the plugin installs a new folder, so a
// new tool path.
var ticketConfigs = struct {
	sync.Mutex
	byTool map[string]*ticketConfigState
}{byTool: map[string]*ticketConfigState{}}

// TicketPluginConfig is the ticket plugin's config, when the ticket tool is the plugin's; nil and no
// error when it is not, nil and the error when `ticket config` failed.
func (c *Config) TicketPluginConfig() (*TicketPluginConfig, error) {
	tool, source := c.ticketCLI()
	if source != SourcePlugin {
		return nil, nil
	}
	return ticketPluginConfigOf(tool, c.EffectiveClaudeConfigDir(""), c.ticketToolRun)
}

// ticketPluginConfigOf answers tool's last config at once, starting a refresh in the background when
// a file it came from changed or a minute after a failure. Only the first call waits, for the first
// run, which ticketConfigTimeout bounds.
func ticketPluginConfigOf(tool, claudeDir string, how func() ticketToolRun) (*TicketPluginConfig, error) {
	ticketConfigs.Lock()
	st := ticketConfigs.byTool[tool]
	if st == nil {
		st = &ticketConfigState{}
		ticketConfigs.byTool[tool] = st
		st.refresh(tool, claudeDir, how())
	} else if st.loaded && st.running == nil && st.stale() {
		st.refresh(tool, claudeDir, how())
	}
	if !st.loaded {
		running := st.running
		ticketConfigs.Unlock()
		<-running
		ticketConfigs.Lock()
	}
	defer ticketConfigs.Unlock()
	return st.config, st.err
}

// stale reports whether a file the config came from changed since, or it failed a minute ago or more.
func (st *ticketConfigState) stale() bool {
	return st.err != nil && time.Since(st.at) >= ticketConfigRetry || !slices.Equal(stampsOf(st.files), st.stamps)
}

// refresh starts a run of `ticket config` in the background; ticketConfigs is held.
func (st *ticketConfigState) refresh(tool, claudeDir string, how ticketToolRun) {
	done := make(chan struct{})
	st.running = done
	retry, teamDir, oldFiles, oldStamps := st.err != nil, st.teamDir, st.files, st.stamps
	go func() {
		defer close(done)
		files := how.ticketConfigFiles(tool, claudeDir, teamDir)
		stamps := stampsOf(files)
		ticketConfigs.Lock()
		unchanged := st.loaded && !retry && slices.Equal(files, oldFiles) && slices.Equal(stamps, oldStamps)
		if unchanged {
			st.running = nil
		}
		ticketConfigs.Unlock()
		if unchanged {
			return
		}
		var config *TicketPluginConfig
		var raw ticketToolConfig
		out, err := how.run(tool, "config")
		if err == nil {
			if err = json.Unmarshal(out, &raw); err != nil {
				err = fmt.Errorf("ticket config printed no config: %w", err)
			} else {
				config = raw.settings()
			}
		}
		if err == nil && raw.TeamDir != "" && raw.TeamDir != teamDir {
			if team := filepath.Join(raw.TeamDir, "team.json"); !slices.Contains(files, team) {
				files, stamps = append(files, team), append(stamps, stampOf(team))
			}
		}
		ticketConfigs.Lock()
		defer ticketConfigs.Unlock()
		st.loaded, st.files, st.stamps, st.config, st.err, st.at, st.running = true, files, stamps, config, err, time.Now(), nil
		if err == nil {
			st.teamDir = raw.TeamDir
		}
	}()
}

// settings maps the plugin's config to Workbench's keys, leaving out a value Workbench would refuse.
func (raw ticketToolConfig) settings() *TicketPluginConfig {
	out := &TicketPluginConfig{Strings: map[string]string{}, Lists: map[string][]string{}}
	for _, f := range []struct{ key, theirs, value string }{{"tickets_dir", "tickets_dir", raw.TicketsDir}, {"spaces_dir", "spaces_dir", raw.SpacesDir},
		{"clones_dir", "src_dir", raw.SrcDir}, {"docs_dir", "docs_dir", raw.DocsDir}, {"ticket_cwd", "session_dir", raw.SessionDir}} {
		switch {
		case f.value == "":
		case !filepath.IsAbs(fsx.ExpandHome(f.value)):
			out.Problems = append(out.Problems, fmt.Sprintf("%s: %q is not an absolute path (~ for the home folder)", f.theirs, f.value))
		default:
			out.Strings[f.key] = f.value
		}
	}
	if raw.Space.Docs != "" {
		if err := checkSpaceDocsFolder(raw.Space.Docs); err != nil {
			out.Problems = append(out.Problems, "space.docs: "+err.Error())
		} else {
			out.Strings["space_docs_folder"] = raw.Space.Docs
		}
	}
	if raw.Space.LocalFiles != nil {
		if err := checkSpaceLocalFiles(raw.Space.LocalFiles); err != nil {
			out.Problems = append(out.Problems, "space.local_files: "+err.Error())
		} else {
			out.Lists["space_local_files"] = raw.Space.LocalFiles
		}
	}
	var devEnv struct {
		Name string `json:"name"`
	}
	switch {
	case string(raw.DevEnv) == "null":
		out.Strings["dev_env"] = ""
	case json.Unmarshal(raw.DevEnv, &devEnv) != nil || devEnv.Name == "":
	case checkDevEnvName(devEnv.Name) != nil:
		out.Problems = append(out.Problems, checkDevEnvName(devEnv.Name).Error())
	default:
		out.Strings["dev_env"] = devEnv.Name
	}
	var granular []string
	for name, repo := range raw.Repos {
		var r struct {
			Granular bool `json:"granular"`
		}
		if json.Unmarshal(repo, &r) == nil && r.Granular {
			granular = append(granular, name)
		}
	}
	if repos, err := parseRepoNames(granular); err != nil {
		out.Problems = append(out.Problems, "repos: "+err.Error())
	} else if len(repos) > 0 {
		slices.Sort(repos)
		out.Lists["granular_repos"] = repos
	}
	out.Checks = raw.checks(&out.Problems)
	return out
}

// checks are the repos' build commands, repos.<name>.build, as checks takes them; a value it would
// refuse is a problem and left out.
func (raw ticketToolConfig) checks(problems *[]string) map[string]string {
	out := map[string]string{}
	for _, name := range slices.Sorted(maps.Keys(raw.Repos)) {
		var r struct {
			Build *string `json:"build"`
		}
		if json.Unmarshal(raw.Repos[name], &r) != nil || r.Build == nil {
			continue
		}
		checks, err := parseChecks(map[string]string{name: *r.Build})
		if err != nil {
			*problems = append(*problems, "repos."+name+".build: "+err.Error())
			continue
		}
		maps.Copy(out, checks)
	}
	return out
}

// leftToPlugin reports whether key is one Workbench takes from the ticket plugin's config and neither
// of its files nor the built-in defaults set; a dev_env set anywhere wins whole.
func (c *Config) leftToPlugin(key string) bool {
	if c.sets(key) {
		return false
	}
	d := c.Defaults()
	switch key {
	case "tickets_dir":
		return c.TicketsDir == "" && d.TicketsDir == ""
	case "spaces_dir":
		return c.SpacesDir == "" && d.SpacesDir == ""
	case "clones_dir":
		return c.ClonesDir == "" && d.ClonesDir == ""
	case "docs_dir":
		return c.DocsDir == "" && d.DocsPath == ""
	case "ticket_cwd":
		return c.TicketCwd == "" && d.TicketCwd == ""
	case "space_docs_folder":
		return c.SpaceDocsFolder == "" && d.SpaceDocsFolder == ""
	case "space_local_files":
		return c.SpaceLocalFiles == nil && len(d.SpaceLocalFiles) == 0
	case "granular_repos":
		return c.GranularRepos == nil && len(d.GranularList) == 0
	case "dev_env":
		return c.DevEnv == nil && d.DevEnv == nil
	}
	return false
}

// pluginString is the ticket plugin's value of key, when Workbench takes it: the key is left to the
// plugin (leftToPlugin), and the plugin's config has a value Workbench takes; its session_dir only
// while it is a folder, as a ticket session starts there.
func (c *Config) pluginString(key string) (string, bool) {
	v, ok := c.pluginValue(key)
	if ok && key == "ticket_cwd" && !fsx.IsDir(fsx.ExpandHome(v)) {
		return "", false
	}
	return v, ok
}

// pluginValue is the plugin's value of a string key left to it, as its config gives it.
func (c *Config) pluginValue(key string) (string, bool) {
	if !c.leftToPlugin(key) {
		return "", false
	}
	pc, _ := c.TicketPluginConfig()
	if pc == nil {
		return "", false
	}
	v, ok := pc.Strings[key]
	return v, ok
}

// pluginList is pluginString for a list setting.
func (c *Config) pluginList(key string) ([]string, bool) {
	if !c.leftToPlugin(key) {
		return nil, false
	}
	pc, _ := c.TicketPluginConfig()
	if pc == nil {
		return nil, false
	}
	v, ok := pc.Lists[key]
	return slices.Clone(v), ok
}

// fromTicketPlugin reports whether key's value is the ticket plugin's.
func (c *Config) fromTicketPlugin(key string) bool {
	if key == "ticket_cli" {
		return c.TicketCLISource() == SourcePlugin
	}
	if key == "checks" {
		pc, _ := c.TicketPluginConfig()
		return c.Checks == nil && !c.sets(key) && pc != nil && len(pc.Checks) > 0
	}
	_, isString := c.pluginString(key)
	_, isList := c.pluginList(key)
	return isString || isList
}

// ticketPluginFailure is the first line of what a failed `ticket config` said, when key is one Workbench
// would have taken from it; "" otherwise.
func (c *Config) ticketPluginFailure(key string) string {
	if !c.leftToPlugin(key) {
		return ""
	}
	if _, err := c.TicketPluginConfig(); err != nil {
		return firstLine(err.Error())
	}
	return ""
}

// SettingSource is where key's value comes from (-print-config): the file that sets it, the ticket
// plugin's config, `plugin (failed: <its first line>)` for a key Workbench would have taken from a
// `ticket config` that failed, else the built-in default.
func (c *Config) SettingSource(key string) string {
	if source, ok := c.Sources[key]; ok {
		return source
	}
	if c.fromTicketPlugin(key) {
		return SourcePlugin
	}
	if failure := c.ticketPluginFailure(key); failure != "" {
		return SourcePlugin + " (failed: " + failure + ")"
	}
	return SourceDefault
}

// ticketPluginKeys are the settings Workbench may take from the ticket plugin's config, as
// -check-config lists them.
var ticketPluginKeys = []string{"tickets_dir", "spaces_dir", "clones_dir", "docs_dir", "ticket_cwd", "space_docs_folder", "space_local_files",
	"granular_repos", "dev_env", "checks"}

// TicketPluginConfigProblem is the -check-config problem of the ticket plugin's config, while the
// ticket tool is the plugin's: a `ticket config` that failed, in the tool's words (a team it cannot
// find, a value of the wrong type), or the values of it Workbench leaves out (a relative folder, a
// reserved dev env name). A start and the server keep Workbench's own settings for those meanwhile.
func TicketPluginConfigProblem(c *Config) string {
	pc, err := c.TicketPluginConfig()
	if err != nil {
		return "the ticket plugin's config: `ticket config` failed: " + strings.ReplaceAll(err.Error(), "\n", "\n  ") +
			"\n  Fix the plugin's setup (`ticket config --check`, or /ticket:setup); until then Workbench keeps its own settings for the folders"
	}
	if pc == nil || len(pc.Problems) == 0 {
		return ""
	}
	return "the ticket plugin's config: " + strings.Join(pc.Problems, "; ") + ": Workbench leaves these out and keeps its own"
}

// ticketPluginKeyName is how -check-config names a key it took from the ticket plugin's config.
func ticketPluginKeyName(c *Config, key string) string {
	if key != "dev_env" {
		return key
	}
	if name, _ := c.pluginString(key); name == "" {
		return "dev_env (none)"
	}
	return "dev_env.name"
}

// TicketPluginConfigReport is what -check-config says of the ticket plugin's config when the ticket
// tool is the plugin's and `ticket config` ran: the settings Workbench takes from it, and the values it
// leaves out.
func TicketPluginConfigReport(c *Config) []string {
	pc, err := c.TicketPluginConfig()
	if pc == nil || err != nil {
		return nil
	}
	var taken []string
	for _, key := range ticketPluginKeys {
		if c.fromTicketPlugin(key) {
			taken = append(taken, ticketPluginKeyName(c, key))
		}
	}
	var out []string
	if len(taken) > 0 {
		out = append(out, "from the ticket plugin's config: "+strings.Join(taken, ", "))
	}
	if dir, ok := c.pluginValue("ticket_cwd"); ok && !fsx.IsDir(fsx.ExpandHome(dir)) {
		out = append(out, "ticket_cwd: the ticket plugin's session_dir "+dir+" is not a folder: ticket sessions start in ~")
	}
	return out
}
