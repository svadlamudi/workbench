//go:build darwin || linux

package main

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// standInEndCases are the ticket tool's lock commands for standInEnd, which say what they did.
const standInEndCases = `lock|queue) echo "dev: $*" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;`

// endEnv is a close-out env (newCloseOutEnv) whose server keeps its state in a config dir, <root>/cfg,
// as the installed one does, with a dev env named dev. Its ticket tool takes the lock's commands too,
// and its clean removes the ticket's space and drops its session registrations, as the ticket tool's
// does. PROJ-1 and PROJ-2 are done, each keeping its space, a project of the server.
type endEnv struct {
	*ticketEnv
	tc     *tmuxCtl
	cfg    string
	rv     *reviews
	drafts *drafts
	wt     *walkthroughs
	pm     *pullMain
	sb     *sessionBoard
}

func newEndEnv(t *testing.T) *endEnv {
	t.Helper()
	e, tc := newCloseOutEnv(t)
	script := strings.Replace(standInCloseOut, `	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, `	grep -l -x "$2" "$dir"/sessions/* 2>/dev/null | xargs rm -f
	rm -rf "${spaces:?}/${2:?}"
	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, 1)
	script = strings.Replace(script, "dir=@DIR@ log=@LOG@\n", "dir=@DIR@ log=@LOG@ spaces=@SPACES@\n", 1)
	script = strings.Replace(script, `*) echo "ticket: unknown command $1" >&2; exit 1 ;;`, standInEndCases, 1)
	writeScript(t, e.srv.cfg.TicketCLI, script, "@DIR@", e.tickets, "@LOG@", e.cliLog, "@SPACES@", e.spaces)
	cfg := filepath.Join(e.root, "cfg")
	e.srv.cfg.path = filepath.Join(cfg, "config.json")
	e.srv.cfg.DevEnv = &devEnvConfig{Name: "dev"}
	x := &endEnv{ticketEnv: e, tc: tc, cfg: cfg}
	rv, _ := reviewsBySrv.Load(e.srv)
	x.rv = rv.(*reviews)
	x.rv.dir = filepath.Join(cfg, "reviews")
	x.drafts = &drafts{s: e.srv, store: newDraftStore(filepath.Join(cfg, "drafts"))}
	draftsBySrv.Store(e.srv, x.drafts)
	t.Cleanup(func() { draftsBySrv.Delete(e.srv) })
	namesBySrv.Store(e.srv, &nameCounts{path: filepath.Join(cfg, sessionNamesFile)})
	sb, _ := sessionBoards.Load(e.srv)
	x.sb = sb.(*sessionBoard)
	x.sb.path = filepath.Join(cfg, sessionBoardFile)
	wt, _ := walksBySrv.Load(e.srv)
	x.wt = wt.(*walkthroughs)
	x.wt.auto = &walkAuto{wt: x.wt, state: walkAutoState{Queue: []string{}, Tried: map[string]string{}}}
	pm, _ := pullMainsBySrv.Load(e.srv)
	x.pm = pm.(*pullMain)
	for _, key := range []string{"PROJ-1", "PROJ-2"} {
		e.ticket(t, key, "done", "Done", "done")
		space := x.space(key)
		writeFile(t, filepath.Join(space, "web", "main.go"), "package main\n")
		e.srv.mu.Lock()
		e.srv.projects[strings.ToLower(key)] = &project{cfg: &projectConfig{ID: strings.ToLower(key), Name: key, Path: space}, srv: e.srv}
		e.srv.mu.Unlock()
	}
	return x
}

func (x *endEnv) space(key string) string { return filepath.Join(x.spaces, key) }

// leaves gives ticket key what a ticket leaves behind: an idle shell, an Agent tab conversation of its
// workspace, its review with a draft comment and a queued round, an editor draft of a file in its
// space, a walkthrough record and an entry of the Walkthroughs list left in the config dir, its turn
// among the auto walkthroughs, a queued Pull in latest main, its session names' count, a board mark of
// its shell and a session registered to it in the ledger.
func endEnvLeaves(x *endEnv, t *testing.T, key string) {
	t.Helper()
	space, id, now := x.space(key), strings.ToLower(key), time.Now().UTC().Truncate(time.Second)
	x.terminal(t, x.tc, key+"-sh-1", key, sessionShell, testShell(t)...)
	endEnvChat(x, t, key, "Why does "+key+" retry?", false)
	x.rv.mu.Lock()
	err := x.rv.put(&review{Workspace: space, Round: 2, Edited: []string{},
		Comments: []reviewComment{{ID: "c1", File: "web/main.go", Side: "new", Start: 1, End: 1, Anchor: "package main", Body: "Why?", Status: reviewDraft, Created: now, Updated: now}},
		Rounds:   []reviewRound{{N: 1, Verdict: verdictChanges, Submitted: now, Comments: []string{}, QueuedAt: now}}})
	x.rv.queued[space] = true
	x.rv.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	text := "package main // edited\n"
	if err := x.drafts.store.put(draftMeta{Project: id, Path: filepath.Join(space, "web", "main.go"), Base: "new", Client: "c-" + id, Updated: now, Size: len(text)}, []byte(text)); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(x.cfg, "walkthroughs", id+".json"), fmt.Sprintf(`{"project": %q, "path": %q}`, id, space))
	writeFile(t, filepath.Join(x.cfg, "tours", "20261030-120000-"+id+".json"), fmt.Sprintf(`{"id": "20261030-120000-%s", "project": %q, "encoded": "x"}`, id, id))
	x.wt.auto.mu.Lock()
	x.wt.auto.state.Queue = append(x.wt.auto.state.Queue, key)
	x.wt.auto.mu.Unlock()
	x.pm.enqueue(space, key, mainPick{Prompt: "pull " + key + " web=rebase"}, submitConflict{Reason: "busy"}, now)
	if _, err := sessionNamesOf(x.srv).next(key, nil); err != nil {
		t.Fatal(err)
	}
	x.sb.mu.Lock()
	x.sb.load()
	x.sb.marks["tmux:"+key+"-sh-1"] = sessionEntry{sessionMark: sessionMark{State: sessionParked, At: rfc3339(now)}}
	x.sb.mu.Unlock()
	writeFile(t, filepath.Join(x.tickets, "sessions", "0e0b1d0a-0000-4000-8000-0000000000"+id[len(id)-2:]), key+"\n")
}

// chat adds an Agent tab conversation of ticket key's workspace, whose turn runs when running, and
// returns it with the turn's context, done once the turn was stopped.
func endEnvChat(x *endEnv, t *testing.T, key, title string, running bool) (string, context.Context) {
	t.Helper()
	endAgents(x).mu.Lock()
	defer endAgents(x).mu.Unlock()
	convs := endAgents(x).conversations()
	id := fmt.Sprintf("0e0b1d0a-0000-4000-8000-%012d", len(convs)+1)
	c := &agentConv{ID: id, Title: title, Created: time.Now(), Updated: time.Now(), Agent: agentClaude, Scope: strings.ToLower(key), Root: x.space(key), Messages: []agentMessage{}}
	convs[id] = c
	if err := endAgents(x).save(c); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if running {
		endAgents(x).running[id] = &walkJob{id: "turn-" + id[len(id)-2:], kind: "agent", project: id, cancel: cancel, changed: make(chan struct{})}
	}
	return id, ctx
}

// walkJob runs a generation of the walkthrough of ticket key's workspace, returning its context, done
// once the job was stopped.
func (x *endEnv) walkJob(t *testing.T, key string) context.Context {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	id := strings.ToLower(key)
	x.wt.mu.Lock()
	x.wt.running[id+"\x00"+walkGenerate] = &walkJob{id: "gen-" + id, kind: walkGenerate, project: id, cancel: cancel, changed: make(chan struct{})}
	x.wt.mu.Unlock()
	return ctx
}

// devLock has ticket holder hold the dev env's lock, and waiter wait for it.
func (x *endEnv) devLock(t *testing.T, holder, waiter string) {
	t.Helper()
	now := time.Now().UTC()
	writeFile(t, filepath.Join(x.tickets, "dev.lock"), fmt.Sprintf(`{"ticket": %q, "reason": "deploy + test", "since": %q, "expires": %q}`,
		holder, rfc3339(now), rfc3339(now.Add(time.Hour))))
	writeFile(t, filepath.Join(x.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket": %q, "reason": "deploy + test", "since": %q, "seen": %q}]`, waiter, rfc3339(now), rfc3339(now)))
}

// left lists what ticket key still leaves, kind by kind, as endsOf finds it, but its dev env lock.
func endEnvLeft(x *endEnv, t *testing.T, key string) []string {
	t.Helper()
	var out []string
	if names, _ := ticketOpsOf(x.srv).ticketSessions(key); len(names) > 0 {
		out = append(out, "terminals")
	}
	space := x.space(key)
	if len(endAgents(x).ofWorkspace(space)) > 0 {
		out = append(out, "chats")
	}
	if x.rv.count(space) != nil {
		out = append(out, "review")
	}
	if len(x.drafts.store.within(space)) > 0 {
		out = append(out, "drafts")
	}
	if len(configWalks(x.srv.cfg, space, strings.ToLower(key))) > 0 {
		out = append(out, "walkthroughs")
	}
	if x.wt.auto.has(key) {
		out = append(out, "auto")
	}
	if x.pm.queued(space) != nil {
		out = append(out, "pull")
	}
	if sessionNamesOf(x.srv).has(key) {
		out = append(out, "names")
	}
	if len(x.sb.marksOf([]string{key + "-sh-1"})) > 0 {
		out = append(out, "marks")
	}
	if len(registeredTo(x.tickets, key)) > 0 {
		out = append(out, "registrations")
	}
	return out
}

var everything = []string{"terminals", "chats", "review", "drafts", "walkthroughs", "auto", "pull", "names", "marks", "registrations"}

func kinds(bs []belonging) []string {
	var out []string
	for _, b := range bs {
		out = append(out, b.Kind)
	}
	return out
}

// Clean Up's dry run lists every kind of what the ticket left beside its tool's dry run, each worded as
// a thing it holds, changing nothing; with End sessions, the clean ends them all once the tool's clean
// went through, and says of each what became of it: its idle shell killed, the Agent tab turn and the
// walkthrough job of its workspace stopped, its dev env lock passed on (the command among its steps),
// its queued pull dropped, its review set aside then forgotten, its conversations, drafts,
// walkthrough files, auto walkthrough turn, session names' count and board mark gone, its
// registrations dropped by the tool. Another ticket's, and a terminal outside the space that is not
// tagged with the key, stay as they are.
func TestCleanEndsWhatTheTicketLeft(t *testing.T) {
	x := newEndEnv(t)
	endEnvLeaves(x, t, "PROJ-1")
	endEnvLeaves(x, t, "PROJ-2")
	_, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	job := x.walkJob(t, "PROJ-1")
	x.devLock(t, "PROJ-1", "PROJ-2")
	if err := x.tc.newSession(newSessionCmd{name: "notes-sh", dir: x.root, cols: 80, rows: 24, argv: testShell(t)}); err != nil {
		t.Fatal(err)
	}

	rec := call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true})
	preview := decode[cleanPreview](t, rec)
	want := []string{endTerminals, endJobs, endDevEnv, endPull, endReview, endChats, endAnswering, endDrafts, endWalks, endMarks, endNames, endRegistered}
	if got := kinds(preview.Belongings); rec.Code != http.StatusOK || !slices.Equal(got, want) {
		t.Fatalf("preview: %d %v\nwant %v", rec.Code, got, want)
	}
	byKind := map[string]belonging{}
	for _, b := range preview.Belongings {
		byKind[b.Kind] = b
	}
	for kind, what := range map[string]string{
		endJobs: "2 running jobs", endDevEnv: "its hold on the dev lock", endReview: "a review of 1 comment (1 draft) and 1 round (1 queued)",
		endChats: "1 Agent tab conversation", endAnswering: "1 Agent tab conversation being answered", endDrafts: "1 unsaved editor draft",
		endWalks: "2 walkthrough files left in the config dir and its place among the walkthroughs written for review",
		endMarks: "1 board mark of its terminals", endNames: "the numbering of its session names (PROJ-1-N)",
		endRegistered: "1 session registration in the ledger",
	} {
		if byKind[kind].What != what || !byKind[kind].Goes {
			t.Errorf("%s = %+v, want %q", kind, byKind[kind], what)
		}
	}
	if b := byKind[endDrafts]; !slices.Equal(b.Names, []string{"web/main.go"}) {
		t.Errorf("drafts named %v", b.Names)
	}
	if got := endEnvLeft(x, t, "PROJ-1"); !slices.Equal(got, everything) || turn.Err() != nil || job.Err() != nil {
		t.Fatalf("the dry run ended %v, turn %v, job %v", got, turn.Err(), job.Err())
	}

	rec = call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true})
	res := decode[cleanResult](t, rec)
	if !res.OK || !slices.Equal(res.Killed, []string{"PROJ-1-sh-1"}) || !slices.Equal(kinds(res.Ended), want) {
		t.Fatalf("clean = %d %+v", rec.Code, res)
	}
	notes := map[string]string{endTerminals: "killed", endJobs: "stopped", endDevEnv: "given up, the lock passing to the next waiter", endPull: "dropped",
		endChats: "deleted", endAnswering: "its answer stopped, then deleted", endDrafts: "deleted", endWalks: "removed", endMarks: "dropped", endNames: "forgotten",
		endRegistered: "dropped by the ticket tool's clean"}
	for _, b := range res.Ended {
		if !b.Goes || b.Why != "" || b.Kind != endReview && b.Note != notes[b.Kind] {
			t.Errorf("%s did not go, or says not what became of it: %+v", b.Kind, b)
		}
	}
	if last := res.Steps[len(res.Steps)-1]; last.Cmd != "ticket lock revoke PROJ-1 --to none" || !last.ok() {
		t.Errorf("the lock's step: %+v", last)
	}
	if got := endEnvLeft(x, t, "PROJ-1"); len(got) != 0 {
		t.Errorf("PROJ-1 still leaves %v", got)
	}
	if turn.Err() == nil || job.Err() == nil {
		t.Errorf("the jobs run on: turn %v, job %v", turn.Err(), job.Err())
	}
	if got := endEnvLeft(x, t, "PROJ-2"); !slices.Equal(got, everything) {
		t.Errorf("PROJ-2 leaves %v, want %v", got, everything)
	}
	if names := x.sessionNames(t); !slices.Equal(names, []string{"PROJ-2-sh-1", "notes-sh"}) {
		t.Errorf("sessions left: %v", names)
	}
	if calls := joined(invocations(t, x.cliLog)); !slices.Equal(calls, []string{"clean PROJ-1 --dry-run", "clean PROJ-1", "lock revoke PROJ-1 --to none"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	if last := x.pm.lastOf(x.space("PROJ-1")); last == nil || last.Dropped != "PROJ-1 was cleaned up" {
		t.Errorf("the pull left as %+v", last)
	}
	review := res.Ended[slices.IndexFunc(res.Ended, func(b belonging) bool { return b.Kind == endReview })]
	aside, ok := strings.CutPrefix(review.Note, "set aside in ")
	if !ok {
		t.Fatalf("review: %+v", review)
	}
	if data, err := os.ReadFile(strings.Replace(aside, "~", x.root, 1)); err != nil || !strings.Contains(string(data), `"Why?"`) {
		t.Errorf("the review set aside: %v %s", err, data)
	}
	if held, free := x.o.claimSubmit("PROJ-1", "a submit"); !free {
		t.Errorf("the clean kept the submit slot: %s", held)
	}
}

// Without End sessions Clean Up leaves the ticket's live work running, a terminal at work and an Agent
// tab answer being written, with the conversation it writes into, the board's mark of the terminal and
// the dev env lock its sessions may still use, saying why; what goes with the space goes all the same.
func TestCleanWithoutEndSessionsKeepsLiveWork(t *testing.T) {
	x := newEndEnv(t)
	x.terminal(t, x.tc, "PROJ-1-sh-1", "PROJ-1", sessionShell, sleeper...)
	idle, _ := endEnvChat(x, t, "PROJ-1", "Why does PROJ-1 retry?", false)
	busy, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	x.devLock(t, "PROJ-1", "PROJ-2")
	x.sb.mu.Lock()
	x.sb.load()
	x.sb.marks["tmux:PROJ-1-sh-1"] = sessionEntry{sessionMark: sessionMark{State: sessionParked, At: rfc3339(time.Now())}}
	x.sb.mu.Unlock()
	text := "x\n"
	if err := x.drafts.store.put(draftMeta{Project: "proj-1", Path: filepath.Join(x.space("PROJ-1"), "web", "main.go"), Base: "new", Updated: time.Now(), Size: len(text)}, []byte(text)); err != nil {
		t.Fatal(err)
	}

	res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
	if !res.OK || len(res.Killed) != 0 {
		t.Fatalf("clean = %+v", res)
	}
	outcome := map[string]belonging{}
	for _, b := range res.Ended {
		outcome[b.Kind] = b
	}
	for kind, why := range map[string]string{endTerminals: endKept, endJobs: endKept, endAnswering: endKeptAnswer, endMarks: endKeptMarks,
		endDevEnv: "its sessions run on and may still use dev"} {
		if b := outcome[kind]; b.Goes || b.Why != why {
			t.Errorf("%s went, or says not why: %+v", kind, b)
		}
	}
	if b := outcome[endChats]; !b.Goes || !slices.Equal(b.Names, []string{"Why does PROJ-1 retry?"}) || b.Note != "deleted" {
		t.Errorf("chats: %+v", b)
	}
	if b := outcome[endDrafts]; !b.Goes {
		t.Errorf("drafts: %+v", b)
	}
	if names := x.sessionNames(t); !slices.Equal(names, []string{"PROJ-1-sh-1"}) || turn.Err() != nil {
		t.Errorf("live work ended: sessions %v, turn %v", names, turn.Err())
	}
	var ids []string
	for _, c := range endAgents(x).ofWorkspace(x.space("PROJ-1")) {
		ids = append(ids, c.ID)
	}
	if !slices.Equal(ids, []string{busy}) || slices.Contains(ids, idle) {
		t.Errorf("conversations left: %v", ids)
	}
	if calls := joined(invocations(t, x.cliLog)); !slices.Equal(calls, []string{"clean PROJ-1"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	if len(x.drafts.store.within(x.space("PROJ-1"))) != 0 {
		t.Error("the draft stays")
	}
	if got := x.sb.marksOf([]string{"PROJ-1-sh-1"}); len(got) != 1 {
		t.Errorf("the mark of the terminal left running went: %v", got)
	}
}

// The Board's Clean up and the refresh's close-out leave a ticket whose Agent tab answer or
// walkthrough job runs alone, saying why, as they leave one whose terminal is at work: nothing of it
// ends. They clean up another, idle, ticket all the same, ending what it left and nothing of the
// first.
func TestCleanupLeavesBusyWorkAlone(t *testing.T) {
	x := newEndEnv(t)
	endEnvLeaves(x, t, "PROJ-1")
	endEnvLeaves(x, t, "PROJ-2")
	_, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	x.devLock(t, "PROJ-2", "PROJ-1")

	lines := ticketEnvCleanup(x.ticketEnv, t, map[string]any{"keys": []any{"PROJ-1", "PROJ-2"}, "dryRun": true})
	if l := lines[0]; l.OK || l.Reason != "1 Agent tab answer being written in its workspace" || !slices.Contains(kinds(l.Belongings), endJobs) {
		t.Errorf("PROJ-1's preview = %+v", l)
	}
	if l := lines[1]; !l.OK || !slices.Contains(kinds(l.Belongings), endDevEnv) || !slices.Contains(kinds(l.Belongings), endChats) {
		t.Errorf("PROJ-2's preview = %+v", l)
	}

	lines = ticketEnvCleanup(x.ticketEnv, t, map[string]any{"keys": []any{"PROJ-1", "PROJ-2"}})
	if l := lines[0]; l.OK || l.Reason != "1 Agent tab answer being written in its workspace" || len(l.Killed) != 0 {
		t.Errorf("PROJ-1 = %+v", l)
	}
	if l := lines[1]; !l.OK || !slices.Equal(l.Killed, []string{"PROJ-2-sh-1"}) || len(l.Belongings) == 0 {
		t.Errorf("PROJ-2 = %+v", l)
	}
	if got := endEnvLeft(x, t, "PROJ-1"); !slices.Equal(got, everything) || turn.Err() != nil {
		t.Errorf("PROJ-1 leaves %v, its turn %v", got, turn.Err())
	}
	if got := endEnvLeft(x, t, "PROJ-2"); len(got) != 0 {
		t.Errorf("PROJ-2 still leaves %v", got)
	}
	if calls := joined(invocations(t, x.cliLog)); !slices.Contains(calls, "lock revoke PROJ-2 --to none") || slices.Contains(calls, "clean PROJ-1") {
		t.Errorf("ticket calls: %q", calls)
	}

	// the close-out holds to the same: a walkthrough job of PROJ-1 keeps it merged, and says why
	endAgents(x).mu.Lock()
	clear(endAgents(x).running)
	endAgents(x).mu.Unlock()
	job := x.walkJob(t, "PROJ-1")
	tk, _, err := x.o.ledgerEntry("PROJ-1")
	if err != nil {
		t.Fatal(err)
	}
	if killed, reason := ticketOpsOf(x.srv).closeOutSteps(context.Background(), tk); reason != "1 walkthrough job running for its workspace" || len(killed) != 0 || job.Err() != nil {
		t.Errorf("close-out: killed %v, reason %q, job %v", killed, reason, job.Err())
	}
	x.wt.mu.Lock()
	clear(x.wt.running)
	x.wt.mu.Unlock()
	if killed, reason := ticketOpsOf(x.srv).closeOutSteps(context.Background(), tk); reason != "" || !slices.Equal(killed, []string{"PROJ-1-sh-1"}) {
		t.Errorf("close-out: killed %v, reason %q", killed, reason)
	}
	if got := endEnvLeft(x, t, "PROJ-1"); len(got) != 0 {
		t.Errorf("PROJ-1 still leaves %v once closed out", got)
	}
	if calls := joined(invocations(t, x.cliLog)); !slices.Contains(calls, "queue remove PROJ-1") {
		t.Errorf("PROJ-1 kept its place in the queue: %q", calls)
	}
}

// Back to To Do refuses a ticket whose Agent tab answer is being written, as one whose terminal is at
// work, until Stop is asked for; then the answer stops and what the ticket left goes, but the count
// its sessions' names go by, which a ticket started again names on from.
func TestTodoEndsWhatTheTicketLeft(t *testing.T) {
	e := newTodoEnv(t)
	e.entry(t, "nt-retry", statusImplementing, `{}`)
	space := e.space(t, "nt-retry")
	a, _ := agentsBySrv.Load(e.srv)
	agents := a.(*agents)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	agents.mu.Lock()
	c := &agentConv{ID: "0e0b1d0a-0000-4000-8000-000000000001", Title: "Plan the retry", Agent: agentClaude, Scope: "nt-retry", Root: space, Messages: []agentMessage{}}
	agents.conversations()[c.ID] = c
	agents.running[c.ID] = &walkJob{id: "turn-1", kind: "agent", cancel: cancel, changed: make(chan struct{})}
	agents.mu.Unlock()
	if _, err := sessionNamesOf(e.srv).next("nt-retry", nil); err != nil {
		t.Fatal(err)
	}

	preview := decode[todoPreview](t, e.postTodo(t, map[string]any{"key": "nt-retry", "dryRun": true}))
	if !slices.Equal(preview.Busy, []string{"Agent tab: Plan the retry"}) {
		t.Errorf("preview busy %v", preview.Busy)
	}
	rec := e.postTodo(t, map[string]any{"key": "nt-retry"})
	if got := decode[todoRefusal](t, rec); rec.Code != http.StatusConflict || got.Reason != todoBusy || got.Detail != "1 Agent tab answer being written in its workspace" {
		t.Fatalf("run without stop: %d %+v", rec.Code, got)
	}
	if ctx.Err() != nil || len(agents.ofWorkspace(space)) != 1 {
		t.Fatal("the refused run stopped the answer")
	}
	res := decode[todoResult](t, e.postTodo(t, map[string]any{"key": "nt-retry", "stopBusy": true}))
	if !res.OK || ctx.Err() == nil || len(agents.ofWorkspace(space)) != 0 {
		t.Fatalf("run: %+v, answer %v, conversations %d", res, ctx.Err(), len(agents.ofWorkspace(space)))
	}
	names := res.Ended[slices.IndexFunc(res.Ended, func(b belonging) bool { return b.Kind == endNames })]
	if names.Goes || names.Why != "kept: started again, nt-retry names its sessions on from it" || !sessionNamesOf(e.srv).has("nt-retry") {
		t.Errorf("names: %+v", names)
	}
}

// configWalks finds only the walkthrough files of the workspace asked about: the records whose
// directory is its space, never the auto walkthrough's state, and its project's entries of the list.
func TestConfigWalks(t *testing.T) {
	dir := t.TempDir()
	cfg := &config{path: filepath.Join(dir, "config.json")}
	space := "/spaces/PROJ-1"
	writeFile(t, filepath.Join(dir, "walkthroughs", "proj-1.json"), `{"path": "/spaces/PROJ-1"}`)
	writeFile(t, filepath.Join(dir, "walkthroughs", "proj-1", "c-a.json"), `{"path": "/spaces/PROJ-1"}`)
	writeFile(t, filepath.Join(dir, "walkthroughs", "proj-12.json"), `{"path": "/spaces/PROJ-12"}`)
	writeFile(t, filepath.Join(dir, "walkthroughs", walkAutoFile), `{"path": "/spaces/PROJ-1"}`)
	writeFile(t, filepath.Join(dir, "tours", "a.json"), `{"project": "proj-1", "encoded": "x"}`)
	writeFile(t, filepath.Join(dir, "tours", "b.json"), `{"project": "proj-12", "encoded": "x"}`)
	got := configWalks(cfg, space, "proj-1")
	want := []string{filepath.Join(dir, "tours", "a.json"), filepath.Join(dir, "walkthroughs", "proj-1.json"), filepath.Join(dir, "walkthroughs", "proj-1", "c-a.json")}
	if !slices.Equal(got, want) {
		t.Errorf("configWalks = %v\nwant %v", got, want)
	}
	if got := configWalks(&config{}, space, "proj-1"); got != nil {
		t.Errorf("without a config file: %v", got)
	}
}

// registeredTo reads the ledger's registrations by their first line, the key exactly.
func TestRegisteredTo(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "sessions", "a"), "PROJ-1\n")
	writeFile(t, filepath.Join(dir, "sessions", "b"), "PROJ-12\n")
	writeFile(t, filepath.Join(dir, "sessions", "c"), "PROJ-1")
	if err := os.Mkdir(filepath.Join(dir, "sessions", "d"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := registeredTo(dir, "PROJ-1"); !slices.Equal(got, []string{"a", "c"}) {
		t.Errorf("registeredTo = %v", got)
	}
	if got := registeredTo(filepath.Join(dir, "none"), "PROJ-1"); got != nil {
		t.Errorf("without sessions/: %v", got)
	}
}

// A claude on the ticket outside Workbench's terminals is listed, and never ended: Clean Up says so
// and leaves it running, and the Board's Clean up leaves the ticket alone, as it did before.
func TestCleanNeverEndsAClaudeOutside(t *testing.T) {
	x := newEndEnv(t)
	pid, start := startSleeper(t)
	writeProc(t, x.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: "0e0b1d0a-0000-4000-8000-000000000042", ProcStart: start,
		Kind: "interactive", Status: claudeIdle, Name: "PROJ-1", CWD: x.space("PROJ-1")})
	want := belonging{Kind: endOutside, What: "a claude outside its terminals", Why: "Workbench never ends it: end it where it runs",
		Names: []string{fmt.Sprintf("claude (pid %d) works on PROJ-1 outside Workbench, in ~/ws/PROJ-1", pid)}}

	if l := ticketEnvCleanup(x.ticketEnv, t, map[string]any{"keys": []any{"PROJ-1"}})[0]; l.OK || !strings.Contains(l.Reason, fmt.Sprintf("claude (pid %d) works on PROJ-1", pid)) {
		t.Errorf("the Board's Clean up = %+v", l)
	}
	preview := decode[cleanPreview](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
	if i := slices.IndexFunc(preview.Belongings, func(b belonging) bool { return b.Kind == endOutside }); i < 0 || !reflect.DeepEqual(preview.Belongings[i], want) {
		t.Errorf("preview = %+v", preview.Belongings)
	}
	res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if i := slices.IndexFunc(res.Ended, func(b belonging) bool { return b.Kind == endOutside }); !res.OK || i < 0 || !reflect.DeepEqual(res.Ended[i], want) {
		t.Errorf("clean = %+v", res)
	}
	if err := syscall.Kill(pid, 0); err != nil {
		t.Errorf("the claude outside was ended: %v", err)
	}
}

// A review's count words what it holds as one thing, its comments then its rounds, with no comma that
// would break a list of what went.
func TestReviewCountWhat(t *testing.T) {
	for c, want := range map[reviewCount]string{
		{comments: 3, drafts: 1, rounds: 2, queued: 1}: "a review of 3 comments (1 draft) and 2 rounds (1 queued)",
		{comments: 1}: "a review of 1 comment",
		{rounds: 2}:   "a review of 2 rounds",
	} {
		if got := c.what(); got != want {
			t.Errorf("%+v: %q, want %q", c, got, want)
		}
	}
}

// endOf is the belonging of kind in bs, and whether there is one.
func endOf(bs []belonging, kind string) (belonging, bool) {
	i := slices.IndexFunc(bs, func(b belonging) bool { return b.Kind == kind })
	if i < 0 {
		return belonging{}, false
	}
	return bs[i], true
}

// lockCalls are the ticket tool's calls that changed the dev env's lock or its queue.
func lockCalls(t *testing.T, log string) []string {
	return slices.DeleteFunc(joined(invocations(t, log)), func(c string) bool { return !strings.HasPrefix(c, "lock ") && !strings.HasPrefix(c, "queue ") })
}

// A claude on the ticket in a terminal that is none of its own, outside its space and not tagged with
// it, is listed where it works, as the Board's Clean up words it, and keeps the dev env lock it may
// still use: Clean Up gives the lock up under it neither without End sessions nor with it, which
// leaves that terminal alone.
func TestCleanKeepsTheLockOfAClaudeInAnotherTerminal(t *testing.T) {
	x := newEndEnv(t)
	x.devLock(t, "PROJ-1", "PROJ-2")
	if err := x.tc.newSession(newSessionCmd{name: "notes-sh", dir: x.root, cols: 80, rows: 24, argv: sleeper}); err != nil {
		t.Fatal(err)
	}
	pid := panePID(t, x.tc, "notes-sh")
	writeProc(t, x.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: "0e0b1d0a-0000-4000-8000-000000000042", ProcStart: procStartOf(t, pid),
		Kind: "interactive", Status: claudeBusy, Name: "PROJ-1", CWD: x.root})
	where := fmt.Sprintf("claude (pid %d) works on PROJ-1 in notes-sh, in %s", pid, x.o.tilde(x.root))
	keeps := belonging{Kind: endDevEnv, What: "its hold on the dev lock", Why: "a claude on PROJ-1 outside its terminals runs on and may still use dev"}

	if l := ticketEnvCleanup(x.ticketEnv, t, map[string]any{"keys": []any{"PROJ-1"}, "dryRun": true})[0]; l.OK || l.Reason != where {
		t.Errorf("the Board's Clean up = %+v", l)
	}
	preview := decode[cleanPreview](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
	if b, _ := endOf(preview.Belongings, endOutside); b.Goes || !slices.Equal(b.Names, []string{where}) {
		t.Errorf("the preview's claude elsewhere = %+v", b)
	}
	if b, _ := endOf(preview.Belongings, endDevEnv); !reflect.DeepEqual(b, keeps) {
		t.Errorf("the preview's dev env = %+v\nwant %+v", b, keeps)
	}
	for _, end := range []bool{false, true} {
		res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": end}))
		if b, _ := endOf(res.Ended, endDevEnv); !res.OK || !reflect.DeepEqual(b, keeps) {
			t.Errorf("End sessions %v: clean = %+v", end, res)
		}
	}
	if calls := lockCalls(t, x.cliLog); len(calls) > 0 {
		t.Errorf("the lock went under the claude of PROJ-1 in notes-sh: %q", calls)
	}
	if names := x.sessionNames(t); !slices.Equal(names, []string{"notes-sh"}) {
		t.Errorf("sessions left: %v", names)
	}
}

// A claude on the ticket outside Workbench keeps the dev env lock it may still use, End sessions or
// not, though nothing of the ticket in Workbench is live.
func TestCleanKeepsTheLockOfAClaudeOutside(t *testing.T) {
	x := newEndEnv(t)
	x.devLock(t, "PROJ-1", "PROJ-2")
	pid, start := startSleeper(t)
	writeProc(t, x.srv.cfg.ClaudeSessionsDir, pid, claudeProc{PID: pid, SessionID: "0e0b1d0a-0000-4000-8000-000000000043", ProcStart: start,
		Kind: "interactive", Status: claudeBusy, Name: "PROJ-1", CWD: x.space("PROJ-1")})
	for _, end := range []bool{false, true} {
		res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": end}))
		if b, _ := endOf(res.Ended, endDevEnv); !res.OK || b.Goes || b.Why != "a claude on PROJ-1 outside its terminals runs on and may still use dev" {
			t.Errorf("End sessions %v: clean = %+v", end, res)
		}
	}
	if calls := lockCalls(t, x.cliLog); len(calls) > 0 {
		t.Errorf("the lock went under the claude of PROJ-1 outside Workbench: %q", calls)
	}
}

// A terminal working in the ticket's space but not tagged with it is among the terminals Clean Up
// lists and ends with End sessions, as Back to To Do's are, named as working in its space; without End
// sessions it runs on, and so does the dev env lock it may still use.
func TestCleanEndsATerminalWorkingInTheSpace(t *testing.T) {
	for _, end := range []bool{false, true} {
		x := newEndEnv(t)
		x.devLock(t, "PROJ-1", "PROJ-2")
		if err := x.tc.newSession(newSessionCmd{name: "notes-sh", dir: filepath.Join(x.space("PROJ-1"), "web"), cols: 80, rows: 24, argv: sleeper}); err != nil {
			t.Fatal(err)
		}
		preview := decode[cleanPreview](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
		if b, _ := endOf(preview.Belongings, endTerminals); !slices.Equal(preview.Sessions, []string{"notes-sh"}) ||
			!slices.Equal(b.Names, []string{"notes-sh (working in its space)"}) || !b.Busy {
			t.Errorf("preview: sessions %v, belongings %+v", preview.Sessions, preview.Belongings)
		}
		res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": end}))
		terms, _ := endOf(res.Ended, endTerminals)
		dev, _ := endOf(res.Ended, endDevEnv)
		if !res.OK || terms.Goes != end || dev.Goes != end || end != slices.Equal(res.Killed, []string{"notes-sh"}) {
			t.Errorf("End sessions %v: clean = %+v", end, res)
		}
		if revoked := slices.Equal(lockCalls(t, x.cliLog), []string{"lock revoke PROJ-1 --to none"}); revoked != end {
			t.Errorf("End sessions %v: lock calls %q", end, lockCalls(t, x.cliLog))
		}
		if running := slices.Contains(x.sessionNames(t), "notes-sh"); running == end {
			t.Errorf("End sessions %v: notes-sh runs on %v", end, running)
		}
	}
}

// Without End sessions the Agent tab conversation whose answer is being written stays, its own
// belonging saying so in the preview's terms and in the outcome; the others of the workspace go, the
// outcome naming those alone.
func TestCleanKeepsTheConversationBeingAnswered(t *testing.T) {
	x := newEndEnv(t)
	x.terminal(t, x.tc, "PROJ-1-sh-1", "PROJ-1", sessionShell, sleeper...)
	endEnvChat(x, t, "PROJ-1", "Why does PROJ-1 retry?", false)
	busy, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)

	preview := decode[cleanPreview](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
	idle := belonging{Kind: endChats, What: "1 Agent tab conversation", Names: []string{"Why does PROJ-1 retry?"}, Goes: true}
	answered := belonging{Kind: endAnswering, What: "1 Agent tab conversation being answered", Names: []string{"Plan the worker change"}, Goes: true, Live: true,
		Note: "its answer is stopped first"}
	for _, want := range []belonging{idle, answered} {
		if got, _ := endOf(preview.Belongings, want.Kind); !reflect.DeepEqual(got, want) {
			t.Errorf("preview %s = %+v\nwant %+v", want.Kind, got, want)
		}
	}

	res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
	idle.Note = "deleted"
	answered.Goes, answered.Why = false, endKeptAnswer
	for _, want := range []belonging{idle, answered} {
		if got, _ := endOf(res.Ended, want.Kind); !res.OK || !reflect.DeepEqual(got, want) {
			t.Errorf("outcome %s = %+v\nwant %+v", want.Kind, got, want)
		}
	}
	if left := endAgents(x).ofWorkspace(x.space("PROJ-1")); len(left) != 1 || left[0].ID != busy || turn.Err() != nil {
		t.Errorf("conversations left %+v, turn %v", left, turn.Err())
	}
}

// End sessions stops the ticket's jobs before the ticket tool's clean runs; when that clean then
// fails, the answer still says what it stopped. Back to To Do's Stop does the same.
func TestFailedCleanSaysWhatItStopped(t *testing.T) {
	x := newEndEnv(t)
	_, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	job := x.walkJob(t, "PROJ-1")
	writeFile(t, filepath.Join(x.tickets, ".fail-PROJ-1"), "ticket: PROJ-1 not cleaned: web: uncommitted changes\n")
	stopped := []belonging{{Kind: endJobs, What: "2 running jobs", Names: []string{"Agent tab: Plan the worker change", "Walkthrough: generating"},
		Goes: true, Live: true, Busy: true, Note: "stopped"}}

	res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if res.OK || turn.Err() == nil || job.Err() == nil || !reflect.DeepEqual(res.Ended, stopped) {
		t.Errorf("clean = %+v, turn %v, job %v", res, turn.Err(), job.Err())
	}

	e := newTodoEnv(t)
	e.entry(t, "nt-retry", statusImplementing, `{}`)
	space := e.space(t, "nt-retry")
	a, _ := agentsBySrv.Load(e.srv)
	agents := a.(*agents)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	agents.mu.Lock()
	agents.conversations()["0e0b1d0a-0000-4000-8000-000000000001"] = &agentConv{ID: "0e0b1d0a-0000-4000-8000-000000000001", Title: "Plan the retry", Agent: agentClaude,
		Scope: "nt-retry", Root: space, Messages: []agentMessage{}}
	agents.running["0e0b1d0a-0000-4000-8000-000000000001"] = &walkJob{id: "turn-1", kind: "agent", cancel: cancel, changed: make(chan struct{})}
	agents.mu.Unlock()
	writeFile(t, filepath.Join(e.tickets, ".fail-nt-retry"), "ticket: nt-retry not cleaned: web: uncommitted changes\n")
	todo := decode[todoResult](t, e.postTodo(t, map[string]any{"key": "nt-retry", "stopBusy": true}))
	stopped = []belonging{{Kind: endJobs, What: "1 running job", Names: []string{"Agent tab: Plan the retry"}, Goes: true, Live: true, Busy: true, Note: "stopped"}}
	if todo.OK || ctx.Err() == nil || !reflect.DeepEqual(todo.Ended, stopped) {
		t.Errorf("Back to To Do = %+v, answer %v", todo, ctx.Err())
	}
}

// Cleaning a ticket drops the board's marks of the terminals it ends alone: neither the mark of
// another ticket's terminal the board listed working in its space, nor those of its own terminals left
// running without End sessions.
func TestCleanDropsOnlyTheMarksOfTheTerminalsItEnds(t *testing.T) {
	x := newEndEnv(t)
	x.terminal(t, x.tc, "PROJ-1-sh-1", "PROJ-1", sessionShell, testShell(t)...)
	x.terminal(t, x.tc, "PROJ-2-sh-1", "PROJ-2", sessionShell, testShell(t)...)
	now := rfc3339(time.Now())
	x.sb.mu.Lock()
	x.sb.load()
	x.sb.listed = map[string]sessionInfo{"tmux:PROJ-2-sh-1": {name: "PROJ-2-sh-1", cwd: filepath.Join(x.space("PROJ-1"), "web")}}
	for _, id := range []string{"tmux:PROJ-1-sh-1", "tmux:PROJ-2-sh-1"} {
		x.sb.marks[id] = sessionEntry{sessionMark: sessionMark{State: sessionParked, At: now}}
	}
	x.sb.mu.Unlock()
	marks := func() []string {
		x.sb.mu.Lock()
		defer x.sb.mu.Unlock()
		return slices.Sorted(maps.Keys(x.sb.marks))
	}

	res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
	if b, _ := endOf(res.Ended, endMarks); !res.OK || b.Goes || b.Why != endKeptMarks || !slices.Equal(marks(), []string{"tmux:PROJ-1-sh-1", "tmux:PROJ-2-sh-1"}) {
		t.Errorf("without End sessions: marks %v, outcome %+v", marks(), res.Ended)
	}
	res = decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if b, _ := endOf(res.Ended, endMarks); !res.OK || !b.Goes || !slices.Equal(b.Names, []string{"tmux:PROJ-1-sh-1"}) || !slices.Equal(marks(), []string{"tmux:PROJ-2-sh-1"}) {
		t.Errorf("with End sessions: marks %v, outcome %+v", marks(), res.Ended)
	}
	if names := x.sessionNames(t); !slices.Equal(names, []string{"PROJ-2-sh-1"}) {
		t.Errorf("sessions left: %v", names)
	}
}

// Back to To Do reads the dev env lock again once `clean --reset` went through, and gives up what the
// reset left of it, as when the lock stayed busy: the outcome says the lock went once its command did,
// and that it stayed, and why, when that failed too.
func TestTodoGivesUpTheLockTheResetLeft(t *testing.T) {
	for _, refused := range []bool{false, true} {
		e := newTodoEnv(t)
		e.srv.cfg.DevEnv = &devEnvConfig{Name: "dev"}
		script := strings.Replace(standInTodo, `	printf '%s cleaned:\n%s\n' "$2" "$plan"`, `	printf '%s cleaned:\n%s\n' "$2" "$plan"
	echo "dev: the lock stayed busy, so run ticket unlock $2 and ticket queue remove $2"`, 1)
		script = strings.Replace(script, `*) echo "ticket: unknown command $1" >&2; exit 1 ;;`, `lock)
	if [ -e "$dir/.refuse-lock" ]; then echo 'ticket: the dev lock stayed busy' >&2; exit 1; fi
	rm -f "$dir/dev.lock"; echo "dev lock: revoked from $3; free" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;`, 1)
		writeScript(t, e.srv.cfg.TicketCLI, script, "@DIR@", e.tickets, "@LOG@", e.cliLog, "@SPACES@", e.spaces)
		if refused {
			writeFile(t, filepath.Join(e.tickets, ".refuse-lock"), "")
		}
		e.entry(t, "nt-retry", statusImplementing, `{}`)
		e.space(t, "nt-retry")
		lock := filepath.Join(e.tickets, "dev.lock")
		writeFile(t, lock, fmt.Sprintf(`{"ticket": "nt-retry", "reason": "deploy + test", "since": %q, "expires": %q}`, rfc3339(todoNow), rfc3339(todoNow.Add(time.Hour))))

		rec := e.postTodo(t, map[string]any{"key": "nt-retry"})
		res := decode[todoResult](t, rec)
		dev, _ := endOf(res.Ended, endDevEnv)
		_, err := os.Stat(lock)
		switch {
		case rec.Code != http.StatusOK || !res.OK:
			t.Fatalf("refused %v: %d %+v", refused, rec.Code, res)
		case !slices.Contains(joined(invocations(t, e.cliLog)), "lock revoke nt-retry --to none"):
			t.Errorf("refused %v: the lock the reset left was not given up: %q", refused, joined(invocations(t, e.cliLog)))
		case !refused && (err == nil || !reflect.DeepEqual(dev, belonging{Kind: endDevEnv, What: "its hold on the dev lock", Goes: true, Note: "given up, the lock passing to the next waiter"})):
			t.Errorf("the lock: %v, outcome %+v", err, dev)
		case refused && (err != nil || dev.Goes || dev.Why != "ticket lock revoke nt-retry --to none failed: the dev lock stayed busy"):
			t.Errorf("the refused lock: %v, outcome %+v", err, dev)
		}
	}
}

// The ticket tool's clean may go through and leave files in the space: the workspace stays, and so
// does its state, unsaved edits of a file still there among it, the outcome saying why; once the space
// is gone, a clean again ends it.
func TestCleanKeepsTheWorkspaceStateWhileTheSpaceStays(t *testing.T) {
	x := newEndEnv(t)
	space := x.space("PROJ-1")
	script := strings.Replace(standInCloseOut, `	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, `	rm -rf "${spaces:?}/${2:?}/web"
	printf '%s cleaned:\n  web: remove worktree\n' "$2"
	if [ -e "$spaces/$2" ]; then echo "ticket: files left in $spaces/$2: $(ls -A "$spaces/$2")" >&2; fi ;;`, 1)
	script = strings.Replace(script, "dir=@DIR@ log=@LOG@\n", "dir=@DIR@ log=@LOG@ spaces=@SPACES@\n", 1)
	writeScript(t, x.srv.cfg.TicketCLI, script, "@DIR@", x.tickets, "@LOG@", x.cliLog, "@SPACES@", x.spaces)
	notes := filepath.Join(space, "NOTES.md")
	writeFile(t, notes, "plan\n")
	text := "plan\n- the retry backs off\n"
	if err := x.drafts.store.put(draftMeta{Project: "proj-1", Path: notes, Base: "new", Updated: time.Now(), Size: len(text)}, []byte(text)); err != nil {
		t.Fatal(err)
	}
	endEnvChat(x, t, "PROJ-1", "Why does PROJ-1 retry?", false)

	res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	why := "its workspace stays: ticket clean left files in it"
	for _, kind := range []string{endChats, endDrafts} {
		if b, _ := endOf(res.Ended, kind); !res.OK || b.Goes || b.Why != why {
			t.Errorf("%s: %+v", kind, b)
		}
	}
	if len(x.drafts.store.within(space)) != 1 || len(endAgents(x).ofWorkspace(space)) != 1 {
		t.Fatalf("the workspace's state went: drafts %v, conversations %v", x.drafts.store.within(space), endAgents(x).ofWorkspace(space))
	}

	if err := os.RemoveAll(space); err != nil {
		t.Fatal(err)
	}
	res = decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if b, _ := endOf(res.Ended, endDrafts); !res.OK || !b.Goes || len(x.drafts.store.within(space)) != 0 || len(endAgents(x).ofWorkspace(space)) != 0 {
		t.Errorf("once the space went: %+v", res.Ended)
	}
}

// The clean step names a parked place in the queue as one, which it gives up as a waiter's, and a
// waiter's place as the line counts it, without the parked that the ticket tool leaves where they were
// in its queue.
func TestTicketEndParkedPlace(t *testing.T) {
	x := newEndEnv(t)
	now := rfc3339(time.Now().UTC())
	writeFile(t, filepath.Join(x.tickets, "dev.lock"), fmt.Sprintf(`{"ticket": "PROJ-1", "reason": "deploy + test", "since": %q, "expires": %q}`,
		now, rfc3339(time.Now().UTC().Add(time.Hour))))
	writeFile(t, filepath.Join(x.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket": "PROJ-2", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q, "parked": %[1]q},
		{"ticket": "PROJ-3", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q},
		{"ticket": "PROJ-4", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q, "parked": %[1]q},
		{"ticket": "PROJ-5", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q}]`, now))
	for key, want := range map[string]string{
		"PROJ-1": "its hold on the dev lock",
		"PROJ-2": "its parked place in the dev lock's queue",
		"PROJ-3": "its place in the dev lock's queue (#1)",
		"PROJ-4": "its parked place in the dev lock's queue",
		"PROJ-5": "its place in the dev lock's queue (#2)",
	} {
		e := ticketEnds{key: key, devName: "dev"}
		e.devEnv, e.place = ticketOpsOf(x.srv).devEnvOf("dev", key)
		if got := e.devEnvWhat(); got != want {
			t.Errorf("%s: %q, want %q", key, got, want)
		}
	}
}

// Clean Up gives up a parked place in the queue whatever runs on, as the ticket tool's clean, a plain
// one of a finished ticket too, takes it out: the preview says so, and once the tool took it out nothing
// else runs; a tool from before parking leaves it, and it goes as a waiter's place does.
func TestCleanGivesUpAParkedPlace(t *testing.T) {
	for _, toolTakesIt := range []bool{true, false} {
		x := newEndEnv(t)
		script := strings.Replace(readText(t, x.srv.cfg.TicketCLI), `	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`,
			`	[ ! -e "$dir/dev.queue.cleaned" ] || mv "$dir/dev.queue.cleaned" "$dir/dev.queue"
	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, 1)
		writeScript(t, x.srv.cfg.TicketCLI, script)
		x.terminal(t, x.tc, "PROJ-1-sh-1", "PROJ-1", sessionShell, sleeper...)
		now := rfc3339(time.Now().UTC())
		waiting := fmt.Sprintf(`{"ticket": "PROJ-2", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q}`, now)
		writeFile(t, filepath.Join(x.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket": "PROJ-1", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q, "parked": %[1]q}, %[2]s]`, now, waiting))
		if toolTakesIt {
			writeFile(t, filepath.Join(x.tickets, "dev.queue.cleaned"), "["+waiting+"]")
		}

		preview := decode[cleanPreview](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
		want := belonging{Kind: endDevEnv, What: "its parked place in the dev lock's queue", Goes: true, Note: "clean gives it up"}
		if b, _ := endOf(preview.Belongings, endDevEnv); !reflect.DeepEqual(b, want) {
			t.Errorf("tool takes it %v: the preview, with a terminal of PROJ-1 running: %+v", toolTakesIt, b)
		}
		res := decode[cleanResult](t, call(t, x.mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
		calls := []string{"clean PROJ-1 --dry-run", "clean PROJ-1"}
		want.Note = "given up by clean"
		if !toolTakesIt {
			want.Note, calls = "given up, its wait ending", append(calls, "queue remove PROJ-1")
		}
		if b, _ := endOf(res.Ended, endDevEnv); !res.OK || !reflect.DeepEqual(b, want) {
			t.Errorf("tool takes it %v: the outcome %+v", toolTakesIt, b)
		}
		if got := joined(invocations(t, x.cliLog)); !slices.Equal(got, calls) {
			t.Errorf("tool takes it %v: ticket calls %q, want %q", toolTakesIt, got, calls)
		}
	}
}

// endAgents is the Agent tab of an end env's server, keeping its conversations in the env's config.
func endAgents(x *endEnv) *agents {
	a := agentsOf(x.srv)
	a.dir = filepath.Join(x.cfg, "agent")
	return a
}
