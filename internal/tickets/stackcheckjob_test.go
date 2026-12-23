//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// checkSaid is a check's record as a line: state, text, also, step, n of, stop, auto.
func checkSaid(r activity.Record) string {
	flags := ""
	if r.Can.Stop {
		flags += " stop"
	}
	if r.Auto {
		flags += " auto"
	}
	if r.Seen {
		flags += " seen"
	}
	return strings.Join([]string{r.State, r.Text, r.Also, r.Job.Step, strconv.Itoa(r.Job.N) + "/" + strconv.Itoa(r.Job.Of), strings.TrimSpace(flags)}, " | ")
}

func checkEv(typ string, v any) agentrun.WalkEvent { return stackCheckEvent(typ, v) }

func planOf(units ...string) agentrun.WalkEvent {
	var ps []stackCheckPlanned
	for _, u := range units {
		g, r, _ := strings.Cut(u, " ")
		ps = append(ps, stackCheckPlanned{Group: g, Repo: r})
	}
	return checkEv("plan", map[string]any{"mode": breakupStacked, "units": ps})
}

func stepOf(group, repo, state string) agentrun.WalkEvent {
	return checkEv("step", stackCheckStep{Group: group, stackCheckRepo: stackCheckRepo{Repo: repo, State: state}})
}

func doneOf(groups int, stopped, outOfTime bool) agentrun.WalkEvent {
	return checkEv("done", map[string]any{"groups": groups, "stopped": stopped, "outOfTime": outOfTime})
}

// What a check's record says as its events come: its plan, each repo's start and end, its end.
func TestCheckLine(t *testing.T) {
	running := "running | Checking that each group builds |  | "
	cases := []struct {
		name     string
		after    bool // it waits for the stack's check running
		auto     bool
		stopping bool // Workbench stops as it ends
		events   []agentrun.WalkEvent
		want     []string // the record put at the start, then after each event
	}{
		{name: "two groups build", events: []agentrun.WalkEvent{planOf("G1 api", "G2 web"), stepOf("G1", "api", checkRun), stepOf("G1", "api", checkPass),
			stepOf("G2", "web", checkRun), stepOf("G2", "web", checkPass), doneOf(2, false, false)},
			want: []string{running + " | 0/0 | stop", running + " | 0/2 | stop", running + "Building api in G1 | 0/2 | stop", running + "Building api in G1 | 1/2 | stop",
				running + "Building web in G2 | 1/2 | stop", running + "Building web in G2 | 2/2 | stop", "done | Checked 2 groups: each builds |  |  | 2/2 | "}},
		{name: "one does not build, one fails on its base as well, one is skipped", auto: true,
			events: []agentrun.WalkEvent{planOf("G1 api", "G2 api", "G3 web"), stepOf("G1", "api", checkFail), stepOf("G2", "api", checkBase),
				stepOf("G3", "web", checkSkip), doneOf(3, false, false)},
			want: []string{running + " | 0/0 | stop auto", running + " | 0/3 | stop auto", running + " | 1/3 | stop auto", running + " | 2/3 | stop auto",
				running + " | 3/3 | stop auto", "done | Checked 3 groups: 2 do not build | G1, G2 do not build |  | 3/3 | auto"}},
		{name: "a timeout does not build", events: []agentrun.WalkEvent{planOf("G1 api"), stepOf("G1", "api", checkTimeout), doneOf(1, false, false)},
			want: []string{running + " | 0/0 | stop", running + " | 0/1 | stop", running + " | 1/1 | stop", "done | Checked 1 group: 1 does not build | G1 does not build |  | 1/1 | "}},
		{name: "queued behind the check running, then stopped", after: true,
			events: []agentrun.WalkEvent{planOf("G1 api", "G2 api"), stepOf("G1", "api", checkPass), stepOf("G2", "api", checkStopped), doneOf(2, true, false)},
			want: []string{"queued | Checking that each group builds |  | After the check running now | 0/0 | stop", running + " | 0/2 | stop", running + " | 1/2 | stop",
				running + " | 2/2 | stop", "stopped | Stopped: checked 2 of 2 |  |  | 2/2 | seen"}},
		{name: "out of its time", events: []agentrun.WalkEvent{planOf("G1 api"), stepOf("G1", "api", checkSkip), doneOf(1, true, true)},
			want: []string{running + " | 0/0 | stop", running + " | 0/1 | stop", running + " | 1/1 | stop", "failed | Not checked: the check ran out of its 30 minutes |  |  | 1/1 | "}},
		{name: "Workbench stops: its end is the restart's to say", stopping: true, events: []agentrun.WalkEvent{planOf("G1 api"), doneOf(1, true, false)},
			want: []string{running + " | 0/0 | stop", running + " | 0/1 | stop"}},
		{name: "events of no record are not said", events: []agentrun.WalkEvent{{Type: "status", Text: "x"}},
			want: []string{running + " | 0/0 | stop"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			store := activity.New(activity.Options{})
			p := store.Publish(activity.Source{Name: checkJobName})
			if err := store.Start(); err != nil {
				t.Fatal(err)
			}
			var said []string
			l := &checkLine{put: func(ref string, r activity.Record) { said = append(said, checkSaid(p.Put(ref, r))) },
				stopping: func() bool { return c.stopping }, ref: "job1", key: "PROJ-7", auto: c.auto, queued: c.after}
			l.put(l.ref, l.record())
			for _, ev := range c.events {
				l.heard(ev)
			}
			if !slices.Equal(said, c.want) {
				t.Errorf("said\n  %s\nwant\n  %s", strings.Join(said, "\n  "), strings.Join(c.want, "\n  "))
			}
		})
	}
}

// checkRecord is the stack.check record GET /api/activity lists, of job.
func (e *checkEnv) checkRecord(t *testing.T, job string) activity.Record {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/activity", nil)
	got := testkit.Decode[struct{ Records []activity.Record }](t, rec).Records
	var mine []activity.Record
	for _, r := range got {
		if r.Job != nil && r.Job.Name == checkJobName {
			mine = append(mine, r)
		}
	}
	if len(mine) != 1 {
		t.Fatalf("stack.check records %d, want 1 (of %s): %s", len(mine), job, rec.Body)
	}
	return mine[0]
}

// The check Create starts is a record of the store, Workbench's own; the list's Stop is its Stop.
func TestStackCheckIsARecord(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.mark(t, "fail-G1-api")
	job := e.create(t, "stacked", threeGroups...)
	e.wait(t, job)
	r := e.checkRecord(t, job)
	if got := checkSaid(r); got != "done | Checked 3 groups: 1 does not build | G1 does not build |  | 3/3 | auto" || r.Key != "ACME-12" || r.Place.View != "stacks" || r.Go == nil || r.Go.Label != "Open Stacks" || string(r.Go.Args) != `{"path":"`+e.space+`"}` {
		t.Errorf("record %s, key %q place %+v", got, r.Key, r.Place)
	}

	e.gate(t, "G2") // never opened: Stop ends the command waiting on it
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/check", map[string]any{"root": e.stack})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("check: %d %s", rec.Code, rec.Body)
	}
	var started struct{ Job string }
	_ = json.Unmarshal(rec.Body.Bytes(), &started)
	e.waitLog(t, "start G2 api")
	var running activity.Record
	rec = testkit.Call(t, e.Mux, "GET", "/api/activity", nil)
	for _, x := range testkit.Decode[struct{ Records []activity.Record }](t, rec).Records {
		if x.Job != nil && x.Job.Name == checkJobName && x.State == activity.StateRunning {
			running = x
		}
	}
	if running.ID == "" || running.Auto || !running.Can.Stop {
		t.Fatalf("the check asked for: %+v", running)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+running.ID+"/stop", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("the list's stop: %d %s", rec.Code, rec.Body)
	}
	e.wait(t, started.Job)
	got, _, _ := activity.Of(e.Srv).Get(running.ID)
	if got.State != activity.StateStopped || !got.Seen || got.Can.Stop || !strings.HasPrefix(got.Text, "Stopped: checked ") {
		t.Errorf("stopped from the list: %s", checkSaid(got))
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+running.ID+"/stop", nil); rec.Code != http.StatusConflict {
		t.Errorf("Stop of a check that ended: %d %s", rec.Code, rec.Body)
	}
}

// Workbench stopping a check says nothing of it: the restart ends its record failed.
func TestStackCheckStoppedWithWorkbenchStaysRunning(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.gate(t, "G1")
	job := e.create(t, "stacked", threeGroups...)
	e.waitLog(t, "start G1 api")
	e.Srv.StopFeatures(time.Now().Add(30 * time.Second))
	e.wait(t, job)
	if r := e.checkRecord(t, job); r.State != activity.StateRunning {
		t.Errorf("a check Workbench stopped: %s", checkSaid(r))
	}
}
