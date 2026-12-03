//go:build darwin || linux

package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// Moving a ticket to in-review takes its issue to the workflow's review status from what Jira says of
// it then: forward along the path a transition at a time, never past the review status nor back; one
// there, or past it, is left as it is, saying so; one Jira refuses or offers no way forward from fails
// the step.
func TestJiraToReviewStatus(t *testing.T) {
	e, twgLog := newFlowEnv(t, exampleFlow)
	const key = "PROJ-1003"
	for _, c := range []struct {
		from, want, output string
		ids                []string
	}{
		{"To Do", "In Review", key + ": To Do → In Progress → In Review", []string{"10", "20"}},
		{"In Progress", "In Review", key + ": In Progress → In Review", []string{"20"}},
		{"In Review", "In Review", key + " is In Review in Jira already; left as it is", nil},
		{"Ready to Ship", "Ready to Ship", key + " is Ready to Ship in Jira, past In Review; left as it is", nil},
		{"Released", "Released", key + " is Released in Jira, past In Review; left as it is", nil},
		{"Done", "Done", key + " is Done in Jira, past In Review; left as it is", nil},
	} {
		e.inJira(t, key, c.from)
		before := len(invocations(t, twgLog))
		step := jiraOpsOf(e.srv).toReviewStatus(context.Background(), key)
		calls := joined(invocations(t, twgLog)[before:])
		if !step.ok() || step.Output != c.output || e.jiraStatus(t, key) != c.want || !slices.Equal(calls, walkOf(key, c.ids...)) {
			t.Errorf("from %s: %+v, Jira has it %s, twg calls %q", c.from, step, e.jiraStatus(t, key), calls)
		}
		if slices.ContainsFunc(calls, exampleFlow.movesBack(key)) {
			t.Errorf("from %s it went back: %q", c.from, calls)
		}
	}

	e.inJira(t, key, "In Progress")
	writeFile(t, filepath.Join(e.root, "fail-move"), "")
	if step := jiraOpsOf(e.srv).toReviewStatus(context.Background(), key); step.ok() || !strings.Contains(step.Output, "The transition is not valid for the issue.") ||
		e.jiraStatus(t, key) != "In Progress" {
		t.Errorf("Jira refusing: %+v", step)
	}
	if err := os.Remove(filepath.Join(e.root, "fail-move")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.root, "no-review"), "")
	if step := jiraOpsOf(e.srv).toReviewStatus(context.Background(), key); step.ok() ||
		step.Output != "no transition toward In Review from In Progress (it offers Won't Do, To Do)" || e.jiraStatus(t, key) != "In Progress" {
		t.Errorf("no way forward: %+v", step)
	}
}

// pickToward never goes past its goal: toward the review status, the merged status is not taken even
// where it is the furthest a status offers.
func TestPickTowardTheReviewStatus(t *testing.T) {
	w := exampleFlow.workflow()
	list := []twgTransition{{ID: "90", Name: "Won't Do"}, {ID: "70", Name: "In Progress"}, {ID: "30", Name: "Ready to Ship"}}
	if got, ok := pickToward(w, list, "To Do", w.review); !ok || got.ID != "70" {
		t.Errorf("from To Do: %+v %v", got, ok)
	}
	if got, ok := pickToward(w, list, "In Progress", w.review); ok {
		t.Errorf("from In Progress, only past In Review on offer: %+v", got)
	}
	if got, ok := pickToward(w, list, "In Progress", w.merged); !ok || got.ID != "30" {
		t.Errorf("toward Ready to Ship: %+v %v", got, ok)
	}
}

// Moving a Jira ticket to in-review, the review status's lane, takes its issue to the review status
// first, as a move to the merged lane takes it to the merged status: one past it is left as it is,
// and when Jira cannot the ticket stays where it was (502), until moved anyway leaving Jira as it is,
// which the review notes keep. A no-ticket item and a move to pr-open, the draft PRs of a commit, move
// nothing in Jira.
func TestTicketsStatusInReview(t *testing.T) {
	f := exampleFlow
	e, twgLog := newMergeEnv(t)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	for key, jira := range map[string]string{"PROJ-1003": f.progress, "PROJ-1031": f.merged, "PROJ-1034": "Blocked", "PROJ-12": f.progress} {
		e.mergeEntry(t, key, statusPROpen, jira, checked)
		e.inJira(t, key, jira)
	}
	writeFile(t, filepath.Join(e.tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "status": "pr-open"}`)
	move := func(body map[string]any) (int, mergeAnswer, []string) {
		t.Helper()
		before := len(invocations(t, twgLog))
		rec := call(t, e.mux, "POST", "/api/tickets/status", body)
		return rec.Code, decode[mergeAnswer](t, rec), joined(invocations(t, twgLog)[before:])
	}

	code, got, calls := move(map[string]any{"key": "PROJ-1003", "status": statusInReview})
	if code != http.StatusOK || !got.OK || got.Jira == nil || got.Jira.Output != "PROJ-1003: "+f.progress+" → "+f.review ||
		!slices.Equal(calls, walkOf("PROJ-1003", f.ids.review)) || e.jiraStatus(t, "PROJ-1003") != f.review {
		t.Errorf("in review: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}
	if n := ticketOpsOf(e.srv).reviews.note("PROJ-1003"); !n.Reached {
		t.Errorf("PROJ-1003's review note %+v", n)
	}

	code, got, calls = move(map[string]any{"key": "PROJ-1031", "status": statusInReview})
	if code != http.StatusOK || !got.OK || got.Jira == nil || got.Jira.Output != "PROJ-1031 is "+f.merged+" in Jira, past "+f.review+"; left as it is" ||
		!slices.Equal(calls, walkOf("PROJ-1031")) {
		t.Errorf("past the review status: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}

	code, got, calls = move(map[string]any{"key": "PROJ-1034", "status": statusInReview})
	if code != http.StatusBadGateway || got.Jira == nil || got.Jira.ExitCode != 1 ||
		got.Error != "could not move PROJ-1034 to "+f.review+": PROJ-1034 is Blocked in Jira, not on the way to "+f.review+"; the ticket was not moved" ||
		!slices.Equal(calls, walkOf("PROJ-1034")) {
		t.Errorf("Jira refused: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["PROJ-1034"].Status != statusPROpen {
		t.Errorf("the ticket moved: %s", tickets["PROJ-1034"].Status)
	}

	for _, body := range []map[string]any{
		{"key": "PROJ-1034", "status": statusInReview, "leaveJira": true},
		{"key": "nt-fix-login", "status": statusInReview},
		{"key": "PROJ-12", "status": statusAwaitingReview},
		{"key": "PROJ-12", "status": statusPROpen},
	} {
		if code, got, calls := move(body); code != http.StatusOK || !got.OK || got.Jira != nil || len(calls) != 0 {
			t.Errorf("%v: %d %+v, twg calls %q", body, code, got, calls)
		}
	}
	if n := ticketOpsOf(e.srv).reviews.note("PROJ-1034"); !n.Leave {
		t.Errorf("PROJ-1034's review note %+v", n)
	}
	want := []string{"set PROJ-1003 status in-review", "set PROJ-1031 status in-review", "set PROJ-1034 status in-review", "set nt-fix-login status in-review",
		"set PROJ-12 status awaiting-review", "set PROJ-12 status pr-open"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// reviewEntry writes a ledger entry of a ticket in status whose repos record prs, open, with jira_sync
// reading its issue in jiraStatus.
func (e *ticketEnv) reviewEntry(t *testing.T, key, status, jiraStatus string, prs ...string) {
	t.Helper()
	var repos []string
	for i, pr := range prs {
		repos = append(repos, fmt.Sprintf(`"repo%d": {"branch": "me/%s", "worktree": "", "pr": %q, "commit": "", "state": "OPEN", "ci": "green", "merged_at": null}`, i, key, pr))
	}
	writeFile(t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Ship it", "status": %q, "completed": null, "repos": {%s}, "sessions": {}, `+
		`"jira_sync": {"status": %q, "category": "indeterminate", "summary": "Ship it", "checked": "2026-10-20T10:00:00Z"}}`, key, status, strings.Join(repos, ", "), jiraStatus))
}

// Ready for review follows the pull request's ticket: once none of its open PRs is a draft any more,
// the ticket moves to in-review at once and its issue walks forward to the review status, the words
// saying what Jira did; a ticket with another draft moves nothing yet; an issue past the review status
// is left as it is; Jira refusing leaves the ticket in review, the words saying why, and the refresh
// tries again; a no-ticket item moves on the board alone, and a PR no ticket records moves nothing.
func TestReadyTicket(t *testing.T) {
	e, twgLog := newFlowEnv(t, exampleFlow)
	pr := func(repo string, n int) string { return fmt.Sprintf("https://github.com/example/%s/pull/%d", repo, n) }
	row := func(url string, draft bool) prStatus {
		r := prRowOf(url)
		r.State, r.Draft, r.FetchedAt = "OPEN", draft, rfc3339(time.Now())
		return r
	}
	e.reviewEntry(t, "PROJ-1003", statusPROpen, "In Progress", pr("worker", 5))
	e.inJira(t, "PROJ-1003", "In Progress")
	e.reviewEntry(t, "PROJ-1004", statusPROpen, "In Progress", pr("worker", 7), pr("api", 8))
	e.inJira(t, "PROJ-1004", "In Progress")
	ticketEnvKeepRow(e, row(pr("api", 8), true))
	e.reviewEntry(t, "PROJ-1031", statusPROpen, "Ready to Ship", pr("worker", 9))
	e.inJira(t, "PROJ-1031", "Ready to Ship")
	e.reviewEntry(t, "PROJ-1034", statusPROpen, "Blocked", pr("worker", 10))
	e.inJira(t, "PROJ-1034", "Blocked")
	e.reviewEntry(t, "nt-fix-login", statusPROpen, "", pr("worker", 11))
	ready := func(url string) (*readyMove, []string) {
		t.Helper()
		before := len(invocations(t, twgLog))
		m := prOpsOf(e.srv).readyTicket(context.Background(), url)
		return m, joined(invocations(t, twgLog)[before:])
	}

	m, calls := ready(pr("worker", 5))
	if m == nil || m.Status != statusInReview || m.Jira == nil || !m.Jira.ok() || m.Text != " · Jira: In Progress → In Review" ||
		!slices.Equal(calls, walkOf("PROJ-1003", "20")) || !ticketOpsOf(e.srv).reviews.note("PROJ-1003").Reached {
		t.Errorf("one PR: %+v, twg calls %q", m, calls)
	}

	m, calls = ready(pr("worker", 7))
	if m == nil || m.Status != statusPROpen || m.Jira != nil || !slices.Equal(m.Drafts, []string{"example/api#8"}) ||
		m.Text != " · PROJ-1004 waits for example/api#8, still a draft, before Jira moves" || len(calls) != 0 {
		t.Errorf("another PR still a draft: %+v, twg calls %q", m, calls)
	}
	ticketEnvKeepRow(e, row(pr("worker", 7), false))
	ticketEnvKeepRow(e, row(pr("api", 8), false))
	if m, calls = ready(pr("api", 8)); m == nil || m.Status != statusInReview || m.Text != " · Jira: In Progress → In Review" ||
		!slices.Equal(calls, walkOf("PROJ-1004", "20")) {
		t.Errorf("the other PR ready too: %+v, twg calls %q", m, calls)
	}

	m, calls = ready(pr("worker", 9))
	if m == nil || m.Status != statusInReview || m.Text != " · Jira: PROJ-1031 is Ready to Ship in Jira, past In Review; left as it is" ||
		!slices.Equal(calls, walkOf("PROJ-1031")) || e.jiraStatus(t, "PROJ-1031") != "Ready to Ship" {
		t.Errorf("past In Review: %+v, twg calls %q", m, calls)
	}

	m, _ = ready(pr("worker", 10))
	if m == nil || m.Status != statusInReview || m.Jira == nil || m.Jira.ok() ||
		m.Text != " · Jira could not move PROJ-1034 to In Review: PROJ-1034 is Blocked in Jira, not on the way to In Review" ||
		ticketOpsOf(e.srv).reviews.note("PROJ-1034").Tries != 1 {
		t.Errorf("Jira refusing: %+v, note %+v", m, ticketOpsOf(e.srv).reviews.note("PROJ-1034"))
	}

	if m, calls = ready(pr("worker", 11)); m == nil || m.Status != statusInReview || m.Jira != nil || m.Text != "" || len(calls) != 0 {
		t.Errorf("a no-ticket item: %+v, twg calls %q", m, calls)
	}
	if m, calls = ready(pr("worker", 99)); m != nil || len(calls) != 0 {
		t.Errorf("a PR no ticket records: %+v, twg calls %q", m, calls)
	}
	want := []string{"set PROJ-1003 status in-review", "set PROJ-1004 status in-review", "set PROJ-1031 status in-review", "set PROJ-1034 status in-review",
		"set nt-fix-login status in-review"}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Ready for review of a ticket in review that the user moved there leaving Jira as it is leaves Jira
// so: no twg call at all.
func TestReadyTicketLeavesJiraAsChosen(t *testing.T) {
	e, twgLog := newFlowEnv(t, exampleFlow)
	url := "https://github.com/example/worker/pull/5"
	e.reviewEntry(t, "PROJ-1003", statusInReview, "In Progress", url)
	e.inJira(t, "PROJ-1003", "In Progress")
	ticketOpsOf(e.srv).reviews.leave("PROJ-1003")
	m := prOpsOf(e.srv).readyTicket(context.Background(), url)
	if m == nil || !m.Leave || m.Jira != nil || m.Text != " · Jira left as it is, as you chose" || len(invocations(t, twgLog)) != 0 ||
		e.jiraStatus(t, "PROJ-1003") != "In Progress" || !ticketOpsOf(e.srv).reviews.note("PROJ-1003").Leave {
		t.Errorf("ready: %+v, twg calls %q", m, joined(invocations(t, twgLog)))
	}
}

// A workflow of no review status leaves Jira out of Ready for review: the ticket moves to in-review on
// the board alone, no twg call made and no review note kept, and no ticket is a candidate of the
// refresh's review leg. Without a ticket tool, Ready for review moves no ticket at all.
func TestReadyTicketWithoutAReviewStatus(t *testing.T) {
	e, twgLog := newFlowEnv(t, exampleFlow)
	e.srv.cfg.JiraWorkflow.ReviewStatus = ""
	url := "https://github.com/example/worker/pull/5"
	e.reviewEntry(t, "PROJ-1003", statusPROpen, "In Progress", url)
	e.inJira(t, "PROJ-1003", "In Progress")
	m := prOpsOf(e.srv).readyTicket(context.Background(), url)
	if m == nil || m.Status != statusInReview || m.Jira != nil || m.Text != "" || len(invocations(t, twgLog)) != 0 ||
		ticketOpsOf(e.srv).reviews.note("PROJ-1003") != (mergeNote{}) {
		t.Errorf("ready: %+v, twg calls %q, note %+v", m, joined(invocations(t, twgLog)), ticketOpsOf(e.srv).reviews.note("PROJ-1003"))
	}
	inReview := ledgerTicket{Key: "PROJ-1003", Status: statusInReview, JiraSync: &jiraSync{Status: "In Progress", Category: categoryInProgress}}
	if e.srv.cfg.jiraWorkflow().reviewCandidate(inReview, true, mergeNote{}) {
		t.Error("a review candidate without a review status")
	}
	if !exampleFlow.workflow().reviewCandidate(inReview, true, mergeNote{}) {
		t.Error("no review candidate with one")
	}

	e.srv.cfg.TicketCLI, e.srv.cfg.builtin = "", &settingDefaults{}
	if m := prOpsOf(e.srv).readyTicket(context.Background(), url); m != nil {
		t.Errorf("without a ticket tool: %+v", m)
	}
	if calls := joined(invocations(t, e.cliLog)); !slices.Equal(calls, []string{"set PROJ-1003 status in-review"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A refresh walks to the review status the issue of a ticket its ticket tool's board --refresh moved
// to in-review, its PRs marked ready on GitHub directly, and retries one whose try failed, as it walks
// merged tickets to the merged status; it leaves alone the ticket the user moved leaving Jira as it
// is, one in review since before, an issue there or past it, and a no-ticket item, and never walks one
// again once Jira had it there.
func TestRefreshMovesNewlyInReviewIssuesToTheReviewStatus(t *testing.T) {
	f := exampleFlow
	e, twgLog := newJiraMergeEnv(t)
	e.srv.cfg.JiraWorkflow = f.config()
	for key, jira := range map[string]string{"PROJ-1003": f.progress, "PROJ-1031": f.merged} {
		e.ticket(t, key, statusPROpen, jira, categoryInProgress)
		e.inJira(t, key, jira)
	}
	for _, key := range []string{"PROJ-1004", "PROJ-1005", "PROJ-1007"} {
		e.ticket(t, key, statusInReview, f.progress, categoryInProgress)
		e.inJira(t, key, f.progress)
	}
	e.ticket(t, "nt-fix-login", statusPROpen, "", "")
	ticketOpsOf(e.srv).reviews.leave("PROJ-1004")
	ticketOpsOf(e.srv).reviews.failed("PROJ-1005", "twg: the token expired")
	for _, key := range []string{"PROJ-1003", "PROJ-1031", "nt-fix-login"} {
		writeFile(t, filepath.Join(e.tickets, ".review-"+key), "")
	}

	got := ticketEnvRefresh(e, t)
	want := []mergedIssue{
		{Key: "PROJ-1003", Goal: f.review, Statuses: []string{f.progress, f.review}, Output: "PROJ-1003: " + f.progress + " → " + f.review},
		{Key: "PROJ-1005", Goal: f.review, Statuses: []string{f.progress, f.review}, Output: "PROJ-1005: " + f.progress + " → " + f.review},
	}
	if !got.OK || !reflect.DeepEqual(got.Jira, want) || len(got.Warnings) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if calls := walkCalls(t, twgLog); !slices.Equal(calls, append(walkOf("PROJ-1003", f.ids.review), walkOf("PROJ-1005", f.ids.review)...)) {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	for key, want := range map[string]string{"PROJ-1003": f.review, "PROJ-1005": f.review, "PROJ-1004": f.progress, "PROJ-1007": f.progress,
		"PROJ-1031": f.merged} {
		if status := e.jiraStatus(t, key); status != want {
			t.Errorf("Jira has %s %s", key, status)
		}
	}
	notes := ticketOpsOf(e.srv).reviews.all()
	if !notes["PROJ-1003"].Reached || !notes["PROJ-1005"].Reached || !notes["PROJ-1004"].Leave || !notes["PROJ-1031"].Reached {
		t.Errorf("review notes %+v", notes)
	}

	for _, key := range []string{"PROJ-1003", "PROJ-1031", "nt-fix-login"} {
		if err := os.Remove(filepath.Join(e.tickets, ".review-"+key)); err != nil {
			t.Fatal(err)
		}
	}
	e.inJira(t, "PROJ-1003", f.progress)
	before := len(walkCalls(t, twgLog))
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 || len(walkCalls(t, twgLog)) != before {
		t.Errorf("a later refresh: %+v, twg calls %q", got, walkCalls(t, twgLog)[before:])
	}
}
