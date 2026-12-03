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
	"slices"
	"time"
)

// watchQueued is why a round the watch found waits: the dispatcher sends it.
const watchQueued = "PR feedback the watch found, sent once the session can take it"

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
