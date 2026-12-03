//go:build darwin || linux

package github

import (
	"time"
)

// WatchQueued is why a round the watch found waits: the dispatcher sends it.
const WatchQueued = "PR feedback the watch found, sent once the session can take it"

// WatchChanges reports whether marks say anything seen does not.
func WatchChanges(seen, marks map[string]string) bool {
	for id, mark := range marks {
		if seen[id] != mark {
			return true
		}
	}
	return false
}

// WatchMarks are the marks of the items of prs the watch follows: those not resolved with a word of
// someone else's, of the open PRs read, each its newest such word's time.
func WatchMarks(prs []PRFeedback) map[string]string {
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
func othersWord(it PRItem) string {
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

// ParseStamp reads GitHub's RFC 3339 time; the zero time for one that does not parse.
func ParseStamp(s string) time.Time {
	t, _ := time.Parse(time.RFC3339, s)
	return t
}
