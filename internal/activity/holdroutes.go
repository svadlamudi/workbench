package activity

import (
	"errors"
	"net/http"
	"time"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerHolds) }

// kits holds each server's holds; a test may put a new one in to play a restart.
var kits serverpkg.PerServer // *serverpkg.Server → *holds

func kitOf(s *serverpkg.Server) *holds {
	h, _ := kits.Load(s)
	return h.(*holds)
}

// registerHolds adds the hold, undo and note routes and the hold and fail kinds' hooks. A kept
// request goes out through the whole handler chain, host check and session included, as it would
// over HTTP.
func registerHolds(s *serverpkg.Server, mux *http.ServeMux) {
	kits.Store(s, newHolds(Of(s), s.Handler(mux)))
	kit := func() *holds { return kitOf(s) }
	s.OnStop(func(time.Time) { kit().stop() })
	mux.HandleFunc("POST /api/activity/holds", func(w http.ResponseWriter, r *http.Request) {
		var in HoldIn
		if !decode(w, r, &in) {
			return
		}
		h := kit()
		rec, err := h.hold(in, identityOf(r))
		answerMade(w, h, rec, err)
	})
	mux.HandleFunc("DELETE /api/activity/holds/{id}", func(w http.ResponseWriter, r *http.Request) {
		h := kit()
		rec, won, err := h.undoHold(r.PathValue("id"))
		answerRecord(w, h, rec, won, err)
	})
	mux.HandleFunc("POST /api/activity/holds/{id}/pause", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			On bool `json:"on"`
		}
		if !decode(w, r, &in) {
			return
		}
		h := kit()
		rec, held, err := h.pause(r.PathValue("id"), in.On)
		answerRecord(w, h, rec, held, err)
	})
	mux.HandleFunc("POST /api/activity/undos", func(w http.ResponseWriter, r *http.Request) {
		var in UndoIn
		if !decode(w, r, &in) {
			return
		}
		h := kit()
		rec, err := h.undoable(in)
		answerMade(w, h, rec, err)
	})
	mux.HandleFunc("POST /api/activity/notes", func(w http.ResponseWriter, r *http.Request) {
		var in NoteIn
		if !decode(w, r, &in) {
			return
		}
		h := kit()
		rec, err := h.note(in)
		answerMade(w, h, rec, err)
	})
	mux.HandleFunc("POST /api/activity/{id}/undo", func(w http.ResponseWriter, r *http.Request) {
		h := kit()
		rec, ans, err := h.undo(r.PathValue("id"), identityOf(r))
		answerRan(w, h, rec, ans, err)
	})
}

// serveRetry is the retry of a hold or a fail note, as the one who pressed it.
func (h *holds) serveRetry(w http.ResponseWriter, req *http.Request, r Record) {
	rec, ans, err := h.retry(r.ID, identityOf(req))
	answerRan(w, h, rec, ans, err)
}

type recordAnswer struct {
	Record *Record `json:"record"`
	Answer *Answer `json:"answer,omitempty"`
	Error  string  `json:"error,omitempty"`
	Now    int64   `json:"now"`
}

func (h *holds) answer(rec Record, ans *Answer) recordAnswer {
	out := recordAnswer{Answer: ans, Now: h.now().UnixMilli()}
	if rec.ID != "" {
		out.Record = &rec
	}
	return out
}

func answerMade(w http.ResponseWriter, h *holds, rec Record, err error) {
	switch {
	case errors.Is(err, errTooBig):
		failJSON(w, http.StatusRequestEntityTooLarge, err)
	case err != nil:
		failJSON(w, http.StatusBadRequest, err)
	default:
		httpx.WriteJSONAs(w, http.StatusCreated, h.answer(rec, nil))
	}
}

// answerRecord answers an undo or a pause: 200, 409 with the record as it now is, or 404.
func answerRecord(w http.ResponseWriter, h *holds, rec Record, ok bool, err error) {
	switch {
	case err != nil:
		failJSON(w, http.StatusNotFound, err)
	case !ok:
		httpx.WriteJSONAs(w, http.StatusConflict, h.answer(rec, nil))
	default:
		httpx.WriteJSONAs(w, http.StatusOK, h.answer(rec, nil))
	}
}

// answerRan answers a way back or a retry: 404, 409 when it is not offered, 502 with the reason when
// the request it ran was refused, else 200.
func answerRan(w http.ResponseWriter, h *holds, rec Record, ans said, err error) {
	out := h.answer(rec, nil)
	if ans.Status != 0 {
		out.Answer = &ans.Answer
	}
	switch {
	case errors.Is(err, errGone):
		failJSON(w, http.StatusNotFound, err)
	case errors.Is(err, errNotNow):
		out.Error = "it is no longer offered"
		httpx.WriteJSONAs(w, http.StatusConflict, out)
	case err != nil:
		failJSON(w, http.StatusBadRequest, err)
	case out.Answer != nil && !ans.ok():
		out.Error = ans.why
		httpx.WriteJSONAs(w, http.StatusBadGateway, out)
	default:
		httpx.WriteJSONAs(w, http.StatusOK, out)
	}
}
