//go:build darwin || linux

package cli

import (
	"slices"
	"testing"

	"github.com/svadlamudi/workbench/internal/review"
)

func TestReviewCmdResolveWithEvidence(t *testing.T) {
	e := review.NewReviewEnv(t)
	e.ServeReviews(t)
	users := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once.", "triage": "agent", "severity": "point"})
	r := reviewCmdIn(e, t, "", "DEMO-7", "--resolve", users.ID, "--did", "Logged once", "--evidence", "TestLog", "--evidence", "qa-2 capture", "--verified")
	if r.code != reviewExitOK || !slices.Equal(r.out.Resolved, []string{users.ID}) {
		t.Fatalf("--resolve --did: %+v", r)
	}
	c := review.CommentOf(t, e.Get(t, e.WS), users.ID)
	if res := c.Resolution; c.Status != review.ReviewResolved || res == nil || res.Did != "Logged once" || !slices.Equal(res.Evidence, []string{"TestLog", "qa-2 capture"}) || !res.Verified || res.Declined {
		t.Errorf("resolved = %+v %+v", c, c.Resolution)
	}
	for _, args := range [][]string{{"DEMO-7", "--did", "x"}, {"DEMO-7", "--resolve", users.ID, "--evidence", "x"}} {
		if r := reviewCmdIn(e, t, "", args...); r.code != reviewExitRefused {
			t.Errorf("%v: %+v", args, r)
		}
	}
}
