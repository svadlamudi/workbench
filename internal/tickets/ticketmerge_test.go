//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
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
	"github.com/svadlamudi/workbench/internal/journal"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// readyToShip is the example profile's merged status, the goal of the merge walks of these tests.
const readyToShip = "Ready to Ship"

// flowOn has a ticket env follow the example profile's Jira workflow: its twg plays it
// (StandInWorkflow), logging to twgLog, and its walks go its way.
func flowOn(t *testing.T, e *jirapkg.TicketEnv) (twgLog string) {
	t.Helper()
	twgLog = filepath.Join(e.Root, "twg.log")
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), config.StandInWorkflow, "@LOG@", twgLog, "@TMP@", e.Root)
	e.Srv.Cfg.TwgCLI, e.Srv.Cfg.JiraWorkflow = "twg", config.ExampleFlow.Config()
	jirapkg.JiraOpsOf(e.Srv).AutoFetch = false
	return twgLog
}

// mergeLines are the jira-merge lines of the env's journal, their times left out.
func ticketEnvMergeLines(e *jirapkg.TicketEnv, t *testing.T) []journal.JournalLine {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(e.Root, "cfg", journal.JournalDirName, "*.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var lines []journal.JournalLine
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for raw := range strings.SplitSeq(strings.TrimSpace(string(data)), "\n") {
			var l journal.JournalLine
			if err := json.Unmarshal([]byte(raw), &l); err != nil {
				t.Fatalf("journal line %q: %v", raw, err)
			}
			if l.Kind == journalKindJiraMerge {
				l.At = ""
				lines = append(lines, l)
			}
		}
	}
	return lines
}

// mergeLine is a jira-merge line, its time left out.
func mergeLine(key, from, to, text, why string) journal.JournalLine {
	return journal.JournalLine{Kind: journalKindJiraMerge, Key: journal.JournalStr(key), From: journal.JournalStr(from), To: to, Text: text, Error: why}
}

// The merge notes that Jira reached Ready to Ship, and that the user chose to leave Jira as it is,
// their times left out.
var reachedNote = config.MergeNote{Reached: true}

// A refresh whose `ticket board --refresh` moves a Jira ticket to merged takes its issue to Awaiting
// Deploy, walking it forward as a move to the Ready to Ship lane does, and says so on the
// refresh, in the journal and on the card, which shows the new status at once. The issues the
// ledger reads Ready to Ship, Released or Done already are left as they are, no twg
// call made, and so are the tickets not merged and the no-ticket items, which have no issue. The
// merged tickets' notes say that Jira reached Ready to Ship, the refresh leaving their issues to
// Jira from then on.
func TestRefreshMovesMergedIssuesToTheMergedStatus(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	for key, jira := range map[string]string{"PROJ-1003": "In Progress", "PROJ-1031": readyToShip, "PROJ-1032": "Released"} {
		e.Ticket(t, key, keyspkg.StatusInReview, jira, jirapkg.CategoryInProgress)
		e.InJira(t, key, jira)
	}
	e.Ticket(t, "PROJ-1033", keyspkg.StatusInReview, "Done", config.CategoryDone)
	e.InJira(t, "PROJ-1033", "Done")
	e.Ticket(t, "PROJ-12", keyspkg.StatusImplementing, "In Progress", jirapkg.CategoryInProgress)
	e.InJira(t, "PROJ-12", "In Progress")
	e.Ticket(t, "nt-fix-login", keyspkg.StatusInReview, "", "")
	defer e.MergesOnBoard(t, "PROJ-1003", "PROJ-1031", "PROJ-1032", "PROJ-1033", "nt-fix-login")()

	got := TicketEnvRefresh(e, t)
	output := "PROJ-1003: In Progress → In Review → Ready to Ship"
	want := []mergedIssue{{Key: "PROJ-1003", Goal: readyToShip, Statuses: []string{"In Progress", "In Review", readyToShip}, Output: output}}
	if !got.OK || !reflect.DeepEqual(got.Jira, want) || len(got.Warnings) != 0 || !slices.Equal(got.Closed, []string{"PROJ-1033"}) {
		t.Errorf("refresh = %+v", got)
	}
	if calls := jirapkg.WalkCalls(t, twgLog); !slices.Equal(calls, jirapkg.WalkOf("PROJ-1003", "20", "30")) {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	for key, want := range map[string]string{"PROJ-1003": readyToShip, "PROJ-1031": readyToShip, "PROJ-1032": "Released",
		"PROJ-1033": "Done", "PROJ-12": "In Progress"} {
		if status := e.JiraStatus(t, key); status != want {
			t.Errorf("Jira has %s %s", key, status)
		}
	}
	if lines := ticketEnvMergeLines(e, t); !reflect.DeepEqual(lines, []journal.JournalLine{mergeLine("PROJ-1003", "In Progress", readyToShip, output, "")}) {
		t.Errorf("journal %+v", lines)
	}
	_, tickets := ticketEnvDashboard(e, t)
	if tk := tickets["PROJ-1003"]; tk.Status != keyspkg.StatusMerged || tk.Jira == nil || tk.Jira.Status != readyToShip || tk.Mismatch != "" ||
		tk.JiraMerge == nil || tk.JiraMerge.MergeNote != (config.MergeNote{Reached: true, At: tk.JiraMerge.At}) || tk.JiraMerge.Retries {
		t.Errorf("PROJ-1003's card: %s, jira %+v, mismatch %q, note %+v", tk.Status, tk.Jira, tk.Mismatch, tk.JiraMerge)
	}
	notes := TicketEnvUntimedNotes(e)
	for key, want := range map[string]config.MergeNote{"PROJ-1003": reachedNote, "PROJ-1031": reachedNote, "PROJ-1032": reachedNote, "PROJ-12": {}, "nt-fix-login": {}} {
		if notes[key] != want {
			t.Errorf("%s's note %+v", key, notes[key])
		}
	}
}

// A merged ticket whose issue the ledger still reads on its way to Ready to Ship is tried again by
// the next refresh, which did not move it: one whose move failed, as here, or one merged while
// Workbench was down. A twg failure leaves the refresh OK, with a warning, and its card says the
// refresh tries again; once a try goes through, the note says Jira reached Ready to Ship.
func TestRefreshRetriesTheIssuesJiraLagsBehind(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	e.Ticket(t, "PROJ-1004", keyspkg.StatusMerged, "In Review", jirapkg.CategoryInProgress)
	e.InJira(t, "PROJ-1004", "In Review")
	failMove := filepath.Join(e.Root, "fail-move")
	testkit.WriteFile(t, failMove, "")

	got := TicketEnvRefresh(e, t)
	why := "twg jira workitem transition: The transition is not valid for the issue."
	if !got.OK || got.Error != "" || !reflect.DeepEqual(got.Jira, []mergedIssue{{Key: "PROJ-1004", Goal: readyToShip, Statuses: []string{"In Review"}, Error: why}}) ||
		!slices.Equal(got.Warnings, []string{"PROJ-1004 is merged, but Jira could not move it to Ready to Ship: " + why}) {
		t.Errorf("refresh = %+v", got)
	}
	tried := []string{testkit.MergeList("PROJ-1004"), jirapkg.MergeRead("PROJ-1004"), testkit.MergeMove("PROJ-1004", "30")}
	if calls := jirapkg.WalkCalls(t, twgLog); !slices.Equal(calls, tried) {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	_, tickets := ticketEnvDashboard(e, t)
	if tk := tickets["PROJ-1004"]; tk.JiraMerge == nil || tk.JiraMerge.Tries != 1 || tk.JiraMerge.Error != why || !tk.JiraMerge.Retries ||
		tk.Mismatch != "board merged, Jira still In Review" {
		t.Errorf("PROJ-1004's card: note %+v, mismatch %q", tk.JiraMerge, tk.Mismatch)
	}

	if err := os.Remove(failMove); err != nil {
		t.Fatal(err)
	}
	got = TicketEnvRefresh(e, t)
	output := "PROJ-1004: In Review → Ready to Ship"
	if !got.OK || !reflect.DeepEqual(got.Jira, []mergedIssue{{Key: "PROJ-1004", Goal: readyToShip, Statuses: []string{"In Review", readyToShip}, Output: output}}) ||
		len(got.Warnings) != 0 {
		t.Errorf("the next refresh = %+v", got)
	}
	if calls := jirapkg.WalkCalls(t, twgLog); !slices.Equal(calls, append(tried, jirapkg.WalkOf("PROJ-1004", "30")...)) || e.JiraStatus(t, "PROJ-1004") != readyToShip {
		t.Errorf("twg calls:\n%s\nJira has it %s", strings.Join(calls, "\n"), e.JiraStatus(t, "PROJ-1004"))
	}
	if notes := TicketEnvUntimedNotes(e); !maps.Equal(notes, map[string]config.MergeNote{"PROJ-1004": reachedNote}) {
		t.Errorf("notes %+v", notes)
	}
	if lines := ticketEnvMergeLines(e, t); !reflect.DeepEqual(lines, []journal.JournalLine{mergeLine("PROJ-1004", "In Review", "In Review", "", why),
		mergeLine("PROJ-1004", "In Review", readyToShip, output, "")}) {
		t.Errorf("journal %+v", lines)
	}
}

// The refresh tries a merged ticket's issue MaxAutoMergeTries refreshes in a row at most, then leaves
// it alone, no twg call made, its card saying so, until Move Jira to Ready to Ship tries it on
// demand: that starts the count afresh, even when Jira still cannot take the issue there.
func TestRefreshStopsAfterMaxAutoMergeTries(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	e.Ticket(t, "PROJ-1004", keyspkg.StatusMerged, "In Progress", jirapkg.CategoryInProgress)
	e.InJira(t, "PROJ-1004", "In Progress")
	testkit.WriteFile(t, filepath.Join(e.Root, "fail-list"), "")
	why := "twg jira workitem transition: The issue cannot be read right now."
	for try := 1; try <= config.MaxAutoMergeTries; try++ {
		got := TicketEnvRefresh(e, t)
		if note := TicketOpsOf(e.Srv).Merges.Note("PROJ-1004"); len(got.Jira) != 1 || got.Jira[0].Error != why || note.Tries != try || note.Error != why {
			t.Fatalf("try %d: refresh %+v, note %+v", try, got, note)
		}
	}
	tries := len(jirapkg.WalkCalls(t, twgLog))
	if got := TicketEnvRefresh(e, t); len(got.Jira) != 0 || len(got.Warnings) != 0 || len(jirapkg.WalkCalls(t, twgLog)) != tries {
		t.Errorf("a refresh after %d tries: %+v", config.MaxAutoMergeTries, got)
	}
	_, tickets := ticketEnvDashboard(e, t)
	if note := tickets["PROJ-1004"].JiraMerge; note == nil || note.Tries != config.MaxAutoMergeTries || note.Retries {
		t.Errorf("the card's note %+v", note)
	}

	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "PROJ-1004"})
	if got := testkit.Decode[jiraMergedAnswer](t, rec); rec.Code != http.StatusBadGateway || got.Error != "could not move PROJ-1004 to Ready to Ship: "+strings.TrimSuffix(why, ".") {
		t.Errorf("Move Jira to Ready to Ship: %d %s", rec.Code, rec.Body)
	}
	if notes := TicketOpsOf(e.Srv).Merges.All(); len(notes) != 0 {
		t.Errorf("notes after Move Jira to Ready to Ship: %+v", notes)
	}
	if got := TicketEnvRefresh(e, t); len(got.Jira) != 1 || TicketOpsOf(e.Srv).Merges.Note("PROJ-1004").Tries != 1 {
		t.Errorf("the refresh after: %+v, note %+v", got, TicketOpsOf(e.Srv).Merges.Note("PROJ-1004"))
	}
}

// Moved to the Ready to Ship lane leaving Jira as it is in the board's confirm (leaveJira with
// remember), a ticket has its issue left so by the refresh too, its card saying why, until the
// ticket leaves merged: the refresh then forgets the choice, and once the ticket is merged again
// takes its issue to Ready to Ship. A move that leaves Jira as it is with remember false, as the
// Today overseer's, makes no such choice: the next refresh takes the issue there.
func TestRefreshLeavesJiraAsTheUserChose(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	for _, key := range []string{"PROJ-1007", "PROJ-1008"} {
		e.Ticket(t, key, keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
		e.InJira(t, key, "In Progress")
	}
	for _, body := range []map[string]any{
		{"key": "PROJ-1007", "status": keyspkg.StatusMerged, "leaveJira": true, "remember": true},
		{"key": "PROJ-1008", "status": keyspkg.StatusMerged, "leaveJira": true, "remember": false},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", body); rec.Code != http.StatusOK || !testkit.Decode[mergeAnswer](t, rec).OK {
			t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
		}
	}
	if notes := TicketOpsOf(e.Srv).Merges.All(); len(notes) != 1 || !notes["PROJ-1007"].Leave {
		t.Errorf("notes %+v", notes)
	}

	got := TicketEnvRefresh(e, t)
	if !got.OK || len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1008" || !slices.Equal(jirapkg.WalkCalls(t, twgLog), jirapkg.WalkOf("PROJ-1008", "20", "30")) {
		t.Errorf("refresh = %+v, twg calls %q", got, jirapkg.WalkCalls(t, twgLog))
	}
	_, tickets := ticketEnvDashboard(e, t)
	if tk := tickets["PROJ-1007"]; tk.JiraMerge == nil || !tk.JiraMerge.Leave || tk.JiraMerge.Retries || tk.Mismatch != "board merged, Jira still In Progress" {
		t.Errorf("PROJ-1007's card: note %+v, mismatch %q", tk.JiraMerge, tk.Mismatch)
	}
	if status := e.JiraStatus(t, "PROJ-1007"); status != "In Progress" {
		t.Errorf("Jira has PROJ-1007 %s", status)
	}

	// PROJ-1007 leaves merged outside Workbench, then its PRs merge again.
	e.ReadsJira(t, "PROJ-1008", keyspkg.StatusMerged, jirapkg.CategoryInProgress)
	e.ReadsJira(t, "PROJ-1007", keyspkg.StatusInReview, jirapkg.CategoryInProgress)
	walked := len(jirapkg.WalkCalls(t, twgLog))
	if got := TicketEnvRefresh(e, t); len(got.Jira) != 0 || len(jirapkg.WalkCalls(t, twgLog)) != walked {
		t.Errorf("the refresh after PROJ-1007 left Merged: %+v", got)
	}
	if notes := TicketEnvUntimedNotes(e); !maps.Equal(notes, map[string]config.MergeNote{"PROJ-1008": reachedNote}) {
		t.Errorf("notes once PROJ-1007 left Merged: %+v", notes)
	}
	defer e.MergesOnBoard(t, "PROJ-1007")()
	if got := TicketEnvRefresh(e, t); len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1007" || e.JiraStatus(t, "PROJ-1007") != readyToShip {
		t.Errorf("the refresh that merged PROJ-1007 again: %+v, Jira has it %s", got, e.JiraStatus(t, "PROJ-1007"))
	}
}

// A ticket that left merged outside Workbench and came back between two refreshes is merged anew: the
// refresh that moves it to merged forgets what was noted of it before, the choice to leave Jira as it
// is among it, and takes its issue to Ready to Ship.
func TestRefreshForgetsTheNoteOfATicketMergedAnew(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	e.Ticket(t, "PROJ-1007", keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
	e.InJira(t, "PROJ-1007", "In Progress")
	TicketOpsOf(e.Srv).Merges.Leave("PROJ-1007")
	defer e.MergesOnBoard(t, "PROJ-1007")()
	if got := TicketEnvRefresh(e, t); len(got.Jira) != 1 || !slices.Equal(jirapkg.WalkCalls(t, twgLog), jirapkg.WalkOf("PROJ-1007", "20", "30")) {
		t.Errorf("refresh = %+v, twg calls %q", got, jirapkg.WalkCalls(t, twgLog))
	}
	if notes := TicketEnvUntimedNotes(e); !maps.Equal(notes, map[string]config.MergeNote{"PROJ-1007": reachedNote}) {
		t.Errorf("notes %+v", notes)
	}
}

// Once Jira had a merged ticket's issue Ready to Ship, however it got there (the refresh's walk, a
// move to the Ready to Ship lane, or a move in Jira that a refresh read), the refresh leaves the
// issue to Jira: moved back from there, as QA reopening it over a bug found after the merge, it is
// not walked again, its card keeping the Jira mark, whose Move Jira to Ready to Ship walks it on
// demand. Once the ticket leaves merged and is merged anew, the refresh walks its issue again.
func TestRefreshLeavesAnIssueMovedBackInJira(t *testing.T) {
	t.Parallel()
	const key = "PROJ-1003"
	for _, by := range []string{"the refresh", "the board", "Jira"} {
		t.Run("taken there by "+by, func(t *testing.T) {
			e, twgLog := NewJiraMergeEnv(t)
			jirapkg.JiraOpsOf(e.Srv).Now = func() time.Time { return time.Now().Add(-time.Minute) } // a walk's read, older than the ledger's next, stamped to the second
			e.Ticket(t, key, keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
			e.InJira(t, key, "In Progress")
			switch by {
			case "the refresh":
				merged := e.MergesOnBoard(t, key)
				TicketEnvRefresh(e, t)
				merged()
			case "the board":
				if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": key, "status": keyspkg.StatusMerged}); rec.Code != http.StatusOK {
					t.Fatalf("the move to Merged: %d %s", rec.Code, rec.Body)
				}
			case "Jira":
				e.InJira(t, key, readyToShip)
				e.ReadsJira(t, key, keyspkg.StatusMerged, jirapkg.CategoryInProgress)
				TicketEnvRefresh(e, t)
			}
			if status := e.JiraStatus(t, key); status != readyToShip {
				t.Fatalf("Jira has it %s", status)
			}

			e.InJira(t, key, "In Progress")
			e.ReadsJira(t, key, keyspkg.StatusMerged, jirapkg.CategoryInProgress)
			walked := len(jirapkg.WalkCalls(t, twgLog))
			for range 2 {
				if got := TicketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 || len(got.Warnings) != 0 {
					t.Errorf("a refresh after QA reopened it: %+v", got)
				}
			}
			if calls := jirapkg.WalkCalls(t, twgLog); len(calls) != walked || e.JiraStatus(t, key) != "In Progress" {
				t.Errorf("Jira has it %s; twg calls:\n%s", e.JiraStatus(t, key), strings.Join(calls[walked:], "\n"))
			}
			_, tickets := ticketEnvDashboard(e, t)
			if tk := tickets[key]; tk.JiraMerge == nil || !tk.JiraMerge.Reached || tk.JiraMerge.Retries || tk.Mismatch != "board merged, Jira still In Progress" {
				t.Errorf("the card: note %+v, mismatch %q", tk.JiraMerge, tk.Mismatch)
			}

			rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": key})
			if rec.Code != http.StatusOK || e.JiraStatus(t, key) != readyToShip || !TicketOpsOf(e.Srv).Merges.Note(key).Reached {
				t.Errorf("Move Jira to Ready to Ship: %d %s, Jira has it %s", rec.Code, rec.Body, e.JiraStatus(t, key))
			}

			e.InJira(t, key, "In Progress")
			e.ReadsJira(t, key, keyspkg.StatusInReview, jirapkg.CategoryInProgress)
			defer e.MergesOnBoard(t, key)()
			if got := TicketEnvRefresh(e, t); len(got.Jira) != 1 || e.JiraStatus(t, key) != readyToShip {
				t.Errorf("the refresh that merged it anew: %+v, Jira has it %s", got, e.JiraStatus(t, key))
			}
		})
	}
}

// A refresh walks each issue holding the CLI lock, so that a move through the status route waits for
// the walk under way, and goes by the ledger entry and the merge note read again under it, so that what
// changed since it picked the tickets wins: a ticket moved out of merged meanwhile, as in a terminal,
// is not walked, nor one the user chose to leave Jira as it is for.
func TestRefreshWalksUnderTheLockAsTheLedgerSaysThen(t *testing.T) {
	t.Parallel()
	e, _ := NewJiraMergeEnv(t)
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), config.StandInWorkflow, "@LOG@", e.CLILog, "@TMP@", e.Root) // one log for both, in order
	for _, key := range []string{"PROJ-1003", "PROJ-1004", "PROJ-1005"} {
		e.Ticket(t, key, keyspkg.StatusMerged, "In Progress", jirapkg.CategoryInProgress)
		e.InJira(t, key, "In Progress")
	}
	e.Ticket(t, "PROJ-12", keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
	hold := filepath.Join(e.Root, "hold-list")
	testkit.WriteFile(t, hold, "")
	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(10*time.Second, func() bool {
		return slices.Contains(testkit.Joined(testkit.Invocations(t, e.CLILog)), testkit.MergeList("PROJ-1003"))
	}) {
		t.Fatal("the walk never listed the transitions")
	}
	select {
	case e.O.CLI <- struct{}{}:
		<-e.O.CLI
		t.Error("the CLI lock is free while Jira walks")
	default:
	}
	e.Ticket(t, "PROJ-1004", keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
	TicketOpsOf(e.Srv).Merges.Leave("PROJ-1005")
	parked := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		parked <- testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-12", "status": keyspkg.StatusParked})
	}()
	if err := os.Remove(hold); err != nil {
		t.Fatal(err)
	}

	got := ticketEnvWaitRefresh(e, t)
	walk := jirapkg.WalkOf("PROJ-1003", "20", "30")
	if !got.OK || len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1003" || got.Jira[0].Error != "" {
		t.Errorf("refresh = %+v", got)
	}
	if rec := <-parked; rec.Code != http.StatusOK || !testkit.Decode[mergeAnswer](t, rec).OK {
		t.Errorf("the move meanwhile: %d %s", rec.Code, rec.Body)
	}
	calls := testkit.Joined(testkit.Invocations(t, e.CLILog))
	first, set := slices.Index(calls, walk[0]), slices.Index(calls, "set PROJ-12 status parked")
	if first < 0 || first+len(walk) > len(calls) || !slices.Equal(calls[first:first+len(walk)], walk) || set < first+len(walk) {
		t.Errorf("calls in order:\n%s", strings.Join(calls, "\n"))
	}
	for _, key := range []string{"PROJ-1004", "PROJ-1005"} {
		if slices.Contains(calls, testkit.MergeList(key)) || e.JiraStatus(t, key) != "In Progress" {
			t.Errorf("%s walked: Jira has it %s", key, e.JiraStatus(t, key))
		}
	}
}

// The refresh's moves in Jira get o.timeout of their own after `ticket board --refresh`, so that twg
// hanging holds neither the refresh nor the CLI lock for long. Once it is out, the walk under way
// stops where it got to, its issue still on its way, and the tickets left wait for the next refresh:
// a warning says so, and no try counts against them. The refresh still ends OK, its close-out run,
// and the next one takes the issues there.
func TestRefreshMovesJiraWithinATimeOfItsOwn(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	keys := []string{"PROJ-1003", "PROJ-1004", "PROJ-1005"}
	for _, key := range keys {
		e.Ticket(t, key, keyspkg.StatusMerged, "In Progress", jirapkg.CategoryInProgress)
		e.InJira(t, key, "In Progress")
	}
	e.Ticket(t, "PROJ-1033", keyspkg.StatusMerged, "Done", config.CategoryDone)
	e.InJira(t, "PROJ-1033", "Done")
	hold := filepath.Join(e.Root, "hold-list")
	testkit.WriteFile(t, hold, "")
	pass := DeadlinesWhenTold(e) // the walk's time runs out while twg hangs on PROJ-1003, however slow the machine

	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if !testkit.Eventually(30*time.Second, func() bool { return slices.Contains(jirapkg.WalkCalls(t, twgLog), testkit.MergeList("PROJ-1003")) }) {
		t.Fatal("the walk never reached PROJ-1003")
	}
	pass()
	got := ticketEnvWaitRefresh(e, t)
	if !got.OK || len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1003" || got.Jira[0].Error == "" || !slices.Equal(got.Closed, []string{"PROJ-1033"}) ||
		!slices.Equal(got.Warnings, []string{"Out of time in Jira after 3m0s: PROJ-1003, PROJ-1004 and PROJ-1005 left to the next refresh"}) {
		t.Errorf("refresh = %+v", got)
	}
	if calls := jirapkg.WalkCalls(t, twgLog); !slices.Equal(calls, []string{testkit.MergeList("PROJ-1003")}) {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	for _, key := range keys {
		if note := TicketOpsOf(e.Srv).Merges.Note(key); note != (config.MergeNote{}) {
			t.Errorf("%s's note %+v", key, note)
		}
	}

	if err := os.Remove(hold); err != nil {
		t.Fatal(err)
	}
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Jira) != len(keys) || len(got.Warnings) != 0 {
		t.Errorf("the next refresh = %+v", got)
	}
	for _, key := range keys {
		if e.JiraStatus(t, key) != readyToShip || TicketOpsOf(e.Srv).Merges.Note(key) != (config.MergeNote{Reached: true, At: TicketOpsOf(e.Srv).Merges.Note(key).At}) {
			t.Errorf("Jira has %s %s, its note %+v", key, e.JiraStatus(t, key), TicketOpsOf(e.Srv).Merges.Note(key))
		}
	}
}

// A refresh makes none of a walk's twg calls when no merged ticket's issue lags: none moved to merged,
// the merged ones read Ready to Ship or past it, or never read, or off the way to it, which only a
// move to merged tries; the tickets not merged and the no-ticket items have nothing to walk.
func TestRefreshLeavesJiraAloneWhenNothingLags(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	for key, jira := range map[string]string{"PROJ-1031": readyToShip, "PROJ-1032": "Released", "PROJ-13": "Blocked"} {
		e.Ticket(t, key, keyspkg.StatusMerged, jira, jirapkg.CategoryInProgress)
		e.InJira(t, key, jira)
	}
	e.Ticket(t, "PROJ-14", keyspkg.StatusMerged, "", "")
	e.Ticket(t, "PROJ-12", keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
	e.Ticket(t, "nt-docs", keyspkg.StatusMerged, "", "")
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 || len(got.Warnings) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if calls := jirapkg.WalkCalls(t, twgLog); len(calls) != 0 {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	if lines := ticketEnvMergeLines(e, t); len(lines) != 0 {
		t.Errorf("journal %+v", lines)
	}
}

// A refresh takes the merged tickets' issues to Ready to Ship once `ticket board --refresh` moved
// them, and before its close-out.
func TestRefreshMovesJiraBeforeTheCloseOut(t *testing.T) {
	t.Parallel()
	e, _ := NewJiraMergeEnv(t)
	textx.WriteScript(t, filepath.Join(e.Bin, "twg"), config.StandInWorkflow, "@LOG@", e.CLILog, "@TMP@", e.Root) // one log for both, in order
	e.Ticket(t, "PROJ-1003", keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
	e.InJira(t, "PROJ-1003", "In Progress")
	e.Ticket(t, "PROJ-1033", keyspkg.StatusMerged, "Done", config.CategoryDone)
	e.InJira(t, "PROJ-1033", "Done")
	defer e.MergesOnBoard(t, "PROJ-1003")()

	if got := TicketEnvRefresh(e, t); len(got.Jira) != 1 || !slices.Equal(got.Closed, []string{"PROJ-1033"}) {
		t.Errorf("refresh = %+v", got)
	}
	calls := testkit.Joined(testkit.Invocations(t, e.CLILog))
	walk := jirapkg.WalkOf("PROJ-1003", "20", "30")
	board, first, closeOut := slices.Index(calls, "board --refresh"), slices.Index(calls, walk[0]), slices.Index(calls, "clean PROJ-1033 --dry-run")
	if board < 0 || first < board || closeOut < first+len(walk) || !slices.Equal(calls[first:first+len(walk)], walk) {
		t.Errorf("calls in order:\n%s", strings.Join(calls, "\n"))
	}
}

// Move Jira to Ready to Ship takes a merged ticket's issue there on demand, as the refresh would,
// the ticket staying where it is, and forgets what the refresh kept of the ticket first, its tries or
// a choice to leave Jira as it is, noting once the issue got there that Jira reached Ready to Ship.
// It refuses a ticket not merged, one that names no Jira issue and a key the ledger lacks before twg
// runs, and answers 503 where twg is not configured.
func TestTicketsJiraMerged(t *testing.T) {
	t.Parallel()
	e := jirapkg.NewTicketEnv(t)
	twgLog := flowOn(t, e)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	e.MergeEntry(t, "PROJ-1003", keyspkg.StatusMerged, "In Progress", checked)
	e.InJira(t, "PROJ-1003", "In Progress")
	e.MergeEntry(t, "PROJ-1034", keyspkg.StatusMerged, "Blocked", checked)
	e.InJira(t, "PROJ-1034", "Blocked")
	e.MergeEntry(t, "PROJ-12", keyspkg.StatusInReview, "In Progress", checked)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "status": "merged"}`)
	TicketOpsOf(e.Srv).Merges.Leave("PROJ-1003")
	TicketOpsOf(e.Srv).Merges.Failed("PROJ-1034", "twg: the token expired")
	post := func(key string) (int, jiraMergedAnswer, []string) {
		t.Helper()
		before := len(testkit.Invocations(t, twgLog))
		rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": key})
		var got jiraMergedAnswer
		if strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
			got = testkit.Decode[jiraMergedAnswer](t, rec)
		}
		return rec.Code, got, testkit.Joined(testkit.Invocations(t, twgLog)[before:])
	}

	code, got, calls := post("PROJ-1003")
	if code != http.StatusOK || got.Key != "PROJ-1003" || got.Error != "" || !got.Jira.OK() ||
		got.Jira.Output != "PROJ-1003: In Progress → In Review → Ready to Ship" || !slices.Equal(calls, jirapkg.WalkOf("PROJ-1003", "20", "30")) {
		t.Errorf("merged: %d %+v, twg calls %q", code, got, calls)
	}
	if e.JiraStatus(t, "PROJ-1003") != readyToShip || len(jirapkg.JiraOpsOf(e.Srv).Kick) != 1 {
		t.Errorf("Jira has it %s; To Do fetch asked for: %v", e.JiraStatus(t, "PROJ-1003"), len(jirapkg.JiraOpsOf(e.Srv).Kick) == 1)
	}

	code, got, calls = post("PROJ-1034")
	if code != http.StatusBadGateway || got.Key != "PROJ-1034" || got.Jira.OK() ||
		got.Error != "could not move PROJ-1034 to Ready to Ship: PROJ-1034 is Blocked in Jira, not on the way to Ready to Ship" ||
		!slices.Equal(calls, []string{testkit.MergeList("PROJ-1034"), jirapkg.MergeRead("PROJ-1034")}) {
		t.Errorf("Jira refused: %d %+v, twg calls %q", code, got, calls)
	}
	if notes := TicketEnvUntimedNotes(e); !maps.Equal(notes, map[string]config.MergeNote{"PROJ-1003": reachedNote}) {
		t.Errorf("notes %+v", notes)
	}

	for key, want := range map[string]int{"PROJ-12": http.StatusConflict, "nt-fix-login": http.StatusBadRequest, "PROJ-1048": http.StatusNotFound} {
		if code, _, calls := post(key); code != want || len(calls) != 0 {
			t.Errorf("%s: %d, twg calls %q", key, code, calls)
		}
	}
	if calls := testkit.Invocations(t, e.CLILog); len(calls) != 0 {
		t.Errorf("the ticket CLI ran: %q", testkit.Joined(calls))
	}

	off := jirapkg.NewTicketEnv(t)
	off.MergeEntry(t, "PROJ-1003", keyspkg.StatusMerged, "In Progress", checked)
	if rec := testkit.Call(t, off.Mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "PROJ-1003"}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("without twg: %d %s", rec.Code, rec.Body)
	}
}

// A move of a Jira ticket to the Ready to Ship lane leaving Jira as it is notes the choice for
// the refresh once the ticket moved, unless remember is false, as the Today overseer's moves send
// it: a page loaded before remember sends leaveJira alone, from its confirm or for an overseer's
// move whose card said Jira stays as it is, and that is held to. Any other move of the ticket
// forgets its note, the refresh's tries starting afresh. The notes outlive the server in their file.
func TestTicketsStatusRemembersLeavingJira(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	for _, key := range []string{"PROJ-1003", "PROJ-1004", "PROJ-1005", "PROJ-1006"} {
		e.Ticket(t, key, keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress)
	}
	e.Ticket(t, "nt-fix-login", keyspkg.StatusInReview, "", "")
	move := func(body map[string]any) mergeAnswer {
		t.Helper()
		rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", body)
		if rec.Code != http.StatusOK {
			t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
		}
		return testkit.Decode[mergeAnswer](t, rec)
	}
	move(map[string]any{"key": "PROJ-1003", "status": keyspkg.StatusMerged, "leaveJira": true, "remember": true})
	move(map[string]any{"key": "PROJ-1004", "status": keyspkg.StatusMerged, "leaveJira": true, "remember": false})
	move(map[string]any{"key": "PROJ-1006", "status": keyspkg.StatusMerged, "leaveJira": true})
	move(map[string]any{"key": "nt-fix-login", "status": keyspkg.StatusMerged, "leaveJira": true, "remember": true})
	notes := TicketOpsOf(e.Srv).Merges.All()
	if len(notes) != 2 || !notes["PROJ-1003"].Leave || notes["PROJ-1003"].At == "" || !notes["PROJ-1006"].Leave {
		t.Errorf("notes %+v", notes)
	}
	if again := (&github.MergeNotes{Path: TicketOpsOf(e.Srv).Merges.Path, Now: time.Now}).All(); !maps.Equal(again, notes) {
		t.Errorf("the file holds %+v", again)
	}

	testkit.WriteFile(t, filepath.Join(e.Tickets, ".refuse-set"), "")
	if got := move(map[string]any{"key": "PROJ-1005", "status": keyspkg.StatusMerged, "leaveJira": true, "remember": true}); got.OK {
		t.Errorf("a ticket set that fails: %+v", got)
	}
	if err := os.Remove(filepath.Join(e.Tickets, ".refuse-set")); err != nil {
		t.Fatal(err)
	}
	if _, kept := TicketOpsOf(e.Srv).Merges.All()["PROJ-1005"]; kept {
		t.Error("the choice of a move that failed was kept")
	}

	TicketOpsOf(e.Srv).Merges.Failed("PROJ-1004", "twg: the token expired")
	move(map[string]any{"key": "PROJ-1003", "status": keyspkg.StatusInReview})
	move(map[string]any{"key": "PROJ-1004", "status": keyspkg.StatusParked})
	move(map[string]any{"key": "PROJ-1006", "status": keyspkg.StatusInReview})
	if notes := TicketOpsOf(e.Srv).Merges.All(); len(notes) != 0 {
		t.Errorf("notes after the tickets moved on: %+v", notes)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1003", "status": keyspkg.StatusMerged, "leaveJira": true, "remember": "maybe"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad remember: %d %s", rec.Code, rec.Body)
	}
	if calls, want := jirapkg.WalkCalls(t, twgLog), append(jirapkg.WalkOf("PROJ-1003", "10", "20"), jirapkg.WalkOf("PROJ-1006", "10", "20")...); !slices.Equal(calls, want) {
		t.Errorf("twg calls: %q\nwant only the moves to in-review's walks to In Review %q", calls, want)
	}
}

// The merge notes file is replaced whole through a temporary file and read again whenever it changes;
// a file that does not parse leaves the notes read last, and so does a file gone.
func TestMergeNotesFile(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "cache", mergeNotesFile)
	now := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	m := &github.MergeNotes{Path: path, Now: func() time.Time { return now }}
	if notes := m.All(); len(notes) != 0 {
		t.Errorf("before the file: %+v", notes)
	}
	m.Leave("PROJ-1003")
	m.Failed("PROJ-1004", "twg: the token expired")
	m.Failed("PROJ-1004", "twg: the token expired")
	want := map[string]config.MergeNote{"PROJ-1003": {Leave: true, At: timex.RFC3339(now)}, "PROJ-1004": {Tries: 2, Error: "twg: the token expired", At: timex.RFC3339(now)}}
	if got := m.All(); !maps.Equal(got, want) {
		t.Errorf("notes %+v", got)
	}
	if again := (&github.MergeNotes{Path: path, Now: time.Now}).All(); !maps.Equal(again, want) {
		t.Errorf("the file holds %+v", again)
	}
	if ents, err := os.ReadDir(filepath.Dir(path)); err != nil || len(ents) != 1 || ents[0].Name() != mergeNotesFile {
		t.Errorf("the cache holds %v %v", ents, err)
	}

	theirs := map[string]config.MergeNote{"PROJ-9": {Leave: true, At: "2026-10-19T09:00:00Z"}}
	testkit.WriteFile(t, path, `{"PROJ-9": {"leave": true, "at": "2026-10-19T09:00:00Z"}}`)
	if got := m.All(); !maps.Equal(got, theirs) {
		t.Errorf("after the file changed: %+v", got)
	}
	testkit.WriteFile(t, path, `{"PROJ-9": {"le`)
	if got := m.All(); !maps.Equal(got, theirs) {
		t.Errorf("caught half written: %+v", got)
	}
	m.Forget("PROJ-9")
	if data, err := os.ReadFile(path); err != nil || string(data) != "{}\n" {
		t.Errorf("the file after a change: %q %v", data, err)
	}
	m.Leave("PROJ-10")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := m.All(); !got["PROJ-10"].Leave {
		t.Errorf("once the file is gone: %+v", got)
	}

	memory := &github.MergeNotes{Now: time.Now}
	memory.Leave("PROJ-1")
	if !memory.Note("PROJ-1").Leave {
		t.Error("without a file, the notes are kept in memory")
	}
}

// A refresh takes the issue of a merged Jira ticket to the workflow's merged status when the ledger
// read it on the workflow's way there, or, just moved to merged, in any status short of it, or never.
func TestJiraMergeCandidate(t *testing.T) {
	t.Parallel()
	w := config.ExampleWorkflow(t)
	ticket := func(key, status, jira, category string) ledger.LedgerTicket {
		lt := ledger.LedgerTicket{Key: key, Status: status}
		if jira != "" {
			lt.JiraSync = &ledger.JiraSync{Status: jira, Category: category}
		}
		return lt
	}
	merged := func(jira, category string) ledger.LedgerTicket {
		return ticket("PROJ-1", keyspkg.StatusMerged, jira, category)
	}
	for _, c := range []struct {
		name  string
		t     ledger.LedgerTicket
		moved bool
		note  config.MergeNote
		want  bool
	}{
		{"moved, In Progress", merged("In Progress", jirapkg.CategoryInProgress), true, config.MergeNote{}, true},
		{"merged before, In Review", merged("In Review", jirapkg.CategoryInProgress), false, config.MergeNote{}, true},
		{"merged before, To Do", merged("To Do", jirapkg.CategoryNew), false, config.MergeNote{}, true},
		{"merged before, in another case", merged("in review", jirapkg.CategoryInProgress), false, config.MergeNote{}, true},
		{"moved, never read", merged("", ""), true, config.MergeNote{}, true},
		{"merged before, never read", merged("", ""), false, config.MergeNote{}, false},
		{"moved, off the way", merged("Blocked", jirapkg.CategoryInProgress), true, config.MergeNote{}, true},
		{"merged before, off the way", merged("Blocked", jirapkg.CategoryInProgress), false, config.MergeNote{}, false},
		{"Ready to Ship", merged(readyToShip, jirapkg.CategoryInProgress), true, config.MergeNote{}, false},
		{"Released", merged("Released", jirapkg.CategoryInProgress), true, config.MergeNote{}, false},
		{"Done", merged("Done", config.CategoryDone), true, config.MergeNote{}, false},
		{"Won't Do", merged("Won't Do", config.CategoryDone), true, config.MergeNote{}, false},
		{"a status of the way, done", merged("In Review", config.CategoryDone), true, config.MergeNote{}, false},
		{"not merged", ticket("PROJ-1", keyspkg.StatusInReview, "In Progress", jirapkg.CategoryInProgress), true, config.MergeNote{}, false},
		{"a no-ticket item", ticket("nt-docs", keyspkg.StatusMerged, "", ""), true, config.MergeNote{}, false},
		{"Jira left as it is", merged("In Progress", jirapkg.CategoryInProgress), true, config.MergeNote{Leave: true}, false},
		{"moved back in Jira since it was there", merged("In Progress", jirapkg.CategoryInProgress), false, config.MergeNote{Reached: true}, false},
		{"tries left", merged("In Progress", jirapkg.CategoryInProgress), false, config.MergeNote{Tries: config.MaxAutoMergeTries - 1}, true},
		{"no tries left", merged("In Progress", jirapkg.CategoryInProgress), true, config.MergeNote{Tries: config.MaxAutoMergeTries}, false},
	} {
		if got := w.MergeCandidate(c.t, c.moved, c.note); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// The lanes Jira follows are those whose status the workflow names: with no review status a move to
// in-review runs only `set`, and the refresh walks no issue in review; with no merged status a move to
// merged runs only `set` too, the refresh walks nothing, and moving Jira to the merged status answers
// 503 naming the setting. No twg call is made.
func TestJiraLegsFollowTheWorkflow(t *testing.T) {
	t.Parallel()
	e, twgLog := NewJiraMergeEnv(t)
	for _, key := range []string{"PROJ-1003", "PROJ-1004", "PROJ-1005"} {
		e.Ticket(t, key, keyspkg.StatusImplementing, "In Progress", jirapkg.CategoryInProgress)
		e.InJira(t, key, "In Progress")
	}
	e.Srv.Cfg.JiraWorkflow.ReviewStatus = ""
	if legs := TicketOpsOf(e.Srv).legs(); len(legs) != 1 || legs[0].status != keyspkg.StatusMerged || legs[0].goal.Name != readyToShip {
		t.Fatalf("legs without a review status: %+v", legs)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1003", "status": keyspkg.StatusInReview}); rec.Code != http.StatusOK ||
		testkit.Decode[mergeAnswer](t, rec).Jira != nil {
		t.Errorf("a move to in-review with no review status: %d %s", rec.Code, rec.Body)
	}
	e.ReadsJira(t, "PROJ-1003", keyspkg.StatusInReview, jirapkg.CategoryInProgress)
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 {
		t.Errorf("a refresh with a ticket in review: %+v", got)
	}

	e.Srv.Cfg.JiraWorkflow = &config.JiraWorkflowConfig{StartStatus: "In Progress", ReopenStatuses: []string{"To Do"}}
	if legs := TicketOpsOf(e.Srv).legs(); len(legs) != 0 {
		t.Fatalf("legs without a merged status: %+v", legs)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1004", "status": keyspkg.StatusMerged}); rec.Code != http.StatusOK ||
		testkit.Decode[mergeAnswer](t, rec).Jira != nil {
		t.Errorf("a move to merged with no merged status: %d %s", rec.Code, rec.Body)
	}
	e.ReadsJira(t, "PROJ-1004", keyspkg.StatusMerged, jirapkg.CategoryInProgress)
	defer e.MergesOnBoard(t, "PROJ-1005")()
	if got := TicketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 {
		t.Errorf("a refresh with merged tickets: %+v", got)
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "PROJ-1004"})
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set jira_workflow.merged_status") {
		t.Errorf("moving Jira to the merged status: %d %s", rec.Code, rec.Body)
	}
	if calls := jirapkg.WalkCalls(t, twgLog); len(calls) != 0 {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
}
