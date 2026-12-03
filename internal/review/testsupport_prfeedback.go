//go:build darwin || linux

package review

import (
	"net/http"
	"testing"

	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// ---- Send to agent

func (e *ReviewEnv) sendPRFeedback(t *testing.T, body map[string]any) github.PRFeedbackSent {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/pr-feedback", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/reviews/pr-feedback %v: %d %s", body, rec.Code, rec.Body)
	}
	return testkit.Decode[github.PRFeedbackSent](t, rec)
}

// prFeedbackTicket gives DEMO-7's review env its PRs: its ledger entry records web's and worker's,
// its space holds their files, and gh answers their feedback.
func (e *ReviewEnv) prFeedbackTicket(t *testing.T) *testkit.FeedbackGH {
	t.Helper()
	testkit.PRFiles(t, e.WS)
	testkit.PRLedger(t, e.Tickets, e.WS, keys.StatusPROpen)
	gh := testkit.NewFeedbackGH(t)
	github.PROpsOf(e.Srv).Run = gh.Run
	return gh
}
