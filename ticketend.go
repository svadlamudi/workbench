//go:build darwin || linux

package main

// ticketend.go: the step every clean path shares, which ends what a ticket leaves beyond what `ticket
// clean` takes (its space, worktrees and merged branches, the space's docs folder, the ledger's session
// registrations and the ticket check's state): Clean Up (POST /api/tickets/clean), the Board's Clean up
// and the refresh's close-out (cleanUp), and Back to To Do (backToTodo). endsOf finds it by the
// ticket's key and its space alone, so that nothing of another ticket goes:
//   - live work: its terminals as the path lists them (tagged with its key, or working in its space),
//     the Agent tab answers and the walkthrough jobs running for its workspace; and a claude on the
//     ticket outside those terminals, which Workbench never ends;
//   - its dev env lock, held (`<tool> lock revoke KEY --to none`: the lock goes to the next waiter) or
//     waited for (`<tool> queue remove KEY`: its wait ends), and the notices queued for its sessions;
//     Back to To Do's `clean --reset` ends the lock and the queue itself, and what it leaves of them
//     ends as on the other paths;
//   - what waits to reach its sessions: a queued Pull in latest main, and its review's queued rounds;
//   - the workspace's state, stale once the space is gone and kept while the clean leaves files in it:
//     its review (set aside beside the ticket tool's backups first), its Agent tab conversations, its
//     editor drafts, its walkthrough records and list entries left in the config dir and the auto
//     walkthrough's entries;
//   - the board's marks of its terminals, and once it is finished the count its sessions' names go by
//     (Back to To Do keeps it, so that a ticket started again names its sessions on from there).
//
// preview lists each kind the ticket has as a belonging, with its count and names, saying what stays
// and why. A path stops the live work before `ticket clean` runs (its terminals, killNamed; its jobs,
// stopJobs, whose outcome it keeps at once), and ends the rest once the clean went through (endRest),
// whose outcome says of each kind what went and what did not, and why. The live work, the marks of
// its terminals and the dev env lock end only with live, the user's End sessions, or with nothing
// live: the Board's Clean up and the close-out leave a ticket at work alone (atWork). The lock stays
// while a claude on the ticket works outside its terminals, End sessions or not.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The kinds of what a ticket leaves (belonging.Kind), in the order the previews list them.
const (
	endTerminals  = "terminals"
	endOutside    = "outside"
	endJobs       = "jobs"
	endDevEnv     = "devenv"
	endPull       = "pull"
	endReview     = "review"
	endChats      = "chats"
	endAnswering  = "answering"
	endDrafts     = "drafts"
	endWalks      = "walkthroughs"
	endMarks      = "marks"
	endNames      = "names"
	endRegistered = "registrations"
)

// Why live work, and what goes with it, stays without End sessions: a terminal or a job, a
// conversation whose answer is being written, the board's marks of the terminals.
const (
	endKept       = "End sessions is off, so it runs on"
	endKeptAnswer = "End sessions is off, so its answer is written on"
	endKeptMarks  = "kept with its terminals, which run on"
)

// endedNotes say of a kind that went what became of it, as an outcome tells it.
var endedNotes = map[string]string{
	endTerminals:  "killed",
	endJobs:       "stopped",
	endPull:       "dropped",
	endChats:      "deleted",
	endAnswering:  "its answer stopped, then deleted",
	endDrafts:     "deleted",
	endWalks:      "removed",
	endMarks:      "dropped",
	endNames:      "forgotten",
	endRegistered: "dropped by the ticket tool's clean",
}

// workspaceKinds are the kinds of the workspace's state, which end only once its space is gone.
var workspaceKinds = []string{endReview, endChats, endAnswering, endDrafts, endWalks}

// How a ticket stands with the dev env's lock: it holds it, waits in line for it, or is parked in its
// queue, apart from the line.
const (
	devEnvHolds  = "holds"
	devEnvWaits  = "waits"
	devEnvParked = "parked"
)

// belonging is a kind of what a ticket leaves, as a preview lists it and an outcome tells what became
// of it.
type belonging struct {
	Kind  string   `json:"kind"`
	What  string   `json:"what"`            // the kind counted: "2 terminals", "1 Agent tab conversation"
	Names []string `json:"names,omitempty"` // which: sessions, titles, files
	Goes  bool     `json:"goes"`            // a preview's: it goes with the clean; an outcome's: it went
	Live  bool     `json:"live,omitempty"`  // live work, or what goes with it, which End sessions decides
	Busy  bool     `json:"busy,omitempty"`  // at work: ending it stops what it does
	Note  string   `json:"note,omitempty"`  // a preview's: what to know of it; an outcome's: what became of it
	Why   string   `json:"why,omitempty"`   // why it stays, or how ending it failed
}

// ticketEnds is what endsOf found a ticket leaves.
type ticketEnds struct {
	key, space string
	reset      bool           // Back to To Do: `clean --reset` ends the dev env's lock, and the session names count on
	terminals  []string       // the terminals that end with it, as the path lists them
	inSpace    []string       // those of them not its own but working in its space
	busy       []string       // those of them at work
	busyWhy    string         // what they do
	outside    string         // where a claude on the ticket works outside its terminals; "" for none
	chats      []agentSummary // the Agent tab conversations of its workspace, running says whose answer is being written
	jobs       []*walkJob     // the walkthrough jobs running for its workspace's project
	pull       *mainQueued    // its queued Pull in latest main
	review     *reviewCount   // its workspace's review; nil for none
	drafts     []draftMeta    // the editor drafts of files in its space
	walks      []string       // what the config dir holds of its workspace's walkthroughs
	auto       bool           // the auto walkthrough has it queued, or tried it
	marks      []string       // the board's marks of its terminals, by session id
	names      bool           // a count of its sessions' names is kept
	registered []string       // the sessions the ledger registered to it
	devEnv     string         // devEnvHolds, devEnvWaits, devEnvParked or ""
	devName    string         // the dev env's name
	place      int            // its place in the queue, from 1, while it waits
	project    string         // its space's project id; "" for none
}

// endsOf finds what ticket t leaves beyond `ticket clean`'s reach, by its key and its space: names are
// its terminals as the path lists them, inSpace those of them not its own but working in its space,
// and reset says it goes back to To Do.
func (o *ticketOps) endsOf(ctx context.Context, t ledgerTicket, names, inSpace []string, reset bool) ticketEnds {
	s := o.s
	e := o.spaceEndsOf(ctx, t.Key, filepath.Join(filepath.Clean(s.cfg.spacesDir()), t.Key), names)
	e.reset, e.inSpace = reset, slices.Clone(inSpace)
	e.outside = o.outsideOf(ctx, t, names)
	if v, ok := walksBySrv.Load(s); ok {
		wt := v.(*walkthroughs)
		e.auto = wt.auto != nil && wt.auto.has(t.Key)
	}
	e.names = sessionNamesOf(s).has(t.Key)
	e.registered = registeredTo(s.cfg.ticketsDir(), t.Key)
	if env := s.cfg.devEnv(); env != nil {
		e.devName = env.Name
		e.devEnv, e.place = o.devEnvOf(env.Name, t.Key)
	}
	return e
}

// spaceEndsOf finds what a workspace leaves beyond its folder, by its space alone: names are its
// terminals, and key names it in the backup of its review. endsOf adds what a ticket holds by its key;
// the review board's Clean up (askspacecleanup.go) takes it as it is for a review or PR space.
func (o *ticketOps) spaceEndsOf(ctx context.Context, key, space string, names []string) ticketEnds {
	s := o.s
	e := ticketEnds{key: key, space: space, terminals: slices.Clone(names)}
	if len(names) > 0 {
		e.busy, e.busyWhy = o.busyTerminals(ctx, names)
	}
	if p, _ := s.projectAt(space); p != nil {
		e.project = p.cfg.ID
	}
	if a := agentHostOf(s); a != nil {
		e.chats = a.ofWorkspace(space)
	}
	if v, ok := walksBySrv.Load(s); ok && e.project != "" {
		e.jobs = v.(*walkthroughs).jobsOf(e.project)
	}
	if v, ok := pullMainsBySrv.Load(s); ok {
		e.pull = v.(*pullMain).queued(space)
	}
	if v, ok := reviewsBySrv.Load(s); ok {
		e.review = v.(*reviews).count(space)
	}
	if v, ok := draftsBySrv.Load(s); ok {
		e.drafts = v.(*drafts).store.within(space)
	}
	e.walks = configWalks(s.cfg, space, e.project)
	if v, ok := sessionBoards.Load(s); ok {
		e.marks = v.(*sessionBoard).marksOf(names)
	}
	return e
}

// devEnvOf says how ticket key stands with the lock of the dev env named env: devEnvHolds,
// devEnvWaits with its place in line from 1, as the ticket tool counts it (the parked, which stay
// where they were in its queue, out of it), devEnvParked, or "" for none of them.
func (o *ticketOps) devEnvOf(env, key string) (string, int) {
	st := o.devEnv.read(env)
	switch {
	case st == nil:
		return "", 0
	case st.Lock != nil && st.Lock.Ticket == key:
		return devEnvHolds, 0
	}
	place := 0
	for _, w := range st.Queue {
		if w.Parked == "" {
			place++
		}
		switch {
		case w.Ticket != key:
		case w.Parked != "":
			return devEnvParked, 0
		default:
			return devEnvWaits, place
		}
	}
	return "", 0
}

// outsideOf says where a claude works on the ticket outside its terminals (names, none of whose panes
// runs it: outsideClaude), as the Board's Clean up words it (claudeElsewhere); "" for none.
func (o *ticketOps) outsideOf(ctx context.Context, t ledgerTicket, names []string) string {
	panes, err := o.panes()
	if err != nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, dashTimeout)
	defer cancel()
	var reg claudeRegistry
	own := slices.DeleteFunc(slices.Clone(panes), func(p tmuxPane) bool { return !slices.Contains(names, p.Session) })
	if p := o.outsideClaude(reg.live(ctx, o.s.cfg.claudeSessionsDir(), time.Now()), own, t, reg.parent); p != nil {
		return o.claudeElsewhere(p, panes, t.Key, reg.parent)
	}
	return ""
}

// claudeElsewhere words where claude p works on ticket key outside its terminals: in which other
// terminal of panes, or outside Workbench, and in which directory.
func (o *ticketOps) claudeElsewhere(p *claudeProc, panes []tmuxPane, key string, parent func(int) int) string {
	where := "outside Workbench"
	if i := slices.IndexFunc(panes, func(pane tmuxPane) bool {
		return pane.PanePID > 1 && (pane.PanePID == p.PID || pane.PanePID == parent(p.PID))
	}); i >= 0 {
		where = "in " + panes[i].Session
	}
	return fmt.Sprintf("claude (pid %d) works on %s %s, in %s", p.PID, key, where, o.tilde(p.CWD))
}

// running are the Agent tab conversations of the workspace whose answer is being written, and idle the
// others.
func (e ticketEnds) running() []agentSummary {
	return slices.DeleteFunc(slices.Clone(e.chats), func(c agentSummary) bool { return !c.Running })
}

func (e ticketEnds) idle() []agentSummary {
	return slices.DeleteFunc(slices.Clone(e.chats), func(c agentSummary) bool { return c.Running })
}

// quiet reports whether nothing of the ticket is live: no terminal, no Agent tab answer being written,
// no walkthrough job and no claude on it outside its terminals, so that its dev env lock can go
// without End sessions.
func (e ticketEnds) quiet() bool {
	return len(e.terminals) == 0 && len(e.jobs) == 0 && len(e.running()) == 0 && e.outside == ""
}

// atWork says what of the ticket's jobs is at work, which the Board's Clean up and the close-out leave
// running, as they leave a terminal at work: "" for none.
func (e ticketEnds) atWork() string {
	var whys []string
	if n := len(e.running()); n > 0 {
		whys = append(whys, counted(n, "Agent tab answer")+" being written in its workspace")
	}
	if n := len(e.jobs); n > 0 {
		whys = append(whys, counted(n, "walkthrough job")+" running for its workspace")
	}
	return strings.Join(whys, "; ")
}

// jobNames names the jobs running: the Agent tab conversations' titles, then the walkthrough jobs.
func (e ticketEnds) jobNames() []string {
	var names []string
	for _, c := range e.running() {
		names = append(names, "Agent tab: "+cmp.Or(c.Title, "a conversation"))
	}
	for _, j := range e.jobs {
		what := "Walkthrough: generating"
		if j.kind == walkAsk {
			what = "Walkthrough: answering a question"
		}
		names = append(names, what)
	}
	return names
}

// preview lists what ending the ticket ends, each kind it has as a belonging, worded as a thing it
// holds: what goes, and what stays and why. live says its live work ends, its terminals at work or
// not, its jobs and the conversations whose answer they write, and with it the board's marks of its
// terminals and its dev env lock, as Clean Up's End sessions does; without it they stay.
func (e ticketEnds) preview(live bool) []belonging {
	out := []belonging{}
	// keptBy has b, which goes with live, stay without it, saying why
	keptBy := func(b belonging, why string) belonging {
		if b.Goes = live; !live {
			b.Why = why
		}
		return b
	}
	if n := len(e.terminals); n > 0 {
		names := slices.Clone(e.terminals)
		for i, name := range names {
			if slices.Contains(e.inSpace, name) {
				names[i] += " (working in its space)"
			}
		}
		out = append(out, keptBy(belonging{Kind: endTerminals, What: counted(n, "terminal"), Names: names, Live: true, Busy: len(e.busy) > 0,
			Note: e.busyWhy}, endKept))
	}
	if e.outside != "" {
		out = append(out, belonging{Kind: endOutside, What: "a claude outside its terminals", Names: []string{e.outside},
			Why: "Workbench never ends it: end it where it runs"})
	}
	if names := e.jobNames(); len(names) > 0 {
		out = append(out, keptBy(belonging{Kind: endJobs, What: counted(len(names), "running job"), Names: names, Live: true, Busy: true, Note: e.atWork()}, endKept))
	}
	if e.devEnv != "" {
		out = append(out, e.devEnvBelonging(live))
	}
	if e.pull != nil {
		out = append(out, belonging{Kind: endPull, What: "a queued Pull in latest main", Names: pullChoices(e.pull.Repos), Goes: true})
	}
	if e.review != nil {
		out = append(out, belonging{Kind: endReview, What: e.review.what(), Goes: true, Note: "set aside in the ticket tool's backups first"})
	}
	if idle := e.idle(); len(idle) > 0 {
		out = append(out, belonging{Kind: endChats, What: counted(len(idle), "Agent tab conversation"), Names: chatTitles(idle), Goes: true})
	}
	if running := e.running(); len(running) > 0 {
		out = append(out, keptBy(belonging{Kind: endAnswering, What: counted(len(running), "Agent tab conversation") + " being answered", Names: chatTitles(running),
			Live: true, Note: "its answer is stopped first"}, endKeptAnswer))
	}
	if n := len(e.drafts); n > 0 {
		b := belonging{Kind: endDrafts, What: counted(n, "unsaved editor draft"), Goes: true, Note: "unsaved edits of files in the workspace, which goes"}
		for _, d := range e.drafts {
			b.Names = append(b.Names, e.rel(d.Path))
		}
		out = append(out, b)
	}
	if n := len(e.walks); n > 0 || e.auto {
		var parts []string
		if n > 0 {
			parts = append(parts, counted(n, "walkthrough file")+" left in the config dir")
		}
		if e.auto {
			parts = append(parts, "its place among the walkthroughs written for review")
		}
		b := belonging{Kind: endWalks, What: strings.Join(parts, " and "), Goes: true}
		for _, f := range e.walks {
			b.Names = append(b.Names, tildePath(f))
		}
		out = append(out, b)
	}
	if n := len(e.marks); n > 0 {
		out = append(out, keptBy(belonging{Kind: endMarks, What: counted(n, "board mark") + " of its terminals", Names: e.marks, Live: true}, endKeptMarks))
	}
	if e.names {
		b := belonging{Kind: endNames, What: "the numbering of its session names (" + nameStem(e.key) + "-N)", Goes: !e.reset}
		if e.reset {
			b.Why = "kept: started again, " + e.key + " names its sessions on from it"
		}
		out = append(out, b)
	}
	if n := len(e.registered); n > 0 {
		out = append(out, belonging{Kind: endRegistered, What: counted(n, "session registration") + " in the ledger", Names: e.registered, Goes: true,
			Note: "the ticket tool's clean drops them"})
	}
	return out
}

// devEnvBelonging is the ticket's hold on the dev env's lock, or its place in the queue, as a
// belonging: it goes with live or with nothing of the ticket live, and stays while a claude on the
// ticket works outside its terminals, which may still use the dev env. Back to To Do's `clean
// --reset` gives it up itself, and any clean a parked place, which nothing else would drop.
func (e ticketEnds) devEnvBelonging(live bool) belonging {
	b := belonging{Kind: endDevEnv, What: e.devEnvWhat()}
	switch {
	case e.reset:
		b.Goes, b.Note = true, "clean --reset gives it up"
	case e.devEnv == devEnvParked:
		b.Goes, b.Note = true, "clean gives it up"
	case e.outside != "":
		b.Why = "a claude on " + e.key + " outside its terminals runs on and may still use " + e.devName
	case !live && !e.quiet():
		b.Live, b.Why = true, "its sessions run on and may still use "+e.devName
	case e.devEnv == devEnvHolds:
		b.Goes, b.Live, b.Note = true, !e.quiet(), "the lock goes to the next waiter"
	default:
		b.Goes, b.Live, b.Note = true, !e.quiet(), "its wait ends"
	}
	return b
}

// chatTitles names Agent tab conversations by their titles.
func chatTitles(chats []agentSummary) []string {
	var out []string
	for _, c := range chats {
		out = append(out, cmp.Or(c.Title, "New conversation"))
	}
	return out
}

// pullChoices names a pull's choices as its message does, <repo>=<strategy>[,push], by repo.
func pullChoices(repos map[string]mainChoice) []string {
	var out []string
	for _, name := range slices.Sorted(maps.Keys(repos)) {
		c := repos[name]
		out = append(out, name+"="+c.Strategy+map[bool]string{true: ",push"}[c.Push])
	}
	return out
}

// devEnvWhat words how the ticket stands with the dev env's lock, as a thing it holds.
func (e ticketEnds) devEnvWhat() string {
	switch e.devEnv {
	case devEnvHolds:
		return "its hold on the " + e.devName + " lock"
	case devEnvParked:
		return "its parked place in the " + e.devName + " lock's queue"
	}
	return "its place in the " + e.devName + " lock's queue (#" + strconv.Itoa(e.place) + ")"
}

// rel shows a path from the space, as the workspace shows its files.
func (e ticketEnds) rel(path string) string {
	if r, err := filepath.Rel(e.space, path); err == nil && filepath.IsLocal(r) {
		return filepath.ToSlash(r)
	}
	return tildePath(path)
}

// stopJobs stops the ticket's jobs, the Agent tab answers being written in its workspace and its
// walkthrough jobs, without waiting for them to end, and answers what it stopped as an outcome tells
// it, for the answer to say even when a later step fails; nil for none.
func (o *ticketOps) stopJobs(e ticketEnds) []belonging {
	if a := agentHostOf(o.s); a != nil {
		var ids []string
		for _, c := range e.running() {
			ids = append(ids, c.ID)
		}
		a.stopTurns(ids)
	}
	for _, j := range e.jobs {
		j.cancel()
	}
	names := e.jobNames()
	if len(names) == 0 {
		return nil
	}
	return []belonging{{Kind: endJobs, What: counted(len(names), "running job"), Names: names, Goes: true, Live: true, Busy: true, Note: endedNotes[endJobs]}}
}

// endRest ends what the ticket leaves once `ticket clean` went through, as e found it, and puts the
// outcome of every kind in res.Ended, the dev env commands it ran among res.Steps: live says its live
// work was ended (its terminals killed, those that went in res.Killed, and its jobs stopped), and with
// it the board's marks of its terminals, the dev env lock and the notices queued for its sessions go.
// The workspace's state goes only once its space is gone (spaceStays), its review set aside beside the
// ticket tool's backups first. Each kind goes on its own, a failure saying why and failing nothing
// else; what went says what became of it.
func (o *ticketOps) endRest(ctx context.Context, e ticketEnds, live bool, res *cleanResult) {
	out := e.preview(live)
	stays := o.spaceStays(e.space)
	for i := range out {
		b := &out[i]
		fail := func(err error) {
			b.Goes, b.Note, b.Why = false, "", o.tilde(err.Error())
			slog.Warn("cannot end what a cleaned ticket left", "ticket", e.key, "kind", b.Kind, "error", err)
		}
		if stays != "" && slices.Contains(workspaceKinds, b.Kind) {
			b.Goes, b.Note, b.Why = false, "", stays
			continue
		}
		switch b.Kind {
		case endTerminals:
			if live {
				left := slices.DeleteFunc(slices.Clone(e.terminals), func(n string) bool { return slices.Contains(res.Killed, n) })
				if len(left) > 0 {
					b.Goes, b.Why = false, "not killed: "+strings.Join(left, ", ")
				}
			}
		case endDevEnv:
			o.endDevEnv(ctx, e, b, res)
		case endPull:
			if v, ok := pullMainsBySrv.Load(o.s); ok {
				v.(*pullMain).leave(e.space, mainLast{Prompt: e.pull.Prompt, Dropped: e.key + " was cleaned up", At: o.now()})
			}
		case endChats:
			o.dropChats(e.idle())
		case endAnswering:
			if b.Goes {
				o.dropChats(e.running())
			}
		case endDrafts:
			if v, ok := draftsBySrv.Load(o.s); ok {
				for _, d := range e.drafts {
					v.(*drafts).store.del(d.Project, d.Path, "")
				}
			}
		case endWalks:
			if err := o.dropWalks(e); err != nil {
				fail(err)
			}
		case endMarks:
			if v, ok := sessionBoards.Load(o.s); ok && b.Goes {
				if err := v.(*sessionBoard).unmark(e.marks); err != nil {
					fail(err)
				}
			}
		case endNames:
			if b.Goes {
				if err := sessionNamesOf(o.s).forget(e.key); err != nil {
					fail(err)
				}
			}
		case endRegistered:
			if left := registeredTo(o.s.cfg.ticketsDir(), e.key); len(left) > 0 {
				b.Goes, b.Note, b.Why = false, "", "the ticket tool left "+strings.Join(left, ", ")
			}
		}
		if note := endedNotes[b.Kind]; b.Goes && note != "" {
			b.Note = note
		}
	}
	if live && e.devName != "" {
		o.devEnv.drop(e.key, "", "dropped, as "+e.key+" was cleaned up with its sessions")
	}
	if stays == "" {
		out = o.endReview(e, out)
	}
	var went, kept []string
	for _, b := range out {
		if b.Goes {
			went = append(went, b.Kind)
		} else {
			kept = append(kept, b.Kind+": "+b.Why)
		}
	}
	slog.Info("ended what a cleaned ticket left", "ticket", e.key, "went", went, "kept", kept)
	res.Ended = out
}

// spaceStays says why the workspace's state stays once the ticket tool's clean went through: its space
// is still there, the clean having left files in it; "" once it is gone.
func (o *ticketOps) spaceStays(space string) string {
	_, err := os.Lstat(space)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return ""
	case err != nil:
		return "cannot tell whether its workspace went: " + o.tilde(err.Error())
	}
	return "its workspace stays: " + o.s.cfg.toolName() + " clean left files in it"
}

// dropChats deletes the Agent tab conversations chats, a turn running in one stopped first, as the
// tab's Delete does.
func (o *ticketOps) dropChats(chats []agentSummary) {
	a := agentHostOf(o.s)
	if a == nil || len(chats) == 0 {
		return
	}
	var ids []string
	for _, c := range chats {
		ids = append(ids, c.ID)
	}
	a.drop(ids)
}

// endDevEnv gives up what the ticket holds of the dev env's lock, when b, its belonging, goes: its hold
// or its place in the queue (leaveDevEnv), the command's step added to res, and says in b what became
// of it. After Back to To Do's `clean --reset`, and after any clean of a parked ticket, which give them
// up themselves, it reads the lock again and gives up what the clean left, as when the lock stayed busy
// or a ticket tool from before parking left a parked place.
func (o *ticketOps) endDevEnv(ctx context.Context, e ticketEnds, b *belonging, res *cleanResult) {
	if !b.Goes {
		return
	}
	state := e.devEnv
	if e.reset || state == devEnvParked {
		if state, _ = o.devEnvOf(e.devName, e.key); state == "" {
			b.Note = "given up by clean" + map[bool]string{true: " --reset"}[e.reset]
			return
		}
	}
	st := o.leaveDevEnv(ctx, e.key, state)
	res.Steps = append(res.Steps, st)
	switch {
	case !st.ok():
		b.Goes, b.Note, b.Why = false, "", o.tilde(st.Cmd+" failed: "+o.failure(st, e.key))
		slog.Warn("cannot give up the dev env lock of a cleaned ticket", "ticket", e.key, "error", b.Why)
	case state == devEnvHolds:
		b.Note = "given up, the lock passing to the next waiter"
	default:
		b.Note = "given up, its wait ending"
	}
}

// endReview forgets the workspace's review, set aside beside the ticket tool's backups first
// (<tickets_dir>/.backups/<KEY>-review-<time>.json), drafts never sent included, and tells in out what
// became of it: also of one the preview could not read, which is set aside whole. The refs keeping its
// rounds' code snapshots (roundsnap.go) go with it, through each repo's git directory, the worktrees
// being gone by now.
func (o *ticketOps) endReview(e ticketEnds, out []belonging) []belonging {
	v, ok := reviewsBySrv.Load(o.s)
	if !ok {
		return out
	}
	aside := filepath.Join(o.s.cfg.ticketsDir(), ticketBackups, e.key+"-review-"+o.now().Format(backupStamp)+".json")
	refs := v.(*reviews).snapRefs(e.space)
	kept, err := v.(*reviews).forget(e.space, aside)
	dropped := 0
	if err == nil && len(refs) > 0 {
		var derr error
		if dropped, derr = dropSnapshots(context.Background(), refs); derr != nil {
			slog.Warn("cannot delete the code snapshots of a cleaned ticket's review rounds", "ticket", e.key, "error", derr)
		}
	}
	i := slices.IndexFunc(out, func(b belonging) bool { return b.Kind == endReview })
	if i < 0 {
		if !kept && err == nil {
			return out
		}
		out, i = append(out, belonging{Kind: endReview, What: "the workspace's review", Goes: true}), len(out)
	}
	switch b := &out[i]; {
	case err != nil:
		b.Goes, b.Note, b.Why = false, "", o.tilde(err.Error())
		slog.Warn("cannot forget the review of a cleaned ticket's workspace", "ticket", e.key, "error", err)
	case kept:
		b.Note = o.tilde("set aside in " + aside)
	default:
		b.Note = ""
	}
	if b := &out[i]; err == nil && dropped > 0 {
		b.Note = strings.TrimPrefix(b.Note+"; "+counted(dropped, "code snapshot")+" of its rounds deleted", "; ")
	}
	return out
}

// leaveDevEnv gives up ticket key's hold on the dev env's lock (state devEnvHolds), the lock going to
// the next waiter (`lock revoke KEY --to none`, which takes it out of the queue too), or its place in
// the queue (`queue remove KEY`, its wait ending at its next poll), answering the command's step. The
// caller holds the CLI lock.
func (o *ticketOps) leaveDevEnv(ctx context.Context, key, state string) cliStep {
	args := []string{"queue", "remove", key}
	if state == devEnvHolds {
		args = []string{"lock", "revoke", key, "--to", revokeToNone}
	}
	return o.runCLI(ctx, args...)
}

// dropWalks removes what the config dir holds of the workspace's walkthroughs, and takes the ticket out
// of the auto walkthrough's queue and tries.
func (o *ticketOps) dropWalks(e ticketEnds) error {
	var errs []error
	for _, f := range e.walks {
		if err := os.Remove(f); err != nil && !errors.Is(err, fs.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	if e.project != "" && o.s.cfg.path != "" {
		_ = os.Remove(configWalkPlace(o.s.cfg, e.project).code) // once it holds nothing
	}
	if v, ok := walksBySrv.Load(o.s); ok && e.auto {
		if a := v.(*walkthroughs).auto; a != nil {
			a.forget(e.key)
		}
	}
	return errors.Join(errs...)
}

// configWalks lists what the config dir holds of the walkthroughs of the workspace at space, whose
// project's id is id ("" for none): its records, those whose directory is the space, and its project's
// entries of the Walkthroughs list. A ticket's space keeps its own in its docs folder, which `ticket
// clean` removes; the config dir holds some only where they could not move there.
func configWalks(cfg *config, space, id string) []string {
	if cfg.path == "" {
		return nil
	}
	dir := filepath.Join(filepath.Dir(cfg.path), "walkthroughs")
	var out []string
	files, _ := filepath.Glob(filepath.Join(dir, "*.json"))
	more, _ := filepath.Glob(filepath.Join(dir, "*", "*.json"))
	for _, f := range append(files, more...) {
		if !strings.HasPrefix(filepath.Base(f), ".") && walkRecordOf(f, space) {
			out = append(out, f)
		}
	}
	if id != "" && walkProjectID(id) {
		out = append(out, configWalkEntries(cfg)[id]...)
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// registeredTo lists the sessions the ledger registered to key, sessions/<session id> holding it,
// sorted.
func registeredTo(ticketsDir, key string) []string {
	dir := filepath.Join(ticketsDir, "sessions")
	ents, _ := os.ReadDir(dir)
	var out []string
	for _, ent := range ents {
		if !ent.Type().IsRegular() {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, ent.Name()))
		if err != nil {
			continue
		}
		if first, _, _ := strings.Cut(string(data), "\n"); strings.TrimSpace(first) == key {
			out = append(out, ent.Name())
		}
	}
	slices.Sort(out)
	return out
}

// agentSummary is a conversation as GET /api/agent/sessions lists it.
type agentSummary struct {
	ID       string    `json:"id"`
	Title    string    `json:"title"`
	Created  time.Time `json:"created"`
	Updated  time.Time `json:"updated"`
	Agent    string    `json:"agent"`
	Model    string    `json:"model,omitempty"`
	Effort   string    `json:"effort,omitempty"`
	ReadOnly bool      `json:"readOnly,omitempty"`
	Scope    string    `json:"scope"`
	Root     string    `json:"root,omitempty"`
	Kind     string    `json:"kind,omitempty"`
	Day      string    `json:"day,omitempty"`
	Messages int       `json:"messages"`
	Running  bool      `json:"running"`
	Toured   bool      `json:"toured,omitempty"` // a question's with an answer that came whole, which a walkthrough of code can tour
}

// agentsBySrv holds each server's agents, whose questions' answers its walkthroughs tour.
var agentsBySrv sync.Map // *server -> *agents

// spaceAtWork says why a space's cleanup leaves it alone while something of it is at work, as the
// Board's Clean up leaves a ticket at work: a terminal, an Agent tab answer being written or a
// walkthrough job; "" for none.
func spaceAtWork(e ticketEnds) string {
	var whys []string
	if len(e.busy) > 0 {
		whys = append(whys, cmp.Or(e.busyWhy, strings.Join(e.busy, ", ")+" at work"))
	}
	if w := e.atWork(); w != "" {
		whys = append(whys, w)
	}
	return strings.Join(whys, "; ")
}

// spaceEnd is what lives on of a space an ask space's cleanup ends (spaceEnder).
func (o *ticketOps) spaceEnd(ctx context.Context, key, space string, names []string) spaceEnd {
	return liveEnds{o, o.spaceEndsOf(ctx, key, space, names)}
}

// liveEnds is a space's ends, which its cleanup ends after killing its terminals.
type liveEnds struct {
	o *ticketOps
	ticketEnds
}

func (l liveEnds) whyAtWork() string { return spaceAtWork(l.ticketEnds) }

func (l liveEnds) end(ctx context.Context, res *cleanResult) {
	l.o.endRest(ctx, l.ticketEnds, true, res)
}
