package walkthrough

import (
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	tourpkg "github.com/svadlamudi/workbench/internal/tour"
)

// walkjob.go: a walkthrough's generation as a record of the activity store (a source,
// activity.Publish; bg-work round 6). It runs as it did; its record follows its events
// (agentrun.WalkJob.Heard): running, its step the generation's last status, then done, failed with
// why, or stopped. One the ticket's auto walkthrough started is Workbench's own (auto): counted and
// listed, with no pill. The list's Stop is its Cancel. Open walkthrough lands on the Walkthrough tab
// of its workspace, which follows the generation (walkthrough.js, CB.jobs.pane); its go names what
// the walkthrough is of (target, for one of code), which the tab's Try again writes again. A question is not listed: it is answered where
// it was asked. Workbench stopping says nothing: the restart ends a generation it cut off failed.

const walkJobName = "walkthrough"

// walkUsually is how long a generation usually takes: 90.6 s median over 116 (bg-work's inventory).
const walkUsually = 90 * time.Second

// publishWalkthroughs tells the server's store of its walkthroughs' generations, in the route
// registrar.
func publishWalkthroughs(s *serverpkg.Server, wt *Walkthroughs) {
	p := activity.Of(s).Publish(activity.Source{Name: walkJobName, Stop: wt.stopRef})
	wt.publish = func(ref string, r activity.Record) { p.Put(ref, r) }
}

// stopRef is the list's Stop of a generation: its Cancel.
func (wt *Walkthroughs) stopRef(ref string) error {
	j := wt.Job(ref)
	if j == nil {
		return errors.New("the walkthrough has ended")
	}
	j.Cancel()
	return nil
}

func (wt *Walkthroughs) isStopping() bool {
	wt.Mu.Lock()
	defer wt.Mu.Unlock()
	return wt.stopping
}

// walkLine is a generation's record as its events build it.
type walkLine struct {
	mu       sync.Mutex
	put      func(ref string, r activity.Record)
	stopping func() bool
	ref, key string
	path     string // the project's folder, where Open goes
	target   tourpkg.WalkTarget
	auto     bool

	step  string
	state string
	text  string
}

// follow has the record of generation j, of project p, follow its events, from its start.
func (wt *Walkthroughs) follow(j *agentrun.WalkJob, p *serverpkg.Project, auto bool) {
	if wt.publish == nil || j.Kind != WalkGenerate {
		return
	}
	l := &walkLine{put: wt.publish, stopping: wt.isStopping, ref: j.ID, key: p.Cfg.Name, path: p.Cfg.Path, target: j.Target, auto: auto}
	j.Heard = l.heard
	l.mu.Lock()
	defer l.mu.Unlock()
	l.put(l.ref, l.record())
}

// heard takes in an event of the generation: a status, its end.
func (l *walkLine) heard(ev agentrun.WalkEvent) {
	if ev.Type != "status" && ev.Type != "done" || ev.Type == "done" && l.stopping() {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	switch {
	case ev.Type == "status":
		l.step = ev.Text
	case ev.OK != nil && *ev.OK:
		l.state, l.text = activity.StateDone, "Wrote its walkthrough"
	case ev.Error == agentrun.ErrWalkCancelled.Error():
		l.state, l.text = activity.StateStopped, "Stopped: not written"
	default:
		l.state, l.text = activity.StateFailed, "Not written: "+strings.TrimRight(ev.Error, ". ")
	}
	l.put(l.ref, l.record())
}

// record is the generation's record as heard so far. Under l.mu.
func (l *walkLine) record() activity.Record {
	to := map[string]any{"path": l.path}
	if l.target.Mode != "" {
		to["target"] = tourpkg.WalkTarget{Mode: l.target.Mode, Conversation: l.target.Conversation, Answer: l.target.Answer}
	}
	args, _ := json.Marshal(to)
	r := activity.Record{Key: l.key, Place: &activity.Place{View: "walkthrough", Ref: l.path}, Auto: l.auto,
		Go: &activity.Go{Label: "Open walkthrough", View: "workspace", Args: args}, Job: &activity.Job{Usually: walkUsually.Milliseconds()}}
	if l.state != "" {
		r.State, r.Text = l.state, l.text
		return r
	}
	r.State, r.Text, r.Job.Step, r.Can.Stop = activity.StateRunning, "Writing its walkthrough", l.step, true
	return r
}
