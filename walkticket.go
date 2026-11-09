//go:build darwin || linux

package main

// walkticket.go: the walkthrough of a ticket's changes, ready by the time the user reviews them. A
// ticket workflow may have Workbench write it before it hands the ticket off for review (`workbench
// walkthrough <KEY> --wait`, walkcmd.go), as the built-in ticket prompt does. For one that does
// not, Workbench writes it itself (walkAuto): the journal's watcher tells it of each ticket it sees
// come to await review (journal.go), and it writes the walkthrough of the changes of the ticket's
// workspace, as the Walkthrough tab's Generate would with the agent's own model and effort, unless
// the ticket no longer awaits review, its workspace has no changes, a current walkthrough of them
// or a generation running, or it wrote or tried that walkthrough for these changes already: once
// per ticket and change state. It writes one at a time, the tickets that come meanwhile waiting
// their turn in order. The tickets waiting, and the change set each was last written or tried for,
// are kept in <config dir>/walkthroughs/.auto.json, so that a generation Workbench's stop cut off
// is written again once it starts; a ticket gone from the ledger, or whose space is gone, is
// forgotten as it starts. The walkthroughs it writes are kept in the tickets' spaces (walkPlaceOf).
// auto_walkthrough false turns it off, as no ticket tool does.
//
// An awaiting-review ticket's card notes the walkthrough (note, through walkNotesOf): ready while it
// is current, writing while it is being written. The change set's fingerprint it compares is the one
// computed last, computed again in the background once noteFresh old: off the project's index once
// it has one, so that polling the dashboard keeps no project indexing, else after its first index.

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

const (
	walkAutoEvery = 30 * time.Second // between two looks at the tickets waiting, besides one as a ticket comes and one as a generation ends
	walkAutoFile  = ".auto.json"     // the fallback's state in <config dir>/walkthroughs, a name no project's record takes (walkMetaPath)
	walkNoteFresh = time.Minute      // how long a change set's fingerprint stands for a card's note
	walkNoteLimit = 2 * time.Minute  // the most computing it again may take: the project's first index (walkIndexWait), then git
)

// How the walkthrough of a ticket's changes stands, as its card notes it.
const (
	walkNoteReady   = "ready"   // current
	walkNoteWriting = "writing" // being written
)

// walkAutoOf is a server's fallback; nil where it has none: terminals off, auto_walkthrough false, no
// ticket tool or no config file.
func walkAutoOf(s *server) *walkAuto {
	if wt, ok := walksBySrv.Load(s); ok {
		return wt.(*walkthroughs).auto
	}
	return nil
}

// walkAuto writes the walkthrough of each ticket come to await review that needs one, one at a time
// (see the top of this file).
type walkAuto struct {
	wt   *walkthroughs
	path string // where its state is kept; "" keeps it in memory alone

	kick     chan struct{} // a look is due
	stop     chan struct{} // closed to stop it
	stopOnce sync.Once
	done     chan struct{} // closed once it stopped

	mu    sync.Mutex
	state walkAutoState
	job   *walkJob // the generation it runs, until it ended
}

// walkAutoState is what the fallback keeps: the tickets come to await review that it is still to see
// to, in the order they came, and by ticket the fingerprint of the change set it last wrote, or tried
// to write, the walkthrough of.
type walkAutoState struct {
	Queue []string          `json:"queue"`
	Tried map[string]string `json:"tried"`
}

// walkAutoStep is what a look makes of a ticket of the queue.
type walkAutoStep int

const (
	walkAutoWait    walkAutoStep = iota // its turn comes later
	walkAutoDrop                        // it needs no walkthrough written
	walkAutoStarted                     // its walkthrough is being written
)

// newWalkAuto is wt's fallback, its state read from beside the config, its tickets gone from the
// ledger, and those whose space is gone, forgotten.
func newWalkAuto(wt *walkthroughs) *walkAuto {
	a := &walkAuto{wt: wt, kick: make(chan struct{}, 1), stop: make(chan struct{}), done: make(chan struct{})}
	if wt.s.cfg.path != "" {
		a.path = filepath.Join(filepath.Dir(wt.s.cfg.path), "walkthroughs", walkAutoFile)
		data, err := os.ReadFile(a.path)
		if err == nil {
			err = json.Unmarshal(data, &a.state)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("cannot read the state of the walkthroughs of tickets come to await review; starting afresh", "path", a.path, "error", err)
			a.state = walkAutoState{}
		}
	}
	cfg := wt.s.cfg
	a.state.Queue = slices.DeleteFunc(a.state.Queue, func(key string) bool { return !safeKey(key) || ticketSpace(cfg, key) == "" })
	if a.state.Queue == nil {
		a.state.Queue = []string{}
	}
	if a.state.Tried == nil {
		a.state.Tried = map[string]string{}
	}
	for key := range a.state.Tried {
		if _, err := os.Stat(filepath.Join(cfg.ticketsDir(), key+".json")); !safeKey(key) || errors.Is(err, fs.ErrNotExist) || ticketSpace(cfg, key) == "" {
			delete(a.state.Tried, key)
		}
	}
	return a
}

// run looks now, then as a ticket comes, a generation ends, or every passes, until end.
func (a *walkAuto) run(every time.Duration) {
	defer close(a.done)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		select {
		case <-a.stop:
			cancel()
		case <-ctx.Done():
		}
	}()
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		a.look(ctx)
		select {
		case <-a.stop:
			return
		case <-a.kick:
		case <-tick.C:
		}
	}
}

// end stops the fallback as Workbench stops, waiting for its look to finish, at most until deadline;
// the generation it runs stops with the walkthroughs'.
func (a *walkAuto) end(deadline time.Time) {
	a.stopOnce.Do(func() { close(a.stop) })
	select {
	case <-a.done:
	case <-time.After(time.Until(deadline)):
	}
}

// poke has the fallback look again.
func (a *walkAuto) poke() {
	select {
	case a.kick <- struct{}{}:
	default:
	}
}

// arrived queues a ticket the journal saw come to await review, and has the fallback look.
func (a *walkAuto) arrived(key string) {
	if !safeKey(key) {
		return
	}
	a.mu.Lock()
	if !slices.Contains(a.state.Queue, key) {
		a.state.Queue = append(a.state.Queue, key)
		a.save()
	}
	a.mu.Unlock()
	a.poke()
}

// look starts the generation of the first ticket of the queue whose walkthrough is due, unless the
// one it started runs still, and drops the tickets ahead of it that need none.
func (a *walkAuto) look(ctx context.Context) {
	a.mu.Lock()
	busy, queue := a.job != nil, slices.Clone(a.state.Queue)
	a.mu.Unlock()
	if busy {
		return
	}
	for _, key := range queue {
		if ctx.Err() != nil {
			return
		}
		switch a.consider(ctx, key) {
		case walkAutoStarted:
			return
		case walkAutoDrop:
			a.drop(key)
		}
	}
}

// consider starts the generation of the walkthrough of the changes of ticket key's workspace, unless
// the ticket needs none (it no longer awaits review, its workspace is gone or has no changes, their
// walkthrough is current, or was written or tried for them already) or its turn comes later (its
// ledger file is being rewritten, its workspace is not listed or indexed yet, or a generation runs
// there: one job per workspace).
func (a *walkAuto) consider(ctx context.Context, key string) walkAutoStep {
	wt := a.wt
	switch awaits, known := a.awaiting(key); {
	case !known:
		return walkAutoWait
	case !awaits:
		return walkAutoDrop
	}
	space := ticketSpace(wt.s.cfg, key)
	if space == "" {
		return walkAutoDrop
	}
	p, hidden := wt.s.projectAt(space)
	switch {
	case hidden:
		return walkAutoDrop
	case p == nil || wt.runningJob(p.cfg.ID, walkGenerate) != nil:
		return walkAutoWait
	}
	pc, err := wt.changes(ctx, p)
	if err != nil {
		return walkAutoWait
	}
	if len(pc.Files) == 0 && len(pc.Deleted) == 0 {
		return walkAutoDrop
	}
	fingerprint := walkFingerprint(pc)
	wt.saw(p, fingerprint)
	a.mu.Lock()
	tried := a.state.Tried[key] == fingerprint
	a.mu.Unlock()
	if m := wt.meta(p, walkTarget{}); tried || m != nil && m.Fingerprint == fingerprint {
		return walkAutoDrop
	}
	run, err := walkRequest{}.run()
	if err != nil {
		return walkAutoDrop
	}
	j, running := wt.start(p, walkGenerate, walkTarget{}, func(ctx context.Context, j *walkJob) walkEvent { return wt.generate(ctx, j, p, run, nil) })
	if running != nil {
		return walkAutoWait
	}
	a.mu.Lock()
	a.job = j
	a.mu.Unlock()
	slog.Info("writing the walkthrough of a ticket come to await review", "ticket", key, "project", p.cfg.ID, "job", j.id)
	go a.follow(j, key, fingerprint)
	return walkAutoStarted
}

// awaiting reads ticket key's ledger file: whether the ticket awaits review, and whether the file
// could tell, as it cannot while the ticket CLI rewrites it in place.
func (a *walkAuto) awaiting(key string) (awaits, known bool) {
	data, err := os.ReadFile(filepath.Join(a.wt.s.cfg.ticketsDir(), key+".json"))
	if errors.Is(err, fs.ErrNotExist) {
		return false, true
	}
	if err != nil {
		return false, false
	}
	t, err := decodeLoose[ledgerTicket](data)
	if err != nil {
		return false, false
	}
	return t.Key == key && t.Status == statusAwaitingReview, true
}

// follow waits for the generation of ticket key's walkthrough to end, then records its change set as
// tried and drops the ticket from the queue, but for a generation Workbench's stop cut off, whose
// ticket waits for the next start; then it has the fallback look again.
func (a *walkAuto) follow(j *walkJob, key, fingerprint string) {
	done := walkDone(j)
	a.wt.mu.Lock()
	stopping := a.wt.stopping
	a.wt.mu.Unlock()
	a.mu.Lock()
	a.job = nil
	if !stopping {
		a.state.Tried[key] = fingerprint
		a.state.Queue = slices.DeleteFunc(a.state.Queue, func(k string) bool { return k == key })
		a.save()
	}
	a.mu.Unlock()
	slog.Info("wrote the walkthrough of a ticket come to await review", "ticket", key, "job", j.id, "error", done.Error)
	a.poke()
}

// has reports whether ticket key waits in the queue, or was tried.
func (a *walkAuto) has(key string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	_, tried := a.state.Tried[key]
	return tried || slices.Contains(a.state.Queue, key)
}

// forget takes ticket key out of the queue and forgets its tries, as for a ticket cleaned up.
func (a *walkAuto) forget(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.state.Queue = slices.DeleteFunc(a.state.Queue, func(k string) bool { return k == key })
	delete(a.state.Tried, key)
	a.save()
}

// drop takes ticket key out of the queue.
func (a *walkAuto) drop(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.state.Queue = slices.DeleteFunc(a.state.Queue, func(k string) bool { return k == key })
	a.save()
}

// save writes the state, a.mu held; one the file does not take stays in memory.
func (a *walkAuto) save() {
	if a.path == "" {
		return
	}
	data, err := json.MarshalIndent(a.state, "", "  ")
	if err == nil {
		err = writeFileAtomic(a.path, data)
	}
	if err != nil {
		slog.Warn("cannot keep the walkthroughs of tickets come to await review", "path", a.path, "error", err)
	}
}

// walkDone waits for a job to end and returns its done event.
func walkDone(j *walkJob) walkEvent {
	for {
		_, events, done, changed := j.since(0)
		if done {
			var ev walkEvent
			_ = json.Unmarshal(events[len(events)-1], &ev)
			return ev
		}
		<-changed
	}
}

// projectAt is the server's project at path, nil without one, and whether the user removed the
// discovered project there from the list.
func (s *server) projectAt(path string) (p *project, hidden bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.projects {
		if p.cfg.Path == path {
			return p, false
		}
	}
	return nil, slices.Contains(s.cfg.Hidden, path)
}

// ---- the card's note

// walkSeen is a project's change set's fingerprint as computed last, when, and whether it is being
// computed again.
type walkSeen struct {
	fingerprint string
	at          time.Time
	busy        bool
}

// saw records the fingerprint of the project's change set, computed just now.
func (wt *walkthroughs) saw(p *project, fingerprint string) {
	wt.seenMu.Lock()
	defer wt.seenMu.Unlock()
	wt.seen[p.cfg.ID] = walkSeen{fingerprint: fingerprint, at: time.Now()}
}

// note is how the walkthrough of the project's changes stands for its ticket's card: writing while
// one is being written, ready while it is current as of the change set's fingerprint computed last;
// "" otherwise, and for a project the server does not know.
func (wt *walkthroughs) note(project string) string {
	if j := wt.runningJob(project, walkGenerate); j != nil && j.target.Mode == walkModeChanges {
		return walkNoteWriting
	}
	wt.s.mu.Lock()
	p := wt.s.projects[project]
	wt.s.mu.Unlock()
	if p == nil {
		return ""
	}
	m := wt.meta(p, walkTarget{})
	if m == nil {
		return ""
	}
	if fingerprint, ok := wt.fingerprint(p); ok && fingerprint == m.Fingerprint {
		return walkNoteReady
	}
	return ""
}

// fingerprint is the fingerprint of the project's change set as computed last, false while it never
// was; one noteFresh old is computed again in the background.
func (wt *walkthroughs) fingerprint(p *project) (string, bool) {
	wt.seenMu.Lock()
	seen, ok := wt.seen[p.cfg.ID]
	again := !seen.busy && (!ok || time.Since(seen.at) >= wt.noteFresh)
	if again {
		seen.busy = true
		wt.seen[p.cfg.ID] = seen
	}
	wt.seenMu.Unlock()
	if again {
		go wt.recompute(p)
	}
	return seen.fingerprint, seen.fingerprint != ""
}

// recompute computes the fingerprint of the project's change set again for the card's note: off the
// project's index once it has one, which neither starts nor prolongs its indexing, else after its
// first index.
func (wt *walkthroughs) recompute(p *project) {
	var pc *projectChanges
	if _, version, _ := p.status(); version > 0 {
		pc = p.changes("")
	} else {
		ctx, cancel := context.WithTimeout(context.Background(), walkNoteLimit)
		defer cancel()
		var err error
		if pc, err = wt.changes(ctx, p); err != nil {
			wt.seenMu.Lock()
			seen := wt.seen[p.cfg.ID]
			seen.at, seen.busy = time.Now(), false
			wt.seen[p.cfg.ID] = seen
			wt.seenMu.Unlock()
			return
		}
	}
	wt.saw(p, walkFingerprint(pc))
}
