package config

import (
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// The example profile loads as the repo ships it: its prompts check as the templates of their
// operations, and its settings are the neutral team's.
func TestExampleProfileLoads(t *testing.T) {
	c := ExampleConfig(t)
	w, env := c.EffectiveJiraWorkflow(), c.EffectiveDevEnv()
	got := []any{c.ToolName(), env.Name, env.Window("baseline").Reason, env.Window("deploy").Reason, w.ReopenStatus(), w.Review, w.Merged, w.Staged,
		c.EffectiveSpaceDocsFolder(), c.EffectiveGranularRepos(), c.EffectiveExamples().Project(), c.EffectiveOperations().TicketSession(), c.Text("ui.status_exited")}
	want := []any{"tix", "dev", "baseline", "deploy + test", "To Do", "In Review", "Ready to Ship", "Released", "ticket-docs",
		[]string{"api", "worker"}, "PROJ", "/ticket:ticket KEY", "Its session exited before /ticket:ticket added it to the ledger"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
	prompts, err := filepath.Glob(filepath.Join(testkit.ExampleProfile, "prompts", "*.md"))
	if err != nil || len(prompts) != 5 {
		t.Fatalf("prompts %q, %v", prompts, err)
	}
	for _, path := range prompts {
		name := strings.ReplaceAll(strings.TrimSuffix(filepath.Base(path), ".md"), "-", "_")
		o, err := ParseOperation(name, OpValue{Text: "@prompts/" + filepath.Base(path)})
		if err == nil {
			_, err = c.opTemplate(name, o)
		}
		if err != nil {
			t.Errorf("%s: %v", path, err)
		}
	}
	if problems, err := CheckProblems(filepath.Join(filepath.Dir(c.ProfileAt), "config.json")); err != nil || len(problems) > 0 {
		t.Errorf("-check-config of the example: %q, %v", problems, err)
	}
	for _, p := range c.EffectiveSpaceLocalFiles() {
		if strings.Split(p, "/")[0] == c.EffectiveSpaceDocsFolder() {
			t.Errorf("space_local_files %q names the docs folder, which sits beside the worktrees and never in them", p)
		}
	}
	if a := c.EffectivePRAnnounce(); !slices.Equal(a.Order, []string{"lib", "infra", "api"}) || !slices.Equal(a.Last, []string{"web"}) || !reflect.DeepEqual(a.Names, map[string]string{"infra": "InfraOps"}) {
		t.Errorf("pr_announce %+v", a)
	}
	contracts := testkit.ReadText(t, filepath.Join("docs", "contracts.md"))
	if want := "granular repos `" + strings.Join(c.EffectiveGranularRepos(), "` and `") + "`"; !strings.Contains(contracts, want) {
		t.Errorf("contracts.md's vocabulary does not say the example's %s", want)
	}
}

// The lanes are named as the workflow names its statuses, Workbench's own lanes as ever; the to-do
// lane by the first reopen status while Jira is on.
func TestLaneNames(t *testing.T) {
	neutral := Workflow{Start: "In Progress", Reopen: []string{"To Do", "Backlog"}, Path: []string{"To Do", "In Progress", "In Review", "Ready to Ship"},
		Review: "In Review", Merged: "Ready to Ship", Past: []string{"Released"}, Staged: "Released", Jira: true}
	reopen := neutral
	reopen.Reopen = []string{"Backlog"}
	jiraOff := reopen
	jiraOff.Jira = false
	bare := Workflow{Start: "In Progress", Reopen: []string{"To Do"}}
	for _, tc := range []struct {
		w    Workflow
		want map[string]string
	}{
		{neutral, map[string]string{"todo": "To Do", "in-review": "In Review", "merged": "Ready to Ship", "staging": "Released", "research": "Research", "awaiting-review": "Awaiting review"}},
		{reopen, map[string]string{"todo": "Backlog"}},
		{jiraOff, map[string]string{"todo": "To Do"}},
		{bare, map[string]string{"todo": "To Do", "in-review": "In review", "merged": "Merged", "staging": "", "done": "Done", "parked": "Parked", "sessions": "Sessions"}},
	} {
		for id, want := range tc.want {
			if got := tc.w.LaneName(id); got != want {
				t.Errorf("%+v: laneName(%s) = %q, want %q", tc.w, id, got, want)
			}
		}
	}
}

// The Board's stage chips are the workflow's statuses, each over its lanes, named short by their last
// word: none while Jira is off or fewer than two would show.
func TestStages(t *testing.T) {
	w := Workflow{Start: "In Progress", Review: "In Review", Merged: "Ready to Ship", Staged: "Released", Jira: true}
	want := []laneStage{
		{"progress", "In Progress", "Progress", []string{"research", "implementing", "verifying", "awaiting-review"}},
		{"review", "In Review", "Review", []string{"in-review"}},
		{"deploy", "Ready to Ship", "Ship", []string{"merged"}},
		{"staging", "Released", "Released", []string{"staging"}},
	}
	if got := w.Stages(); !reflect.DeepEqual(got, want) {
		t.Errorf("stages = %+v", got)
	}
	w.Review, w.Staged = "", ""
	if got := w.Stages(); len(got) != 2 || got[1].ID != "deploy" {
		t.Errorf("without review and staged: %+v", got)
	}
	for _, w := range []Workflow{{Start: "In Progress", Merged: "Ready to Ship"}, {Start: "In Progress", Jira: true}} {
		if got := w.Stages(); got == nil || len(got) != 0 {
			t.Errorf("%+v: stages = %#v, want none", w, got)
		}
	}
}

// The workflow's statuses, as the walks and the board's rules read them, ignoring case.
func TestWorkflow(t *testing.T) {
	c := &Config{Builtin: &SettingDefaults{}, TwgCLI: "/bin/twg", JiraWorkflow: &JiraWorkflowConfig{Path: []string{"To Do", "In Progress", "In Review", "Ready to Ship"},
		ReviewStatus: "In Review", MergedStatus: "Ready to Ship", PastMerged: []string{"Released"}, StagedStatus: "Released"}}
	w := c.EffectiveJiraWorkflow()
	got := []any{w.Start, w.ReopenStatus(), w.IsMerged(" ready to ship"), w.IsMerged("Released"), w.pastMerged("released", "indeterminate"),
		w.pastMerged("Closed", CategoryDone), w.inStep("Ready to Ship", "indeterminate"), w.inStep("In Review", "indeterminate"), w.isStaged("RELEASED"),
		w.PathPlace("in review"), w.PathPlace("Released"), w.MaxSteps(), w.Goal(keys.StatusMerged), w.Goal(keys.StatusInReview), w.Goal(keys.StatusDone)}
	want := []any{"In Progress", "To Do", true, false, true, true, true, false, true, 2, -1, 3, "Ready to Ship", "In Review", ""}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
	c.TwgCLI = ""
	if w := c.EffectiveJiraWorkflow(); w.Goal(keys.StatusMerged) != "" || w.LaneName(keys.StatusTodo) != "To Do" {
		t.Errorf("Jira off: goal %q, lane %q", w.Goal(keys.StatusMerged), w.LaneName(keys.StatusTodo))
	}
	c.JiraWorkflow = &JiraWorkflowConfig{ReopenStatuses: []string{}}
	if w := c.EffectiveJiraWorkflow(); w.ReopenStatus() != "" || w.MaxSteps() != 0 || w.Start != defaultStartStatus {
		t.Errorf("reopen_statuses []: %+v", w)
	}
}

// The dev env's windows are chosen by the lock's reason, the fallback for any other; its commands fill
// in the ticket tool, the ticket and the reason. Without a ticket tool to take its lock, there is none.
func TestDevEnvironment(t *testing.T) {
	c := &Config{Builtin: &SettingDefaults{}, TicketCLI: "/home/me/bin/tix", DevEnv: &DevEnvConfig{Name: "dev", Windows: []DevEnvWindow{
		{Match: "baseline", Reason: "baseline", Stop: "Stop capturing the baseline on {env} now."},
		{Reason: "deploy + test", Stop: "Stop deploying and testing on {env} now.", Redo: "redo {key}'s tests."}}}}
	env := c.EffectiveDevEnv()
	got := []string{env.Window("Baseline of PROJ-1").Reason, env.Window("anything").Reason, env.Window("").Reason,
		env.Say(env.Window("baseline").Stop, "PROJ-1"), env.Say(env.fallback().Redo, "PROJ-1"),
		env.WaitCommand("tix", "PROJ-1", "deploy + test"), env.WaitCommand("tix", "PROJ-1", ""), env.RejoinCommand("tix", "PROJ-1"), env.releaseCommand("tix", "PROJ-1")}
	want := []string{"baseline", "deploy + test", "deploy + test", "Stop capturing the baseline on dev now.", "redo PROJ-1's tests.",
		`tix lock PROJ-1 --wait forever --reason "deploy + test"`, "tix lock PROJ-1 --wait forever", "tix lock PROJ-1", "tix unlock PROJ-1"}
	if !slices.Equal(got, want) {
		t.Errorf("got %q\nwant %q", got, want)
	}
	if got := (&Config{Builtin: &SettingDefaults{}, TicketCLI: "/bin/tix", DevEnv: &DevEnvConfig{Name: "qa"}}).EffectiveDevEnv(); got.Window("x") != defaultDevEnvWindow ||
		got.Say(got.fallback().Stop, "K") != "Stop using qa now." {
		t.Errorf("no windows: %+v", got)
	}
	for _, c := range []*Config{{Builtin: &SettingDefaults{}, DevEnv: &DevEnvConfig{Name: "dev"}}, {Builtin: &SettingDefaults{}, TicketCLI: "/bin/tix", DevEnv: &DevEnvConfig{}},
		{Builtin: &SettingDefaults{}, TicketCLI: "/bin/tix"}} {
		if c.EffectiveDevEnv() != nil {
			t.Errorf("%+v has a dev env", c)
		}
	}
}

// The PR announcement's wording, its defaults where pr_announce leaves it out, its repos in lower
// case and once each.
func TestPRAnnounce(t *testing.T) {
	generic := (&Config{Builtin: &SettingDefaults{}}).EffectivePRAnnounce()
	if generic.Label != "Copy PR list" || generic.Header != "{key}:[[ {title}]]" || len(generic.Order) != 0 || generic.Names == nil {
		t.Errorf("the defaults: %+v", generic)
	}
	c := &Config{Builtin: &SettingDefaults{}, PRAnnounce: &prAnnounceConfig{Label: "Copy for chat", Order: []string{"Lib", "infra", "LIB"}, Last: []string{"Web"},
		Names: map[string]string{"Infra": "InfraOps"}}}
	p := c.EffectivePRAnnounce()
	if p.Label != "Copy for chat" || p.Tip != "Copy the PR links:" || !slices.Equal(p.Order, []string{"lib", "infra"}) || !slices.Equal(p.Last, []string{"web"}) ||
		p.Names["infra"] != "InfraOps" {
		t.Errorf("set: %+v", p)
	}
}

// The examples, their defaults filled in, and what they derive.
func TestExamples(t *testing.T) {
	e := (&Config{Builtin: &SettingDefaults{}, Examples: &ExamplesConfig{IssueKey: "OPS-7", Repo: "acme/web"}}).EffectiveExamples()
	if e.IssueKey != "OPS-7" || e.Project() != "OPS" || e.RepoName() != "web" || e.File != "api/server.go" || e.CustomField != "customfield_12345" {
		t.Errorf("examples: %+v", e)
	}
}
