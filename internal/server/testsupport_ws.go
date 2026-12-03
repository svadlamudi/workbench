//go:build darwin || linux

package server

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// MaskedFrame is a client frame; a real client masks every frame.
func MaskedFrame(fin bool, op byte, payload []byte, masked bool) []byte {
	b0 := op
	if fin {
		b0 |= 0x80
	}
	out := []byte{b0}
	maskBit := byte(0)
	if masked {
		maskBit = 0x80
	}
	switch n := len(payload); {
	case n <= 125:
		out = append(out, maskBit|byte(n))
	case n <= 0xffff:
		out = append(out, maskBit|126, byte(n>>8), byte(n))
	default:
		out = append(out, maskBit|127)
		out = binary.BigEndian.AppendUint64(out, uint64(n))
	}
	p := append([]byte(nil), payload...)
	if masked {
		var key [4]byte
		_, _ = rand.Read(key[:])
		out = append(out, key[:]...)
		maskBytes(key, 0, p)
	}
	return append(out, p...)
}

func readWSFrame(t *testing.T, r io.Reader) testkit.WSFrame {
	t.Helper()
	var hdr bytes.Buffer
	h, err := readFrameHeader(io.TeeReader(r, &hdr))
	if err != nil {
		t.Fatalf("read frame header: %v", err)
	}
	p := make([]byte, h.length)
	if _, err := io.ReadFull(r, p); err != nil {
		t.Fatalf("read frame payload: %v", err)
	}
	return testkit.WSFrame{Fin: h.fin, Op: h.op, Masked: h.masked, Payload: p, HdrLen: hdr.Len()}
}

// WSPair returns a server-side WSConn and the client's raw socket over loopback TCP, whose
// buffers let the server write close frames without the test reading in lockstep.
func WSPair(t *testing.T, maxMessage int64) (*WSConn, net.Conn) {
	t.Helper()
	server, client := testkit.TCPConnPair(t)
	_ = client.SetDeadline(time.Now().Add(10 * time.Second))
	_ = server.SetDeadline(time.Now().Add(10 * time.Second))
	return NewWSConn(server, nil, maxMessage), client
}

func ExpectClose(t *testing.T, err error, client net.Conn, code int) {
	t.Helper()
	var ce *wsCloseError
	if !errors.As(err, &ce) || ce.Code != code {
		t.Fatalf("want wsCloseError %d, got %v", code, err)
	}
	f := readWSFrame(t, client)
	if f.Op != wsOpClose || len(f.Payload) < 2 || int(binary.BigEndian.Uint16(f.Payload)) != code {
		t.Fatalf("want close frame %d on the wire, got op=%x payload=%q", code, f.Op, f.Payload)
	}
}

// ---- a browser stand-in ----

// WSTestClient plays terminal.js: it masks its frames, collects binary output and acknowledges
// it, and echoes the server's close frame.
type WSTestClient struct {
	conn net.Conn
	br   *bufio.Reader
	wmu  sync.Mutex

	mu          sync.Mutex
	out         bytes.Buffer
	total       int64
	autoAck     bool
	closeCode   int
	closeReason string
	done        chan struct{}
}

func NewWSTestClient(conn net.Conn, br *bufio.Reader, autoAck bool) *WSTestClient {
	if br == nil {
		br = bufio.NewReader(conn)
	}
	c := &WSTestClient{conn: conn, br: br, autoAck: autoAck, done: make(chan struct{})}
	go c.readLoop()
	return c
}

// DialWSTest opens a WebSocket on the server at addr. It returns a nil client, and the response,
// when the server refuses the upgrade.
func DialWSTest(t *testing.T, addr, path string, header http.Header) (*WSTestClient, *http.Response) {
	t.Helper()
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("GET", "http://"+addr+path, nil)
	for k, v := range header {
		req.Header[k] = v
	}
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Sec-WebSocket-Version", "13")
	req.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	if err := req.Write(conn); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		conn.Close()
		return nil, resp
	}
	t.Cleanup(func() { conn.Close() })
	return NewWSTestClient(conn, br, true), resp
}

func (c *WSTestClient) readLoop() {
	defer close(c.done)
	for {
		h, err := readFrameHeader(c.br)
		if err != nil {
			return
		}
		p := make([]byte, h.length)
		if _, err := io.ReadFull(c.br, p); err != nil {
			return
		}
		switch h.op {
		case WSOpBinary:
			c.mu.Lock()
			c.total += int64(len(p))
			c.out.Write(p)
			ack := c.autoAck
			c.mu.Unlock()
			if ack {
				_ = c.Control(map[string]any{"type": "ack", "bytes": len(p)})
			}
		case wsOpClose:
			c.mu.Lock()
			if len(p) >= 2 {
				c.closeCode, c.closeReason = int(binary.BigEndian.Uint16(p)), string(p[2:])
			}
			c.mu.Unlock()
			_ = c.Send(wsOpClose, p[:min(len(p), 2)])
			return
		}
	}
}

func (c *WSTestClient) Send(op byte, p []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	_, err := c.conn.Write(MaskedFrame(true, op, p, true))
	return err
}

func (c *WSTestClient) Input(s string) error { return c.Send(WSOpBinary, []byte(s)) }

func (c *WSTestClient) Control(v any) error {
	b, _ := json.Marshal(v)
	return c.Send(WSOpText, b)
}

func (c *WSTestClient) Output() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.out.String()
}

func (c *WSTestClient) Received() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.total
}

func (c *WSTestClient) SetAutoAck(on bool) {
	c.mu.Lock()
	c.autoAck = on
	c.mu.Unlock()
}

func (c *WSTestClient) WaitOutput(t *testing.T, substr string, timeout time.Duration) {
	t.Helper()
	if !testkit.Eventually(timeout, func() bool { return strings.Contains(c.Output(), substr) }) {
		out := c.Output()
		t.Fatalf("timed out waiting for %q; output ends %q", substr, out[max(0, len(out)-400):])
	}
}

// WaitClosed waits for the server's close frame and returns its code and reason.
func (c *WSTestClient) WaitClosed(t *testing.T, timeout time.Duration) (int, string) {
	t.Helper()
	select {
	case <-c.done:
	case <-time.After(timeout):
		t.Fatal("the server did not close the WebSocket")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closeCode, c.closeReason
}

// CloseWS closes from the client side, like a page that goes away.
func (c *WSTestClient) CloseWS() {
	_ = c.Send(wsOpClose, binary.BigEndian.AppendUint16(nil, wsCloseGoingAway))
	select {
	case <-c.done:
	case <-time.After(3 * time.Second):
	}
	c.conn.Close()
}
