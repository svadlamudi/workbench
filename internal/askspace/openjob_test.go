package askspace

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// jobSpaces is an askspace env whose opens run as jobs on a store of its own, kept nowhere; ended
// hears each job end.
func jobSpaces(t *testing.T) (*AskspaceEnv, *activity.Activity, chan string) {
	t.Helper()
	e := NewAskspaceEnv(t)
	store := activity.New(activity.Options{})
	e.As.jobs = activity.NewJobs(store)
	e.As.jobs.Kind(openJobName, e.As.openKind())
	ended := make(chan string, 16)
	e.As.jobs.Settled(func(id string) { ended <- id })
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { e.As.jobs.Shutdown(time.Now().Add(10 * time.Second)) })
	return e, store, ended
}

func waitOpen(t *testing.T, e *AskspaceEnv, ended chan string, id string) activity.Record {
	t.Helper()
	for {
		select {
		case got := <-ended:
			if got != id {
				continue
			}
			r, _, err := e.As.jobs.Get(id)
			if err != nil {
				t.Fatal(err)
			}
			return r
		case <-time.After(60 * time.Second):
			t.Fatalf("job %s never ended", id)
		}
	}
}

type openStart struct {
	Job    activity.Record `json:"job"`
	Joined bool            `json:"joined"`
}

// The main space's dialog opens it as a job: 202 {job} at once, its record ending done with the
// answer a request gives (Open shows the space from it); the same space asked while it is made joins
// that job; a repo that is no clone is refused before anything starts; without job the route answers
// as it always did.
func TestAskspaceOpenAsAJob(t *testing.T) {
	e, _, ended := jobSpaces(t)
	e.Repo(t, "widget", "main")
	e.Repo(t, "gadget", "master")

	rec := e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget", "gadget"}, "job": true})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the start: %d %s", rec.Code, rec.Body.String())
	}
	start := testkit.Decode[openStart](t, rec)
	if start.Job.State != activity.StateRunning && start.Job.State != activity.StateQueued || start.Job.Key != "main" || start.Job.Text != "Making the main workspace" || start.Job.Can.Stop {
		t.Errorf("its record at the start: %+v", start.Job)
	}
	r := waitOpen(t, e, ended, start.Job.ID)
	root := filepath.Join(e.Spaces, "main")
	if r.State != activity.StateDone || r.Text != "Made the main workspace: 2 worktrees" || r.Also != "" || r.Go == nil || r.Go.Label != "Open workspace" ||
		string(r.Go.Args) != `{"path":"`+root+`"}` {
		t.Errorf("done: %s %q %q %+v", r.State, r.Text, r.Also, r.Go)
	}
	var ans askspaceAnswer
	if err := json.Unmarshal(r.Job.Result, &ans); err != nil || ans.Path != root || !ans.New || len(ans.Results) != 2 {
		t.Errorf("its result, the answer a request gives: %v %+v", err, ans)
	}

	rec = e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget", "nope"}, "job": true})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "nope") {
		t.Errorf("a repo that is no clone: %d %s", rec.Code, rec.Body.String())
	}

	again := testkit.Decode[openStart](t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget"}, "job": true}))
	if again.Job.Text != "Updating the main workspace" {
		t.Errorf("its line when the space is there: %q", again.Job.Text)
	}
	r = waitOpen(t, e, ended, again.Job.ID)
	if r.State != activity.StateDone || r.Text != "Brought the main workspace up to date: 1 worktree" {
		t.Errorf("brought up to date: %s %q", r.State, r.Text)
	}

	a := AskspaceAnswerOf(t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget"}}))
	if a.Path != root {
		t.Errorf("without job the route answers the space: %+v", a)
	}
}

// The same space asked again while its job waits its turn joins it; another job holding it refuses
// the start.
func TestAskspaceOpenJobJoinsAndRefuses(t *testing.T) {
	e, _, ended := jobSpaces(t)
	e.Repo(t, "widget", "main")
	held := make(chan struct{})
	hold := func(context.Context, *activity.Run) (activity.Result, error) { <-held; return activity.Result{}, nil }
	e.As.jobs.Kind("hold", activity.JobKind{Heavy: "worktrees"})
	c, _, err := e.As.jobs.Start(activity.Spec{Name: "cleanup", Key: "main", Text: "Cleaning up the main workspace", Lock: []string{"main"}}, hold)
	if err != nil {
		t.Fatal(err)
	}
	rec := e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget"}, "job": true})
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "main is busy: cleaning up the main workspace") {
		t.Errorf("a space another job holds: %d %s", rec.Code, rec.Body.String())
	}
	var holds []string
	for range activity.HeavyMax {
		h, _, err := e.As.jobs.Start(activity.Spec{Name: "hold", Text: "Making another"}, hold)
		if err != nil {
			t.Fatal(err)
		}
		holds = append(holds, h.ID)
	}
	first := testkit.Decode[openStart](t, e.Open(t, map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/7", "job": true}))
	second := e.Open(t, map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/7", "job": true})
	if got := testkit.Decode[openStart](t, second); first.Job.State != activity.StateQueued || second.Code != http.StatusOK || !got.Joined || got.Job.ID != first.Job.ID {
		t.Errorf("the same space while it waits its turn: %s; %d %+v", first.Job.State, second.Code, got)
	}
	close(held)
	left := map[string]bool{c.ID: true, first.Job.ID: true}
	for _, id := range holds {
		left[id] = true
	}
	for len(left) > 0 {
		select {
		case id := <-ended:
			delete(left, id)
		case <-time.After(60 * time.Second):
			t.Fatalf("%v never ended", left)
		}
	}
}

// A failed open says why, with Retry, which runs the kept request again under the same record.
func TestAskspaceOpenJobFailsThenRetries(t *testing.T) {
	e, store, ended := jobSpaces(t)
	e.Repo(t, "widget", "main")
	root := filepath.Join(e.Spaces, "main")
	testkit.WriteFile(t, root, "a file where the space goes\n")
	start := testkit.Decode[openStart](t, e.Open(t, map[string]any{"kind": "main", "repos": []string{"widget"}, "job": true}))
	r := waitOpen(t, e, ended, start.Job.ID)
	if r.State != activity.StateFailed || !strings.HasPrefix(r.Text, "Not made: ") || !r.Can.Retry {
		t.Fatalf("failed: %s %q retry %v", r.State, r.Text, r.Can.Retry)
	}
	if err := os.Remove(root); err != nil {
		t.Fatal(err)
	}
	_, kept, _ := store.Get(r.ID)
	run, err := e.As.againOpen(nil, r, kept)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.As.jobs.Again(r.ID, run); err != nil {
		t.Fatal(err)
	}
	r = waitOpen(t, e, ended, r.ID)
	if r.State != activity.StateDone || r.Text != "Made the main workspace: 1 worktree" {
		t.Errorf("the retry: %s %q", r.State, r.Text)
	}
}

// An open says what it placed; one that asked for worktrees and placed none is not made.
func TestOpenDone(t *testing.T) {
	t.Parallel()
	res := func(outcomes ...string) []AskspaceResult {
		var out []AskspaceResult
		for i, o := range outcomes {
			out = append(out, AskspaceResult{Name: string(rune('a' + i)), Outcome: o})
		}
		return out
	}
	tests := []struct {
		name   string
		kind   string
		answer askspaceAnswer
		text   string
		failed bool
	}{
		{"made", "", askspaceAnswer{New: true, Results: res("created", "failed")}, "Made SBX-1: 1 worktree", false},
		{"the main workspace", spacespkg.AskspaceKindMain, askspaceAnswer{New: true, Results: res("created", "created")}, "Made the main workspace: 2 worktrees", false},
		{"brought up to date", "", askspaceAnswer{Results: res("current")}, "Brought SBX-1 up to date: 1 worktree", false},
		{"asked for none", "", askspaceAnswer{New: true}, "Made SBX-1: 0 worktrees", false},
		{"every worktree failed", "", askspaceAnswer{New: true, Results: res("failed", "failed")}, "Not made: no worktree could be placed", true},
		{"every worktree failed again", "", askspaceAnswer{Results: res("failed")}, "Not brought up to date: no worktree could be placed", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			text, err := openDone(askspaceRequest{Kind: tt.kind}, "SBX-1", tt.answer)
			if text != tt.text || (err != nil) != tt.failed {
				t.Errorf("openDone = %q, %v; want %q, failed %v", text, err, tt.text, tt.failed)
			}
		})
	}
}
