//go:build darwin || linux

package today

import (
	"testing"
	"time"

	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// Today's recap counts a round of PR feedback's comments as GitHub's.
func TestPRFeedbackTodayEvent(t *testing.T) {
	at := time.Date(2026, 10, 20, 15, 0, 0, 0, time.UTC)
	evs := todayRoundEvents(todayRound{key: "DEMO-7", round: review.ReviewRound{N: 4, Verdict: journalpkg.VerdictChanges, Comments: []string{}, PRFeedback: []string{"a", "b", "c"},
		Submitted: at, Delivered: tickettool.SubmitTyped, DeliveredAt: at}})
	if len(evs) != 1 || evs[0].Text != "Review round 4 sent (changes, 3 comments from GitHub); typed into its session" {
		t.Errorf("events %+v", evs)
	}
}
