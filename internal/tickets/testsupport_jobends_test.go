package tickets

import (
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/server"
)

// jobEnds hears a server's jobs start and end, for the tests that wait on one: each waiter of an id
// is told once its latest run has settled, its record ended and its kind's Ended told, which the
// record's state alone does not say (the record ends first).
type jobEnds struct {
	js      *activity.Jobs
	once    sync.Once
	mu      sync.Mutex
	waits   map[string][]chan struct{}
	settled map[string]bool
}

var jobEndsOf server.PerServer // the server's *jobEnds

// endsOf is the server's jobEnds, hearing its runner from the first call on.
func endsOf(s *server.Server) *jobEnds {
	got, _ := jobEndsOf.LoadOrStore(s, &jobEnds{js: activity.JobsOf(s), waits: map[string][]chan struct{}{}, settled: map[string]bool{}})
	n := got.(*jobEnds)
	n.once.Do(func() {
		n.js.Launched(n.launch)
		n.js.Settled(n.settle)
	})
	return n
}

func (n *jobEnds) launch(id string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.settled[id] = false
}

func (n *jobEnds) settle(id string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.settled[id] = true
	for _, ch := range n.waits[id] {
		close(ch)
	}
	delete(n.waits, id)
}

// wait waits for the job id's latest run to settle, at most a minute, and answers its record. The
// server's env heard its jobs from the start (endsOf in newBreakupEnv and newHunkEnv), so a run that
// settled before the wait is known, and one launched again (Retry) is waited for anew.
func (n *jobEnds) wait(t *testing.T, id string) activity.Record {
	t.Helper()
	ch := make(chan struct{})
	n.mu.Lock()
	if n.settled[id] {
		close(ch)
	} else {
		n.waits[id] = append(n.waits[id], ch)
	}
	n.mu.Unlock()
	select {
	case <-ch:
	case <-time.After(time.Minute):
		t.Fatalf("job %s never ended", id)
	}
	r, _, err := n.js.Get(id)
	if err != nil {
		t.Fatalf("job %s: %v", id, err)
	}
	return r
}
