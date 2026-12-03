//go:build darwin || linux

package terminal

import (
	"bytes"
	"testing"

	"github.com/svadlamudi/workbench/internal/server"
)

// A paste arrives as one message; the terminal accepts up to maxTermInput.
func TestWSReadMessageLimit(t *testing.T) {
	c, client := server.WSPair(t, maxTermInput)
	paste := bytes.Repeat([]byte("x"), maxTermInput)
	go func() { _, _ = client.Write(server.MaskedFrame(true, server.WSOpBinary, paste, true)) }()
	if _, data, err := c.ReadMessage(); err != nil || len(data) != maxTermInput {
		t.Fatalf("len=%d err=%v", len(data), err)
	}
	go func() { _, _ = client.Write(server.MaskedFrame(true, server.WSOpBinary, append(paste, 'x'), true)) }()
	_, _, err := c.ReadMessage()
	server.ExpectClose(t, err, client, server.WSCloseMessageTooBig)
}
