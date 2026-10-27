//go:build darwin || linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// ticketWalkEnv is a Workbench with ticket workspaces, for the walkthroughs of tickets: in its spaces
// dir WT-1's repo app has main.go changed on branch me/WT-1 since main and util.go not in git yet, and
// WT-2's repo app has no change; its ledger has both, implementing. testdata/walkthrough/claude.sh plays
// claude with its ticket stream, which waits at its gate while gate is a FIFO.
type ticketWalkEnv struct {
	t                               *testing.T
	dir, spaces, tickets, log, gate string
	env                             []string // the stand-in's environment
	cfg                             *config
	s                               *server
	wt                              *walkthroughs
}

func newTicketWalkEnv(t *testing.T, env ...string) *ticketWalkEnv {
	t.Helper()
	gitEnv(t)
	dir := realTempDir(t)
	e := &ticketWalkEnv{t: t, dir: dir, spaces: filepath.Join(dir, "ws"), tickets: filepath.Join(dir, "tickets"),
		log: filepath.Join(dir, "claude.log"), gate: filepath.Join(dir, "gate")}
	e.space("WT-1", true)
	e.space("WT-2", false)
	e.status("WT-1", statusImplementing)
	e.status("WT-2", statusImplementing)
	script, err := filepath.Abs(filepath.Join("testdata", "walkthrough", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	e.cfg = &config{Listen: "127.0.0.1:7878", Password: "walk-test-password-7f3a9c", Secret: "walk-test-secret", SpacesDir: e.spaces, TicketsDir: e.tickets,
		TicketCLI: filepath.Join(dir, "bin", "tix"), SpaceDocsFolder: "ticket-docs",
		ClaudeSessionsDir: filepath.Join(dir, "claude", "sessions"), ClaudeProjectsDir: filepath.Join(dir, "claude", "projects"),
		TmuxSocket: "cbt-walk-" + randomHex(4), WalkthroughCmd: []string{"/bin/sh", script}, path: filepath.Join(dir, "cfg", "config.json")}
	e.s = serverWith(e.cfg)
	e.s.discover()
	t.Cleanup(e.stopProjects)
	e.env = append([]string{"PATH=/usr/bin:/bin", "HOME=" + dir, "WT_LOG=" + e.log, "WT_GATE=" + e.gate, "WT_GENERATE=ticket"}, env...)
	e.wt = e.walkthroughs()
	return e
}

// space makes ticket key's workspace, <spaces>/<key>, with its repo app on branch me/<key> since main:
// main.go changed and util.go not in git yet when changed is set, else no change.
func (e *ticketWalkEnv) space(key string, changed bool) {
	e.t.Helper()
	repo := filepath.Join(e.spaces, key, "app")
	writeFile(e.t, filepath.Join(repo, "main.go"), walkMainBase)
	git(e.t, repo, "init", "-q", "-b", "main")
	git(e.t, repo, "add", "-A")
	git(e.t, repo, "commit", "-q", "-m", "init")
	git(e.t, repo, "checkout", "-q", "-b", "me/"+key)
	if changed {
		writeFile(e.t, filepath.Join(repo, "main.go"), walkMainNew)
		writeFile(e.t, filepath.Join(repo, "util.go"), walkUtil)
	}
}

// status writes ticket key's ledger file in status.
func (e *ticketWalkEnv) status(key, status string) {
	e.t.Helper()
	writeFile(e.t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Ticket %s", "status": %q, "updated": %q, "started": "2026-10-20"}`,
		key, key, status, rfc3339(time.Now())))
}

// walkthroughs is a server's walkthroughs over the env, its runs started by sh rather than the login
// shell, with the stand-in's environment; the jobs still running stop as the test ends.
func (e *ticketWalkEnv) walkthroughs() *walkthroughs {
	wt := newWalkthroughs(e.s)
	wt.launch = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	wt.env = e.env
	e.t.Cleanup(func() { stopWalkJobs(e.t, wt) })
	return wt
}

func (e *ticketWalkEnv) stopProjects() {
	for _, p := range e.s.projects {
		p.stop()
	}
}

// stopWalkJobs cancels the jobs of wt still running and waits for them to end.
func stopWalkJobs(t *testing.T, wt *walkthroughs) {
	wt.mu.Lock()
	running := slices.Collect(maps.Values(wt.running))
	wt.mu.Unlock()
	for _, j := range running {
		j.cancel()
		if !eventually(10*time.Second, func() bool { _, _, done, _ := j.since(0); return done }) {
			t.Errorf("job %s did not end", j.id)
		}
	}
}

// project is the server's project of ticket key's workspace.
func (e *ticketWalkEnv) project(key string) *project {
	e.t.Helper()
	e.s.mu.Lock()
	defer e.s.mu.Unlock()
	for _, p := range e.s.projects {
		if p.cfg.Path == filepath.Join(e.spaces, key) {
			return p
		}
	}
	e.t.Fatalf("no project of %s", key)
	return nil
}

// ran is the directories the stand-in claude ran in, in order, of the runs whose record it wrote
// whole: one cut off in the middle of it would run into the next.
func (e *ticketWalkEnv) ran() []string {
	e.t.Helper()
	data, err := os.ReadFile(e.log)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		e.t.Fatal(err)
	}
	recs := strings.Split(string(data), "\x1e")
	var dirs []string
	for _, rec := range recs[:len(recs)-1] {
		cwd, _, _ := strings.Cut(rec, "\x1f")
		dirs = append(dirs, strings.TrimPrefix(cwd, "cwd="))
	}
	return dirs
}

// makeGate has the stand-in wait at its gate until release.
func (e *ticketWalkEnv) makeGate() {
	e.t.Helper()
	if err := syscall.Mkfifo(e.gate, 0o600); err != nil {
		e.t.Fatal(err)
	}
}

// release lets the stand-in waiting at its gate go on, and removes the gate for later runs.
func (e *ticketWalkEnv) release() {
	e.t.Helper()
	if err := os.WriteFile(e.gate, []byte("go\n"), 0o600); err != nil {
		e.t.Fatal(err)
	}
	if err := os.Remove(e.gate); err != nil {
		e.t.Fatal(err)
	}
}

// current is the walkthrough of the changes of ticket key's workspace as wt has it, nil without one.
func (e *ticketWalkEnv) current(wt *walkthroughs, key string) *walkCurrent {
	e.t.Helper()
	cur, err := wt.current(context.Background(), e.project(key), walkTarget{})
	if err != nil {
		e.t.Fatal(err)
	}
	return cur
}

// waitJob waits for a job to end and returns its done event.
func waitJob(t *testing.T, j *walkJob) walkEvent {
	t.Helper()
	if !eventually(20*time.Second, func() bool { _, _, done, _ := j.since(0); return done }) {
		t.Fatalf("job %s did not end", j.id)
	}
	_, events, _, _ := j.since(0)
	var done walkEvent
	if err := json.Unmarshal(events[len(events)-1], &done); err != nil {
		t.Fatal(err)
	}
	return done
}

// settle waits until the fallback's generation, if any, ended and the fallback took it in.
func (e *ticketWalkEnv) settle(a *walkAuto) {
	e.t.Helper()
	idle := func() bool {
		a.mu.Lock()
		defer a.mu.Unlock()
		return a.job == nil
	}
	if !eventually(20*time.Second, idle) {
		e.t.Fatal("the fallback's generation did not end")
	}
}

// autoState is the fallback's state as its file keeps it.
func (e *ticketWalkEnv) autoState() walkAutoState {
	e.t.Helper()
	var st walkAutoState
	data, err := os.ReadFile(filepath.Join(e.dir, "cfg", "walkthroughs", walkAutoFile))
	if err != nil {
		e.t.Fatal(err)
	}
	if err := json.Unmarshal(data, &st); err != nil {
		e.t.Fatal(err)
	}
	return st
}

// look has the fallback look at its queue once, and waits for the generation it started.
func (e *ticketWalkEnv) look(a *walkAuto) {
	e.t.Helper()
	a.look(context.Background())
	e.settle(a)
}

// Once a ticket comes to await review, the server writes the walkthrough of its workspace's changes
// itself, as the Walkthrough tab's Generate would, its agent's own model and effort, and records the
// change state it wrote it for.
func TestWalkAutoWritesTheWalkthroughOfATicketComeToAwaitReview(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.status("WT-1", statusAwaitingReview)
	a := newWalkAuto(e.wt)
	a.arrived("WT-1")
	if st := e.autoState(); !slices.Equal(st.Queue, []string{"WT-1"}) {
		t.Fatalf("the ticket come to await review is not kept: %+v", st)
	}
	e.look(a)
	cur := e.current(e.wt, "WT-1")
	if cur == nil || cur.Stale || len(cur.Tour.Steps) != 3 || cur.Agent != agentClaude || cur.Model != "" || cur.Effort != "" {
		t.Fatalf("the walkthrough written: %+v", cur)
	}
	if ran := e.ran(); !slices.Equal(ran, []string{filepath.Join(e.spaces, "WT-1")}) {
		t.Errorf("claude ran in %q", ran)
	}
	if st := e.autoState(); len(st.Queue) != 0 || !maps.Equal(st.Tried, map[string]string{"WT-1": cur.Fingerprint}) {
		t.Errorf("state once written: %+v, the change set %s", st, cur.Fingerprint)
	}

	a.arrived("WT-1")
	e.look(a)
	if n := len(e.ran()); n != 1 {
		t.Errorf("the ticket coming again with its walkthrough current: claude ran %d times", n)
	}
	if st := e.autoState(); len(st.Queue) != 0 {
		t.Errorf("queue %q", st.Queue)
	}

	writeFile(t, filepath.Join(e.spaces, "WT-1", "app", "util.go"), walkUtil+"\n// shout is loud.\n")
	a.arrived("WT-1")
	e.look(a)
	if cur := e.current(e.wt, "WT-1"); len(e.ran()) != 2 || cur == nil || cur.Stale {
		t.Errorf("the ticket coming again with new changes: claude ran %d times, walkthrough %+v", len(e.ran()), cur)
	}
}

// A walkthrough the fallback could not write is not tried again for the same changes: only a new
// change state is.
func TestWalkAutoTriesOncePerChangeState(t *testing.T) {
	e := newTicketWalkEnv(t, "WT_GENERATE=crash")
	e.status("WT-1", statusAwaitingReview)
	a := newWalkAuto(e.wt)
	a.arrived("WT-1")
	e.look(a)
	if cur := e.current(e.wt, "WT-1"); cur != nil || len(e.ran()) != 1 {
		t.Fatalf("a failed run: claude ran %d times, walkthrough %+v", len(e.ran()), cur)
	}
	st := e.autoState()
	if len(st.Queue) != 0 || st.Tried["WT-1"] == "" {
		t.Errorf("state once failed: %+v", st)
	}

	a.arrived("WT-1")
	e.look(a)
	if n := len(e.ran()); n != 1 {
		t.Errorf("tried again for the same changes: claude ran %d times", n)
	}

	writeFile(t, filepath.Join(e.spaces, "WT-1", "app", "util.go"), walkUtil+"\n// shout is loud.\n")
	a.arrived("WT-1")
	e.look(a)
	if n := len(e.ran()); n != 2 {
		t.Errorf("the changes moved on: claude ran %d times, want 2", n)
	}
}

// A ticket that no longer awaits review, has no workspace or no changes, or whose walkthrough is
// current already, leaves the queue with nothing written.
func TestWalkAutoLeavesTicketsThatNeedNoWalkthrough(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.status("WT-2", statusAwaitingReview) // no changes
	e.status("WT-3", statusAwaitingReview) // no workspace
	a := newWalkAuto(e.wt)
	for _, key := range []string{"WT-1", "WT-2", "WT-3", "WT-9"} { // WT-1 implementing, WT-9 not in the ledger
		a.arrived(key)
	}
	e.look(a)
	if st := e.autoState(); len(st.Queue) != 0 || len(st.Tried) != 0 || len(e.ran()) != 0 {
		t.Fatalf("state %+v, claude ran %d times", st, len(e.ran()))
	}

	e.status("WT-1", statusAwaitingReview)
	j, _ := e.wt.start(e.project("WT-1"), walkGenerate, walkTarget{}, func(ctx context.Context, j *walkJob) walkEvent {
		run, _ := walkRequest{}.run()
		return e.wt.generate(ctx, j, e.project("WT-1"), run, nil)
	})
	if done := waitJob(t, j); done.OK == nil || !*done.OK {
		t.Fatalf("the tab's generation: %+v", done)
	}
	a.arrived("WT-1")
	e.look(a)
	if st := e.autoState(); len(st.Queue) != 0 || len(st.Tried) != 0 || len(e.ran()) != 1 {
		t.Errorf("a ticket whose walkthrough is current: state %+v, claude ran %d times", st, len(e.ran()))
	}
}

// Of several tickets come to await review at once, the fallback writes one walkthrough at a time, the
// others waiting their turn in order.
func TestWalkAutoWritesOneAtATime(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.space("WT-3", true)
	e.s.discover()
	e.status("WT-1", statusAwaitingReview)
	e.status("WT-3", statusAwaitingReview)
	e.makeGate()
	a := newWalkAuto(e.wt)
	a.arrived("WT-1")
	a.arrived("WT-3")
	a.look(context.Background())
	if !eventually(10*time.Second, func() bool { return len(e.ran()) == 1 }) {
		t.Fatal("no run started")
	}
	a.look(context.Background())
	if n := len(e.ran()); n != 1 || e.wt.runningJob(e.project("WT-3").cfg.ID, walkGenerate) != nil {
		t.Errorf("a second run while the first goes on: claude ran %d times", n)
	}
	if st := e.autoState(); !slices.Equal(st.Queue, []string{"WT-1", "WT-3"}) {
		t.Errorf("queue while WT-1's walkthrough is written: %q", st.Queue)
	}
	e.release()
	e.settle(a)
	e.look(a)
	want := []string{filepath.Join(e.spaces, "WT-1"), filepath.Join(e.spaces, "WT-3")}
	if ran := e.ran(); !slices.Equal(ran, want) {
		t.Errorf("claude ran in %q, want %q", ran, want)
	}
	for _, key := range []string{"WT-1", "WT-3"} {
		if cur := e.current(e.wt, key); cur == nil || cur.Stale {
			t.Errorf("%s's walkthrough: %+v", key, cur)
		}
	}
	if st := e.autoState(); len(st.Queue) != 0 || len(st.Tried) != 2 {
		t.Errorf("state %+v", st)
	}
}

// A generation that Workbench's stop cut off leaves its ticket queued, not tried: the next start
// writes its walkthrough.
func TestWalkAutoWritesItAfterARestart(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.status("WT-1", statusAwaitingReview)
	e.makeGate()
	a := newWalkAuto(e.wt)
	a.arrived("WT-1")
	a.look(context.Background())
	if !eventually(10*time.Second, func() bool { return len(e.ran()) == 1 }) {
		t.Fatal("no run started")
	}
	e.wt.stop(time.Now().Add(10 * time.Second))
	e.settle(a)
	if st := e.autoState(); !slices.Equal(st.Queue, []string{"WT-1"}) || len(st.Tried) != 0 {
		t.Fatalf("state once stopped: %+v", st)
	}
	if err := os.Remove(e.gate); err != nil {
		t.Fatal(err)
	}

	wt := e.walkthroughs()
	b := newWalkAuto(wt)
	e.look(b)
	if cur := e.current(wt, "WT-1"); cur == nil || cur.Stale || len(e.ran()) != 2 {
		t.Errorf("after the restart: claude ran %d times, walkthrough %+v", len(e.ran()), cur)
	}
	if st := e.autoState(); len(st.Queue) != 0 || st.Tried["WT-1"] == "" {
		t.Errorf("state after the restart: %+v", st)
	}
}

// As it starts, the fallback forgets the tickets it kept whose space is gone, as it forgets those gone
// from the ledger, and keeps the others in their order.
func TestWalkAutoForgetsTicketsWithoutASpace(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.status("WT-3", statusAwaitingReview)
	e.status("WT-4", statusAwaitingReview)
	e.space("WT-4", true)
	writeFile(t, filepath.Join(e.dir, "cfg", "walkthroughs", walkAutoFile),
		`{"queue": ["WT-3", "WT-1", "WT-2"], "tried": {"WT-1": "f1", "WT-2": "f2", "WT-3": "f3", "WT-4": "f4", "WT-9": "f9"}}`)
	if err := os.RemoveAll(filepath.Join(e.spaces, "WT-2")); err != nil {
		t.Fatal(err)
	}
	a := newWalkAuto(e.wt)
	if !slices.Equal(a.state.Queue, []string{"WT-1"}) || !maps.Equal(a.state.Tried, map[string]string{"WT-1": "f1", "WT-4": "f4"}) {
		t.Errorf("state kept: %+v", a.state)
	}
}

// The Walkthrough tab's own Generate runs on alone, one job per workspace: the fallback waits for it,
// then finds the walkthrough current and writes none.
func TestWalkAutoBesideTheTabsGenerate(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.status("WT-1", statusAwaitingReview)
	e.makeGate()
	mux := http.NewServeMux()
	e.wt.routes(mux)
	rec := call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.project("WT-1").cfg.ID})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the tab's Generate: code %d, %s", rec.Code, rec.Body)
	}
	job := decode[map[string]string](t, rec)["job"]
	a := newWalkAuto(e.wt)
	a.arrived("WT-1")
	a.look(context.Background())
	if !eventually(10*time.Second, func() bool { return len(e.ran()) == 1 }) {
		t.Fatal("the tab's run did not start")
	}
	a.mu.Lock()
	mine := a.job
	a.mu.Unlock()
	if mine != nil || !slices.Equal(e.autoState().Queue, []string{"WT-1"}) {
		t.Errorf("the fallback started a job (%v) or dropped the ticket while the tab's runs", mine)
	}
	e.release()
	waitJob(t, e.wt.job(job))
	e.look(a)
	if st := e.autoState(); len(st.Queue) != 0 || len(st.Tried) != 0 || len(e.ran()) != 1 {
		t.Errorf("after the tab's run: state %+v, claude ran %d times", st, len(e.ran()))
	}
}

// auto_walkthrough, true unless false, has the server keep its fallback where it writes walkthroughs
// and has a ticket tool and a config file.
func TestAutoWalkthroughConfig(t *testing.T) {
	for _, c := range []struct {
		json string
		want bool
	}{{`{}`, true}, {`{"auto_walkthrough": true}`, true}, {`{"auto_walkthrough": false}`, false}} {
		path := filepath.Join(t.TempDir(), "config.json")
		writeFile(t, path, c.json)
		cfg, err := loadConfigEnv(path, func(string) string { return "" })
		if err != nil || cfg.autoWalkthrough() != c.want {
			t.Errorf("%s: autoWalkthrough %v, %v", c.json, cfg != nil && cfg.autoWalkthrough(), err)
		}
	}
	for _, on := range []bool{true, false} {
		s := serverWith(&config{Listen: "127.0.0.1:7878", path: filepath.Join(t.TempDir(), "config.json"), TicketCLI: "/opt/bin/tix", AutoWalkthrough: &on})
		registerWalkthroughs(s, http.NewServeMux())
		t.Cleanup(func() { s.stopFeatures(time.Now().Add(5 * time.Second)) })
		if got := walkAutoOf(s) != nil; got != on {
			t.Errorf("auto_walkthrough %v: a fallback %v", on, got)
		}
	}
	noTool := serverWith(&config{Listen: "127.0.0.1:7878", path: filepath.Join(t.TempDir(), "config.json"), builtin: &settingDefaults{}})
	registerWalkthroughs(noTool, http.NewServeMux())
	t.Cleanup(func() { noTool.stopFeatures(time.Now().Add(5 * time.Second)) })
	if walkAutoOf(noTool) != nil || noTool.features().AutoWalkthrough {
		t.Error("a server without a ticket tool has a fallback")
	}
	if walkAutoOf(serverWith(&config{Listen: "127.0.0.1:7878"})) != nil {
		t.Error("a server without walkthroughs has a fallback")
	}
}

// The journal's watcher tells the fallback of each ticket it sees come to await review, from another
// status or straight into it, and of none its first look finds there.
func TestJournalTellsTheTicketsComeToAwaitReview(t *testing.T) {
	e := journalSetup(t)
	var told []string
	e.j.awaitingReview = func(key string) { told = append(told, key) }
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", statusImplementing, "", "2026-10-19T13:00:00Z", ""))
	e.write("DEMO-2.json", journalTicketFile("DEMO-2", statusAwaitingReview, "", "2026-10-19T13:00:00Z", ""))
	e.scan()
	if len(told) != 0 {
		t.Fatalf("the first look told %q", told)
	}
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", statusAwaitingReview, "", "2026-10-19T14:00:20Z", ""))
	e.clock.advance(journalEvery)
	e.scan()
	e.clock.advance(journalEvery)
	e.scan()
	e.write("DEMO-3.json", journalTicketFile("DEMO-3", statusAwaitingReview, "", "2026-10-19T14:00:50Z", ""))
	e.write("DEMO-2.json", journalTicketFile("DEMO-2", statusPROpen, "", "2026-10-19T14:00:50Z", ""))
	e.clock.advance(journalEvery)
	e.scan()
	if !slices.Equal(told, []string{"DEMO-1", "DEMO-3"}) {
		t.Errorf("told %q", told)
	}
}

// The journal's watcher starts once every feature registered its routes, the walkthroughs' fallback
// among them, so that its first look tells the fallback of a ticket that came to await review while
// Workbench was down.
func TestJournalTellsTheFallbackOfATicketComeWhileDown(t *testing.T) {
	e := newTicketWalkEnv(t)
	journalNew(e.s).scan(context.Background())
	e.status("WT-1", statusAwaitingReview)
	savedRegistrars, savedStarters, savedWatch := routeRegistrars, featureStarters, journalWatch
	t.Cleanup(func() { routeRegistrars, featureStarters, journalWatch = savedRegistrars, savedStarters, savedWatch })
	journalWatch = true
	featureStarters = []func(*server){startJournal}
	routeRegistrars = []func(*server, *http.ServeMux){func(s *server, _ *http.ServeMux) {
		e.wt.auto = newWalkAuto(e.wt)
		walksBySrv.Store(s, e.wt)
	}}
	e.s.routes(http.NewServeMux(), http.NotFoundHandler())
	t.Cleanup(func() {
		e.s.stopFeatures(time.Now().Add(10 * time.Second))
		walksBySrv.Delete(e.s)
	})
	queued := func() bool {
		e.wt.auto.mu.Lock()
		defer e.wt.auto.mu.Unlock()
		return slices.Equal(e.wt.auto.state.Queue, []string{"WT-1"})
	}
	if !eventually(10*time.Second, queued) {
		t.Errorf("the fallback was told of no ticket: %+v", e.autoState())
	}
}

// An awaiting-review ticket's card notes the walkthrough of its workspace's changes: writing while
// one is being written, ready while it is current, nothing once the changes moved on, nor for a
// walkthrough of code.
func TestWalkthroughNote(t *testing.T) {
	e := newTicketWalkEnv(t)
	id := e.project("WT-1").cfg.ID
	if n := e.wt.note(id); n != "" {
		t.Errorf("before any walkthrough: %q", n)
	}
	e.makeGate()
	mux := http.NewServeMux()
	e.wt.routes(mux)
	rec := call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": id})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	if n := e.wt.note(id); n != walkNoteWriting {
		t.Errorf("while it is written: %q", n)
	}
	e.release()
	waitJob(t, e.wt.job(decode[map[string]string](t, rec)["job"]))
	if n := e.wt.note(id); n != walkNoteReady {
		t.Errorf("once written: %q", n)
	}

	release := make(chan struct{})
	code, _ := e.wt.start(e.project("WT-1"), walkGenerate, walkTarget{Mode: walkModeCode, Conversation: "c1", Answer: "a1"},
		func(ctx context.Context, _ *walkJob) walkEvent {
			<-release
			return walkFailed(errors.New("the stand-in walkthrough of code"))
		})
	if n := e.wt.note(id); n != walkNoteReady {
		t.Errorf("while a walkthrough of code is written: %q", n)
	}
	close(release)
	waitJob(t, code)

	writeFile(t, filepath.Join(e.spaces, "WT-1", "app", "util.go"), walkUtil+"\n// shout is loud.\n")
	e.wt.noteFresh = 0
	if !eventually(10*time.Second, func() bool { return e.wt.note(id) == "" }) {
		t.Errorf("once the changes moved on: %q", e.wt.note(id))
	}
	if n := e.wt.note("nope"); n != "" {
		t.Errorf("an unknown project: %q", n)
	}
}

// GET /api/dashboard notes on each awaiting-review ticket how the walkthrough of its workspace's
// changes stands, and on no other ticket.
func TestDashboardNotesTheWalkthroughOfATicketAwaitingReview(t *testing.T) {
	e := newTicketWalkEnv(t)
	walksBySrv.Store(e.s, e.wt)
	t.Cleanup(func() { walksBySrv.Delete(e.s) })
	e.status("WT-1", statusAwaitingReview)
	e.status("WT-2", statusAwaitingReview)
	j, _ := e.wt.start(e.project("WT-1"), walkGenerate, walkTarget{}, func(ctx context.Context, j *walkJob) walkEvent {
		run, _ := walkRequest{}.run()
		return e.wt.generate(ctx, j, e.project("WT-1"), run, nil)
	})
	waitJob(t, j)
	d := newDashboard(e.s)
	d.panes = func(context.Context, string) ([]tmuxPane, error) { return nil, nil }
	d.hostTable = func(context.Context) (string, error) { return "", nil }
	d.started = func(context.Context, []int, time.Time) map[int]time.Time { return nil }
	notes := func() map[string]string {
		out := map[string]string{}
		for _, t := range d.build(context.Background(), time.Now(), dashDays).Tickets {
			out[t.Key] = t.Walkthrough
		}
		return out
	}
	if got := notes(); !maps.Equal(got, map[string]string{"WT-1": walkNoteReady, "WT-2": ""}) {
		t.Errorf("notes %v", got)
	}
	e.status("WT-1", statusImplementing)
	if got := notes(); got["WT-1"] != "" {
		t.Errorf("a ticket in progress: %q", got["WT-1"])
	}
	var payload struct {
		Tickets []map[string]any `json:"tickets"`
	}
	e.status("WT-1", statusAwaitingReview)
	data, _ := json.Marshal(d.build(context.Background(), time.Now(), dashDays))
	if err := json.Unmarshal(data, &payload); err != nil {
		t.Fatal(err)
	}
	for _, tk := range payload.Tickets {
		if _, has := tk["walkthrough"]; has != (tk["key"] == "WT-1") {
			t.Errorf("%v: walkthrough %v", tk["key"], tk["walkthrough"])
		}
	}
}

// POST /api/walkthrough/generate with changed writes a walkthrough of a workspace's changes alone:
// one without changes is refused, 409 {error}, and nothing runs; changed is no option of a
// walkthrough of code.
func TestWalkthroughGenerateChangedOnly(t *testing.T) {
	e := newTicketWalkEnv(t)
	mux := http.NewServeMux()
	e.wt.routes(mux)
	rec := call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.project("WT-2").cfg.ID, "changed": true})
	if rec.Code != http.StatusConflict || decode[map[string]string](t, rec)["error"] != "no changes to walk through" {
		t.Errorf("a workspace without changes: code %d, %s", rec.Code, rec.Body)
	}
	rec = call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.project("WT-1").cfg.ID, "changed": true, "mode": walkModeCode, "conversation": "c1"})
	if rec.Code != http.StatusBadRequest {
		t.Errorf("changed with mode code: code %d, %s", rec.Code, rec.Body)
	}
	if n := len(e.ran()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
	rec = call(t, mux, "POST", "/api/walkthrough/generate?changed=true&project="+e.project("WT-1").cfg.ID, nil)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("a workspace with changes: code %d, %s", rec.Code, rec.Body)
	}
	if done := waitJob(t, e.wt.job(decode[map[string]string](t, rec)["job"])); done.OK == nil || !*done.OK || len(done.Tour.Steps) != 3 {
		t.Errorf("done %+v", done)
	}
}
