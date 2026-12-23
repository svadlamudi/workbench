//go:build darwin || linux

package tickets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"mime"
	"net/http"
	"path/filepath"
	"slices"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/writes"
)

const (
	maxCleanupKeys = 200      // tickets one request of POST /api/tickets/cleanup names
	maxCleanupBody = 64 << 10 // bytes of its body
)

// cleanupRequest is what POST /api/tickets/cleanup takes: the tickets, in order, and whether it is a
// dry run. A dry run that names none previews the candidates (cleanupCandidates); a run names them.
type cleanupRequest struct {
	Keys   []string `json:"keys"`
	DryRun bool     `json:"dryRun"`
	Job    bool     `json:"job"` // a run as a job, answered 202 {job} at once (cleanupjob.go)
}

// cleanupLine is a ticket's line of POST /api/tickets/cleanup's answer: what its dry run found, or
// what its cleanup did. The home directory shows as ~ in its reason and its steps' output.
type cleanupLine struct {
	Key      string           `json:"key"`
	OK       bool             `json:"ok"`       // a dry run: it can be cleaned up now; else: it was, and marked done with markDone
	Reason   string           `json:"reason"`   // why not, in the CLI's words where it refused
	MarkDone bool             `json:"markDone"` // its cleanup marks it done
	Steps    []writes.CLIStep `json:"steps"`    // the dry run, or the cleanup's steps up to the first that failed
	Sessions []string         `json:"sessions"` // a dry run's: the terminals its cleanup kills
	Killed   []string         `json:"killed"`   // the terminals its cleanup killed, also when a later step failed
	// a dry run's: what else the ticket leaves, which goes with it (ticketEnds.preview); a run's: what
	// became of it, once the ticket tool's clean went through
	Belongings []tickettool.Belonging `json:"belongings"`
	// left alone as it keeps no workspace: cleaned up already (a run cut off by a restart after its
	// clean went through, run again)
	Already bool `json:"already,omitempty"`
}

// handleCleanup is POST /api/tickets/cleanup {keys, dryRun?}, as JSON (else 415; 400 for a body that
// does not parse or has a field it does not take, a bad key or too many, and for a run that names no
// keys). It answers application/x-ndjson, a cleanupLine per ticket in the order asked, each written
// as it lands: ok, or why the ticket was left alone (it is no longer a candidate, its dry run refuses,
// a terminal of it is at work, a claude works on it elsewhere, a submit of it runs) or its cleanup
// stopped. A client that leaves does not stop it halfway. A run with job set answers 202 {job} instead
// and runs as a job (cleanupjob.go).
func (o *TicketOps) handleCleanup(w http.ResponseWriter, r *http.Request) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("send {keys, dryRun} as JSON"))
		return
	}
	var in cleanupRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, maxCleanupBody))
	dec.DisallowUnknownFields() // a field misspelt, dry_run say, would make a preview a run
	if err := dec.Decode(&in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	if in.Keys == nil && !in.DryRun {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("name the tickets to clean up in keys"))
		return
	}
	keys := []string{}
	for _, key := range in.Keys {
		if !keyspkg.TicketKeyRe.MatchString(key) {
			httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
			return
		}
		if !slices.Contains(keys, key) {
			keys = append(keys, key)
		}
	}
	if in.Keys == nil {
		keys = o.cleanupCandidates()
	}
	if len(keys) > maxCleanupKeys {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("%d tickets, at most %d at once", len(keys), maxCleanupKeys))
		return
	}
	if in.Job && !in.DryRun && o.jobs != nil {
		o.startCleanup(w, keys)
		return
	}
	done := 0 // the keys answered
	if !in.DryRun {
		o.countCleanups(keys, 1)
		defer func() { o.countCleanups(keys[done:], -1) }()
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	rc, enc := http.NewResponseController(w), json.NewEncoder(w)
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop a cleanup halfway
	for _, key := range keys {
		line := o.cleanupTicket(ctx, key, in.DryRun)
		if !in.DryRun {
			o.countCleanups([]string{key}, -1)
		}
		done++
		_ = enc.Encode(line)
		_ = rc.Flush()
	}
}

// countCleanups adds n to the runs of the Board's Clean up that have yet to finish each of keys.
func (o *TicketOps) countCleanups(keys []string, n int) {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	for _, key := range keys {
		o.cleanups[key] += n
		if o.cleanups[key] <= 0 {
			delete(o.cleanups, key)
		}
	}
}

// cleaningUp lists the tickets a run of the Board's Clean up has yet to finish, sorted, for the
// dashboard: the header's Clean up waits while there are any.
func (o *TicketOps) cleaningUp() []string {
	o.Mu.Lock()
	defer o.Mu.Unlock()
	keys := slices.AppendSeq([]string{}, maps.Keys(o.cleanups))
	slices.Sort(keys)
	return keys
}

// cleanupTicket previews, or with dryRun false runs, the Board's Clean up of a ticket, holding the CLI
// lock throughout, on its ledger entry read again under it, with the Jira status the board shows
// (WithRead): a ticket no longer a candidate (cleanupRefused) is left alone, saying why. A cleanup
// holds the ticket's submit slot too, as a close-out does, and leaves the ticket alone while a submit
// of it holds the slot.
func (o *TicketOps) cleanupTicket(ctx context.Context, key string, dryRun bool) cleanupLine {
	line := cleanupLine{Key: key, Steps: []writes.CLIStep{}, Sessions: []string{}, Killed: []string{}, Belongings: []tickettool.Belonging{}}
	_ = o.LockCLI(ctx) // ctx does not end
	defer o.UnlockCLI()
	t, _, err := o.LedgerEntry(key)
	if err != nil {
		line.Reason = err.Error()
		return line
	}
	t = o.Jira.WithRead(t)
	w := o.S.Cfg.EffectiveJiraWorkflow()
	if line.Reason = o.cleanupRefused(t, w); line.Reason != "" {
		line.Already = finishedColumn(config.BoardColumn(t, w)) && !o.keepsWorkspace(t)
		return line
	}
	line.MarkDone = w.CleanupMarksDone(t)
	if dryRun {
		dry, ends, reason := o.cleanUpCheck(ctx, t)
		line.OK, line.Reason, line.Steps = reason == "", reason, o.tildeSteps([]writes.CLIStep{dry})
		if ends.terminals != nil {
			line.Sessions = ends.terminals
		}
		if ends.key != "" {
			line.Belongings = ends.Preview(true)
		}
		return line
	}
	held, free := o.ClaimSubmit(key, key+" is being cleaned up")
	if !free {
		line.Reason = held
		return line
	}
	defer o.ReleaseSubmit(key)
	res := tickettool.CleanResult{Steps: []writes.CLIStep{}, Killed: []string{}}
	line.Reason = o.cleanUp(ctx, t, line.MarkDone, &res)
	line.OK, line.Steps, line.Killed = line.Reason == "", o.tildeSteps(res.Steps), res.Killed
	if res.Ended != nil {
		line.Belongings = res.Ended
	}
	if line.OK {
		slog.Info("cleaned up a finished ticket", "ticket", key, "marked done", line.MarkDone, "killed", res.Killed)
	}
	return line
}

// tildeSteps are steps with the home directory in their output shown as ~ (tilde), as the reasons
// show it.
func (o *TicketOps) tildeSteps(steps []writes.CLIStep) []writes.CLIStep {
	out := make([]writes.CLIStep, len(steps))
	for i, st := range steps {
		st.Output = o.Tilde(st.Output)
		out[i] = st
	}
	return out
}

// cleanupCandidates are the keys of the tickets the Board's Clean up cleans up (cleanupRefused) that
// GET /api/dashboard lists at its default days (dashListed), so those it flags cleanup, sorted.
func (o *TicketOps) cleanupCandidates() []string {
	var l ledgerpkg.Ledger
	w := o.S.Cfg.EffectiveJiraWorkflow()
	cutoff, noted := dashCutoff(o.Now(), dashDays), o.autoCleanKeys()
	keys := []string{}
	for _, t := range l.Read(o.S.Cfg.EffectiveTicketsDir()) {
		if keyspkg.TicketKeyRe.MatchString(t.Key) && dashListed(t, cutoff, noted) && o.cleanupRefused(t, w) == "" {
			keys = append(keys, t.Key)
		}
	}
	slices.Sort(keys)
	return keys
}

// cleanupRefused says why the Board's Clean up leaves a ticket alone, "" for one it cleans up: one
// the dashboard flags cleanup (finishTicket) at a days that lists it, finished, merged or done, and
// keeping its space or an old-style worktree on disk. Its lane is named as the workflow names it.
func (o *TicketOps) cleanupRefused(t ledgerpkg.LedgerTicket, w config.Workflow) string {
	if !finishedColumn(config.BoardColumn(t, w)) {
		lane := t.Status
		if lane == keyspkg.StatusPROpen {
			lane = keyspkg.StatusInReview
		}
		return fmt.Sprintf("%s is in %s, not finished", t.Key, cmp.Or(w.LaneName(lane), t.Status))
	}
	if !o.keepsWorkspace(t) {
		return t.Key + " keeps no workspace: it is cleaned up already"
	}
	return ""
}

// keepsWorkspace reports what the dashboard's cleanup flag looks for (finishTicket): the ticket's
// space, or an old-style worktree of it (leftoverWorktree), on disk.
func (o *TicketOps) keepsWorkspace(t ledgerpkg.LedgerTicket) bool {
	if keyspkg.SafeKey(t.Key) && fsx.IsDir(filepath.Join(o.S.Cfg.EffectiveSpacesDir(), t.Key)) {
		return true
	}
	for _, r := range t.Repos {
		if leftoverWorktree(board.DashRepo{Worktree: r.Worktree, WorktreeExists: fsx.IsDir(fsx.ExpandHome(r.Worktree))}) {
			return true
		}
	}
	return false
}
