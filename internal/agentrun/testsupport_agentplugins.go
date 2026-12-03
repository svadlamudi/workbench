//go:build darwin || linux

package agentrun

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// claudeFixture is a Claude Code config folder for the tests: dir, its installed plugins, each
// plugin's folder under dir/plugins/cache/<marketplace>/<name>/<version>.
type claudeFixture struct {
	t         *testing.T
	Dir       string `json:"-"`
	installed map[string][]map[string]string
}

func NewClaudeFixture(t *testing.T) *claudeFixture {
	t.Helper()
	return &claudeFixture{t: t, Dir: filepath.Join(testkit.RealTempDir(t), "claude"), installed: map[string][]map[string]string{}}
}

// Install writes the plugin key, name@marketplace, at version in scope, its manifest and files (by
// path from its folder), and lists it in installed_plugins.json; it returns its folder.
func (f *claudeFixture) Install(key, version, scope, manifest string, files map[string]string) string {
	f.t.Helper()
	name, market, _ := strings.Cut(key, "@")
	dir := filepath.Join(f.Dir, "plugins", "cache", market, name, version)
	WritePlugin(f.t, dir, manifest, files)
	f.installed[key] = append(f.installed[key], map[string]string{"scope": scope, "installPath": dir, "version": version})
	data, err := json.Marshal(map[string]any{"version": 2, "plugins": f.installed})
	if err != nil {
		f.t.Fatal(err)
	}
	testkit.WriteFile(f.t, filepath.Join(f.Dir, AgentInstalled), string(data))
	return dir
}

// WritePlugin writes a plugin into dir: its manifest, unless "", and its files by path from dir.
func WritePlugin(t *testing.T, dir, manifest string, files map[string]string) string {
	t.Helper()
	if manifest != "" {
		testkit.WriteFile(t, filepath.Join(dir, agentManifest), manifest)
	}
	for path, text := range files {
		testkit.WriteFile(t, filepath.Join(dir, path), text)
	}
	return dir
}

func LeftOf(left []agentLeft, name string) string {
	for _, l := range left {
		if l.Name == name {
			return l.Why
		}
	}
	return ""
}
