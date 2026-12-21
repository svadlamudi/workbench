//go:build darwin || linux

package tickets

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

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	jirapkg "github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// Moving a ticket to in-review takes its issue to the workflow's review status from what Jira says of
// it then: forward along the path a transition at a time, never past the review status nor back; one
// there, or past it, is left as it is, saying so; one Jira refuses or offers no way forward from fails
// the step.
func TestJiraToReviewStatus(t *testing.T) {
	t.Parallel()
	e, twgLog := jirapkg.NewFlowEnv(t, config.ExampleFlow)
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
		e.InJira(t, key, c.from)
		before := len(testkit.Invocations(t, twgLog))
		step := jirapkg.JiraOpsOf(e.Srv).ToReviewStatus(context.Background(), key)
		calls := testkit.Joined(testkit.Invocations(t, twgLog)[before:])
		if !step.OK() || step.Output != c.output || e.JiraStatus(t, key) != c.want || !slices.Equal(calls, jirapkg.WalkOf(key, c.ids...)) {
			t.Errorf("from %s: %+v, Jira has it %s, twg calls %q", c.from, step, e.JiraStatus(t, key), calls)
		}
		if slices.ContainsFunc(calls, config.ExampleFlow.MovesBack(key)) {
			t.Errorf("from %s it went back: %q", c.from, calls)
		}
	}

	e.InJira(t, key, "In Progress")
	testkit.WriteFile(t, filepath.Join(e.Root, "fail-move"), "")
	if step := jirapkg.JiraOpsOf(e.Srv).ToReviewStatus(context.Background(), key); step.OK() || !strings.Contains(step.Output, "The transition is not valid for the issue.") ||
		e.JiraStatus(t, key) != "In Progress" {
		t.Errorf("Jira refusing: %+v", step)
	}
	if err := os.Remove(filepath.Join(e.Root, "fail-move")); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.Root, "no-review"), "")
	if step := jirapkg.JiraOpsOf(e.Srv).ToReviewStatus(context.Background(), key); step.OK() ||
		step.Output != "no transition toward In Review from In Progress (it offers Won't Do, To Do)" || e.JiraStatus(t, key) != "In Progress" {
		t.Errorf("no way forward: %+v", step)
	}
}

// PickToward never goes past its goal: toward the review status, the merged status is not taken even
// where it is the furthest a status offers.
func TestPickTowardTheReviewStatus(t *testing.T) {
	t.Parallel()
	w := config.ExampleFlow.Workflow()
	list := []jirapkg.TwgTransition{{ID: "90", Name: "Won't Do"}, {ID: "70", Name: "In Progress"}, {ID: "30", Name: "Ready to Ship"}}
	if got, ok := jirapkg.PickToward(w, list, "To Do", w.Review); !ok || got.ID != "70" {
		t.Errorf("from To Do: %+v %v", got, ok)
	}
	if got, ok := jirapkg.PickToward(w, list, "In Progress", w.Review); ok {
		t.Errorf("from In Progress, only past In Review on offer: %+v", got)
	}
	if got, ok := jirapkg.PickToward(w, list, "In Progress", w.Merged); !ok || got.ID != "30" {
		t.Errorf("toward Ready to Ship: %+v %v", got, ok)
	}
}

// Moving a Jira ticket to in-review, the review status's lane, takes its issue to the review status
// first, as a move to the merged lane takes it to the merged status: one past it is left as it is,
// and when Jira cannot the ticket stays where it was (502), until moved anyway leaving Jira as it is,
// which the review notes keep. A no-ticket item and a move to pr-open, the draft PRs of a commit, move
// nothing in Jira.
func TestTicketsStatusInReview(t *testing.T) {
	t.Parallel()
	f := config.ExampleFlow
	e, twgLog := newMergeEnv(t)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	for key, jira := range map[string]string{"PROJ-1003": f.Progress, "PROJ-1031": f.Merged, "PROJ-1034": "Blocked", "PROJ-12": f.Progress} {
		e.MergeEntry(t, key, keys.StatusPROpen, jira, checked)
		e.InJira(t, key, jira)
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "status": "pr-open"}`)
	move := func(body map[string]any) (int, mergeAnswer, []string) {
		t.Helper()
		before := len(testkit.Invocations(t, twgLog))
		rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", body)
		return rec.Code, testkit.Decode[mergeAnswer](t, rec), testkit.Joined(testkit.Invocations(t, twgLog)[before:])
	}

	code, got, calls := move(map[string]any{"key": "PROJ-1003", "status": keys.StatusInReview})
	if code != http.StatusOK || !got.OK || got.Jira == nil || got.Jira.Output != "PROJ-1003: "+f.Progress+" → "+f.Review ||
		!slices.Equal(calls, jirapkg.WalkOf("PROJ-1003", f.Ids.Review)) || e.JiraStatus(t, "PROJ-1003") != f.Review {
		t.Errorf("in review: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}
	if n := TicketOpsOf(e.Srv).reviews.Note("PROJ-1003"); !n.Reached {
		t.Errorf("PROJ-1003's review note %+v", n)
	}

	code, got, calls = move(map[string]any{"key": "PROJ-1031", "status": keys.StatusInReview})
	if code != http.StatusOK || !got.OK || got.Jira == nil || got.Jira.Output != "PROJ-1031 is "+f.Merged+" in Jira, past "+f.Review+"; left as it is" ||
		!slices.Equal(calls, jirapkg.WalkOf("PROJ-1031")) {
		t.Errorf("past the review status: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}

	code, got, calls = move(map[string]any{"key": "PROJ-1034", "status": keys.StatusInReview})
	if code != http.StatusBadGateway || got.Jira == nil || got.Jira.ExitCode != 1 ||
		got.Error != "could not move PROJ-1034 to "+f.Review+": PROJ-1034 is Blocked in Jira, not on the way to "+f.Review+"; the ticket was not moved" ||
		!slices.Equal(calls, jirapkg.WalkOf("PROJ-1034")) {
		t.Errorf("Jira refused: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["PROJ-1034"].Status != keys.StatusPROpen {
		t.Errorf("the ticket moved: %s", tickets["PROJ-1034"].Status)
	}

	for _, body := range []map[string]any{
		{"key": "PROJ-1034", "status": keys.StatusInReview, "leaveJira": true},
		{"key": "nt-fix-login", "status": keys.StatusInReview},
		{"key": "PROJ-12", "status": keys.StatusAwaitingReview},
		{"key": "PROJ-12", "status": keys.StatusPROpen},
	} {
		if code, got, calls := move(body); code != http.StatusOK || !got.OK || got.Jira != nil || len(calls) != 0 {
			t.Errorf("%v: %d %+v, twg calls %q", body, code, got, calls)
		}
	}
	if n := TicketOpsOf(e.Srv).reviews.Note("PROJ-1034"); !n.Leave {
		t.Errorf("PROJ-1034's review note %+v", n)
	}
	want := []string{"set PROJ-1003 status in-review", "set PROJ-1031 status in-review", "set PROJ-1034 status in-review", "set nt-fix-login status in-review",
		"set PROJ-12 status awaiting-review", "set PROJ-12 status pr-open"}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Ready for review follows the pull request's ticket: once none of its open PRs is a draft any more,
// the ticket moves to in-review at once and its issue walks forward to the review status, the words
// saying what Jira did; a ticket with another draft moves nothing yet; an issue past the review status
// is left as it is; Jira refusing leaves the ticket in review, the words saying why, and the refresh
// tries again; a no-ticket item moves on the board alone, and a PR no ticket records moves nothing.
func TestReadyTicket(t *testing.T) {
	t.Parallel()
	e, twgLog := jirapkg.NewFlowEnv(t, config.ExampleFlow)
	pr := func(repo string, n int) string { return fmt.Sprintf("https://github.com/example/%s/pull/%d", repo, n) }
	row := func(url string, draft bool) github.PRStatus {
		r := github.PRRowOf(url)
		r.State, r.Draft, r.FetchedAt = "OPEN", draft, timex.RFC3339(time.Now())
		return r
	}
	e.ReviewEntry(t, "PROJ-1003", keys.StatusPROpen, "In Progress", pr("worker", 5))
	e.InJira(t, "PROJ-1003", "In Progress")
	e.ReviewEntry(t, "PROJ-1004", keys.StatusPROpen, "In Progress", pr("worker", 7), pr("api", 8))
	e.InJira(t, "PROJ-1004", "In Progress")
	github.TicketEnvKeepRow(e, row(pr("api", 8), true))
	e.ReviewEntry(t, "PROJ-1031", keys.StatusPROpen, "Ready to Ship", pr("worker", 9))
	e.InJira(t, "PROJ-1031", "Ready to Ship")
	e.ReviewEntry(t, "PROJ-1034", keys.StatusPROpen, "Blocked", pr("worker", 10))
	e.InJira(t, "PROJ-1034", "Blocked")
	e.ReviewEntry(t, "nt-fix-login", keys.StatusPROpen, "", pr("worker", 11))
	ready := func(url string) (*github.ReadyMove, []string) {
		t.Helper()
		before := len(testkit.Invocations(t, twgLog))
		m := github.PROpsOf(e.Srv).ReadyTicket(context.Background(), url)
		return m, testkit.Joined(testkit.Invocations(t, twgLog)[before:])
	}

	m, calls := ready(pr("worker", 5))
	if m == nil || m.Status != keys.StatusInReview || m.Jira == nil || !m.Jira.OK() || m.Text != " · Jira: In Progress → In Review" ||
		!slices.Equal(calls, jirapkg.WalkOf("PROJ-1003", "20")) || !TicketOpsOf(e.Srv).reviews.Note("PROJ-1003").Reached {
		t.Errorf("one PR: %+v, twg calls %q", m, calls)
	}

	m, calls = ready(pr("worker", 7))
	if m == nil || m.Status != keys.StatusPROpen || m.Jira != nil || !slices.Equal(m.Drafts, []string{"example/api#8"}) ||
		m.Text != " · PROJ-1004 waits for example/api#8, still a draft, before Jira moves" || len(calls) != 0 {
		t.Errorf("another PR still a draft: %+v, twg calls %q", m, calls)
	}
	github.TicketEnvKeepRow(e, row(pr("worker", 7), false))
	github.TicketEnvKeepRow(e, row(pr("api", 8), false))
	if m, calls = ready(pr("api", 8)); m == nil || m.Status != keys.StatusInReview || m.Text != " · Jira: In Progress → In Review" ||
		!slices.Equal(calls, jirapkg.WalkOf("PROJ-1004", "20")) {
		t.Errorf("the other PR ready too: %+v, twg calls %q", m, calls)
	}

	m, calls = ready(pr("worker", 9))
	if m == nil || m.Status != keys.StatusInReview || m.Text != " · Jira: PROJ-1031 is Ready to Ship in Jira, past In Review; left as it is" ||
		!slices.Equal(calls, jirapkg.WalkOf("PROJ-1031")) || e.JiraStatus(t, "PROJ-1031") != "Ready to Ship" {
		t.Errorf("past In Review: %+v, twg calls %q", m, calls)
	}

	m, _ = ready(pr("worker", 10))
	if m == nil || m.Status != keys.StatusInReview || m.Jira == nil || m.Jira.OK() ||
		m.Text != " · Jira could not move PROJ-1034 to In Review: PROJ-1034 is Blocked in Jira, not on the way to In Review" ||
		TicketOpsOf(e.Srv).reviews.Note("PROJ-1034").Tries != 1 {
		t.Errorf("Jira refusing: %+v, note %+v", m, TicketOpsOf(e.Srv).reviews.Note("PROJ-1034"))
	}

	if m, calls = ready(pr("worker", 11)); m == nil || m.Status != keys.StatusInReview || m.Jira != nil || m.Text != "" || len(calls) != 0 {
		t.Errorf("a no-ticket item: %+v, twg calls %q", m, calls)
	}
	if m, calls = ready(pr("worker", 99)); m != nil || len(calls) != 0 {
		t.Errorf("a PR no ticket records: %+v, twg calls %q", m, calls)
	}
	want := []string{"set PROJ-1003 status in-review", "set PROJ-1004 status in-review", "set PROJ-1031 status in-review", "set PROJ-1034 status in-review",
		"set nt-fix-login status in-review"}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// Ready for review of a ticket in review that the user moved there leaving Jira as it is leaves Jira
// so: no twg call at all.
func TestReadyTicketLeavesJiraAsChosen(t *testing.T) {
	t.Parallel()
	e, twgLog := jirapkg.NewFlowEnv(t, config.ExampleFlow)
	url := "https://github.com/example/worker/pull/5"
	e.ReviewEntry(t, "PROJ-1003", keys.StatusInReview, "In Progress", url)
	e.InJira(t, "PROJ-1003", "In Progress")
	TicketOpsOf(e.Srv).reviews.Leave("PROJ-1003")
	m := github.PROpsOf(e.Srv).ReadyTicket(context.Background(), url)
	if m == nil || !m.Leave || m.Jira != nil || m.Text != " · Jira left as it is, as you chose" || len(testkit.Invocations(t, twgLog)) != 0 ||
		e.JiraStatus(t, "PROJ-1003") != "In Progress" || !TicketOpsOf(e.Srv).reviews.Note("PROJ-1003").Leave {
		t.Errorf("ready: %+v, twg calls %q", m, testkit.Joined(testkit.Invocations(t, twgLog)))
	}
}

// A workflow of no review status leaves Jira out of Ready for review: the ticket moves to in-review on
// the board alone, no twg call made and no review note kept, and no ticket is a candidate of the
// refresh's review leg. Without a ticket tool, Ready for review moves no ticket at all.
func TestReadyTicketWithoutAReviewStatus(t *testing.T) {
	t.Parallel()
	e, twgLog := jirapkg.NewFlowEnv(t, config.ExampleFlow)
	e.Srv.Cfg.JiraWorkflow.ReviewStatus = ""
	url := "https://github.com/example/worker/pull/5"
	e.ReviewEntry(t, "PROJ-1003", keys.StatusPROpen, "In Progress", url)
	e.InJira(t, "PROJ-1003", "In Progress")
	m := github.PROpsOf(e.Srv).ReadyTicket(context.Background(), url)
	if m == nil || m.Status != keys.StatusInReview || m.Jira != nil || m.Text != "" || len(testkit.Invocations(t, twgLog)) != 0 ||
		TicketOpsOf(e.Srv).reviews.Note("PROJ-1003") != (config.MergeNote{}) {
		t.Errorf("ready: %+v, twg calls %q, note %+v", m, testkit.Joined(testkit.Invocations(t, twgLog)), TicketOpsOf(e.Srv).reviews.Note("PROJ-1003"))
	}
	inReview := ledger.LedgerTicket{Key: "PROJ-1003", Status: keys.StatusInReview, JiraSync: &ledger.JiraSync{Status: "In Progress", Category: jirapkg.CategoryInProgress}}
	if e.Srv.Cfg.EffectiveJiraWorkflow().ReviewCandidate(inReview, true, config.MergeNote{}) {
		t.Error("a review candidate without a review status")
	}
	if !config.ExampleFlow.Workflow().ReviewCandidate(inReview, true, config.MergeNote{}) {
		t.Error("no review candidate with one")
	}

	terminal.SetConfig(t, e.Srv, func(c *config.Config) { c.TicketCLI, c.Builtin = "", &config.SettingDefaults{} })
	if m := github.PROpsOf(e.Srv).ReadyTicket(context.Background(), url); m != nil {
		t.Errorf("without a ticket tool: %+v", m)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"set PROJ-1003 status in-review"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// A refresh walks to the review status the issue of a ticket its ticket tool's board --refresh moved
// to in-review, its PRs marked ready on GitHub directly, and retries one whose try failed, as it walks
// merged tickets to the merged status; it leaves alone the ticket the user moved leaving Jira as it
// is, one in review since before, an issue there or past it, and a no-ticket item, and never walks one
// again once Jira had it there.
func TestRefreshMovesNewlyInReviewIssuesToTheReviewStatus(t *testing.T) {
	t.Parallel()
	f := config.ExampleFlow
	e, twgLog := NewJiraMergeEnv(t)
	e.Srv.Cfg.JiraWorkflow = f.Config()
	for key, jira := range map[string]string{"PROJ-1003": f.Progress, "PROJ-1031": f.Merged} {
		e.Ticket(t, key, keys.StatusPROpen, jira, jirapkg.CategoryInProgress)
		e.InJira(t, key, jira)
	}
	for _, key := range []string{"PROJ-1004", "PROJ-1005", "PROJ-1007"} {
		e.Ticket(t, key, keys.StatusInReview, f.Progress, jirapkg.CategoryInProgress)
		e.InJira(t, key, f.Progress)
	}
	e.Ticket(t, "nt-fix-login", keys.StatusPROpen, "", "")
	TicketOpsOf(e.Srv).reviews.Leave("PROJ-1004")
	TicketOpsOf(e.Srv).reviews.Failed("PROJ-1005", "twg: the token expired")
	for _, key := range []string{"PROJ-1003", "PROJ-1031", "nt-fix-login"} {
		testkit.WriteFile(t, filepath.Join(e.Tickets, ".review-"+key), "")
	}

	got := TicketEnvRefresh(e, t)
	want := []mergedIssue{
		{Key: "PROJ-1003", Goal: f.Review, Statuses: []string{f.Progress, f.Review}, Output: "PROJ-1003: " + f.Progress + " → " + f.Review},
		{Key: "PROJ-1005", Goal: f.Review, Statuses: []string{f.Progress, f.Review}, Output: "PROJ-1005: " + f.Progress + " → " + f.Review},
	}
	if !got.OK || !reflect.DeepEqual(got.Jira, want) || len(got.Warnings) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if calls := jirapkg.WalkCalls(t, twgLog); !slices.Equal(calls, append(jirapkg.WalkOf("PROJ-1003", f.Ids.Review), jirapkg.WalkOf("PROJ-1005", f.Ids.Review)...)) {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	for key, want := range map[string]string{"PROJ-1003": f.Review, "PROJ-1005": f.Review, "PROJ-1004": f.Progress, "PROJ-1007": f.Progress,
		"PROJ-1031": f.Merged} {
		if status := e.JiraStatus(t, key); status != want {
			t.Errorf("Jira has %s %s", key, status)
		}
	}
	notes := TicketOpsOf(e.Srv).reviews.All()
	if !notes["PROJ-1003"].Reached || !notes["PROJ-1005"].Reached || !notes["PROJ-1004"].Leave || !notes["PROJ-1031"].Reached {
		t.Errorf("review notes %+v", notes)
	}

	for _, key := range []string{"PROJ-1003", "PROJ-1031", "nt-fix-login"} {
		if err := os.Remove(filepath.Join(e.Tickets, ".review-"+key)); err != nil {
			t.Fatal(err)
		}
	}
	e.InJira(t, "PROJ-1003", f.Progress)
	before := len(jirapkg.WalkCalls(t, twgLog))
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 || len(jirapkg.WalkCalls(t, twgLog)) != before {
		t.Errorf("a later refresh: %+v, twg calls %q", got, jirapkg.WalkCalls(t, twgLog)[before:])
	}
}
