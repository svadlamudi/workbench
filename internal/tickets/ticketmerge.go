//go:build darwin || linux

package tickets

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/journal"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/writes"
)

const (
	mergeNotesFile = "jira-merge.json" // the merge notes, beside the To Do lane's cache
)

// mergeNotesPath is where a server configured from a file keeps the merge notes.
func mergeNotesPath(getenv func(string) string) string {
	return filepath.Join(filepath.Dir(config.TodoCachePath(getenv)), mergeNotesFile)
}

// MergeNotesOf is a server's merge notes; nil where it has no ticket routes.
func MergeNotesOf(s *serverpkg.Server) *github.MergeNotes {
	if o, ok := tickettool.TicketsBySrv.Load(s); ok {
		return o.(*TicketOps).Merges
	}
	return nil
}

// ---- the refresh

// jiraLeg is a lane of the board whose Jira tickets' issues Jira follows: a ticket moved to status
// has its issue walked forward to goal first, and a refresh walks there the issues of the tickets it
// finds in status that Jira lags behind (candidate), keeping notes of them. The merged lane goes to
// the merged status (merge notes), the in-review lane to the review status (review notes,
// ticketreview.go).
type jiraLeg struct {
	status    string
	goal      config.JiraGoal
	notes     *github.MergeNotes
	candidate func(t ledgerpkg.LedgerTicket, moved bool, note config.MergeNote) bool
}

// legs is the lanes Jira follows, merged first: those whose move the workflow walks to a status while
// Jira is on (workflow.goal), each to its goal (WalkGoal).
func (o *TicketOps) legs() []jiraLeg {
	w := o.S.Cfg.EffectiveJiraWorkflow()
	var legs []jiraLeg
	for _, l := range []jiraLeg{{status: keyspkg.StatusMerged, notes: o.Merges, candidate: w.MergeCandidate},
		{status: keyspkg.StatusInReview, notes: o.reviews, candidate: w.ReviewCandidate}} {
		if goal, ok := w.WalkGoal(l.status); ok && w.Goal(l.status) != "" {
			l.goal = goal
			legs = append(legs, l)
		}
	}
	return legs
}

// legOf is the lane Jira follows that a move to status goes to; false for one it does not follow.
func (o *TicketOps) legOf(status string) (jiraLeg, bool) {
	for _, l := range o.legs() {
		if l.status == status {
			return l, true
		}
	}
	return jiraLeg{}, false
}

// followed reports whether a refresh that started at started read the issue of a Jira ticket in the
// lane at its goal, or past it.
func (l jiraLeg) followed(t ledgerpkg.LedgerTicket, started time.Time) bool {
	j := t.JiraSync
	return t.Status == l.status && keyspkg.JiraKeyRe.MatchString(t.Key) && j != nil && l.goal.Reached(j.Status, j.Category) && jiraReadSince(j, started)
}

// movedTo is the tickets that changed, a refresh's `ticket board --refresh` made, moved to status.
func movedTo(changed []StatusChange, status string) map[string]bool {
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
func (o *TicketOps) jiraMerge(ctx context.Context, changed []StatusChange) {
	if !o.Jira.Enabled() {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, o.Timeout)
	defer cancel()
	var l ledgerpkg.Ledger
	tickets := l.Read(o.S.Cfg.EffectiveTicketsDir())
	var keys []string
	var legs []jiraLeg
	moved := map[string]bool{}
	for _, leg := range o.legs() {
		into, notes, start := movedTo(changed, leg.status), leg.notes.All(), len(keys)
		for _, t := range tickets {
			if leg.candidate(t, into[t.Key], notes[t.Key]) {
				keys, legs, moved[t.Key] = append(keys, t.Key), append(legs, leg), into[t.Key]
			}
		}
		slices.Sort(keys[start:])
	}
	for i, key := range keys {
		if !o.jiraMergeTicket(ctx, legs[i], key, moved[key]) {
			o.warn(fmt.Sprintf("Out of time in Jira after %s: %s left to the next refresh", o.Timeout, textx.AndList(keys[i:])))
			return
		}
	}
}

// jiraMergeTicket takes the issue of a ticket in a lane Jira follows to the lane's goal for a refresh,
// holding the CLI lock throughout, as a move to the lane does, so that no move of the ticket nor
// another walk of its issue runs in between, and going by its ledger entry and note read again under
// it. What it did goes on the refresh and in the journal; a move that went through notes that Jira
// reached the goal, and one that failed is a warning and counts against MaxAutoMergeTries. It reports
// false when ctx ended first, while it waited for the lock or cutting the walk short, which counts no
// try.
func (o *TicketOps) jiraMergeTicket(ctx context.Context, leg jiraLeg, key string, moved bool) bool {
	if o.LockCLI(ctx) != nil {
		return false
	}
	defer o.UnlockCLI()
	if ctx.Err() != nil {
		return false
	}
	if t, _, err := o.LedgerEntry(key); err != nil || !leg.candidate(t, moved, leg.notes.Note(key)) {
		return true
	}
	step := o.Jira.WalkTo(ctx, key, leg.goal)
	o.Jira.Forget(key)
	did := mergedIssue{Key: key, Goal: leg.goal.Name, Statuses: step.Statuses}
	cut := !step.OK() && ctx.Err() != nil
	switch {
	case step.OK():
		did.Output = step.Output
		leg.notes.Reached(key)
	case cut:
		did.Error = step.Output
	default:
		did.Error = step.Output
		leg.notes.Failed(key, step.Output)
		o.warn(fmt.Sprintf("%s is %s, but Jira could not move it to %s: %s", key, leg.status, leg.goal.Name, step.Output))
	}
	o.update(func(r *TicketRefresh) { r.Jira = append(r.Jira, did) })
	o.journalMerge(did)
	return !cut
}

// journalMerge tells the journal what a refresh did with a ticket's issue: a jira-merge line
// from the status Jira had it in to the one Jira said last, with what it did or why it could not.
func (o *TicketOps) journalMerge(did mergedIssue) {
	line := journal.JournalLine{At: timex.RFC3339(o.Now()), Kind: journalKindJiraMerge, Key: journal.JournalStr(did.Key), Text: did.Output, Error: did.Error}
	if n := len(did.Statuses); n > 0 {
		line.From, line.To = journal.JournalStr(did.Statuses[0]), did.Statuses[n-1]
	}
	if err := journal.JournalAppend(journal.JournalDir(o.S.Cfg), line); err != nil {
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
func (o *TicketOps) syncMerges(changed []StatusChange, started time.Time) {
	var l ledgerpkg.Ledger
	for _, leg := range o.legs() {
		anew := movedTo(changed, leg.status)
		var gone []string
		for key := range leg.notes.All() {
			t, code, err := o.LedgerEntry(key)
			if anew[key] || code != http.StatusConflict && (err != nil || t.Status != leg.status) {
				gone = append(gone, key)
			}
		}
		leg.notes.Forget(gone...)
		notes := leg.notes.All()
		var followed []string
		for _, t := range l.Read(o.S.Cfg.EffectiveTicketsDir()) {
			if n := notes[t.Key]; !n.Leave && !n.Reached && leg.followed(t, started) {
				followed = append(followed, t.Key)
			}
		}
		leg.notes.Reached(followed...)
	}
}

// setJiraMerges sets the merge note of each merged Jira ticket that has one, for the board, with
// whether the next refresh tries its issue again.
func (o *TicketOps) setJiraMerges(tickets []*board.DashTicket) {
	notes := o.Merges.All()
	for _, t := range tickets {
		if n, ok := notes[t.Key]; ok && t.Status == keyspkg.StatusMerged && !t.NoTicket {
			t.JiraMerge = &board.JiraMergeNote{MergeNote: n, Retries: !n.LeftAlone()}
		}
	}
}

// ---- Move Jira to the merged status

// jiraMergedAnswer is POST /api/tickets/jira-merged's answer: the step taken in Jira, and, when it
// could not take the issue to the merged status, why in one sentence.
type jiraMergedAnswer struct {
	Key   string           `json:"key"`
	Error string           `json:"error,omitempty"`
	Jira  writes.MergeStep `json:"jira"`
}

// errMergeOff answers a move of an issue to the merged status while the workflow names none.
var errMergeOff = errors.New("moving Jira to the merged status is off: set jira_workflow.merged_status (docs/configuration.md#jira_workflow)")

// handleJiraMerged is POST /api/tickets/jira-merged {key}, the merged lane's Move Jira item: a
// merged Jira ticket's issue taken to the merged status as the refresh takes it (WalkGoal), holding
// the CLI lock and going by the ledger entry read again under it, as a move to the merged lane does.
// It forgets the ticket's merge note first, so that the refresh's tries start afresh and a choice to
// leave Jira as it is goes, and notes that Jira reached the merged status once it did. It answers
// {key, jira}, or 502 {key, error, jira} when Jira cannot take the issue there; 400 for a key that
// names no Jira issue, 409 for a ticket not merged, 503 without twg or a merged status.
func (o *TicketOps) handleJiraMerged(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	t, code, err := o.LedgerEntry(v.Get("key"))
	switch {
	case err != nil:
		httpx.HTTPErr(w, code, err)
		return
	case !keyspkg.JiraKeyRe.MatchString(t.Key):
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("%s names no Jira issue", t.Key))
		return
	case !o.Jira.Enabled():
		httpx.HTTPErr(w, http.StatusServiceUnavailable, jira.ErrJiraOff)
		return
	}
	wf := o.S.Cfg.EffectiveJiraWorkflow()
	goal, ok := wf.WalkGoal(keyspkg.StatusMerged)
	if !ok {
		httpx.HTTPErr(w, http.StatusServiceUnavailable, errMergeOff)
		return
	}
	if !o.WaitCLI(w, r) {
		return
	}
	defer o.UnlockCLI()
	t, code, err = o.LedgerEntry(t.Key) // again: a move may have run meanwhile
	switch {
	case err != nil:
		httpx.HTTPErr(w, code, err)
		return
	case t.Status != keyspkg.StatusMerged:
		httpx.HTTPErr(w, http.StatusConflict, fmt.Errorf("%s is %s on the board, not merged: moving it to the %s lane takes its issue to %s", t.Key, t.Status,
			wf.LaneName(keyspkg.StatusMerged), goal.Name))
		return
	}
	o.Merges.Forget(t.Key)
	step := o.Jira.WalkTo(context.WithoutCancel(r.Context()), t.Key, goal) // a client that leaves does not stop a move halfway
	o.Jira.Changed(t.Key)
	if !step.OK() {
		why := "could not move " + t.Key + " to " + goal.Name + ": " + strings.TrimRight(step.Output, ". ")
		httpx.WriteJSONCode(w, http.StatusBadGateway, jiraMergedAnswer{Key: t.Key, Error: why, Jira: step})
		return
	}
	o.Merges.Reached(t.Key)
	httpx.WriteJSON(w, jiraMergedAnswer{Key: t.Key, Jira: step})
}

const journalKindJiraMerge = "jira-merge"
