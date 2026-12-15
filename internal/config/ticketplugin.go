package config

import (
	"cmp"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
)

// The ticket plugin is the Claude Code plugin Workbench's repo ships in plugin/: its bin/ticket is the
// ticket tool ticket_cli stands for when no file sets it. Claude Code installs each version of a
// plugin in a folder of its own, so the tool's path changes with every update: Workbench finds it in
// <claude_config_dir>/plugins/installed_plugins.json each time it needs it, reading the file again
// once it changes, which an install, an update or a removal does.
const (
	// TicketPluginName is the plugin's name, the part of an installed_plugins.json key before its @.
	TicketPluginName = "ticket"
	// ticketPluginTool is the ticket tool, in the plugin's folder.
	ticketPluginTool = "bin/ticket"
	// claudeInstalledFile is Claude Code's list of the installed plugins, in its config folder.
	claudeInstalledFile = "plugins/installed_plugins.json"
	// SourcePlugin is the source -print-config gives ticket_cli when it is the plugin's tool.
	SourcePlugin = "plugin"
)

// ticketPluginLookup is whether ticket_cli falls back to the ticket plugin: off in tests, which must
// not see the plugins of the machine they run on, but for those that turn it on (LookUpTicketPlugin).
var ticketPluginLookup = !testing.Testing()

// TicketPlugin is an install of the ticket plugin: its installed_plugins.json key, version and folder,
// and the path of its ticket tool.
type TicketPlugin struct {
	ID      string
	Version string
	Dir     string
	Tool    string
}

// ticketPluginInstalls is installed_plugins.json as far as the lookup reads it.
type ticketPluginInstalls struct {
	Plugins map[string][]struct {
		Scope       string `json:"scope"`
		InstallPath string `json:"installPath"`
		Version     string `json:"version"`
		LastUpdated string `json:"lastUpdated"`
	} `json:"plugins"`
}

// ticketPluginCache is the last lookup of each installed_plugins.json, kept while the file's time and
// size stay the same and the tool it found is still there.
var ticketPluginCache = struct {
	sync.Mutex
	byFile map[string]ticketPluginRead
}{byFile: map[string]ticketPluginRead{}}

type ticketPluginRead struct {
	mod    time.Time
	size   int64
	plugin TicketPlugin
	found  bool
}

// TicketPluginOf is the ticket plugin Claude Code's config folder claudeDir installs for the user: of
// the user-scope installs of a plugin named ticket, from any marketplace, whose bin/ticket is an
// executable file, the one updated last. False when there is none, or the file cannot be read.
func TicketPluginOf(claudeDir string) (TicketPlugin, bool) {
	file := filepath.Join(claudeDir, claudeInstalledFile)
	fi, err := os.Stat(file)
	if err != nil {
		return TicketPlugin{}, false
	}
	ticketPluginCache.Lock()
	defer ticketPluginCache.Unlock()
	read, ok := ticketPluginCache.byFile[file]
	if ok && read.mod.Equal(fi.ModTime()) && read.size == fi.Size() && (!read.found || executableFile(read.plugin.Tool)) {
		return read.plugin, read.found
	}
	read = ticketPluginRead{mod: fi.ModTime(), size: fi.Size()}
	read.plugin, read.found = readTicketPlugin(file)
	ticketPluginCache.byFile[file] = read
	return read.plugin, read.found
}

// readTicketPlugin finds the ticket plugin in installed_plugins.json at file.
func readTicketPlugin(file string) (TicketPlugin, bool) {
	data, err := os.ReadFile(file)
	if err != nil {
		return TicketPlugin{}, false
	}
	var in ticketPluginInstalls
	if json.Unmarshal(data, &in) != nil {
		return TicketPlugin{}, false
	}
	var best TicketPlugin
	var bestTime time.Time
	found := false
	for id, installs := range in.Plugins {
		if name, _, _ := strings.Cut(id, "@"); name != TicketPluginName {
			continue
		}
		for _, install := range installs {
			dir := filepath.Clean(install.InstallPath)
			tool := filepath.Join(dir, ticketPluginTool)
			if install.Scope != "user" || !filepath.IsAbs(install.InstallPath) || !executableFile(tool) {
				continue
			}
			updated, _ := time.Parse(time.RFC3339Nano, install.LastUpdated)
			if found && (updated.Before(bestTime) || updated.Equal(bestTime) && id > best.ID) {
				continue
			}
			best, bestTime, found = TicketPlugin{ID: id, Version: install.Version, Dir: dir, Tool: tool}, updated, true
		}
	}
	return best, found
}

// executableFile reports whether path is a regular file someone may run.
func executableFile(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.Mode().IsRegular() && fi.Mode().Perm()&0o111 != 0
}

// TicketCLISource is where the ticket tool comes from: the file that sets ticket_cli (profile or config),
// the plugin when the installed ticket plugin's tool stands in for it, else default.
func (c *Config) TicketCLISource() string {
	_, source := c.ticketCLI()
	return source
}

// ticketCLI is the ticket tool's path, ~ expanded, and where it comes from: ticket_cli as a file sets
// it, even to "" (no tool); else the built-in default; else the ticket plugin's tool; else none.
func (c *Config) ticketCLI() (string, string) {
	if c.TicketCLI != "" || c.sets("ticket_cli") {
		return fsx.ExpandHome(c.TicketCLI), cmp.Or(c.Sources["ticket_cli"], SourceDefault)
	}
	if def := c.Defaults().TicketCLI; def != "" {
		return fsx.ExpandHome(def), SourceDefault
	}
	if ticketPluginLookup {
		if p, ok := TicketPluginOf(c.EffectiveClaudeConfigDir("")); ok {
			return p.Tool, SourcePlugin
		}
	}
	return "", SourceDefault
}

// TicketCLIReport is what -check-config says of the ticket tool when no file sets ticket_cli: the
// ticket plugin's tool it stands for, or that there is none and the ticket tool is off.
func TicketCLIReport(c *Config) []string {
	if c.TicketCLI != "" || c.sets("ticket_cli") || c.Defaults().TicketCLI != "" || !ticketPluginLookup {
		return nil
	}
	claudeDir := c.EffectiveClaudeConfigDir("")
	p, ok := TicketPluginOf(claudeDir)
	if !ok {
		return []string{"ticket_cli: not set, and Claude Code's config " + fsx.TildePath(claudeDir) + " installs no ticket plugin: the ticket tool is off"}
	}
	return []string{"ticket_cli: the ticket plugin's " + fsx.TildePath(p.Tool) + " (" + p.ID + When(p.Version != "", " "+p.Version) + ")"}
}
