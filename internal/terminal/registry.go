package terminal

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/ledger"
)

// Claude Code keeps a registry of its running processes: each one writes <pid>.json to the sessions
// dir, rewrites it as its status changes and removes it on exit. A crashed process leaves its file
// behind and its pid can be reused, so an entry counts only while the pid is alive and still has the
// start time Claude recorded.

// Registry statuses. "shell" is idle with a background shell task still running.
const (
	ClaudeBusy    = "busy"
	ClaudeShell   = "shell"
	ClaudeIdle    = "idle"
	ClaudeWaiting = "waiting"
)

// procRecheck is how long a start time read from ps is trusted before ps runs again for that pid.
const procRecheck = 30 * time.Second

// procInfo is what ps reported for a pid.
type procInfo struct {
	start   string // lstart, whitespace-normalized
	ppid    int
	checked time.Time
}

// LstartLayout parses a normalized `LC_ALL=C TZ=UTC ps -o lstart=`, e.g. "Thu Oct 15 20:50:12 2026".
const LstartLayout = "Mon Jan 2 15:04:05 2006"

// ProcStarted is when a registered claude's process started: its startedAt, else, for a session that
// is not interactive (bg), its procStart, which a resumed background session's entry may carry alone
// (W116); zero when unknown.
func ProcStarted(p *ledger.ClaudeProc) time.Time {
	switch {
	case p == nil:
		return time.Time{}
	case p.StartedAt > 0:
		return time.UnixMilli(p.StartedAt)
	case p.Kind != "interactive" && p.ProcStart != "":
		t, _ := time.Parse(LstartLayout, journal.NormalizeSpace(p.ProcStart))
		return t
	}
	return time.Time{}
}

// ClaudeRegistry reads the registry, keeping parsed files and ps results between polls: those of
// the registered pids, and the start times StartTimes was asked for.
type ClaudeRegistry struct {
	files  fsx.FileCache[ledger.ClaudeProc]
	procs  map[int]procInfo
	starts map[int]procInfo
}

// Live returns the entries of the live interactive and background sessions in dir.
func (r *ClaudeRegistry) Live(ctx context.Context, dir string, now time.Time) []ledger.ClaudeProc {
	ents, _ := os.ReadDir(dir)
	var cands []ledger.ClaudeProc
	for _, e := range ents {
		pid, ok := registryPID(e.Name())
		if !ok {
			continue
		}
		p, ok := r.files.Load(filepath.Join(dir, e.Name()), httpx.DecodeLoose[ledger.ClaudeProc])
		if ok && p.PID == pid && (p.Kind == "interactive" || p.Kind == "bg") && pidAlive(pid) {
			cands = append(cands, p)
		}
	}
	r.files.Sweep()
	if !r.check(ctx, cands, now) {
		return cands
	}
	live := cands[:0]
	for _, p := range cands {
		if in, ok := r.procs[p.PID]; ok && (p.ProcStart == "" || in.start == journal.NormalizeSpace(p.ProcStart)) {
			live = append(live, p)
		}
	}
	return live
}

// Parent returns the parent pid ps reported for a live entry's pid, or 0.
func (r *ClaudeRegistry) Parent(pid int) int { return r.procs[pid].ppid }

// check refreshes, with one ps call, the pids not checked within procRecheck. It reports false when
// ps cannot run; the caller then trusts kill(pid, 0) alone rather than losing every session.
func (r *ClaudeRegistry) check(ctx context.Context, procs []ledger.ClaudeProc, now time.Time) bool {
	if r.procs == nil {
		r.procs = map[int]procInfo{}
	}
	pids := make([]int, len(procs))
	for i, p := range procs {
		pids[i] = p.PID
	}
	return refreshProcs(ctx, r.procs, pids, now)
}

// StartTimes returns when each of pids started. ps runs, once, only for the pids not checked within
// procRecheck; a pid it does not list is left out, and so is a new one when it cannot run.
func (r *ClaudeRegistry) StartTimes(ctx context.Context, pids []int, now time.Time) map[int]time.Time {
	if r.starts == nil {
		r.starts = map[int]procInfo{}
	}
	refreshProcs(ctx, r.starts, pids, now)
	out := map[int]time.Time{}
	for _, pid := range pids {
		if in, ok := r.starts[pid]; ok {
			if t, err := time.Parse(LstartLayout, in.start); err == nil {
				out[pid] = t
			}
		}
	}
	return out
}

// refreshProcs keeps in cache what ps reports of pids, and forgets the other pids. ps runs, once,
// for the pids not checked within procRecheck. It reports false when ps cannot run.
func refreshProcs(ctx context.Context, cache map[int]procInfo, pids []int, now time.Time) bool {
	keep := map[int]bool{}
	var stale []int
	for _, pid := range pids {
		keep[pid] = true
		if in, ok := cache[pid]; !ok || now.Sub(in.checked) >= procRecheck || now.Before(in.checked) {
			stale = append(stale, pid)
		}
	}
	for pid := range cache {
		if !keep[pid] {
			delete(cache, pid)
		}
	}
	if len(stale) == 0 {
		return true
	}
	seen, err := psProcs(ctx, stale)
	if err != nil {
		return false
	}
	for _, pid := range stale {
		if in, ok := seen[pid]; ok {
			in.checked = now
			cache[pid] = in
		} else {
			delete(cache, pid)
		}
	}
	return true
}

// psProcs reads the start time and parent of each pid in one ps call, with LC_ALL=C and TZ=UTC as
// Claude does for procStart. A pid that is gone is missing from the result (ps then exits 1).
func psProcs(ctx context.Context, pids []int) (map[int]procInfo, error) {
	list := make([]string, len(pids))
	for i, pid := range pids {
		list[i] = strconv.Itoa(pid)
	}
	cmd := exec.CommandContext(ctx, "ps", "-o", "pid=,ppid=,lstart=", "-p", strings.Join(list, ","))
	cmd.Env = append(os.Environ(), "LC_ALL=C", "TZ=UTC")
	out, err := cmd.Output()
	var exit *exec.ExitError
	if err != nil && (!errors.As(err, &exit) || ctx.Err() != nil) {
		return nil, err
	}
	res := map[int]procInfo{}
	for line := range strings.SplitSeq(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 7 {
			continue
		}
		pid, err1 := strconv.Atoi(f[0])
		ppid, err2 := strconv.Atoi(f[1])
		if err1 == nil && err2 == nil {
			res[pid] = procInfo{start: strings.Join(f[2:], " "), ppid: ppid}
		}
	}
	return res, nil
}

// registryPID parses a registry file name, <pid>.json. Anything else, the .key token files among
// them, is not a registry entry.
func registryPID(name string) (int, bool) {
	stem, ok := strings.CutSuffix(name, ".json")
	if !ok || stem == "" || strings.Trim(stem, "0123456789") != "" {
		return 0, false
	}
	pid, err := strconv.Atoi(stem)
	return pid, err == nil && pid > 1
}

// pidAlive reports whether pid is a live process of this user. Like Claude's own check, EPERM (a
// process of another user, so a reused pid) counts as dead.
func pidAlive(pid int) bool {
	p, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	defer p.Release()
	return p.Signal(syscall.Signal(0)) == nil
}
