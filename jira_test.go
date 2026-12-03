//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

// standInTwg plays twg 1.3.8 against the synthetic results in testdata/jira, DEMO-11 to DEMO-14 being
// the issues it knows, as the env's Jira settings name its statuses and fields: it logs each call's
// arguments (one per line, then ----), prints the To Do lane's query through twg's YAML wrapper and the
// rest as JSON, and reports an unknown issue in the wrapper as twg does. An issue is Open, DEMO-12 In
// Progress, and review-<KEY> and <merged>-<KEY>, <merged> the merged status in lower case, its words
// joined by dashes, put one in the review and the merged status (@REVIEW@, @MERGED@ and @MERGEDFILE@),
// both in progress; a read of an issue's status gives its summary and issue type too, a Task unless
// epic-<KEY> makes it an Epic. Its assignee and team, in the Team field (@TEAMFIELD@), are null unless
// assignee-<KEY> and team-<KEY> hold them, and you are me-1, as twg whoami answers, or nobody it names
// while no-account exists. DEMO-11's details are issue.json, the env's root's when it has one, and a
// search reads an issue by its key as it reads its status. A search by words (text ~ …) prints
// search.json, the env's root's when it has one: fail-search makes it fail as Jira refuses a query,
// gone-<PROJECT> as Jira refuses a project it does not have, quoted in the query, and hold-search
// holds it while it exists. fail-get fails every read of an issue. twg jira board query lists the
// boards, boards.json, the env's root's when it has one, else testdata's one DEMO board, 7; twg jira
// board backlog query finds an issue in the backlog while backlog-<KEY> exists, which a move onto the
// board over jira_rest removes (moves), and refuses a query without its variables, which would page
// the whole backlog. Nothing moves an issue onto a board through twg, which has no command for it. A
// transition made leaves progress-<KEY>, after which the issue is In Progress, and offers Review, Stop
// Progress (11, to Open, which removes progress-<KEY>) and Done; done-<KEY> makes it Done. Files in
// the env's root make a call fail while they exist: fail-query, fail-update, fail-backlog,
// fail-transition and fail-whoami; and drop-cwd names a directory that making a transition removes,
// as if ticket_cwd went away meanwhile.
const standInTwg = `#!/bin/sh
data=@DATA@ log=@LOG@ tmp=@TMP@
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
refuse() { printf 'ok: false\nerror:\n  code: "TWG_TOOL_EXECUTION_FAILED"\n  message: "%s"\noutput_files:\n  stdout: "/nonexistent.json"\n' "$1"; exit 1; }
issue() {
	st='"Open","statusCategory":{"key":"new"}' who=null team=null typ='{"name":"Task","hierarchyLevel":0}'
	if [ "$1" = DEMO-12 ] || [ -e "$tmp/progress-$1" ]; then st='"In Progress","statusCategory":{"key":"indeterminate"}'; fi
	if [ -e "$tmp/review-$1" ]; then st="\"$(printf '%s' @REVIEW@)\",\"statusCategory\":{\"key\":\"indeterminate\"}"; fi
	if [ -e "$tmp/@MERGEDFILE@-$1" ]; then st="\"$(printf '%s' @MERGED@)\",\"statusCategory\":{\"key\":\"indeterminate\"}"; fi
	if [ -e "$tmp/done-$1" ]; then st='"Done","statusCategory":{"key":"done"}'; fi
	if [ -e "$tmp/assignee-$1" ]; then who=$(cat "$tmp/assignee-$1"); fi
	if [ -e "$tmp/team-$1" ]; then team=$(cat "$tmp/team-$1"); fi
	if [ -e "$tmp/epic-$1" ]; then typ='{"name":"Epic","hierarchyLevel":1}'; fi
	case "$1" in DEMO-11) sum='Add the widget' ;; DEMO-12) sum='Fix the button' ;; DEMO-13) sum='Write the docs' ;; *) sum="Ship $1" ;; esac
	printf '{"data":[{"key":"%s","summary":"%s","status":{"name":%s},"issuetype":%s,"assignee":%s,"%s":%s}]}\n' "$1" "$sum" "$st" "$typ" "$who" @TEAMFIELD@ "$team"
}
case "$1 $2 $3 $4" in
'jira board backlog query')
	if [ "$5 $7" != '--id --variables-json' ]; then echo "twg: the stand-in pages no whole backlog: $*" >&2; exit 1; fi
	if [ -e "$tmp/fail-backlog" ]; then refuse 'The requested board cannot be viewed because it either does not exist or you do not have permission to view it.'; fi
	key=$(printf '%s' "$8" | sed -n 's/^{"jql":"key = \([A-Z0-9-]*\)".*/\1/p') total=0 found=
	if [ -n "$key" ] && [ -e "$tmp/backlog-$key" ]; then total=1 found=$(printf '{"id":"10011","key":"%s","fields":{"summary":"In the backlog"}}' "$key"); fi
	printf '{"apiVersion":"v2","command":"jira.board.backlog.query","request":{"site":"example.atlassian.net","boardId":"%s","maxResults":1,"jql":"key = %s"},"data":{"expand":"names,schema","startAt":0,"maxResults":1,"total":%s,"issues":[%s]},"meta":{"resourceType":"jira.board-backlog"}}\n' "$6" "$key" "$total" "$found"
	exit ;;
esac
case "$1 $2 $3" in
'whoami -o json')
	if [ -e "$tmp/fail-whoami" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	id='"me-1"'
	if [ -e "$tmp/no-account" ]; then id=null; fi
	printf '{"apiVersion":"v2","command":"user.get","request":{"accountId":null},"data":{"accountId":%s,"name":"Ada Example","email":"ada@example.com","accountStatus":"active"},"meta":{"resourceType":"user"}}\n' "$id" ;;
'jira board query')
	if [ -f "$tmp/boards.json" ]; then cat "$tmp/boards.json"; else cat "$data/boards.json"; fi ;;
'jira workitem query')
	if [ -e "$tmp/fail-query" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	case "$5" in *'text ~ '*)
		while [ -e "$tmp/hold-search" ]; do sleep 0.05; done
		if [ -e "$tmp/fail-search" ]; then refuse "Error in the JQL Query: The text query is not valid."; fi
		for gone in "$tmp"/gone-*; do
			[ -e "$gone" ] || continue
			p=${gone##*/gone-}
			case "$5" in *"\"$p\""*) refuse "Error in the JQL Query: The value '$p' does not exist for the field 'project'." ;; esac
		done
		if [ -f "$tmp/search.json" ]; then cat "$tmp/search.json"; else cat "$data/search.json"; fi
		exit ;;
	esac
	cp "$data/query.json" "$tmp/query-result.json"
	printf 'output_files:\n  stdout: "%s"\n  stdout_lines: 99\ncommand: "jira.workitem.query"\n' "$tmp/query-result.json" ;;
'jira workitem get')
	if [ -e "$tmp/fail-get" ]; then echo 'twg: the token expired' >&2; exit 1; fi
	case "$4 $6" in
	'DEMO-1'[1-4]' status'*|'DEMO-1'[1-4]' summary,status,issuetype'|'DEMO-1'[1-4]' summary,status,issuetype,assignee') issue "$4" ;;
	'DEMO-11 summary,'*) if [ -f "$tmp/issue.json" ]; then cat "$tmp/issue.json"; else cat "$data/issue.json"; fi ;;
	*) refuse "Issue $4 does not exist or you do not have permission to see it." ;;
	esac ;;
'jira workitem update')
	case "$5" in DEMO-1[1-4]) ;; *) refuse "Issue $5 does not exist or you do not have permission to see it." ;; esac
	if [ -e "$tmp/fail-update" ]; then refuse 'The team does not exist.'; fi
	echo "updated $5" ;;
'jira workitem transition')
	case "$5 $6" in
	*' --transition-id')
		if [ -e "$tmp/fail-transition" ]; then refuse 'The transition is not valid for the issue.'; fi
		if [ "$7" = 11 ]; then rm -f "$tmp/progress-$5"; else touch "$tmp/progress-$5"; fi
		if [ -e "$tmp/drop-cwd" ]; then rmdir "$(cat "$tmp/drop-cwd")"; fi
		echo "moved $5 by $7" ;;
	'DEMO-14 '*) cat "$data/transitions-none.json" ;;
	*)
		if [ -e "$tmp/progress-$5" ]; then
			echo '{"data":{"transitions":[{"id":"41","name":"Review","toName":"In Review"},{"id":"11","name":"Stop Progress","toName":"Open"},{"id":"31","name":"Done","toName":"Done"}]}}'
		else cat "$data/transitions.json"; fi ;;
	esac ;;
*) echo "twg: unknown command $*" >&2; exit 1 ;;
esac
`

// newJiraEnv is a ticket env whose twg is the stand-in, playing the env's Jira settings, and whose To
// Do lane is fetched only when a test asks.
func newJiraEnv(t *testing.T) (e *ticketEnv, twgLog string) {
	t.Helper()
	return jiraEnv(t, newTicketEnv(t))
}

// newExampleJiraEnv is newJiraEnv with the example profile's Jira settings (exampleJira).
func newExampleJiraEnv(t *testing.T) (e *ticketEnv, twgLog string) {
	t.Helper()
	e = newTicketEnv(t)
	e.exampleJira()
	return jiraEnv(t, e)
}

// jiraEnv has e's twg be the stand-in playing e's Jira settings, its To Do lane fetched only when a test
// asks.
func jiraEnv(t *testing.T, e *ticketEnv) (*ticketEnv, string) {
	t.Helper()
	data, err := filepath.Abs(filepath.Join("testdata", "jira"))
	if err != nil {
		t.Fatal(err)
	}
	w, twgLog := e.srv.cfg.jiraWorkflow(), filepath.Join(e.root, "twg.log")
	writeScript(t, filepath.Join(e.bin, "twg"), standInTwg, "@DATA@", data, "@LOG@", twgLog, "@TMP@", e.root, "@REVIEW@", w.review, "@MERGED@", w.merged,
		"@MERGEDFILE@", strings.ToLower(strings.Join(strings.Fields(w.merged), "-")), "@TEAMFIELD@", cmp.Or(e.srv.cfg.jiraFields().Team, exampleTeamField))
	e.srv.cfg.TwgCLI = "twg"
	jiraOpsOf(e.srv).autoFetch = false
	return e, twgLog
}

// The example profile's Jira fields, and the To Do lane's query its workflow gives (examples/profile).
const (
	exampleTeamField     = "customfield_10100"
	exampleEpicLinkField = "customfield_10200"
	exampleJiraTodoJQL   = `assignee = currentUser() AND statusCategory != Done AND status NOT IN ("Ready to Ship") ORDER BY priority DESC, updated DESC`
)

// exampleJira gives the env the example profile's Jira settings (setExampleJira).
func (e *ticketEnv) exampleJira() { setExampleJira(e.srv.cfg) }

// setExampleJira gives c the example profile's Jira settings: its workflow (exampleFlow), its fields
// and its examples.
func setExampleJira(c *config) {
	c.JiraWorkflow = exampleFlow.config()
	c.JiraFields = &jiraFieldsConfig{Team: exampleTeamField, EpicLink: exampleEpicLinkField}
	c.Examples = &examplesConfig{IssueKey: "PROJ-123", Repo: "acme/api", File: "api/server.go", ReviewFile: "worker/server.go", CustomField: "customfield_12345"}
}

// The Jira settings the tests play (setExampleJira) are the example profile's, and so is the To Do
// lane's query its workflow gives.
func TestExampleJiraIsTheExampleProfiles(t *testing.T) {
	profile, c := exampleConfig(t), &config{TwgCLI: "twg", builtin: &settingDefaults{}}
	setExampleJira(c)
	if got, want := c.jiraWorkflow(), profile.jiraWorkflow(); !reflect.DeepEqual(got, want) {
		t.Errorf("workflow %+v, the example profile's %+v", got, want)
	}
	if c.jiraFields() != profile.jiraFields() || c.examples() != profile.examples() || profile.jiraTodoJQL() != exampleJiraTodoJQL {
		t.Errorf("fields %+v, examples %+v; the example profile's %+v, %+v, its query %q", c.jiraFields(), c.examples(),
			profile.jiraFields(), profile.examples(), profile.jiraTodoJQL())
	}
}

// withTerminals points the ticket routes at a private tmux server, with a stand-in for claude as
// the ticket_command.
func (e *ticketEnv) withTerminals(t *testing.T) (tc *tmuxCtl, record string) {
	t.Helper()
	tc = startTestTmux(t)
	e.o.term = &terminals{s: e.srv, tmux: tc, shell: testShell(t), host: "test-host"}
	e.srv.cfg.TicketCommand, record = fakeClaude(t, "")
	e.srv.cfg.TicketCwd = e.root
	return tc, record
}

func TestADFMarkdown(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("testdata", "jira", "adf-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name     string          `json:"name"`
		ADF      json.RawMessage `json:"adf"`
		Markdown string          `json:"markdown"`
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			if got := adfMarkdown(tc.ADF); got != tc.Markdown {
				t.Errorf("got\n%s\nwant\n%s", got, tc.Markdown)
			}
		})
	}
}

func TestADFMarkdownOddInput(t *testing.T) {
	for _, in := range []string{``, `null`, `{"type":`, `42`, `{"type":"doc"}`, `{"type":"doc","content":[]}`} {
		if got := adfMarkdown(json.RawMessage(in)); got != "" {
			t.Errorf("adfMarkdown(%s) = %q", in, got)
		}
	}
	if got := adfMarkdown(json.RawMessage(`{"type":"paragraph","content":[{"type":"text","text":"bare *node*"}]}`)); got != `bare \*node\*` {
		t.Errorf("a node that is no doc: %q", got)
	}
	// A field of an unexpected type leaves that field empty rather than losing the document.
	if got := adfMarkdown(json.RawMessage(`{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":7},{"type":"text","text":"kept"}]}]}`)); got != "kept" {
		t.Errorf("a mistyped text: %q", got)
	}
}

// Nesting past maxADFDepth turns into plain text instead of indenting without end.
func TestADFMarkdownDeepNesting(t *testing.T) {
	node := `{"type":"paragraph","content":[{"type":"text","text":"deep *text*"}]}`
	for range 200 {
		node = `{"type":"blockquote","content":[` + node + `]}`
	}
	got := adfMarkdown(json.RawMessage(`{"type":"doc","content":[` + node + `]}`))
	if !strings.HasSuffix(got, `deep \*text\*`) || strings.Count(got, ">") > 2*maxADFDepth {
		t.Errorf("got %q", got)
	}
}

func TestTwgResult(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, `odd "dir"`, "stdout.json")
	writeFile(t, file, `{"data":{"issues":[]}}`)
	quoted, _ := json.Marshal(file)
	for _, tc := range []struct {
		name, out, want string
	}{
		{"printed JSON", "\n  {\"data\": 1}\n", `{"data": 1}`},
		{"printed list", `[1]`, `[1]`},
		{"wrapper", "output_files:\n  stdout: " + string(quoted) + "\r\n  stdout_lines: 1\n", `{"data":{"issues":[]}}`},
	} {
		got, err := twgResult([]byte(tc.out))
		if err != nil || string(got) != tc.want {
			t.Errorf("%s: %q, %v", tc.name, got, err)
		}
	}
	for _, out := range []string{"", "Error: not logged in", "output_files:\n  stdout: \"relative/stdout.json\"\n",
		"output_files:\n  stdout: \"" + filepath.Join(dir, "missing.json") + "\"\n", "output_files:\n  stdout: \"" + dir + "\"\n"} {
		if got, err := twgResult([]byte(out)); err == nil {
			t.Errorf("%q: accepted, %q", out, got)
		}
	}
}

func TestTwgFailure(t *testing.T) {
	report := "ok: false\nerror:\n  code: \"TWG_TOOL_EXECUTION_FAILED\"\n  message: \"Issue does not exist or you do not have permission to see it.\"\n" +
		"  retry:\n    recommended: false\noutput_files:\n  stdout: \"/tmp/x/stdout.json\"\n"
	exit := errors.New("exit status 1")
	for _, tc := range []struct{ stdout, stderr, want string }{
		{report, "", "Issue does not exist or you do not have permission to see it."},
		{report, "warning: slow", "Issue does not exist or you do not have permission to see it."},
		{"ok: false\noutput_files:\n  message: \"not an error\"\n", "twg: the token expired\n", "twg: the token expired"},
		{"", "", "exit status 1"},
		{"\nplain failure\n", "", "plain failure"},
		// An error Jira's REST API answered, printed as Jira words it.
		{`{"errorMessages":[],"errors":{"rapidViewId":"The requested board cannot be viewed."}}` + "\n", "", "The requested board cannot be viewed."},
		{`{"errorMessages":["No project could be found with key 'NOPE'."," "],"errors":{"b":"Field b.","a":"Field a.","c":7}}`, "",
			"No project could be found with key 'NOPE'.; Field a.; Field b."},
		{`{"errorMessages":[],"errors":{}}`, "twg: forbidden", "twg: forbidden"},
		// The API gateway refuses a call its credentials' scopes do not cover.
		{`{"code":401,"message":"Unauthorized; scope does not match"}` + "\n", "", "Unauthorized; scope does not match"},
		{`{"errorMessages":["Board 7 does not exist."],"message":"Not Found"}`, "", "Board 7 does not exist."},
	} {
		if got := twgFailure(tc.stdout, tc.stderr, exit); got != tc.want {
			t.Errorf("twgFailure(%q, %q) = %q, want %q", tc.stdout, tc.stderr, got, tc.want)
		}
	}
}

func TestTwgName(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"jira", "workitem", "get", "DEMO-1", "--fields", "status"}, "twg jira workitem get"},
		{[]string{"jira", "workitem", "get", "DEMO-1", "DEMO-2", "-o", "json"}, "twg jira workitem get"},
		{[]string{"jira", "workitem", "transition", "--id", "DEMO-1"}, "twg jira workitem transition"},
		{[]string{"jira", "board", "backlog", "query", "--id", "7"}, "twg jira board backlog query"},
		{[]string{"jira", "board", "backlog-view", "--id", "7"}, "twg jira board backlog-view"},
		{[]string{"whoami", "-o", "json"}, "twg whoami"},
	} {
		if got := twgName(tc.args); got != tc.want {
			t.Errorf("twgName(%q) = %q, want %q", tc.args, got, tc.want)
		}
	}
}

func TestTwgIssues(t *testing.T) {
	for _, tc := range []struct {
		name, raw string
		keys      []string
	}{
		{"query", `{"data":{"issues":[{"key":"A-1"},{"key":"A-2"}]}}`, []string{"A-1", "A-2"}},
		{"get", `{"data":[{"key":"A-1","summary":"s"}]}`, []string{"A-1"}},
		{"get of several keys", `{"data":{"items":[{"data":{"key":"A-1"}},{"data":{"key":"A-2"}}]}}`, []string{"A-1", "A-2"}},
		{"one issue", `{"data":{"key":"A-3","summary":"s"}}`, []string{"A-3"}},
		{"none", `{"data":{"issues":[]}}`, nil},
	} {
		got, err := twgIssues([]byte(tc.raw))
		var keys []string
		for _, i := range got {
			keys = append(keys, i.Key)
		}
		if err != nil || !slices.Equal(keys, tc.keys) {
			t.Errorf("%s: %v, %v", tc.name, keys, err)
		}
	}
	rest, err := twgIssues([]byte(`{"data":[{"key":"AB-4","self":"https://x.example/rest/api/3/issue/4","fields":{"summary":"nested","status":{"name":"Open","statusCategory":{"key":"new"}}}}]}`))
	if err != nil || len(rest) != 1 || rest[0].Summary != "nested" || rest[0].Status.category() != "new" || rest[0].Key != "AB-4" || issueURL(rest[0]) != "https://x.example/browse/AB-4" {
		t.Errorf("REST's shape: %+v, %v", rest, err)
	}
	for _, raw := range []string{``, `[]`, `{}`, `{"data":null}`, `{"data":"x"}`} {
		if got, err := twgIssues([]byte(raw)); err == nil && len(got) > 0 && got[0].Key != "" {
			t.Errorf("%s: %+v", raw, got)
		}
	}
}

// An issue's custom fields are kept by ID, whichever IDs a site numbers them by, at the top level as
// twg prints them or in REST's fields; a field of another shape is left empty, the issue read all the
// same, and no ID names no field.
func TestTwgIssueCustomFields(t *testing.T) {
	got, err := twgIssues([]byte(`{"data":[{"key":"AB-1","summary":7,"customfield_10200":"AB-9","customfield_10100":{"id":"t-1","name":"Platform"},"customfield_x":1},` +
		`{"key":"AB-2","fields":{"summary":"nested","customfield_10200":{"key":"AB-8"}}}]}`))
	if err != nil || len(got) != 2 || got[0].Key != "AB-1" || got[0].Summary != "" || got[1].Summary != "nested" {
		t.Fatalf("issues: %+v, %v", got, err)
	}
	for _, c := range []struct {
		issue     twgIssue
		id, value string
	}{
		{got[0], exampleEpicLinkField, `"AB-9"`},
		{got[0], exampleTeamField, `{"id":"t-1","name":"Platform"}`},
		{got[0], "customfield_x", ""},
		{got[0], "", ""},
		{got[1], exampleEpicLinkField, `{"key":"AB-8"}`},
		{got[1], exampleTeamField, ""},
	} {
		if v := string(c.issue.field(c.id)); v != c.value {
			t.Errorf("%s's %q: %s, want %s", c.issue.Key, c.id, v, c.value)
		}
	}
	if epicLink(got[0].field(exampleEpicLinkField)) != "AB-9" || epicLink(got[1].field(exampleEpicLinkField)) != "AB-8" || !hasTeam(got[0].field(exampleTeamField)) {
		t.Error("the Epic Link and the team, read by their fields")
	}
}

func TestJiraTime(t *testing.T) {
	for in, want := range map[string]string{
		"2026-10-14T10:27:13.671-0400": "2026-10-14T14:27:13Z",
		"2026-10-03T10:00:00.000+0000": "2026-10-03T10:00:00Z",
		"2026-10-03T10:00:00+0530":     "2026-10-03T04:30:00Z",
		"2026-10-03T10:00:00Z":         "2026-10-03T10:00:00Z",
		"2026-10-03":                   "2026-10-03",
		"":                             "",
	} {
		if got := jiraTime(in); got != want {
			t.Errorf("jiraTime(%q) = %q, want %q", in, got, want)
		}
	}
}

// pickInProgress takes the transition named as the start status, else one whose name, then whose
// target, says progress.
func TestPickInProgress(t *testing.T) {
	tr := func(id, name, to string) twgTransition { return twgTransition{ID: id, Name: name, ToName: to} }
	for _, tc := range []struct {
		name  string
		start string
		list  []twgTransition
		want  string // the chosen id, "" for none
	}{
		{"exact name, any case", "In Progress", []twgTransition{tr("1", "Start Progress", "In Progress"), tr("2", "in progress", "In Progress")}, "2"},
		{"the start status configured", "Doing", []twgTransition{tr("1", "Start Progress", "In Progress"), tr("2", " doing ", "Doing")}, "2"},
		{"name says progress", "In Progress", []twgTransition{tr("3", "Done", "Done"), tr("4", "Start Progress", "Doing")}, "4"},
		{"target says progress", "In Progress", []twgTransition{tr("5", "Begin", "In Progress")}, "5"},
		{"REST's target", "In Progress", []twgTransition{{ID: "6", Name: "Begin", To: &struct {
			Name string `json:"name"`
		}{"Work in progress"}}}, "6"},
		{"none", "In Progress", []twgTransition{tr("7", "Done", "Done"), tr("8", "Won't Do", "Won't Do")}, ""},
		{"no id", "In Progress", []twgTransition{tr("", "In Progress", "In Progress")}, ""},
	} {
		got, ok := pickInProgress(tc.list, tc.start)
		if ok != (tc.want != "") || got.ID != tc.want {
			t.Errorf("%s: %+v %v, want %q", tc.name, got, ok, tc.want)
		}
	}
}

// pickOpen takes, for each reopen status in turn, the transition to it, then the one named it, then
// one whose name says open, to do or stop progress. Of a transition named the first status and another
// going there, the one going there wins.
func TestPickOpen(t *testing.T) {
	tr := func(id, name, to string) twgTransition { return twgTransition{ID: id, Name: name, ToName: to} }
	reopen := []string{"To Do", "Backlog"}
	for _, tc := range []struct {
		name string
		list []twgTransition
		want string // the chosen id, "" for none
	}{
		{"to the first, any case", []twgTransition{tr("1", "Start Progress", "In Progress"), tr("2", "Back", "to do")}, "2"},
		{"to the first before named it", []twgTransition{tr("3", "To Do", "Selected"), tr("4", "Stop", " To Do ")}, "4"},
		{"named the first", []twgTransition{tr("5", "Done", "Done"), tr("6", "to do", "Selected")}, "6"},
		{"the first before the second", []twgTransition{tr("7", "Shelve", "Backlog"), tr("8", "Reset", "To Do")}, "8"},
		{"to the second", []twgTransition{tr("9", "Shelve", "Backlog"), tr("10", "Stop Progress", "Selected")}, "9"},
		{"named the second", []twgTransition{tr("11", "Stop Progress", "Selected"), tr("12", "backlog", "Selected")}, "12"},
		{"name says open", []twgTransition{tr("13", "Review", "In Review"), tr("14", "Reopen", "Ready")}, "14"},
		{"name says stop progress", []twgTransition{tr("15", "Stop progress", "Selected")}, "15"},
		{"name says to do", []twgTransition{tr("16", "Back to do list", "Selected")}, "16"},
		{"REST's target", []twgTransition{{ID: "17", Name: "Back", To: &struct {
			Name string `json:"name"`
		}{"To Do"}}}, "17"},
		{"none", []twgTransition{tr("18", "Done", "Done"), tr("19", "Won't Do", "Won't Do"), tr("20", "In Progress", "In Progress")}, ""},
		{"no id", []twgTransition{tr("", "To Do", "To Do")}, ""},
	} {
		got, ok := pickOpen(tc.list, reopen)
		if ok != (tc.want != "") || got.ID != tc.want {
			t.Errorf("%s: %+v %v, want %q", tc.name, got, ok, tc.want)
		}
	}
}

// moveBackCall is the transition back to To Do that standInTwg offers an issue in progress.
func moveBackCall(key string) string {
	return "jira workitem transition --id " + key + " --transition-id 11"
}

// Moving an issue back to To Do goes by what Jira says of it then: one in progress is moved by the
// transition back that it offers, one Open already is left as it is, one done is not moved back, and
// one with no transition back fails, saying which it offers. Every failure, twg's off included, is a
// failed step naming the call that failed.
func TestJiraToOpen(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	ctx := context.Background()
	writeFile(t, filepath.Join(e.root, "progress-DEMO-11"), "")
	writeFile(t, filepath.Join(e.root, "done-DEMO-13"), "")
	writeFile(t, filepath.Join(e.root, "progress-DEMO-14"), "")
	read := func(key string) string { return "twg " + statusCall(key) }
	for _, c := range []struct {
		name, key string
		step      cliStep
		twg       []string
	}{
		{"in progress", "DEMO-11", cliStep{Cmd: "twg " + moveBackCall("DEMO-11"), Output: "DEMO-11: In Progress → Open, by Stop Progress"},
			[]string{statusCall("DEMO-11"), transitionsCall("DEMO-11"), moveBackCall("DEMO-11")}},
		{"moved back already", "DEMO-11", cliStep{Cmd: read("DEMO-11"), Output: "DEMO-11 is Open in Jira already; left as it is"},
			[]string{statusCall("DEMO-11")}},
		{"done", "DEMO-13", cliStep{Cmd: read("DEMO-13"), ExitCode: 1, Output: "DEMO-13 is Done in Jira; not moving it back"},
			[]string{statusCall("DEMO-13")}},
		{"no transition back", "DEMO-14", cliStep{Cmd: "twg " + transitionsCall("DEMO-14"), ExitCode: 1,
			Output: "no transition back to To Do for DEMO-14; it offers Won't Do, Done"}, []string{statusCall("DEMO-14"), transitionsCall("DEMO-14")}},
		{"an issue Jira does not have", "DEMO-15", cliStep{Cmd: read("DEMO-15"), ExitCode: 1,
			Output: "twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it."}, []string{statusCall("DEMO-15")}},
	} {
		before := len(invocations(t, twgLog))
		if got := jiraOpsOf(e.srv).toOpen(ctx, c.key); got != c.step {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.step)
		}
		if calls := joined(invocations(t, twgLog)[before:]); !slices.Equal(calls, c.twg) {
			t.Errorf("%s: twg calls:\n%s\nwant:\n%s", c.name, strings.Join(calls, "\n"), strings.Join(c.twg, "\n"))
		}
	}
	if _, err := os.Stat(filepath.Join(e.root, "progress-DEMO-11")); err == nil {
		t.Error("DEMO-11 is still in progress")
	}

	writeFile(t, filepath.Join(e.root, "progress-DEMO-11"), "")
	writeFile(t, filepath.Join(e.root, "fail-transition"), "")
	want := cliStep{Cmd: "twg " + moveBackCall("DEMO-11"), ExitCode: 1, Output: "twg jira workitem transition: The transition is not valid for the issue."}
	if got := jiraOpsOf(e.srv).toOpen(ctx, "DEMO-11"); got != want {
		t.Errorf("a refused transition: %+v", got)
	}

	off := newTicketEnv(t)
	if got := jiraOpsOf(off.srv).toOpen(ctx, "DEMO-11"); got != (cliStep{Cmd: read("DEMO-11"), ExitCode: 1, Output: errJiraOff.Error()}) {
		t.Errorf("without twg: %+v", got)
	}
}

// The To Do lane fetched before lists an issue toOpen found Open or moved there as Open: its ticket
// leaves the board right after, and the lane shows the issue as it is until it is fetched again.
func TestJiraToOpenTodoLane(t *testing.T) {
	e, _ := newExampleJiraEnv(t)
	ctx := context.Background()
	if err := jiraOpsOf(e.srv).fetchTodo(ctx); err != nil {
		t.Fatal(err)
	}
	lane := func(key string) (status, category string) {
		for _, i := range jiraOpsOf(e.srv).todoWithout(nil).Issues {
			if i.Key == key {
				return i.Status, i.Category
			}
		}
		return "", ""
	}
	jiraOpsOf(e.srv).mu.Lock()
	for i := range jiraOpsOf(e.srv).todo.Issues { // fetched while DEMO-11 was in progress
		if is := &jiraOpsOf(e.srv).todo.Issues[i]; is.Key == "DEMO-11" {
			is.Status, is.Category = "In Progress", "indeterminate"
		}
	}
	jiraOpsOf(e.srv).mu.Unlock()
	writeFile(t, filepath.Join(e.root, "progress-DEMO-12"), "")
	for _, key := range []string{"DEMO-11", "DEMO-12"} {
		if st := jiraOpsOf(e.srv).toOpen(ctx, key); !st.ok() {
			t.Fatalf("%s: %+v", key, st)
		}
		if status, category := lane(key); status != "Open" || category != categoryNew {
			t.Errorf("To Do lists %s as %s (%s)", key, status, category)
		}
	}
}

// The dry run of Back to To Do reads an issue's status and says whether it moves back to To Do, and
// why not when it cannot be read or is done; it changes nothing.
func TestJiraOpenPreview(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	ctx := context.Background()
	writeFile(t, filepath.Join(e.root, "done-DEMO-13"), "")
	for key, want := range map[string]jiraBack{
		"DEMO-11": {Status: "Open", Category: categoryNew},
		"DEMO-12": {Status: "In Progress", Category: "indeterminate", Moves: true},
		"DEMO-13": {Status: "Done", Category: categoryDone, Error: "DEMO-13 is Done in Jira; not moving it back"},
		"DEMO-15": {Error: "twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it."},
	} {
		if got := jiraOpsOf(e.srv).openPreview(ctx, key); *got != want {
			t.Errorf("%s: %+v, want %+v", key, *got, want)
		}
	}
	for _, c := range invocations(t, twgLog) {
		if !slices.Contains(c, "get") || !slices.Contains(c, openFields) {
			t.Errorf("a dry run ran %q", c)
		}
	}
	if got := jiraOpsOf(newTicketEnv(t).srv).openPreview(ctx, "DEMO-11"); *got != (jiraBack{Error: errJiraOff.Error()}) {
		t.Errorf("without twg: %+v", *got)
	}
}

func TestJiraIssue(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	jiraOpsOf(e.srv).now = func() time.Time { return clock }

	rec := call(t, e.mux, "GET", "/api/jira/issue?key=demo-11", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	want := jiraIssue{Key: "DEMO-11", URL: "https://example.atlassian.net/browse/DEMO-11", Summary: "Add the widget",
		Status: "Open", Category: "new", Type: "Story", Priority: "High", Assignee: "Ada Example", Reporter: "Grace Example",
		Labels: []string{"backend", "ui"}, Parent: &jiraRef{Key: "DEMO-1", Summary: "Widgets", Status: "In Progress"},
		Links: []jiraLink{
			{Type: "blocks", Direction: "outward", Key: "DEMO-20", Summary: "Ship the widget", Status: "Open"},
			{Type: "is cloned by", Direction: "inward", Key: "DEMO-21", Summary: "Widget, again", Status: "Done"},
		},
		Created: "2026-10-01T13:30:00Z", Updated: "2026-10-14T14:27:13Z",
		Description: "### What\n\nAdd the **widget** to the [settings page](https://example.com/settings), behind `demo_flag`.\n\n" +
			"### Acceptance\n\n- Shows for admins\n- Hidden for others\n  - including guests\n\n> **Info**\n>\n> Ask @Grace Example before shipping.",
		Comments: []jiraComment{
			{Author: "Grace Example", Created: "2026-10-02T11:41:14Z", Body: "Looks good; see [the mock](https://example.com/mock)."},
			{Author: "Unknown", Created: "2026-10-03T10:00:00Z", Body: `Plain \*text\* comment`},
		}}
	if got := decode[jiraIssue](t, rec); !reflect.DeepEqual(got, want) {
		t.Errorf("issue:\n%+v\nwant:\n%+v", got, want)
	}
	wantCall := "jira workitem get DEMO-11 --fields " + issueFields + " --comments -o json"
	if calls := joined(invocations(t, twgLog)); !slices.Equal(calls, []string{wantCall}) {
		t.Errorf("twg calls: %q", calls)
	}

	call(t, e.mux, "GET", "/api/jira/issue?key=DEMO-11", nil)
	clock = clock.Add(issueTTL - time.Second)
	call(t, e.mux, "GET", "/api/jira/issue?key=https://example.atlassian.net/browse/DEMO-11", nil)
	if n := len(invocations(t, twgLog)); n != 1 {
		t.Errorf("an issue is read again within %s: %d calls", issueTTL, n)
	}
	clock = clock.Add(time.Second)
	if rec := call(t, e.mux, "GET", "/api/jira/issue?key=DEMO-11", nil); rec.Code != http.StatusOK || len(invocations(t, twgLog)) != 2 {
		t.Errorf("after %s: %d, %d calls", issueTTL, rec.Code, len(invocations(t, twgLog)))
	}

	for target, code := range map[string]int{
		"/api/jira/issue":                 http.StatusBadRequest,
		"/api/jira/issue?key=nope":        http.StatusBadRequest,
		"/api/jira/issue?key=DEMO-1;x":    http.StatusBadRequest,
		"/api/jira/issue?key=DEMO-99":     http.StatusBadGateway,
		"/api/jira/issue?key=..%2FDEMO-1": http.StatusBadRequest,
	} {
		if rec := call(t, e.mux, "GET", target, nil); rec.Code != code {
			t.Errorf("%s: %d %s, want %d", target, rec.Code, rec.Body, code)
		} else if code == http.StatusBadGateway && !strings.Contains(rec.Body.String(), "DEMO-99 does not exist") {
			t.Errorf("%s: %s", target, rec.Body)
		}
	}
}

// The drawer's issue says whether it is yours, by its assignee's account: your account is read for
// an issue whose assignee has one, once. When it cannot be read mine is null, which tells nothing, as
// it is for an assignee Jira gave no account (TestJiraIssue).
func TestJiraIssueMine(t *testing.T) {
	issue := readText(t, filepath.Join("testdata", "jira", "issue.json"))
	named := `"displayName": "Ada Example",`
	get := "jira workitem get DEMO-11 --fields " + issueFields + " --comments -o json"
	for _, c := range []struct{ account, failing, mine string }{{"me-1", "", "true"}, {"grace-1", "", "false"}, {"me-1", "fail-whoami", "null"}, {"me-1", "no-account", "null"}} {
		e, twgLog := newExampleJiraEnv(t)
		writeFile(t, filepath.Join(e.root, "issue.json"), strings.Replace(issue, named, named+` "accountId": "`+c.account+`",`, 1))
		if c.failing != "" {
			writeFile(t, filepath.Join(e.root, c.failing), "")
		}
		rec, calls := e.jiraCall(t, twgLog, "GET", "/api/jira/issue?key=DEMO-11", nil)
		if got := decode[jiraIssue](t, rec); rec.Code != http.StatusOK || got.Assignee != "Ada Example" || mineMark(got.Mine) != c.mine {
			t.Errorf("assigned to %s %s: %d, %q mine %s, want %s", c.account, c.failing, rec.Code, got.Assignee, mineMark(got.Mine), c.mine)
		}
		if want := []string{get, whoamiCall}; !slices.Equal(calls, want) {
			t.Errorf("assigned to %s %s, twg calls %q, want %q", c.account, c.failing, calls, want)
		}
	}
}

// mineMark is whether an issue is yours as an answer writes it: true, false, or null for unknown.
func mineMark(mine *bool) string {
	if mine == nil {
		return "null"
	}
	return strconv.FormatBool(*mine)
}

// yours is mine as an answer carries it.
func yours(mine bool) *bool { return &mine }

// todoKeys is the keys of the To Do lane GET /api/dashboard shows.
func (e *ticketEnv) todo(t *testing.T) *jiraTodo {
	t.Helper()
	rec := call(t, e.mux, "GET", "/api/dashboard", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	return decode[struct {
		Todo *jiraTodo `json:"todo"`
	}](t, rec).Todo
}

func todoKeys(todo *jiraTodo) []string {
	var keys []string
	for _, i := range todo.Issues {
		keys = append(keys, i.Key)
	}
	return keys
}

// lanes reads GET /api/dashboard's To Do lane and untracked work, from one poll.
func ticketEnvLanes(e *ticketEnv, t *testing.T) (*jiraTodo, *untrackedWork) {
	t.Helper()
	rec := call(t, e.mux, "GET", "/api/dashboard", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	body := decode[struct {
		Todo      *jiraTodo      `json:"todo"`
		Untracked *untrackedWork `json:"untracked"`
	}](t, rec)
	return body.Todo, body.Untracked
}

// The untracked work the board's chip lists comes from the To Do lane's fetch the lane comes from: the
// lane's issues Jira has in progress, so none in the ledger or on the board, with the fetch's time,
// each of them on the lane as well. A failed fetch keeps them as the lane keeps its issues, and the
// ticket tool's own .jira-untracked.json is never read.
func TestJiraUntrackedSharesTheTodoFetch(t *testing.T) {
	e, _ := newExampleJiraEnv(t)
	writeFile(t, filepath.Join(e.tickets, "DEMO-10.json"), `{"key": "DEMO-10", "status": "research"}`)
	writeFile(t, filepath.Join(e.tickets, ".jira-untracked.json"),
		`{"checked": "2026-10-15T11:59:30Z", "issues": [{"key": "DEMO-50", "status": "In Progress", "updated": "2026-10-14", "summary": "Only the CLI saw it"}]}`)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	jiraOpsOf(e.srv).now = func() time.Time { return clock }
	if todo, untracked := ticketEnvLanes(e, t); todo != nil || untracked != nil {
		t.Fatalf("before the first fetch: todo %+v, untracked %+v", todo, untracked)
	}

	if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := &untrackedWork{Checked: "2026-10-15T12:00:00Z", Issues: []todoIssue{{Key: "DEMO-12", Summary: "Fix the button", Status: "In Progress",
		Category: categoryInProgress, Priority: "Medium", Type: "Bug", Updated: "2026-10-13T08:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-12"}}}
	todo, untracked := ticketEnvLanes(e, t)
	if !reflect.DeepEqual(untracked, want) { // DEMO-10, in progress too, is in the ledger; DEMO-11 and DEMO-13 are Open
		t.Fatalf("untracked:\n%+v\nwant:\n%+v", untracked, want)
	}
	for _, i := range untracked.Issues {
		if !slices.ContainsFunc(todo.Issues, func(l todoIssue) bool { return reflect.DeepEqual(l, i) }) || todo.Checked != untracked.Checked {
			t.Errorf("%s is untracked as of %s, but the lane as of %s is %v", i.Key, untracked.Checked, todo.Checked, todoKeys(todo))
		}
	}
	onBoard := untrackedIn(ticketOpsOf(e.srv).todo(nil, []*dashTicket{{Key: "DEMO-12"}}), nil, e.srv.cfg.jiraWorkflow())
	if slices.ContainsFunc(onBoard.Issues, func(i todoIssue) bool { return i.Key == "DEMO-12" }) {
		t.Errorf("DEMO-12 on the board is untracked: %+v", onBoard.Issues)
	}

	writeFile(t, filepath.Join(e.root, "fail-query"), "")
	clock = clock.Add(time.Hour)
	if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err == nil {
		t.Fatal("the failed fetch reported no error")
	}
	if _, kept := ticketEnvLanes(e, t); !reflect.DeepEqual(kept, want) {
		t.Errorf("after a failed fetch:\n%+v\nwant:\n%+v", kept, want)
	}
}

func TestJiraTodo(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	jiraOpsOf(e.srv).cachePath = filepath.Join(e.root, "cache", "todo.json")
	writeFile(t, filepath.Join(e.tickets, "DEMO-10.json"), `{"key": "DEMO-10", "status": "research"}`)
	clock := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	jiraOpsOf(e.srv).now = func() time.Time { return clock }
	if todo := e.todo(t); todo != nil {
		t.Fatalf("todo before the first fetch = %+v", todo)
	}

	if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	wantCall := "jira workitem query --jql " + exampleJiraTodoJQL + " --fields " + todoFields + "," + exampleEpicLinkField + " -n 100 -o json"
	if calls := joined(invocations(t, twgLog)); !slices.Equal(calls, []string{wantCall}) {
		t.Errorf("twg calls: %q", calls)
	}
	want := &jiraTodo{Checked: "2026-10-15T12:00:00Z", OK: true, Issues: []todoIssue{
		{Key: "DEMO-11", Summary: "Add the widget", Status: "Open", Category: "new", Priority: "High", Type: "Story",
			Created: "2026-09-28T14:15:00Z", Updated: "2026-10-14T14:27:13Z", URL: "https://example.atlassian.net/browse/DEMO-11"},
		{Key: "DEMO-12", Summary: "Fix the button", Status: "In Progress", Category: "indeterminate", Priority: "Medium", Type: "Bug",
			Updated: "2026-10-13T08:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-12"},
		{Key: "DEMO-13", Summary: "Write the docs", Status: "Open", Category: "new", Priority: "Low", Type: "Subtask",
			Updated: "2026-03-10T11:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-13"},
	}}
	if got := e.todo(t); !reflect.DeepEqual(got, want) { // DEMO-10 is in the ledger
		t.Fatalf("todo:\n%+v\nwant:\n%+v", got, want)
	}
	board := ticketOpsOf(e.srv).todo(nil, []*dashTicket{{Key: "DEMO-12"}})
	if keys := todoKeys(board); !slices.Equal(keys, []string{"DEMO-11", "DEMO-10", "DEMO-13"}) {
		t.Errorf("without the board's tickets: %v", keys)
	}

	// A failed fetch keeps the last good issues, marked with the error.
	writeFile(t, filepath.Join(e.root, "fail-query"), "")
	clock = clock.Add(time.Hour)
	if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err == nil {
		t.Fatal("the failed fetch reported no error")
	}
	failed := e.todo(t)
	if failed.OK || failed.Error != "twg jira workitem query: twg: the token expired" || failed.Checked != want.Checked ||
		!reflect.DeepEqual(failed.Issues, want.Issues) {
		t.Errorf("after a failed fetch: %+v", failed)
	}

	// The last good list survives a restart in the cache file.
	o := newTicketOps(e.srv)
	o.jira.cachePath, o.jira.autoFetch = jiraOpsOf(e.srv).cachePath, false
	o.jira.start()
	cached := o.jira.todoWithout(nil)
	if cached == nil || !cached.OK || cached.Checked != want.Checked || len(cached.Issues) != 4 {
		t.Errorf("from the cache: %+v", cached)
	}
	if fi, err := os.Stat(o.jira.cachePath); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("cache file: %v, %v", fi, err)
	}
}

func TestJiraTodoFetchedInTheBackground(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	jiraOpsOf(e.srv).autoFetch, jiraOpsOf(e.srv).interval = true, time.Hour
	queries := func() int {
		n := 0
		for _, c := range invocations(t, twgLog) {
			if slices.Contains(c, "query") {
				n++
			}
		}
		return n
	}
	e.todo(t) // the first dashboard starts the fetches
	if !eventually(10*time.Second, func() bool { return queries() == 1 && e.todo(t) != nil }) {
		t.Fatalf("the first dashboard did not start the fetches: %d queries", queries())
	}
	jiraOpsOf(e.srv).refetch()
	if !eventually(10*time.Second, func() bool { return queries() == 2 }) {
		t.Fatalf("a refetch did not fetch: %d queries", queries())
	}
	e.todo(t)
	if n := queries(); n != 2 {
		t.Errorf("the fetches started twice: %d queries", n)
	}
}

func TestJiraTodoOnRefresh(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if got := ticketEnvWaitRefresh(e, t); !got.OK {
		t.Errorf("refresh = %+v", got)
	}
	if calls := invocations(t, twgLog); len(calls) != 1 || !slices.Contains(calls[0], "query") {
		t.Errorf("twg calls: %q", joined(calls))
	}
	if todo := e.todo(t); todo == nil || !todo.OK || len(todo.Issues) != 4 {
		t.Errorf("todo after the refresh: %+v", todo)
	}
}

// A server built in a test, without twg_cli, never runs twg: not for the To Do lane, a refresh, an
// issue, a search or Assign to me, which answer 503.
func TestJiraNeedsTwg(t *testing.T) {
	e := newTicketEnv(t)
	writeScript(t, filepath.Join(e.bin, "twg"), "#!/bin/sh\ntouch "+dashQuote(filepath.Join(e.root, "ran"))+"\n")
	if todo := e.todo(t); todo != nil {
		t.Errorf("todo = %+v", todo)
	}
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	ticketEnvWaitRefresh(e, t)
	rec := call(t, e.mux, "GET", "/api/jira/issue?key=DEMO-11", nil)
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "twg_cli") {
		t.Errorf("issue: %d %s", rec.Code, rec.Body)
	}
	for _, req := range []struct {
		method, target string
		body           any
	}{{"GET", searchFor("widget"), nil}, {"POST", "/api/jira/assign", map[string]any{"key": "DEMO-11"}}} {
		if rec := call(t, e.mux, req.method, req.target, req.body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "twg_cli") {
			t.Errorf("%s %s: %d %s", req.method, req.target, rec.Code, rec.Body)
		}
	}
	if _, err := os.Stat(filepath.Join(e.root, "ran")); err == nil {
		t.Error("twg ran")
	}
}

// startAnswer is POST /api/jira/start's answer.
type startAnswer struct {
	Name, Key, SessionID, Workspace string
	Jira                            jiraStep
}

// startRefusal is its answer when a step in Jira failed.
type startRefusal struct {
	Key, Error string
	Jira       jiraStep
}

// startJira posts POST /api/jira/start and returns its answer and the twg calls it made.
func (e *ticketEnv) startJira(t *testing.T, twgLog string, body map[string]any) (*httptest.ResponseRecorder, []string) {
	t.Helper()
	return e.jiraCall(t, twgLog, "POST", "/api/jira/start", body)
}

// jiraCall makes a request of the Jira routes, a non-nil body going as JSON, and returns its answer
// and the twg calls it made.
func (e *ticketEnv) jiraCall(t *testing.T, twgLog, method, target string, body any) (*httptest.ResponseRecorder, []string) {
	t.Helper()
	before := len(invocations(t, twgLog))
	rec := call(t, e.mux, method, target, body)
	return rec, joined(invocations(t, twgLog)[before:])
}

// The twg calls of a start's steps in Jira, readyIssue's, for an issue of DEMO, whose board is 7.
const boardsCall = "jira board query --project DEMO -o json"
const whoamiCall = "whoami -o json"

func readCall(key string) string {
	return "jira workitem get " + key + " --fields status,assignee," + exampleTeamField + " -o json"
}

func assignCall(key string) string {
	return "jira workitem update --id " + key + " --assignee me"
}

func backlogCall(key string) string {
	return `jira board backlog query --id 7 --variables-json {"jql":"key = ` + key + `","fields":"key","maxResults":1} -o json`
}

func statusCall(key string) string {
	return "jira workitem get " + key + " --fields status -o json"
}

func transitionsCall(key string) string {
	return "jira workitem transition --id " + key + " -o json"
}

func transitionCall(key string) string {
	return "jira workitem transition --id " + key + " --transition-id 21"
}

// Assignees as standInTwg's assignee-<KEY> holds them: you (me-1), and someone else.
const (
	assignedToMe    = `{"accountId":"me-1","displayName":"Ada Example"}`
	assignedToGrace = `{"accountId":"grace-1","displayName":"Grace Example"}`
)

// Moving the issue to In Progress readies it in Jira before the session starts, in order, from what
// Jira says of it then: read, assigned to you, moved onto its project's board from the backlog, over
// jira_rest (its status read again, as the move can change it), then to In Progress. An issue on the
// board stays where it is, and one past Open is left as it is; without transition Jira is left alone.
// A start the session would refuse is refused before Jira is touched.
func TestJiraStart(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	tc, record := e.withTerminals(t)
	site, _ := e.withJiraREST(t, e.moves)
	if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.root, "backlog-DEMO-11"), "")

	rec, calls := e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true, "model": "opus", "review": "medium", "cols": 100, "rows": 30})
	if rec.Code != http.StatusOK {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}
	got := decode[startAnswer](t, rec)
	if got.Name != "DEMO-11-1" || got.Key != "DEMO-11" || !uuidRe.MatchString(got.SessionID) || got.Workspace != filepath.Join(e.spaces, "DEMO-11") ||
		got.Jira != (jiraStep{Assigned: true, Board: boardMoved, Transitioned: true, Transition: "In Progress", Status: "Open"}) {
		t.Errorf("start = %+v", got)
	}
	want := []string{readCall("DEMO-11"), assignCall("DEMO-11"), boardsCall, backlogCall("DEMO-11"), statusCall("DEMO-11"),
		transitionsCall("DEMO-11"), transitionCall("DEMO-11")}
	if !slices.Equal(calls, want) {
		t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}
	if moves := site.requests(); len(moves) != 1 || moves[0].Path != moveAPI || moves[0].Body != `{"issues":["DEMO-11"]}` {
		t.Errorf("the site took %+v", moves)
	}
	if _, err := os.Stat(filepath.Join(e.root, "backlog-DEMO-11")); err == nil {
		t.Error("DEMO-11 is still in the backlog")
	}
	if !eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(record)
		return strings.HasPrefix(string(data), "DEMO-11\n"+got.SessionID+"\n") && strings.Contains(string(data), "\n\nReview effort: medium\n")
	}) {
		data, _ := os.ReadFile(record)
		t.Errorf("the session runs %q", data)
	}
	if tags := mustTmux(t, tc, "display-message", "-p", "-t", targetPane("DEMO-11-1"), "#{@cb_ticket} #{@cb_role} #{window_width}x#{window_height}"); tags != "DEMO-11 ticket 100x30" {
		t.Errorf("tmux sees %q", tags)
	}
	if keys := todoKeys(jiraOpsOf(e.srv).todoWithout(nil)); slices.Contains(keys, "DEMO-11") {
		t.Errorf("DEMO-11 is still on the To Do lane: %v", keys)
	}
	if len(jiraOpsOf(e.srv).kick) != 1 {
		t.Error("no refetch was asked for")
	}

	// The session exists: POST /api/sessions/ticket's own 409, and Jira left alone.
	rec, calls = e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true})
	if rec.Code != http.StatusConflict || decode[map[string]any](t, rec)["name"] != "DEMO-11-1" || len(calls) != 0 {
		t.Errorf("second start: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}

	writeFile(t, filepath.Join(e.root, "assignee-DEMO-12"), assignedToGrace)
	for _, c := range []struct {
		body map[string]any
		jira jiraStep
		twg  []string
	}{
		// In Progress already, someone else's: as the board's view may be older than Jira's, nothing is changed.
		{map[string]any{"key": "DEMO-12", "transition": true}, jiraStep{Status: "In Progress"}, []string{readCall("DEMO-12")}},
		{map[string]any{"key": "DEMO-13", "transition": false}, jiraStep{}, nil},
	} {
		rec, calls := e.startJira(t, twgLog, c.body)
		if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || got.Jira != c.jira || !slices.Equal(calls, c.twg) {
			t.Errorf("%v: %d %+v, twg calls %q; want %+v, %q", c.body, rec.Code, got.Jira, calls, c.jira, c.twg)
		}
	}

	for _, body := range []map[string]any{{"key": "nope"}, {"key": "DEMO-16", "transition": "maybe"}, {"key": "DEMO-16", "effort": "ultracode"}, {},
		{"key": "nope", "transition": true}, {"key": "DEMO-14", "effort": "ultracode", "transition": true},
		{"key": "DEMO-14", "extra": strings.Repeat("x", maxExtra+1), "transition": true}, {"key": "DEMO-14", "transition": true, "reassign": "maybe"}} {
		if rec, calls := e.startJira(t, twgLog, body); rec.Code != http.StatusBadRequest || len(calls) != 0 {
			t.Errorf("%v: %d %s, twg calls %q", body, rec.Code, rec.Body, calls)
		}
	}
}

// A step in Jira that fails stops the start: the steps after it do not run, no session starts, and
// the answer, a 502, says what was done before, which step failed and why. Without jira_rest an issue
// in its board's backlog stops the start at the board step, twg not asked to move it, as it has no
// command for that.
func TestJiraStartStopsAtTheStepThatFails(t *testing.T) {
	refused := "The requested board cannot be viewed because it either does not exist or you do not have permission to view it."
	needsREST := "moving an issue onto a board needs jira_rest since twg 1.3.8, which has no command for it; set up jira_rest with an API token (README › Jira writes)"
	boards := func(list string) string {
		return `{"apiVersion":"v2","command":"jira.board.query","data":{"boards":[` + list + `],"startAt":0,"maxResults":50,"isLast":true}}`
	}
	everyCall := []string{readCall("DEMO-11"), assignCall("DEMO-11"), boardsCall, backlogCall("DEMO-11"), statusCall("DEMO-11"),
		transitionsCall("DEMO-11"), transitionCall("DEMO-11")}
	for _, c := range []struct {
		name  string
		key   string
		files map[string]string // what standInTwg finds in the env's root
		rest  bool              // jira_rest set, its site moving what it is asked to
		jira  jiraStep          // but its error, the answer's own without its last words
		error string
		twg   []string
	}{
		{"an issue Jira does not have", "DEMO-15", nil, false,
			jiraStep{Failed: stepRead, Reason: "twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it."},
			"could not read DEMO-15 in Jira: twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it; the session was not started",
			[]string{readCall("DEMO-15")}},
		{"someone else's", "DEMO-11", map[string]string{"assignee-DEMO-11": assignedToGrace}, false,
			jiraStep{Status: "Open", Assignee: "Grace Example", Failed: stepAssign, Reason: "it is assigned to Grace Example in Jira"},
			"could not assign DEMO-11 to you: it is assigned to Grace Example in Jira; the session was not started", []string{readCall("DEMO-11"), whoamiCall}},
		{"your account unknown", "DEMO-11", map[string]string{"assignee-DEMO-11": assignedToMe, "fail-whoami": ""}, false,
			jiraStep{Status: "Open", Failed: stepAssign, Reason: "your Jira account could not be read: twg whoami: twg: the token expired"},
			"could not assign DEMO-11 to you: your Jira account could not be read: twg whoami: twg: the token expired; the session was not started",
			[]string{readCall("DEMO-11"), whoamiCall}},
		{"assign", "DEMO-11", map[string]string{"fail-update": ""}, false,
			jiraStep{Status: "Open", Failed: stepAssign, Reason: "twg jira workitem update: The team does not exist."},
			"could not assign DEMO-11 to you: twg jira workitem update: The team does not exist; the session was not started", everyCall[:2]},
		{"no board", "DEMO-11", map[string]string{"boards.json": boards("")}, false,
			jiraStep{Assigned: true, Status: "Open", Failed: stepBoard, Reason: "project DEMO has no board"},
			"assigned DEMO-11 to you, but could not move it onto its board: project DEMO has no board; the session was not started", everyCall[:3]},
		{"boards, none the project's", "DEMO-11", map[string]string{"boards.json": boards(`{"id":7,"name":"Team board"},{"id":8,"name":"DEMO Scrum"}`)}, false,
			jiraStep{Assigned: true, Status: "Open", Failed: stepBoard, Reason: `project DEMO has 2 boards, Team board and DEMO Scrum, and none is named "DEMO board"`},
			`assigned DEMO-11 to you, but could not move it onto its board: project DEMO has 2 boards, Team board and DEMO Scrum, and none is named "DEMO board"; the session was not started`,
			everyCall[:3]},
		{"backlog", "DEMO-11", map[string]string{"fail-backlog": ""}, false,
			jiraStep{Assigned: true, Status: "Open", Failed: stepBoard, Reason: "twg jira board backlog query: " + refused},
			"assigned DEMO-11 to you, but could not move it onto its board: twg jira board backlog query: " + strings.TrimSuffix(refused, ".") +
				"; the session was not started", everyCall[:4]},
		{"in the backlog, without jira_rest", "DEMO-11", map[string]string{"backlog-DEMO-11": ""}, false,
			jiraStep{Assigned: true, Status: "Open", Failed: stepBoard, Reason: needsREST},
			"assigned DEMO-11 to you, but could not move it onto its board: " + needsREST + "; the session was not started", everyCall[:4]},
		{"no In Progress transition", "DEMO-14", nil, false,
			jiraStep{Assigned: true, Board: boardOn, Status: "Open", Failed: stepTransition, Reason: "no In Progress transition for DEMO-14; it offers Won't Do, Done"},
			"assigned DEMO-14 to you, but could not move it to In Progress: no In Progress transition for DEMO-14; it offers Won't Do, Done; the session was not started",
			[]string{readCall("DEMO-14"), assignCall("DEMO-14"), boardsCall, backlogCall("DEMO-14"), transitionsCall("DEMO-14")}},
		{"transition", "DEMO-11", map[string]string{"backlog-DEMO-11": "", "fail-transition": ""}, true,
			jiraStep{Assigned: true, Board: boardMoved, Status: "Open", Failed: stepTransition, Reason: "twg jira workitem transition: The transition is not valid for the issue."},
			"assigned DEMO-11 to you and moved it onto the board, but could not move it to In Progress: twg jira workitem transition: The transition is not valid for the issue; the session was not started",
			everyCall},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := newExampleJiraEnv(t)
			_, record := e.withTerminals(t)
			for name, content := range c.files {
				writeFile(t, filepath.Join(e.root, name), content)
			}
			if c.rest {
				e.withJiraREST(t, e.moves)
			}
			rec, calls := e.startJira(t, twgLog, map[string]any{"key": c.key, "transition": true})
			got := decode[startRefusal](t, rec)
			want := c.jira
			want.Error = strings.TrimSuffix(c.error, "; the session was not started")
			if rec.Code != http.StatusBadGateway || got.Key != c.key || got.Error != c.error || got.Jira != want {
				t.Errorf("%d %s\nwant error %q\njira %+v", rec.Code, rec.Body, c.error, want)
			}
			if !slices.Equal(calls, c.twg) {
				t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(c.twg, "\n"))
			}
			if e.o.term.tmux.hasSession(c.key + "-1") {
				t.Error("a session started")
			}
			if data, _ := os.ReadFile(record); len(data) != 0 {
				t.Errorf("claude ran: %q", data)
			}
		})
	}
}

// Starting again after a failure takes up where it failed: the steps done find their work done, so
// that the issue is neither moved onto the board nor transitioned twice, and the session starts once
// every step went through. An issue in its board's backlog stops the start without jira_rest, assigned
// already and its board kept, and starting again once jira_rest is set moves it onto the board.
func TestJiraStartAgain(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.withTerminals(t)
	site, _ := e.withJiraREST(t, e.moves)
	rest := e.srv.cfg.JiraREST
	e.srv.cfg.JiraREST = nil
	failTransition := filepath.Join(e.root, "fail-transition")
	for _, name := range []string{"backlog-DEMO-13", "backlog-DEMO-11"} {
		writeFile(t, filepath.Join(e.root, name), "")
	}
	for _, c := range []struct {
		key        string
		fail, fix  func() // before the first start, and before starting again
		jira       jiraStep
		first      []string
		again      []string
		movedAfter int // the moves the site took once the issue started
	}{
		{"DEMO-13", func() {}, func() { e.srv.cfg.JiraREST = rest }, jiraStep{Assigned: true, Board: boardMoved, Transitioned: true, Transition: "In Progress", Status: "Open"},
			[]string{readCall("DEMO-13"), assignCall("DEMO-13"), boardsCall, backlogCall("DEMO-13")},
			[]string{readCall("DEMO-13"), assignCall("DEMO-13"), backlogCall("DEMO-13"), statusCall("DEMO-13"), transitionsCall("DEMO-13"), transitionCall("DEMO-13")}, 1},
		{"DEMO-11", func() { writeFile(t, failTransition, "") }, func() {
			if err := os.Remove(failTransition); err != nil {
				t.Fatal(err)
			}
		}, jiraStep{Assigned: true, Board: boardOn, Transitioned: true, Transition: "In Progress", Status: "Open"},
			[]string{readCall("DEMO-11"), assignCall("DEMO-11"), backlogCall("DEMO-11"), statusCall("DEMO-11"), transitionsCall("DEMO-11"), transitionCall("DEMO-11")},
			[]string{readCall("DEMO-11"), assignCall("DEMO-11"), backlogCall("DEMO-11"), transitionsCall("DEMO-11"), transitionCall("DEMO-11")}, 2},
	} {
		body := map[string]any{"key": c.key, "transition": true}
		c.fail()
		rec, calls := e.startJira(t, twgLog, body)
		if rec.Code != http.StatusBadGateway || !slices.Equal(calls, c.first) || e.o.term.tmux.hasSession(c.key+"-1") {
			t.Fatalf("%s: %d %s, twg calls:\n%s", c.key, rec.Code, rec.Body, strings.Join(calls, "\n"))
		}
		c.fix()
		rec, calls = e.startJira(t, twgLog, body)
		if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || got.Name != c.key+"-1" || got.Jira != c.jira {
			t.Errorf("%s again: %d %s", c.key, rec.Code, rec.Body)
		}
		if !slices.Equal(calls, c.again) {
			t.Errorf("%s again, twg calls:\n%s\nwant:\n%s", c.key, strings.Join(calls, "\n"), strings.Join(c.again, "\n"))
		}
		if n := len(site.requests()); n != c.movedAfter {
			t.Errorf("%s: the site took %d moves, want %d", c.key, n, c.movedAfter)
		}
	}
}

// An issue assigned to someone else is taken over only when the start says you agreed to, and one
// assigned to you is started as one nobody has; your account is read once.
func TestJiraStartReassign(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.withTerminals(t)
	writeFile(t, filepath.Join(e.root, "assignee-DEMO-11"), assignedToGrace)
	writeFile(t, filepath.Join(e.root, "assignee-DEMO-13"), assignedToMe)

	rec, calls := e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true})
	if got := decode[startRefusal](t, rec); rec.Code != http.StatusBadGateway || got.Jira.Assignee != "Grace Example" ||
		!slices.Equal(calls, []string{readCall("DEMO-11"), whoamiCall}) {
		t.Errorf("someone else's: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	rec, calls = e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true, "reassign": true})
	if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || got.Jira != (jiraStep{Assigned: true, Board: boardOn, Transitioned: true, Transition: "In Progress", Status: "Open"}) {
		t.Errorf("taken over: %d %s", rec.Code, rec.Body)
	}
	if want := []string{readCall("DEMO-11"), assignCall("DEMO-11"), boardsCall, backlogCall("DEMO-11"), transitionsCall("DEMO-11"), transitionCall("DEMO-11")}; !slices.Equal(calls, want) {
		t.Errorf("taken over, twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}
	rec, calls = e.startJira(t, twgLog, map[string]any{"key": "DEMO-13", "transition": true})
	if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || !got.Jira.Assigned || !got.Jira.Transitioned {
		t.Errorf("yours: %d %s", rec.Code, rec.Body)
	}
	if want := []string{readCall("DEMO-13"), assignCall("DEMO-13"), backlogCall("DEMO-13"), transitionsCall("DEMO-13"), transitionCall("DEMO-13")}; !slices.Equal(calls, want) {
		t.Errorf("yours, twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}
}

// When the steps in Jira went through but the session cannot start, the answer is the session's
// error, Jira keeps what was done, and starting again finds the issue In Progress and changes
// nothing.
func TestJiraStartSessionFails(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.withTerminals(t)
	cwd := filepath.Join(e.root, "cwd")
	if err := os.Mkdir(cwd, 0o755); err != nil {
		t.Fatal(err)
	}
	e.srv.cfg.TicketCwd = cwd
	writeFile(t, filepath.Join(e.root, "drop-cwd"), cwd)
	body := map[string]any{"key": "DEMO-11", "transition": true}
	rec, calls := e.startJira(t, twgLog, body)
	if want := []string{readCall("DEMO-11"), assignCall("DEMO-11"), boardsCall, backlogCall("DEMO-11"), transitionsCall("DEMO-11"), transitionCall("DEMO-11")}; rec.Code != http.StatusInternalServerError ||
		strings.TrimSpace(rec.Body.String()) != "ticket_cwd "+cwd+" is not a directory" || !slices.Equal(calls, want) || e.o.term.tmux.hasSession("DEMO-11-1") {
		t.Fatalf("start: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}
	if err := os.Remove(filepath.Join(e.root, "drop-cwd")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(cwd, 0o755); err != nil {
		t.Fatal(err)
	}
	rec, calls = e.startJira(t, twgLog, body)
	if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || got.Jira != (jiraStep{Status: "In Progress"}) {
		t.Errorf("start again: %d %s", rec.Code, rec.Body)
	}
	if want := []string{readCall("DEMO-11")}; !slices.Equal(calls, want) {
		t.Errorf("twg calls %q, want %q", calls, want)
	}
}

// jira_team's team is set with the assignment, in the same call, on an issue that has no team; an
// issue in a team keeps it.
func TestJiraStartTeam(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.withTerminals(t)
	const team = "00000000-0000-4000-8000-000000000001"
	e.srv.cfg.JiraTeam = " " + team + " "
	writeFile(t, filepath.Join(e.root, "team-DEMO-13"), `{"id":"5d2d4c9e-0f4b-4d8e-9b8a-2f6f0f3c1a7e","name":"Platform"}`)
	for _, c := range []struct {
		key, update, team string
	}{
		{"DEMO-11", "jira workitem update --id DEMO-11 --assignee me --team " + team, team},
		{"DEMO-13", assignCall("DEMO-13"), ""},
	} {
		rec, calls := e.startJira(t, twgLog, map[string]any{"key": c.key, "transition": true})
		if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || !got.Jira.Assigned || got.Jira.Team != c.team {
			t.Errorf("%s: %d %s", c.key, rec.Code, rec.Body)
		}
		if len(calls) < 2 || calls[1] != c.update {
			t.Errorf("%s: twg calls %q", c.key, calls)
		}
	}
	writeFile(t, filepath.Join(e.root, "fail-update"), "")
	rec, _ := e.startJira(t, twgLog, map[string]any{"key": "DEMO-14", "transition": true})
	if got := decode[startRefusal](t, rec); rec.Code != http.StatusBadGateway ||
		got.Error != "could not assign DEMO-14 to you and set its team: twg jira workitem update: The team does not exist; the session was not started" {
		t.Errorf("a failed assignment: %d %s", rec.Code, rec.Body)
	}
}

// Without a Team field in jira_fields, a start reads no team of the issue and sets none, whatever
// jira_team says.
func TestJiraStartWithoutATeamField(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.withTerminals(t)
	e.srv.cfg.JiraTeam = "00000000-0000-4000-8000-000000000001"
	e.srv.cfg.JiraFields = &jiraFieldsConfig{EpicLink: exampleEpicLinkField}
	rec, calls := e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true})
	if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || !got.Jira.Assigned || got.Jira.Team != "" {
		t.Errorf("start: %d %s", rec.Code, rec.Body)
	}
	if len(calls) < 2 || calls[0] != "jira workitem get DEMO-11 --fields status,assignee -o json" || calls[1] != assignCall("DEMO-11") {
		t.Errorf("twg calls %q", calls)
	}
}

// Assign to me is the start's assign step alone, going by what Jira says of the issue then: one that
// is nobody's or yours is assigned to you, in whatever status it is, and given jira_team's team when
// it has none; someone else's is left alone, a 409 naming them, until reassign takes it over, your
// account read once. It never moves the issue onto a board nor transitions it, and forgets what was
// read of the issue and has the To Do lane fetched again, so that the issue shows there.
func TestJiraAssign(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	const team = "00000000-0000-4000-8000-000000000001"
	e.srv.cfg.JiraTeam = team
	writeFile(t, filepath.Join(e.root, "assignee-DEMO-12"), assignedToMe)
	writeFile(t, filepath.Join(e.root, "team-DEMO-12"), `{"id":"5d2d4c9e-0f4b-4d8e-9b8a-2f6f0f3c1a7e","name":"Platform"}`)
	writeFile(t, filepath.Join(e.root, "assignee-DEMO-13"), assignedToGrace)
	withTeam := func(key string) string { return assignCall(key) + " --team " + team }
	for _, c := range []struct {
		name, key string
		body      map[string]any
		code      int
		answer    string
		twg       []string
	}{
		{"nobody's, given the team", "DEMO-11", map[string]any{"key": "DEMO-11"}, http.StatusOK, `{"key":"DEMO-11","assigned":true,"team":"` + team + `"}`,
			[]string{readCall("DEMO-11"), withTeam("DEMO-11")}},
		{"yours, In Progress, in a team", "DEMO-12", map[string]any{"key": "demo-12"}, http.StatusOK, `{"key":"DEMO-12","assigned":true}`,
			[]string{readCall("DEMO-12"), whoamiCall, assignCall("DEMO-12")}},
		{"someone else's", "DEMO-13", map[string]any{"key": "DEMO-13"}, http.StatusConflict,
			`{"key":"DEMO-13","error":"could not assign DEMO-13 to you: it is assigned to Grace Example in Jira","assignee":"Grace Example"}`,
			[]string{readCall("DEMO-13")}},
		{"taken over", "DEMO-13", map[string]any{"key": "https://example.atlassian.net/browse/DEMO-13", "reassign": true}, http.StatusOK,
			`{"key":"DEMO-13","assigned":true,"team":"` + team + `"}`, []string{readCall("DEMO-13"), withTeam("DEMO-13")}},
	} {
		jiraOpsOf(e.srv).mu.Lock()
		jiraOpsOf(e.srv).issues[c.key] = cachedIssue{at: time.Now(), issue: &jiraIssue{Key: c.key}}
		jiraOpsOf(e.srv).mu.Unlock()
		for len(jiraOpsOf(e.srv).kick) > 0 {
			<-jiraOpsOf(e.srv).kick
		}
		rec, calls := e.jiraCall(t, twgLog, "POST", "/api/jira/assign", c.body)
		if rec.Code != c.code || strings.TrimSpace(rec.Body.String()) != c.answer {
			t.Errorf("%s: %d %s, want %d %s", c.name, rec.Code, rec.Body, c.code, c.answer)
		}
		if !slices.Equal(calls, c.twg) {
			t.Errorf("%s, twg calls:\n%s\nwant:\n%s", c.name, strings.Join(calls, "\n"), strings.Join(c.twg, "\n"))
		}
		jiraOpsOf(e.srv).mu.Lock()
		_, kept := jiraOpsOf(e.srv).issues[c.key]
		jiraOpsOf(e.srv).mu.Unlock()
		if kept || len(jiraOpsOf(e.srv).kick) != 1 {
			t.Errorf("%s: the issue read is kept %v, %d refetches asked for", c.name, kept, len(jiraOpsOf(e.srv).kick))
		}
	}
}

// Assign to me refuses what names no Jira issue before twg runs, and when reading or assigning the
// issue fails it answers 502 saying so in the start's words.
func TestJiraAssignFails(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	for _, body := range []map[string]any{{"key": "nt-fix-login"}, {"key": "nope"}, {}, {"key": "DEMO-11", "reassign": "maybe"}} {
		if rec, calls := e.jiraCall(t, twgLog, "POST", "/api/jira/assign", body); rec.Code != http.StatusBadRequest || len(calls) != 0 {
			t.Errorf("%v: %d %s, twg calls %q", body, rec.Code, rec.Body, calls)
		}
	}
	for _, c := range []struct {
		name, key string
		files     map[string]string // what standInTwg finds in the env's root
		error     string
		twg       []string
	}{
		{"an issue Jira does not have", "DEMO-15", nil,
			"could not read DEMO-15 in Jira: twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it",
			[]string{readCall("DEMO-15")}},
		{"the assignment refused", "DEMO-11", map[string]string{"fail-update": ""}, "could not assign DEMO-11 to you: twg jira workitem update: The team does not exist",
			[]string{readCall("DEMO-11"), assignCall("DEMO-11")}},
		{"your account unknown", "DEMO-14", map[string]string{"assignee-DEMO-14": assignedToMe, "fail-whoami": ""},
			"could not assign DEMO-14 to you: your Jira account could not be read: twg whoami: twg: the token expired",
			[]string{readCall("DEMO-14"), whoamiCall}},
		{"your account not in twg whoami's answer", "DEMO-14", map[string]string{"assignee-DEMO-14": assignedToMe, "no-account": ""},
			"could not assign DEMO-14 to you: your Jira account could not be read: twg whoami: no account ID in its answer",
			[]string{readCall("DEMO-14"), whoamiCall}},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := newExampleJiraEnv(t)
			for name, content := range c.files {
				writeFile(t, filepath.Join(e.root, name), content)
			}
			rec, calls := e.jiraCall(t, twgLog, "POST", "/api/jira/assign", map[string]any{"key": c.key})
			if got := decode[jiraNotAssigned](t, rec); rec.Code != http.StatusBadGateway || got != (jiraNotAssigned{Key: c.key, Error: c.error}) {
				t.Errorf("%d %s\nwant error %q", rec.Code, rec.Body, c.error)
			}
			if !slices.Equal(calls, c.twg) {
				t.Errorf("twg calls %q, want %q", calls, c.twg)
			}
		})
	}
}

// searchFor is GET /api/jira/search for q.
func searchFor(q string) string { return "/api/jira/search?" + url.Values{"q": {q}}.Encode() }

// searchCall is the twg call of a search whose JQL is jql.
func searchCall(jql string) string {
	return "jira workitem query --jql " + jql + " --fields " + searchFields + " -n 20 -o json"
}

// searchGet is the twg call of a search that reads an issue by its key.
func searchGet(key string) string {
	return "jira workitem get " + key + " --fields " + searchFields + " -o json"
}

// readTree has the board hold a hierarchy read from Jira: the places of keys, and of each epic of
// epics its children.
func (e *ticketEnv) readTree(keys []string, epics map[string][]string) {
	tree := &jiraTree{Checked: rfc3339(time.Now()), Nodes: map[string]*jiraNode{}, Epics: map[string]*jiraEpic{}}
	for _, key := range keys {
		tree.Nodes[key] = &jiraNode{Key: key, Read: true}
	}
	for epic, children := range epics {
		e := &jiraEpic{Children: []epicChild{}}
		for _, key := range children {
			e.Children = append(e.Children, epicChild{Key: key})
		}
		tree.Epics[epic] = e
	}
	jiraOpsOf(e.srv).mu.Lock()
	jiraOpsOf(e.srv).tree = tree
	jiraOpsOf(e.srv).mu.Unlock()
}

// A search of Jira from the Board by words finds the issues whose text has them, quoted for JQL and
// held to the projects of the issues Jira answered for the board, each quoted; the latest updated
// first, 20 at most. Each issue says whose it is, yours by your account, read once, whether the
// ledger has it, and whether Track on board takes it; one whose key is no Jira key is left out.
func TestJiraSearch(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.tickets, "DEMO-10.json"), `{"key": "DEMO-10", "status": "implementing"}`)
	rec, calls := e.jiraCall(t, twgLog, "GET", searchFor("widget"), nil)
	want := jiraSearch{Query: "widget", Issues: []jiraHit{
		{Key: "DEMO-20", Summary: "Export the widget report", Status: "Open", Category: categoryNew, Type: "Story", Mine: yours(false), URL: exampleBrowse + "DEMO-20"},
		{Key: "DEMO-21", Summary: "Widget export times out", Status: "In Progress", Category: categoryInProgress, Type: "Bug", Assignee: "Grace Example",
			Mine: yours(false), URL: exampleBrowse + "DEMO-21", Trackable: true},
		{Key: "DEMO-10", Summary: "Already on the board", Status: "In Progress", Category: categoryInProgress, Type: "Task", Assignee: "Ada Example",
			Mine: yours(true), URL: exampleBrowse + "DEMO-10", OnBoard: true, Trackable: true},
	}}
	if got := decode[jiraSearch](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Errorf("search: %d\n%+v\nwant:\n%+v", rec.Code, got, want)
	}
	if want := []string{searchCall(`project in ("DEMO") AND text ~ "widget"` + searchOrder), whoamiCall}; !slices.Equal(calls, want) {
		t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}

	for _, c := range []struct{ q, query, jql string }{
		{`say "hi" \ there`, `say "hi" \ there`, `project in ("DEMO") AND text ~ "say \"hi\" \\ there"`},
		{"  fix \t the\n button\x00 ", "fix the button", `project in ("DEMO") AND text ~ "fix the button"`},
		{strings.Repeat("é", maxSearchQuery), strings.Repeat("é", maxSearchQuery), `project in ("DEMO") AND text ~ "` + strings.Repeat("é", maxSearchQuery) + `"`},
	} {
		rec, calls := e.jiraCall(t, twgLog, "GET", searchFor(c.q), nil)
		if got := decode[jiraSearch](t, rec); rec.Code != http.StatusOK || got.Query != c.query || len(got.Issues) != 3 {
			t.Errorf("%q: %d, query %q, %d issues", c.q, rec.Code, got.Query, len(got.Issues))
		}
		if want := []string{searchCall(c.jql + searchOrder)}; !slices.Equal(calls, want) {
			t.Errorf("%q, twg calls:\n%s\nwant:\n%s", c.q, strings.Join(calls, "\n"), strings.Join(want, "\n"))
		}
	}

	writeFile(t, filepath.Join(e.root, "search.json"), `{"data":{"issues":[`+
		`{"key":"DEMO-30","status":{"name":"Ready to Ship","statusCategory":{"key":"indeterminate"}},"issuetype":{"name":"Story"}},`+
		`{"key":"DEMO-31","status":{"name":"In Progress","statusCategory":{"key":"indeterminate"}},"issuetype":{"name":"Initiative","hierarchyLevel":1}},`+
		`{"key":"DEMO-32","status":{"name":"In Review","statusCategory":{"key":"indeterminate"}},"issuetype":{"name":"Task"}},`+
		`{"key":"DEMO-33","status":{"name":"Done","statusCategory":{"key":"done"}},"issuetype":{"name":"Task"}}]}}`)
	rec, _ = e.jiraCall(t, twgLog, "GET", searchFor("deploy"), nil)
	var trackable []string
	for _, h := range decode[jiraSearch](t, rec).Issues {
		if h.Trackable {
			trackable = append(trackable, h.Key)
		}
	}
	if !slices.Equal(trackable, []string{"DEMO-32"}) {
		t.Errorf("Track on board takes %q; not one Ready to Ship, an epic or one done", trackable)
	}

	var many []string
	for n := 1; n <= searchLimit+5; n++ {
		many = append(many, fmt.Sprintf(`{"key":"DEMO-%d","summary":"Widget %d","status":{"name":"Open","statusCategory":{"key":"new"}}}`, 100+n, n))
	}
	writeFile(t, filepath.Join(e.root, "search.json"), `{"data":{"issues":[`+strings.Join(many, ",")+`]}}`)
	rec, _ = e.jiraCall(t, twgLog, "GET", searchFor("many widgets"), nil)
	if got := decode[jiraSearch](t, rec); len(got.Issues) != searchLimit || got.Issues[0].Key != "DEMO-101" || got.Issues[searchLimit-1].Key != "DEMO-120" {
		t.Errorf("past the limit: %+v", got.Issues)
	}
}

// A key in any case, or a link to an issue however long, finds that issue wherever it is, read as the
// drawer reads one. When Jira has no such issue that you can see, as for utf-8, which is no key but
// words, the search is for the issues whose text has it, and one that finds none answers no issue
// rather than an error; a read that fails otherwise answers 502.
func TestJiraSearchByKey(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	writeFile(t, filepath.Join(e.root, "assignee-DEMO-12"), assignedToGrace)
	link := "https://example.atlassian.net/browse/DEMO-13?atlOrigin=" + strings.Repeat("eyJpIjoiNmQ", 10)
	for _, c := range []struct {
		q    string
		hit  jiraHit
		twg  []string
		long bool // longer than the words a search takes
	}{
		{"demo-12", jiraHit{Key: "DEMO-12", Summary: "Fix the button", Status: "In Progress", Category: categoryInProgress, Type: "Task", Assignee: "Grace Example",
			Mine: yours(false), Trackable: true}, []string{searchGet("DEMO-12"), whoamiCall}, false},
		{link, jiraHit{Key: "DEMO-13", Summary: "Write the docs", Status: "Open", Category: categoryNew, Type: "Task", Mine: yours(false)},
			[]string{searchGet("DEMO-13")}, true},
	} {
		rec, calls := e.jiraCall(t, twgLog, "GET", searchFor(c.q), nil)
		if got := decode[jiraSearch](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, jiraSearch{Query: c.hit.Key, Issues: []jiraHit{c.hit}}) {
			t.Errorf("%q: %d\n%+v\nwant %+v", c.q, rec.Code, got, c.hit)
		}
		if !slices.Equal(calls, c.twg) || c.long != (utf8.RuneCountInString(c.q) > maxSearchQuery) {
			t.Errorf("%q, twg calls %q, want %q", c.q, calls, c.twg)
		}
	}

	writeFile(t, filepath.Join(e.root, "search.json"), `{"data":{"issues":[{"key":"DEMO-21","summary":"Handle UTF-8 file names"}]}}`)
	rec, calls := e.jiraCall(t, twgLog, "GET", searchFor("utf-8"), nil)
	if got := decode[jiraSearch](t, rec); rec.Code != http.StatusOK || got.Query != "UTF-8" || len(got.Issues) != 1 || got.Issues[0].Key != "DEMO-21" {
		t.Errorf("utf-8: %d %+v", rec.Code, got)
	}
	if want := []string{searchGet("UTF-8"), searchCall(`text ~ "UTF-8"` + searchOrder)}; !slices.Equal(calls, want) {
		t.Errorf("utf-8, twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}

	writeFile(t, filepath.Join(e.root, "search.json"), `{"data":{"issues":[]}}`)
	rec, calls = e.jiraCall(t, twgLog, "GET", searchFor("DEMO-99"), nil)
	if body := strings.TrimSpace(rec.Body.String()); rec.Code != http.StatusOK || body != `{"query":"DEMO-99","issues":[]}` {
		t.Errorf("a key Jira has no issue of: %d %s", rec.Code, body)
	}
	if want := []string{searchGet("DEMO-99"), searchCall(`text ~ "DEMO-99"` + searchOrder)}; !slices.Equal(calls, want) {
		t.Errorf("DEMO-99, twg calls %q, want %q", calls, want)
	}

	writeFile(t, filepath.Join(e.root, "fail-get"), "")
	rec, calls = e.jiraCall(t, twgLog, "GET", searchFor("DEMO-14"), nil)
	if body := strings.TrimSpace(rec.Body.String()); rec.Code != http.StatusBadGateway || body != "twg jira workitem get: twg: the token expired" ||
		!slices.Equal(calls, []string{searchGet("DEMO-14")}) {
		t.Errorf("a read that fails: %d %s, twg calls %q", rec.Code, body, calls)
	}
}

// A search by words is held to the projects jira_todo_jql holds the To Do lane to, else to those of
// the issues Jira answered for the board, Open's and the hierarchy's, each quoted, as IS is a word of
// JQL too; a ledger key Jira never answered for has no say, and with none known it searches every
// project. A key is read wherever it is.
func TestJiraSearchScope(t *testing.T) {
	words := `text ~ "widget"`
	for _, c := range []struct {
		name    string
		todoJQL string
		ledger  []string
		todo    bool                // the To Do lane fetched
		read    []string            // the places of these keys read
		epics   map[string][]string // the children of these epics fetched
		jql     string
	}{
		{"jira_todo_jql's projects", `project in (OPS, "Data Team") AND assignee = currentUser() ORDER BY rank`, nil, true, nil, nil,
			`project in (OPS, "Data Team") AND ` + words},
		{"To Do's projects", "", nil, true, nil, nil, `project in ("DEMO") AND ` + words},
		{"the hierarchy's projects", "", nil, false, []string{"IS-4", "OPS-3"}, map[string][]string{"DEMO-1": {"WEB-5"}},
			`project in ("DEMO", "IS", "OPS", "WEB") AND ` + words},
		{"a ledger Jira never answered for", "", []string{"OLDPROJ-7", "PROJY-12", "nt-notes"}, false, nil, nil, words},
		{"a To Do query with an OR", "project = OPS OR assignee = currentUser()", nil, true, nil, nil, `project in ("DEMO") AND ` + words},
		{"none known", "", nil, false, nil, nil, words},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := newExampleJiraEnv(t)
			e.srv.cfg.JiraTodoJQL = c.todoJQL
			for _, key := range c.ledger {
				writeFile(t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "status": "done"}`, key))
			}
			if c.todo {
				if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err != nil {
					t.Fatal(err)
				}
			}
			if c.read != nil || c.epics != nil {
				e.readTree(c.read, c.epics)
			}
			for q, first := range map[string]string{"widget": searchCall(c.jql + searchOrder), "ops-7": searchGet("OPS-7")} {
				rec, calls := e.jiraCall(t, twgLog, "GET", searchFor(q), nil)
				if rec.Code != http.StatusOK || len(calls) == 0 || calls[0] != first {
					t.Errorf("%q: %d, twg calls:\n%s\nwant first:\n%s", q, rec.Code, strings.Join(calls, "\n"), first)
				}
			}
		})
	}
}

// A search held to the projects Jira answered for the board, which Jira then refuses for one of
// them, archived since or no longer yours to see, runs again for every project; one held to
// jira_todo_jql's projects, the config's, fails with Jira's words.
func TestJiraSearchProjectGone(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.readTree([]string{"OLDPROJ-7", "DEMO-10"}, nil)
	writeFile(t, filepath.Join(e.root, "gone-OLDPROJ"), "")
	rec, calls := e.jiraCall(t, twgLog, "GET", searchFor("widget"), nil)
	if got := decode[jiraSearch](t, rec); rec.Code != http.StatusOK || len(got.Issues) != 3 {
		t.Errorf("a project gone: %d %+v", rec.Code, got)
	}
	want := []string{searchCall(`project in ("DEMO", "OLDPROJ") AND text ~ "widget"` + searchOrder), searchCall(`text ~ "widget"` + searchOrder), whoamiCall}
	if !slices.Equal(calls, want) {
		t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}

	e.srv.cfg.JiraTodoJQL = `project = "OLDPROJ" AND assignee = currentUser()`
	rec, calls = e.jiraCall(t, twgLog, "GET", searchFor("export"), nil)
	if body := strings.TrimSpace(rec.Body.String()); rec.Code != http.StatusBadGateway ||
		body != "twg jira workitem query: Error in the JQL Query: The value 'OLDPROJ' does not exist for the field 'project'." ||
		!slices.Equal(calls, []string{searchCall(`project in ("OLDPROJ") AND text ~ "export"` + searchOrder)}) {
		t.Errorf("jira_todo_jql's project gone: %d %s, twg calls %q", rec.Code, body, calls)
	}
}

// The searches for the same query asked while one runs wait for it rather than run twg again, each
// answered and marked for itself.
func TestJiraSearchJoins(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	clock := time.Date(2026, 10, 20, 9, 0, 0, 0, time.UTC)
	var asked atomic.Int32 // the searches that looked for an answer, kept or on its way
	jiraOpsOf(e.srv).now = func() time.Time { asked.Add(1); return clock }
	queries := func() int {
		return len(slices.DeleteFunc(joined(invocations(t, twgLog)), func(c string) bool { return !strings.HasPrefix(c, "jira workitem query") }))
	}
	writeFile(t, filepath.Join(e.root, "hold-search"), "")
	const searches = 5
	codes := make(chan int, searches)
	for range searches {
		go func() { codes <- call(t, e.mux, "GET", searchFor("widget"), nil).Code }()
	}
	if !eventually(10*time.Second, func() bool { return asked.Load() == searches && queries() == 1 }) {
		t.Errorf("%d searches asked, %d queries", asked.Load(), queries())
	}
	if err := os.Remove(filepath.Join(e.root, "hold-search")); err != nil {
		t.Fatal(err)
	}
	for range searches {
		if code := <-codes; code != http.StatusOK {
			t.Errorf("a search answered %d", code)
		}
	}
	if n := queries(); n != 1 {
		t.Errorf("%d searches ran %d queries", searches, n)
	}
}

// When your account cannot be read, a search marks no assigned issue yours or another's (mine null),
// and reads it no sooner again than accountRetry later, which it logs once; an issue nobody has is
// not yours either way.
func TestJiraSearchAccountUnknown(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	logs := captureSlog(t)
	clock := time.Date(2026, 10, 20, 9, 0, 0, 0, time.UTC)
	jiraOpsOf(e.srv).now = func() time.Time { return clock }
	reads := func() int {
		return len(slices.DeleteFunc(joined(invocations(t, twgLog)), func(c string) bool { return c != whoamiCall }))
	}
	marks := func(q string) []string {
		t.Helper()
		var out []string
		for _, h := range decode[jiraSearch](t, call(t, e.mux, "GET", searchFor(q), nil)).Issues {
			out = append(out, h.Key+" "+mineMark(h.Mine))
		}
		return out
	}
	writeFile(t, filepath.Join(e.root, "fail-whoami"), "")
	unknown := []string{"DEMO-20 false", "DEMO-21 null", "DEMO-10 null"}
	for _, q := range []string{"widget", "export", "widget"} {
		if got := marks(q); !slices.Equal(got, unknown) {
			t.Errorf("%q: %q, want %q", q, got, unknown)
		}
	}
	if n, logged := reads(), strings.Count(logs.String(), "cannot read your Jira account"); n != 1 || logged != 1 {
		t.Errorf("your account read %d times, logged %d times", n, logged)
	}

	if err := os.Remove(filepath.Join(e.root, "fail-whoami")); err != nil {
		t.Fatal(err)
	}
	clock = clock.Add(accountRetry)
	if got, want := marks("widget"), []string{"DEMO-20 false", "DEMO-21 false", "DEMO-10 true"}; !slices.Equal(got, want) || reads() != 2 {
		t.Errorf("%s later: %q, want %q; your account read %d times", accountRetry, got, want, reads())
	}
}

// todoProjects reads the project clause of the To Do lane's query, and only one that holds for all
// its issues.
func TestTodoProjects(t *testing.T) {
	for jql, want := range map[string][]string{
		"project = DEMO": {"DEMO"},
		`assignee = currentUser() AND project in (DEMO, "Data Team", 10007) ORDER BY rank`: {"DEMO", `"Data Team"`, "10007"},
		"PROJECT IN(demo) order by rank":                      {"demo"},
		`project = "a \"b\" (c), or d" AND x = y`:             {`"a \"b\" (c), or d"`},
		`project = DEMO AND summary ~ "this or that"`:         {"DEMO"},
		`project = DEMO AND status NOT IN ("Done")`:           {"DEMO"},
		exampleJiraTodoJQL:                                    nil,
		"project = DEMO OR assignee = currentUser()":          nil,
		"project = DEMO || assignee = currentUser()":          nil,
		"NOT project = DEMO":                                  nil,
		"!(project = DEMO)":                                   nil,
		"project != DEMO":                                     nil,
		"project not in (DEMO)":                               nil,
		"project = A AND project = B":                         nil,
		`project in projectsWhereUserHasPermission("Browse")`: nil,
		"project = A-B":                                       nil,
		"project in ()":                                       nil,
		`project = ""`:                                        nil,
		"project in (A, , B)":                                 nil,
		`project = "unfinished`:                               nil,
		"assignee = currentUser() ORDER BY project":           nil,
		"": nil,
	} {
		if got := todoProjects(jql); !slices.Equal(got, want) {
			t.Errorf("todoProjects(%q) = %q, want %q", jql, got, want)
		}
	}
}

// A search refuses nothing to search for, and words longer than 100 characters, before twg runs, and
// answers 502 with what Jira said when the query fails.
func TestJiraSearchFails(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	for _, target := range []string{"/api/jira/search", searchFor(""), searchFor(" \n\t "), searchFor(strings.Repeat("é", maxSearchQuery+1))} {
		if rec, calls := e.jiraCall(t, twgLog, "GET", target, nil); rec.Code != http.StatusBadRequest || len(calls) != 0 {
			t.Errorf("%s: %d %s, twg calls %q", target, rec.Code, rec.Body, calls)
		}
	}
	writeFile(t, filepath.Join(e.root, "fail-search"), "")
	rec, _ := e.jiraCall(t, twgLog, "GET", searchFor("widget"), nil)
	if body := strings.TrimSpace(rec.Body.String()); rec.Code != http.StatusBadGateway ||
		body != "twg jira workitem query: Error in the JQL Query: The text query is not valid." {
		t.Errorf("a query Jira refuses: %d %s", rec.Code, body)
	}
}

// A search's answer is kept 30 seconds for the same query, its words in any case and spacing, and is
// marked anew on every request: a failure is not kept, and an issue assigned to you meanwhile is
// searched for again.
func TestJiraSearchCache(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	clock := time.Date(2026, 10, 20, 9, 0, 0, 0, time.UTC)
	jiraOpsOf(e.srv).now = func() time.Time { return clock }
	queries := func() int {
		return len(slices.DeleteFunc(joined(invocations(t, twgLog)), func(c string) bool { return !strings.HasPrefix(c, "jira workitem query") }))
	}
	search := func(q string) (int, jiraSearch) {
		t.Helper()
		rec := call(t, e.mux, "GET", searchFor(q), nil)
		if rec.Code != http.StatusOK {
			return rec.Code, jiraSearch{}
		}
		return rec.Code, decode[jiraSearch](t, rec)
	}
	onBoard := func(s jiraSearch, key string) bool {
		return slices.ContainsFunc(s.Issues, func(h jiraHit) bool { return h.Key == key && h.OnBoard })
	}
	for _, step := range []struct {
		after   time.Duration
		q       string
		queries int
	}{
		{0, "Widget", 1},
		{0, "  widget ", 1},
		{searchTTL - time.Second, "WIDGET", 1},
		{time.Second, "widget", 2},
		{0, "export", 3},
	} {
		clock = clock.Add(step.after)
		if code, _ := search(step.q); code != http.StatusOK || queries() != step.queries {
			t.Errorf("%q %s later: %d, %d queries, want %d", step.q, step.after, code, queries(), step.queries)
		}
	}
	if n := len(slices.DeleteFunc(joined(invocations(t, twgLog)), func(c string) bool { return c != whoamiCall })); n != 1 {
		t.Errorf("your account read %d times", n)
	}

	writeFile(t, filepath.Join(e.tickets, "DEMO-20.json"), `{"key": "DEMO-20", "status": "implementing"}`)
	if _, got := search("widget"); !onBoard(got, "DEMO-20") || queries() != 3 {
		t.Errorf("the ledger's DEMO-20, from what was kept: %+v, %d queries", got.Issues, queries())
	}

	clock = clock.Add(searchTTL)
	writeFile(t, filepath.Join(e.root, "fail-search"), "")
	if code, _ := search("widget"); code != http.StatusBadGateway {
		t.Errorf("a failed search: %d", code)
	}
	if err := os.Remove(filepath.Join(e.root, "fail-search")); err != nil {
		t.Fatal(err)
	}
	if code, _ := search("widget"); code != http.StatusOK || queries() != 5 {
		t.Errorf("after a failure: %d, %d queries", code, queries())
	}

	if rec := call(t, e.mux, "POST", "/api/jira/assign", map[string]any{"key": "DEMO-13"}); rec.Code != http.StatusOK {
		t.Fatalf("assign DEMO-13: %d %s", rec.Code, rec.Body)
	}
	search("widget")
	if queries() != 5 {
		t.Errorf("assigning an issue no search found searched again: %d queries", queries())
	}
	writeFile(t, filepath.Join(e.root, "search.json"), `{"data":{"issues":[{"key":"DEMO-13","summary":"Write the docs"}]}}`)
	clock = clock.Add(searchTTL)
	search("docs")
	if rec := call(t, e.mux, "POST", "/api/jira/assign", map[string]any{"key": "DEMO-13"}); rec.Code != http.StatusOK {
		t.Fatalf("assign DEMO-13 again: %d %s", rec.Code, rec.Body)
	}
	search("docs")
	if queries() != 7 {
		t.Errorf("the search that found the issue assigned is kept: %d queries", queries())
	}
}

// A move onto a board that Jira answers 207 Multi-Status went through only for the entries that say
// so; a 204 has no body.
func TestMoveRefused(t *testing.T) {
	for _, c := range []struct{ out, want string }{
		{"", ""},
		{"moved\n", ""},
		{`{"entries":[{"issueId":10011,"issueKey":"DEMO-11","status":200}]}`, ""},
		{`{"entries":[{"issueKey":"DEMO-11","status":503,"errors":["JIRA Agile cannot execute the rank operation at this time."," "]},{"issueKey":"DEMO-12","status":204}]}`,
			"DEMO-11: JIRA Agile cannot execute the rank operation at this time."},
		{`{"entries":[{"issueKey":"DEMO-11","status":400},{"issueKey":"DEMO-12","status":200,"errors":["Issue DEMO-12 is not in the backlog."]}]}`,
			"DEMO-11: status 400; DEMO-12: Issue DEMO-12 is not in the backlog."},
	} {
		if got := moveRefused([]byte(c.out)); got != c.want {
			t.Errorf("moveRefused(%q) = %q, want %q", c.out, got, c.want)
		}
	}
}

// A project's board is its only one, else the one named for it.
func TestPickBoard(t *testing.T) {
	b := func(id int, name string) jiraBoard { return jiraBoard{ID: id, Name: name} }
	for _, c := range []struct {
		name   string
		boards []jiraBoard
		want   jiraBoard
		err    string
	}{
		{"the only one", []jiraBoard{b(17, "PROJ board")}, b(17, "PROJ board"), ""},
		{"the only one, whatever its name", []jiraBoard{b(3, "Team")}, b(3, "Team"), ""},
		{"the one named for the project", []jiraBoard{b(3, "Team"), b(4, " proj Board ")}, b(4, " proj Board "), ""},
		{"one with an id", []jiraBoard{b(0, "PROJ board"), b(5, "Other")}, b(5, "Other"), ""},
		{"none", nil, jiraBoard{}, "project PROJ has no board"},
		{"several, none named for it", []jiraBoard{b(3, "Team"), b(4, "Ops"), b(6, "PROJ")}, jiraBoard{},
			`project PROJ has 3 boards, Team, Ops and PROJ, and none is named "PROJ board"`},
	} {
		got, err := pickBoard("PROJ", c.boards)
		if got != c.want || (err == nil) != (c.err == "") || err != nil && err.Error() != c.err {
			t.Errorf("%s: %+v, %v; want %+v, %q", c.name, got, err, c.want, c.err)
		}
	}
}

// Your account is the one twg whoami names, its data.accountId, read once and kept; an answer that
// names none, and a whoami that fails, fail naming twg whoami.
func TestJiraMyAccount(t *testing.T) {
	ctx := context.Background()
	e, twgLog := newExampleJiraEnv(t)
	for range 2 {
		if me, err := jiraOpsOf(e.srv).myAccount(ctx); me != "me-1" || err != nil {
			t.Errorf("myAccount = %q, %v", me, err)
		}
	}
	if calls := joined(invocations(t, twgLog)); !slices.Equal(calls, []string{whoamiCall}) {
		t.Errorf("twg calls %q, want %q", calls, whoamiCall)
	}
	for file, want := range map[string]string{"no-account": "twg whoami: no account ID in its answer", "fail-whoami": "twg whoami: twg: the token expired"} {
		e, _ := newExampleJiraEnv(t)
		writeFile(t, filepath.Join(e.root, file), "")
		if me, err := jiraOpsOf(e.srv).myAccount(ctx); me != "" || err == nil || err.Error() != want {
			t.Errorf("%s: %q, %v; want %q", file, me, err, want)
		}
	}
}

// A project's board is the one twg jira board query lists for it, else the one of them named for it,
// kept for the next start; a project with none has no board, and is looked up again.
func TestJiraProjectBoard(t *testing.T) {
	boards := func(list ...string) string {
		return `{"apiVersion":"v2","command":"jira.board.query","request":{"projectKeyOrId":"DEMO"},"data":{"boards":[` + strings.Join(list, ",") +
			`],"total":` + strconv.Itoa(len(list)) + `,"startAt":0,"maxResults":50,"isLast":true}}`
	}
	board := func(id int, name string) string {
		return fmt.Sprintf(`{"id":%d,"name":%q,"type":"simple","location":{"projectKey":"DEMO"}}`, id, name)
	}
	for _, c := range []struct {
		name, boards string // boards.json in the env's root, testdata's one board when ""
		want         jiraBoard
		err          string
	}{
		{"one board", "", jiraBoard{ID: 7, Name: "DEMO board"}, ""},
		{"several, one named for the project", boards(board(5, "Team board"), board(9, "DEMO board"), board(6, "DEMO Scrum")), jiraBoard{ID: 9, Name: "DEMO board"}, ""},
		{"none", boards(), jiraBoard{}, "project DEMO has no board"},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := newExampleJiraEnv(t)
			if c.boards != "" {
				writeFile(t, filepath.Join(e.root, "boards.json"), c.boards)
			}
			for range 2 {
				got, err := jiraOpsOf(e.srv).projectBoard(context.Background(), "DEMO")
				if got != c.want || (err == nil) != (c.err == "") || err != nil && err.Error() != c.err {
					t.Errorf("%+v, %v; want %+v, %q", got, err, c.want, c.err)
				}
			}
			want := []string{boardsCall}
			if c.err != "" {
				want = append(want, boardsCall)
			}
			if calls := joined(invocations(t, twgLog)); !slices.Equal(calls, want) {
				t.Errorf("twg calls %q, want %q", calls, want)
			}
		})
	}
}

// An issue is in a board's backlog when twg jira board backlog query, asked for its key alone, finds
// it, the backlog never paged whole; a query that fails says so.
func TestJiraInBacklog(t *testing.T) {
	ctx := context.Background()
	e, twgLog := newExampleJiraEnv(t)
	b := jiraBoard{ID: 7, Name: "DEMO board"}
	writeFile(t, filepath.Join(e.root, "backlog-DEMO-11"), "")
	for _, c := range []struct {
		key     string
		backlog bool
	}{{"DEMO-11", true}, {"DEMO-13", false}} {
		before := len(invocations(t, twgLog))
		if in, err := jiraOpsOf(e.srv).inBacklog(ctx, b, c.key); in != c.backlog || err != nil {
			t.Errorf("%s: %v, %v; want %v", c.key, in, err, c.backlog)
		}
		if calls := joined(invocations(t, twgLog)[before:]); !slices.Equal(calls, []string{backlogCall(c.key)}) {
			t.Errorf("%s: twg calls %q, want %q", c.key, calls, backlogCall(c.key))
		}
	}
	writeFile(t, filepath.Join(e.root, "fail-backlog"), "")
	want := "twg jira board backlog query: The requested board cannot be viewed because it either does not exist or you do not have permission to view it."
	if _, err := jiraOpsOf(e.srv).inBacklog(ctx, b, "DEMO-11"); err == nil || err.Error() != want {
		t.Errorf("a failed query: %v, want %q", err, want)
	}
}

// The backlog query's variables are JSON whatever the key holds: one issue, the key's, and its key.
func TestBacklogVariables(t *testing.T) {
	if got, want := backlogVariables("DEMO-11"), `{"jql":"key = DEMO-11","fields":"key","maxResults":1}`; got != want {
		t.Errorf("backlogVariables = %s, want %s", got, want)
	}
	odd := `DEMO-1" OR key = "X\` + "\n</a>&"
	var v struct {
		JQL        string `json:"jql"`
		Fields     string `json:"fields"`
		MaxResults int    `json:"maxResults"`
	}
	if raw := backlogVariables(odd); json.Unmarshal([]byte(raw), &v) != nil || v.JQL != "key = "+odd || v.Fields != "key" || v.MaxResults != 1 {
		t.Errorf("%q: %s, read back as %+v", odd, raw, v)
	}
}

// jira_rest in tests: the fixtures' site, its Move issues to board of board 7, the Keychain item and
// the account and API token it holds, which nothing may log, answer or pass on to anyone but the site.
const restSite = "example.atlassian.net"
const moveAPI = "/rest/agile/1.0/board/7/issue"
const restItem = "workbench-jira"
const restEmail = "ada@example.com"
const restToken = "ATATT3xFfGF0-demo-api-token-5b1e"
const keychainCall = securityCLI + " find-generic-password -s " + restItem + " -a " + restEmail + " -w"
const itemNotFound = "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain."
const tokenGone = "the Jira API token in Keychain item " + restItem + " is missing or no longer valid: "

// fakeSecurity stands in for macOS's security CLI: a command items knows prints its password, with
// the newline security prints after it, and any other fails as security does for an item it does not
// find. ran records each command.
func fakeSecurity(items map[string]string, ran *[]string) func(context.Context, []string, []string) ([]byte, []byte, error) {
	return func(_ context.Context, argv, _ []string) ([]byte, []byte, error) {
		cmd := strings.Join(argv, " ")
		*ran = append(*ran, cmd)
		if password, ok := items[cmd]; ok {
			return []byte(password + "\n"), nil, nil
		}
		return nil, []byte(itemNotFound + "\n"), errors.New("exit status 44")
	}
}

// siteCall is a request the test's Jira site took.
type siteCall struct {
	Method, Host, Path, User, Password, Type, Body string
}

// jiraSite is restSite in a test, an httptest server over HTTPS that records each request it answers.
type jiraSite struct {
	mu    sync.Mutex
	calls []siteCall
}

func (s *jiraSite) requests() []siteCall {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.calls)
}

// withJiraREST sets jira_rest up for the env: restSite, whatever host it is asked by, answered by
// answer, and a Keychain whose restItem holds restToken for restEmail. It returns the site and the
// security commands run.
func (e *ticketEnv) withJiraREST(t *testing.T, answer http.HandlerFunc) (*jiraSite, *[]string) {
	t.Helper()
	site := &jiraSite{}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		user, password, _ := r.BasicAuth()
		site.mu.Lock()
		site.calls = append(site.calls, siteCall{r.Method, r.Host, r.URL.Path, user, password, r.Header.Get("Content-Type"), string(body)})
		site.mu.Unlock()
		r.Body = io.NopCloser(bytes.NewReader(body))
		answer(w, r)
	}))
	t.Cleanup(srv.Close)
	tr := srv.Client().Transport.(*http.Transport).Clone()
	tr.TLSClientConfig.ServerName = "example.com" // the name httptest's certificate is for
	tr.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}
	t.Cleanup(tr.CloseIdleConnections)
	ran := &[]string{}
	e.srv.cfg.JiraREST = &jiraRESTConfig{Site: restSite, Email: restEmail, Keychain: restItem}
	jiraOpsOf(e.srv).rest.transport = tr
	jiraOpsOf(e.srv).rest.run = fakeSecurity(map[string]string{keychainCall: restToken}, ran)
	return site, ran
}

// moves answers Move issues to board as Jira does a move that went through: 204, its issues out of
// standInTwg's backlog.
func (e *ticketEnv) moves(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Issues []string `json:"issues"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	for _, key := range req.Issues {
		_ = os.Remove(filepath.Join(e.root, "backlog-"+key))
	}
	w.WriteHeader(http.StatusNoContent)
}

// siteAnswering answers every request with status and body.
func siteAnswering(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}
}

// siteHanging answers no request before its client gives up, or a minute passed.
func siteHanging(_ http.ResponseWriter, r *http.Request) {
	select {
	case <-r.Context().Done():
	case <-time.After(time.Minute):
	}
}

// slogBuffer holds what slog logs during a test, safe to read while goroutines log.
type slogBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *slogBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *slogBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

// captureSlog has slog, and the log package it takes over, log every level into a buffer until the
// test ends. Setting the default logger back leaves the log package writing through the buffer's
// handler, so its writer and flags are set back too.
func captureSlog(t *testing.T) *slogBuffer {
	t.Helper()
	logs, prev, out, flags := &slogBuffer{}, slog.Default(), log.Writer(), log.Flags()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() {
		slog.SetDefault(prev)
		log.SetOutput(out)
		log.SetFlags(flags)
	})
	return logs
}

// noToken fails when a text holds restToken, or the Basic auth credentials made of it.
func noToken(t *testing.T, texts ...string) {
	t.Helper()
	basic := base64.StdEncoding.EncodeToString([]byte(restEmail + ":" + restToken))
	for _, text := range texts {
		if strings.Contains(text, restToken) || strings.Contains(text, basic) {
			t.Errorf("the API token shows in %q", text)
		}
	}
}

// keptToken reports whether a holds a token in memory.
func keptToken(a *jiraAPI) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.kept != nil
}

// With jira_rest, the start's board step makes the move itself, over Jira's REST API: POST
// /rest/agile/1.0/board/7/issue on the site, over HTTPS, signed in with the email and the API token the
// Keychain item holds, while the board, the backlog, the assignment and the transition stay on twg. The
// token is read for a move only, and kept for the next.
func TestJiraStartMovesOverREST(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.withTerminals(t)
	logs := captureSlog(t)
	site, keychain := e.withJiraREST(t, e.moves)
	for _, key := range []string{"DEMO-11", "DEMO-14"} {
		writeFile(t, filepath.Join(e.root, "backlog-"+key), "")
	}
	move := func(key string) siteCall {
		return siteCall{http.MethodPost, restSite, moveAPI, restEmail, restToken, "application/json", `{"issues":["` + key + `"]}`}
	}

	rec, calls := e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true})
	answers := []string{rec.Body.String()}
	if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK ||
		got.Jira != (jiraStep{Assigned: true, Board: boardMoved, Transitioned: true, Transition: "In Progress", Status: "Open"}) {
		t.Fatalf("start: %d %s", rec.Code, rec.Body)
	}
	want := []string{readCall("DEMO-11"), assignCall("DEMO-11"), boardsCall, backlogCall("DEMO-11"), statusCall("DEMO-11"),
		transitionsCall("DEMO-11"), transitionCall("DEMO-11")}
	if !slices.Equal(calls, want) {
		t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(want, "\n"))
	}
	if got := site.requests(); !slices.Equal(got, []siteCall{move("DEMO-11")}) {
		t.Errorf("the site took %+v", got)
	}
	if !slices.Equal(*keychain, []string{keychainCall}) {
		t.Errorf("security ran %q", *keychain)
	}
	if _, err := os.Stat(filepath.Join(e.root, "backlog-DEMO-11")); err == nil {
		t.Error("DEMO-11 is still in the backlog")
	}

	// An issue on the board already needs no move, nor the token.
	rec, calls = e.startJira(t, twgLog, map[string]any{"key": "DEMO-13", "transition": true})
	answers = append(answers, rec.Body.String())
	want = []string{readCall("DEMO-13"), assignCall("DEMO-13"), backlogCall("DEMO-13"), transitionsCall("DEMO-13"), transitionCall("DEMO-13")}
	if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || got.Jira.Board != boardOn || !slices.Equal(calls, want) {
		t.Errorf("on the board: %d %s, twg calls %q", rec.Code, rec.Body, calls)
	}

	// The next move signs in with the token read for the first; DEMO-14 then has no In Progress
	// transition.
	rec, _ = e.startJira(t, twgLog, map[string]any{"key": "DEMO-14", "transition": true})
	answers = append(answers, rec.Body.String())
	if got := decode[startRefusal](t, rec); rec.Code != http.StatusBadGateway || got.Jira.Board != boardMoved || got.Jira.Failed != stepTransition {
		t.Errorf("DEMO-14: %d %s", rec.Code, rec.Body)
	}
	if got := site.requests(); !slices.Equal(got, []siteCall{move("DEMO-11"), move("DEMO-14")}) || len(*keychain) != 1 {
		t.Errorf("the site took %+v, security ran %q", got, *keychain)
	}
	noToken(t, append(answers, logs.String(), readText(t, twgLog))...)
}

// With jira_rest, a move Jira refuses fails the board step with what Jira said: a 207 refusing the
// issue, a status of no 2xx, a redirect, which is not followed so that the token goes to the site
// alone, or no answer in time; a call that failed has the board looked up again. A token the Keychain
// does not give, or one Jira answers 401 or 403, fails it saying so; one Jira refused is dropped, for
// the next move to read it again. The token is never logged, answered or passed to twg.
func TestJiraStartRESTMoveFails(t *testing.T) {
	refusal := readText(t, filepath.Join("testdata", "jira", "move-refused.json"))
	busy := "JIRA Agile cannot execute the rank operation at this time. Please try again later."
	locked := "security: SecKeychainSearchCopyNext: User interaction is not allowed."
	moved := siteAnswering(http.StatusNoContent, "") // what the site would answer, were it asked
	redirect := func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://elsewhere.example.com"+moveAPI, http.StatusTemporaryRedirect)
	}
	failing := func(context.Context, []string, []string) ([]byte, []byte, error) { // printing the password all the same
		return []byte(restToken + "\n"), []byte(locked + "\n"), errors.New("exit status 36")
	}
	stuck := func(ctx context.Context, _, _ []string) ([]byte, []byte, error) {
		<-ctx.Done()
		return nil, nil, ctx.Err()
	}
	shorter := func(a *jiraAPI) { a.timeout, a.readTimeout = 200*time.Millisecond, 50*time.Millisecond }
	cut := restToken + strings.Repeat("x", securityPromptMax-len(restToken)) // as security's prompt keeps a longer one
	refused := "jira_rest's account " + restEmail + " may not move issues onto this board, which takes Jira's Schedule Issues permission in its project: "
	for _, c := range []struct {
		name     string
		answer   http.HandlerFunc
		security func(context.Context, []string, []string) ([]byte, []byte, error) // the Keychain; restItem holding restToken when nil
		reason   string
		requests int  // the requests the site took
		kept     bool // the token is in memory after
		board    bool // the board is known after, not to be looked up again
	}{
		{"207 refusing the issue", siteAnswering(http.StatusMultiStatus, refusal), nil, "POST " + moveAPI + ": DEMO-11: " + busy, 1, true, true},
		{"401", siteAnswering(http.StatusUnauthorized, "Client must be authenticated to access this resource."), nil,
			tokenGone + "POST " + moveAPI + ": 401 Unauthorized", 1, false, false},
		{"401 for a token of 128 characters", siteAnswering(http.StatusUnauthorized, ""), fakeSecurity(map[string]string{keychainCall: cut}, &[]string{}),
			tokenGone + "POST " + moveAPI + ": 401 Unauthorized; the token is 128 characters long, as security's password prompt cuts what is pasted into it: " +
				"store it again from the clipboard (README › Jira writes)", 1, false, false},
		{"403", siteAnswering(http.StatusForbidden, `{"errorMessages":["You do not have permission to rank issues."],"errors":{}}`), nil,
			refused + "POST " + moveAPI + ": 403 Forbidden: You do not have permission to rank issues.", 1, true, false},
		{"server error", siteAnswering(http.StatusInternalServerError, "<html><body>Something went wrong.</body></html>"), nil,
			"POST " + moveAPI + ": 500 Internal Server Error", 1, true, false},
		{"redirect", redirect, nil, "POST " + moveAPI + ": 307 Temporary Redirect", 1, true, false},
		{"no answer in time", siteHanging, nil, "POST " + moveAPI + ": timed out after 200ms", 1, true, false},
		{"no Keychain item", moved, fakeSecurity(nil, &[]string{}), tokenGone + itemNotFound, 0, false, true},
		{"an empty Keychain item", moved, fakeSecurity(map[string]string{keychainCall: " "}, &[]string{}), tokenGone + "the item holds no password", 0, false, true},
		{"security failing", moved, failing, tokenGone + locked, 0, false, true},
		{"security stuck", moved, stuck, "could not read the Jira API token in Keychain item " + restItem + ": security timed out after 50ms", 0, false, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := newExampleJiraEnv(t)
			_, record := e.withTerminals(t)
			logs := captureSlog(t)
			writeFile(t, filepath.Join(e.root, "backlog-DEMO-11"), "")
			site, _ := e.withJiraREST(t, c.answer)
			if c.security != nil {
				jiraOpsOf(e.srv).rest.run = c.security
			}
			shorter(jiraOpsOf(e.srv).rest)

			rec, calls := e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true})
			done := "assigned DEMO-11 to you, but could not move it onto its board: " + strings.TrimRight(c.reason, ". ")
			want := jiraStep{Assigned: true, Status: "Open", Failed: stepBoard, Reason: c.reason, Error: done}
			if got := decode[startRefusal](t, rec); rec.Code != http.StatusBadGateway || got.Error != done+"; the session was not started" || got.Jira != want {
				t.Errorf("%d %s\nwant reason %q", rec.Code, rec.Body, c.reason)
			}
			if want := []string{readCall("DEMO-11"), assignCall("DEMO-11"), boardsCall, backlogCall("DEMO-11")}; !slices.Equal(calls, want) {
				t.Errorf("twg calls %q, want %q", calls, want)
			}
			if got := site.requests(); len(got) != c.requests || len(got) > 0 && got[0].Host != restSite {
				t.Errorf("the site took %+v", got)
			}
			if kept := keptToken(jiraOpsOf(e.srv).rest); kept != c.kept {
				t.Errorf("token kept %v, want %v", kept, c.kept)
			}
			jiraOpsOf(e.srv).mu.Lock()
			_, board := jiraOpsOf(e.srv).boards["DEMO"]
			jiraOpsOf(e.srv).mu.Unlock()
			if board != c.board {
				t.Errorf("board known %v, want %v", board, c.board)
			}
			if e.o.term.tmux.hasSession("DEMO-11-1") {
				t.Error("a session started")
			}
			if data, _ := os.ReadFile(record); len(data) != 0 {
				t.Errorf("claude ran: %q", data)
			}
			noToken(t, rec.Body.String(), logs.String(), readText(t, twgLog))
		})
	}
}

// The API token is read with a 5 s timeout, kept for 10 minutes and read again after them, or for
// another item.
func TestJiraAPIToken(t *testing.T) {
	a := newJiraAPI()
	if a.readTimeout != 5*time.Second || a.ttl != 10*time.Minute {
		t.Errorf("read timeout %s, kept %s", a.readTimeout, a.ttl)
	}
	clock := time.Date(2026, 10, 19, 9, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return clock }
	other := securityCLI + " find-generic-password -s workbench-jira-2 -a " + restEmail + " -w"
	var ran []string
	var limits []time.Duration
	keychain := fakeSecurity(map[string]string{keychainCall: restToken, other: "ATATT-other"}, &ran)
	a.run = func(ctx context.Context, argv, env []string) ([]byte, []byte, error) {
		deadline, _ := ctx.Deadline()
		limits = append(limits, time.Until(deadline))
		return keychain(ctx, argv, env)
	}
	for _, step := range []struct {
		after       time.Duration
		item, token string
		reads       int
	}{
		{0, restItem, restToken, 1},
		{tokenTTL - time.Second, restItem, restToken, 1},
		{time.Second, restItem, restToken, 2},
		{0, "workbench-jira-2", "ATATT-other", 3},
		{0, restItem, restToken, 4},
	} {
		clock = clock.Add(step.after)
		got, err := a.token(context.Background(), &jiraRESTConfig{Site: restSite, Email: restEmail, Keychain: step.item}, nil)
		if err != nil || got.secret != step.token || len(ran) != step.reads {
			t.Errorf("%s %s later: %v, %d reads", step.item, step.after, err, len(ran))
		}
	}
	for _, limit := range limits {
		if limit <= 4*time.Second || limit > 5*time.Second {
			t.Errorf("security was given %s", limit)
		}
	}
}

// A token leaves memory ttl after its read, whether or not anything asks for it again.
func TestJiraAPITokenDropped(t *testing.T) {
	a := newJiraAPI()
	a.ttl = 300 * time.Millisecond
	a.run = fakeSecurity(map[string]string{keychainCall: restToken}, &[]string{})
	if _, err := a.token(context.Background(), &jiraRESTConfig{Site: restSite, Email: restEmail, Keychain: restItem}, nil); err != nil || !keptToken(a) {
		t.Fatalf("read: %v", err)
	}
	if !eventually(5*time.Second, func() bool { return !keptToken(a) }) {
		t.Error("the token is still in memory")
	}
}

// The program that gives the token runs as itself, not through a shell: its arguments reach it as
// they are, its output and its errors come back apart, and it is stopped when its time is up. Given an
// environment, it runs in it, from its HOME.
func TestRunArgv(t *testing.T) {
	stdout, stderr, err := runArgv(context.Background(), []string{"/bin/echo", "$HOME", "`id`;", "a b"}, nil)
	if err != nil || string(stdout) != "$HOME `id`; a b\n" || len(stderr) != 0 {
		t.Errorf("echo: %q %q %v", stdout, stderr, err)
	}
	stdout, stderr, err = runArgv(context.Background(), []string{"/bin/ls", filepath.Join(t.TempDir(), "missing")}, nil)
	if err == nil || len(stdout) != 0 || !strings.Contains(string(stderr), "missing") {
		t.Errorf("ls: %q %q %v", stdout, stderr, err)
	}
	home := realTempDir(t)
	t.Setenv("WORKBENCH_TOKEN_TEST", "this process's")
	stdout, _, err = runArgv(context.Background(), []string{"/bin/sh", "-c", `printf '%s %s %s' "$(pwd -P)" "$HOME" "${WORKBENCH_TOKEN_TEST:-unset}"`}, []string{"HOME=" + home, "PATH=/usr/bin:/bin"})
	if err != nil || string(stdout) != home+" "+home+" unset" {
		t.Errorf("in an environment: %q %v", stdout, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, _, err := runArgv(ctx, []string{"/bin/sleep", "30"}, nil); err == nil || time.Since(start) > 10*time.Second {
		t.Errorf("sleep: %v after %s", err, time.Since(start))
	}
}

// With jira_rest.token_command, a move onto a board signs in with the token the command prints: run
// without a shell, its {site} and {email} filled in, in the environment and from the home folder of the
// programs Workbench runs, read once and kept as a Keychain item's token is; security never runs. The
// token is never logged, answered or passed on but to the site.
func TestJiraTokenCommand(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.withTerminals(t)
	logs := captureSlog(t)
	site, keychain := e.withJiraREST(t, e.moves)
	ran, command := filepath.Join(e.root, "token.log"), filepath.Join(e.bin, "jira-token")
	writeScript(t, command, "#!/bin/sh\nprintf '%s|%s|%s\\n' \"$*\" \"$(pwd -P)\" \"$HOME\" >> @LOG@\nprintf '%s\\n' "+restToken+"\n", "@LOG@", ran)
	e.srv.cfg.JiraREST = &jiraRESTConfig{Site: restSite, Email: restEmail, TokenCommand: []string{command, "--site={site}", "{email}"}}
	jiraOpsOf(e.srv).rest.run = runArgv
	var answers []string
	for _, key := range []string{"DEMO-11", "DEMO-13"} {
		writeFile(t, filepath.Join(e.root, "backlog-"+key), "")
		rec, _ := e.startJira(t, twgLog, map[string]any{"key": key, "transition": true})
		answers = append(answers, rec.Body.String())
		if got := decode[startAnswer](t, rec); rec.Code != http.StatusOK || got.Jira.Board != boardMoved {
			t.Errorf("%s: %d %s", key, rec.Code, rec.Body)
		}
	}
	if got := site.requests(); len(got) != 2 || got[0].Password != restToken || got[1].Password != restToken || got[0].User != restEmail {
		t.Errorf("the site took %+v", got)
	}
	if got := readText(t, ran); got != "--site="+restSite+" "+restEmail+"|"+e.root+"|"+e.root+"\n" {
		t.Errorf("the token command ran %q", got)
	}
	if len(*keychain) != 0 {
		t.Errorf("security ran %q", *keychain)
	}
	noToken(t, append(answers, logs.String(), readText(t, twgLog))...)
}

// A token command that fails, prints nothing, or takes too long fails the board step saying so in its
// standard error's words, never in what it printed on its standard output.
func TestJiraTokenCommandFails(t *testing.T) {
	for _, c := range []struct {
		name, script, reason string
		timeout              time.Duration // the read's, keychainTimeout when 0
	}{
		{"failing", "printf '%s\\n' " + restToken + "; echo 'jira-token: no session' >&2; exit 1",
			"the Jira API token that jira_rest.token_command prints is missing or no longer valid: jira-token: no session", 0},
		{"printing nothing", "exit 0", "the Jira API token that jira_rest.token_command prints is missing or no longer valid: it printed nothing", 0},
		{"stuck", "exec sleep 30", "could not read the Jira API token that jira_rest.token_command prints: jira-token timed out after 200ms", 200 * time.Millisecond},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, twgLog := newExampleJiraEnv(t)
			e.withTerminals(t)
			logs := captureSlog(t)
			site, _ := e.withJiraREST(t, e.moves)
			command := filepath.Join(e.bin, "jira-token")
			writeScript(t, command, "#!/bin/sh\n"+c.script+"\n")
			e.srv.cfg.JiraREST = &jiraRESTConfig{Site: restSite, Email: restEmail, TokenCommand: []string{command}}
			jiraOpsOf(e.srv).rest.run, jiraOpsOf(e.srv).rest.readTimeout = runArgv, cmp.Or(c.timeout, keychainTimeout)
			writeFile(t, filepath.Join(e.root, "backlog-DEMO-11"), "")
			rec, _ := e.startJira(t, twgLog, map[string]any{"key": "DEMO-11", "transition": true})
			if got := decode[startRefusal](t, rec); rec.Code != http.StatusBadGateway || got.Jira.Failed != stepBoard || got.Jira.Reason != c.reason {
				t.Errorf("%d %s\nwant reason %q", rec.Code, rec.Body, c.reason)
			}
			if got := site.requests(); len(got) != 0 || keptToken(jiraOpsOf(e.srv).rest) {
				t.Errorf("the site took %+v", got)
			}
			noToken(t, rec.Body.String(), logs.String(), readText(t, twgLog))
		})
	}
}

// A token command named without a slash is found on the PATH of the programs Workbench runs, as the
// docs promise, not on Workbench's own; one on neither says it cannot run, not that the token is bad.
func TestJiraTokenCommandOnTheProgramsPath(t *testing.T) {
	dir := realTempDir(t)
	bin := filepath.Join(dir, "bin")
	writeScript(t, filepath.Join(bin, "jira-token"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >&2\nprintf '%s\\n' "+restToken+"\n")
	env := []string{"PATH=relative:" + bin + ":/usr/bin:/bin", "HOME=" + dir}
	a := newJiraAPI()
	rc := &jiraRESTConfig{Site: restSite, Email: restEmail, TokenCommand: []string{"jira-token", "{site}"}}
	if secret, err := a.readToken(context.Background(), rc, env); err != nil || secret != restToken {
		t.Errorf("a token command on the programs' PATH: %v", err)
	}
	if _, stderr, err := runArgv(context.Background(), []string{"jira-token", "x"}, env); err != nil || string(stderr) != "x\n" {
		t.Errorf("it ran with %q, %v", stderr, err)
	}
	rc.TokenCommand = []string{"no-such-token"}
	_, err := a.readToken(context.Background(), rc, env)
	want := "could not read the Jira API token that jira_rest.token_command prints: no-such-token is in no folder of the PATH Workbench runs programs with: give its full path, such as ~/bin/no-such-token"
	if err == nil || err.Error() != want {
		t.Errorf("a token command on no PATH: %v\nwant %s", err, want)
	}
}

// A token command's timeout holds when it leaves a child running that keeps its output open: the
// whole process group goes at the deadline. One that printed the token and exited 0, its child left
// in the background, gives the token a second later.
func TestJiraTokenCommandLeavesAChild(t *testing.T) {
	dir := realTempDir(t)
	stuck, done := filepath.Join(dir, "stuck"), filepath.Join(dir, "done")
	writeScript(t, stuck, "#!/bin/sh\nsleep 10; echo "+restToken+"\n")
	writeScript(t, done, "#!/bin/sh\necho "+restToken+"\nsleep 10 &\n")
	env := []string{"PATH=/usr/bin:/bin", "HOME=" + dir}
	a := newJiraAPI()
	a.readTimeout = 500 * time.Millisecond
	start := time.Now()
	_, err := a.readToken(context.Background(), &jiraRESTConfig{Site: restSite, Email: restEmail, TokenCommand: []string{stuck}}, env)
	if want := "could not read the Jira API token that jira_rest.token_command prints: stuck timed out after 500ms"; err == nil || err.Error() != want {
		t.Errorf("a stuck command with a child: %v", err)
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Errorf("the read took %s past its 500ms", took)
	}
	a.readTimeout = 5 * time.Second
	start = time.Now()
	secret, err := a.readToken(context.Background(), &jiraRESTConfig{Site: restSite, Email: restEmail, TokenCommand: []string{done}}, env)
	if err != nil || secret != restToken || time.Since(start) > 4*time.Second {
		t.Errorf("a command done, its child in the background: %v after %s", err, time.Since(start))
	}
}

// A server configured from a file whose start found no twg on the login PATH has Jira off: it starts
// no fetch of the To Do lane, its refresh reads no Jira, and the Jira routes answer as Jira off, naming
// the fix, twg never run.
func TestJiraOffWhereTwgIsMissing(t *testing.T) {
	e, twgLog := newExampleJiraEnv(t)
	e.srv.cfg.TwgCLI = ""
	e.srv.cfg.path, e.srv.cfg.tools = filepath.Join(e.root, "cfg", "config.json"), &toolsFound{gh: true}
	jiraOpsOf(e.srv).autoFetch = true
	if todo := e.todo(t); todo != nil {
		t.Errorf("todo = %+v", todo)
	}
	started := true
	jiraOpsOf(e.srv).once.Do(func() { started = false })
	if started {
		t.Error("the To Do lane's fetches started")
	}
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	ticketEnvWaitRefresh(e, t)
	for _, req := range []struct {
		method, target string
		body           any
		code           int
	}{
		{"GET", searchFor("widget"), nil, http.StatusServiceUnavailable},
		{"POST", "/api/jira/assign", map[string]any{"key": "DEMO-11"}, http.StatusServiceUnavailable},
		{"GET", "/api/jira/issue?key=DEMO-11", nil, http.StatusBadGateway},
	} {
		if rec := call(t, e.mux, req.method, req.target, req.body); rec.Code != req.code || strings.TrimSpace(rec.Body.String()) != errJiraOff.Error() {
			t.Errorf("%s %s: %d %s", req.method, req.target, rec.Code, rec.Body)
		}
	}
	if calls := invocations(t, twgLog); len(calls) != 0 {
		t.Errorf("twg ran: %q", joined(calls))
	}
}

// GET /api/dashboard tells the start dialog whether Move to In Progress sets a team.
func TestDashboardJiraTeam(t *testing.T) {
	e := newTicketEnv(t)
	team := func() bool {
		return decode[struct {
			JiraTeam bool `json:"jiraTeam"`
		}](t, call(t, e.mux, "GET", "/api/dashboard", nil)).JiraTeam
	}
	if team() {
		t.Error("jiraTeam without jira_team")
	}
	e.srv.cfg.JiraTeam = "00000000-0000-4000-8000-000000000001"
	if !team() {
		t.Error("no jiraTeam with jira_team set")
	}
}

func TestTicketDocs(t *testing.T) {
	e := newTicketEnv(t)
	dir := filepath.Join(e.root, "docs")
	e.srv.cfg.DocsDir = dir
	if got := decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-11", nil)); got.Handoff != nil || got.Plans == nil || len(got.Plans) != 0 {
		t.Errorf("without the dir: %+v", got)
	}
	stamp := func(name, content string, age time.Duration) {
		writeStamped(t, filepath.Join(dir, name), content, time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC).Add(-age))
	}
	stamp("DEMO-11-review.md", "# Review\n\nAll good.\n", 0)
	stamp("DEMO-11-export-plan.md", "# Old plan\n", 48*time.Hour)
	stamp("DEMO-11-later-plan.md", "# New plan\n", time.Hour)
	stamp("DEMO-110-plan.md", "another ticket\n", 0)
	stamp("demo-11-lower.md", "another key\n", 0)
	stamp("DEMO-11-notes.txt", "not markdown\n", 0)
	big := strings.Repeat("a", maxTicketDoc-1) + "é tail"
	stamp("DEMO-11-big.md", big, 72*time.Hour)
	if err := os.Symlink(filepath.Join(e.root, "secret.md"), filepath.Join(dir, "DEMO-11-link.md")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.root, "secret.md"), "outside\n")

	got := decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-11", nil))
	if got.Handoff == nil || got.Handoff.Name != "DEMO-11-review.md" || got.Handoff.Markdown != "# Review\n\nAll good.\n" ||
		got.Handoff.Modified != "2026-10-15T12:00:00Z" || got.Handoff.Truncated {
		t.Errorf("handoff = %+v", got.Handoff)
	}
	var names []string
	for _, p := range got.Plans {
		names = append(names, p.Name)
	}
	if !slices.Equal(names, []string{"DEMO-11-later-plan.md", "DEMO-11-export-plan.md", "DEMO-11-big.md"}) {
		t.Fatalf("plans = %v", names)
	}
	if b := got.Plans[2]; !b.Truncated || b.Markdown != strings.Repeat("a", maxTicketDoc-1) {
		t.Errorf("the big plan: truncated %v, %d bytes", b.Truncated, len(b.Markdown))
	}
	for _, key := range []string{"", "../DEMO-11", "DEMO-11/x", ".hidden", strings.Repeat("x", 65)} {
		if rec := call(t, e.mux, "GET", "/api/tickets/docs?key="+key, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("key %q: %d", key, rec.Code)
		}
	}
}

// GET /api/tickets/plans lists what the Plan tab shows of a ticket, its plans newest first, from
// docs_dir's listing alone, and reads one of them, by name, whole up to maxPlanDoc.
func TestTicketPlans(t *testing.T) {
	e := newTicketEnv(t)
	dir := filepath.Join(e.root, "docs")
	e.srv.cfg.DocsDir = dir
	plans := func(q url.Values) ticketPlans {
		t.Helper()
		rec := call(t, e.mux, "GET", "/api/tickets/plans?"+q.Encode(), nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%v: code %d, body %s", q, rec.Code, rec.Body)
		}
		return decode[ticketPlans](t, rec)
	}
	names := func(ps []planFile) []string {
		out := []string{}
		for _, p := range ps {
			if p.Brief {
				p.Name += " (brief)"
			}
			out = append(out, p.Name)
		}
		return out
	}
	read := func(key, name string) planText {
		t.Helper()
		p := plans(url.Values{"key": {key}, "name": {name}}).Plan
		if p == nil {
			t.Fatalf("%s %s: no plan in the answer", key, name)
		}
		return *p
	}
	if got := plans(url.Values{"key": {"DEMO-11"}}); got.Plans == nil || len(got.Plans) != 0 || got.Plan != nil {
		t.Errorf("without the dir: %+v", got)
	}
	at := time.Date(2026, 10, 15, 12, 0, 0, 0, time.UTC)
	stamp := func(name, content string, age time.Duration) {
		writeStamped(t, filepath.Join(dir, name), content, at.Add(-age))
	}
	stamp("DEMO-11-review.md", "# Review\n", 0)
	stamp("DEMO-11-feedback-1.md", "# Round 1\n", 0)
	stamp("DEMO-11-approval-2.md", "# Approved\n", 0)
	stamp("DEMO-11-qa-1.md", "# QA 1\n", 0)
	stamp("DEMO-11-later-plan.md", "# New plan\n\n| a | b |\n", time.Hour)
	stamp("DEMO-11-b.md", "# Same age: by name\n", time.Hour)
	stamp("DEMO-11-export-plan.md", strings.Repeat("é", maxTicketDoc), 48*time.Hour)
	stamp("DEMO-11-huge-plan.md", strings.Repeat("a", maxPlanDoc+1), 72*time.Hour)
	stamp("DEMO-110-plan.md", "another ticket\n", 0)
	stamp("DEMO-11-notes.txt", "not markdown\n", 0)
	writeFile(t, filepath.Join(e.root, "secret.md"), "outside\n")
	if err := os.Symlink(filepath.Join(e.root, "secret.md"), filepath.Join(dir, "DEMO-11-link.md")); err != nil {
		t.Fatal(err)
	}

	got := plans(url.Values{"key": {"DEMO-11"}})
	want := []string{"DEMO-11-b.md", "DEMO-11-later-plan.md", "DEMO-11-export-plan.md", "DEMO-11-huge-plan.md"}
	if !slices.Equal(names(got.Plans), want) || got.Plan != nil {
		t.Fatalf("plans = %v, plan %+v; want %v", names(got.Plans), got.Plan, want)
	}
	if p := got.Plans[1]; p.Path != filepath.Join(dir, "DEMO-11-later-plan.md") || p.Modified != "2026-10-15T11:00:00Z" || p.Size != int64(len("# New plan\n\n| a | b |\n")) {
		t.Errorf("a plan listed: %+v", p)
	}
	if rec := call(t, e.mux, "GET", "/api/tickets/plans?key=DEMO-11", nil); strings.Contains(rec.Body.String(), "markdown") {
		t.Errorf("the listing reads the plans: %s", rec.Body)
	}

	one := plans(url.Values{"key": {"DEMO-11"}, "name": {"DEMO-11-later-plan.md"}})
	if p := one.Plan; p == nil || p.Name != "DEMO-11-later-plan.md" || p.Markdown != "# New plan\n\n| a | b |\n" || p.TooLarge || p.Modified != "2026-10-15T11:00:00Z" ||
		!slices.Equal(names(one.Plans), want) {
		t.Errorf("one plan: %+v, plans %v", p, names(one.Plans))
	}
	if p := read("DEMO-11", "DEMO-11-export-plan.md"); p.Markdown != strings.Repeat("é", maxTicketDoc) || p.TooLarge {
		t.Errorf("a plan past GET /api/tickets/docs' cut is read whole: %d bytes, too large %v", len(p.Markdown), p.TooLarge)
	}
	if p := read("DEMO-11", "DEMO-11-huge-plan.md"); !p.TooLarge || p.Markdown != "" || p.Size != maxPlanDoc+1 {
		t.Errorf("a plan past maxPlanDoc: too large %v, %d bytes of it, size %d", p.TooLarge, len(p.Markdown), p.Size)
	}
	for _, name := range []string{"DEMO-11-review.md", "DEMO-11-feedback-1.md", "DEMO-11-approval-2.md", "DEMO-11-qa-1.md", "DEMO-110-plan.md", "DEMO-11-notes.txt",
		"DEMO-11-link.md", "../secret.md", dir + "/DEMO-11-b.md", "DEMO-11-gone-plan.md"} {
		if rec := call(t, e.mux, "GET", "/api/tickets/plans?"+url.Values{"key": {"DEMO-11"}, "name": {name}}.Encode(), nil); rec.Code != http.StatusNotFound {
			t.Errorf("name %q: %d %s", name, rec.Code, rec.Body)
		}
	}
	for _, key := range []string{"", "../DEMO-11", "DEMO-11/x", ".hidden"} {
		if rec := call(t, e.mux, "GET", "/api/tickets/plans?"+url.Values{"key": {key}}.Encode(), nil); rec.Code != http.StatusBadRequest {
			t.Errorf("key %q: %d", key, rec.Code)
		}
	}

	// A no-ticket item's brief counts, a longer key's files do not; maxTicketDocs at most
	stamp("nt-fix-brief.md", "# Fix\n", 2*time.Hour)
	stamp("nt-fix-plan.md", "# Plan\n", time.Hour)
	stamp("nt-fix-login-brief.md", "# Fix login\n", 0)
	stamp("nt-fix-login-plan.md", "# Login plan\n", 0)
	if got := names(plans(url.Values{"key": {"nt-fix"}}).Plans); !slices.Equal(got, []string{"nt-fix-plan.md", "nt-fix-brief.md (brief)"}) {
		t.Errorf("nt-fix: %v", got)
	}
	if p := read("nt-fix", "nt-fix-brief.md"); !p.Brief || p.Markdown != "# Fix\n" {
		t.Errorf("nt-fix's brief: %+v", p)
	}
	for i := range maxTicketDocs + 1 {
		stamp(fmt.Sprintf("DEMO-12-%02d-plan.md", i), "# Plan\n", time.Duration(i)*time.Minute)
	}
	if got := plans(url.Values{"key": {"DEMO-12"}}).Plans; len(got) != maxTicketDocs || got[0].Name != "DEMO-12-00-plan.md" {
		t.Errorf("DEMO-12: %d plans, the newest %+v", len(got), got[0])
	}
}

// A ticket's QA reports, <KEY>-qa-<N>.md, are its QA runs, the latest first, apart from its plans;
// a run is numbered as a feedback file's round is.
func TestTicketDocsQA(t *testing.T) {
	e := newTicketEnv(t)
	dir := filepath.Join(e.root, "docs")
	e.srv.cfg.DocsDir = dir
	for _, name := range []string{"PROJ-1-qa-2.md", "PROJ-1-qa-10.md", "PROJ-1-qa-02.md", "PROJ-1-qa-.md", "PROJ-1-qa-x.md", "PROJ-10-qa-1.md",
		"PROJ-1-plan.md", "PROJ-1-feedback-1.md"} {
		writeFile(t, filepath.Join(dir, name), "# "+name+"\n")
	}
	got := decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key=PROJ-1", nil))
	var qa, plans, feedback []string
	for _, d := range got.QA {
		qa = append(qa, d.Name+":"+strconv.Itoa(d.Round))
	}
	for _, d := range got.Plans {
		plans = append(plans, d.Name)
	}
	for _, d := range got.Feedback {
		feedback = append(feedback, d.Name)
	}
	slices.Sort(plans)
	if !slices.Equal(qa, []string{"PROJ-1-qa-10.md:10", "PROJ-1-qa-2.md:2"}) || got.QA[1].Markdown != "# PROJ-1-qa-2.md\n" ||
		!slices.Equal(plans, []string{"PROJ-1-plan.md", "PROJ-1-qa-.md", "PROJ-1-qa-02.md", "PROJ-1-qa-x.md"}) ||
		!slices.Equal(feedback, []string{"PROJ-1-feedback-1.md"}) {
		t.Errorf("qa %q, plans %q, feedback %q", qa, plans, feedback)
	}
	if rec := call(t, e.mux, "GET", "/api/tickets/docs?key=PROJ-2", nil); !strings.Contains(rec.Body.String(), `"qa":[]`) {
		t.Errorf("a ticket without QA reports: %s", rec.Body)
	}
}

// A ticket with a space reads its docs from the space's docs folder, then docs_dir, where those of before
// they moved stay: a name in both shows once, as the space has it, and each doc says where it is.
// The Plan tab lists both folders' plans and reads each from where it is listed.
func TestTicketDocsFromSpace(t *testing.T) {
	e := newTicketEnv(t)
	shared, folder := filepath.Join(e.root, "docs"), e.srv.cfg.spaceDocsFolder()
	e.srv.cfg.DocsDir = shared
	docs := filepath.Join(e.spaces, "DEMO-11", folder)
	at := time.Date(2026, 10, 21, 12, 0, 0, 0, time.UTC)
	stamp := func(dir, name, content string, age time.Duration) {
		writeStamped(t, filepath.Join(dir, name), content, at.Add(-age))
	}
	stamp(shared, "DEMO-11-review.md", "# The hand-off of before\n", 0)
	stamp(docs, "DEMO-11-review.md", "# The hand-off\n", time.Hour)
	stamp(shared, "DEMO-11-first-plan.md", "# First plan\n", 48*time.Hour)
	stamp(docs, "DEMO-11-export-plan.md", "# Export plan\n", 2*time.Hour)
	stamp(shared, "DEMO-11-export-plan.md", "# The plan of before\n", 0)
	stamp(shared, "DEMO-11-qa-1.md", "# DEMO-11 QA 1\n", 24*time.Hour)
	stamp(docs, "DEMO-11-qa-2.md", "# DEMO-11 QA 2\n", time.Hour)
	stamp(shared, "DEMO-11-feedback-1.md", "# Round 1\n", 20*time.Hour)
	stamp(docs, "DEMO-11-feedback-2.md", "# Round 2\n", 3*time.Hour)
	stamp(docs, "DEMO-110-plan.md", "another ticket's, misplaced\n", 0)
	writeFile(t, filepath.Join(docs, spaceCapturesFolder, "DEMO-11-notes.md"), "beside the captures\n")

	got := decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-11", nil))
	if h := got.Handoff; h == nil || h.Markdown != "# The hand-off\n" || h.Path != filepath.Join(docs, "DEMO-11-review.md") {
		t.Errorf("handoff = %+v", h)
	}
	where := func(ds []ticketDoc) []string {
		out := []string{}
		for _, d := range ds {
			out = append(out, strings.TrimPrefix(d.Path, e.root+"/"))
		}
		return out
	}
	if p := where(got.Plans); !slices.Equal(p, []string{"ws/DEMO-11/" + folder + "/DEMO-11-export-plan.md", "docs/DEMO-11-first-plan.md"}) || got.Plans[0].Markdown != "# Export plan\n" {
		t.Errorf("plans %q", p)
	}
	if q := where(got.QA); !slices.Equal(q, []string{"ws/DEMO-11/" + folder + "/DEMO-11-qa-2.md", "docs/DEMO-11-qa-1.md"}) || got.QA[0].Round != 2 {
		t.Errorf("QA reports %q", q)
	}
	if f := where(got.Feedback); !slices.Equal(f, []string{"ws/DEMO-11/" + folder + "/DEMO-11-feedback-2.md", "docs/DEMO-11-feedback-1.md"}) {
		t.Errorf("feedback %q", f)
	}

	plans := func(q url.Values) ticketPlans {
		t.Helper()
		rec := call(t, e.mux, "GET", "/api/tickets/plans?"+q.Encode(), nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%v: code %d, body %s", q, rec.Code, rec.Body)
		}
		return decode[ticketPlans](t, rec)
	}
	listed := plans(url.Values{"key": {"DEMO-11"}}).Plans
	if len(listed) != 2 || listed[0].Path != filepath.Join(docs, "DEMO-11-export-plan.md") || listed[1].Path != filepath.Join(shared, "DEMO-11-first-plan.md") {
		t.Errorf("the Plan tab lists %+v", listed)
	}
	for name, want := range map[string]string{"DEMO-11-export-plan.md": "# Export plan\n", "DEMO-11-first-plan.md": "# First plan\n"} {
		if p := plans(url.Values{"key": {"DEMO-11"}, "name": {name}}).Plan; p == nil || p.Markdown != want {
			t.Errorf("read %s: %+v", name, p)
		}
	}

	// Without its space, the ticket reads docs_dir alone, as before
	if err := os.RemoveAll(filepath.Join(e.spaces, "DEMO-11")); err != nil {
		t.Fatal(err)
	}
	got = decode[ticketDocs](t, call(t, e.mux, "GET", "/api/tickets/docs?key=DEMO-11", nil))
	if got.Handoff == nil || got.Handoff.Markdown != "# The hand-off of before\n" || len(got.QA) != 1 || len(got.Plans) != 2 {
		t.Errorf("without the space: handoff %+v, %d QA reports, %d plans", got.Handoff, len(got.QA), len(got.Plans))
	}
}

// docRole classifies a file of docs_dir for a key, as the docs and the artifacts list them.
func TestDocRole(t *testing.T) {
	for _, tc := range []struct {
		name, key string
		longer    []string
		role      string
		round     int
	}{
		{"PROJ-1-review.md", "PROJ-1", nil, docHandoff, 0},
		{"PROJ-1-feedback-3.md", "PROJ-1", nil, docFeedback, 3},
		{"PROJ-1-approval-4.md", "PROJ-1", nil, docApproval, 4},
		{"PROJ-1-qa-5.md", "PROJ-1", nil, docQA, 5},
		{"PROJ-1-qa-05.md", "PROJ-1", nil, docPlan, 0},
		{"PROJ-1-export-plan.md", "PROJ-1", nil, docPlan, 0},
		{"PROJ-1-brief.md", "PROJ-1", nil, docPlan, 0},
		{"nt-fix-brief.md", "nt-fix", nil, docBrief, 0},
		{"nt-fix-qa-1.md", "nt-fix", nil, docQA, 1},
		{"nt-fix-login-qa-1.md", "nt-fix", []string{"nt-fix-login"}, "", 0},
		{"PROJ-10-qa-1.md", "PROJ-1", nil, "", 0},
		{"PROJ-1-qa-1.txt", "PROJ-1", nil, "", 0},
		{"proj-1-qa-1.md", "PROJ-1", nil, "", 0},
	} {
		if role, round := docRole(tc.name, tc.key, tc.longer); role != tc.role || round != tc.round {
			t.Errorf("docRole(%s, %s) = %q %d, want %q %d", tc.name, tc.key, role, round, tc.role, tc.round)
		}
	}
}

func TestConfigJira(t *testing.T) {
	home := os.Getenv("HOME")
	c := config{builtin: &settingDefaults{}}
	if c.twgCLI() != "twg" || c.docsDir() != filepath.Join(dataDir(), "docs") || c.jiraTeam() != "" ||
		c.jiraTodoJQL() != "assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC" {
		t.Errorf("defaults: %q %q %q %q", c.twgCLI(), c.docsDir(), c.jiraTodoJQL(), c.jiraTeam())
	}
	c.JiraWorkflow = exampleFlow.config()
	if got := c.jiraTodoJQL(); got != exampleJiraTodoJQL {
		t.Errorf("the To Do lane's query of the example workflow: %q", got)
	}
	loaded, err := loadConfig(writeConfigFile(t, `{"password":"pw","secret":"s","twg_cli":"~/bin/twg","docs_dir":"/p","jira_todo_jql":"project = DEMO",
		"jira_team":" 00000000-0000-4000-8000-000000000001 ","jira_fields":{"team":"`+exampleTeamField+`"}}`))
	if err != nil || loaded.twgCLI() != filepath.Join(home, "bin", "twg") || loaded.docsDir() != "/p" || loaded.jiraTodoJQL() != "project = DEMO" ||
		loaded.jiraTeam() != "00000000-0000-4000-8000-000000000001" {
		t.Errorf("loaded %+v, %v", loaded, err)
	}
	// jira_team is a team's ID or ARI: twg's "none", which would clear the team of every issue
	// started, and a team's name stop Workbench from starting, and mean no team where not loaded.
	ari := "ari:cloud:identity::team/0000000A-0000-4000-8000-00000000000B"
	if c, err := loadConfig(writeConfigFile(t, `{"password":"pw","secret":"s","jira_team":"`+ari+`","jira_fields":{"team":"`+exampleTeamField+`"}}`)); err != nil || c.jiraTeam() != ari {
		t.Errorf("jira_team %q: %v, %v", ari, c, err)
	}
	for _, team := range []string{"none", "Platform", "00000000", "00000000-0000-4000-8000-000000000001-1", "ari:cloud:identity::team/Platform", "team/00000000-0000-4000-8000-000000000001"} {
		if _, err := loadConfig(writeConfigFile(t, `{"password":"pw","secret":"s","jira_team":"`+team+`"}`)); err == nil || !strings.Contains(err.Error(), "jira_team") {
			t.Errorf("jira_team %q: %v, want an error naming jira_team", team, err)
		}
		if got := (&config{JiraTeam: team}).jiraTeam(); got != "" {
			t.Errorf("jira_team %q gives the team %q", team, got)
		}
	}
	if got := todoCachePath(getenvFrom(map[string]string{"HOME": "/h"})); got != "/h/.cache/workbench/todo.json" {
		t.Errorf("cache %s", got)
	}
	if got := todoCachePath(getenvFrom(map[string]string{"HOME": "/h", "XDG_CACHE_HOME": "/x"})); got != "/x/workbench/todo.json" {
		t.Errorf("cache with XDG_CACHE_HOME %s", got)
	}
	if got := epicsCachePath(getenvFrom(map[string]string{"HOME": "/h"})); got != "/h/.cache/workbench/epics.json" {
		t.Errorf("epics cache %s", got)
	}
	if got := epicsCachePath(getenvFrom(map[string]string{"HOME": "/h", "XDG_CACHE_HOME": "/x"})); got != "/x/workbench/epics.json" {
		t.Errorf("epics cache with XDG_CACHE_HOME %s", got)
	}
	// Only a server whose Jira is on reaches it, given twg_cli or configured from a file whose start
	// did not find twg missing, and only one configured from a file keeps the To Do lane and the epics
	// on disk.
	for _, tc := range []struct {
		cfg     *config
		enabled bool
		cache   bool
	}{
		{&config{}, false, false},
		{&config{TwgCLI: "twg"}, true, false},
		{loaded, true, true},
		{&config{path: loaded.path, tools: &toolsFound{gh: true}}, false, true},
		{&config{path: loaded.path, tools: &toolsFound{twg: true}}, true, true},
	} {
		j := newJiraOps(&ticketTool{s: serverWith(tc.cfg)})
		if j.enabled() != tc.enabled || (j.cachePath != "") != tc.cache || (j.treePath != "") != tc.cache {
			t.Errorf("%+v: enabled %v, cache %q, %q", tc.cfg, j.enabled(), j.cachePath, j.treePath)
		}
	}
}
