//go:build darwin || linux

package main

// ticketreview.go: Jira following the board's tickets into review, as it follows them to the merged
// lane (ticketmerge.go), where the workflow names a review status (jira_workflow.review_status). A
// Jira ticket moved to in-review on the board (POST /api/tickets/status) has its issue walked forward
// to the review status first (toReviewStatus), with the same choice to move the card anyway leaving
// Jira as it is, which the refresh then leaves so too. A refresh walks there the issues of the tickets
// its ticket tool's board --refresh moved to in-review, their PRs marked ready on GitHub, retrying one
// that failed up to maxAutoMergeTries times, and never again once Jira had the issue there: the
// review notes, ~/.cache/workbench/jira-review.json, kept as the merge notes are. Ready for review, the
// PRs tab's and the agent's card's (markReady), moves the ticket whose PR it marked to in-review at
// once, once none of its open PRs is a draft any more, and walks its issue to the review status
// (readyTicket); a failure in Jira leaves GitHub as it is. A workflow of no review status leaves Jira
// as it is throughout.

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
)

const reviewNotesFile = "jira-review.json" // the review notes, beside the merge notes

// reviewNotesPath is where a server configured from a file keeps the review notes.
func reviewNotesPath(getenv func(string) string) string {
	return filepath.Join(filepath.Dir(todoCachePath(getenv)), reviewNotesFile)
}

// reviewCandidate reports whether a refresh takes a ticket's issue to the workflow's review status: a
// Jira ticket, never an nt- key, in review, whose issue the ledger last read short of there, or not at
// all, that the board refresh just moved to in-review (moved), or whose last try failed. A ticket whose
// note leaves its issue alone is none, and so is every ticket of a workflow of no review status.
func (w workflow) reviewCandidate(t ledgerTicket, moved bool, note mergeNote) bool {
	goal, follows := w.walkGoal(statusInReview)
	j := t.JiraSync
	switch {
	case !follows || t.Status != statusInReview || !jiraKeyRe.MatchString(t.Key) || note.leftAlone():
		return false
	case j != nil && j.Status != "" && goal.reached(j.Status, j.Category):
		return false
	}
	return moved || note.Tries > 0
}

// readyMove is what Ready for review did with the ticket of the pull request it marked (readyTicket):
// its key, its status on the board after it, its other open PRs still drafts, which hold it back,
// whether the user chose to leave its issue as it is, its issue's walk to the review status, or why
// the ticket could not move, and text, all that in words for the toast.
type readyMove struct {
	Key    string     `json:"key"`
	Status string     `json:"status"`
	Drafts []string   `json:"drafts,omitempty"`
	Leave  bool       `json:"leave,omitempty"`
	Error  string     `json:"error,omitempty"`
	Jira   *mergeStep `json:"jira,omitempty"`
	Text   string     `json:"text,omitempty"`

	goal string // the review status its issue walked to
}

// readyTicket follows a pull request marked ready for review on the board and in Jira. The ticket of
// the ledger that records it, once none of its other open PRs is a draft, as GET /api/prs reads them,
// moves from pr-open to in-review (the ticket tool's set KEY status in-review, as the refresh would),
// which forgets its notes; then a Jira ticket in review has its issue walked forward to the workflow's
// review status (toReviewStatus), unless the user chose to leave it as it is, noting that Jira reached
// it, or, when it failed, a try for the refresh to make again; a workflow of no review status, or
// Jira off, leaves the issue as it is. One with another draft, or a PR that cannot be read, moves
// nothing yet: the refresh moves it once GitHub has them ready. It holds the CLI lock as a move does,
// going by the ledger entry read again under it, within o.timeout. nil for a pull request no ticket
// records, and without a ticket tool, which moves the tickets.
func (p *prOps) readyTicket(ctx context.Context, prURL string) *readyMove {
	o := p.o
	if o.s.cfg.ticketCLI() == "" {
		return nil
	}
	tickets := p.ledgerTickets()
	i := slices.IndexFunc(tickets, func(t ledgerTicket) bool { return recordsPR(t, prURL) })
	if i < 0 {
		return nil
	}
	m := &readyMove{Key: tickets[i].Key, Status: tickets[i].Status}
	defer func() { m.Text = m.words() }()
	if m.Drafts = p.draftsOf(ctx, tickets[i], prURL); len(m.Drafts) > 0 {
		return m
	}
	ctx, cancel := context.WithTimeout(ctx, o.timeout)
	defer cancel()
	if o.lockCLI(ctx) != nil {
		m.Error = "gave up waiting for another ticket command; the next refresh moves it"
		return m
	}
	defer o.unlockCLI()
	t, _, err := o.ledgerEntry(m.Key)
	if err != nil {
		m.Error = err.Error()
		return m
	}
	m.Status = t.Status
	if t.Status == statusPROpen {
		if st := o.runCLI(ctx, "set", t.Key, "status", statusInReview); !st.ok() {
			m.Error = "could not move it to " + statusInReview + ": " + headLine(st.Output)
			return m
		}
		m.Status = statusInReview
		o.setNote(t.Key, "")
		o.merges.forget(t.Key)
		o.reviews.forget(t.Key)
	}
	review := o.s.cfg.jiraWorkflow().review
	if m.Status != statusInReview || !jiraKeyRe.MatchString(t.Key) || !o.jira.enabled() || review == "" {
		return m
	}
	if m.Leave = o.reviews.note(t.Key).Leave; m.Leave {
		return m
	}
	step := o.jira.toReviewStatus(ctx, t.Key)
	o.jira.changed(t.Key)
	m.Jira, m.goal = &step, review
	if step.ok() {
		o.reviews.reached(t.Key)
	} else {
		o.reviews.failed(t.Key, step.Output)
	}
	return m
}

// recordsPR reports whether the ledger records pull request prURL for ticket t, in any repo.
func recordsPR(t ledgerTicket, prURL string) bool {
	for _, r := range t.Repos {
		if r.PR != "" && strings.EqualFold(r.PR, prURL) {
			return true
		}
	}
	return false
}

// draftsOf is the open PRs of ticket t, other than marked, that are drafts as GET /api/prs reads them,
// kept, else read now, and those it cannot read, which may be, named OWNER/REPO#N in order.
func (p *prOps) draftsOf(ctx context.Context, t ledgerTicket, marked string) []string {
	var drafts []string
	for _, r := range t.Repos {
		if r.PR == "" || strings.EqualFold(r.PR, marked) || r.State != "" && r.State != "OPEN" {
			continue
		}
		if row := p.get(ctx, r.PR, false); row.Error != "" || row.State == "OPEN" && row.Draft {
			drafts = append(drafts, fmt.Sprintf("%s#%d", prRowOf(r.PR).Repo, prRowOf(r.PR).Number))
		}
	}
	slices.Sort(drafts)
	return drafts
}

// words says what Ready for review did with the ticket, following its own words: " · Jira: In
// Progress → In Review", or why its issue did not move.
func (m *readyMove) words() string {
	switch {
	case len(m.Drafts) > 0:
		return fmt.Sprintf(" · %s waits for %s, still a draft, before Jira moves", m.Key, andList(m.Drafts))
	case m.Error != "":
		return fmt.Sprintf(" · %s did not move: %s", m.Key, strings.TrimRight(m.Error, ". "))
	case m.Leave:
		return " · Jira left as it is, as you chose"
	case m.Jira == nil:
		return ""
	case !m.Jira.ok():
		return fmt.Sprintf(" · Jira could not move %s to %s: %s", m.Key, m.goal, strings.TrimRight(m.Jira.Output, ". "))
	case len(m.Jira.Statuses) > 1:
		return " · Jira: " + strings.Join(m.Jira.Statuses, " → ")
	}
	return " · Jira: " + m.Jira.Output
}
