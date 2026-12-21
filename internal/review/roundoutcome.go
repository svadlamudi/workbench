package review

import (
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/httpx"
)

// maxRoundOutcome bounds an outcome's text.
const maxRoundOutcome = 64 << 10

// The bounds of a round's results: how many, and each one's output.
const (
	maxRoundResults      = 40
	maxRoundResultOutput = 16 << 10
)

// The kinds and states a round's result takes.
var (
	roundResultKinds  = map[string]bool{"test": true, "qa": true, "ci": true}
	roundResultStates = map[string]bool{"pass": true, "fail": true, "run": true}
)

// RoundResult is a test run, a QA verdict or a CI check of a round, as data rather than prose.
type RoundResult struct {
	Name    string `json:"name"`
	Kind    string `json:"kind,omitempty"`    // test, qa or ci; "" reads as test
	State   string `json:"state"`             // pass, fail or run
	Summary string `json:"summary,omitempty"` // "41 passed · 1 failed"
	Took    string `json:"took,omitempty"`    // "14s"
	Output  string `json:"output,omitempty"`  // the failing output
}

// RoundOutcome is what came of a round: the agent's account of it, in Markdown, when it was kept,
// and the tests, QA and CI it ran (Results; none for a round recorded before they were kept).
// Summary and Commits come from the head of the text the agent sent (splitOutcomeHead): its one
// line for the round, and the commits it names. Text is the Markdown without that head.
type RoundOutcome struct {
	Text    string        `json:"text"`
	At      time.Time     `json:"at"`
	Summary string        `json:"summary,omitempty"`
	Commits string        `json:"commits,omitempty"`
	Results []RoundResult `json:"results,omitempty"`
}

// cleanResults trims a round's results and checks their kinds, states and bounds.
func cleanResults(in []RoundResult) ([]RoundResult, error) {
	if len(in) > maxRoundResults {
		return nil, fmt.Errorf("%d results, more than %d", len(in), maxRoundResults)
	}
	out := make([]RoundResult, 0, len(in))
	for i, r := range in {
		r.Name, r.Summary, r.Took = strings.TrimSpace(r.Name), strings.TrimSpace(r.Summary), strings.TrimSpace(r.Took)
		r.Output = strings.TrimRight(r.Output, "\n ")
		switch {
		case r.Name == "":
			return nil, fmt.Errorf("result %d has no name", i+1)
		case r.Kind != "" && !roundResultKinds[r.Kind]:
			return nil, fmt.Errorf("kind %q of %s is not one of test, qa, ci", r.Kind, r.Name)
		case !roundResultStates[r.State]:
			return nil, fmt.Errorf("state %q of %s is not one of pass, fail, run", r.State, r.Name)
		case len(r.Output) > maxRoundResultOutput:
			return nil, fmt.Errorf("the output of %s is %d bytes, more than %d", r.Name, len(r.Output), maxRoundResultOutput)
		}
		out = append(out, r)
	}
	return out, nil
}

func (rv *Reviews) handleOutcome(w http.ResponseWriter, r *http.Request) {
	req, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	text, head, err := splitOutcomeHead(strings.TrimSpace(req.Outcome))
	given := req.Results
	if len(given) == 0 {
		given = head.Results
	}
	var results []RoundResult
	if err == nil {
		results, err = cleanResults(given)
	}
	switch {
	case err != nil:
	case req.Round <= 0:
		err = errors.New("round must name a round by its number")
	case text == "" && len(results) == 0 && head.Summary == "" && head.Commits == "":
		err = errors.New("the outcome is empty")
	case len(text) > maxRoundOutcome:
		err = fmt.Errorf("the outcome is %d bytes, more than %d", len(text), maxRoundOutcome)
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	out, code, err := rv.setOutcome(ws, req.Round, text, head, results)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"ok": true, "round": req.Round, "outcome": out})
}

// setOutcome keeps text and results as what came of round n of ws's review. Results alone keep the
// text already there; text alone keeps the results. A text's head (its summary, commits and checks)
// is kept as data beside it; results sent as JSON stand in for the head's checks.
func (rv *Reviews) setOutcome(ws string, n int, text string, head outcomeHead, results []RoundResult) (RoundOutcome, int, error) {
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
	out := RoundOutcome{Text: text, At: rv.Now().UTC(), Summary: head.Summary, Commits: head.Commits, Results: results}
	if prev := cur.Rounds[i].Outcome; prev != nil {
		if text == "" && head.Summary == "" && head.Commits == "" {
			out.Text, out.Summary, out.Commits = prev.Text, prev.Summary, prev.Commits
		}
		if len(results) == 0 {
			out.Results = slices.Clone(prev.Results)
		}
	}
	next := cur.clone()
	next.Rounds[i].Outcome = &out
	next.answerComments(n, text)
	taken := next.Rounds[i].take(out.At)
	if err := rv.Put(next); err != nil {
		return RoundOutcome{}, http.StatusInternalServerError, fmt.Errorf("cannot keep the outcome: %w", err)
	}
	if taken && len(next.queuedRounds()) == 0 {
		delete(rv.Queued, ws)
		delete(rv.retryAt, ws)
	}
	return out, 0, nil
}

// maxAnswerDid bounds what an outcome's entry sets as a comment's answer: one line, as the comment
// shows it under its quote.
const maxAnswerDid = 200

// outcomeEntry is an entry of an outcome that leads with a comment's id, as `workbench review
// --open` prints it: a list item or a line, the id alone or in backticks, then what was done.
var outcomeEntry = regexp.MustCompile("^\\s*(?:[-*+]|\\d+[.)])?\\s*`?([0-9a-f]{8})`?(?:\\s*[:—–-]\\s*|\\s+)(\\S.*)$")

// answerComments sets the answer of every comment an entry of round n's outcome text names: its
// resolution's did, the entry's words on one line (cut at maxAnswerDid), and its round. An entry with
// no id, or the id of no comment, sets nothing; the same text recorded again sets the same.
func (r *Review) answerComments(n int, text string) {
	for _, line := range strings.Split(text, "\n") {
		m := outcomeEntry.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		j := r.comment(m[1])
		if j < 0 {
			continue
		}
		did := strings.TrimSpace(m[2])
		if utf8.RuneCountInString(did) > maxAnswerDid {
			did = string([]rune(did)[:maxAnswerDid-1]) + "…"
		}
		res := DraftResolution{}
		if prev := r.Comments[j].Resolution; prev != nil {
			res = *prev
			res.Evidence = slices.Clone(prev.Evidence)
		}
		res.Did, res.Round = did, n
		r.Comments[j].Resolution = &res
	}
}

// deliveredTaken is how a round reached an agent that Workbench never sent it to: the agent took it
// itself (its own pass's round, read from the review while it worked) and recorded what came of it.
const deliveredTaken = "taken"

// take marks a round whose outcome is recorded, yet whose prompt Workbench never sent, as taken by
// the agent at at: it leaves the queue, so no view says queued and the dispatcher never sends a
// round already answered. It reports whether the round changed.
func (rd *ReviewRound) take(at time.Time) bool {
	if rd.Outcome == nil || rd.Delivered != "" {
		return false
	}
	rd.Delivered, rd.DeliveredAt = deliveredTaken, at
	rd.QueuedAt, rd.LastError = time.Time{}, ""
	return true
}
