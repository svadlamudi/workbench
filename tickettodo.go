//go:build darwin || linux

package main

import (
	"cmp"
	"context"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// POST /api/tickets/todo takes a ticket back to To Do, as dropping its card on the board's To Do lane
// does: its Jira issue back to the workflow's reopen status while Jira is on (with Jira off the issue
// is left as it is), its terminals killed (and any other with a pane in its space), its space and its
// branches gone (`clean KEY --reset`), and the ticket off the working lanes. A Jira ticket is
// archived, so that To Do lists its issue again while it is assigned to you; a no-ticket item, which
// has no issue, stays in the ledger in status todo with its brief, for To Do to list as a card of its
// own. Its docs and QA captures in the space's docs folder go with the
// space, those in docs_dir stay, a no-ticket item's brief among them (one the space's docs folder held
// is moved there), and the review of its space, draft comments and all, is set aside beside the
// ticket tool's backups.

// Why POST /api/tickets/todo leaves a ticket as it is, as its 409's error says.
const (
	todoAlready    = "todo"       // it is in To Do already
	todoFinished   = "finished"   // merged or done
	todoOpenPRs    = "open-prs"   // a PR of it is open
	todoBlocked    = "blocked"    // its cleanup is blocked, and force was not asked for
	todoBusy       = "busy"       // a terminal of it is at work, and stopBusy was not asked for
	todoSubmitting = "submitting" // a submit, review round or close-out of it runs
)

// A ledger repo's state of its PR, as `ticket board --refresh` reads it from GitHub; "" until a refresh
// has, as for the draft PRs of a partial approval.
const (
	ledgerPROpen   = "OPEN"
	ledgerPRMerged = "MERGED"
	ledgerPRClosed = "CLOSED"
)

// Where the ticket tool keeps what `clean --force` discards, in the ledger dir, and how it stamps the
// names there (date +%Y%m%d-%H%M%S); the review of a ticket back in To Do goes beside them.
const (
	ticketBackups = ".backups"
	backupStamp   = "20060102-150405"
)

// todoRefusal is why POST /api/tickets/todo leaves a ticket as it is: its 409 {error, detail}.
type todoRefusal struct {
	Reason string `json:"error"`
	Detail string `json:"detail,omitempty"`
}

// todoPreview is POST /api/tickets/todo's dry run: what `ticket clean KEY --reset --dry-run` says,
// the terminals that end (todoTerminals), those of them not the ticket's but working in its space
// (inSpace) and those at work (busy), which only stopBusy lets it kill, what else the ticket leaves,
// which goes with it (belongings, ticketEnds.preview), and a Jira ticket's issue as Jira says it is
// now, while Jira is on; a no-ticket item has none.
type todoPreview struct {
	cleanPreview
	InSpace []string  `json:"inSpace"`
	Busy    []string  `json:"busy"`
	Jira    *jiraBack `json:"jira,omitempty"`
}

// todoResult is what POST /api/tickets/todo did: its steps, in order, up to the first that failed,
// the terminals it killed, and once the ticket is back in To Do, where it kept what it set aside
// (notes) and what of that failed (warnings), which fails nothing.
type todoResult struct {
	cleanResult
	Notes    []string `json:"notes"`
	Warnings []string `json:"warnings"`
}

// handleTodo is POST /api/tickets/todo {key, dryRun?, force?, stopBusy?}. A ledger ticket of a Jira
// key or an nt- key (else 400) goes back to To Do, unless it is there already (409 {error: "todo"}),
// finished (409 {error: "finished"}) or may have a PR open (409 {error: "open-prs", detail}, as
// todoRefused says). A dry run answers {ok, steps, sessions, inSpace, busy, jira?}: `clean KEY
// --reset --dry-run`, the terminals that end, those of them working in its space without being the
// ticket's, those at work, and for a Jira key while Jira is on the issue's {status, category, moves,
// error?}. Else it takes backToTodo's steps and answers {ok, steps, killed, notes, warnings}, ok once
// the ticket is off the working lanes, or 409 {error: "blocked" or "busy", detail} having changed
// nothing; 409 {error: "submitting", detail} while a submit, review round or close-out of the ticket
// runs, whose slot the run holds. A refusal comes at once; otherwise it waits for the CLI lock, holds
// it throughout and reads the ledger entry again under it.
func (o *ticketOps) handleTodo(w http.ResponseWriter, r *http.Request) {
	v, err := requestValues(r)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	var flags [3]bool
	for i, name := range []string{"dryRun", "force", "stopBusy"} {
		if flags[i], err = boolValue(v, name); err != nil {
			httpErr(w, http.StatusBadRequest, err)
			return
		}
	}
	dryRun, force, stopBusy := flags[0], flags[1], flags[2]
	t, code, err := o.ledgerEntry(v.Get("key"))
	switch {
	case err != nil:
		httpErr(w, code, err)
		return
	case !isNoTicketKey(t.Key) && !jiraKeyRe.MatchString(t.Key):
		httpErr(w, http.StatusBadRequest, fmt.Errorf("%s is neither a Jira key nor a no-ticket key", t.Key))
		return
	}
	wf := o.s.cfg.jiraWorkflow()
	if refusal := todoRefused(t, wf); refusal != nil {
		writeJSONCode(w, http.StatusConflict, refusal)
		return
	}
	if !o.waitCLI(w, r) {
		return
	}
	defer o.unlockCLI()
	t, code, err = o.ledgerEntry(t.Key) // again: a refresh or another command may have changed it meanwhile
	if err != nil {
		httpErr(w, code, err)
		return
	}
	if refusal := todoRefused(t, wf); refusal != nil {
		writeJSONCode(w, http.StatusConflict, refusal)
		return
	}
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop it halfway
	if dryRun {
		writeJSON(w, o.previewTodo(ctx, t))
		return
	}
	if held, free := o.claimSubmit(t.Key, t.Key+" is going back to "+wf.laneName(statusTodo)); !free {
		writeJSONCode(w, http.StatusConflict, todoRefusal{Reason: todoSubmitting, Detail: held})
		return
	}
	defer o.releaseSubmit(t.Key)
	res, refusal := o.backToTodo(ctx, t, force, stopBusy)
	if refusal != nil {
		writeJSONCode(w, http.StatusConflict, refusal)
		return
	}
	writeJSON(w, res)
}

// todoRefused says why a ticket cannot go back to To Do, nil when it can: it is there already, it is
// finished, or a PR of it may be open. The ledger tells by the PRs it records: one open, or one not
// refreshed since it was recorded, as a partial approval records the draft PRs it opens while the
// ticket still awaits review; a partial approval whose PRs are not recorded yet; and statuses pr-open
// and in-review, unless the ledger records the state of a PR, all of them merged or closed by then.
// The lanes are named as the workflow names them.
func todoRefused(t ledgerTicket, w workflow) *todoRefusal {
	switch t.Status {
	case statusTodo:
		return &todoRefusal{Reason: todoAlready, Detail: t.Key + " is in " + w.laneName(statusTodo) + " already"}
	case statusMerged, statusDone:
		return &todoRefusal{Reason: todoFinished, Detail: t.Key + " is " + t.Status}
	}
	var open []string
	recorded, ended := 0, 0
	for _, name := range slices.Sorted(maps.Keys(t.Repos)) {
		r := t.Repos[name]
		if r.PR != "" {
			recorded++
		}
		switch {
		case r.State == ledgerPROpen:
			open = append(open, cmp.Or(r.PR, name))
		case r.PR == "":
		case r.State == ledgerPRMerged || r.State == ledgerPRClosed:
			ended++
		default:
			open = append(open, r.PR+" (not refreshed yet)")
		}
	}
	switch {
	case len(open) > 0:
		return &todoRefusal{Reason: todoOpenPRs, Detail: t.Key + " has open PRs: " + strings.Join(open, ", ") + "; close them first"}
	case t.Review == ledgerReviewPartial && recorded == 0:
		return &todoRefusal{Reason: todoOpenPRs, Detail: t.Key + " was partly approved, and the draft PRs that opens are not recorded yet; refresh once they are"}
	case (t.Status == statusPROpen || t.Status == statusInReview) && ended == 0:
		return &todoRefusal{Reason: todoOpenPRs, Detail: t.Key + " is " + t.Status + " with no PR state recorded; refresh, or move it out of " +
			w.laneName(statusInReview) + " first"}
	}
	return nil
}

// previewTodo previews taking a ticket back to To Do, changing nothing. Its jobs at work count among
// busy, as only stopBusy stops them.
func (o *ticketOps) previewTodo(ctx context.Context, t ledgerTicket) todoPreview {
	st := o.runCLI(ctx, "clean", t.Key, "--reset", "--dry-run")
	sessions, inSpace, _ := o.todoTerminals(t.Key)
	ends := o.endsOf(ctx, t, sessions, inSpace, true)
	busy := append(slices.Clone(ends.busy), ends.jobNames()...)
	if busy == nil {
		busy = []string{}
	}
	p := todoPreview{cleanPreview: cleanPreview{OK: st.ok(), Steps: []cliStep{st}, Sessions: append([]string{}, sessions...), Belongings: ends.preview(true)},
		InSpace: append([]string{}, inSpace...), Busy: busy}
	if !isNoTicketKey(t.Key) && o.jira.enabled() {
		p.Jira = o.jira.openPreview(ctx, t.Key)
	}
	return p
}

// backToTodo takes a ticket back to To Do, from its ledger entry as read under the CLI lock, which the
// caller holds with the ticket's submit slot. Its steps, stopping at the first that fails:
//  1. `clean KEY --reset --dry-run` again, then a look at what runs in the terminals that end
//     (todoTerminals) and at its jobs (endsOf): a cleanup blocked without force, or a terminal or a
//     job at work without stopBusy, is a refusal, and nothing changed;
//  2. for a Jira key, while Jira is on, its issue back to the reopen status (toOpen); with Jira off
//     the issue is left as it is;
//  3. its jobs stopped, which res tells of at once, and those terminals killed, as listed then, as
//     their space goes;
//  4. `clean KEY --reset`, with --force when asked and blocked, then the rest of what the ticket
//     leaves ended (endRest; the review set aside, which res's notes say, and what the reset left of
//     the dev env lock given up);
//  5. `archive KEY`, or for an nt- key `set KEY status todo`.
//
// Then it forgets what it kept of the ticket (forgetTodo), and of a Jira key the issue as read, the To
// Do lane fetched again soon. A run after one that failed takes up where that one failed: Jira finds
// the issue reopened, the terminals gone count as killed, and the cleanup finds nothing left to
// remove.
func (o *ticketOps) backToTodo(ctx context.Context, t ledgerTicket, force, stopBusy bool) (todoResult, *todoRefusal) {
	res := todoResult{cleanResult: cleanResult{Steps: []cliStep{}, Killed: []string{}}, Notes: []string{}, Warnings: []string{}}
	step := func(st cliStep) bool {
		res.Steps = append(res.Steps, st)
		return st.ok()
	}
	run := func(args ...string) bool { return step(o.runCLI(ctx, args...)) }
	if !run("clean", t.Key, "--reset", "--dry-run") {
		return res, nil
	}
	dry := res.Steps[0]
	blocked := strings.Contains(dry.Output, cleanBlockedBy)
	if blocked && !force {
		return res, &todoRefusal{Reason: todoBlocked, Detail: dry.Output}
	}
	names, inSpace, err := o.todoTerminals(t.Key)
	if err != nil {
		step(cliStep{Cmd: "tmux list-panes -a", ExitCode: 1, Output: err.Error()})
		return res, nil
	}
	ends := o.endsOf(ctx, t, names, inSpace, true)
	if work := ends.atWork(); (len(ends.busy) > 0 || work != "") && !stopBusy {
		return res, &todoRefusal{Reason: todoBusy, Detail: strings.Join(slices.DeleteFunc([]string{ends.busyWhy, work}, func(s string) bool { return s == "" }), "; ")}
	}
	jira := !isNoTicketKey(t.Key)
	if jira {
		defer o.jira.changed(t.Key)
		if o.jira.enabled() && !step(o.jira.toOpen(ctx, t.Key)) {
			return res, nil
		}
	}
	res.Ended = o.stopJobs(ends)
	if !o.killTodoTerminals(t.Key, &res.cleanResult) {
		return res, nil
	}
	clean := []string{"clean", t.Key, "--reset"}
	if force && blocked {
		clean = append(clean, "--force")
	}
	if !run(clean...) {
		return res, nil
	}
	o.endRest(ctx, ends, true, &res.cleanResult)
	for _, b := range res.Ended {
		switch {
		case b.Kind == endReview && b.Note != "":
			res.Notes = append(res.Notes, "The review of "+o.tilde(ends.space)+" is "+b.Note)
		case b.Kind == endReview && b.Why != "":
			res.Warnings = append(res.Warnings, "cannot forget the review of "+o.tilde(ends.space)+": "+b.Why)
		}
	}
	off := []string{"set", t.Key, "status", statusTodo}
	if jira {
		off = []string{"archive", t.Key}
	}
	if !run(off...) {
		return res, nil
	}
	res.OK = true
	o.forgetTodo(t.Key, &res)
	return res, nil
}

// busyTerminals names those of a ticket's terminals (names) that killing would stop at work
// (paneWork), sorted, every one of them when what runs in them cannot be told; detail says what each
// is doing.
func (o *ticketOps) busyTerminals(ctx context.Context, names []string) (busy []string, detail string) {
	busy = []string{}
	if len(names) == 0 {
		return busy, ""
	}
	ctx, cancel := context.WithTimeout(ctx, dashTimeout)
	defer cancel()
	panes, err := o.panes()
	var work []string
	if err == nil {
		panes = slices.DeleteFunc(panes, func(p tmuxPane) bool { return !slices.Contains(names, p.Session) })
		now := time.Now()
		var reg claudeRegistry
		work, err = o.paneWork(ctx, panes, reg.live(ctx, o.s.cfg.claudeSessionsDir(), now), &reg, now)
	}
	if err != nil {
		return slices.Clone(names), "cannot tell what runs in " + strings.Join(names, ", ") + ": " + err.Error()
	}
	var whys []string
	for i, why := range work {
		if why == "" {
			continue
		}
		if !slices.Contains(busy, panes[i].Session) {
			busy = append(busy, panes[i].Session)
		}
		if !slices.Contains(whys, why) {
			whys = append(whys, why)
		}
	}
	slices.Sort(busy)
	return busy, strings.Join(whys, "; ")
}

// todoTerminals names the terminals that end as a ticket goes back to To Do, sorted: its own
// (ticketSessions), and any other with a live pane working in its space, which goes away under it
// (inSpace, sorted too), such as a terminal of another workspace that moved into it.
func (o *ticketOps) todoTerminals(key string) (names, inSpace []string, err error) {
	own, err := o.ticketSessions(key)
	if err != nil {
		return nil, nil, err
	}
	panes, err := o.panes()
	if err != nil {
		return nil, nil, err
	}
	space := filepath.Join(filepath.Clean(o.s.cfg.spacesDir()), key)
	for _, p := range panes {
		if !p.Dead && within(space, p.CWD) && !slices.Contains(own, p.Session) && !slices.Contains(inSpace, p.Session) {
			inSpace = append(inSpace, p.Session)
		}
	}
	slices.Sort(inSpace)
	names = slices.Concat(own, inSpace)
	slices.Sort(names)
	return names, inSpace, nil
}

// killTodoTerminals kills the terminals that end with the ticket's space (todoTerminals), as listed
// now, adding a step for each; false when they cannot be listed or one cannot be killed.
func (o *ticketOps) killTodoTerminals(key string, res *cleanResult) bool {
	names, _, err := o.todoTerminals(key)
	if err != nil {
		res.Steps = append(res.Steps, cliStep{Cmd: "tmux list-panes -a", ExitCode: 1, Output: err.Error()})
		return false
	}
	return o.killNamed(names, res)
}

// forgetTodo forgets what Workbench kept of a ticket back in To Do that endRest did not: why a refresh
// could not close it out. Then it tells the journal the ticket went back to To Do, which tells its
// archive apart from a finished ticket's, noting in res when it could not.
func (o *ticketOps) forgetTodo(key string, res *todoResult) {
	warn := func(what string, err error) {
		slog.Warn(what, "ticket", key, "error", err)
		res.Warnings = append(res.Warnings, o.tilde(what+": "+err.Error()))
	}
	o.setNote(key, "")
	line := journalLine{At: rfc3339(o.now()), Kind: journalKindTicket, Key: journalStr(key), To: journalToDo}
	if err := journalAppend(journalDir(o.s.cfg), line); err != nil {
		warn("cannot write to the journal", err)
	}
}

const journalToDo = "todo" // taken back to To Do, which tells its archive apart from a finished ticket's
