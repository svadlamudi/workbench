//go:build darwin || linux

package main

// ticketmerge.go: Jira following the board's merges, while the workflow names a merged status
// (jira_workflow.merged_status). After `board --refresh`, and before the close-out, a refresh takes to
// the merged status (as a move to the merged lane does) the issue of each Jira ticket that is merged
// while its issue is short of there (mergeCandidate): one the board refresh just moved to merged,
// once its PRs all merged, unless the ledger read its issue there or past it already, and one whose
// issue the ledger last read on its way there (jira_workflow.path), which retries a move that failed
// and catches the tickets merged while Workbench was down. It goes a ticket at a time, under the CLI
// lock, within o.timeout: the tickets whose turn has not come by then wait for the next refresh. What
// it did goes on the refresh (jira) and in the journal, a jira-merge line a ticket; a failure is a
// warning too, and never fails the refresh. With a review status (jira_workflow.review_status) the
// tickets the board refresh moved to in-review have their issues taken there the same way.
//
// What it keeps of a merged ticket is its merge note (mergeNote), in
// ~/.cache/workbench/jira-merge.json: that the user moved the ticket to the merged lane leaving Jira
// as it is in the board's confirm (POST /api/tickets/status with leaveJira, remember not false), as
// the refresh then leaves it too; that Jira had the issue at the merged status, or past it, since the
// ticket merged (a walk went through, or the ledger read it there), as the refresh then leaves to
// Jira an issue moved back from there, by QA reopening it say; else the tries that failed in a row,
// after maxAutoMergeTries of which the refresh leaves it alone. Any other move through the status
// route starts the note afresh, a refresh forgets the notes the ledger no longer bears out, and the
// journal's watcher those of the tickets it sees leave merged, through the ticket tool as well. POST
// /api/tickets/jira-merged takes a merged ticket's issue to the merged status on demand,
// forgetting its note first.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	maxAutoMergeTries = 3                 // refreshes in a row whose move of a merged ticket's issue may fail before the refresh leaves it alone
	mergeNotesFile    = "jira-merge.json" // the merge notes, beside the To Do lane's cache
)

// mergeNotesPath is where a server configured from a file keeps the merge notes.
func mergeNotesPath(getenv func(string) string) string {
	return filepath.Join(filepath.Dir(todoCachePath(getenv)), mergeNotesFile)
}

// mergeNotesOf is a server's merge notes; nil where it has no ticket routes.
func mergeNotesOf(s *server) *mergeNotes {
	if o, ok := ticketsBySrv.Load(s); ok {
		return o.(*ticketOps).merges
	}
	return nil
}

// leftAlone reports whether the refresh leaves a ticket's issue as it is: the user chose to, Jira had
// it at its lane's status since the ticket got there, or maxAutoMergeTries of its tries failed in a
// row.
func (n mergeNote) leftAlone() bool { return n.Leave || n.Reached || n.Tries >= maxAutoMergeTries }

// mergeNotes keeps the merge notes by ticket key, in memory and, on a server configured from a file,
// in path: replaced whole through a temporary file, so that a reader never sees half of it, and read
// again whenever it changed since it was read or written last. A file that cannot be read or does not
// parse leaves the notes as they were, the last good ones, and a change the file does not take stays
// in memory.
type mergeNotes struct {
	path string // "" keeps the notes in memory alone
	now  func() time.Time

	mu    sync.Mutex
	notes map[string]mergeNote
	size  int64     // the file's, as read or written last
	mtime time.Time // likewise
}

// all is the notes as of now, a copy.
func (m *mergeNotes) all() map[string]mergeNote {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.read()
}

// note is a ticket's note; the zero one when it has none.
func (m *mergeNotes) note(key string) mergeNote { return m.all()[key] }

// leave notes that the user moved a ticket to a lane Jira follows leaving its issue as it is in Jira.
func (m *mergeNotes) leave(key string) {
	m.change(func(notes map[string]mergeNote) { notes[key] = mergeNote{Leave: true, At: rfc3339(m.now())} })
}

// reached notes that Jira has the issues of tickets, by keys, at their lane's status or past it.
func (m *mergeNotes) reached(keys ...string) {
	m.change(func(notes map[string]mergeNote) {
		for _, key := range keys {
			notes[key] = mergeNote{Reached: true, At: rfc3339(m.now())}
		}
	})
}

// failed counts a refresh's try at a ticket's issue that failed, and why it did.
func (m *mergeNotes) failed(key, why string) {
	m.change(func(notes map[string]mergeNote) {
		notes[key] = mergeNote{Tries: notes[key].Tries + 1, Error: why, At: rfc3339(m.now())}
	})
}

// forget forgets the notes of keys.
func (m *mergeNotes) forget(keys ...string) {
	m.change(func(notes map[string]mergeNote) {
		for _, key := range keys {
			delete(notes, key)
		}
	})
}

// leftMerged forgets the note of a ticket that left merged at at, unless the note was written since:
// it was of a merge that is over.
func (m *mergeNotes) leftMerged(key string, at time.Time) {
	m.change(func(notes map[string]mergeNote) {
		if n, ok := notes[key]; ok && parseRFC3339(n.At).Before(at) {
			delete(notes, key)
		}
	})
}

// change applies f to a copy of the notes and keeps the copy when f changed it, logging a file that
// does not take it.
func (m *mergeNotes) change(f func(notes map[string]mergeNote)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	notes := m.read()
	was := maps.Clone(notes)
	f(notes)
	if maps.Equal(notes, was) {
		return
	}
	m.notes = notes
	if err := m.save(); err != nil {
		slog.Warn("cannot save the merge notes", "path", m.path, "error", err)
	}
}

// read is the notes as of now, a copy for the caller, who holds mu.
func (m *mergeNotes) read() map[string]mergeNote {
	if m.path != "" {
		m.reload()
	}
	if m.notes == nil {
		return map[string]mergeNote{}
	}
	return maps.Clone(m.notes)
}

// reload reads the file again when it changed since it was read or written last, keeping the notes
// as they were when it cannot be read or does not parse.
func (m *mergeNotes) reload() {
	fi, err := os.Stat(m.path)
	if err != nil || fi.Size() == m.size && fi.ModTime().Equal(m.mtime) {
		return
	}
	m.size, m.mtime = fi.Size(), fi.ModTime()
	data, err := os.ReadFile(m.path)
	if err == nil {
		var notes map[string]mergeNote
		if notes, err = decodeLoose[map[string]mergeNote](data); err == nil {
			m.notes = notes
			return
		}
	}
	slog.Warn("keeping the merge notes read last", "path", m.path, "error", err)
}

// save writes the notes to the file, the caller holding mu.
func (m *mergeNotes) save() error {
	if m.path == "" {
		return nil
	}
	data, err := json.MarshalIndent(m.notes, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(m.path, append(data, '\n')); err != nil {
		return err
	}
	if fi, err := os.Stat(m.path); err == nil {
		m.size, m.mtime = fi.Size(), fi.ModTime()
	}
	return nil
}

// ---- the refresh

// mergeCandidate reports whether a refresh takes a ticket's issue to the workflow's merged status: a
// Jira ticket, never an nt- key, merged, whose issue the ledger last read short of there: on its way
// (the workflow's path), or, for one the board refresh just moved to merged (moved), in any status but
// one there or past it, or not read at all. A ticket whose note leaves its issue alone is none.
func (w workflow) mergeCandidate(t ledgerTicket, moved bool, note mergeNote) bool {
	j := t.JiraSync
	switch {
	case t.Status != statusMerged || !jiraKeyRe.MatchString(t.Key) || note.leftAlone():
		return false
	case j == nil || j.Status == "":
		return moved
	case w.inStep(j.Status, j.Category):
		return false
	}
	return moved || w.pathPlace(j.Status) >= 0
}

// jiraLeg is a lane of the board whose Jira tickets' issues Jira follows: a ticket moved to status
// has its issue walked forward to goal first, and a refresh walks there the issues of the tickets it
// finds in status that Jira lags behind (candidate), keeping notes of them. The merged lane goes to
// the merged status (merge notes), the in-review lane to the review status (review notes,
// ticketreview.go).
type jiraLeg struct {
	status    string
	goal      jiraGoal
	notes     *mergeNotes
	candidate func(t ledgerTicket, moved bool, note mergeNote) bool
}

// legs is the lanes Jira follows, merged first: those whose move the workflow walks to a status while
// Jira is on (workflow.goal), each to its goal (walkGoal).
func (o *ticketOps) legs() []jiraLeg {
	w := o.s.cfg.jiraWorkflow()
	var legs []jiraLeg
	for _, l := range []jiraLeg{{status: statusMerged, notes: o.merges, candidate: w.mergeCandidate},
		{status: statusInReview, notes: o.reviews, candidate: w.reviewCandidate}} {
		if goal, ok := w.walkGoal(l.status); ok && w.goal(l.status) != "" {
			l.goal = goal
			legs = append(legs, l)
		}
	}
	return legs
}

// legOf is the lane Jira follows that a move to status goes to; false for one it does not follow.
func (o *ticketOps) legOf(status string) (jiraLeg, bool) {
	for _, l := range o.legs() {
		if l.status == status {
			return l, true
		}
	}
	return jiraLeg{}, false
}

// followed reports whether a refresh that started at started read the issue of a Jira ticket in the
// lane at its goal, or past it.
func (l jiraLeg) followed(t ledgerTicket, started time.Time) bool {
	j := t.JiraSync
	return t.Status == l.status && jiraKeyRe.MatchString(t.Key) && j != nil && l.goal.reached(j.Status, j.Category) && jiraReadSince(j, started)
}

// movedTo is the tickets that changed, a refresh's `ticket board --refresh` made, moved to status.
func movedTo(changed []statusChange, status string) map[string]bool {
	keys := map[string]bool{}
	for _, c := range changed {
		if c.To == status {
			keys[c.Key] = true
		}
	}
	return keys
}

// jiraMerge takes to their goal, lane by lane (legs) and in key order, the issues of the tickets a
// refresh finds Jira lagging behind (the lane's candidate), changed being what its `board --refresh`
// changed, within o.timeout: once that is out, the walk under way stops where it got to and the
// tickets left wait for the next refresh, no try counted against them. Without twg, or a lane Jira
// follows, it does nothing.
func (o *ticketOps) jiraMerge(ctx context.Context, changed []statusChange) {
	if !o.jira.enabled() {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, o.timeout)
	defer cancel()
	var l ledger
	tickets := l.read(o.s.cfg.ticketsDir())
	var keys []string
	var legs []jiraLeg
	moved := map[string]bool{}
	for _, leg := range o.legs() {
		into, notes, start := movedTo(changed, leg.status), leg.notes.all(), len(keys)
		for _, t := range tickets {
			if leg.candidate(t, into[t.Key], notes[t.Key]) {
				keys, legs, moved[t.Key] = append(keys, t.Key), append(legs, leg), into[t.Key]
			}
		}
		slices.Sort(keys[start:])
	}
	for i, key := range keys {
		if !o.jiraMergeTicket(ctx, legs[i], key, moved[key]) {
			o.warn(fmt.Sprintf("Out of time in Jira after %s: %s left to the next refresh", o.timeout, andList(keys[i:])))
			return
		}
	}
}

// jiraMergeTicket takes the issue of a ticket in a lane Jira follows to the lane's goal for a refresh,
// holding the CLI lock throughout, as a move to the lane does, so that no move of the ticket nor
// another walk of its issue runs in between, and going by its ledger entry and note read again under
// it. What it did goes on the refresh and in the journal; a move that went through notes that Jira
// reached the goal, and one that failed is a warning and counts against maxAutoMergeTries. It reports
// false when ctx ended first, while it waited for the lock or cutting the walk short, which counts no
// try.
func (o *ticketOps) jiraMergeTicket(ctx context.Context, leg jiraLeg, key string, moved bool) bool {
	if o.lockCLI(ctx) != nil {
		return false
	}
	defer o.unlockCLI()
	if ctx.Err() != nil {
		return false
	}
	if t, _, err := o.ledgerEntry(key); err != nil || !leg.candidate(t, moved, leg.notes.note(key)) {
		return true
	}
	step := o.jira.walkTo(ctx, key, leg.goal)
	o.jira.forget(key)
	did := mergedIssue{Key: key, Goal: leg.goal.name, Statuses: step.Statuses}
	cut := !step.ok() && ctx.Err() != nil
	switch {
	case step.ok():
		did.Output = step.Output
		leg.notes.reached(key)
	case cut:
		did.Error = step.Output
	default:
		did.Error = step.Output
		leg.notes.failed(key, step.Output)
		o.warn(fmt.Sprintf("%s is %s, but Jira could not move it to %s: %s", key, leg.status, leg.goal.name, step.Output))
	}
	o.update(func(r *ticketRefresh) { r.Jira = append(r.Jira, did) })
	o.journalMerge(did)
	return !cut
}

// journalMerge tells the journal what a refresh did with a ticket's issue: a jira-merge line
// from the status Jira had it in to the one Jira said last, with what it did or why it could not.
func (o *ticketOps) journalMerge(did mergedIssue) {
	line := journalLine{At: rfc3339(o.now()), Kind: journalKindJiraMerge, Key: journalStr(did.Key), Text: did.Output, Error: did.Error}
	if n := len(did.Statuses); n > 0 {
		line.From, line.To = journalStr(did.Statuses[0]), did.Statuses[n-1]
	}
	if err := journalAppend(journalDir(o.s.cfg), line); err != nil {
		slog.Warn("cannot write to the journal", "ticket", did.Key, "error", err)
	}
}

// syncMerges brings the notes of each lane Jira follows (legs), the merge notes and the review notes,
// in step with the ledger once a refresh's `board --refresh` made changed, having read Jira
// since started. It forgets the notes of the tickets no longer in the lane, moved on or gone from the
// ledger, and of those moved there anew by it, having left the lane since their note; a ledger entry
// caught being written keeps its note, unless moved there anew. Then it notes reached the tickets of
// the lane whose issue it read at the lane's goal or past it (followed), but for a choice to leave
// Jira as it is, which stands, so that the refresh leaves to Jira an issue moved back from there.
func (o *ticketOps) syncMerges(changed []statusChange, started time.Time) {
	var l ledger
	for _, leg := range o.legs() {
		anew := movedTo(changed, leg.status)
		var gone []string
		for key := range leg.notes.all() {
			t, code, err := o.ledgerEntry(key)
			if anew[key] || code != http.StatusConflict && (err != nil || t.Status != leg.status) {
				gone = append(gone, key)
			}
		}
		leg.notes.forget(gone...)
		notes := leg.notes.all()
		var followed []string
		for _, t := range l.read(o.s.cfg.ticketsDir()) {
			if n := notes[t.Key]; !n.Leave && !n.Reached && leg.followed(t, started) {
				followed = append(followed, t.Key)
			}
		}
		leg.notes.reached(followed...)
	}
}

// setJiraMerges sets the merge note of each merged Jira ticket that has one, for the board, with
// whether the next refresh tries its issue again.
func (o *ticketOps) setJiraMerges(tickets []*dashTicket) {
	notes := o.merges.all()
	for _, t := range tickets {
		if n, ok := notes[t.Key]; ok && t.Status == statusMerged && !t.NoTicket {
			t.JiraMerge = &jiraMergeNote{mergeNote: n, Retries: !n.leftAlone()}
		}
	}
}

// ---- Move Jira to the merged status

// jiraMergedAnswer is POST /api/tickets/jira-merged's answer: the step taken in Jira, and, when it
// could not take the issue to the merged status, why in one sentence.
type jiraMergedAnswer struct {
	Key   string    `json:"key"`
	Error string    `json:"error,omitempty"`
	Jira  mergeStep `json:"jira"`
}

// errMergeOff answers a move of an issue to the merged status while the workflow names none.
var errMergeOff = errors.New("moving Jira to the merged status is off: set jira_workflow.merged_status (docs/configuration.md#jira_workflow)")

// handleJiraMerged is POST /api/tickets/jira-merged {key}, the merged lane's Move Jira item: a
// merged Jira ticket's issue taken to the merged status as the refresh takes it (walkGoal), holding
// the CLI lock and going by the ledger entry read again under it, as a move to the merged lane does.
// It forgets the ticket's merge note first, so that the refresh's tries start afresh and a choice to
// leave Jira as it is goes, and notes that Jira reached the merged status once it did. It answers
// {key, jira}, or 502 {key, error, jira} when Jira cannot take the issue there; 400 for a key that
// names no Jira issue, 409 for a ticket not merged, 503 without twg or a merged status.
func (o *ticketOps) handleJiraMerged(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.ledgerEntry(v.Get("key"))
	switch {
	case err != nil:
		httpErr(w, code, err)
		return
	case !jiraKeyRe.MatchString(t.Key):
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%s names no Jira issue", t.Key))
		return
	case !o.jira.enabled():
		httpErr(w, http.StatusServiceUnavailable, errJiraOff)
		return
	}
	wf := o.s.cfg.jiraWorkflow()
	goal, ok := wf.walkGoal(statusMerged)
	if !ok {
		httpErr(w, http.StatusServiceUnavailable, errMergeOff)
		return
	}
	if !o.waitCLI(w, r) {
		return
	}
	defer o.unlockCLI()
	t, code, err = o.ledgerEntry(t.Key) // again: a move may have run meanwhile
	switch {
	case err != nil:
		httpErr(w, code, err)
		return
	case t.Status != statusMerged:
		httpErr(w, http.StatusConflict, fmt.Errorf("%s is %s on the board, not merged: moving it to the %s lane takes its issue to %s", t.Key, t.Status,
			wf.laneName(statusMerged), goal.name))
		return
	}
	o.merges.forget(t.Key)
	step := o.jira.walkTo(context.WithoutCancel(r.Context()), t.Key, goal) // a client that leaves does not stop a move halfway
	o.jira.changed(t.Key)
	if !step.ok() {
		why := "could not move " + t.Key + " to " + goal.name + ": " + strings.TrimRight(step.Output, ". ")
		writeJSONCode(w, http.StatusBadGateway, jiraMergedAnswer{Key: t.Key, Error: why, Jira: step})
		return
	}
	o.merges.reached(t.Key)
	writeJSON(w, jiraMergedAnswer{Key: t.Key, Jira: step})
}
