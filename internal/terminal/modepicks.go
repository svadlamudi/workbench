package terminal

import (
	"cmp"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
)

// modePicksDir is the folder, beside config.json, keeping the permission mode each claude conversation
// was explicitly started or restarted with, one file per conversation id holding the mode.
const modePicksDir = "session-modes"

// modePicks keeps the permission mode picked for a conversation: in a dialog, a local item's brief or
// the agent menu's Permissions. A pick lasts for the session's life, so its resumes, restarts and
// relaunches take it; a conversation with none started on Settings' mode and resumes on Settings' mode
// as it is then. Without a config file (a bare server) the picks live in this Terminals' memory only.
type modePicks struct {
	mu  sync.Mutex
	mem map[string]string
}

// pickDir is where the picks are kept, "" without a config file.
func (tm *Terminals) pickDir() string { return pickDirOf(tm.S.Cfg) }

// pickDirOf is where a server configured by c keeps the picks, "" without a config file.
func pickDirOf(c *configpkg.Config) string {
	if c.Path == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(c.Path), modePicksDir)
}

// keepPick records conversation id's explicit permission mode, or with "" that it takes Settings'.
// With a config file the disk alone holds the picks, which every Terminals of the server shares.
func (tm *Terminals) keepPick(id, mode string) error {
	return tm.keepPickIn(func() string { return tm.pickDir() }, id, mode)
}

// keepPickIn is keepPick with the picks in the folder dir answers, read under the picks' lock.
func (tm *Terminals) keepPickIn(dirOf func() string, id, mode string) error {
	if !UUIDRe.MatchString(id) {
		return nil
	}
	p := &tm.picks
	p.mu.Lock()
	defer p.mu.Unlock()
	dir := dirOf()
	if dir == "" {
		if p.mem == nil {
			p.mem = map[string]string{}
		}
		if mode == "" {
			delete(p.mem, id)
		} else {
			p.mem[id] = mode
		}
		return nil
	}
	path := filepath.Join(dir, id)
	if mode == "" {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return fsx.WriteFileAtomic(path, []byte(mode+"\n"))
}

// pickOf is conversation id's explicit permission mode, "" when it takes Settings'.
func (tm *Terminals) pickOf(id string) string {
	if !UUIDRe.MatchString(id) {
		return ""
	}
	p := &tm.picks
	p.mu.Lock()
	defer p.mu.Unlock()
	mode := p.mem[id]
	if dir := tm.pickDir(); dir != "" {
		mode = ""
		if data, err := os.ReadFile(filepath.Join(dir, id)); err == nil {
			mode = strings.TrimSpace(string(data))
		}
	}
	if !slices.Contains(PermissionModes, mode) {
		return ""
	}
	return mode
}

// SessionMode is the permission mode conversation id resumes, restarts or relaunches with: its
// explicit pick, else Settings' as it is now (startMode).
func (tm *Terminals) SessionMode(id string) string {
	return cmp.Or(tm.pickOf(id), tm.startMode(""))
}

// PickMaxAge is how long a pick whose conversation no session knows any more is kept: the sweep at
// start (SweepPicks) removes it once it is older.
const PickMaxAge = 30 * 24 * time.Hour

// ForgetPicks removes the picks of conversations ids, when their session or workspace is cleaned up
// or archived, logging a failure.
func (tm *Terminals) ForgetPicks(ids ...string) {
	for _, id := range ids {
		if err := tm.keepPick(id, ""); err != nil {
			slog.Warn("cannot forget a session's permission mode", "conversation", id, "error", err)
		}
	}
}

// KillSession kills tmux session name and forgets the pick of the conversation it was on; one
// already gone is ErrNoSession, and forgets nothing it cannot read. The restart tracker forgets the
// session first: one killed on purpose is never one a restart stopped, and killing the last one ends
// the tmux server too, which the tracker would otherwise take for a shutdown under way.
func (tm *Terminals) KillSession(name string) error {
	if r := RestartOf(tm.S); r != nil {
		r.Forget(name)
	}
	s, serr := tm.Session(name)
	_, err := tm.Tmux.Run([]string{"kill-session", "-t", TargetSession(name)})
	if serr == nil && (err == nil || errors.Is(err, ErrNoSession)) {
		tm.ForgetPicks(s.ClaudeSession)
	}
	return err
}

// SweepPicks removes the picks older than PickMaxAge by now whose conversation is neither a session's
// (alive or dead, in tmux) nor known by keep (a ticket's in the ledger), and answers their ids. It
// removes nothing when it cannot list the sessions.
func (tm *Terminals) SweepPicks(now time.Time, keep func(id string) bool) []string {
	return tm.sweepPicksIn(tm.pickDir(), now, keep)
}

// sweepPicksIn is SweepPicks with the picks in dir: the startup sweep's, from the config as it was.
func (tm *Terminals) sweepPicksIn(dir string, now time.Time, keep func(id string) bool) []string {
	if dir == "" {
		return nil
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	list, err := tm.Sessions()
	if err != nil {
		return nil
	}
	live := map[string]bool{}
	for _, s := range list {
		live[s.ClaudeSession] = true
	}
	var gone []string
	for _, e := range ents {
		id := e.Name()
		info, err := e.Info()
		if err != nil || e.IsDir() || !UUIDRe.MatchString(id) || live[id] || (keep != nil && keep(id)) || now.Sub(info.ModTime()) <= PickMaxAge {
			continue
		}
		if err := tm.keepPickIn(func() string { return dir }, id, ""); err != nil {
			slog.Warn("cannot forget a session's permission mode", "conversation", id, "error", err)
		}
		gone = append(gone, id)
	}
	return gone
}

// ledgerConversations are the conversations of the tickets in the ledger, which a ticket's resume
// may continue after its terminal is gone.
func ledgerConversations(ticketsDir string) map[string]bool {
	out := map[string]bool{}
	for _, t := range (&ledgerpkg.Ledger{}).Read(ticketsDir) {
		for id := range t.Sessions {
			out[id] = true
		}
	}
	return out
}
