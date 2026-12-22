package activity

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func TestHoldGoesOutAtItsTime(t *testing.T) {
	cases := []struct {
		name, what, extra string
		state, text       string
		can               Can
		into, ask         string
		status            int
	}{
		{name: "sent", what: "ok", state: "done", text: "Sent round 2 to the agent", status: 200},
		{name: "a job it started", what: "job", state: "done", text: "Sent round 2 to the agent", into: "a-job-1", status: 202},
		{name: "a job in an answer too big to keep", what: "bigjob", state: "done", text: "Sent round 2 to the agent", into: "a-job-2", status: 202},
		{name: "an ask it made", what: "ask", state: "done", text: "Sent round 2 to the agent", ask: "ask-7", status: 200},
		{name: "refused", what: "refuse", state: "failed", text: "Not sent: the round was sent already", can: Can{Retry: true}, status: 409},
		{name: "refused in words of its own", what: "refuse", extra: `"failed":"Not merged"`, state: "failed", text: "Not merged: the round was sent already", can: Can{Retry: true}, status: 409},
		{name: "a text error", what: "text", state: "failed", text: "Not sent: disk full", can: Can{Retry: true}, status: 500},
		{name: "a handler that panics", what: "panic", state: "failed", text: "Not sent: boom", can: Can{Retry: true}, status: 500},
		{name: "no such route", what: "ok/x", state: "failed", text: "Not sent: Method Not Allowed", can: Can{Retry: true}, status: 405},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			made := e.hold(t, holdBody(c.what, c.extra))
			if made.State != "held" || made.Until != t0.UnixMilli()+5000 || !made.Can.Undo || made.Hold.Left != 5000 || !made.Hold.Keep {
				t.Fatalf("made = %+v %+v", made, made.Hold)
			}
			e.clock.Advance(4999 * time.Millisecond)
			if got := e.record(t, made.ID).State; got != "held" || len(e.probeCalls()) != 0 {
				t.Fatalf("at 4.999 s: %s, %d sent", got, len(e.probeCalls()))
			}
			e.clock.Advance(time.Millisecond)
			r := e.record(t, made.ID)
			if r.State != c.state || r.Text != c.text || r.Can != c.can || r.Hold.Into != c.into || r.Ask != c.ask || r.Ended != t0.UnixMilli()+5000 || r.Seen {
				t.Errorf("ended = %+v %+v", r, r.Hold)
			}
			if r.Hold.Answer == nil || r.Hold.Answer.Status != c.status {
				t.Errorf("answer = %+v, want status %d", r.Hold.Answer, c.status)
			}
			want := []probeCall{{Path: "POST /api/probe/" + c.what, Body: `{"round":2}`, Local: true}}
			if c.what == "ok/x" {
				want = nil
			}
			if got := e.probeCalls(); !equalCalls(got, want) {
				t.Errorf("sent %+v, want %+v", got, want)
			}
		})
	}
}

func equalCalls(a, b []probeCall) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// A tab that closed after making its hold does not stop it: it goes out with the maker's session.
// A session that ended meanwhile (the password changed) is refused, as over HTTP.
func TestHoldOutlivesTheTabThatMadeIt(t *testing.T) {
	cases := []struct {
		name     string
		password string
		state    string
		text     string
		sent     int
	}{
		{name: "same session", password: "pw", state: "done", text: "Sent round 2 to the agent", sent: 1},
		{name: "session ended", password: "changed", state: "failed", text: "Not sent: you were signed out", sent: 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			made := e.hold(t, holdBody("ok", ""))
			e.ts.Client().CloseIdleConnections()
			e.ts.CloseClientConnections()
			e.s.Cfg.Password = c.password
			e.clock.Advance(5 * time.Second)
			r := e.record(t, made.ID)
			if r.State != c.state || r.Text != c.text || len(e.probeCalls()) != c.sent {
				t.Errorf("ended %s %q with %d sent, want %s %q with %d", r.State, r.Text, len(e.probeCalls()), c.state, c.text, c.sent)
			}
		})
	}
}

func TestHoldUndo(t *testing.T) {
	cases := []struct {
		name    string
		after   time.Duration // before the Undo
		code    int
		state   string
		sent    int
		forgets bool
	}{
		{name: "in time", after: 4999 * time.Millisecond, code: 200, state: "undone", sent: 0, forgets: true},
		{name: "too late", after: 5 * time.Second, code: 409, state: "done", sent: 1, forgets: false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			made := e.hold(t, holdBody("ok", ""))
			e.clock.Advance(c.after)
			code, out, raw := e.call(t, "DELETE", "/api/activity/holds/"+made.ID, "")
			if code != c.code || out.Record == nil || out.Record.State != c.state || out.Now != e.clock.Now().UnixMilli() {
				t.Fatalf("DELETE = %d %s, want %d %s", code, raw, c.code, c.state)
			}
			e.clock.Advance(ForgetAfter - time.Millisecond)
			if e.gone(made.ID) || len(e.probeCalls()) != c.sent {
				t.Fatalf("before 10 s: gone %v, %d sent", e.gone(made.ID), len(e.probeCalls()))
			}
			e.clock.Advance(time.Millisecond)
			if e.gone(made.ID) != c.forgets {
				t.Errorf("after 10 s gone = %v, want %v", e.gone(made.ID), c.forgets)
			}
		})
	}
}

// Two tabs: one pauses, the other sees it; one undoes, the other's Undo then gets the tombstone.
func TestHoldTwoTabs(t *testing.T) {
	e := newHoldEnv(t)
	made := e.hold(t, holdBody("ok", ""))
	e.clock.Advance(time.Second)
	if code, out, raw := e.call(t, "POST", "/api/activity/holds/"+made.ID+"/pause", `{"on":true}`); code != 200 || !out.Record.Hold.Paused || out.Record.Until != 0 || out.Record.Hold.Left != 4000 {
		t.Fatalf("tab B pause = %d %s", code, raw)
	}
	if r := e.record(t, made.ID); !r.Hold.Paused {
		t.Fatalf("tab A reads %+v", r.Hold)
	}
	if code, _, raw := e.call(t, "DELETE", "/api/activity/holds/"+made.ID, ""); code != 200 {
		t.Fatalf("tab A undo = %d %s", code, raw)
	}
	code, out, raw := e.call(t, "DELETE", "/api/activity/holds/"+made.ID, "")
	if code != 409 || out.Record.State != "undone" {
		t.Errorf("tab B undo = %d %s, want 409 undone", code, raw)
	}
	e.clock.Advance(time.Minute)
	if len(e.probeCalls()) != 0 {
		t.Errorf("an undone hold was sent: %+v", e.probeCalls())
	}
	if code, _, _ := e.call(t, "DELETE", "/api/activity/holds/"+made.ID, ""); code != 404 {
		t.Errorf("undo of a forgotten hold = %d, want 404", code)
	}
}

// Undo and going out take one lock: an Undo while the request is out loses, with the record as it is.
func TestHoldUndoLosesToItsRequest(t *testing.T) {
	e := newHoldEnv(t)
	made := e.hold(t, holdBody("block", ""))
	out := make(chan struct{})
	go func() { e.clock.Advance(5 * time.Second); close(out) }()
	e.waitEntered(t)
	code, ans, raw := e.call(t, "DELETE", "/api/activity/holds/"+made.ID, "")
	if code != 409 || ans.Record.State != "running" || ans.Record.Can.Undo {
		t.Errorf("undo while out = %d %s, want 409 running", code, raw)
	}
	if code, _, raw := e.call(t, "POST", "/api/activity/holds/"+made.ID+"/pause", `{"on":true}`); code != 409 {
		t.Errorf("pause while out = %d %s, want 409", code, raw)
	}
	close(e.release)
	e.waitSettled(t, made.ID)
	<-out
	if r := e.record(t, made.ID); r.State != "done" {
		t.Errorf("ended %s", r.State)
	}
}

func TestHoldPause(t *testing.T) {
	type step struct {
		advance time.Duration
		pause   string // "on", "off" or ""
		paused  bool
		until   int64 // ms past t0, 0 while paused
		state   string
	}
	cases := []struct {
		name  string
		steps []step
	}{
		{name: "pause and resume keep the time left", steps: []step{
			{advance: time.Second, pause: "on", paused: true, until: 0, state: "held"},
			{advance: 20 * time.Second, paused: true, until: 0, state: "held"},
			{pause: "off", paused: false, until: 25000, state: "held"},
			{advance: 3999 * time.Millisecond, until: 25000, state: "held"},
			{advance: time.Millisecond, until: 0, state: "done"},
		}},
		{name: "30 s of pause, then it counts by itself", steps: []step{
			{advance: time.Second, pause: "on", paused: true, until: 0, state: "held"},
			{advance: 30*time.Second - time.Millisecond, paused: true, until: 0, state: "held"},
			{advance: time.Millisecond, paused: false, until: 35000, state: "held"},
			{advance: 4 * time.Second, until: 0, state: "done"},
		}},
		{name: "the cap is for all its pauses", steps: []step{
			{pause: "on", paused: true, until: 0, state: "held"},
			{advance: 20 * time.Second, pause: "off", until: 25000, state: "held"},
			{pause: "on", paused: true, until: 0, state: "held"},
			{advance: 10 * time.Second, paused: false, until: 35000, state: "held"},
			{pause: "on", paused: false, until: 35000, state: "held"},
			{advance: 5 * time.Second, until: 0, state: "done"},
		}},
		{name: "a second pause or resume changes nothing", steps: []step{
			{advance: time.Second, pause: "on", paused: true, until: 0, state: "held"},
			{advance: time.Second, pause: "on", paused: true, until: 0, state: "held"},
			{pause: "off", until: 6000, state: "held"},
			{pause: "off", until: 6000, state: "held"},
			{advance: 4 * time.Second, until: 0, state: "done"},
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			made := e.hold(t, holdBody("ok", ""))
			for i, s := range c.steps {
				e.clock.Advance(s.advance)
				if s.pause != "" {
					if code, _, raw := e.call(t, "POST", "/api/activity/holds/"+made.ID+"/pause", `{"on":`+map[string]string{"on": "true", "off": "false"}[s.pause]+`}`); code != 200 {
						t.Fatalf("step %d: pause = %d %s", i, code, raw)
					}
				}
				r := e.record(t, made.ID)
				until := r.Until
				if until != 0 {
					until -= t0.UnixMilli()
				}
				if r.State != s.state || r.Hold.Paused != s.paused || until != s.until {
					t.Fatalf("step %d: %s paused %v until +%d, want %s paused %v until +%d", i, r.State, r.Hold.Paused, until, s.state, s.paused, s.until)
				}
			}
		})
	}
}

// A restart cancels every hold, out or not, and nothing is sent late; Retry counts it down again.
func TestHoldRestart(t *testing.T) {
	e := newHoldEnv(t)
	sent := e.hold(t, holdBody("job", `"secs":1`))
	out := e.hold(t, holdBody("block", ""))
	gone := e.hold(t, holdBody("ok", ""))
	_, undo, _ := e.call(t, "POST", "/api/activity/undos", `{"key":"PROJ-9","text":"Archived","undone":"Restored PROJ-9","undo":{"method":"POST","url":"/api/probe/ok"}}`)
	e.call(t, "DELETE", "/api/activity/holds/"+gone.ID, "")
	e.clock.Advance(4 * time.Second)
	held := e.hold(t, holdBody("ok", `"failed":"Not merged"`))
	stuck := make(chan struct{})
	go func() { e.clock.Advance(time.Second); close(stuck) }()
	e.waitEntered(t)
	e.restart(t)
	cases := []struct {
		id, state, text string
		can             Can
		until           int64
	}{
		{id: held.ID, state: "failed", text: "Not merged: Workbench restarted", can: Can{Retry: true}},
		{id: out.ID, state: "failed", text: "Not sent: Workbench restarted", can: Can{Retry: true}},
		{id: undo.Record.ID, state: "done", text: "Archived", can: Can{}},
		{id: sent.ID, state: "done", text: "Sent round 2 to the agent", can: Can{}},
	}
	for _, c := range cases {
		r := e.record(t, c.id)
		if r.State != c.state || r.Text != c.text || r.Can != c.can || r.Until != c.until || r.Seen {
			t.Errorf("%s after a restart = %s %q %+v until %d seen %v, want %s %q %+v", c.id, r.State, r.Text, r.Can, r.Until, r.Seen, c.state, c.text, c.can)
		}
		if r.Hold != nil && r.Hold.Answer != nil {
			t.Errorf("%s still serves its answer after a restart: %+v", c.id, r.Hold.Answer)
		}
	}
	if !e.gone(gone.ID) {
		t.Errorf("the undone tombstone came back")
	}
	if code, _, raw := e.call(t, "POST", "/api/activity/"+undo.Record.ID+"/undo", ""); code != 409 {
		t.Errorf("undo after a restart = %d %s, want 409", code, raw)
	}
	e.clock.Advance(time.Minute)
	if n := len(e.probeCalls()); n != 2 {
		t.Fatalf("sent %d after the restart, want only the two already out", n)
	}

	code, ans, raw := e.call(t, "POST", "/api/activity/"+held.ID+"/retry", "")
	if code != 200 || ans.Record.State != "held" || ans.Record.Text != "Sending round 2 to the agent" || ans.Record.Until != e.clock.Now().UnixMilli()+5000 || !ans.Record.Can.Undo {
		t.Fatalf("retry = %d %s", code, raw)
	}
	e.clock.Advance(5 * time.Second)
	if r := e.record(t, held.ID); r.State != "done" || r.Text != "Sent round 2 to the agent" {
		t.Errorf("retried hold ended %s %q", r.State, r.Text)
	}
	if got := e.probeCalls(); len(got) != 3 || got[2] != (probeCall{Path: "POST /api/probe/ok", Body: `{"round":2}`, Local: true}) {
		t.Errorf("sent %+v", got)
	}
	close(e.release)
	<-stuck
}

func TestHoldRefuses(t *testing.T) {
	big := `"` + strings.Repeat("x", CommitMax) + `"`
	cases := []struct {
		name, body string
		code       int
		says       string
	}{
		{name: "a read", body: `{"text":"x","commit":{"method":"GET","url":"/api/probe/ok"}}`, code: 400, says: `\"GET\" is not a write`},
		{name: "another site", body: `{"text":"x","commit":{"method":"POST","url":"http://example.test/api/x"}}`, code: 400, says: "is not a path of Workbench's"},
		{name: "a page", body: `{"text":"x","commit":{"method":"POST","url":"/login"}}`, code: 400, says: "is not under /api/"},
		{name: "a path that climbs", body: `{"text":"x","commit":{"method":"POST","url":"/api/../login"}}`, code: 400, says: "is not under /api/"},
		{name: "an escaped path", body: `{"text":"x","commit":{"method":"POST","url":"/api/activity%2Fholds"}}`, code: 400, says: "is not a path of Workbench's"},
		{name: "a hold", body: `{"text":"x","commit":{"method":"POST","url":"/api/activity/holds"}}`, code: 400, says: "a hold cannot hold a hold"},
		{name: "a hold's pause", body: `{"text":"x","commit":{"method":"POST","url":"/api/activity/holds/a1/pause"}}`, code: 400, says: "a hold cannot hold a hold"},
		{name: "no words", body: `{"commit":{"method":"POST","url":"/api/probe/ok"}}`, code: 400, says: "a hold says what it holds"},
		{name: "nothing to send", body: `{"text":"x"}`, code: 400, says: "say what to send"},
		{name: "too long", body: `{"text":"x","secs":61,"commit":{"method":"POST","url":"/api/probe/ok"}}`, code: 400, says: "a hold counts 1 to 60 seconds"},
		{name: "a body over 256 KiB", body: `{"text":"x","commit":{"method":"POST","url":"/api/probe/ok","body":` + big + `}}`, code: 413, says: "over 256 KiB"},
		{name: "a whole request over the limit", body: `{"text":"` + strings.Repeat("x", CommitMax+64<<10) + `"}`, code: 413, says: "over 256 KiB"},
		{name: "forget, for Clear all", body: `{"text":"Clearing 9 notifications","keep":false,"hides":["a1","a2"],"commit":{"method":"POST","url":"/api/activity/forget","body":{"ids":["a1","a2"]}}}`, code: 201},
		{name: "a delete", body: `{"text":"x","commit":{"method":"delete","url":"/api/probe/ok?id=3"}}`, code: 201},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			code, _, raw := e.call(t, "POST", "/api/activity/holds", c.body)
			if code != c.code || !strings.Contains(raw, c.says) {
				t.Errorf("= %d %.200s, want %d %q", code, raw, c.code, c.says)
			}
		})
	}
}

// What a hold keeps to send is never served, and who made it is never written down.
func TestHoldKeepsItsRequestToItself(t *testing.T) {
	e := newHoldEnv(t)
	_, made, raw := e.call(t, "POST", "/api/activity/holds", `{"text":"Sending","commit":{"method":"POST","url":"/api/probe/ok","body":{"note":"kept-7f3"}}}`)
	_, note, raw2 := e.call(t, "POST", "/api/activity/notes", `{"kind":"fail","text":"Not cleaned","retry":{"method":"POST","url":"/api/probe/ok","body":{"note":"kept-7f3"}}}`)
	_, _, records := e.h.a.List()
	listed, _ := json.Marshal(records)
	for name, served := range map[string]string{"hold's 201": raw, "note's 201": raw2, "list": string(listed)} {
		if strings.Contains(served, "kept-7f3") || strings.Contains(served, "/api/probe") {
			t.Errorf("the %s serves the kept request: %s", name, served)
		}
	}
	file, err := os.ReadFile(e.file)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(file), "kept-7f3") {
		t.Errorf("the file lost the kept request: %s", file)
	}
	if strings.Contains(string(file), e.s.SessionToken()) {
		t.Errorf("the file keeps the session: %s", file)
	}
	if made.Record == nil || note.Record == nil {
		t.Fatalf("made %s / %s", raw, raw2)
	}
}

func TestHoldForgetting(t *testing.T) {
	cases := []struct {
		name  string
		extra string
		after time.Duration // after going out
		there bool
	}{
		{name: "keep false, just before 10 s", extra: `"keep":false,"hides":["a1"]`, after: ForgetAfter - time.Millisecond, there: true},
		{name: "keep false, at 10 s", extra: `"keep":false`, after: ForgetAfter, there: false},
		{name: "kept", extra: "", after: time.Hour, there: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			made := e.hold(t, holdBody("ok", c.extra))
			e.clock.Advance(5*time.Second + c.after)
			if e.gone(made.ID) == c.there {
				t.Errorf("there = %v, want %v", !e.gone(made.ID), c.there)
			}
		})
	}
}

func TestHoldAnswerIsServedForAMinute(t *testing.T) {
	e := newHoldEnv(t)
	made := e.hold(t, holdBody("job", ""))
	e.clock.Advance(5*time.Second + AnswerFor - time.Millisecond)
	if a := e.record(t, made.ID).Hold.Answer; a == nil || a.Status != 202 || string(a.Body) != `{"job":{"id":"a-job-1"}}` {
		t.Fatalf("answer at 59.999 s = %+v", a)
	}
	e.clock.Advance(time.Millisecond)
	if r := e.record(t, made.ID); r.Hold.Answer != nil || r.Hold.Into != "a-job-1" {
		t.Errorf("at 60 s: answer %+v, into %q", r.Hold.Answer, r.Hold.Into)
	}
}

func TestUndos(t *testing.T) {
	cases := []struct {
		name   string
		after  time.Duration
		back   string // the probe the way back goes to
		code   int
		state  string
		also   string
		sent   int
		forget bool
	}{
		{name: "taken back", after: 4999 * time.Millisecond, back: "ok", code: 200, state: "undone", sent: 1, forget: true},
		{name: "too late", after: 5 * time.Second, back: "ok", code: 409, state: "done", sent: 0},
		{name: "the way back refused", after: time.Second, back: "refuse", code: 502, state: "failed", also: "Not undone: the round was sent already", sent: 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			code, made, raw := e.call(t, "POST", "/api/activity/undos", `{"key":"PROJ-9","text":"Archived","undone":"Restored PROJ-9","undo":{"method":"POST","url":"/api/probe/`+c.back+`","body":{"key":"PROJ-9"}}}`)
			if code != 201 || made.Record.Kind != "undo" || made.Record.State != "done" || made.Record.Until != t0.UnixMilli()+5000 || !made.Record.Can.Undo {
				t.Fatalf("POST undos = %d %s", code, raw)
			}
			id := made.Record.ID
			e.clock.Advance(c.after)
			code, out, raw := e.call(t, "POST", "/api/activity/"+id+"/undo", "")
			if code != c.code || out.Record.State != c.state || out.Record.Also != c.also || out.Record.Can.Undo || len(e.probeCalls()) != c.sent {
				t.Fatalf("undo = %d %s with %d sent, want %d %s %q", code, raw, len(e.probeCalls()), c.code, c.state, c.also)
			}
			if c.sent == 1 && e.probeCalls()[0] != (probeCall{Path: "POST /api/probe/" + c.back, Body: `{"key":"PROJ-9"}`, Local: true}) {
				t.Errorf("way back sent %+v", e.probeCalls())
			}
			if c.code == 200 && out.Record.Text != "Restored PROJ-9" {
				t.Errorf("undone says %q", out.Record.Text)
			}
			if code, _, _ := e.call(t, "POST", "/api/activity/"+id+"/undo", ""); code != 409 {
				t.Errorf("a second undo = %d, want 409", code)
			}
			e.clock.Advance(ForgetAfter)
			if e.gone(id) != c.forget {
				t.Errorf("gone after 10 s = %v, want %v", e.gone(id), c.forget)
			}
		})
	}
}

// One Undo runs the way back; a second while it is out gets 409.
func TestUndoRunsOnce(t *testing.T) {
	e := newHoldEnv(t)
	_, made, _ := e.call(t, "POST", "/api/activity/undos", `{"text":"Archived","undo":{"method":"POST","url":"/api/probe/block"}}`)
	first := make(chan int)
	go func() { code, _, _ := e.call(t, "POST", "/api/activity/"+made.Record.ID+"/undo", ""); first <- code }()
	e.waitEntered(t)
	second := make(chan int, 1)
	go func() { code, _, _ := e.call(t, "POST", "/api/activity/"+made.Record.ID+"/undo", ""); second <- code }()
	select {
	case code := <-second:
		if code != 409 {
			t.Errorf("second undo = %d, want 409", code)
		}
	case <-e.entered:
		t.Errorf("the way back ran twice")
	}
	close(e.release)
	if code := <-first; code != 200 {
		t.Errorf("first undo = %d", code)
	}
	e.waitSettled(t, made.Record.ID)
}

func TestNotes(t *testing.T) {
	cases := []struct {
		name, body string
		code       int
		state      string
		can        Can
		seen       bool
	}{
		{name: "a result", body: `{"kind":"result","key":"PROJ-3","text":"Pushed edge: CI runs again","seen":true}`, code: 201, state: "done", seen: true},
		{name: "an auto result", body: `{"kind":"result","text":"Refreshed the board","auto":true}`, code: 201, state: "done"},
		{name: "a failure", body: `{"kind":"fail","key":"PROJ-8","text":"Not cleaned: a terminal is at work in PROJ-8"}`, code: 201, state: "failed"},
		{name: "a failure to try again", body: `{"kind":"fail","text":"Not cleaned","retry":{"method":"POST","url":"/api/probe/ok"}}`, code: 201, state: "failed", can: Can{Retry: true}},
		{name: "a result with a retry", body: `{"kind":"result","text":"x","retry":{"method":"POST","url":"/api/probe/ok"}}`, code: 400},
		{name: "a retry that is not a write", body: `{"kind":"fail","text":"x","retry":{"method":"GET","url":"/api/probe/ok"}}`, code: 400},
		{name: "another kind", body: `{"kind":"job","text":"x"}`, code: 400},
		{name: "no words", body: `{"kind":"fail"}`, code: 400},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			code, out, raw := e.call(t, "POST", "/api/activity/notes", c.body)
			if code != c.code {
				t.Fatalf("= %d %s, want %d", code, raw, c.code)
			}
			if code == 201 && (out.Record.State != c.state || out.Record.Can != c.can || out.Record.Seen != c.seen || out.Record.Ended != t0.UnixMilli()) {
				t.Errorf("record = %+v", out.Record)
			}
		})
	}
}

func TestRetry(t *testing.T) {
	cases := []struct {
		name  string
		make  func(e *holdEnv, t *testing.T) string
		code  int
		state string // "" when the record is forgotten
		also  string
		sent  int
	}{
		{name: "a failure's request works", code: 200, state: "", sent: 1, make: func(e *holdEnv, t *testing.T) string {
			_, out, _ := e.call(t, "POST", "/api/activity/notes", `{"kind":"fail","text":"Not cleaned","retry":{"method":"POST","url":"/api/probe/ok"}}`)
			return out.Record.ID
		}},
		{name: "a failure's request fails again", code: 502, state: "failed", also: "the round was sent already", sent: 1, make: func(e *holdEnv, t *testing.T) string {
			_, out, _ := e.call(t, "POST", "/api/activity/notes", `{"kind":"fail","text":"Not cleaned","retry":{"method":"POST","url":"/api/probe/refuse"}}`)
			return out.Record.ID
		}},
		{name: "a failure with nothing to run", code: 409, state: "failed", make: func(e *holdEnv, t *testing.T) string {
			_, out, _ := e.call(t, "POST", "/api/activity/notes", `{"kind":"fail","text":"Not cleaned"}`)
			return out.Record.ID
		}},
		{name: "a failed hold counts again", code: 200, state: "held", sent: 1, make: func(e *holdEnv, t *testing.T) string {
			r := e.hold(t, holdBody("refuse", ""))
			e.clock.Advance(5 * time.Second)
			return r.ID
		}},
		{name: "a hold that went out", code: 409, state: "done", sent: 1, make: func(e *holdEnv, t *testing.T) string {
			r := e.hold(t, holdBody("ok", ""))
			e.clock.Advance(5 * time.Second)
			return r.ID
		}},
		{name: "a result", code: 409, state: "done", make: func(e *holdEnv, t *testing.T) string {
			_, out, _ := e.call(t, "POST", "/api/activity/notes", `{"kind":"result","text":"Pushed"}`)
			return out.Record.ID
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			id := c.make(e, t)
			code, _, raw := e.call(t, "POST", "/api/activity/"+id+"/retry", "")
			if code != c.code || len(e.probeCalls()) != c.sent {
				t.Fatalf("retry = %d %s with %d sent, want %d", code, raw, len(e.probeCalls()), c.code)
			}
			if c.state == "" {
				if !e.gone(id) {
					t.Errorf("the failure was kept: %+v", e.record(t, id))
				}
				return
			}
			if r := e.record(t, id); r.State != c.state || r.Also != c.also {
				t.Errorf("record = %s %q, want %s %q", r.State, r.Also, c.state, c.also)
			}
		})
	}
	e := newHoldEnv(t)
	if code, _, _ := e.call(t, "POST", "/api/activity/a-none/retry", ""); code != http.StatusNotFound {
		t.Errorf("retry of nothing = %d", code)
	}
}

// Once a record needs nothing more, nothing of it stays in memory: no identity, way back or clock.
func TestHoldsLetGoOfMemory(t *testing.T) {
	cases := []struct {
		name string
		run  func(e *holdEnv, t *testing.T)
	}{
		{name: "a hold that went out", run: func(e *holdEnv, t *testing.T) {
			e.hold(t, holdBody("ok", ""))
			e.clock.Advance(5*time.Second + AnswerFor)
		}},
		{name: "a hold taken back", run: func(e *holdEnv, t *testing.T) {
			r := e.hold(t, holdBody("ok", ""))
			e.call(t, "DELETE", "/api/activity/holds/"+r.ID, "")
			e.clock.Advance(ForgetAfter)
		}},
		{name: "an undo that passed", run: func(e *holdEnv, t *testing.T) {
			e.call(t, "POST", "/api/activity/undos", `{"text":"Archived","undo":{"method":"POST","url":"/api/probe/ok"}}`)
			e.clock.Advance(UndoFor)
		}},
		{name: "an undo taken", run: func(e *holdEnv, t *testing.T) {
			_, out, _ := e.call(t, "POST", "/api/activity/undos", `{"text":"Archived","undo":{"method":"POST","url":"/api/probe/ok"}}`)
			e.call(t, "POST", "/api/activity/"+out.Record.ID+"/undo", "")
			e.clock.Advance(ForgetAfter)
		}},
		{name: "a failure tried again", run: func(e *holdEnv, t *testing.T) {
			_, out, _ := e.call(t, "POST", "/api/activity/notes", `{"kind":"fail","text":"Not cleaned","retry":{"method":"POST","url":"/api/probe/refuse"}}`)
			e.call(t, "POST", "/api/activity/"+out.Record.ID+"/retry", "")
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newHoldEnv(t)
			c.run(e, t)
			e.h.mu.Lock()
			defer e.h.mu.Unlock()
			if len(e.h.live) != 0 {
				t.Errorf("still in memory: %d", len(e.h.live))
			}
		})
	}
}
