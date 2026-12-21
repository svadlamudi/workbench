//go:build darwin || linux

package tickets

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	jirapkg "github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/writes"
)

// newMergeEnv is a ticket env of the lanes' workflow, ExampleFlow (NewFlowEnv).
func newMergeEnv(t *testing.T) (e *jirapkg.TicketEnv, twgLog string) {
	t.Helper()
	return jirapkg.NewFlowEnv(t, config.ExampleFlow)
}

// mergeAnswer is POST /api/tickets/status's answer for a move to merged, either way.
type mergeAnswer struct {
	OK     bool
	Output string
	Key    string
	Error  string
	Jira   *writes.MergeStep
}

// Moving a Jira ticket to merged moves its issue to the merged status first, then runs the ticket
// tool's set; when Jira cannot, the ticket stays where it was and the answer, a 502, says why, unless
// leaveJira asked to leave Jira as it is. An nt- key, or another status, never runs twg, and while
// Jira is off (no twg) the move runs only the set.
func TestTicketsStatusMerged(t *testing.T) {
	t.Parallel()
	f := config.ExampleFlow
	e, twgLog := newMergeEnv(t)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	e.MergeEntry(t, "PROJ-1003", "in-review", f.Progress, checked)
	e.MergeEntry(t, "PROJ-1034", "in-review", "Blocked", checked)
	e.MergeEntry(t, "PROJ-12", "implementing", f.Progress, checked)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "status": "in-review"}`)
	e.InJira(t, "PROJ-1003", f.Progress)
	e.InJira(t, "PROJ-1034", "Blocked")
	move := func(body map[string]any) (int, mergeAnswer, []string) {
		t.Helper()
		before := len(testkit.Invocations(t, twgLog))
		rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", body)
		return rec.Code, testkit.Decode[mergeAnswer](t, rec), testkit.Joined(testkit.Invocations(t, twgLog)[before:])
	}

	code, got, calls := move(map[string]any{"key": "PROJ-1003", "status": "merged"})
	want := writes.MergeStep{CLIStep: writes.CLIStep{Cmd: "twg " + jirapkg.MergeRead("PROJ-1003"), Output: "PROJ-1003: " + f.Progress + " → " + f.Review + " → " + f.Merged},
		Statuses: []string{f.Progress, f.Review, f.Merged}}
	if code != http.StatusOK || !got.OK || got.Output != "PROJ-1003: status=merged" || got.Jira == nil || got.Jira.CLIStep != want.CLIStep ||
		!slices.Equal(got.Jira.Statuses, want.Statuses) {
		t.Errorf("merged: %d %+v, jira %+v", code, got, got.Jira)
	}
	if len(calls) != 8 {
		t.Errorf("twg calls: %q", calls)
	}
	if len(jirapkg.JiraOpsOf(e.Srv).Kick) != 1 {
		t.Error("no To Do fetch was asked for")
	}

	code, got, calls = move(map[string]any{"key": "PROJ-1034", "status": "merged"})
	if code != http.StatusBadGateway || got.Key != "PROJ-1034" || got.Jira == nil || got.Jira.ExitCode != 1 ||
		got.Error != "could not move PROJ-1034 to "+f.Merged+": PROJ-1034 is Blocked in Jira, not on the way to "+f.Merged+"; the ticket was not moved" ||
		got.Jira.Output != "PROJ-1034 is Blocked in Jira, not on the way to "+f.Merged || !slices.Equal(calls, []string{testkit.MergeList("PROJ-1034"), jirapkg.MergeRead("PROJ-1034")}) {
		t.Errorf("Jira refused: %d %+v, jira %+v, twg calls %q", code, got, got.Jira, calls)
	}
	if _, tickets := ticketEnvDashboard(e, t); tickets["PROJ-1034"].Status != "in-review" {
		t.Errorf("the ticket moved: %s", tickets["PROJ-1034"].Status)
	}

	// Moved anyway: Jira left as it is.
	for _, body := range []map[string]any{
		{"key": "PROJ-1034", "status": "merged", "leaveJira": true},
		{"key": "nt-fix-login", "status": "merged"},
		{"key": "PROJ-12", "status": "parked"},
	} {
		if code, got, calls := move(body); code != http.StatusOK || !got.OK || got.Jira != nil || len(calls) != 0 {
			t.Errorf("%v: %d %+v, twg calls %q", body, code, got, calls)
		}
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-12", "status": "merged", "leaveJira": "maybe"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad leaveJira: %d %s", rec.Code, rec.Body)
	}
	wantCLI := []string{"set PROJ-1003 status merged", "set PROJ-1034 status merged", "set nt-fix-login status merged", "set PROJ-12 status parked"}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls: %q", calls)
	}

	off := jirapkg.NewTicketEnv(t)
	off.Srv.Cfg.JiraWorkflow = f.Config()
	off.MergeEntry(t, "PROJ-1003", "in-review", f.Progress, checked)
	rec := testkit.Call(t, off.Mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1003", "status": "merged"})
	if got := testkit.Decode[mergeAnswer](t, rec); rec.Code != http.StatusOK || !got.OK || got.Jira != nil {
		t.Errorf("without twg: %d %s", rec.Code, rec.Body)
	}
	if calls := testkit.Joined(testkit.Invocations(t, off.CLILog)); !slices.Equal(calls, []string{"set PROJ-1003 status merged"}) {
		t.Errorf("without twg, the ticket tool ran %q", calls)
	}
}

// A move to the merged lane holds the CLI lock from before its walk in Jira until its ticket set, so
// that a move of the ticket asked meanwhile waits for it: one to another lane lands last, as it would
// have without Jira, and a second move to the merged lane finds the issue in the merged status rather
// than walking it alongside the first, which could take it back.
func TestTicketsStatusMergedInTurn(t *testing.T) {
	t.Parallel()
	f := config.ExampleFlow
	key := "PROJ-1003"
	walk := []string{testkit.MergeList(key), jirapkg.MergeRead(key), testkit.MergeMove(key, f.Ids.Review), testkit.MergeList(key), jirapkg.MergeRead(key), testkit.MergeMove(key, f.Ids.Merge), testkit.MergeList(key), jirapkg.MergeRead(key)}
	for _, c := range []struct {
		then   string   // the status of the move asked while the first walks
		cli    []string // the ticket calls, in order
		jira   string   // what the second move's answer says was done in Jira; "" for nothing
		twg    []string
		status string // the ledger's after both
	}{
		{keys.StatusParked, []string{"set PROJ-1003 status merged", "set PROJ-1003 status parked"}, "", walk, keys.StatusParked},
		{keys.StatusMerged, []string{"set PROJ-1003 status merged", "set PROJ-1003 status merged"}, key + " is " + f.Merged + " in Jira already; left as it is",
			append(slices.Clone(walk), testkit.MergeList(key), jirapkg.MergeRead(key)), keys.StatusMerged},
	} {
		t.Run("then "+c.then, func(t *testing.T) {
			e, twgLog := newMergeEnv(t)
			e.MergeEntry(t, key, "in-review", f.Progress, time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC))
			e.InJira(t, key, f.Progress)
			hold := filepath.Join(e.Root, "hold-list")
			testkit.WriteFile(t, hold, "")
			move := func(status string) <-chan *httptest.ResponseRecorder {
				answer := make(chan *httptest.ResponseRecorder, 1)
				go func() {
					answer <- testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": key, "status": status})
				}()
				return answer
			}
			first := move(keys.StatusMerged)
			if !testkit.Eventually(10*time.Second, func() bool {
				return slices.Contains(testkit.Joined(testkit.Invocations(t, twgLog)), testkit.MergeList(key))
			}) {
				t.Fatal("the walk never listed the transitions")
			}
			select {
			case e.O.CLI <- struct{}{}:
				<-e.O.CLI
				t.Error("the CLI lock is free while Jira walks")
			default:
			}
			second := move(c.then)
			if err := os.Remove(hold); err != nil {
				t.Fatal(err)
			}
			a, b := <-first, <-second
			if got := testkit.Decode[mergeAnswer](t, a); a.Code != http.StatusOK || !got.OK || got.Jira == nil ||
				!slices.Equal(got.Jira.Statuses, []string{f.Progress, f.Review, f.Merged}) {
				t.Errorf("the first move: %d %s", a.Code, a.Body)
			}
			if got := testkit.Decode[mergeAnswer](t, b); b.Code != http.StatusOK || !got.OK || (got.Jira == nil) != (c.jira == "") || got.Jira != nil && got.Jira.Output != c.jira {
				t.Errorf("the move to %s: %d %s", c.then, b.Code, b.Body)
			}
			if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, c.cli) {
				t.Errorf("ticket calls: %q, want %q", calls, c.cli)
			}
			if calls := testkit.Joined(testkit.Invocations(t, twgLog)); !slices.Equal(calls, c.twg) || slices.ContainsFunc(calls, f.MovesBack(key)) {
				t.Errorf("twg calls:\n%s\nwant:\n%s", strings.Join(calls, "\n"), strings.Join(c.twg, "\n"))
			}
			if _, tickets := ticketEnvDashboard(e, t); tickets[key].Status != c.status {
				t.Errorf("the ledger has it %s", tickets[key].Status)
			}
		})
	}
}

// The board shows the Jira status a move to the merged lane read at once, in place of the ledger's
// older one, so that a ticket moved to the merged lane does not show as out of step with Jira; once
// the ledger reads Jira after it, the ledger's shows again.
func TestDashboardShowsTheStatusAMoveRead(t *testing.T) {
	t.Parallel()
	f := config.ExampleFlow
	e, _ := newMergeEnv(t)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	moved := checked.Add(time.Hour)
	jirapkg.JiraOpsOf(e.Srv).Now = func() time.Time { return moved }
	for _, key := range []string{"PROJ-1003", "PROJ-1004"} {
		e.MergeEntry(t, key, "in-review", f.Progress, checked)
		e.InJira(t, key, f.Progress)
	}
	for _, body := range []map[string]any{{"key": "PROJ-1003", "status": "merged"}, {"key": "PROJ-1004", "status": "merged", "leaveJira": true}} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", body); rec.Code != http.StatusOK {
			t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
		}
	}
	_, tickets := ticketEnvDashboard(e, t)
	if got := tickets["PROJ-1003"]; got.Status != keys.StatusMerged || got.Jira == nil ||
		*got.Jira != (ledger.JiraSync{Status: f.Merged, Category: jirapkg.CategoryInProgress, Summary: "Ship it", Checked: timex.RFC3339(moved)}) ||
		got.Mismatch != "" || slices.Contains(got.Flags, "jira-mismatch") {
		t.Errorf("moved through Jira: %+v, jira %+v", got, got.Jira)
	}
	if got := tickets["PROJ-1004"]; got.Jira == nil || got.Jira.Status != f.Progress || got.Mismatch != "board merged, Jira still "+f.Progress {
		t.Errorf("moved leaving Jira as it is: %+v, jira %+v", got, got.Jira)
	}

	// The ticket tool's board --refresh reads Jira again.
	e.MergeEntry(t, "PROJ-1003", keys.StatusMerged, f.Staged, moved.Add(time.Minute))
	_, tickets = ticketEnvDashboard(e, t)
	if got := tickets["PROJ-1003"].Jira; got == nil || got.Status != f.Staged || got.Checked != timex.RFC3339(moved.Add(time.Minute)) {
		t.Errorf("after the ledger read Jira: %+v", got)
	}
	if got := tickets["PROJ-1003"]; got.Column != ledger.ColumnStaging || got.Mismatch != "" || slices.Contains(got.Flags, "jira-mismatch") {
		t.Errorf("on staging: column %q, mismatch %q, flags %v", got.Column, got.Mismatch, got.Flags)
	}
	jirapkg.JiraOpsOf(e.Srv).Mu.Lock()
	reads := len(jirapkg.JiraOpsOf(e.Srv).Reads)
	jirapkg.JiraOpsOf(e.Srv).Mu.Unlock()
	if reads != 0 {
		t.Errorf("%d reads kept", reads)
	}
}
