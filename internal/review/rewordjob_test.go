//go:build darwin || linux

package review

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// rewordJobs gives a reword env's reviews a job runner on a store of its own, kept nowhere; ended
// hears each job end.
func rewordJobs(t *testing.T, e *rewordEnv) (*activity.Activity, chan string) {
	t.Helper()
	store := activity.New(activity.Options{})
	e.Rv.jobs, e.Rv.activity = activity.NewJobs(store), store
	e.Rv.jobs.Kind(rewordJobName, e.Rv.rewordKind())
	ended := make(chan string, 16)
	e.Rv.jobs.Settled(func(id string) { ended <- id })
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { e.Rv.jobs.Shutdown(time.Now().Add(10 * time.Second)) })
	return store, ended
}

func (e *rewordEnv) rewordJob(t *testing.T, ended chan string, id, instruction, label string) activity.Record {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/reword", map[string]any{"workspace": e.WS, "id": id, "instruction": instruction, "label": label, "job": true})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the start: %d %s", rec.Code, rec.Body.String())
	}
	start := testkit.Decode[jobStart](t, rec)
	if start.Job.Job == nil || start.Job.Job.Name != rewordJobName || !start.Job.Job.Review || !start.Job.Can.Stop || start.Job.Place == nil || start.Job.Place.Ref != rewordRef(e.WS, id) {
		t.Errorf("its record at the start: %+v", start.Job)
	}
	return e.waitReword(t, ended, start.Job.ID)
}

func (e *rewordEnv) waitReword(t *testing.T, ended chan string, id string) activity.Record {
	t.Helper()
	for {
		select {
		case got := <-ended:
			if got != id {
				continue
			}
			r, _, err := e.Rv.jobs.Get(id)
			if err != nil {
				t.Fatal(err)
			}
			return r
		case <-time.After(60 * time.Second):
			t.Fatalf("job %s never ended", id)
		}
	}
}

func proposalOf(t *testing.T, r activity.Record) rewordProposal {
	t.Helper()
	var p rewordProposal
	if r.Job == nil || json.Unmarshal(r.Job.Result, &p) != nil {
		t.Fatalf("no proposal in %+v", r)
	}
	return p
}

// Reword as a job (round 8): 202 {job} at once; done, the proposal is its result, the draft's words as
// they were; a failure says why, with Retry, which asks again; Accept all saves each proposal as its
// draft's words and forgets its record, keeping a draft changed since as it is (stale) and naming one
// with no proposal (none).
func TestReviewRewordAsAJob(t *testing.T) {
	e := newRewordEnv(t)
	store, ended := rewordJobs(t, e)
	draft := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 7, "author": "reviewer",
		"body": "Blocking: these two log lines are redundant, consider perhaps maybe merging them into one."})
	other := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 3, "end": 3, "body": "Why slog here?"})

	r := e.rewordJob(t, ended, draft.ID, "Shorter", "Shorter")
	want := rewordProposal{Workspace: e.WS, ID: draft.ID, Label: "Shorter", From: draft.Body, Text: "Log once here: `slog.Info(\"bye\")` repeats the line above."}
	if r.State != activity.StateDone || r.Text != "Reworded a draft on main.go:6" || r.Also != "Shorter" || proposalOf(t, r) != want {
		t.Errorf("done: %s %q %q %+v", r.State, r.Text, r.Also, proposalOf(t, r))
	}
	if c := CommentOf(t, e.Get(t, e.WS), draft.ID); c.Body != draft.Body {
		t.Errorf("rewording saved something: %+v", c)
	}

	e.stream("error")
	failed := e.rewordJob(t, ended, other.ID, "Softer", "Softer")
	if failed.State != activity.StateFailed || failed.Text != "Not reworded: claude failed: API Error: 529 overloaded" || !failed.Can.Retry {
		t.Errorf("failed: %s %q retry %v", failed.State, failed.Text, failed.Can.Retry)
	}
	e.stream("fenced")
	cur, kept, _ := store.Get(failed.ID)
	run, err := e.Rv.againReword(httptest.NewRequest("POST", "/api/activity/x/retry", nil), cur, kept)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.Rv.jobs.Again(failed.ID, run); err != nil {
		t.Fatal(err)
	}
	if r := e.waitReword(t, ended, failed.ID); r.State != activity.StateDone || proposalOf(t, r).Text != "Could this log once, rather than twice?" || proposalOf(t, r).Label != "Softer" {
		t.Errorf("the retry: %s %q %+v", r.State, r.Text, r.Job.Result)
	}

	// the user's own draft changed since it was reworded keeps its words and its proposal
	e.Update(t, map[string]any{"workspace": e.WS, "id": other.ID, "body": "Why slog, not log?"})
	rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/reword/accept", map[string]any{"workspace": e.WS, "ids": []string{draft.ID, other.ID, "nope"}})
	if rec.Code != http.StatusOK {
		t.Fatalf("accept: %d %s", rec.Code, rec.Body)
	}
	got := testkit.Decode[rewordAccepted](t, rec)
	if !slices.Equal(got.Saved, []string{draft.ID}) || !slices.Equal(got.Stale, []string{other.ID}) || !slices.Equal(got.None, []string{"nope"}) {
		t.Errorf("accept answered %+v", got)
	}
	if c := CommentOf(t, e.Get(t, e.WS), draft.ID); c.Body != want.Text || c.Original != draft.Body || c.Status != ReviewDraft {
		t.Errorf("the draft accepted: %q, original %q", c.Body, c.Original)
	}
	if c := CommentOf(t, e.Get(t, e.WS), other.ID); c.Body != "Why slog, not log?" {
		t.Errorf("the draft changed since: %q", c.Body)
	}
	if _, _, ok := store.Get(r.ID); ok {
		t.Error("the accepted rewording's record is still kept")
	}
	if _, _, ok := store.Get(failed.ID); !ok {
		t.Error("the stale rewording's record is gone")
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/reword/accept", map[string]any{"workspace": e.WS}); rec.Code != http.StatusBadRequest {
		t.Errorf("accept naming none: %d", rec.Code)
	}
}

// A draft deleted while it is reworded forgets the rewording's record.
func TestReviewRewordJobOfADraftGone(t *testing.T) {
	e := newRewordEnv(t)
	store, ended := rewordJobs(t, e)
	draft := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Say why."})
	run := e.Rv.rewordRun(e.WS, draft.ID+"-gone", "Shorter", "Shorter", "")
	rec, _, err := e.Rv.jobs.Start(activity.Spec{Name: rewordJobName, Text: "Rewording", Place: &activity.Place{View: "comment", Ref: rewordRef(e.WS, draft.ID+"-gone")}}, run)
	if err != nil {
		t.Fatal(err)
	}
	for id := range ended {
		if id == rec.ID {
			break
		}
	}
	if _, _, ok := store.Get(rec.ID); ok {
		t.Error("the record of a draft gone is kept")
	}
}
