package activity

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// fakeClock is the store's clock and the holds' timers: Advance moves it and runs what falls due,
// in order, on the caller's goroutine.
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	timers []*fakeTimer
}

type fakeTimer struct {
	c    *fakeClock
	at   time.Time
	f    func()
	done bool
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) After(d time.Duration, f func()) Timer {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := &fakeTimer{c: c, at: c.now.Add(d), f: f}
	c.timers = append(c.timers, t)
	return t
}

func (t *fakeTimer) Stop() bool {
	t.c.mu.Lock()
	defer t.c.mu.Unlock()
	was := !t.done
	t.done = true
	return was
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	end := c.now.Add(d)
	c.mu.Unlock()
	for {
		c.mu.Lock()
		var next *fakeTimer
		for _, t := range c.timers {
			if !t.done && !t.at.After(end) && (next == nil || t.at.Before(next.at)) {
				next = t
			}
		}
		if next == nil {
			c.now = end
			c.mu.Unlock()
			return
		}
		c.now = next.at
		next.done = true
		c.mu.Unlock()
		next.f()
	}
}

// probeCall is what a probe route saw: the request a hold, an undo or a retry sent.
type probeCall struct {
	Path  string
	Body  string
	Local bool // server.LocalBrowser: the maker's address and host came along
}

type holdEnv struct {
	s       *serverpkg.Server
	ts      *httptest.Server
	clock   *fakeClock
	h       *holds
	file    string
	cookie  string
	settled chan string
	entered chan struct{}
	release chan struct{}
	hooks   func(a *Activity) // set on every store the env makes, its restarts' too

	mu    sync.Mutex
	calls []probeCall
}

var t0 = time.UnixMilli(1_800_000_000_000)

// newHoldEnv serves the routes through the whole handler chain on a real port, with probe routes
// for held requests to land on:
//
//	ok      200 {"ok":true}
//	job     202 {"job":{"id":"a-job-1"}}
//	bigjob  202 {"pad":<256 KiB>,"job":{"id":"a-job-2"}}
//	ask     200 {"ask":{"id":"ask-7"}}
//	refuse  409 {"error":"the round was sent already"}
//	text    500 "disk full\nand more"
//	panic   panics "boom"
//	block   waits for release, then 200
func newHoldEnv(t *testing.T) *holdEnv { return newHoldEnvWith(t, nil) }

// newHoldEnvWith is newHoldEnv with hooks set on the store before it starts, as another kind would.
func newHoldEnvWith(t *testing.T, hooks func(a *Activity)) *holdEnv {
	t.Helper()
	e := &holdEnv{clock: &fakeClock{now: t0}, settled: make(chan string, 64), entered: make(chan struct{}, 4), release: make(chan struct{}), hooks: hooks}
	e.file = filepath.Join(t.TempDir(), "activity.json")
	MakeStore = func(*serverpkg.Server) *Activity { return e.store() }
	t.Cleanup(func() { MakeStore = nil })
	s, mux, _ := serverpkg.NewTestServer(t)
	t.Cleanup(func() { stores.Delete(s); kits.Delete(s) })
	e.s = s
	s.Cfg.Password, s.Cfg.Secret = "pw", "secret"
	probe := func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		e.mu.Lock()
		e.calls = append(e.calls, probeCall{Path: r.Method + " " + r.URL.RequestURI(), Body: string(body), Local: serverpkg.LocalBrowser(r)})
		e.mu.Unlock()
		switch r.PathValue("what") {
		case "ok":
			httpx.WriteJSON(w, map[string]bool{"ok": true})
		case "job":
			httpx.WriteJSONAs(w, http.StatusAccepted, map[string]any{"job": map[string]string{"id": "a-job-1"}})
		case "bigjob":
			httpx.WriteJSONAs(w, http.StatusAccepted, map[string]any{"pad": strings.Repeat("x", answerMax), "job": map[string]string{"id": "a-job-2"}})
		case "ask":
			httpx.WriteJSON(w, map[string]any{"ask": map[string]string{"id": "ask-7"}})
		case "refuse":
			httpx.WriteJSONAs(w, http.StatusConflict, map[string]string{"error": "the round was sent already"})
		case "text":
			http.Error(w, "disk full\nand more", http.StatusInternalServerError)
		case "panic":
			panic("boom")
		case "block":
			e.entered <- struct{}{}
			<-e.release
			httpx.WriteJSON(w, map[string]bool{"ok": true})
		}
	}
	for _, m := range []string{"POST", "PUT", "PATCH", "DELETE"} {
		mux.HandleFunc(m+" /api/probe/{what}", probe)
	}
	e.ts = httptest.NewUnstartedServer(s.Handler(mux))
	s.Cfg.Listen = e.ts.Listener.Addr().String()
	e.ts.Start()
	t.Cleanup(e.ts.Close)
	e.cookie = serverpkg.CookieName(s.Cfg.Listen) + "=" + s.SessionToken()
	e.h = kitOf(s)
	e.h.settled = func(id string) { e.settled <- id }
	return e
}

// store is a store over the env's file and clock, with the env's hooks.
func (e *holdEnv) store() *Activity {
	a := New(Options{File: e.file, Now: e.clock.Now, After: e.clock.After})
	if e.hooks != nil {
		e.hooks(a)
	}
	return a
}

// restart plays Workbench starting again over the same file: the old holds stop, a new store loads.
func (e *holdEnv) restart(t *testing.T) {
	t.Helper()
	e.h.stop()
	a := e.store()
	h := newHolds(a, e.h.root)
	h.settled = func(id string) { e.settled <- id }
	if err := a.Start(); err != nil {
		t.Fatal(err)
	}
	stores.Store(e.s, a)
	kits.Store(e.s, h)
	e.h = h
}

// call makes a request as the signed-in tab, and decodes a record answer when there is one.
func (e *holdEnv) call(t *testing.T, method, path, body string) (int, recordAnswer, string) {
	t.Helper()
	req, err := http.NewRequest(method, e.ts.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Cookie", e.cookie)
	req.Header.Set("Content-Type", "application/json")
	res, err := e.ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var out recordAnswer
	_ = json.Unmarshal(raw, &out)
	return res.StatusCode, out, string(raw)
}

// hold makes a hold of a probe request and checks the 201.
func (e *holdEnv) hold(t *testing.T, body string) Record {
	t.Helper()
	code, out, raw := e.call(t, "POST", "/api/activity/holds", body)
	if code != http.StatusCreated || out.Record == nil {
		t.Fatalf("POST holds = %d %s", code, raw)
	}
	return *out.Record
}

func (e *holdEnv) record(t *testing.T, id string) Record {
	t.Helper()
	r, _, ok := e.h.a.Get(id)
	if !ok {
		t.Fatalf("record %s is gone", id)
	}
	return r
}

func (e *holdEnv) gone(id string) bool {
	_, _, ok := e.h.a.Get(id)
	return !ok
}

func (e *holdEnv) probeCalls() []probeCall {
	e.mu.Lock()
	defer e.mu.Unlock()
	return slices.Clone(e.calls)
}

// waitEntered waits for the block probe to have a request in hand.
func (e *holdEnv) waitEntered(t *testing.T) {
	t.Helper()
	select {
	case <-e.entered:
	case <-time.After(30 * time.Second):
		t.Fatal("the held request never reached the block probe")
	}
}

func (e *holdEnv) waitSettled(t *testing.T, id string) {
	t.Helper()
	select {
	case got := <-e.settled:
		if got != id {
			t.Fatalf("settled %s, want %s", got, id)
		}
	case <-time.After(30 * time.Second):
		t.Fatalf("%s never settled", id)
	}
}

// holdBody is a hold of the probe route what, with words and options as named.
func holdBody(what string, extra string) string {
	b := `{"key":"PROJ-12","text":"Sending round 2 to the agent","done":"Sent round 2 to the agent","commit":{"method":"POST","url":"/api/probe/` + what + `","body":{"round":2}}`
	if extra != "" {
		b += "," + extra
	}
	return b + "}"
}
