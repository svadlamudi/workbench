//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/httpx"
)

// The Board's Clean up as a job (design/bg-work/SPEC.md 3.1 and 3.7, the kind cleanup): POST
// /api/tickets/cleanup {keys, job: true}, once its dialog's confirm, answers 202 {job} at once and
// cleans the tickets up one at a time, as the ndjson run does (cleanupTicket). Its record counts them
// (n of m) and has a part per ticket (queued, running, done, failed or skipped), so that the Board's
// button and the list say "Cleaning up 3 of 7" in every tab and a ticket left alone keeps why on its
// card. It ends done when every ticket was cleaned up, failed saying how many were left alone (Retry
// runs those again), or stopped between tickets, keeping those cleaned up. Its result is the run's
// lines. A ticket another job holds refuses the start (409).

const cleanupJobName = "cleanup"

// Part states of a cleanup's tickets.
const (
	partQueued  = "queued"
	partRunning = "running"
	partDone    = "done"
	partFailed  = "failed"
	partSkipped = "skipped" // not reached: the run was stopped first
)

func (o *TicketOps) cleanupKind() activity.JobKind {
	return activity.JobKind{Stop: true, Again: o.againCleanup, Holds: cleanupHolds}
}

func cleanupText(keys []string) string {
	if len(keys) == 1 {
		return "Cleaning up " + keys[0]
	}
	return fmt.Sprintf("Cleaning up %d tickets", len(keys))
}

// startCleanup answers POST /api/tickets/cleanup {keys, job: true}.
func (o *TicketOps) startCleanup(w http.ResponseWriter, keys []string) {
	if len(keys) == 0 {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("name the tickets to clean up in keys"))
		return
	}
	body, _ := json.Marshal(map[string]any{"keys": keys})
	rec, _, err := o.jobs.Start(activity.Spec{
		Name: cleanupJobName, Text: cleanupText(keys), Usually: time.Duration(len(keys)) * 8 * time.Second,
		Place: &activity.Place{View: "board", Ref: "cleanup"}, Lock: slices.Clone(keys),
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/tickets/cleanup", Body: body},
		Go:      &activity.Go{Label: "Show on Board", View: "board"},
		Of:      len(keys), Parts: queuedParts(keys), // its rows, count and cards' lines from its first record
	}, o.cleanupRun(keys, false, nil))
	var refused *activity.Refused
	switch {
	case errors.As(err, &refused):
		httpx.HTTPErr(w, http.StatusConflict, err)
	case err != nil:
		httpx.HTTPErr(w, http.StatusServiceUnavailable, err)
	default:
		httpx.WriteJSONCode(w, http.StatusAccepted, map[string]any{"job": rec})
	}
}

// queuedParts are a cleanup's tickets before it reaches any.
func queuedParts(keys []string) []activity.Part {
	parts := make([]activity.Part, len(keys))
	for i, key := range keys {
		parts[i] = activity.Part{Key: key, State: partQueued}
	}
	return parts
}

// againCleanup is Retry: the tickets the run left alone, or did not reach, again.
func (o *TicketOps) againCleanup(_ *http.Request, r activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	keys := cleanupLeft(r)
	if len(keys) == 0 {
		var in cleanupRequest
		if err := json.Unmarshal(kept.Body, &in); err != nil {
			return nil, err
		}
		return o.cleanupRun(in.Keys, true, nil), nil
	}
	return o.cleanupRun(keys, true, r.Job.Parts), nil
}

// cleanupLeft are the tickets of a cleanup's record not cleaned up: left alone, or not reached.
func cleanupLeft(r activity.Record) []string {
	var keys []string
	if r.Job != nil {
		for _, p := range r.Job.Parts {
			if p.State != partDone {
				keys = append(keys, p.Key)
			}
		}
	}
	return keys
}

// cleanupHolds is what a retried cleanup holds after a restart: its tickets.
func cleanupHolds(r activity.Record, kept *activity.Request) (string, []string) {
	if keys := cleanupLeft(r); len(keys) > 0 {
		return "", keys
	}
	var in cleanupRequest
	if kept == nil || json.Unmarshal(kept.Body, &in) != nil {
		return "", nil
	}
	return "", in.Keys
}

// cleanupRun cleans keys up one at a time, stopping between tickets when asked. Run again (Retry), a
// ticket that keeps no workspace any more counts as cleaned: the run a restart cut off cleaned it up.
func (o *TicketOps) cleanupRun(keys []string, again bool, before []activity.Part) activity.RunFunc {
	return func(ctx context.Context, j *activity.Run) (activity.Result, error) {
		j.Say(cleanupText(keys))
		done := 0
		o.countCleanups(keys, 1)
		defer func() { o.countCleanups(keys[done:], -1) }()
		parts, at, cleaned := runParts(keys, before)
		show := func() { j.Parts(slices.Clone(parts)) }
		j.Count(cleaned, len(parts))
		show()
		lines := []cleanupLine{}
		for i, key := range keys {
			if ctx.Err() != nil {
				break
			}
			parts[at[i]].State, parts[at[i]].Text = partRunning, "Cleaning up…"
			show()
			j.Step(key)
			line := o.cleanupTicket(context.WithoutCancel(ctx), key, false) // a ticket is never cut halfway
			if again && line.Already {
				line.OK, line.Reason = true, ""
			}
			o.countCleanups([]string{key}, -1)
			done++
			lines = append(lines, line)
			parts[at[i]] = cleanupPart(line)
			j.Count(cleaned+i+1, len(parts))
			show()
		}
		for i := done; i < len(keys); i++ {
			parts[at[i]].State, parts[at[i]].Text = partSkipped, "Not reached: the cleanup was stopped"
		}
		show()
		return cleanupResult(keys, lines, cleaned, done < len(keys))
	}
}

// runParts are a run's parts and where in them each of keys is: its tickets queued; for Retry
// (before, the record's parts), the ones cleaned up already kept as they were, in their places, and
// counted (cleaned).
func runParts(keys []string, before []activity.Part) (parts []activity.Part, at []int, cleaned int) {
	if len(before) == 0 {
		parts = queuedParts(keys)
		for i := range keys {
			at = append(at, i)
		}
		return parts, at, 0
	}
	place := map[string]int{}
	for _, p := range before {
		if p.State == partDone {
			parts = append(parts, p)
			cleaned++
			continue
		}
		if slices.Contains(keys, p.Key) {
			place[p.Key] = len(parts)
			parts = append(parts, activity.Part{Key: p.Key, State: partQueued})
		}
	}
	for _, key := range keys {
		if _, ok := place[key]; !ok {
			place[key] = len(parts)
			parts = append(parts, activity.Part{Key: key, State: partQueued})
		}
		at = append(at, place[key])
	}
	return parts, at, cleaned
}

// cleanupPart is a ticket's part once its cleanup ended.
func cleanupPart(l cleanupLine) activity.Part {
	if l.OK {
		text := "Cleaned up"
		switch {
		case l.Already:
			text = "Cleaned up already"
		case l.MarkDone && removedNothing(l):
			text = "Marked done; nothing to remove"
		case l.MarkDone:
			text = "Cleaned up and marked done"
		case removedNothing(l):
			text = "Nothing to remove"
		}
		return activity.Part{Key: l.Key, State: partDone, Text: text}
	}
	why := cmpOr(l.Reason, "not cleaned up")
	return activity.Part{Key: l.Key, State: partFailed, Text: "Not cleaned: " + why, Error: why}
}

func cmpOr(s, or string) string {
	if s == "" {
		return or
	}
	return s
}

// cleanupResult is how a cleanup ends: its words, counting the tickets a run Retry went on from had
// cleaned up (before), and its lines as its result.
func cleanupResult(keys []string, lines []cleanupLine, before int, stopped bool) (activity.Result, error) {
	var ok, not []string
	for _, l := range lines {
		if l.OK {
			ok = append(ok, l.Key)
		} else {
			not = append(not, l.Key)
		}
	}
	payload, _ := json.Marshal(lines)
	res := activity.Result{Result: payload}
	cleaned := cleanedText(lines)
	switch {
	case stopped:
		res.Text = fmt.Sprintf("Stopped: cleaned up %d of %d", before+len(ok), before+len(keys))
		if len(not) > 0 {
			res.Also = leftText(not)
		}
		return res, context.Canceled
	case len(not) > 0:
		if before+len(ok) > 0 {
			res.Text = fmt.Sprintf("Cleaned up %d of %d: %s", before+len(ok), before+len(keys), leftText(not))
		} else {
			res.Text = "Not cleaned: " + leftText(not)
		}
		if len(not) == 1 {
			res.Also = lines[slices.IndexFunc(lines, func(l cleanupLine) bool { return !l.OK })].Reason
		}
		return res, fmt.Errorf("%d not cleaned up", len(not))
	}
	res.Text = cleaned
	return res, nil
}

// cleanedText says what a cleanup that went through did: the tickets cleaned up, and those it found
// nothing to remove of said apart, so a ticket left as it was is never called cleaned up.
func cleanedText(lines []cleanupLine) string {
	var cleaned, empty []string
	for _, l := range lines {
		switch {
		case !l.OK:
		case removedNothing(l):
			empty = append(empty, l.Key)
		default:
			cleaned = append(cleaned, l.Key)
		}
	}
	nothing := "nothing to remove for " + keysText(empty)
	switch {
	case len(cleaned) == 0 && len(empty) == 0:
		return "Nothing was cleaned up"
	case len(cleaned) == 0:
		return "Nothing to remove for " + keysText(empty)
	case len(empty) == 0:
		return "Cleaned up " + keysText(cleaned)
	}
	return "Cleaned up " + keysText(cleaned) + "; " + nothing
}

// keysText names one or two tickets by key, more by how many.
func keysText(keys []string) string {
	if len(keys) <= 2 {
		return strings.Join(keys, " and ")
	}
	return fmt.Sprintf("%d tickets", len(keys))
}

// removedNothing reports a cleanup that went through and found nothing of the ticket to remove: its
// dry run listed nothing (or the ticket tool's "nothing to remove"), no terminal was killed and
// nothing else of the ticket ended.
func removedNothing(l cleanupLine) bool {
	if !l.OK || len(l.Killed) > 0 || len(l.Steps) == 0 {
		return false
	}
	for _, b := range l.Belongings {
		if b.Goes {
			return false
		}
	}
	return len(dryItems(l.Steps[0].Output)) == 0
}

// dryItems are what a `ticket clean --dry-run` lists under its first line, the tool's "nothing to
// remove" left out.
func dryItems(out string) []string {
	var items []string
	for i, l := range strings.Split(out, "\n") {
		if l = strings.TrimSpace(l); i > 0 && l != "" && l != "nothing to remove" {
			items = append(items, l)
		}
	}
	return items
}

func leftText(keys []string) string {
	if len(keys) == 1 {
		return keys[0] + " left alone"
	}
	return fmt.Sprintf("%d left alone", len(keys))
}
