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
	"path/filepath"
)

const reviewNotesFile = "jira-review.json" // the review notes, beside the merge notes

// reviewNotesPath is where a server configured from a file keeps the review notes.
func reviewNotesPath(getenv func(string) string) string {
	return filepath.Join(filepath.Dir(todoCachePath(getenv)), reviewNotesFile)
}
