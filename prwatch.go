//go:build darwin || linux

package main

// prwatch.go: the PR feedback watch (watch_pr_feedback), in place of a Claude session polling its
// pull requests. Every interval it reads the feedback of the PRs of each ticket in review whose space
// names any (its PRs open or in review), from GitHub as the PRs tool does (prfeedback.go) and with no claude, and queues what is
// new since it last read them as a round of PR feedback, which the dispatcher sends once the ticket's
// session can take it (in a conversation of its own under fresh_rounds).
//
// An item is a review thread, a review's summary or a conversation comment, not resolved, with a word
// of someone else's in it; its mark is its newest such word's time. It is new when the watch never saw
// it, or saw an older mark (a reply since), unless a round already sent it after that word, Send to
// agent's say. What a ticket's PRs hold when the watch first reads them counts as seen, Send to agent
// being there for it. The marks are kept with the review (prSeen), so that a restart sends nothing
// twice; a PR that cannot be read keeps its items' marks until it can.

import (
	"context"
	"log/slog"
	"maps"
	"path/filepath"
	"slices"
	"time"
)

// watchQueued is why a round the watch found waits: the dispatcher sends it.
const watchQueued = "PR feedback the watch found, sent once the session can take it"

// watchPRFeedback runs the watch every interval until stop closes.
func (rv *reviews) watchPRFeedback(every time.Duration, stop <-chan struct{}) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
			rv.watchPRFeedbackOnce(context.Background())
		}
	}
}

// watchPRFeedbackOnce reads the PRs of each ticket in review once, queuing what is new as a round.
func (rv *reviews) watchPRFeedbackOnce(ctx context.Context) {
	o := rv.ops()
	if o == nil || o.prs == nil || !rv.s.cfg.githubOn() {
		return
	}
	tickets := rv.watched.read(rv.s.cfg.ticketsDir())
	rv.watched.sweep()
	for _, t := range tickets {
		ws := filepath.Join(rv.s.cfg.spacesDir(), t.Key)
		if t.Status != statusPROpen && t.Status != statusInReview || !isDir(ws) {
			continue
		}
		fb, err := o.prs.workspaceFeedback(ctx, ws, nil, true)
		if err != nil {
			slog.Warn("the PR feedback watch cannot read a ticket's PRs", "ticket", t.Key, "error", err)
			continue
		}
		switch n, err := rv.watchTicket(ctx, ws, t.Key, fb.PRs); {
		case err != nil:
			slog.Warn("the PR feedback watch cannot queue a round", "ticket", t.Key, "error", err)
		case n > 0:
			slog.Info("the PR feedback watch queued a round", "ticket", t.Key, "round", n)
		}
	}
}

// watchTicket queues the items of prs new since the watch last read ws's PRs as a round of PR
// feedback, answering its number (0 for none), and keeps the marks of what it saw.
func (rv *reviews) watchTicket(ctx context.Context, ws, key string, prs []prFeedback) (int, error) {
	marks := watchMarks(prs)
	rv.mu.Lock()
	cur := rv.load(ws)
	var seen map[string]string
	var rounds []reviewRound
	if cur != nil {
		seen, rounds = cur.PRSeen, cur.Rounds
	}
	var fresh []string
	if seen != nil {
		for id, mark := range marks {
			if seen[id] != mark && !sentSince(rounds, id, mark) {
				fresh = append(fresh, id)
			}
		}
	}
	rv.mu.Unlock()
	n := 0
	if len(fresh) > 0 {
		slices.Sort(fresh)
		picked, _ := pickPRFeedback(prs, fresh[:min(len(fresh), maxFeedbackSend)])
		round, _, err := rv.recordPRFeedback(ws, key, picked)
		if err != nil {
			return 0, err
		}
		rv.snapRound(ctx, ws, round.N)
		rv.settle(ws, round.N, "", &submitConflict{Reason: "queued", Detail: watchQueued}, nil)
		n = round.N
	}
	return n, rv.keepMarks(ws, marks)
}

// keepMarks adds marks to what the watch saw of ws's PRs.
func (rv *reviews) keepMarks(ws string, marks map[string]string) error {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	cur := rv.load(ws)
	if cur == nil {
		cur = rv.fresh(ws)
	}
	if cur.PRSeen != nil && !watchChanges(cur.PRSeen, marks) {
		return nil
	}
	next := cur.clone()
	next.PRSeen = maps.Clone(cur.PRSeen)
	if next.PRSeen == nil {
		next.PRSeen = map[string]string{}
	}
	maps.Copy(next.PRSeen, marks)
	return rv.put(next)
}

// watchChanges reports whether marks say anything seen does not.
func watchChanges(seen, marks map[string]string) bool {
	for id, mark := range marks {
		if seen[id] != mark {
			return true
		}
	}
	return false
}

// watchMarks are the marks of the items of prs the watch follows: those not resolved with a word of
// someone else's, of the open PRs read, each its newest such word's time.
func watchMarks(prs []prFeedback) map[string]string {
	marks := map[string]string{}
	for _, f := range prs {
		if f.Error != "" || f.State != "" && f.State != "OPEN" {
			continue
		}
		for _, it := range f.Items {
			if mark := othersWord(it); !it.Resolved && mark != "" {
				marks[it.ID] = mark
			}
		}
	}
	return marks
}

// othersWord is the time of the newest word of someone else's in an item: it or a reply; "" for none.
func othersWord(it prItem) string {
	mark := ""
	if !it.Mine {
		mark = it.At
	}
	for _, r := range it.Replies {
		if !r.Mine && r.At > mark {
			mark = r.At
		}
	}
	return mark
}

// sentSince reports whether a round sent item id after its newest word of someone else's, mark.
func sentSince(rounds []reviewRound, id, mark string) bool {
	return slices.ContainsFunc(rounds, func(r reviewRound) bool {
		return slices.Contains(r.PRFeedback, id) && !r.Submitted.Before(parseStamp(mark))
	})
}

// parseStamp reads GitHub's RFC 3339 time; the zero time for one that does not parse.
func parseStamp(s string) time.Time {
	t, _ := time.Parse(time.RFC3339, s)
	return t
}
