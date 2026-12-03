//go:build darwin || linux

package testkit

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"
)

// InboxNow is when the fixtures' response was fetched: Sunday, October 18, 23:25 in New York.
var (
	InboxNow  = time.Date(2026, 10, 19, 3, 25, 0, 0, time.UTC)
	InboxZone = time.FixedZone("EDT", -4*60*60)
)

// InboxClock is a clock the tests move by hand.
type InboxClock struct {
	mu sync.Mutex
	T  time.Time `json:"-"`
}

func (c *InboxClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.T
}

func (c *InboxClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.T = c.T.Add(d)
}

// InboxFake answers gh calls from a map keyed by their argv, counting the calls. With a gate, each
// call waits for it (or for its context's end) first; called hears of each call as it starts.
type InboxFake struct {
	Mu      sync.Mutex             `json:"-"`
	Answers map[string]InboxAnswer `json:"-"`
	calls   int
	Gate    chan struct{} `json:"-"`
	Called  chan struct{} `json:"-"`
}

type InboxAnswer struct {
	Stdout, Stderr string `json:"-"`
	Err            error  `json:"-"`
}

func (f *InboxFake) Run(ctx context.Context, argv []string) ([]byte, []byte, error) {
	f.Mu.Lock()
	f.calls++
	a, ok := f.Answers[strings.Join(argv, "\x00")]
	gate, called := f.Gate, f.Called
	f.Mu.Unlock()
	if called != nil {
		called <- struct{}{}
	}
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		}
	}
	if !ok {
		return nil, []byte("the fake knows no such call"), errors.New("exit status 1")
	}
	return []byte(a.Stdout), []byte(a.Stderr), a.Err
}

func (f *InboxFake) Count() int {
	f.Mu.Lock()
	defer f.Mu.Unlock()
	return f.calls
}
