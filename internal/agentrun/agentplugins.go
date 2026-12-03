//go:build darwin || linux

package agentrun

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/terminal"
)

// What every claude turn with tools runs with: the Agent tab's (the board's, the Today page's, a
// workspace's, a question's, a task space's) and every walkthrough's; a briefing's answer, which has
// no tools, the task parser and codex run as they did. Each such turn runs claude with --restricted,
// which reads none of the user's, a project's or local settings files: no permission rule, hook,
// enabled plugin, project skill, project or user MCP server, nor the user's additionalDirectories,
// reaches it, and its file tools stay in its directory and its --add-dir folders. Its environment
// sets ENABLE_CLAUDEAI_MCP_SERVERS=false, which keeps the claude.ai connectors out (AgentTurnEnv),
// and the keys of the user's Claude Code settings that pick and tune the model, and grant nothing,
// reach it through a --settings file (AgentSettingsFile). While Jira or GitHub is on, it reads them
// through Workbench's gate as the board's turn does (AgentKitOf); a kind with no shell of its own gets
// the gate's reads with git, gh and the commands acceptEdits allows refused (AgentGateOnlyDenied).
//
// The plugins of agent_plugins load through --plugin-dir alone, each plugin's folder an --add-dir
// too, so that its skills read their own references. A turn resolves them anew (AgentPluginsOf): a
// name through <claude_config_dir>/plugins/installed_plugins.json, its user-scope install (name, or
// name@marketplace where marketplaces share a name), a folder as it is. One whose manifest,
// .claude-plugin/plugin.json, does not parse or has no name, or that has hooks or monitors, which
// would run in the agent's session outside its rules, is left out, as is one not installed, and a
// start logs it once. Of a plugin loaded, each MCP server it declares (.mcp.json, the manifest's
// mcpServers) gets the allow rule of all its tools (AgentMCPRule), and --strict-mcp-config, which
// would drop them, goes; each skill (SKILL.md in a folder of skills/ or of the manifest's skills) gets
// a Skill rule of each name it is invoked by, unless the model cannot invoke it, its frontmatter forks
// it, hooks it or does not parse as Claude Code splits it, it runs a shell command as it loads, its
// allowed-tools lets a tool do what the turn's own rules refuse, since under dontAsk a skill's grant
// needs no allow rule, or a command of the plugin of its name, which Claude Code runs in its place, is
// any of these (AgentKit.skillWhy). Commands and agents get no rule of their own. -check-config
// reports what each plugin comes to (agentPluginReport).

const (
	// agentManifest is a plugin's manifest, in its folder.
	agentManifest = ".claude-plugin/plugin.json"
	// AgentInstalled is Claude Code's list of the installed plugins, in its config folder.
	AgentInstalled = "plugins/installed_plugins.json"
	// AgentSettingsFolder holds the --settings files of the turns, in Workbench's data folder.
	AgentSettingsFolder = "claude-settings"
	// agentSettingsKeep is how long a --settings file no turn used stays.
	agentSettingsKeep = 24 * time.Hour
)

var (
	// agentForwarded are the keys of the user's Claude Code settings a restricted turn keeps: they pick
	// and tune the model, its effort and its thinking, and grant nothing.
	agentForwarded = []string{"model", "env", "modelSettings", "effortLevel", "maxEffortLevel", "alwaysThinkingEnabled"}
	// agentWithheldEnv are the variables of the user's settings' env a restricted turn never gets:
	// AgentConnectorsEnv, which Workbench sets, and those that would load plugins from folders beside
	// --plugin-dir or start Claude Code's background processes under a launcher, which Claude Code
	// itself keeps out of the personal settings it restricts.
	agentWithheldEnv = []string{AgentConnectorsEnv, "CLAUDE_CODE_PLUGIN_DIRS", "CLAUDE_CODE_PLUGIN_DIR_WATCH", "CLAUDE_CODE_PROCESS_WRAPPER"}
	// agentNameRe is a plugin's or a skill's name as a rule names it.
	agentNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	// agentRuleCharRe is a character Claude Code writes as _ in an MCP tool's name.
	agentRuleCharRe = regexp.MustCompile(`[^A-Za-z0-9_-]`)
	// agentFrontKeyRe is a top-level line of a frontmatter: a key, and what follows its colon.
	agentFrontKeyRe = regexp.MustCompile(`^([A-Za-z0-9_][A-Za-z0-9_.-]*):(?:[ \t]+(.*))?$`)

	// agentWarned are the warnings a start logged once.
	agentWarned sync.Map
)

// agentWarnOnce logs a warning once per start, by key.
func agentWarnOnce(key, msg string, args ...any) {
	if _, seen := agentWarned.LoadOrStore(key, true); !seen {
		slog.Warn(msg, args...)
	}
}

// ---- resolving the plugins

// claudeInstalled is installed_plugins.json as far as Workbench reads it: each plugin's installs by
// name@marketplace, each with its scope and folder.
type claudeInstalled struct {
	Plugins map[string][]struct {
		Scope       string `json:"scope"`
		InstallPath string `json:"installPath"`
	} `json:"plugins"`
}

// AgentPluginsOf resolves agent_plugins in claudeDir, Claude Code's config folder: the plugins a turn
// loads, in the setting's order, and those left out, each with why.
func AgentPluginsOf(cfg *configpkg.Config, claudeDir string) (plugins []AgentPlugin, left []agentLeft) {
	var installed *claudeInstalled
	var installedErr error
	file := filepath.Join(claudeDir, AgentInstalled)
	names, dirs := map[string]bool{}, map[string]bool{}
	for _, entry := range cfg.AgentPlugins {
		var dir string
		var err error
		switch {
		case configpkg.AgentPluginPath(entry):
			if dir = filepath.Clean(fsx.ExpandHome(entry)); !filepath.IsAbs(dir) {
				err = errors.New("it is not an absolute path")
			}
		default:
			if installed == nil && installedErr == nil {
				installed, installedErr = readClaudeInstalled(file)
			}
			if err = installedErr; err == nil {
				dir, err = installed.dirOf(entry, file)
			}
		}
		var p AgentPlugin
		if err == nil {
			p, err = ReadAgentPlugin(dir)
		}
		switch {
		case err != nil:
		case names[p.Name]:
			err = fmt.Errorf("another plugin of agent_plugins is named %s", p.Name)
		case dirs[p.Dir]:
			err = fmt.Errorf("another entry of agent_plugins names its folder %s", fsx.TildePath(p.Dir))
		}
		if err != nil {
			left = append(left, agentLeft{entry, err.Error()})
			continue
		}
		p.Entry, names[p.Name], dirs[p.Dir] = entry, true, true
		plugins = append(plugins, p)
	}
	return plugins, left
}

// readClaudeInstalled reads installed_plugins.json at path.
func readClaudeInstalled(path string) (*claudeInstalled, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("it is not installed: there is no %s", fsx.TildePath(path))
	}
	if err != nil {
		return nil, fmt.Errorf("cannot read %s: %w", fsx.TildePath(path), err)
	}
	var in claudeInstalled
	if err := json.Unmarshal(data, &in); err != nil {
		return nil, fmt.Errorf("%s does not parse: %w", fsx.TildePath(path), err)
	}
	return &in, nil
}

// dirOf is the folder of the user-scope install of the plugin entry names, name@marketplace or a
// name only one marketplace has, as file lists it.
func (in *claudeInstalled) dirOf(entry, file string) (string, error) {
	var keys []string
	for key := range in.Plugins {
		if key == entry || !strings.Contains(entry, "@") && strings.HasPrefix(key, entry+"@") {
			keys = append(keys, key)
		}
	}
	slices.Sort(keys)
	switch {
	case len(keys) == 0:
		return "", fmt.Errorf("it is not installed: %s lists no %s", fsx.TildePath(file), entry)
	case len(keys) > 1:
		return "", fmt.Errorf("it is installed from several marketplaces (%s): name one as name@marketplace", strings.Join(keys, ", "))
	}
	for _, install := range in.Plugins[keys[0]] {
		if install.Scope != "user" {
			continue
		}
		if !filepath.IsAbs(install.InstallPath) {
			return "", fmt.Errorf("its install path %q is not an absolute path", install.InstallPath)
		}
		return filepath.Clean(install.InstallPath), nil
	}
	return "", fmt.Errorf("%s is installed for a project only: install it for the user", keys[0])
}

// ReadAgentPlugin reads the plugin in dir: its manifest's name, which a rule can name, its MCP servers,
// its skills and its commands. A plugin with hooks or monitors, or whose manifest or MCP servers' file
// does not parse, is none.
func ReadAgentPlugin(dir string) (AgentPlugin, error) {
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return AgentPlugin{}, fmt.Errorf("its folder %s is not there", fsx.TildePath(dir))
	}
	manifest := filepath.Join(dir, agentManifest)
	data, err := os.ReadFile(manifest)
	if err != nil {
		return AgentPlugin{}, fmt.Errorf("it has no manifest %s", fsx.TildePath(manifest))
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(data, &m); err != nil || m == nil {
		return AgentPlugin{}, fmt.Errorf("its manifest %s does not parse", fsx.TildePath(manifest))
	}
	var name string
	if json.Unmarshal(m["name"], &name) != nil || name == "" {
		return AgentPlugin{}, fmt.Errorf("its manifest %s has no name", fsx.TildePath(manifest))
	}
	if !agentNameRe.MatchString(name) {
		return AgentPlugin{}, fmt.Errorf("its name %q is not one a rule can name", name)
	}
	_, hooks := m["hooks"]
	if _, err := os.Stat(filepath.Join(dir, "hooks", "hooks.json")); hooks || err == nil {
		return AgentPlugin{}, errors.New("it has hooks, which would run in the agent's session outside its rules")
	}
	_, monitors := m["monitors"]
	if _, err := os.Stat(filepath.Join(dir, "monitors", "monitors.json")); monitors || err == nil {
		return AgentPlugin{}, errors.New("it has monitors, scripts that would run in the agent's session outside its rules")
	}
	servers, err := agentPluginServers(dir, m["mcpServers"])
	if err != nil {
		return AgentPlugin{}, err
	}
	return AgentPlugin{Name: name, Dir: dir, Servers: servers, Skills: agentPluginSkills(dir, m["skills"]), commands: agentPluginCommands(dir, m["commands"])}, nil
}

// agentPluginFile is a file of the plugin in dir that its manifest names, as a path from its folder;
// "" for a path that leaves it.
func agentPluginFile(dir, rel string) string {
	rel = filepath.Clean(strings.TrimPrefix(rel, "./"))
	if !filepath.IsLocal(rel) {
		return ""
	}
	return filepath.Join(dir, rel)
}

// agentPluginServers are the names of the MCP servers the plugin in dir declares, sorted: those of its
// .mcp.json and of its manifest's mcpServers, an object of servers or the path of a file, or a list of
// paths, each file holding {"mcpServers": {…}} or the servers alone.
func agentPluginServers(dir string, raw json.RawMessage) ([]string, error) {
	set := map[string]bool{}
	add := func(file string, need bool) error {
		if file == "" {
			return errors.New("its manifest's mcpServers names a file outside the plugin")
		}
		data, err := os.ReadFile(file)
		if errors.Is(err, fs.ErrNotExist) {
			if !need {
				return nil
			}
			return fmt.Errorf("its MCP servers' file %s is not there", fsx.TildePath(file))
		}
		var m map[string]json.RawMessage
		if err == nil {
			err = json.Unmarshal(data, &m)
		}
		if inner, ok := m["mcpServers"]; err == nil && ok {
			m = nil
			err = json.Unmarshal(inner, &m)
		}
		if err != nil || m == nil {
			return fmt.Errorf("its MCP servers' file %s does not parse", fsx.TildePath(file))
		}
		for name := range m {
			set[name] = true
		}
		return nil
	}
	if err := add(filepath.Join(dir, ".mcp.json"), false); err != nil {
		return nil, err
	}
	if len(raw) > 0 {
		var inline map[string]json.RawMessage
		var one string
		var many []string
		switch {
		case json.Unmarshal(raw, &inline) == nil && inline != nil:
			for name := range inline {
				set[name] = true
			}
		case json.Unmarshal(raw, &one) == nil:
			many = []string{one}
		case json.Unmarshal(raw, &many) == nil:
		default:
			return nil, errors.New("its manifest's mcpServers is neither servers nor the path of a file of them")
		}
		for _, rel := range many {
			if err := add(agentPluginFile(dir, rel), true); err != nil {
				return nil, err
			}
		}
	}
	return slices.Sorted(func(yield func(string) bool) {
		for name := range set {
			if !yield(name) {
				return
			}
		}
	}), nil
}

// agentPluginSkills are the skills of the plugin in dir, by name: each folder holding a SKILL.md in
// skills/ and in the paths its manifest's skills gives, a path or a list of them, or such a folder
// itself.
func agentPluginSkills(dir string, raw json.RawMessage) []agentSkill {
	paths := []string{"skills"}
	var one string
	var many []string
	switch {
	case len(raw) == 0:
	case json.Unmarshal(raw, &one) == nil:
		paths = append(paths, one)
	case json.Unmarshal(raw, &many) == nil:
		paths = append(paths, many...)
	}
	var folders []string
	for _, rel := range paths {
		base := agentPluginFile(dir, rel)
		if base == "" {
			continue
		}
		if isFile(filepath.Join(base, "SKILL.md")) {
			folders = append(folders, base)
			continue
		}
		entries, _ := os.ReadDir(base)
		for _, e := range entries {
			if f := filepath.Join(base, e.Name()); isFile(filepath.Join(f, "SKILL.md")) {
				folders = append(folders, f)
			}
		}
	}
	var out []agentSkill
	seen := map[string]bool{}
	for _, f := range folders {
		if !seen[f] {
			seen[f] = true
			out = append(out, readAgentSkill(f))
		}
	}
	slices.SortStableFunc(out, func(a, b agentSkill) int { return strings.Compare(a.Name, b.Name) })
	return out
}

// isFile reports whether path is a file, through a link too.
func isFile(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.Mode().IsRegular()
}

// agentPluginCommands are the commands of the plugin in dir that Claude Code names as it could name a
// skill, <plugin>:<name>, each read as a skill is: the .md files of commands/ and of each folder the
// manifest's commands gives, a path or a list of them, by base name, a SKILL.md in a folder of theirs,
// or in such a folder itself, by its folder's name; a .md file the manifest gives, by base name; and
// an entry of the manifest's object of commands, by its key, from its source or its content, its
// allowedTools granted too. A command in a folder deeper down is named with a : between the folders,
// which no skill's name holds.
func agentPluginCommands(dir string, raw json.RawMessage) []agentSkill {
	var out []agentSkill
	where := func(path string) string {
		if rel, err := filepath.Rel(dir, path); err == nil && path != "" {
			return rel
		}
		return "its manifest's commands"
	}
	add := func(name, path, doc string, grants ...string) {
		c := agentSkillOf(agentSkill{Name: name, folder: where(path)}, doc)
		c.Name, c.grants = name, append(c.grants, grants...)
		out = append(out, c)
	}
	read := func(name, path string) {
		data, err := os.ReadFile(path)
		if err != nil {
			out = append(out, agentSkill{Name: name, folder: where(path), never: "it cannot be read"})
			return
		}
		add(name, path, string(data))
	}
	folder := func(base string) {
		if skill := agentSkillFile(base); skill != "" {
			read(filepath.Base(base), skill)
		}
		entries, _ := os.ReadDir(base)
		for _, e := range entries {
			name, path := e.Name(), filepath.Join(base, e.Name())
			switch {
			case len(name) > 3 && strings.EqualFold(name[len(name)-3:], ".md") && !strings.EqualFold(name, "SKILL.md") && isFile(path):
				read(name[:len(name)-3], path)
			case fsx.IsDir(path):
				if skill := agentSkillFile(path); skill != "" {
					read(e.Name(), skill)
				}
			}
		}
	}
	folder(filepath.Join(dir, "commands"))
	var one string
	var many []string
	var named map[string]json.RawMessage
	switch {
	case len(raw) == 0:
	case json.Unmarshal(raw, &one) == nil:
		many = []string{one}
	case json.Unmarshal(raw, &many) == nil:
	case json.Unmarshal(raw, &named) == nil:
	}
	for _, rel := range many {
		switch path := agentPluginFile(dir, rel); {
		case path != "" && fsx.IsDir(path):
			folder(path)
		case path != "" && isFile(path):
			read(strings.TrimSuffix(filepath.Base(path), ".md"), path)
		}
	}
	for name, entry := range named {
		var c struct {
			Source, Content string
			AllowedTools    []string
		}
		switch err := json.Unmarshal(entry, &c); {
		case err != nil:
			out = append(out, agentSkill{Name: name, folder: "its manifest's commands", never: "its entry of the manifest's commands does not parse"})
		case c.Source != "":
			path := agentPluginFile(dir, c.Source)
			data, err := os.ReadFile(path)
			if path == "" || err != nil {
				out = append(out, agentSkill{Name: name, folder: c.Source, never: "its source cannot be read in the plugin"})
				continue
			}
			add(name, path, string(data), c.AllowedTools...)
		default:
			add(name, "", c.Content, c.AllowedTools...)
		}
	}
	slices.SortStableFunc(out, func(a, b agentSkill) int {
		return cmp.Or(strings.Compare(a.Name, b.Name), strings.Compare(a.folder, b.folder))
	})
	return out
}

// agentSkillFile is the SKILL.md of folder, its name in any case, "" for none.
func agentSkillFile(folder string) string {
	entries, _ := os.ReadDir(folder)
	for _, e := range entries {
		if path := filepath.Join(folder, e.Name()); strings.EqualFold(e.Name(), "SKILL.md") && isFile(path) {
			return path
		}
	}
	return ""
}

// ---- skills

// agentFront is a value of a frontmatter's top-level key: a scalar's text, or a list's items.
type agentFront struct {
	text  string
	items []string
	list  bool
}

// readAgentSkill reads the skill in folder from its SKILL.md (agentSkillOf).
func readAgentSkill(folder string) agentSkill {
	s := agentSkill{folder: filepath.Base(folder)}
	s.Name = s.folder
	data, err := os.ReadFile(filepath.Join(folder, "SKILL.md"))
	if err != nil {
		s.never = "its SKILL.md cannot be read"
		return s
	}
	return agentSkillOf(s, string(data))
}

// agentSkillOf is the skill s as its markdown, doc, says: its name, whether the model may invoke it,
// why no turn may (a context, an agent or hooks in its frontmatter, a frontmatter that does not parse,
// a !` or a ```! anywhere in it, which Claude Code runs as a shell command as it loads, a name no rule
// can name), and its allowed-tools.
func agentSkillOf(s agentSkill, doc string) agentSkill {
	front, _, err := skillFrontmatter(doc)
	if err != nil {
		s.never = "its frontmatter does not parse: " + err.Error()
		return s
	}
	if v := front["name"]; v.text != "" {
		s.Name = v.text
	}
	s.manual = slices.Contains([]string{"true", "True", "TRUE"}, front["disable-model-invocation"].text)
	_, context := front["context"]
	_, agent := front["agent"]
	_, hooks := front["hooks"]
	switch {
	case context:
		s.never = "it runs in a context of its own (context), outside the turn's rules"
	case agent:
		s.never = "it runs as an agent of its own (agent), outside the turn's rules"
	case hooks:
		s.never = "it has hooks, which would run outside the turn's rules"
	case strings.Contains(doc, "!`"):
		s.never = "it runs a shell command as it loads (!`)"
	case strings.Contains(doc, "```!"):
		s.never = "it runs a shell command as it loads (```!)"
	case !agentNameRe.MatchString(s.Name):
		s.never = fmt.Sprintf("its name %q is not one a rule can name", s.Name)
	}
	if v, ok := front["allowed-tools"]; ok {
		s.grants = agentGrants(v)
	}
	return s
}

// skillFrontmatter splits a skill's or a command's markdown into its frontmatter's top-level keys,
// each with its value, and its body, where Claude Code splits it (its /^---\s*\n([\s\S]*?)---\s*\n?/
// after a byte-order mark): a document opening with --- and white space up to a line's end has its
// frontmatter up to the first --- after that, wherever it stands. One without is all body. A --- of
// the frontmatter that is not a line of its own does not parse: Claude Code and a reading by lines
// would take different keys, or a different body. The frontmatter's lines end where YAML's do, at a
// CR, an LF or both, and at the Unicode separators too.
func skillFrontmatter(doc string) (map[string]agentFront, string, error) {
	doc = strings.TrimPrefix(doc, "\ufeff")
	after, ok := strings.CutPrefix(doc, "---")
	space := strings.IndexFunc(after, func(r rune) bool { return !jsSpace(r) })
	if space < 0 {
		space = len(after)
	}
	open := strings.LastIndexByte(after[:space], '\n')
	if !ok || open < 0 {
		return map[string]agentFront{}, doc, nil
	}
	first, _, _ := strings.Cut(after, "\n")
	front, body, closed := strings.Cut(after[open+1:], "---")
	switch {
	case !closed:
		return nil, "", errors.New("it has no closing ---")
	case strings.TrimRight(strings.TrimSuffix(first, "\r"), " \t") != "":
		return nil, "", errors.New("its opening --- is not a line of its own")
	case front != "" && !strings.HasSuffix(front, "\n"):
		return nil, "", errors.New("it closes at a --- within a line")
	}
	if rest, _, _ := strings.Cut(body, "\n"); strings.TrimRight(strings.TrimSuffix(rest, "\r"), " \t") != "" {
		return nil, "", errors.New("it closes at a --- within a line")
	}
	lines := strings.Split(agentLineEnds.Replace(strings.TrimSuffix(front, "\n")), "\n")
	if front == "" {
		lines = nil
	}
	parsed, err := parseFrontmatter(lines)
	return parsed, body, err
}

// agentLineEnds turns each end of a line YAML or Unicode knows into an LF.
var agentLineEnds = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\u0085", "\n", "\u2028", "\n", "\u2029", "\n")

// jsSpace reports whether r is white space as a JavaScript regexp's \s takes it: Unicode's, but for
// NEL, and the byte-order mark.
func jsSpace(r rune) bool {
	return r == '\ufeff' || r != '\u0085' && unicode.IsSpace(r)
}

// parseFrontmatter reads the lines of a frontmatter as YAML's block mapping of the keys a skill's
// frontmatter has: each top-level key once, its value a scalar (plain, quoted, or a | or > block), a
// list (block or flow), or anything nested, read as text; a line that is none of these does not parse.
func parseFrontmatter(lines []string) (map[string]agentFront, error) {
	out := map[string]agentFront{}
	key, rest := "", ""
	var block []string
	flush := func() error {
		if key == "" {
			return nil
		}
		v, err := frontValue(rest, block)
		if err != nil {
			return fmt.Errorf("%s: %w", key, err)
		}
		out[key] = v
		return nil
	}
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		switch {
		case trimmed == "" || strings.HasPrefix(trimmed, "#"):
			continue
		case strings.HasPrefix(line, "\t"):
			return nil, fmt.Errorf("line %d is indented with a tab", i+2)
		case line[0] == ' ' || trimmed == "-" || strings.HasPrefix(line, "- "):
			if key == "" {
				return nil, fmt.Errorf("line %d belongs to no key", i+2)
			}
			block = append(block, trimmed)
			continue
		}
		m := agentFrontKeyRe.FindStringSubmatch(line)
		if m == nil {
			return nil, fmt.Errorf("line %d is not a key and its value", i+2)
		}
		if err := flush(); err != nil {
			return nil, err
		}
		if _, twice := out[m[1]]; twice {
			return nil, fmt.Errorf("%s is set twice", m[1])
		}
		key, rest, block = m[1], strings.TrimSpace(m[2]), nil
	}
	if err := flush(); err != nil {
		return nil, err
	}
	return out, nil
}

// frontValue is the value of a key whose line holds rest after its colon, and block the lines below
// it, trimmed.
func frontValue(rest string, block []string) (agentFront, error) {
	whole := strings.TrimSpace(strings.Join(append([]string{rest}, block...), " "))
	switch {
	case rest == "" && len(block) > 0 && !slices.ContainsFunc(block, func(l string) bool { return l != "-" && !strings.HasPrefix(l, "- ") }):
		v := agentFront{list: true}
		for _, l := range block {
			v.items = append(v.items, frontScalar(strings.TrimSpace(strings.TrimPrefix(l, "-"))))
		}
		return v, nil
	case strings.HasPrefix(rest, "|") || strings.HasPrefix(rest, ">"):
		return agentFront{text: strings.Join(block, "\n")}, nil
	case strings.HasPrefix(rest, "["):
		if !strings.HasSuffix(whole, "]") {
			return agentFront{}, errors.New("its list has no closing ]")
		}
		v := agentFront{list: true}
		for _, item := range agentSplit(strings.TrimSuffix(strings.TrimPrefix(whole, "["), "]"), ",") {
			v.items = append(v.items, frontScalar(item))
		}
		return v, nil
	case strings.HasPrefix(rest, `"`) || strings.HasPrefix(rest, "'"):
		if len(whole) < 2 || whole[len(whole)-1] != rest[0] {
			return agentFront{}, errors.New("its quoted value has no closing quote")
		}
	}
	return agentFront{text: frontScalar(whole)}, nil
}

// frontScalar is a scalar's text: unquoted, a plain one's comment dropped.
func frontScalar(s string) string {
	s = strings.TrimSpace(s)
	switch {
	case len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"':
		if u, err := jsonUnquote(s); err == nil {
			return u
		}
		return s[1 : len(s)-1]
	case len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'':
		return strings.ReplaceAll(s[1:len(s)-1], "''", "'")
	}
	if i := strings.Index(s, " #"); i >= 0 {
		s = strings.TrimSpace(s[:i])
	}
	return s
}

// jsonUnquote reads a double-quoted scalar as JSON reads a string, which YAML's escapes extend.
func jsonUnquote(s string) (string, error) {
	var out string
	err := json.Unmarshal([]byte(s), &out)
	return out, err
}

// agentGrants are the entries of a skill's allowed-tools: a list's items, or a text's, each split at
// commas, spaces and line ends outside parentheses.
func agentGrants(v agentFront) []string {
	texts := v.items
	if !v.list {
		texts = []string{v.text}
	}
	var out []string
	for _, t := range texts {
		for _, e := range agentSplit(t, ", \t\n") {
			out = append(out, frontScalar(e))
		}
	}
	return out
}

// agentSplit splits s at the characters of seps outside parentheses, brackets and quotes, dropping
// empty parts.
func agentSplit(s, seps string) []string {
	var out []string
	depth, start := 0, 0
	var quote rune
	cut := func(end int) {
		if part := strings.TrimSpace(s[start:end]); part != "" {
			out = append(out, part)
		}
	}
	for i, r := range s {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			}
		case r == '"' || r == '\'':
			quote = r
		case r == '(' || r == '[':
			depth++
		case r == ')' || r == ']':
			depth = max(depth-1, 0)
		case depth == 0 && strings.ContainsRune(seps, r):
			cut(i)
			start = i + len(string(r))
		}
	}
	cut(len(s))
	return out
}

// ---- a turn's kit

// AgentMCPRule is the allow rule of every tool of a plugin's MCP server, as Claude Code names them:
// mcp__plugin_<plugin>_<server>, any character of either but letters, digits, _ and - written as _.
func AgentMCPRule(plugin, server string) string {
	return "mcp__plugin_" + agentRuleCharRe.ReplaceAllString(plugin, "_") + "_" + agentRuleCharRe.ReplaceAllString(server, "_")
}

// ---- the turn's settings and environment

// AgentSettingsFile is the file a restricted turn's --settings names: the keys of agentForwarded that
// settings.json in claudeDir sets, its env without agentWithheldEnv and with the turn's effort as
// EffortEnv, which outranks the env's. It is written in dir with mode 0600 and named after its
// content, so that no value of the env lands in a command line and a change of the settings makes a
// file of its own; a file no turn used for agentSettingsKeep goes. "" with nothing to forward, and an
// error for a settings.json missing, unreadable or of no JSON object, which forwards nothing.
func AgentSettingsFile(claudeDir, dir, effort string) (string, error) {
	path := filepath.Join(claudeDir, "settings.json")
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	var user map[string]json.RawMessage
	if err := json.Unmarshal(data, &user); err != nil || user == nil {
		return "", fmt.Errorf("%s is no JSON object of settings", path)
	}
	out := map[string]any{}
	for _, key := range agentForwarded {
		if raw, ok := user[key]; ok && key != "env" {
			out[key] = raw
		}
	}
	var env map[string]json.RawMessage
	if raw, ok := user["env"]; ok && json.Unmarshal(raw, &env) != nil {
		return "", fmt.Errorf("%s: its env is no object", path)
	}
	if env == nil { // no env, or "env": null
		env = map[string]json.RawMessage{}
	}
	for _, key := range agentWithheldEnv {
		delete(env, key)
	}
	if len(out) == 0 && len(env) == 0 {
		return "", nil
	}
	if effort != "" {
		env[terminal.EffortEnv], _ = json.Marshal(effort)
	}
	if len(env) > 0 {
		out["env"] = env
	}
	content, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(content)
	file := filepath.Join(dir, "settings-"+hex.EncodeToString(sum[:8])+".json")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	now := time.Now()
	if err := os.Chtimes(file, now, now); err == nil {
		return file, nil
	}
	tmp, err := os.CreateTemp(dir, ".settings-*")
	if err != nil {
		return "", err
	}
	_, err = tmp.Write(content)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(tmp.Name(), 0o600)
	}
	if err == nil {
		err = os.Rename(tmp.Name(), file)
	}
	if err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	agentPruneSettings(dir, file, now)
	return file, nil
}

// agentPruneSettings removes the settings files of dir but keep that no turn used for agentSettingsKeep.
func agentPruneSettings(dir, keep string, now time.Time) {
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		path := filepath.Join(dir, e.Name())
		if !strings.HasPrefix(e.Name(), "settings-") || path == keep {
			continue
		}
		if fi, err := e.Info(); err == nil && now.Sub(fi.ModTime()) > agentSettingsKeep {
			os.Remove(path)
		}
	}
}

// AgentReachLoad is what a restricted turn of cfg loads, its environment being env, whose home is
// whose Claude Code config it reads: the plugins of agent_plugins, those left out logged once, and
// the file of its forwarded settings for effort, written in Workbench's data folder of that home, ""
// where there is none to forward or it cannot be written, also logged once.
func AgentReachLoad(cfg *configpkg.Config, env []string, effort string) ([]AgentPlugin, string) {
	home := agentEnvHome(env)
	claudeDir := cfg.EffectiveClaudeConfigDir(home)
	plugins, left := AgentPluginsOf(cfg, claudeDir)
	for _, l := range left {
		agentWarnOnce("plugin "+l.Name+": "+l.Why, "agent_plugins: a plugin is left out", "plugin", l.Name, "why", l.Why)
	}
	data := configpkg.DataDir()
	if home != os.Getenv("HOME") {
		data = filepath.Join(home, ".local", "share", "workbench")
	}
	settings, err := AgentSettingsFile(claudeDir, filepath.Join(data, AgentSettingsFolder), effort)
	if err != nil {
		agentWarnOnce("settings "+err.Error(), "the agents get none of Claude Code's model settings", "error", err)
	}
	return plugins, settings
}

// agentEnvHome is the home folder of env, its last HOME as exec takes it, else this process's.
func agentEnvHome(env []string) string {
	for i := len(env) - 1; i >= 0; i-- {
		if home, ok := strings.CutPrefix(env[i], "HOME="); ok && home != "" {
			return home
		}
	}
	return os.Getenv("HOME")
}

// ---- -check-config

// AgentKindKit is a kind of claude turn as -check-config reports it, with its kit.
type AgentKindKit struct {
	Name string   `json:"-"`
	Kit  AgentKit `json:"-"`
}

// CheckReports are what -check-config reports of the settings besides their problems, each feature
// adding its own from init: lines that say what a setting comes to on this machine, never a problem.
var CheckReports []func(c *configpkg.Config) []string
