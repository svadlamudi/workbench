//go:build darwin || linux

package walkthrough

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

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/tour"
)

const (
	walkAutoEvery = 30 * time.Second // between two looks at the tickets waiting, besides one as a ticket comes and one as a generation ends
	WalkAutoFile  = ".auto.json"     // the fallback's state in <config dir>/walkthroughs, a name no project's record takes (WalkMetaPath)
	walkNoteFresh = time.Minute      // how long a change set's fingerprint stands for a card's note
	walkNoteLimit = 2 * time.Minute  // the most computing it again may take: the project's first index (WalkIndexWait), then git
)

// How the walkthrough of a ticket's changes stands, as its card notes it.
const (
	WalkNoteReady   = "ready"   // current
	walkNoteWriting = "writing" // being written
)

// WalkAutoOf is a server's fallback; nil where it has none: terminals off, auto_walkthrough false, no
// ticket tool or no config file.
func WalkAutoOf(s *serverpkg.Server) *WalkAuto {
	if wt, ok := WalksBySrv.Load(s); ok {
		return wt.(*Walkthroughs).Auto
	}
	return nil
}

// WalkAuto writes the walkthrough of each ticket come to await review that needs one, one at a time
// (see the top of this file).
type WalkAuto struct {
	Wt   *Walkthroughs `json:"-"`
	path string        // where its state is kept; "" keeps it in memory alone

	kick     chan struct{} // a look is due
	stop     chan struct{} // closed to stop it
	stopOnce sync.Once
	done     chan struct{} // closed once it stopped

	Mu    sync.Mutex        `json:"-"`
	State WalkAutoState     `json:"-"`
	job   *agentrun.WalkJob // the generation it runs, until it ended
}

// WalkAutoState is what the fallback keeps: the tickets come to await review that it is still to see
// to, in the order they came, and by ticket the fingerprint of the change set it last wrote, or tried
// to write, the walkthrough of.
type WalkAutoState struct {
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

// NewWalkAuto is wt's fallback, its state read from beside the config, its tickets gone from the
// ledger, and those whose space is gone, forgotten.
func NewWalkAuto(wt *Walkthroughs) *WalkAuto {
	a := &WalkAuto{Wt: wt, kick: make(chan struct{}, 1), stop: make(chan struct{}), done: make(chan struct{})}
	if wt.S.Cfg.Path != "" {
		a.path = filepath.Join(filepath.Dir(wt.S.Cfg.Path), "walkthroughs", WalkAutoFile)
		data, err := os.ReadFile(a.path)
		if err == nil {
			err = json.Unmarshal(data, &a.State)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("cannot read the state of the walkthroughs of tickets come to await review; starting afresh", "path", a.path, "error", err)
			a.State = WalkAutoState{}
		}
	}
	cfg := wt.S.Cfg
	a.State.Queue = slices.DeleteFunc(a.State.Queue, func(key string) bool { return !keys.SafeKey(key) || spaces.TicketSpace(cfg, key) == "" })
	if a.State.Queue == nil {
		a.State.Queue = []string{}
	}
	if a.State.Tried == nil {
		a.State.Tried = map[string]string{}
	}
	for key := range a.State.Tried {
		if _, err := os.Stat(filepath.Join(cfg.EffectiveTicketsDir(), key+".json")); !keys.SafeKey(key) || errors.Is(err, fs.ErrNotExist) || spaces.TicketSpace(cfg, key) == "" {
			delete(a.State.Tried, key)
		}
	}
	return a
}

// run looks now, then as a ticket comes, a generation ends, or every passes, until end.
func (a *WalkAuto) run(every time.Duration) {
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
func (a *WalkAuto) end(deadline time.Time) {
	a.stopOnce.Do(func() { close(a.stop) })
	select {
	case <-a.done:
	case <-time.After(time.Until(deadline)):
	}
}

// poke has the fallback look again.
func (a *WalkAuto) poke() {
	select {
	case a.kick <- struct{}{}:
	default:
	}
}

// Arrived queues a ticket the journal saw come to await review, and has the fallback look.
func (a *WalkAuto) Arrived(key string) {
	if !keys.SafeKey(key) {
		return
	}
	a.Mu.Lock()
	if !slices.Contains(a.State.Queue, key) {
		a.State.Queue = append(a.State.Queue, key)
		a.save()
	}
	a.Mu.Unlock()
	a.poke()
}

// look starts the generation of the first ticket of the queue whose walkthrough is due, unless the
// one it started runs still, and drops the tickets ahead of it that need none.
func (a *WalkAuto) look(ctx context.Context) {
	a.Mu.Lock()
	busy, queue := a.job != nil, slices.Clone(a.State.Queue)
	a.Mu.Unlock()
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
func (a *WalkAuto) consider(ctx context.Context, key string) walkAutoStep {
	wt := a.Wt
	switch awaits, known := a.awaiting(key); {
	case !known:
		return walkAutoWait
	case !awaits:
		return walkAutoDrop
	}
	space := spaces.TicketSpace(wt.S.Cfg, key)
	if space == "" {
		return walkAutoDrop
	}
	p, hidden := wt.S.ProjectAt(space)
	switch {
	case hidden:
		return walkAutoDrop
	case p == nil || wt.RunningJob(p.Cfg.ID, WalkGenerate) != nil:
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
	a.Mu.Lock()
	tried := a.State.Tried[key] == fingerprint
	a.Mu.Unlock()
	if m := wt.meta(p, tour.WalkTarget{}); tried || m != nil && m.Fingerprint == fingerprint {
		return walkAutoDrop
	}
	run, err := WalkRequest{}.Run()
	if err != nil {
		return walkAutoDrop
	}
	j, running := wt.start(p, WalkGenerate, tour.WalkTarget{}, true, func(ctx context.Context, j *agentrun.WalkJob) agentrun.WalkEvent {
		return wt.Generate(ctx, j, p, run, nil)
	})
	if running != nil {
		return walkAutoWait
	}
	a.Mu.Lock()
	a.job = j
	a.Mu.Unlock()
	slog.Info("writing the walkthrough of a ticket come to await review", "ticket", key, "project", p.Cfg.ID, "job", j.ID)
	go a.follow(j, key, fingerprint)
	return walkAutoStarted
}

// awaiting reads ticket key's ledger file: whether the ticket awaits review, and whether the file
// could tell, as it cannot while the ticket CLI rewrites it in place.
func (a *WalkAuto) awaiting(key string) (awaits, known bool) {
	data, err := os.ReadFile(filepath.Join(a.Wt.S.Cfg.EffectiveTicketsDir(), key+".json"))
	if errors.Is(err, fs.ErrNotExist) {
		return false, true
	}
	if err != nil {
		return false, false
	}
	t, err := httpx.DecodeLoose[ledger.LedgerTicket](data)
	if err != nil {
		return false, false
	}
	return t.Key == key && t.Status == keys.StatusAwaitingReview, true
}

// follow waits for the generation of ticket key's walkthrough to end, then records its change set as
// tried and drops the ticket from the queue, but for a generation Workbench's stop cut off, whose
// ticket waits for the next start; then it has the fallback look again.
func (a *WalkAuto) follow(j *agentrun.WalkJob, key, fingerprint string) {
	done := walkDone(j)
	a.Wt.Mu.Lock()
	stopping := a.Wt.stopping
	a.Wt.Mu.Unlock()
	a.Mu.Lock()
	a.job = nil
	if !stopping {
		a.State.Tried[key] = fingerprint
		a.State.Queue = slices.DeleteFunc(a.State.Queue, func(k string) bool { return k == key })
		a.save()
	}
	a.Mu.Unlock()
	slog.Info("wrote the walkthrough of a ticket come to await review", "ticket", key, "job", j.ID, "error", done.Error)
	a.poke()
}

// Has reports whether ticket key waits in the queue, or was tried.
func (a *WalkAuto) Has(key string) bool {
	a.Mu.Lock()
	defer a.Mu.Unlock()
	_, tried := a.State.Tried[key]
	return tried || slices.Contains(a.State.Queue, key)
}

// Forget takes ticket key out of the queue and forgets its tries, as for a ticket cleaned up.
func (a *WalkAuto) Forget(key string) {
	a.Mu.Lock()
	defer a.Mu.Unlock()
	a.State.Queue = slices.DeleteFunc(a.State.Queue, func(k string) bool { return k == key })
	delete(a.State.Tried, key)
	a.save()
}

// drop takes ticket key out of the queue.
func (a *WalkAuto) drop(key string) {
	a.Mu.Lock()
	defer a.Mu.Unlock()
	a.State.Queue = slices.DeleteFunc(a.State.Queue, func(k string) bool { return k == key })
	a.save()
}

// save writes the state, a.mu held; one the file does not take stays in memory.
func (a *WalkAuto) save() {
	if a.path == "" {
		return
	}
	data, err := json.MarshalIndent(a.State, "", "  ")
	if err == nil {
		err = fsx.WriteFileAtomic(a.path, data)
	}
	if err != nil {
		slog.Warn("cannot keep the walkthroughs of tickets come to await review", "path", a.path, "error", err)
	}
}

// walkDone waits for a job to end and returns its done event.
func walkDone(j *agentrun.WalkJob) agentrun.WalkEvent {
	for {
		_, events, done, changed := j.Since(0)
		if done {
			var ev agentrun.WalkEvent
			_ = json.Unmarshal(events[len(events)-1], &ev)
			return ev
		}
		<-changed
	}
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
func (wt *Walkthroughs) saw(p *serverpkg.Project, fingerprint string) {
	wt.seenMu.Lock()
	defer wt.seenMu.Unlock()
	wt.seen[p.Cfg.ID] = walkSeen{fingerprint: fingerprint, at: time.Now()}
}

// Note is how the walkthrough of the project's changes stands for its ticket's card: writing while
// one is being written, ready while it is current as of the change set's fingerprint computed last;
// "" otherwise, and for a project the server does not know.
func (wt *Walkthroughs) Note(project string) string {
	if j := wt.RunningJob(project, WalkGenerate); j != nil && j.Target.Mode == WalkModeChanges {
		return walkNoteWriting
	}
	wt.S.Mu.Lock()
	p := wt.S.Projects[project]
	wt.S.Mu.Unlock()
	if p == nil {
		return ""
	}
	m := wt.meta(p, tour.WalkTarget{})
	if m == nil {
		return ""
	}
	if fingerprint, ok := wt.fingerprint(p); ok && fingerprint == m.Fingerprint {
		return WalkNoteReady
	}
	return ""
}

// fingerprint is the fingerprint of the project's change set as computed last, false while it never
// was; one noteFresh old is computed again in the background.
func (wt *Walkthroughs) fingerprint(p *serverpkg.Project) (string, bool) {
	wt.seenMu.Lock()
	seen, ok := wt.seen[p.Cfg.ID]
	again := !seen.busy && (!ok || time.Since(seen.at) >= wt.noteFresh)
	if again {
		seen.busy = true
		wt.seen[p.Cfg.ID] = seen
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
func (wt *Walkthroughs) recompute(p *serverpkg.Project) {
	var pc *git.ProjectChanges
	if _, version, _ := p.Status(); version > 0 {
		pc = p.Changes("")
	} else {
		ctx, cancel := context.WithTimeout(context.Background(), walkNoteLimit)
		defer cancel()
		var err error
		if pc, err = wt.changes(ctx, p); err != nil {
			wt.seenMu.Lock()
			seen := wt.seen[p.Cfg.ID]
			seen.at, seen.busy = time.Now(), false
			wt.seen[p.Cfg.ID] = seen
			wt.seenMu.Unlock()
			return
		}
	}
	wt.saw(p, walkFingerprint(pc))
}
