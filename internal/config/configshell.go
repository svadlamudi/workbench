package config

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"sort"
)

// DefaultMaxPasses is how many automatic review passes a ticket session runs when ticket_defaults
// sets none.
const DefaultMaxPasses = 9

// MaxPassesLimit is the most automatic review passes ticket_defaults may ask for.
const MaxPassesLimit = 15

var (
	ticketAgents          = []string{"", "claude", "codex"}
	ticketPlans           = []string{"", "auto", "light", "medium", "high", "max"}
	ticketPermissionModes = []string{"", "default", "acceptEdits", "plan", "auto", "bypassPermissions"}
)

// TicketDefaults are the ticket_defaults of config.json: the agent, the plan effort, the QA env,
// the permission mode and the most review passes a new ticket session starts with.
type TicketDefaults struct {
	Agent          string `json:"agent,omitempty"`
	Plan           string `json:"plan,omitempty"`
	QAEnv          string `json:"qa_env,omitempty"`
	PermissionMode string `json:"permission_mode,omitempty"`
	MaxPasses      int    `json:"max_passes,omitempty"`
}

// DefaultPermissionMode is the permission mode a claude session starts with while
// ticket_defaults.permission_mode is unset, the one Settings shows for it.
const DefaultPermissionMode = "auto"

// Mode is the permission mode every claude session Workbench starts takes when its start picks none:
// ticket_defaults.permission_mode, else DefaultPermissionMode.
func (t TicketDefaults) Mode() string { return cmp.Or(t.PermissionMode, DefaultPermissionMode) }

// Check reports the first value ticket_defaults may not hold.
func (t TicketDefaults) Check() error {
	switch {
	case !slices.Contains(ticketAgents, t.Agent):
		return fmt.Errorf("ticket_defaults.agent %q: want claude or codex", t.Agent)
	case !slices.Contains(ticketPlans, t.Plan):
		return fmt.Errorf("ticket_defaults.plan %q: want auto, light, medium, high or max", t.Plan)
	case !slices.Contains(ticketPermissionModes, t.PermissionMode):
		return fmt.Errorf("ticket_defaults.permission_mode %q: want default, acceptEdits, plan, auto or bypassPermissions", t.PermissionMode)
	case t.MaxPasses < 0 || t.MaxPasses > MaxPassesLimit:
		return fmt.Errorf("ticket_defaults.max_passes %d: want 1 to %d", t.MaxPasses, MaxPassesLimit)
	}
	return nil
}

// Passes is the most automatic review passes, DefaultMaxPasses when unset.
func (t TicketDefaults) Passes() int {
	if t.MaxPasses == 0 {
		return DefaultMaxPasses
	}
	return t.MaxPasses
}

// IsSetupDone reports whether first launch is behind this config: setup_done, or projects to work
// on, or a ledger folder holding tickets.
func (c *Config) IsSetupDone(ledgerDir string) bool {
	if c.SetupDone || len(c.Projects) > 0 || len(c.Discover) > 0 {
		return true
	}
	if ledgerDir == "" {
		return false
	}
	entries, err := os.ReadDir(ledgerDir)
	return err == nil && slices.ContainsFunc(entries, func(e fs.DirEntry) bool { return !e.IsDir() })
}

// WriteKeys sets top-level keys of config.json as WriteDayStart sets day_start: every other key
// and its value stay as the file has them. A nil or "" value takes the key out.
func (c *Config) WriteKeys(kv map[string]any) error {
	keys := make([]string, 0, len(kv))
	for k := range kv {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	values := map[string]json.RawMessage{}
	for _, k := range keys {
		v := kv[k]
		if v == nil || v == "" {
			continue
		}
		raw, err := json.Marshal(v)
		if err != nil {
			return fmt.Errorf("%s: %w", k, err)
		}
		values[k] = raw
	}
	data, err := os.ReadFile(c.Path)
	if errors.Is(err, fs.ErrNotExist) {
		data, err = c.marshal()
	}
	if err != nil {
		return err
	}
	if data, err = setJSONKeys(data, keys, values); err != nil {
		return fmt.Errorf("%s does not parse, so it is left as it is: %w", c.Path, err)
	}
	return c.write(data)
}
