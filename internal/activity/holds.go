package activity

// Holds: an action that waits out its Undo window on the server. The server owns the clock: a hold
// goes out at its until whether or not a tab is still open, through the server's own handler chain
// with the identity of the request that made it. Undo and going out take one lock, so exactly one
// of them wins. A restart never sends a hold late: it comes back failed with Retry.

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"
)

const (
	// HoldFor is how long a hold counts unless it asks for its own seconds.
	HoldFor = 5 * time.Second
	// HoldMax is the longest a hold may count.
	HoldMax = time.Minute
	// PauseCap is the pause a hold may have in all; at the cap it resumes by itself.
	PauseCap = 30 * time.Second
	// AnswerFor is how long a hold's answer is served, for the tab that made it.
	AnswerFor = time.Minute
	// ForgetAfter is how long an undone tombstone, and a keep:false hold once it went out, stay.
	ForgetAfter = 10 * time.Second
	// UndoFor is how long an undo record offers Undo, and keeps its way back.
	UndoFor = 5 * time.Second
	// CommitMax is the largest body a kept request may carry.
	CommitMax = 256 << 10
	// answerMax is the largest answer body kept for hold.answer.
	answerMax = 256 << 10

	notSent   = "Not sent"
	restarted = "Workbench restarted"
)

// errTooBig is a kept request over CommitMax.
var errTooBig = errors.New("the request body is over 256 KiB")

// identity is what a request is known by: the session cookie, the name it addressed the server by,
// where it came from and what a proxy said about it (server.LocalBrowser reads the last two).
type identity struct {
	ctx                  context.Context
	cookie, host, remote string
	proxy                http.Header
}

func (w identity) set() bool { return w.cookie != "" || w.host != "" || w.remote != "" }

var proxyHeaders = []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Real-Ip"}

func identityOf(r *http.Request) identity {
	who := identity{ctx: context.WithoutCancel(r.Context()), cookie: r.Header.Get("Cookie"), host: r.Host, remote: r.RemoteAddr, proxy: http.Header{}}
	for _, h := range proxyHeaders {
		if vs := r.Header.Values(h); len(vs) > 0 {
			who.proxy[h] = vs
		}
	}
	return who
}

// holds keeps the clocks, identities and ways back of holds and undos; the records are the store's.
// mu is the one lock undo, pause and going out take; it is taken before the store's own.
type holds struct {
	a       *Activity
	root    http.Handler
	settled func(id string) // tests: a hold or a retry ended

	mu      sync.Mutex
	live    map[string]*live
	stopped bool
}

// live is what a record keeps in memory only.
type live struct {
	who       identity
	pausedAt  time.Time
	pausedFor time.Duration
	back      *Request // an undo's way back, for UndoFor
	undone    string   // what an undo says once taken back
	busy      bool     // a way back or a retry is out
	timers    map[string]*armed
}

type armed struct {
	n int
	t Timer
}

func newHolds(a *Activity, root http.Handler) *holds {
	h := &holds{a: a, root: root, live: map[string]*live{}}
	restart := func(r *Record, kept **Request) bool { return afterRestart(r, *kept, h.now().UnixMilli()) }
	a.OnLoad(KindHold, restart)
	a.OnLoad(KindUndo, restart)
	a.OnRetry(KindHold, h.serveRetry)
	a.OnRetry(KindFail, h.serveRetry)
	return h
}

func (h *holds) now() time.Time { return h.a.Now() }

func (h *holds) liveOf(id string) *live {
	lv := h.live[id]
	if lv == nil {
		lv = &live{timers: map[string]*armed{}}
		h.live[id] = lv
	}
	return lv
}

// later runs f under h.mu after d, unless the same id and slot is armed again, cancelled or
// stopped first.
func (h *holds) later(id, slot string, d time.Duration, f func()) {
	lv := h.liveOf(id)
	a := lv.timers[slot]
	if a == nil {
		a = &armed{}
		lv.timers[slot] = a
	} else if a.t != nil {
		a.t.Stop()
	}
	a.n++
	n := a.n
	fire := func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.stopped || h.live[id] != lv || lv.timers[slot] != a || a.n != n {
			return
		}
		a.t = nil
		f()
		h.tidyLocked(id)
	}
	a.t = h.a.After(d, fire)
}

// tidyLocked lets go of what a record keeps in memory once nothing is armed, out or kept for it.
func (h *holds) tidyLocked(id string) {
	lv := h.live[id]
	if lv == nil || lv.busy || lv.back != nil || lv.who.set() {
		return
	}
	for _, a := range lv.timers {
		if a.t != nil {
			return
		}
	}
	delete(h.live, id)
}

func (h *holds) cancel(id, slot string) {
	if lv := h.live[id]; lv != nil {
		if a := lv.timers[slot]; a != nil {
			if a.t != nil {
				a.t.Stop()
			}
			delete(lv.timers, slot)
		}
	}
}

// forgetLater drops a record, and what it keeps in memory, after ForgetAfter.
func (h *holds) forgetLater(id string) {
	h.later(id, "forget", ForgetAfter, func() {
		h.dropLocked(id)
	})
}

func (h *holds) dropLocked(id string) {
	if lv := h.live[id]; lv != nil {
		for _, a := range lv.timers {
			if a.t != nil {
				a.t.Stop()
			}
		}
		delete(h.live, id)
	}
	h.a.Drop(id)
}

// stop cancels every clock: a hold still counting is not sent, and the next start says so.
func (h *holds) stop() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.stopped = true
	for _, lv := range h.live {
		for _, a := range lv.timers {
			if a.t != nil {
				a.t.Stop()
			}
		}
	}
}

// checkCommit refuses a kept request that is not one of Workbench's own writes.
func checkCommit(c *Request) error {
	if c == nil {
		return errors.New("say what to send")
	}
	c.Method = strings.ToUpper(c.Method)
	switch c.Method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		return fmt.Errorf("%q is not a write", c.Method)
	}
	u, err := url.Parse(c.URL)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil || u.Opaque != "" || u.Fragment != "" || u.RawPath != "" {
		return fmt.Errorf("%q is not a path of Workbench's", c.URL)
	}
	p := u.Path
	if !strings.HasPrefix(p, "/api/") || path.Clean(p) != p {
		return fmt.Errorf("%q is not under /api/", c.URL)
	}
	if p == "/api/activity/holds" || strings.HasPrefix(p, "/api/activity/holds/") {
		return errors.New("a hold cannot hold a hold")
	}
	if len(c.Body) > CommitMax {
		return errTooBig
	}
	if len(c.Body) > 0 && !json.Valid(c.Body) {
		return errors.New("the request body is not JSON")
	}
	return nil
}

// send runs a kept request through the server's handler chain as who, and answers how it went.
// A handler's panic is a 500, not the end of Workbench.
func (h *holds) send(who identity, c Request) (ans said) {
	ctx := who.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	req, err := http.NewRequestWithContext(ctx, c.Method, c.URL, bytes.NewReader(c.Body))
	if err != nil {
		return answerOf(http.StatusBadRequest, []byte(err.Error()))
	}
	req.RequestURI, req.Host, req.RemoteAddr = c.URL, who.host, who.remote
	for k, vs := range who.proxy {
		req.Header[k] = vs
	}
	if who.cookie != "" {
		req.Header.Set("Cookie", who.cookie)
	}
	if len(c.Body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	defer func() {
		if p := recover(); p != nil {
			ans = answerOf(http.StatusInternalServerError, fmt.Appendf(nil, `{"error":%q}`, fmt.Sprint(p)))
		}
	}()
	h.root.ServeHTTP(rec, req)
	return answerOf(rec.Code, rec.Body.Bytes())
}

// said is what a hold, a way back or a retry reads from the answer its request got, read from the
// whole body before it is kept: the job it started, the ask it made, and why it was refused.
type said struct {
	Answer
	into, ask, why string
}

// answerOf keeps an answer's body as JSON: a text body becomes a JSON string, and one over
// answerMax is left out. Its job, ask and error are read from the whole body first.
func answerOf(status int, body []byte) said {
	body = bytes.TrimSpace(body)
	out := said{Answer: Answer{Status: status}, into: idOf(body, "job"), ask: idOf(body, "ask"), why: whyOf(status, body)}
	switch {
	case len(body) == 0 || len(body) > answerMax:
	case json.Valid(body):
		out.Body = body
	default:
		out.Body, _ = json.Marshal(string(body))
	}
	return out
}

func (a Answer) ok() bool { return a.Status >= 200 && a.Status < 300 }

// whyOf is an answer's error in one line: its JSON error, its text, else its status. A 401 is the
// session that made the request having ended.
func whyOf(status int, body []byte) string {
	if status == http.StatusUnauthorized {
		return "you were signed out"
	}
	var said struct {
		Error string `json:"error"`
	}
	text := string(body)
	if json.Unmarshal(body, &said) == nil || json.Valid(body) {
		text = ""
		_ = json.Unmarshal(body, &text)
	}
	why, _, _ := strings.Cut(strings.TrimSpace(cmp.Or(said.Error, text)), "\n")
	return cmp.Or(why, strings.ToLower(http.StatusText(status)), fmt.Sprintf("status %d", status))
}

// idOf reads an answer's job or ask: an id, or an object with one.
func idOf(body []byte, field string) string {
	var fields map[string]json.RawMessage
	if json.Unmarshal(body, &fields) != nil {
		return ""
	}
	var id string
	if json.Unmarshal(fields[field], &id) == nil {
		return id
	}
	var obj struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(fields[field], &obj)
	return obj.ID
}

func failedText(w *Words, why string) string {
	lead := notSent
	if w != nil {
		lead = cmp.Or(w.Failed, notSent)
	}
	return lead + ": " + why
}

// afterRestart is what a hold or an undo kept over a restart comes back as; false means forget it. A hold
// that had not gone out is cancelled and can be sent again; an undo can no longer be taken back,
// its way back having been in memory; a tombstone is gone; no answer is served any more.
func afterRestart(r *Record, kept *Request, now int64) bool {
	if r.Hold != nil && r.Hold.Answer != nil {
		r.Hold.Answer, r.Changed = nil, now
	}
	switch {
	case r.State == StateUndone:
		return false
	case r.Kind == KindHold && (r.State == StateHeld || r.State == StateRunning):
		var w *Words
		if kept != nil {
			w = kept.Words
		}
		r.State, r.Text, r.Ended, r.Until, r.Seen, r.Changed = StateFailed, failedText(w, restarted), now, 0, false, now
		r.Can = Can{Retry: kept != nil}
		if r.Hold != nil {
			r.Hold.Left, r.Hold.Paused = 0, false
		}
	case r.Kind == KindUndo && (r.Can.Undo || r.Until != 0):
		r.Can.Undo, r.Until, r.Changed = false, 0, now
	}
	return true
}

// HoldIn is POST /api/activity/holds's body.
type HoldIn struct {
	Key    string   `json:"key"`
	Place  *Place   `json:"place"`
	Text   string   `json:"text"`
	Also   string   `json:"also"`
	Done   string   `json:"done"`
	Failed string   `json:"failed"`
	Go     *Go      `json:"go"`
	Commit *Request `json:"commit"`
	Hides  []string `json:"hides"`
	Keep   *bool    `json:"keep"`
	Secs   int      `json:"secs"`
}

// hold keeps a request for its Undo window and starts its clock.
func (h *holds) hold(in HoldIn, who identity) (Record, error) {
	if strings.TrimSpace(in.Text) == "" {
		return Record{}, errors.New("a hold says what it holds")
	}
	wait := time.Duration(in.Secs) * time.Second
	if in.Secs == 0 {
		wait = HoldFor
	}
	if wait < time.Second || wait > HoldMax {
		return Record{}, fmt.Errorf("a hold counts 1 to %d seconds", int(HoldMax.Seconds()))
	}
	if err := checkCommit(in.Commit); err != nil {
		return Record{}, err
	}
	kept := *in.Commit
	kept.Words = &Words{Counting: in.Text, Done: cmp.Or(in.Done, in.Text), Failed: in.Failed}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.stopped {
		return Record{}, errors.New("Workbench is stopping")
	}
	until := h.now().Add(wait).UnixMilli()
	r := h.a.Add(Record{Kind: KindHold, State: StateHeld, Key: in.Key, Place: in.Place, Text: in.Text, Also: in.Also, Until: until, Go: in.Go,
		Can: Can{Undo: true}, Hold: &Hold{Left: wait.Milliseconds(), Hides: in.Hides, Keep: in.Keep == nil || *in.Keep}}, &kept)
	h.liveOf(r.ID).who = who
	h.armOut(r.ID, wait)
	return r, nil
}

func (h *holds) armOut(id string, d time.Duration) {
	h.later(id, "clock", d, func() { h.goOutLocked(id) })
}

// goOutLocked sends a hold whose time has come. It is called with h.mu held, lets go of it while
// the request is out, and holds it again on return.
func (h *holds) goOutLocked(id string) {
	r, kept, ok := h.a.Get(id)
	if !ok || r.Kind != KindHold || r.State != StateHeld || r.Hold.Paused || kept == nil {
		return
	}
	h.a.Update(id, func(r *Record, _ **Request) bool {
		r.State, r.Can = StateRunning, Can{}
		r.Hold.Left = 0
		return true
	})
	who, c := h.liveOf(id).who, *kept
	h.mu.Unlock()
	ans := h.send(who, c)
	h.mu.Lock()
	h.endLocked(id, c.Words, ans)
	if h.settled != nil {
		h.mu.Unlock()
		h.settled(id)
		h.mu.Lock()
	}
}

// endLocked records how a hold's request was answered.
func (h *holds) endLocked(id string, w *Words, ans said) {
	r, ok := h.a.Update(id, func(r *Record, kept **Request) bool {
		r.Ended, r.Until, r.Seen = h.now().UnixMilli(), 0, false
		r.Hold.Answer = &ans.Answer
		if ans.ok() {
			r.State, r.Can = StateDone, Can{}
			if w != nil {
				r.Text = w.Done
			}
			r.Hold.Into, r.Ask = ans.into, ans.ask
			*kept = nil
			return true
		}
		r.State, r.Text, r.Can = StateFailed, failedText(w, ans.why), Can{Retry: *kept != nil}
		return true
	})
	if !ok {
		return
	}
	if lv := h.live[id]; lv != nil {
		lv.who = identity{}
	}
	h.cancel(id, "clock")
	h.later(id, "answer", AnswerFor, func() {
		h.a.Update(id, func(r *Record, _ **Request) bool {
			if r.Hold != nil {
				r.Hold.Answer = nil
			}
			return false
		})
	})
	if !r.Hold.Keep {
		h.forgetLater(id)
	}
}

// errGone is a record the store does not have.
var errGone = errors.New("no such record")

// undoHold takes a hold back before it goes out. Its second answer is false when it had already
// gone out, or was taken back, and the record is as it is now.
func (h *holds) undoHold(id string) (Record, bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r, _, ok := h.a.Get(id)
	switch {
	case !ok || r.Kind != KindHold:
		return Record{}, false, errGone
	case r.State != StateHeld:
		return r, false, nil
	}
	h.cancel(id, "clock")
	r, _ = h.a.Update(id, func(r *Record, kept **Request) bool {
		r.State, r.Until, r.Can, r.Ended = StateUndone, 0, Can{}, h.now().UnixMilli()
		r.Hold.Left, r.Hold.Paused = 0, false
		*kept = nil
		return true
	})
	h.liveOf(id).who = identity{}
	h.forgetLater(id)
	return r, true, nil
}

// pause stops or starts a held hold's clock. A hold pauses for PauseCap in all, then counts again
// by itself. Its second answer is false when the hold is no longer held.
func (h *holds) pause(id string, on bool) (Record, bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r, _, ok := h.a.Get(id)
	switch {
	case !ok || r.Kind != KindHold:
		return Record{}, false, errGone
	case r.State != StateHeld:
		return r, false, nil
	}
	lv := h.liveOf(id)
	switch {
	case on && !r.Hold.Paused && lv.pausedFor < PauseCap:
		now := h.now()
		left := max(r.Until-now.UnixMilli(), 0)
		r, _ = h.a.Update(id, func(r *Record, _ **Request) bool {
			r.Until, r.Hold.Paused, r.Hold.Left = 0, true, left
			return false
		})
		lv.pausedAt = now
		h.later(id, "clock", PauseCap-lv.pausedFor, func() { h.resumeLocked(id) })
	case !on && r.Hold.Paused:
		r = h.resumeLocked(id)
	}
	return r, true, nil
}

func (h *holds) resumeLocked(id string) Record {
	lv := h.liveOf(id)
	now := h.now()
	lv.pausedFor += now.Sub(lv.pausedAt)
	r, _ := h.a.Update(id, func(r *Record, _ **Request) bool {
		r.Until, r.Hold.Paused = now.UnixMilli()+r.Hold.Left, false
		return false
	})
	h.armOut(id, time.Duration(r.Hold.Left)*time.Millisecond)
	return r
}

// retryHold counts a failed hold's kept request down again, for HoldFor, as who.
func (h *holds) retryHoldLocked(id string, who identity) (Record, error) {
	r, _ := h.a.Update(id, func(r *Record, kept **Request) bool {
		if (*kept).Words != nil {
			r.Text = (*kept).Words.Counting
		}
		r.State, r.Ended, r.Seen, r.Ask = StateHeld, 0, false, ""
		r.Until, r.Can = h.now().Add(HoldFor).UnixMilli(), Can{Undo: true}
		r.Hold.Left, r.Hold.Paused, r.Hold.Into, r.Hold.Answer = HoldFor.Milliseconds(), false, "", nil
		return true
	})
	lv := h.liveOf(id)
	lv.who, lv.pausedFor = who, 0
	h.cancel(id, "answer")
	h.cancel(id, "forget")
	h.armOut(id, HoldFor)
	return r, nil
}
