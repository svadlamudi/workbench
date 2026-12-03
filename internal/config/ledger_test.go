package config

import (
	"testing"

	"github.com/svadlamudi/workbench/internal/ledger"
)

// A ticket and its issue disagree by the rules of `ticket board`, a finished ticket in step with an
// issue in the workflow's merged status, past it or done; without a merged status, with one done.
func TestJiraMismatch(t *testing.T) {
	jira := func(status, category, resolved string) *ledger.JiraSync {
		return &ledger.JiraSync{Status: status, Category: category, Resolved: resolved}
	}
	w := ExampleWorkflow(t)
	for _, tc := range []struct {
		status string
		jira   *ledger.JiraSync
		want   string
	}{
		{"implementing", jira("Done", "done", "2026-10-01"), "Jira Done on 2026-10-01, board says implementing"},
		{"in-review", jira("Done", "done", ""), "Jira Done, board says in-review"},
		{"merged", jira("In Progress", "indeterminate", ""), "board merged, Jira still In Progress"},
		{"merged", jira("In Review", "indeterminate", ""), "board merged, Jira still In Review"},
		{"merged", jira("Ready to Ship", "indeterminate", ""), ""},
		{"merged", jira("Released", "indeterminate", ""), ""},
		{"merged", jira(" released", "indeterminate", ""), ""},
		{"done", jira("Done", "done", "2026-10-01"), ""},
		{"done", jira("Released", "indeterminate", ""), ""},
		{"done", jira("In Progress", "indeterminate", ""), "board done, Jira still In Progress"},
		{"parked", jira("Released", "indeterminate", ""), "board parked, Jira Released"},
		{"parked", jira("In Progress", "indeterminate", ""), "board parked, Jira In Progress"},
		{"parked", jira("To Do", "new", ""), ""},
		{"todo", jira("In Progress", "indeterminate", ""), "board todo, Jira In Progress"},
		{"todo", jira("Open", "new", ""), ""},
		{"implementing", nil, ""},
	} {
		if got := JiraMismatch(ledger.LedgerTicket{Status: tc.status, JiraSync: tc.jira}, w); got != tc.want {
			t.Errorf("%s vs %+v: %q, want %q", tc.status, tc.jira, got, tc.want)
		}
	}
	generic := (&Config{Builtin: &SettingDefaults{}}).EffectiveJiraWorkflow()
	if got := JiraMismatch(ledger.LedgerTicket{Status: "merged", JiraSync: jira("Ready to Ship", "indeterminate", "")}, generic); got != "board merged, Jira still Ready to Ship" {
		t.Errorf("no merged status: %q", got)
	}
}
