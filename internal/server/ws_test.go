//go:build darwin || linux

package server

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// ---- handshake ----

func TestWSAcceptKeyRFCExample(t *testing.T) {
	if got := wsAcceptKey("dGhlIHNhbXBsZSBub25jZQ=="); got != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Fatalf("got %s", got)
	}
}

func TestWSHandshakeValidationAndOrigin(t *testing.T) {
	allow := func(r *http.Request) bool { return r.Header.Get("Origin") == "http://127.0.0.1:7878" }
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c, err := WSUpgrade(w, r, allow, 1<<20); err == nil {
			c.Close()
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
		c, err := WSUpgrade(w, r, func(*http.Request) bool { return true }, 1<<20)
		if err != nil {
			got <- err.Error()
			return
		}
		defer c.Close()
		_, data, err := c.ReadMessage()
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
	buf.Write(MaskedFrame(true, WSOpText, []byte("early"), true))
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
	c, client := WSPair(t, 1<<20)
	_, _ = client.Write([]byte{0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58}) // RFC 6455 5.7
	op, data, err := c.ReadMessage()
	if err != nil || op != WSOpText || string(data) != "Hello" {
		t.Fatalf("op=%x data=%q err=%v", op, data, err)
	}
}

func TestWSReadFragmentedWithInterleavedPing(t *testing.T) {
	c, client := WSPair(t, 1<<20)
	_, _ = client.Write(MaskedFrame(false, WSOpText, []byte("Hel"), true))
	_, _ = client.Write(MaskedFrame(true, wsOpPing, []byte("hb"), true))
	_, _ = client.Write(MaskedFrame(true, wsOpContinuation, []byte("lo"), true))
	op, data, err := c.ReadMessage()
	if err != nil || op != WSOpText || string(data) != "Hello" {
		t.Fatalf("op=%x data=%q err=%v", op, data, err)
	}
	if f := readWSFrame(t, client); f.Op != wsOpPong || string(f.Payload) != "hb" || f.Masked {
		t.Fatalf("want an unmasked pong 'hb', got %+v", f)
	}
}

func TestWSReadExtendedLengths(t *testing.T) {
	for _, n := range []int{125, 126, 300, 65535, 65536, 70000} {
		c, client := WSPair(t, 1<<20)
		payload := bytes.Repeat([]byte{0xAB}, n)
		go func() { _, _ = client.Write(MaskedFrame(true, WSOpBinary, payload, true)) }()
		op, data, err := c.ReadMessage()
		if err != nil || op != WSOpBinary || !bytes.Equal(data, payload) {
			t.Fatalf("n=%d op=%x len=%d err=%v", n, op, len(data), err)
		}
	}
}

func TestWSReadProtocolViolations(t *testing.T) {
	withRSV1 := MaskedFrame(true, WSOpText, []byte("x"), true)
	withRSV1[0] |= 0x40
	for _, tc := range []struct {
		name  string
		wire  []byte
		code  int
		limit int64
	}{
		{"unmasked", MaskedFrame(true, WSOpText, []byte("x"), false), wsCloseProtocolError, 1 << 20},
		{"rsv1 without extension", withRSV1, wsCloseProtocolError, 1 << 20},
		{"reserved opcode", MaskedFrame(true, 0x3, nil, true), wsCloseProtocolError, 1 << 20},
		{"fragmented ping", MaskedFrame(false, wsOpPing, nil, true), wsCloseProtocolError, 1 << 20},
		{"long ping", MaskedFrame(true, wsOpPing, make([]byte, 126), true), wsCloseProtocolError, 1 << 20},
		{"orphan continuation", MaskedFrame(true, wsOpContinuation, []byte("x"), true), wsCloseProtocolError, 1 << 20},
		{"text inside fragmented", append(MaskedFrame(false, WSOpText, []byte("a"), true), MaskedFrame(true, WSOpText, []byte("b"), true)...), wsCloseProtocolError, 1 << 20},
		{"invalid utf8 text", MaskedFrame(true, WSOpText, []byte{0xff, 0xfe}, true), wsCloseInvalidPayload, 1 << 20},
		{"oversize frame", MaskedFrame(true, WSOpBinary, make([]byte, 2000), true), WSCloseMessageTooBig, 1024},
		{"oversize fragmented message", append(MaskedFrame(false, WSOpBinary, make([]byte, 600), true), MaskedFrame(true, wsOpContinuation, make([]byte, 600), true)...), WSCloseMessageTooBig, 1024},
		{"1-byte close", MaskedFrame(true, wsOpClose, []byte{0x03}, true), wsCloseProtocolError, 1 << 20},
		{"close code 1005 on the wire", MaskedFrame(true, wsOpClose, []byte{0x03, 0xED}, true), wsCloseProtocolError, 1 << 20},
		{"64-bit length with the top bit set", []byte{0x82, 0xFF, 0x80, 0, 0, 0, 0, 0, 0, 0}, wsCloseProtocolError, 1 << 20},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, client := WSPair(t, tc.limit)
			go func() { _, _ = client.Write(tc.wire) }()
			_, _, err := c.ReadMessage()
			ExpectClose(t, err, client, tc.code)
		})
	}
}

func TestWSReadCloseHandshake(t *testing.T) {
	c, client := WSPair(t, 1<<20)
	_, _ = client.Write(MaskedFrame(true, wsOpClose, append([]byte{0x03, 0xE8}, "bye"...), true))
	_, _, err := c.ReadMessage()
	var ce *wsCloseError
	if !errors.As(err, &ce) || ce.Code != WSCloseNormal || ce.Reason != "bye" {
		t.Fatalf("got %v", err)
	}
	if f := readWSFrame(t, client); f.Op != wsOpClose || binary.BigEndian.Uint16(f.Payload) != WSCloseNormal {
		t.Fatalf("echo %+v", f)
	}
	if err := c.WriteBinary([]byte("late")); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("write after close: %v", err)
	}

	c2, client2 := WSPair(t, 1<<20)
	_, _ = client2.Write(MaskedFrame(true, wsOpClose, nil, true))
	_, _, err = c2.ReadMessage()
	if !errors.As(err, &ce) || ce.Code != wsCloseNoStatus {
		t.Fatalf("empty close: %v", err)
	}
	if f := readWSFrame(t, client2); binary.BigEndian.Uint16(f.Payload) != WSCloseNormal {
		t.Fatalf("an empty close must be answered with 1000, got %v", f.Payload)
	}
}

// ---- writing server frames ----

func TestWSWriteFrameEncodings(t *testing.T) {
	for _, tc := range []struct{ n, hdr int }{{0, 2}, {125, 2}, {126, 4}, {65535, 4}, {65536, 10}, {200000, 10}} {
		c, client := WSPair(t, 1<<20)
		payload := bytes.Repeat([]byte{'x'}, tc.n)
		go func() { _ = c.WriteBinary(payload) }()
		f := readWSFrame(t, client)
		if !f.Fin || f.Op != WSOpBinary || f.Masked || f.HdrLen != tc.hdr || len(f.Payload) != tc.n {
			t.Fatalf("n=%d: fin=%v op=%x masked=%v hdr=%d len=%d", tc.n, f.Fin, f.Op, f.Masked, f.HdrLen, len(f.Payload))
		}
	}
}

func TestWSConcurrentWritesDoNotInterleave(t *testing.T) {
	c, client := WSPair(t, 1<<20)
	const writers, each = 8, 50
	var wg sync.WaitGroup
	for w := range writers {
		wg.Go(func() {
			msg := bytes.Repeat([]byte{byte('a' + w)}, 3000)
			for range each {
				if err := c.WriteBinary(msg); err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	for range writers * each {
		f := readWSFrame(t, client)
		if len(f.Payload) != 3000 || bytes.Count(f.Payload, f.Payload[:1]) != 3000 {
			t.Fatal("interleaved frame")
		}
	}
	wg.Wait()
}

func TestWSStartCloseBoundsTheWaitForTheEcho(t *testing.T) {
	c, client := WSPair(t, 1<<20)
	c.StartClose(WSCloseNormal, "terminal exited", 100*time.Millisecond)
	f := readWSFrame(t, client)
	if f.Op != wsOpClose || binary.BigEndian.Uint16(f.Payload) != WSCloseNormal || string(f.Payload[2:]) != "terminal exited" {
		t.Fatalf("close frame %+v", f)
	}
	start := time.Now()
	if _, _, err := c.ReadMessage(); err == nil {
		t.Fatal("readMessage returned a message from a silent peer")
	}
	if waited := time.Since(start); waited > 2*time.Second {
		t.Fatalf("readMessage waited %v for the echo", waited)
	}
}
