//go:build darwin || linux

package main

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// The Claude sessions Workbench starts are named <base>-<n>, in tmux and through claude's -n: base
// is the ticket key of a ticket's session (a Jira key as is, an nt- key in lower case), else the
// stem of the workspace's other sessions, and n counts up per base and is never given out twice. The
// last n of each base is kept in <config dir>/session-names.json. A base gets the first n past the
// highest any session in use has under it, a live tmux session or a Claude process of the registry,
// in the names of before too (<base>-claude, <base>-claude-<n>), and a name in use is skipped.

const (
	sessionNamesFile = "session-names.json"
	// maxNameNumber keeps n within the six digits ticket keys leave room for (maxNoTicketKey).
	maxNameNumber = 999999
)

// nameCounts is the last n given out per base, kept in a file when it has a path.
type nameCounts struct {
	path string

	mu     sync.Mutex
	counts map[string]int // by stem; nil until loaded
}

// namesBySrv holds each server's counts, which both its terminals and its ticket routes name from.
var namesBySrv sync.Map // *server -> *nameCounts

// sessionNamesOf is a server's counts, kept next to its config file; a server without one keeps them
// in memory.
func sessionNamesOf(s *server) *nameCounts {
	if c, ok := namesBySrv.Load(s); ok {
		return c.(*nameCounts)
	}
	path := ""
	if s.cfg.path != "" {
		path = filepath.Join(filepath.Dir(s.cfg.path), sessionNamesFile)
	}
	c, _ := namesBySrv.LoadOrStore(s, &nameCounts{path: path})
	return c.(*nameCounts)
}

// next gives out the name of base's next Claude session: <stem>-<n>, stem being base cut to leave
// room for n, and n past the last one given out and past the n of every name in use. The count is
// saved before the session starts, so one that fails to start never passes its name on.
func (c *nameCounts) next(base string, inUse []string) (string, error) {
	stem := nameStem(base)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	n := c.counts[stem]
	for _, name := range inUse {
		n = max(n, nameNumber(stem, name))
	}
	n++
	for slices.Contains(inUse, numberedName(stem, n)) {
		n++
	}
	name := numberedName(stem, n)
	if n > maxNameNumber || !sessionNameRe.MatchString(name) {
		return "", fmt.Errorf("no session name left for %q", base)
	}
	c.counts[stem] = n
	if err := c.save(); err != nil {
		slog.Warn("cannot save the session name counts", "path", c.path, "error", err)
	}
	return name, nil
}

// has reports whether a count is kept for base.
func (c *nameCounts) has(base string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	_, ok := c.counts[nameStem(base)]
	return ok
}

// forget drops the count of base, as for a ticket cleaned up, saving the counts.
func (c *nameCounts) forget(base string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	stem := nameStem(base)
	if _, ok := c.counts[stem]; !ok {
		return nil
	}
	delete(c.counts, stem)
	return c.save()
}

// load reads the counts, once. A file that does not parse counts as none: the names in use still
// keep a name from being given out twice while its session lives.
func (c *nameCounts) load() {
	if c.counts != nil {
		return
	}
	c.counts = map[string]int{}
	if c.path == "" {
		return
	}
	data, err := os.ReadFile(c.path)
	if err != nil {
		return
	}
	if err := json.Unmarshal(data, &c.counts); err != nil {
		slog.Warn("ignoring the session name counts", "path", c.path, "error", err)
		c.counts = map[string]int{}
	}
}

func (c *nameCounts) save() error {
	if c.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(c.counts, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(c.path, data)
}

// nameStem is base cut short enough for <stem>-<n> to fit tmux's 64 characters with n of six digits.
func nameStem(base string) string {
	if room := 64 - len("-999999"); len(base) > room {
		base = strings.TrimRight(base[:room], "-_")
	}
	return base
}

func numberedName(stem string, n int) string { return stem + "-" + strconv.Itoa(n) }

// nameNumber is the n of a Claude session's name under stem: <stem>-<n>, or <stem>-claude-<n> as
// ad-hoc sessions were named before; 0 for any other name.
func nameNumber(stem, name string) int {
	rest, ok := strings.CutPrefix(name, stem+"-")
	if !ok {
		return 0
	}
	rest = strings.TrimPrefix(rest, "claude-")
	if rest == "" || strings.Trim(rest, "0123456789") != "" {
		return 0
	}
	n, err := strconv.Atoi(rest)
	if err != nil || n > maxNameNumber {
		return 0
	}
	return n
}

// claudeName picks the name of a new Claude session of base: the server's next one, past the names
// of the tmux sessions given and of the processes in Claude's registry.
func (tm *terminals) claudeName(base string, sessions []string) (string, error) {
	return sessionNamesOf(tm.s).next(base, append(slices.Clone(sessions), registryNames(tm.s.cfg.claudeSessionsDir())...))
}

// registryNames are the names Claude's registry gives its processes, those a crash left behind too.
func registryNames(dir string) []string {
	ents, _ := os.ReadDir(dir)
	var names []string
	for _, e := range ents {
		if _, ok := registryPID(e.Name()); !ok {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		if p, err := decodeLoose[claudeProc](data); err == nil && p.Name != "" {
			names = append(names, p.Name)
		}
	}
	return names
}

// sessionNamesIn lists the names of the sessions.
func sessionNamesIn(list []termSession) []string {
	names := make([]string, len(list))
	for i, s := range list {
		names[i] = s.Name
	}
	return names
}

// ownsTicket reports whether a tmux session is the ticket's own Claude session, the one started on its
// first prompt: tagged with its key and the ticket role. One of an older Workbench counts by its
// old kind, or by the name ticket sessions had then, <KEY>-claude.
func ownsTicket(key, name, kind, role, ticket string) bool {
	return key != "" && ticket == key && (role == ticketRole || kind == "ticket" || name == key+"-claude")
}

// ticketSessionOf is the ticket's own session in list: one whose claude runs before one whose claude
// exited, then the one created last; nil when it has none.
func ticketSessionOf(list []termSession, key string) *termSession {
	var best *termSession
	for i := range list {
		s := &list[i]
		if !ownsTicket(key, s.Name, s.Kind, s.Role, s.Ticket) {
			continue
		}
		if best == nil || best.Dead && !s.Dead || best.Dead == s.Dead && s.Created >= best.Created {
			best = s
		}
	}
	return best
}
