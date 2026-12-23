package activity

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

type listAnswer struct {
	Rev     int64    `json:"rev"`
	Now     int64    `json:"now"`
	Records []Record `json:"records"`
}

// get reads GET /api/activity?rev=, with its status and revision header.
func (e *holdEnv) get(t *testing.T, rev string) (int, listAnswer, string) {
	t.Helper()
	req, _ := http.NewRequest("GET", e.ts.URL+"/api/activity?rev="+rev, nil)
	req.Header.Set("Cookie", e.cookie)
	res, err := e.ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var out listAnswer
	_ = json.Unmarshal(raw, &out)
	return res.StatusCode, out, res.Header.Get(RevHeader)
}

func ids(rs []Record) []string {
	out := []string{}
	for _, r := range rs {
		out = append(out, r.ID)
	}
	return out
}

// note adds a note record straight to the store, ended at the clock's now.
func (e *holdEnv) note(kind, key, text string) Record {
	return e.h.a.Note(Record{Kind: kind, Key: key, Text: text})
}

func TestActivityGet(t *testing.T) {
	e := newHoldEnv(t)
	first := e.note(KindResult, "PROJ-1", "Pushed edge")
	e.clock.Advance(time.Second)
	second := e.note(KindFail, "PROJ-2", "Not cleaned")
	code, list, header := e.get(t, "")
	if code != 200 || !slices.Equal(ids(list.Records), []string{second.ID, first.ID}) || list.Now != t0.UnixMilli()+1000 || header != strconv.FormatInt(list.Rev, 10) {
		t.Fatalf("GET = %d %+v header %s", code, list, header)
	}
	if code, _, _ := e.get(t, strconv.FormatInt(list.Rev, 10)); code != http.StatusNotModified {
		t.Errorf("GET at the current rev = %d, want 304", code)
	}
	if code, _, _ := e.get(t, strconv.FormatInt(list.Rev-1, 10)); code != 200 {
		t.Errorf("GET at an old rev = %d, want 200", code)
	}
	// a change's own answer carries the rev it made
	req, _ := http.NewRequest("POST", e.ts.URL+"/api/activity/seen", strings.NewReader(`{"ids":["`+second.ID+`"]}`))
	req.Header.Set("Cookie", e.cookie)
	res, err := e.ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if got := res.Header.Get(RevHeader); got != strconv.FormatInt(e.h.a.Rev(), 10) || got == strconv.FormatInt(list.Rev, 10) {
		t.Errorf("seen's answer carries rev %s, store is at %d (was %d)", got, e.h.a.Rev(), list.Rev)
	}
}

func TestActivitySeen(t *testing.T) {
	cases := []struct {
		name string
		body func(r map[string]Record) string
		code int
		seen []string // names of the records marked
	}{
		{name: "by ids", body: func(r map[string]Record) string { return `{"ids":["` + r["fail"].ID + `","` + r["held"].ID + `"]}` }, code: 200, seen: []string{"fail"}},
		{name: "by key", body: func(map[string]Record) string { return `{"key":"PROJ-1"}` }, code: 200, seen: []string{"result", "fail"}},
		{name: "already seen", body: func(r map[string]Record) string { return `{"ids":["` + r["seen"].ID + `"]}` }, code: 200, seen: []string{}},
		{name: "nothing said", body: func(map[string]Record) string { return `{}` }, code: 400},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			recs := map[string]Record{
				"result": e.note(KindResult, "PROJ-1", "Pushed"),
				"fail":   e.note(KindFail, "PROJ-1", "Not cleaned"),
				"other":  e.note(KindFail, "PROJ-2", "Not merged"),
				"held":   e.hold(t, holdBody("ok", "")),
				"seen":   e.h.a.Note(Record{Kind: KindResult, Key: "PROJ-1", Text: "Seen", Seen: true}),
			}
			code, _, raw := e.call(t, "POST", "/api/activity/seen", c.body(recs))
			if code != c.code {
				t.Fatalf("= %d %s", code, raw)
			}
			if code != 200 {
				return
			}
			var out struct{ Seen []string }
			_ = json.Unmarshal([]byte(raw), &out)
			var want []string
			for _, name := range c.seen {
				want = append(want, recs[name].ID)
			}
			if slices.Sort(out.Seen); !slices.Equal(out.Seen, sorted(want)) {
				t.Errorf("seen %v, want %v", out.Seen, want)
			}
			for name, r := range recs {
				if got := e.record(t, r.ID).Seen; got != (slices.Contains(c.seen, name) || name == "seen") {
					t.Errorf("%s seen = %v", name, got)
				}
			}
			if file, _ := os.ReadFile(e.file); len(c.seen) > 0 && !strings.Contains(string(file), `"seen":true`) {
				t.Errorf("not written: %s", file)
			}
		})
	}
}

func sorted(s []string) []string {
	s = slices.Clone(s)
	slices.Sort(s)
	if s == nil {
		return []string{}
	}
	return s
}

func TestActivityForget(t *testing.T) {
	e := newHoldEnv(t)
	done := e.note(KindResult, "", "Pushed")
	fail := e.note(KindFail, "", "Not cleaned")
	held := e.hold(t, holdBody("ok", ""))
	code, _, raw := e.call(t, "POST", "/api/activity/forget", `{"ids":["`+done.ID+`","`+fail.ID+`","`+held.ID+`","a-none"]}`)
	var out struct{ Forgot, Kept []string }
	_ = json.Unmarshal([]byte(raw), &out)
	if code != 200 || !slices.Equal(sorted(out.Forgot), sorted([]string{done.ID, fail.ID})) || !slices.Equal(out.Kept, []string{held.ID}) {
		t.Fatalf("forget = %d %s", code, raw)
	}
	if !e.gone(done.ID) || !e.gone(fail.ID) || e.gone(held.ID) {
		t.Errorf("after forget: done gone %v, fail gone %v, held gone %v", e.gone(done.ID), e.gone(fail.ID), e.gone(held.ID))
	}
	e.restart(t)
	if !e.gone(done.ID) {
		t.Errorf("a forgotten record came back from the file")
	}
}

func TestActivityRetention(t *testing.T) {
	cases := []struct {
		name   string
		make   func(e *holdEnv) []Record
		after  time.Duration
		kept   []int // indexes into make's records that stay
		expire []int // indexes whose review result is dropped
	}{
		{name: "7 days, just before", after: Keep - time.Millisecond, kept: []int{0}, make: func(e *holdEnv) []Record {
			return []Record{e.note(KindResult, "", "old")}
		}},
		{name: "7 days", after: Keep + time.Millisecond, kept: []int{}, make: func(e *holdEnv) []Record {
			return []Record{e.note(KindResult, "", "old")}
		}},
		{name: "a held record is never pruned", after: Keep + time.Hour, kept: []int{0}, make: func(e *holdEnv) []Record {
			return []Record{e.h.a.Add(Record{Kind: KindJob, State: StateRunning, Text: "Making", Job: &Job{Name: "space.create"}}, nil)}
		}},
		{name: "100 ended rows, the oldest out", kept: rangeOf(1, 101), make: func(e *holdEnv) []Record {
			var out []Record
			for i := range 101 {
				out = append(out, e.note(KindResult, "", fmt.Sprint(i)))
				e.clock.Advance(time.Millisecond)
			}
			return out
		}},
		{name: "a review result after 24 h", after: ReviewKeep + time.Millisecond, kept: []int{0, 1}, expire: []int{0}, make: func(e *holdEnv) []Record {
			return []Record{
				e.h.a.Add(Record{Kind: KindJob, State: StateDone, Text: "Proposed 3 groups", Job: &Job{Name: "breakup.propose", Review: true, Result: json.RawMessage(`{"groups":3}`)}}, nil),
				e.h.a.Add(Record{Kind: KindJob, State: StateDone, Text: "Made", Job: &Job{Name: "space.create", Result: json.RawMessage(`{"ok":true}`)}}, nil),
			}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			recs := c.make(e)
			e.clock.Advance(c.after)
			_, list, _ := e.get(t, "")
			var want []string
			for _, i := range c.kept {
				want = append(want, recs[i].ID)
			}
			if got := ids(list.Records); !slices.Equal(sorted(got), sorted(want)) {
				t.Fatalf("kept %d records, want %d", len(got), len(want))
			}
			for _, i := range c.expire {
				r := e.record(t, recs[i].ID)
				if r.Job.Result != nil || !r.Job.Expired {
					t.Errorf("record %d: result %s expired %v", i, r.Job.Result, r.Job.Expired)
				}
			}
			for _, i := range c.kept {
				if slices.Contains(c.expire, i) {
					continue
				}
				if r := e.record(t, recs[i].ID); r.Job != nil && r.Job.Expired {
					t.Errorf("record %d expired", i)
				}
			}
		})
	}
}

func rangeOf(from, to int) []int {
	var out []int
	for i := from; i < to; i++ {
		out = append(out, i)
	}
	return out
}

// A restart reads the file back: each kind's OnLoad decides what its records come back as, and the
// rev starts past any a tab could hold.
func TestActivityRestart(t *testing.T) {
	e := newHoldEnv(t)
	result := e.note(KindResult, "PROJ-1", "Pushed")
	job := e.h.a.Add(Record{Kind: KindJob, State: StateRunning, Text: "Making its workspace", Job: &Job{Name: "space.create"}}, &Request{Method: "POST", URL: "/api/sessions/workspace", Body: json.RawMessage(`{"key":"PROJ-3"}`)})
	gone := e.h.a.Add(Record{Kind: KindJob, State: StateQueued, Text: "Waiting", Job: &Job{Name: "x"}}, nil)
	_, before, _ := e.get(t, "")
	e.clock.Advance(time.Second)

	e.h.stop()
	a := e.store()
	a.OnLoad(KindJob, func(r *Record, kept **Request) bool {
		if r.State == StateQueued {
			return false
		}
		r.State, r.Text, r.Can = StateFailed, "Workbench restarted before it finished", Can{Retry: *kept != nil}
		return true
	})
	h := newHolds(a, e.h.root)
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	stores.Store(e.s, a)
	kits.Store(e.s, h)
	e.h = h

	_, after, _ := e.get(t, strconv.FormatInt(before.Rev, 10))
	if after.Rev <= before.Rev {
		t.Errorf("rev after the restart %d, before %d", after.Rev, before.Rev)
	}
	if got := ids(after.Records); !slices.Equal(got, []string{job.ID, result.ID}) {
		t.Fatalf("records %v, want the job and the result", got)
	}
	j, kept, _ := a.Get(job.ID)
	if j.State != StateFailed || !j.Can.Retry || j.Ended != t0.UnixMilli()+1000 || kept == nil || string(kept.Body) != `{"key":"PROJ-3"}` {
		t.Errorf("job after restart = %+v, kept %+v", j, kept)
	}
	if _, _, ok := a.Get(gone.ID); ok {
		t.Errorf("a record its kind forgot came back")
	}
}

func TestActivityHooksBeforeStart(t *testing.T) {
	cases := []struct {
		name string
		set  func(a *Activity)
	}{
		{name: "load", set: func(a *Activity) { a.OnLoad(KindJob, func(*Record, **Request) bool { return true }) }},
		{name: "retry", set: func(a *Activity) { a.OnRetry(KindJob, func(http.ResponseWriter, *http.Request, Record) {}) }},
		{name: "stop", set: func(a *Activity) { a.OnStop(KindJob, func(http.ResponseWriter, *http.Request, Record) {}) }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			a := New(Options{})
			c.set(a) // before Start: fine
			if err := a.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if recover() == nil {
					t.Errorf("a hook set after Start was taken")
				}
			}()
			c.set(a)
		})
	}
}

func TestActivityRetryAndStopGoToTheKind(t *testing.T) {
	cases := []struct {
		name, route string
		kind        string // the record's kind
		code        int
		says        string
	}{
		{name: "stop a probe", route: "stop", kind: "probe", code: 200, says: `"stopped":`},
		{name: "retry a probe", route: "retry", kind: "probe", code: 202, says: `"retried":`},
		{name: "stop a result", route: "stop", kind: KindResult, code: 409, says: `a result is not stopped`},
		{name: "retry a result", route: "retry", kind: KindResult, code: 409, says: `a result is not tried again`},
		{name: "stop nothing", route: "stop", code: 404, says: `"error":"no such record"`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			// a kind of its own: the job hooks are the runner's (jobs.go), set on every server's store
			e := newHoldEnvWith(t, func(a *Activity) {
				a.OnStop("probe", func(w http.ResponseWriter, _ *http.Request, r Record) {
					w.WriteHeader(200)
					fmt.Fprintf(w, `{"stopped":%q}`, r.ID)
				})
				a.OnRetry("probe", func(w http.ResponseWriter, _ *http.Request, r Record) {
					w.WriteHeader(202)
					fmt.Fprintf(w, `{"retried":%q}`, r.ID)
				})
			})
			id := "a-none"
			if c.kind != "" {
				id = e.h.a.Add(Record{Kind: c.kind, State: StateRunning, Text: "x"}, nil).ID
			}
			code, _, raw := e.call(t, "POST", "/api/activity/"+id+"/"+c.route, "")
			if code != c.code || !strings.Contains(raw, c.says) {
				t.Errorf("= %d %s, want %d %q", code, raw, c.code, c.says)
			}
		})
	}
}

func TestActivityUpdate(t *testing.T) {
	cases := []struct {
		name    string
		f       func(r *Record) bool
		written bool
		ended   int64
	}{
		{name: "a step, not written", f: func(r *Record) bool { r.Job.Step = "Fetching"; return false }, written: false},
		{name: "asked to write", f: func(r *Record) bool { r.Job.Step = "Fetching"; return true }, written: true},
		{name: "a state change is written and ends it", f: func(r *Record) bool { r.State = StateDone; return false }, written: true, ended: t0.UnixMilli() + 1000},
		{name: "seen is written", f: func(r *Record) bool { r.Seen = true; return false }, written: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			r := e.h.a.Add(Record{Kind: KindJob, State: StateRunning, Text: "Making", Job: &Job{Name: "space.create"}}, nil)
			before, _ := os.ReadFile(e.file)
			e.clock.Advance(time.Second)
			got, _ := e.h.a.Update(r.ID, func(r *Record, _ **Request) bool { return c.f(r) })
			after, _ := os.ReadFile(e.file)
			if (string(after) != string(before)) != c.written || got.Ended != c.ended || got.Changed != t0.UnixMilli()+1000 {
				t.Errorf("written %v, ended %d, changed %d", string(after) != string(before), got.Ended, got.Changed)
			}
		})
	}
}

// A kept request goes once its record can no longer use it (ended, no Retry or Undo left), in memory
// and in the file: when added so, when changed so, and when a restart's load leaves it so.
func TestActivityKeptRequestLetGo(t *testing.T) {
	req := &Request{Method: "POST", URL: "/api/activity/notes", Body: json.RawMessage(`{"kind":"result","text":"x"}`)}
	inFile := func(t *testing.T, e *holdEnv, id string) bool {
		var all saved
		raw, _ := os.ReadFile(e.file)
		_ = json.Unmarshal(raw, &all)
		for _, x := range all.List {
			if x.R.ID == id {
				return x.Kept != nil
			}
		}
		t.Fatalf("%s is not in the file", id)
		return false
	}
	cases := []struct {
		name   string
		rec    Record
		change func(r *Record) bool
		kept   bool
	}{
		{name: "added ended with nothing left to do", rec: Record{Kind: KindResult, State: StateDone}, kept: false},
		{name: "added failed with Retry", rec: Record{Kind: KindFail, State: StateFailed, Can: Can{Retry: true}}, kept: true},
		{name: "an undo while it can be undone", rec: Record{Kind: KindUndo, State: StateDone, Can: Can{Undo: true}}, kept: true},
		{name: "an undo whose time ran out", rec: Record{Kind: KindUndo, State: StateDone, Can: Can{Undo: true}},
			change: func(r *Record) bool { r.Can.Undo = false; return false }, kept: false},
		{name: "a held hold", rec: Record{Kind: KindHold, State: StateHeld, Can: Can{Undo: true}, Hold: &Hold{Keep: true}}, kept: true},
		{name: "a job that ended done", rec: Record{Kind: KindJob, State: StateRunning, Job: &Job{Name: "space.create"}},
			change: func(r *Record) bool { r.State = StateDone; return false }, kept: false},
		{name: "a job that failed with Retry", rec: Record{Kind: KindJob, State: StateRunning, Job: &Job{Name: "space.create"}},
			change: func(r *Record) bool { r.State, r.Can.Retry = StateFailed, true; return false }, kept: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			k := *req
			r := e.h.a.Add(c.rec, &k)
			if c.change != nil {
				e.h.a.Update(r.ID, func(r *Record, _ **Request) bool { return c.change(r) })
			}
			_, got, _ := e.h.a.Get(r.ID)
			if (got != nil) != c.kept || inFile(t, e, r.ID) != c.kept {
				t.Errorf("kept in memory %v, in the file %v; want %v", got != nil, inFile(t, e, r.ID), c.kept)
			}
		})
	}
	t.Run("a restart's load ends it", func(t *testing.T) {
		e := newHoldEnvWith(t, func(a *Activity) {
			a.OnLoad(KindJob, func(r *Record, _ **Request) bool { r.State = StateFailed; return true })
		})
		k := *req
		r := e.h.a.Add(Record{Kind: KindJob, State: StateRunning, Job: &Job{Name: "space.create"}}, &k)
		e.restart(t)
		if _, got, _ := e.h.a.Get(r.ID); got != nil || inFile(t, e, r.ID) {
			t.Errorf("a job failed by the load without Retry kept its request")
		}
	})
}

// A list that cannot be read is moved aside, named for the time, before the store starts empty: the
// next save writes a new list and the old bytes stay for a look.
func TestActivityUnreadableKeptAside(t *testing.T) {
	cases := []struct {
		name string
		data string
	}{
		{name: "not JSON", data: "{\"record\": tr"},
		{name: "JSON of another shape", data: `{"records": []}`},
		{name: "a list with no rev", data: `{"list": []}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			file := dir + "/activity.json"
			if err := os.WriteFile(file, []byte(c.data), 0o600); err != nil {
				t.Fatal(err)
			}
			clock := &fakeClock{now: t0}
			a := New(Options{File: file, Now: clock.Now, After: clock.After})
			err := a.Start()
			bad := file + ".bad-20270115T080000.000Z"
			if err == nil || !strings.Contains(err.Error(), "kept as "+bad) {
				t.Fatalf("Start = %v, want it to say the list was kept as %s", err, bad)
			}
			r := a.Note(Record{Kind: KindResult, Text: "after"})
			kept, _ := os.ReadFile(bad)
			var now saved
			raw, _ := os.ReadFile(file)
			_ = json.Unmarshal(raw, &now)
			if string(kept) != c.data || len(now.List) != 1 || now.List[0].R.ID != r.ID {
				t.Errorf("kept %q, the new list %s", kept, raw)
			}
		})
	}
}

// A restart's rev is past every rev a tab was handed before it, though the clock was set back across
// it, so no tab takes the new list for one it has: whether the last change was written, was a step
// that was not, or was so many steps that the file's rev was reached.
func TestActivityRevAcrossRestart(t *testing.T) {
	cases := []struct {
		name  string
		steps int
		back  time.Duration
	}{
		{name: "the last change written", steps: 0, back: time.Hour},
		{name: "steps after it, not written", steps: 3, back: time.Hour},
		{name: "steps past the file's rev", steps: revAhead + 5, back: time.Hour},
		{name: "the clock not set back: the rev is the clock", steps: 3, back: -time.Hour},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			r := e.h.a.Add(Record{Kind: KindJob, State: StateRunning, Text: "Making", Job: &Job{Name: "space.create"}}, nil)
			for i := 0; i < c.steps; i++ {
				e.h.a.Update(r.ID, func(r *Record, _ **Request) bool { r.Job.Step = strconv.Itoa(i); return false })
			}
			_, tab, _ := e.get(t, "")
			e.clock.mu.Lock()
			e.clock.now = e.clock.now.Add(-c.back)
			e.clock.mu.Unlock()
			e.restart(t)
			status, after, header := e.get(t, strconv.FormatInt(tab.Rev, 10))
			clockRev := e.clock.Now().UnixMilli()
			if status != http.StatusOK || after.Rev <= tab.Rev || header != strconv.FormatInt(after.Rev, 10) || (c.back < 0 && after.Rev != clockRev) {
				t.Errorf("after the restart: %d, rev %d (header %s), the tab's %d", status, after.Rev, header, tab.Rev)
			}
		})
	}
}

// A record the store hands out shares no part with the one it keeps: a change the store makes in
// place later (a job's step, a hold's clock, retention dropping a result) leaves every copy handed out
// before it as it was, and what a caller does to its record after Add leaves the store's alone.
func TestActivityHandsOutCopies(t *testing.T) {
	full := func() Record {
		return Record{Kind: KindJob, State: StateRunning, Text: "Making",
			Place: &Place{View: "board", Ref: "PROJ-1"}, Go: &Go{Label: "Open", View: "board", Args: json.RawMessage(`{"a":1}`)},
			Job:  &Job{Name: "space.create", Step: "one", Result: json.RawMessage(`{"r":1}`), Parts: []Part{{Key: "PROJ-1", State: "running"}}},
			Hold: &Hold{Left: 5000, Hides: []string{"x"}, Answer: &Answer{Status: 200, Body: json.RawMessage(`{"b":1}`)}}}
	}
	change := func(r *Record) {
		r.Place.Ref, r.Go.Label, r.Go.Args[2] = "PROJ-2", "Moved", 'z'
		r.Job.Step, r.Job.Result[2], r.Job.Parts[0].State = "two", 'z', "done"
		r.Hold.Left, r.Hold.Hides[0], r.Hold.Answer.Status, r.Hold.Answer.Body[2] = 1, "y", 500, 'z'
	}
	cases := []struct {
		name string
		out  func(a *Activity, id string) Record
	}{
		{name: "Get", out: func(a *Activity, id string) Record { r, _, _ := a.Get(id); return r }},
		{name: "List", out: func(a *Activity, id string) Record { _, _, rs := a.List(); return rs[0] }},
		{name: "Update's answer", out: func(a *Activity, id string) Record {
			r, _ := a.Update(id, func(*Record, **Request) bool { return false })
			return r
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			a := New(Options{})
			id := a.Add(full(), nil).ID
			before := c.out(a, id)
			a.Update(id, func(r *Record, _ **Request) bool { change(r); return false })
			want := full()
			got := before
			if got.Place.Ref != want.Place.Ref || got.Go.Label != want.Go.Label || string(got.Go.Args) != string(want.Go.Args) ||
				got.Job.Step != want.Job.Step || string(got.Job.Result) != string(want.Job.Result) || got.Job.Parts[0].State != want.Job.Parts[0].State ||
				got.Hold.Left != want.Hold.Left || got.Hold.Hides[0] != want.Hold.Hides[0] || got.Hold.Answer.Status != want.Hold.Answer.Status || string(got.Hold.Answer.Body) != string(want.Hold.Answer.Body) {
				t.Errorf("the copy handed out changed with the store's: %+v %+v %+v", got.Job, got.Hold, got.Hold.Answer)
			}
		})
	}
	t.Run("Add's own record and its answer", func(t *testing.T) {
		a := New(Options{})
		mine := full()
		answer := a.Add(mine, &Request{Method: "POST", URL: "/api/x", Body: json.RawMessage(`{"k":1}`)})
		change(&mine)
		change(&answer)
		kept, req, _ := a.Get(answer.ID)
		if kept.Job.Step != "one" || kept.Hold.Left != 5000 || kept.Place.Ref != "PROJ-1" || string(req.Body) != `{"k":1}` {
			t.Errorf("the store's record changed with the caller's: %+v %+v", kept.Job, kept.Hold)
		}
		req.Body[2] = 'z'
		if _, again, _ := a.Get(answer.ID); string(again.Body) != `{"k":1}` {
			t.Errorf("the kept request changed with the one handed out: %s", again.Body)
		}
	})
}
