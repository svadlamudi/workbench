//go:build darwin || linux

package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// With no ticket_cli set, the installed ticket plugin's tool is the ticket tool, and its config gives the
// folders neither file sets: -check-config says so, -print-config gives them the source plugin, and GET
// /api/profile has the ticket tool on.
func TestTicketCLIOfPlugin(t *testing.T) {
	configpkg.LookUpTicketPlugin(t)
	f := agentrun.NewClaudeFixture(t)
	dir := f.Install("ticket@workbench", "0.1.0", "user", `{"name": "ticket"}`, map[string]string{"bin/ticket": "#!/bin/sh\n" +
		`echo '{"tickets_dir": "/h/ledger", "src_dir": "/h/code", "space": {"docs": "notes"}, "dev_env": {"name": "dev"}}'` + "\n"})
	tool := filepath.Join(dir, "bin", "ticket")
	if err := os.Chmod(tool, 0o755); err != nil {
		t.Fatal(err)
	}
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","claude_config_dir":"`+f.Dir+`","tickets_dir":"/mine/tickets"}`)
	var out bytes.Buffer
	if code := runCheckConfig(path, &out); code != 0 || out.String() != "ok\nticket_cli: the ticket plugin's "+fsx.TildePath(tool)+" (ticket@workbench 0.1.0)\n"+
		"from the ticket plugin's config: clones_dir, space_docs_folder, dev_env.name\n" {
		t.Errorf("-check-config: %d %q", code, out.String())
	}
	c, err := configpkg.ReadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	c.Tools = &configpkg.ToolsFound{}
	s := &serverpkg.Server{Cfg: c, Projects: map[string]*serverpkg.Project{}}
	printed := s.PrintedConfig()
	if p := printed["ticket_cli"]; p.Value != tool || p.Source != configpkg.SourcePlugin {
		t.Errorf("-print-config ticket_cli %+v", p)
	}
	if p := printed["clones_dir"]; p.Value != "/h/code" || p.Source != configpkg.SourcePlugin {
		t.Errorf("-print-config clones_dir %+v", p)
	}
	if p := printed["tickets_dir"]; p.Value != "/mine/tickets" || p.Source != configpkg.SourceConfig {
		t.Errorf("-print-config tickets_dir set by hand %+v", p)
	}
	if p := printed["dev_env"]; p.Source != configpkg.SourcePlugin || p.Value.(*configpkg.DevEnvConfig).Name != "dev" {
		t.Errorf("-print-config dev_env %+v", p)
	}
	if a := s.Profile(); a.SpaceDocsFolder != "notes" || a.DevEnv == nil || a.DevEnv.Name != "dev" {
		t.Errorf("/api/profile: space docs %q, dev env %+v", a.SpaceDocsFolder, a.DevEnv)
	}
	if features := s.Features(); !features.TicketTool {
		t.Errorf("the ticket tool is off: %+v", features)
	}

	path = testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","claude_config_dir":"`+f.Dir+`","ticket_cli":"/opt/tix"}`)
	out.Reset()
	if code := runCheckConfig(path, &out); code != 0 || out.String() != "ok\n" {
		t.Errorf("-check-config with ticket_cli set: %d %q", code, out.String())
	}
	if c, err = configpkg.ReadConfig(path); err != nil {
		t.Fatal(err)
	}
	if p := (&serverpkg.Server{Cfg: c}).PrintedConfig()["ticket_cli"]; p.Value != "/opt/tix" || p.Source != configpkg.SourceConfig {
		t.Errorf("-print-config ticket_cli set by hand %+v", p)
	}

	path = testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","claude_config_dir":"`+filepath.Join(f.Dir, "none")+`"}`)
	out.Reset()
	if code := runCheckConfig(path, &out); code != 0 || !strings.Contains(out.String(), "installs no ticket plugin: the ticket tool is off") {
		t.Errorf("-check-config with no plugin: %d %q", code, out.String())
	}
}

// A `ticket config` that exits 1 is a -check-config problem, in the tool's words, while Workbench keeps
// its own settings: -print-config marks each key it would have taken as the failed plugin's.
func TestTicketPluginConfigFails(t *testing.T) {
	configpkg.LookUpTicketPlugin(t)
	f := agentrun.NewClaudeFixture(t)
	dir := f.Install("ticket@workbench", "0.1.0", "user", `{"name": "ticket"}`, map[string]string{"bin/ticket": "#!/bin/sh\n" +
		"echo 'ticket: space.docs must be a string' >&2\nexit 1\n"})
	tool := filepath.Join(dir, "bin", "ticket")
	if err := os.Chmod(tool, 0o755); err != nil {
		t.Fatal(err)
	}
	path := testkit.WriteConfigFile(t, `{"password":"pw","secret":"s","claude_config_dir":"`+f.Dir+`","docs_dir":"/mine/docs"}`)
	var out bytes.Buffer
	want := "the ticket plugin's config: `ticket config` failed: ticket: space.docs must be a string\n" +
		"  Fix the plugin's setup (`ticket config --check`, or /ticket:setup); until then Workbench keeps its own settings for the folders\n" +
		"ticket_cli: the ticket plugin's " + fsx.TildePath(tool) + " (ticket@workbench 0.1.0)\n"
	if code := runCheckConfig(path, &out); code != 1 || out.String() != want {
		t.Errorf("-check-config: %d %q", code, out.String())
	}
	c, err := configpkg.ReadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	printed := (&serverpkg.Server{Cfg: c, Projects: map[string]*serverpkg.Project{}}).PrintedConfig()
	failed := "plugin (failed: ticket: space.docs must be a string)"
	if p := printed["tickets_dir"]; p.Value != filepath.Join(configpkg.DataDir(), "tickets") || p.Source != failed {
		t.Errorf("-print-config tickets_dir %+v", p)
	}
	if p := printed["docs_dir"]; p.Value != "/mine/docs" || p.Source != configpkg.SourceConfig {
		t.Errorf("-print-config docs_dir set by hand %+v", p)
	}
	if p := printed["ticket_cli"]; p.Value != tool || p.Source != configpkg.SourcePlugin {
		t.Errorf("-print-config ticket_cli %+v", p)
	}
}
