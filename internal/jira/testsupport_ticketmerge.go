//go:build darwin || linux

package jira

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// MergesOnBoard has the next `ticket board --refresh` move the tickets of keys to merged, as when
// their PRs all merged, and no later one.
func (e *TicketEnv) MergesOnBoard(t *testing.T, keys ...string) (done func()) {
	t.Helper()
	for _, key := range keys {
		testkit.WriteFile(t, filepath.Join(e.Tickets, ".merge-"+key), "")
	}
	return func() {
		for _, key := range keys {
			if err := os.Remove(filepath.Join(e.Tickets, ".merge-"+key)); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// ReadsJira has the ledger read a ticket's issue in Jira as its twg has it now, as `ticket
// board --refresh` does, the ticket in status.
func (e *TicketEnv) ReadsJira(t *testing.T, key, status, category string) {
	t.Helper()
	e.Ticket(t, key, status, e.JiraStatus(t, key), category)
}

// WalkCalls are the twg calls of walks that twgLog holds: their lists, reads and moves, not the reads
// of the To Do lane and the epics a refresh makes first.
func WalkCalls(t *testing.T, twgLog string) []string {
	t.Helper()
	return slices.DeleteFunc(testkit.Joined(testkit.Invocations(t, twgLog)), func(c string) bool {
		return !strings.HasPrefix(c, "jira workitem transition ") && !strings.HasSuffix(c, " --fields "+mergeFields+" -o json")
	})
}

// WalkOf is the twg calls of a walk of key's issue that makes the transitions of ids, then lists and
// reads where it got to.
func WalkOf(key string, ids ...string) []string {
	var calls []string
	for _, id := range ids {
		calls = append(calls, testkit.MergeList(key), MergeRead(key), testkit.MergeMove(key, id))
	}
	return append(calls, testkit.MergeList(key), MergeRead(key))
}
