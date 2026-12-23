//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// started posts a break-up start and answers its status and the record it started.
func (e *breakupEnv) started(t *testing.T, path string, body map[string]any) (int, activity.Record) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", path, body)
	return rec.Code, testkit.Decode[struct {
		Job activity.Record `json:"job"`
	}](t, rec).Job
}

// jobFace is what a record shows of a job: its line, its place, Open, and what it offers.
type jobFace struct {
	Name, Key, Text, Place, Go string
	Usually                    int64
	Stop, Review               bool
}

func faceOf(r activity.Record) jobFace {
	f := jobFace{Key: r.Key, Text: r.Text, Stop: r.Can.Stop}
	if r.Job != nil {
		f.Name, f.Usually, f.Review = r.Job.Name, r.Job.Usually, r.Job.Review
	}
	if r.Place != nil {
		f.Place = r.Place.View + " " + r.Place.Ref
	}
	if r.Go != nil {
		f.Go = r.Go.Label + " " + r.Go.View + " " + string(r.Go.Args)
	}
	return f
}

// A proposal is a job (breakup.propose): about the workspace's key, on its Changes, saying it suggests
// groups, with Stop, its result waiting to be looked at. Done, it says how many groups and keeps the
// pieces with what was asked, Open the dialog with them; failed, why, with Retry, which asks again
// under the same record.
func TestBreakupProposeJob(t *testing.T) {
	t.Parallel()
	e, a, _ := proposeEnv(t)
	ends := endsOf(e.Srv)
	ask := map[string]any{"ws": e.space, "mode": "separate", "count": 3, "instructions": "cache first"}
	code, r := e.started(t, "/api/stacks/breakup/propose", ask)
	if want := (jobFace{Name: breakupProposeJob, Key: "ACME-12", Text: "Suggesting groups", Place: "changes " + e.space, Usually: 75000, Stop: true, Review: true}); code != http.StatusAccepted || faceOf(r) != want {
		t.Fatalf("started: %d %+v\nwant 202 %+v", code, faceOf(r), want)
	}
	done := e.events(t, r.ID)
	r = ends.wait(t, r.ID)
	var pieces struct {
		Pieces []json.RawMessage `json:"pieces"`
	}
	_ = json.Unmarshal(*done[len(done)-1].Data, &pieces)
	var result struct {
		Pieces []json.RawMessage `json:"pieces"`
		Ask    breakupAsk        `json:"ask"`
	}
	args, _ := json.Marshal(map[string]string{"path": e.space, "breakup": r.ID})
	if err := json.Unmarshal(r.Job.Result, &result); err != nil || r.State != activity.StateDone || r.Text != "Suggested 3 groups" || len(pieces.Pieces) != 3 ||
		!slices.EqualFunc(result.Pieces, pieces.Pieces, func(a, b json.RawMessage) bool { return string(a) == string(b) }) ||
		result.Ask != (breakupAsk{Mode: "separate", Count: 3, Instructions: "cache first"}) || faceOf(r).Go != "Open workspace "+string(args) || r.Can.Stop {
		t.Errorf("done: %+v %s; want Suggested 3 groups, the done event's pieces, what was asked, Open %s", faceOf(r), r.Job.Result, args)
	}

	env := a.Env
	a.Env = append(slices.Clone(env), "BK_STREAM=error")
	_, r = e.started(t, "/api/stacks/breakup/propose", map[string]any{"ws": e.space, "mode": "stacked"})
	if r = ends.wait(t, r.ID); r.State != activity.StateFailed || r.Text != "No groups suggested: claude failed: API Error: 529 overloaded" || !r.Can.Retry || r.Job.Result != nil {
		t.Fatalf("failed: %+v", r)
	}
	a.Env = env
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+r.ID+"/retry", nil); rec.Code >= 300 {
		t.Fatalf("retry: %d %s", rec.Code, rec.Body)
	}
	if again := ends.wait(t, r.ID); again.State != activity.StateDone || !strings.HasPrefix(again.Text, "Suggested ") || len(again.Job.Result) == 0 {
		t.Errorf("retried: %+v", again)
	}
}

// A making is a job (breakup.create), refused before it starts as the route refused: about the
// workspace's key, on its stack, Open the stack, with Stop. Each group is a part and counted as it is
// made; done, "Made 2 groups", the result the route's answer. A group that fails undoes the ones
// made, the job failed with why and the undo's notes, Retry making them again once it can.
func TestBreakupCreateJob(t *testing.T) {
	t.Parallel()
	e := newBreakupEnv(t)
	ends := endsOf(e.Srv)
	two := map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("Cache", "api/cache.go"), piece("UI", "web/ui.js")}}
	web := filepath.Join(e.Src, "web")
	testkit.Git(t, web, "config", "commit.gpgsign", "true")
	testkit.Git(t, web, "config", "gpg.program", "/usr/bin/false")
	code, r := e.started(t, "/api/stacks/breakup", two)
	args, _ := json.Marshal(map[string]string{"path": e.space, "pane": "stacks"})
	if want := (jobFace{Name: breakupCreateJob, Key: "ACME-12", Text: "Making 2 groups", Place: "stack " + e.stack, Go: "Open stack workspace " + string(args), Usually: 20000, Stop: true}); code != http.StatusAccepted || faceOf(r) != want {
		t.Fatalf("started: %d %+v\nwant 202 %+v", code, faceOf(r), want)
	}
	r = ends.wait(t, r.ID)
	parts := func(r activity.Record) []string {
		var out []string
		for _, p := range r.Job.Parts {
			out = append(out, p.Key+" "+p.Text+" "+p.State+" "+strings.SplitN(p.Error, ":", 3)[0])
		}
		return out
	}
	if r.State != activity.StateFailed || !strings.HasPrefix(r.Text, "Not made: G2 web: cannot commit") || r.Also != "Undid G1" || !r.Can.Retry ||
		!slices.Equal(parts(r), []string{"G1 Cache (undone) undone ", "G2 UI failed G2 web"}) || testkit.Exists(e.stack) {
		t.Fatalf("failed: %+v %q, parts %q", faceOf(r), r.Also, parts(r))
	}
	testkit.Git(t, web, "config", "commit.gpgsign", "false")
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+r.ID+"/retry", nil); rec.Code >= 300 {
		t.Fatalf("retry: %d %s", rec.Code, rec.Body)
	}
	r = ends.wait(t, r.ID)
	var ans breakupAnswer
	if err := json.Unmarshal(r.Job.Result, &ans); err != nil || r.State != activity.StateDone || r.Text != "Made 2 groups" || r.Job.N != 2 || r.Job.Of != 2 || len(ans.Groups) != 2 ||
		!slices.Equal(parts(r), []string{"G1 Cache done ", "G2 UI done "}) || !testkit.Exists(filepath.Join(e.stack, "G2", "web")) {
		t.Errorf("retried: %+v %d of %d, parts %q, %s", faceOf(r), r.Job.N, r.Job.Of, parts(r), r.Job.Result)
	}
}

// Stop of a making is taken between groups: the group being made finishes and stays, the next is not
// begun, and it says how far it got. It offers no Retry, which would make G1 again, and says so.
func TestBreakupCreateStopsBetweenGroups(t *testing.T) {
	t.Parallel()
	e := newBreakupEnv(t)
	ends := endsOf(e.Srv)
	git, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	held, gate := filepath.Join(e.Root, "held"), filepath.Join(e.Root, "gate")
	for _, f := range []string{held, gate} {
		if err := syscall.Mkfifo(f, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// git, as the making runs it, holds G1's worktree of api: it says so on held and waits on gate
	textx.WriteScript(t, filepath.Join(e.Bin, "git"), "#!/bin/sh\ncase \"$*\" in *'worktree add'*'/G1/api '*) echo > HELD; read x < GATE ;; esac\nexec GIT \"$@\"\n",
		"HELD", held, "GATE", gate, "GIT", git)
	_, r := e.started(t, "/api/stacks/breakup", map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("Cache", "api/cache.go"), piece("UI", "web/ui.js")}})
	if _, err := os.ReadFile(held); err != nil {
		t.Fatal(err)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+r.ID+"/stop", nil); rec.Code >= 300 {
		t.Fatalf("stop: %d %s", rec.Code, rec.Body)
	}
	stepped := testkit.Eventually(10*time.Second, func() bool { got, _, _ := ends.js.Get(r.ID); return got.Job.Step == "Stopping after G1…" })
	if err := os.WriteFile(gate, []byte("go\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r = ends.wait(t, r.ID)
	var ans breakupAnswer
	_ = json.Unmarshal(r.Job.Result, &ans)
	if r.State != activity.StateStopped || r.Text != "Stopped: made 1 of 2 groups" || !stepped || len(ans.Groups) != 1 || ans.Groups[0].ID != "G1" ||
		!testkit.Exists(filepath.Join(e.stack, "G1", "api", "cache.go")) || testkit.Exists(filepath.Join(e.stack, "G2")) || r.Job.Parts[1].State != "queued" {
		t.Errorf("stopped: %+v, stepped %v, groups %+v, parts %+v", faceOf(r), stepped, ans.Groups, r.Job.Parts)
	}
	const why = "G1 is made already: break up what is left anew"
	if r.Can.Retry || r.Also != why {
		t.Errorf("stopped: retry %v, also %q; want no Retry, %q", r.Can.Retry, r.Also, why)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+r.ID+"/retry", nil); rec.Code != http.StatusConflict || testkit.Decode[breakupRefused](t, rec).Error != why {
		t.Errorf("retry: %d %s, want 409 %q", rec.Code, rec.Body, why)
	}
}

// A making that made groups, stopped or cut off by a restart, cannot run again, and says which are
// made; one that made none, or undid what it made, can.
func TestBreakupCreateNoRetry(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name  string
		parts []activity.Part
		want  string
	}{
		{name: "no parts yet"},
		{name: "stopped before any", parts: []activity.Part{{Key: "G1", State: "queued"}, {Key: "G2", State: "queued"}}},
		{name: "failed and undone", parts: []activity.Part{{Key: "G1", State: "undone"}, {Key: "G2", State: "failed"}, {Key: "G3", State: "queued"}}},
		{name: "stopped after one", parts: []activity.Part{{Key: "G1", State: "done"}, {Key: "G2", State: "queued"}},
			want: "G1 is made already: break up what is left anew"},
		{name: "stopped after two", parts: []activity.Part{{Key: "G1", State: "done"}, {Key: "G2", State: "done"}, {Key: "G3", State: "queued"}},
			want: "G1 and G2 are made already: break up what is left anew"},
		{name: "restarted on the first", parts: []activity.Part{{Key: "G1", State: "running"}, {Key: "G2", State: "queued"}},
			want: "G1 may be half made, as Workbench stopped: break up what is left anew"},
		{name: "restarted on the second", parts: []activity.Part{{Key: "G1", State: "done"}, {Key: "G2", State: "running"}},
			want: "G1 is made already and G2 may be half made, as Workbench stopped: break up what is left anew"},
	} {
		r := activity.Record{Job: &activity.Job{Name: breakupCreateJob, Parts: c.parts}}
		if got := createNoRetry(r); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// A Retry the runner refuses leaves the workspace unclaimed: a making fails, a proposal of the same
// workspace runs, Retry of the making is refused, and once the proposal ends a new making is taken.
func TestBreakupRetryRefusedLeavesNoClaim(t *testing.T) {
	t.Parallel()
	e, a, _ := proposeEnv(t)
	ends := endsOf(e.Srv)
	web := filepath.Join(e.Src, "web")
	testkit.Git(t, web, "config", "commit.gpgsign", "true")
	testkit.Git(t, web, "config", "gpg.program", "/usr/bin/false")
	two := map[string]any{"ws": e.space, "mode": "stacked", "pieces": []any{piece("Cache", "api/cache.go"), piece("UI", "web/ui.js")}}
	_, made := e.started(t, "/api/stacks/breakup", two)
	if made = ends.wait(t, made.ID); made.State != activity.StateFailed || !made.Can.Retry {
		t.Fatalf("the making: %+v, want failed with Retry", faceOf(made))
	}
	testkit.Git(t, web, "config", "commit.gpgsign", "false")

	a.Env = append(a.Env, "BK_STREAM=hold")
	job := e.propose(t, map[string]any{"ws": e.space, "mode": "stacked"})
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+made.ID+"/retry", nil); rec.Code != http.StatusConflict {
		t.Fatalf("retry while the proposal runs: %d %s, want 409", rec.Code, rec.Body)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+job+"/stop", nil); rec.Code >= 300 {
		t.Fatalf("stop: %d %s", rec.Code, rec.Body)
	}
	ends.wait(t, job)

	code, r := e.started(t, "/api/stacks/breakup", two)
	if code != http.StatusAccepted {
		t.Fatalf("a new making once the proposal ended: %d, want 202", code)
	}
	if r = ends.wait(t, r.ID); r.State != activity.StateDone || r.Text != "Made 2 groups" {
		t.Errorf("the new making: %+v", faceOf(r))
	}
}

// Events asked for a proposal that runs before its run opened them are waited on, not refused: a
// reader that comes first misses none. Its run breaking before it opened them closes them still, as
// the job ends: the reader is not left waiting.
func TestBreakupEventsBeforeTheRunOpensThem(t *testing.T) {
	t.Parallel()
	e, _, _ := proposeEnv(t)
	ends := endsOf(e.Srv)
	release := make(chan struct{})
	r, _, err := activity.JobsOf(e.Srv).Start(proposeSpec(e.space, "ACME-12", breakupAsk{Mode: "stacked"}), func(ctx context.Context, _ *activity.Run) (activity.Result, error) {
		<-release
		panic("boom")
	})
	if err != nil {
		t.Fatal(err)
	}
	read := func(within time.Duration) *httptest.ResponseRecorder {
		ctx, cancel := context.WithTimeout(context.Background(), within)
		defer cancel()
		rec := httptest.NewRecorder()
		e.Mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/stacks/breakup/events?job="+r.ID, nil).WithContext(ctx))
		return rec
	}
	if rec := read(200 * time.Millisecond); rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/event-stream") {
		t.Errorf("events before the run opened them: %d %q %s", rec.Code, rec.Header().Get("Content-Type"), rec.Body)
	}
	close(release)
	ends.wait(t, r.ID)
	events := agentrun.ParseSSE(t, read(10*time.Second).Body.String())
	if len(events) != 1 || events[0].Ev.Type != "done" || events[0].Ev.Error != "It broke: boom" {
		t.Errorf("the events of a run that broke before it opened them: %+v", events)
	}
}

// A reader of a proposal that ended before its run opened its events, coming before the runner tells
// its end (Ended), reads how it ended, as Ended would say it, not 404: stopped, cancelled; failed, its
// words. A done proposal's events are its run's own: none kept, none made up.
func TestBreakupEventsOfAProposalEndedUntold(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		run  func(ctx context.Context) (activity.Result, error)
		stop bool
		want string // the code, and the done event's error
	}{
		{name: "stopped", stop: true, run: func(ctx context.Context) (activity.Result, error) { <-ctx.Done(); return activity.Result{}, ctx.Err() }, want: "200 cancelled"},
		{name: "failed", run: func(context.Context) (activity.Result, error) {
			return activity.Result{}, errors.New("claude failed: overloaded")
		}, want: "200 Claude failed: overloaded"},
		{name: "done", run: func(context.Context) (activity.Result, error) {
			return activity.Result{Text: "Suggested 2 groups"}, nil
		}, want: "404 "},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e, _, _ := proposeEnv(t)
			ends := endsOf(e.Srv)
			r, _, err := activity.JobsOf(e.Srv).Start(proposeSpec(e.space, "ACME-12", breakupAsk{Mode: "stacked"}), func(ctx context.Context, _ *activity.Run) (activity.Result, error) { return c.run(ctx) })
			if err != nil {
				t.Fatal(err)
			}
			if c.stop {
				if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+r.ID+"/stop", nil); rec.Code >= 300 {
					t.Fatalf("stop: %d %s", rec.Code, rec.Body)
				}
			}
			ends.wait(t, r.ID)
			// a reader between the record's end and Ended: the runner's record, no events made yet
			gap := &breakups{s: e.Srv, walks: newBreakupWalks(breakupJobKeep), runner: activity.JobsOf(e.Srv)}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			rec := httptest.NewRecorder()
			gap.handleEvents(rec, httptest.NewRequest("GET", "/api/stacks/breakup/events?job="+r.ID, nil).WithContext(ctx))
			got := fmt.Sprint(rec.Code, " ")
			if rec.Code == http.StatusOK {
				events := agentrun.ParseSSE(t, rec.Body.String())
				if last := events[len(events)-1].Ev; last.Type == "done" {
					got += last.Error
				}
			}
			if got != c.want {
				t.Errorf("events: %q, want %q (%s)", got, c.want, rec.Body)
			}
		})
	}
}

// A proposal that ended without its run closing its events (stopped before its run began, its run
// broke) has them closed as its record ended, so that no reader waits on them, and one that comes
// after reads how it ended; events its run closed stay as they are.
func TestBreakupWalksClosedAsTheJobEnds(t *testing.T) {
	t.Parallel()
	ok := true
	for _, c := range []struct {
		name    string
		run     func(w *agentrun.WalkJob)
		ended   activity.Record
		done    string
		unasked bool // no reader asked before it ended
	}{
		{"stopped before its run began", nil, activity.Record{ID: "a", State: activity.StateStopped, Text: "Stopped"}, "done false cancelled", false},
		{"its run broke", nil, activity.Record{ID: "b", State: activity.StateFailed, Text: "It broke: boom"}, "done false It broke: boom", false},
		{"its run closed them", func(w *agentrun.WalkJob) { w.Emit(agentrun.WalkEvent{Type: "done", OK: &ok}) }, activity.Record{ID: "c", State: activity.StateDone, Text: "Suggested 2 groups"}, "done true ", false},
		{"stopped before its run began, nobody asking yet", nil, activity.Record{ID: "d", State: activity.StateStopped, Text: "Stopped"}, "done false cancelled", true},
		{"its run broke, nobody asking yet", nil, activity.Record{ID: "e", State: activity.StateFailed, Text: "It broke: boom"}, "done false It broke: boom", true},
	} {
		bw := newBreakupWalks(time.Minute)
		if !c.unasked {
			w := bw.waiting(c.ended.ID)
			if c.run != nil {
				c.run(w)
			}
		}
		bw.ended(c.ended)
		w := bw.job(c.ended.ID)
		if w == nil {
			t.Errorf("%s: no events kept for a reader after it ended", c.name)
			continue
		}
		_, events, done, _ := w.Since(0)
		var last agentrun.WalkEvent
		if len(events) > 0 {
			_ = json.Unmarshal(events[len(events)-1], &last)
		}
		if got := fmt.Sprintf("%s %v %s", last.Type, last.OK != nil && *last.OK, last.Error); !done || len(events) != 1 || got != c.done {
			t.Errorf("%s: done %v, %d events, the last %q; want one, %q", c.name, done, len(events), got, c.done)
		}
	}
}
