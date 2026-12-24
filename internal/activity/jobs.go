package activity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// Jobs runs a store's jobs (design/bg-work/SPEC.md 3, design/activity/CONTRACT.md 2 and 3): a job
// is a record of kind job that a kind's start route makes with Start, and that runs its RunFunc in
// the background, the page open or not. While it runs its record says its step, its count and its
// parts; it ends done, failed or stopped with the words its run gave. The same thing started twice
// joins (Spec.Join); a job that needs what a running one locks is refused (Spec.Lock); heavy kinds
// run HeavyMax at a time, the rest queued (Spec.Heavy). Stop cancels a run's context, and the job
// ends stopped, seen by whoever pressed it. Retry runs a failed or stopped job again under the same
// record, from what its kind makes of the record and its kept request (JobKind.Again). A restart
// never resumes a job: one that was queued, running or waiting comes back failed, "Workbench
// restarted before it finished", with Retry where its kind can run it again. Workbench stopping
// cancels what runs and leaves the records as they are, for that rule.
type Jobs struct {
	a *Activity

	mu    sync.Mutex
	kinds map[string]JobKind
	live  map[string]*Run // record id → its run, from Start or Again to its end
	holds map[string]held // record id → what its Start joined on and locked, for its Retry
	seq   uint64          // the order runs were started in: a heavy queue lets the oldest go
	ctx   context.Context
	quit  context.CancelFunc
	wg    sync.WaitGroup
	// settled hears each run end; the tests wait on it
	settled func(id string)
	// launched hears each run start, before Start or Again answers; a test holds it there
	launched func(id string)
}

// HeavyMax is how many jobs of one heavy kind run at once.
const HeavyMax = 2

// RestartedText is a job's words when Workbench restarted before it finished.
const RestartedText = "Workbench restarted before it finished"

// held is what a job joins on and locks.
type held struct {
	join string
	lock []string
}

// JobKind is what a kind of job tells the runner. It is told before the store starts.
type JobKind struct {
	Stop  bool   // its jobs can be stopped halfway
	Heavy string // its jobs queue: HeavyMax of them run at once
	// Again makes the run Retry runs for a failed or stopped job of the kind, from its record and its
	// kept request, as the one who pressed it (req). An error refuses the retry (409). nil: the kind
	// has no Retry.
	Again func(req *http.Request, r Record, kept *Request) (RunFunc, error)
	// NoRetry, when set, is why a failed or stopped job of the kind cannot run again, from its record
	// as it ended or as a restart found it ("": it can). Its record then offers no Retry and says why.
	NoRetry func(r Record) string
	// Holds is what a job of the kind joins on and locks, from its record and kept request, for a
	// Retry after a restart; nil: what its Start was given, which the runner keeps while Workbench runs.
	Holds func(r Record, kept *Request) (join string, lock []string)
	// Ended, when set, hears each job of the kind once it ended and its record is written, however it
	// ended: its run's end, a Stop before its run began, a panic. Not as Workbench stops.
	Ended func(r Record)
}

// Spec is a job to start.
type Spec struct {
	Name    string // its kind: job.name, as space.create or review.add
	Key     string // the ticket or space it is about
	Place   *Place
	Text    string        // what it does, in the present: "Making its workspace"
	Usually time.Duration // how long it usually takes, said under its line
	Go      *Go           // Open's place; its run's Result may give another
	Join    string        // a running job of this Name and Join answers in its place (joined); "" never joins
	Lock    []string      // what it holds while it runs: a start needing one of them is refused
	Request *Request      // kept beside it, for Retry
	Review  bool          // its result waits to be looked at (class B)
	Of      int           // what it counts to, said from its first record (Count moves it on)
	Parts   []Part        // its parts as it starts, in its first record (Parts moves them on)
}

// Result is what a run ended with: its words, a second line, where Open goes and the payload its
// dialog needs to reopen. An error from the run ends the job failed with Text (else the error's
// words) and Also; Drop forgets the record instead (the thing it was about is gone).
type Result struct {
	Text   string
	Also   string
	Go     *Go
	Result json.RawMessage
	Drop   bool
}

// RunFunc is a job's work. Its context ends on Stop and when Workbench stops.
type RunFunc func(ctx context.Context, j *Run) (Result, error)

// Refused is a start the runner refuses: what it needs is locked by a job that runs (By).
type Refused struct {
	Thing string
	By    Record
}

func (e *Refused) Error() string {
	if e.By.Text == "" {
		return e.Thing + " is busy"
	}
	return fmt.Sprintf("%s is busy: %s", e.Thing, strings.ToLower(e.By.Text[:1])+e.By.Text[1:])
}

// Run is a running job: its record, and what its work tells it.
type Run struct {
	js      *Jobs
	id      string
	name    string
	join    string
	lock    []string
	heavy   string
	run     RunFunc
	cancel  context.CancelFunc
	stopped bool   // Stop was pressed
	seq     uint64 // when it was started, against the others
	queued  chan struct{}
}

// ID is the job's record id.
func (j *Run) ID() string { return j.id }

// update changes the job's record; the file is written as the store decides, or at once when write.
func (j *Run) update(f func(r *Record)) { j.updateW(false, f) }

func (j *Run) updateW(write bool, f func(r *Record)) {
	j.js.a.Update(j.id, func(r *Record, _ **Request) bool {
		ownJob(r, j.name)
		f(r)
		return write
	})
}

// ownJob gives r a job part of its own to change: the store hands out records whose parts are
// shared with what it keeps, so a change is made on a copy (an answer being written, or the list
// being read, keeps the one it has).
func ownJob(r *Record, name string) *Job {
	jb := Job{Name: name}
	if r.Job != nil {
		jb = *r.Job
		jb.Parts = slices.Clone(jb.Parts)
	}
	r.Job = &jb
	return r.Job
}

// Step says what the job is at; a waiting job runs again.
func (j *Run) Step(text string) {
	j.update(func(r *Record) {
		r.Job.Step = text
		if r.State == StateWaiting {
			r.State = StateRunning
		}
	})
}

// Say changes what the job says it does.
func (j *Run) Say(text string) { j.update(func(r *Record) { r.Text = text }) }

// Count is how far it is: n of of.
func (j *Run) Count(n, of int) { j.update(func(r *Record) { r.Job.N, r.Job.Of = n, of }) }

// Wait says the job is held up by something that is not Workbench (CI, an agent mid-turn): it is
// listed, and does not turn the bell's ring.
func (j *Run) Wait(text string) {
	j.update(func(r *Record) { r.State, r.Job.Step = StateWaiting, text })
}

// Parts are a job's parts as they stand, each landing as it ends. They are written at once: a
// restart finds them as they were, for the kind's NoRetry to read.
func (j *Run) Parts(parts []Part) {
	j.updateW(true, func(r *Record) { r.Job.Parts = slices.Clone(parts) })
}

// About says what the job is about once it knows: the ticket or space a no-ticket item made.
func (j *Run) About(key string) { j.update(func(r *Record) { r.Key = key }) }

// Also is the job's second line while it runs.
func (j *Run) Also(text string) { j.update(func(r *Record) { r.Also = text }) }

// NewJobs gives store a its runner: the job hooks go on the store, so it is made before Start.
func NewJobs(a *Activity) *Jobs {
	ctx, quit := context.WithCancel(context.Background())
	js := &Jobs{a: a, kinds: map[string]JobKind{}, live: map[string]*Run{}, holds: map[string]held{}, ctx: ctx, quit: quit}
	a.OnLoad(KindJob, js.load)
	a.OnRetry(KindJob, js.serveRetry)
	a.OnStop(KindJob, js.serveStop)
	return js
}

var (
	runnersMu sync.Mutex // a runner is made once
	runners   serverpkg.PerServer
)

// JobsOf is the server's job runner, made with its store, before the store starts: kinds call it in
// their route registrars.
func JobsOf(s *serverpkg.Server) *Jobs {
	runnersMu.Lock()
	defer runnersMu.Unlock()
	if js, ok := runners.Load(s); ok {
		return js.(*Jobs)
	}
	js := NewJobs(Of(s))
	runners.Store(s, js)
	s.OnStop(func(deadline time.Time) { js.Shutdown(deadline) })
	return js
}

// forgetRunner lets a test's server go.
func forgetRunner(s *serverpkg.Server) {
	runnersMu.Lock()
	defer runnersMu.Unlock()
	runners.Delete(s)
}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, func(s *serverpkg.Server, _ *http.ServeMux) { JobsOf(s) })
}

// Settled has f hear each run end, after its record is written: the tests of a kind wait on it.
func (js *Jobs) Settled(f func(id string)) {
	js.mu.Lock()
	defer js.mu.Unlock()
	js.settled = f
}

// Launched has f hear each run start, a Retry's too, before Start or Again answers: the tests of a
// kind that wait on Settled know a run settled before is not the one running now.
func (js *Jobs) Launched(f func(id string)) {
	js.mu.Lock()
	defer js.mu.Unlock()
	js.launched = f
}

// Get is a job's record as it stands.
func (js *Jobs) Get(id string) (Record, bool, error) {
	r, _, ok := js.a.Get(id)
	if !ok {
		return Record{}, false, errGone
	}
	return r, true, nil
}

// Kind tells the runner of a kind of job, before the store starts: the restart hook reads the
// kinds without the runner's lock (load).
func (js *Jobs) Kind(name string, k JobKind) {
	js.a.mu.Lock()
	js.a.claimJobNameLocked(name, "the runner")
	js.a.mu.Unlock()
	js.mu.Lock()
	defer js.mu.Unlock()
	js.kinds[name] = k
}

func (js *Jobs) canRetry(name string, kept *Request) bool {
	k, ok := js.kinds[name]
	return ok && k.Again != nil && kept != nil
}

// noRetry is why the ended record r of kind k cannot run again, said on its second line: "" when it can.
func noRetry(k JobKind, r *Record) string {
	if k.NoRetry == nil {
		return ""
	}
	why := k.NoRetry(*r)
	if why != "" {
		r.Can.Retry = false
		r.Also = strings.Join(slices.DeleteFunc([]string{r.Also, why}, func(s string) bool { return s == "" }), "; ")
	}
	return why
}

// Start starts a job, or answers the running one it joins (joined), or refuses it (*Refused).
func (js *Jobs) Start(spec Spec, run RunFunc) (Record, bool, error) {
	js.mu.Lock()
	defer js.mu.Unlock()
	if js.ctx.Err() != nil {
		return Record{}, false, errors.New("Workbench is stopping")
	}
	if o := js.joinedLocked(spec.Name, spec.Join, ""); o != nil {
		r, _, _ := js.a.Get(o.id)
		return r, true, nil
	}
	if err := js.lockedLocked(spec.Lock, ""); err != nil {
		return Record{}, false, err
	}
	k := js.kinds[spec.Name]
	r := js.a.Add(Record{
		Kind: KindJob, State: StateRunning, Key: spec.Key, Place: spec.Place, Text: spec.Text, Go: spec.Go,
		Can: Can{Stop: k.Stop},
		Job: &Job{Name: spec.Name, Usually: spec.Usually.Milliseconds(), Review: spec.Review, Of: spec.Of, Parts: slices.Clone(spec.Parts)},
	}, spec.Request)
	j := &Run{js: js, id: r.ID, name: spec.Name, join: spec.Join, lock: slices.Clone(spec.Lock), heavy: k.Heavy, run: run}
	js.holds[r.ID] = held{join: j.join, lock: j.lock}
	return js.goLocked(j), false, nil
}

// joinedLocked is the live job of name and join, other than id, if any. Under mu.
func (js *Jobs) joinedLocked(name, join, id string) *Run {
	if join == "" {
		return nil
	}
	for _, o := range js.live {
		if o.id != id && o.name == name && o.join == join {
			return o
		}
	}
	return nil
}

// lockedLocked refuses what needs a thing of lock a live job other than id holds. Under mu.
func (js *Jobs) lockedLocked(lock []string, id string) error {
	for _, thing := range lock {
		for _, o := range js.live {
			if o.id != id && slices.Contains(o.lock, thing) {
				r, _, _ := js.a.Get(o.id)
				return &Refused{Thing: thing, By: r}
			}
		}
	}
	return nil
}

// Again runs a job's record again with run: a failed or stopped one (Retry), or one whose kind has
// more for it to do (Add PRs' Retry of one card). It holds what its Start joined on and locked, so a
// start of the same thing joins it and one needing what it locks is refused; it is refused itself
// (*Refused) while another job runs the same thing or holds what it locks. It answers the record as
// it now is, at the run's own start (its time counts from the Retry, not the first run); a job that
// still runs is refused.
func (js *Jobs) Again(id string, run RunFunc) (Record, error) {
	js.mu.Lock()
	defer js.mu.Unlock()
	if js.ctx.Err() != nil {
		return Record{}, errors.New("Workbench is stopping")
	}
	if _, ok := js.live[id]; ok {
		return Record{}, errors.New("it is running already")
	}
	r, kept, ok := js.a.Get(id)
	if !ok || r.Kind != KindJob || r.Job == nil {
		return Record{}, errGone
	}
	k := js.kinds[r.Job.Name]
	h, ok := js.holds[id]
	if !ok && k.Holds != nil {
		h.join, h.lock = k.Holds(r, kept)
	}
	if o := js.joinedLocked(r.Job.Name, h.join, id); o != nil {
		by, _, _ := js.a.Get(o.id)
		return Record{}, &Refused{Thing: cmpText(r.Key, "It"), By: by}
	}
	if err := js.lockedLocked(h.lock, id); err != nil {
		return Record{}, err
	}
	js.holds[id] = h
	js.a.Update(id, func(r *Record, _ **Request) bool {
		ownJob(r, r.Job.Name)
		r.State, r.Also, r.At, r.Ended, r.Seen = StateRunning, "", js.a.Now().UnixMilli(), 0, false
		r.Job.Step, r.Job.N, r.Job.Of, r.Job.Result, r.Job.Expired = "", 0, 0, nil, false
		r.Can.Retry, r.Can.Stop = false, k.Stop
		return true
	})
	j := &Run{js: js, id: id, name: r.Job.Name, join: h.join, lock: slices.Clone(h.lock), heavy: k.Heavy, run: run}
	return js.goLocked(j), nil
}

// goLocked runs j, at once or once its heavy queue has room. Under mu.
func (js *Jobs) goLocked(j *Run) Record {
	js.seq++
	j.seq = js.seq
	if j.heavy != "" {
		ahead := 0
		for _, o := range js.live {
			if o.heavy == j.heavy && o.queued == nil {
				ahead++
			}
		}
		if ahead >= HeavyMax {
			j.queued = make(chan struct{})
			js.a.Update(j.id, func(r *Record, _ **Request) bool {
				ownJob(r, j.name)
				r.State = StateQueued
				return true
			})
		}
	}
	ctx, cancel := context.WithCancel(js.ctx)
	j.cancel = cancel
	js.live[j.id] = j
	js.waitingLocked(j.heavy)
	// the answer is the job's first record, read before its run starts: a run changes its record from
	// its own goroutine, under the store's lock alone, and could otherwise be read a step in
	r, _, _ := js.a.Get(j.id)
	js.wg.Add(1)
	go js.work(ctx, j, j.queued)
	if js.launched != nil {
		js.launched(j.id)
	}
	return r
}

// waitingLocked has each queued job of heavy say how many are ahead of it: those that run, and
// those queued before it. Under mu.
func (js *Jobs) waitingLocked(heavy string) {
	if heavy == "" {
		return
	}
	for _, j := range js.live {
		if j.heavy != heavy || j.queued == nil {
			continue
		}
		ahead := 0
		for _, o := range js.live {
			if o.heavy == heavy && o != j && (o.queued == nil || o.seq < j.seq) {
				ahead++
			}
		}
		words := fmt.Sprintf("Waiting for %d others", ahead)
		if ahead == 1 {
			words = "Waiting for 1 other"
		}
		js.a.Update(j.id, func(r *Record, _ **Request) bool {
			ownJob(r, j.name).Step = words
			return false
		})
	}
}

// work waits for j's turn when it is queued, runs it, and ends its record.
func (js *Jobs) work(ctx context.Context, j *Run, queued chan struct{}) {
	defer js.wg.Done()
	if queued != nil {
		select {
		case <-queued:
			j.update(func(r *Record) { r.State, r.Job.Step = StateRunning, "" })
		case <-ctx.Done():
		}
	}
	var res Result
	err := ctx.Err()
	if err == nil {
		res, err = js.safely(ctx, j)
	}
	js.end(j, res, err)
}

// safely runs j's work; a panic ends it failed rather than ending Workbench.
func (js *Jobs) safely(ctx context.Context, j *Run) (res Result, err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("it broke: %v", p)
		}
	}()
	return j.run(ctx, j)
}

// end writes how j ended, lets the next of its heavy queue go, and forgets j.
func (js *Jobs) end(j *Run, res Result, err error) {
	js.mu.Lock()
	stopped, quitting := j.stopped, js.ctx.Err() != nil
	delete(js.live, j.id)
	var release chan struct{}
	if j.heavy != "" && j.queued == nil {
		var next *Run
		for _, o := range js.live {
			if o.heavy == j.heavy && o.queued != nil && (next == nil || o.seq < next.seq) {
				next = o
			}
		}
		if next != nil {
			release, next.queued = next.queued, nil
		}
	}
	// the queue counts down before the next goes, so that no record says a stale count
	js.waitingLocked(j.heavy)
	if release != nil {
		close(release)
	}
	if res.Drop {
		delete(js.holds, j.id)
	}
	js.mu.Unlock()
	defer func() {
		js.mu.Lock()
		f := js.settled
		js.mu.Unlock()
		if f != nil {
			f(j.id)
		}
	}()
	switch {
	case res.Drop:
		js.a.Drop(j.id)
		return
	case quitting && !stopped:
		return // Workbench stops: the record stays as it was, and the next start says it restarted
	}
	js.mu.Lock()
	k := js.kinds[j.name]
	js.mu.Unlock()
	retry := k.Again != nil
	ended, _ := js.a.Update(j.id, func(r *Record, kept **Request) bool {
		ownJob(r, j.name)
		r.Can.Stop = false
		r.Job.Step = ""
		if res.Go != nil {
			r.Go = res.Go
		}
		r.Job.Result = res.Result
		r.Also = res.Also
		switch {
		case stopped && err != nil:
			r.State, r.Text, r.Seen = StateStopped, cmpText(res.Text, "Stopped"), true
		case err != nil:
			r.State, r.Text = StateFailed, cmpText(res.Text, sentence(err.Error()))
		default:
			r.State, r.Text = StateDone, cmpText(res.Text, r.Text)
		}
		r.Can.Retry = retry && *kept != nil && (r.State == StateFailed || r.State == StateStopped)
		if r.Can.Retry {
			noRetry(k, r)
		}
		return true
	})
	if k.Ended != nil {
		k.Ended(ended)
	}
}

func cmpText(text, or string) string {
	if text != "" {
		return text
	}
	return or
}

// sentence starts words with a capital, as every line of the list does.
func sentence(s string) string {
	if s == "" {
		return "It stopped with no reason given"
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// Stop stops a job: it ends stopped, seen, once its run returns with its context's error; a queued
// one ends at once. A run that finishes all the same lands as it finished, done.
func (js *Jobs) Stop(id string) (Record, error) {
	js.mu.Lock()
	j, ok := js.live[id]
	if ok {
		j.stopped = true
	}
	js.mu.Unlock()
	if !ok {
		return Record{}, errors.New("it is not running")
	}
	r, _ := js.a.Update(id, func(r *Record, _ **Request) bool {
		ownJob(r, j.name).Step = "Stopping after this step…"
		return false
	})
	j.cancel()
	return r, nil
}

// Shutdown cancels what runs and waits for it until deadline.
func (js *Jobs) Shutdown(deadline time.Time) {
	js.quit()
	done := make(chan struct{})
	go func() { js.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Until(deadline)):
	}
}

// load is a job record kept over a restart: one that had not ended failed, its work lost.
func (js *Jobs) load(r *Record, kept **Request) bool {
	if ended(r.State) {
		return true
	}
	r.State, r.Text, r.Seen = StateFailed, RestartedText, false
	r.Can.Stop = false
	if r.Job != nil {
		ownJob(r, r.Job.Name).Step = ""
		// the store holds its lock here: the runner's is not taken (Start takes it, then the store's),
		// and the kinds were told before the store started
		if r.Can.Retry = js.canRetry(r.Job.Name, *kept); r.Can.Retry {
			noRetry(js.kinds[r.Job.Name], r)
		}
	}
	return true
}

// serveRetry is POST /api/activity/{id}/retry for a job: 202 {job} as it runs again.
func (js *Jobs) serveRetry(w http.ResponseWriter, req *http.Request, r Record) {
	if r.State != StateFailed && r.State != StateStopped {
		failJSON(w, http.StatusConflict, errors.New("it did not fail and was not stopped"))
		return
	}
	_, kept, _ := js.a.Get(r.ID)
	js.mu.Lock()
	k, ok := js.kinds[r.Job.Name]
	js.mu.Unlock()
	if ok && k.Again != nil {
		if why := noRetry(k, &r); why != "" {
			failJSON(w, http.StatusConflict, errors.New(why))
			return
		}
	}
	if !ok || k.Again == nil || kept == nil {
		failJSON(w, http.StatusConflict, errors.New("this job cannot run again: start it anew"))
		return
	}
	run, err := k.Again(req, r, kept)
	if err != nil {
		failJSON(w, http.StatusConflict, err)
		return
	}
	got, err := js.Again(r.ID, run)
	if err != nil {
		failJSON(w, http.StatusConflict, err)
		return
	}
	httpx.WriteJSONAs(w, http.StatusAccepted, map[string]Record{"job": got})
}

// serveStop is POST /api/activity/{id}/stop for a job: 202 {job}, stopping after its step.
func (js *Jobs) serveStop(w http.ResponseWriter, _ *http.Request, r Record) {
	if !r.Can.Stop {
		failJSON(w, http.StatusConflict, errors.New("this job cannot be stopped halfway"))
		return
	}
	got, err := js.Stop(r.ID)
	if err != nil {
		failJSON(w, http.StatusConflict, err)
		return
	}
	httpx.WriteJSONAs(w, http.StatusAccepted, map[string]Record{"job": got})
}
