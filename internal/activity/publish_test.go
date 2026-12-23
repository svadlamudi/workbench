package activity

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// pubEnv is a store with one source, "merge.run", over a file: the hooks record what they were
// asked, and restart plays Workbench starting again with the source told of anew (or not).
type pubEnv struct {
	*holdEnv
	p       *Publisher
	asked   []string
	refuse  error
	src     Source
	withSrc bool
}

func newPubEnv(t *testing.T, src Source) *pubEnv {
	t.Helper()
	e := &pubEnv{src: src, withSrc: true}
	if e.src.Name == "" {
		e.src.Name = "merge.run"
	}
	if e.src.Stop == nil {
		e.src.Stop = func(ref string) error { e.asked = append(e.asked, "stop "+ref); return e.refuse }
	}
	if e.src.Retry == nil {
		e.src.Retry = func(_ *http.Request, ref string) error { e.asked = append(e.asked, "retry "+ref); return e.refuse }
	}
	e.holdEnv = newHoldEnvWith(t, func(a *Activity) {
		if e.withSrc {
			e.p = a.Publish(e.src)
		}
	})
	return e
}

func (e *pubEnv) put(ref string, r Record) Record { return e.p.Put(ref, r) }

func running(text string) Record {
	return Record{State: StateRunning, Key: "PROJ-1", Text: text, Can: Can{Stop: true}, Job: &Job{Step: "acme/api#12: merging", N: 0, Of: 2}}
}

func TestPublishPut(t *testing.T) {
	type want struct {
		state, text, step, ask string
		seen, ended            bool
		revMoves               bool
		records                int
	}
	steps := []struct {
		name string
		ref  string
		put  func(Record) Record // the record put, from running("Merging 2 PRs in order")
		want want
	}{
		{name: "the first put makes the record, unseen", ref: "PROJ-1@1",
			put:  func(r Record) Record { return r },
			want: want{state: StateRunning, text: "Merging 2 PRs in order", step: "acme/api#12: merging", revMoves: true, records: 1}},
		{name: "the same again moves nothing, the rev included", ref: "PROJ-1@1",
			put:  func(r Record) Record { return r },
			want: want{state: StateRunning, text: "Merging 2 PRs in order", step: "acme/api#12: merging", records: 1}},
		{name: "a new step moves the rev", ref: "PROJ-1@1",
			put:  func(r Record) Record { r.Job.Step = "acme/web#3: CI running"; return r },
			want: want{state: StateRunning, text: "Merging 2 PRs in order", step: "acme/web#3: CI running", revMoves: true, records: 1}},
		{name: "waiting on CI", ref: "PROJ-1@1",
			put:  func(r Record) Record { r.State, r.Job.Step = StateWaiting, "acme/web#3: CI running"; return r },
			want: want{state: StateWaiting, text: "Merging 2 PRs in order", step: "acme/web#3: CI running", revMoves: true, records: 1}},
		{name: "it fails: ended, unseen", ref: "PROJ-1@1",
			put: func(r Record) Record {
				r.State, r.Text, r.Can, r.Job.Step, r.Ask = StateFailed, "Not merged: CI failed on acme/web#3", Can{Retry: true}, "", "merge:PROJ-1"
				return r
			},
			want: want{state: StateFailed, text: "Not merged: CI failed on acme/web#3", ask: "merge:PROJ-1", ended: true, revMoves: true, records: 1}},
		{name: "seen, then retried: it runs again, unended and unseen", ref: "PROJ-1@1",
			put:  func(r Record) Record { return r },
			want: want{state: StateRunning, text: "Merging 2 PRs in order", step: "acme/api#12: merging", revMoves: true, records: 1}},
		{name: "it ends stopped: seen, whoever pressed Stop knows", ref: "PROJ-1@1",
			put: func(r Record) Record {
				r.State, r.Text, r.Can, r.Job.Step = StateStopped, "Stopped: merged 1 of 2", Can{}, ""
				return r
			},
			want: want{state: StateStopped, text: "Stopped: merged 1 of 2", seen: true, ended: true, revMoves: true, records: 1}},
		{name: "another ref is another record", ref: "PROJ-1@2",
			put:  func(r Record) Record { return r },
			want: want{state: StateRunning, text: "Merging 2 PRs in order", step: "acme/api#12: merging", revMoves: true, records: 2}},
	}
	e := newPubEnv(t, Source{})
	ids := map[string]string{}
	for i, s := range steps {
		if i == 5 {
			if marked := e.h.a.seen([]string{ids["PROJ-1@1"]}, ""); len(marked) != 1 {
				t.Fatalf("seen marked %v", marked)
			}
		}
		e.clock.Advance(time.Second)
		rev := e.h.a.Rev()
		got := e.put(s.ref, s.put(running("Merging 2 PRs in order")))
		if ids[s.ref] == "" {
			ids[s.ref] = got.ID
		} else if got.ID != ids[s.ref] {
			t.Fatalf("%s: id %s, want %s: one record to a ref", s.name, got.ID, ids[s.ref])
		}
		_, _, all := e.h.a.List()
		g := want{state: got.State, text: got.Text, ask: got.Ask, seen: got.Seen, ended: got.Ended != 0, revMoves: e.h.a.Rev() != rev, records: len(all)}
		if got.Job != nil {
			g.step = got.Job.Step
		}
		if g != s.want {
			t.Errorf("%s:\n got %+v\nwant %+v", s.name, g, s.want)
		}
		if got.Kind != KindJob || got.Job == nil || got.Job.Name != "merge.run" || got.Key != "PROJ-1" {
			t.Errorf("%s: kind %q job %+v key %q, want a merge.run job about PROJ-1", s.name, got.Kind, got.Job, got.Key)
		}
	}
	if forgot, _ := e.h.a.forget([]string{ids["PROJ-1@1"]}); len(forgot) != 1 {
		t.Fatalf("forget %v", forgot)
	}
	again := e.put("PROJ-1@1", running("Merging 2 PRs in order"))
	if again.ID == ids["PROJ-1@1"] || again.Seen {
		t.Errorf("a put after its record was forgotten = %+v, want a new record, unseen", again)
	}
}

func TestPublishStopAndRetryGoToTheSource(t *testing.T) {
	cases := []struct {
		name, route string
		can         Can
		noHook      bool
		refuse      error
		code        int
		says        string
		asked       string
	}{
		{name: "stop", route: "stop", can: Can{Stop: true}, code: 202, says: `"job":{"id":`, asked: "stop PROJ-1@1"},
		{name: "retry", route: "retry", can: Can{Retry: true}, code: 202, says: `"job":{"id":`, asked: "retry PROJ-1@1"},
		{name: "stop it does not offer", route: "stop", can: Can{Retry: true}, code: 409, says: `does not offer stop`},
		{name: "retry it does not offer", route: "retry", can: Can{Stop: true}, code: 409, says: `does not offer retry`},
		{name: "a source with no Stop", route: "stop", can: Can{Stop: true}, noHook: true, code: 409, says: `does not offer stop`},
		{name: "the source refuses", route: "retry", can: Can{Retry: true}, refuse: errors.New("its merge run has not failed"), code: 409,
			says: `"error":"its merge run has not failed"`, asked: "retry PROJ-1@1"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPubEnv(t, Source{})
			if c.noHook {
				e.p.src.Stop = nil
			}
			e.refuse = c.refuse
			r := running("Merging 2 PRs in order")
			r.Can = c.can
			id := e.put("PROJ-1@1", r).ID
			code, _, raw := e.call(t, "POST", "/api/activity/"+id+"/"+c.route, "")
			if code != c.code || !strings.Contains(raw, c.says) {
				t.Errorf("= %d %s, want %d %q", code, raw, c.code, c.says)
			}
			if got := strings.Join(e.asked, ","); got != c.asked {
				t.Errorf("the source was asked %q, want %q", got, c.asked)
			}
		})
	}
}

func TestPublishRestart(t *testing.T) {
	waitingAfter := func(r *Record) {
		if r.State == StateRunning {
			r.State, r.Text = StateWaiting, "Merge paused: Workbench restarted"
		}
	}
	cases := []struct {
		name      string
		state     string
		restarted func(r *Record)
		gone      bool // the source is not told of after the restart (its feature is off)
		want      Record
	}{
		{name: "running, the default rule", state: StateRunning,
			want: Record{State: StateFailed, Text: RestartedText}},
		{name: "waiting, the default rule", state: StateWaiting,
			want: Record{State: StateFailed, Text: RestartedText}},
		{name: "done stays done", state: StateDone,
			want: Record{State: StateDone, Text: "Merging 2 PRs in order", Can: Can{Stop: true}}},
		{name: "running, the source's own rule", state: StateRunning, restarted: waitingAfter,
			want: Record{State: StateWaiting, Text: "Merge paused: Workbench restarted", Can: Can{Stop: true}}},
		{name: "running, its source no longer told of", state: StateRunning, gone: true,
			want: Record{State: StateFailed, Text: RestartedText}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPubEnv(t, Source{Restarted: c.restarted})
			r := running("Merging 2 PRs in order")
			id := e.put("PROJ-1@1", r).ID
			r.State = c.state
			e.put("PROJ-1@1", r)
			e.withSrc = !c.gone
			e.restart(t)
			got := e.record(t, id)
			g := Record{State: got.State, Text: got.Text, Can: got.Can}
			if g != c.want {
				t.Errorf("after the restart %+v, want %+v", g, c.want)
			}
			if !c.gone {
				if again := e.put("PROJ-1@1", r); again.ID != id {
					t.Errorf("the source's next put made %s, want its record %s again", again.ID, id)
				}
			}
		})
	}
}

func TestPublishAfterStartPanics(t *testing.T) {
	a := New(Options{})
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if recover() == nil {
			t.Error("Publish after Start did not panic")
		}
	}()
	a.Publish(Source{Name: "merge.run"})
}

// A row the list forgot (or retention let go) stays gone while its source says the job ended; only
// the job running again makes a row anew. A first Put of an ended state makes none.
func TestPublishForgottenStaysGone(t *testing.T) {
	cases := []struct {
		name  string
		steps []string // a state put, or "forget" the record
		want  string   // the records then, by state, and "new" when the last is not the first record
	}{
		{name: "ended, forgotten, said ended again: still gone", steps: []string{StateRunning, StateDone, "forget", StateDone}, want: ""},
		{name: "failed, forgotten, said failed again: still gone", steps: []string{StateRunning, StateFailed, "forget", StateFailed, StateFailed}, want: ""},
		{name: "ended, forgotten, then running again (a retry): a new row", steps: []string{StateRunning, StateDone, "forget", StateRunning}, want: "running new"},
		{name: "a first put that ended makes no row", steps: []string{StateFailed}, want: ""},
		{name: "a first put waiting makes one", steps: []string{StateWaiting}, want: "waiting"},
		{name: "a first put queued makes one, its end ends it", steps: []string{StateQueued, StateStopped}, want: "stopped"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPubEnv(t, Source{})
			first := ""
			for _, step := range c.steps {
				if step == "forget" {
					_, _, all := e.h.a.List()
					if forgot, _ := e.h.a.forget([]string{all[0].ID}); len(forgot) != 1 {
						t.Fatalf("forget %v", forgot)
					}
					continue
				}
				r := running("Merging 2 PRs in order")
				r.State = step
				if got := e.put("PROJ-1@1", r); first == "" {
					first = got.ID
				}
			}
			_, _, all := e.h.a.List()
			var got []string
			for _, r := range all {
				s := r.State
				if r.ID != first {
					s += " new"
				}
				got = append(got, s)
			}
			if g := strings.Join(got, ", "); g != c.want {
				t.Errorf("records %q, want %q", g, c.want)
			}
		})
	}
}

// putGap is where a Put that let go of the store's lock between finding no record and making one
// would let another Put in. Put has no such gap; the red check of the rule makes one and calls it.
var putGap func()

// First Puts of one ref at once make one record: another Put in the gap, and 8 at once over 200 refs.
func TestPublishFirstPutsAtOnceMakeOneRecord(t *testing.T) {
	a := New(Options{})
	p := a.Publish(Source{Name: "merge.run"})
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	once := true
	putGap = func() {
		if once {
			once = false
			p.Put("PROJ-gap@1", running("Merging 2 PRs in order"))
		}
	}
	t.Cleanup(func() { putGap = nil })
	p.Put("PROJ-gap@1", running("Merging 2 PRs in order"))
	if _, _, all := a.List(); len(all) != 1 {
		t.Fatalf("%d records for one ref put again in the gap", len(all))
	}
	for i := range 200 {
		ref := fmt.Sprintf("PROJ-%d@1", i)
		var wg sync.WaitGroup
		start := make(chan struct{})
		for range 8 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				p.Put(ref, running("Merging 2 PRs in order"))
			}()
		}
		close(start)
		wg.Wait()
	}
	if _, _, all := a.List(); len(all) != 201 {
		t.Errorf("%d records for 1 + 200 refs put 8 times at once", len(all))
	}
}

// One job.name, one maker of its records: a source, or the runner's kind.
func TestJobNameHasOneMaker(t *testing.T) {
	kind := func(a *Activity, name string) { NewJobs(a).Kind(name, JobKind{}) }
	source := func(a *Activity, name string) { a.Publish(Source{Name: name}) }
	cases := []struct {
		name   string
		first  func(*Activity, string)
		second func(*Activity, string)
		other  string // the second's name
		panics bool
	}{
		{name: "a source, then a kind of its name", first: source, second: kind, other: "merge.run", panics: true},
		{name: "a kind, then a source of its name", first: kind, second: source, other: "merge.run", panics: true},
		{name: "two sources of one name", first: source, second: source, other: "merge.run", panics: true},
		{name: "a kind told twice", first: kind, second: kind, other: "merge.run"},
		{name: "a source and a kind of other names", first: source, second: kind, other: "review.add"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			a := New(Options{})
			c.first(a, "merge.run")
			panicked := func() (p bool) {
				defer func() { p = recover() != nil }()
				c.second(a, c.other)
				return false
			}()
			if panicked != c.panics {
				t.Errorf("panicked %v, want %v", panicked, c.panics)
			}
		})
	}
}
