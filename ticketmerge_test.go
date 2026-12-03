//go:build darwin || linux

package main

import (
	"context"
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
)

// newJiraMergeEnv is a close-out env (standInCloseOut as the ticket CLI, a private tmux server) whose
// twg is standInWorkflow, logging to twgLog, with a config file whose directory keeps the journal and
// the merge notes in a file of the env's cache. `ticket board --refresh` leaves the ledger's Jira
// statuses as they are: readsJira stands in for its read of Jira.
func newJiraMergeEnv(t *testing.T) (e *ticketEnv, twgLog string) {
	t.Helper()
	e, _ = newCloseOutEnv(t)
	twgLog = filepath.Join(e.root, "twg.log")
	writeScript(t, filepath.Join(e.bin, "twg"), standInWorkflow, "@LOG@", twgLog, "@TMP@", e.root)
	e.srv.cfg.TwgCLI, e.srv.cfg.JiraWorkflow = "twg", exampleFlow.config()
	e.srv.cfg.path = filepath.Join(e.root, "cfg", "config.json")
	jiraOpsOf(e.srv).autoFetch = false
	ticketOpsOf(e.srv).merges.path = filepath.Join(e.root, "cache", mergeNotesFile)
	return e, twgLog
}

// readyToShip is the example profile's merged status, the goal of the merge walks of these tests.
const readyToShip = "Ready to Ship"

// flowOn has a ticket env follow the example profile's Jira workflow: its twg plays it
// (standInWorkflow), logging to twgLog, and its walks go its way.
func flowOn(t *testing.T, e *ticketEnv) (twgLog string) {
	t.Helper()
	twgLog = filepath.Join(e.root, "twg.log")
	writeScript(t, filepath.Join(e.bin, "twg"), standInWorkflow, "@LOG@", twgLog, "@TMP@", e.root)
	e.srv.cfg.TwgCLI, e.srv.cfg.JiraWorkflow = "twg", exampleFlow.config()
	jiraOpsOf(e.srv).autoFetch = false
	return twgLog
}

// mergesOnBoard has the next `ticket board --refresh` move the tickets of keys to merged, as when
// their PRs all merged, and no later one.
func (e *ticketEnv) mergesOnBoard(t *testing.T, keys ...string) (done func()) {
	t.Helper()
	for _, key := range keys {
		writeFile(t, filepath.Join(e.tickets, ".merge-"+key), "")
	}
	return func() {
		for _, key := range keys {
			if err := os.Remove(filepath.Join(e.tickets, ".merge-"+key)); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// readsJira has the ledger read a ticket's issue in Jira as its twg has it now, as `ticket
// board --refresh` does, the ticket in status.
func (e *ticketEnv) readsJira(t *testing.T, key, status, category string) {
	t.Helper()
	e.ticket(t, key, status, e.jiraStatus(t, key), category)
}

// walkCalls are the twg calls of walks that twgLog holds: their lists, reads and moves, not the reads
// of the To Do lane and the epics a refresh makes first.
func walkCalls(t *testing.T, twgLog string) []string {
	t.Helper()
	return slices.DeleteFunc(joined(invocations(t, twgLog)), func(c string) bool {
		return !strings.HasPrefix(c, "jira workitem transition ") && !strings.HasSuffix(c, " --fields "+mergeFields+" -o json")
	})
}

// walkOf is the twg calls of a walk of key's issue that makes the transitions of ids, then lists and
// reads where it got to.
func walkOf(key string, ids ...string) []string {
	var calls []string
	for _, id := range ids {
		calls = append(calls, mergeList(key), mergeRead(key), mergeMove(key, id))
	}
	return append(calls, mergeList(key), mergeRead(key))
}

// mergeLines are the jira-merge lines of the env's journal, their times left out.
func ticketEnvMergeLines(e *ticketEnv, t *testing.T) []journalLine {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(e.root, "cfg", journalDirName, "*.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var lines []journalLine
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for raw := range strings.SplitSeq(strings.TrimSpace(string(data)), "\n") {
			var l journalLine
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
func mergeLine(key, from, to, text, why string) journalLine {
	return journalLine{Kind: journalKindJiraMerge, Key: journalStr(key), From: journalStr(from), To: to, Text: text, Error: why}
}

// The merge notes that Jira reached Ready to Ship, and that the user chose to leave Jira as it is,
// their times left out.
var reachedNote = mergeNote{Reached: true}
var leaveNote = mergeNote{Leave: true}

// untimedNotes is the env's merge notes, their times left out.
func ticketEnvUntimedNotes(e *ticketEnv) map[string]mergeNote {
	notes := ticketOpsOf(e.srv).merges.all()
	for key, n := range notes {
		n.At = ""
		notes[key] = n
	}
	return notes
}

// A refresh whose `ticket board --refresh` moves a Jira ticket to merged takes its issue to Awaiting
// Deploy, walking it forward as a move to the Ready to Ship lane does, and says so on the
// refresh, in the journal and on the card, which shows the new status at once. The issues the
// ledger reads Ready to Ship, Released or Done already are left as they are, no twg
// call made, and so are the tickets not merged and the no-ticket items, which have no issue. The
// merged tickets' notes say that Jira reached Ready to Ship, the refresh leaving their issues to
// Jira from then on.
func TestRefreshMovesMergedIssuesToTheMergedStatus(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	for key, jira := range map[string]string{"PROJ-1003": "In Progress", "PROJ-1031": readyToShip, "PROJ-1032": "Released"} {
		e.ticket(t, key, statusInReview, jira, categoryInProgress)
		e.inJira(t, key, jira)
	}
	e.ticket(t, "PROJ-1033", statusInReview, "Done", categoryDone)
	e.inJira(t, "PROJ-1033", "Done")
	e.ticket(t, "PROJ-12", statusImplementing, "In Progress", categoryInProgress)
	e.inJira(t, "PROJ-12", "In Progress")
	e.ticket(t, "nt-fix-login", statusInReview, "", "")
	defer e.mergesOnBoard(t, "PROJ-1003", "PROJ-1031", "PROJ-1032", "PROJ-1033", "nt-fix-login")()

	got := ticketEnvRefresh(e, t)
	output := "PROJ-1003: In Progress → In Review → Ready to Ship"
	want := []mergedIssue{{Key: "PROJ-1003", Goal: readyToShip, Statuses: []string{"In Progress", "In Review", readyToShip}, Output: output}}
	if !got.OK || !reflect.DeepEqual(got.Jira, want) || len(got.Warnings) != 0 || !slices.Equal(got.Closed, []string{"PROJ-1033"}) {
		t.Errorf("refresh = %+v", got)
	}
	if calls := walkCalls(t, twgLog); !slices.Equal(calls, walkOf("PROJ-1003", "20", "30")) {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	for key, want := range map[string]string{"PROJ-1003": readyToShip, "PROJ-1031": readyToShip, "PROJ-1032": "Released",
		"PROJ-1033": "Done", "PROJ-12": "In Progress"} {
		if status := e.jiraStatus(t, key); status != want {
			t.Errorf("Jira has %s %s", key, status)
		}
	}
	if lines := ticketEnvMergeLines(e, t); !reflect.DeepEqual(lines, []journalLine{mergeLine("PROJ-1003", "In Progress", readyToShip, output, "")}) {
		t.Errorf("journal %+v", lines)
	}
	_, tickets := ticketEnvDashboard(e, t)
	if tk := tickets["PROJ-1003"]; tk.Status != statusMerged || tk.Jira == nil || tk.Jira.Status != readyToShip || tk.Mismatch != "" ||
		tk.JiraMerge == nil || tk.JiraMerge.mergeNote != (mergeNote{Reached: true, At: tk.JiraMerge.At}) || tk.JiraMerge.Retries {
		t.Errorf("PROJ-1003's card: %s, jira %+v, mismatch %q, note %+v", tk.Status, tk.Jira, tk.Mismatch, tk.JiraMerge)
	}
	notes := ticketEnvUntimedNotes(e)
	for key, want := range map[string]mergeNote{"PROJ-1003": reachedNote, "PROJ-1031": reachedNote, "PROJ-1032": reachedNote, "PROJ-12": {}, "nt-fix-login": {}} {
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
	e, twgLog := newJiraMergeEnv(t)
	e.ticket(t, "PROJ-1004", statusMerged, "In Review", categoryInProgress)
	e.inJira(t, "PROJ-1004", "In Review")
	failMove := filepath.Join(e.root, "fail-move")
	writeFile(t, failMove, "")

	got := ticketEnvRefresh(e, t)
	why := "twg jira workitem transition: The transition is not valid for the issue."
	if !got.OK || got.Error != "" || !reflect.DeepEqual(got.Jira, []mergedIssue{{Key: "PROJ-1004", Goal: readyToShip, Statuses: []string{"In Review"}, Error: why}}) ||
		!slices.Equal(got.Warnings, []string{"PROJ-1004 is merged, but Jira could not move it to Ready to Ship: " + why}) {
		t.Errorf("refresh = %+v", got)
	}
	tried := []string{mergeList("PROJ-1004"), mergeRead("PROJ-1004"), mergeMove("PROJ-1004", "30")}
	if calls := walkCalls(t, twgLog); !slices.Equal(calls, tried) {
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
	got = ticketEnvRefresh(e, t)
	output := "PROJ-1004: In Review → Ready to Ship"
	if !got.OK || !reflect.DeepEqual(got.Jira, []mergedIssue{{Key: "PROJ-1004", Goal: readyToShip, Statuses: []string{"In Review", readyToShip}, Output: output}}) ||
		len(got.Warnings) != 0 {
		t.Errorf("the next refresh = %+v", got)
	}
	if calls := walkCalls(t, twgLog); !slices.Equal(calls, append(tried, walkOf("PROJ-1004", "30")...)) || e.jiraStatus(t, "PROJ-1004") != readyToShip {
		t.Errorf("twg calls:\n%s\nJira has it %s", strings.Join(calls, "\n"), e.jiraStatus(t, "PROJ-1004"))
	}
	if notes := ticketEnvUntimedNotes(e); !maps.Equal(notes, map[string]mergeNote{"PROJ-1004": reachedNote}) {
		t.Errorf("notes %+v", notes)
	}
	if lines := ticketEnvMergeLines(e, t); !reflect.DeepEqual(lines, []journalLine{mergeLine("PROJ-1004", "In Review", "In Review", "", why),
		mergeLine("PROJ-1004", "In Review", readyToShip, output, "")}) {
		t.Errorf("journal %+v", lines)
	}
}

// The refresh tries a merged ticket's issue maxAutoMergeTries refreshes in a row at most, then leaves
// it alone, no twg call made, its card saying so, until Move Jira to Ready to Ship tries it on
// demand: that starts the count afresh, even when Jira still cannot take the issue there.
func TestRefreshStopsAfterMaxAutoMergeTries(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	e.ticket(t, "PROJ-1004", statusMerged, "In Progress", categoryInProgress)
	e.inJira(t, "PROJ-1004", "In Progress")
	writeFile(t, filepath.Join(e.root, "fail-list"), "")
	why := "twg jira workitem transition: The issue cannot be read right now."
	for try := 1; try <= maxAutoMergeTries; try++ {
		got := ticketEnvRefresh(e, t)
		if note := ticketOpsOf(e.srv).merges.note("PROJ-1004"); len(got.Jira) != 1 || got.Jira[0].Error != why || note.Tries != try || note.Error != why {
			t.Fatalf("try %d: refresh %+v, note %+v", try, got, note)
		}
	}
	tries := len(walkCalls(t, twgLog))
	if got := ticketEnvRefresh(e, t); len(got.Jira) != 0 || len(got.Warnings) != 0 || len(walkCalls(t, twgLog)) != tries {
		t.Errorf("a refresh after %d tries: %+v", maxAutoMergeTries, got)
	}
	_, tickets := ticketEnvDashboard(e, t)
	if note := tickets["PROJ-1004"].JiraMerge; note == nil || note.Tries != maxAutoMergeTries || note.Retries {
		t.Errorf("the card's note %+v", note)
	}

	rec := call(t, e.mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "PROJ-1004"})
	if got := decode[jiraMergedAnswer](t, rec); rec.Code != http.StatusBadGateway || got.Error != "could not move PROJ-1004 to Ready to Ship: "+strings.TrimSuffix(why, ".") {
		t.Errorf("Move Jira to Ready to Ship: %d %s", rec.Code, rec.Body)
	}
	if notes := ticketOpsOf(e.srv).merges.all(); len(notes) != 0 {
		t.Errorf("notes after Move Jira to Ready to Ship: %+v", notes)
	}
	if got := ticketEnvRefresh(e, t); len(got.Jira) != 1 || ticketOpsOf(e.srv).merges.note("PROJ-1004").Tries != 1 {
		t.Errorf("the refresh after: %+v, note %+v", got, ticketOpsOf(e.srv).merges.note("PROJ-1004"))
	}
}

// Moved to the Ready to Ship lane leaving Jira as it is in the board's confirm (leaveJira with
// remember), a ticket has its issue left so by the refresh too, its card saying why, until the
// ticket leaves merged: the refresh then forgets the choice, and once the ticket is merged again
// takes its issue to Ready to Ship. A move that leaves Jira as it is with remember false, as the
// Today overseer's, makes no such choice: the next refresh takes the issue there.
func TestRefreshLeavesJiraAsTheUserChose(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	for _, key := range []string{"PROJ-1007", "PROJ-1008"} {
		e.ticket(t, key, statusInReview, "In Progress", categoryInProgress)
		e.inJira(t, key, "In Progress")
	}
	for _, body := range []map[string]any{
		{"key": "PROJ-1007", "status": statusMerged, "leaveJira": true, "remember": true},
		{"key": "PROJ-1008", "status": statusMerged, "leaveJira": true, "remember": false},
	} {
		if rec := call(t, e.mux, "POST", "/api/tickets/status", body); rec.Code != http.StatusOK || !decode[mergeAnswer](t, rec).OK {
			t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
		}
	}
	if notes := ticketOpsOf(e.srv).merges.all(); len(notes) != 1 || !notes["PROJ-1007"].Leave {
		t.Errorf("notes %+v", notes)
	}

	got := ticketEnvRefresh(e, t)
	if !got.OK || len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1008" || !slices.Equal(walkCalls(t, twgLog), walkOf("PROJ-1008", "20", "30")) {
		t.Errorf("refresh = %+v, twg calls %q", got, walkCalls(t, twgLog))
	}
	_, tickets := ticketEnvDashboard(e, t)
	if tk := tickets["PROJ-1007"]; tk.JiraMerge == nil || !tk.JiraMerge.Leave || tk.JiraMerge.Retries || tk.Mismatch != "board merged, Jira still In Progress" {
		t.Errorf("PROJ-1007's card: note %+v, mismatch %q", tk.JiraMerge, tk.Mismatch)
	}
	if status := e.jiraStatus(t, "PROJ-1007"); status != "In Progress" {
		t.Errorf("Jira has PROJ-1007 %s", status)
	}

	// PROJ-1007 leaves merged outside Workbench, then its PRs merge again.
	e.readsJira(t, "PROJ-1008", statusMerged, categoryInProgress)
	e.readsJira(t, "PROJ-1007", statusInReview, categoryInProgress)
	walked := len(walkCalls(t, twgLog))
	if got := ticketEnvRefresh(e, t); len(got.Jira) != 0 || len(walkCalls(t, twgLog)) != walked {
		t.Errorf("the refresh after PROJ-1007 left Merged: %+v", got)
	}
	if notes := ticketEnvUntimedNotes(e); !maps.Equal(notes, map[string]mergeNote{"PROJ-1008": reachedNote}) {
		t.Errorf("notes once PROJ-1007 left Merged: %+v", notes)
	}
	defer e.mergesOnBoard(t, "PROJ-1007")()
	if got := ticketEnvRefresh(e, t); len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1007" || e.jiraStatus(t, "PROJ-1007") != readyToShip {
		t.Errorf("the refresh that merged PROJ-1007 again: %+v, Jira has it %s", got, e.jiraStatus(t, "PROJ-1007"))
	}
}

// A ticket that left merged outside Workbench and came back between two refreshes is merged anew: the
// refresh that moves it to merged forgets what was noted of it before, the choice to leave Jira as it
// is among it, and takes its issue to Ready to Ship.
func TestRefreshForgetsTheNoteOfATicketMergedAnew(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	e.ticket(t, "PROJ-1007", statusInReview, "In Progress", categoryInProgress)
	e.inJira(t, "PROJ-1007", "In Progress")
	ticketOpsOf(e.srv).merges.leave("PROJ-1007")
	defer e.mergesOnBoard(t, "PROJ-1007")()
	if got := ticketEnvRefresh(e, t); len(got.Jira) != 1 || !slices.Equal(walkCalls(t, twgLog), walkOf("PROJ-1007", "20", "30")) {
		t.Errorf("refresh = %+v, twg calls %q", got, walkCalls(t, twgLog))
	}
	if notes := ticketEnvUntimedNotes(e); !maps.Equal(notes, map[string]mergeNote{"PROJ-1007": reachedNote}) {
		t.Errorf("notes %+v", notes)
	}
}

// The journal's watcher, which sees each change of a ticket's status within journalEvery, page open or
// not, forgets the merge note of a ticket it sees leave merged, as through the ticket CLI in a
// terminal, unless the note was written since: a ticket that leaves merged and comes back before the
// next refresh is merged anew, and that refresh takes its issue to Ready to Ship.
func TestJournalForgetsTheNoteOfATicketThatLeftMerged(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	noted := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	ticketOpsOf(e.srv).merges.now = func() time.Time { return noted }
	look := noted.Add(-50 * time.Second)
	j := journalNew(e.srv)
	j.now = func() time.Time { return look }
	j.procs = func(context.Context, time.Time) ([]claudeProc, bool) { return nil, true }
	j.panes = func(context.Context, string) ([]tmuxPane, error) { return nil, nil }
	entry := func(key, status string, updated time.Time) {
		writeFile(t, filepath.Join(e.tickets, key+".json"), journalTicketFile(key, status, "", rfc3339(updated),
			`, "jira_sync": {"status": "In Progress", "category": "indeterminate", "checked": "`+rfc3339(updated)+`"}`))
	}
	for _, key := range []string{"PROJ-1007", "PROJ-1008", "PROJ-1009"} {
		entry(key, statusMerged, noted.Add(-time.Hour))
		e.inJira(t, key, "In Progress")
		ticketOpsOf(e.srv).merges.leave(key)
	}
	j.scan(context.Background())

	entry("PROJ-1007", statusImplementing, noted.Add(30*time.Second))
	entry("PROJ-1009", statusImplementing, noted.Add(-30*time.Second)) // left merged before its note, which a move back to the Ready to Ship lane writes before its ticket set
	look = noted.Add(50 * time.Second)
	j.scan(context.Background())
	if notes := ticketEnvUntimedNotes(e); !maps.Equal(notes, map[string]mergeNote{"PROJ-1008": leaveNote, "PROJ-1009": leaveNote}) {
		t.Errorf("notes once PROJ-1007 and PROJ-1009 left Merged: %+v", notes)
	}

	entry("PROJ-1007", statusMerged, noted.Add(2*time.Minute))
	entry("PROJ-1009", statusMerged, noted)
	if got := ticketEnvRefresh(e, t); len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1007" || !slices.Equal(walkCalls(t, twgLog), walkOf("PROJ-1007", "20", "30")) {
		t.Errorf("the refresh after PROJ-1007 came back to Merged: %+v, twg calls %q", got, walkCalls(t, twgLog))
	}
}

// Once Jira had a merged ticket's issue Ready to Ship, however it got there (the refresh's walk, a
// move to the Ready to Ship lane, or a move in Jira that a refresh read), the refresh leaves the
// issue to Jira: moved back from there, as QA reopening it over a bug found after the merge, it is
// not walked again, its card keeping the Jira mark, whose Move Jira to Ready to Ship walks it on
// demand. Once the ticket leaves merged and is merged anew, the refresh walks its issue again.
func TestRefreshLeavesAnIssueMovedBackInJira(t *testing.T) {
	const key = "PROJ-1003"
	for _, by := range []string{"the refresh", "the board", "Jira"} {
		t.Run("taken there by "+by, func(t *testing.T) {
			e, twgLog := newJiraMergeEnv(t)
			jiraOpsOf(e.srv).now = func() time.Time { return time.Now().Add(-time.Minute) } // a walk's read, older than the ledger's next, stamped to the second
			e.ticket(t, key, statusInReview, "In Progress", categoryInProgress)
			e.inJira(t, key, "In Progress")
			switch by {
			case "the refresh":
				merged := e.mergesOnBoard(t, key)
				ticketEnvRefresh(e, t)
				merged()
			case "the board":
				if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": key, "status": statusMerged}); rec.Code != http.StatusOK {
					t.Fatalf("the move to Merged: %d %s", rec.Code, rec.Body)
				}
			case "Jira":
				e.inJira(t, key, readyToShip)
				e.readsJira(t, key, statusMerged, categoryInProgress)
				ticketEnvRefresh(e, t)
			}
			if status := e.jiraStatus(t, key); status != readyToShip {
				t.Fatalf("Jira has it %s", status)
			}

			e.inJira(t, key, "In Progress")
			e.readsJira(t, key, statusMerged, categoryInProgress)
			walked := len(walkCalls(t, twgLog))
			for range 2 {
				if got := ticketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 || len(got.Warnings) != 0 {
					t.Errorf("a refresh after QA reopened it: %+v", got)
				}
			}
			if calls := walkCalls(t, twgLog); len(calls) != walked || e.jiraStatus(t, key) != "In Progress" {
				t.Errorf("Jira has it %s; twg calls:\n%s", e.jiraStatus(t, key), strings.Join(calls[walked:], "\n"))
			}
			_, tickets := ticketEnvDashboard(e, t)
			if tk := tickets[key]; tk.JiraMerge == nil || !tk.JiraMerge.Reached || tk.JiraMerge.Retries || tk.Mismatch != "board merged, Jira still In Progress" {
				t.Errorf("the card: note %+v, mismatch %q", tk.JiraMerge, tk.Mismatch)
			}

			rec := call(t, e.mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": key})
			if rec.Code != http.StatusOK || e.jiraStatus(t, key) != readyToShip || !ticketOpsOf(e.srv).merges.note(key).Reached {
				t.Errorf("Move Jira to Ready to Ship: %d %s, Jira has it %s", rec.Code, rec.Body, e.jiraStatus(t, key))
			}

			e.inJira(t, key, "In Progress")
			e.readsJira(t, key, statusInReview, categoryInProgress)
			defer e.mergesOnBoard(t, key)()
			if got := ticketEnvRefresh(e, t); len(got.Jira) != 1 || e.jiraStatus(t, key) != readyToShip {
				t.Errorf("the refresh that merged it anew: %+v, Jira has it %s", got, e.jiraStatus(t, key))
			}
		})
	}
}

// A refresh walks each issue holding the CLI lock, so that a move through the status route waits for
// the walk under way, and goes by the ledger entry and the merge note read again under it, so that what
// changed since it picked the tickets wins: a ticket moved out of merged meanwhile, as in a terminal,
// is not walked, nor one the user chose to leave Jira as it is for.
func TestRefreshWalksUnderTheLockAsTheLedgerSaysThen(t *testing.T) {
	e, _ := newJiraMergeEnv(t)
	writeScript(t, filepath.Join(e.bin, "twg"), standInWorkflow, "@LOG@", e.cliLog, "@TMP@", e.root) // one log for both, in order
	for _, key := range []string{"PROJ-1003", "PROJ-1004", "PROJ-1005"} {
		e.ticket(t, key, statusMerged, "In Progress", categoryInProgress)
		e.inJira(t, key, "In Progress")
	}
	e.ticket(t, "PROJ-12", statusInReview, "In Progress", categoryInProgress)
	hold := filepath.Join(e.root, "hold-list")
	writeFile(t, hold, "")
	if rec := call(t, e.mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	if !eventually(10*time.Second, func() bool { return slices.Contains(joined(invocations(t, e.cliLog)), mergeList("PROJ-1003")) }) {
		t.Fatal("the walk never listed the transitions")
	}
	select {
	case e.o.cli <- struct{}{}:
		<-e.o.cli
		t.Error("the CLI lock is free while Jira walks")
	default:
	}
	e.ticket(t, "PROJ-1004", statusInReview, "In Progress", categoryInProgress)
	ticketOpsOf(e.srv).merges.leave("PROJ-1005")
	parked := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		parked <- call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-12", "status": statusParked})
	}()
	if err := os.Remove(hold); err != nil {
		t.Fatal(err)
	}

	got := ticketEnvWaitRefresh(e, t)
	walk := walkOf("PROJ-1003", "20", "30")
	if !got.OK || len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1003" || got.Jira[0].Error != "" {
		t.Errorf("refresh = %+v", got)
	}
	if rec := <-parked; rec.Code != http.StatusOK || !decode[mergeAnswer](t, rec).OK {
		t.Errorf("the move meanwhile: %d %s", rec.Code, rec.Body)
	}
	calls := joined(invocations(t, e.cliLog))
	first, set := slices.Index(calls, walk[0]), slices.Index(calls, "set PROJ-12 status parked")
	if first < 0 || first+len(walk) > len(calls) || !slices.Equal(calls[first:first+len(walk)], walk) || set < first+len(walk) {
		t.Errorf("calls in order:\n%s", strings.Join(calls, "\n"))
	}
	for _, key := range []string{"PROJ-1004", "PROJ-1005"} {
		if slices.Contains(calls, mergeList(key)) || e.jiraStatus(t, key) != "In Progress" {
			t.Errorf("%s walked: Jira has it %s", key, e.jiraStatus(t, key))
		}
	}
}

// The refresh's moves in Jira get o.timeout of their own after `ticket board --refresh`, so that twg
// hanging holds neither the refresh nor the CLI lock for long. Once it is out, the walk under way
// stops where it got to, its issue still on its way, and the tickets left wait for the next refresh:
// a warning says so, and no try counts against them. The refresh still ends OK, its close-out run,
// and the next one takes the issues there.
func TestRefreshMovesJiraWithinATimeOfItsOwn(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	keys := []string{"PROJ-1003", "PROJ-1004", "PROJ-1005"}
	for _, key := range keys {
		e.ticket(t, key, statusMerged, "In Progress", categoryInProgress)
		e.inJira(t, key, "In Progress")
	}
	e.ticket(t, "PROJ-1033", statusMerged, "Done", categoryDone)
	e.inJira(t, "PROJ-1033", "Done")
	hold := filepath.Join(e.root, "hold-list")
	writeFile(t, hold, "")
	e.o.timeout = 2 * time.Second

	got := ticketEnvRefresh(e, t)
	if !got.OK || len(got.Jira) != 1 || got.Jira[0].Key != "PROJ-1003" || got.Jira[0].Error == "" || !slices.Equal(got.Closed, []string{"PROJ-1033"}) ||
		!slices.Equal(got.Warnings, []string{"Out of time in Jira after 2s: PROJ-1003, PROJ-1004 and PROJ-1005 left to the next refresh"}) {
		t.Errorf("refresh = %+v", got)
	}
	if calls := walkCalls(t, twgLog); !slices.Equal(calls, []string{mergeList("PROJ-1003")}) {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	for _, key := range keys {
		if note := ticketOpsOf(e.srv).merges.note(key); note != (mergeNote{}) {
			t.Errorf("%s's note %+v", key, note)
		}
	}

	if err := os.Remove(hold); err != nil {
		t.Fatal(err)
	}
	e.o.timeout = time.Minute
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Jira) != len(keys) || len(got.Warnings) != 0 {
		t.Errorf("the next refresh = %+v", got)
	}
	for _, key := range keys {
		if e.jiraStatus(t, key) != readyToShip || ticketOpsOf(e.srv).merges.note(key) != (mergeNote{Reached: true, At: ticketOpsOf(e.srv).merges.note(key).At}) {
			t.Errorf("Jira has %s %s, its note %+v", key, e.jiraStatus(t, key), ticketOpsOf(e.srv).merges.note(key))
		}
	}
}

// A refresh makes none of a walk's twg calls when no merged ticket's issue lags: none moved to merged,
// the merged ones read Ready to Ship or past it, or never read, or off the way to it, which only a
// move to merged tries; the tickets not merged and the no-ticket items have nothing to walk.
func TestRefreshLeavesJiraAloneWhenNothingLags(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	for key, jira := range map[string]string{"PROJ-1031": readyToShip, "PROJ-1032": "Released", "PROJ-13": "Blocked"} {
		e.ticket(t, key, statusMerged, jira, categoryInProgress)
		e.inJira(t, key, jira)
	}
	e.ticket(t, "PROJ-14", statusMerged, "", "")
	e.ticket(t, "PROJ-12", statusInReview, "In Progress", categoryInProgress)
	e.ticket(t, "nt-docs", statusMerged, "", "")
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 || len(got.Warnings) != 0 {
		t.Errorf("refresh = %+v", got)
	}
	if calls := walkCalls(t, twgLog); len(calls) != 0 {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
	if lines := ticketEnvMergeLines(e, t); len(lines) != 0 {
		t.Errorf("journal %+v", lines)
	}
}

// A refresh takes the merged tickets' issues to Ready to Ship once `ticket board --refresh` moved
// them, and before its close-out.
func TestRefreshMovesJiraBeforeTheCloseOut(t *testing.T) {
	e, _ := newJiraMergeEnv(t)
	writeScript(t, filepath.Join(e.bin, "twg"), standInWorkflow, "@LOG@", e.cliLog, "@TMP@", e.root) // one log for both, in order
	e.ticket(t, "PROJ-1003", statusInReview, "In Progress", categoryInProgress)
	e.inJira(t, "PROJ-1003", "In Progress")
	e.ticket(t, "PROJ-1033", statusMerged, "Done", categoryDone)
	e.inJira(t, "PROJ-1033", "Done")
	defer e.mergesOnBoard(t, "PROJ-1003")()

	if got := ticketEnvRefresh(e, t); len(got.Jira) != 1 || !slices.Equal(got.Closed, []string{"PROJ-1033"}) {
		t.Errorf("refresh = %+v", got)
	}
	calls := joined(invocations(t, e.cliLog))
	walk := walkOf("PROJ-1003", "20", "30")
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
	e := newTicketEnv(t)
	twgLog := flowOn(t, e)
	checked := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	e.mergeEntry(t, "PROJ-1003", statusMerged, "In Progress", checked)
	e.inJira(t, "PROJ-1003", "In Progress")
	e.mergeEntry(t, "PROJ-1034", statusMerged, "Blocked", checked)
	e.inJira(t, "PROJ-1034", "Blocked")
	e.mergeEntry(t, "PROJ-12", statusInReview, "In Progress", checked)
	writeFile(t, filepath.Join(e.tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "status": "merged"}`)
	ticketOpsOf(e.srv).merges.leave("PROJ-1003")
	ticketOpsOf(e.srv).merges.failed("PROJ-1034", "twg: the token expired")
	post := func(key string) (int, jiraMergedAnswer, []string) {
		t.Helper()
		before := len(invocations(t, twgLog))
		rec := call(t, e.mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": key})
		var got jiraMergedAnswer
		if strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
			got = decode[jiraMergedAnswer](t, rec)
		}
		return rec.Code, got, joined(invocations(t, twgLog)[before:])
	}

	code, got, calls := post("PROJ-1003")
	if code != http.StatusOK || got.Key != "PROJ-1003" || got.Error != "" || !got.Jira.ok() ||
		got.Jira.Output != "PROJ-1003: In Progress → In Review → Ready to Ship" || !slices.Equal(calls, walkOf("PROJ-1003", "20", "30")) {
		t.Errorf("merged: %d %+v, twg calls %q", code, got, calls)
	}
	if e.jiraStatus(t, "PROJ-1003") != readyToShip || len(jiraOpsOf(e.srv).kick) != 1 {
		t.Errorf("Jira has it %s; To Do fetch asked for: %v", e.jiraStatus(t, "PROJ-1003"), len(jiraOpsOf(e.srv).kick) == 1)
	}

	code, got, calls = post("PROJ-1034")
	if code != http.StatusBadGateway || got.Key != "PROJ-1034" || got.Jira.ok() ||
		got.Error != "could not move PROJ-1034 to Ready to Ship: PROJ-1034 is Blocked in Jira, not on the way to Ready to Ship" ||
		!slices.Equal(calls, []string{mergeList("PROJ-1034"), mergeRead("PROJ-1034")}) {
		t.Errorf("Jira refused: %d %+v, twg calls %q", code, got, calls)
	}
	if notes := ticketEnvUntimedNotes(e); !maps.Equal(notes, map[string]mergeNote{"PROJ-1003": reachedNote}) {
		t.Errorf("notes %+v", notes)
	}

	for key, want := range map[string]int{"PROJ-12": http.StatusConflict, "nt-fix-login": http.StatusBadRequest, "PROJ-1048": http.StatusNotFound} {
		if code, _, calls := post(key); code != want || len(calls) != 0 {
			t.Errorf("%s: %d, twg calls %q", key, code, calls)
		}
	}
	if calls := invocations(t, e.cliLog); len(calls) != 0 {
		t.Errorf("the ticket CLI ran: %q", joined(calls))
	}

	off := newTicketEnv(t)
	off.mergeEntry(t, "PROJ-1003", statusMerged, "In Progress", checked)
	if rec := call(t, off.mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "PROJ-1003"}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("without twg: %d %s", rec.Code, rec.Body)
	}
}

// A move of a Jira ticket to the Ready to Ship lane leaving Jira as it is notes the choice for
// the refresh once the ticket moved, unless remember is false, as the Today overseer's moves send
// it: a page loaded before remember sends leaveJira alone, from its confirm or for an overseer's
// move whose card said Jira stays as it is, and that is held to. Any other move of the ticket
// forgets its note, the refresh's tries starting afresh. The notes outlive the server in their file.
func TestTicketsStatusRemembersLeavingJira(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	for _, key := range []string{"PROJ-1003", "PROJ-1004", "PROJ-1005", "PROJ-1006"} {
		e.ticket(t, key, statusInReview, "In Progress", categoryInProgress)
	}
	e.ticket(t, "nt-fix-login", statusInReview, "", "")
	move := func(body map[string]any) mergeAnswer {
		t.Helper()
		rec := call(t, e.mux, "POST", "/api/tickets/status", body)
		if rec.Code != http.StatusOK {
			t.Fatalf("%v: %d %s", body, rec.Code, rec.Body)
		}
		return decode[mergeAnswer](t, rec)
	}
	move(map[string]any{"key": "PROJ-1003", "status": statusMerged, "leaveJira": true, "remember": true})
	move(map[string]any{"key": "PROJ-1004", "status": statusMerged, "leaveJira": true, "remember": false})
	move(map[string]any{"key": "PROJ-1006", "status": statusMerged, "leaveJira": true})
	move(map[string]any{"key": "nt-fix-login", "status": statusMerged, "leaveJira": true, "remember": true})
	notes := ticketOpsOf(e.srv).merges.all()
	if len(notes) != 2 || !notes["PROJ-1003"].Leave || notes["PROJ-1003"].At == "" || !notes["PROJ-1006"].Leave {
		t.Errorf("notes %+v", notes)
	}
	if again := (&mergeNotes{path: ticketOpsOf(e.srv).merges.path, now: time.Now}).all(); !maps.Equal(again, notes) {
		t.Errorf("the file holds %+v", again)
	}

	writeFile(t, filepath.Join(e.tickets, ".refuse-set"), "")
	if got := move(map[string]any{"key": "PROJ-1005", "status": statusMerged, "leaveJira": true, "remember": true}); got.OK {
		t.Errorf("a ticket set that fails: %+v", got)
	}
	if err := os.Remove(filepath.Join(e.tickets, ".refuse-set")); err != nil {
		t.Fatal(err)
	}
	if _, kept := ticketOpsOf(e.srv).merges.all()["PROJ-1005"]; kept {
		t.Error("the choice of a move that failed was kept")
	}

	ticketOpsOf(e.srv).merges.failed("PROJ-1004", "twg: the token expired")
	move(map[string]any{"key": "PROJ-1003", "status": statusInReview})
	move(map[string]any{"key": "PROJ-1004", "status": statusParked})
	move(map[string]any{"key": "PROJ-1006", "status": statusInReview})
	if notes := ticketOpsOf(e.srv).merges.all(); len(notes) != 0 {
		t.Errorf("notes after the tickets moved on: %+v", notes)
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1003", "status": statusMerged, "leaveJira": true, "remember": "maybe"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad remember: %d %s", rec.Code, rec.Body)
	}
	if calls, want := walkCalls(t, twgLog), append(walkOf("PROJ-1003", "10", "20"), walkOf("PROJ-1006", "10", "20")...); !slices.Equal(calls, want) {
		t.Errorf("twg calls: %q\nwant only the moves to in-review's walks to In Review %q", calls, want)
	}
}

// The merge notes file is replaced whole through a temporary file and read again whenever it changes;
// a file that does not parse leaves the notes read last, and so does a file gone.
func TestMergeNotesFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cache", mergeNotesFile)
	now := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	m := &mergeNotes{path: path, now: func() time.Time { return now }}
	if notes := m.all(); len(notes) != 0 {
		t.Errorf("before the file: %+v", notes)
	}
	m.leave("PROJ-1003")
	m.failed("PROJ-1004", "twg: the token expired")
	m.failed("PROJ-1004", "twg: the token expired")
	want := map[string]mergeNote{"PROJ-1003": {Leave: true, At: rfc3339(now)}, "PROJ-1004": {Tries: 2, Error: "twg: the token expired", At: rfc3339(now)}}
	if got := m.all(); !maps.Equal(got, want) {
		t.Errorf("notes %+v", got)
	}
	if again := (&mergeNotes{path: path, now: time.Now}).all(); !maps.Equal(again, want) {
		t.Errorf("the file holds %+v", again)
	}
	if ents, err := os.ReadDir(filepath.Dir(path)); err != nil || len(ents) != 1 || ents[0].Name() != mergeNotesFile {
		t.Errorf("the cache holds %v %v", ents, err)
	}

	theirs := map[string]mergeNote{"PROJ-9": {Leave: true, At: "2026-10-19T09:00:00Z"}}
	writeFile(t, path, `{"PROJ-9": {"leave": true, "at": "2026-10-19T09:00:00Z"}}`)
	if got := m.all(); !maps.Equal(got, theirs) {
		t.Errorf("after the file changed: %+v", got)
	}
	writeFile(t, path, `{"PROJ-9": {"le`)
	if got := m.all(); !maps.Equal(got, theirs) {
		t.Errorf("caught half written: %+v", got)
	}
	m.forget("PROJ-9")
	if data, err := os.ReadFile(path); err != nil || string(data) != "{}\n" {
		t.Errorf("the file after a change: %q %v", data, err)
	}
	m.leave("PROJ-10")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := m.all(); !got["PROJ-10"].Leave {
		t.Errorf("once the file is gone: %+v", got)
	}

	memory := &mergeNotes{now: time.Now}
	memory.leave("PROJ-1")
	if !memory.note("PROJ-1").Leave {
		t.Error("without a file, the notes are kept in memory")
	}
}

// A refresh takes the issue of a merged Jira ticket to the workflow's merged status when the ledger
// read it on the workflow's way there, or, just moved to merged, in any status short of it, or never.
func TestJiraMergeCandidate(t *testing.T) {
	w := exampleWorkflow(t)
	ticket := func(key, status, jira, category string) ledgerTicket {
		lt := ledgerTicket{Key: key, Status: status}
		if jira != "" {
			lt.JiraSync = &jiraSync{Status: jira, Category: category}
		}
		return lt
	}
	merged := func(jira, category string) ledgerTicket { return ticket("PROJ-1", statusMerged, jira, category) }
	for _, c := range []struct {
		name  string
		t     ledgerTicket
		moved bool
		note  mergeNote
		want  bool
	}{
		{"moved, In Progress", merged("In Progress", categoryInProgress), true, mergeNote{}, true},
		{"merged before, In Review", merged("In Review", categoryInProgress), false, mergeNote{}, true},
		{"merged before, To Do", merged("To Do", categoryNew), false, mergeNote{}, true},
		{"merged before, in another case", merged("in review", categoryInProgress), false, mergeNote{}, true},
		{"moved, never read", merged("", ""), true, mergeNote{}, true},
		{"merged before, never read", merged("", ""), false, mergeNote{}, false},
		{"moved, off the way", merged("Blocked", categoryInProgress), true, mergeNote{}, true},
		{"merged before, off the way", merged("Blocked", categoryInProgress), false, mergeNote{}, false},
		{"Ready to Ship", merged(readyToShip, categoryInProgress), true, mergeNote{}, false},
		{"Released", merged("Released", categoryInProgress), true, mergeNote{}, false},
		{"Done", merged("Done", categoryDone), true, mergeNote{}, false},
		{"Won't Do", merged("Won't Do", categoryDone), true, mergeNote{}, false},
		{"a status of the way, done", merged("In Review", categoryDone), true, mergeNote{}, false},
		{"not merged", ticket("PROJ-1", statusInReview, "In Progress", categoryInProgress), true, mergeNote{}, false},
		{"a no-ticket item", ticket("nt-docs", statusMerged, "", ""), true, mergeNote{}, false},
		{"Jira left as it is", merged("In Progress", categoryInProgress), true, mergeNote{Leave: true}, false},
		{"moved back in Jira since it was there", merged("In Progress", categoryInProgress), false, mergeNote{Reached: true}, false},
		{"tries left", merged("In Progress", categoryInProgress), false, mergeNote{Tries: maxAutoMergeTries - 1}, true},
		{"no tries left", merged("In Progress", categoryInProgress), true, mergeNote{Tries: maxAutoMergeTries}, false},
	} {
		if got := w.mergeCandidate(c.t, c.moved, c.note); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// The lanes Jira follows are those whose status the workflow names: with no review status a move to
// in-review runs only `set`, and the refresh walks no issue in review; with no merged status a move to
// merged runs only `set` too, the refresh walks nothing, and moving Jira to the merged status answers
// 503 naming the setting. No twg call is made.
func TestJiraLegsFollowTheWorkflow(t *testing.T) {
	e, twgLog := newJiraMergeEnv(t)
	for _, key := range []string{"PROJ-1003", "PROJ-1004", "PROJ-1005"} {
		e.ticket(t, key, statusImplementing, "In Progress", categoryInProgress)
		e.inJira(t, key, "In Progress")
	}
	e.srv.cfg.JiraWorkflow.ReviewStatus = ""
	if legs := ticketOpsOf(e.srv).legs(); len(legs) != 1 || legs[0].status != statusMerged || legs[0].goal.name != readyToShip {
		t.Fatalf("legs without a review status: %+v", legs)
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1003", "status": statusInReview}); rec.Code != http.StatusOK ||
		decode[mergeAnswer](t, rec).Jira != nil {
		t.Errorf("a move to in-review with no review status: %d %s", rec.Code, rec.Body)
	}
	e.readsJira(t, "PROJ-1003", statusInReview, categoryInProgress)
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 {
		t.Errorf("a refresh with a ticket in review: %+v", got)
	}

	e.srv.cfg.JiraWorkflow = &jiraWorkflowConfig{StartStatus: "In Progress", ReopenStatuses: []string{"To Do"}}
	if legs := ticketOpsOf(e.srv).legs(); len(legs) != 0 {
		t.Fatalf("legs without a merged status: %+v", legs)
	}
	if rec := call(t, e.mux, "POST", "/api/tickets/status", map[string]any{"key": "PROJ-1004", "status": statusMerged}); rec.Code != http.StatusOK ||
		decode[mergeAnswer](t, rec).Jira != nil {
		t.Errorf("a move to merged with no merged status: %d %s", rec.Code, rec.Body)
	}
	e.readsJira(t, "PROJ-1004", statusMerged, categoryInProgress)
	defer e.mergesOnBoard(t, "PROJ-1005")()
	if got := ticketEnvRefresh(e, t); !got.OK || len(got.Jira) != 0 {
		t.Errorf("a refresh with merged tickets: %+v", got)
	}
	rec := call(t, e.mux, "POST", "/api/tickets/jira-merged", map[string]any{"key": "PROJ-1004"})
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set jira_workflow.merged_status") {
		t.Errorf("moving Jira to the merged status: %d %s", rec.Code, rec.Body)
	}
	if calls := walkCalls(t, twgLog); len(calls) != 0 {
		t.Errorf("twg calls:\n%s", strings.Join(calls, "\n"))
	}
}
