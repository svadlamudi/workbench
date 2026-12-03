//go:build darwin || linux

package main

import (
	"context"
	"slices"
	"strings"
	"testing"
)

// watchedFeedback reads the env's ticket's PR feedback as the watch does.
func (e *reviewEnv) watchedFeedback(t *testing.T) []prFeedback {
	t.Helper()
	fb, err := prOpsOf(e.srv).workspaceFeedback(context.Background(), e.ws, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	return fb.PRs
}

// withReply is prs with a reply of someone else's, at at, on the item id.
func withReply(prs []prFeedback, id, at string) []prFeedback {
	out := slices.Clone(prs)
	for i, f := range out {
		f.Items = slices.Clone(f.Items)
		for j, it := range f.Items {
			if it.ID == id {
				it.Replies = append(slices.Clone(it.Replies), prReply{Author: "reviewer2", At: at, Body: "And this?"})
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
	e := newReviewEnv(t)
	e.prFeedbackTicket(t)
	tc, _ := e.partialTerminals(t)
	_, typed := e.listener(t, tc, "DEMO-7-claude", "DEMO-7", e.ws, claudeIdle)
	ctx := context.Background()

	e.rv.watchPRFeedbackOnce(ctx)
	v := e.get(t, e.ws)
	if len(v.Rounds) != 0 {
		t.Fatalf("the first read queued %+v", v.Rounds)
	}
	marks := watchMarks(e.watchedFeedback(t))
	if len(marks) == 0 {
		t.Fatal("the fixtures hold no feedback of others")
	}
	e.rv.watchPRFeedbackOnce(ctx)
	if v := e.get(t, e.ws); len(v.Rounds) != 0 {
		t.Fatalf("nothing new queued %+v", v.Rounds)
	}

	var thread string
	for id := range marks {
		if thread == "" || id < thread {
			thread = id
		}
	}
	later := withReply(e.watchedFeedback(t), thread, "2099-01-02T03:04:05Z")
	n, err := e.rv.watchTicket(ctx, e.ws, "DEMO-7", later)
	if err != nil || n != 1 {
		t.Fatalf("a reply since: round %d, %v", n, err)
	}
	r := roundOf(t, e.get(t, e.ws), 1)
	if !slices.Equal(r.PRFeedback, []string{thread}) || r.QueuedAt.IsZero() || r.Delivered != "" || r.Attempts != 0 {
		t.Fatalf("round 1: %+v", r)
	}

	e.rv.dispatchOnce(ctx)
	if r := roundOf(t, e.get(t, e.ws), 1); r.Delivered != submitTyped {
		t.Fatalf("the dispatcher: %+v", r)
	}
	if got := typedLines(t, typed, 1); got[0] != roundOf(t, e.get(t, e.ws), 1).Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if n, err := e.rv.watchTicket(ctx, e.ws, "DEMO-7", later); err != nil || n != 0 {
		t.Errorf("read again: round %d, %v", n, err)
	}
}

// The watch reads the tickets whose PRs are open or in review alone.
func TestPRWatchSkipsTicketsNotInReview(t *testing.T) {
	e := newReviewEnv(t)
	e.prFeedbackTicket(t)
	prLedger(t, e.tickets, e.ws, statusImplementing)
	e.rv.watchPRFeedbackOnce(context.Background())
	if v := e.get(t, e.ws); v.Rounds == nil || len(v.Rounds) != 0 {
		t.Errorf("rounds %+v", v.Rounds)
	}
	e.rv.mu.Lock()
	seen := e.rv.load(e.ws)
	e.rv.mu.Unlock()
	if seen != nil && seen.PRSeen != nil {
		t.Errorf("read a ticket being implemented: %+v", seen.PRSeen)
	}
}

func TestWatchMarks(t *testing.T) {
	prs := []prFeedback{
		{State: "OPEN", Items: []prItem{
			{ID: "t1", At: "2026-11-01T00:00:00Z", Replies: []prReply{{At: "2026-11-03T00:00:00Z", Mine: true}, {At: "2026-11-02T00:00:00Z"}}},
			{ID: "t2", At: "2026-11-01T00:00:00Z", Resolved: true},
			{ID: "t3", At: "2026-11-01T00:00:00Z", Mine: true},
			{ID: "t4", At: "2026-11-01T00:00:00Z", Mine: true, Replies: []prReply{{At: "2026-11-04T00:00:00Z"}}},
		}},
		{State: "MERGED", Items: []prItem{{ID: "m1", At: "2026-11-01T00:00:00Z"}}},
		{Error: "cannot read", Items: []prItem{{ID: "e1", At: "2026-11-01T00:00:00Z"}}},
	}
	want := map[string]string{"t1": "2026-11-02T00:00:00Z", "t4": "2026-11-04T00:00:00Z"}
	if got := watchMarks(prs); len(got) != len(want) || got["t1"] != want["t1"] || got["t4"] != want["t4"] {
		t.Errorf("watchMarks = %v, want %v", got, want)
	}
}

func TestParseWatchPRFeedback(t *testing.T) {
	for in, want := range map[string]string{"": "", "15m": "", "1m": "not between", "48h": "not between", "soon": "not a duration"} {
		_, err := parseWatchPRFeedback(in)
		switch {
		case want == "" && err != nil:
			t.Errorf("parseWatchPRFeedback(%q) = %v", in, err)
		case want != "" && (err == nil || !strings.Contains(err.Error(), want)):
			t.Errorf("parseWatchPRFeedback(%q) = %v, want %q", in, err, want)
		}
	}
}
