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
)

// defaults_test.go: the built-in defaults as Workbench ships them (builtinDefaults), which a fresh
// install runs on, no profile beside a config.json of the state alone. Every integration that needs a
// setting is off, and every name is generic, so that the defaults name no one's workflow; what the
// start's probe finds of twg and gh turns Jira and GitHub on.

// freshInstall is the config the first start of Workbench writes and loads, no profile beside it,
// under fakeHome.
func freshInstall(t *testing.T) *config {
	t.Helper()
	c, err := loadConfigEnv(filepath.Join(fixedHome(t), "config.json"), os.Getenv)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// The built-in defaults set no setting: each accessor gives its generic value, the folders those of
// Workbench's data folder, and -print-config prints every setting of a fresh install from them, as it
// prints a config of no settings at all (bareConfig, whose renderings the default goldens are).
func TestBuiltinDefaultsAreGeneric(t *testing.T) {
	if !reflect.DeepEqual(builtinDefaults, settingDefaults{}) {
		t.Fatalf("the built-in defaults set values: %+v", builtinDefaults)
	}
	c := freshInstall(t)
	data := filepath.Join(fakeHome, ".local", "share", "workbench")
	tmp, err := filepath.EvalSymlinks(defaultArtifactDir)
	if err != nil {
		t.Fatal(err)
	}
	w := c.jiraWorkflow()
	for _, tc := range []struct {
		name      string
		got, want any
	}{
		{"ticket_cli", c.ticketCLI(), ""},
		{"clones_dir", c.clonesDir(), ""},
		{"spaces_dir", c.spacesDir(), filepath.Join(data, "spaces")},
		{"tickets_dir", c.ticketsDir(), filepath.Join(data, "tickets")},
		{"docs_dir", c.docsDir(), filepath.Join(data, "docs")},
		{"ticket_cwd", c.ticketCwd(), fakeHome},
		{"login_shell", c.loginExec(), []string{"/bin/sh", "-lc", `exec "$@"`, "sh"}},
		{"ticket_reads", len(c.ticketReads()), 0},
		{"space_docs_folder", c.spaceDocsFolder(), "ticket-docs"},
		{"space_local_files", len(c.spaceLocalFiles()), 0},
		{"brief_ref", c.briefRef("nt-fix"), "~/.local/share/workbench/docs/nt-fix-brief.md"},
		{"granular_repos", c.granularRepos(), []string{}},
		{"dev_env", c.devEnv() == nil, true},
		{"jira_workflow", []any{w.start, w.reopenStatus(), len(w.path), w.review, w.merged, len(w.past), w.staged}, []any{"In Progress", "To Do", 0, "", "", 0, ""}},
		{"jira_todo_jql", c.jiraTodoJQL(), "assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC"},
		{"jira_fields", c.jiraFields(), jiraFieldsConfig{}},
		{"pr_announce", c.prAnnounce().Label, "Copy PR list"},
		{"examples", []string{c.examples().IssueKey, c.examples().Repo}, []string{"PROJ-123", "acme/api"}},
		{"texts", c.textOverrides(), map[string]string{}},
		{"artifact_dirs", c.artifactDirs(), []string{tmp}},
		{"auto_walkthrough", c.autoWalkthrough(), true},
	} {
		if !reflect.DeepEqual(tc.got, tc.want) {
			t.Errorf("%s: %#v, want %#v", tc.name, tc.got, tc.want)
		}
	}
	for name, op := range c.operations().info() {
		if op.Mode != "builtin" || len(op.Skills) != 0 {
			t.Errorf("operation %s: %+v", name, op)
		}
	}
	t.Setenv("SHELL", "/no/such/zsh")
	if got := c.loginShell(); got != "/bin/sh" {
		t.Errorf("login_shell with a SHELL that is no shell: %q", got)
	}
	t.Setenv("SHELL", "/bin/sh")

	bare := bareConfig(t)
	c.tools = bare.tools
	fresh, want := serverWith(c).printedConfig(), serverWith(bare).printedConfig()
	for key, entry := range want {
		if slices.Contains(stateKeys, key) || key == "profile_dir" {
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
		found *toolsFound
		want  profileFeatures
	}{
		{&toolsFound{}, profileFeatures{}},
		{&toolsFound{twg: true, gh: true}, profileFeatures{Jira: true, GitHub: true}},
	} {
		c.tools = tc.found
		if got := serverWith(c).features(); got != tc.want {
			t.Errorf("found %+v: features %+v, want %+v", tc.found, got, tc.want)
		}
	}
}

// A fresh install whose start found neither twg nor gh answers GET /api/profile as the page's tests
// take a server of no settings to answer (test/fixtures/profile-off.json): the generic lanes, no stage
// chips, the built-in operations and their previews, the built-in texts.
func TestFreshInstallProfile(t *testing.T) {
	c := freshInstall(t)
	c.tools, c.binary, c.path = &toolsFound{}, filepath.Join(fakeHome, "bin", "workbench"), defaultConfigPath(os.Getenv)
	c.ArtifactDirs = []string{"/tmp"}
	var data bytes.Buffer
	enc := json.NewEncoder(&data)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(serverWith(c).profile()); err != nil {
		t.Fatal(err)
	}
	if want := readText(t, filepath.Join("test", "fixtures", "profile-off.json")); data.String() != want {
		t.Errorf("a fresh install's GET /api/profile is not profile-off.json's:\n%s", firstDifference(want, data.String()))
	}
}

// Without ticket_cli every route that runs the ticket tool answers 503 naming it, and a refresh runs
// none of the tool's commands.
func TestDefaultsNoTicketTool(t *testing.T) {
	e := newTicketEnv(t)
	e.srv.cfg.TicketCLI = ""
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Changed) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	for path, body := range map[string]map[string]any{"/api/tickets/status": {"key": "T-1", "status": "parked"}, "/api/tickets/clean": {"key": "T-1"},
		"/api/sessions/local": {"title": "Fix the login"}} {
		if rec := call(t, e.mux, "POST", path, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set ticket_cli") {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket tool ran: %q", joined(calls))
	}
}

// Without dev_env there is no lock: its routes answer 503 naming dev_env.name, and the board reads no
// lock file, though the ledger's folder holds one.
func TestDefaultsNoDevEnv(t *testing.T) {
	e := newTicketEnv(t)
	writeFile(t, filepath.Join(e.tickets, "dev.lock"), `{"ticket": "T-1", "reason": "deploy + test", "since": "2026-10-16T17:38:00Z"}`)
	for path, body := range map[string]map[string]any{"/api/devenv/revoke": {"key": "T-1"}, "/api/devenv/queue/move": {"key": "T-2", "pos": 1},
		"/api/devenv/queue/remove": {"key": "T-2"}, "/api/devenv/queue/park": {"key": "T-2"}, "/api/devenv/queue/resume": {"key": "T-2"}} {
		if rec := call(t, e.mux, "POST", path, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set dev_env.name") {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	rec := call(t, e.mux, "GET", "/api/dashboard?days=3650", nil)
	if got := decode[dashPayload](t, rec); rec.Code != http.StatusOK || got.DevEnv != nil {
		t.Errorf("the dashboard's dev env: %d %+v", rec.Code, got.DevEnv)
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket tool ran: %q", joined(calls))
	}
}

// Without a merged status Jira follows no ticket to the merged lane, though Jira is on: a move there
// runs only the ticket tool's set, the refresh walks no issue, and moving Jira to the merged status
// answers 503 naming the setting.
func TestDefaultsNoMergedStatus(t *testing.T) {
	e, twgLog := newJiraEnv(t)
	writeFile(t, filepath.Join(e.tickets, "DEMO-11.json"), `{"key": "DEMO-11", "status": "in-review"}`)
	rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "DEMO-11", "status": statusMerged})
	if got := decode[mergeAnswer](t, rec); rec.Code != http.StatusOK || !got.OK || got.Jira != nil {
		t.Errorf("a move to merged: %d %s", rec.Code, rec.Body)
	}
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	rec = call(t, e.mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "DEMO-11"})
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set jira_workflow.merged_status") {
		t.Errorf("moving Jira to the merged status: %d %s", rec.Code, rec.Body)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Contains(calls, "set DEMO-11 status merged") {
		t.Errorf("ticket calls %q", calls)
	}
	if calls := walkCalls(t, twgLog); len(calls) != 0 {
		t.Errorf("twg walked: %q", calls)
	}
}

// Without clones_dir Workbench knows no main clones: Create Workspace refuses, saying to set it.
func TestDefaultsNoClonesDir(t *testing.T) {
	e := newTicketEnv(t)
	e.o.srcDir = e.srv.cfg.clonesDir()
	rec := call(t, e.mux, "POST", "/api/sessions/workspace", map[string]any{"id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "title": "Fix the login", "repos": []string{"web"}})
	if rec.Code != http.StatusBadRequest || strings.TrimSpace(rec.Body.String()) != errNoClones.Error() {
		t.Errorf("Create Workspace: %d %s", rec.Code, rec.Body)
	}
}
