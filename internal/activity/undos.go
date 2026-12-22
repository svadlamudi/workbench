package activity

// Undos and notes: a thing already done that can be taken back for UndoFor, and a result or a
// failure the page has to say. A failure may keep a request to run again.

import (
	"cmp"
	"errors"
	"fmt"
)

// UndoIn is POST /api/activity/undos's body.
type UndoIn struct {
	Key    string   `json:"key"`
	Place  *Place   `json:"place"`
	Text   string   `json:"text"`
	Undone string   `json:"undone"`
	Go     *Go      `json:"go"`
	Auto   bool     `json:"auto"`
	Undo   *Request `json:"undo"`
}

// errNotNow is an undo or a retry that is not offered, or is already out.
var errNotNow = errors.New("not now")

// undoable keeps a done thing's way back, in memory, for UndoFor.
func (h *holds) undoable(in UndoIn) (Record, error) {
	if in.Text == "" {
		return Record{}, errors.New("an undo says what was done")
	}
	if err := checkCommit(in.Undo); err != nil {
		return Record{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	r := h.a.Add(Record{Kind: KindUndo, State: StateDone, Key: in.Key, Place: in.Place, Text: in.Text, Go: in.Go, Auto: in.Auto,
		Ended: now.UnixMilli(), Until: now.Add(UndoFor).UnixMilli(), Can: Can{Undo: true}}, nil)
	back := *in.Undo
	lv := h.liveOf(r.ID)
	lv.back, lv.undone = &back, in.Undone
	h.later(r.ID, "clock", UndoFor, func() {
		lv.back = nil
		h.a.Update(r.ID, func(r *Record, _ **Request) bool {
			r.Until, r.Can.Undo = 0, false
			return false
		})
	})
	return r, nil
}

// undo runs an undo record's way back as who. It answers errNotNow, with the record, once Undo is
// no longer offered; the way back's own answer otherwise.
func (h *holds) undo(id string, who identity) (Record, said, error) {
	h.mu.Lock()
	r, _, ok := h.a.Get(id)
	if !ok || r.Kind != KindUndo {
		h.mu.Unlock()
		return Record{}, said{}, errGone
	}
	lv := h.live[id]
	if lv == nil || lv.back == nil || lv.busy || !r.Can.Undo {
		h.mu.Unlock()
		return r, said{}, errNotNow
	}
	lv.busy = true
	h.cancel(id, "clock")
	back := *lv.back
	r, _ = h.a.Update(id, func(r *Record, _ **Request) bool {
		r.Until, r.Can.Undo = 0, false
		return false
	})
	h.mu.Unlock()

	ans := h.send(who, back)

	h.mu.Lock()
	defer h.mu.Unlock()
	lv.busy, lv.back = false, nil
	defer h.tidyLocked(id)
	r, ok = h.a.Update(id, func(r *Record, _ **Request) bool {
		if !ans.ok() {
			r.State, r.Also, r.Ended, r.Seen = StateFailed, "Not undone: "+ans.why, h.now().UnixMilli(), false
			return true
		}
		r.State, r.Text = StateUndone, cmp.Or(lv.undone, r.Text)
		return true
	})
	if ok && ans.ok() {
		h.forgetLater(id)
	}
	h.settledLocked(id)
	return r, ans, nil
}

func (h *holds) settledLocked(id string) {
	if h.settled != nil {
		h.mu.Unlock()
		h.settled(id)
		h.mu.Lock()
	}
}

// NoteIn is POST /api/activity/notes's body.
type NoteIn struct {
	Kind  string   `json:"kind"`
	Key   string   `json:"key"`
	Place *Place   `json:"place"`
	Text  string   `json:"text"`
	Also  string   `json:"also"`
	Go    *Go      `json:"go"`
	Auto  bool     `json:"auto"`
	Seen  bool     `json:"seen"`
	Retry *Request `json:"retry"`
}

// note keeps a result or a failure; a failure's retry is kept beside it.
func (h *holds) note(in NoteIn) (Record, error) {
	state := StateDone
	switch {
	case in.Text == "":
		return Record{}, errors.New("a note says what happened")
	case in.Kind == KindFail:
		state = StateFailed
	case in.Kind != KindResult:
		return Record{}, fmt.Errorf("a note is a %s or a %s", KindResult, KindFail)
	case in.Retry != nil:
		return Record{}, errors.New("only a failure is tried again")
	}
	if in.Retry != nil {
		if err := checkCommit(in.Retry); err != nil {
			return Record{}, err
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.a.Add(Record{Kind: in.Kind, State: state, Key: in.Key, Place: in.Place, Text: in.Text, Also: in.Also, Go: in.Go, Auto: in.Auto,
		Seen: in.Seen, Ended: h.now().UnixMilli(), Can: Can{Retry: in.Retry != nil}}, in.Retry), nil
}

// retry tries a failure again as who. A failed hold counts down again from HoldFor; a fail note's
// request runs now, and once it works the failure is forgotten (the record is then empty). Its
// Answer is the request's when one ran.
func (h *holds) retry(id string, who identity) (Record, said, error) {
	h.mu.Lock()
	r, kept, ok := h.a.Get(id)
	switch {
	case !ok:
		h.mu.Unlock()
		return Record{}, said{}, errGone
	case r.Kind != KindHold && r.Kind != KindFail:
		h.mu.Unlock()
		return r, said{}, errNotNow
	case !r.Can.Retry || kept == nil || h.live[id] != nil && h.live[id].busy:
		h.mu.Unlock()
		return r, said{}, errNotNow
	case r.Kind == KindHold:
		defer h.mu.Unlock()
		r, err := h.retryHoldLocked(id, who)
		return r, said{}, err
	}
	lv := h.liveOf(id)
	lv.busy = true
	c := *kept
	h.mu.Unlock()

	ans := h.send(who, c)

	h.mu.Lock()
	defer h.mu.Unlock()
	lv.busy = false
	defer h.tidyLocked(id)
	if ans.ok() {
		h.dropLocked(id)
		h.settledLocked(id)
		return Record{}, ans, nil
	}
	r, _ = h.a.Update(id, func(r *Record, _ **Request) bool {
		r.Also, r.Seen, r.Ended = ans.why, true, h.now().UnixMilli()
		return true
	})
	h.settledLocked(id)
	return r, ans, nil
}
