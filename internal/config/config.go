package config

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"os/user"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/svadlamudi/workbench/internal/fsx"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/textx"
)

// Defaults of the optional workbench settings, filled in by the accessors below.
const (
	DefaultListen            = "127.0.0.1:7878" // listen, which LoadConfig fills in
	defaultMaxGopls          = 3
	DefaultTmuxSocket        = "workbench"
	defaultClaudeSessionsDir = "~/.claude/sessions"
	defaultClaudeProjectsDir = "~/.claude/projects"
	defaultTwgCLI            = "twg"
	DefaultArtifactDir       = "/tmp"
	maxArtifactDirs          = 8               // folders of artifact_dirs read
	minRefreshEvery          = 5 * time.Minute // the shortest refresh_every
	// walkthrough_timeout: how long generating a walkthrough may take, and the bounds it is held to
	defaultWalkthroughTimeout = 20 * time.Minute
	minWalkthroughTimeout     = 2 * time.Minute
	maxWalkthroughTimeout     = 60 * time.Minute
	minWatchPRFeedback        = 5 * time.Minute
	maxWatchPRFeedback        = 24 * time.Hour
	// day_start: when the user's day begins, local time; a day begins before noon
	defaultDayStart = "08:00"
	maxDayStartHour = 12
	// task_model: the model that tidies a task typed on the Today page
	DefaultTaskModel = "claude-haiku-5-5"
)

// SettingDefaults are the values of the settings that neither profile.json nor config.json sets,
// where they are other than the accessors' own: the accessors fill in a value left empty here.
type SettingDefaults struct {
	LoginShell      string // "" is $SHELL, when it is a shell Workbench can run, else /bin/sh
	ClonesDir       string
	SpacesDir       string // "" is <data>/spaces
	TicketCwd       string // "" is ~
	TicketsDir      string // "" is <data>/tickets
	TicketCLI       string
	TicketReads     []string
	DocsPath        string // "" is <data>/docs
	SpaceDocsFolder string // "" is ticket-docs
	SpaceLocalFiles []string
	BriefRef        string // "" is {brief}
	GranularList    []string
	Operations      OperationsConfig
	DevEnv          *DevEnvConfig
	JiraWorkflow    *JiraWorkflowConfig
	JiraFields      JiraFieldsConfig
	PRAnnounce      *prAnnounceConfig
	Examples        *ExamplesConfig
	Texts           map[string]string
}

// BuiltinDefaults are the settings' built-in defaults: the generic ones, which leave every setting
// empty for its accessor to fill in. A parity kit sets it to compare builds.
var BuiltinDefaults = SettingDefaults{}

// legacyNameConfigDir is the config's folder under ~/.config before the rename to Workbench, where a
// start still looks for the config (checkConfigMoved, docs/guide/install.md › Renamed from codebrowse).
const legacyNameConfigDir = "codebrowse"

// legacyNameTmuxSocket is the terminals' tmux socket of before the rename, which a start keeps while a
// server still answers there (SettleTmuxSocket). A variable, so that tests ask a socket of their own.
var legacyNameTmuxSocket = "codebrowse"

type ProjectConfig struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Path        string `json:"path"`
	ShowIgnored bool   `json:"show_ignored,omitempty"`
	Auto        bool   `json:"auto,omitempty"` // discovered, not persisted
}

type Config struct {
	Listen    string           `json:"listen"`
	PublicURL string           `json:"public_url,omitempty"` // base URL in printed links, e.g. http://devbox:7878
	Password  string           `json:"password"`
	Secret    string           `json:"secret"`
	Projects  []*ProjectConfig `json:"projects"`
	Discover  []string         `json:"discover"` // globs; each matching directory becomes a project
	Hidden    []string         `json:"hidden"`   // discovered paths removed by the user

	// Optional workbench settings; the accessors below fill in the defaults of empty ones.
	Hosts                []string            `json:"hosts,omitempty"`                  // more Host names to answer to, e.g. "devbox" or "devbox:7878"
	MaxGopls             int                 `json:"max_gopls,omitempty"`              // gopls processes running at once
	TmuxSocket           string              `json:"tmux_socket,omitempty"`            // tmux -L name of the terminals' server
	TicketCwd            string              `json:"ticket_cwd,omitempty"`             // where a ticket session starts
	SpacesDir            string              `json:"spaces_dir,omitempty"`             // ticket workspaces, <spaces_dir>/<KEY>
	TicketsDir           string              `json:"tickets_dir,omitempty"`            // the ticket ledger, <KEY>.json
	ClaudeSessionsDir    string              `json:"claude_sessions_dir,omitempty"`    // Claude Code's live session registry
	ClaudeProjectsDir    string              `json:"claude_projects_dir,omitempty"`    // Claude Code's transcripts
	AllowRemoteTerminals bool                `json:"allow_remote_terminals,omitempty"` // terminals even when listening beyond loopback
	TicketCommand        []string            `json:"ticket_command,omitempty"`         // argv run instead of claude for a ticket and for resume-claude; {key}, {session_id} and {prompt} are filled in
	JiraTodoJQL          string              `json:"jira_todo_jql,omitempty"`          // the Jira issues of the dashboard's to-do lane; its project clause holds the Board's search of Jira to those projects
	JiraTeam             string              `json:"jira_team,omitempty"`              // the team, an ID or ARI, that a start and Assign to me give an issue that has none; "" leaves teams alone
	TwgCLI               string              `json:"twg_cli,omitempty"`                // the twg CLI that reads Jira issues and boards, assigns those started and those Assign to me takes, and transitions those started
	DocsDir              string              `json:"docs_dir,omitempty"`               // the no-ticket items' briefs, and the docs, <KEY>-*.md, of a ticket without a space (ticketdocs.go)
	ArtifactDirs         []string            `json:"artifact_dirs,omitempty"`          // the folders whose QA captures, <key-lowercase>_*, the Artifacts tab lists, in order, after the space's captures; none is /tmp
	TicketCLI            string              `json:"ticket_cli,omitempty"`             // the ticket tool the dashboard runs to refresh and clean up tickets; "" for none
	RefreshEvery         string              `json:"refresh_every,omitempty"`          // how often the dashboard refreshes in the background, e.g. "30m"; "" or "0" is never
	GranularRepos        []string            `json:"granular_repos,omitzero"`          // the repos whose row in Pull in latest main starts on merge rather than rebase
	ReviewOrgs           []string            `json:"review_orgs,omitzero"`             // the GitHub orgs whose open PRs the Board's Review mode lists; none is the orgs of the ledger's PRs
	ReviewTeams          map[string][]string `json:"review_teams,omitzero"`            // the Review mode's teams by their authors: a team (a Jira team's ID or ARI, or a name) and the GitHub logins whose PRs are its
	Checks               map[string]string   `json:"checks,omitzero"`                  // the build check's command by repo name, or "off" (checks.go)
	CheckParallel        int                 `json:"check_parallel,omitempty"`         // the groups of a Separate stack the build check runs at once
	CheckTimeout         string              `json:"check_timeout,omitempty"`          // how long one command of the build check runs, e.g. "5m"

	// The shell Workbench runs programs through, as a login shell: -lc, and -lic for those that read
	// the shell's interactive files too.
	LoginShell string `json:"login_shell,omitempty"`
	// The main clones, <clones_dir>/<repo>, that ticket spaces, Code tasks and ask spaces take worktrees
	// of; "" for none.
	ClonesDir string `json:"clones_dir,omitempty"`
	// The ticket tool's commands that only read, which the agents may run, such as "board --json".
	TicketReads []string `json:"ticket_reads,omitzero"`
	// A ticket space's folder of the ticket's documents, beside its repos' worktrees; its captures are
	// in its qa folder.
	SpaceDocsFolder string `json:"space_docs_folder,omitempty"`
	// What a ticket space adds to its repos' worktrees, which Pull in latest main leaves out of a repo's
	// uncommitted changes: a path, or a folder with its contents when it ends in "/".
	SpaceLocalFiles []string `json:"space_local_files,omitzero"`
	// What `ticket start --jira` names a no-ticket item's brief by: a template of {key} and {brief}, the
	// brief's ~ path.
	BriefRef string `json:"brief_ref,omitempty"`
	// Texts that replace Workbench's built-in ones, by ID (texts.go).
	Texts map[string]string `json:"texts,omitzero"`
	// What a ticket's session is asked to do it with: a skill, a prompt, or Workbench's built-in prompt
	// (operations.go).
	Operations *OperationsConfig `json:"operations,omitempty"`
	// The one shared dev environment tickets deploy to, whose lock its sessions take in turn.
	DevEnv *DevEnvConfig `json:"dev_env,omitempty"`
	// The statuses of the Jira workflow a ticket's issue goes through as the ticket moves.
	JiraWorkflow *JiraWorkflowConfig `json:"jira_workflow,omitempty"`
	// The Jira fields of the team and the Epic Link, which Jira Cloud numbers per site.
	JiraFields *JiraFieldsConfig `json:"jira_fields,omitempty"`
	// The PRs tab's message that announces a ticket's PRs.
	PRAnnounce *prAnnounceConfig `json:"pr_announce,omitempty"`
	// The examples the prompts, errors and placeholders give.
	Examples *ExamplesConfig `json:"examples,omitempty"`
	// The tools of Claude Code through which the review board reads a Slack message announcing PRs and
	// reacts to it (reviewslack.go); nil keeps Add Slack PRs off.
	Slack *SlackConfig `json:"slack,omitempty"`
	// The folder of profile.json, the profile's texts and prompts; "" is profile beside the config.
	ProfileDir string `json:"profile_dir,omitempty"`

	// The walkthrough generator runs this argv prefix in place of claude: a stand-in for tests and QA.
	WalkthroughCmd []string `json:"walkthrough_cmd,omitempty"`
	// How long generating a walkthrough may take, e.g. "30m": a Go duration from 2m to 60m; "" is 20m.
	WalkthroughTimeout string `json:"walkthrough_timeout,omitempty"`
	// Whether Workbench writes the walkthrough of a ticket's changes itself once the ticket comes to
	// await review without one (walkticket.go); nil is true.
	AutoWalkthrough *bool `json:"auto_walkthrough,omitempty"`
	// Whether the background refresh (refresh_every) closes out the merged tickets Done in Jira, as
	// Refresh by hand always does; nil is true.
	AutoCloseOut *bool `json:"auto_close_out,omitempty"`
	// Whether a review round sent to a ticket's idle Claude session starts a conversation of its own,
	// opened on the ticket operation's skill, in place of the conversation of the rounds before it
	// (tickets.go DeliverRound); nil is false.
	FreshRounds *bool `json:"fresh_rounds,omitempty"`
	// How often Workbench reads the PR feedback of the tickets in review, queuing what is new as a
	// round (prwatch.go), e.g. "15m": a Go duration from 5m to 24h; "" never.
	WatchPRFeedback string `json:"watch_pr_feedback,omitempty"`
	// ReviewAutoCleanup lets the review space watcher clean up, never forced, a space whose PRs are all merged or closed.
	ReviewAutoCleanup bool `json:"review_auto_cleanup,omitempty"`
	// The dashboard's agent runs this argv prefix in place of claude, likewise, and asks claude for
	// agent_model when it is set; so does the rewording of a review comment (reviewreword.go).
	AgentCmd   []string `json:"agent_cmd,omitempty"`
	AgentModel string   `json:"agent_model,omitempty"`
	// The terminals run these argv prefixes in place of claude (their Claude and ticket sessions and
	// resumes, when ticket_command does not stand in) and codex: stand-ins for tests and QA.
	TerminalClaudeCmd []string `json:"terminal_claude_cmd,omitempty"`
	TerminalCodexCmd  []string `json:"terminal_codex_cmd,omitempty"`
	// Its Codex conversations run this argv prefix in place of codex, likewise, and ask codex for
	// codex_model when it is set.
	CodexCmd   []string `json:"codex_cmd,omitempty"`
	CodexModel string   `json:"codex_model,omitempty"`
	// When the user's day begins, "HH:MM" local time from 00:00 to 11:59; "" is 08:00. The Today
	// page's days, and the yesterday it recaps, start then. The page's settings change it while
	// Workbench runs (POST /api/today/settings), so it is read through dayStart.
	DayStart string `json:"day_start,omitempty"`
	// The model claude tidies a task typed on the Today page with, at low effort; "" is Haiku 5.5.
	TaskModel string `json:"task_model,omitempty"`
	// SetupDone records that first launch finished (Setup writes it); IsSetupDone also takes a
	// config with projects as set up, so current users never see the wizard.
	SetupDone bool `json:"setup_done,omitempty"`
	// TicketDefaults are the start options a new ticket session gets unless its start says otherwise.
	TicketDefaults TicketDefaults `json:"ticket_defaults,omitzero"`
	// UI seeds the browser's shell preferences (CB.prefs) in a browser that has none stored.
	UI map[string]any `json:"ui,omitempty"`
	// The Claude Code plugins every claude agent of the Agent tab and of the walkthroughs loads: an
	// installed plugin's name, name@marketplace, or a plugin's folder (agentplugins.go).
	AgentPlugins []string `json:"agent_plugins,omitzero"`
	// Claude Code's config folder, which holds its installed plugins and the settings whose model the
	// agents keep; "" is ~/.claude. It matches the CLAUDE_CONFIG_DIR the login shell exports, if any.
	ClaudeConfigDir string `json:"claude_config_dir,omitempty"`
	// The Jira site whose REST API a start moves issues onto their board through itself, as twg has no
	// command for it since 1.3.8, and how it gets the API token it signs in with; nil stops a start
	// at an issue in its board's backlog.
	JiraREST *JiraRESTConfig `json:"jira_rest,omitempty"`
	// Keeps `claude remote-control` running in a terminal, for claude.ai/code and the Claude app to
	// reach this machine (remotecontrol.go); nil is off.
	RemoteControl *RemoteControlConfig `json:"remote_control,omitempty"`

	mu     sync.Mutex // guards DayStart, which the Today page's settings change while Workbench runs
	Path   string     `json:"-"`
	socket string     // the terminals' tmux socket SettleTmuxSocket picked, where tmux_socket is unset

	Sources     map[string]string `json:"-"` // the settings keys profile.json or config.json set, each with its source
	ProfileAt   string            `json:"-"` // the profile's folder, as profile_dir resolves it, there or not
	ProfileFile string            `json:"-"` // its profile.json, when the folder is there
	textFiles   map[string]string // the texts the profile's texts folder replaces, by ID
	unknown     []string          // the keys of config.json no setting names, at any depth
	twice       []string          // the settings config.json sets more than once, as twiceSet words them
	Builtin     *SettingDefaults  `json:"-"` // the defaults this config takes, nil for BuiltinDefaults
	Tools       *ToolsFound       `json:"-"` // what the start probe found of twg and gh; nil when it did not run, or failed
	Binary      string            `json:"-"` // the running workbench, which the built-in prompts have a session run
}

// The sources of a setting: the built-in default, profile.json, or config.json (-print-config).
const (
	SourceDefault = "default"
	SourceProfile = "profile"
	SourceConfig  = "config"
)

// StateKeys are config.json's keys of the state Workbench changes as it runs, which save writes.
var StateKeys = []string{"listen", "password", "secret", "projects", "discover", "hidden"}

// configOnlyKeys are the keys of the machine and the state, which profile.json may not set.
var configOnlyKeys = []string{"listen", "public_url", "password", "secret", "projects", "discover", "hidden", "hosts", "allow_remote_terminals",
	"tmux_socket", "max_gopls", "day_start", "profile_dir"}

// Defaults are the built-in defaults the accessors fill in.
func (c *Config) Defaults() *SettingDefaults {
	if c.Builtin != nil {
		return c.Builtin
	}
	return &BuiltinDefaults
}

// sets reports whether profile.json or config.json sets key: a value they set empty stays empty,
// where one they leave out takes its built-in default.
// TicketsDirView is the part of c that EffectiveTicketsDir reads, the ticket plugin's lookup and run
// included, for a goroutine to read away from c: the Settings page writes c under the server's lock
// while Workbench runs, and the caller holds that lock. The view has its own Sources, the map a save
// writes into; Builtin is shared, as nothing writes it.
func (c *Config) TicketsDirView() *Config {
	return &Config{Path: c.Path, TicketsDir: c.TicketsDir, TicketCLI: c.TicketCLI, ClaudeConfigDir: c.ClaudeConfigDir, LoginShell: c.LoginShell,
		Builtin: c.Builtin, Sources: maps.Clone(c.Sources)}
}

// DevEnvView is the part of c that EffectiveDevEnv reads, TicketsDirView's and the dev env, copied,
// for a goroutine to read away from c as TicketsDirView is; the caller holds the server's lock.
func (c *Config) DevEnvView() *Config {
	v := c.TicketsDirView()
	if c.DevEnv != nil {
		env := *c.DevEnv
		env.Windows = slices.Clone(c.DevEnv.Windows)
		v.DevEnv = &env
	}
	return v
}

func (c *Config) sets(key string) bool {
	_, ok := c.Sources[key]
	return ok
}

// orSet is value when it is set or the files set key, else def.
func (c *Config) orSet(key, value, def string) string {
	if value != "" || c.sets(key) {
		return value
	}
	return def
}

// LoadConfig reads the config file and fills in defaults, as LoadConfigEnv does in this process's
// environment.
func LoadConfig(path string) (*Config, error) { return LoadConfigEnv(path, os.Getenv) }

// LoadConfigEnv reads the config file and the profile beside it (ReadSettings), stopping at the first
// problem, and fills in the state's defaults. It writes the file only when it creates it or generates
// the password or secret, so starting Workbench leaves a hand-edited file alone. It creates no default
// config while the one of before the rename is left behind (checkConfigMoved, with HOME from getenv).
func LoadConfigEnv(path string, getenv func(string) string) (*Config, error) {
	if err := checkConfigMoved(path, getenv); err != nil {
		return nil, err
	}
	c, missing, problems, err := ReadSettings(path)
	if err != nil {
		return nil, err
	}
	if len(problems) > 0 {
		return nil, problems[0]
	}
	for _, key := range c.unknown {
		slog.Warn("config: "+unknownKeyWarning(key), "file", path)
	}
	for _, twice := range c.twice {
		slog.Warn("config: "+twice+": the last one counts", "file", path)
	}
	if dir := c.EffectiveClonesDir(); dir != "" && c.sets("clones_dir") {
		if _, err := os.Stat(dir); err != nil {
			slog.Warn("config: clones_dir is not a folder Workbench can read", "clones_dir", dir, "error", err)
		}
	}
	c.Binary, _ = os.Executable()
	write := missing || c.Password == "" || c.Secret == ""
	if c.Listen == "" {
		c.Listen = DefaultListen
	}
	if c.Password == "" {
		c.Password = textx.RandomHex(8)
	}
	if c.Secret == "" {
		c.Secret = textx.RandomHex(32)
	}
	if c.Discover == nil {
		c.Discover = defaultDiscover
	}
	if c.Hidden == nil {
		c.Hidden = []string{}
	}
	if c.Projects == nil {
		c.Projects = []*ProjectConfig{}
	}
	if !write {
		return c, nil
	}
	return c, c.Save()
}

// ReadConfig reads the config file and the profile beside it as a start does, for a command that only
// looks at them, such as the agent's gate (agent-read), `workbench walkthrough` and `workbench
// captures`: nothing filled in, checked or written, a missing file read as an empty config, which the
// accessors give their defaults. It fails for a file that does not parse, and for a profile that
// cannot be read whole (loadSettings), which a start refuses too: its settings left out, the command
// would work with other folders and operations than the server does. The values are not checked.
func ReadConfig(path string) (*Config, error) {
	c, _, problems, err := loadSettings(path)
	if err == nil && len(problems) > 0 {
		err = errors.Join(problems...)
	}
	if err != nil {
		return nil, err
	}
	return c, nil
}

// checkConfigMoved refuses to create the default config at path while the config of before the rename
// is still in its old folder: a new one would have a new password and none of the old one's projects.
// Moving the folder is the deploy's (docs/guide/install.md › Renamed from codebrowse), never Workbench's.
func checkConfigMoved(path string, getenv func(string) string) error {
	if path != DefaultConfigPath(getenv) {
		return nil
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		return nil
	}
	dir, old := filepath.Dir(path), filepath.Join(getenv("HOME"), ".config", legacyNameConfigDir)
	if _, err := os.Stat(filepath.Join(old, filepath.Base(path))); err != nil {
		return nil
	}
	return fmt.Errorf("%s is missing, but %s holds the config of before the rename to Workbench: move that folder (mv %s %s) and start again", path, old, old, dir)
}

// ReadSettings reads config.json at path and the profile (loadSettings). It answers the config, whether
// its file is missing, and the problems: those of reading the profile, then those of the values
// (checkSettings), and fails only for a config.json that does not parse. It writes nothing.
func ReadSettings(path string) (c *Config, missing bool, problems []error, err error) {
	c, missing, problems, err = loadSettings(path)
	if err != nil {
		return nil, false, nil, err
	}
	return c, missing, append(problems, c.checkSettings()...), nil
}

// loadSettings reads config.json at path and the profile: config.json's profile_dir, else the folder
// profile beside it, whose profile.json, when it is there, sets the settings config.json leaves out,
// key by key at the top level, a block replacing the other whole. It answers the config, whether its
// file is missing, and the problems of reading the profile: its folder, profile.json (one that does
// not parse, a key set twice, a key of config.json's own or none that no setting names, a value of
// the wrong type) and its texts folder. A key of profile.json that reads well is merged even when
// another one does not, so that checkSettings checks its value too. It fails only for a config.json
// that does not parse, and checks no value.
func loadSettings(path string) (c *Config, missing bool, problems []error, err error) {
	c = &Config{Path: path, Sources: map[string]string{}}
	own, twice, missing, err := readJSONObject(path)
	if err != nil {
		return nil, false, nil, fmt.Errorf("%s: %w", path, err)
	}
	c.twice = twice
	merged := map[string]json.RawMessage{}
	dir, there, err := c.profileFolder(own)
	if err != nil {
		problems = append(problems, err)
	}
	c.ProfileAt = dir
	if there {
		c.ProfileFile = filepath.Join(dir, "profile.json")
		profile, perr := readProfile(c.ProfileFile)
		problems = append(problems, perr...)
		for key, raw := range profile {
			merged[key], c.Sources[key] = raw, SourceProfile
		}
		textFiles, terr := readTextFiles(dir)
		if terr != nil {
			problems = append(problems, fmt.Errorf("%s: %w", filepath.Join(dir, textsFolder), terr))
		}
		c.textFiles = textFiles
	}
	for key, raw := range own {
		merged[key], c.Sources[key] = raw, SourceConfig
	}
	data, err := json.Marshal(merged)
	if err == nil {
		err = json.Unmarshal(data, c)
	}
	if err != nil {
		return nil, false, nil, fmt.Errorf("%s: %w", path, err)
	}
	for key, raw := range own {
		c.unknown = append(c.unknown, unknownKeys(raw, fieldType(key), key)...)
	}
	slices.Sort(c.unknown)
	return c, missing, problems, nil
}

// readJSONObject reads a file holding one JSON object: its keys, each as config's field names it
// where one does, and their values, in the file's order, so that of a setting written twice, in any
// case, the last counts, as encoding/json takes it; and what is set twice, as twiceSet words it. An
// empty object for a file that is not there.
func readJSONObject(path string) (obj map[string]json.RawMessage, twice []string, missing bool, err error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return map[string]json.RawMessage{}, nil, true, nil
	}
	if err != nil {
		return nil, nil, false, err
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, nil, false, err
	}
	if raw == nil {
		return nil, nil, false, errors.New("it is not a JSON object")
	}
	members, err := jsonMembers(data)
	if err != nil {
		return nil, nil, false, err
	}
	obj = map[string]json.RawMessage{}
	spelled := map[string][]string{}
	for _, m := range members {
		key := settingKey(m.name)
		obj[key], spelled[key] = m.value, append(spelled[key], m.name)
	}
	for _, key := range slices.Sorted(maps.Keys(spelled)) {
		if len(spelled[key]) > 1 {
			twice = append(twice, twiceSet(key, spelled[key]))
		}
	}
	return obj, twice, false, nil
}

// twiceSet says that a file sets key more than once, as each of names.
func twiceSet(key string, names []string) string {
	quoted := make([]string, len(names))
	for i, name := range names {
		quoted[i] = strconv.Quote(name)
	}
	return fmt.Sprintf("%q is set more than once (as %s)", key, textx.AndList(quoted))
}

// jsonMember is a key of a JSON object as the file writes it, and its value.
type jsonMember struct {
	name  string
	value json.RawMessage
}

// jsonMembers are the members of the JSON object data in their order, a key written twice listed twice.
func jsonMembers(data []byte) ([]jsonMember, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return nil, errors.New("it is not a JSON object")
	}
	var members []jsonMember
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return nil, err
		}
		name, _ := tok.(string)
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return nil, err
		}
		members = append(members, jsonMember{name, raw})
	}
	if _, err := dec.Token(); err != nil { // the closing brace
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("it goes on after its closing brace")
	}
	return members, nil
}

// profileFolder is the profile's folder, config.json's profile_dir, else profile beside it, and whether
// it is there. A path that is there but no folder is a problem.
func (c *Config) profileFolder(own map[string]json.RawMessage) (dir string, there bool, err error) {
	dir = filepath.Join(filepath.Dir(c.Path), "profile")
	if raw, ok := own["profile_dir"]; ok {
		var set string
		if err := json.Unmarshal(raw, &set); err != nil || !filepath.IsAbs(fsx.ExpandHome(set)) && set != "" {
			return dir, false, fmt.Errorf("%s: profile_dir %s is not an absolute path; leave it out for %s", c.Path, raw, dir)
		}
		if set != "" {
			dir = filepath.Clean(fsx.ExpandHome(set))
		}
	}
	fi, err := os.Stat(dir)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return dir, false, nil
	case err != nil:
		return dir, false, fmt.Errorf("profile folder %s: %w", dir, err)
	case !fi.IsDir():
		return dir, false, fmt.Errorf("the profile folder %s is not a folder: make it one holding profile.json, or set profile_dir in %s", dir, c.Path)
	}
	return dir, true, nil
}

// readProfile reads profile.json, strictly: a JSON object of settings, each set once, every key known at
// any depth and none of config.json's own. It answers the settings that read well, each with its
// value, and a problem for each that does not, so that one wrong key hides no other. A profile.json
// that is not there is an empty profile.
func readProfile(path string) (map[string]json.RawMessage, []error) {
	obj, twice, _, err := readJSONObject(path)
	if err != nil {
		return nil, []error{fmt.Errorf("%s: %w", path, err)}
	}
	var problems []error
	for _, t := range twice {
		problems = append(problems, fmt.Errorf("%s: %s: keep one", path, t))
	}
	good := map[string]json.RawMessage{}
	for _, key := range slices.Sorted(maps.Keys(obj)) {
		if slices.Contains(configOnlyKeys, key) {
			problems = append(problems, fmt.Errorf("%s may not set %q: it belongs in config.json", path, key))
			continue
		}
		unknown := unknownKeys(obj[key], fieldType(key), key)
		for _, u := range unknown {
			problems = append(problems, fmt.Errorf("%s: %s", path, unknownKeyProblem(u)))
		}
		if fieldType(key) == nil {
			continue
		}
		data, _ := json.Marshal(map[string]json.RawMessage{key: obj[key]})
		if err := json.Unmarshal(data, &Config{}); err != nil {
			problems = append(problems, fmt.Errorf("%s: %w", path, err))
			continue
		}
		good[key] = obj[key]
	}
	return good, problems
}

// unknownKeyProblem says what is wrong with a key no setting names, an operation of old named apart.
func unknownKeyProblem(key string) string {
	if op, ok := oldOperation(key); ok {
		return fmt.Sprintf(`%q is no operation: an approval runs approve, e.g. "approve": ["/commit", "/draft-pr"]`, op)
	}
	return fmt.Sprintf("unknown key %q: no setting has that name", key)
}

// unknownKeyWarning is a start's warning of a key of config.json no setting names, which it ignores.
func unknownKeyWarning(key string) string {
	if _, ok := oldOperation(key); ok {
		return unknownKeyProblem(key) + "; " + key + " is ignored"
	}
	return fmt.Sprintf("unknown key %q is ignored", key)
}

// oldOperation is the operation of old an unknown key names, commit or draft_pr, which approve took
// the place of.
func oldOperation(key string) (string, bool) {
	op, ok := strings.CutPrefix(key, "operations.")
	return op, ok && (op == "commit" || op == "draft_pr")
}

// ConfigType is the config's struct type, whose JSON tags name the keys a file may set.
var ConfigType = reflect.TypeFor[Config]()

// settingKey is a key of a file as config's field names it, matched as encoding/json matches keys,
// ignoring case; a key no field names as it is.
func settingKey(key string) string {
	if f, ok := jsonField(ConfigType, key); ok {
		return JSONName(f)
	}
	return key
}

// fieldType is the type of config's field a top-level key sets, nil for none.
func fieldType(key string) reflect.Type {
	if f, ok := jsonField(ConfigType, key); ok {
		return f.Type
	}
	return nil
}

// jsonField is struct t's field that the JSON key names, ignoring case.
func jsonField(t reflect.Type, key string) (reflect.StructField, bool) {
	for i := range t.NumField() {
		if f := t.Field(i); IsSetting(f) && strings.EqualFold(JSONName(f), key) {
			return f, true
		}
	}
	return reflect.StructField{}, false
}

// IsSetting reports whether a field of the settings is one: exported and not left out of the JSON.
func IsSetting(f reflect.StructField) bool {
	return f.IsExported() && JSONName(f) != "-"
}

// JSONName is the key a field's JSON tag names it by.
func JSONName(f reflect.StructField) string {
	name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
	return cmp.Or(name, f.Name)
}

// unmarshalerType is the interface of the values that decode themselves, whose keys are theirs.
var unmarshalerType = reflect.TypeFor[json.Unmarshaler]()

// unknownKeys lists the keys of raw, a value of type t found at at, that no field names, at any depth:
// "dev_env.windws", "dev_env.windows[1].mtch". A nil t is a key no setting names.
func unknownKeys(raw json.RawMessage, t reflect.Type, at string) []string {
	if t == nil {
		return []string{at}
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if reflect.PointerTo(t).Implements(unmarshalerType) {
		return nil
	}
	var out []string
	switch t.Kind() {
	case reflect.Struct:
		var obj map[string]json.RawMessage
		if json.Unmarshal(raw, &obj) != nil {
			return nil
		}
		for _, key := range slices.Sorted(maps.Keys(obj)) {
			f, ok := jsonField(t, key)
			if !ok {
				out = append(out, at+"."+key)
				continue
			}
			out = append(out, unknownKeys(obj[key], f.Type, at+"."+JSONName(f))...)
		}
	case reflect.Slice, reflect.Array:
		var list []json.RawMessage
		if json.Unmarshal(raw, &list) != nil {
			return nil
		}
		for i, item := range list {
			out = append(out, unknownKeys(item, t.Elem(), fmt.Sprintf("%s[%d]", at, i))...)
		}
	case reflect.Map:
		var obj map[string]json.RawMessage
		if json.Unmarshal(raw, &obj) != nil {
			return nil
		}
		for _, key := range slices.Sorted(maps.Keys(obj)) {
			out = append(out, unknownKeys(obj[key], t.Elem(), at+"."+key)...)
		}
	}
	return out
}

// fileOf is the file that sets key, as problems name it.
func (c *Config) fileOf(key string) string {
	if c.Sources[key] == SourceProfile {
		return c.ProfileFile
	}
	return c.Path
}

// checkSettings checks every setting the files set, each problem naming the file, the setting and
// what would do, and the settings' texts and the profile's text files. A check that finds several
// problems (errors.Join) gives a problem for each.
func (c *Config) checkSettings() []error {
	var problems []error
	check := func(key string, err error) {
		if err == nil {
			return
		}
		each := []error{err}
		if joined, ok := err.(interface{ Unwrap() []error }); ok {
			each = joined.Unwrap()
		}
		for _, err := range each {
			problems = append(problems, fmt.Errorf("%s: %w", c.fileOf(key), err))
		}
	}
	_, err := parseRefreshEvery(c.RefreshEvery)
	check("refresh_every", err)
	_, err = ParseWalkthroughTimeout(c.WalkthroughTimeout)
	check("walkthrough_timeout", err)
	_, err = ParseWatchPRFeedback(c.WatchPRFeedback)
	check("watch_pr_feedback", err)
	check("jira_team", c.checkJiraTeam())
	_, err = ParseDayStart(c.DayStart)
	check("day_start", err)
	check("task_model", checkTaskModel(c.TaskModel))
	check("ticket_defaults", c.TicketDefaults.Check())
	check("jira_rest", checkJiraREST(c.JiraREST))
	check("remote_control", CheckRemoteControl(c.RemoteControl))
	_, err = parseRepoNames(c.GranularRepos)
	check("granular_repos", err)
	_, err = parseReviewOrgs(c.ReviewOrgs)
	check("review_orgs", err)
	_, err = parseReviewTeams(c.ReviewTeams)
	check("review_teams", err)
	_, err = parseChecks(c.Checks)
	check("checks", err)
	check("check_parallel", checkCheckParallel(c.CheckParallel))
	_, err = parseCheckTimeout(c.CheckTimeout)
	check("check_timeout", err)
	check("login_shell", checkLoginShell(c.LoginShell))
	for _, p := range [][2]string{{"clones_dir", c.ClonesDir}, {"spaces_dir", c.SpacesDir}, {"ticket_cwd", c.TicketCwd}, {"tickets_dir", c.TicketsDir},
		{"docs_dir", c.DocsDir}, {"ticket_cli", c.TicketCLI}, {"claude_config_dir", c.ClaudeConfigDir}} {
		if key, value := p[0], p[1]; value != "" && !filepath.IsAbs(fsx.ExpandHome(value)) {
			check(key, fmt.Errorf("%s %q is not an absolute path (~ for the home folder)", key, value))
		}
	}
	check("ticket_reads", c.checkTicketReads())
	check("agent_plugins", checkAgentPlugins(c.AgentPlugins))
	check("space_docs_folder", checkSpaceDocsFolder(c.SpaceDocsFolder))
	check("space_local_files", checkSpaceLocalFiles(c.SpaceLocalFiles))
	check("brief_ref", checkTemplate("brief_ref", c.BriefRef, 200, "key", "brief"))
	check("operations", c.checkOperations())
	check("dev_env", c.checkDevEnv())
	check("jira_workflow", c.JiraWorkflow.check())
	check("jira_fields", c.JiraFields.check())
	check("pr_announce", c.PRAnnounce.check())
	check("examples", c.Examples.check())
	check("slack", c.Slack.Check())
	check("texts", CheckTexts(c.Texts))
	for _, id := range slices.Sorted(maps.Keys(c.textFiles)) {
		if err := CheckTexts(map[string]string{id: c.textFiles[id]}); err != nil {
			problems = append(problems, fmt.Errorf("%s: %w", filepath.Join(c.ProfileAt, textsFolder, id+".md"), err))
		}
	}
	return problems
}

// checkTemplate checks a template setting of at most max bytes and the placeholders allowed.
func checkTemplate(key, tpl string, max int, allowed ...string) error {
	if len(tpl) > max {
		return fmt.Errorf("%s is %d bytes, more than %d", key, len(tpl), max)
	}
	if err := CheckText(tpl, allowed); err != nil {
		return fmt.Errorf("%s %q: %w", key, tpl, err)
	}
	return nil
}

// loginShells are the shells Workbench can run programs through: those that take -lc and -lic.
var loginShells = []string{"sh", "bash", "zsh", "ksh", "dash"}

// checkLoginShell checks login_shell: left out, or the absolute path of an executable file named as
// one of loginShells.
func checkLoginShell(shell string) error {
	if shell == "" {
		return nil
	}
	path := fsx.ExpandHome(shell)
	fi, err := os.Stat(path)
	switch {
	case !filepath.IsAbs(path):
		return fmt.Errorf("login_shell %q is not an absolute path, such as /bin/sh", shell)
	case err != nil:
		return fmt.Errorf("login_shell %q: %w", shell, err)
	case !fi.Mode().IsRegular() || fi.Mode().Perm()&0o111 == 0:
		return fmt.Errorf("login_shell %q is not an executable file", shell)
	case !slices.Contains(loginShells, filepath.Base(path)):
		return fmt.Errorf("login_shell %q is not one of %s: Workbench runs programs through the shell with -lc and -lic", shell, strings.Join(loginShells, ", "))
	}
	return nil
}

// usableShell reports whether shell can be the login shell, as checkLoginShell checks login_shell.
func usableShell(shell string) bool { return shell != "" && checkLoginShell(shell) == nil }

// ticketReadRe is a ticket tool command that only reads: words and options, nothing a shell would read.
var ticketReadRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._=-]*( -{0,2}[A-Za-z0-9][A-Za-z0-9._=-]*)*$`)

// The most ticket_reads holds, and the longest of its commands.
const (
	maxTicketReads = 16
	maxTicketRead  = 64
)

// checkTicketReads checks ticket_reads: maxTicketReads commands at most, each words and options, and
// a ticket tool to run them.
func (c *Config) checkTicketReads() error {
	if len(c.TicketReads) > maxTicketReads {
		return fmt.Errorf("ticket_reads holds %d commands, more than %d", len(c.TicketReads), maxTicketReads)
	}
	for _, read := range c.TicketReads {
		if len(read) > maxTicketRead || !ticketReadRe.MatchString(read) {
			return fmt.Errorf("ticket_reads %q is not a command of words and options, such as \"board --json\", of %d bytes at most", read, maxTicketRead)
		}
	}
	if len(c.TicketReads) > 0 && c.EffectiveTicketCLI() == "" {
		return errors.New("ticket_reads needs ticket_cli: set it, or leave ticket_reads out")
	}
	return nil
}

// agentPluginNameRe is a plugin agent_plugins names as installed: its name, or name@marketplace.
var agentPluginNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._-]*)?$`)

// AgentPluginPath reports whether an entry of agent_plugins names a plugin's folder rather than an
// installed plugin.
func AgentPluginPath(entry string) bool { return strings.ContainsAny(entry, "/~") }

// checkAgentPlugins checks agent_plugins: each entry once, an installed plugin's name or
// name@marketplace, or a plugin's folder as an absolute path (~ for the home folder). Whether a plugin
// is there is no problem of the setting: plugins come and go, and -check-config reports them.
func checkAgentPlugins(entries []string) error {
	var errs []error
	seen := map[string]bool{}
	for _, entry := range entries {
		switch {
		case strings.TrimSpace(entry) == "":
			errs = append(errs, errors.New("agent_plugins holds an empty entry: name a plugin, name@marketplace, or a plugin's folder"))
		case seen[entry]:
			errs = append(errs, fmt.Errorf("agent_plugins names %q more than once", entry))
		case AgentPluginPath(entry) && !filepath.IsAbs(fsx.ExpandHome(entry)):
			errs = append(errs, fmt.Errorf("agent_plugins %q is not an absolute path (~ for the home folder)", entry))
		case !AgentPluginPath(entry) && !agentPluginNameRe.MatchString(entry):
			errs = append(errs, fmt.Errorf("agent_plugins %q is not a plugin's name, such as acme-observability or acme-observability@acme-plugins, nor a plugin's folder", entry))
		}
		seen[entry] = true
	}
	return errors.Join(errs...)
}

// spaceDocsFolderRe is a name space_docs_folder takes: one folder's.
var spaceDocsFolderRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// checkSpaceDocsFolder checks space_docs_folder: left out, or a folder's name.
func checkSpaceDocsFolder(name string) error {
	if name != "" && !spaceDocsFolderRe.MatchString(name) {
		return fmt.Errorf("space_docs_folder %q is not a folder's name such as ticket-docs (letters, digits, dots, dashes and underscores)", name)
	}
	return nil
}

// maxSpaceLocalFiles is the most space_local_files holds.
const maxSpaceLocalFiles = 32

// checkSpaceLocalFiles checks space_local_files: relative slash paths, none going up.
func checkSpaceLocalFiles(paths []string) error {
	if len(paths) > maxSpaceLocalFiles {
		return fmt.Errorf("space_local_files holds %d paths, more than %d", len(paths), maxSpaceLocalFiles)
	}
	for _, p := range paths {
		clean := strings.TrimSuffix(p, "/")
		if clean == "" || strings.HasPrefix(p, "/") || slices.Contains(strings.Split(clean, "/"), "..") || strings.ContainsAny(p, "\\\x00") {
			return fmt.Errorf("space_local_files %q is not a path in a repo, such as go.work, or a folder ending in /", p)
		}
	}
	return nil
}

// Save writes the state Workbench changes as it runs into the config file, key by key: listen,
// password, secret, projects, discover and hidden from memory, every other key as the file has it,
// with its value and in its order, so that a setting is never written where the file leaves it out,
// nor one the profile sets copied into it. A file gone, or one that no longer parses, is written
// whole (marshal), through write.
func (c *Config) Save() error {
	data, err := os.ReadFile(c.Path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err == nil {
		state, err := c.stateJSON()
		if err != nil {
			return err
		}
		if kept, err := setJSONKeys(data, StateKeys, state); err == nil {
			return c.write(kept)
		}
	}
	if data, err = c.marshal(); err != nil {
		return err
	}
	return c.write(data)
}

// stateJSON is the state save writes, by key.
func (c *Config) stateJSON() (map[string]json.RawMessage, error) {
	out := map[string]json.RawMessage{}
	for key, value := range map[string]any{"listen": c.Listen, "password": c.Password, "secret": c.Secret, "projects": c.Projects,
		"discover": c.Discover, "hidden": c.Hidden} {
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		out[key] = raw
	}
	return out, nil
}

// marshal is the config as its file keeps it written whole, the fields read under mu: the state, and
// the settings set in memory or by config.json, not those profile.json set.
func (c *Config) marshal() ([]byte, error) {
	c.mu.Lock()
	data, err := json.MarshalIndent(c, "", "  ")
	c.mu.Unlock()
	if err != nil {
		return nil, err
	}
	var profile []string
	for key, source := range c.Sources {
		if source == SourceProfile {
			profile = append(profile, key)
		}
	}
	if len(profile) == 0 {
		return data, nil
	}
	return setJSONKeys(data, profile, nil)
}

// write replaces the file with data through a temporary file in the same directory, so a crash or a
// concurrent reader never sees half of it.
func (c *Config) write(data []byte) error {
	dir := filepath.Dir(c.Path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, filepath.Base(c.Path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // fails harmlessly once renamed
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), c.Path)
}

// EffectiveAutoWalkthrough reports whether Workbench writes the walkthrough of a ticket come to await review
// itself: auto_walkthrough, true unless it is false.
func (c *Config) EffectiveAutoWalkthrough() bool {
	return c.AutoWalkthrough == nil || *c.AutoWalkthrough
}

// EffectiveAutoCloseOut reports whether the background refresh closes out the merged tickets Done in
// Jira: auto_close_out, true unless it is false.
func (c *Config) EffectiveAutoCloseOut() bool {
	return c.AutoCloseOut == nil || *c.AutoCloseOut
}

// freshRounds reports whether a ticket's review round starts a conversation of its own: fresh_rounds,
// false unless it is true.
func (c *Config) freshRounds() bool { return c.FreshRounds != nil && *c.FreshRounds }

// EffectiveWalkthroughCmd is what the walkthrough generator runs as claude: walkthrough_cmd, else claude.
func (c *Config) EffectiveWalkthroughCmd() []string {
	if len(c.WalkthroughCmd) == 0 {
		return []string{"claude"}
	}
	return append([]string{fsx.ExpandHome(c.WalkthroughCmd[0])}, c.WalkthroughCmd[1:]...)
}

// OrCmd is a configured argv prefix, its program's ~ expanded, else def.
func OrCmd(cmd, def []string) []string {
	if len(cmd) == 0 {
		return slices.Clone(def)
	}
	return append([]string{fsx.ExpandHome(cmd[0])}, cmd[1:]...)
}

// EffectiveAgentCmd is what the dashboard's agent runs as claude: agent_cmd, else claude.
func (c *Config) EffectiveAgentCmd() []string {
	if len(c.AgentCmd) == 0 {
		return []string{"claude"}
	}
	return append([]string{fsx.ExpandHome(c.AgentCmd[0])}, c.AgentCmd[1:]...)
}

func (c *Config) EffectiveMaxGopls() int {
	if c.MaxGopls > 0 {
		return c.MaxGopls
	}
	return defaultMaxGopls
}

func (c *Config) EffectiveTmuxSocket() string {
	return cmp.Or(c.TmuxSocket, c.socket, DefaultTmuxSocket)
}
func (c *Config) EffectiveTicketCwd() string {
	if v, ok := c.pluginString("ticket_cwd"); ok {
		return fsx.ExpandHome(v)
	}
	return fsx.ExpandHome(cmp.Or(c.TicketCwd, c.Defaults().TicketCwd, "~"))
}
func (c *Config) EffectiveSpacesDir() string {
	if v, ok := c.pluginString("spaces_dir"); ok {
		return fsx.ExpandHome(v)
	}
	return dataPath(cmp.Or(c.SpacesDir, c.Defaults().SpacesDir), "spaces")
}
func (c *Config) EffectiveTicketsDir() string {
	if v, ok := c.pluginString("tickets_dir"); ok {
		return fsx.ExpandHome(v)
	}
	return dataPath(cmp.Or(c.TicketsDir, c.Defaults().TicketsDir), "tickets")
}

// EffectiveTicketCLI is the ticket tool's path: ticket_cli, else the installed ticket plugin's tool
// (ticketCLI); "" for none.
func (c *Config) EffectiveTicketCLI() string {
	cli, _ := c.ticketCLI()
	return cli
}
func (c *Config) EffectiveTwgCLI() string { return fsx.ExpandHome(cmp.Or(c.TwgCLI, defaultTwgCLI)) }
func (c *Config) EffectiveDocsDir() string {
	if v, ok := c.pluginString("docs_dir"); ok {
		return fsx.ExpandHome(v)
	}
	return dataPath(cmp.Or(c.DocsDir, c.Defaults().DocsPath), "docs")
}
func (c *Config) EffectiveJiraTodoJQL() string {
	return cmp.Or(c.JiraTodoJQL, todoJQL(c.EffectiveJiraWorkflow().Merged))
}

// todoJQL is the To Do lane's query: the user's issues not done, without those in the merged status
// when the workflow has one, the most pressing first.
func todoJQL(merged string) string {
	q := "assignee = currentUser() AND statusCategory != Done"
	if merged != "" {
		q += " AND status NOT IN (" + strconv.Quote(merged) + ")"
	}
	return q + " ORDER BY priority DESC, updated DESC"
}

// dataPath is a folder setting's path, ~ expanded; "" is name in Workbench's data folder.
func dataPath(path, name string) string {
	if path != "" {
		return fsx.ExpandHome(path)
	}
	return filepath.Join(DataDir(), name)
}

// DataDir is Workbench's data folder: $XDG_DATA_HOME/workbench, else ~/.local/share/workbench.
func DataDir() string {
	if dir := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(dir) {
		return filepath.Join(dir, "workbench")
	}
	return filepath.Join(os.Getenv("HOME"), ".local", "share", "workbench")
}

// EffectiveClonesDir is the folder of the main clones, ~ expanded: clones_dir, else the built-in default, else the
// ticket plugin's src_dir (ticketpluginconfig.go); "" for none.
func (c *Config) EffectiveClonesDir() string {
	if v, ok := c.pluginString("clones_dir"); ok {
		return fsx.ExpandHome(v)
	}
	return fsx.ExpandHome(c.orSet("clones_dir", c.ClonesDir, c.Defaults().ClonesDir))
}

// EffectiveLoginShell is the shell programs run through: login_shell, else $SHELL when it is one checkLoginShell
// takes, else /bin/sh.
func (c *Config) EffectiveLoginShell() string {
	if shell := cmp.Or(c.LoginShell, c.Defaults().LoginShell); shell != "" {
		return fsx.ExpandHome(shell)
	}
	if shell := os.Getenv("SHELL"); usableShell(shell) {
		return shell
	}
	return "/bin/sh"
}

// ShellName is the login shell's name, its argv0 where it runs a script.
func (c *Config) ShellName() string { return filepath.Base(c.EffectiveLoginShell()) }

// LoginExec runs its arguments as a command in the login shell, as "$@".
func (c *Config) LoginExec() []string {
	return []string{c.EffectiveLoginShell(), "-lc", `exec "$@"`, c.ShellName()}
}

// ToolName is the ticket tool's name, as its notices and the commands shown give it; "" for none.
func (c *Config) ToolName() string {
	if cli := c.EffectiveTicketCLI(); cli != "" {
		return filepath.Base(cli)
	}
	return ""
}

// EffectiveTicketReads are the ticket tool's commands the agents may run; none without a ticket tool.
func (c *Config) EffectiveTicketReads() []string {
	if c.EffectiveTicketCLI() == "" {
		return nil
	}
	if c.TicketReads != nil || c.sets("ticket_reads") {
		return slices.Clone(c.TicketReads)
	}
	return slices.Clone(c.Defaults().TicketReads)
}

// EffectiveSpaceDocsFolder is a ticket space's folder of the ticket's documents.
func (c *Config) EffectiveSpaceDocsFolder() string {
	if v, ok := c.pluginString("space_docs_folder"); ok {
		return v
	}
	return cmp.Or(c.SpaceDocsFolder, c.Defaults().SpaceDocsFolder, "ticket-docs")
}

// EffectiveSpaceLocalFiles are what a ticket space adds to its repos' worktrees: a path, or a folder and its
// contents for one ending in "/".
func (c *Config) EffectiveSpaceLocalFiles() []string {
	if c.SpaceLocalFiles != nil || c.sets("space_local_files") {
		return slices.Clone(c.SpaceLocalFiles)
	}
	if v, ok := c.pluginList("space_local_files"); ok {
		return v
	}
	return slices.Clone(c.Defaults().SpaceLocalFiles)
}

// EffectiveBriefRef is what `ticket start --jira` names no-ticket item key's brief by: brief_ref filled with the
// key and the brief's ~ path.
func (c *Config) EffectiveBriefRef(key string) string {
	tpl := cmp.Or(c.BriefRef, c.Defaults().BriefRef, "{brief}")
	return FillText(tpl, map[string]string{"key": key, "brief": fsx.TildePath(c.briefPath(key))})
}

// briefPath is a no-ticket item's brief, in the docs folder.
func (c *Config) briefPath(key string) string {
	return filepath.Join(c.EffectiveDocsDir(), key+"-brief.md")
}

// EffectiveArtifactDirs are the folders whose QA captures the Artifacts tab lists, in order, after a ticket's
// space's (captureDirs): artifact_dirs, each with ~ expanded and cleaned, its symlinks left as they
// are, relative ones and repeats dropped, maxArtifactDirs at most; else the temp directory, /tmp, its
// link resolved, so that its captures' paths are those the system names (macOS's /private/tmp).
// ~/Downloads, which macOS guards with a prompt every build must be allowed through again, is read
// only when artifact_dirs names it.
func (c *Config) EffectiveArtifactDirs() []string {
	dirs := c.ArtifactDirs
	if len(dirs) == 0 {
		dir, err := filepath.EvalSymlinks(DefaultArtifactDir)
		if err != nil {
			dir = DefaultArtifactDir
		}
		return []string{dir}
	}
	out := []string{}
	for _, dir := range dirs {
		dir = filepath.Clean(fsx.ExpandHome(dir))
		if !filepath.IsAbs(dir) || slices.Contains(out, dir) {
			continue
		}
		out = append(out, dir)
		if len(out) == maxArtifactDirs {
			break
		}
	}
	return out
}
func (c *Config) EffectiveClaudeSessionsDir() string {
	return fsx.ExpandHome(cmp.Or(c.ClaudeSessionsDir, defaultClaudeSessionsDir))
}
func (c *Config) EffectiveClaudeProjectsDir() string {
	return fsx.ExpandHome(cmp.Or(c.ClaudeProjectsDir, defaultClaudeProjectsDir))
}

// EffectiveClaudeConfigDir is Claude Code's config folder, claude_config_dir with ~ expanded, else .claude in
// home, the home folder of the agents' environment ("" for this process's).
func (c *Config) EffectiveClaudeConfigDir(home string) string {
	if c.ClaudeConfigDir != "" {
		return filepath.Clean(fsx.ExpandHome(c.ClaudeConfigDir))
	}
	return filepath.Join(cmp.Or(home, os.Getenv("HOME")), ".claude")
}

// SettleTmuxSocket picks the terminals' tmux socket as Workbench starts, and logs which and why:
// tmux_socket when set; else legacyNameTmuxSocket while a server still answers there, or may, as
// asking it failed, so that the terminals running in it keep working; else DefaultTmuxSocket, which
// takes over at the first start that finds no server on the old socket. probe tells whether a tmux
// server answers on a socket (TmuxServerAnswers).
func (c *Config) SettleTmuxSocket(probe func(socket string) (bool, error)) {
	why := "tmux_socket in the config"
	if c.TmuxSocket == "" {
		switch live, err := probe(legacyNameTmuxSocket); {
		case err != nil:
			c.socket, why = legacyNameTmuxSocket, "the socket of before the rename to Workbench is kept, as asking whether a tmux server answers there failed: "+err.Error()
		case live:
			c.socket, why = legacyNameTmuxSocket, "a tmux server still answers on the socket of before the rename to Workbench; "+DefaultTmuxSocket+" takes over at the first start without one"
		default:
			c.socket, why = DefaultTmuxSocket, "no tmux server answers on the socket of before the rename to Workbench ("+legacyNameTmuxSocket+")"
		}
	}
	slog.Info("tmux socket", "socket", c.EffectiveTmuxSocket(), "why", why)
}

// EffectiveRefreshEvery is the interval of the dashboard's background refresh, 0 for none. LoadConfig refuses
// a value parseRefreshEvery does not take; here it means none too.
func (c *Config) EffectiveRefreshEvery() time.Duration {
	d, _ := parseRefreshEvery(c.RefreshEvery)
	return d
}

// parseRefreshEvery reads refresh_every: a Go duration of at least minRefreshEvery, or a zero one
// ("0") or nothing for no background refresh.
func parseRefreshEvery(s string) (time.Duration, error) {
	if s == "" {
		return 0, nil
	}
	d, err := time.ParseDuration(s)
	switch {
	case err != nil:
		return 0, fmt.Errorf(`refresh_every %q is not a duration such as "30m"; "0" turns the background refresh off`, s)
	case d != 0 && d < minRefreshEvery:
		return 0, fmt.Errorf(`refresh_every %q is shorter than %dm; "0" turns the background refresh off`, s, minRefreshEvery/time.Minute)
	}
	return d, nil
}

// EffectiveJiraTeam is the team a start and Assign to me give an issue, "" for none. LoadConfig refuses a value
// parseJiraTeam does not take; here it means none too.
func (c *Config) EffectiveJiraTeam() string {
	team, _ := parseJiraTeam(c.JiraTeam)
	return team
}

// checkJiraTeam checks jira_team: a team parseJiraTeam takes, and the Jira field it goes in.
func (c *Config) checkJiraTeam() error {
	team, err := parseJiraTeam(c.JiraTeam)
	if err == nil && team != "" && c.EffectiveJiraFields().Team == "" {
		err = errors.New("jira_team needs jira_fields.team, the Team field's ID such as customfield_12345: set it, or leave jira_team out")
	}
	return err
}

// TeamRe matches an Atlassian team: its ID, a UUID, or its ARI.
var TeamRe = regexp.MustCompile(`^(ari:cloud:identity::team/)?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// parseJiraTeam reads jira_team: a team's ID or ARI, as twg jira workitem update --team takes it, or
// nothing to leave the teams of the issues started alone. twg's "none", which clears a team, and a
// team's name are refused.
func parseJiraTeam(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s != "" && !TeamRe.MatchString(s) {
		return "", fmt.Errorf(`jira_team %q is not a team ID (a UUID) or team ARI (ari:cloud:identity::team/<ID>); leave it out to keep the teams of the issues started`, s)
	}
	return s, nil
}

// JiraRESTConfig is jira_rest: the Jira Cloud site whose REST API a start moves issues onto their
// board through itself, the account of the classic API token it signs in with, and where the token
// comes from: a macOS Keychain item, or a command that prints it (docs/guide/setup.md › Jira writes).
type JiraRESTConfig struct {
	Site         string   `json:"site"`                    // the site's host name, e.g. example.atlassian.net
	Email        string   `json:"email"`                   // the email of the Atlassian account the token belongs to
	Keychain     string   `json:"keychain,omitempty"`      // the service name of the Keychain item holding the token, e.g. workbench-jira
	TokenCommand []string `json:"token_command,omitempty"` // or the argv that prints the token, {site} and {email} filled in
}

// The most a host name and an email address hold, and the token command's arguments.
const (
	maxHostName     = 253
	maxEmail        = 254
	maxTokenCommand = 16
)

// hostLabel is a label of a host name: letters, digits and hyphens inside.
const hostLabel = `[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?`

var (
	// siteRe matches jira_rest.site: a host name of two labels or more, and nothing else.
	siteRe = regexp.MustCompile(`^` + hostLabel + `(?:\.` + hostLabel + `)+$`)
	// emailRe matches jira_rest.email: a plain address at a host name, without quotes or spaces, nor a
	// colon, which would end the user name of Basic auth.
	emailRe = regexp.MustCompile(`^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]+@` + hostLabel + `(?:\.` + hostLabel + `)+$`)
	// keychainRe matches jira_rest.keychain: a Keychain item's service name.
	keychainRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
)

// EffectiveJiraREST is jira_rest, nil when it is left out. LoadConfig refuses one checkJiraREST does not take;
// here it is left out too.
func (c *Config) EffectiveJiraREST() *JiraRESTConfig {
	if checkJiraREST(c.JiraREST) != nil {
		return nil
	}
	return c.JiraREST
}

// checkJiraREST checks jira_rest: left out, or a site's host name, an email address, and either a
// Keychain item's service name or a command to run for the token.
func checkJiraREST(r *JiraRESTConfig) error {
	switch {
	case r == nil:
		return nil
	case len(r.Site) > maxHostName || !siteRe.MatchString(r.Site):
		return fmt.Errorf("jira_rest.site %q is not a host name such as example.atlassian.net, without https:// or a path", r.Site)
	case len(r.Email) > maxEmail || !emailRe.MatchString(r.Email):
		return fmt.Errorf("jira_rest.email %q is not an email address such as you@example.com, the Atlassian account of the API token", r.Email)
	case len(r.TokenCommand) > 0 && r.Keychain != "":
		return errors.New("jira_rest sets both keychain and token_command: the token comes from one of them")
	case len(r.TokenCommand) > 0:
		return checkTokenCommand(r.TokenCommand)
	case !keychainRe.MatchString(r.Keychain):
		return fmt.Errorf("jira_rest.keychain %q is not a Keychain item's service name such as workbench-jira (letters, digits, dots, dashes and underscores); or set jira_rest.token_command", r.Keychain)
	}
	return nil
}

// checkTokenCommand checks jira_rest.token_command: a program and its arguments, maxTokenCommand at
// most, each a template of {site} and {email}.
func checkTokenCommand(argv []string) error {
	if len(argv) > maxTokenCommand || argv[0] == "" {
		return fmt.Errorf("jira_rest.token_command is not a program and at most %d arguments", maxTokenCommand-1)
	}
	for _, arg := range argv {
		if err := CheckText(arg, []string{"site", "email"}); err != nil {
			return fmt.Errorf("jira_rest.token_command %q: %w", arg, err)
		}
	}
	return nil
}

// EffectiveTokenCommand is the argv that prints jira_rest's token, its placeholders filled; nil for the
// Keychain.
func (r *JiraRESTConfig) EffectiveTokenCommand() []string {
	if r == nil || len(r.TokenCommand) == 0 {
		return nil
	}
	vars := map[string]string{"site": r.Site, "email": r.Email}
	out := make([]string, len(r.TokenCommand))
	for i, arg := range r.TokenCommand {
		out[i] = FillText(arg, vars)
	}
	out[0] = fsx.ExpandHome(out[0])
	return out
}

// EffectiveGranularRepos are the repos whose row in Pull in latest main starts on merging origin/main in rather than
// rebasing onto it, in lower case: granular_repos, else the built-in default, else the ticket plugin's repos marked
// granular. LoadConfig refuses a
// value parseRepoNames does not take; here it means the default.
func (c *Config) EffectiveGranularRepos() []string {
	if c.GranularRepos != nil || c.sets("granular_repos") {
		if repos, err := parseRepoNames(c.GranularRepos); err == nil {
			return repos
		}
	}
	if v, ok := c.pluginList("granular_repos"); ok {
		return v
	}
	return append([]string{}, c.Defaults().GranularList...)
}

// repoNameRe is a repo's name as GitHub allows one, the REPO of OWNER/REPO.
var repoNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)

// parseRepoNames reads granular_repos: repos as GitHub names them, OWNER/REPO's REPO, kept in lower
// case and once each, as GitHub's names ignore case; none is every repo rebasing.
func parseRepoNames(names []string) ([]string, error) {
	return parseRepoList("granular_repos", names)
}

// parseRepoList reads a setting that names repos, as parseRepoNames does.
func parseRepoList(key string, names []string) ([]string, error) {
	repos := []string{}
	for _, name := range names {
		if !repoNameRe.MatchString(name) || name == "." || name == ".." {
			return nil, fmt.Errorf("%s %q is not a repo's name such as api (letters, digits, dots, dashes and underscores)", key, name)
		}
		if name = strings.ToLower(name); !slices.Contains(repos, name) {
			repos = append(repos, name)
		}
	}
	return repos, nil
}

// EffectiveReviewOrgs are the orgs the Board's Review mode searches, review_orgs, once each; none for the ledger's.
// LoadConfig refuses a value parseReviewOrgs does not take; here it means none.
func (c *Config) EffectiveReviewOrgs() []string {
	orgs, err := parseReviewOrgs(c.ReviewOrgs)
	if err != nil {
		return nil
	}
	return orgs
}

// githubLoginRe is an account's or an org's login as GitHub allows one.
var githubLoginRe = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$`)

// reviewOrgsMax is how many orgs review_orgs may name: each is a qualifier of one search.
const reviewOrgsMax = 20

// parseReviewOrgs reads review_orgs: GitHub logins, kept once each ignoring case, as GitHub's do.
func parseReviewOrgs(orgs []string) ([]string, error) {
	if len(orgs) > reviewOrgsMax {
		return nil, fmt.Errorf("review_orgs names %d orgs, more than %d", len(orgs), reviewOrgsMax)
	}
	out := []string{}
	for _, o := range orgs {
		if !githubLoginRe.MatchString(o) || strings.Contains(o, "--") {
			return nil, fmt.Errorf("review_orgs %q is not a GitHub org's login such as acme (letters, digits and single dashes)", o)
		}
		if !slices.ContainsFunc(out, func(x string) bool { return strings.EqualFold(x, o) }) {
			out = append(out, o)
		}
	}
	return out, nil
}

// ReviewTeam is a team of review_teams: its key as written, the Jira team's ID (ReviewsTeamID) when
// the key is one, and the GitHub logins whose PRs are its, once each ignoring case.
type ReviewTeam struct {
	Key    string
	ID     string
	Logins []string
}

// The most teams review_teams names, and logins a team lists; a team's name.
const (
	reviewTeamsMax      = 50
	reviewTeamLoginsMax = 200
	reviewTeamNameMax   = 100
)

// EffectiveReviewTeams are review_teams' teams, by key; none for a value LoadConfig refuses.
func (c *Config) EffectiveReviewTeams() []ReviewTeam {
	teams, err := parseReviewTeams(c.ReviewTeams)
	if err != nil {
		return nil
	}
	return teams
}

// parseReviewTeams reads review_teams: each team a Jira team's ID or ARI, as jira_team takes one, or
// a name of one line, and GitHub logins. A login may be of several teams.
func parseReviewTeams(teams map[string][]string) ([]ReviewTeam, error) {
	if len(teams) > reviewTeamsMax {
		return nil, fmt.Errorf("review_teams names %d teams, more than %d", len(teams), reviewTeamsMax)
	}
	out := []ReviewTeam{}
	for _, key := range slices.Sorted(maps.Keys(teams)) {
		name := strings.TrimSpace(key)
		if name == "" || len(name) > reviewTeamNameMax || strings.ContainsAny(name, "\r\n") {
			return nil, fmt.Errorf("review_teams %q is not a team: a Jira team's ID or ARI, or a name of one line, %d characters at most", key, reviewTeamNameMax)
		}
		t := ReviewTeam{Key: name, Logins: []string{}}
		if TeamRe.MatchString(name) {
			t.ID = ReviewsTeamID(name)
		}
		logins := teams[key]
		if len(logins) > reviewTeamLoginsMax {
			return nil, fmt.Errorf("review_teams %q lists %d logins, more than %d", key, len(logins), reviewTeamLoginsMax)
		}
		for _, l := range logins {
			if !githubLoginRe.MatchString(l) || strings.Contains(l, "--") {
				return nil, fmt.Errorf("review_teams %q: %q is not a GitHub login such as octocat (letters, digits and single dashes)", key, l)
			}
			if !slices.ContainsFunc(t.Logins, func(x string) bool { return strings.EqualFold(x, l) }) {
				t.Logins = append(t.Logins, l)
			}
		}
		out = append(out, t)
	}
	return out, nil
}

// EffectiveWalkthroughTimeout is how long generating a walkthrough may take. LoadConfig refuses a value
// ParseWalkthroughTimeout does not take; here it means the default.
func (c *Config) EffectiveWalkthroughTimeout() time.Duration {
	d, err := ParseWalkthroughTimeout(c.WalkthroughTimeout)
	if err != nil {
		return defaultWalkthroughTimeout
	}
	return d
}

// ParseWalkthroughTimeout reads walkthrough_timeout: a Go duration from minWalkthroughTimeout to
// maxWalkthroughTimeout, or nothing for defaultWalkthroughTimeout.
func ParseWalkthroughTimeout(s string) (time.Duration, error) {
	if s == "" {
		return defaultWalkthroughTimeout, nil
	}
	d, err := time.ParseDuration(s)
	switch {
	case err != nil:
		return 0, fmt.Errorf(`walkthrough_timeout %q is not a duration such as "30m"`, s)
	case d < minWalkthroughTimeout || d > maxWalkthroughTimeout:
		return 0, fmt.Errorf("walkthrough_timeout %q is not between %dm and %dm", s, minWalkthroughTimeout/time.Minute, maxWalkthroughTimeout/time.Minute)
	}
	return d, nil
}

// watchPRFeedback is how often the PR feedback watch reads the tickets in review; 0 when it is off.
// LoadConfig refuses a value ParseWatchPRFeedback does not take; here it means off.
func (c *Config) EffectiveWatchPRFeedback() time.Duration {
	d, _ := ParseWatchPRFeedback(c.WatchPRFeedback)
	return d
}

// ParseWatchPRFeedback reads watch_pr_feedback: a Go duration from minWatchPRFeedback to
// maxWatchPRFeedback, or nothing for off (0).
func ParseWatchPRFeedback(s string) (time.Duration, error) {
	if s == "" {
		return 0, nil
	}
	d, err := time.ParseDuration(s)
	switch {
	case err != nil:
		return 0, fmt.Errorf(`watch_pr_feedback %q is not a duration such as "15m"`, s)
	case d < minWatchPRFeedback || d > maxWatchPRFeedback:
		return 0, fmt.Errorf("watch_pr_feedback %q is not between %dm and %dh", s, minWatchPRFeedback/time.Minute, maxWatchPRFeedback/time.Hour)
	}
	return d, nil
}

// dayStartRe is a day_start value: a time of day on the 24-hour clock, HH:MM.
var dayStartRe = regexp.MustCompile(`^([01][0-9]|2[0-3]):([0-5][0-9])$`)

// dayStartKey is day_start's key in the config file.
const dayStartKey = "day_start"

// dayStart is how long after midnight the user's day begins, as the wall clock reads it, read anew
// on each call as SetDayStart may change it. LoadConfig refuses a value ParseDayStart does not take;
// here it means the default.
func (c *Config) EffectiveDayStart() time.Duration {
	c.mu.Lock()
	value := c.DayStart
	c.mu.Unlock()
	d, err := ParseDayStart(value)
	if err != nil {
		d, _ = ParseDayStart(defaultDayStart)
	}
	return d
}

// SetDayStart makes day_start value, one ParseDayStart takes.
func (c *Config) SetDayStart(value string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.DayStart = value
}

// WriteDayStart writes day_start value, one ParseDayStart takes, into the config file as it is on
// disk, read anew, and leaves the config's own value to SetDayStart. Only day_start changes ("" takes
// it out), so a hand edit not loaded yet and a key Workbench does not know stay, in their order. A
// file gone is written whole, as save writes it; one that no longer parses is left as it is.
func (c *Config) WriteDayStart(value string) error {
	data, err := os.ReadFile(c.Path)
	if errors.Is(err, fs.ErrNotExist) {
		data, err = c.marshal()
	}
	if err != nil {
		return err
	}
	if data, err = setJSONKey(data, dayStartKey, value); err != nil {
		return fmt.Errorf("%s does not parse, so it is left as it is: %w", c.Path, err)
	}
	return c.write(data)
}

// setJSONKey is the JSON object data with its key set to the string value, as setJSONKeys sets it;
// "" takes the key out.
func setJSONKey(data []byte, key, value string) ([]byte, error) {
	values := map[string]json.RawMessage{}
	if value != "" {
		values[key], _ = json.Marshal(value)
	}
	return setJSONKeys(data, []string{key}, values)
}

// setJSONKeys is the JSON object data with each of keys set to its value in values, or taken out when
// values has none, every other key with its value as data writes it and in its order, a key data
// lacks going last, in the order of keys. A key is matched as the config reads it (settingKey, which
// ignores case): set, it takes the place of the first key data spells the setting with, any other
// spelling taken out, so that no setting is ever written twice. It is indented as save indents the
// config.
func setJSONKeys(data []byte, keys []string, values map[string]json.RawMessage) ([]byte, error) {
	members, err := jsonMembers(data)
	if err != nil {
		return nil, err
	}
	var names []string
	have := map[string]json.RawMessage{}
	for _, m := range members {
		if _, twice := have[m.name]; !twice {
			names = append(names, m.name)
		}
		have[m.name] = m.value // of a key written twice the last counts, as when the config loads
	}
	for _, key := range keys {
		setting := settingKey(key)
		same := func(name string) bool { return settingKey(name) == setting }
		at := slices.IndexFunc(names, same)
		names = slices.DeleteFunc(names, same)
		value, ok := values[key]
		if !ok {
			continue
		}
		if at < 0 {
			at = len(names)
		}
		names = slices.Insert(names, at, key)
		have[key] = value
	}
	var obj bytes.Buffer
	obj.WriteByte('{')
	for i, name := range names {
		if i > 0 {
			obj.WriteByte(',')
		}
		quoted, _ := json.Marshal(name)
		obj.Write(quoted)
		obj.WriteByte(':')
		obj.Write(have[name])
	}
	obj.WriteByte('}')
	var out bytes.Buffer
	if err := json.Indent(&out, obj.Bytes(), "", "  "); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// DayStartText is day_start as HH:MM, the default filled in.
func (c *Config) DayStartText() string { return DayClock(c.EffectiveDayStart()) }

// DayClock is a time of day, given as how long after midnight it comes, as HH:MM.
func DayClock(d time.Duration) string {
	return fmt.Sprintf("%02d:%02d", int(d/time.Hour), int(d%time.Hour/time.Minute))
}

// ParseDayStart reads day_start: a time from 00:00 to 11:59, or nothing for defaultDayStart.
func ParseDayStart(s string) (time.Duration, error) {
	m := dayStartRe.FindStringSubmatch(cmp.Or(s, defaultDayStart))
	if m == nil {
		return 0, fmt.Errorf(`day_start %q is not a time such as "08:00"`, s)
	}
	hour, _ := strconv.Atoi(m[1])
	minute, _ := strconv.Atoi(m[2])
	if hour >= maxDayStartHour {
		return 0, fmt.Errorf("day_start %q is not between 00:00 and %02d:59: a day begins before noon", s, maxDayStartHour-1)
	}
	return time.Duration(hour)*time.Hour + time.Duration(minute)*time.Minute, nil
}

// tidyModelRe is a model id claude's --model takes, as the Agent tab's pickers check one.
var tidyModelRe = regexp.MustCompile(`^[A-Za-z0-9._\[\]-]{1,64}$`)

// EffectiveTaskModel is the model a typed task is tidied with: task_model, else Haiku 5.5. LoadConfig refuses
// a value checkTaskModel does not take.
func (c *Config) EffectiveTaskModel() string { return cmp.Or(c.TaskModel, DefaultTaskModel) }

// checkTaskModel checks task_model: a model id that never reads as an option, or nothing.
func checkTaskModel(s string) error {
	if s != "" && (!tidyModelRe.MatchString(s) || strings.HasPrefix(s, "-")) {
		return fmt.Errorf("task_model %q is not a model id such as %s", s, DefaultTaskModel)
	}
	return nil
}

// BoardColumn is a ticket's board column: its status's (TicketColumn), but staging for a merged one
// whose issue Jira had in the workflow's staged status as the board last read it: the ledger's
// jira_sync, or what a move read since (WithReads).
func BoardColumn(t ledger.LedgerTicket, w Workflow) string {
	if t.Status == keyspkg.StatusMerged && t.JiraSync != nil && w.isStaged(t.JiraSync.Status) {
		return ledger.ColumnStaging
	}
	return ledger.TicketColumn(t.Status)
}

// CheckRemoteControl checks remote_control: left out, or an absolute dir, a name claude.ai/code can
// show, and at most MaxRemoteArgs arguments, none of which is the name or the reattaching flags,
// which a restart would make start the wrong session.
func CheckRemoteControl(r *RemoteControlConfig) error {
	if r == nil {
		return nil
	}
	var problems []error
	if r.Dir != "" && !filepath.IsAbs(fsx.ExpandHome(r.Dir)) {
		problems = append(problems, fmt.Errorf("remote_control.dir %q is not an absolute path (~ for the home folder)", r.Dir))
	}
	if r.Name != "" && !remoteNameRe.MatchString(r.Name) {
		problems = append(problems, fmt.Errorf("remote_control.name %q is not 1 to 64 letters, digits, spaces, dots, dashes and underscores", r.Name))
	}
	if len(r.Args) > MaxRemoteArgs {
		problems = append(problems, fmt.Errorf("remote_control.args has %d arguments, at most %d", len(r.Args), MaxRemoteArgs))
	}
	for _, a := range r.Args {
		flag, _, _ := strings.Cut(a, "=")
		if slices.Contains([]string{"--name", "-c", "--continue", "--session-id"}, flag) {
			problems = append(problems, fmt.Errorf("remote_control.args has %s: set remote_control.name for the name; a restart starts a new session", flag))
		}
		if strings.ContainsFunc(a, unicode.IsControl) {
			problems = append(problems, fmt.Errorf("remote_control.args %q has a control character", a))
		}
	}
	return errors.Join(problems...)
}

// isUTF8Locale reports whether name is language[_territory].UTF-8 (or .utf8) and installed.
func isUTF8Locale(name string, localeDirs []string) bool {
	lang, codeset, ok := strings.Cut(name, ".")
	codeset, _, _ = strings.Cut(codeset, "@")
	isUTF8 := strings.EqualFold(codeset, "UTF-8") || strings.EqualFold(codeset, "utf8")
	if !ok || lang == "" || !isUTF8 || strings.ContainsRune(name, '/') {
		return false
	}
	for _, d := range localeDirs {
		if fi, err := os.Stat(filepath.Join(d, name)); err == nil && fi.IsDir() {
			return true
		}
	}
	return false
}

// JiraMismatch says where Jira and the board disagree, by the rules of `ticket board`. A merged or
// done ticket is in step with an issue Jira has done, in the workflow's merged status or past it
// (inStep).
func JiraMismatch(t ledger.LedgerTicket, w Workflow) string {
	j := t.JiraSync
	if j == nil {
		return ""
	}
	finished := ledger.TicketColumn(t.Status) == "done"
	switch {
	case j.Category == "done" && !finished:
		on := ""
		if j.Resolved != "" {
			on = " on " + j.Resolved
		}
		return fmt.Sprintf("Jira %s%s, board says %s", j.Status, on, t.Status)
	case finished && j.Category != "done" && !w.inStep(j.Status, j.Category):
		return fmt.Sprintf("board %s, Jira still %s", t.Status, j.Status)
	case (t.Status == keyspkg.StatusTodo || t.Status == keyspkg.StatusParked) && j.Category == "indeterminate":
		return "board " + t.Status + ", Jira " + j.Status
	}
	return ""
}

// PickUTF8Locale chooses LANG: the first of LC_ALL, LC_CTYPE and LANG that names an installed
// UTF-8 locale, else en_US.UTF-8. macOS terminals export the bare codeset LC_CTYPE=UTF-8, which
// as LANG makes setlocale fall back to C, and a shell then draws an emoji as raw bytes.
func PickUTF8Locale(getenv func(string) string, localeDirs []string) string {
	for _, k := range []string{"LC_ALL", "LC_CTYPE", "LANG"} {
		if v := getenv(k); isUTF8Locale(v, localeDirs) {
			return v
		}
	}
	return "en_US.UTF-8"
}

// PrependPath puts dir first in a PATH list, dropping its other occurrences.
func PrependPath(dir, path string) string {
	parts := slices.DeleteFunc(filepath.SplitList(path), func(p string) bool { return p == dir || p == "" })
	return strings.Join(append([]string{dir}, parts...), string(filepath.ListSeparator))
}

// ReviewPRLines are a review space's pull requests as the reviewer's message names them.
func ReviewPRLines(prs []AskspaceReviewPR) []reviewPRLine {
	out := make([]reviewPRLine, len(prs))
	for i, pr := range prs {
		repo := pr.Repo[strings.LastIndexByte(pr.Repo, '/')+1:]
		out[i] = reviewPRLine{url: pr.URL, ref: repo + "#" + strconv.Itoa(pr.Number), title: pr.Title, dir: pr.Dir, base: pr.Base, fork: pr.Fork}
	}
	return out
}

// ReviewsTeamID is a team's ID as the answer compares teams: without the ARI's prefix, in lower case.
func ReviewsTeamID(id string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(id), reviewsTeamARI))
}

func (c *Config) BaseURL() string {
	if c.PublicURL != "" {
		return strings.TrimRight(c.PublicURL, "/")
	}
	host, port, found := strings.Cut(c.Listen, ":")
	if !found {
		return "http://" + c.Listen
	}
	if host == "" || host == "0.0.0.0" {
		if h, err := os.Hostname(); err == nil {
			host = h
		}
	}
	return "http://" + host + ":" + port
}

// ClaudeCommand is the pane command running claude, before claude's arguments: ClaudeScript in an
// interactive login shell.
func (c *Config) ClaudeCommand() []string {
	return []string{c.EffectiveLoginShell(), "-lic", ClaudeScript, "claude"}
}

// CLIEnvironment is the environment of the programs run through the login shell: the terminals'
// curated environment (TmuxEnvironment, SHELL the login shell where getenv names none) with ~/go/bin
// on PATH, where programs built with go install live, which a login shell's files need not add. It never
// holds the CLAUDE_CODE_SESSION_ID of a Claude session Workbench was started from, which the ticket
// tool's start, session and ticket-check take for the session to register: Workbench passes --session
// where it means to register one.
func (c *Config) CLIEnvironment(getenv func(string) string) []string {
	env := c.TmuxEnvironment(getenv, SystemLocaleDirs)
	home := textx.EnvValue(env, "HOME")
	if home == "" {
		return env
	}
	gobin := filepath.Join(home, "go", "bin")
	for i, kv := range env {
		if path, ok := strings.CutPrefix(kv, "PATH="); ok && !slices.Contains(filepath.SplitList(path), gobin) {
			env[i] = kv + string(filepath.ListSeparator) + gobin
		}
	}
	return env
}

// codexCmd is what the agent runs as codex: codex_cmd, else codex.
func (c *Config) EffectiveCodexCmd() []string {
	if len(c.CodexCmd) == 0 {
		return []string{"codex"}
	}
	return append([]string{fsx.ExpandHome(c.CodexCmd[0])}, c.CodexCmd[1:]...)
}

// CodexCommand runs codex as ClaudeCommand runs claude.
func (c *Config) CodexCommand() []string {
	return []string{c.EffectiveLoginShell(), "-lic", "exec codex"}
}

// EffectiveRemoteControl is remote_control, nil when it is left out or CheckRemoteControl refuses it.
func (c *Config) EffectiveRemoteControl() *RemoteControlConfig {
	if CheckRemoteControl(c.RemoteControl) != nil {
		return nil
	}
	return c.RemoteControl
}

// ReviewPRsMessage is what the reviewer of the review space at space is told, ticket key's pull
// requests prs (title the space's): the review_prs operation's message (operations.go's reviewPRs).
func (c *Config) ReviewPRsMessage(key, space, title string, prs []AskspaceReviewPR) (string, error) {
	return c.reviewPRs(KeyOf(key), space, title, ReviewPRLines(prs))
}

// SubmitPrompt tells a ticket's Claude session that its review hand-off was approved, all of it with
// nothing to add: the approve operation's message.
func (c *Config) SubmitPrompt(key string) (string, error) { return c.ApprovalMessage(key, 0, "", "") }

// TmuxEnvironment is the curated environment of every tmux process, so of the server and its
// panes: the user's identity, SHELL (the login shell where the user's is not set), PATH with
// ~/.local/bin first (where claude and codex live), a UTF-8 LANG, TMPDIR and the ssh agent. Nothing
// else leaks into terminals: not launchd's XPC_*, GIT_OPTIONAL_LOCKS or GOTOOLCHAIN, not TMUX*,
// ITERM_* or LC_TERMINAL*, nor a parent Claude Code's CLAUDECODE and CLAUDE_CODE_*.
func (c *Config) TmuxEnvironment(getenv func(string) string, localeDirs []string) []string {
	home, name := getenv("HOME"), getenv("USER")
	if home == "" || name == "" {
		if u, err := user.Current(); err == nil {
			home, name = cmp.Or(home, u.HomeDir), cmp.Or(name, u.Username)
		}
	}
	env := []string{
		"HOME=" + home,
		"USER=" + name,
		"LOGNAME=" + cmp.Or(getenv("LOGNAME"), name),
		"SHELL=" + cmp.Or(getenv("SHELL"), c.EffectiveLoginShell()),
		"PATH=" + PrependPath(filepath.Join(home, ".local", "bin"), cmp.Or(getenv("PATH"), "/usr/bin:/bin:/usr/sbin:/sbin")),
		"LANG=" + PickUTF8Locale(getenv, localeDirs),
		"COLORTERM=truecolor",
	}
	for _, k := range []string{"TMPDIR", "SSH_AUTH_SOCK"} {
		if v := getenv(k); v != "" {
			env = append(env, k+"="+v)
		}
	}
	return env
}

// AskspaceReviewPR is a pull request of a review space, as its marker's prs list it.
type AskspaceReviewPR struct {
	URL    string `json:"url"`
	Repo   string `json:"repo"` // as gh names it: OWNER/REPO, HOST/OWNER/REPO off github.com
	Number int    `json:"number"`
	Title  string `json:"title"`
	State  string `json:"state"`          // OPEN, CLOSED or MERGED, as gh read it last
	Base   string `json:"base"`           // its base branch as origin's ref, origin/<base branch>
	Fork   string `json:"fork,omitempty"` // the commit its changes are compared with, as a PR space's fork
	Dir    string `json:"dir"`            // its worktree's folder in the space, <repo>-<n>
	Head   string `json:"head"`           // the commit its worktree was put at last: its head as fetched then

	// Its author as gh read it last: the GitHub login, and the name on its profile, "" for none.
	// A space made before Workbench kept them lists the login the review list read (handleList).
	Author     string `json:"author,omitempty"`
	AuthorName string `json:"authorName,omitempty"`
}

// JiraGoal is a status of the workflow's path that a walk takes an issue forward to (WalkTo): its
// name, and the statuses it leaves as they are, the goal and those past it.
type JiraGoal struct {
	Name    string                           `json:"-"`
	Reached func(name, category string) bool `json:"-"`
}

// MergeNote is what the refresh keeps of a ticket in a lane Jira follows whose issue it is to take to
// the lane's status (ticketmerge.go), and when: that the user moved the ticket to the lane leaving
// Jira as it is, as the refresh then leaves it too; that Jira had the issue at that status, or past
// it, since the ticket got there (reached), so that the refresh leaves to Jira an issue moved back
// from there; else how many of its tries failed in a row, and why the last did.
type MergeNote struct {
	Leave   bool   `json:"leave,omitempty"`
	Reached bool   `json:"reached,omitempty"`
	Tries   int    `json:"tries,omitempty"`
	Error   string `json:"error,omitempty"`
	At      string `json:"at"`
}

// LeftAlone reports whether the refresh leaves a ticket's issue as it is: the user chose to, Jira had
// it at its lane's status since the ticket got there, or MaxAutoMergeTries of its tries failed in a
// row.
func (n MergeNote) LeftAlone() bool { return n.Leave || n.Reached || n.Tries >= MaxAutoMergeTries }

// RemoteControlConfig is remote_control: set, Workbench keeps `claude remote-control` running.
type RemoteControlConfig struct {
	Dir  string   `json:"dir,omitempty"`  // where it runs and its sessions work; "" is the home folder
	Name string   `json:"name,omitempty"` // the name claude.ai/code shows; "" is Workbench on <host>
	Args []string `json:"args,omitzero"`  // more arguments of claude remote-control, such as --permission-mode auto
}

// RemoteDir is where the server runs: remote_control.dir, ~ expanded, else the home folder.
func (r *RemoteControlConfig) RemoteDir() string {
	return fsx.ExpandHome(cmp.Or(r.Dir, "~"))
}

// RemoteName is the name claude.ai/code shows the server's sessions by.
func (r *RemoteControlConfig) RemoteName(host string) string {
	if r.Name != "" {
		return r.Name
	}
	host, _, _ = strings.Cut(host, ".")
	return strings.TrimSpace("Workbench " + host)
}

// ClaudeScript runs claude from an interactive login shell, which gives it the user's PATH and
// what the shell's files export, CLAUDE_CONFIG_DIR among them, but not what a parent Claude Code
// leaked. Its arguments arrive as "$@", never through the shell's parser.
const ClaudeScript = `unset CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_MESSAGING_SOCKET ` +
	`CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_SSE_PORT CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_EXECPATH ` +
	`CLAUDE_CODE_SESSION_ATTENDED CLAUDE_PID CLAUDE_EFFORT GIT_OPTIONAL_LOCKS; exec claude "$@"`

// defaultDiscover lists the globs whose matching directories become projects automatically,
// e.g. "~/src/*". Empty by default; set "discover" in the config file. The ticket workspaces in
// spaces_dir are discovered either way.
var defaultDiscover = []string{}

const MaxAutoMergeTries = 3 // refreshes in a row whose move of a merged ticket's issue may fail before the refresh leaves it alone

// MaxRemoteArgs bounds remote_control.args.
const MaxRemoteArgs = 16

// remoteNameRe matches remote_control.name: what claude.ai/code shows the session by.
var remoteNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$`)

const reviewsTeamARI = "ari:cloud:identity::team/"

// SystemLocaleDirs hold the installed locales: macOS and the BSDs, then glibc.
var SystemLocaleDirs = []string{"/usr/share/locale", "/usr/lib/locale"}

// TodoCachePath is ~/.cache/workbench/todo.json, or under $XDG_CACHE_HOME when that is set.
func TodoCachePath(getenv func(string) string) string {
	cache := cmp.Or(getenv("XDG_CACHE_HOME"), filepath.Join(getenv("HOME"), ".cache"))
	return filepath.Join(cache, "workbench", "todo.json")
}
