//go:build darwin || linux

package terminal

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

// readMaster reads the master until want appears, failing the test after timeout.
func readMaster(t *testing.T, master *os.File, want string, timeout time.Duration) string {
	t.Helper()
	var buf bytes.Buffer
	deadline := time.Now().Add(timeout)
	chunk := make([]byte, 4096)
	for !strings.Contains(buf.String(), want) {
		if err := master.SetReadDeadline(deadline); err != nil {
			t.Fatalf("SetReadDeadline: %v", err)
		}
		n, err := master.Read(chunk)
		buf.Write(chunk[:n])
		if err != nil {
			t.Fatalf("waiting for %q: %v; got %q", want, err, buf.String())
		}
	}
	return buf.String()
}

func getWinsize(master *os.File) (cols, rows int, err error) {
	var ws winsize
	if err := ioctl(master, syscall.TIOCGWINSZ, unsafe.Pointer(&ws)); err != nil {
		return 0, 0, err
	}
	return int(ws.Cols), int(ws.Rows), nil
}

func TestPTYSizeResizeAndIO(t *testing.T) {
	cmd := exec.Command("/bin/sh", "-c", `trap 'echo WINCH $(stty size)' WINCH; echo START $(stty size) $(tty); while read line; do echo "GOT:$line"; done`)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color"}
	master, err := startInPTY(cmd, 100, 30)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { master.Close(); _ = cmd.Wait() }()
	if out := readMaster(t, master, "/dev/", 5*time.Second); !strings.Contains(out, "START 30 100 /dev/") {
		t.Fatalf("initial size or controlling tty missing: %q", out)
	}
	if err := setWinsize(master, 132, 43); err != nil {
		t.Fatal(err)
	}
	if cols, rows, err := getWinsize(master); err != nil || cols != 132 || rows != 43 {
		t.Fatalf("TIOCGWINSZ = %dx%d, %v", cols, rows, err)
	}
	if _, err := master.Write([]byte("ping\n")); err != nil { // wakes the read loop so the trap runs
		t.Fatal(err)
	}
	readMaster(t, master, "WINCH 43 132", 5*time.Second)
	for _, size := range [][2]int{{0, 24}, {80, 0}, {70000, 24}} {
		if err := setWinsize(master, size[0], size[1]); err == nil {
			t.Errorf("setWinsize(%d, %d) succeeded", size[0], size[1])
		}
	}
}

func TestPTYMasterIsPollable(t *testing.T) {
	cmd := exec.Command("/bin/sleep", "30")
	master, err := startInPTY(cmd, 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	if err := master.SetReadDeadline(time.Now().Add(50 * time.Millisecond)); err != nil {
		t.Fatalf("no deadline support, so the master is not in the poller: %v", err)
	}
	if _, err := master.Read(make([]byte, 10)); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("want a deadline error, got %v", err)
	}
	_ = master.SetReadDeadline(time.Time{})
	done := make(chan error, 1)
	go func() {
		_, err := master.Read(make([]byte, 10))
		done <- err
	}()
	time.Sleep(50 * time.Millisecond)
	master.Close()
	select {
	case err := <-done:
		if !errors.Is(err, os.ErrClosed) {
			t.Fatalf("pending Read after Close: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Close did not interrupt a pending Read")
	}
}

// Once the child exits, the master reads its last output, then an error ptyExited recognizes:
// EOF on darwin, EIO on linux.
func TestPTYChildExit(t *testing.T) {
	for range 10 {
		cmd := exec.Command("/bin/sh", "-c", "printf bye; exit 3")
		master, err := startInPTY(cmd, 80, 24)
		if err != nil {
			t.Fatal(err)
		}
		var got bytes.Buffer
		buf := make([]byte, 64)
		for {
			n, err := master.Read(buf)
			got.Write(buf[:n])
			if err != nil {
				if !ptyExited(err) {
					t.Fatalf("read error %v (%T) is not an exit", err, err)
				}
				break
			}
		}
		master.Close()
		var exit *exec.ExitError
		if err := cmd.Wait(); !errors.As(err, &exit) || exit.ExitCode() != 3 {
			t.Fatalf("Wait = %v, want exit status 3", err)
		}
		if got.String() != "bye" {
			t.Fatalf("output %q, want bye", got.String())
		}
	}
}

func TestPTYStartFailureClosesTheMaster(t *testing.T) {
	if _, err := startInPTY(exec.Command("/nonexistent/program"), 80, 24); err == nil {
		t.Fatal("started a missing program")
	}
}

func TestPTYExited(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want bool
	}{
		{io.EOF, true},
		{fmt.Errorf("wrapped: %w", io.EOF), true},
		{&os.PathError{Op: "read", Path: "/dev/ptmx", Err: syscall.EIO}, true},
		{&os.PathError{Op: "read", Path: "/dev/ptmx", Err: os.ErrClosed}, false},
		{os.ErrDeadlineExceeded, false},
		{errors.New("other"), false},
	} {
		if got := ptyExited(tc.err); got != tc.want {
			t.Errorf("ptyExited(%v) = %v, want %v", tc.err, got, tc.want)
		}
	}
}
