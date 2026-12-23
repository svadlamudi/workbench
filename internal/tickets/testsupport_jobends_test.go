package tickets

import (
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/server"
)

// jobEnds hears a server's jobs end, for the tests that wait on one: each waiter of an id is told
// once its run ends.
type jobEnds struct {
	js    *activity.Jobs
	once  sync.Once
	mu    sync.Mutex
	waits map[string][]chan struct{}
}

var jobEndsOf server.PerServer // the server's *jobEnds

// endsOf is the server's jobEnds, hearing its runner from the first call on.
func endsOf(s *server.Server) *jobEnds {
	got, _ := jobEndsOf.LoadOrStore(s, &jobEnds{js: activity.JobsOf(s), waits: map[string][]chan struct{}{}})
	n := got.(*jobEnds)
	n.once.Do(func() { n.js.Settled(n.settled) })
	return n
}

func (n *jobEnds) settled(id string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	for _, ch := range n.waits[id] {
		close(ch)
	}
	delete(n.waits, id)
}

// wait waits for the job id's run to end, at most a minute, and answers its record.
func (n *jobEnds) wait(t *testing.T, id string) activity.Record {
	t.Helper()
	ch := make(chan struct{})
	n.mu.Lock()
	n.waits[id] = append(n.waits[id], ch)
	n.mu.Unlock()
	if r, _, err := n.js.Get(id); err != nil {
		t.Fatalf("job %s: %v", id, err)
	} else if r.State == activity.StateDone || r.State == activity.StateFailed || r.State == activity.StateStopped {
		return r
	}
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
