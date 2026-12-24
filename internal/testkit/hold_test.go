//go:build darwin || linux

package testkit

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// A stand-in at a shut hold is there and waits until it is let go, then goes on: by Let, or by the
// test binary that shut it ending. A hold shut again at the same path has nobody at it until a
// stand-in comes again; at an open hold a stand-in goes straight on, and says nothing came.
func TestHoldWaitsUntilLet(t *testing.T) {
	path := filepath.Join(t.TempDir(), "gate")
	binary := exec.Command("/bin/sleep", "60") // stands in for the test binary that shut the hold
	if err := binary.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = binary.Process.Kill(); _ = binary.Wait() })
	for _, c := range []struct {
		round  string
		binary bool         // the hold says binary's pid
		let    func(h Hold) // lets the stand-in at h go
	}{
		{round: "first", let: func(h Hold) { h.Let(t) }},
		{round: "shut again", let: func(h Hold) { h.Let(t) }},
		{round: "its test gone", binary: true, let: func(Hold) { _ = binary.Process.Kill(); _ = binary.Wait() }},
	} {
		h := NewHold(t, path)
		if c.binary {
			WriteFile(t, h.Path(), strconv.Itoa(binary.Process.Pid)+"\n")
		}
		if h.Reached() {
			t.Fatalf("%s: reached before any stand-in came", c.round)
		}
		done := holdStandIn(t, h)
		h.WaitReached(t, 10*time.Second)
		select {
		case err := <-done:
			t.Fatalf("%s: the stand-in went on before it was let go: %v", c.round, err)
		case <-time.After(200 * time.Millisecond):
		}
		c.let(h)
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("%s: the stand-in: %v", c.round, err)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: the stand-in did not go on once let go", c.round)
		}
	}

	h := HoldAt(t, filepath.Join(t.TempDir(), "open"))
	select {
	case err := <-holdStandIn(t, h):
		if err != nil {
			t.Errorf("open: the stand-in: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("open: the stand-in waited at an open hold")
	}
	if h.Reached() || Exists(h.Path()) {
		t.Errorf("open: reached %v, shut %v", h.Reached(), Exists(h.Path()))
	}
	if _, err := os.Stat(h.Path() + ".part"); err == nil {
		t.Error("open: a .part file was left")
	}
}

// holdStandIn starts a stand-in that waits at h, and tells when it ends.
func holdStandIn(t *testing.T, h Hold) <-chan error {
	t.Helper()
	sh := exec.Command("/bin/sh", "-c", HoldSh(`"$0"`), h.Path())
	if err := sh.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- sh.Wait() }()
	return done
}

// A call HoldCLI holds waits, logged, until let go; the stand-in's other calls go straight on.
func TestHoldCLIHoldsTheCall(t *testing.T) {
	dir := t.TempDir()
	script := filepath.Join(dir, "ticket")
	WriteFile(t, script, strings.NewReplacer("@DIR@", "'"+dir+"'", "@LOG@", "'"+filepath.Join(dir, "log")+"'").Replace(StandInCloseOut))
	let := HoldCLI(t, dir, "clean CO-1 --dry-run")
	call := func(args ...string) <-chan error {
		sh := exec.Command("/bin/sh", append([]string{script}, args...)...)
		if err := sh.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- sh.Wait() }()
		return done
	}
	select {
	case <-call("clean", "CO-2", "--dry-run"):
	case <-time.After(10 * time.Second):
		t.Fatal("a call not held waited")
	}
	done := call("clean", "CO-1", "--dry-run")
	select {
	case err := <-done:
		t.Fatalf("the held call went on before it was let go: %v", err)
	case <-time.After(200 * time.Millisecond):
	}
	let("clean CO-1 --dry-run")
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the held call did not go on once let go")
	}
}
