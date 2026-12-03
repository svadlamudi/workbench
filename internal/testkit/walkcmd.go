//go:build darwin || linux

package testkit

import (
	"bytes"
	"strings"
	"sync"
)

// WalkCmdRun is how a run of `workbench walkthrough` went: its exit code and what it printed.
type WalkCmdRun struct {
	Code        int    `json:"-"`
	Out, ErrOut string `json:"-"`
}

// Last is the run's last line, on either stream.
func (r WalkCmdRun) Last() string {
	lines := strings.Split(strings.TrimSpace(r.Out+r.ErrOut), "\n")
	return lines[len(lines)-1]
}

// SyncBuffer is a buffer a command running in the background writes while the test reads it.
type SyncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *SyncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *SyncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
