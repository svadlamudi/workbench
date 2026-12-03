//go:build darwin || linux

package testkit

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Rounds covering part of a review, and the queue that sends rounds once the agent can take them.

// PartialSockets numbers the private tmux servers of these tests, cbt-partial-<pid><n>.
var PartialSockets atomic.Int32

// ReviewClock is the time of the reviews and the ticket routes, moved by the test.
type ReviewClock struct {
	mu sync.Mutex
	At time.Time `json:"-"`
}

func (c *ReviewClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.At
}

func (c *ReviewClock) Add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.At = c.At.Add(d)
}

// TypedLines waits until n lines were typed into a listener, and returns them.
func TypedLines(t *testing.T, path string, n int) []string {
	t.Helper()
	var lines []string
	if !Eventually(5*time.Second, func() bool {
		data, _ := os.ReadFile(path)
		lines = strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
		return len(data) > 0 && len(lines) >= n
	}) {
		t.Fatalf("%s was typed %q, want %d lines", filepath.Base(path), lines, n)
	}
	return lines
}
