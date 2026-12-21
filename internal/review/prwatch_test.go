//go:build darwin || linux

package review

import (
	"context"
	"slices"
	"testing"

	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// withReply is prs with a reply of someone else's, at at, on the item id.
func withReply(prs []github.PRFeedback, id, at string) []github.PRFeedback {
	out := slices.Clone(prs)
	for i, f := range out {
		f.Items = slices.Clone(f.Items)
		for j, it := range f.Items {
			if it.ID == id {
				it.Replies = append(slices.Clone(it.Replies), github.PRReply{Author: "reviewer2", At: at, Body: "And this?"})
				f.Items[j] = it
			}
		}
		out[i] = f
	}
	return out
}

// The watch counts what a ticket's PRs hold when it first reads them as seen, queues as a round what
// comes after, a reply on a thread too, and the dispatcher sends that round; what a round sent is not
// sent again.
func TestPRWatchQueuesOnlyNewFeedback(t *testing.T) {
	e := NewReviewEnv(t)
	e.prFeedbackTicket(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	ctx := context.Background()

	e.Rv.watchPRFeedbackOnce(ctx)
	v := e.Get(t, e.WS)
	if len(v.Rounds) != 0 {
		t.Fatalf("the first read queued %+v", v.Rounds)
	}
	marks := github.WatchMarks(e.watchedFeedback(t))
	if len(marks) == 0 {
		t.Fatal("the fixtures hold no feedback of others")
	}
	e.Rv.watchPRFeedbackOnce(ctx)
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 {
		t.Fatalf("nothing new queued %+v", v.Rounds)
	}

	var thread string
	for id := range marks {
		if thread == "" || id < thread {
			thread = id
		}
	}
	later := withReply(e.watchedFeedback(t), thread, "2099-01-02T03:04:05Z")
	n, err := e.Rv.watchTicket(ctx, e.WS, "DEMO-7", later)
	if err != nil || n != 1 {
		t.Fatalf("a reply since: round %d, %v", n, err)
	}
	r := RoundOf(t, e.Get(t, e.WS), 1)
	if !slices.Equal(r.PRFeedback, []string{thread}) || r.QueuedAt.IsZero() || r.Delivered != "" || r.Attempts != 0 || !r.Auto {
		t.Fatalf("round 1: %+v", r)
	}

	e.Rv.dispatchOnce(ctx)
	if r := RoundOf(t, e.Get(t, e.WS), 1); r.Delivered != tickettool.SubmitTyped {
		t.Fatalf("the dispatcher: %+v", r)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != RoundOf(t, e.Get(t, e.WS), 1).Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if n, err := e.Rv.watchTicket(ctx, e.WS, "DEMO-7", later); err != nil || n != 0 {
		t.Errorf("read again: round %d, %v", n, err)
	}
}

// The watch reads the tickets whose PRs are open or in review alone.
func TestPRWatchSkipsTicketsNotInReview(t *testing.T) {
	e := NewReviewEnv(t)
	e.prFeedbackTicket(t)
	testkit.PRLedger(t, e.Tickets, e.WS, keys.StatusImplementing)
	e.Rv.watchPRFeedbackOnce(context.Background())
	if v := e.Get(t, e.WS); v.Rounds == nil || len(v.Rounds) != 0 {
		t.Errorf("rounds %+v", v.Rounds)
	}
	e.Rv.Mu.Lock()
	seen := e.Rv.load(e.WS)
	e.Rv.Mu.Unlock()
	if seen != nil && seen.PRSeen != nil {
		t.Errorf("read a ticket being implemented: %+v", seen.PRSeen)
	}
}

// A-04: while the review holds a draft not sent, the watch queues nothing and keeps no mark of what is
// new, which waits for the user's round; a draft left out does not hold it back.
func TestPRWatchWaitsForDraftsNotSent(t *testing.T) {
	e := NewReviewEnv(t)
	e.prFeedbackTicket(t)
	ctx := context.Background()
	e.Rv.watchPRFeedbackOnce(ctx)
	marks := github.WatchMarks(e.watchedFeedback(t))
	var thread string
	for id := range marks {
		if thread == "" || id < thread {
			thread = id
		}
	}
	later := withReply(e.watchedFeedback(t), thread, "2099-01-02T03:04:05Z")
	draft := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "anchor": "x", "body": "Log once."})
	for i := 0; i < 2; i++ {
		if n, err := e.Rv.watchTicket(ctx, e.WS, "DEMO-7", later); err != nil || n != 0 {
			t.Fatalf("read %d with a draft not sent: round %d, %v", i+1, n, err)
		}
	}
	if v := e.Get(t, e.WS); len(v.Rounds) != 0 {
		t.Fatalf("queued past a draft: %+v", v.Rounds)
	}
	e.Update(t, map[string]any{"workspace": e.WS, "id": draft.ID, "out": true})
	n, err := e.Rv.watchTicket(ctx, e.WS, "DEMO-7", later)
	if err != nil || n == 0 {
		t.Fatalf("the draft left out: round %d, %v", n, err)
	}
	if r := RoundOf(t, e.Get(t, e.WS), n); !slices.Equal(r.PRFeedback, []string{thread}) || !r.Auto {
		t.Errorf("the round once the draft was left out: %+v", r)
	}
}
