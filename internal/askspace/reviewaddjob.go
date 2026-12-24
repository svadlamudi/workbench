//go:build darwin || linux

package askspace

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
)

// An add is a job of the activity store (activity.Jobs, kind review.add): its record is the line the
// bell lists, the dialog watches and every tab reads, and says what the add is at in the words the
// board's dialog uses (reviewboardutil addLine, addParts, addEnd); GET /api/reviews/adds stays the
// board's detailed read of its cards. Stop cancels the add's steps: what was read and started stays,
// and a card left unread or unstarted fails with Retry. Retry, from the list, runs every step of the
// add that failed again; after a restart, which ends the record failed, it makes the add anew from
// the request that started it.

const addJobName = "review.add"

// addUsually is how long an add usually takes, said under its line.
const addUsually = time.Minute

// addKind is the review.add kind the runner is told of.
func (ra *reviewAdds) addKind() activity.JobKind {
	return activity.JobKind{Stop: true, Again: ra.again}
}

// again is Retry of an add's record: the add as this Workbench holds it, its failed steps run again;
// or, after a restart, the add made anew of the request that started it.
func (ra *reviewAdds) again(_ *http.Request, r activity.Record, kept *activity.Request) (activity.RunFunc, error) {
	ra.mu.Lock()
	defer ra.mu.Unlock()
	for _, j := range ra.adds {
		if j.Record != r.ID {
			continue
		}
		if j.Busy {
			return nil, errors.New("it is running already")
		}
		ra.resetFailedLocked(j)
		j.Tries++
		j.Changed = ra.now()
		j.Busy = true
		return ra.runFor(j), nil
	}
	var in addRequest
	if err := json.Unmarshal(kept.Body, &in); err != nil {
		return nil, fmt.Errorf("its request cannot be read again: %w", err)
	}
	j, err := ra.makeLocked(in, kept.Body)
	if err != nil {
		return nil, err
	}
	j.Record = r.ID
	ra.keepLocked(j)
	j.Busy = true
	return ra.runFor(j), nil
}

// resetFailedLocked has every step of j that failed run again: its Slack read, and each failed card's
// read or start. Under mu.
func (ra *reviewAdds) resetFailedLocked(j *addJob) {
	if j.Slack != nil && (j.Slack.State == addFailed || j.Slack.State == addEmpty) {
		j.Slack.State, j.Slack.Error, j.Slack.MCP = addReading, "", nil
	}
	for _, c := range j.Cards {
		if c.State == addFailed {
			resetCard(c)
		}
	}
}

// resetCard has a failed card's step run again: its read, or its space's start from where it stopped.
func resetCard(c *addCard) {
	switch c.Step {
	case addStepRead:
		c.State = addReading
		for _, p := range c.PRs {
			if p.State != addRead {
				p.State, p.Error = addReading, ""
			}
		}
	default:
		c.State = addRead
	}
	c.Step, c.Error = "", ""
}

// goLocked has j's steps run as its job unless they run already, which picks up what changed: the
// job is started the first time, and run again under the same record after (a retry). Under mu.
func (ra *reviewAdds) goLocked(j *addJob) {
	if j.Busy {
		return
	}
	j.Busy = true
	if j.Record != "" {
		if _, err := ra.jobs.Again(j.Record, ra.runFor(j)); err == nil {
			return
		}
	}
	r, _, err := ra.jobs.Start(activity.Spec{
		Name: addJobName, Key: addKeyOf(j), Place: &activity.Place{View: "board", Ref: "review"}, Text: addWhat(j), Usually: addUsually,
		Go:      &activity.Go{Label: "Show on Board", View: "board", Args: json.RawMessage(`{"mode":"review"}`)},
		Request: &activity.Request{Method: http.MethodPost, URL: "/api/reviews/adds", Body: j.body},
	}, ra.runFor(j))
	if err != nil {
		j.Busy = false
		return
	}
	j.Record = r.ID
}

// runFor is j's job: its steps, its record told how it stands after each, then how it ended.
func (ra *reviewAdds) runFor(j *addJob) activity.RunFunc {
	return func(ctx context.Context, run *activity.Run) (activity.Result, error) {
		ra.work(ctx, j, run)
		ra.mu.Lock()
		defer ra.mu.Unlock()
		// stopped only where Stop left something undone: a step that finished all the same lands
		return addResult(j, ctx.Err() != nil && ra.stopLocked(j))
	}
}

// stopLocked ends what an add had left to do once it was stopped: each card not read or started
// fails at that step, with Retry, and a Slack thread not read fails. It reports whether anything was
// left. Under mu.
func (ra *reviewAdds) stopLocked(j *addJob) bool {
	left := false
	if j.Slack != nil && j.Slack.State == addReading {
		j.Slack.State, j.Slack.Error = addFailed, "Stopped before the thread was read"
		left = true
	}
	for _, c := range j.Cards {
		switch {
		case c.State == addReading:
			c.State, c.Step, c.Error = addFailed, addStepRead, "Stopped before its PRs were read"
			for _, p := range c.PRs {
				if p.State == addReading {
					p.State = addUnread
				}
			}
			left = true
		case c.State == addStarting, c.State == addRead && j.Start:
			c.State, c.Step, c.Error = addFailed, addStepStart, "Stopped before its review started"
			left = true
		}
	}
	j.Changed = ra.now()
	return left
}

// publishLocked tells j's record how the add stands: its words, its step, its count and its cards.
// Under mu.
func (ra *reviewAdds) publishLocked(j *addJob, run *activity.Run) {
	parts := addParts(j)
	n, of := 0, 0
	if len(parts) > 1 {
		of = len(parts)
		for _, p := range parts {
			if p.State != addReading && p.State != addStarting {
				n++
			}
		}
	}
	run.Say(addWhat(j))
	run.Step(addStep(j, parts))
	run.Count(n, of)
	run.Parts(parts)
}

// ---- the words, as the board's dialog says them (reviewboardutil.js)

func addPlural(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", word)
	}
	return fmt.Sprintf("%d %ss", n, word)
}

// addLiveCards are an add's cards that were not removed.
func addLiveCards(j *addJob) []*addCard {
	var out []*addCard
	for _, c := range j.Cards {
		if c.State != "gone" {
			out = append(out, c)
		}
	}
	return out
}

// addPRCount is how many pull requests an add's cards hold, those of yours left out.
func addPRCount(j *addJob) int {
	return addCount(j, func(p *addPR) bool { return p.State != addYours })
}

// addYoursCount is how many pull requests of yours an add left out.
func addYoursCount(j *addJob) int {
	return addCount(j, func(p *addPR) bool { return p.State == addYours })
}

func addCount(j *addJob, counts func(*addPR) bool) int {
	seen := map[string]bool{}
	for _, c := range addLiveCards(j) {
		for _, p := range c.PRs {
			if counts(p) {
				seen[addNormURL(p.URL)] = true
			}
		}
	}
	return len(seen)
}

// addYoursLeft says what an add left out of yours, after what it did: addEnd's words.
func addYoursLeft(j *addJob) string {
	if n := addYoursCount(j); n > 0 {
		return fmt.Sprintf(" · %d of yours left out", n)
	}
	return ""
}

// addNothing says an add that held only PRs of yours added nothing, "" for one that added some.
func addNothing(j *addJob) string {
	n := addYoursCount(j)
	if n == 0 || addPRCount(j) > 0 {
		return ""
	}
	if n == 1 {
		return "Nothing added: that PR is yours, not for review"
	}
	return "Nothing added: those PRs are yours, not for review"
}

// addKeyOf is the key an add's record is about: its first card's.
func addKeyOf(j *addJob) string {
	for _, c := range addLiveCards(j) {
		if c.Key != "" {
			return c.Key
		}
	}
	return ""
}

// addWhat is what an add does: addLine's what.
func addWhat(j *addJob) string {
	if j.Slack != nil && j.Slack.State == addReading {
		return "Adding the Slack thread's PRs"
	}
	verb := "Adding"
	if j.Start {
		verb = "Adding and starting"
	}
	return verb + " " + addPlural(addPRCount(j), "PR")
}

// addStep is what an add is at: addLine's step.
func addStep(j *addJob, parts []activity.Part) string {
	if j.Slack != nil && j.Slack.State == addReading {
		return "reading the thread"
	}
	var reading []string
	for _, p := range parts {
		if p.State == addStarting {
			return "starting " + p.Key + "'s review"
		}
		if p.State == addReading {
			reading = append(reading, p.Key)
		}
	}
	switch len(reading) {
	case 0:
		return ""
	case 1:
		return "reading " + reading[0] + " from GitHub"
	}
	return "reading " + addPlural(len(reading), "card") + " from GitHub"
}

// addParts are an add's cards as its record lists them: addParts' name and words.
func addParts(j *addJob) []activity.Part {
	var out []activity.Part
	for _, c := range addLiveCards(j) {
		words := "On the review board"
		switch c.State {
		case addReading:
			n := 0
			for _, p := range c.PRs {
				if p.State == addReading {
					n++
				}
			}
			if n == 0 {
				n = len(c.PRs)
			}
			words = "Reading " + addPlural(n, "PR") + "…"
		case addStarting:
			words = "Starting the review…"
		case addStarted:
			words = "Review started"
			if c.Terminal != "" {
				words = "Review started, its reviewer running"
			}
		case addFailed:
			words = addCardError(c)
		case addYours:
			words = "Yours · not for review"
		}
		out = append(out, activity.Part{Key: addCardName(c), Text: words, State: c.State})
	}
	return out
}

var addCloneRe = regexp.MustCompile(`(?i)the origin of (\S+) is no GitHub repo`)

// addCardError words why a card stopped: a start's failure as startError says it.
func addCardError(c *addCard) string {
	e := strings.TrimSpace(c.Error)
	if c.Step != addStepStart {
		if e == "" {
			return "It stopped with no reason given."
		}
		return e
	}
	switch {
	case regexp.MustCompile(`(?i)GitHub is off|\bgh\b.*(PATH|not found|not installed)`).MatchString(e):
		return "The review could not start: the GitHub CLI (gh) was not found. Install it, or put it on your PATH, then start again."
	case addCloneRe.MatchString(e):
		return "The review could not start: your clone " + addCloneRe.FindStringSubmatch(e)[1] + " does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again."
	case regexp.MustCompile(`(?i)not signed in|gh auth login|authentication`).MatchString(e):
		return "The review could not start: GitHub needs a sign-in. Run gh auth login in a terminal, then start again."
	case e == "":
		return "The review could not start: the server gave no reason"
	}
	return "The review could not start: " + e
}

// addSlackError words a Slack read that failed, as slackFailure does.
func addSlackError(s *addSlack) string {
	if s.MCP != nil && s.MCP["server"] != "" {
		if s.MCP["status"] == "failed" {
			return s.MCP["server"] + " is not connected. Run /mcp in a Claude Code terminal, reconnect it, then try again."
		}
		return "Sign in to " + s.MCP["server"] + " to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again."
	}
	if strings.HasPrefix(s.Error, "Stopped") {
		return s.Error
	}
	return "Cannot read the message: " + s.Error
}

// addResult is how an add ended, as addEnd says it: the reviews it started, or what stopped. An add
// left with nothing (every card removed, its thread forgotten) is dropped from the list. stopped: it
// was stopped, and says how far it got.
func addResult(j *addJob, stopped bool) (activity.Result, error) {
	cards := addLiveCards(j)
	if len(cards) == 0 && j.Slack == nil {
		return activity.Result{Drop: true}, nil
	}
	res := activity.Result{Go: &activity.Go{Label: "Show on Board", View: "board", Args: json.RawMessage(`{"mode":"review"}`)}}
	if j.Slack != nil && j.Slack.React != "" && j.Slack.React != "added" {
		res.Also = "The cards are on the board, but " + j.Slack.React
	}
	if stopped {
		done := 0
		for _, c := range cards {
			if c.State == addStarted || (!j.Start && c.State == addRead) {
				done++
			}
		}
		res.Text = fmt.Sprintf("Stopped: added %d of %s", done, addPlural(len(cards), "card"))
		return res, context.Canceled
	}
	if j.Slack != nil && j.Slack.State == addEmpty {
		res.Text = "Not added: " + strings.ToLower(cmpOr(j.Slack.Error, "No PRs in that thread")[:1]) + cmpOr(j.Slack.Error, "No PRs in that thread")[1:]
		return res, errors.New(res.Text)
	}
	if j.Slack != nil && j.Slack.State == addFailed {
		res.Text = "The Slack thread: " + addSlackError(j.Slack)
		return res, errors.New(res.Text)
	}
	var failed, started []*addCard
	for _, c := range cards {
		switch c.State {
		case addFailed:
			failed = append(failed, c)
		case addStarted:
			started = append(started, c)
		}
	}
	switch {
	case len(failed) > 0:
		lead := ""
		if len(failed) > 1 {
			lead = fmt.Sprintf("%d of %d cards stopped. ", len(failed), len(cards))
		}
		res.Text = lead + addCardName(failed[0]) + ": " + addCardError(failed[0])
		return res, errors.New(res.Text)
	case addNothing(j) != "":
		res.Text = addNothing(j)
	case !j.Start:
		res.Text = "Added " + addPlural(addPRCount(j), "PR") + " to the review board" + addYoursLeft(j)
	case len(started) == 1:
		res.Text = "Started " + addCardName(started[0]) + "'s review"
		if started[0].Terminal != "" {
			res.Text += ", its reviewer running"
		}
		res.Text += addYoursLeft(j)
		res.Go = &activity.Go{Label: "Open review space", View: "workspace", Args: mustJSON(map[string]string{"path": started[0].Path})}
	default:
		names := make([]string, len(started))
		for i, c := range started {
			names[i] = addCardName(c)
		}
		res.Text = "Started " + addPlural(len(started), "review") + ": " + strings.Join(names, ", ") + addYoursLeft(j)
	}
	return res, nil
}

func cmpOr(s, or string) string {
	if s != "" {
		return s
	}
	return or
}

func mustJSON(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}
