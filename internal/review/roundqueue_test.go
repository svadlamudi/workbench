//go:build darwin || linux

package review

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// queuedReview keeps a review of e.WS with round 3 queued, sending comments a and b, and c a draft.
func queuedReview(t *testing.T, e *ReviewEnv) string {
	t.Helper()
	feedback := filepath.Join(e.Root, "round-3.md")
	testkit.WriteFile(t, feedback, "# Round 3\n")
	now := time.Now().UTC()
	r := e.Rv.Fresh(e.WS)
	r.Round = 4
	r.Comments = []ReviewComment{
		{ID: "a", File: "web/main.go", Side: "new", Start: 1, End: 1, Body: "A", Status: ReviewSubmitted, Round: 3},
		{ID: "b", File: "web/main.go", Side: "new", Start: 2, End: 2, Body: "B", Status: ReviewSubmitted, Round: 3},
		{ID: "c", File: "web/main.go", Side: "new", Start: 3, End: 3, Body: "C", Status: ReviewDraft},
	}
	r.Rounds = []ReviewRound{{N: 3, Verdict: journal.VerdictChanges, Submitted: now, QueuedAt: now, Comments: []string{"a", "b"}, Feedback: feedback}}
	if err := e.Rv.Put(r); err != nil {
		t.Fatal(err)
	}
	e.Rv.Queued[e.WS] = true
	return feedback
}

func statuses(v ReviewView) map[string]string {
	got := map[string]string{}
	for _, c := range v.Comments {
		got[c.ID] = c.Status
	}
	return got
}

func TestRoundUnqueue(t *testing.T) {
	e := NewReviewEnv(t)
	feedback := queuedReview(t, e)
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/unqueue", map[string]any{"workspace": e.WS, "round": 3})
	if rec.Code != http.StatusOK {
		t.Fatalf("unqueue: %d %s", rec.Code, rec.Body)
	}
	v := e.Get(t, e.WS)
	if len(v.Rounds) != 0 || v.Round != 3 || e.Rv.Queued[e.WS] {
		t.Errorf("after unqueue: rounds %+v, round %d, queued %v", v.Rounds, v.Round, e.Rv.Queued[e.WS])
	}
	if got := statuses(v); got["a"] != ReviewDraft || got["b"] != ReviewDraft || got["c"] != ReviewDraft {
		t.Errorf("statuses = %v", got)
	}
	if _, err := os.Stat(feedback); !os.IsNotExist(err) {
		t.Errorf("the feedback file stays: %v", err)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/unqueue", map[string]any{"workspace": e.WS, "round": 3}); rec.Code != http.StatusConflict {
		t.Errorf("again: %d %s", rec.Code, rec.Body)
	}
}

func TestRoundCancel(t *testing.T) {
	e := NewReviewEnv(t)
	queuedReview(t, e)
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/cancel", map[string]any{"workspace": e.WS, "round": 3}); rec.Code != http.StatusOK {
		t.Fatalf("cancel: %d %s", rec.Code, rec.Body)
	}
	v := e.Get(t, e.WS)
	if got := statuses(v); got["a"] != ReviewResolved || got["b"] != ReviewResolved || got["c"] != ReviewDraft || len(v.Rounds) != 0 {
		t.Errorf("statuses = %v, rounds %+v", got, v.Rounds)
	}
	if c := e.Update(t, map[string]any{"workspace": e.WS, "id": "a", "status": "open"}); c.Status != ReviewDraft || c.Round != 0 {
		t.Errorf("reopened = %+v", c)
	}
}

func TestRoundUnqueueRefusesWhileSending(t *testing.T) {
	e := NewReviewEnv(t)
	queuedReview(t, e)
	if !e.Rv.claim(e.WS) {
		t.Fatal("cannot claim")
	}
	defer e.Rv.release(e.WS)
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/unqueue", map[string]any{"workspace": e.WS, "round": 3}); rec.Code != http.StatusConflict {
		t.Errorf("while sending: %d %s", rec.Code, rec.Body)
	}
}

// A round queued while the agent worked, which the agent then took itself and recorded an outcome
// for, has reached the agent: it is off the queue, no summary says queued, and it cannot be taken
// back as a queued one.
func TestRoundOutcomeTakesAQueuedRound(t *testing.T) {
	e := NewReviewEnv(t)
	queuedReview(t, e)
	if s := e.Rv.Summary(e.WS); s == nil || len(s.Queued) != 1 || s.Queued[0] != 3 {
		t.Fatalf("before the outcome, queued = %+v", s)
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/outcome", map[string]any{"workspace": e.WS, "round": 3, "outcome": "---\ncommits: 1a2b3c4..5d6e7f8\n---\nFixed A and B."})
	if rec.Code != http.StatusOK {
		t.Fatalf("outcome: %d %s", rec.Code, rec.Body)
	}
	rd := e.Get(t, e.WS).Rounds[0]
	if rd.Delivered != deliveredTaken || rd.DeliveredAt.IsZero() || !rd.QueuedAt.IsZero() || rd.Queued() {
		t.Errorf("the round after its outcome: delivered %q at %v, queued at %v", rd.Delivered, rd.DeliveredAt, rd.QueuedAt)
	}
	if s := e.Rv.Summary(e.WS); len(s.Queued) != 0 {
		t.Errorf("summary still says queued: %+v", s.Queued)
	}
	if e.Rv.Queued[e.WS] {
		t.Error("the workspace stays on the dispatcher's list")
	}
	if _, queued := e.Rv.firstQueued(e.WS); len(queued) != 0 {
		t.Errorf("the dispatcher would send it again: %v", queued)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/unqueue", map[string]any{"workspace": e.WS, "round": 3}); rec.Code != http.StatusConflict {
		t.Errorf("unqueue of a round taken: %d", rec.Code)
	}
}

// An outcome on one queued round leaves a later queued round queued, and the workspace listed.
func TestRoundOutcomeKeepsLaterRoundsQueued(t *testing.T) {
	e := NewReviewEnv(t)
	queuedReview(t, e)
	e.Rv.Mu.Lock()
	next := e.Rv.load(e.WS).clone()
	next.Rounds = append(next.Rounds, ReviewRound{N: 4, Verdict: journal.VerdictChanges, Submitted: time.Now().UTC(), QueuedAt: time.Now().UTC(), Comments: []string{}})
	next.Round = 5
	err := e.Rv.Put(next)
	e.Rv.Mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/outcome", map[string]any{"workspace": e.WS, "round": 3, "outcome": "Done."}); rec.Code != http.StatusOK {
		t.Fatalf("outcome: %d %s", rec.Code, rec.Body)
	}
	if s := e.Rv.Summary(e.WS); len(s.Queued) != 1 || s.Queued[0] != 4 || !e.Rv.Queued[e.WS] {
		t.Errorf("queued = %v, listed %v; want round 4 alone, listed", s.Queued, e.Rv.Queued[e.WS])
	}
}

// A review kept by an older Workbench, its answered rounds still marked queued, reads right once
// loaded, and is none of the workspaces the dispatcher starts with.
func TestRoundLoadHealsAnsweredQueuedRounds(t *testing.T) {
	e := NewReviewEnv(t)
	queuedReview(t, e)
	at := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	e.Rv.Mu.Lock()
	next := e.Rv.load(e.WS).clone()
	next.Rounds[0].Outcome = &RoundOutcome{Text: "Fixed.", At: at}
	err := e.Rv.Put(next)
	delete(e.Rv.byWS, e.WS)
	delete(e.Rv.Queued, e.WS)
	e.Rv.Mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if got := e.Rv.queuedOnDisk(); len(got) != 0 {
		t.Errorf("queued on disk = %v", got)
	}
	rd := e.Get(t, e.WS).Rounds[0]
	if rd.Delivered != deliveredTaken || !rd.DeliveredAt.Equal(at) || rd.Queued() {
		t.Errorf("healed round: delivered %q at %v, queued %v", rd.Delivered, rd.DeliveredAt, rd.Queued())
	}
}
