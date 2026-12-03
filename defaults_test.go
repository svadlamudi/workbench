//go:build darwin || linux

package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/askspace"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickets"
)

// defaults_test.go: the built-in defaults as Workbench ships them (BuiltinDefaults), which a fresh
// install runs on, no profile beside a config.json of the state alone. Every integration that needs a
// setting is off, and every name is generic, so that the defaults name no one's workflow; what the
// start's probe finds of twg and gh turns Jira and GitHub on.

// freshInstall is the config the first start of Workbench writes and loads, no profile beside it,
// under FakeHome.
func freshInstall(t *testing.T) *configpkg.Config {
	t.Helper()
	c, err := configpkg.LoadConfigEnv(filepath.Join(testkit.FixedHome(t), "config.json"), os.Getenv)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// The built-in defaults set no setting: each accessor gives its generic value, the folders those of
// Workbench's data folder, and -print-config prints every setting of a fresh install from them, as it
// prints a config of no settings at all (BareConfig, whose renderings the default goldens are).
func TestBuiltinDefaultsAreGeneric(t *testing.T) {
	if !reflect.DeepEqual(configpkg.BuiltinDefaults, configpkg.SettingDefaults{}) {
		t.Fatalf("the built-in defaults set values: %+v", configpkg.BuiltinDefaults)
	}
	c := freshInstall(t)
	data := filepath.Join(testkit.FakeHome, ".local", "share", "workbench")
	tmp, err := filepath.EvalSymlinks(configpkg.DefaultArtifactDir)
	if err != nil {
		t.Fatal(err)
	}
	w := c.EffectiveJiraWorkflow()
	for _, tc := range []struct {
		name      string
		got, want any
	}{
		{"ticket_cli", c.EffectiveTicketCLI(), ""},
		{"clones_dir", c.EffectiveClonesDir(), ""},
		{"spaces_dir", c.EffectiveSpacesDir(), filepath.Join(data, "spaces")},
		{"tickets_dir", c.EffectiveTicketsDir(), filepath.Join(data, "tickets")},
		{"docs_dir", c.EffectiveDocsDir(), filepath.Join(data, "docs")},
		{"ticket_cwd", c.EffectiveTicketCwd(), testkit.FakeHome},
		{"login_shell", c.LoginExec(), []string{"/bin/sh", "-lc", `exec "$@"`, "sh"}},
		{"ticket_reads", len(c.EffectiveTicketReads()), 0},
		{"space_docs_folder", c.EffectiveSpaceDocsFolder(), "ticket-docs"},
		{"space_local_files", len(c.EffectiveSpaceLocalFiles()), 0},
		{"brief_ref", c.EffectiveBriefRef("nt-fix"), "~/.local/share/workbench/docs/nt-fix-brief.md"},
		{"granular_repos", c.EffectiveGranularRepos(), []string{}},
		{"dev_env", c.EffectiveDevEnv() == nil, true},
		{"jira_workflow", []any{w.Start, w.ReopenStatus(), len(w.Path), w.Review, w.Merged, len(w.Past), w.Staged}, []any{"In Progress", "To Do", 0, "", "", 0, ""}},
		{"jira_todo_jql", c.EffectiveJiraTodoJQL(), "assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC"},
		{"jira_fields", c.EffectiveJiraFields(), configpkg.JiraFieldsConfig{}},
		{"pr_announce", c.EffectivePRAnnounce().Label, "Copy PR list"},
		{"examples", []string{c.EffectiveExamples().IssueKey, c.EffectiveExamples().Repo}, []string{"PROJ-123", "acme/api"}},
		{"texts", c.TextOverrides(), map[string]string{}},
		{"artifact_dirs", c.EffectiveArtifactDirs(), []string{tmp}},
		{"auto_walkthrough", c.EffectiveAutoWalkthrough(), true},
	} {
		if !reflect.DeepEqual(tc.got, tc.want) {
			t.Errorf("%s: %#v, want %#v", tc.name, tc.got, tc.want)
		}
	}
	for name, op := range c.EffectiveOperations().Info() {
		if op.Mode != "builtin" || len(op.Skills) != 0 {
			t.Errorf("operation %s: %+v", name, op)
		}
	}
	t.Setenv("SHELL", "/no/such/zsh")
	if got := c.EffectiveLoginShell(); got != "/bin/sh" {
		t.Errorf("login_shell with a SHELL that is no shell: %q", got)
	}
	t.Setenv("SHELL", "/bin/sh")

	bare := configpkg.BareConfig(t)
	c.Tools = bare.Tools
	fresh, want := server.ServerWith(c).PrintedConfig(), server.ServerWith(bare).PrintedConfig()
	for key, entry := range want {
		if slices.Contains(configpkg.StateKeys, key) || key == "profile_dir" {
			continue
		}
		if got := fresh[key]; !reflect.DeepEqual(got, entry) {
			t.Errorf("-print-config %s: %+v, want %+v", key, got, entry)
		}
	}
}

// With the defaults every integration that needs a setting is off; Jira and GitHub are on as the
// start's probe finds twg and gh on the login PATH.
func TestDefaultsTurnTheIntegrationsOff(t *testing.T) {
	c := freshInstall(t)
	for _, tc := range []struct {
		found *configpkg.ToolsFound
		want  configpkg.ProfileFeatures
	}{
		{&configpkg.ToolsFound{}, configpkg.ProfileFeatures{}},
		{&configpkg.ToolsFound{Twg: true, GH: true}, configpkg.ProfileFeatures{Jira: true, GitHub: true}},
	} {
		c.Tools = tc.found
		if got := server.ServerWith(c).Features(); got != tc.want {
			t.Errorf("found %+v: features %+v, want %+v", tc.found, got, tc.want)
		}
	}
}

// A fresh install whose start found neither twg nor gh answers GET /api/profile as the page's tests
// take a server of no settings to answer (test/fixtures/profile-off.json): the generic lanes, no stage
// chips, the built-in operations and their previews, the built-in texts.
func TestFreshInstallProfile(t *testing.T) {
	c := freshInstall(t)
	c.Tools, c.Binary, c.Path = &configpkg.ToolsFound{}, filepath.Join(testkit.FakeHome, "bin", "workbench"), configpkg.DefaultConfigPath(os.Getenv)
	c.ArtifactDirs = []string{"/tmp"}
	var data bytes.Buffer
	enc := json.NewEncoder(&data)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(server.ServerWith(c).Profile()); err != nil {
		t.Fatal(err)
	}
	if want := testkit.ReadText(t, filepath.Join("test", "fixtures", "profile-off.json")); data.String() != want {
		t.Errorf("a fresh install's GET /api/profile is not profile-off.json's:\n%s", testkit.FirstDifference(want, data.String()))
	}
}

// Without dev_env there is no lock: its routes answer 503 naming dev_env.name, and the board reads no
// lock file, though the ledger's folder holds one.
func TestDefaultsNoDevEnv(t *testing.T) {
	e := jira.NewTicketEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.lock"), `{"ticket": "T-1", "reason": "deploy + test", "since": "2026-10-16T17:38:00Z"}`)
	for path, body := range map[string]map[string]any{"/api/devenv/revoke": {"key": "T-1"}, "/api/devenv/queue/move": {"key": "T-2", "pos": 1},
		"/api/devenv/queue/remove": {"key": "T-2"}, "/api/devenv/queue/park": {"key": "T-2"}, "/api/devenv/queue/resume": {"key": "T-2"}} {
		if rec := testkit.Call(t, e.Mux, "POST", path, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set dev_env.name") {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard?days=3650", nil)
	if got := testkit.Decode[tickets.DashPayload](t, rec); rec.Code != http.StatusOK || got.DevEnv != nil {
		t.Errorf("the dashboard's dev env: %d %+v", rec.Code, got.DevEnv)
	}
	if calls := testkit.Invocations(t, e.CLILog); len(calls) != 0 {
		t.Errorf("the ticket tool ran: %q", testkit.Joined(calls))
	}
}

// Without clones_dir Workbench knows no main clones: Create Workspace refuses, saying to set it.
func TestDefaultsNoClonesDir(t *testing.T) {
	e := jira.NewTicketEnv(t)
	e.O.SrcDir = e.Srv.Cfg.EffectiveClonesDir()
	rec := testkit.Call(t, e.Mux, "POST", "/api/sessions/workspace", map[string]any{"id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "title": "Fix the login", "repos": []string{"web"}})
	if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != askspace.ErrNoClones.Error() {
		t.Errorf("Create Workspace: %d %s", rec.Code, rec.Body)
	}
}
