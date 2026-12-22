//go:build darwin || linux

package tickets

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// waitRefresh waits for the running refresh to end and returns its result.
func ticketEnvWaitRefresh(e *jira.TicketEnv, t *testing.T) *TicketRefresh {
	t.Helper()
	e.O.Mu.Lock()
	done := TicketOpsOf(e.Srv).done
	e.O.Mu.Unlock()
	select {
	case <-done:
	case <-time.After(time.Minute):
		t.Fatal("the refresh did not end")
	}
	return TicketOpsOf(e.Srv).refreshState()
}

// refresh runs a refresh as the Refresh button does and returns how it went.
func TicketEnvRefresh(e *jira.TicketEnv, t *testing.T) *TicketRefresh {
	t.Helper()
	if rec := testkit.Call(t, e.Mux, "POST", "/api/dashboard/refresh", nil); rec.Code != http.StatusAccepted {
		t.Fatalf("refresh: %d %s", rec.Code, rec.Body)
	}
	return ticketEnvWaitRefresh(e, t)
}

// toldDeadline is a refresh's deadline that passes when the test says so, not by the clock: then it
// ends as a timer's would, with context.DeadlineExceeded.
type toldDeadline struct {
	context.Context
	done chan struct{}
}

func (d *toldDeadline) Done() <-chan struct{} { return d.done }

func (d *toldDeadline) Err() error {
	select {
	case <-d.done:
		return context.DeadlineExceeded
	default:
		return nil
	}
}

// toldDeadlines makes deadlines (within) that pass when pass is called, each one given so far, rather
// than by the clock: a test then steps past one without racing it.
func toldDeadlines() (within func(context.Context, time.Duration) (context.Context, context.CancelFunc), pass func()) {
	var mu sync.Mutex
	var told []chan struct{}
	within = func(ctx context.Context, _ time.Duration) (context.Context, context.CancelFunc) {
		d := &toldDeadline{Context: ctx, done: make(chan struct{})}
		mu.Lock()
		told = append(told, d.done)
		mu.Unlock()
		return d, func() {}
	}
	pass = func() {
		mu.Lock()
		defer mu.Unlock()
		for _, done := range told {
			close(done)
		}
		told = nil
	}
	return within, pass
}

// DeadlinesWhenTold has the env's refreshes run to deadlines that pass when pass is called
// (toldDeadlines). Set before the refresh starts.
func DeadlinesWhenTold(e *jira.TicketEnv) (pass func()) {
	within, pass := toldDeadlines()
	TicketOpsOf(e.Srv).within = within
	return pass
}
