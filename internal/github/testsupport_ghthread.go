//go:build darwin || linux

package github

import (
	"net/http/httptest"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// keepThreads keeps a PR's feedback as GitHub had it: a review thread of each id.
func (e *GHReviewEnv) keepThreads(url string, ids ...string) {
	f := FeedbackRowOf(url)
	f.Title, f.State, f.FetchedAt = "PR", "OPEN", timex.RFC3339(time.Now())
	for _, id := range ids {
		f.Items = append(f.Items, PRItem{ID: id, Kind: prItemThread, Author: "alice", Path: "pkg/x.go", Line: 12, Body: "Why?"})
	}
	f.Items = append(f.Items, PRItem{ID: "IC_1", Kind: prItemComment, Author: "bob", Body: "Nice."})
	p := PROpsOf(e.Srv)
	p.Feedback.Mu.Lock()
	defer p.Feedback.Mu.Unlock()
	p.Feedback.Kept[url] = PRKept[PRFeedback]{At: time.Now(), V: f}
}

// thread posts a thread write of the PRs tab, answering the route's answer and the gh writes it made.
func (e *GHReviewEnv) thread(t *testing.T, route string, body any) (*httptest.ResponseRecorder, []testkit.StandInCall) {
	t.Helper()
	before := len(testkit.StandInCalls(t, e.Log))
	rec := testkit.Call(t, e.Mux, "POST", "/api/github/pr/thread/"+route, body)
	return rec, testkit.StandInCalls(t, e.Log)[before:]
}
