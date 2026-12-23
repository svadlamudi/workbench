package activity

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// jobEnv is a store over a file with its runner, and a run whose steps the test hands it one at a
// time (gate), so nothing waits on a clock.
type jobEnv struct {
	t       *testing.T
	file    string
	a       *Activity
	js      *Jobs
	settled chan string
	now     func() time.Time // the store's clock, when a test sets it
}

func newJobEnv(t *testing.T, kinds map[string]JobKind) *jobEnv {
	t.Helper()
	e := &jobEnv{t: t, file: filepath.Join(t.TempDir(), "activity.json"), settled: make(chan string, 16)}
	e.start(kinds)
	return e
}

// start makes the store and its runner over the env's file and loads it: a restart, the second time.
func (e *jobEnv) start(kinds map[string]JobKind) {
	e.a = New(Options{File: e.file, Now: e.now})
	e.js = NewJobs(e.a)
	e.js.settled = func(id string) { e.settled <- id }
	for name, k := range kinds {
		e.js.Kind(name, k)
	}
	if err := e.a.Start(); err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(func() { e.js.Shutdown(time.Now().Add(5 * time.Second)) })
}

func (e *jobEnv) waitEnd(id string) Record {
	e.t.Helper()
	select {
	case got := <-e.settled:
		if got != id {
			e.t.Fatalf("%s ended, want %s", got, id)
		}
	case <-time.After(30 * time.Second):
		e.t.Fatalf("%s never ended", id)
	}
	return e.get(id)
}

// waitEnds waits for each of ids to end, in whatever order they do.
func (e *jobEnv) waitEnds(ids ...string) {
	e.t.Helper()
	left := map[string]bool{}
	for _, id := range ids {
		left[id] = true
	}
	for len(left) > 0 {
		select {
		case got := <-e.settled:
			if !left[got] {
				e.t.Fatalf("%s ended, want one of %v", got, left)
			}
			delete(left, got)
		case <-time.After(30 * time.Second):
			e.t.Fatalf("%v never ended", left)
		}
	}
}

func (e *jobEnv) get(id string) Record {
	e.t.Helper()
	r, _, ok := e.a.Get(id)
	if !ok {
		e.t.Fatalf("record %s is gone", id)
	}
	return r
}

// gated is a run that does each of steps once the test sends on gate, then ends with res and err.
func gated(gate chan func(*Run), res Result, err error) RunFunc {
	return func(ctx context.Context, j *Run) (Result, error) {
		for {
			select {
			case f, ok := <-gate:
				if !ok {
					return res, err
				}
				f(j)
			case <-ctx.Done():
				return Result{Text: "Stopped: made 1 of 2"}, ctx.Err()
			}
		}
	}
}

// step hands the run one step and waits until it is done.
func step(gate chan func(*Run), f func(*Run)) {
	done := make(chan struct{})
	gate <- func(j *Run) { f(j); close(done) }
	<-done
}

var addKind = map[string]JobKind{"thing.add": {Stop: true, Heavy: "", Again: func(*http.Request, Record, *Request) (RunFunc, error) {
	return func(context.Context, *Run) (Result, error) { return Result{Text: "Added it again"}, nil }, nil
}}}

func TestJobsRunToTheirEnd(t *testing.T) {
	type want struct {
		state, text, also string
		retry, seen       bool
	}
	cases := []struct {
		name string
		res  Result
		err  error
		want want
	}{
		{"done with its words", Result{Text: "Made its workspace: 3 worktrees", Go: &Go{Label: "Open workspace", View: "workspace"}}, nil, want{StateDone, "Made its workspace: 3 worktrees", "", false, false}},
		{"done keeps its running words with none", Result{}, nil, want{StateDone, "Making its workspace", "", false, false}},
		{"failed with its words and a second line", Result{Text: "Not made: the disk is full", Also: "edge was made and kept"}, errors.New("disk full"), want{StateFailed, "Not made: the disk is full", "edge was made and kept", true, false}},
		{"failed with the error's words, a capital first", Result{}, errors.New("git said no"), want{StateFailed, "Git said no", "", true, false}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := newJobEnv(t, addKind)
			gate := make(chan func(*Run))
			r, joined, err := e.js.Start(Spec{Name: "thing.add", Key: "PROJ-12", Place: &Place{View: "board"}, Text: "Making its workspace", Usually: time.Minute,
				Request: &Request{Method: "POST", URL: "/api/things", Body: json.RawMessage(`{"a":1}`)}}, gated(gate, tc.res, tc.err))
			if err != nil || joined {
				t.Fatalf("Start = %v, joined %v", err, joined)
			}
			if r.Kind != KindJob || r.State != StateRunning || r.Job.Name != "thing.add" || r.Job.Usually != 60000 || !r.Can.Stop || r.Can.Retry {
				t.Fatalf("started %+v %+v", r, r.Job)
			}
			step(gate, func(j *Run) {
				j.Step("a worktree per repo")
				j.Count(1, 3)
				j.Parts([]Part{{Key: "api", State: "done"}, {Key: "web", State: "running"}})
			})
			mid := e.get(r.ID)
			if mid.Job.Step != "a worktree per repo" || mid.Job.N != 1 || mid.Job.Of != 3 || len(mid.Job.Parts) != 2 || mid.Job.Parts[1].Key != "web" {
				t.Fatalf("mid-run %+v", mid.Job)
			}
			close(gate)
			got := e.waitEnd(r.ID)
			g := want{got.State, got.Text, got.Also, got.Can.Retry, got.Seen}
			if g != tc.want || got.Can.Stop || got.Ended == 0 || got.Job.Step != "" {
				t.Fatalf("ended %+v, want %+v (stop %v, ended %d, step %q)", g, tc.want, got.Can.Stop, got.Ended, got.Job.Step)
			}
			if tc.res.Go != nil && (got.Go == nil || got.Go.Label != "Open workspace") {
				t.Fatalf("go %+v", got.Go)
			}
		})
	}
}

func TestJobsJoinLockAndQueue(t *testing.T) {
	e := newJobEnv(t, map[string]JobKind{"space.create": {Heavy: "worktrees"}})
	gates := make([]chan func(*Run), 4)
	ids := make([]string, 4)
	for i := range gates {
		gates[i] = make(chan func(*Run))
	}
	r0, _, err := e.js.Start(Spec{Name: "space.create", Key: "PROJ-1", Text: "Making PROJ-1's workspace", Join: "PROJ-1", Lock: []string{"PROJ-1"}}, gated(gates[0], Result{}, nil))
	if err != nil {
		t.Fatal(err)
	}
	ids[0] = r0.ID

	again, joined, err := e.js.Start(Spec{Name: "space.create", Key: "PROJ-1", Join: "PROJ-1"}, gated(gates[3], Result{}, nil))
	if err != nil || !joined || again.ID != r0.ID {
		t.Fatalf("the same start again: %v, joined %v, id %s want %s", err, joined, again.ID, r0.ID)
	}
	_, _, err = e.js.Start(Spec{Name: "cleanup", Key: "PROJ-1", Lock: []string{"PROJ-1"}}, gated(gates[3], Result{}, nil))
	var refused *Refused
	if !errors.As(err, &refused) || refused.By.ID != r0.ID || err.Error() != "PROJ-1 is busy: making PROJ-1's workspace" {
		t.Fatalf("a start needing what a job locks: %v", err)
	}

	for i := 1; i < 3; i++ {
		r, _, err := e.js.Start(Spec{Name: "space.create", Key: "PROJ-" + string(rune('1'+i)), Text: "Making it"}, gated(gates[i], Result{}, nil))
		if err != nil {
			t.Fatal(err)
		}
		ids[i] = r.ID
	}
	if got := e.get(ids[1]); got.State != StateRunning {
		t.Fatalf("the second heavy job: %s", got.State)
	}
	if got := e.get(ids[2]); got.State != StateQueued || got.Job.Step != "Waiting for 2 others" {
		t.Fatalf("the third heavy job: %s %q", got.State, got.Job.Step)
	}
	close(gates[0])
	e.waitEnd(ids[0])
	step(gates[2], func(*Run) {}) // it runs: it takes a step
	if got := e.get(ids[2]); got.State != StateRunning || got.Job.Step != "" {
		t.Fatalf("once one ended the queued one runs: %s %q", got.State, got.Job.Step)
	}
	close(gates[1])
	close(gates[2])
	e.waitEnds(ids[1], ids[2])
}

func TestJobsStop(t *testing.T) {
	e := newJobEnv(t, map[string]JobKind{"thing.add": {Stop: true, Heavy: "h"}, "push": {}})
	gate := make(chan func(*Run))
	r, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding", Request: &Request{Method: "POST", URL: "/x"}}, gated(gate, Result{}, nil))
	step(gate, func(*Run) {})

	stop := func(id string) (int, string) {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/activity/"+id+"/stop", nil)
		req.SetPathValue("id", id)
		e.a.dispatch(w, req, "stop")
		return w.Code, w.Body.String()
	}
	code, body := stop(r.ID)
	if code != http.StatusAccepted || !strings.Contains(body, "Stopping after this step") {
		t.Fatalf("stop = %d %s", code, body)
	}
	got := e.waitEnd(r.ID)
	if got.State != StateStopped || !got.Seen || got.Text != "Stopped: made 1 of 2" || got.Can.Stop || got.Can.Retry {
		t.Fatalf("stopped: %+v", got)
	}
	if code, body := stop(r.ID); code != http.StatusConflict {
		t.Fatalf("stopping it again = %d %s", code, body)
	}

	// queued, stopped before it ran
	gates := []chan func(*Run){make(chan func(*Run)), make(chan func(*Run)), make(chan func(*Run))}
	var ids []string
	for _, g := range gates {
		x, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding"}, gated(g, Result{}, nil))
		ids = append(ids, x.ID)
	}
	if code, _ := stop(ids[2]); code != http.StatusAccepted {
		t.Fatalf("stop of a queued job = %d", code)
	}
	if got := e.waitEnd(ids[2]); got.State != StateStopped || got.Text != "Stopped" {
		t.Fatalf("a queued job stopped: %s %q", got.State, got.Text)
	}
	close(gates[0])
	close(gates[1])
	e.waitEnds(ids[0], ids[1])

	p, _, _ := e.js.Start(Spec{Name: "push", Text: "Pushing"}, gated(gate, Result{}, nil))
	if code, body := stop(p.ID); code != http.StatusConflict || !strings.Contains(body, "cannot be stopped") {
		t.Fatalf("stop of a kind that cannot stop = %d %s", code, body)
	}
	close(gate)
	e.waitEnd(p.ID)
}

// The answer to a start is the job's first record, its parts as the spec gave them, though its run
// changes them at once: read after the run began, a busy machine answered a step in (jobrace). The
// test holds Start after it launched the run until the run changed its parts.
func TestJobsStartAnswersItsFirstRecord(t *testing.T) {
	e := newJobEnv(t, nil)
	changed, gate := make(chan struct{}), make(chan func(*Run))
	e.js.launched = func(string) {
		select {
		case <-changed:
		case <-time.After(10 * time.Second):
			t.Error("the run never changed its parts")
		}
	}
	run := func(ctx context.Context, j *Run) (Result, error) {
		j.Parts([]Part{{Key: "KEY-1", State: "running", Text: "Doing KEY-1"}, {Key: "KEY-2", State: "queued"}})
		close(changed)
		return gated(gate, Result{Text: "Did 2"}, nil)(ctx, j)
	}
	r, _, err := e.js.Start(Spec{Name: "thing.do", Text: "Doing 2", Of: 2, Parts: []Part{{Key: "KEY-1", State: "queued"}, {Key: "KEY-2", State: "queued"}}}, run)
	if err != nil {
		t.Fatal(err)
	}
	if got := r.Job.Parts; !slices.Equal(got, []Part{{Key: "KEY-1", State: "queued"}, {Key: "KEY-2", State: "queued"}}) {
		t.Errorf("the answer's parts: %+v, want both queued", got)
	}
	if got := e.get(r.ID).Job.Parts[0].State; got != "running" {
		t.Errorf("the record after the run changed it: %s, want running", got)
	}
	close(gate)
	e.waitEnd(r.ID)
}

func TestJobsRetry(t *testing.T) {
	e := newJobEnv(t, addKind)
	retry := func(id string) (int, string) {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/activity/"+id+"/retry", nil)
		req.SetPathValue("id", id)
		e.a.dispatch(w, req, "retry")
		return w.Code, w.Body.String()
	}
	gate := make(chan func(*Run))
	r, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding", Request: &Request{Method: "POST", URL: "/x"}}, gated(gate, Result{Text: "Not added: no"}, errors.New("no")))
	if code, _ := retry(r.ID); code != http.StatusConflict {
		t.Fatalf("retry of a running job = %d", code)
	}
	close(gate)
	failed := e.waitEnd(r.ID)
	if !failed.Can.Retry {
		t.Fatalf("failed, no retry: %+v", failed)
	}
	e.a.seen([]string{r.ID}, "")
	code, body := retry(r.ID)
	if code != http.StatusAccepted || !strings.Contains(body, `"state":"running"`) {
		t.Fatalf("retry = %d %s", code, body)
	}
	got := e.waitEnd(r.ID)
	if got.ID != r.ID || got.State != StateDone || got.Text != "Added it again" || got.Seen || got.Ended < failed.Ended || got.Can.Retry {
		t.Fatalf("after the retry, the same record: %+v", got)
	}

	// a kind with no Again, and a job with no kept request, cannot run again
	e.js.Kind("once", JobKind{})
	o, _, _ := e.js.Start(Spec{Name: "once", Text: "Once", Request: &Request{Method: "POST", URL: "/x"}}, func(context.Context, *Run) (Result, error) { return Result{}, errors.New("no") })
	if got := e.waitEnd(o.ID); got.Can.Retry {
		t.Fatalf("a kind with no Again offers Retry: %+v", got)
	}
	if code, body := retry(o.ID); code != http.StatusConflict || !strings.Contains(body, "start it anew") {
		t.Fatalf("retry of a kind with no Again = %d %s", code, body)
	}
	n, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding"}, func(context.Context, *Run) (Result, error) { return Result{}, errors.New("no") })
	if got := e.waitEnd(n.ID); got.Can.Retry {
		t.Fatalf("a job with no kept request offers Retry: %+v", got)
	}
}

// A Retry is a run of its own: the record's at is when the Retry started it, so its time (the dialog's
// "Made 2 groups 13s", the bell's clock) counts that run alone, not from the first.
func TestJobsRetryCountsFromItsOwnStart(t *testing.T) {
	t0 := time.UnixMilli(1_700_000_000_000)
	at := t0
	e := &jobEnv{t: t, file: filepath.Join(t.TempDir(), "activity.json"), settled: make(chan string, 16), now: func() time.Time { return at }}
	e.start(addKind)
	r, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding", Request: &Request{Method: "POST", URL: "/x"}}, func(context.Context, *Run) (Result, error) { return Result{Text: "Not added: no"}, errors.New("no") })
	if failed := e.waitEnd(r.ID); failed.At != t0.UnixMilli() || !failed.Can.Retry {
		t.Fatalf("the first run: %+v", failed)
	}
	at = t0.Add(13 * time.Second)
	run, err := e.js.Again(r.ID, func(context.Context, *Run) (Result, error) { return Result{Text: "Added it again"}, nil })
	if err != nil || run.At != at.UnixMilli() {
		t.Fatalf("the Retry's record = %+v, %v; want at %d", run, err, at.UnixMilli())
	}
	if got := e.waitEnd(r.ID); got.State != StateDone || got.At != at.UnixMilli() || got.Ended-got.At != 0 {
		t.Fatalf("after the Retry: at %d, ended %d (took %dms); want at %d, took 0", got.At, got.Ended, got.Ended-got.At, at.UnixMilli())
	}
}

// A kind's NoRetry, when it gives a reason, takes Retry off a record however it ended, failed, stopped
// or cut off by a restart, and says why on its second line; the retry route refuses it with that why.
func TestJobsNoRetry(t *testing.T) {
	kinds := map[string]JobKind{"thing.make": {Stop: true, Again: addKind["thing.add"].Again, NoRetry: func(r Record) string {
		if r.Job != nil && len(r.Job.Parts) > 0 && r.Job.Parts[0].State == "done" {
			return "P1 is made already"
		}
		return ""
	}}}
	for _, c := range []struct {
		name, end string
		made      bool
		state     string
		retry     bool
		also      string
	}{
		{name: "failed with nothing made", end: "fail", state: StateFailed, retry: true, also: "Undid P0"},
		{name: "failed with a part made", end: "fail", made: true, state: StateFailed, also: "Undid P0; P1 is made already"},
		{name: "stopped with nothing made", end: "stop", state: StateStopped, retry: true},
		{name: "stopped with a part made", end: "stop", made: true, state: StateStopped, also: "P1 is made already"},
		{name: "restarted with nothing made", end: "restart", state: StateFailed, retry: true},
		{name: "restarted with a part made", end: "restart", made: true, state: StateFailed, also: "P1 is made already"},
	} {
		t.Run(c.name, func(t *testing.T) {
			e := newJobEnv(t, kinds)
			gate := make(chan func(*Run))
			r, _, _ := e.js.Start(Spec{Name: "thing.make", Text: "Making", Request: &Request{Method: "POST", URL: "/x"}}, gated(gate, Result{Text: "Not made", Also: "Undid P0"}, errors.New("no")))
			state := "queued"
			if c.made {
				state = "done"
			}
			step(gate, func(j *Run) { j.Parts([]Part{{Key: "P1", State: state}}) })
			switch c.end {
			case "fail":
				close(gate)
			case "stop":
				if _, err := e.js.Stop(r.ID); err != nil {
					t.Fatal(err)
				}
			case "restart":
				e.js.Shutdown(time.Now().Add(5 * time.Second))
				e.start(kinds)
			}
			got := e.get(r.ID)
			if c.end != "restart" {
				got = e.waitEnd(r.ID)
			}
			if got.State != c.state || got.Can.Retry != c.retry || got.Also != c.also {
				t.Fatalf("ended: %s retry %v also %q; want %s retry %v also %q", got.State, got.Can.Retry, got.Also, c.state, c.retry, c.also)
			}
			if c.retry {
				return
			}
			w := httptest.NewRecorder()
			req := httptest.NewRequest("POST", "/api/activity/"+r.ID+"/retry", nil)
			req.SetPathValue("id", r.ID)
			e.a.dispatch(w, req, "retry")
			if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "P1 is made already") {
				t.Errorf("retry = %d %s, want 409 P1 is made already", w.Code, w.Body)
			}
		})
	}
}

func TestJobsRestartFailsWhatRan(t *testing.T) {
	kinds := map[string]JobKind{"thing.add": addKind["thing.add"], "once": {}}
	e := newJobEnv(t, kinds)
	block := make(chan func(*Run))
	running, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding", Request: &Request{Method: "POST", URL: "/x", Body: json.RawMessage(`{"a":1}`)}}, gated(block, Result{}, nil))
	step(block, func(j *Run) { j.Step("reading") })
	plain, _, _ := e.js.Start(Spec{Name: "once", Text: "Once", Request: &Request{Method: "POST", URL: "/y"}}, gated(make(chan func(*Run)), Result{}, nil))
	done, _, _ := e.js.Start(Spec{Name: "once", Text: "Quick"}, func(context.Context, *Run) (Result, error) { return Result{Text: "Done quick"}, nil })
	e.waitEnd(done.ID)

	e.js.Shutdown(time.Now().Add(5 * time.Second))
	if got := e.get(running.ID); got.State != StateRunning {
		t.Fatalf("Workbench stopping left %s, want it as it was for the restart to say", got.State)
	}
	e.start(kinds)
	got := e.get(running.ID)
	if got.State != StateFailed || got.Text != RestartedText || got.Seen || !got.Can.Retry || got.Can.Stop || got.Job.Step != "" || got.Ended == 0 {
		t.Fatalf("a running job after a restart: %+v %+v", got, got.Job)
	}
	if got := e.get(plain.ID); got.State != StateFailed || got.Can.Retry {
		t.Fatalf("a job whose kind cannot run again, after a restart: %+v", got)
	}
	if got := e.get(done.ID); got.State != StateDone || got.Text != "Done quick" {
		t.Fatalf("an ended job after a restart: %+v", got)
	}
}

func TestJobsWaitPanicAndDrop(t *testing.T) {
	e := newJobEnv(t, nil)
	gate := make(chan func(*Run))
	w, _, _ := e.js.Start(Spec{Name: "merge", Text: "Merging"}, gated(gate, Result{}, nil))
	step(gate, func(j *Run) { j.Wait("waiting for CI") })
	if got := e.get(w.ID); got.State != StateWaiting || got.Job.Step != "waiting for CI" {
		t.Fatalf("waiting: %s %q", got.State, got.Job.Step)
	}
	step(gate, func(j *Run) { j.Step("merging") })
	if got := e.get(w.ID); got.State != StateRunning {
		t.Fatalf("a step after the wait: %s", got.State)
	}
	close(gate)
	e.waitEnd(w.ID)

	p, _, _ := e.js.Start(Spec{Name: "x", Text: "X"}, func(context.Context, *Run) (Result, error) { panic("boom") })
	if got := e.waitEnd(p.ID); got.State != StateFailed || got.Text != "It broke: boom" {
		t.Fatalf("a run that panics: %s %q", got.State, got.Text)
	}
	d, _, _ := e.js.Start(Spec{Name: "x", Text: "X"}, func(context.Context, *Run) (Result, error) { return Result{Drop: true}, nil })
	select {
	case <-e.settled:
	case <-time.After(30 * time.Second):
		t.Fatal("the dropped job never ended")
	}
	if _, _, ok := e.a.Get(d.ID); ok {
		t.Fatal("a run that says Drop left its record")
	}
}

// A retried job holds what its Start joined on and locked: the same start joins it, one needing
// what it locks is refused, and the retry itself is refused while another job runs the same thing or
// holds what it locks. After a restart the kind's Holds says what it holds.
func TestJobsRetryKeepsJoinAndLock(t *testing.T) {
	gates := map[string]chan func(*Run){}
	again := func(_ *http.Request, r Record, _ *Request) (RunFunc, error) {
		g := make(chan func(*Run))
		gates[r.ID] = g
		return gated(g, Result{}, nil), nil
	}
	kinds := map[string]JobKind{
		"space.create": {Again: again, Holds: func(r Record, _ *Request) (string, []string) { return r.Key, []string{r.Key} }},
		"cleanup":      {},
	}
	e := newJobEnv(t, kinds)
	fail := func(key string) Record {
		t.Helper()
		r, _, err := e.js.Start(Spec{Name: "space.create", Key: key, Text: "Making " + key, Join: key, Lock: []string{key}, Request: &Request{Method: "POST", URL: "/x"}},
			func(context.Context, *Run) (Result, error) { return Result{}, errors.New("no clone") })
		if err != nil {
			t.Fatal(err)
		}
		return e.waitEnd(r.ID)
	}
	var refused *Refused

	a := fail("PROJ-1")
	if _, err := e.js.Again(a.ID, func(ctx context.Context, j *Run) (Result, error) { <-ctx.Done(); return Result{}, nil }); err != nil {
		t.Fatal(err)
	}
	dup, joined, err := e.js.Start(Spec{Name: "space.create", Key: "PROJ-1", Join: "PROJ-1", Lock: []string{"PROJ-1"}}, gated(make(chan func(*Run)), Result{}, nil))
	if err != nil || !joined || dup.ID != a.ID {
		t.Fatalf("the same start after a Retry: %v, joined %v, %s want %s", err, joined, dup.ID, a.ID)
	}
	if _, _, err := e.js.Start(Spec{Name: "cleanup", Key: "PROJ-1", Lock: []string{"PROJ-1"}}, gated(make(chan func(*Run)), Result{}, nil)); !errors.As(err, &refused) || refused.By.ID != a.ID {
		t.Fatalf("a start on a retried job's lock: %v", err)
	}

	b := fail("PROJ-2")
	holder, _, err := e.js.Start(Spec{Name: "cleanup", Key: "PROJ-2", Text: "Cleaning up PROJ-2", Lock: []string{"PROJ-2"}}, gated(make(chan func(*Run)), Result{}, nil))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.js.Again(b.ID, gated(make(chan func(*Run)), Result{}, nil)); !errors.As(err, &refused) || refused.By.ID != holder.ID || err.Error() != "PROJ-2 is busy: cleaning up PROJ-2" {
		t.Fatalf("a Retry while another job holds its lock: %v", err)
	}
	if got := e.get(b.ID); got.State != StateFailed || !got.Can.Retry {
		t.Fatalf("a refused Retry leaves the record failed with Retry: %+v", got)
	}

	c := fail("PROJ-3")
	twin, _, err := e.js.Start(Spec{Name: "space.create", Key: "PROJ-3", Text: "Making PROJ-3", Join: "PROJ-3"}, gated(make(chan func(*Run)), Result{}, nil))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.js.Again(c.ID, gated(make(chan func(*Run)), Result{}, nil)); !errors.As(err, &refused) || refused.By.ID != twin.ID {
		t.Fatalf("a Retry while the same thing runs anew: %v", err)
	}

	d := fail("PROJ-4")
	e.js.Shutdown(time.Now().Add(5 * time.Second))
	e.start(kinds)
	if _, err := e.js.Again(d.ID, func(ctx context.Context, j *Run) (Result, error) { <-ctx.Done(); return Result{}, nil }); err != nil {
		t.Fatal(err)
	}
	if got, joined, err := e.js.Start(Spec{Name: "space.create", Key: "PROJ-4", Join: "PROJ-4"}, gated(make(chan func(*Run)), Result{}, nil)); err != nil || !joined || got.ID != d.ID {
		t.Fatalf("after a restart, the start of a retried job joins it (Holds): %v %v %s", err, joined, got.ID)
	}
}

// A heavy queue lets its jobs go in the order they were started, each saying how many are ahead of
// it as those ahead end.
func TestJobsQueueGoesOldestFirst(t *testing.T) {
	e := newJobEnv(t, map[string]JobKind{"space.create": {Heavy: "worktrees"}})
	const n = 8
	gates := make([]chan struct{}, n)
	began := make(chan int, n)
	ids := make([]string, n)
	for i := range n {
		gates[i] = make(chan struct{})
		r, _, err := e.js.Start(Spec{Name: "space.create", Text: "Making it"}, func(ctx context.Context, j *Run) (Result, error) {
			began <- i
			select {
			case <-gates[i]:
			case <-ctx.Done():
			}
			return Result{}, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		ids[i] = r.ID
	}
	next := func() int {
		t.Helper()
		select {
		case i := <-began:
			return i
		case <-time.After(10 * time.Second):
			t.Fatal("no queued job went")
			return -1
		}
	}
	running := []int{next(), next()}
	steps := func() []string {
		var out []string
		for _, id := range ids {
			if r := e.get(id); r.State == StateQueued {
				out = append(out, r.Job.Step)
			}
		}
		return out
	}
	if got, want := steps(), []string{"Waiting for 2 others", "Waiting for 3 others", "Waiting for 4 others", "Waiting for 5 others", "Waiting for 6 others", "Waiting for 7 others"}; !slices.Equal(got, want) {
		t.Fatalf("queued:\n%q\nwant\n%q", got, want)
	}
	var order []int
	for i := range n - 2 {
		close(gates[running[0]]) // the oldest that runs ends
		running = append(running[1:], next())
		order = append(order, running[1])
		if i == 0 {
			if got, want := steps(), []string{"Waiting for 2 others", "Waiting for 3 others", "Waiting for 4 others", "Waiting for 5 others", "Waiting for 6 others"}; !slices.Equal(got, want) {
				t.Fatalf("one ended, the queue counts down:\n%q\nwant\n%q", got, want)
			}
		}
	}
	if want := []int{2, 3, 4, 5, 6, 7}; !slices.Equal(order, want) {
		t.Fatalf("the queue went %v, want %v", order, want)
	}
	if got := steps(); len(got) != 0 {
		t.Fatalf("still queued: %q", got)
	}
	close(gates[running[0]])
	close(gates[running[1]])
	e.waitEnds(ids...)
}

// A run that goes on after Stop and finishes lands as it finished: done, its result kept, not
// stopped.
func TestJobsStopIgnoredLandsDone(t *testing.T) {
	e := newJobEnv(t, map[string]JobKind{"thing.add": {Stop: true}})
	running, finish := make(chan struct{}), make(chan struct{})
	r, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding"}, func(context.Context, *Run) (Result, error) {
		close(running)
		<-finish
		return Result{Text: "Added it", Go: &Go{Label: "Open", View: "workspace"}}, nil
	})
	<-running // Stop before the run began would end it stopped without running
	if _, err := e.js.Stop(r.ID); err != nil {
		t.Fatal(err)
	}
	close(finish)
	got := e.waitEnd(r.ID)
	if got.State != StateDone || got.Text != "Added it" || got.Go == nil || got.Go.Label != "Open" || got.Seen {
		t.Fatalf("finished after Stop: %s %q seen %v go %+v", got.State, got.Text, got.Seen, got.Go)
	}
}

// The restart hook runs under the store's lock while a start takes the runner's then the store's: it
// takes no runner lock, so the store starts while a start holds the runner's (forced here by holding
// it), and the start goes on once let go.
func TestJobsStartRacesTheRestart(t *testing.T) {
	kinds := map[string]JobKind{"thing.add": addKind["thing.add"]}
	e := newJobEnv(t, kinds)
	was := e.a.Add(Record{Kind: KindJob, State: StateRunning, Text: "Adding", Job: &Job{Name: "thing.add"}}, &Request{Method: "POST", URL: "/x"})
	e.js.Shutdown(time.Now().Add(5 * time.Second))

	a := New(Options{File: e.file})
	js := NewJobs(a)
	for name, k := range kinds {
		js.Kind(name, k)
	}
	t.Cleanup(func() { js.Shutdown(time.Now().Add(5 * time.Second)) })
	js.mu.Lock() // a start request holds the runner's lock, on its way to the store's
	started := make(chan error, 1)
	go func() { started <- a.Start() }()
	var err error
	select {
	case err = <-started:
	case <-time.After(10 * time.Second):
		js.mu.Unlock()
		t.Fatal("the store's Start waited on the runner's lock, which a start holds while it waits on the store's: a deadlock")
	}
	js.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if r, _, _ := a.Get(was.ID); r.State != StateFailed || !r.Can.Retry {
		t.Fatalf("the running job after the restart: %s retry %v", r.State, r.Can.Retry)
	}
	done := make(chan string, 1)
	go func() {
		r, _, _ := js.Start(Spec{Name: "thing.add", Text: "Adding"}, func(context.Context, *Run) (Result, error) { return Result{}, nil })
		done <- r.ID
	}()
	if id := <-done; id == "" {
		t.Fatal("a start after the store started made no record")
	}
}

// A kind's Ended hears each of its jobs once it ended and its record is written, however it ended:
// done, failed, a panic, stopped as it ran, and stopped while queued, before its run began.
func TestJobsEndedHearsEveryEnd(t *testing.T) {
	heard := make(chan Record, 8)
	e := newJobEnv(t, map[string]JobKind{"thing.add": {Stop: true, Heavy: "h", Ended: func(r Record) { heard <- r }}})
	stop := func(id string) {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/activity/"+id+"/stop", nil)
		req.SetPathValue("id", id)
		e.a.dispatch(w, req, "stop")
		if w.Code != http.StatusAccepted {
			t.Fatalf("stop %s = %d %s", id, w.Code, w.Body)
		}
	}
	gates := []chan func(*Run){make(chan func(*Run)), make(chan func(*Run)), make(chan func(*Run))}
	runs := []RunFunc{gated(gates[0], Result{Text: "Added"}, nil), gated(gates[1], Result{Text: "Not added: no room"}, errors.New("no room")), gated(gates[2], Result{}, nil)}
	var ids []string
	for _, run := range runs {
		r, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding"}, run)
		ids = append(ids, r.ID)
	}
	stop(ids[2]) // third of a heavy kind: queued, stopped before its run began
	got := map[string]string{}
	for _, c := range []struct {
		name string
		end  func()
		id   string
	}{
		{"stopped while queued", func() {}, ids[2]},
		{"done", func() { close(gates[0]) }, ids[0]},
		{"failed", func() { close(gates[1]) }, ids[1]},
	} {
		c.end()
		e.waitEnd(c.id)
		r := <-heard
		got[c.name] = r.ID + " " + r.State + " " + r.Text
	}
	panics, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding"}, func(context.Context, *Run) (Result, error) { panic("boom") })
	e.waitEnd(panics.ID)
	r := <-heard
	got["a panic"] = r.ID + " " + r.State + " " + r.Text
	gate := make(chan func(*Run))
	running, _, _ := e.js.Start(Spec{Name: "thing.add", Text: "Adding"}, gated(gate, Result{}, nil))
	step(gate, func(*Run) {})
	stop(running.ID)
	e.waitEnd(running.ID)
	r = <-heard
	got["stopped as it ran"] = r.ID + " " + r.State + " " + r.Text
	want := map[string]string{
		"stopped while queued": ids[2] + " stopped Stopped",
		"done":                 ids[0] + " done Added",
		"failed":               ids[1] + " failed Not added: no room",
		"a panic":              panics.ID + " failed It broke: boom",
		"stopped as it ran":    running.ID + " stopped Stopped: made 1 of 2",
	}
	for name, w := range want {
		if got[name] != w {
			t.Errorf("%s: heard %q, want %q", name, got[name], w)
		}
	}
	select {
	case r := <-heard:
		t.Errorf("heard more: %+v", r)
	default:
	}
}
