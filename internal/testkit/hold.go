package testkit

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Hold is a point a stand-in waits at until the test lets it go. It is two files, not a FIFO: a
// FIFO's open is a rendezvous a signal can break on Darwin. The writer, interrupted, backs out and
// opens again; the reader, let through meanwhile, reads no data and goes on; the opened-again writer
// then waits for a reader for ever. A test binary takes signals all the time: SIGCHLD from its git
// and tmux runs, SIGURG for preemption. A file is made and removed whole, so neither side can miss it.
type Hold struct{ shut, reached string }

// NewHold shuts a hold at path, none come to it yet: a stand-in that comes to it waits there until
// Let, or the test's end.
func NewHold(t testing.TB, path string) Hold {
	t.Helper()
	h := Hold{shut: path, reached: path + ".reached"}
	if err := os.Remove(h.reached); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	WriteFile(t, h.shut, "")
	t.Cleanup(func() { _ = os.Remove(h.shut) })
	return h
}

// Path is where the hold is, for a stand-in's script to wait at with HoldSh.
func (h Hold) Path() string { return h.shut }

// HoldSh is a stand-in's wait at the hold whose path the shell word at gives ("$gate", or a
// placeholder textx.WriteScript fills in): it says it came, then waits while the hold is shut.
func HoldSh(at string) string {
	return ": >" + at + ".reached; while [ -e " + at + " ]; do sleep 0.02; done"
}

// Reached tells whether a stand-in came to the hold.
func (h Hold) Reached() bool { return Exists(h.reached) }

// WaitReached waits until a stand-in comes to the hold, failing the test after within.
func (h Hold) WaitReached(t testing.TB, within time.Duration) {
	t.Helper()
	if !Eventually(within, h.Reached) {
		t.Fatalf("nothing came to the hold %s within %s", filepath.Base(h.shut), within)
	}
}

// Let lets a stand-in at the hold, and any later one, go on.
func (h Hold) Let(t testing.TB) {
	t.Helper()
	if err := os.Remove(h.shut); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
}
