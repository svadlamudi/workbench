//go:build darwin || linux

package tickets

import (
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// mergeSaid is a run's record as a line: state, text, also, step, n of, can, ask.
func mergeSaid(r activity.Record) string {
	can := ""
	if r.Can.Stop {
		can += " stop"
	}
	if r.Can.Retry {
		can += " retry"
	}
	return strings.Join([]string{r.State, r.Text, r.Also, r.Job.Step, strconv.Itoa(r.Job.N) + "/" + strconv.Itoa(r.Job.Of), strings.TrimSpace(can), r.Ask}, " | ")
}

func TestMergeRecord(t *testing.T) {
	step := func(url, state, detail string) MergeRunStep {
		return MergeRunStep{URL: url, State: state, Detail: detail}
	}
	cases := []struct {
		name string
		run  MergeRun
		want string
	}{
		{name: "starting", run: MergeRun{Steps: []MergeRunStep{step(webPR, MergeStepPending, ""), step(apiPR, MergeStepPending, "")}},
			want: "running | Merging 2 PRs in order |  | web#7: next | 0/2 |  | "},
		{name: "waiting on CI is waiting, not running", run: MergeRun{Steps: []MergeRunStep{step(webPR, MergeStepMerged, ""), step(apiPR, MergeStepWaitingCI, "CI running")}},
			want: "waiting | Merging 2 PRs in order |  | api#41: CI running | 1/2 |  | "},
		{name: "GitHub unread is waiting too", run: MergeRun{Steps: []MergeRunStep{step(webPR, MergeStepWaitingCI, "could not read it from GitHub: timeout")}},
			want: "waiting | Merging 1 PR in order |  | web#7: could not read it from GitHub: timeout | 0/1 |  | "},
		{name: "merging", run: MergeRun{Steps: []MergeRunStep{step(webPR, MergeStepMerging, "")}},
			want: "running | Merging 1 PR in order |  | web#7: merging | 0/1 |  | "},
		{name: "merged, GitHub to report it", run: MergeRun{Steps: []MergeRunStep{step(webPR, MergeStepMerging, "merged; waiting for GitHub to report it")}},
			want: "running | Merging 1 PR in order |  | web#7: merged; waiting for GitHub to report it | 0/1 |  | "},
		{name: "paused by you", run: MergeRun{Paused: true, Steps: []MergeRunStep{step(webPR, MergeStepMerged, ""), step(apiPR, MergeStepPending, "paused")}},
			want: "waiting | Merge paused before api#41 | Resume merge on its PRs tab |  | 1/2 |  | "},
		{name: "paused by a restart", run: MergeRun{Paused: true, PausedBy: MergePausedByRestart, Steps: []MergeRunStep{step(webPR, MergeStepWaitingCI, "CI running")}},
			want: "waiting | Merge paused before web#7 | Workbench restarted: resume merge on its PRs tab |  | 0/1 |  | "},
		{name: "failed: the ask's, with Retry", run: MergeRun{Key: mergeKy, Steps: []MergeRunStep{step(webPR, MergeStepMerged, ""), step(apiPR, MergeStepFailed, "x")},
			Failed: &MergeRunFailure{URL: apiPR, Reason: "CI failed on acme/api#41 (test)"}},
			want: "failed | Not merged: CI failed on acme/api#41 (test) | Merged 1 of 2 before it stopped |  | 1/2 | retry | merge:PROJ-12"},
		{name: "failed at the first", run: MergeRun{Key: mergeKy, Steps: []MergeRunStep{step(webPR, MergeStepFailed, "x")}, Failed: &MergeRunFailure{URL: webPR, Reason: "acme/web#7 is a draft"}},
			want: "failed | Not merged: acme/web#7 is a draft |  |  | 0/1 | retry | merge:PROJ-12"},
		{name: "done", run: MergeRun{Done: true, Steps: []MergeRunStep{step(webPR, MergeStepMerged, ""), step(apiPR, MergeStepMerged, ""), step(docsPR, MergeStepMerged, "")}},
			want: "done | Merged 3 PRs |  |  | 3/3 |  | "},
		{name: "all merged, not yet marked done", run: MergeRun{Steps: []MergeRunStep{step(webPR, MergeStepMerged, "")}},
			want: "done | Merged 1 PR |  |  | 1/1 |  | "},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if c.run.Key == "" {
				c.run.Key = mergeKy
			}
			got := mergeRecord(&c.run, "/spaces/PROJ-12")
			if s := mergeSaid(got); s != c.want {
				t.Errorf("\n got %s\nwant %s", s, c.want)
			}
			if got.Key != mergeKy || got.Place == nil || got.Place.View != "prs" || got.Place.Ref != mergeKy || got.Go == nil || got.Go.Label != "Open PRs" || string(got.Go.Args) != `{"path":"/spaces/PROJ-12"}` {
				t.Errorf("key %q place %+v go %+v", got.Key, got.Place, got.Go)
			}
		})
	}
	if r := mergeRecord(&MergeRun{Key: mergeKy, Done: true, Steps: []MergeRunStep{step(webPR, MergeStepMerged, "")}}, ""); r.Go != nil {
		t.Errorf("a ticket with no workspace has Open %+v", r.Go)
	}
}

// mergePuts is the run's records as a store of their own keeps them, in order, each kept once
// more than the one before it: a run says the same each time it looks.
type mergePuts struct {
	mu   sync.Mutex
	pub  *activity.Publisher
	refs []string
	said []string
}

func newMergePuts(t *testing.T) *mergePuts {
	t.Helper()
	store := activity.New(activity.Options{})
	p := &mergePuts{pub: store.Publish(activity.Source{Name: mergeJobName})}
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	return p
}

func (p *mergePuts) put(ref string, r activity.Record) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if s := mergeSaid(p.pub.Put(ref, r)); len(p.said) == 0 || p.said[len(p.said)-1] != s {
		p.said, p.refs = append(p.said, s), append(p.refs, ref)
	}
}

func (p *mergePuts) lines() ([]string, []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.said), slices.Clone(p.refs)
}

// A run says its record each time it is saved: waiting while CI runs, running as it merges, done;
// a failure the ask's, and its Retry runs the same record again.
func TestMergeRunPublishes(t *testing.T) {
	t.Parallel()
	gh := newFakeGH(map[string][]github.PRStatus{
		webPR: rows(row(webPR, "OPEN", "running"), open(webPR)),
		apiPR: rows(withFailing(row(apiPR, "OPEN", "red"), "test"), open(apiPR)),
	})
	m := testRuns(t, t.TempDir(), gh)
	puts := newMergePuts(t)
	m.publish = puts.put
	run, err := m.start(mergeKy, []string{webPR, apiPR}, "")
	if err != nil {
		t.Fatal(err)
	}
	until(t, "the run stops at api", settled(m))
	if err := retryMergeRef(m, mergeKy+"@"+run.Started); err != nil {
		t.Fatal(err)
	}
	until(t, "the retried run ends", func() bool { r, _ := m.get(mergeKy); return r.Done })
	said, refs := puts.lines()
	want := []string{
		"running | Merging 2 PRs in order |  | web#7: next | 0/2 |  | ",
		"waiting | Merging 2 PRs in order |  | web#7: CI running | 0/2 |  | ",
		"running | Merging 2 PRs in order |  | web#7: merging | 0/2 |  | ",
		"running | Merging 2 PRs in order |  | web#7: merged; waiting for GitHub to report it | 0/2 |  | ",
		"running | Merging 2 PRs in order |  | api#41: next | 1/2 |  | ",
		"failed | Not merged: CI failed on acme/api#41 (test) | Merged 1 of 2 before it stopped |  | 1/2 | retry | merge:PROJ-12",
		"running | Merging 2 PRs in order |  | api#41: next | 1/2 |  | ",
		"running | Merging 2 PRs in order |  | api#41: merging | 1/2 |  | ",
		"running | Merging 2 PRs in order |  | api#41: merged; waiting for GitHub to report it | 1/2 |  | ",
		"done | Merged 2 PRs |  |  | 2/2 |  | ",
	}
	if !slices.Equal(said, want) {
		t.Errorf("said\n  %s\nwant\n  %s", strings.Join(said, "\n  "), strings.Join(want, "\n  "))
	}
	for _, ref := range refs {
		if ref != mergeKy+"@"+run.Started {
			t.Errorf("ref %q, want one ref for the run, %s@%s", ref, mergeKy, run.Started)
		}
	}
	if err := retryMergeRef(m, mergeKy+"@2001-01-01T00:00:00Z"); err == nil || !strings.Contains(err.Error(), "not this one any more") {
		t.Errorf("Retry of a run gone by = %v", err)
	}
}

// A poll that finds the run as it was saves it again and says the same: the store's rev stays.
func TestMergeRunPollsThatChangeNothingKeepTheRev(t *testing.T) {
	t.Parallel()
	waits := rows(row(webPR, "OPEN", "running"), row(webPR, "OPEN", "running"), row(webPR, "OPEN", "running"), row(webPR, "OPEN", "running"), open(webPR))
	m := testRuns(t, t.TempDir(), newFakeGH(map[string][]github.PRStatus{webPR: waits}))
	store := activity.New(activity.Options{})
	p := store.Publish(activity.Source{Name: mergeJobName})
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	type put struct {
		said  string
		moved bool
	}
	var mu sync.Mutex
	var puts []put
	m.publish = func(ref string, r activity.Record) {
		mu.Lock()
		defer mu.Unlock()
		rev := store.Rev()
		got := p.Put(ref, r)
		puts = append(puts, put{said: mergeSaid(got), moved: store.Rev() != rev})
	}
	if _, err := m.start(mergeKy, []string{webPR}, ""); err != nil {
		t.Fatal(err)
	}
	until(t, "the run ends", func() bool { r, _ := m.get(mergeKy); return r.Done })
	mu.Lock()
	defer mu.Unlock()
	same, waiting := 0, "waiting | Merging 1 PR in order |  | web#7: CI running | 0/1 |  | "
	for i, x := range puts {
		repeat := i > 0 && x.said == puts[i-1].said
		if repeat {
			same++
		}
		if x.moved == repeat {
			t.Errorf("put %d (%s) moved the rev %v, said the same as the one before %v", i, x.said, x.moved, repeat)
		}
	}
	if n := slices.IndexFunc(puts, func(x put) bool { return x.said == waiting }); n < 0 || same < 3 {
		t.Errorf("%d polls said the same, want 3 or more (the waits on CI): %+v", same, puts)
	}
}

// A run cut off by a restart says it is paused by it.
func TestMergeRunPublishesItsRestart(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	m := testRuns(t, dir, newFakeGH(map[string][]github.PRStatus{webPR: rows(row(webPR, "OPEN", "running"))}))
	if _, err := m.start(mergeKy, []string{webPR}, ""); err != nil {
		t.Fatal(err)
	}
	until(t, "web waits for CI", func() bool { r, _ := m.get(mergeKy); return r.Steps[0].State == MergeStepWaitingCI })
	m.stop(time.Now().Add(5 * time.Second))
	again := testRuns(t, dir, newFakeGH(nil))
	puts := newMergePuts(t)
	again.publish = puts.put
	again.pauseCutOff()
	said, _ := puts.lines()
	if want := []string{"waiting | Merge paused before web#7 | Workbench restarted: resume merge on its PRs tab |  | 0/1 |  | "}; !slices.Equal(said, want) {
		t.Errorf("said %q, want %q", said, want)
	}

	rec := activity.Record{State: activity.StateRunning, Text: "Merging 1 PR in order", Can: activity.Can{Stop: true}, Job: &activity.Job{Step: "web#7: merging"}}
	mergeRestarted(&rec)
	if rec.State != activity.StateWaiting || rec.Also != mergeResumeRestarted || rec.Can != (activity.Can{}) || rec.Job.Step != "" {
		t.Errorf("a running record kept over a restart = %+v", rec)
	}
	for _, state := range []string{activity.StateWaiting, activity.StateFailed, activity.StateDone} {
		r := activity.Record{State: state, Text: "x", Job: &activity.Job{}}
		if mergeRestarted(&r); r.State != state || r.Also != "" {
			t.Errorf("a %s record kept over a restart = %+v", state, r)
		}
	}
}

// On a server, a merge run is a merge.run record of the store: GET /api/activity lists it, and the
// list's Retry goes to the run (which refuses a record of a run gone by).
func TestMergeRunOnServerIsARecord(t *testing.T) {
	e, _ := github.NewGitHubWriteEnv(t)
	m := mergeRunsOf(e.Srv)
	if m == nil || m.publish == nil {
		t.Fatal("no merge runs publishing on the server")
	}
	m.mu.Lock()
	r := &MergeRun{Key: "T-9", Method: "squash", Order: []string{webPR}, Started: "2026-12-22T10:00:00Z", Steps: []MergeRunStep{{URL: webPR, State: MergeStepPending}}}
	m.runs["T-9"] = r
	m.save(r)
	r.Steps[0].State, r.Failed = MergeStepFailed, &MergeRunFailure{URL: webPR, Reason: "acme/web#7 is a draft"}
	m.save(r)
	m.mu.Unlock()
	rec := testkit.Call(t, e.Mux, "GET", "/api/activity", nil)
	got := testkit.Decode[struct{ Records []activity.Record }](t, rec).Records
	i := slices.IndexFunc(got, func(r activity.Record) bool { return r.Job != nil && r.Job.Name == mergeJobName })
	if i < 0 || got[i].Key != "T-9" || got[i].State != activity.StateFailed || got[i].Ask != "merge:T-9" || !got[i].Can.Retry {
		t.Fatalf("records: %s", rec.Body)
	}
	m.mu.Lock()
	r.Started = "2026-12-22T11:00:00Z" // a newer run of the ticket
	m.mu.Unlock()
	rec = testkit.Call(t, e.Mux, "POST", "/api/activity/"+got[i].ID+"/retry", nil)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "T-9's merge run is not this one any more") {
		t.Errorf("retry of a run gone by: %d %s", rec.Code, rec.Body)
	}
}
