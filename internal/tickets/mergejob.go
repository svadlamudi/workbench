//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// mergejob.go: a merge run as a record of the activity store (a source, activity.Publish; bg-work
// round 6). The run does what it did; each time it is saved, its record says how it stands. A run
// waiting on a PR's CI is waiting, which the bell lists but does not spin for: a merge can wait on
// CI for hours. Paused, by you or by a restart, it is waiting too, until Resume merge on its PRs tab.
// Failed, it is the ask's (mergeasks.go): its record carries the ask's id, so the bell leaves it to
// Home, and its Retry is the ask's Retry. Pause stays on the PRs tab: the record offers no Stop.
// Open PRs lands on the ticket's PRs tab, on Merge, where the run's line is (prs.js, CB.jobs.pane).

const mergeJobName = "merge.run"

var mergePubs serverpkg.PerServer // *serverpkg.Server -> *activity.Publisher

// publishMergeRuns tells the server's store of its merge runs, in the route registrar: before the
// store starts, which reads a run's record kept over a restart as paused (mergeRestarted).
func publishMergeRuns(s *serverpkg.Server) {
	of := func() *mergeRuns { return mergeRunsOf(s) }
	p := activity.Of(s).Publish(activity.Source{
		Name:      mergeJobName,
		Retry:     func(_ *http.Request, ref string) error { return retryMergeRef(of(), ref) },
		Restarted: mergeRestarted,
	})
	mergePubs.Store(s, p)
}

// mergePublisher is the put the server's runs say each change with, nil without a store.
func mergePublisher(s *serverpkg.Server) func(ref string, r activity.Record) {
	if p, ok := mergePubs.Load(s); ok {
		return func(ref string, r activity.Record) { p.(*activity.Publisher).Put(ref, r) }
	}
	return nil
}

// mergeRef names a run in the store: its ticket and when it started, so a new run of the ticket is
// a new record.
func mergeRef(r *MergeRun) string { return r.Key + "@" + r.Started }

// retryMergeRef is the list's Retry of a failed run: the ask's Retry, for the run the record is of.
func retryMergeRef(m *mergeRuns, ref string) error {
	key, started, ok := strings.Cut(ref, "@")
	if m == nil || !ok {
		return fmt.Errorf("the merge runs are off")
	}
	if run, found := m.get(key); !found || run.Started != started {
		return fmt.Errorf("%s's merge run is not this one any more: start it again from its PRs tab", key)
	}
	_, err := m.retry(key)
	return err
}

// mergeRestarted is a run's record kept over a restart, before the run says anything: one that was
// running is paused by the restart, as pauseCutOff pauses the run (its Put says the same at once).
func mergeRestarted(r *activity.Record) {
	if r.State != activity.StateRunning && r.State != activity.StateQueued {
		return
	}
	r.State, r.Also, r.Can = activity.StateWaiting, mergeResumeRestarted, activity.Can{}
	if r.Job != nil {
		r.Job.Step = ""
	}
}

const (
	mergeResume          = "Resume merge on its PRs tab"
	mergeResumeRestarted = "Workbench restarted: resume merge on its PRs tab"
)

// mergeRecord is the record of run r, its ticket's workspace at space ("" for none).
func mergeRecord(r *MergeRun, space string) activity.Record {
	n, of := r.merged(), len(r.Steps)
	rec := activity.Record{Key: r.Key, Place: &activity.Place{View: "prs", Ref: r.Key}, Job: &activity.Job{N: n, Of: of}}
	if space != "" {
		args, _ := json.Marshal(map[string]string{"path": space})
		rec.Go = &activity.Go{Label: "Open PRs", View: "workspace", Args: args}
	}
	i := r.at()
	switch {
	case r.Done || i < 0:
		rec.State, rec.Text = activity.StateDone, "Merged "+prsWord(of)
	case r.Failed != nil:
		rec.State, rec.Text, rec.Ask, rec.Can.Retry = activity.StateFailed, "Not merged: "+r.Failed.Reason, MergeAskPrefix+r.Key, true
		if n > 0 {
			rec.Also = fmt.Sprintf("Merged %d of %d before it stopped", n, of)
		}
	case r.Paused:
		rec.State, rec.Text, rec.Also = activity.StateWaiting, "Merge paused before "+prShort(r.Steps[i].URL), mergeResume
		if r.PausedBy == MergePausedByRestart {
			rec.Also = mergeResumeRestarted
		}
	default:
		s := r.Steps[i]
		rec.State, rec.Text, rec.Job.Step = activity.StateRunning, "Merging "+prsWord(of)+" in order", prShort(s.URL)+": "+mergeStepWords(s)
		if s.State == MergeStepWaitingCI {
			rec.State = activity.StateWaiting
		}
	}
	return rec
}

func prsWord(n int) string {
	if n == 1 {
		return "1 PR"
	}
	return strconv.Itoa(n) + " PRs"
}

// mergeStepWords is what the step a run is on does now.
func mergeStepWords(s MergeRunStep) string {
	switch {
	case s.Detail != "":
		return s.Detail
	case s.State == MergeStepMerging:
		return "merging"
	}
	return "next"
}

// prShort names a PR as NAME#N, its owner left out.
func prShort(url string) string {
	if !keys.ValidPRURL(url) {
		return url
	}
	row := github.PRRowOf(url)
	_, name, _ := strings.Cut(row.Repo, "/")
	return name + "#" + strconv.Itoa(row.Number)
}
