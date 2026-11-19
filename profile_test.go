package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// The example profile loads as the repo ships it: its prompts check as the templates of their
// operations, and its settings are the neutral team's.
func TestExampleProfileLoads(t *testing.T) {
	c := exampleConfig(t)
	w, env := c.jiraWorkflow(), c.devEnv()
	got := []any{c.toolName(), env.Name, env.window("baseline").Reason, env.window("deploy").Reason, w.reopenStatus(), w.review, w.merged, w.staged,
		c.spaceDocsFolder(), c.granularRepos(), c.examples().project(), c.operations().ticketSession(), c.text("ui.status_exited")}
	want := []any{"tix", "dev", "baseline", "deploy + test", "To Do", "In Review", "Ready to Ship", "Released", "ticket-docs",
		[]string{"api", "worker"}, "PROJ", "/ticket KEY", "Its session exited before /ticket added it to the ledger"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
	prompts, err := filepath.Glob(filepath.Join(exampleProfile, "prompts", "*.md"))
	if err != nil || len(prompts) != 5 {
		t.Fatalf("prompts %q, %v", prompts, err)
	}
	for _, path := range prompts {
		name := strings.ReplaceAll(strings.TrimSuffix(filepath.Base(path), ".md"), "-", "_")
		o, err := parseOperation(name, opValue{Text: "@prompts/" + filepath.Base(path)})
		if err == nil {
			_, err = c.opTemplate(name, o)
		}
		if err != nil {
			t.Errorf("%s: %v", path, err)
		}
	}
	if problems, err := checkProblems(filepath.Join(filepath.Dir(c.profileAt), "config.json")); err != nil || len(problems) > 0 {
		t.Errorf("-check-config of the example: %q, %v", problems, err)
	}
	for _, p := range c.spaceLocalFiles() {
		if strings.Split(p, "/")[0] == c.spaceDocsFolder() {
			t.Errorf("space_local_files %q names the docs folder, which sits beside the worktrees and never in them", p)
		}
	}
	if a := c.prAnnounce(); !slices.Equal(a.Order, []string{"lib", "infra", "api"}) || !slices.Equal(a.Last, []string{"web"}) || !reflect.DeepEqual(a.Names, map[string]string{"infra": "InfraOps"}) {
		t.Errorf("pr_announce %+v", a)
	}
	contracts := readText(t, filepath.Join("docs", "contracts.md"))
	if want := "granular repos `" + strings.Join(c.granularRepos(), "` and `") + "`"; !strings.Contains(contracts, want) {
		t.Errorf("contracts.md's vocabulary does not say the example's %s", want)
	}
}

// test/fixtures/profile.json is what GET /api/profile answers for the example profile, and
// profile-off.json for no profile on a machine without twg and gh: the page's tests run with them.
func TestProfileFixtureUpToDate(t *testing.T) {
	off := bareConfig(t)
	off.ArtifactDirs = []string{"/tmp"}
	for file, c := range map[string]*config{"profile.json": exampleConfig(t), "profile-off.json": off} {
		var data bytes.Buffer
		enc := json.NewEncoder(&data)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(serverWith(c).profile()); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join("test", "fixtures", file)
		if *update {
			writeFile(t, path, data.String())
			continue
		}
		if want, err := os.ReadFile(path); err != nil || string(want) != data.String() {
			t.Errorf("%s is not GET /api/profile's answer (go test -run %s -update rewrites it): %v\n%s", path, t.Name(), err, firstDifference(string(want), data.String()))
		}
	}
}

// GET /api/profile needs the login, is never cached, and holds no secret.
func TestProfileRoute(t *testing.T) {
	c := exampleConfig(t)
	c.Password, c.Secret, c.JiraTeam = "pw-not-shown", "secret-not-shown", "00000000-0000-4000-8000-000000000001"
	c.JiraREST = &jiraRESTConfig{Site: "example.atlassian.net", Email: "you@example.com", Keychain: "kept-in-the-keychain"}
	s := serverWith(c)
	mux := http.NewServeMux()
	registerProfile(s, mux)
	get := func(cookie bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/profile", nil)
		req.Host = c.Listen
		if cookie {
			req.Header.Set("Cookie", cookieName+"="+s.sessionToken())
		}
		rec := httptest.NewRecorder()
		s.handler(mux).ServeHTTP(rec, req)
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
	var answer profileAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil || !answer.Features.JiraTeam || answer.Jira.TeamField != "customfield_10100" {
		t.Errorf("answer %+v, %v", answer, err)
	}
}

// The lanes are named as the workflow names its statuses, Workbench's own lanes as ever; the to-do
// lane by the first reopen status while Jira is on.
func TestLaneNames(t *testing.T) {
	neutral := workflow{start: "In Progress", reopen: []string{"To Do", "Backlog"}, path: []string{"To Do", "In Progress", "In Review", "Ready to Ship"},
		review: "In Review", merged: "Ready to Ship", past: []string{"Released"}, staged: "Released", jira: true}
	reopen := neutral
	reopen.reopen = []string{"Backlog"}
	jiraOff := reopen
	jiraOff.jira = false
	bare := workflow{start: "In Progress", reopen: []string{"To Do"}}
	for _, tc := range []struct {
		w    workflow
		want map[string]string
	}{
		{neutral, map[string]string{"todo": "To Do", "in-review": "In Review", "merged": "Ready to Ship", "staging": "Released", "research": "Research", "awaiting-review": "Awaiting review"}},
		{reopen, map[string]string{"todo": "Backlog"}},
		{jiraOff, map[string]string{"todo": "To Do"}},
		{bare, map[string]string{"todo": "To Do", "in-review": "In review", "merged": "Merged", "staging": "", "done": "Done", "parked": "Parked", "sessions": "Sessions"}},
	} {
		for id, want := range tc.want {
			if got := tc.w.laneName(id); got != want {
				t.Errorf("%+v: laneName(%s) = %q, want %q", tc.w, id, got, want)
			}
		}
	}
}

// The Board's stage chips are the workflow's statuses, each over its lanes, named short by their last
// word: none while Jira is off or fewer than two would show.
func TestStages(t *testing.T) {
	w := workflow{start: "In Progress", review: "In Review", merged: "Ready to Ship", staged: "Released", jira: true}
	want := []laneStage{
		{"progress", "In Progress", "Progress", []string{"research", "implementing", "verifying", "awaiting-review"}},
		{"review", "In Review", "Review", []string{"in-review"}},
		{"deploy", "Ready to Ship", "Ship", []string{"merged"}},
		{"staging", "Released", "Released", []string{"staging"}},
	}
	if got := w.stages(); !reflect.DeepEqual(got, want) {
		t.Errorf("stages = %+v", got)
	}
	w.review, w.staged = "", ""
	if got := w.stages(); len(got) != 2 || got[1].ID != "deploy" {
		t.Errorf("without review and staged: %+v", got)
	}
	for _, w := range []workflow{{start: "In Progress", merged: "Ready to Ship"}, {start: "In Progress", jira: true}} {
		if got := w.stages(); got == nil || len(got) != 0 {
			t.Errorf("%+v: stages = %#v, want none", w, got)
		}
	}
}

// The workflow's statuses, as the walks and the board's rules read them, ignoring case.
func TestWorkflow(t *testing.T) {
	c := &config{builtin: &settingDefaults{}, TwgCLI: "/bin/twg", JiraWorkflow: &jiraWorkflowConfig{Path: []string{"To Do", "In Progress", "In Review", "Ready to Ship"},
		ReviewStatus: "In Review", MergedStatus: "Ready to Ship", PastMerged: []string{"Released"}, StagedStatus: "Released"}}
	w := c.jiraWorkflow()
	got := []any{w.start, w.reopenStatus(), w.isMerged(" ready to ship"), w.isMerged("Released"), w.pastMerged("released", "indeterminate"),
		w.pastMerged("Closed", categoryDone), w.inStep("Ready to Ship", "indeterminate"), w.inStep("In Review", "indeterminate"), w.isStaged("RELEASED"),
		w.pathPlace("in review"), w.pathPlace("Released"), w.maxSteps(), w.goal(statusMerged), w.goal(statusInReview), w.goal(statusDone)}
	want := []any{"In Progress", "To Do", true, false, true, true, true, false, true, 2, -1, 3, "Ready to Ship", "In Review", ""}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
	c.TwgCLI = ""
	if w := c.jiraWorkflow(); w.goal(statusMerged) != "" || w.laneName(statusTodo) != "To Do" {
		t.Errorf("Jira off: goal %q, lane %q", w.goal(statusMerged), w.laneName(statusTodo))
	}
	c.JiraWorkflow = &jiraWorkflowConfig{ReopenStatuses: []string{}}
	if w := c.jiraWorkflow(); w.reopenStatus() != "" || w.maxSteps() != 0 || w.start != defaultStartStatus {
		t.Errorf("reopen_statuses []: %+v", w)
	}
}

// The dev env's windows are chosen by the lock's reason, the fallback for any other; its commands fill
// in the ticket tool, the ticket and the reason. Without a ticket tool to take its lock, there is none.
func TestDevEnvironment(t *testing.T) {
	c := &config{builtin: &settingDefaults{}, TicketCLI: "/home/me/bin/tix", DevEnv: &devEnvConfig{Name: "dev", Windows: []devEnvWindow{
		{Match: "baseline", Reason: "baseline", Stop: "Stop capturing the baseline on {env} now."},
		{Reason: "deploy + test", Stop: "Stop deploying and testing on {env} now.", Redo: "redo {key}'s tests."}}}}
	env := c.devEnv()
	got := []string{env.window("Baseline of PROJ-1").Reason, env.window("anything").Reason, env.window("").Reason,
		env.say(env.window("baseline").Stop, "PROJ-1"), env.say(env.fallback().Redo, "PROJ-1"),
		env.waitCommand("tix", "PROJ-1", "deploy + test"), env.waitCommand("tix", "PROJ-1", ""), env.rejoinCommand("tix", "PROJ-1"), env.releaseCommand("tix", "PROJ-1")}
	want := []string{"baseline", "deploy + test", "deploy + test", "Stop capturing the baseline on dev now.", "redo PROJ-1's tests.",
		`tix lock PROJ-1 --wait forever --reason "deploy + test"`, "tix lock PROJ-1 --wait forever", "tix lock PROJ-1", "tix unlock PROJ-1"}
	if !slices.Equal(got, want) {
		t.Errorf("got %q\nwant %q", got, want)
	}
	if got := (&config{builtin: &settingDefaults{}, TicketCLI: "/bin/tix", DevEnv: &devEnvConfig{Name: "qa"}}).devEnv(); got.window("x") != defaultDevEnvWindow ||
		got.say(got.fallback().Stop, "K") != "Stop using qa now." {
		t.Errorf("no windows: %+v", got)
	}
	for _, c := range []*config{{builtin: &settingDefaults{}, DevEnv: &devEnvConfig{Name: "dev"}}, {builtin: &settingDefaults{}, TicketCLI: "/bin/tix", DevEnv: &devEnvConfig{}},
		{builtin: &settingDefaults{}, TicketCLI: "/bin/tix"}} {
		if c.devEnv() != nil {
			t.Errorf("%+v has a dev env", c)
		}
	}
}

// The PR announcement's wording, its defaults where pr_announce leaves it out, its repos in lower
// case and once each.
func TestPRAnnounce(t *testing.T) {
	generic := (&config{builtin: &settingDefaults{}}).prAnnounce()
	if generic.Label != "Copy PR list" || generic.Header != "{key}:[[ {title}]]" || len(generic.Order) != 0 || generic.Names == nil {
		t.Errorf("the defaults: %+v", generic)
	}
	c := &config{builtin: &settingDefaults{}, PRAnnounce: &prAnnounceConfig{Label: "Copy for chat", Order: []string{"Lib", "infra", "LIB"}, Last: []string{"Web"},
		Names: map[string]string{"Infra": "InfraOps"}}}
	p := c.prAnnounce()
	if p.Label != "Copy for chat" || p.Tip != "Copy the PR links:" || !slices.Equal(p.Order, []string{"lib", "infra"}) || !slices.Equal(p.Last, []string{"web"}) ||
		p.Names["infra"] != "InfraOps" {
		t.Errorf("set: %+v", p)
	}
}

// The examples, their defaults filled in, and what they derive.
func TestExamples(t *testing.T) {
	e := (&config{builtin: &settingDefaults{}, Examples: &examplesConfig{IssueKey: "OPS-7", Repo: "acme/web"}}).examples()
	if e.IssueKey != "OPS-7" || e.project() != "OPS" || e.repoName() != "web" || e.File != "api/server.go" || e.CustomField != "customfield_12345" {
		t.Errorf("examples: %+v", e)
	}
}

// Every feature is on for the example profile with twg and gh found, and off for no profile without
// them.
func TestFeatures(t *testing.T) {
	on, off := serverWith(exampleConfig(t)).features(), serverWith(bareConfig(t)).features()
	if !reflect.DeepEqual(on, profileFeatures{true, true, true, true, true, true, true, true, true, true, true, true, true}) || off != (profileFeatures{}) {
		t.Errorf("on %+v\noff %+v", on, off)
	}
}

// -print-config prints every setting with its source, the secrets as <set>, and the values derived
// from them.
func TestPrintConfig(t *testing.T) {
	c := exampleConfig(t)
	c.Password, c.sources["password"] = "pw", sourceConfig
	data, err := printedConfigJSON(c)
	if err != nil {
		t.Fatal(err)
	}
	var printed map[string]configEntry
	if err := json.Unmarshal(data, &printed); err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]configEntry{
		"password":          {"<set>", sourceConfig},
		"ticket_cli":        {"/home/me/bin/tix", sourceConfig},
		"space_docs_folder": {"ticket-docs", sourceProfile},
		"tmux_socket":       {"workbench", sourceDefault},
		"jira_todo_jql":     {`assignee = currentUser() AND statusCategory != Done AND status NOT IN ("Ready to Ship") ORDER BY priority DESC, updated DESC`, sourceDefault},
		"shell":             {"sh", "derived"},
		"docs_name":         {"docs", "derived"},
		"docs_label":        {"~/notes/docs", "derived"},
	} {
		if got := printed[key]; !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v, want %+v", key, got, want)
		}
	}
	ops, _ := printed["operations"].Value.(map[string]any)
	if ops["ticket"] != "skill /ticket" || ops["approve"] != "skill /commit, /draft-pr" || ops["pull_main"] != "prompt @prompts/pull-main.md" ||
		ops["review_round"] != "builtin (defers to /ticket)" || printed["operations"].Source != sourceProfile {
		t.Errorf("operations: %+v", printed["operations"])
	}
	for _, f := range reflect.VisibleFields(configType) {
		if _, ok := printed[jsonName(f)]; f.IsExported() && !ok {
			t.Errorf("-print-config leaves out %s", jsonName(f))
		}
	}
}

// -check-config prints ok, or each problem, and exits 1 then.
func TestCheckConfigCommand(t *testing.T) {
	var out bytes.Buffer
	path := writeConfigFile(t, `{"password":"pw","secret":"s"}`)
	if code := runCheckConfig(path, &out); code != 0 || out.String() != "ok\n" {
		t.Errorf("ok: %d %q", code, out.String())
	}
	out.Reset()
	writeFile(t, path, `{"password":"pw","secret":"s","refresh_every":"soon","dev_env":{"nmae":"x"}}`)
	writeProfile(t, path, `{"listen":"x"}`)
	if code := runCheckConfig(path, &out); code != 1 || strings.Count(out.String(), "\n") != 3 || !strings.Contains(out.String(), "refresh_every") ||
		!strings.Contains(out.String(), `unknown key "dev_env.nmae"`) || !strings.Contains(out.String(), `may not set "listen"`) {
		t.Errorf("problems: %d %q", code, out.String())
	}
	if text := readText(t, path); !strings.Contains(text, `"refresh_every":"soon"`) {
		t.Errorf("-check-config wrote the config: %s", text)
	}
	out.Reset()
	if code := runCheckConfig(writeConfigFile(t, `{"password":`), &out); code != 1 || out.String() == "ok\n" {
		t.Errorf("a config that does not parse: %d %q", code, out.String())
	}
}
