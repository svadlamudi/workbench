//go:build darwin || linux

package main

// POST /api/tickets/cleanup is the Board's Clean up: what the refresh's close-out does (cleanUp), now,
// for the finished tickets that keep a workspace, those the dashboard flags cleanup (finishTicket),
// one at a time, never forcing and never archiving. Each is cleaned up under the CLI lock and its
// submit slot, on its ledger entry read again under them, with the Jira status the board shows
// (withRead): `ticket clean KEY --dry-run` finds nothing blocking the cleanup, its terminals are all
// killable (killableTerminals), then they are killed, `ticket clean KEY` runs and a merged ticket is
// marked done (cleanupMarksDone). A dry run makes the same checks and changes nothing. The answer is
// a line of JSON per ticket (cleanupLine), written as each lands, so that the Board's dialog shows
// each outcome as it comes; the dashboard lists the tickets a run has yet to finish (cleaningUp), so
// that a page whose answer broke off still knows one runs.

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
}

// cleanupLine is a ticket's line of POST /api/tickets/cleanup's answer: what its dry run found, or
// what its cleanup did. The home directory shows as ~ in its reason and its steps' output.
type cleanupLine struct {
	Key      string    `json:"key"`
	OK       bool      `json:"ok"`       // a dry run: it can be cleaned up now; else: it was, and marked done with markDone
	Reason   string    `json:"reason"`   // why not, in the CLI's words where it refused
	MarkDone bool      `json:"markDone"` // its cleanup marks it done
	Steps    []cliStep `json:"steps"`    // the dry run, or the cleanup's steps up to the first that failed
	Sessions []string  `json:"sessions"` // a dry run's: the terminals its cleanup kills
	Killed   []string  `json:"killed"`   // the terminals its cleanup killed, also when a later step failed
	// a dry run's: what else the ticket leaves, which goes with it (ticketEnds.preview); a run's: what
	// became of it, once the ticket tool's clean went through
	Belongings []belonging `json:"belongings"`
}

// handleCleanup is POST /api/tickets/cleanup {keys, dryRun?}, as JSON (else 415; 400 for a body that
// does not parse or has a field it does not take, a bad key or too many, and for a run that names no
// keys). It answers application/x-ndjson, a cleanupLine per ticket in the order asked, each written
// as it lands: ok, or why the ticket was left alone (it is no longer a candidate, its dry run refuses,
// a terminal of it is at work, a claude works on it elsewhere, a submit of it runs) or its cleanup
// stopped. A client that leaves does not stop it halfway.
func (o *ticketOps) handleCleanup(w http.ResponseWriter, r *http.Request) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		httpErr(w, http.StatusUnsupportedMediaType, errors.New("send {keys, dryRun} as JSON"))
		return
	}
	var in cleanupRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, maxCleanupBody))
	dec.DisallowUnknownFields() // a field misspelt, dry_run say, would make a preview a run
	if err := dec.Decode(&in); err != nil {
		httpErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	if in.Keys == nil && !in.DryRun {
		httpErr(w, http.StatusBadRequest, errors.New("name the tickets to clean up in keys"))
		return
	}
	keys := []string{}
	for _, key := range in.Keys {
		if !ticketKeyRe.MatchString(key) {
			httpErr(w, http.StatusBadRequest, fmt.Errorf("bad ticket key %q", key))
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
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%d tickets, at most %d at once", len(keys), maxCleanupKeys))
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
func (o *ticketOps) countCleanups(keys []string, n int) {
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, key := range keys {
		o.cleanups[key] += n
		if o.cleanups[key] <= 0 {
			delete(o.cleanups, key)
		}
	}
}

// cleaningUp lists the tickets a run of the Board's Clean up has yet to finish, sorted, for the
// dashboard: the header's Clean up waits while there are any.
func (o *ticketOps) cleaningUp() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	keys := slices.AppendSeq([]string{}, maps.Keys(o.cleanups))
	slices.Sort(keys)
	return keys
}

// cleanupTicket previews, or with dryRun false runs, the Board's Clean up of a ticket, holding the CLI
// lock throughout, on its ledger entry read again under it, with the Jira status the board shows
// (withRead): a ticket no longer a candidate (cleanupRefused) is left alone, saying why. A cleanup
// holds the ticket's submit slot too, as a close-out does, and leaves the ticket alone while a submit
// of it holds the slot.
func (o *ticketOps) cleanupTicket(ctx context.Context, key string, dryRun bool) cleanupLine {
	line := cleanupLine{Key: key, Steps: []cliStep{}, Sessions: []string{}, Killed: []string{}, Belongings: []belonging{}}
	_ = o.lockCLI(ctx) // ctx does not end
	defer o.unlockCLI()
	t, _, err := o.ledgerEntry(key)
	if err != nil {
		line.Reason = err.Error()
		return line
	}
	t = o.jira.withRead(t)
	w := o.s.cfg.jiraWorkflow()
	if line.Reason = o.cleanupRefused(t, w); line.Reason != "" {
		return line
	}
	line.MarkDone = w.cleanupMarksDone(t)
	if dryRun {
		dry, ends, reason := o.cleanUpCheck(ctx, t)
		line.OK, line.Reason, line.Steps = reason == "", reason, o.tildeSteps([]cliStep{dry})
		if ends.terminals != nil {
			line.Sessions = ends.terminals
		}
		if ends.key != "" {
			line.Belongings = ends.preview(true)
		}
		return line
	}
	held, free := o.claimSubmit(key, key+" is being cleaned up")
	if !free {
		line.Reason = held
		return line
	}
	defer o.releaseSubmit(key)
	res := cleanResult{Steps: []cliStep{}, Killed: []string{}}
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
func (o *ticketOps) tildeSteps(steps []cliStep) []cliStep {
	out := make([]cliStep, len(steps))
	for i, st := range steps {
		st.Output = o.tilde(st.Output)
		out[i] = st
	}
	return out
}

// cleanupCandidates are the keys of the tickets the Board's Clean up cleans up (cleanupRefused) that
// GET /api/dashboard lists at its default days (dashListed), so those it flags cleanup, sorted.
func (o *ticketOps) cleanupCandidates() []string {
	var l ledger
	w := o.s.cfg.jiraWorkflow()
	cutoff, noted := dashCutoff(o.now(), dashDays), o.autoCleanKeys()
	keys := []string{}
	for _, t := range l.read(o.s.cfg.ticketsDir()) {
		if ticketKeyRe.MatchString(t.Key) && dashListed(t, cutoff, noted) && o.cleanupRefused(t, w) == "" {
			keys = append(keys, t.Key)
		}
	}
	slices.Sort(keys)
	return keys
}

// cleanupRefused says why the Board's Clean up leaves a ticket alone, "" for one it cleans up: one
// the dashboard flags cleanup (finishTicket) at a days that lists it, finished, merged or done, and
// keeping its space or an old-style worktree on disk. Its lane is named as the workflow names it.
func (o *ticketOps) cleanupRefused(t ledgerTicket, w workflow) string {
	if !finishedColumn(boardColumn(t, w)) {
		lane := t.Status
		if lane == statusPROpen {
			lane = statusInReview
		}
		return fmt.Sprintf("%s is in %s, not finished", t.Key, cmp.Or(w.laneName(lane), t.Status))
	}
	if !o.keepsWorkspace(t) {
		return t.Key + " keeps no workspace: it is cleaned up already"
	}
	return ""
}

// keepsWorkspace reports what the dashboard's cleanup flag looks for (finishTicket): the ticket's
// space, or an old-style worktree of it (leftoverWorktree), on disk.
func (o *ticketOps) keepsWorkspace(t ledgerTicket) bool {
	if safeKey(t.Key) && isDir(filepath.Join(o.s.cfg.spacesDir(), t.Key)) {
		return true
	}
	for _, r := range t.Repos {
		if leftoverWorktree(dashRepo{Worktree: r.Worktree, WorktreeExists: isDir(expandHome(r.Worktree))}) {
			return true
		}
	}
	return false
}

// cleanupMarksDone reports whether the Board's Clean up marks a ticket done once it cleaned it up: a
// merged one, as the refresh's close-out marks one Done in Jira, but for one waiting for its release.
// A merged ticket whose issue the board last read in the staged lane's status, or past the workflow's
// merged status (pastMerged), Done in Jira say, is marked done, and so is one with no Jira status
// read, which waits for nothing; one whose issue is at the merged status, merged and waiting for a
// release, or short of it stays merged, in the merged lane, as the per-ticket Clean Up leaves a
// merged ticket, and the refresh closes it out once Jira has it done. A done one is done already.
func (w workflow) cleanupMarksDone(t ledgerTicket) bool {
	j := t.JiraSync
	if t.Status != statusMerged {
		return false
	}
	return j == nil || j.Status == "" || w.isStaged(j.Status) || w.pastMerged(j.Status, j.Category) && !w.isMerged(j.Status)
}
