package today

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickets"
)

// taskJobs is a task space env whose starts may run as jobs on a store of its own, kept nowhere;
// the channel hears each job end.
func taskJobs(t *testing.T) (*taskspaceEnv, *activity.Activity, chan string) {
	t.Helper()
	e := newTaskspaceEnv(t)
	store := activity.New(activity.Options{})
	e.ts.jobs = activity.NewJobs(store)
	e.ts.jobs.Kind(taskJobName, e.ts.taskKind())
	ended := make(chan string, 16)
	e.ts.jobs.Settled(func(id string) { ended <- id })
	if err := store.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { e.ts.jobs.Shutdown(time.Now().Add(10 * time.Second)) })
	return e, store, ended
}

func taskEnded(t *testing.T, e *taskspaceEnv, ended chan string, id string) activity.Record {
	t.Helper()
	for {
		select {
		case got := <-ended:
			if got != id {
				continue
			}
			r, _, err := e.ts.jobs.Get(id)
			if err != nil {
				t.Fatal(err)
			}
			return r
		case <-time.After(30 * time.Second):
			t.Fatalf("job %s never ended", id)
		}
	}
}

type taskStart struct {
	Job    activity.Record `json:"job"`
	Joined bool            `json:"joined"`
}

func jobOf(body map[string]any) map[string]any { body["job"] = true; return body }

// The Work on it dialog starts a Code task as a job: 202 {job} at once, the same task asked again
// joining it while it runs; it ends done with the answer a request gives, about the item it made.
func TestTaskspaceJobCode(t *testing.T) {
	e, _, ended := taskJobs(t)
	key := "nt-fix-the-flaky-dashboard-test"
	e.local.item = tickets.LocalItem{Key: key, Started: true, Name: key + "-1", Workspace: filepath.Join(e.spaces, key)}
	e.local.gate = make(chan struct{})
	rec := e.start(t, jobOf(codeBody()))
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the start: %d %s", rec.Code, rec.Body)
	}
	start := testkit.Decode[taskStart](t, rec)
	if start.Job.Text != "Making a no-ticket item for Fix the flaky dashboard test" || start.Job.Can.Stop || start.Job.Place == nil || start.Job.Place.Ref != "task:"+taskspaceDay+" t0b7e5aa" {
		t.Errorf("its record at the start: %+v", start.Job)
	}
	again := e.start(t, jobOf(codeBody()))
	if got := testkit.Decode[taskStart](t, again); again.Code != http.StatusOK || !got.Joined || got.Job.ID != start.Job.ID {
		t.Errorf("the same task while it starts: %d %+v", again.Code, got)
	}
	close(e.local.gate)
	r := taskEnded(t, e, ended, start.Job.ID)
	want := taskspaceAnswer{Kind: taskspaceCode, Key: key, Workspace: filepath.Join(e.spaces, key), Name: key + "-1"}
	var got taskspaceAnswer
	if err := json.Unmarshal(r.Job.Result, &got); err != nil || got != want {
		t.Errorf("its result: %v %+v", err, got)
	}
	if r.State != activity.StateDone || r.Key != key || r.Text != "Made "+key+": its session started" || r.Go == nil || r.Go.Label != "Open workspace" || r.Can.Retry {
		t.Errorf("done: %s %q %q %+v retry %v", r.State, r.Key, r.Text, r.Go, r.Can.Retry)
	}
	if e.local.calls() != 1 {
		t.Errorf("the item was asked for %d times", e.local.calls())
	}
}

// A Research task's job makes its task space; a task the start refuses is answered at once, as a
// request is, and starts no job.
func TestTaskspaceJobSpaceAndRefusals(t *testing.T) {
	e, store, ended := taskJobs(t)
	start := testkit.Decode[taskStart](t, e.start(t, jobOf(researchBody())))
	r := taskEnded(t, e, ended, start.Job.ID)
	if r.State != activity.StateDone || !strings.HasPrefix(r.Text, "Made the task space task-get-the-rfc-doc") || !strings.HasSuffix(r.Text, ": its agent gets the instructions when you open it") {
		t.Errorf("done: %s %q", r.State, r.Text)
	}
	var kept taskJobResult
	if err := json.Unmarshal(r.Job.Result, &kept); err != nil || kept.Kind != "research" || filepath.Dir(kept.Path) != e.spaces || kept.Title != "Get the RFC doc for SAML support scoping" ||
		!strings.HasPrefix(kept.Instructions, "Get the RFC doc for SAML support scoping.\n\n## Scope") {
		t.Errorf("its result, the space and what Open hands its agent: %v %+v", err, kept)
	}
	rec := e.start(t, jobOf(researchBody()))
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"work"`) {
		t.Errorf("a task with work already: %d %s", rec.Code, rec.Body)
	}
	body := jobOf(researchBody())
	body["id"] = "t0000000"
	if rec := e.start(t, body); rec.Code != http.StatusNotFound {
		t.Errorf("a task the list lacks: %d %s", rec.Code, rec.Body)
	}
	if _, _, all := store.List(); len(all) != 1 {
		n := len(all)
		t.Errorf("%d records, want the one start's", n)
	}
}

// An item made whose session did not start ends done, saying so, without Retry, which would make
// another; one not made fails with why and Retry, which starts it again under the same record.
func TestTaskspaceJobFailures(t *testing.T) {
	e, store, ended := taskJobs(t)
	key := "nt-fix-the-flaky-dashboard-test"
	e.local.code = http.StatusInternalServerError
	start := testkit.Decode[taskStart](t, e.start(t, jobOf(codeBody())))
	r := taskEnded(t, e, ended, start.Job.ID)
	if r.State != activity.StateFailed || r.Text != "Not started: the no-ticket item was not made: ticket start failed: the ledger is read-only" || !r.Can.Retry {
		t.Errorf("failed: %s %q retry %v", r.State, r.Text, r.Can.Retry)
	}
	e.local.code = http.StatusOK
	e.local.item = tickets.LocalItem{Key: key, Workspace: filepath.Join(e.spaces, key), Error: "the session did not start: tmux is gone"}
	_, kept, _ := store.Get(r.ID)
	run, err := e.ts.againTask(nil, r, kept)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.ts.jobs.Again(r.ID, run); err != nil {
		t.Fatal(err)
	}
	r = taskEnded(t, e, ended, r.ID)
	if r.State != activity.StateDone || r.Key != key || r.Text != "Made "+key || r.Also != "But the session did not start: tmux is gone; it waits in To Do" || r.Can.Retry {
		t.Errorf("made, its session not started: %s %q %q %q retry %v", r.State, r.Key, r.Text, r.Also, r.Can.Retry)
	}
}

// A start that failed says why, from its answer's error, else its status; one with neither still says
// something.
func TestTaskResultFailure(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		code int
		body string
		text string
	}{
		{"its error", http.StatusConflict, `{"error":"Busy with another start"}`, "Not started: busy with another start"},
		{"its status", http.StatusBadGateway, `{}`, "Not started: bad Gateway"},
		{"neither", 299, ``, "Not started: it answered 299"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r, err := taskResult(nil, taskspaceRequest{}, tt.code, []byte(tt.body))
			if r.Text != tt.text || err == nil {
				t.Errorf("taskResult = %q, %v; want %q and an error", r.Text, err, tt.text)
			}
		})
	}
}
