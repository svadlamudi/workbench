package server

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// A minimal RFC 6455 server: no extensions (so the RSV bits must be zero) and no subprotocols.
// Client frames must be masked; server frames never are.

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

const (
	wsOpContinuation = 0x0
	WSOpText         = 0x1
	WSOpBinary       = 0x2
	wsOpClose        = 0x8
	wsOpPing         = 0x9
	wsOpPong         = 0xA
)

const (
	WSCloseNormal         = 1000
	wsCloseGoingAway      = 1001
	wsCloseProtocolError  = 1002
	wsCloseNoStatus       = 1005
	wsCloseInvalidPayload = 1007
	WSCloseMessageTooBig  = 1009
	WSCloseInternalError  = 1011
)

const (
	wsMaxControlPayload = 125
	wsWriteWait         = 10 * time.Second
)

// wsCloseError is what ReadMessage returns once the peer's close frame arrives or the connection
// failed locally (a protocol error, an oversize message, invalid UTF-8).
type wsCloseError struct {
	Code   int
	Reason string
}

func (e *wsCloseError) Error() string {
	return fmt.Sprintf("websocket closed: %d %s", e.Code, e.Reason)
}

type WSConn struct {
	conn       net.Conn
	br         *bufio.Reader
	maxMessage int64
	WriteWait  time.Duration `json:"-"` // how long a frame may take to write

	wmu       sync.Mutex
	closeSent bool
}

func wsAcceptKey(key string) string {
	sum := sha1.Sum([]byte(key + wsGUID))
	return base64.StdEncoding.EncodeToString(sum[:])
}

func headerHasToken(h http.Header, name, token string) bool {
	for _, v := range h.Values(name) {
		for part := range strings.SplitSeq(v, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return true
			}
		}
	}
	return false
}

// WSUpgrade checks the opening handshake and the origin, hijacks the connection and answers 101.
// It writes an HTTP error and returns an error when it refuses the request. Messages from the
// client may be up to maxMessage bytes.
func WSUpgrade(w http.ResponseWriter, r *http.Request, originOK func(*http.Request) bool, maxMessage int64) (*WSConn, error) {
	fail := func(status int, msg string) (*WSConn, error) {
		http.Error(w, msg, status)
		return nil, errors.New(msg)
	}
	if r.Method != http.MethodGet {
		return fail(http.StatusMethodNotAllowed, "websocket: method must be GET")
	}
	if !r.ProtoAtLeast(1, 1) {
		return fail(http.StatusBadRequest, "websocket: HTTP/1.1 required")
	}
	if !headerHasToken(r.Header, "Connection", "upgrade") || !headerHasToken(r.Header, "Upgrade", "websocket") {
		return fail(http.StatusBadRequest, "websocket: not an upgrade request")
	}
	if r.Header.Get("Sec-WebSocket-Version") != "13" {
		w.Header().Set("Sec-WebSocket-Version", "13")
		return fail(http.StatusUpgradeRequired, "websocket: unsupported version")
	}
	key := r.Header.Get("Sec-WebSocket-Key")
	if raw, err := base64.StdEncoding.DecodeString(key); err != nil || len(raw) != 16 {
		return fail(http.StatusBadRequest, "websocket: bad Sec-WebSocket-Key")
	}
	if !originOK(r) {
		return fail(http.StatusForbidden, "websocket: origin not allowed")
	}
	conn, brw, err := http.NewResponseController(w).Hijack()
	if err != nil {
		return fail(http.StatusInternalServerError, "websocket: hijack unsupported")
	}
	// Frames the client sent right behind the handshake are already buffered in brw.Reader.
	_ = conn.SetDeadline(time.Time{})
	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + wsAcceptKey(key) + "\r\n\r\n"
	_ = conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
	if _, err := conn.Write([]byte(resp)); err != nil {
		conn.Close()
		return nil, err
	}
	return NewWSConn(conn, brw.Reader, maxMessage), nil
}

func NewWSConn(conn net.Conn, br *bufio.Reader, maxMessage int64) *WSConn {
	if br == nil {
		br = bufio.NewReader(conn)
	}
	return &WSConn{conn: conn, br: br, maxMessage: maxMessage, WriteWait: wsWriteWait}
}

type wsFrameHeader struct {
	fin    bool
	rsv    byte
	op     byte
	masked bool
	length uint64
	mask   [4]byte
}

func readFrameHeader(r io.Reader) (wsFrameHeader, error) {
	var h wsFrameHeader
	var b [8]byte
	if _, err := io.ReadFull(r, b[:2]); err != nil {
		return h, err
	}
	h.fin = b[0]&0x80 != 0
	h.rsv = (b[0] >> 4) & 0x7
	h.op = b[0] & 0x0f
	h.masked = b[1]&0x80 != 0
	h.length = uint64(b[1] & 0x7f)
	switch h.length {
	case 126:
		if _, err := io.ReadFull(r, b[:2]); err != nil {
			return h, err
		}
		h.length = uint64(binary.BigEndian.Uint16(b[:2]))
	case 127:
		if _, err := io.ReadFull(r, b[:8]); err != nil {
			return h, err
		}
		h.length = binary.BigEndian.Uint64(b[:8])
		if h.length>>63 != 0 {
			return h, &wsCloseError{wsCloseProtocolError, "64-bit length with the top bit set"}
		}
	}
	if h.masked {
		if _, err := io.ReadFull(r, h.mask[:]); err != nil {
			return h, err
		}
	}
	return h, nil
}

// maskBytes XORs b in place with key, starting at key offset pos, and returns the next offset.
func maskBytes(key [4]byte, pos int, b []byte) int {
	for i := range b {
		b[i] ^= key[pos&3]
		pos++
	}
	return pos & 3
}

// fail sends a close frame with code and returns the matching wsCloseError.
func (c *WSConn) fail(code int, reason string) error {
	_ = c.writeClose(code, reason)
	return &wsCloseError{Code: code, Reason: reason}
}

// ReadMessage returns the next complete text or binary message. It answers pings, drops pongs,
// reassembles fragments, and echoes a close frame, which it reports as *wsCloseError.
func (c *WSConn) ReadMessage() (op byte, data []byte, err error) {
	var msgOp byte
	inMessage := false
	var buf []byte
	for {
		h, err := readFrameHeader(c.br)
		if err != nil {
			var ce *wsCloseError
			if errors.As(err, &ce) {
				return 0, nil, c.fail(ce.Code, ce.Reason)
			}
			return 0, nil, err
		}
		if h.rsv != 0 {
			return 0, nil, c.fail(wsCloseProtocolError, "reserved bits set without a negotiated extension")
		}
		if !h.masked {
			return 0, nil, c.fail(wsCloseProtocolError, "client frame not masked")
		}
		if h.op&0x8 != 0 {
			if !h.fin {
				return 0, nil, c.fail(wsCloseProtocolError, "fragmented control frame")
			}
			if h.length > wsMaxControlPayload {
				return 0, nil, c.fail(wsCloseProtocolError, "control frame too long")
			}
		} else if h.length > uint64(c.maxMessage) || uint64(len(buf))+h.length > uint64(c.maxMessage) {
			return 0, nil, c.fail(WSCloseMessageTooBig, "message too big")
		}
		payload := make([]byte, h.length)
		if _, err := io.ReadFull(c.br, payload); err != nil {
			return 0, nil, err
		}
		maskBytes(h.mask, 0, payload)

		switch h.op {
		case wsOpPing:
			if err := c.writeFrame(wsOpPong, payload); err != nil {
				return 0, nil, err
			}
			continue
		case wsOpPong:
			continue
		case wsOpClose:
			code, reason := wsCloseNoStatus, ""
			switch {
			case len(payload) == 1:
				return 0, nil, c.fail(wsCloseProtocolError, "1-byte close payload")
			case len(payload) >= 2:
				code = int(binary.BigEndian.Uint16(payload))
				reason = string(payload[2:])
				if !validCloseCode(code) {
					return 0, nil, c.fail(wsCloseProtocolError, "invalid close code")
				}
				if !utf8.ValidString(reason) {
					return 0, nil, c.fail(wsCloseInvalidPayload, "close reason not UTF-8")
				}
			}
			echo := code
			if echo == wsCloseNoStatus {
				echo = WSCloseNormal
			}
			_ = c.writeClose(echo, "")
			return 0, nil, &wsCloseError{Code: code, Reason: reason}
		case WSOpText, WSOpBinary:
			if inMessage {
				return 0, nil, c.fail(wsCloseProtocolError, "new data frame inside a fragmented message")
			}
			msgOp, inMessage, buf = h.op, true, payload
		case wsOpContinuation:
			if !inMessage {
				return 0, nil, c.fail(wsCloseProtocolError, "continuation without a message")
			}
			buf = append(buf, payload...)
		default:
			return 0, nil, c.fail(wsCloseProtocolError, "reserved opcode")
		}
		if h.fin {
			if msgOp == WSOpText && !utf8.Valid(buf) {
				return 0, nil, c.fail(wsCloseInvalidPayload, "text message not UTF-8")
			}
			return msgOp, buf, nil
		}
	}
}

// validCloseCode reports whether a peer may send code in a close frame (RFC 6455 7.4).
func validCloseCode(code int) bool {
	switch {
	case code >= 3000 && code <= 4999:
		return true
	case code >= 1000 && code <= 1003, code >= 1007 && code <= 1014:
		return true
	}
	return false
}

func appendFrameHeader(dst []byte, op byte, n int) []byte {
	dst = append(dst, 0x80|op)
	switch {
	case n <= 125:
		dst = append(dst, byte(n))
	case n <= 0xffff:
		dst = append(dst, 126, byte(n>>8), byte(n))
	default:
		dst = append(dst, 127)
		dst = binary.BigEndian.AppendUint64(dst, uint64(n))
	}
	return dst
}

// writeFrame writes one unfragmented, unmasked frame. Safe for concurrent use; nothing is
// written after a close frame.
func (c *WSConn) writeFrame(op byte, payload []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.closeSent {
		return net.ErrClosed
	}
	if op == wsOpClose {
		c.closeSent = true
	}
	hdr := appendFrameHeader(make([]byte, 0, 10), op, len(payload))
	_ = c.conn.SetWriteDeadline(time.Now().Add(c.WriteWait))
	bufs := net.Buffers{hdr, payload}
	_, err := bufs.WriteTo(c.conn)
	return err
}

func (c *WSConn) WriteBinary(p []byte) error { return c.writeFrame(WSOpBinary, p) }

func (c *WSConn) writeClose(code int, reason string) error {
	if len(reason) > wsMaxControlPayload-2 {
		reason = reason[:wsMaxControlPayload-2]
	}
	p := binary.BigEndian.AppendUint16(nil, uint16(code))
	return c.writeFrame(wsOpClose, append(p, reason...))
}

// StartClose sends our close frame and bounds how long ReadMessage waits for the peer's echo;
// the goroutine reading then returns and closes the connection.
func (c *WSConn) StartClose(code int, reason string, wait time.Duration) {
	_ = c.writeClose(code, reason)
	_ = c.conn.SetReadDeadline(time.Now().Add(wait))
}

func (c *WSConn) Close() error { return c.conn.Close() }
