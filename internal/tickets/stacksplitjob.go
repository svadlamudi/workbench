//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
)

// A split is a job of the activity store (kind stack.split, design/bg-work/SPEC.md 4, class A): POST
// /api/stacks/split answers 202 {job} once everything that refuses it was checked (the refusals stay
// in the form), and the job ends the terminals inside the group, finds the PRs and moves the
// worktrees, its result the split's answer as the route gave it before. It has no Stop: a worktree
// is not left half moved. Retry runs the split again from its kept request, through every check again.

const splitJobName = "stack.split"

// splitUsually is how long a split usually takes, said under its line.
const splitUsually = 30 * time.Second

// splitWhat is a split's line while it runs.
func splitWhat(p *stackSplit) string { return fmt.Sprintf("Splitting %s off to %s", p.group, p.key) }

// splitArgs is Open's place: the new workspace.
func splitArgs(path string) json.RawMessage {
	b, _ := json.Marshal(map[string]string{"path": path})
	return b
}

// splitKept is the request a split keeps for Retry: the key it resolved to, never create, so that a
// retry does not make a second issue.
func splitKept(in stackSplitRequest, p *stackSplit) []byte {
	b, _ := json.Marshal(stackSplitRequest{WS: in.WS, Group: in.Group, Key: p.key, Title: p.title, Force: in.Force})
	return b
}

// splitResult is how a split ended, as its record says it: done, "Split G4 off to nt-…", with what it
// did not finish after the move as its also (the split went through: it ends done, and the bell shows
// that caveat neutral on its row, with its key and Open workspace); failed, "Not split: <why>"; its
// answer the result.
func splitResult(p *stackSplit, ans stackSplitAnswer) activity.Result {
	raw, _ := json.Marshal(ans)
	if ans.Error != "" {
		return activity.Result{Text: "Not split: " + ans.Error, Result: raw}
	}
	return activity.Result{Text: fmt.Sprintf("Split %s off to %s", p.group, p.key), Also: splitCaveat(ans.Notes), Result: raw}
}

// splitFails word, plainly, the steps a split may fail at after the worktrees moved (stacksplit.go's
// notes); a note none matches is news of what it did (terminals ended, runs left), no failure.
var splitFails = []struct {
	re    *regexp.Regexp
	words string
}{
	{regexp.MustCompile(` failed: `), "a ticket tool command failed"},
	{regexp.MustCompile(`PR was not looked up`), "a PR could not be looked up"},
	{regexp.MustCompile(`^go\.work: `), "the Go workspace file was not updated"},
	{regexp.MustCompile(`ledger still names`), "the ticket it came from still lists it"},
	{regexp.MustCompile(`\bstays?: `), "something was left behind"},
}

// splitCaveat is what a split that went through did not finish after the move: "But " the steps in
// plain words, then what each said; "" when every note is news.
func splitCaveat(notes []string) string {
	var failed, said []string
	for _, n := range notes {
		for _, f := range splitFails {
			if !f.re.MatchString(n) {
				continue
			}
			said = append(said, strings.TrimSuffix(n, "."))
			if !slices.Contains(failed, f.words) {
				failed = append(failed, f.words)
			}
			break
		}
	}
	if len(failed) == 0 {
		return ""
	}
	list := failed[0]
	if len(failed) > 1 {
		list = strings.Join(failed[:len(failed)-1], ", ") + " and " + failed[len(failed)-1]
	}
	return "But " + list + ". " + strings.Join(said, ". ") + "."
}

// again is Retry of a split's record: its kept request checked again as a new split would be, the
// group and key held again; a check that refuses refuses the retry.
func (sp *stackSplits) again(_ *http.Request, _ activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	o := TicketOpsOf(sp.s)
	if o == nil {
		return nil, errors.New("splitting a stack runs git with the ticket routes, which this server lacks")
	}
	var in stackSplitRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, fmt.Errorf("its request cannot be read again: %w", err)
	}
	p, terminals, runs, release, no := sp.prepare(context.Background(), o, in)
	if no != nil {
		return nil, no
	}
	return sp.runFor(o, p, terminals, runs, release), nil
}
