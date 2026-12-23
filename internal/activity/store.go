// Package activity is Workbench's one list of what is happening and what happened: jobs, holds,
// undos, results and failures, one record each, the same in every tab (design/activity/CONTRACT.md).
// The store keeps the records and the requests kept beside them, writes them to activity.json, and
// answers GET /api/activity; each kind brings its own rules through the OnLoad, OnRetry and OnStop
// hooks. Holds, undos and notes are this package's own kinds (holds.go, undos.go); jobs are the job
// runner's.
package activity

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
)

// Kinds and states of a record (contract section 2).
const (
	KindJob    = "job"
	KindHold   = "hold"
	KindUndo   = "undo"
	KindResult = "result"
	KindFail   = "fail"

	StateHeld    = "held"
	StateQueued  = "queued"
	StateRunning = "running"
	StateWaiting = "waiting"
	StateDone    = "done"
	StateFailed  = "failed"
	StateStopped = "stopped"
	StateUndone  = "undone"
)

// Retention: ended records are kept Keep or KeepRows, the oldest going first; a review job's result
// is dropped ReviewKeep after it ended.
const (
	Keep       = 7 * 24 * time.Hour
	KeepRows   = 100
	ReviewKeep = 24 * time.Hour
)

// Record is one line of the list.
type Record struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	State   string `json:"state"`
	Key     string `json:"key"`
	Place   *Place `json:"place,omitempty"`
	Text    string `json:"text"`
	Also    string `json:"also,omitempty"`
	At      int64  `json:"at"`
	Changed int64  `json:"changed"`
	Ended   int64  `json:"ended,omitempty"`
	Until   int64  `json:"until"`
	Auto    bool   `json:"auto,omitempty"`
	Go      *Go    `json:"go,omitempty"`
	Seen    bool   `json:"seen"`
	Can     Can    `json:"can"`
	Ask     string `json:"ask,omitempty"`
	Job     *Job   `json:"job,omitempty"`
	Hold    *Hold  `json:"hold,omitempty"`
}

// clone is a record that shares nothing with r: the store changes its records' parts in place, under
// its lock, so a record it hands out, or is handed, is a copy of every part.
func (r Record) clone() Record {
	if r.Place != nil {
		p := *r.Place
		r.Place = &p
	}
	if r.Go != nil {
		g := *r.Go
		g.Args = slices.Clone(g.Args)
		r.Go = &g
	}
	if r.Job != nil {
		j := *r.Job
		j.Result, j.Parts = slices.Clone(j.Result), slices.Clone(j.Parts)
		r.Job = &j
	}
	if r.Hold != nil {
		h := *r.Hold
		h.Hides = slices.Clone(h.Hides)
		if h.Answer != nil {
			an := *h.Answer
			an.Body = slices.Clone(an.Body)
			h.Answer = &an
		}
		r.Hold = &h
	}
	return r
}

// clone is a kept request that shares nothing with q.
func (q *Request) clone() *Request {
	if q == nil {
		return nil
	}
	c := *q
	c.Body = slices.Clone(c.Body)
	if c.Words != nil {
		w := *c.Words
		c.Words = &w
	}
	return &c
}

// Place is where a record's line is drawn in place.
type Place struct {
	View string `json:"view"`
	Ref  string `json:"ref,omitempty"`
}

// Go is what a record's Open does.
type Go struct {
	Label string          `json:"label"`
	View  string          `json:"view"`
	Args  json.RawMessage `json:"args,omitempty"`
}

// Can is what a record's row offers.
type Can struct {
	Undo  bool `json:"undo"`
	Stop  bool `json:"stop"`
	Retry bool `json:"retry"`
}

// Job is a job record's own part. Usually is ms; Expired is a review result dropped after ReviewKeep.
type Job struct {
	Name    string          `json:"name"`
	Step    string          `json:"step,omitempty"`
	N       int             `json:"n,omitempty"`
	Of      int             `json:"of,omitempty"`
	Usually int64           `json:"usually,omitempty"`
	Review  bool            `json:"review,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Expired bool            `json:"expired,omitempty"`
	Parts   []Part          `json:"parts,omitempty"`
}

// Part is one part of a job with parts (Add PRs' cards, clean-up's tickets).
type Part struct {
	Key   string `json:"key"`
	Text  string `json:"text,omitempty"`
	State string `json:"state"`
	Error string `json:"error,omitempty"`
}

// Hold is a hold record's own part.
type Hold struct {
	Left   int64    `json:"left"`
	Paused bool     `json:"paused"`
	Hides  []string `json:"hides,omitempty"`
	Keep   bool     `json:"keep"`
	Into   string   `json:"into,omitempty"`
	Answer *Answer  `json:"answer,omitempty"`
}

// Answer is the status and body a hold's request was answered with.
type Answer struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body,omitempty"`
}

// Request is a kept request: a job's start, a hold's commit, a failure's retry. It is kept beside its
// record, written with it and never served; who sent it is never kept. Words are a hold's.
type Request struct {
	Method string          `json:"method"`
	URL    string          `json:"url"`
	Body   json.RawMessage `json:"body,omitempty"`
	Words  *Words          `json:"words,omitempty"`
}

// Words are what a hold's line says while it counts, once it went out, and when it did not.
type Words struct {
	Counting string `json:"counting"`
	Done     string `json:"done"`
	Failed   string `json:"failed,omitempty"`
}

// Timer is what a deadline runs on: time.AfterFunc's, or a test's.
type Timer interface{ Stop() bool }

// Options make a store: its file ("" keeps nothing), and its clock and timers (time's by default).
type Options struct {
	File  string
	Now   func() time.Time
	After func(time.Duration, func()) Timer
}

// Activity is the store.
type Activity struct {
	o Options

	mu      sync.Mutex
	started bool
	onLoad  map[string]LoadHook
	onRetry map[string]Hook
	onStop  map[string]Hook
	sources map[string]*Publisher // by job.name (publish.go)
	owners  map[string]string     // job.name -> who makes its records: a source or the runner (claimJobName)
	recs    []*entry
	rev     int64
	ceil    int64 // the rev the file says the next start begins at, at least
	seq     int64
}

type entry struct {
	R    Record   `json:"record"`
	Kept *Request `json:"kept,omitempty"`
	Src  string   `json:"src,omitempty"` // a published job's source and ref (publish.go)
}

// saved is activity.json: the records, and the rev the next start begins at, at least (revAhead
// past the rev when written), so no tab holds a rev a restart hands out again, whatever the clock.
type saved struct {
	Rev  int64    `json:"rev"`
	List []*entry `json:"list"`
}

// revAhead is how far ahead of the rev the file's rev is written. A change that is not written (a
// job's step) moves the rev on without the file; one that reaches the file's rev writes it.
const revAhead = 1000

// New makes a store; Start loads it.
func New(o Options) *Activity {
	return &Activity{o: o, onLoad: map[string]LoadHook{}, onRetry: map[string]Hook{}, onStop: map[string]Hook{}, sources: map[string]*Publisher{}, owners: map[string]string{}}
}

// Now is the store's clock.
func (a *Activity) Now() time.Time {
	if a.o.Now != nil {
		return a.o.Now()
	}
	return time.Now()
}

// After runs f after d on the store's timers.
func (a *Activity) After(d time.Duration, f func()) Timer {
	if a.o.After != nil {
		return a.o.After(d, f)
	}
	return time.AfterFunc(d, f)
}

func (a *Activity) mustNotHaveStarted(what string) {
	if a.started {
		panic("activity: " + what + " after Start")
	}
}

// Start loads the file: each record kept over a restart goes through its kind's OnLoad hook, which
// may change it or forget it. The rev starts at the clock, or past every rev handed out before (the
// file's rev) if that is later, as with a clock set back: a tab never holds a rev that comes anew.
func (a *Activity) Start() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.started {
		return nil
	}
	a.started = true
	a.rev = a.Now().UnixMilli()
	if a.o.File == "" {
		return nil
	}
	data, err := os.ReadFile(a.o.File)
	if os.IsNotExist(err) {
		return nil
	}
	var kept saved
	if err == nil {
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.DisallowUnknownFields()
		if err = dec.Decode(&kept); err == nil && kept.Rev <= 0 {
			err = errors.New("activity.json has no rev")
		}
	}
	if err != nil {
		return a.keepAsideLocked(err)
	}
	a.rev = max(a.rev, kept.Rev)
	now := a.Now().UnixMilli()
	a.recs = slices.DeleteFunc(kept.List, func(e *entry) bool {
		f := a.onLoad[e.R.Kind]
		if e.Src != "" {
			f = a.restartedLocked
		}
		if e.R.ID == "" {
			return true
		}
		if f == nil {
			return false
		}
		state := e.R.State
		if !f(&e.R, &e.Kept) {
			return true
		}
		if e.R.State != state {
			e.R.Changed = now
			if ended(e.R.State) && !ended(state) && e.R.Ended == 0 {
				e.R.Ended = now
			}
		}
		return false
	})
	for _, e := range a.recs {
		dropUnused(e)
	}
	a.pruneLocked()
	a.saveLocked()
	return nil
}

// keepAsideLocked moves a list that cannot be read to activity.json.bad-<time>, for a look, and
// starts empty: the next save would write over it otherwise. Both errors are said.
func (a *Activity) keepAsideLocked(err error) error {
	bad := a.o.File + ".bad-" + a.Now().UTC().Format("20060102T150405.000Z")
	if mv := os.Rename(a.o.File, bad); mv != nil {
		a.o.File = ""
		return fmt.Errorf("%w; not moved aside (%v), so not written this run", err, mv)
	}
	return fmt.Errorf("%w; kept as %s", err, bad)
}

// dropUnused lets go of a kept request its record can no longer use: ended, with no Retry or Undo
// left. It says whether it let one go.
func dropUnused(e *entry) bool {
	if e.Kept == nil || !ended(e.R.State) || e.R.Can.Retry || e.R.Can.Undo {
		return false
	}
	e.Kept = nil
	return true
}

func (a *Activity) saveLocked() {
	if a.o.File == "" {
		return
	}
	ceil := a.rev + revAhead
	if data, err := json.Marshal(saved{Rev: ceil, List: a.recs}); err == nil && fsx.WriteFileAtomic(a.o.File, data) == nil {
		a.ceil = ceil
	}
}

func ended(state string) bool {
	switch state {
	case StateDone, StateFailed, StateStopped, StateUndone:
		return true
	}
	return false
}

// pruneLocked applies retention, and reports whether anything changed.
func (a *Activity) pruneLocked() bool {
	now := a.Now()
	cut, reviewCut := now.Add(-Keep).UnixMilli(), now.Add(-ReviewKeep).UnixMilli()
	n := len(a.recs)
	a.recs = slices.DeleteFunc(a.recs, func(e *entry) bool { return ended(e.R.State) && e.R.Ended != 0 && e.R.Ended < cut })
	changed := len(a.recs) != n
	var ends []int
	for i, e := range a.recs {
		if ended(e.R.State) {
			ends = append(ends, i)
		}
		if j := e.R.Job; j != nil && j.Review && j.Result != nil && e.R.Ended != 0 && e.R.Ended < reviewCut {
			j.Result, j.Expired, changed = nil, true, true
		}
	}
	if over := len(ends) - KeepRows; over > 0 {
		slices.SortFunc(ends, func(x, y int) int { return int(a.recs[x].R.Ended - a.recs[y].R.Ended) })
		drop := map[*entry]bool{}
		for _, i := range ends[:over] {
			drop[a.recs[i]] = true
		}
		a.recs = slices.DeleteFunc(a.recs, func(e *entry) bool { return drop[e] })
		changed = true
	}
	if changed {
		a.rev++
	}
	return changed
}

func (a *Activity) findLocked(id string) *entry {
	if i := slices.IndexFunc(a.recs, func(e *entry) bool { return e.R.ID == id }); i >= 0 {
		return a.recs[i]
	}
	return nil
}

// Add keeps a new record, with its kept request if it has one, and gives it its id and times.
func (a *Activity) Add(r Record, kept *Request) Record { return a.add(r, kept, "") }

// add is Add, of a published job's record when src names its source and ref.
func (a *Activity) add(r Record, kept *Request, src string) Record {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.addLocked(r, kept, src)
}

// addLocked is add, under the store's lock.
func (a *Activity) addLocked(r Record, kept *Request, src string) Record {
	now := a.Now()
	a.seq++
	r.ID = "a" + strconv.FormatInt(now.UnixNano(), 36) + strconv.FormatInt(a.seq, 36)
	r.At, r.Changed = now.UnixMilli(), now.UnixMilli()
	if ended(r.State) && r.Ended == 0 {
		r.Ended = r.At
	}
	e := &entry{R: r.clone(), Kept: kept.clone(), Src: src}
	dropUnused(e)
	a.recs = append(a.recs, e)
	a.rev++
	a.pruneLocked()
	a.saveLocked()
	return r.clone()
}

// Note keeps a result or a failure the server itself has to say.
func (a *Activity) Note(r Record) Record {
	if r.State == "" {
		r.State = StateDone
		if r.Kind == KindFail {
			r.State = StateFailed
		}
	}
	return a.Add(r, nil)
}

// Update changes a record under the store's lock. The file is written when f says so, and whenever
// the record's state or seen changes; reaching an ended state sets Ended.
func (a *Activity) Update(id string, f func(r *Record, kept **Request) (write bool)) (Record, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	e := a.findLocked(id)
	if e == nil {
		return Record{}, false
	}
	state, seen := e.R.State, e.R.Seen
	write := f(&e.R, &e.Kept)
	now := a.Now().UnixMilli()
	e.R.Changed = now
	if ended(e.R.State) && !ended(state) && e.R.Ended == 0 {
		e.R.Ended = now
	}
	a.rev++
	if dropUnused(e) || write || e.R.State != state || e.R.Seen != seen || a.rev >= a.ceil {
		a.saveLocked()
	}
	return e.R.clone(), true
}

// updateIf changes a record under the store's lock when f says it changed it; otherwise nothing
// moves, the rev and the record's times included. The file is written when its state or seen
// changed; reaching an ended state sets Ended.
func (a *Activity) updateIf(id string, f func(r *Record) (changed bool)) (Record, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	e := a.findLocked(id)
	if e == nil {
		return Record{}, false
	}
	return a.updateIfLocked(e, f), true
}

// updateIfLocked is updateIf of entry e, under the store's lock.
func (a *Activity) updateIfLocked(e *entry, f func(r *Record) (changed bool)) Record {
	state, seen := e.R.State, e.R.Seen
	if !f(&e.R) {
		return e.R.clone()
	}
	now := a.Now().UnixMilli()
	e.R.Changed = now
	if ended(e.R.State) && !ended(state) && e.R.Ended == 0 {
		e.R.Ended = now
	}
	a.rev++
	if dropUnused(e) || e.R.State != state || e.R.Seen != seen || a.rev >= a.ceil {
		a.saveLocked()
	}
	return e.R.clone()
}

// Get is a record and its kept request.
func (a *Activity) Get(id string) (Record, *Request, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	e := a.findLocked(id)
	if e == nil {
		return Record{}, nil, false
	}
	return e.R.clone(), e.Kept.clone(), true
}

// Drop forgets a record now.
func (a *Activity) Drop(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	n := len(a.recs)
	a.recs = slices.DeleteFunc(a.recs, func(e *entry) bool { return e.R.ID == id })
	if len(a.recs) != n {
		a.rev++
		a.saveLocked()
	}
}

// Rev is the store's revision: it changes with every change.
func (a *Activity) Rev() int64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.rev
}

// List is the rev, the clock, and every record, newest first. Retention is applied first.
func (a *Activity) List() (rev, now int64, records []Record) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.pruneLocked() {
		a.saveLocked()
	}
	records = make([]Record, 0, len(a.recs))
	for i := len(a.recs) - 1; i >= 0; i-- {
		records = append(records, a.recs[i].R.clone())
	}
	return a.rev, a.Now().UnixMilli(), records
}

// seen marks ended, unseen records seen: the ids given, or every one about key.
func (a *Activity) seen(ids []string, key string) []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var marked []string
	for _, e := range a.recs {
		if !ended(e.R.State) || e.R.Seen || !(slices.Contains(ids, e.R.ID) || key != "" && e.R.Key == key) {
			continue
		}
		e.R.Seen, e.R.Changed = true, a.Now().UnixMilli()
		marked = append(marked, e.R.ID)
	}
	if len(marked) > 0 {
		a.rev++
		a.saveLocked()
	}
	return marked
}

// forget removes ended records; one still held, queued, running or waiting is kept and named.
func (a *Activity) forget(ids []string) (forgot, kept []string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, id := range ids {
		e := a.findLocked(id)
		switch {
		case e == nil:
		case !ended(e.R.State):
			kept = append(kept, id)
		default:
			forgot = append(forgot, id)
		}
	}
	if len(forgot) > 0 {
		a.recs = slices.DeleteFunc(a.recs, func(e *entry) bool { return slices.Contains(forgot, e.R.ID) })
		a.rev++
		a.saveLocked()
	}
	return forgot, kept
}
