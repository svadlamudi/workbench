package testkit

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// Hold is a point a stand-in waits at until the test lets it go. It is files, not a FIFO: a FIFO's
// open is a rendezvous a signal can break on Darwin. The writer, interrupted, backs out and opens
// again; the reader, let through meanwhile, reads no data and goes on; the opened-again writer then
// waits for a reader for ever. A test binary takes signals all the time: SIGCHLD from its git and
// tmux runs, SIGURG for preemption. A file is made (renamed into place) and removed whole, so neither
// side can miss it.
//
// The hold's file says the test binary's pid: a stand-in held by a binary that died (a test timeout
// ends it without its cleanups) goes on rather than waiting for ever. Its <path>.reached says a
// stand-in came. A stand-in's script waits with HoldSh, or the same line written out.
type Hold struct{ shut, reached string }

// HoldAt is the hold at path, open: Shut shuts it. The test's end opens it, after the cleanups
// registered after HoldAt, so an env that stops its stand-ins in a later cleanup stops them held.
func HoldAt(t testing.TB, path string) Hold {
	h := Hold{shut: path, reached: path + ".reached"}
	t.Cleanup(func() { _ = os.Remove(h.shut) })
	return h
}

// NewHold is the hold at path, shut.
func NewHold(t testing.TB, path string) Hold {
	t.Helper()
	h := HoldAt(t, path)
	h.Shut(t)
	return h
}

// Shut shuts the hold, none come to it yet: a stand-in that comes to it from now on waits there until
// Let, the test's end, or its test binary's.
func (h Hold) Shut(t testing.TB) {
	t.Helper()
	if err := os.Remove(h.reached); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	part := h.shut + ".part"
	WriteFile(t, part, strconv.Itoa(os.Getpid())+"\n")
	if err := os.Rename(part, h.shut); err != nil {
		t.Fatal(err)
	}
}

// Path is where the hold is, for a stand-in's script to wait at with HoldSh.
func (h Hold) Path() string { return h.shut }

// HoldSh is a stand-in's wait at the hold whose path the shell word at gives ("$gate", or a
// placeholder textx.WriteScript fills in). At a shut hold it says it came, then waits while the hold
// is shut and the test binary that shut it runs; at an open one it goes straight on.
func HoldSh(at string) string {
	return `if { read -r hold_pid <` + at + `; } 2>/dev/null; then : >` + at + `.reached; while [ -e ` + at +
		` ] && kill -0 "$hold_pid" 2>/dev/null; do sleep 0.02; done; fi`
}

// Reached tells whether a stand-in came to the hold since it was shut.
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
		t.Error(err)
	}
}
