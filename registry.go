package main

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
)

// Claude Code keeps a registry of its running processes: each one writes <pid>.json to the sessions
// dir, rewrites it as its status changes and removes it on exit. A crashed process leaves its file
// behind and its pid can be reused, so an entry counts only while the pid is alive and still has the
// start time Claude recorded.

// Registry statuses. "shell" is idle with a background shell task still running.
const (
	claudeBusy    = "busy"
	claudeShell   = "shell"
	claudeIdle    = "idle"
	claudeWaiting = "waiting"
)

// procRecheck is how long a start time read from ps is trusted before ps runs again for that pid.
const procRecheck = 30 * time.Second

// claudeProc is one registry file. The messaging socket is not decoded, and the token in the
// sibling <pid>.<hash>.key file is never opened.
type claudeProc struct {
	PID             int    `json:"pid"`
	SessionID       string `json:"sessionId"` // the transcript's id; a new one after /clear
	CWD             string `json:"cwd"`
	ProcStart       string `json:"procStart"` // `LC_ALL=C TZ=UTC ps -o lstart=` of the process
	Version         string `json:"version"`
	Kind            string `json:"kind"` // interactive, bg, daemon or daemon-worker
	Name            string `json:"name"`
	Status          string `json:"status"`
	WaitingFor      string `json:"waitingFor"` // what a waiting session waits for, e.g. "permission prompt"
	Tmux            string `json:"tmux"`       // "<session>:@<window>.%<pane>" when running inside tmux
	UpdatedAt       int64  `json:"updatedAt"`
	StatusUpdatedAt int64  `json:"statusUpdatedAt"`
}

// procInfo is what ps reported for a pid.
type procInfo struct {
	start   string // lstart, whitespace-normalized
	ppid    int
	checked time.Time
}

// lstartLayout parses a normalized `LC_ALL=C TZ=UTC ps -o lstart=`, e.g. "Thu Oct 15 20:50:12 2026".
const lstartLayout = "Mon Jan 2 15:04:05 2006"

// claudeRegistry reads the registry, keeping parsed files and ps results between polls: those of
// the registered pids, and the start times startTimes was asked for.
type claudeRegistry struct {
	files  fileCache[claudeProc]
	procs  map[int]procInfo
	starts map[int]procInfo
}

// live returns the entries of the live interactive and background sessions in dir.
func (r *claudeRegistry) live(ctx context.Context, dir string, now time.Time) []claudeProc {
	ents, _ := os.ReadDir(dir)
	var cands []claudeProc
	for _, e := range ents {
		pid, ok := registryPID(e.Name())
		if !ok {
			continue
		}
		p, ok := r.files.load(filepath.Join(dir, e.Name()), decodeLoose[claudeProc])
		if ok && p.PID == pid && (p.Kind == "interactive" || p.Kind == "bg") && pidAlive(pid) {
			cands = append(cands, p)
		}
	}
	r.files.sweep()
	if !r.check(ctx, cands, now) {
		return cands
	}
	live := cands[:0]
	for _, p := range cands {
		if in, ok := r.procs[p.PID]; ok && (p.ProcStart == "" || in.start == normalizeSpace(p.ProcStart)) {
			live = append(live, p)
		}
	}
	return live
}

// parent returns the parent pid ps reported for a live entry's pid, or 0.
func (r *claudeRegistry) parent(pid int) int { return r.procs[pid].ppid }

// check refreshes, with one ps call, the pids not checked within procRecheck. It reports false when
// ps cannot run; the caller then trusts kill(pid, 0) alone rather than losing every session.
func (r *claudeRegistry) check(ctx context.Context, procs []claudeProc, now time.Time) bool {
	if r.procs == nil {
		r.procs = map[int]procInfo{}
	}
	pids := make([]int, len(procs))
	for i, p := range procs {
		pids[i] = p.PID
	}
	return refreshProcs(ctx, r.procs, pids, now)
}

// startTimes returns when each of pids started. ps runs, once, only for the pids not checked within
// procRecheck; a pid it does not list is left out, and so is a new one when it cannot run.
func (r *claudeRegistry) startTimes(ctx context.Context, pids []int, now time.Time) map[int]time.Time {
	if r.starts == nil {
		r.starts = map[int]procInfo{}
	}
	refreshProcs(ctx, r.starts, pids, now)
	out := map[int]time.Time{}
	for _, pid := range pids {
		if in, ok := r.starts[pid]; ok {
			if t, err := time.Parse(lstartLayout, in.start); err == nil {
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

// tmuxPaneOf splits a registry tmux field, "<session>:@<window>.%<pane>". tmux keeps ':' and '.'
// out of session names.
func tmuxPaneOf(field string) (session, paneID string, ok bool) {
	session, rest, ok := strings.Cut(field, ":")
	if !ok || session == "" {
		return "", "", false
	}
	_, paneID, ok = strings.Cut(rest, ".")
	if !ok || len(paneID) < 2 || paneID[0] != '%' {
		return "", "", false
	}
	return session, paneID, true
}

func normalizeSpace(s string) string { return strings.Join(strings.Fields(s), " ") }
