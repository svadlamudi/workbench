//go:build darwin || linux

package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// standInGHWrites plays gh for the GitHub writes of the agent's cards. It logs each call's arguments,
// each ended by \037, then \035, what it read on stdin, and \036 (standInCalls), and the value of
// GH_PROMPT_DISABLED in gh-env; gh api, which the inbox and the PR rows read GitHub with, it logs to
// <log>.api alone and fails, as it reads nothing. Its answers are gh's: a comment's address, an
// edited PR's, and the others' words on stderr; gh-ready-already has gh pr ready find the PR ready for
// review already, as gh says it. gh-logged-out makes it answer as gh does without a login, and gh-fails
// as gh does with that file's words. gh-gate holds a write, logged, until the file goes.
const standInGHWrites = `#!/bin/sh
log=@LOG@ tmp=@TMP@
if [ "$1" = api ]; then
	printf '%s\036' "$*" >> "$log.api"
	echo 'gh: the stand-in reads nothing from GitHub' >&2
	exit 1
fi
rec=$(mktemp "$tmp/rec.XXXXXX")
{ for a in "$@"; do printf '%s\037' "$a"; done; printf '\035'; cat; printf '\036'; } > "$rec"
cat "$rec" >> "$log"; rm -f "$rec"
printf '%s' "${GH_PROMPT_DISABLED-unset}" > "$tmp/gh-env"
while [ -e "$tmp/gh-gate" ]; do sleep 0.05; done
if [ -e "$tmp/gh-logged-out" ]; then
	printf 'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n' >&2
	exit 4
fi
if [ -f "$tmp/gh-fails" ]; then cat "$tmp/gh-fails" >&2; exit 1; fi
case "$1 $2" in
'pr comment') echo "https://github.com/$5/pull/$3#issuecomment-1001" ;;
'pr ready')
	if [ -e "$tmp/gh-ready-already" ]; then echo "! Pull request $5#$3 is already \"ready for review\"" >&2
	else echo "✓ Pull request $5#$3 is marked as \"ready for review\"" >&2; fi ;;
'pr edit') echo "https://github.com/$5/pull/$3" ;;
'pr review') echo "✓ Reviewed pull request $5#$3" >&2 ;;
'run rerun') echo "✓ Requested rerun (failed jobs) of run $3" >&2 ;;
*) echo "unknown command \"$1\" for \"gh\"" >&2; exit 1 ;;
esac
`

// The PRs the inbox and the history hold in newGitHubWriteEnv, which make their repos known.
const (
	knownInboxPR   = "https://github.com/acme/api/pull/188"
	knownHistoryPR = "https://github.com/acme/web/pull/255"
)

// newGitHubWriteEnv is a ticket env whose gh is standInGHWrites, logging to gh-writes.log, whose inbox
// holds acme/api#188, asked of you by alice, and whose history acme/web#255, merged: with the
// ledger's example/worker#9, of T-9 in review, the origins of its main clones, example/web,
// example/api and example/infra, and that of ticket_cwd, example/tools, the repos Workbench knows. It
// waits for the inbox's fetches before the env goes.
func newGitHubWriteEnv(t *testing.T) (*ticketEnv, string) {
	t.Helper()
	e := newTicketEnv(t)
	log := filepath.Join(e.root, "gh-writes.log")
	writeScript(t, filepath.Join(e.bin, "gh"), standInGHWrites, "@LOG@", log, "@TMP@", e.root)
	e.srv.cfg.TicketCwd = filepath.Join(e.root, "cwd")
	cloneAt(t, e.srv.cfg.TicketCwd, "https://github.com/example/tools.git")
	e.o.srcDir = filepath.Join(e.root, "clones")
	for repo, origin := range map[string]string{"web": "git@github.com:example/web.git", "api": "https://github.com/example/api.git", "infra": "git@github.com:example/infra.git"} {
		cloneAt(t, filepath.Join(e.o.srcDir, repo), origin)
	}
	writeFile(t, filepath.Join(e.tickets, "T-9.json"), `{"key": "T-9", "title": "In review", "status": "in-review", "started": "2026-10-05", `+
		`"updated": "2026-10-14T09:00:00Z", "completed": null, "repos": {"worker": {"branch": "me/T-9", "pr": "https://github.com/example/worker/pull/9", `+
		`"state": "OPEN", "ci": "green"}}, "sessions": {}, "deploy": {}}`)
	ib := historyInboxOf(e.srv)
	ib.loadOnce.Do(ib.loadCache)
	p := inboxEmpty()
	p.Login, p.FetchedAt = "me", rfc3339(time.Now())
	p.Requested = []inboxRow{{URL: knownInboxPR, Repo: "acme/api", Number: 188, Author: "alice", Reasons: []inboxReason{}}}
	ib.mu.Lock()
	ib.held, ib.ok = &p, true
	ib.mu.Unlock()
	historyBySrv.Store(e.srv, heldPRs{knownHistoryPR})
	t.Cleanup(func() { historyBySrv.Delete(e.srv) })
	t.Cleanup(func() {
		if !eventually(30*time.Second, func() bool { ib.mu.Lock(); defer ib.mu.Unlock(); return ib.running == nil }) {
			t.Error("the inbox's fetch did not end")
		}
	})
	return e, log
}

// githubWrite applies a new card of a GitHub write (newCard) through its route, and returns the route's
// answer and the gh calls it made, gh api's aside.
func ticketEnvGithubWrite(e *ticketEnv, t *testing.T, log, route string, body any) (*httptest.ResponseRecorder, []standInCall) {
	t.Helper()
	before := len(standInCalls(t, log))
	rec := e.applyCard(t, "/api/github/"+route, ticketEnvNewCard(e, t, agentScopeBoard), body)
	return rec, standInCalls(t, log)[before:]
}

// Every route checks what it is sent before gh runs, refusing it whole (400): a repo of GitHub's shape
// that Workbench knows, a number and a run that are positive integers, logins and labels of GitHub's
// shapes, texts within 64 KiB, a review's event, a request of the route's own action and fields only,
// and a change that changes something. A cross-origin request is refused (403) too.
func TestGitHubWriteRefusals(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	pr := func(more map[string]any) map[string]any {
		body := map[string]any{"repo": "example/web", "number": 175}
		for k, v := range more {
			body[k] = v
		}
		return body
	}
	long := strings.Repeat("x", maxGitHubText+1)
	for _, c := range []struct {
		route string
		body  any
		error string
	}{
		{"pr/ready", map[string]any{"number": 175}, "repo"},
		{"pr/ready", pr(map[string]any{"repo": "web"}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": "example/web/extra"}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": "example/.."}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": "-example/web"}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": "exa mple/web"}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": strings.Repeat("o", 40) + "/web"}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": "https://github.com/example/web"}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": "ghe.example.com/example/web"}), "repo"},
		{"pr/ready", pr(map[string]any{"repo": "evil/repo"}), "evil/repo is neither"},
		{"pr/ready", pr(map[string]any{"repo": "example/site"}), "example/site is neither"},
		{"pr/ready", pr(map[string]any{"repo": "example/docs"}), "example/docs is neither"},
		{"pr/ready", map[string]any{"repo": "example/web"}, "number"},
		{"pr/ready", pr(map[string]any{"number": 0}), "number"},
		{"pr/ready", pr(map[string]any{"number": -3}), "number"},
		{"pr/ready", pr(map[string]any{"number": 1.5}), "bad JSON"},
		{"pr/ready", pr(map[string]any{"number": "175"}), "bad JSON"},
		{"pr/ready", pr(map[string]any{"number": 1 << 31}), "number"},
		{"pr/ready", pr(map[string]any{"body": "x"}), "unknown field"},
		{"pr/ready", pr(map[string]any{"action": "gh_pr_comment"}), "gh_pr_comment"},
		{"pr/comment", pr(nil), "body"},
		{"pr/comment", pr(map[string]any{"body": " \n"}), "body"},
		{"pr/comment", pr(map[string]any{"body": long}), "body"},
		{"pr/comment", pr(map[string]any{"body": "a\x00b"}), "body"},
		{"pr/reviewers", pr(nil), "nothing to change"},
		{"pr/reviewers", pr(map[string]any{"add": []string{}}), "nothing to change"},
		{"pr/reviewers", pr(map[string]any{"add": []string{"@alice"}}), "reviewer"},
		{"pr/reviewers", pr(map[string]any{"add": []string{"-alice"}}), "reviewer"},
		{"pr/reviewers", pr(map[string]any{"add": []string{"alice,ada"}}), "reviewer"},
		{"pr/reviewers", pr(map[string]any{"add": []string{"alice ada"}}), "reviewer"},
		{"pr/reviewers", pr(map[string]any{"remove": []string{strings.Repeat("w", 40)}}), "reviewer"},
		{"pr/reviewers", pr(map[string]any{"add": []string{"alice"}, "remove": []string{"ALICE"}}), "alice"},
		{"pr/reviewers", pr(map[string]any{"add": slices.Repeat([]string{"alice"}, maxGitHubPeople+1)}), "reviewers"},
		{"pr/edit", pr(nil), "nothing to change"},
		{"pr/edit", pr(map[string]any{"title": "two\nlines"}), "title"},
		{"pr/edit", pr(map[string]any{"title": strings.Repeat("t", maxGitHubTitle+1)}), "title"},
		{"pr/edit", pr(map[string]any{"body": long}), "body"},
		{"pr/edit", pr(map[string]any{"add_labels": []string{"a,b"}}), "label"},
		{"pr/edit", pr(map[string]any{"add_labels": []string{`say "hi"`}}), "label"},
		{"pr/edit", pr(map[string]any{"remove_labels": []string{""}}), "label"},
		{"pr/edit", pr(map[string]any{"add_labels": []string{strings.Repeat("l", maxGitHubLabel+1)}}), "label"},
		{"pr/edit", pr(map[string]any{"add_labels": []string{"ui"}, "remove_labels": []string{"ui"}}), "ui"},
		{"pr/review", pr(map[string]any{"event": "APPROVE"}), "event"},
		{"pr/review", pr(map[string]any{"event": "merge"}), "event"},
		{"pr/review", pr(nil), "event"},
		{"pr/review", pr(map[string]any{"event": "request_changes"}), "body"},
		{"pr/review", pr(map[string]any{"event": "comment", "body": ""}), "body"},
		{"run/rerun", map[string]any{"repo": "example/api"}, "run"},
		{"run/rerun", map[string]any{"repo": "example/api", "run": 0}, "run"},
		{"run/rerun", map[string]any{"repo": "example/api", "run": 18234567890, "number": 3}, "unknown field"},
		{"run/rerun", map[string]any{"repo": "evil/repo", "run": 18234567890}, "Workbench only writes to the repos of the pull requests it tracks and of the clones it works in; evil/repo is neither"},
	} {
		rec, calls := ticketEnvGithubWrite(e, t, log, c.route, c.body)
		got := decode[map[string]any](t, rec)
		if msg, _ := got["error"].(string); rec.Code != http.StatusBadRequest || !strings.Contains(msg, c.error) || len(calls) != 0 {
			t.Errorf("%s %v: %d %s, gh calls %q; want 400 naming %q", c.route, c.body, rec.Code, rec.Body, argsOf(calls), c.error)
		}
	}
	for _, route := range []string{"pr/comment", "pr/ready", "pr/reviewers", "pr/edit", "pr/review", "run/rerun"} {
		req := httptest.NewRequest("POST", "/api/github/"+route, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		rec := httptest.NewRecorder()
		e.mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s from another site: %d", route, rec.Code)
		}
	}
	if calls := standInCalls(t, log); len(calls) != 0 {
		t.Errorf("gh ran: %q", argsOf(calls))
	}
}

// Each write runs gh as Workbench runs it, through the login shell with exec arguments, a repo named
// by -R, and the texts on stdin (--body-file -), never in an argument; it answers the address of what
// it changed. Workbench knows a repo by the ledger's PRs, the inbox's and the history's, and the
// origins of the ledger's clones, whatever its case.
func TestGitHubWrites(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	comment := "Thanks!\n\n- `--body` stays text\n- $(not run)\n"
	for _, c := range []struct {
		name, route string
		body        map[string]any
		args        string
		stdin       string
		answer      string
		said        string
	}{
		{"a comment", "pr/comment", map[string]any{"action": "gh_pr_comment", "repo": "example/web", "number": 175, "body": comment},
			"pr comment 175 -R example/web --body-file -", comment,
			`{"url":"https://github.com/example/web/pull/175#issuecomment-1001","repo":"example/web","number":175,"pr":"https://github.com/example/web/pull/175"}`,
			"Commented on example/web#175: https://github.com/example/web/pull/175#issuecomment-1001"},
		{"ready for review", "pr/ready", map[string]any{"action": "gh_pr_ready", "repo": "Example/Worker", "number": 9},
			"pr ready 9 -R Example/Worker", "", `{"url":"https://github.com/Example/Worker/pull/9","repo":"Example/Worker","number":9,"ticket":{"key":"T-9","status":"in-review"}}`, "Marked Example/Worker#9 ready for review"},
		{"ticket_cwd's repo", "pr/ready", map[string]any{"repo": "example/tools", "number": 3},
			"pr ready 3 -R example/tools", "", `{"url":"https://github.com/example/tools/pull/3","repo":"example/tools","number":3}`, "Marked example/tools#3 ready for review"},
		{"a main clone's repo", "pr/ready", map[string]any{"repo": "example/infra", "number": 4},
			"pr ready 4 -R example/infra", "", `{"url":"https://github.com/example/infra/pull/4","repo":"example/infra","number":4}`, "Marked example/infra#4 ready for review"},
		{"reviewers", "pr/reviewers", map[string]any{"action": "gh_pr_reviewers", "repo": "acme/api", "number": 188, "add": []string{"alice", "acme/backend"}, "remove": []string{"bob"}},
			"pr edit 188 -R acme/api --add-reviewer alice,acme/backend --remove-reviewer bob", "",
			`{"url":"https://github.com/acme/api/pull/188","repo":"acme/api","number":188,"added":["alice","acme/backend"],"removed":["bob"]}`,
			"Changed the reviewers of acme/api#188: + alice, acme/backend, − bob"},
		{"an edit", "pr/edit", map[string]any{"action": "gh_pr_edit", "repo": "acme/web", "number": 255, "title": "  PROJ-1040: Export   links ",
			"body": "## What\n\nExport links.", "add_labels": []string{"needs review", "ui"}, "remove_labels": []string{"wip"}},
			"pr edit 255 -R acme/web --title PROJ-1040: Export links --body-file - --add-label needs review,ui --remove-label wip", "## What\n\nExport links.",
			`{"url":"https://github.com/acme/web/pull/255","repo":"acme/web","number":255,"changed":["title","body","labels"]}`,
			"Edited acme/web#255: title, description, + labels needs review, ui, − label wip"},
		{"a rerun", "run/rerun", map[string]any{"action": "gh_run_rerun", "repo": "example/api", "run": 18234567890},
			"run rerun 18234567890 -R example/api --failed", "", `{"url":"https://github.com/example/api/actions/runs/18234567890","repo":"example/api","run":18234567890}`,
			"Reran the failed jobs of run 18234567890 in example/api: https://github.com/example/api/actions/runs/18234567890"},
		{"an approval", "pr/review", map[string]any{"action": "gh_pr_review", "repo": "acme/api", "number": 188, "event": "approve"},
			"pr review 188 -R acme/api --approve", "", `{"url":"https://github.com/acme/api/pull/188","repo":"acme/api","number":188,"event":"approve"}`,
			"Approved acme/api#188"},
		{"an approval with a body", "pr/review", map[string]any{"repo": "acme/api", "number": 188, "event": "approve", "body": "LGTM"},
			"pr review 188 -R acme/api --approve --body-file -", "LGTM", `{"url":"https://github.com/acme/api/pull/188","repo":"acme/api","number":188,"event":"approve"}`,
			"Approved acme/api#188"},
		{"changes requested", "pr/review", map[string]any{"repo": "acme/api", "number": 188, "event": "request_changes", "body": "Please split it."},
			"pr review 188 -R acme/api --request-changes --body-file -", "Please split it.",
			`{"url":"https://github.com/acme/api/pull/188","repo":"acme/api","number":188,"event":"request_changes"}`, "Requested changes on acme/api#188"},
		{"a review comment", "pr/review", map[string]any{"repo": "acme/api", "number": 188, "event": "comment", "body": "One question."},
			"pr review 188 -R acme/api --comment --body-file -", "One question.",
			`{"url":"https://github.com/acme/api/pull/188","repo":"acme/api","number":188,"event":"comment"}`, "Left a review comment on acme/api#188"},
	} {
		rec, calls := ticketEnvGithubWrite(e, t, log, c.route, c.body)
		if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != c.answer {
			t.Errorf("%s: %d %s\nwant %s", c.name, rec.Code, rec.Body, c.answer)
		}
		want := strings.Fields(c.args)
		if c.name == "an edit" {
			want = []string{"pr", "edit", "255", "-R", "acme/web", "--title", "PROJ-1040: Export links", "--body-file", "-", "--add-label", "needs review,ui", "--remove-label", "wip"}
		}
		if len(calls) != 1 || !slices.Equal(calls[0].Args, want) || calls[0].Stdin != c.stdin {
			t.Errorf("%s, gh calls %+v\nwant %q on %q", c.name, calls, want, c.stdin)
		}
		if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != c.said {
			t.Errorf("%s, the outcome %q\nwant %q", c.name, got, c.said)
		}
	}
	if got := readText(t, filepath.Join(e.root, "gh-env")); got != "1" {
		t.Errorf("gh ran with GH_PROMPT_DISABLED %q", got)
	}
}

// gh refusing a write answers its own words (502), a login missing in words that say what to do.
func TestGitHubWriteFails(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	writeFile(t, filepath.Join(e.root, "gh-fails"), "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)\n")
	rec, calls := ticketEnvGithubWrite(e, t, log, "pr/review", map[string]any{"repo": "acme/api", "number": 188, "event": "approve"})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway ||
		got["error"] != "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)" || len(calls) != 1 {
		t.Errorf("a review refused: %d %s, gh calls %d", rec.Code, rec.Body, len(calls))
	}
	if err := os.Remove(filepath.Join(e.root, "gh-fails")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.root, "gh-logged-out"), "")
	rec, _ = ticketEnvGithubWrite(e, t, log, "pr/ready", map[string]any{"repo": "example/web", "number": 175})
	if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "gh is not logged in to github.com, or its token expired: run gh auth login" {
		t.Errorf("gh logged out: %d %s", rec.Code, rec.Body)
	}
}

// After a change Workbench forgets what it kept of that PR, its row (the drawer, the session panel and
// the PRs tab) and its feedback (the PRs tab's list), so that the next read asks GitHub again, and the
// inbox reads GitHub again at once; the other PRs' rows stay. A failed write changes nothing.
func TestGitHubWriteRefreshes(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	const pr, other = "https://github.com/example/web/pull/175", "https://github.com/example/web/pull/179"
	keep := func() {
		now := time.Now()
		p := prOpsOf(e.srv)
		p.statuses.mu.Lock()
		p.statuses.kept[pr], p.statuses.kept[other] = prKept[prStatus]{at: now, v: prRowOf(pr)}, prKept[prStatus]{at: now, v: prRowOf(other)}
		p.statuses.mu.Unlock()
		p.feedback.mu.Lock()
		p.feedback.kept[pr] = prKept[prFeedback]{at: now, v: feedbackRowOf(pr)}
		p.feedback.mu.Unlock()
	}
	kept := func() (row, feedback, otherRow bool) {
		p := prOpsOf(e.srv)
		p.statuses.mu.Lock()
		_, row = p.statuses.kept[pr]
		_, otherRow = p.statuses.kept[other]
		p.statuses.mu.Unlock()
		p.feedback.mu.Lock()
		_, feedback = p.feedback.kept[pr]
		p.feedback.mu.Unlock()
		return row, feedback, otherRow
	}
	inboxReads := func() int {
		data, _ := os.ReadFile(log + ".api")
		return strings.Count(string(data), "\x1e")
	}

	keep()
	writeFile(t, filepath.Join(e.root, "gh-fails"), "GraphQL: Could not resolve to a PullRequest with the number of 175.\n")
	if rec, _ := ticketEnvGithubWrite(e, t, log, "pr/comment", map[string]any{"repo": "example/web", "number": 175, "body": "x"}); rec.Code != http.StatusBadGateway {
		t.Fatalf("a failed comment: %d %s", rec.Code, rec.Body)
	}
	if row, feedback, _ := kept(); !row || !feedback || inboxReads() != 0 {
		t.Errorf("a failed write dropped the row %v, the feedback %v, read the inbox %d times", !row, !feedback, inboxReads())
	}
	if err := os.Remove(filepath.Join(e.root, "gh-fails")); err != nil {
		t.Fatal(err)
	}

	if rec, _ := ticketEnvGithubWrite(e, t, log, "pr/comment", map[string]any{"repo": "example/web", "number": 175, "body": "x"}); rec.Code != http.StatusOK {
		t.Fatalf("a comment: %d %s", rec.Code, rec.Body)
	}
	if row, feedback, otherRow := kept(); row || feedback || !otherRow {
		t.Errorf("after the comment the row is kept %v, the feedback %v, the other PR's row %v", row, feedback, otherRow)
	}
	if !eventually(10*time.Second, func() bool { return inboxReads() == 1 }) {
		t.Errorf("the inbox read GitHub %d times after the comment", inboxReads())
	}

	// a change while the inbox reads GitHub has it read again once that read ends
	ib := historyInboxOf(e.srv)
	if !eventually(10*time.Second, func() bool { ib.mu.Lock(); defer ib.mu.Unlock(); return ib.running == nil }) {
		t.Fatal("the inbox's read did not end")
	}
	gate := filepath.Join(e.root, "inbox-gate")
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var ran atomic.Int32
	ib.run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
		ran.Add(1)
		for !eventually(10*time.Millisecond, func() bool { _, err := os.Stat(gate); return err != nil }) {
			if ctx.Err() != nil {
				return nil, nil, ctx.Err()
			}
		}
		return nil, []byte("gh: no"), errors.New("exit status 1")
	}
	ib.mu.Lock()
	ib.start(ib.now())
	ib.mu.Unlock()
	if rec, _ := ticketEnvGithubWrite(e, t, log, "run/rerun", map[string]any{"repo": "example/api", "run": 7}); rec.Code != http.StatusOK {
		t.Fatalf("a rerun: %d %s", rec.Code, rec.Body)
	}
	if n := ran.Load(); n != 1 {
		t.Errorf("the inbox read GitHub %d times while one read ran", n)
	}
	if err := os.Remove(gate); err != nil {
		t.Fatal(err)
	}
	if !eventually(10*time.Second, func() bool { return ran.Load() == 2 }) {
		t.Errorf("the inbox read GitHub %d times once the read that ran ended, want 2", ran.Load())
	}
}

// A PR's row forgotten while a query of it runs is not kept from that query, begun before the change,
// though the requests waiting for it get its answer; a request after the change starts a query of its
// own.
func TestPRCacheForget(t *testing.T) {
	release := make(chan struct{})
	var queries atomic.Int32
	p := &prOps{now: time.Now, ttl: time.Minute, errTTL: time.Second}
	c := newPRCache(p, func(url string) prStatus {
		n := queries.Add(1)
		if n == 1 {
			<-release
		}
		return prStatus{URL: url, Title: fmt.Sprintf("query %d", n)}
	}, func(prStatus) bool { return false }, func(url string, err error) prStatus { return prStatus{URL: url, Error: err.Error()} })
	const url = "https://github.com/example/web/pull/1"
	first := make(chan prStatus)
	go func() { first <- c.get(context.Background(), url, false) }()
	if !eventually(5*time.Second, func() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.fetches[url] != nil }) {
		t.Fatal("no query started")
	}
	c.forget(url)
	if got := c.get(context.Background(), url, false); got.Title != "query 2" {
		t.Errorf("a request after the change got %q", got.Title)
	}
	close(release)
	if got := <-first; got.Title != "query 1" {
		t.Errorf("the request waiting got %q", got.Title)
	}
	c.mu.Lock()
	k := c.kept[url]
	c.mu.Unlock()
	if k.v.Title != "query 2" {
		t.Errorf("kept %q, not the query begun after the change", k.v.Title)
	}
	if !reflect.DeepEqual(queries.Load(), int32(2)) {
		t.Errorf("%d queries", queries.Load())
	}
}

// keepRow has Workbench hold a PR's row as GET /api/prs read it, as though GitHub had just answered.
func ticketEnvKeepRow(e *ticketEnv, row prStatus) {
	p := prOpsOf(e.srv)
	p.statuses.mu.Lock()
	defer p.statuses.mu.Unlock()
	p.statuses.kept[row.URL] = prKept[prStatus]{at: time.Now(), v: row}
}

// A review says whose pull request it reviewed, as GitHub has it: someone's, or the user's own, an
// approval of which, or a request for changes on it, GitHub refuses, so that the route refuses it
// before gh runs, in words the card shows; a comment on it goes.
func TestGitHubReviewWhose(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	theirs, own := prRowOf(knownInboxPR), prRowOf(knownHistoryPR)
	theirs.Author, own.Author, own.ViewerDidAuthor = "alice", "me", true
	ticketEnvKeepRow(e, theirs)
	ticketEnvKeepRow(e, own)
	if rec, _ := ticketEnvGithubWrite(e, t, log, "pr/review", map[string]any{"repo": "acme/api", "number": 188, "event": "approve"}); rec.Code != http.StatusOK ||
		ticketEnvLastSaid(e, t, agentScopeBoard) != "Approved alice's acme/api#188" {
		t.Errorf("someone's: %d %s, the outcome %q", rec.Code, rec.Body, ticketEnvLastSaid(e, t, agentScopeBoard))
	}
	for event, why := range map[string]string{"approve": "GitHub does not let you approve your own pull request",
		"request_changes": "GitHub does not let you request changes on your own pull request"} {
		rec, calls := ticketEnvGithubWrite(e, t, log, "pr/review", map[string]any{"repo": "acme/web", "number": 255, "event": event, "body": "Looks good."})
		if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != why || len(calls) != 0 || ticketEnvLastSaid(e, t, agentScopeBoard) != "failed: "+why {
			t.Errorf("%s of your own: %d %s, gh calls %d, the outcome %q", event, rec.Code, rec.Body, len(calls), ticketEnvLastSaid(e, t, agentScopeBoard))
		}
	}
	rec, calls := ticketEnvGithubWrite(e, t, log, "pr/review", map[string]any{"repo": "acme/web", "number": 255, "event": "comment", "body": "A note for later."})
	if rec.Code != http.StatusOK || len(calls) != 1 || ticketEnvLastSaid(e, t, agentScopeBoard) != "Left a review comment on your own acme/web#255" {
		t.Errorf("a comment on your own: %d %s, gh calls %d, the outcome %q", rec.Code, rec.Body, len(calls), ticketEnvLastSaid(e, t, agentScopeBoard))
	}
}

// gh pr ready leaves a pull request ready for review already as it is, saying so on stderr: the answer
// says so, already, and the card's outcome that nothing changed.
func TestGitHubReadyAlready(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	writeFile(t, filepath.Join(e.root, "gh-ready-already"), "")
	rec, calls := ticketEnvGithubWrite(e, t, log, "pr/ready", map[string]any{"repo": "acme/api", "number": 175})
	if want := `{"url":"https://github.com/acme/api/pull/175","repo":"acme/api","number":175,"already":true}`; rec.Code != http.StatusOK ||
		strings.TrimSpace(rec.Body.String()) != want || len(calls) != 1 {
		t.Errorf("ready already: %d %s, gh calls %d", rec.Code, rec.Body, len(calls))
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "acme/api#175 was ready for review already: nothing changed" {
		t.Errorf("the outcome %q", got)
	}
}

// GET /api/github/target tells a card before Apply whether Workbench knows the repo it writes to and,
// for one it knows, the pull request as GET /api/prs reads it, whose own it is among it; a repo it does
// not know it reads nothing of. Anything but a repo and a pull request's number is refused.
func TestGitHubTarget(t *testing.T) {
	e, _ := newGitHubWriteEnv(t)
	own := prRowOf(knownHistoryPR)
	own.Title, own.Author, own.ViewerDidAuthor, own.Draft, own.State = "Widget report export link", "me", true, true, "OPEN"
	ticketEnvKeepRow(e, own)
	rec := call(t, e.mux, "GET", "/api/github/target?repo=acme/web&number=255", nil)
	got := decode[ghTargetView](t, rec)
	if rec.Code != http.StatusOK || got.Repo != "acme/web" || !got.Known || got.PR == nil || !got.PR.ViewerDidAuthor || got.PR.Title != own.Title || !got.PR.Draft {
		t.Errorf("a known repo's pull request: %d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(rec.Body.String(), `"viewerDidAuthor":true`) {
		t.Errorf("the row does not say whose: %s", rec.Body)
	}
	rec = call(t, e.mux, "GET", "/api/github/target?repo=example/api", nil)
	if got := decode[ghTargetView](t, rec); rec.Code != http.StatusOK || !got.Known || got.PR != nil {
		t.Errorf("a known repo alone: %d %s", rec.Code, rec.Body)
	}
	rec = call(t, e.mux, "GET", "/api/github/target?repo=acme/website&number=12", nil)
	if got := decode[ghTargetView](t, rec); rec.Code != http.StatusOK || got.Known || got.PR != nil {
		t.Errorf("a repo Workbench does not know: %d %s", rec.Code, rec.Body)
	}
	for _, q := range []string{"", "repo=acme", "repo=acme/web&number=0", "repo=acme/web&number=x", "repo=acme/web&number=-2"} {
		if rec := call(t, e.mux, "GET", "/api/github/target?"+q, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%q: %d %s", q, rec.Code, rec.Body)
		}
	}
}

// While GitHub is off, no gh on the login PATH, every GitHub route answers 503 saying so before gh
// would run, and a write's card says so as its outcome.
func TestGitHubWritesOff(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	e.srv.cfg.tools = &toolsFound{twg: true}
	for route, body := range map[string]map[string]any{
		"pr/comment":   {"repo": "example/web", "number": 175, "body": "x"},
		"pr/ready":     {"repo": "example/web", "number": 175},
		"pr/reviewers": {"repo": "acme/api", "number": 188, "add": []string{"alice"}},
		"pr/edit":      {"repo": "acme/web", "number": 255, "title": "Export links"},
		"run/rerun":    {"repo": "example/api", "run": 7},
		"pr/review":    {"repo": "acme/api", "number": 188, "event": "approve"},
	} {
		rec, calls := ticketEnvGithubWrite(e, t, log, route, body)
		if got := decode[map[string]string](t, rec); rec.Code != http.StatusServiceUnavailable || got["error"] != errGitHubOff.Error() || len(calls) != 0 ||
			ticketEnvLastSaid(e, t, agentScopeBoard) != "failed: "+errGitHubOff.Error() {
			t.Errorf("%s: %d %s, gh calls %d, the outcome %q", route, rec.Code, rec.Body, len(calls), ticketEnvLastSaid(e, t, agentScopeBoard))
		}
	}
	if rec := call(t, e.mux, "GET", "/api/github/target?repo=example/api", nil); rec.Code != http.StatusServiceUnavailable ||
		!strings.Contains(rec.Body.String(), errGitHubOff.Error()) {
		t.Errorf("the target while GitHub is off: %d %s", rec.Code, rec.Body)
	}
}

// A workspace's cards write to GitHub as the board's do, through the same routes and checks, applied
// once, but only to the workspace's own repos: those of the pull requests its ticket's ledger entry
// records and of the clones it works in (its repos, each worktree the entry records and the clone it
// belongs to), never another repo Workbench knows, which the refusal says in the user's words before
// gh runs; GET /api/github/target says so of a card of the workspace's conversation, and refuses a
// conversation not kept.
func TestWorkspaceWriteCards(t *testing.T) {
	e, log := newGitHubWriteEnv(t)
	ticket := filepath.Join(e.spaces, "T-1") // web's worktree of example/web, and api, of no worktree, whose clone is example/api
	recorded := filepath.Join(e.spaces, "T-9")
	project := filepath.Join(e.o.srcDir, "infra") // a project of no ledger entry, a clone of example/infra
	apply := func(card writeCard, route string, body map[string]any) (*httptest.ResponseRecorder, []standInCall) {
		before := len(standInCalls(t, log))
		rec := e.applyCard(t, "/api/github/"+route, card, body)
		return rec, standInCalls(t, log)[before:]
	}
	comment := func(repo string) map[string]any {
		return map[string]any{"repo": repo, "number": 175, "body": "Rebased on main"}
	}
	for _, c := range []struct {
		scope, root, repo string
		ok                bool
	}{
		{"t-1", ticket, "example/web", true},
		{"t-1", ticket, "EXAMPLE/API", true},
		{"t-9", recorded, "example/worker", true},
		{"infra", project, "example/infra", true},
		{"t-1", ticket, "example/infra", false},
		{"t-1", ticket, "acme/api", false},
		{"t-1", ticket, "example/worker", false},
		{"t-9", recorded, "example/web", false},
		{"infra", project, "example/web", false},
		{"gone", filepath.Join(e.spaces, "T-404"), "example/web", false},
	} {
		card := ticketEnvNewCardIn(e, t, c.scope, c.root, "")
		rec, calls := apply(card, "pr/comment", comment(c.repo))
		said := ticketEnvOutcomeOf(e, t, card)
		if c.ok {
			if rec.Code != http.StatusOK || len(calls) != 1 || said.OK == nil || !*said.OK {
				t.Errorf("%s's card to %s: %d %s, gh calls %q, outcome %+v", c.scope, c.repo, rec.Code, rec.Body, argsOf(calls), said)
			}
			if rec, _ := apply(card, "pr/comment", comment(c.repo)); rec.Code != http.StatusConflict {
				t.Errorf("%s's card to %s applied again: %d %s", c.scope, c.repo, rec.Code, rec.Body)
			}
			continue
		}
		want := "From a workspace's Agent tab, Workbench only writes to that workspace's repos: those of the pull requests its ticket's ledger entry records and of the clones it works in; " + c.repo + " is neither"
		if got := decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != want || len(calls) != 0 || said.Text != want {
			t.Errorf("%s's card to %s: %d %s, gh calls %q, outcome %q", c.scope, c.repo, rec.Code, rec.Body, argsOf(calls), said.Text)
		}
	}
	rerun := ticketEnvNewCardIn(e, t, "t-1", ticket, "")
	if rec, calls := apply(rerun, "run/rerun", map[string]any{"repo": "acme/web", "run": 18234567890}); rec.Code != http.StatusBadRequest || len(calls) != 0 {
		t.Errorf("a rerun in a repo the history knows, from a workspace: %d %s", rec.Code, rec.Body)
	}
	if rec, calls := ticketEnvGithubWrite(e, t, log, "pr/comment", comment("example/infra")); rec.Code != http.StatusOK || len(calls) != 1 {
		t.Errorf("the board's card to example/infra: %d %s", rec.Code, rec.Body)
	}

	ws := ticketEnvNewCardIn(e, t, "t-1", ticket, "")
	board := ticketEnvNewCard(e, t, agentScopeBoard)
	for _, c := range []struct {
		query string
		known bool
	}{
		{"repo=example/infra", true},
		{"repo=example/infra&conv=" + board.conv, true},
		{"repo=example/infra&conv=" + ws.conv, false},
		{"repo=example/web&conv=" + ws.conv, true},
		{"repo=acme/api&conv=" + ws.conv, false},
	} {
		rec := call(t, e.mux, "GET", "/api/github/target?"+c.query, nil)
		if got := decode[ghTargetView](t, rec); rec.Code != http.StatusOK || got.Known != c.known {
			t.Errorf("target %s: %d %s, want known %v", c.query, rec.Code, rec.Body, c.known)
		}
	}
	if rec := call(t, e.mux, "GET", "/api/github/target?repo=example/web&conv="+newUUID(), nil); rec.Code != http.StatusNotFound {
		t.Errorf("a target of a conversation not kept: %d %s", rec.Code, rec.Body)
	}
}

// heldPRs stands in for the history, holding these pull requests.
type heldPRs []string

func (h heldPRs) heldPRURLs() []string { return h }
