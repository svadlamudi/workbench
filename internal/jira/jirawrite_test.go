//go:build darwin || linux

package jira

import (
	"testing"

	"github.com/svadlamudi/workbench/internal/keys"
)

// A create's outcome names the To Do lane as the workflow names it, the generic name where the create
// gave none.
func TestJiraCreatedOutcomeNamesTheLane(t *testing.T) {
	yes, no := true, false
	for _, c := range []struct {
		created JiraCreated
		want    string
	}{
		{JiraCreated{Key: "DEMO-21", Todo: &yes, Lane: "Backlog"}, "Created DEMO-21, in Backlog"},
		{JiraCreated{Key: "DEMO-21", Todo: &no, Lane: "Backlog"}, "Created DEMO-21, which Backlog does not list"},
		{JiraCreated{Key: "DEMO-21", Todo: &yes}, "Created DEMO-21, in To Do"},
	} {
		if got := c.created.Outcome(); got != c.want {
			t.Errorf("%+v: %q, want %q", c.created, got, c.want)
		}
	}
	e, _ := NewExampleJiraWriteEnv(t)
	if lane := e.Srv.Cfg.EffectiveJiraWorkflow().LaneName(keys.StatusTodo); lane != "To Do" {
		t.Errorf("the example workflow's To Do lane is %q", lane)
	}
}

// The key of the issue a create made is read from twg's answer wherever it puts it: data, data's
// issue, a list, or failing those a key field anywhere naming an issue of the project, never the
// parent's. A project twg jira space get answered is read from its data, or its data's project.
func TestCreatedKey(t *testing.T) {
	for _, c := range []struct{ raw, want string }{
		{`{"apiVersion":"v2","data":{"id":"1","key":"DEMO-21","self":"https://api.atlassian.com/ex/jira/c1/rest/api/3/issue/1"}}`, "DEMO-21"},
		{`{"data":[{"key":"DEMO-22"}]}`, "DEMO-22"},
		{`{"data":{"issue":{"key":"DEMO-23"}}}`, "DEMO-23"},
		{`{"data":{"items":[{"ok":true,"data":{"key":"DEMO-24"}}]}}`, "DEMO-24"},
		{`{"data":{"result":{"fields":{"parent":{"key":"DEMO-12"}},"created":[{"issueKey":"DEMO-25"}]}}}`, "DEMO-25"},
		{`{"data":{"result":{"parent":{"key":"DEMO-12"},"other":{"key":"OPS-1"},"note":"key"}}}`, ""},
		{`{"data":{}}`, ""},
		{``, ""},
		{`created DEMO-26`, ""},
	} {
		if got := createdKey([]byte(c.raw), "DEMO", "DEMO-12"); got != c.want {
			t.Errorf("createdKey(%s) = %q, want %q", c.raw, got, c.want)
		}
	}
	for raw, want := range map[string]string{`{"data":{"key":"OPS","name":"Ops"}}`: "OPS", `{"data":{"project":{"key":"OPS"}}}`: "OPS", `{"data":{"id":"10100"}}`: ""} {
		if got := spaceKey([]byte(raw)); got != want {
			t.Errorf("spaceKey(%s) = %q, want %q", raw, got, want)
		}
	}
}
