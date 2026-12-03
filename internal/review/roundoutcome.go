package review

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/httpx"
)

// maxRoundOutcome bounds an outcome's text.
const maxRoundOutcome = 64 << 10

// RoundOutcome is what came of a round: the agent's account of it, in Markdown, and when it was kept.
type RoundOutcome struct {
	Text string    `json:"text"`
	At   time.Time `json:"at"`
}

func (rv *Reviews) handleOutcome(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	text := strings.TrimSpace(req.Outcome)
	var err error
	switch {
	case req.Round <= 0:
		err = errors.New("round must name a round by its number")
	case text == "":
		err = errors.New("the outcome is empty")
	case len(text) > maxRoundOutcome:
		err = fmt.Errorf("the outcome is %d bytes, more than %d", len(text), maxRoundOutcome)
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	out, code, err := rv.setOutcome(ws, req.Round, text)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"ok": true, "round": req.Round, "outcome": out})
}

// setOutcome keeps text as what came of round n of ws's review.
func (rv *Reviews) setOutcome(ws string, n int, text string) (RoundOutcome, int, error) {
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	cur := rv.load(ws)
	i := -1
	if cur != nil {
		i = cur.roundAt(n)
	}
	if i < 0 {
		return RoundOutcome{}, http.StatusNotFound, fmt.Errorf("the review has no round %d", n)
	}
	out := RoundOutcome{Text: text, At: rv.Now().UTC()}
	next := cur.clone()
	next.Rounds[i].Outcome = &out
	if err := rv.Put(next); err != nil {
		return RoundOutcome{}, http.StatusInternalServerError, fmt.Errorf("cannot keep the outcome: %w", err)
	}
	return out, 0, nil
}
