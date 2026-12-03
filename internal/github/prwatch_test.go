//go:build darwin || linux

package github

import (
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
)

func TestWatchMarks(t *testing.T) {
	prs := []PRFeedback{
		{State: "OPEN", Items: []PRItem{
			{ID: "t1", At: "2026-11-01T00:00:00Z", Replies: []PRReply{{At: "2026-11-03T00:00:00Z", Mine: true}, {At: "2026-11-02T00:00:00Z"}}},
			{ID: "t2", At: "2026-11-01T00:00:00Z", Resolved: true},
			{ID: "t3", At: "2026-11-01T00:00:00Z", Mine: true},
			{ID: "t4", At: "2026-11-01T00:00:00Z", Mine: true, Replies: []PRReply{{At: "2026-11-04T00:00:00Z"}}},
		}},
		{State: "MERGED", Items: []PRItem{{ID: "m1", At: "2026-11-01T00:00:00Z"}}},
		{Error: "cannot read", Items: []PRItem{{ID: "e1", At: "2026-11-01T00:00:00Z"}}},
	}
	want := map[string]string{"t1": "2026-11-02T00:00:00Z", "t4": "2026-11-04T00:00:00Z"}
	if got := WatchMarks(prs); len(got) != len(want) || got["t1"] != want["t1"] || got["t4"] != want["t4"] {
		t.Errorf("watchMarks = %v, want %v", got, want)
	}
}

func TestParseWatchPRFeedback(t *testing.T) {
	for in, want := range map[string]string{"": "", "15m": "", "1m": "not between", "48h": "not between", "soon": "not a duration"} {
		_, err := config.ParseWatchPRFeedback(in)
		switch {
		case want == "" && err != nil:
			t.Errorf("parseWatchPRFeedback(%q) = %v", in, err)
		case want != "" && (err == nil || !strings.Contains(err.Error(), want)):
			t.Errorf("parseWatchPRFeedback(%q) = %v, want %q", in, err, want)
		}
	}
}
