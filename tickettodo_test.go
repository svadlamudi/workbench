//go:build darwin || linux

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// standInTodo plays the ticket CLI for Back to To Do, logging and refusing overlaps as standInTicket
// does. clean KEY --reset removes KEY's space, unless .refuse-KEY lists what blocks it (which its dry
// run lists under "but is blocked by:", and only --force gets past) or .fail-KEY makes it fail with
// what that holds; while .slow exists it sleeps for the seconds in it first. set fails while
// .refuse-set exists and refuses status todo while KEY's space exists, as the CLI does; archive fails
// while .refuse-archive exists.
const standInTodo = `#!/bin/sh
dir=@DIR@ log=@LOG@ spaces=@SPACES@
mkdir "$dir/.busy" 2>/dev/null || { echo OVERLAP >> "$log"; exit 99; }
trap 'rmdir "$dir/.busy"' EXIT
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
case "$1" in
clean)
	if [ -e "$dir/.slow" ]; then sleep "$(cat "$dir/.slow")"; fi
	[ "$3" = --reset ] || { echo "ticket: $2 is not merged or done" >&2; exit 1; }
	plan='  nothing to remove'
	if [ -d "$spaces/$2" ]; then plan="  web: remove $spaces/$2/web (git worktree remove)
  web: delete branch me/$2"; fi
	if [ "$4" = --dry-run ]; then
		printf '%s clean --reset would:\n%s\n' "$2" "$plan"
		if [ -e "$dir/.refuse-$2" ]; then echo 'but is blocked by:'; cat "$dir/.refuse-$2"; fi
		exit 0
	fi
	if [ -e "$dir/.refuse-$2" ] && [ "$4" != --force ]; then printf 'ticket: %s not cleaned:\n' "$2" >&2; cat "$dir/.refuse-$2" >&2; exit 1; fi
	if [ -e "$dir/.fail-$2" ]; then cat "$dir/.fail-$2" >&2; exit 1; fi
	rm -rf "$spaces/$2"
	printf '%s cleaned:\n%s\n' "$2" "$plan"
	if [ "$4" = --force ]; then echo "forced; what it discarded is backed up in /b/$2"; fi ;;
set)
	if [ -e "$dir/.refuse-set" ]; then echo 'ticket: the ledger is locked' >&2; exit 1; fi
	if [ "$4" = todo ] && [ -e "$spaces/$2" ]; then echo "ticket: $2 still has its space; run ticket clean $2 --reset first" >&2; exit 1; fi
	sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json"
	echo "$2: $3=$4" ;;
archive)
	if [ -e "$dir/.refuse-archive" ]; then echo 'ticket: the archive is locked' >&2; exit 1; fi
	mkdir -p "$dir/archive" && mv "$dir/$2.json" "$dir/archive/$2.json" && echo "$2 archived to $dir/archive/$2.json" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
`

// todoNow is the clock of the Back to To Do tests.
var todoNow = time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)

// todoEnv is a ticket env for POST /api/tickets/todo: no fixture tickets, standInTodo as the ticket
// CLI, standInTwg as twg, the example profile's Jira workflow, the terminals a private tmux server, a
// docs_dir, and a config file whose directory keeps the journal and the reviews.
type todoEnv struct {
	*ticketEnv
	tc     *tmuxCtl
	twgLog string
	rv     *reviews
}

func newTodoEnv(t *testing.T) *todoEnv {
	t.Helper()
	e, twgLog := newJiraEnv(t)
	for _, key := range []string{"T-1", "T-2", "T-3", "T-4", "T-5"} {
		if err := os.Remove(filepath.Join(e.tickets, key+".json")); err != nil {
			t.Fatal(err)
		}
	}
	writeScript(t, e.srv.cfg.TicketCLI, standInTodo, "@DIR@", e.tickets, "@LOG@", e.cliLog, "@SPACES@", e.spaces)
	tc := startTestTmux(t)
	e.o.term = &terminals{s: e.srv, tmux: tc, shell: testShell(t), host: "test-host"}
	e.o.now = func() time.Time { return todoNow }
	e.srv.cfg.JiraWorkflow = exampleJiraWorkflow(t)
	e.srv.cfg.DocsDir = filepath.Join(e.root, "docs")
	if err := os.MkdirAll(e.srv.cfg.DocsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	e.srv.cfg.path = filepath.Join(e.root, "cfg", "config.json")
	rv := reviewsOf(e.srv).(*reviews)
	rv.dir = filepath.Join(e.root, "cfg", "reviews")
	return &todoEnv{ticketEnv: e, tc: tc, twgLog: twgLog, rv: rv}
}

// reopened is the status standInTwg has an issue in that is not in progress, the one an issue goes
// back to.
func (e *todoEnv) reopened(t *testing.T) string {
	t.Helper()
	issue, err := jiraOpsOf(e.srv).getIssue(context.Background(), "DEMO-13", "status")
	if err != nil {
		t.Fatal(err)
	}
	return issue.Status.name()
}

// entry writes a ledger entry of the status and the repos (a JSON object).
func (e *todoEnv) entry(t *testing.T, key, status, repos string) {
	t.Helper()
	writeFile(t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Fix it", "status": %q, "completed": null, "repos": %s, "sessions": {}}`,
		key, status, repos))
}

// space makes the ticket's space with a worktree in it, as its session would have.
func (e *todoEnv) space(t *testing.T, key string) string {
	t.Helper()
	dir := filepath.Join(e.spaces, key)
	writeFile(t, filepath.Join(dir, "web", "README"), "x\n")
	return dir
}

// shell starts a terminal of the ticket, a shell at its prompt or running argv, and waits until tmux
// sees command running in it.
func (e *todoEnv) shell(t *testing.T, name, key, command string, argv ...string) {
	t.Helper()
	if len(argv) == 0 {
		argv = testShell(t)
	}
	e.terminal(t, e.tc, name, key, sessionShell, argv...)
	if !eventually(10*time.Second, func() bool {
		out, _ := e.tc.run([]string{"display-message", "-p", "-t", targetPane(name), "#{pane_current_command}"})
		return strings.TrimSpace(out) == command
	}) {
		t.Fatalf("%s never ran %s", name, command)
	}
}

// review keeps a review of the workspace, with a round queued to reach its agent.
func (e *todoEnv) review(t *testing.T, ws string) {
	t.Helper()
	e.rv.mu.Lock()
	defer e.rv.mu.Unlock()
	r := e.rv.fresh(ws)
	r.Comments = []reviewComment{{ID: "c1", File: "web/README", Side: sideNew, Start: 1, End: 1, Anchor: "x", Body: "why?", Status: reviewSubmitted, Round: 1}}
	r.Rounds = []reviewRound{{N: 1, Verdict: verdictChanges, Submitted: todoNow, Comments: []string{"c1"}, QueuedAt: todoNow}}
	r.Round = 2
	if err := e.rv.put(r); err != nil {
		t.Fatal(err)
	}
	e.rv.queued[ws], e.rv.retryAt[ws] = true, todoNow.Add(time.Minute)
}

// forgotten reports whether the workspace's review is gone, from its file and from memory.
func (e *todoEnv) forgotten(ws string) bool {
	_, err := os.Stat(e.rv.file(ws))
	e.rv.mu.Lock()
	defer e.rv.mu.Unlock()
	_, kept := e.rv.byWS[ws]
	return os.IsNotExist(err) && !kept && !e.rv.queued[ws] && e.rv.retryAt[ws].IsZero()
}

// postTodo posts POST /api/tickets/todo.
func (e *todoEnv) postTodo(t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return call(t, e.mux, "POST", "/api/tickets/todo", body)
}

// journal is the lines the journal holds, as written.
func (e *todoEnv) journal(t *testing.T) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(e.root, "cfg", journalDirName, todoNow.Format("2006-01")+".jsonl"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return strings.Fields(string(data))
}

// setAside is the review Back to To Do set aside in path.
func setAside(t *testing.T, path string) review {
	t.Helper()
	var r review
	if err := json.Unmarshal([]byte(readString(t, path)), &r); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return r
}

func (e *todoEnv) cliCalls(t *testing.T) []string { return joined(invocations(t, e.cliLog)) }
func (e *todoEnv) twgCalls(t *testing.T) []string { return joined(invocations(t, e.twgLog)) }

func todoLine(key string) string {
	return `{"at":"2026-10-19T12:00:00Z","kind":"ticket","key":"` + key + `","to":"todo"}`
}

// A Jira ticket goes back to To Do: the dry run shows what the cleanup removes, its terminals and
// what Jira says of its issue, changing nothing; the run moves the issue back to To Do, kills its
// terminals, cleans up with --reset and archives it, after which Open lists its issue again, the
// review of its space is forgotten and the journal tells it went back to To Do.
func TestTicketsTodoJira(t *testing.T) {
	e := newTodoEnv(t)
	reopened := e.reopened(t)
	e.entry(t, "DEMO-11", statusImplementing, `{"web": {"branch": "me/DEMO-11", "worktree": "/x"}}`)
	space := e.space(t, "DEMO-11")
	writeFile(t, filepath.Join(e.root, "progress-DEMO-11"), "")
	e.shell(t, "DEMO-11-sh-1", "DEMO-11", filepath.Base(testShell(t)[0]))
	e.review(t, space)
	if err := jiraOpsOf(e.srv).fetchTodo(context.Background()); err != nil {
		t.Fatal(err)
	}
	if keys := todoKeys(e.todo(t)); slices.Contains(keys, "DEMO-11") {
		t.Fatalf("DEMO-11 is on To Do while it is in the ledger: %v", keys)
	}
	fetched := len(invocations(t, e.twgLog))
	plan := "DEMO-11 clean --reset would:\n  web: remove " + space + "/web (git worktree remove)\n  web: delete branch me/DEMO-11"
	dry := cliStep{Cmd: "ticket clean DEMO-11 --reset --dry-run", Output: plan}

	rec := e.postTodo(t, map[string]any{"key": "DEMO-11", "dryRun": true})
	terminal := belonging{Kind: endTerminals, What: "1 terminal", Names: []string{"DEMO-11-sh-1"}, Goes: true, Live: true}
	review := belonging{Kind: endReview, What: "a review of 1 comment and 1 round (1 queued)", Goes: true, Note: "set aside in the ticket tool's backups first"}
	wantPreview := todoPreview{cleanPreview: cleanPreview{OK: true, Steps: []cliStep{dry}, Sessions: []string{"DEMO-11-sh-1"}, Belongings: []belonging{terminal, review}},
		InSpace: []string{}, Busy: []string{}, Jira: &jiraBack{Status: "In Progress", Category: "indeterminate", Moves: true}}
	if got := decode[todoPreview](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, wantPreview) {
		t.Errorf("dry run: %d %#v\nwant %#v", rec.Code, got, wantPreview)
	}
	if calls := e.twgCalls(t)[fetched:]; !slices.Equal(calls, []string{statusCall("DEMO-11")}) || !isDir(space) || !slices.Equal(e.sessionNames(t), []string{"DEMO-11-sh-1"}) {
		t.Errorf("the dry run changed things: twg %q, space %v, sessions %v", calls, isDir(space), e.sessionNames(t))
	}

	rec = e.postTodo(t, map[string]any{"key": "DEMO-11"})
	kill := "tmux -L " + e.tc.socket + " kill-session -t ="
	aside := filepath.Join(e.tickets, ticketBackups, "DEMO-11-review-20261019-120000.json")
	want := todoResult{cleanResult: cleanResult{OK: true, Killed: []string{"DEMO-11-sh-1"}, Steps: []cliStep{
		dry,
		{Cmd: "twg " + moveBackCall("DEMO-11"), Output: "DEMO-11: In Progress → " + reopened + ", by Stop Progress"},
		{Cmd: kill + "DEMO-11-sh-1"},
		{Cmd: "ticket clean DEMO-11 --reset", Output: strings.Replace(plan, "clean --reset would:", "cleaned:", 1)},
		{Cmd: "ticket archive DEMO-11", Output: "DEMO-11 archived to " + filepath.Join(e.tickets, "archive", "DEMO-11.json")},
	}, Ended: []belonging{{Kind: endTerminals, What: "1 terminal", Names: []string{"DEMO-11-sh-1"}, Goes: true, Live: true, Note: "killed"},
		{Kind: endReview, What: review.What, Goes: true, Note: e.o.tilde("set aside in " + aside)}}},
		Notes: []string{e.o.tilde("The review of " + space + " is set aside in " + aside)}, Warnings: []string{}}
	if got := decode[todoResult](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Errorf("run: %d %+v\nwant %+v", rec.Code, got, want)
	}
	wantCLI := []string{"clean DEMO-11 --reset --dry-run", "clean DEMO-11 --reset --dry-run", "clean DEMO-11 --reset", "archive DEMO-11"}
	if calls := e.cliCalls(t); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(wantCLI, "\n"))
	}
	wantTwg := []string{statusCall("DEMO-11"), statusCall("DEMO-11"), transitionsCall("DEMO-11"), moveBackCall("DEMO-11")}
	if calls := e.twgCalls(t)[fetched:]; !slices.Equal(calls, wantTwg) {
		t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(wantTwg, "\n"))
	}
	if _, err := os.Stat(filepath.Join(e.root, "progress-DEMO-11")); err == nil {
		t.Error("DEMO-11 is still In Progress in Jira")
	}
	if isDir(space) || len(e.sessionNames(t)) != 0 {
		t.Errorf("left behind: space %v, sessions %v", isDir(space), e.sessionNames(t))
	}
	if !e.forgotten(space) {
		t.Error("the review of its space is kept")
	}
	if kept := setAside(t, aside); kept.Workspace != space || len(kept.Comments) != 1 || kept.Comments[0].Body != "why?" || len(kept.Rounds) != 1 {
		t.Errorf("the review set aside: %+v", kept)
	}
	if lines := e.journal(t); !slices.Equal(lines, []string{todoLine("DEMO-11")}) {
		t.Errorf("journal %q", lines)
	}
	if len(jiraOpsOf(e.srv).kick) != 1 {
		t.Error("no To Do fetch was asked for")
	}
	if keys := todoKeys(e.todo(t)); !slices.Contains(keys, "DEMO-11") {
		t.Errorf("To Do lacks DEMO-11: %v", keys)
	}
	if held, free := e.o.claimSubmit("DEMO-11", "a submit"); !free {
		t.Errorf("the run kept DEMO-11's submit slot: %s", held)
	}
}

// With Jira off, a Jira ticket goes back to To Do all the same, its issue left as it is: no Jira step
// in the dry run or the run, and no twg run.
func TestTicketsTodoJiraOff(t *testing.T) {
	e := newTodoEnv(t)
	e.srv.cfg.TwgCLI, e.srv.cfg.tools = "", &toolsFound{gh: true}
	if e.srv.cfg.jiraOn() {
		t.Fatal("Jira is on")
	}
	e.entry(t, "DEMO-13", statusImplementing, `{}`)
	space := e.space(t, "DEMO-13")
	e.shell(t, "DEMO-13-sh-1", "DEMO-13", filepath.Base(testShell(t)[0]))
	twgRuns := len(invocations(t, e.twgLog))

	rec := e.postTodo(t, map[string]any{"key": "DEMO-13", "dryRun": true})
	if p := decode[todoPreview](t, rec); rec.Code != http.StatusOK || !p.OK || p.Jira != nil || !slices.Equal(p.Sessions, []string{"DEMO-13-sh-1"}) {
		t.Errorf("dry run: %d %+v", rec.Code, p)
	}
	rec = e.postTodo(t, map[string]any{"key": "DEMO-13"})
	got := decode[todoResult](t, rec)
	var cmds []string
	for _, st := range got.Steps {
		cmds = append(cmds, st.Cmd)
	}
	kill := "tmux -L " + e.tc.socket + " kill-session -t =DEMO-13-sh-1"
	want := []string{"ticket clean DEMO-13 --reset --dry-run", kill, "ticket clean DEMO-13 --reset", "ticket archive DEMO-13"}
	if rec.Code != http.StatusOK || !got.OK || !slices.Equal(cmds, want) {
		t.Errorf("run: %d %+v\nwant the steps %q", rec.Code, got, want)
	}
	if isDir(space) || len(e.sessionNames(t)) != 0 || len(invocations(t, e.twgLog)) != twgRuns {
		t.Errorf("left behind: space %v, sessions %v; twg ran %d times", isDir(space), e.sessionNames(t), len(invocations(t, e.twgLog))-twgRuns)
	}
}

// A no-ticket item has no Jira issue: it goes back to To Do as status todo, staying in the ledger
// with its brief, and Jira is left alone.
func TestTicketsTodoNoTicket(t *testing.T) {
	e := newTodoEnv(t)
	brief := filepath.Join(e.srv.cfg.DocsDir, "nt-fix-login-brief.md")
	writeFile(t, brief, "# Fix login\n")
	e.entry(t, "nt-fix-login", statusAwaitingReview, `{"web": {"branch": "me/nt-fix-login", "worktree": "/x", "state": "CLOSED"}}`)
	space := e.space(t, "nt-fix-login")

	rec := e.postTodo(t, map[string]any{"key": "nt-fix-login", "dryRun": true})
	if got := decode[map[string]any](t, rec); rec.Code != http.StatusOK || got["ok"] != true || got["sessions"] == nil || got["busy"] == nil {
		t.Errorf("dry run: %d %s", rec.Code, rec.Body)
	} else if _, ok := got["jira"]; ok {
		t.Errorf("an nt- item's dry run reads Jira: %s", rec.Body)
	}

	rec = e.postTodo(t, map[string]any{"key": "nt-fix-login", "force": true}) // nothing blocks it: no --force
	got := decode[todoResult](t, rec)
	if cmds := stepCmds(got.Steps); rec.Code != http.StatusOK || !got.OK || len(got.Killed) != 0 || len(got.Notes) != 0 || len(got.Warnings) != 0 ||
		!slices.Equal(cmds, []string{"ticket clean nt-fix-login --reset --dry-run", "ticket clean nt-fix-login --reset", "ticket set nt-fix-login status todo"}) {
		t.Errorf("run: %d %+v", rec.Code, got)
	}
	if calls := e.twgCalls(t); len(calls) != 0 || len(jiraOpsOf(e.srv).kick) != 0 {
		t.Errorf("Jira was asked: %q, %d kicks", calls, len(jiraOpsOf(e.srv).kick))
	}
	_, tickets := ticketEnvDashboard(e.ticketEnv, t)
	if tk := tickets["nt-fix-login"]; tk == nil || tk.Status != statusTodo || tk.Column != statusTodo || !tk.NoTicket {
		t.Errorf("dashboard ticket %+v", tk)
	}
	if isDir(space) || readString(t, brief) != "# Fix login\n" {
		t.Errorf("space %v; the brief must stay", isDir(space))
	}
	if lines := e.journal(t); !slices.Equal(lines, []string{todoLine("nt-fix-login")}) {
		t.Errorf("journal %q", lines)
	}
}

func stepCmds(steps []cliStep) []string {
	var out []string
	for _, s := range steps {
		out = append(out, s.Cmd)
	}
	return out
}

// A ticket in To Do already, finished or with a PR that may be open stays as it is, and so does one
// whose key is neither a Jira key nor an nt- key; nothing runs for any of them, and a refusal does not
// wait for another ticket command to end. A PR recorded but not refreshed yet may be open, as the
// draft PRs of a partial approval are, and so may those of a partial approval not recorded yet; a
// status that says PRs are open counts until the ledger records their states, all ended.
func TestTicketsTodoRefusals(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "DEMO-11", statusTodo, `{}`)
	e.entry(t, "DEMO-12", statusMerged, `{}`)
	e.entry(t, "DEMO-13", statusDone, `{}`)
	e.entry(t, "nt-partial", statusAwaitingReview, `{"api": {"branch": "b", "state": "MERGED"}, "web": {"branch": "b", "pr": "https://github.com/example/web/pull/7", "state": "OPEN"}}`)
	e.entry(t, "nt-fresh", statusAwaitingReview, `{"web": {"branch": "b", "pr": "https://github.com/example/web/pull/8"}}`)
	writeFile(t, filepath.Join(e.tickets, "nt-half.json"), `{"key": "nt-half", "status": "awaiting-review", "review": "partial", "repos": {"web": {"branch": "b"}}}`)
	e.entry(t, "nt-drafts", statusPROpen, `{}`)
	e.entry(t, "nt-review", statusInReview, `{"web": {"branch": "b", "pr": "https://github.com/example/web/pull/9"}}`)
	e.entry(t, "nt-ended", statusInReview, `{"web": {"branch": "b", "pr": "https://github.com/example/web/pull/10", "state": "CLOSED"}}`)
	e.entry(t, "T-9", statusImplementing, `{}`)
	for _, c := range []struct {
		body   map[string]any
		code   int
		reason string
		detail string
	}{
		{map[string]any{"key": "DEMO-11"}, http.StatusConflict, todoAlready, "DEMO-11 is in To Do already"},
		{map[string]any{"key": "DEMO-12", "dryRun": true}, http.StatusConflict, todoFinished, "DEMO-12 is merged"},
		{map[string]any{"key": "DEMO-13"}, http.StatusConflict, todoFinished, "DEMO-13 is done"},
		{map[string]any{"key": "nt-partial", "force": true}, http.StatusConflict, todoOpenPRs, "nt-partial has open PRs: https://github.com/example/web/pull/7; close them first"},
		{map[string]any{"key": "nt-fresh"}, http.StatusConflict, todoOpenPRs, "nt-fresh has open PRs: https://github.com/example/web/pull/8 (not refreshed yet); close them first"},
		{map[string]any{"key": "nt-half", "dryRun": true}, http.StatusConflict, todoOpenPRs,
			"nt-half was partly approved, and the draft PRs that opens are not recorded yet; refresh once they are"},
		{map[string]any{"key": "nt-drafts"}, http.StatusConflict, todoOpenPRs, "nt-drafts is pr-open with no PR state recorded; refresh, or move it out of In Review first"},
		{map[string]any{"key": "nt-review", "dryRun": true}, http.StatusConflict, todoOpenPRs,
			"nt-review has open PRs: https://github.com/example/web/pull/9 (not refreshed yet); close them first"},
		{map[string]any{"key": "nt-ended", "dryRun": true}, http.StatusOK, "", ""}, // its PRs closed: in review only by its status
		{map[string]any{"key": "T-9"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "DEMO-99"}, http.StatusNotFound, "", ""},
		{map[string]any{"key": "nt-nope"}, http.StatusNotFound, "", ""},
		{map[string]any{"key": "../DEMO-11"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "nt-drafts", "dryRun": "maybe"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "nt-drafts", "force": "maybe"}, http.StatusBadRequest, "", ""},
		{map[string]any{"key": "nt-drafts", "stopBusy": "maybe"}, http.StatusBadRequest, "", ""},
	} {
		rec := e.postTodo(t, c.body)
		if rec.Code != c.code {
			t.Errorf("%v: %d %s, want %d", c.body, rec.Code, rec.Body, c.code)
			continue
		}
		if c.reason != "" {
			if got := decode[todoRefusal](t, rec); got != (todoRefusal{Reason: c.reason, Detail: c.detail}) {
				t.Errorf("%v: %+v", c.body, got)
			}
		}
	}
	cross := httptest.NewRequest("POST", "/api/tickets/todo?key=nt-fix", nil)
	cross.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, cross)
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-site: %d", rec.Code)
	}
	if rec := call(t, e.mux, "GET", "/api/tickets/todo?key=DEMO-11", nil); rec.Code != http.StatusNotFound { // the static files' GET /
		t.Errorf("GET: %d", rec.Code)
	}

	if err := e.o.lockCLI(context.Background()); err != nil { // as a refresh running holds it
		t.Fatal(err)
	}
	left, cancel := context.WithCancel(context.Background())
	cancel()
	for key, code := range map[string]int{"DEMO-11": http.StatusConflict, "nt-drafts": http.StatusConflict, "T-9": http.StatusBadRequest} {
		req := httptest.NewRequest("POST", "/api/tickets/todo?key="+key, nil).WithContext(left)
		rec := httptest.NewRecorder()
		e.mux.ServeHTTP(rec, req)
		if rec.Code != code {
			t.Errorf("%s while another command runs: %d %s, want %d", key, rec.Code, rec.Body, code)
		}
	}
	e.entry(t, "nt-free", statusImplementing, `{}`)
	req := httptest.NewRequest("POST", "/api/tickets/todo?key=nt-free", nil).WithContext(left)
	rec = httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("a ticket that can go, from a client that left while another command runs: %d %s", rec.Code, rec.Body)
	}
	e.o.unlockCLI()
	if calls, twg := e.cliCalls(t), e.twgCalls(t); !slices.Equal(calls, []string{"clean nt-ended --reset --dry-run"}) || len(twg) != 0 {
		t.Errorf("ran: ticket %q, twg %q", calls, twg)
	}
}

// A cleanup the dry run finds blocked is refused without force, changing nothing; with force the
// cleanup runs with --force.
func TestTicketsTodoBlocked(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "DEMO-13", statusVerifying, `{}`)
	space := e.space(t, "DEMO-13")
	writeFile(t, filepath.Join(e.root, "progress-DEMO-13"), "")
	blocking := "  web: uncommitted changes in " + space + "/web\n"
	writeFile(t, filepath.Join(e.tickets, ".refuse-DEMO-13"), blocking)

	preview := decode[todoPreview](t, e.postTodo(t, map[string]any{"key": "DEMO-13", "dryRun": true}))
	output := "DEMO-13 clean --reset would:\n  web: remove " + space + "/web (git worktree remove)\n  web: delete branch me/DEMO-13\n" + cleanBlockedBy + "\n" +
		strings.TrimSuffix(blocking, "\n")
	if !preview.OK || len(preview.Steps) != 1 || preview.Steps[0].Output != output {
		t.Fatalf("dry run %+v", preview)
	}
	rec := e.postTodo(t, map[string]any{"key": "DEMO-13"})
	if got := decode[todoRefusal](t, rec); rec.Code != http.StatusConflict || got != (todoRefusal{Reason: todoBlocked, Detail: output}) {
		t.Errorf("without force: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Stat(filepath.Join(e.root, "progress-DEMO-13")); err != nil || !isDir(space) || len(e.twgCalls(t)) != 1 {
		t.Errorf("a refused run changed things: progress %v, space %v, twg %q", err, isDir(space), e.twgCalls(t))
	}

	rec = e.postTodo(t, map[string]any{"key": "DEMO-13", "force": true})
	got := decode[todoResult](t, rec)
	if cmds := stepCmds(got.Steps); !got.OK || !slices.Equal(cmds, []string{"ticket clean DEMO-13 --reset --dry-run", "twg " + moveBackCall("DEMO-13"),
		"ticket clean DEMO-13 --reset --force", "ticket archive DEMO-13"}) || !strings.HasSuffix(got.Steps[2].Output, "backed up in /b/DEMO-13") {
		t.Errorf("forced: %+v", got)
	}
	want := []string{"clean DEMO-13 --reset --dry-run", "clean DEMO-13 --reset --dry-run", "clean DEMO-13 --reset --dry-run", "clean DEMO-13 --reset --force",
		"archive DEMO-13"}
	if calls := e.cliCalls(t); !slices.Equal(calls, want) {
		t.Errorf("ticket calls %q", calls)
	}
}

// A terminal at work is killed only with stopBusy: without, the run is refused, saying what runs, and
// changes nothing. The dry run names it among the busy ones.
func TestTicketsTodoBusy(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "nt-busy", statusImplementing, `{}`)
	e.shell(t, "nt-busy-sh-1", "nt-busy", filepath.Base(testShell(t)[0]))
	e.shell(t, "nt-busy-sh-2", "nt-busy", "sleep", sleeper...)

	preview := decode[todoPreview](t, e.postTodo(t, map[string]any{"key": "nt-busy", "dryRun": true}))
	if !slices.Equal(preview.Sessions, []string{"nt-busy-sh-1", "nt-busy-sh-2"}) || !slices.Equal(preview.Busy, []string{"nt-busy-sh-2"}) || preview.Jira != nil {
		t.Errorf("dry run %+v", preview)
	}
	rec := e.postTodo(t, map[string]any{"key": "nt-busy"})
	if got := decode[todoRefusal](t, rec); rec.Code != http.StatusConflict || got != (todoRefusal{Reason: todoBusy, Detail: "nt-busy-sh-2 is running sleep"}) {
		t.Errorf("without stopBusy: %d %s", rec.Code, rec.Body)
	}
	if names := e.sessionNames(t); len(names) != 2 {
		t.Errorf("a refused run killed terminals: %v", names)
	}

	rec = e.postTodo(t, map[string]any{"key": "nt-busy", "stopBusy": true})
	if got := decode[todoResult](t, rec); !got.OK || !slices.Equal(got.Killed, []string{"nt-busy-sh-1", "nt-busy-sh-2"}) {
		t.Errorf("with stopBusy: %+v", got)
	}
	if names := e.sessionNames(t); len(names) != 0 {
		t.Errorf("terminals left: %v", names)
	}
}

// A step that fails stops the run there, the ticket staying on the board; running again takes up
// where it failed: Jira finds the issue Open already and the cleanup runs.
func TestTicketsTodoAgain(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "DEMO-13", statusImplementing, `{}`)
	space := e.space(t, "DEMO-13")
	e.review(t, space)
	writeFile(t, filepath.Join(e.root, "progress-DEMO-13"), "")
	writeFile(t, filepath.Join(e.tickets, ".fail-DEMO-13"), "ticket: wtg delete DEMO-13 did not finish\n")

	got := decode[todoResult](t, e.postTodo(t, map[string]any{"key": "DEMO-13"}))
	last := got.Steps[len(got.Steps)-1]
	if got.OK || len(got.Steps) != 3 || last != (cliStep{Cmd: "ticket clean DEMO-13 --reset", ExitCode: 1, Output: "ticket: wtg delete DEMO-13 did not finish"}) {
		t.Fatalf("first run %+v", got)
	}
	if _, err := os.Stat(filepath.Join(e.tickets, "DEMO-13.json")); err != nil || e.forgotten(space) || len(e.journal(t)) != 0 {
		t.Errorf("a failed run went on: entry %v, review forgotten %v, journal %q", err, e.forgotten(space), e.journal(t))
	}
	if len(jiraOpsOf(e.srv).kick) != 1 {
		t.Error("the issue moved in Jira, but no To Do fetch was asked for")
	}

	if err := os.Remove(filepath.Join(e.tickets, ".fail-DEMO-13")); err != nil {
		t.Fatal(err)
	}
	reopened := e.reopened(t)
	before := len(invocations(t, e.twgLog))
	got = decode[todoResult](t, e.postTodo(t, map[string]any{"key": "DEMO-13"}))
	if !got.OK || len(got.Steps) != 4 || got.Steps[1] != (cliStep{Cmd: "twg " + statusCall("DEMO-13"), Output: "DEMO-13 is " + reopened + " in Jira already; left as it is"}) {
		t.Errorf("second run %+v", got)
	}
	if calls := joined(invocations(t, e.twgLog)[before:]); !slices.Equal(calls, []string{statusCall("DEMO-13")}) {
		t.Errorf("second run's twg calls %q", calls)
	}
	if !e.forgotten(space) || !slices.Equal(e.journal(t), []string{todoLine("DEMO-13")}) {
		t.Errorf("after the second run: review forgotten %v, journal %q", e.forgotten(space), e.journal(t))
	}
	if kept := setAside(t, filepath.Join(e.tickets, ticketBackups, "DEMO-13-review-20261019-120000.json")); len(kept.Comments) != 1 || len(got.Notes) != 1 {
		t.Errorf("the review set aside %+v, notes %q", kept, got.Notes)
	}
}

// When Jira will not move the issue back to the workflow's reopen status (twg's stand-in's own), the
// run stops there: its terminals, space and ledger entry stay. The dry run tells why ahead.
func TestTicketsTodoJiraRefuses(t *testing.T) {
	for _, c := range []struct {
		name, key, file string
		why             string
		preview         jiraBack
	}{
		{"done in Jira", "DEMO-13", "done-DEMO-13", "DEMO-13 is Done in Jira; not moving it back",
			jiraBack{Status: "Done", Category: categoryDone, Error: "DEMO-13 is Done in Jira; not moving it back"}},
		{"no transition back", "DEMO-14", "progress-DEMO-14", "no transition back to %s for DEMO-14; it offers Won't Do, Done",
			jiraBack{Status: "In Progress", Category: "indeterminate", Moves: true}},
		{"unknown in Jira", "DEMO-15", "", "twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it.",
			jiraBack{Error: "twg jira workitem get: Issue DEMO-15 does not exist or you do not have permission to see it."}},
	} {
		t.Run(c.name, func(t *testing.T) {
			e := newTodoEnv(t)
			why := c.why
			if strings.Contains(why, "%s") {
				reopened := e.reopened(t)
				e.srv.cfg.JiraWorkflow.ReopenStatuses = []string{reopened}
				why = fmt.Sprintf(why, reopened)
			}
			e.entry(t, c.key, statusResearch, `{}`)
			space := e.space(t, c.key)
			if c.file != "" {
				writeFile(t, filepath.Join(e.root, c.file), "")
			}
			e.shell(t, c.key+"-sh-1", c.key, filepath.Base(testShell(t)[0]))
			if got := decode[todoPreview](t, e.postTodo(t, map[string]any{"key": c.key, "dryRun": true})); got.Jira == nil || *got.Jira != c.preview {
				t.Errorf("dry run's jira %+v, want %+v", got.Jira, c.preview)
			}
			got := decode[todoResult](t, e.postTodo(t, map[string]any{"key": c.key}))
			if got.OK || len(got.Steps) != 2 || got.Steps[1].ExitCode != 1 || got.Steps[1].Output != why || len(got.Killed) != 0 {
				t.Errorf("run %+v", got)
			}
			if _, err := os.Stat(filepath.Join(e.tickets, c.key+".json")); err != nil || !isDir(space) || len(e.sessionNames(t)) != 1 {
				t.Errorf("left: entry %v, space %v, sessions %v", err, isDir(space), e.sessionNames(t))
			}
			if calls := e.cliCalls(t); !slices.Equal(calls, []string{"clean " + c.key + " --reset --dry-run", "clean " + c.key + " --reset --dry-run"}) {
				t.Errorf("ticket calls %q", calls)
			}
		})
	}
}

// A run holds the ticket's submit slot: it is refused while a submit, review round or close-out holds
// it, and a submit meanwhile is turned away. A dry run takes no slot.
func TestTicketsTodoHoldsTheSubmitSlot(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "nt-slot", statusImplementing, `{}`)
	if held, free := e.o.claimSubmit("nt-slot", "a submit of nt-slot is running"); !free {
		t.Fatalf("held: %s", held)
	}
	rec := e.postTodo(t, map[string]any{"key": "nt-slot"})
	if got := decode[todoRefusal](t, rec); rec.Code != http.StatusConflict || got != (todoRefusal{Reason: todoSubmitting, Detail: "a submit of nt-slot is running"}) {
		t.Errorf("while a submit runs: %d %s", rec.Code, rec.Body)
	}
	if rec := e.postTodo(t, map[string]any{"key": "nt-slot", "dryRun": true}); rec.Code != http.StatusOK {
		t.Errorf("a dry run while a submit runs: %d %s", rec.Code, rec.Body)
	}
	e.o.releaseSubmit("nt-slot")

	writeFile(t, filepath.Join(e.tickets, ".slow"), "1")
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		data, _ := json.Marshal(map[string]any{"key": "nt-slot"})
		req := httptest.NewRequest("POST", "/api/tickets/todo", strings.NewReader(string(data)))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.mux.ServeHTTP(rec, req)
		done <- rec
	}()
	if !eventually(30*time.Second, func() bool { return len(e.cliCalls(t)) == 2 }) {
		t.Fatal("the run never started")
	}
	rec = call(t, e.mux, "POST", "/api/tickets/submit", map[string]any{"key": "nt-slot", "fresh": true})
	if got := decode[submitConflict](t, rec); rec.Code != http.StatusConflict || got.Reason != "submitting" || got.Detail != "nt-slot is going back to To Do" {
		t.Errorf("a submit during the run: %d %s", rec.Code, rec.Body)
	}
	select {
	case rec := <-done:
		if got := decode[todoResult](t, rec); !got.OK {
			t.Errorf("run %+v", got)
		}
	case <-time.After(time.Minute):
		t.Fatal("the run did not end")
	}
	if held, free := e.o.claimSubmit("nt-slot", "a submit"); !free {
		t.Errorf("the run kept the submit slot: %s", held)
	}
}

// What fails once the ticket is back in To Do fails nothing: the answer notes it.
func TestTicketsTodoNotes(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "nt-notes", statusResearch, `{}`)
	space := filepath.Join(e.spaces, "nt-notes")
	writeFile(t, filepath.Join(e.rv.file(space), "x"), "") // a directory where the review's file goes
	writeFile(t, filepath.Join(e.root, "cfg", journalDirName), "")
	got := decode[todoResult](t, e.postTodo(t, map[string]any{"key": "nt-notes"}))
	if !got.OK || len(got.Warnings) != 2 || !strings.HasPrefix(got.Warnings[0], "cannot forget the review of ~/ws/nt-notes: ") ||
		!strings.HasPrefix(got.Warnings[1], "cannot write to the journal: ") {
		t.Errorf("run %+v", got)
	}
	if _, tickets := ticketEnvDashboard(e.ticketEnv, t); tickets["nt-notes"] == nil || tickets["nt-notes"].Status != statusTodo {
		t.Errorf("nt-notes is %+v", tickets["nt-notes"])
	}
}

// A terminal that is not the ticket's but works in its space, such as one of another workspace that
// moved into it, ends with the space too, and like the ticket's own only with stopBusy while at work:
// the dry run names it among the terminals, as working in the space, and among the busy ones.
func TestTicketsTodoInSpace(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "nt-moved", statusImplementing, `{}`)
	space := e.space(t, "nt-moved")
	tags := [][2]string{{"@cb_ticket", "nt-other"}, {"@cb_kind", sessionShell}, {"@cb_workspace", filepath.Join(e.spaces, "nt-other")}}
	if err := e.tc.newSession(newSessionCmd{name: "nt-other-sh-1", dir: filepath.Join(space, "web"), cols: 80, rows: 24, argv: sleeper, tags: tags, keepDead: true}); err != nil {
		t.Fatal(err)
	}
	if !eventually(10*time.Second, func() bool {
		out, _ := e.tc.run([]string{"display-message", "-p", "-t", targetPane("nt-other-sh-1"), "#{pane_current_command}"})
		return strings.TrimSpace(out) == "sleep"
	}) {
		t.Fatal("nt-other-sh-1 never ran sleep")
	}

	preview := decode[todoPreview](t, e.postTodo(t, map[string]any{"key": "nt-moved", "dryRun": true}))
	if one := []string{"nt-other-sh-1"}; !slices.Equal(preview.Sessions, one) || !slices.Equal(preview.InSpace, one) || !slices.Equal(preview.Busy, one) {
		t.Errorf("dry run %+v", preview)
	}
	rec := e.postTodo(t, map[string]any{"key": "nt-moved"})
	if got := decode[todoRefusal](t, rec); rec.Code != http.StatusConflict || got != (todoRefusal{Reason: todoBusy, Detail: "nt-other-sh-1 is running sleep"}) {
		t.Errorf("without stopBusy: %d %s", rec.Code, rec.Body)
	}
	rec = e.postTodo(t, map[string]any{"key": "nt-moved", "stopBusy": true})
	if got := decode[todoResult](t, rec); !got.OK || !slices.Equal(got.Killed, []string{"nt-other-sh-1"}) || isDir(space) {
		t.Errorf("with stopBusy: %+v, space %v", got, isDir(space))
	}
}

// forget sets aside a review that holds comments or rounds, drafts never sent too, and the file of
// one that does not parse, before it drops it; an empty one just goes, and one it cannot set aside
// stays as it is.
func TestReviewsForget(t *testing.T) {
	e := newTodoEnv(t)
	drafted, empty, broken, stuck := filepath.Join(e.spaces, "nt-a"), filepath.Join(e.spaces, "nt-b"), filepath.Join(e.spaces, "nt-c"), filepath.Join(e.spaces, "nt-d")
	put := func(ws string, comments []reviewComment) {
		e.rv.mu.Lock()
		defer e.rv.mu.Unlock()
		r := e.rv.fresh(ws)
		r.Comments = comments
		if err := e.rv.put(r); err != nil {
			t.Fatal(err)
		}
	}
	draft := []reviewComment{{ID: "d1", File: "web/README", Side: sideNew, Start: 1, End: 1, Anchor: "x", Body: "not sent yet", Status: reviewDraft}}
	put(drafted, draft)
	put(empty, nil)
	put(stuck, draft)
	writeFile(t, e.rv.file(broken), "{not json")
	aside := func(name string) string { return filepath.Join(e.root, "aside", name+".json") }

	if kept, err := e.rv.forget(drafted, aside("a")); err != nil || !kept || setAside(t, aside("a")).Comments[0].Body != "not sent yet" || !e.forgotten(drafted) {
		t.Errorf("drafts: kept %v, %v", kept, err)
	}
	if kept, err := e.rv.forget(empty, aside("b")); err != nil || kept || !e.forgotten(empty) {
		t.Errorf("empty: kept %v, %v", kept, err)
	}
	if _, err := os.Stat(aside("b")); !os.IsNotExist(err) {
		t.Errorf("an empty review was set aside: %v", err)
	}
	if kept, err := e.rv.forget(broken, aside("c")); err != nil || !kept || readString(t, aside("c")) != "{not json" || !e.forgotten(broken) {
		t.Errorf("broken: kept %v, %v", kept, err)
	}
	writeFile(t, filepath.Join(e.root, "blocked"), "a file where the folder goes")
	if kept, err := e.rv.forget(stuck, filepath.Join(e.root, "blocked", "d.json")); err == nil || kept || e.forgotten(stuck) {
		t.Errorf("unwritable: kept %v, %v; the review must stay", kept, err)
	}
}
