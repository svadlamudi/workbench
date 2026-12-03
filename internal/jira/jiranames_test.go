//go:build darwin || linux

package jira

import (
	"net/http"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// GET /api/jira/names names what a card shows by ID: a person by twg user get, a team by twg teams get
// with its ARI, default being jira_team's, a type's custom fields and their values by create-metadata.
// What it read it keeps, and reads again only once that is old; a lookup that fails is said in errors,
// the others answered. An ID of another shape, more than jiraNamesMax people and teams, or a project
// without its type are refused before twg runs.
func TestJiraNames(t *testing.T) {
	e, log := NewExampleJiraWriteEnv(t)
	const team = "00000000-0000-4000-8000-000000000001"
	e.Srv.Cfg.JiraTeam = team
	const other = "0b5c2d1e-1111-2222-3333-444455556666"
	route := "/api/jira/names?account=0123456789abcdef01234567&team=default&team=" + other + "&project=DEMO&type=Story"
	rec := testkit.Call(t, e.Mux, "GET", route, nil)
	got := testkit.Decode[jiraNames](t, rec)
	want := jiraNames{Accounts: map[string]string{"0123456789abcdef01234567": "Alice Example"}, Teams: map[string]string{"default": "Widgets team", other: "Widgets team"},
		Fields: map[string]jiraField{"customfield_12345": {Name: "Story points"}, "customfield_10050": {Name: "Component", Values: map[string]string{"10001": "Backend", "10002": "Frontend"}}}}
	if rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Errorf("names: %d %s\nwant %+v", rec.Code, rec.Body, want)
	}
	calls := testkit.ArgsOf(testkit.StandInCalls(t, log))
	slices.SortFunc(calls, func(a, b []string) int { return strings.Compare(strings.Join(a, " "), strings.Join(b, " ")) })
	if wantCalls := [][]string{
		testkit.TwgArgs("jira workitem field create-metadata --space=DEMO --type=Story -o json"),
		testkit.TwgArgs("teams get ari:cloud:identity::team/" + team + " -o json"),
		testkit.TwgArgs("teams get ari:cloud:identity::team/" + other + " -o json"),
		testkit.TwgArgs("user get --account-id=0123456789abcdef01234567 -o json"),
	}; !reflect.DeepEqual(calls, wantCalls) {
		t.Errorf("twg calls:\n%q\nwant:\n%q", calls, wantCalls)
	}
	if rec := testkit.Call(t, e.Mux, "GET", route, nil); rec.Code != http.StatusOK || len(testkit.StandInCalls(t, log)) != 4 {
		t.Errorf("asked again: %d %s, %d twg calls", rec.Code, rec.Body, len(testkit.StandInCalls(t, log)))
	}

	testkit.WriteFile(t, filepath.Join(e.Root, "fail-user"), "")
	rec = testkit.Call(t, e.Mux, "GET", "/api/jira/names?account=123456:00000000-0000-0000-0000-000000000000&team=default", nil)
	if got := testkit.Decode[jiraNames](t, rec); rec.Code != http.StatusOK || len(got.Accounts) != 0 || got.Teams["default"] != "Widgets team" ||
		!slices.Equal(got.Errors, []string{"twg user get: No user with account ID 123456:00000000-0000-0000-0000-000000000000."}) {
		t.Errorf("a person twg cannot name: %d %s", rec.Code, rec.Body)
	}
	e.Srv.Cfg.JiraTeam = ""
	rec = testkit.Call(t, e.Mux, "GET", "/api/jira/names?team=default", nil)
	if got := testkit.Decode[jiraNames](t, rec); rec.Code != http.StatusOK || len(got.Teams) != 0 || len(got.Errors) != 1 || !strings.Contains(got.Errors[0], "jira_team is not set") {
		t.Errorf("default without jira_team: %d %s", rec.Code, rec.Body)
	}

	before := len(testkit.StandInCalls(t, log))
	for _, q := range []string{"account=-p", "account=me", "team=Platform", "project=DEMO", "type=Task", "project=demo&type=Task", "project=DEMO&type=Task;x",
		"account=" + strings.Repeat("a", 65), strings.Repeat("account=a&", jiraNamesMax+1)} {
		if rec := testkit.Call(t, e.Mux, "GET", "/api/jira/names?"+q, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%q: %d %s", q, rec.Code, rec.Body)
		}
	}
	if n := len(testkit.StandInCalls(t, log)); n != before {
		t.Errorf("twg ran %d times for refused requests", n-before)
	}
}

// What twg user get, teams get and create-metadata answer is read loosely, as twg's help gives no shape
// of it: a person's name or displayName, the user's within; a team's displayName, of one or the first
// of a list; the custom fields wherever create-metadata holds them, by fieldId, key or id.
func TestJiraNameShapes(t *testing.T) {
	for raw, want := range map[string]string{
		`{"data":{"accountId":"a","name":"Alice Example"}}`: "Alice Example",
		`{"data":{"user":{"displayName":"Ada Example"}}}`:   "Ada Example",
		`{"data":{"accountId":"a"}}`:                        "",
		`ok: true`:                                          "",
	} {
		if got := personName([]byte(raw)); got != want {
			t.Errorf("personName(%s) = %q, want %q", raw, got, want)
		}
	}
	for raw, want := range map[string]string{
		`{"data":{"id":"x","displayName":"Widgets team"}}`:         "Widgets team",
		`{"data":[{"displayName":"First"},{"displayName":"Two"}]}`: "First",
		`{"data":{"teams":[{"name":"Held"}]}}`:                     "Held",
		`{"data":null}`:                                            "",
	} {
		if got := teamName([]byte(raw)); got != want {
			t.Errorf("teamName(%s) = %q, want %q", raw, got, want)
		}
	}
	got := metadataFields([]byte(`{"data":{"issueTypes":[{"fields":{"customfield_10030":{"key":"customfield_10030","name":"Severity","allowedValues":[{"id":"1","name":"Sev 1"}]},
		"summary":{"key":"summary","name":"Summary"}}}],"more":[{"id":"customfield_10040","name":"Team size"}]}}`))
	if want := map[string]jiraField{"customfield_10030": {Name: "Severity", Values: map[string]string{"1": "Sev 1"}}, "customfield_10040": {Name: "Team size"}}; !reflect.DeepEqual(got, want) {
		t.Errorf("metadataFields = %+v, want %+v", got, want)
	}
	if got, want := teamARI("00000000-0000-4000-8000-000000000001"), "ari:cloud:identity::team/00000000-0000-4000-8000-000000000001"; got != want || teamARI(want) != want {
		t.Errorf("teamARI = %q", got)
	}
}
