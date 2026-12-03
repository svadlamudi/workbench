//go:build darwin || linux

package terminal

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/server"
)

// The terminal WebSocket carries:
//   client -> server  binary: input bytes for the PTY
//   client -> server  text:   {"type":"resize","cols":N,"rows":N} | {"type":"ack","bytes":N} |
//                             {"type":"exit-copy-mode"}, done before the frames after it
//   server -> client  binary: PTY output, which may split a UTF-8 sequence (xterm.js copes)
//   server -> client  close:  1000 "terminal exited" once the program in the PTY ends; a failed
//                             write closes the connection without one

const (
	outputHighWater = 1 << 20   // stop reading the PTY when this much output is unacknowledged
	outputLowWater  = 256 << 10 // and resume once the client has caught up to this
	termExitWait    = 3 * time.Second
)

// outputGate is the flow control: the client acknowledges the output it has drawn, and the PTY
// is not read while it lags too far behind. A tmux client then drops output it cannot deliver
// and repaints instead, so a flood costs neither memory nor bandwidth.
type outputGate struct {
	mu      sync.Mutex
	cond    *sync.Cond
	unacked int64
	closed  bool
}

func newOutputGate() *outputGate {
	g := &outputGate{}
	g.cond = sync.NewCond(&g.mu)
	return g
}

// waitRoom blocks while the client is too far behind. It reports false once the gate is closed.
func (g *outputGate) waitRoom() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.unacked > outputHighWater {
		for g.unacked > outputLowWater && !g.closed {
			g.cond.Wait()
		}
	}
	return !g.closed
}

func (g *outputGate) sent(n int) {
	g.mu.Lock()
	g.unacked += int64(n)
	g.mu.Unlock()
}

func (g *outputGate) ack(n int64) {
	if n <= 0 {
		return
	}
	g.mu.Lock()
	g.unacked = max(0, g.unacked-n)
	g.mu.Unlock()
	g.cond.Broadcast()
}

func (g *outputGate) close() {
	g.mu.Lock()
	g.closed = true
	g.mu.Unlock()
	g.cond.Broadcast()
}

// termControl is a text message from the client.
type termControl struct {
	Type  string `json:"type"`
	Cols  int    `json:"cols"`
	Rows  int    `json:"rows"`
	Bytes int64  `json:"bytes"`
}

// ValidTermSize bounds the sizes clients may ask for; a hidden terminal measures 0x0.
func ValidTermSize(cols, rows int) bool {
	return cols >= 2 && cols <= 1000 && rows >= 2 && rows <= 1000
}

// bridgeTerminal runs cmd in a new PTY and connects it to ws until either side ends. When the
// client goes away, closing the master hangs up the program: a tmux client detaches, and its
// session keeps running. exitCopyMode, when set, serves the exit-copy-mode message; typed, when set,
// hears of each input frame the client typed (see typedInput).
func bridgeTerminal(ws *server.WSConn, cmd *exec.Cmd, cols, rows int, exitCopyMode, typed func(), log *slog.Logger) {
	master, err := startInPTY(cmd, cols, rows)
	if err != nil {
		log.Error("cannot start terminal", "error", err)
		ws.StartClose(server.WSCloseInternalError, "cannot start terminal", time.Second)
		ws.Close()
		return
	}
	log = log.With("pid", cmd.Process.Pid)
	log.Info("terminal attached", "cols", cols, "rows", rows)
	gate := newOutputGate()
	var wg sync.WaitGroup
	wg.Go(func() { pumpOutput(ws, master, gate) })
	writeFailed := false
	for {
		op, data, err := ws.ReadMessage()
		if err != nil {
			break
		}
		switch op {
		case server.WSOpBinary:
			if typed != nil && typedInput(data) {
				typed()
			}
			if _, err := master.Write(data); err != nil && !writeFailed {
				writeFailed = true
				log.Warn("terminal write failed", "error", err)
			}
		case server.WSOpText:
			var m termControl
			if json.Unmarshal(data, &m) != nil {
				continue
			}
			switch m.Type {
			case "resize":
				if ValidTermSize(m.Cols, m.Rows) {
					_ = setWinsize(master, m.Cols, m.Rows)
				}
			case "ack":
				gate.ack(m.Bytes)
			case "exit-copy-mode":
				if exitCopyMode != nil {
					exitCopyMode() // before the next frame: the keys that follow are for the program
				}
			}
		}
	}
	gate.close()
	master.Close()
	ws.Close()
	reapTerminal(cmd)
	wg.Wait()
	log.Info("terminal detached", "state", cmd.ProcessState.String())
}

// typedInput reports whether an input frame holds something typed. xterm.js sends tmux the mouse's
// moves, clicks and wheel turns (mouse on), the terminal gaining and losing the focus (focus-events
// on) and the answers to the queries tmux sends an attaching client as input too: a frame of such
// reports alone is not typing.
func typedInput(data []byte) bool {
	for len(data) > 0 {
		n := reportLen(data)
		if n == 0 {
			return true
		}
		data = data[n:]
	}
	return false
}

// reportLen is the length of the report data starts with, 0 for none. A mouse or focus report:
// ESC [ I or ESC [ O, an SGR mouse report ESC [ < b;x;y M (m on release), or an X10 one, ESC [ M and
// three bytes. An answer to a query, which no key sends: DA1 ESC [ ? … c, DA2 ESC [ > … c, DECRQM
// ESC [ ? … $ y (ESC [ … $ y for an ANSI mode), a DCS string ESC P … ESC \ such as XTVERSION, or a
// colour, OSC 4, 10, 11 or 12, ended by ESC \ or BEL. A cursor position report, ESC [ r;c R, is not
// one: xterm.js sends Ctrl+F3 as ESC [ 1;5 R.
func reportLen(data []byte) int {
	switch {
	case bytes.HasPrefix(data, []byte("\x1b[I")), bytes.HasPrefix(data, []byte("\x1b[O")):
		return 3
	case bytes.HasPrefix(data, []byte("\x1b[<")):
		for i := 3; i < len(data); i++ {
			switch c := data[i]; {
			case c == 'M' || c == 'm':
				return i + 1
			case c != ';' && (c < '0' || c > '9'):
				return 0
			}
		}
	case bytes.HasPrefix(data, []byte("\x1b[M")) && len(data) >= 6:
		return 6
	case bytes.HasPrefix(data, []byte("\x1b[")):
		return csiReplyLen(data)
	case bytes.HasPrefix(data, []byte("\x1bP")):
		return stringLen(data, false)
	case bytes.HasPrefix(data, []byte("\x1b]4;")), bytes.HasPrefix(data, []byte("\x1b]10;")),
		bytes.HasPrefix(data, []byte("\x1b]11;")), bytes.HasPrefix(data, []byte("\x1b]12;")):
		return stringLen(data, true)
	}
	return 0
}

// csiReplyLen is the length of the DA1, DA2 or DECRQM answer data starts with, 0 for none: after
// ESC [, ? or >, parameters (digits and ;) and c, or ? or nothing, parameters and $ y.
func csiReplyLen(data []byte) int {
	i, prefix := 2, byte(0)
	if len(data) > 2 && (data[2] == '?' || data[2] == '>') {
		i, prefix = 3, data[2]
	}
	params := i
	for i < len(data) && (data[i] == ';' || data[i] >= '0' && data[i] <= '9') {
		i++
	}
	switch rest := data[i:]; {
	case i == params:
	case prefix != 0 && bytes.HasPrefix(rest, []byte("c")):
		return i + 1
	case prefix != '>' && bytes.HasPrefix(rest, []byte("$y")):
		return i + 2
	}
	return 0
}

// stringLen is the length of the control string data starts with, 0 for none: its two-byte
// introducer, printable ASCII, and ESC \ (ST) or, where bel, BEL.
func stringLen(data []byte, bel bool) int {
	for i := 2; i < len(data); i++ {
		switch c := data[i]; {
		case c == 0x07 && bel:
			return i + 1
		case c == 0x1b && bytes.HasPrefix(data[i+1:], []byte("\\")):
			return i + 2
		case c < 0x20 || c > 0x7e:
			return 0
		}
	}
	return 0
}

// pumpOutput copies the PTY's output to the client, holding back while it lags, and closes the
// WebSocket with 1000 "terminal exited" once the program ends. A write that fails, such as one to
// a frozen tab that timed out, may have sent part of a frame, so it closes the connection: the
// read loop then ends the bridge and the page reconnects.
func pumpOutput(ws *server.WSConn, master *os.File, gate *outputGate) {
	buf := make([]byte, 32<<10)
	for gate.waitRoom() {
		n, err := master.Read(buf)
		if n > 0 {
			if ws.WriteBinary(buf[:n]) != nil {
				_ = ws.Close()
				return
			}
			gate.sent(n)
		}
		switch {
		case err == nil:
		case ptyExited(err):
			ws.StartClose(server.WSCloseNormal, "terminal exited", 2*time.Second)
			return
		case errors.Is(err, os.ErrClosed): // the client went away first
			return
		default:
			ws.StartClose(server.WSCloseInternalError, "terminal read failed", 2*time.Second)
			return
		}
	}
}

// reapTerminal waits for the program to exit after its PTY was closed, and kills it if it
// ignored the hangup.
func reapTerminal(cmd *exec.Cmd) {
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(termExitWait):
		_ = cmd.Process.Kill()
		<-done
	}
}
