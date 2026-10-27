//go:build darwin || linux

package main

import (
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// bridged runs cmd behind bridgeTerminal on one end of a loopback connection and returns the
// browser stand-in on the other end, and a channel that closes when the bridge returns.
func bridged(t *testing.T, cmd *exec.Cmd, autoAck bool) (*wsTestClient, <-chan struct{}) {
	t.Helper()
	return bridgedWith(t, cmd, autoAck, nil, nil)
}

// bridgedWith is bridged with an exit-copy-mode hook and one hearing of typed input.
func bridgedWith(t *testing.T, cmd *exec.Cmd, autoAck bool, exitCopyMode, typed func()) (*wsTestClient, <-chan struct{}) {
	t.Helper()
	server, client := tcpConnPair(t)
	done := make(chan struct{})
	go func() {
		defer close(done)
		bridgeTerminal(newWSConn(server, nil, maxTermInput), cmd, 80, 24, exitCopyMode, typed, slog.New(slog.DiscardHandler))
	}()
	t.Cleanup(func() {
		client.Close()
		waitDone(t, done)
	})
	return newWSTestClient(client, nil, autoAck), done
}

func waitDone(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the bridge did not return")
	}
}

func shellCmd(script string) *exec.Cmd {
	cmd := exec.Command("/bin/sh", "-c", script)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color"}
	return cmd
}

func TestBridgeInputOutputAndExit(t *testing.T) {
	c, done := bridged(t, shellCmd(`IFS= read -r line; echo "got:$line"`), true)
	_ = c.input("hello ünï\r")
	c.waitOutput(t, "got:hello ünï", 5*time.Second)
	if code, reason := c.waitClosed(t, 5*time.Second); code != wsCloseNormal || reason != "terminal exited" {
		t.Fatalf("close %d %q, want 1000 \"terminal exited\"", code, reason)
	}
	waitDone(t, done)
}

// Control messages apply in order with the input: the shell prints the size it has whenever a
// line arrives. Sizes out of bounds and other junk are ignored.
func TestBridgeResizeAndBadControlMessages(t *testing.T) {
	c, _ := bridged(t, shellCmd(`stty -echo; echo ready; while IFS= read -r l; do echo "size $(stty size)"; done`), true)
	c.waitOutput(t, "ready", 5*time.Second)
	_ = c.input("\r")
	c.waitOutput(t, "size 24 80", 5*time.Second)

	_ = c.send(wsOpText, []byte("not json"))
	for _, m := range []map[string]any{
		{"type": "resize", "cols": 0, "rows": 0}, {"type": "resize", "cols": 5000, "rows": 10},
		{"type": "resize", "cols": 1, "rows": 1}, {"type": "bogus"}, {"type": "ack", "bytes": -5},
	} {
		_ = c.control(m)
	}
	_ = c.input("\r")
	if !eventually(5*time.Second, func() bool { return strings.Count(c.output(), "size 24 80") == 2 }) {
		t.Fatalf("size changed by bad control messages: %q", c.output())
	}

	_ = c.control(map[string]any{"type": "resize", "cols": 100, "rows": 30})
	_ = c.input("\r")
	c.waitOutput(t, "size 30 100", 5*time.Second)
}

// When the client goes away, closing the master hangs up the program.
func TestBridgeClientCloseHangsUpTheProgram(t *testing.T) {
	cmd := shellCmd(`echo ready; exec sleep 300`)
	c, done := bridged(t, cmd, true)
	c.waitOutput(t, "ready", 5*time.Second)
	c.closeWS()
	waitDone(t, done)
	if ws, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); !ok || ws.Signal() != syscall.SIGHUP {
		t.Fatalf("program ended with %v, want SIGHUP", cmd.ProcessState)
	}
}

func TestBridgeStartFailure(t *testing.T) {
	c, done := bridged(t, exec.Command("/nonexistent/program"), true)
	if code, reason := c.waitClosed(t, 5*time.Second); code != wsCloseInternalError || reason != "cannot start terminal" {
		t.Fatalf("close %d %q", code, reason)
	}
	waitDone(t, done)
}

// Without acknowledgements the PTY is read up to the high-water mark (plus one read) and no
// further; acknowledging resumes it and every byte arrives.
func TestBridgeFlowControl(t *testing.T) {
	const flood = 3_000_000
	c, _ := bridged(t, shellCmd(`head -c 3000000 /dev/zero | tr '\0' x; echo; echo FLOOD-DONE; exec sleep 300`), false)
	if !eventually(10*time.Second, func() bool { return c.received() >= outputHighWater }) {
		t.Fatalf("received %d bytes, want the high-water mark %d", c.received(), outputHighWater)
	}
	var stalled int64
	if !eventually(5*time.Second, func() bool {
		before := c.received()
		time.Sleep(300 * time.Millisecond)
		stalled = c.received()
		return stalled == before
	}) {
		t.Fatal("output never stalled without acknowledgements")
	}
	if limit := int64(outputHighWater + 32<<10); stalled > limit {
		t.Fatalf("received %d unacknowledged bytes, over %d", stalled, limit)
	}
	c.setAutoAck(true)
	_ = c.control(map[string]any{"type": "ack", "bytes": stalled})
	c.waitOutput(t, "FLOOD-DONE", 30*time.Second)
	if got := c.received(); got < flood {
		t.Fatalf("received %d bytes of %d", got, flood)
	}
}

// A client that stops reading, such as a frozen tab, makes a write time out, which may leave half
// a frame on the wire. The bridge then closes the connection, so the page sees it end and
// reconnects, instead of keeping it open with no output ever again.
func TestBridgeWriteTimeoutClosesTheConnection(t *testing.T) {
	server, client := tcpConnPair(t)
	// Small socket buffers make the writes block well before the flow control's high-water mark.
	_ = server.(*net.TCPConn).SetWriteBuffer(32 << 10)
	_ = client.(*net.TCPConn).SetReadBuffer(32 << 10)
	ws := newWSConn(server, nil, maxTermInput)
	ws.writeWait = 300 * time.Millisecond
	done := make(chan struct{})
	go func() {
		defer close(done)
		bridgeTerminal(ws, shellCmd(`head -c 3000000 /dev/zero | tr '\0' x; exec sleep 300`), 80, 24, nil, nil, slog.New(slog.DiscardHandler))
	}()
	t.Cleanup(func() {
		client.Close()
		waitDone(t, done)
	})
	time.Sleep(ws.writeWait + time.Second) // the tab is frozen: nothing is read
	_ = client.SetReadDeadline(time.Now().Add(10 * time.Second))
	n, err := io.Copy(io.Discard, client) // the tab thaws and reads what arrived
	if err != nil {
		t.Fatalf("after a write timed out the connection stayed open: read %d bytes, then %v", n, err)
	}
	waitDone(t, done)
}

// exit-copy-mode is served before the frames after it, so the keys typed after it reach the
// program once tmux has left copy mode.
func TestBridgeExitCopyModeComesFirst(t *testing.T) {
	log := filepath.Join(t.TempDir(), "log")
	note := func(s string) {
		f, err := os.OpenFile(log, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err == nil {
			_, _ = f.WriteString(s)
			_ = f.Close()
		}
	}
	cmd := exec.Command("/bin/sh", "-c", `stty -echo; echo ready; IFS= read -r l; printf 'input %s;' "$l" >> "$0"; echo done; exec sleep 300`, log)
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	c, _ := bridgedWith(t, cmd, true, func() {
		time.Sleep(200 * time.Millisecond) // the input would overtake a hook run beside the frames
		note("exit;")
	}, nil)
	c.waitOutput(t, "ready", 5*time.Second)
	_ = c.control(map[string]any{"type": "exit-copy-mode"})
	_ = c.input("hi\r")
	c.waitOutput(t, "done", 5*time.Second)
	if data, _ := os.ReadFile(log); string(data) != "exit;input hi;" {
		t.Fatalf("got %q, want the copy-mode exit before the input", data)
	}
}

// xtermAttachReplies are the frames the page sent right after attaching to a session, as a probe
// recorded them: its terminal's answers to the queries tmux sends an attaching client (DA1, DA2,
// XTVERSION, DECRQM of mode 2026, the foreground and background colours), then four focus-outs.
var xtermAttachReplies = []string{"\x1b[?1;2c", "\x1b[>0;276;0c", "\x1bP>|xterm.js(6.0.0)\x1b\\", "\x1b[?2026;2$y",
	"\x1b]10;rgb:eeee/ffff/ffff\x1b\\", "\x1b]11;rgb:2121/2121/2121\x1b\\", "\x1b[O", "\x1b[O", "\x1b[O", "\x1b[O"}

// The typed hook hears of keys, but not of the mouse's reports, the focus moving or the answers to
// tmux's queries, which xterm.js sends as input too; it runs before the frame reaches the program.
func TestBridgeHearsTypedInput(t *testing.T) {
	var mu sync.Mutex
	heard := 0
	cmd := shellCmd(`stty -echo; echo ready; IFS= read -r l; echo "got:$l"; exec sleep 300`)
	c, _ := bridgedWith(t, cmd, true, nil, func() { mu.Lock(); heard++; mu.Unlock() })
	c.waitOutput(t, "ready", 5*time.Second)
	for _, reply := range xtermAttachReplies {
		_ = c.input(reply)
	}
	_ = c.input(strings.Join(xtermAttachReplies, ""))
	_ = c.input("\x1b[<64;10;5M\x1b[<64;10;5M")
	_ = c.input("\x1b[I")
	_ = c.input("hi\r")
	c.waitOutput(t, "hi", 5*time.Second)
	mu.Lock()
	defer mu.Unlock()
	if heard != 1 {
		t.Fatalf("heard of %d typed frames, want 1", heard)
	}
}

func TestTypedInput(t *testing.T) {
	for in, want := range map[string]bool{
		"a": true, "\r": true, "\x1b[A": true, "hello ünï": true,
		"\x1b[<0;10;5M": false, "\x1b[<0;10;5m": false, "\x1b[<64;3;4M\x1b[<65;3;4M": false, "\x1b[I": false, "\x1b[O": false,
		"\x1b[M !!": false, "": false,
		"\x1b[<0;10;5Mx": true, "\x1b[<0;1": true, "\x1b[<0;a;5M": true, "\x1b[M !": true,
		// answers to queries: DA1, DA2, XTVERSION and other DCS strings, DECRQM of a private and an ANSI mode, and
		// colours (OSC 4, 10, 11 and 12) ended by ST or BEL; an attach's all in one frame, and with a key before or after
		"\x1b[?1;2c": false, "\x1b[?6c": false, "\x1b[>0;276;0c": false, "\x1b[>85;95;0c": false, "\x1b[>83;40003;0c": false,
		"\x1bP>|xterm.js(6.0.0)\x1b\\": false, "\x1bP1$r0m\x1b\\": false, "\x1bP0$r\x1b\\": false, "\x1b[?2026;2$y": false, "\x1b[4;2$y": false,
		"\x1b]10;rgb:eeee/ffff/ffff\x1b\\": false, "\x1b]11;rgb:2121/2121/2121\x1b\\": false, "\x1b]11;rgb:2121/2121/2121\x07": false,
		"\x1b]12;rgb:ffff/ffff/ffff\x1b\\": false, "\x1b]4;1;rgb:cdcd/3131/3131\x1b\\": false, strings.Join(xtermAttachReplies, ""): false,
		"\x1b[?1;2ca": true, "a\x1b[?1;2c": true, "\x1b]11;rgb:2121/2121/2121\x1b\\\r": true, "\x1bP>|xterm.js(6.0.0)\x1b\\\x1b[A": true,
		// unfinished answers, and sequences no answer to tmux's queries looks like, a cursor position report among them
		"\x1b[?1;2": true, "\x1b[?c": true, "\x1b[1;2c": true, "\x1b[>0;276;0$y": true, "\x1bP>|xterm.js(6.0.0)": true,
		"\x1bP>|xterm.js(6.0.0)\x07": true, "\x1b]11;rgb:2121/2121/2121": true, "\x1b]11;rgb:2121\x1bx": true, "\x1b]11;rgb:21\r21\x07": true,
		"\x1b]2;title\x07": true, "\x1b]104;\x1b\\": true, "\x1b[12;40R": true, "\x1b[?12;40R": true,
		// keys as xterm.js sends them: arrows, Home, F1, F3, Ctrl+F3 (shaped like a cursor position report), F5, F12, Alt
		// with a letter, P, [, ] or \, Esc, Shift+Tab, Shift+Enter, and a bracketed paste
		"\x1bOA": true, "\x1b[1;2A": true, "\x1b[H": true, "\x1bOH": true, "\x1b[1;5H": true, "\x1bOP": true, "\x1bOR": true,
		"\x1b[1;5R": true, "\x1b[15~": true, "\x1b[15;2~": true, "\x1b[24~": true, "\x1bx": true, "\x1bP": true, "\x1b[": true,
		"\x1b]": true, "\x1b\\": true, "\x1b": true, "\x1b[Z": true, "\x1b\r": true, "\x1b[200~pasted\x1b[201~": true,
	} {
		if got := typedInput([]byte(in)); got != want {
			t.Errorf("typedInput(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestOutputGate(t *testing.T) {
	g := newOutputGate()
	g.sent(outputHighWater)
	if !g.waitRoom() {
		t.Fatal("waitRoom refused at the high-water mark")
	}
	g.sent(1)
	resumed := make(chan int64)
	go func() {
		g.waitRoom()
		g.mu.Lock()
		resumed <- g.unacked
		g.mu.Unlock()
	}()
	g.ack(outputHighWater - outputLowWater - 1) // still above the low-water mark
	g.ack(-100)                                 // ignored
	g.ack(2)
	if left := <-resumed; left > outputLowWater {
		t.Fatalf("resumed with %d bytes unacknowledged, want at most %d", left, outputLowWater)
	}

	g.sent(outputHighWater + 1)
	closed := make(chan bool)
	go func() { closed <- g.waitRoom() }()
	g.close()
	if <-closed {
		t.Fatal("waitRoom reported room after close")
	}
}
