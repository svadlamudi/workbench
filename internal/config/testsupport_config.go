package config

import (
	"testing"
)

// WithLegacyTmuxSocket points legacyNameTmuxSocket at socket, a private one, until the test ends.
func WithLegacyTmuxSocket(t *testing.T, socket string) string {
	t.Helper()
	saved := legacyNameTmuxSocket
	legacyNameTmuxSocket = socket
	t.Cleanup(func() { legacyNameTmuxSocket = saved })
	return socket
}
