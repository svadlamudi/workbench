//go:build darwin || linux

package main

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// standInTwgWrites plays twg 1.3.8 for the Jira writes of the agent's cards, against DEMO-11 to DEMO-14
// and the issues it creates. It logs each call's arguments, each ended by \037, then \035, what it
// read on stdin, and \036, so that an argument of many lines reads back whole (standInCalls). It reads
// the options of a write as Workbench gives them, --name=value (twgOpt), and no other way. An issue is
// Open unless status-<KEY> names its status, and its links are links-<KEY>'s. A create makes
// next-key's key, DEMO-21 without it, and answers it as twg's create does; create-answers-nothing
// makes it answer no key, the issue made all the same. The To Do lane lists DEMO-11 and the DEMO
// issues created. A transition offers Start Progress (21, to In Progress), Ready for review (31, to In
// Review) and Done (41), and makes the issue's status the one it goes to. A project is visible to
// twg jira space get while space-<PROJECT> exists. twg user get names any account Alice Example, twg
// teams get any team Widgets team, and create-metadata gives Story points and Component, its values
// Backend and Frontend. Files in the env's root make a call fail while they exist: fail-create,
// fail-update, fail-transition, fail-comment, fail-link, fail-get, fail-query, fail-space and
// fail-user; slow-<command>, create or comment, holds that command until the file goes.
const standInTwgWrites = `#!/bin/sh
log=@LOG@ tmp=@TMP@
rec=$(mktemp "$tmp/rec.XXXXXX")
{ for a in "$@"; do printf '%s\037' "$a"; done; printf '\035'; cat; printf '\036'; } > "$rec"
cat "$rec" >> "$log"; rm -f "$rec"
refuse() { printf 'ok: false\nerror:\n  code: "TWG_TOOL_EXECUTION_FAILED"\n  message: "%s"\noutput_files:\n  stdout: "/nonexistent.json"\n' "$1"; exit 1; }
opt() { name=$1; shift; for a in "$@"; do case "$a" in "--$name="*) printf '%s' "${a#*=}"; return 0 ;; esac; done; return 1; }
hold() { while [ -e "$tmp/slow-$1" ]; do sleep 0.05; done; }
known() { case "$1" in DEMO-1[1-4]) return 0 ;; esac; [ -e "$tmp/created-$1" ]; }
unknown() { refuse "Issue $1 does not exist or you do not have permission to see it."; }
status() { if [ -f "$tmp/status-$1" ]; then cat "$tmp/status-$1"; else echo Open; fi; }
category() { case "$1" in Done) echo done ;; Open) echo new ;; *) echo indeterminate ;; esac; }
issue() {
	st=$(status "$1") links='[]'
	if [ -f "$tmp/links-$1" ]; then links=$(cat "$tmp/links-$1"); fi
	printf '{"key":"%s","summary":"Ship %s","status":{"name":"%s","statusCategory":{"key":"%s"}},"priority":{"name":"Medium"},"issuetype":{"name":"Task"},"issuelinks":%s,"self":"https://api.atlassian.com/ex/jira/c1/rest/api/3/issue/1","url":"https://example.atlassian.net/browse/%s"}' \
		"$1" "$1" "$st" "$(category "$st")" "$links" "$1"
}
case "$1 $2 $3" in
'jira space get')
	if [ -e "$tmp/fail-space" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	if [ ! -e "$tmp/space-$4" ]; then refuse "No project could be found with key '$4'."; fi
	printf '{"apiVersion":"v2","command":"jira.space.get","data":{"id":"10100","key":"%s","name":"Project %s"}}\n' "$4" "$4" ;;
'jira workitem query')
	if [ -e "$tmp/fail-query" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	printf '{"data":{"issues":['
	issue DEMO-11
	for f in "$tmp"/created-DEMO-*; do [ -e "$f" ] || continue; printf ','; issue "${f##*/created-}"; done
	printf ']}}\n' ;;
'jira workitem get')
	if [ -e "$tmp/fail-get" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	known "$4" || unknown "$4"
	printf '{"data":['; issue "$4"; printf ']}\n' ;;
'jira workitem create')
	hold create
	if [ -e "$tmp/fail-create" ]; then refuse "Issue type 'Taks' does not exist."; fi
	key=DEMO-21
	if [ -f "$tmp/next-key" ]; then key=$(cat "$tmp/next-key"); fi
	touch "$tmp/created-$key"
	if [ -e "$tmp/create-answers-nothing" ]; then echo '{"apiVersion":"v2","command":"jira.workitem.create","data":{}}'; exit; fi
	printf '{"apiVersion":"v2","command":"jira.workitem.create","data":{"id":"121","key":"%s","self":"https://api.atlassian.com/ex/jira/c1/rest/api/3/issue/121"}}\n' "$key" ;;
'jira workitem update')
	id=$(opt id "$@")
	known "$id" || unknown "$id"
	if [ -e "$tmp/fail-update" ]; then refuse 'The team does not exist.'; fi
	echo "updated $id" ;;
'jira workitem transition')
	id=$(opt id "$@")
	known "$id" || unknown "$id"
	if tid=$(opt transition-id "$@"); then
		if [ -e "$tmp/fail-transition" ]; then refuse 'The transition is not valid for the issue.'; fi
		case "$tid" in 21) to='In Progress' ;; 31) to='In Review' ;; 41) to=Done ;; *) refuse "Transition $tid is not valid." ;; esac
		echo "$to" > "$tmp/status-$id"
		echo "moved $id by $tid"
		exit
	fi
	echo '{"data":{"transitions":[{"id":"21","name":"Start Progress","toName":"In Progress"},{"id":"31","name":"Ready for review","toName":"In Review"},{"id":"41","name":"Done","toName":"Done"}]}}' ;;
'jira workitem comment')
	hold comment
	id=$(opt issue-id "$@")
	known "$id" || unknown "$id"
	if [ -e "$tmp/fail-comment" ]; then refuse 'Comment body can not be empty!'; fi
	echo '{"apiVersion":"v2","command":"jira.workitem.comment.create","data":{"id":"10001"}}' ;;
'jira workitem link')
	id=$(opt id "$@") target=$(opt target-id "$@") type=$(opt link-type-id "$@")
	known "$id" || unknown "$id"
	known "$target" || unknown "$target"
	if [ -e "$tmp/fail-link" ]; then refuse "No issue link type with name '$type' found."; fi
	case "$type" in Blocks) out=blocks in='is blocked by' ;; *) out='relates to' in='relates to' ;; esac
	printf '[{"type":{"name":"%s","inward":"%s","outward":"%s"},"outwardIssue":{"key":"%s","fields":{"summary":"Ship %s","status":{"name":"Open"}}}}]' "$type" "$in" "$out" "$target" "$target" > "$tmp/links-$id"
	echo linked ;;
'user get '*)
	id=$(opt account-id "$@")
	if [ -e "$tmp/fail-user" ]; then refuse "No user with account ID $id."; fi
	printf '{"apiVersion":"v2","command":"user.get","data":{"accountId":"%s","name":"Alice Example","email":"alice@example.com"}}\n' "$id" ;;
'teams get '*)
	printf '{"apiVersion":"v2","command":"teams.get","data":{"id":"%s","displayName":"Widgets team"}}\n' "$3" ;;
'jira workitem field')
	printf '{"apiVersion":"v2","data":{"fields":[{"fieldId":"customfield_12345","name":"Story points","required":false},{"fieldId":"customfield_10050","name":"Component","allowedValues":[{"id":"10001","value":"Backend"},{"id":"10002","value":"Frontend"}]}]}}\n' ;;
*) echo "twg: unknown command $*" >&2; exit 1 ;;
esac
`

// standInCall is a call a stand-in logged: its arguments, and what it read on stdin.
type standInCall struct {
	Args  []string
	Stdin string
}

// standInCalls reads the log of a stand-in that ends each argument with \037, then logs \035, its
// stdin and \036.
func standInCalls(t *testing.T, path string) []standInCall {
	t.Helper()
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var calls []standInCall
	for rec := range strings.SplitSeq(strings.TrimSuffix(string(data), "\x1e"), "\x1e") {
		if rec == "" {
			continue
		}
		args, stdin, _ := strings.Cut(rec, "\x1d")
		calls = append(calls, standInCall{Args: strings.Split(strings.TrimSuffix(args, "\x1f"), "\x1f"), Stdin: stdin})
	}
	return calls
}

// argsOf are the arguments of calls.
func argsOf(calls []standInCall) [][]string {
	out := [][]string{}
	for _, c := range calls {
		out = append(out, c.Args)
	}
	return out
}

// newJiraWriteEnv is a ticket env whose twg is standInTwgWrites, logging to twg-writes.log, its To Do
// lane fetched only when a route or a test asks.
func newJiraWriteEnv(t *testing.T) (*ticketEnv, string) {
	t.Helper()
	e, _ := newJiraEnv(t)
	return e, jiraWriteEnv(t, e)
}

// newExampleJiraWriteEnv is newJiraWriteEnv with the example profile's Jira settings (exampleJira).
func newExampleJiraWriteEnv(t *testing.T) (*ticketEnv, string) {
	t.Helper()
	e, _ := newExampleJiraEnv(t)
	return e, jiraWriteEnv(t, e)
}

// jiraWriteEnv has e's twg be standInTwgWrites, logging to twg-writes.log, which it answers.
func jiraWriteEnv(t *testing.T, e *ticketEnv) string {
	t.Helper()
	log := filepath.Join(e.root, "twg-writes.log")
	writeScript(t, filepath.Join(e.bin, "twg"), standInTwgWrites, "@LOG@", log, "@TMP@", e.root)
	return log
}

// jiraWrite applies a new card of a Jira write (newCard) through its route, and returns the route's
// answer and the twg calls it made.
func ticketEnvJiraWrite(e *ticketEnv, t *testing.T, log, route string, body any) (*httptest.ResponseRecorder, [][]string) {
	t.Helper()
	before := len(standInCalls(t, log))
	rec := e.applyCard(t, "/api/jira/"+route, ticketEnvNewCard(e, t, agentScopeBoard), body)
	return rec, argsOf(standInCalls(t, log)[before:])
}

// writeCard is a card of a write: its conversation and its ref.
type writeCard struct{ conv, ref string }

// newCard is a card of a write the agent proposed in a conversation of scope, in an answer of its own:
// the scope's conversation, made the first time.
func ticketEnvNewCard(e *ticketEnv, t *testing.T, scope string) writeCard {
	t.Helper()
	a := agentsOf(e.srv)
	if a == nil {
		t.Fatal("the agent's routes are off")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	var c *agentConv
	for _, x := range a.conversations() {
		if x.Scope == scope {
			c = x
		}
	}
	if c == nil {
		c = &agentConv{ID: newUUID(), Scope: scope, Agent: agentClaude, Messages: []agentMessage{}}
		a.convs[c.ID] = c
	}
	m := agentMessage{ID: randomHex(4), Role: agentAnswer, Text: "Here it is.\n\n```cb-action\n{}\n```", At: time.Now()}
	c.Messages = append(c.Messages, m)
	return writeCard{conv: c.ID, ref: m.ID + ".0"}
}

// newCardIn is a card of a write the agent proposed in a conversation of a workspace's scope, at root,
// of kind ("" for a chat, agentKindQuestion for a question's), in an answer of its own: that
// conversation, made the first time.
func ticketEnvNewCardIn(e *ticketEnv, t *testing.T, scope, root, kind string) writeCard {
	t.Helper()
	a := agentsOf(e.srv)
	if a == nil {
		t.Fatal("the agent's routes are off")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	var c *agentConv
	for _, x := range a.conversations() {
		if x.Scope == scope && x.Root == root && x.Kind == kind {
			c = x
		}
	}
	if c == nil {
		c = &agentConv{ID: newUUID(), Scope: scope, Root: root, Kind: kind, Agent: agentClaude, Messages: []agentMessage{}}
		a.convs[c.ID] = c
	}
	m := agentMessage{ID: randomHex(4), Role: agentAnswer, Text: "Here it is.\n\n```cb-action\n{}\n```", At: time.Now()}
	c.Messages = append(c.Messages, m)
	return writeCard{conv: c.ID, ref: m.ID + ".0"}
}

// applyCard posts a write's route for a card.
func (e *ticketEnv) applyCard(t *testing.T, route string, card writeCard, body any) *httptest.ResponseRecorder {
	t.Helper()
	return call(t, e.mux, "POST", route+"?"+url.Values{"conv": {card.conv}, "ref": {card.ref}}.Encode(), body)
}

// outcomeOf is what became of a card, as its conversation keeps it.
func ticketEnvOutcomeOf(e *ticketEnv, t *testing.T, card writeCard) agentMessage {
	t.Helper()
	a := agentsOf(e.srv)
	a.mu.Lock()
	defer a.mu.Unlock()
	if m := a.conversations()[card.conv].outcomeOf(card.ref); m != nil {
		return *m
	}
	return agentMessage{}
}

// lastSaid is what the outcome of the last card applied in scope's conversation says, "failed: …"
// for one that failed, "" for no outcome.
func ticketEnvLastSaid(e *ticketEnv, t *testing.T, scope string) string {
	t.Helper()
	a := agentsOf(e.srv)
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, c := range a.conversations() {
		if n := len(c.Messages); c.Scope == scope && n > 0 && c.Messages[n-1].Role == agentApplied {
			if m := c.Messages[n-1]; m.OK == nil || !*m.OK {
				return "failed: " + m.Text
			}
			return c.Messages[n-1].Text
		}
	}
	return ""
}

// todoCall is the twg call fetching the To Do lane.
func (e *ticketEnv) todoCall() []string {
	return []string{"jira", "workitem", "query", "--jql", e.srv.cfg.jiraTodoJQL(), "--fields", withField(todoFields, e.srv.cfg.jiraFields().EpicLink), "-n", todoLimit, "-o", "json"}
}

func twgArgs(s string, more ...string) []string { return append(strings.Fields(s), more...) }

// Every route checks what it is sent before twg runs, refusing it whole (400): keys of Workbench's
// Jira key pattern, a project's key, texts within their caps, labels of one word, account IDs, custom
// fields and the other values of bounded shapes, a request of the route's own action and fields only,
// and a change that changes something. A cross-origin request is refused (403) too.
func TestJiraWriteRefusals(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	long := strings.Repeat("x", maxJiraText+1)
	create := func(more map[string]any) map[string]any {
		body := map[string]any{"project": "DEMO", "type": "Task", "summary": "Export the board"}
		for k, v := range more {
			body[k] = v
		}
		return body
	}
	for _, c := range []struct {
		route string
		body  any
		error string
	}{
		{"create", map[string]any{"type": "Task", "summary": "x"}, `project "" is not a Jira project's key, such as PROJ`},
		{"create", create(map[string]any{"project": "demo"}), "project"},
		{"create", create(map[string]any{"project": "DEMO-1"}), "project"},
		{"create", create(map[string]any{"type": ""}), "type"},
		{"create", create(map[string]any{"type": "Task; rm"}), "type"},
		{"create", create(map[string]any{"summary": ""}), "summary"},
		{"create", create(map[string]any{"summary": "   "}), "summary"},
		{"create", create(map[string]any{"summary": "two\nlines"}), "summary"},
		{"create", create(map[string]any{"summary": strings.Repeat("é", maxJiraSummary+1)}), "summary"},
		{"create", create(map[string]any{"description": long}), "description"},
		{"create", create(map[string]any{"description": "a\x00b"}), "description"},
		{"create", create(map[string]any{"parent": "DEMO"}), `parent "DEMO" is not a Jira key such as PROJ-123`},
		{"create", create(map[string]any{"assignee": "me; rm -rf ~"}), "assignee"},
		{"create", create(map[string]any{"assignee": "-x"}), "assignee"},
		{"create", create(map[string]any{"priority": "High\n"}), "priority"},
		{"create", create(map[string]any{"labels": []string{"two words"}}), "label"},
		{"create", create(map[string]any{"labels": []string{"a,b"}}), "label"},
		{"create", create(map[string]any{"labels": []string{""}}), "label"},
		{"create", create(map[string]any{"labels": slices.Repeat([]string{"x"}, maxJiraLabels+1)}), "labels"},
		{"create", create(map[string]any{"labels": "ui"}), "bad JSON"},
		{"create", create(map[string]any{"team": "Platform"}), "team"},
		{"create", create(map[string]any{"team": "none"}), "team"},
		{"create", create(map[string]any{"team": "default"}), "jira_team"},
		{"create", create(map[string]any{"fields": map[string]any{"summary": "x"}}), "customfield_"},
		{"create", create(map[string]any{"fields": map[string]any{"customfield_12345": nil}}), "customfield_12345"},
		{"create", create(map[string]any{"fields": map[string]any{"customfield_12345": strings.Repeat("x", maxJiraFieldValue)}}), "customfield_12345"},
		{"create", create(map[string]any{"fields": map[string]any{"customfield_12345": []any{[]any{[]any{[]any{[]any{1}}}}}}}), "customfield_12345"},
		{"create", create(map[string]any{"fields": map[string]any{exampleTeamField: "00000000-0000-4000-8000-000000000001"}, "team": "00000000-0000-4000-8000-000000000001"}), exampleTeamField + " is the Team field"},
		{"create", create(map[string]any{"unknown": 1}), "unknown"},
		{"create", create(map[string]any{"action": "jira_update"}), "jira_update"},
		{"create", "not an object", "bad JSON"},
		{"update", map[string]any{"key": "DEMO-11"}, "nothing to change"},
		{"update", map[string]any{"summary": "x"}, "key is needed: a Jira key such as PROJ-123"},
		{"update", map[string]any{"key": "demo-11", "summary": "x"}, "key"},
		{"update", map[string]any{"key": "nt-fix-login", "summary": "x"}, "key"},
		{"update", map[string]any{"key": "https://example.atlassian.net/browse/DEMO-11", "summary": "x"}, "key"},
		{"update", map[string]any{"key": "DEMO-11", "summary": ""}, "summary"},
		{"update", map[string]any{"key": "DEMO-11", "description": "  \n"}, "description"},
		{"update", map[string]any{"key": "DEMO-11", "assignee": "nobody at all"}, "assignee"},
		{"update", map[string]any{"key": "DEMO-11", "add_labels": []string{"needs review"}}, "label"},
		{"update", map[string]any{"key": "DEMO-11", "add_labels": []string{"ui"}, "remove_labels": []string{"ui"}}, "ui"},
		{"update", map[string]any{"key": "DEMO-11", "parent": "DEMO-11"}, "parent"},
		{"update", map[string]any{"key": "DEMO-11", "due": "2026-13-01"}, "due"},
		{"update", map[string]any{"key": "DEMO-11", "due": "tomorrow"}, "due"},
		{"update", map[string]any{"key": "DEMO-11", "sprint": "Sprint\t1"}, "sprint"},
		{"update", map[string]any{"key": "DEMO-11", "sprint": strings.Repeat("s", maxJiraName+1)}, "sprint"},
		{"update", map[string]any{"key": "DEMO-11", "story_points": -1}, "story_points"},
		{"update", map[string]any{"key": "DEMO-11", "story_points": maxStoryPoints + 1}, "story_points"},
		{"update", map[string]any{"key": "DEMO-11", "story_points": "3"}, "bad JSON"},
		{"update", map[string]any{"key": "DEMO-11", "team": "default"}, "jira_team"},
		{"update", map[string]any{"key": "DEMO-11", "fields": map[string]any{}}, "unknown"},
		{"transition", map[string]any{"key": "DEMO-11"}, "to"},
		{"transition", map[string]any{"key": "DEMO-11", "to": "In\nReview"}, "to"},
		{"transition", map[string]any{"key": "DEMO-11", "to": strings.Repeat("s", maxJiraName+1)}, "to"},
		{"transition", map[string]any{"key": "DEMO-11", "to": "Done", "comment": long}, "comment"},
		{"transition", map[string]any{"key": "nope", "to": "Done"}, "key"},
		{"comment", map[string]any{"key": "DEMO-11"}, "body"},
		{"comment", map[string]any{"key": "DEMO-11", "body": " "}, "body"},
		{"comment", map[string]any{"key": "DEMO-11", "body": long}, "body"},
		{"comment", map[string]any{"key": "DEMO-11", "body": "x", "action": "jira_comment", "extra": true}, "extra"},
		{"link", map[string]any{"key": "DEMO-11", "target": "DEMO-11", "type": "Blocks"}, "itself"},
		{"link", map[string]any{"key": "DEMO-11", "target": "DEMO", "type": "Blocks"}, "target"},
		{"link", map[string]any{"key": "DEMO-11", "target": "DEMO-12"}, "type"},
		{"link", map[string]any{"key": "DEMO-11", "target": "DEMO-12", "type": "Blocks\""}, "type"},
	} {
		rec, calls := ticketEnvJiraWrite(e, t, log, c.route, c.body)
		got := decode[map[string]any](t, rec)
		if msg, _ := got["error"].(string); rec.Code != http.StatusBadRequest || !strings.Contains(msg, c.error) || len(calls) != 0 {
			t.Errorf("%s %v: %d %s, twg calls %q; want 400 naming %q", c.route, c.body, rec.Code, rec.Body, calls, c.error)
		}
	}
	for _, route := range []string{"create", "update", "transition", "comment", "link"} {
		req := httptest.NewRequest("POST", "/api/jira/"+route, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		rec := httptest.NewRecorder()
		e.mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s from another site: %d", route, rec.Code)
		}
	}
	if calls := standInCalls(t, log); len(calls) != 0 {
		t.Errorf("twg ran: %q", argsOf(calls))
	}
}

// A server that may not run twg, one a test builds with no twg_cli, answers 503 and runs nothing.
func TestJiraWriteNeedsTwg(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	e.srv.cfg.TwgCLI = ""
	for route, body := range map[string]map[string]any{
		"create":     {"project": "DEMO", "type": "Task", "summary": "x"},
		"update":     {"key": "DEMO-11", "summary": "x"},
		"transition": {"key": "DEMO-11", "to": "Done"},
		"comment":    {"key": "DEMO-11", "body": "x"},
		"link":       {"key": "DEMO-11", "target": "DEMO-12", "type": "Blocks"},
	} {
		if rec, calls := ticketEnvJiraWrite(e, t, log, route, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "twg_cli") || len(calls) != 0 {
			t.Errorf("%s: %d %s, twg calls %q", route, rec.Code, rec.Body, calls)
		}
	}
}

// A create runs twg jira workitem create with exec arguments, its description Markdown, --yes as the
// user's Apply confirms it, and answers the new key and its page; the To Do lane is read again before
// the answer, which says whether the lane lists the new issue. jira_team's team goes on with an update
// once the issue exists. A project of the Board passes without asking Jira; another one passes once
// twg jira space get shows it, and one Jira does not show is refused before anything is created. The
// card's outcome names the key made, whether the To Do lane lists it, by its name, and its address, or
// why it was refused.
func TestJiraCreate(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	const team = "00000000-0000-4000-8000-000000000001"
	e.srv.cfg.JiraTeam = team
	e.srv.cfg.JiraTodoJQL = `project = DEMO AND assignee = currentUser() ORDER BY updated DESC`
	description := "## Why\n\n- users ask for it\n- `csv` is enough\n\n---\nleading --yes stays text"
	rec, calls := ticketEnvJiraWrite(e, t, log, "create", map[string]any{"action": "jira_create", "project": "DEMO", "type": "Story",
		"summary": "  Export the board as CSV ", "description": description, "parent": "DEMO-12", "assignee": "me", "priority": "High",
		"labels": []string{"ui", "export"}, "team": "default", "fields": map[string]any{"customfield_12345": 3, "customfield_10011": map[string]any{"id": "10001"}}})
	if want := `{"key":"DEMO-21","url":"https://example.atlassian.net/browse/DEMO-21","project":"DEMO","type":"Story","summary":"Export the board as CSV","team":"` + team + `","todo":true}`; rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != want {
		t.Errorf("create: %d %s\nwant %s", rec.Code, rec.Body, want)
	}
	want := [][]string{
		{"jira", "workitem", "create", "--space=DEMO", "--type=Story", "--summary=Export the board as CSV", "--description=" + description,
			"--description-format=markdown", "--parent=DEMO-12", "--assignee=me", "--priority=High", "--labels=ui,export",
			`--fields-json={"customfield_10011":{"id":"10001"},"customfield_12345":3}`, "--yes", "-o", "json"},
		twgArgs("jira workitem update --id=DEMO-21 --team=" + team),
		e.todoCall(),
	}
	if !reflect.DeepEqual(calls, want) {
		t.Errorf("twg calls:\n%q\nwant:\n%q", calls, want)
	}
	if keys := todoKeys(jiraOpsOf(e.srv).todoWithout(nil)); !slices.Contains(keys, "DEMO-21") {
		t.Errorf("the To Do lane lists %v", keys)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "Created DEMO-21, in To Do: https://example.atlassian.net/browse/DEMO-21" {
		t.Errorf("the card's outcome %q", got)
	}

	// the least a create takes, in a project the To Do lane's issues name
	e.srv.cfg.JiraTodoJQL = ""
	writeFile(t, filepath.Join(e.root, "next-key"), "DEMO-22")
	rec, calls = ticketEnvJiraWrite(e, t, log, "create", map[string]any{"project": "DEMO", "type": "Task", "summary": "Fix the export", "assignee": "none"})
	if want := `{"key":"DEMO-22","url":"https://example.atlassian.net/browse/DEMO-22","project":"DEMO","type":"Task","summary":"Fix the export","todo":true}`; rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != want {
		t.Errorf("a short create: %d %s", rec.Code, rec.Body)
	}
	if want := [][]string{twgArgs("jira workitem create --space=DEMO --type=Task", "--summary=Fix the export", "--yes", "-o", "json"), e.todoCall()}; !reflect.DeepEqual(calls, want) {
		t.Errorf("a short create's twg calls:\n%q\nwant:\n%q", calls, want)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "Created DEMO-22, in To Do: https://example.atlassian.net/browse/DEMO-22" {
		t.Errorf("a short create's outcome %q", got)
	}

	// another project, which Jira shows: asked first, then created; the lane does not list its issue
	writeFile(t, filepath.Join(e.root, "space-OPS"), "")
	writeFile(t, filepath.Join(e.root, "next-key"), "OPS-7")
	rec, calls = ticketEnvJiraWrite(e, t, log, "create", map[string]any{"project": "OPS", "type": "Bug", "summary": "Rotate the keys"})
	if want := `{"key":"OPS-7","url":"https://example.atlassian.net/browse/OPS-7","project":"OPS","type":"Bug","summary":"Rotate the keys","todo":false}`; rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != want {
		t.Errorf("another project's create: %d %s", rec.Code, rec.Body)
	}
	if want := [][]string{twgArgs("jira space get OPS -o json"), twgArgs("jira workitem create --space=OPS --type=Bug", "--summary=Rotate the keys", "--yes", "-o", "json"), e.todoCall()}; !reflect.DeepEqual(calls, want) {
		t.Errorf("another project's twg calls:\n%q\nwant:\n%q", calls, want)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "Created OPS-7, which To Do does not list: https://example.atlassian.net/browse/OPS-7" {
		t.Errorf("another project's outcome %q", got)
	}

	// a project Jira does not show: refused, nothing created
	rec, calls = ticketEnvJiraWrite(e, t, log, "create", map[string]any{"project": "NOPE", "type": "Task", "summary": "x"})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest ||
		got["error"] != "NOPE is not a project of the Board, and Jira shows you no such project: twg jira space get: No project could be found with key 'NOPE'." {
		t.Errorf("a project out of scope: %d %s", rec.Code, rec.Body)
	}
	if want := [][]string{twgArgs("jira space get NOPE -o json")}; !reflect.DeepEqual(calls, want) {
		t.Errorf("a project out of scope, twg calls %q", calls)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "failed: NOPE is not a project of the Board, and Jira shows you no such project: twg jira space get: No project could be found with key 'NOPE'." {
		t.Errorf("a project out of scope's outcome %q", got)
	}
}

// A create twg refuses answers twg's own words (502), and nothing after it runs. One whose answer names
// no key went through all the same, so its error says to look in Jira before creating it again, and
// the lane is read again. What fails after the issue exists, its team or the lane, is a warning of a
// create that went through, and a lane not read says nothing of whether it lists the issue.
func TestJiraCreateFails(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	e.srv.cfg.JiraTeam = "00000000-0000-4000-8000-000000000001"
	body := map[string]any{"project": "DEMO", "type": "Taks", "summary": "Export the board"}
	jiraOpsOf(e.srv).fetchTodo(t.Context())
	writeFile(t, filepath.Join(e.root, "fail-create"), "")
	rec, calls := ticketEnvJiraWrite(e, t, log, "create", body)
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "twg jira workitem create: Issue type 'Taks' does not exist." || len(calls) != 1 {
		t.Errorf("a create refused: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "failed: twg jira workitem create: Issue type 'Taks' does not exist." {
		t.Errorf("a create refused, its outcome %q", got)
	}
	if err := os.Remove(filepath.Join(e.root, "fail-create")); err != nil {
		t.Fatal(err)
	}

	writeFile(t, filepath.Join(e.root, "create-answers-nothing"), "")
	rec, calls = ticketEnvJiraWrite(e, t, log, "create", body)
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway ||
		got["error"] != "twg jira workitem create went through, but its answer names no issue key: look for the issue in Jira before creating it again" ||
		len(calls) != 2 || calls[1][2] != "query" {
		t.Errorf("a create answering no key: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	if err := os.Remove(filepath.Join(e.root, "create-answers-nothing")); err != nil {
		t.Fatal(err)
	}

	writeFile(t, filepath.Join(e.root, "next-key"), "DEMO-23")
	writeFile(t, filepath.Join(e.root, "fail-update"), "")
	writeFile(t, filepath.Join(e.root, "fail-query"), "")
	rec, calls = ticketEnvJiraWrite(e, t, log, "create", map[string]any{"project": "DEMO", "type": "Task", "summary": "Export the board", "team": "default"})
	got := decode[map[string]any](t, rec)
	if rec.Code != http.StatusOK || got["key"] != "DEMO-23" || got["url"] != "https://example.atlassian.net/browse/DEMO-23" || got["todo"] != nil || got["team"] != nil ||
		got["warning"] != "created DEMO-23, but could not set its team: twg jira workitem update: The team does not exist; the To Do lane could not be read again: twg jira workitem query: twg: the token expired" {
		t.Errorf("a create whose team and lane failed: %d %s", rec.Code, rec.Body)
	}
	if len(calls) != 3 {
		t.Errorf("twg calls %q", calls)
	}
	if want := "Created DEMO-23; could not set its team: twg jira workitem update: The team does not exist; the To Do lane could not be read again: " +
		"twg jira workitem query: twg: the token expired: https://example.atlassian.net/browse/DEMO-23"; ticketEnvLastSaid(e, t, agentScopeBoard) != want {
		t.Errorf("a create whose team and lane failed, its outcome %q\nwant %q", ticketEnvLastSaid(e, t, agentScopeBoard), want)
	}
}

// An update changes the fields it names, and only those, with exec arguments: the description as
// Markdown, labels added and removed apart, and none clearing a parent, a team, a due date or a
// sprint. It forgets what was read of the issue and has the To Do lane fetched again. Its outcome
// words each change as the card's title does, a person or a team by the name Workbench read of them.
func TestJiraUpdate(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	const team = "ari:cloud:identity::team/00000000-0000-4000-8000-000000000001"
	e.srv.cfg.JiraTeam = team
	jiraOpsOf(e.srv).fetchTodo(t.Context())
	for _, c := range []struct {
		name    string
		body    map[string]any
		args    []string
		changed []string
		said    string
	}{
		{"every field", map[string]any{"action": "jira_update", "key": "DEMO-11", "summary": "Export as CSV", "description": "- one\n- two",
			"assignee": "123456:00000000-0000-0000-0000-000000000000", "priority": "Highest", "add_labels": []string{"ui", "csv"},
			"remove_labels": []string{"wip"}, "parent": "DEMO-12", "team": "default", "due": "2026-11-02", "sprint": "DEMO Sprint 42", "story_points": 2.5},
			[]string{"jira", "workitem", "update", "--id=DEMO-11", "--summary=Export as CSV", "--description=- one\n- two", "--description-format=markdown",
				"--assignee=123456:00000000-0000-0000-0000-000000000000", "--priority=Highest", "--add-labels=ui,csv", "--remove-labels=wip",
				"--parent=DEMO-12", "--team=" + team, "--due-date=2026-11-02", "--sprint=DEMO Sprint 42", "--story-points=2.5"},
			[]string{"summary", "description", "assignee", "priority", "labels", "parent", "team", "due", "sprint", "story_points"},
			"Updated DEMO-11: summary, description, assign to an account Workbench could not name (123456:00000000-0000-0000-0000-000000000000), priority Highest, " +
				"+ labels ui, csv, − label wip, parent DEMO-12, jira_team's team, due 2026-11-02, sprint DEMO Sprint 42, 2.5 story points"},
		{"clearing", map[string]any{"key": "DEMO-12", "assignee": "none", "parent": "none", "team": "none", "due": "none", "sprint": "none", "story_points": 0},
			twgArgs("jira workitem update --id=DEMO-12 --assignee=none --parent=none --team=none --due-date=none --sprint=none --story-points=0"),
			[]string{"assignee", "parent", "team", "due", "sprint", "story_points"},
			"Updated DEMO-12: unassign, no parent, no team, no due date, no sprint, 0 story points"},
		{"yours", map[string]any{"key": "DEMO-13", "assignee": "me"}, twgArgs("jira workitem update --id=DEMO-13 --assignee=me"), []string{"assignee"},
			"Updated DEMO-13: assign to you"},
		{"named", map[string]any{"key": "DEMO-14", "assignee": "0123456789abcdef01234567", "team": "default", "story_points": 1},
			twgArgs("jira workitem update --id=DEMO-14 --assignee=0123456789abcdef01234567 --team=" + team + " --story-points=1"), []string{"assignee", "team", "story_points"},
			"Updated DEMO-14: assign to Alice Example, team Widgets team, 1 story point"},
	} {
		if c.name == "named" {
			if rec := call(t, e.mux, "GET", "/api/jira/names?account=0123456789abcdef01234567&team=default", nil); rec.Code != http.StatusOK {
				t.Fatalf("names: %d %s", rec.Code, rec.Body)
			}
		}
		jiraOpsOf(e.srv).mu.Lock()
		jiraOpsOf(e.srv).issues[c.body["key"].(string)] = cachedIssue{at: time.Now(), issue: &jiraIssue{}}
		jiraOpsOf(e.srv).mu.Unlock()
		for len(jiraOpsOf(e.srv).kick) > 0 {
			<-jiraOpsOf(e.srv).kick
		}
		rec, calls := ticketEnvJiraWrite(e, t, log, "update", c.body)
		got := decode[jiraUpdated](t, rec)
		key := c.body["key"].(string)
		if rec.Code != http.StatusOK || got.Key != key || got.URL != "https://example.atlassian.net/browse/"+key || !slices.Equal(got.Changed, c.changed) {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
		if want := [][]string{c.args}; !reflect.DeepEqual(calls, want) {
			t.Errorf("%s, twg calls:\n%q\nwant:\n%q", c.name, calls, want)
		}
		if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != c.said {
			t.Errorf("%s, the outcome %q\nwant %q", c.name, got, c.said)
		}
		jiraOpsOf(e.srv).mu.Lock()
		_, kept := jiraOpsOf(e.srv).issues[key]
		jiraOpsOf(e.srv).mu.Unlock()
		if kept || len(jiraOpsOf(e.srv).kick) != 1 {
			t.Errorf("%s: the issue read is kept %v, %d refetches asked for", c.name, kept, len(jiraOpsOf(e.srv).kick))
		}
	}

	rec, calls := ticketEnvJiraWrite(e, t, log, "update", map[string]any{"key": "DEMO-15", "summary": "x"})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["key"] != "DEMO-15" ||
		got["error"] != "twg jira workitem update: Issue DEMO-15 does not exist or you do not have permission to see it." || len(calls) != 1 {
		t.Errorf("an issue Jira does not have: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "failed: twg jira workitem update: Issue DEMO-15 does not exist or you do not have permission to see it." {
		t.Errorf("an issue Jira does not have, the outcome %q", got)
	}
}

// An issue's page is told from what Workbench read of its site already, the To Do lane's, else from
// jira_rest's site, else as Jira answers a read of the issue.
func TestJiraWriteURL(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	rec, calls := ticketEnvJiraWrite(e, t, log, "comment", map[string]any{"key": "DEMO-13", "body": "Looks good"})
	if got := decode[jiraWritten](t, rec); rec.Code != http.StatusOK || got.URL != "https://example.atlassian.net/browse/DEMO-13" || len(calls) != 2 ||
		!slices.Equal(calls[1], twgArgs("jira workitem get DEMO-13 --fields status -o json")) {
		t.Errorf("read from Jira: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	e.srv.cfg.JiraREST = &jiraRESTConfig{Site: "rest.example.net", Email: "you@example.com", Keychain: "workbench-jira"}
	rec, calls = ticketEnvJiraWrite(e, t, log, "comment", map[string]any{"key": "DEMO-13", "body": "Looks good"})
	if got := decode[jiraWritten](t, rec); got.URL != "https://rest.example.net/browse/DEMO-13" || len(calls) != 1 {
		t.Errorf("jira_rest's site: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	jiraOpsOf(e.srv).fetchTodo(t.Context())
	rec, calls = ticketEnvJiraWrite(e, t, log, "comment", map[string]any{"key": "DEMO-14", "body": "Looks good"})
	if got := decode[jiraWritten](t, rec); got.URL != "https://example.atlassian.net/browse/DEMO-14" || len(calls) != 1 {
		t.Errorf("the lane's site: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
}

// A transition moves the issue to the status named through a transition Jira offers from where the
// issue is now, by the status it goes to, else by its name, ignoring case; it lists them, reads the
// status, makes the one chosen with its comment as Markdown, reads the status again and has the board
// show it. An issue there already is left as it is, a status no transition goes to is refused (409)
// naming those Jira offers, and twg refusing the move answers its words (502).
func TestJiraTransition(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	jiraOpsOf(e.srv).fetchTodo(t.Context())
	list := func(key string) []string { return twgArgs("jira workitem transition --id=" + key + " -o json") }
	read := func(key string) []string { return twgArgs("jira workitem get " + key + " --fields status -o json") }
	for _, c := range []struct {
		name   string
		body   map[string]any
		answer jiraTransitioned
		twg    [][]string
		said   string
	}{
		{"by its status, with a comment", map[string]any{"action": "jira_transition", "key": "DEMO-11", "to": "in review", "comment": "Ready:\n\n- see the PR"},
			jiraTransitioned{Key: "DEMO-11", URL: "https://example.atlassian.net/browse/DEMO-11", From: "Open", To: "In Review", Transition: "Ready for review", Moved: true},
			[][]string{list("DEMO-11"), read("DEMO-11"), twgArgs("jira workitem transition --id=DEMO-11 --transition-id=31", "--transition-comment=Ready:\n\n- see the PR",
				"--transition-comment-format=markdown"), read("DEMO-11")}, "Moved DEMO-11 from Open to In Review in Jira"},
		{"by its name", map[string]any{"key": "DEMO-12", "to": "Start Progress"},
			jiraTransitioned{Key: "DEMO-12", URL: "https://example.atlassian.net/browse/DEMO-12", From: "Open", To: "In Progress", Transition: "Start Progress", Moved: true},
			[][]string{list("DEMO-12"), read("DEMO-12"), twgArgs("jira workitem transition --id=DEMO-12 --transition-id=21"), read("DEMO-12")},
			"Moved DEMO-12 from Open to In Progress in Jira"},
		{"there already", map[string]any{"key": "DEMO-12", "to": "In Progress"},
			jiraTransitioned{Key: "DEMO-12", URL: "https://example.atlassian.net/browse/DEMO-12", From: "In Progress", To: "In Progress"},
			[][]string{list("DEMO-12"), read("DEMO-12")}, "DEMO-12 is In Progress already, so it was not moved"},
		{"there already, with a comment", map[string]any{"key": "DEMO-12", "to": "In Progress", "comment": "Started"},
			jiraTransitioned{Key: "DEMO-12", URL: "https://example.atlassian.net/browse/DEMO-12", From: "In Progress", To: "In Progress",
				Warning: "DEMO-12 is In Progress already, so it was not moved, and the comment, which goes with a move, was not posted"},
			[][]string{list("DEMO-12"), read("DEMO-12")}, "DEMO-12 is In Progress already, so it was not moved, and the comment, which goes with a move, was not posted"},
	} {
		for len(jiraOpsOf(e.srv).kick) > 0 {
			<-jiraOpsOf(e.srv).kick
		}
		rec, calls := ticketEnvJiraWrite(e, t, log, "transition", c.body)
		if got := decode[jiraTransitioned](t, rec); rec.Code != http.StatusOK || got != c.answer {
			t.Errorf("%s: %d %s\nwant %+v", c.name, rec.Code, rec.Body, c.answer)
		}
		if !reflect.DeepEqual(calls, c.twg) {
			t.Errorf("%s, twg calls:\n%q\nwant:\n%q", c.name, calls, c.twg)
		}
		if c.answer.Moved && len(jiraOpsOf(e.srv).kick) != 1 {
			t.Errorf("%s: no refetch asked for", c.name)
		}
		if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != c.said {
			t.Errorf("%s, the outcome %q\nwant %q", c.name, got, c.said)
		}
	}
	jiraOpsOf(e.srv).mu.Lock()
	read11 := jiraOpsOf(e.srv).reads["DEMO-11"]
	jiraOpsOf(e.srv).mu.Unlock()
	if read11.status != "In Review" || read11.category != categoryInProgress {
		t.Errorf("the board shows DEMO-11 %+v", read11)
	}

	rec, calls := ticketEnvJiraWrite(e, t, log, "transition", map[string]any{"key": "DEMO-13", "to": "Won't Do"})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusConflict || got["key"] != "DEMO-13" ||
		got["error"] != "no transition to Won't Do for DEMO-13 from Open; Jira offers Start Progress (to In Progress), Ready for review (to In Review) and Done (to Done)" ||
		!reflect.DeepEqual(calls, [][]string{list("DEMO-13"), read("DEMO-13")}) {
		t.Errorf("no such transition: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); !strings.HasPrefix(got, "failed: no transition to Won't Do for DEMO-13 from Open; Jira offers ") {
		t.Errorf("no such transition, the outcome %q", got)
	}
	writeFile(t, filepath.Join(e.root, "fail-transition"), "")
	rec, calls = ticketEnvJiraWrite(e, t, log, "transition", map[string]any{"key": "DEMO-13", "to": "Done"})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "twg jira workitem transition: The transition is not valid for the issue." || len(calls) != 3 {
		t.Errorf("a move refused: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
}

// A comment goes as Markdown, with exec arguments; it forgets what was read of the issue.
func TestJiraComment(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	jiraOpsOf(e.srv).fetchTodo(t.Context())
	body := "Blocked on **DEMO-12**:\n\n```go\nx := 1\n```\n--body-format html"
	jiraOpsOf(e.srv).mu.Lock()
	jiraOpsOf(e.srv).issues["DEMO-11"] = cachedIssue{at: time.Now(), issue: &jiraIssue{}}
	jiraOpsOf(e.srv).mu.Unlock()
	rec, calls := ticketEnvJiraWrite(e, t, log, "comment", map[string]any{"action": "jira_comment", "key": "DEMO-11", "body": body})
	if want := `{"key":"DEMO-11","url":"https://example.atlassian.net/browse/DEMO-11"}`; rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != want {
		t.Errorf("comment: %d %s", rec.Code, rec.Body)
	}
	if want := [][]string{{"jira", "workitem", "comment", "create", "--issue-id=DEMO-11", "--body=" + body, "--body-format=markdown"}}; !reflect.DeepEqual(calls, want) {
		t.Errorf("twg calls:\n%q\nwant:\n%q", calls, want)
	}
	jiraOpsOf(e.srv).mu.Lock()
	_, kept := jiraOpsOf(e.srv).issues["DEMO-11"]
	jiraOpsOf(e.srv).mu.Unlock()
	if kept {
		t.Error("the issue read before the comment is kept")
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "Commented on DEMO-11" {
		t.Errorf("the outcome %q", got)
	}
	writeFile(t, filepath.Join(e.root, "fail-comment"), "")
	rec, _ = ticketEnvJiraWrite(e, t, log, "comment", map[string]any{"key": "DEMO-11", "body": "x"})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "twg jira workitem comment create: Comment body can not be empty!" {
		t.Errorf("a comment refused: %d %s", rec.Code, rec.Body)
	}
}

// A link links the two issues with the link type named, then reads the issue's links back, and the
// answer says how Jira words the link from the issue's side; both issues' reads are forgotten.
func TestJiraLink(t *testing.T) {
	e, log := newExampleJiraWriteEnv(t)
	jiraOpsOf(e.srv).fetchTodo(t.Context())
	rec, calls := ticketEnvJiraWrite(e, t, log, "link", map[string]any{"action": "jira_link", "key": "DEMO-11", "target": "DEMO-12", "type": "Blocks"})
	if want := `{"key":"DEMO-11","url":"https://example.atlassian.net/browse/DEMO-11","target":"DEMO-12","type":"Blocks","relation":"blocks"}`; rec.Code != http.StatusOK ||
		strings.TrimSpace(rec.Body.String()) != want {
		t.Errorf("link: %d %s", rec.Code, rec.Body)
	}
	if want := [][]string{twgArgs("jira workitem link workitem --id=DEMO-11 --target-id=DEMO-12 --link-type-id=Blocks"),
		twgArgs("jira workitem get DEMO-11 --fields issuelinks -o json")}; !reflect.DeepEqual(calls, want) {
		t.Errorf("twg calls:\n%q\nwant:\n%q", calls, want)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "Linked DEMO-11: blocks DEMO-12" {
		t.Errorf("the outcome %q", got)
	}
	writeFile(t, filepath.Join(e.root, "fail-get"), "")
	rec, _ = ticketEnvJiraWrite(e, t, log, "link", map[string]any{"key": "DEMO-13", "target": "DEMO-14", "type": "Relates"})
	if got := decode[jiraLinked](t, rec); rec.Code != http.StatusOK || got.Relation != "" ||
		got.Warning != "linked, but reading DEMO-13's links back failed: twg jira workitem get: twg: the token expired" {
		t.Errorf("a link not read back: %d %s", rec.Code, rec.Body)
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "Linked DEMO-13: relates to DEMO-14; linked, but reading DEMO-13's links back failed: twg jira workitem get: twg: the token expired" {
		t.Errorf("a link not read back, the outcome %q", got)
	}
	writeFile(t, filepath.Join(e.root, "fail-link"), "")
	rec, calls = ticketEnvJiraWrite(e, t, log, "link", map[string]any{"key": "DEMO-11", "target": "DEMO-12", "type": "Blocked"})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "twg jira workitem link workitem: No issue link type with name 'Blocked' found." || len(calls) != 1 {
		t.Errorf("a link refused: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
}

// twgRootOption is an option of twg's root command, as twg --help lists them: its name, and whether
// it takes a value, "required", "optional", or "" for a flag.
type twgRootOption struct{ name, value string }

// twgRootOptions are twg 1.3.8's root options, by each of their names.
var twgRootOptions = map[string]twgRootOption{
	"-u": {"user", "required"}, "--user": {"user", "required"}, "-s": {"site", "required"}, "--site": {"site", "required"},
	"-p": {"profile", "required"}, "--profile": {"profile", "required"}, "-o": {"output", "required"}, "--output": {"output", "required"},
	"--api-version": {"api-version", "required"}, "--timeout-ms": {"timeout-ms", "required"}, "--output-summary": {"output-summary", "optional"},
	"--agent-fields": {"agent-fields", "required"}, "--select": {"select", "required"}, "--usage-counts": {"usage-counts", ""},
	"--output-shape": {"output-shape", "required"}, "-h": {"help", ""}, "--help": {"help", ""},
}

// twgRead reads a twg command line as twg's root command does, commander's way, as its help shows,
// its options not positional: its own options wherever they stand, the value of one the argument
// after it whatever that is, or attached, -pX, or after =, --site=X; a flag grouped with what follows
// it, -hX, read as -h then -X; every other argument left to the command, in order.
func twgRead(argv []string) (root map[string]string, rest []string) {
	root = map[string]string{}
	args := slices.Clone(argv)
	isOption := func(s string) bool { return len(s) > 1 && s[0] == '-' }
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			return root, append(rest, args[i:]...)
		}
		if o, ok := twgRootOptions[arg]; ok {
			switch {
			case o.value == "required" && i+1 < len(args):
				i++
				root[o.name] = args[i]
			case o.value == "optional" && i+1 < len(args) && !isOption(args[i+1]):
				i++
				root[o.name] = args[i]
			default:
				root[o.name] = ""
			}
			continue
		}
		if len(arg) > 2 && arg[0] == '-' && arg[1] != '-' {
			if o, ok := twgRootOptions[arg[:2]]; ok {
				if o.value != "" {
					root[o.name] = arg[2:]
				} else {
					root[o.name] = ""
					args[i] = "-" + arg[2:]
					i--
				}
				continue
			}
		}
		if name, value, ok := strings.Cut(arg, "="); ok && strings.HasPrefix(name, "--") {
			if o, ok := twgRootOptions[name]; ok && o.value != "" {
				root[o.name] = value
				continue
			}
		}
		rest = append(rest, arg)
	}
	return root, rest
}

// twgWriteWords are the words of the commands of Jira's writes.
var twgWriteWords = [][]string{{"jira", "workitem", "create"}, {"jira", "workitem", "update"}, {"jira", "workitem", "transition"},
	{"jira", "workitem", "comment", "create"}, {"jira", "workitem", "link", "workitem"}}

// twgOptions reads what twg's root command left a write's command: its words, then each option as
// --name=value, or the flag --yes; it answers the options by name, or why the command reads them
// otherwise.
func twgOptions(rest []string) (map[string]string, error) {
	i := slices.IndexFunc(twgWriteWords, func(words []string) bool { return len(rest) >= len(words) && slices.Equal(rest[:len(words)], words) })
	if i < 0 {
		return nil, fmt.Errorf("no write's command: %q", rest)
	}
	opts := map[string]string{}
	for _, arg := range rest[len(twgWriteWords[i]):] {
		name, value, ok := strings.Cut(arg, "=")
		switch {
		case arg == "--yes":
			opts["yes"] = ""
		case !ok || !strings.HasPrefix(name, "--") || len(name) < 3:
			return nil, fmt.Errorf("%q gives no option with its value", arg)
		default:
			opts[strings.TrimPrefix(name, "--")] = value
		}
	}
	return opts, nil
}

// twg's root command takes its own options wherever they stand on the line (twgRead). Each write
// gives every value with its option in one argument, --name=value, so that a text starting like one
// of the root's options, -o json…, -pX, --profile=…, --site=…, -uX, reaches the option it is for,
// whole, and the root gets -o json alone, if anything; a label or a sprint starting with a hyphen is
// refused, as the page refuses it.
func TestJiraWritesReadAsWritten(t *testing.T) {
	const team = "00000000-0000-4000-8000-000000000001"
	for _, c := range []struct {
		name, route string
		body        map[string]any
		want        map[string]string // the options of the write, as twg's command reads them
	}{
		{"a summary about a flag", "create", map[string]any{"project": "DEMO", "type": "Task", "summary": "-o json output is ignored"},
			map[string]string{"space": "DEMO", "type": "Task", "summary": "-o json output is ignored", "yes": ""}},
		{"every field of a create", "create", map[string]any{"project": "DEMO", "type": "Task", "summary": "--profile=personal", "description": "-pre-existing exports break\n\n--site=x",
			"parent": "DEMO-12", "assignee": "0123456789abcdef01234567", "priority": "High", "labels": []string{"p-1", "s=2"}, "team": team, "fields": map[string]any{"customfield_12345": "-o"}},
			map[string]string{"space": "DEMO", "type": "Task", "summary": "--profile=personal", "description": "-pre-existing exports break\n\n--site=x", "description-format": "markdown",
				"parent": "DEMO-12", "assignee": "0123456789abcdef01234567", "priority": "High", "labels": "p-1,s=2", "fields-json": `{"customfield_12345":"-o"}`, "yes": ""}},
		{"a comment naming a profile", "comment", map[string]any{"key": "DEMO-11", "body": "--profile=personal"},
			map[string]string{"issue-id": "DEMO-11", "body": "--profile=personal", "body-format": "markdown"}},
		{"an updated summary naming a site", "update", map[string]any{"key": "DEMO-11", "summary": "--site=other.atlassian.net", "priority": "High"},
			map[string]string{"id": "DEMO-11", "summary": "--site=other.atlassian.net", "priority": "High"}},
		{"every field of an update", "update", map[string]any{"key": "DEMO-11", "description": "-u me", "assignee": "me", "add_labels": []string{"a-"}, "remove_labels": []string{"b"},
			"parent": "none", "team": "none", "due": "2026-11-02", "sprint": "Sprint -o 4", "story_points": 3},
			map[string]string{"id": "DEMO-11", "description": "-u me", "description-format": "markdown", "assignee": "me", "add-labels": "a-", "remove-labels": "b", "parent": "none",
				"team": "none", "due-date": "2026-11-02", "sprint": "Sprint -o 4", "story-points": "3"}},
		{"a transition's comment", "transition", map[string]any{"key": "DEMO-11", "to": "In Review", "comment": "-uops@example.com moved it"},
			map[string]string{"id": "DEMO-11", "transition-id": "31", "transition-comment": "-uops@example.com moved it", "transition-comment-format": "markdown"}},
		{"a link", "link", map[string]any{"key": "DEMO-11", "target": "DEMO-12", "type": "Relates"},
			map[string]string{"id": "DEMO-11", "target-id": "DEMO-12", "link-type-id": "Relates"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, log := newExampleJiraWriteEnv(t)
			e.srv.cfg.JiraTeam = team
			writeFile(t, filepath.Join(e.root, "space-DEMO"), "")
			rec, calls := ticketEnvJiraWrite(e, t, log, c.route, c.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("%d %s", rec.Code, rec.Body)
			}
			var write map[string]string // the first write, a transition's move rather than its list
			for _, call := range calls {
				root, rest := twgRead(call)
				if len(root) > 1 || len(root) == 1 && root["output"] != "json" {
					t.Errorf("twg's root reads %q as its own %v", call, root)
				}
				opts, err := twgOptions(rest)
				switch {
				case err != nil && slices.ContainsFunc(twgWriteWords, func(words []string) bool { return len(call) >= len(words) && slices.Equal(call[:len(words)], words) }):
					t.Error(err)
				case err == nil && write == nil && (c.route != "transition" || opts["transition-id"] != ""):
					write = opts
				}
			}
			if !maps.Equal(write, c.want) {
				t.Errorf("the write's options %v\nwant %v", write, c.want)
			}
		})
	}

	e, log := newExampleJiraWriteEnv(t)
	for _, c := range []struct {
		route string
		body  map[string]any
	}{
		{"create", map[string]any{"project": "DEMO", "type": "Task", "summary": "Fix exports", "labels": []string{"-ppersonal"}}},
		{"update", map[string]any{"key": "DEMO-11", "add_labels": []string{"-ppersonal"}}},
		{"update", map[string]any{"key": "DEMO-11", "sprint": "-sother.atlassian.net"}},
	} {
		if rec, calls := ticketEnvJiraWrite(e, t, log, c.route, c.body); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "hyphen") || len(calls) != 0 {
			t.Errorf("%s %v: %d %s, twg calls %q", c.route, c.body, rec.Code, rec.Body, calls)
		}
	}
	for argv, want := range map[string]map[string]string{
		"jira workitem create --summary -o json":   {"output": "json"},
		"jira workitem create --labels -ppersonal": {"profile": "personal"},
		"jira workitem update --sprint -sx --yes":  {"site": "x"},
		"-hopersonal jira":                         {"help": "", "output": "personal"},
		"jira --site=x --summary=--site=y":         {"site": "x"},
		"jira --output-summary --yes":              {"output-summary": ""},
	} {
		if root, _ := twgRead(strings.Fields(argv)); !maps.Equal(root, want) {
			t.Errorf("twgRead(%s) = %v, want %v", argv, root, want)
		}
	}
}

// A create's outcome names the To Do lane as the workflow names it, the generic name where the create
// gave none.
func TestJiraCreatedOutcomeNamesTheLane(t *testing.T) {
	yes, no := true, false
	for _, c := range []struct {
		created jiraCreated
		want    string
	}{
		{jiraCreated{Key: "DEMO-21", Todo: &yes, lane: "Backlog"}, "Created DEMO-21, in Backlog"},
		{jiraCreated{Key: "DEMO-21", Todo: &no, lane: "Backlog"}, "Created DEMO-21, which Backlog does not list"},
		{jiraCreated{Key: "DEMO-21", Todo: &yes}, "Created DEMO-21, in To Do"},
	} {
		if got := c.created.outcome(); got != c.want {
			t.Errorf("%+v: %q, want %q", c.created, got, c.want)
		}
	}
	e, _ := newExampleJiraWriteEnv(t)
	if lane := e.srv.cfg.jiraWorkflow().laneName(statusTodo); lane != "To Do" {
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
