package activity

import (
	"errors"
	"net/http"
	"reflect"

	"github.com/svadlamudi/workbench/internal/httpx"
)

// A source is a job system that keeps its own state: the merge run, the build check, the
// walkthrough (design/bg-work/SPEC.md round 6). It does its work as it always has and tells the store
// how each job stands (Put); the store keeps a job record of it as of its own, listed, seen, forgotten,
// kept past its source's memory and over a restart like a runner's job. Its rows' Stop and Retry are
// the source's, by the job's ref.

// Source is a job system that publishes its jobs.
type Source struct {
	Name string // its records' job.name; one source to a name
	// Stop and Retry answer the list's Stop and Retry of the job ref: an error refuses (409). Nil,
	// no record of the source offers it, whatever its can says.
	Stop  func(ref string) error
	Retry func(req *http.Request, ref string) error
	// Restarted is what a record kept over a restart becomes before its source says anything: nil,
	// one not ended comes back failed, RestartedText, with no Stop or Retry. The store's lock is held:
	// it must not call back into the store or take a lock the source holds while it calls Put.
	Restarted func(r *Record)
}

// Publisher is a source's hand on the store.
type Publisher struct {
	a   *Activity
	src Source
}

// Publish tells the store of a source, before Start: its records' restart rule is read as the file
// loads.
func (a *Activity) Publish(src Source) *Publisher {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.mustNotHaveStarted("Publish")
	if src.Name == "" {
		panic("activity: a source needs a name")
	}
	if a.sources[src.Name] != nil {
		panic("activity: a second source " + src.Name)
	}
	a.claimJobNameLocked(src.Name, "a source")
	p := &Publisher{a: a, src: src}
	a.sources[src.Name] = p
	return p
}

// claimJobNameLocked gives job.name name to one maker of its records: one source, or the runner's
// kinds. The list, its words and the client (CB.jobs.kind) go by job.name, so a second maker panics.
func (a *Activity) claimJobNameLocked(name, who string) {
	if had, ok := a.owners[name]; ok && had != who {
		panic("activity: job " + name + " is made by " + had + " already, not by " + who + " too")
	}
	a.owners[name] = who
}

func srcOf(name, ref string) string { return name + "\x00" + ref }

// Put says how the source's job ref stands. Its record is made by the first Put of a live state
// (queued, running, waiting), born unseen, and changed after: its state, key, place, words, Open,
// can, auto, ask and job part are r's; its id and times the store's. A Put of an ended state finds
// a record or makes none: a row forgotten from the list, or let go by retention, stays gone however
// often its source says the job ended. A Put that changes nothing changes nothing, the rev
// included: a source may say the same each time it looks. A job that runs again after it ended (a
// retried merge) is unended and unseen; one that ends stopped is seen, as whoever pressed Stop
// knows. It answers the record as kept, the zero Record when none is.
func (p *Publisher) Put(ref string, r Record) Record {
	r.Kind = KindJob
	if r.Job == nil {
		r.Job = &Job{}
	}
	r.Job.Name = p.src.Name
	a, src := p.a, srcOf(p.src.Name, ref)
	a.mu.Lock()
	defer a.mu.Unlock()
	e := a.findSrcLocked(src)
	if e == nil {
		if ended(r.State) {
			return Record{}
		}
		return a.addLocked(r, nil, src)
	}
	return a.updateIfLocked(e, func(cur *Record) bool {
		next := *cur
		next.State, next.Key, next.Place, next.Text, next.Also, next.Go, next.Can, next.Auto, next.Ask = r.State, r.Key, r.Place, r.Text, r.Also, r.Go, r.Can, r.Auto, r.Ask
		next.Job = r.Job
		if !ended(r.State) {
			next.Ended, next.Seen = 0, false
		} else if r.State == StateStopped && !ended(cur.State) {
			next.Seen = true
		}
		if reflect.DeepEqual(next.clone(), cur.clone()) {
			return false
		}
		*cur = next.clone()
		return true
	})
}

// ref is the source's ref of the record id; false for a record of no source or of another.
func (p *Publisher) ref(id string) (string, bool) {
	p.a.mu.Lock()
	defer p.a.mu.Unlock()
	e := p.a.findLocked(id)
	if e == nil || e.Src == "" {
		return "", false
	}
	name, ref, _ := cutSrc(e.Src)
	return ref, name == p.src.Name
}

func cutSrc(src string) (name, ref string, ok bool) {
	for i := range len(src) {
		if src[i] == 0 {
			return src[:i], src[i+1:], true
		}
	}
	return src, "", false
}

func (a *Activity) findSrcLocked(src string) *entry {
	for _, e := range a.recs {
		if e.Src == src {
			return e
		}
	}
	return nil
}

// sourceOf is the publisher of a record, nil for one of no source.
func (a *Activity) sourceOf(id string) *Publisher {
	a.mu.Lock()
	defer a.mu.Unlock()
	e := a.findLocked(id)
	if e == nil || e.Src == "" {
		return nil
	}
	name, _, _ := cutSrc(e.Src)
	return a.sources[name]
}

// restartedLocked is a published record kept over a restart: its source's rule, else failed, its work
// lost with the run that did it. Under the store's lock, as Start reads the file.
func (a *Activity) restartedLocked(r *Record, _ **Request) bool {
	if r.Job != nil {
		if p := a.sources[r.Job.Name]; p != nil && p.src.Restarted != nil {
			p.src.Restarted(r)
			return true
		}
	}
	if ended(r.State) {
		return true
	}
	r.State, r.Text, r.Seen, r.Can = StateFailed, RestartedText, false, Can{}
	if r.Job != nil {
		r.Job.Step = ""
	}
	return true
}

// serve answers a published record's stop or retry through its source: 202 {job} as the
// record stands once the source took it, 409 when the source refuses or offers none.
func (p *Publisher) serve(w http.ResponseWriter, req *http.Request, r Record, route string) {
	ref, ok := p.ref(r.ID)
	if !ok {
		failJSON(w, http.StatusNotFound, errGone)
		return
	}
	do, offered := func() error { return p.src.Stop(ref) }, p.src.Stop != nil && r.Can.Stop
	if route == "retry" {
		do, offered = func() error { return p.src.Retry(req, ref) }, p.src.Retry != nil && r.Can.Retry
	}
	if !offered {
		failJSON(w, http.StatusConflict, errors.New("this job does not offer "+route+" here"))
		return
	}
	if err := do(); err != nil {
		failJSON(w, http.StatusConflict, err)
		return
	}
	got, _, _ := p.a.Get(r.ID)
	httpx.WriteJSONAs(w, http.StatusAccepted, map[string]Record{"job": got})
}
