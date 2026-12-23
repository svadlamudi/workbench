//go:build darwin || linux

package terminal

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

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// The Claude sessions Workbench starts are named <base>-<n>, in tmux and through claude's -n: base
// is the ticket key of a ticket's session (a Jira key as is, an nt- key in lower case), else the
// stem of the workspace's other sessions, and n counts up per base and is never given out twice. The
// last n of each base is kept in <config dir>/session-names.json. A base gets the first n past the
// highest any session in use has under it, a live tmux session or a Claude process of the registry,
// in the names of before too (<base>-claude, <base>-claude-<n>), and a name in use is skipped.

const (
	SessionNamesFile = "session-names.json"
	// maxNameNumber keeps n within the six digits ticket keys leave room for (MaxNoTicketKey).
	maxNameNumber = 999999
)

// NameCounts is the last n given out per base, kept in a file when it has a path.
type NameCounts struct {
	Path string `json:"-"`

	mu     sync.Mutex
	counts map[string]int // by stem; nil until loaded
}

// NamesBySrv holds each server's counts, which both its terminals and its ticket routes name from.
var NamesBySrv serverpkg.PerServer // *server -> *NameCounts

// SessionNamesOf is a server's counts, kept next to its config file; a server without one keeps them
// in memory.
func SessionNamesOf(s *serverpkg.Server) *NameCounts {
	if c, ok := NamesBySrv.Load(s); ok {
		return c.(*NameCounts)
	}
	path := ""
	if s.Cfg.Path != "" {
		path = filepath.Join(filepath.Dir(s.Cfg.Path), SessionNamesFile)
	}
	c, _ := NamesBySrv.LoadOrStore(s, &NameCounts{Path: path})
	return c.(*NameCounts)
}

// Next gives out the name of base's next Claude session: <stem>-<n>, stem being base cut to leave
// room for n, and n past the last one given out and past the n of every name in use. The count is
// saved before the session starts, so one that fails to start never passes its name on.
func (c *NameCounts) Next(base string, inUse []string) (string, error) {
	stem := NameStem(base)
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
	if n > maxNameNumber || !SessionNameRe.MatchString(name) {
		return "", fmt.Errorf("no session name left for %q", base)
	}
	c.counts[stem] = n
	if err := c.save(); err != nil {
		slog.Warn("cannot save the session name counts", "path", c.Path, "error", err)
	}
	return name, nil
}

// Has reports whether a count is kept for base.
func (c *NameCounts) Has(base string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	_, ok := c.counts[NameStem(base)]
	return ok
}

// Forget drops the count of base, as for a ticket cleaned up, saving the counts.
func (c *NameCounts) Forget(base string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.load()
	stem := NameStem(base)
	if _, ok := c.counts[stem]; !ok {
		return nil
	}
	delete(c.counts, stem)
	return c.save()
}

// load reads the counts, once. A file that does not parse counts as none: the names in use still
// keep a name from being given out twice while its session lives.
func (c *NameCounts) load() {
	if c.counts != nil {
		return
	}
	c.counts = map[string]int{}
	if c.Path == "" {
		return
	}
	data, err := os.ReadFile(c.Path)
	if err != nil {
		return
	}
	if err := json.Unmarshal(data, &c.counts); err != nil {
		slog.Warn("ignoring the session name counts", "path", c.Path, "error", err)
		c.counts = map[string]int{}
	}
}

func (c *NameCounts) save() error {
	if c.Path == "" {
		return nil
	}
	data, err := json.MarshalIndent(c.counts, "", "  ")
	if err != nil {
		return err
	}
	return fsx.WriteFileAtomic(c.Path, data)
}

// NameStem is base cut short enough for <stem>-<n> to fit tmux's 64 characters with n of six digits.
func NameStem(base string) string {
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

// ClaudeName picks the name of a new Claude session of base: the server's next one, past the names
// of the tmux sessions given and of the processes in Claude's registry.
func (tm *Terminals) ClaudeName(base string, sessions []string) (string, error) {
	return SessionNamesOf(tm.S).Next(base, append(slices.Clone(sessions), registryNames(tm.S.Cfg.EffectiveClaudeSessionsDir())...))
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
		if p, err := httpx.DecodeLoose[ledger.ClaudeProc](data); err == nil && p.Name != "" {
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

// OwnsTicket reports whether a tmux session is the ticket's own Claude session, the one started on its
// first prompt: tagged with its key and the ticket role. One of an older Workbench counts by its
// old kind, or by the name ticket sessions had then, <KEY>-claude.
func OwnsTicket(key, name, kind, role, ticket string) bool {
	return key != "" && ticket == key && (role == TicketRole || kind == "ticket" || name == key+"-claude")
}

// ticketSessionOf is the ticket's own session in list: one whose claude runs before one whose claude
// exited, then the one created last; nil when it has none.
func ticketSessionOf(list []termSession, key string) *termSession {
	var best *termSession
	for i := range list {
		s := &list[i]
		if !OwnsTicket(key, s.Name, s.Kind, s.Role, s.Ticket) {
			continue
		}
		if best == nil || best.Dead && !s.Dead || best.Dead == s.Dead && s.Created >= best.Created {
			best = s
		}
	}
	return best
}
