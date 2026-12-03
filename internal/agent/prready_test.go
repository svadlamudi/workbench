//go:build darwin || linux

package agent

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// Ready for review marks a draft its workspace lists ready for review as the agent's card does: gh pr
// ready with exec arguments, the repo by -R, nothing on stdin and no prompt. It answers as the card's
// route does and records no card's outcome; Workbench forgets what it kept of the PR, its row and its
// feedback, and the inbox reads GitHub again, while the other PRs' rows stay. gh finding the PR ready
// already, as its row was behind, the answer says so.
func TestPRsReady(t *testing.T) {
	e, log, ws := github.NewReadyEnv(t)
	const other = "https://github.com/example/worker/pull/6"
	github.TicketEnvKeepRow(e, github.ReadyRow("OPEN", true))
	github.TicketEnvKeepRow(e, github.PRRowOf(other))
	p := github.PROpsOf(e.Srv)
	p.Feedback.Mu.Lock()
	p.Feedback.Kept[testkit.PRReadyWorker] = github.PRKept[github.PRFeedback]{At: time.Now(), V: github.FeedbackRowOf(testkit.PRReadyWorker)}
	p.Feedback.Mu.Unlock()

	rec, calls := github.PrsReady(e, t, log, map[string]any{"ws": ws, "repo": "example/worker", "number": 8})
	if want := `{"url":"https://github.com/example/worker/pull/8","repo":"example/worker","number":8,"ticket":{"key":"T-8","status":"in-review"}}`; rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != want {
		t.Fatalf("ready: %d %s\nwant %s", rec.Code, rec.Body, want)
	}
	if want := []string{"pr", "ready", "8", "-R", "example/worker"}; len(calls) != 1 || !slices.Equal(calls[0].Args, want) || calls[0].Stdin != "" {
		t.Errorf("gh calls %+v\nwant %q, nothing on stdin", calls, want)
	}
	if got := testkit.ReadText(t, filepath.Join(e.Root, "gh-env")); got != "1" {
		t.Errorf("gh ran with GH_PROMPT_DISABLED %q", got)
	}
	if row, feedback := github.TicketEnvKept(e, testkit.PRReadyWorker); row || feedback {
		t.Errorf("after it the row is kept %v, the feedback %v", row, feedback)
	}
	if row, _ := github.TicketEnvKept(e, other); !row {
		t.Error("the other PR's row was forgotten")
	}
	inboxReads := func() int { data, _ := os.ReadFile(log + ".api"); return strings.Count(string(data), "\x1e") }
	if !testkit.Eventually(10*time.Second, func() bool { return inboxReads() == 1 }) {
		t.Errorf("the inbox read GitHub %d times after it", inboxReads())
	}
	if got := ticketEnvLastSaid(e, t, agentScopeBoard); got != "" {
		t.Errorf("a card's outcome: %q", got)
	}

	github.TicketEnvKeepRow(e, github.ReadyRow("OPEN", true))
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-ready-already"), "")
	rec, calls = github.PrsReady(e, t, log, map[string]any{"ws": ws, "repo": "Example/Worker", "number": 8})
	if want := `{"url":"https://github.com/Example/Worker/pull/8","repo":"Example/Worker","number":8,"already":true,"ticket":{"key":"T-8","status":"in-review"}}`; rec.Code != http.StatusOK ||
		strings.TrimSpace(rec.Body.String()) != want || len(calls) != 1 {
		t.Errorf("ready already, the repo in another case: %d %s, gh calls %d\nwant %s", rec.Code, rec.Body, len(calls), want)
	}
}
