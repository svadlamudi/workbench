//go:build darwin || linux

package agent

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// githubWrite applies a new card of a GitHub write (newCard) through its route, and returns the route's
// answer and the gh calls it made, gh api's aside.
func ticketEnvGithubWrite(e *jira.TicketEnv, t *testing.T, log, route string, body any) (*httptest.ResponseRecorder, []testkit.StandInCall) {
	t.Helper()
	before := len(testkit.StandInCalls(t, log))
	rec := e.ApplyCard(t, "/api/github/"+route, ticketEnvNewCard(e, t, agentScopeBoard), body)
	return rec, testkit.StandInCalls(t, log)[before:]
}

// Every route checks what it is sent before gh runs, refusing it whole (400): a repo of GitHub's shape
// that Workbench knows, a number and a run that are positive integers, logins and labels of GitHub's
// shapes, texts within 64 KiB, a review's event, a request of the route's own action and fields only,
// and a change that changes something. A cross-origin request is refused (403) too.
func TestGitHubWriteRefusals(t *testing.T) {
	e, log := github.NewGitHubWriteEnv(t)
	pr := func(more map[string]any) map[string]any {
		body := map[string]any{"repo": "example/web", "number": 175}
		for k, v := range more {
			body[k] = v
		}
		return body
	}
	long := strings.Repeat("x", github.MaxGitHubText+1)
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
		{"pr/reviewers", pr(map[string]any{"add": slices.Repeat([]string{"alice"}, github.MaxGitHubPeople+1)}), "reviewers"},
		{"pr/edit", pr(nil), "nothing to change"},
		{"pr/edit", pr(map[string]any{"title": "two\nlines"}), "title"},
		{"pr/edit", pr(map[string]any{"title": strings.Repeat("t", github.MaxGitHubTitle+1)}), "title"},
		{"pr/edit", pr(map[string]any{"body": long}), "body"},
		{"pr/edit", pr(map[string]any{"add_labels": []string{"a,b"}}), "label"},
		{"pr/edit", pr(map[string]any{"add_labels": []string{`say "hi"`}}), "label"},
		{"pr/edit", pr(map[string]any{"remove_labels": []string{""}}), "label"},
		{"pr/edit", pr(map[string]any{"add_labels": []string{strings.Repeat("l", github.MaxGitHubLabel+1)}}), "label"},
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
		got := testkit.Decode[map[string]any](t, rec)
		if msg, _ := got["error"].(string); rec.Code != http.StatusBadRequest || !strings.Contains(msg, c.error) || len(calls) != 0 {
			t.Errorf("%s %v: %d %s, gh calls %q; want 400 naming %q", c.route, c.body, rec.Code, rec.Body, testkit.ArgsOf(calls), c.error)
		}
	}
	for _, route := range []string{"pr/comment", "pr/ready", "pr/reviewers", "pr/edit", "pr/review", "run/rerun"} {
		req := httptest.NewRequest("POST", "/api/github/"+route, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		rec := httptest.NewRecorder()
		e.Mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s from another site: %d", route, rec.Code)
		}
	}
	if calls := testkit.StandInCalls(t, log); len(calls) != 0 {
		t.Errorf("gh ran: %q", testkit.ArgsOf(calls))
	}
}

// Each write runs gh as Workbench runs it, through the login shell with exec arguments, a repo named
// by -R, and the texts on stdin (--body-file -), never in an argument; it answers the address of what
// it changed. Workbench knows a repo by the ledger's PRs, the inbox's and the history's, and the
// origins of the ledger's clones, whatever its case.
func TestGitHubWrites(t *testing.T) {
	e, log := github.NewGitHubWriteEnv(t)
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
	if got := testkit.ReadText(t, filepath.Join(e.Root, "gh-env")); got != "1" {
		t.Errorf("gh ran with GH_PROMPT_DISABLED %q", got)
	}
}

// gh refusing a write answers its own words (502), a login missing in words that say what to do.
func TestGitHubWriteFails(t *testing.T) {
	e, log := github.NewGitHubWriteEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-fails"), "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)\n")
	rec, calls := ticketEnvGithubWrite(e, t, log, "pr/review", map[string]any{"repo": "acme/api", "number": 188, "event": "approve"})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway ||
		got["error"] != "failed to create review: GraphQL: Can not approve your own pull request (addPullRequestReview)" || len(calls) != 1 {
		t.Errorf("a review refused: %d %s, gh calls %d", rec.Code, rec.Body, len(calls))
	}
	if err := os.Remove(filepath.Join(e.Root, "gh-fails")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-logged-out"), "")
	rec, _ = ticketEnvGithubWrite(e, t, log, "pr/ready", map[string]any{"repo": "example/web", "number": 175})
	if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadGateway || got["error"] != "gh is not logged in to github.com, or its token expired: run gh auth login" {
		t.Errorf("gh logged out: %d %s", rec.Code, rec.Body)
	}
}

// After a change Workbench forgets what it kept of that PR, its row (the drawer, the session panel and
// the PRs tab) and its feedback (the PRs tab's list), so that the next read asks GitHub again, and the
// inbox reads GitHub again at once; the other PRs' rows stay. A failed write changes nothing.
func TestGitHubWriteRefreshes(t *testing.T) {
	e, log := github.NewGitHubWriteEnv(t)
	const pr, other = "https://github.com/example/web/pull/175", "https://github.com/example/web/pull/179"
	keep := func() {
		now := time.Now()
		p := github.PROpsOf(e.Srv)
		p.Statuses.Mu.Lock()
		p.Statuses.Kept[pr], p.Statuses.Kept[other] = github.PRKept[github.PRStatus]{At: now, V: github.PRRowOf(pr)}, github.PRKept[github.PRStatus]{At: now, V: github.PRRowOf(other)}
		p.Statuses.Mu.Unlock()
		p.Feedback.Mu.Lock()
		p.Feedback.Kept[pr] = github.PRKept[github.PRFeedback]{At: now, V: github.FeedbackRowOf(pr)}
		p.Feedback.Mu.Unlock()
	}
	kept := func() (row, feedback, otherRow bool) {
		p := github.PROpsOf(e.Srv)
		p.Statuses.Mu.Lock()
		_, row = p.Statuses.Kept[pr]
		_, otherRow = p.Statuses.Kept[other]
		p.Statuses.Mu.Unlock()
		p.Feedback.Mu.Lock()
		_, feedback = p.Feedback.Kept[pr]
		p.Feedback.Mu.Unlock()
		return row, feedback, otherRow
	}
	inboxReads := func() int {
		data, _ := os.ReadFile(log + ".api")
		return strings.Count(string(data), "\x1e")
	}

	keep()
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-fails"), "GraphQL: Could not resolve to a PullRequest with the number of 175.\n")
	if rec, _ := ticketEnvGithubWrite(e, t, log, "pr/comment", map[string]any{"repo": "example/web", "number": 175, "body": "x"}); rec.Code != http.StatusBadGateway {
		t.Fatalf("a failed comment: %d %s", rec.Code, rec.Body)
	}
	if row, feedback, _ := kept(); !row || !feedback || inboxReads() != 0 {
		t.Errorf("a failed write dropped the row %v, the feedback %v, read the inbox %d times", !row, !feedback, inboxReads())
	}
	if err := os.Remove(filepath.Join(e.Root, "gh-fails")); err != nil {
		t.Fatal(err)
	}

	if rec, _ := ticketEnvGithubWrite(e, t, log, "pr/comment", map[string]any{"repo": "example/web", "number": 175, "body": "x"}); rec.Code != http.StatusOK {
		t.Fatalf("a comment: %d %s", rec.Code, rec.Body)
	}
	if row, feedback, otherRow := kept(); row || feedback || !otherRow {
		t.Errorf("after the comment the row is kept %v, the feedback %v, the other PR's row %v", row, feedback, otherRow)
	}
	if !testkit.Eventually(10*time.Second, func() bool { return inboxReads() == 1 }) {
		t.Errorf("the inbox read GitHub %d times after the comment", inboxReads())
	}

	// a change while the inbox reads GitHub has it read again once that read ends
	ib := github.HistoryInboxOf(e.Srv)
	if !testkit.Eventually(10*time.Second, func() bool { ib.Mu.Lock(); defer ib.Mu.Unlock(); return ib.Running == nil }) {
		t.Fatal("the inbox's read did not end")
	}
	gate := filepath.Join(e.Root, "inbox-gate")
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var ran atomic.Int32
	ib.Run = func(ctx context.Context, argv []string) ([]byte, []byte, error) {
		ran.Add(1)
		for !testkit.Eventually(10*time.Millisecond, func() bool { _, err := os.Stat(gate); return err != nil }) {
			if ctx.Err() != nil {
				return nil, nil, ctx.Err()
			}
		}
		return nil, []byte("gh: no"), errors.New("exit status 1")
	}
	ib.Mu.Lock()
	ib.Start(ib.Now())
	ib.Mu.Unlock()
	if rec, _ := ticketEnvGithubWrite(e, t, log, "run/rerun", map[string]any{"repo": "example/api", "run": 7}); rec.Code != http.StatusOK {
		t.Fatalf("a rerun: %d %s", rec.Code, rec.Body)
	}
	if n := ran.Load(); n != 1 {
		t.Errorf("the inbox read GitHub %d times while one read ran", n)
	}
	if err := os.Remove(gate); err != nil {
		t.Fatal(err)
	}
	if !testkit.Eventually(10*time.Second, func() bool { return ran.Load() == 2 }) {
		t.Errorf("the inbox read GitHub %d times once the read that ran ended, want 2", ran.Load())
	}
}

// A review says whose pull request it reviewed, as GitHub has it: someone's, or the user's own, an
// approval of which, or a request for changes on it, GitHub refuses, so that the route refuses it
// before gh runs, in words the card shows; a comment on it goes.
func TestGitHubReviewWhose(t *testing.T) {
	e, log := github.NewGitHubWriteEnv(t)
	theirs, own := github.PRRowOf(testkit.KnownInboxPR), github.PRRowOf(testkit.KnownHistoryPR)
	theirs.Author, own.Author, own.ViewerDidAuthor = "alice", "me", true
	github.TicketEnvKeepRow(e, theirs)
	github.TicketEnvKeepRow(e, own)
	if rec, _ := ticketEnvGithubWrite(e, t, log, "pr/review", map[string]any{"repo": "acme/api", "number": 188, "event": "approve"}); rec.Code != http.StatusOK ||
		ticketEnvLastSaid(e, t, agentScopeBoard) != "Approved alice's acme/api#188" {
		t.Errorf("someone's: %d %s, the outcome %q", rec.Code, rec.Body, ticketEnvLastSaid(e, t, agentScopeBoard))
	}
	for event, why := range map[string]string{"approve": "GitHub does not let you approve your own pull request",
		"request_changes": "GitHub does not let you request changes on your own pull request"} {
		rec, calls := ticketEnvGithubWrite(e, t, log, "pr/review", map[string]any{"repo": "acme/web", "number": 255, "event": event, "body": "Looks good."})
		if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != why || len(calls) != 0 || ticketEnvLastSaid(e, t, agentScopeBoard) != "failed: "+why {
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
	e, log := github.NewGitHubWriteEnv(t)
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-ready-already"), "")
	rec, calls := ticketEnvGithubWrite(e, t, log, "pr/ready", map[string]any{"repo": "acme/api", "number": 175})
	if want := `{"url":"https://github.com/acme/api/pull/175","repo":"acme/api","number":175,"already":true}`; rec.Code != http.StatusOK ||
		strings.TrimSpace(rec.Body.String()) != want || len(calls) != 1 {
		t.Errorf("ready already: %d %s, gh calls %d", rec.Code, rec.Body, len(calls))
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "acme/api#175 was ready for review already: nothing changed" {
		t.Errorf("the outcome %q", got)
	}
}

// While GitHub is off, no gh on the login PATH, every GitHub route answers 503 saying so before gh
// would run, and a write's card says so as its outcome.
func TestGitHubWritesOff(t *testing.T) {
	e, log := github.NewGitHubWriteEnv(t)
	e.Srv.Cfg.Tools = &config.ToolsFound{Twg: true}
	for route, body := range map[string]map[string]any{
		"pr/comment":   {"repo": "example/web", "number": 175, "body": "x"},
		"pr/ready":     {"repo": "example/web", "number": 175},
		"pr/reviewers": {"repo": "acme/api", "number": 188, "add": []string{"alice"}},
		"pr/edit":      {"repo": "acme/web", "number": 255, "title": "Export links"},
		"run/rerun":    {"repo": "example/api", "run": 7},
		"pr/review":    {"repo": "acme/api", "number": 188, "event": "approve"},
	} {
		rec, calls := ticketEnvGithubWrite(e, t, log, route, body)
		if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusServiceUnavailable || got["error"] != github.ErrGitHubOff.Error() || len(calls) != 0 ||
			ticketEnvLastSaid(e, t, agentScopeBoard) != "failed: "+github.ErrGitHubOff.Error() {
			t.Errorf("%s: %d %s, gh calls %d, the outcome %q", route, rec.Code, rec.Body, len(calls), ticketEnvLastSaid(e, t, agentScopeBoard))
		}
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/github/target?repo=example/api", nil); rec.Code != http.StatusServiceUnavailable ||
		!strings.Contains(rec.Body.String(), github.ErrGitHubOff.Error()) {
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
	e, log := github.NewGitHubWriteEnv(t)
	ticket := filepath.Join(e.Spaces, "T-1") // web's worktree of example/web, and api, of no worktree, whose clone is example/api
	recorded := filepath.Join(e.Spaces, "T-9")
	project := filepath.Join(e.O.SrcDir, "infra") // a project of no ledger entry, a clone of example/infra
	apply := func(card testkit.WriteCard, route string, body map[string]any) (*httptest.ResponseRecorder, []testkit.StandInCall) {
		before := len(testkit.StandInCalls(t, log))
		rec := e.ApplyCard(t, "/api/github/"+route, card, body)
		return rec, testkit.StandInCalls(t, log)[before:]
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
		{"gone", filepath.Join(e.Spaces, "T-404"), "example/web", false},
	} {
		card := ticketEnvNewCardIn(e, t, c.scope, c.root, "")
		rec, calls := apply(card, "pr/comment", comment(c.repo))
		said := ticketEnvOutcomeOf(e, t, card)
		if c.ok {
			if rec.Code != http.StatusOK || len(calls) != 1 || said.OK == nil || !*said.OK {
				t.Errorf("%s's card to %s: %d %s, gh calls %q, outcome %+v", c.scope, c.repo, rec.Code, rec.Body, testkit.ArgsOf(calls), said)
			}
			if rec, _ := apply(card, "pr/comment", comment(c.repo)); rec.Code != http.StatusConflict {
				t.Errorf("%s's card to %s applied again: %d %s", c.scope, c.repo, rec.Code, rec.Body)
			}
			continue
		}
		want := "From a workspace's Agent tab, Workbench only writes to that workspace's repos: those of the pull requests its ticket's ledger entry records and of the clones it works in; " + c.repo + " is neither"
		if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != want || len(calls) != 0 || said.Text != want {
			t.Errorf("%s's card to %s: %d %s, gh calls %q, outcome %q", c.scope, c.repo, rec.Code, rec.Body, testkit.ArgsOf(calls), said.Text)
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
		{"repo=example/infra&conv=" + board.Conv, true},
		{"repo=example/infra&conv=" + ws.Conv, false},
		{"repo=example/web&conv=" + ws.Conv, true},
		{"repo=acme/api&conv=" + ws.Conv, false},
	} {
		rec := testkit.Call(t, e.Mux, "GET", "/api/github/target?"+c.query, nil)
		if got := testkit.Decode[github.GHTargetView](t, rec); rec.Code != http.StatusOK || got.Known != c.known {
			t.Errorf("target %s: %d %s, want known %v", c.query, rec.Code, rec.Body, c.known)
		}
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/github/target?repo=example/web&conv="+textx.NewUUID(), nil); rec.Code != http.StatusNotFound {
		t.Errorf("a target of a conversation not kept: %d %s", rec.Code, rec.Body)
	}
}
