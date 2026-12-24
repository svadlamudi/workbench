//go:build darwin || linux

package testkit

import (
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// A stand-in at a shut hold is there and waits until Let, then goes on; a hold shut again at the same
// path has nobody at it until a stand-in comes again.
func TestHoldWaitsUntilLet(t *testing.T) {
	path := filepath.Join(t.TempDir(), "gate")
	for _, round := range []string{"first", "shut again"} {
		h := NewHold(t, path)
		if h.Reached() {
			t.Fatalf("%s: reached before any stand-in came", round)
		}
		sh := exec.Command("/bin/sh", "-c", HoldSh(`"$0"`), h.Path())
		if err := sh.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- sh.Wait() }()
		h.WaitReached(t, 10*time.Second)
		select {
		case err := <-done:
			t.Fatalf("%s: the stand-in went on before Let: %v", round, err)
		case <-time.After(200 * time.Millisecond):
		}
		h.Let(t)
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("%s: the stand-in: %v", round, err)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: the stand-in did not go on after Let", round)
		}
	}
}
