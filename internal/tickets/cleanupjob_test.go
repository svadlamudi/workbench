//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

// cleanupJobs hears the env's jobs end.
func cleanupJobs(t *testing.T, e *jira.TicketEnv) *jobWatch {
	t.Helper()
	w := &jobWatch{js: activity.JobsOf(e.Srv), ended: make(chan string, 16)}
	w.js.Settled(func(id string) { w.ended <- id })
	return w
}

func startCleanupJob(t *testing.T, e *jira.TicketEnv, keys ...string) (int, activity.Record, string) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/cleanup", map[string]any{"keys": keys, "job": true})
	if rec.Code != http.StatusAccepted {
		return rec.Code, activity.Record{}, rec.Body.String()
	}
	return rec.Code, testkit.Decode[startAnswer](t, rec).Job, ""
}

// cleaningUp is the dashboard's cleaningUp: the tickets a cleanup has yet to finish.
func cleaningUp(t *testing.T, e *jira.TicketEnv) []string {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil)
	return testkit.Decode[struct {
		CleaningUp []string `json:"cleaningUp"`
	}](t, rec).CleaningUp
}

func partsOf(r activity.Record) []string {
	var out []string
	for _, p := range r.Job.Parts {
		out = append(out, p.Key+" "+p.State+" "+p.Text)
	}
	return out
}

// Clean up runs as a job once confirmed: 202 at once, the tickets cleaned up one at a time as the
// ndjson run does, a part each, counted n of m; a ticket left alone fails the record saying which,
// and Retry runs only what was left, under the same record.
func TestCleanupJob(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	for _, key := range []string{"PROJ-3", "PROJ-5"} {
		testkit.WriteFile(t, filepath.Join(e.Tickets, ".plan-"+key), "  space ~/ws/"+key+"\n")
	}
	w := cleanupJobs(t, e)
	code, start, body := startCleanupJob(t, e, "PROJ-1", "PROJ-3", "PROJ-5")
	if code != http.StatusAccepted || start.Text != "Cleaning up 3 tickets" || !start.Can.Stop {
		t.Fatalf("the start: %d %s %+v", code, body, start)
	}
	r := w.wait(t, start.ID)
	why := "web: uncommitted changes in ~/ws/PROJ-3/web"
	if r.State != activity.StateFailed || r.Text != "Cleaned up 2 of 3: PROJ-3 left alone" || r.Also != why || !r.Can.Retry || r.Job.N != 3 || r.Job.Of != 3 {
		t.Errorf("ended: %s %q %q retry %v %d/%d", r.State, r.Text, r.Also, r.Can.Retry, r.Job.N, r.Job.Of)
	}
	if r.Go == nil || r.Go.Label != "Show on Board" || r.Go.View != "board" { // its pill's Open
		t.Errorf("its Open: %+v", r.Go)
	}
	if got, want := partsOf(r), []string{"PROJ-1 done Cleaned up", "PROJ-3 failed Not cleaned: " + why, "PROJ-5 done Cleaned up"}; !slices.Equal(got, want) {
		t.Errorf("parts %q, want %q", got, want)
	}
	var lines []cleanupLine
	if err := json.Unmarshal(r.Job.Result, &lines); err != nil || len(lines) != 3 || !lines[0].OK || lines[1].OK || lines[1].Reason != why {
		t.Errorf("its result, the run's lines: %v %+v", err, lines)
	}
	if got := cleaningUp(t, e); len(got) != 0 {
		t.Errorf("cleaning up after the run: %v", got)
	}

	if err := os.Remove(filepath.Join(e.Tickets, ".refuse-PROJ-3")); err != nil {
		t.Fatal(err)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+r.ID+"/retry", map[string]any{}); rec.Code != http.StatusAccepted {
		t.Fatalf("retry: %d %s", rec.Code, rec.Body)
	}
	r = w.wait(t, r.ID)
	// the rows the first run cleaned up stay, in their places, and count
	if got, want := partsOf(r), []string{"PROJ-1 done Cleaned up", "PROJ-3 done Cleaned up", "PROJ-5 done Cleaned up"}; r.State != activity.StateDone ||
		r.Text != "Cleaned up PROJ-3" || !slices.Equal(got, want) || r.Job.N != 3 || r.Job.Of != 3 {
		t.Errorf("the retry: %s %q %d/%d parts %q, want %q", r.State, r.Text, r.Job.N, r.Job.Of, got, want)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); slices.Index(calls, "clean PROJ-1") < 0 || slices.Index(calls, "clean PROJ-3") < 0 ||
		len(slices.DeleteFunc(slices.Clone(calls), func(c string) bool { return c != "clean PROJ-1" })) != 1 {
		t.Errorf("ticket calls %q: PROJ-3 cleaned on the retry, PROJ-1 once", calls)
	}
}

// A restart cuts a cleanup off mid-ticket, its clean maybe gone through: Retry runs that ticket again,
// and finding it keeps no workspace counts it cleaned up, not left alone; a first run finding the same
// says why it left it alone.
func TestCleanupJobRetryAfterARestart(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t) // PROJ-6 is done and keeps no workspace: cleaned up already
	w := cleanupJobs(t, e)
	keys := []string{"PROJ-1", "PROJ-6", "PROJ-5"}
	body, _ := json.Marshal(map[string]any{"keys": keys})
	// the record as a restart leaves it: PROJ-1 cleaned, PROJ-6 under way, PROJ-5 not reached
	start, _, err := w.js.Start(activity.Spec{
		Name: cleanupJobName, Text: cleanupText(keys), Of: len(keys), Parts: queuedParts(keys),
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/tickets/cleanup", Body: body},
	}, func(_ context.Context, j *activity.Run) (activity.Result, error) {
		j.Count(1, 3)
		j.Parts([]activity.Part{{Key: "PROJ-1", State: partDone, Text: "Cleaned up"}, {Key: "PROJ-6", State: partRunning, Text: "Cleaning up…"}, {Key: "PROJ-5", State: partQueued}})
		return activity.Result{Text: activity.RestartedText}, errors.New(activity.RestartedText)
	})
	if err != nil {
		t.Fatal(err)
	}
	if r := w.wait(t, start.ID); !r.Can.Retry {
		t.Fatalf("the cut-off record offers no Retry: %+v", r)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+start.ID+"/retry", map[string]any{}); rec.Code != http.StatusAccepted {
		t.Fatalf("retry: %d %s", rec.Code, rec.Body)
	}
	r := w.wait(t, start.ID)
	if got, want := partsOf(r), []string{"PROJ-1 done Cleaned up", "PROJ-6 done Cleaned up already", "PROJ-5 done Nothing to remove"}; r.State != activity.StateDone ||
		r.Text != "Cleaned up PROJ-6; nothing to remove for PROJ-5" || !slices.Equal(got, want) || r.Job.N != 3 || r.Job.Of != 3 {
		t.Errorf("the retry: %s %q %d/%d parts %q, want %q", r.State, r.Text, r.Job.N, r.Job.Of, got, want)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); slices.Contains(calls, "clean PROJ-1") || !slices.Contains(calls, "clean PROJ-5") {
		t.Errorf("ticket calls %q: PROJ-5 cleaned on the retry, PROJ-1 not again", calls)
	}

	_, first, _ := startCleanupJob(t, e, "PROJ-6")
	why := "PROJ-6 keeps no workspace: it is cleaned up already"
	if r := w.wait(t, first.ID); r.State != activity.StateFailed || !slices.Equal(partsOf(r), []string{"PROJ-6 failed Not cleaned: " + why}) {
		t.Errorf("a first run: %s %q %q", r.State, r.Text, partsOf(r))
	}
}

// Stop ends a cleanup between tickets, keeping those cleaned up; while it runs a ticket it holds
// refuses another cleanup of it, and the dashboard counts what it has yet to finish.
// A cleanup says what it did: a ticket that went through with nothing to remove (its dry run listed
// nothing, no terminal killed, nothing else ended) is said apart, never called cleaned up.
func TestCleanupWords(t *testing.T) {
	t.Parallel()
	dry := func(items ...string) []writes.CLIStep {
		return []writes.CLIStep{{Cmd: "ticket clean X --dry-run", Output: strings.Join(append([]string{"X clean would:"}, items...), "\n")}}
	}
	empty := func(key string) cleanupLine {
		return cleanupLine{Key: key, OK: true, Steps: dry("  nothing to remove")}
	}
	cases := []struct {
		name  string
		lines []cleanupLine
		text  string
		parts []string
	}{
		{"its space removed", []cleanupLine{{Key: "PROJ-1", OK: true, Steps: dry("  space ~/ws/PROJ-1")}}, "Cleaned up PROJ-1", []string{"PROJ-1 done Cleaned up"}},
		{"the tool's nothing to remove", []cleanupLine{empty("PROJ-1")}, "Nothing to remove for PROJ-1", []string{"PROJ-1 done Nothing to remove"}},
		{"a dry run that lists nothing", []cleanupLine{{Key: "PROJ-1", OK: true, Steps: dry()}}, "Nothing to remove for PROJ-1", []string{"PROJ-1 done Nothing to remove"}},
		{"a terminal killed", []cleanupLine{{Key: "PROJ-1", OK: true, Steps: dry("  nothing to remove"), Killed: []string{"PROJ-1-sh-1"}}}, "Cleaned up PROJ-1", []string{"PROJ-1 done Cleaned up"}},
		{"something else ended", []cleanupLine{{Key: "PROJ-1", OK: true, Steps: dry(), Belongings: []tickettool.Belonging{{Kind: "devenv", What: "the dev env lock", Goes: true}}}}, "Cleaned up PROJ-1", []string{"PROJ-1 done Cleaned up"}},
		{"something else kept", []cleanupLine{{Key: "PROJ-1", OK: true, Steps: dry(), Belongings: []tickettool.Belonging{{Kind: "terminals", What: "1 terminal"}}}}, "Nothing to remove for PROJ-1", []string{"PROJ-1 done Nothing to remove"}},
		{"marked done, nothing removed", []cleanupLine{{Key: "PROJ-1", OK: true, MarkDone: true, Steps: dry()}}, "Nothing to remove for PROJ-1", []string{"PROJ-1 done Marked done; nothing to remove"}},
		{"marked done and removed", []cleanupLine{{Key: "PROJ-1", OK: true, MarkDone: true, Steps: dry("  space ~/ws/PROJ-1")}}, "Cleaned up PROJ-1", []string{"PROJ-1 done Cleaned up and marked done"}},
		{"one of each", []cleanupLine{{Key: "PROJ-1", OK: true, Steps: dry("  space ~/ws/PROJ-1")}, empty("PROJ-2")}, "Cleaned up PROJ-1; nothing to remove for PROJ-2", []string{"PROJ-1 done Cleaned up", "PROJ-2 done Nothing to remove"}},
		{"three with nothing", []cleanupLine{empty("PROJ-1"), empty("PROJ-2"), empty("PROJ-3")}, "Nothing to remove for 3 tickets", []string{"PROJ-1 done Nothing to remove", "PROJ-2 done Nothing to remove", "PROJ-3 done Nothing to remove"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var keys, parts []string
			for _, l := range c.lines {
				keys = append(keys, l.Key)
				p := cleanupPart(l)
				parts = append(parts, p.Key+" "+p.State+" "+p.Text)
			}
			res, err := cleanupResult(keys, c.lines, 0, false)
			if err != nil || res.Text != c.text || !slices.Equal(parts, c.parts) {
				t.Errorf("got %q %q %v, want %q %q", res.Text, parts, err, c.text, c.parts)
			}
		})
	}
}

func TestCleanupJobStopsBetweenTickets(t *testing.T) {
	t.Parallel()
	e, _ := cleanupEnv(t)
	w := cleanupJobs(t, e)
	if err := e.O.LockCLI(t.Context()); err != nil { // holds the first ticket's cleanup
		t.Fatal(err)
	}
	_, start, _ := startCleanupJob(t, e, "PROJ-1", "PROJ-5")
	// the answer's record has the tickets queued and counted, for the dialog's rows and the cards' lines
	// before the run has said anything
	if start.Job == nil || start.Job.Of != 2 || !slices.Equal(partsOf(start), []string{"PROJ-1 queued ", "PROJ-5 queued "}) {
		t.Errorf("the first record: %+v", start.Job)
	}
	if !testkit.Eventually(10*time.Second, func() bool {
		r, _, _ := w.js.Get(start.ID)
		return r.Job != nil && r.Job.Step == "PROJ-1"
	}) {
		t.Fatal("the cleanup never reached PROJ-1")
	}
	if got := cleaningUp(t, e); !slices.Equal(got, []string{"PROJ-1", "PROJ-5"}) {
		t.Errorf("cleaning up while it runs: %v", got)
	}
	if code, _, body := startCleanupJob(t, e, "PROJ-5"); code != http.StatusConflict || !strings.Contains(body, "PROJ-5 is busy: cleaning up 2 tickets") {
		t.Errorf("another cleanup of a ticket it holds: %d %s", code, body)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+start.ID+"/stop", map[string]any{}); rec.Code != http.StatusAccepted {
		t.Fatalf("stop: %d %s", rec.Code, rec.Body)
	}
	e.O.UnlockCLI()
	r := w.wait(t, start.ID)
	if r.State != activity.StateStopped || r.Text != "Stopped: cleaned up 1 of 2" || !reflect.DeepEqual(partsOf(r), []string{"PROJ-1 done Cleaned up", "PROJ-5 skipped Not reached: the cleanup was stopped"}) {
		t.Errorf("stopped: %s %q %q", r.State, r.Text, partsOf(r))
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); slices.Contains(calls, "clean PROJ-5") {
		t.Errorf("PROJ-5 was cleaned up after the stop: %q", calls)
	}
	if got := cleaningUp(t, e); len(got) != 0 {
		t.Errorf("cleaning up after the stop: %v", got)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/cleanup", map[string]any{"keys": []string{}, "job": true}); rec.Code != http.StatusBadRequest {
		t.Errorf("a job of no tickets: %d %s", rec.Code, rec.Body)
	}
}
