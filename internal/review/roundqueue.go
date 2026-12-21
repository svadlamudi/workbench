package review

import (
	"errors"
	"net/http"
	"os"
	"slices"

	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

func init() { serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerRoundQueue) }

// registerRoundQueue adds Edit and Cancel round of a queued round (FX06): POST
// /api/reviews/rounds/unqueue {workspace, round} takes the round back, its comments drafts again,
// and /rounds/cancel {workspace, round} drops it, its comments resolved (reopenable).
func registerRoundQueue(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	of := func(cancel bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			v, ok := ReviewsBySrv.Load(s)
			if !ok {
				httpx.HTTPErr(w, http.StatusServiceUnavailable, errors.New("the review routes are off"))
				return
			}
			rv := v.(*Reviews)
			rv.handle(func(w http.ResponseWriter, r *http.Request) { rv.handleUnqueue(w, r, cancel) })(w, r)
		}
	}
	mux.HandleFunc("POST /api/reviews/rounds/unqueue", of(false))
	mux.HandleFunc("POST /api/reviews/rounds/cancel", of(true))
}

func (rv *Reviews) handleUnqueue(w http.ResponseWriter, r *http.Request, cancel bool) {
	req, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	rd, code, err := rv.unqueue(ws, req.Round, cancel)
	if err != nil {
		httpx.WriteJSONCode(w, code, map[string]string{"error": err.Error()})
		return
	}
	httpx.WriteJSON(w, rd)
}

var errNotQueued = errors.New("not-queued")

// unqueue takes back a queued round that is not being sent: the round and its feedback file go,
// its comments become drafts again (or, cancel, resolved), and its number is free again when it
// was the last.
func (rv *Reviews) unqueue(ws string, n int, cancel bool) (ReviewRound, int, error) {
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	if rv.sending[ws] {
		return ReviewRound{}, http.StatusConflict, errors.New("the round is being sent")
	}
	cur := rv.load(ws)
	if cur == nil {
		return ReviewRound{}, http.StatusConflict, errNotQueued
	}
	i := cur.roundAt(n)
	if i < 0 || !cur.Rounds[i].Queued() {
		return ReviewRound{}, http.StatusConflict, errNotQueued
	}
	next := cur.clone()
	rd := next.Rounds[i]
	next.Rounds = slices.Delete(next.Rounds, i, i+1)
	for j := range next.Comments {
		c := &next.Comments[j]
		if c.Round != n || !slices.Contains(rd.Comments, c.ID) {
			continue
		}
		c.Round = 0
		switch {
		case cancel:
			c.Status = ReviewResolved
		case c.Status == ReviewSubmitted:
			c.Status = ReviewDraft
		}
		c.Updated = rv.stamp()
	}
	if next.Round == n+1 {
		next.Round = n
	}
	if err := rv.Put(next); err != nil {
		return ReviewRound{}, http.StatusInternalServerError, err
	}
	if rd.Feedback != "" {
		_ = os.Remove(rd.Feedback)
	}
	if len(next.queuedRounds()) == 0 {
		delete(rv.Queued, ws)
		delete(rv.retryAt, ws)
	}
	return rd, http.StatusOK, nil
}
