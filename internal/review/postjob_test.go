//go:build darwin || linux

package review

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// postJobs gives a GitHub review env's reviews a job runner on a store of its own, kept nowhere;
// ended hears each job end.
func postJobs(t *testing.T, e *github.GHReviewEnv) (*Reviews, *activity.Activity, chan string) {
	t.Helper()
	rv := server.ReviewsOf(e.Srv).(*Reviews)
	store := activity.New(activity.Options{})
	rv.jobs = activity.NewJobs(store)
	rv.jobs.Kind(postJobName, rv.postKind())
	ended := make(chan string, 16)
	rv.jobs.Settled(func(id string) { ended <- id })
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { rv.jobs.Shutdown(time.Now().Add(10 * time.Second)) })
	return rv, store, ended
}

func waitJob(t *testing.T, rv *Reviews, ended chan string, id string) activity.Record {
	t.Helper()
	for {
		select {
		case got := <-ended:
			if got != id {
				continue
			}
			r, _, err := rv.jobs.Get(id)
			if err != nil {
				t.Fatal(err)
			}
			return r
		case <-time.After(60 * time.Second):
			t.Fatalf("job %s never ended", id)
		}
	}
}

type jobStart struct {
	Job    activity.Record `json:"job"`
	Joined bool            `json:"joined"`
}

func partsOf(r activity.Record) []string {
	var out []string
	for _, p := range r.Job.Parts {
		out = append(out, p.Key+" "+p.State+" "+p.Text+p.Error)
	}
	return out
}

// Approve on GitHub as a job (round 4): 202 {job} at once, "Approving on GitHub", the space claimed
// while it runs; it posts each PR in turn, each a part of the record, and one that fails ends it
// failed, counting what went and naming what did not, with Retry; Retry posts again the PR that did
// not go alone and ends done. Without job the route answers as it always did (the other tests).
func TestReviewGitHubPostAsAJob(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	rv, store, ended := postJobs(t, e)
	ghReviewEnvDrafts(e)
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-fails-on"), "pulls/175\n")
	before := len(testkit.StandInCalls(t, e.Log))
	body := map[string]any{"workspace": e.Space, "job": true,
		"reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "approve"}, {"url": testkit.RvSvc178, "event": "approve"}}}
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/github", body)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the start: %d %s", rec.Code, rec.Body.String())
	}
	start := testkit.Decode[jobStart](t, rec)
	if start.Job.Job == nil || start.Job.Job.Name != postJobName || start.Job.Text != "Approving on GitHub" || start.Job.Place == nil || start.Job.Place.Ref != e.Space || start.Job.Can.Stop {
		t.Errorf("its record at the start: %+v", start.Job)
	}
	r := waitJob(t, rv, ended, start.Job.ID)
	want := "Not all approved: 1 of 2 approved · svc#175: gh: Unprocessable Entity (HTTP 422)"
	if r.State != activity.StateFailed || r.Text != want || r.Also != "" || !r.Can.Retry || r.Job.N != 2 || r.Job.Of != 2 || r.Go != nil {
		t.Errorf("failed: %s %q %q retry %v %d of %d, want %q", r.State, r.Text, r.Also, r.Can.Retry, r.Job.N, r.Job.Of, want)
	}
	if got := strings.Join(partsOf(r), "|"); got != "svc#175 failed gh: Unprocessable Entity (HTTP 422)|svc#178 done approved" {
		t.Errorf("parts %q", got)
	}
	var a githubPostAnswer
	if err := json.Unmarshal(r.Job.Result, &a); err != nil || len(a.Results) != 2 || a.Results[0].OK || !a.Results[1].OK {
		t.Errorf("result %s (%v)", r.Job.Result, err)
	}
	if calls := testkit.StandInCalls(t, e.Log)[before:]; len(calls) != 2 {
		t.Errorf("gh writes %q, want both PRs'", testkit.ArgsOf(calls))
	}
	if !rv.claim(e.Space) {
		t.Fatal("the space is still claimed once the job ended")
	}
	rv.release(e.Space)

	if err := os.Remove(filepath.Join(e.Root, "gh-fails-on")); err != nil {
		t.Fatal(err)
	}
	before = len(testkit.StandInCalls(t, e.Log))
	cur, keptReq, ok := store.Get(r.ID)
	if !ok {
		t.Fatal("the record is gone")
	}
	run, err := rv.againPost(httptest.NewRequest("POST", "/api/activity/"+r.ID+"/retry", nil), cur, keptReq)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rv.jobs.Again(r.ID, run); err != nil {
		t.Fatal(err)
	}
	r = waitJob(t, rv, ended, r.ID)
	if r.State != activity.StateDone || r.Text != "Approved svc#175" || r.Job.N != 1 || r.Job.Of != 1 || r.Go == nil || r.Go.Label != "Open PRs" ||
		string(r.Go.Args) != `{"pane":"prs","path":"`+e.Space+`"}` {
		t.Errorf("the retry: %s %q %d of %d, go %+v", r.State, r.Text, r.Job.N, r.Job.Of, r.Go)
	}
	calls := testkit.StandInCalls(t, e.Log)[before:]
	if len(calls) != 1 || calls[0].Args[3] != "repos/acme/svc/pulls/175/reviews" {
		t.Errorf("the retry's gh writes %q, want acme/svc#175's alone", testkit.ArgsOf(calls))
	}
}

// A Retry of a post a restart cut short: its record keeps the parts, which say svc#178 was approved,
// but no result. The Retry posts svc#175 alone, never a second review of svc#178 (fable-loading's
// audit of bgw2).
func TestReviewGitHubPostRetryAfterRestartTakesThePartsDone(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	rv, store, ended := postJobs(t, e)
	ghReviewEnvDrafts(e)
	testkit.WriteFile(t, filepath.Join(e.Root, "gh-fails-on"), "pulls/175\n")
	body := map[string]any{"workspace": e.Space, "job": true,
		"reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "approve"}, {"url": testkit.RvSvc178, "event": "approve"}}}
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/github", body)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the start: %d %s", rec.Code, rec.Body.String())
	}
	r := waitJob(t, rv, ended, testkit.Decode[jobStart](t, rec).Job.ID)
	if got := strings.Join(partsOf(r), "|"); got != "svc#175 failed gh: Unprocessable Entity (HTTP 422)|svc#178 done approved" {
		t.Fatalf("parts %q", got)
	}
	if err := os.Remove(filepath.Join(e.Root, "gh-fails-on")); err != nil {
		t.Fatal(err)
	}
	cur, keptReq, ok := store.Get(r.ID)
	if !ok {
		t.Fatal("the record is gone")
	}
	cur.Job.Result = nil // as a restart leaves a run it cut short: its parts, no result
	before := len(testkit.StandInCalls(t, e.Log))
	run, err := rv.againPost(httptest.NewRequest("POST", "/api/activity/"+r.ID+"/retry", nil), cur, keptReq)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rv.jobs.Again(r.ID, run); err != nil {
		t.Fatal(err)
	}
	r = waitJob(t, rv, ended, r.ID)
	calls := testkit.StandInCalls(t, e.Log)[before:]
	if r.State != activity.StateDone || len(calls) != 1 || calls[0].Args[3] != "repos/acme/svc/pulls/175/reviews" {
		t.Errorf("the retry: %s %q, gh writes %q; want svc#175's alone", r.State, r.Text, testkit.ArgsOf(calls))
	}
}

// A post that cannot start is refused as the route refuses it, before any job: a draft that is not
// the space's (400), a space whose drafts post already (409).
func TestReviewGitHubPostJobRefusals(t *testing.T) {
	e := github.NewGHReviewEnv(t)
	rv, store, _ := postJobs(t, e)
	ghReviewEnvDrafts(e)
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/github", map[string]any{"workspace": e.Space, "job": true, "ids": []string{"nope"}})
	if rec.Code != http.StatusBadRequest {
		t.Errorf("an unknown draft: %d %s", rec.Code, rec.Body)
	}
	if !rv.claim(e.Space) {
		t.Fatal("the space was left claimed by a refusal")
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/reviews/github", map[string]any{"workspace": e.Space, "job": true,
		"reviews": []map[string]any{{"url": testkit.RvSvc175, "event": "approve"}}})
	rv.release(e.Space)
	if rec.Code != http.StatusConflict {
		t.Errorf("while the space posts: %d %s", rec.Code, rec.Body)
	}
	if _, _, rs := store.List(); len(rs) != 0 {
		t.Errorf("records made by refusals: %+v", rs)
	}
}
