//go:build darwin || linux

package testkit

import (
	"bytes"
	"context"
	"errors"
	"log"
	"log/slog"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// StandInTwg plays twg 1.3.8 against the synthetic results in testdata/jira, DEMO-11 to DEMO-14 being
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
const StandInTwg = `#!/bin/sh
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

// The example profile's Jira fields, and the To Do lane's query its workflow gives (examples/profile).
const (
	ExampleTeamField     = "customfield_10100"
	ExampleEpicLinkField = "customfield_10200"
	ExampleJiraTodoJQL   = `assignee = currentUser() AND statusCategory != Done AND status NOT IN ("Ready to Ship") ORDER BY priority DESC, updated DESC`
)

// MoveBackCall is the transition back to To Do that StandInTwg offers an issue in progress.
func MoveBackCall(key string) string {
	return "jira workitem transition --id " + key + " --transition-id 11"
}

// MineMark is whether an issue is yours as an answer writes it: true, false, or null for unknown.
func MineMark(mine *bool) string {
	if mine == nil {
		return "null"
	}
	return strconv.FormatBool(*mine)
}

const WhoamiCall = "whoami -o json"

func StatusCall(key string) string {
	return "jira workitem get " + key + " --fields status -o json"
}

func TransitionsCall(key string) string {
	return "jira workitem transition --id " + key + " -o json"
}

// SearchFor is GET /api/jira/search for q.
func SearchFor(q string) string { return "/api/jira/search?" + url.Values{"q": {q}}.Encode() }

// jira_rest in tests: the fixtures' site, its Move issues to board of board 7, the Keychain item and
// the account and API token it holds, which nothing may log, answer or pass on to anyone but the site.
const RESTSite = "example.atlassian.net"
const RESTItem = "workbench-jira"
const RESTEmail = "ada@example.com"
const RESTToken = "ATATT3xFfGF0-demo-api-token-5b1e"
const ItemNotFound = "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain."

// FakeSecurity stands in for macOS's security CLI: a command items knows prints its password, with
// the newline security prints after it, and any other fails as security does for an item it does not
// find. ran records each command.
func FakeSecurity(items map[string]string, ran *[]string) func(context.Context, []string, []string) ([]byte, []byte, error) {
	return func(_ context.Context, argv, _ []string) ([]byte, []byte, error) {
		cmd := strings.Join(argv, " ")
		*ran = append(*ran, cmd)
		if password, ok := items[cmd]; ok {
			return []byte(password + "\n"), nil, nil
		}
		return nil, []byte(ItemNotFound + "\n"), errors.New("exit status 44")
	}
}

// SiteCall is a request the test's Jira site took.
type SiteCall struct {
	Method, Host, Path, User, Password, Type, Body string
}

// JiraSite is RESTSite in a test, an httptest server over HTTPS that records each request it answers.
type JiraSite struct {
	Mu    sync.Mutex `json:"-"`
	Calls []SiteCall `json:"-"`
}

func (s *JiraSite) Requests() []SiteCall {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	return slices.Clone(s.Calls)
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

// CaptureSlog has slog, and the log package it takes over, log every level into a buffer until the
// test ends. Setting the default logger back leaves the log package writing through the buffer's
// handler, so its writer and flags are set back too.
func CaptureSlog(t *testing.T) *slogBuffer {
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
