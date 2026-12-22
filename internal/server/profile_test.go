package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// test/fixtures/profile.json is what GET /api/profile answers for the example profile, and
// profile-off.json for no profile on a machine without twg and gh: the page's tests run with them.
// profile-pull-prompt.json is the pull operation and its preview of the example profile with Pull in
// latest main its prompts/pull-main.md.
func TestProfileFixtureUpToDate(t *testing.T) {
	off := configpkg.BareConfig(t)
	off.ArtifactDirs = []string{"/tmp"}
	prompt := configpkg.ExampleConfig(t)
	prompt.Operations.PullMain = configpkg.OpValue{Text: "@prompts/pull-main.md"}
	pull := ServerWith(prompt).Profile()
	for file, answer := range map[string]any{"profile.json": ServerWith(configpkg.ExampleConfig(t)).Profile(), "profile-off.json": ServerWith(off).Profile(),
		"profile-pull-prompt.json": map[string]any{"operation": pull.Operations["pullMain"], "preview": pull.Previews["pullMain"]}} {
		var data bytes.Buffer
		enc := json.NewEncoder(&data)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(answer); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join("test", "fixtures", file)
		if *testkit.Update {
			testkit.WriteFile(t, path, data.String())
			continue
		}
		if want, err := os.ReadFile(path); err != nil || string(want) != data.String() {
			t.Errorf("%s is not GET /api/profile's answer (go test -run %s -update rewrites it): %v\n%s", path, t.Name(), err, testkit.FirstDifference(string(want), data.String()))
		}
	}
}

// GET /api/profile needs the login, is never cached, and holds no secret.
func TestProfileRoute(t *testing.T) {
	c := configpkg.ExampleConfig(t)
	c.Password, c.Secret, c.JiraTeam = "pw-not-shown", "secret-not-shown", "00000000-0000-4000-8000-000000000001"
	c.JiraREST = &configpkg.JiraRESTConfig{Site: "example.atlassian.net", Email: "you@example.com", Keychain: "kept-in-the-keychain"}
	s := ServerWith(c)
	mux := http.NewServeMux()
	registerProfile(s, mux)
	get := func(cookie bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/profile", nil)
		req.Host = c.Listen
		if cookie {
			req.Header.Set("Cookie", s.cookieName()+"="+s.SessionToken())
		}
		rec := httptest.NewRecorder()
		s.Handler(mux).ServeHTTP(rec, req)
		return rec
	}
	if rec := get(false); rec.Code != http.StatusUnauthorized {
		t.Errorf("without the login: %d", rec.Code)
	}
	rec := get(true)
	body := rec.Body.String()
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%d %v %s", rec.Code, rec.Header(), body)
	}
	for _, secret := range []string{"pw-not-shown", "secret-not-shown", "00000000-0000-4000-8000-000000000001", "kept-in-the-keychain", "you@example.com"} {
		if strings.Contains(body, secret) {
			t.Errorf("GET /api/profile tells %q: %s", secret, body)
		}
	}
	var answer configpkg.ProfileAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil || !answer.Features.JiraTeam || answer.Jira.TeamField != "customfield_10100" {
		t.Errorf("answer %+v, %v", answer, err)
	}
}

// Every feature is on for the example profile with twg and gh found, and off for no profile without
// them.
func TestFeatures(t *testing.T) {
	on, off := ServerWith(configpkg.ExampleConfig(t)).Features(), ServerWith(configpkg.BareConfig(t)).Features()
	if !reflect.DeepEqual(on, configpkg.ProfileFeatures{Jira: true, GitHub: true, TicketTool: true, DevEnv: true, JiraMerge: true, JiraReview: true, StagedLane: true, JiraTeam: true, EpicLink: true, JiraREST: true, Clones: true, AutoWalkthrough: true, Slack: true}) || off != (configpkg.ProfileFeatures{}) {
		t.Errorf("on %+v\noff %+v", on, off)
	}
}

// -print-config prints every setting with its source, the secrets as <set>, and the values derived
// from them.
func TestPrintConfig(t *testing.T) {
	c := configpkg.ExampleConfig(t)
	c.Password, c.Sources["password"] = "pw", configpkg.SourceConfig
	data, err := PrintedConfigJSON(c)
	if err != nil {
		t.Fatal(err)
	}
	var printed map[string]configpkg.ConfigEntry
	if err := json.Unmarshal(data, &printed); err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]configpkg.ConfigEntry{
		"password":          {Value: "<set>", Source: configpkg.SourceConfig},
		"ticket_cli":        {Value: "/home/me/bin/tix", Source: configpkg.SourceConfig},
		"space_docs_folder": {Value: "ticket-docs", Source: configpkg.SourceProfile},
		"tmux_socket":       {Value: "workbench", Source: configpkg.SourceDefault},
		"jira_todo_jql":     {Value: `assignee = currentUser() AND statusCategory != Done AND status NOT IN ("Ready to Ship") ORDER BY priority DESC, updated DESC`, Source: configpkg.SourceDefault},
		"shell":             {Value: "sh", Source: "derived"},
		"docs_name":         {Value: "docs", Source: "derived"},
		"docs_label":        {Value: "~/notes/docs", Source: "derived"},
	} {
		if got := printed[key]; !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v, want %+v", key, got, want)
		}
	}
	ops, _ := printed["operations"].Value.(map[string]any)
	if ops["ticket"] != "skill /ticket:ticket" || ops["approve"] != "skill /ticket:commit, /ticket:draft-pr" || ops["pull_main"] != "skill /ticket:pull-main" ||
		ops["review_round"] != "builtin (defers to /ticket:ticket)" || printed["operations"].Source != configpkg.SourceProfile {
		t.Errorf("operations: %+v", printed["operations"])
	}
	for _, f := range reflect.VisibleFields(configpkg.ConfigType) {
		if _, ok := printed[configpkg.JSONName(f)]; configpkg.IsSetting(f) && !ok {
			t.Errorf("-print-config leaves out %s", configpkg.JSONName(f))
		}
	}
}
