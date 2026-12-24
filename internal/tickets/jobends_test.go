package tickets

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/jira"
)

// A wait on a job answers once its run settled, not when its record first reads ended: its kind's
// Ended, which runs after, is told by then. A run launched again under the same id, a Retry, is
// waited for anew, not answered by the run that settled before it.
func TestJobEndsWaitsForTheLatestRunToSettle(t *testing.T) {
	t.Parallel()
	e := jira.NewTicketEnv(t)
	ends, js := endsOf(e.Srv), activity.JobsOf(e.Srv)
	ending, release := make(chan struct{}, 2), make(chan struct{})
	js.Kind("test.ends", activity.JobKind{Ended: func(activity.Record) {
		ending <- struct{}{}
		<-release
	}})
	r, _, err := js.Start(activity.Spec{Name: "test.ends", Text: "Testing"}, func(context.Context, *activity.Run) (activity.Result, error) {
		return activity.Result{}, errors.New("it failed")
	})
	if err != nil {
		t.Fatal(err)
	}
	<-ending // its record reads failed; Ended is held
	answered := waitAsync(t, ends, r.ID)
	select {
	case got := <-answered:
		t.Fatalf("answered %s before Ended was told", got.State)
	case <-time.After(200 * time.Millisecond):
	}
	release <- struct{}{}
	if got := receive(t, answered); got.State != activity.StateFailed {
		t.Errorf("the first run: %s, want failed", got.State)
	}

	again := make(chan struct{})
	if _, err := js.Again(r.ID, func(context.Context, *activity.Run) (activity.Result, error) {
		<-again
		return activity.Result{Text: "Tested"}, nil
	}); err != nil {
		t.Fatal(err)
	}
	answered = waitAsync(t, ends, r.ID)
	select {
	case got := <-answered:
		t.Fatalf("answered %s while the run launched again runs", got.State)
	case <-time.After(200 * time.Millisecond):
	}
	close(again)
	<-ending
	release <- struct{}{}
	if got := receive(t, answered); got.State != activity.StateDone {
		t.Errorf("the run launched again: %s, want done", got.State)
	}
}

func waitAsync(t *testing.T, ends *jobEnds, id string) <-chan activity.Record {
	answered := make(chan activity.Record, 1)
	go func() { answered <- ends.wait(t, id) }()
	return answered
}

func receive(t *testing.T, answered <-chan activity.Record) activity.Record {
	t.Helper()
	select {
	case got := <-answered:
		return got
	case <-time.After(30 * time.Second):
		t.Fatal("the wait never answered")
	}
	return activity.Record{}
}
