//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/fsx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// stackcheckjob.go: a build check as a record of the activity store (a source, activity.Publish;
// bg-work round 6). The check runs as it did; its record follows its events (agentrun.WalkJob.Heard):
// queued behind the stack's check running, then running a repo at a time, then done, saying which
// groups do not build, or stopped. One that Create started is Workbench's own (auto): counted and
// listed, with no pill. The list's Stop is its Stop. Open Stacks lands on the ticket's Stacks tab,
// where the check's strip is (stacks.js, CB.jobs.pane). Workbench stopping says nothing: the restart
// ends a check it cut off failed, as every job.

const checkJobName = "stack.check"

// publishStackChecks tells the server's store of its build checks, in the route registrar.
func publishStackChecks(s *serverpkg.Server, sc *stackChecks) {
	p := activity.Of(s).Publish(activity.Source{Name: checkJobName, Stop: sc.stopRef})
	sc.publish = func(ref string, r activity.Record) { p.Put(ref, r) }
}

// stopRef is the list's Stop of a check: its job's.
func (sc *stackChecks) stopRef(ref string) error {
	j := sc.job(ref)
	if j == nil {
		return errors.New("the check has ended")
	}
	j.Cancel()
	return nil
}

// isStopping reports whether Workbench is stopping.
func (sc *stackChecks) isStopping() bool {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	return sc.stopping
}

// checkLine is a check's record as its events build it. Its lock orders the puts: units run at once.
type checkLine struct {
	mu       sync.Mutex
	put      func(ref string, r activity.Record)
	stopping func() bool
	ref, key string
	space    string // the ticket's workspace, "" for none
	auto     bool

	queued  bool
	of, n   int
	step    string
	failing []string // the groups a repo of failed to build in, in the order heard
	ended   string   // the record's state once done is heard
	text    string
}

// follow has the record of check job j follow its events, from its start: queued while it waits
// for the check running before it (after).
func (sc *stackChecks) follow(j *stackCheckJob, key string, auto, after bool) {
	if sc.publish == nil {
		return
	}
	space := filepath.Join(filepath.Clean(sc.s.Cfg.EffectiveSpacesDir()), key)
	if !fsx.IsDir(space) {
		space = ""
	}
	l := &checkLine{put: sc.publish, stopping: sc.isStopping, ref: j.ID, key: key, space: space, auto: auto, queued: after}
	j.Heard = l.heard
	l.mu.Lock()
	defer l.mu.Unlock()
	l.put(l.ref, l.record())
}

// heard takes in an event of the check: its plan, a repo's step, its end.
func (l *checkLine) heard(ev agentrun.WalkEvent) {
	if ev.Type == "done" && l.stopping() {
		return // the restart says it
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	var data json.RawMessage
	if ev.Data != nil {
		data = *ev.Data
	}
	switch ev.Type {
	case "plan":
		var plan struct{ Units []stackCheckPlanned }
		_ = json.Unmarshal(data, &plan)
		l.queued, l.of = false, len(plan.Units)
	case "step":
		var st stackCheckStep
		_ = json.Unmarshal(data, &st)
		if st.State == checkRun {
			l.step = "Building " + st.Repo + " in " + st.Group
			break
		}
		l.n++
		if (st.State == checkFail || st.State == checkTimeout || st.State == checkBase) && !slices.Contains(l.failing, st.Group) {
			l.failing = append(l.failing, st.Group)
		}
	case "done":
		var done struct {
			Groups    int  `json:"groups"`
			Stopped   bool `json:"stopped"`
			OutOfTime bool `json:"outOfTime"`
		}
		_ = json.Unmarshal(data, &done)
		l.ended, l.step = activity.StateDone, ""
		switch {
		case done.OutOfTime:
			l.ended, l.text = activity.StateFailed, "Not checked: "+checkOutOfTime
		case done.Stopped:
			l.ended, l.text = activity.StateStopped, fmt.Sprintf("Stopped: checked %d of %d", l.n, l.of)
		case len(l.failing) == 0:
			l.text = fmt.Sprintf("Checked %s: each builds", groupsWord(done.Groups))
		default:
			l.text = fmt.Sprintf("Checked %s: %s", groupsWord(done.Groups), notBuilding(len(l.failing)))
		}
	default:
		return
	}
	l.put(l.ref, l.record())
}

// record is the check's record as heard so far. Under l.mu.
func (l *checkLine) record() activity.Record {
	r := activity.Record{Key: l.key, Place: &activity.Place{View: "stacks", Ref: l.key}, Auto: l.auto,
		Job: &activity.Job{Step: l.step, N: l.n, Of: l.of}}
	if l.space != "" {
		args, _ := json.Marshal(map[string]string{"path": l.space})
		r.Go = &activity.Go{Label: "Open Stacks", View: "workspace", Args: args}
	}
	switch {
	case l.ended != "":
		r.State, r.Text = l.ended, l.text
		if len(l.failing) > 0 && l.ended == activity.StateDone {
			r.Also = strings.Join(l.failing, ", ") + " " + doesNot(len(l.failing)) + " build"
		}
	case l.queued:
		r.State, r.Text, r.Job.Step, r.Can.Stop = activity.StateQueued, "Checking that each group builds", "After the check running now", true
	default:
		r.State, r.Text, r.Can.Stop = activity.StateRunning, "Checking that each group builds", true
	}
	return r
}

func groupsWord(n int) string {
	if n == 1 {
		return "1 group"
	}
	return fmt.Sprintf("%d groups", n)
}

func notBuilding(n int) string {
	if n == 1 {
		return "1 does not build"
	}
	return fmt.Sprintf("%d do not build", n)
}

func doesNot(n int) string {
	if n == 1 {
		return "does not"
	}
	return "do not"
}
