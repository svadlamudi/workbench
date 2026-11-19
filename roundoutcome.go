package main

// roundoutcome.go: what came of a review round, as the agent that took it records it. POST
// /api/reviews/rounds/outcome {workspace, round, outcome} keeps it with the round, replacing any
// earlier one; the Rounds tab shows it under the round; `workbench review <KEY> --rounds` reads every
// round's back, so that a conversation started for a later round (fresh_rounds) knows what the
// rounds before it came to without the conversation that took them.

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// maxRoundOutcome bounds an outcome's text.
const maxRoundOutcome = 64 << 10

// roundOutcome is what came of a round: the agent's account of it, in Markdown, and when it was kept.
type roundOutcome struct {
	Text string    `json:"text"`
	At   time.Time `json:"at"`
}

func (rv *reviews) handleOutcome(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.request(w, r)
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
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	out, code, err := rv.setOutcome(ws, req.Round, text)
	if err != nil {
		httpErr(w, code, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "round": req.Round, "outcome": out})
}

// setOutcome keeps text as what came of round n of ws's review.
func (rv *reviews) setOutcome(ws string, n int, text string) (roundOutcome, int, error) {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	i := -1
	if cur != nil {
		i = cur.roundAt(n)
	}
	if i < 0 {
		return roundOutcome{}, http.StatusNotFound, fmt.Errorf("the review has no round %d", n)
	}
	out := roundOutcome{Text: text, At: rv.now().UTC()}
	next := cur.clone()
	next.Rounds[i].Outcome = &out
	if err := rv.put(next); err != nil {
		return roundOutcome{}, http.StatusInternalServerError, fmt.Errorf("cannot keep the outcome: %w", err)
	}
	return out, 0, nil
}
