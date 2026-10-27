//go:build darwin || linux

package main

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
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// maskedFrame is a client frame; a real client masks every frame.
func maskedFrame(fin bool, op byte, payload []byte, masked bool) []byte {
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

type wsFrame struct {
	fin     bool
	op      byte
	masked  bool
	payload []byte
	hdrLen  int
}

func readWSFrame(t *testing.T, r io.Reader) wsFrame {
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
	return wsFrame{fin: h.fin, op: h.op, masked: h.masked, payload: p, hdrLen: hdr.Len()}
}

// wsPair returns a server-side wsConn and the client's raw socket over loopback TCP, whose
// buffers let the server write close frames without the test reading in lockstep.
func wsPair(t *testing.T, maxMessage int64) (*wsConn, net.Conn) {
	t.Helper()
	server, client := tcpConnPair(t)
	_ = client.SetDeadline(time.Now().Add(10 * time.Second))
	_ = server.SetDeadline(time.Now().Add(10 * time.Second))
	return newWSConn(server, nil, maxMessage), client
}

func tcpConnPair(t *testing.T) (server, client net.Conn) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	accepted := make(chan net.Conn, 1)
	go func() {
		c, _ := ln.Accept()
		accepted <- c
	}()
	client, err = net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	server = <-accepted
	t.Cleanup(func() { client.Close(); server.Close() })
	return server, client
}

func expectClose(t *testing.T, err error, client net.Conn, code int) {
	t.Helper()
	var ce *wsCloseError
	if !errors.As(err, &ce) || ce.Code != code {
		t.Fatalf("want wsCloseError %d, got %v", code, err)
	}
	f := readWSFrame(t, client)
	if f.op != wsOpClose || len(f.payload) < 2 || int(binary.BigEndian.Uint16(f.payload)) != code {
		t.Fatalf("want close frame %d on the wire, got op=%x payload=%q", code, f.op, f.payload)
	}
}

// eventually polls cond until it holds or timeout passes.
func eventually(timeout time.Duration, cond func() bool) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return cond()
}

// ---- a browser stand-in ----

// wsTestClient plays terminal.js: it masks its frames, collects binary output and acknowledges
// it, and echoes the server's close frame.
type wsTestClient struct {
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

func newWSTestClient(conn net.Conn, br *bufio.Reader, autoAck bool) *wsTestClient {
	if br == nil {
		br = bufio.NewReader(conn)
	}
	c := &wsTestClient{conn: conn, br: br, autoAck: autoAck, done: make(chan struct{})}
	go c.readLoop()
	return c
}

// dialWSTest opens a WebSocket on the server at addr. It returns a nil client, and the response,
// when the server refuses the upgrade.
func dialWSTest(t *testing.T, addr, path string, header http.Header) (*wsTestClient, *http.Response) {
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
	return newWSTestClient(conn, br, true), resp
}

func (c *wsTestClient) readLoop() {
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
		case wsOpBinary:
			c.mu.Lock()
			c.total += int64(len(p))
			c.out.Write(p)
			ack := c.autoAck
			c.mu.Unlock()
			if ack {
				_ = c.control(map[string]any{"type": "ack", "bytes": len(p)})
			}
		case wsOpClose:
			c.mu.Lock()
			if len(p) >= 2 {
				c.closeCode, c.closeReason = int(binary.BigEndian.Uint16(p)), string(p[2:])
			}
			c.mu.Unlock()
			_ = c.send(wsOpClose, p[:min(len(p), 2)])
			return
		}
	}
}

func (c *wsTestClient) send(op byte, p []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	_, err := c.conn.Write(maskedFrame(true, op, p, true))
	return err
}

func (c *wsTestClient) input(s string) error { return c.send(wsOpBinary, []byte(s)) }

func (c *wsTestClient) control(v any) error {
	b, _ := json.Marshal(v)
	return c.send(wsOpText, b)
}

func (c *wsTestClient) output() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.out.String()
}

func (c *wsTestClient) received() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.total
}

func (c *wsTestClient) setAutoAck(on bool) {
	c.mu.Lock()
	c.autoAck = on
	c.mu.Unlock()
}

func (c *wsTestClient) waitOutput(t *testing.T, substr string, timeout time.Duration) {
	t.Helper()
	if !eventually(timeout, func() bool { return strings.Contains(c.output(), substr) }) {
		out := c.output()
		t.Fatalf("timed out waiting for %q; output ends %q", substr, out[max(0, len(out)-400):])
	}
}

// waitClosed waits for the server's close frame and returns its code and reason.
func (c *wsTestClient) waitClosed(t *testing.T, timeout time.Duration) (int, string) {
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

// closeWS closes from the client side, like a page that goes away.
func (c *wsTestClient) closeWS() {
	_ = c.send(wsOpClose, binary.BigEndian.AppendUint16(nil, wsCloseGoingAway))
	select {
	case <-c.done:
	case <-time.After(3 * time.Second):
	}
	c.conn.Close()
}

// ---- handshake ----

func TestWSAcceptKeyRFCExample(t *testing.T) {
	if got := wsAcceptKey("dGhlIHNhbXBsZSBub25jZQ=="); got != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Fatalf("got %s", got)
	}
}

func TestWSHandshakeValidationAndOrigin(t *testing.T) {
	allow := func(r *http.Request) bool { return r.Header.Get("Origin") == "http://127.0.0.1:7878" }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c, err := wsUpgrade(w, r, allow, 1<<20); err == nil {
			c.close()
		}
	}))
	defer srv.Close()
	good := func() http.Header {
		return http.Header{
			"Connection":            {"keep-alive, Upgrade"},
			"Upgrade":               {"websocket"},
			"Sec-Websocket-Version": {"13"},
			"Sec-Websocket-Key":     {"dGhlIHNhbXBsZSBub25jZQ=="},
			"Origin":                {"http://127.0.0.1:7878"},
		}
	}
	for _, tc := range []struct {
		name   string
		method string
		mutate func(http.Header)
		status int
	}{
		{"ok", "GET", func(http.Header) {}, http.StatusSwitchingProtocols},
		{"post", "POST", func(http.Header) {}, http.StatusMethodNotAllowed},
		{"no upgrade", "GET", func(h http.Header) { h.Del("Upgrade") }, http.StatusBadRequest},
		{"version 8", "GET", func(h http.Header) { h.Set("Sec-Websocket-Version", "8") }, http.StatusUpgradeRequired},
		{"short key", "GET", func(h http.Header) { h.Set("Sec-Websocket-Key", "c2hvcnQ=") }, http.StatusBadRequest},
		{"evil origin", "GET", func(h http.Header) { h.Set("Origin", "http://evil.example") }, http.StatusForbidden},
		{"no origin", "GET", func(h http.Header) { h.Del("Origin") }, http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn, err := net.Dial("tcp", srv.Listener.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			req, _ := http.NewRequest(tc.method, srv.URL+"/ws", nil)
			req.Header = good()
			tc.mutate(req.Header)
			_ = req.Write(conn)
			resp, err := http.ReadResponse(bufio.NewReader(conn), req)
			if err != nil {
				t.Fatal(err)
			}
			if resp.StatusCode != tc.status {
				t.Fatalf("status %d, want %d", resp.StatusCode, tc.status)
			}
			if tc.status == http.StatusSwitchingProtocols && resp.Header.Get("Sec-Websocket-Accept") != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
				t.Fatalf("accept header %q", resp.Header.Get("Sec-Websocket-Accept"))
			}
		})
	}
}

func TestWSFramePipelinedWithHandshakeIsNotLost(t *testing.T) {
	got := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := wsUpgrade(w, r, func(*http.Request) bool { return true }, 1<<20)
		if err != nil {
			got <- err.Error()
			return
		}
		defer c.close()
		_, data, err := c.readMessage()
		if err != nil {
			got <- err.Error()
			return
		}
		got <- string(data)
	}))
	defer srv.Close()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	var buf bytes.Buffer
	buf.WriteString("GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nOrigin: http://x\r\n\r\n")
	buf.Write(maskedFrame(true, wsOpText, []byte("early"), true))
	_, _ = conn.Write(buf.Bytes()) // the handshake and the first frame in one segment
	select {
	case s := <-got:
		if s != "early" {
			t.Fatalf("got %q", s)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timeout")
	}
}

// ---- reading client frames ----

func TestWSReadRFCMaskedHello(t *testing.T) {
	c, client := wsPair(t, 1<<20)
	_, _ = client.Write([]byte{0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58}) // RFC 6455 5.7
	op, data, err := c.readMessage()
	if err != nil || op != wsOpText || string(data) != "Hello" {
		t.Fatalf("op=%x data=%q err=%v", op, data, err)
	}
}

func TestWSReadFragmentedWithInterleavedPing(t *testing.T) {
	c, client := wsPair(t, 1<<20)
	_, _ = client.Write(maskedFrame(false, wsOpText, []byte("Hel"), true))
	_, _ = client.Write(maskedFrame(true, wsOpPing, []byte("hb"), true))
	_, _ = client.Write(maskedFrame(true, wsOpContinuation, []byte("lo"), true))
	op, data, err := c.readMessage()
	if err != nil || op != wsOpText || string(data) != "Hello" {
		t.Fatalf("op=%x data=%q err=%v", op, data, err)
	}
	if f := readWSFrame(t, client); f.op != wsOpPong || string(f.payload) != "hb" || f.masked {
		t.Fatalf("want an unmasked pong 'hb', got %+v", f)
	}
}

func TestWSReadExtendedLengths(t *testing.T) {
	for _, n := range []int{125, 126, 300, 65535, 65536, 70000} {
		c, client := wsPair(t, 1<<20)
		payload := bytes.Repeat([]byte{0xAB}, n)
		go func() { _, _ = client.Write(maskedFrame(true, wsOpBinary, payload, true)) }()
		op, data, err := c.readMessage()
		if err != nil || op != wsOpBinary || !bytes.Equal(data, payload) {
			t.Fatalf("n=%d op=%x len=%d err=%v", n, op, len(data), err)
		}
	}
}

// A paste arrives as one message; the terminal accepts up to maxTermInput.
func TestWSReadMessageLimit(t *testing.T) {
	c, client := wsPair(t, maxTermInput)
	paste := bytes.Repeat([]byte("x"), maxTermInput)
	go func() { _, _ = client.Write(maskedFrame(true, wsOpBinary, paste, true)) }()
	if _, data, err := c.readMessage(); err != nil || len(data) != maxTermInput {
		t.Fatalf("len=%d err=%v", len(data), err)
	}
	go func() { _, _ = client.Write(maskedFrame(true, wsOpBinary, append(paste, 'x'), true)) }()
	_, _, err := c.readMessage()
	expectClose(t, err, client, wsCloseMessageTooBig)
}

func TestWSReadProtocolViolations(t *testing.T) {
	withRSV1 := maskedFrame(true, wsOpText, []byte("x"), true)
	withRSV1[0] |= 0x40
	for _, tc := range []struct {
		name  string
		wire  []byte
		code  int
		limit int64
	}{
		{"unmasked", maskedFrame(true, wsOpText, []byte("x"), false), wsCloseProtocolError, 1 << 20},
		{"rsv1 without extension", withRSV1, wsCloseProtocolError, 1 << 20},
		{"reserved opcode", maskedFrame(true, 0x3, nil, true), wsCloseProtocolError, 1 << 20},
		{"fragmented ping", maskedFrame(false, wsOpPing, nil, true), wsCloseProtocolError, 1 << 20},
		{"long ping", maskedFrame(true, wsOpPing, make([]byte, 126), true), wsCloseProtocolError, 1 << 20},
		{"orphan continuation", maskedFrame(true, wsOpContinuation, []byte("x"), true), wsCloseProtocolError, 1 << 20},
		{"text inside fragmented", append(maskedFrame(false, wsOpText, []byte("a"), true), maskedFrame(true, wsOpText, []byte("b"), true)...), wsCloseProtocolError, 1 << 20},
		{"invalid utf8 text", maskedFrame(true, wsOpText, []byte{0xff, 0xfe}, true), wsCloseInvalidPayload, 1 << 20},
		{"oversize frame", maskedFrame(true, wsOpBinary, make([]byte, 2000), true), wsCloseMessageTooBig, 1024},
		{"oversize fragmented message", append(maskedFrame(false, wsOpBinary, make([]byte, 600), true), maskedFrame(true, wsOpContinuation, make([]byte, 600), true)...), wsCloseMessageTooBig, 1024},
		{"1-byte close", maskedFrame(true, wsOpClose, []byte{0x03}, true), wsCloseProtocolError, 1 << 20},
		{"close code 1005 on the wire", maskedFrame(true, wsOpClose, []byte{0x03, 0xED}, true), wsCloseProtocolError, 1 << 20},
		{"64-bit length with the top bit set", []byte{0x82, 0xFF, 0x80, 0, 0, 0, 0, 0, 0, 0}, wsCloseProtocolError, 1 << 20},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, client := wsPair(t, tc.limit)
			go func() { _, _ = client.Write(tc.wire) }()
			_, _, err := c.readMessage()
			expectClose(t, err, client, tc.code)
		})
	}
}

func TestWSReadCloseHandshake(t *testing.T) {
	c, client := wsPair(t, 1<<20)
	_, _ = client.Write(maskedFrame(true, wsOpClose, append([]byte{0x03, 0xE8}, "bye"...), true))
	_, _, err := c.readMessage()
	var ce *wsCloseError
	if !errors.As(err, &ce) || ce.Code != wsCloseNormal || ce.Reason != "bye" {
		t.Fatalf("got %v", err)
	}
	if f := readWSFrame(t, client); f.op != wsOpClose || binary.BigEndian.Uint16(f.payload) != wsCloseNormal {
		t.Fatalf("echo %+v", f)
	}
	if err := c.writeBinary([]byte("late")); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("write after close: %v", err)
	}

	c2, client2 := wsPair(t, 1<<20)
	_, _ = client2.Write(maskedFrame(true, wsOpClose, nil, true))
	_, _, err = c2.readMessage()
	if !errors.As(err, &ce) || ce.Code != wsCloseNoStatus {
		t.Fatalf("empty close: %v", err)
	}
	if f := readWSFrame(t, client2); binary.BigEndian.Uint16(f.payload) != wsCloseNormal {
		t.Fatalf("an empty close must be answered with 1000, got %v", f.payload)
	}
}

// ---- writing server frames ----

func TestWSWriteFrameEncodings(t *testing.T) {
	for _, tc := range []struct{ n, hdr int }{{0, 2}, {125, 2}, {126, 4}, {65535, 4}, {65536, 10}, {200000, 10}} {
		c, client := wsPair(t, 1<<20)
		payload := bytes.Repeat([]byte{'x'}, tc.n)
		go func() { _ = c.writeBinary(payload) }()
		f := readWSFrame(t, client)
		if !f.fin || f.op != wsOpBinary || f.masked || f.hdrLen != tc.hdr || len(f.payload) != tc.n {
			t.Fatalf("n=%d: fin=%v op=%x masked=%v hdr=%d len=%d", tc.n, f.fin, f.op, f.masked, f.hdrLen, len(f.payload))
		}
	}
}

func TestWSConcurrentWritesDoNotInterleave(t *testing.T) {
	c, client := wsPair(t, 1<<20)
	const writers, each = 8, 50
	var wg sync.WaitGroup
	for w := range writers {
		wg.Go(func() {
			msg := bytes.Repeat([]byte{byte('a' + w)}, 3000)
			for range each {
				if err := c.writeBinary(msg); err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	for range writers * each {
		f := readWSFrame(t, client)
		if len(f.payload) != 3000 || bytes.Count(f.payload, f.payload[:1]) != 3000 {
			t.Fatal("interleaved frame")
		}
	}
	wg.Wait()
}

func TestWSStartCloseBoundsTheWaitForTheEcho(t *testing.T) {
	c, client := wsPair(t, 1<<20)
	c.startClose(wsCloseNormal, "terminal exited", 100*time.Millisecond)
	f := readWSFrame(t, client)
	if f.op != wsOpClose || binary.BigEndian.Uint16(f.payload) != wsCloseNormal || string(f.payload[2:]) != "terminal exited" {
		t.Fatalf("close frame %+v", f)
	}
	start := time.Now()
	if _, _, err := c.readMessage(); err == nil {
		t.Fatal("readMessage returned a message from a silent peer")
	}
	if waited := time.Since(start); waited > 2*time.Second {
		t.Fatalf("readMessage waited %v for the echo", waited)
	}
}
