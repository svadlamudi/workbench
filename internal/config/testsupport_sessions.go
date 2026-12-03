//go:build darwin || linux

package config

import (
	"testing"
)

// TicketsConfig is the example profile's config (TestConfig) for the ticket session routes, with
// ticket_command cmd standing in for claude (nil for claude).
func TicketsConfig(t *testing.T, cmd []string) *Config {
	t.Helper()
	cfg := TestConfig(t)
	cfg.TicketCommand = cmd
	return cfg
}
