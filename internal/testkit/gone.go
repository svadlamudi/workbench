package testkit

import (
	"runtime"
	"testing"
	"time"
)

// Gone says whether what made makes, in a subtest of its own, is collected once that subtest ended:
// nothing the process keeps (a package's map, a pending timer) holds it, so each count of a go test
// runs on the heap the first did. A subtest -run leaves out is not asked about.
func Gone[T any](t *testing.T, name string, made func(t *testing.T) *T) bool {
	t.Helper()
	gone, ran := make(chan struct{}), false
	t.Run(name, func(t *testing.T) {
		ran = true
		runtime.AddCleanup(made(t), func(gone chan struct{}) { close(gone) }, gone)
	})
	if !ran {
		return true
	}
	for range 50 {
		runtime.GC()
		select {
		case <-gone:
			return true
		case <-time.After(20 * time.Millisecond):
		}
	}
	return false
}
