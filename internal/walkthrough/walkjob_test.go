package walkthrough

import (
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
	tourpkg "github.com/svadlamudi/workbench/internal/tour"
)

// walkSaid is a generation's record as a line: state, text, step, stop, auto, seen.
func walkSaid(r activity.Record) string {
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
	return strings.Join([]string{r.State, r.Text, r.Job.Step, strings.TrimSpace(flags)}, " | ")
}

func walkOK(ok bool, err string) agentrun.WalkEvent {
	return agentrun.WalkEvent{Type: "done", OK: &ok, Error: err}
}

// What a generation's record says as its events come: its statuses, its end.
func TestWalkLine(t *testing.T) {
	writing := "running | Writing its walkthrough | "
	cases := []struct {
		name     string
		auto     bool
		stopping bool
		events   []agentrun.WalkEvent
		want     []string // the record put at the start, then after each event said
	}{
		{name: "written", events: []agentrun.WalkEvent{{Type: "status", Text: "Reading the workspace"}, {Type: "text", Text: "x"},
			{Type: "status", Text: "Checking the walkthrough"}, walkOK(true, "")},
			want: []string{writing + " | stop", writing + "Reading the workspace | stop", writing + "Checking the walkthrough | stop", "done | Wrote its walkthrough |  | "}},
		{name: "the auto walkthrough's is Workbench's own", auto: true, events: []agentrun.WalkEvent{walkOK(true, "")},
			want: []string{writing + " | stop auto", "done | Wrote its walkthrough |  | auto"}},
		{name: "not written", events: []agentrun.WalkEvent{walkOK(false, "claude did not finish within 1m0s")},
			want: []string{writing + " | stop", "failed | Not written: claude did not finish within 1m0s |  | "}},
		{name: "stopped", events: []agentrun.WalkEvent{{Type: "status", Text: "Collecting the changes"}, walkOK(false, agentrun.ErrWalkCancelled.Error())},
			want: []string{writing + " | stop", writing + "Collecting the changes | stop", "stopped | Stopped: not written |  | seen"}},
		{name: "Workbench stops: its end is the restart's to say", stopping: true, events: []agentrun.WalkEvent{walkOK(false, agentrun.ErrWalkCancelled.Error())},
			want: []string{writing + " | stop"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			store := activity.New(activity.Options{})
			p := store.Publish(activity.Source{Name: walkJobName})
			if err := store.Start(); err != nil {
				t.Fatal(err)
			}
			var said []string
			l := &walkLine{put: func(ref string, r activity.Record) { said = append(said, walkSaid(p.Put(ref, r))) },
				stopping: func() bool { return c.stopping }, ref: "w1", key: "proj", path: "/src/proj", auto: c.auto}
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

// publishTo has wt's generations said to a store of their own, and answers the records it lists.
func publishTo(t *testing.T, wt *Walkthroughs) func() []activity.Record {
	t.Helper()
	store := activity.Of(wt.S)
	publishWalkthroughs(wt.S, wt)
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	return func() []activity.Record {
		_, _, all := store.List()
		var out []activity.Record
		for _, r := range all {
			if r.Job != nil && r.Job.Name == walkJobName {
				out = append(out, r)
			}
		}
		return out
	}
}

// A generation is a record of the store; a question is not; the list's Stop is its Cancel.
func TestWalkthroughGenerationIsARecord(t *testing.T) {
	e := NewWalkEnv(t)
	records := publishTo(t, e.Wt)
	e.generate()
	got := records()
	if len(got) != 1 || walkSaid(got[0]) != "done | Wrote its walkthrough |  | " || got[0].Key != "proj" || got[0].Go == nil || got[0].Go.Label != "Open walkthrough" ||
		string(got[0].Go.Args) != `{"path":"`+e.Root+`"}` || got[0].Job.Usually != 90000 {
		t.Fatalf("records %+v", got)
	}

	j := &agentrun.WalkJob{ID: "ask1", Kind: WalkAsk}
	e.Wt.follow(j, e.Wt.S.Projects["proj"], false)
	if n := len(records()); n != 1 || j.Heard != nil {
		t.Errorf("a question listed: %d records, hook %v", n, j.Heard != nil)
	}

	e.MakeGate()
	job := e.start(true)
	if !testkit.Eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(e.pids)
		n, _ := strconv.Atoi(strings.TrimSpace(string(data)))
		return n > 0
	}) {
		t.Fatal("claude did not start")
	}
	if err := e.Wt.stopRef(job); err != nil {
		t.Fatal(err)
	}
	e.Events(job, "")
	now := records()
	i := slices.IndexFunc(now, func(r activity.Record) bool { return r.ID != got[0].ID })
	if i < 0 || len(now) != 2 || walkSaid(now[i]) != "stopped | Stopped: not written |  | seen" {
		t.Errorf("stopped from the list: %+v", now)
	}
	if err := e.Wt.stopRef("gone"); err == nil {
		t.Error("Stop of a generation gone answered no error")
	}
}

// The ticket's auto walkthrough is Workbench's own.
func TestWalkAutoGenerationIsAuto(t *testing.T) {
	e := NewTicketWalkEnv(t)
	records := publishTo(t, e.Wt)
	e.Status("WT-1", keys.StatusAwaitingReview)
	a := NewWalkAuto(e.Wt)
	a.Arrived("WT-1")
	e.look(a)
	if got := records(); len(got) != 1 || walkSaid(got[0]) != "done | Wrote its walkthrough |  | auto" {
		t.Errorf("records %+v", got)
	}
}

// A generation's go names what it is of, for one of code, so its Try again writes the same walkthrough.
func TestWalkthroughRecordGoNamesItsTarget(t *testing.T) {
	cases := []struct {
		name   string
		target tourpkg.WalkTarget
		want   string
	}{
		{name: "the changes", want: `{"path":"/src/proj"}`},
		{name: "code, its topic left to the page", target: tourpkg.WalkTarget{Mode: tourpkg.WalkModeCode, Conversation: "c1", Answer: "a2", Topic: "How does billing round?"},
			want: `{"path":"/src/proj","target":{"mode":"code","conversation":"c1","answer":"a2"}}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			l := &walkLine{ref: "w1", key: "proj", path: "/src/proj", target: c.target}
			r := l.record()
			if r.Go == nil || r.Go.Label != "Open walkthrough" || r.Go.View != "workspace" || string(r.Go.Args) != c.want {
				t.Errorf("go %+v args %s, want %s", r.Go, r.Go.Args, c.want)
			}
		})
	}
}
