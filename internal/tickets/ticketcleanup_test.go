//go:build darwin || linux

package tickets

import (
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	boardpkg "github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	jirapkg "github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

// cleanupEnv is a close-out env (NewCloseOutEnv) with the example workflow, merged status Ready to
// Ship and staged status Released, and these tickets: PROJ-1 done keeping its space and an idle
// shell; PROJ-2 merged, its issue Released (the staged lane), keeping its space and an idle shell;
// PROJ-3 done keeping its space, whose cleanup the ticket tool refuses; PROJ-4 done keeping its
// space, its shell running a command; PROJ-5 merged with its issue at Ready to Ship, waiting for a
// release, keeping its space; PROJ-6 done keeping nothing; PROJ-7 in review keeping its space.
func cleanupEnv(t *testing.T) (*jirapkg.TicketEnv, *terminal.TmuxCtl) {
	t.Helper()
	e, tc := jirapkg.NewCloseOutEnv(t)
	e.Srv.Cfg.JiraWorkflow = config.ExampleJiraWorkflow(t)
	e.Ticket(t, "PROJ-1", "done", "Done", "done")
	e.Ticket(t, "PROJ-2", "merged", "Released", "indeterminate")
	e.Ticket(t, "PROJ-3", "done", "Done", "done")
	e.Ticket(t, "PROJ-4", "done", "Done", "done")
	e.Ticket(t, "PROJ-5", "merged", "Ready to Ship", "indeterminate")
	e.Ticket(t, "PROJ-6", "done", "Done", "done")
	e.Ticket(t, "PROJ-7", "in-review", "In Review", "indeterminate")
	for _, key := range []string{"PROJ-1", "PROJ-2", "PROJ-3", "PROJ-4", "PROJ-5", "PROJ-7"} {
		if err := os.MkdirAll(filepath.Join(e.Spaces, key, "web"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, ".refuse-PROJ-3"), "ticket: PROJ-3 not cleaned:\n  web: uncommitted changes in "+filepath.Join(e.Spaces, "PROJ-3", "web")+"\n")
	e.Terminal(t, tc, "PROJ-1-sh-1", "PROJ-1", keys.SessionShell, testkit.TestShell(t)...)
	e.Terminal(t, tc, "PROJ-2-sh-1", "PROJ-2", keys.SessionShell, testkit.TestShell(t)...)
	e.Terminal(t, tc, "PROJ-4-sh-1", "PROJ-4", keys.SessionShell, testkit.Sleeper...)
	if !testkit.Eventually(5*time.Second, func() bool {
		return terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane("PROJ-4-sh-1"), "#{pane_current_command}") == "sleep"
	}) {
		t.Fatal("PROJ-4-sh-1 does not run sleep")
	}
	return e, tc
}

// outcome is a line's key, ok, reason and whether it marks done, for comparing lines without their
// steps.
func outcome(l cleanupLine) string {
	return strings.Join([]string{l.Key, map[bool]string{true: "ok", false: "not"}[l.OK], l.Reason, map[bool]string{true: "marks done", false: ""}[l.MarkDone]}, " | ")
}

var cleanupKeys = []any{"PROJ-1", "PROJ-2", "PROJ-3", "PROJ-4", "PROJ-5", "PROJ-6", "PROJ-7", "PROJ-9"}

// A dry run says of each ticket whether it can be cleaned up now and, if not, why, what its dry run
// of `ticket clean` lists and which terminals the cleanup kills, changing nothing; a ticket that is
// no candidate, unfinished, keeping nothing or gone, is left alone with why.
func TestCleanupPreview(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	lines := TicketEnvCleanup(e, t, map[string]any{"keys": cleanupKeys, "dryRun": true})
	want := []string{
		"PROJ-1 | ok |  | ",
		"PROJ-2 | ok |  | marks done",
		"PROJ-3 | not | web: uncommitted changes in ~/ws/PROJ-3/web | ",
		"PROJ-4 | not | PROJ-4-sh-1 is running sleep | ",
		"PROJ-5 | ok |  | ",
		"PROJ-6 | not | PROJ-6 keeps no workspace: it is cleaned up already | ",
		"PROJ-7 | not | PROJ-7 is in In Review, not finished | ",
		"PROJ-9 | not | unknown ticket PROJ-9 | ",
	}
	var got []string
	for _, l := range lines {
		got = append(got, outcome(l))
	}
	if !slices.Equal(got, want) {
		t.Fatalf("preview:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if l := lines[0]; !reflect.DeepEqual(l.Steps, []writes.CLIStep{{Cmd: "ticket clean PROJ-1 --dry-run", Output: "PROJ-1 clean would:\n  nothing to remove"}}) ||
		!slices.Equal(l.Sessions, []string{"PROJ-1-sh-1"}) || len(l.Killed) != 0 {
		t.Errorf("PROJ-1 = %+v", l)
	}
	// the dry run's output shows the home directory as ~, as the reasons do
	if l := lines[2]; len(l.Steps) != 1 || !strings.Contains(l.Steps[0].Output, "but is blocked by:\n  web: uncommitted changes in ~/ws/PROJ-3/web") ||
		strings.Contains(l.Steps[0].Output, e.Root) || len(l.Sessions) != 0 {
		t.Errorf("PROJ-3 = %+v", l)
	}
	if l := lines[5]; len(l.Steps) != 0 || l.Sessions == nil || l.Killed == nil {
		t.Errorf("PROJ-6 = %+v", l)
	}
	wantCLI := []string{"clean PROJ-1 --dry-run", "clean PROJ-2 --dry-run", "clean PROJ-3 --dry-run", "clean PROJ-4 --dry-run", "clean PROJ-5 --dry-run"}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls: %q", calls)
	}
	if names := e.SessionNames(t); !slices.Equal(names, []string{"PROJ-1-sh-1", "PROJ-2-sh-1", "PROJ-4-sh-1"}) {
		t.Errorf("the dry run touched sessions: %v", names)
	}
}

// A dry run that names no keys previews the candidates, the tickets GET /api/dashboard flags cleanup:
// not a done ticket completed before its days, which the Board does not list, but a merged one a
// refresh could not close out, which it lists whatever its age.
func TestCleanupCandidates(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	recent := time.Now().AddDate(0, 0, -1).Format(time.DateOnly)
	for key, s := range map[string][3]string{"PROJ-1": {"done", "Done", "done"}, "PROJ-2": {"merged", "Released", "indeterminate"},
		"PROJ-3": {"done", "Done", "done"}, "PROJ-4": {"done", "Done", "done"}, "PROJ-5": {"merged", "Ready to Ship", "indeterminate"}} {
		e.TicketCompleted(t, key, s[0], s[1], s[2], recent)
	}
	e.TicketCompleted(t, "PROJ-8", "done", "Done", "done", "2025-01-02")
	e.TicketCompleted(t, "PROJ-10", "merged", "Done", "done", "2025-01-02")
	for _, key := range []string{"PROJ-8", "PROJ-10"} {
		if err := os.MkdirAll(filepath.Join(e.Spaces, key, "web"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.O.SetNote("PROJ-10", "an earlier refresh could not")
	var previewed []string
	for _, l := range TicketEnvCleanup(e, t, map[string]any{"dryRun": true}) {
		previewed = append(previewed, l.Key)
	}
	want := []string{"PROJ-1", "PROJ-10", "PROJ-2", "PROJ-3", "PROJ-4", "PROJ-5"}
	if flagged := flagged(e, t); !slices.Equal(flagged, want) || !slices.Equal(previewed, want) {
		t.Errorf("flagged %v, previewed %v, want %v", flagged, previewed, want)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); slices.Contains(calls, "clean PROJ-8 --dry-run") || len(calls) != len(want) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// The cleanup does what the refresh's close-out does, one ticket at a time: a done ticket is cleaned
// up, its idle terminal killed; one in the staged lane is cleaned up and marked done; one merged
// waiting for its release is cleaned up and stays merged; one whose dry run refuses, or whose terminal
// is at work, is left alone with why, its terminals untouched; a key that is no candidate is skipped
// with why. The notes of the tickets cleaned up go.
func TestCleanupRun(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	for _, key := range []string{"PROJ-1", "PROJ-2", "PROJ-3"} {
		e.O.SetNote(key, "an earlier refresh could not")
	}
	lines := TicketEnvCleanup(e, t, map[string]any{"keys": cleanupKeys})
	want := []string{
		"PROJ-1 | ok |  | ",
		"PROJ-2 | ok |  | marks done",
		"PROJ-3 | not | web: uncommitted changes in ~/ws/PROJ-3/web | ",
		"PROJ-4 | not | PROJ-4-sh-1 is running sleep | ",
		"PROJ-5 | ok |  | ",
		"PROJ-6 | not | PROJ-6 keeps no workspace: it is cleaned up already | ",
		"PROJ-7 | not | PROJ-7 is in In Review, not finished | ",
		"PROJ-9 | not | unknown ticket PROJ-9 | ",
	}
	var got []string
	for _, l := range lines {
		got = append(got, outcome(l))
	}
	if !slices.Equal(got, want) {
		t.Fatalf("cleanup:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	kill := "tmux -L " + e.O.Term.Tmux.Socket + " kill-session -t ="
	wantPROJ2 := []writes.CLIStep{{Cmd: "ticket clean PROJ-2 --dry-run", Output: "PROJ-2 clean would:\n  nothing to remove"}, {Cmd: kill + "PROJ-2-sh-1"},
		{Cmd: "ticket clean PROJ-2", Output: "PROJ-2 cleaned:\n  nothing to remove"}, {Cmd: "ticket set PROJ-2 status done", Output: "PROJ-2: status=done"}}
	if l := lines[1]; !reflect.DeepEqual(l.Steps, wantPROJ2) || !slices.Equal(l.Killed, []string{"PROJ-2-sh-1"}) {
		t.Errorf("PROJ-2 = %+v", l)
	}
	if l := lines[2]; len(l.Steps) != 1 || !strings.Contains(l.Steps[0].Output, "~/ws/PROJ-3/web") || strings.Contains(l.Steps[0].Output, e.Root) {
		t.Errorf("PROJ-3 = %+v", l)
	}
	wantCLI := []string{"clean PROJ-1 --dry-run", "clean PROJ-1", "clean PROJ-2 --dry-run", "clean PROJ-2", "set PROJ-2 status done",
		"clean PROJ-3 --dry-run", "clean PROJ-4 --dry-run", "clean PROJ-5 --dry-run", "clean PROJ-5"}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, wantCLI) {
		t.Errorf("ticket calls: %q, want %q", calls, wantCLI)
	}
	if names := e.SessionNames(t); !slices.Equal(names, []string{"PROJ-4-sh-1"}) {
		t.Errorf("sessions left: %v", names)
	}
	if notes := e.Notes(); !slices.Equal(notes, []string{"PROJ-3"}) { // read before the dashboard forgets those of tickets no refresh closes out
		t.Errorf("notes left: %v", notes)
	}
	_, tickets := ticketEnvDashboard(e, t)
	for key, status := range map[string]string{"PROJ-1": "done", "PROJ-2": "done", "PROJ-5": "merged", "PROJ-7": "in-review"} {
		if tickets[key].Status != status {
			t.Errorf("%s is %s, want %s", key, tickets[key].Status, status)
		}
	}
	if held, free := e.O.ClaimSubmit("PROJ-1", "a submit"); !free {
		t.Errorf("the cleanup kept PROJ-1's submit slot: %s", held)
	}
	if len(e.O.CLI) != 0 {
		t.Error("the cleanup kept the CLI lock")
	}
}

// A cleanup leaves a ticket alone while a submit of it holds its submit slot, and holds the slot
// while it cleans one up.
func TestCleanupHoldsTheSubmitSlot(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	if _, free := e.O.ClaimSubmit("PROJ-1", "a submit of PROJ-1 is running"); !free {
		t.Fatal("PROJ-1's submit slot is held")
	}
	lines := TicketEnvCleanup(e, t, map[string]any{"keys": []any{"PROJ-1"}})
	if len(lines) != 1 || outcome(lines[0]) != "PROJ-1 | not | a submit of PROJ-1 is running | " {
		t.Errorf("cleanup = %+v", lines)
	}
	e.O.ReleaseSubmit("PROJ-1")
	let := testkit.HoldCLI(t, e.Tickets, "clean PROJ-1 --dry-run")
	done := make(chan []cleanupLine, 1)
	go func() { done <- TicketEnvCleanup(e, t, map[string]any{"keys": []any{"PROJ-1"}}) }()
	if !testkit.Eventually(30*time.Second, func() bool {
		return slices.Contains(testkit.Joined(testkit.Invocations(t, e.CLILog)), "clean PROJ-1 --dry-run")
	}) {
		t.Fatal("the cleanup never started")
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/submit", map[string]any{"key": "PROJ-1", "fresh": true})
	if got := testkit.Decode[tickettool.SubmitConflict](t, rec); rec.Code != http.StatusConflict || got.Detail != "PROJ-1 is being cleaned up" {
		t.Errorf("submit during the cleanup: %d %s", rec.Code, rec.Body)
	}
	let("clean PROJ-1 --dry-run")
	if lines := <-done; len(lines) != 1 || !lines[0].OK {
		t.Errorf("cleanup = %+v", lines)
	}
}

// The route takes JSON alone, refuses a bad key or too many, a field it does not take and a run that
// names no keys before it runs anything, takes a key named twice once, and answers 503 while there is
// no ticket tool.
func TestCleanupValidation(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	var many []any
	for i := range maxCleanupKeys + 1 {
		many = append(many, "PROJ-"+strconv.Itoa(1000+i))
	}
	for _, tc := range []struct {
		body any
		code int
	}{
		{map[string]any{"keys": []any{"../PROJ-1"}}, http.StatusBadRequest},
		{map[string]any{"keys": []any{"PROJ-1", "a b"}}, http.StatusBadRequest},
		{map[string]any{"keys": "PROJ-1"}, http.StatusBadRequest},
		{map[string]any{"keys": []any{"PROJ-1"}, "dryRun": "maybe"}, http.StatusBadRequest},
		{map[string]any{"keys": many, "dryRun": true}, http.StatusBadRequest},
		{map[string]any{"keys": []any{"PROJ-1"}, "dry_run": true}, http.StatusBadRequest}, // a preview misspelt is no run
		{map[string]any{"key": "PROJ-1"}, http.StatusBadRequest},                          // the per-ticket route's body
		{map[string]any{}, http.StatusBadRequest},                                         // a run names its tickets
		{map[string]any{"keys": nil, "dryRun": false}, http.StatusBadRequest},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/cleanup", tc.body); rec.Code != tc.code {
			t.Errorf("%.80v: %d %s, want %d", tc.body, rec.Code, rec.Body, tc.code)
		}
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/cleanup?keys=PROJ-1", nil); rec.Code != http.StatusUnsupportedMediaType {
		t.Errorf("a form: %d %s", rec.Code, rec.Body)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/tickets/cleanup", nil); rec.Code != http.StatusNotFound { // the static files' GET /
		t.Errorf("GET: %d", rec.Code)
	}
	if calls := testkit.Invocations(t, e.CLILog); len(calls) != 0 {
		t.Errorf("the CLI ran: %q", testkit.Joined(calls))
	}
	if lines := TicketEnvCleanup(e, t, map[string]any{"keys": slices.Repeat([]any{"PROJ-1"}, maxCleanupKeys+1), "dryRun": true}); len(lines) != 1 || !lines[0].OK {
		t.Errorf("a key named again and again: %+v", lines)
	}
	terminal.SetConfig(t, e.Srv, func(c *config.Config) { c.TicketCLI = "" })
	if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/cleanup", map[string]any{"keys": []any{"PROJ-1"}}); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("without a ticket tool: %d %s", rec.Code, rec.Body)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"clean PROJ-1 --dry-run"}) {
		t.Errorf("ticket calls: %q", calls)
	}
}

// The Board's Clean up marks a merged ticket done once its issue is past the merged status, in the
// staged lane or Done in Jira, or when no Jira status was read; one at the merged status or short of
// it waits for its release, merged.
func TestCleanupMarksDone(t *testing.T) {
	t.Parallel()
	w := config.ExampleWorkflow(t)
	for _, tc := range []struct {
		status string
		jira   *ledger.JiraSync
		want   bool
	}{
		{"merged", &ledger.JiraSync{Status: "Released", Category: "indeterminate"}, true},
		{"merged", &ledger.JiraSync{Status: "Done", Category: "done"}, true},
		{"merged", nil, true},
		{"merged", &ledger.JiraSync{Status: "Ready to Ship", Category: "done"}, false},
		{"merged", &ledger.JiraSync{Status: "In Review", Category: "indeterminate"}, false},
		{"done", &ledger.JiraSync{Status: "Done", Category: "done"}, false},
		{"done", nil, false},
	} {
		if got := w.CleanupMarksDone(ledger.LedgerTicket{Key: "PROJ-1", Status: tc.status, JiraSync: tc.jira}); got != tc.want {
			t.Errorf("%s %+v: %v, want %v", tc.status, tc.jira, got, tc.want)
		}
	}
}

// readStatus is a Jira status as a move reads it.
func readStatus(name, category string) *jirapkg.TwgStatus {
	s := &jirapkg.TwgStatus{Name: name}
	s.StatusCategory = &struct {
		Key string `json:"key"`
	}{Key: category}
	return s
}

// The Board's Clean up goes by the Jira status the Board shows, which a move read since the ledger
// did: a ticket the Board shows at the merged status stays merged, and one it shows in the staged lane
// is marked done. It forgets no read, so the Board goes on showing them.
func TestCleanupFollowsJiraReads(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	jirapkg.JiraOpsOf(e.Srv).NoteRead("PROJ-2", readStatus("Ready to Ship", "indeterminate")) // its release rolled back
	jirapkg.JiraOpsOf(e.Srv).NoteRead("PROJ-5", readStatus("Released", "indeterminate"))      // released since the ledger read it
	columns := func() [2]string {
		_, tickets := ticketEnvDashboard(e, t)
		return [2]string{tickets["PROJ-2"].Column, tickets["PROJ-5"].Column}
	}
	if got := columns(); got != [2]string{"done", ledger.ColumnStaging} {
		t.Fatalf("the Board shows PROJ-2 and PROJ-5 in %v", got)
	}
	preview := TicketEnvCleanup(e, t, map[string]any{"keys": []any{"PROJ-2"}, "dryRun": true})
	if got := columns(); got != [2]string{"done", ledger.ColumnStaging} {
		t.Errorf("after a dry run of PROJ-2 the Board shows PROJ-2 and PROJ-5 in %v", got)
	}
	lines := append(preview, TicketEnvCleanup(e, t, map[string]any{"keys": []any{"PROJ-5"}, "dryRun": true})...)
	if got := []string{outcome(lines[0]), outcome(lines[1])}; !slices.Equal(got, []string{"PROJ-2 | ok |  | ", "PROJ-5 | ok |  | marks done"}) {
		t.Errorf("preview: %q", got)
	}
	run := TicketEnvCleanup(e, t, map[string]any{"keys": []any{"PROJ-2", "PROJ-5"}})
	if got := []string{outcome(run[0]), outcome(run[1])}; !slices.Equal(got, []string{"PROJ-2 | ok |  | ", "PROJ-5 | ok |  | marks done"}) {
		t.Errorf("run: %q", got)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); slices.Contains(calls, "set PROJ-2 status done") || !slices.Contains(calls, "set PROJ-5 status done") {
		t.Errorf("ticket calls: %q", calls)
	}
}

// While a run goes on, GET /api/dashboard lists the tickets it has yet to finish, so that a page whose
// answer broke off still knows it runs; a dry run is no run.
func TestCleanupInFlight(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	cleaningUp := func() []string {
		rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil)
		return testkit.Decode[struct {
			CleaningUp []string `json:"cleaningUp"`
		}](t, rec).CleaningUp
	}
	if got := cleaningUp(); got == nil || len(got) != 0 {
		t.Fatalf("before any run: %#v", got)
	}
	if err := e.O.LockCLI(t.Context()); err != nil { // holds the run before its first ticket
		t.Fatal(err)
	}
	preview := make(chan []cleanupLine, 1)
	go func() { preview <- TicketEnvCleanup(e, t, map[string]any{"keys": []any{"PROJ-1"}, "dryRun": true}) }()
	done := make(chan []cleanupLine, 1)
	go func() { done <- TicketEnvCleanup(e, t, map[string]any{"keys": []any{"PROJ-5", "PROJ-1"}}) }()
	if !testkit.Eventually(10*time.Second, func() bool { return slices.Equal(cleaningUp(), []string{"PROJ-1", "PROJ-5"}) }) {
		t.Errorf("while the run waits: %v", cleaningUp())
	}
	e.O.UnlockCLI()
	if lines := <-done; len(lines) != 2 || !lines[0].OK || !lines[1].OK {
		t.Errorf("run: %+v", lines)
	}
	<-preview
	if got := cleaningUp(); len(got) != 0 {
		t.Errorf("after the run: %v", got)
	}
}

// flagged lists the tickets GET /api/dashboard, at its default days, flags cleanup, sorted.
func flagged(e *jirapkg.TicketEnv, t *testing.T) []string {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dashboard: %d %s", rec.Code, rec.Body)
	}
	var keys []string
	for _, tk := range testkit.Decode[struct {
		Tickets []*boardpkg.DashTicket `json:"tickets"`
	}](t, rec).Tickets {
		if slices.Contains(tk.Flags, "cleanup") {
			keys = append(keys, tk.Key)
		}
	}
	slices.Sort(keys)
	return keys
}
