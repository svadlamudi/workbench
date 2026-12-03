//go:build darwin || linux

package agent

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	reviewpkg "github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickets"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// leaves gives ticket key what a ticket leaves behind: an idle shell, an Agent tab conversation of its
// workspace, its review with a draft comment and a queued round, an editor draft of a file in its
// space, a walkthrough record and an entry of the Walkthroughs list left in the config dir, its turn
// among the auto walkthroughs, a queued Pull in latest main, its session names' count, a board mark of
// its shell and a session registered to it in the ledger.
func endEnvLeaves(x *tickets.EndEnv, t *testing.T, key string) {
	t.Helper()
	space, id, now := x.Space(key), strings.ToLower(key), time.Now().UTC().Truncate(time.Second)
	x.Terminal(t, x.Tc, key+"-sh-1", key, keys.SessionShell, testkit.TestShell(t)...)
	endEnvChat(x, t, key, "Why does "+key+" retry?", false)
	x.Rv.Mu.Lock()
	err := x.Rv.Put(&reviewpkg.Review{Workspace: space, Round: 2, Edited: []string{},
		Comments: []reviewpkg.ReviewComment{{ID: "c1", File: "web/main.go", Side: "new", Start: 1, End: 1, Anchor: "package main", Body: "Why?", Status: reviewpkg.ReviewDraft, Created: now, Updated: now}},
		Rounds:   []reviewpkg.ReviewRound{{N: 1, Verdict: journal.VerdictChanges, Submitted: now, Comments: []string{}, QueuedAt: now}}})
	x.Rv.Queued[space] = true
	x.Rv.Mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	text := "package main // edited\n"
	if err := x.Drafts.Store.Put(server.DraftMeta{Project: id, Path: filepath.Join(space, "web", "main.go"), Base: "new", Client: "c-" + id, Updated: now, Size: len(text)}, []byte(text)); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(x.Cfg, "walkthroughs", id+".json"), fmt.Sprintf(`{"project": %q, "path": %q}`, id, space))
	testkit.WriteFile(t, filepath.Join(x.Cfg, "tours", "20261030-120000-"+id+".json"), fmt.Sprintf(`{"id": "20261030-120000-%s", "project": %q, "encoded": "x"}`, id, id))
	x.Wt.Auto.Mu.Lock()
	x.Wt.Auto.State.Queue = append(x.Wt.Auto.State.Queue, key)
	x.Wt.Auto.Mu.Unlock()
	x.Pm.Enqueue(space, key, tickets.MainPick{Prompt: "pull " + key + " web=rebase"}, tickettool.SubmitConflict{Reason: "busy"}, now)
	if _, err := terminal.SessionNamesOf(x.Srv).Next(key, nil); err != nil {
		t.Fatal(err)
	}
	x.Sb.Mu.Lock()
	x.Sb.Load()
	x.Sb.Marks["tmux:"+key+"-sh-1"] = terminal.SessionEntry{SessionMark: terminal.SessionMark{State: terminal.SessionParked, At: timex.RFC3339(now)}}
	x.Sb.Mu.Unlock()
	testkit.WriteFile(t, filepath.Join(x.Tickets, "sessions", "0e0b1d0a-0000-4000-8000-0000000000"+id[len(id)-2:]), key+"\n")
}

// chat adds an Agent tab conversation of ticket key's workspace, whose turn runs when running, and
// returns it with the turn's context, done once the turn was stopped.
func endEnvChat(x *tickets.EndEnv, t *testing.T, key, title string, running bool) (string, context.Context) {
	t.Helper()
	endAgents(x).mu.Lock()
	defer endAgents(x).mu.Unlock()
	convs := endAgents(x).conversations()
	id := fmt.Sprintf("0e0b1d0a-0000-4000-8000-%012d", len(convs)+1)
	c := &agentConv{ID: id, Title: title, Created: time.Now(), Updated: time.Now(), Agent: walkthrough.AgentClaude, Scope: strings.ToLower(key), Root: x.Space(key), Messages: []agentrun.AgentMessage{}}
	convs[id] = c
	if err := endAgents(x).save(c); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if running {
		endAgents(x).running[id] = &agentrun.WalkJob{ID: "turn-" + id[len(id)-2:], Kind: "agent", Project: id, Cancel: cancel, Changed: make(chan struct{})}
	}
	return id, ctx
}

// left lists what ticket key still leaves, kind by kind, as endsOf finds it, but its dev env lock.
func endEnvLeft(x *tickets.EndEnv, t *testing.T, key string) []string {
	t.Helper()
	var out []string
	if names, _ := tickets.TicketOpsOf(x.Srv).TicketSessions(key); len(names) > 0 {
		out = append(out, "terminals")
	}
	space := x.Space(key)
	if len(endAgents(x).OfWorkspace(space)) > 0 {
		out = append(out, "chats")
	}
	if x.Rv.Count(space) != nil {
		out = append(out, "review")
	}
	if len(x.Drafts.Store.Within(space)) > 0 {
		out = append(out, "drafts")
	}
	if len(tickets.ConfigWalks(x.Srv.Cfg, space, strings.ToLower(key))) > 0 {
		out = append(out, "walkthroughs")
	}
	if x.Wt.Auto.Has(key) {
		out = append(out, "auto")
	}
	if x.Pm.Queued(space) != nil {
		out = append(out, "pull")
	}
	if terminal.SessionNamesOf(x.Srv).Has(key) {
		out = append(out, "names")
	}
	if len(x.Sb.MarksOf([]string{key + "-sh-1"})) > 0 {
		out = append(out, "marks")
	}
	if len(tickets.RegisteredTo(x.Tickets, key)) > 0 {
		out = append(out, "registrations")
	}
	return out
}

var everything = []string{"terminals", "chats", "review", "drafts", "walkthroughs", "auto", "pull", "names", "marks", "registrations"}

func kinds(bs []tickettool.Belonging) []string {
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
	x := tickets.NewEndEnv(t)
	endEnvLeaves(x, t, "PROJ-1")
	endEnvLeaves(x, t, "PROJ-2")
	_, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	job := x.WalkJob(t, "PROJ-1")
	x.DevLock(t, "PROJ-1", "PROJ-2")
	if err := x.Tc.NewSession(terminal.NewSessionCmd{Name: "notes-sh", Dir: x.Root, Cols: 80, Rows: 24, Argv: testkit.TestShell(t)}); err != nil {
		t.Fatal(err)
	}

	rec := testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true})
	preview := testkit.Decode[tickets.CleanPreview](t, rec)
	want := []string{tickets.EndTerminals, tickets.EndJobs, tickets.EndDevEnv, tickets.EndPull, tickets.EndReview, tickets.EndChats, tickets.EndAnswering, tickets.EndDrafts, tickets.EndWalks, tickets.EndMarks, tickets.EndNames, tickets.EndRegistered}
	if got := kinds(preview.Belongings); rec.Code != http.StatusOK || !slices.Equal(got, want) {
		t.Fatalf("preview: %d %v\nwant %v", rec.Code, got, want)
	}
	byKind := map[string]tickettool.Belonging{}
	for _, b := range preview.Belongings {
		byKind[b.Kind] = b
	}
	for kind, what := range map[string]string{
		tickets.EndJobs: "2 running jobs", tickets.EndDevEnv: "its hold on the dev lock", tickets.EndReview: "a review of 1 comment (1 draft) and 1 round (1 queued)",
		tickets.EndChats: "1 Agent tab conversation", tickets.EndAnswering: "1 Agent tab conversation being answered", tickets.EndDrafts: "1 unsaved editor draft",
		tickets.EndWalks: "2 walkthrough files left in the config dir and its place among the walkthroughs written for review",
		tickets.EndMarks: "1 board mark of its terminals", tickets.EndNames: "the numbering of its session names (PROJ-1-N)",
		tickets.EndRegistered: "1 session registration in the ledger",
	} {
		if byKind[kind].What != what || !byKind[kind].Goes {
			t.Errorf("%s = %+v, want %q", kind, byKind[kind], what)
		}
	}
	if b := byKind[tickets.EndDrafts]; !slices.Equal(b.Names, []string{"web/main.go"}) {
		t.Errorf("drafts named %v", b.Names)
	}
	if got := endEnvLeft(x, t, "PROJ-1"); !slices.Equal(got, everything) || turn.Err() != nil || job.Err() != nil {
		t.Fatalf("the dry run ended %v, turn %v, job %v", got, turn.Err(), job.Err())
	}

	rec = testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true})
	res := testkit.Decode[tickettool.CleanResult](t, rec)
	if !res.OK || !slices.Equal(res.Killed, []string{"PROJ-1-sh-1"}) || !slices.Equal(kinds(res.Ended), want) {
		t.Fatalf("clean = %d %+v", rec.Code, res)
	}
	notes := map[string]string{tickets.EndTerminals: "killed", tickets.EndJobs: "stopped", tickets.EndDevEnv: "given up, the lock passing to the next waiter", tickets.EndPull: "dropped",
		tickets.EndChats: "deleted", tickets.EndAnswering: "its answer stopped, then deleted", tickets.EndDrafts: "deleted", tickets.EndWalks: "removed", tickets.EndMarks: "dropped", tickets.EndNames: "forgotten",
		tickets.EndRegistered: "dropped by the ticket tool's clean"}
	for _, b := range res.Ended {
		if !b.Goes || b.Why != "" || b.Kind != tickets.EndReview && b.Note != notes[b.Kind] {
			t.Errorf("%s did not go, or says not what became of it: %+v", b.Kind, b)
		}
	}
	if last := res.Steps[len(res.Steps)-1]; last.Cmd != "ticket lock revoke PROJ-1 --to none" || !last.OK() {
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
	if names := x.SessionNames(t); !slices.Equal(names, []string{"PROJ-2-sh-1", "notes-sh"}) {
		t.Errorf("sessions left: %v", names)
	}
	if calls := testkit.Joined(testkit.Invocations(t, x.CLILog)); !slices.Equal(calls, []string{"clean PROJ-1 --dry-run", "clean PROJ-1", "lock revoke PROJ-1 --to none"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	if last := x.Pm.LastOf(x.Space("PROJ-1")); last == nil || last.Dropped != "PROJ-1 was cleaned up" {
		t.Errorf("the pull left as %+v", last)
	}
	review := res.Ended[slices.IndexFunc(res.Ended, func(b tickettool.Belonging) bool { return b.Kind == tickets.EndReview })]
	aside, ok := strings.CutPrefix(review.Note, "set aside in ")
	if !ok {
		t.Fatalf("review: %+v", review)
	}
	if data, err := os.ReadFile(strings.Replace(aside, "~", x.Root, 1)); err != nil || !strings.Contains(string(data), `"Why?"`) {
		t.Errorf("the review set aside: %v %s", err, data)
	}
	if held, free := x.O.ClaimSubmit("PROJ-1", "a submit"); !free {
		t.Errorf("the clean kept the submit slot: %s", held)
	}
}

// Without End sessions Clean Up leaves the ticket's live work running, a terminal at work and an Agent
// tab answer being written, with the conversation it writes into, the board's mark of the terminal and
// the dev env lock its sessions may still use, saying why; what goes with the space goes all the same.
func TestCleanWithoutEndSessionsKeepsLiveWork(t *testing.T) {
	x := tickets.NewEndEnv(t)
	x.Terminal(t, x.Tc, "PROJ-1-sh-1", "PROJ-1", keys.SessionShell, testkit.Sleeper...)
	idle, _ := endEnvChat(x, t, "PROJ-1", "Why does PROJ-1 retry?", false)
	busy, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	x.DevLock(t, "PROJ-1", "PROJ-2")
	x.Sb.Mu.Lock()
	x.Sb.Load()
	x.Sb.Marks["tmux:PROJ-1-sh-1"] = terminal.SessionEntry{SessionMark: terminal.SessionMark{State: terminal.SessionParked, At: timex.RFC3339(time.Now())}}
	x.Sb.Mu.Unlock()
	text := "x\n"
	if err := x.Drafts.Store.Put(server.DraftMeta{Project: "proj-1", Path: filepath.Join(x.Space("PROJ-1"), "web", "main.go"), Base: "new", Updated: time.Now(), Size: len(text)}, []byte(text)); err != nil {
		t.Fatal(err)
	}

	res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
	if !res.OK || len(res.Killed) != 0 {
		t.Fatalf("clean = %+v", res)
	}
	outcome := map[string]tickettool.Belonging{}
	for _, b := range res.Ended {
		outcome[b.Kind] = b
	}
	for kind, why := range map[string]string{tickets.EndTerminals: tickets.EndKept, tickets.EndJobs: tickets.EndKept, tickets.EndAnswering: tickets.EndKeptAnswer, tickets.EndMarks: tickets.EndKeptMarks,
		tickets.EndDevEnv: "its sessions run on and may still use dev"} {
		if b := outcome[kind]; b.Goes || b.Why != why {
			t.Errorf("%s went, or says not why: %+v", kind, b)
		}
	}
	if b := outcome[tickets.EndChats]; !b.Goes || !slices.Equal(b.Names, []string{"Why does PROJ-1 retry?"}) || b.Note != "deleted" {
		t.Errorf("chats: %+v", b)
	}
	if b := outcome[tickets.EndDrafts]; !b.Goes {
		t.Errorf("drafts: %+v", b)
	}
	if names := x.SessionNames(t); !slices.Equal(names, []string{"PROJ-1-sh-1"}) || turn.Err() != nil {
		t.Errorf("live work ended: sessions %v, turn %v", names, turn.Err())
	}
	var ids []string
	for _, c := range endAgents(x).OfWorkspace(x.Space("PROJ-1")) {
		ids = append(ids, c.ID)
	}
	if !slices.Equal(ids, []string{busy}) || slices.Contains(ids, idle) {
		t.Errorf("conversations left: %v", ids)
	}
	if calls := testkit.Joined(testkit.Invocations(t, x.CLILog)); !slices.Equal(calls, []string{"clean PROJ-1"}) {
		t.Errorf("ticket calls: %q", calls)
	}
	if len(x.Drafts.Store.Within(x.Space("PROJ-1"))) != 0 {
		t.Error("the draft stays")
	}
	if got := x.Sb.MarksOf([]string{"PROJ-1-sh-1"}); len(got) != 1 {
		t.Errorf("the mark of the terminal left running went: %v", got)
	}
}

// The Board's Clean up and the refresh's close-out leave a ticket whose Agent tab answer or
// walkthrough job runs alone, saying why, as they leave one whose terminal is at work: nothing of it
// ends. They clean up another, idle, ticket all the same, ending what it left and nothing of the
// first.
func TestCleanupLeavesBusyWorkAlone(t *testing.T) {
	x := tickets.NewEndEnv(t)
	endEnvLeaves(x, t, "PROJ-1")
	endEnvLeaves(x, t, "PROJ-2")
	_, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	x.DevLock(t, "PROJ-2", "PROJ-1")

	lines := tickets.TicketEnvCleanup(x.TicketEnv, t, map[string]any{"keys": []any{"PROJ-1", "PROJ-2"}, "dryRun": true})
	if l := lines[0]; l.OK || l.Reason != "1 Agent tab answer being written in its workspace" || !slices.Contains(kinds(l.Belongings), tickets.EndJobs) {
		t.Errorf("PROJ-1's preview = %+v", l)
	}
	if l := lines[1]; !l.OK || !slices.Contains(kinds(l.Belongings), tickets.EndDevEnv) || !slices.Contains(kinds(l.Belongings), tickets.EndChats) {
		t.Errorf("PROJ-2's preview = %+v", l)
	}

	lines = tickets.TicketEnvCleanup(x.TicketEnv, t, map[string]any{"keys": []any{"PROJ-1", "PROJ-2"}})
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
	if calls := testkit.Joined(testkit.Invocations(t, x.CLILog)); !slices.Contains(calls, "lock revoke PROJ-2 --to none") || slices.Contains(calls, "clean PROJ-1") {
		t.Errorf("ticket calls: %q", calls)
	}

	// the close-out holds to the same: a walkthrough job of PROJ-1 keeps it merged, and says why
	endAgents(x).mu.Lock()
	clear(endAgents(x).running)
	endAgents(x).mu.Unlock()
	job := x.WalkJob(t, "PROJ-1")
	tk, _, err := x.O.LedgerEntry("PROJ-1")
	if err != nil {
		t.Fatal(err)
	}
	if killed, reason := tickets.TicketOpsOf(x.Srv).CloseOutSteps(context.Background(), tk); reason != "1 walkthrough job running for its workspace" || len(killed) != 0 || job.Err() != nil {
		t.Errorf("close-out: killed %v, reason %q, job %v", killed, reason, job.Err())
	}
	x.Wt.Mu.Lock()
	clear(x.Wt.Running)
	x.Wt.Mu.Unlock()
	if killed, reason := tickets.TicketOpsOf(x.Srv).CloseOutSteps(context.Background(), tk); reason != "" || !slices.Equal(killed, []string{"PROJ-1-sh-1"}) {
		t.Errorf("close-out: killed %v, reason %q", killed, reason)
	}
	if got := endEnvLeft(x, t, "PROJ-1"); len(got) != 0 {
		t.Errorf("PROJ-1 still leaves %v once closed out", got)
	}
	if calls := testkit.Joined(testkit.Invocations(t, x.CLILog)); !slices.Contains(calls, "queue remove PROJ-1") {
		t.Errorf("PROJ-1 kept its place in the queue: %q", calls)
	}
}

// Back to To Do refuses a ticket whose Agent tab answer is being written, as one whose terminal is at
// work, until Stop is asked for; then the answer stops and what the ticket left goes, but the count
// its sessions' names go by, which a ticket started again names on from.
func TestTodoEndsWhatTheTicketLeft(t *testing.T) {
	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "nt-retry", keys.StatusImplementing, `{}`)
	space := e.Space(t, "nt-retry")
	a, _ := agentrun.AgentsBySrv.Load(e.Srv)
	agents := a.(*agents)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	agents.mu.Lock()
	c := &agentConv{ID: "0e0b1d0a-0000-4000-8000-000000000001", Title: "Plan the retry", Agent: walkthrough.AgentClaude, Scope: "nt-retry", Root: space, Messages: []agentrun.AgentMessage{}}
	agents.conversations()[c.ID] = c
	agents.running[c.ID] = &agentrun.WalkJob{ID: "turn-1", Kind: "agent", Cancel: cancel, Changed: make(chan struct{})}
	agents.mu.Unlock()
	if _, err := terminal.SessionNamesOf(e.Srv).Next("nt-retry", nil); err != nil {
		t.Fatal(err)
	}

	preview := testkit.Decode[tickets.TodoPreview](t, tickets.PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-retry", "dryRun": true}))
	if !slices.Equal(preview.Busy, []string{"Agent tab: Plan the retry"}) {
		t.Errorf("preview busy %v", preview.Busy)
	}
	rec := tickets.PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-retry"})
	if got := testkit.Decode[tickets.TodoRefusal](t, rec); rec.Code != http.StatusConflict || got.Reason != tickets.TodoBusy || got.Detail != "1 Agent tab answer being written in its workspace" {
		t.Fatalf("run without stop: %d %+v", rec.Code, got)
	}
	if ctx.Err() != nil || len(agents.OfWorkspace(space)) != 1 {
		t.Fatal("the refused run stopped the answer")
	}
	res := testkit.Decode[tickets.TodoResult](t, tickets.PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-retry", "stopBusy": true}))
	if !res.OK || ctx.Err() == nil || len(agents.OfWorkspace(space)) != 0 {
		t.Fatalf("run: %+v, answer %v, conversations %d", res, ctx.Err(), len(agents.OfWorkspace(space)))
	}
	names := res.Ended[slices.IndexFunc(res.Ended, func(b tickettool.Belonging) bool { return b.Kind == tickets.EndNames })]
	if names.Goes || names.Why != "kept: started again, nt-retry names its sessions on from it" || !terminal.SessionNamesOf(e.Srv).Has("nt-retry") {
		t.Errorf("names: %+v", names)
	}
}

// Without End sessions the Agent tab conversation whose answer is being written stays, its own
// belonging saying so in the preview's terms and in the outcome; the others of the workspace go, the
// outcome naming those alone.
func TestCleanKeepsTheConversationBeingAnswered(t *testing.T) {
	x := tickets.NewEndEnv(t)
	x.Terminal(t, x.Tc, "PROJ-1-sh-1", "PROJ-1", keys.SessionShell, testkit.Sleeper...)
	endEnvChat(x, t, "PROJ-1", "Why does PROJ-1 retry?", false)
	busy, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)

	preview := testkit.Decode[tickets.CleanPreview](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
	idle := tickettool.Belonging{Kind: tickets.EndChats, What: "1 Agent tab conversation", Names: []string{"Why does PROJ-1 retry?"}, Goes: true}
	answered := tickettool.Belonging{Kind: tickets.EndAnswering, What: "1 Agent tab conversation being answered", Names: []string{"Plan the worker change"}, Goes: true, Live: true,
		Note: "its answer is stopped first"}
	for _, want := range []tickettool.Belonging{idle, answered} {
		if got, _ := tickettool.EndOf(preview.Belongings, want.Kind); !reflect.DeepEqual(got, want) {
			t.Errorf("preview %s = %+v\nwant %+v", want.Kind, got, want)
		}
	}

	res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
	idle.Note = "deleted"
	answered.Goes, answered.Why = false, tickets.EndKeptAnswer
	for _, want := range []tickettool.Belonging{idle, answered} {
		if got, _ := tickettool.EndOf(res.Ended, want.Kind); !res.OK || !reflect.DeepEqual(got, want) {
			t.Errorf("outcome %s = %+v\nwant %+v", want.Kind, got, want)
		}
	}
	if left := endAgents(x).OfWorkspace(x.Space("PROJ-1")); len(left) != 1 || left[0].ID != busy || turn.Err() != nil {
		t.Errorf("conversations left %+v, turn %v", left, turn.Err())
	}
}

// End sessions stops the ticket's jobs before the ticket tool's clean runs; when that clean then
// fails, the answer still says what it stopped. Back to To Do's Stop does the same.
func TestFailedCleanSaysWhatItStopped(t *testing.T) {
	x := tickets.NewEndEnv(t)
	_, turn := endEnvChat(x, t, "PROJ-1", "Plan the worker change", true)
	job := x.WalkJob(t, "PROJ-1")
	testkit.WriteFile(t, filepath.Join(x.Tickets, ".fail-PROJ-1"), "ticket: PROJ-1 not cleaned: web: uncommitted changes\n")
	stopped := []tickettool.Belonging{{Kind: tickets.EndJobs, What: "2 running jobs", Names: []string{"Agent tab: Plan the worker change", "Walkthrough: generating"},
		Goes: true, Live: true, Busy: true, Note: "stopped"}}

	res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if res.OK || turn.Err() == nil || job.Err() == nil || !reflect.DeepEqual(res.Ended, stopped) {
		t.Errorf("clean = %+v, turn %v, job %v", res, turn.Err(), job.Err())
	}

	e := reviewpkg.NewTodoEnv(t)
	e.Entry(t, "nt-retry", keys.StatusImplementing, `{}`)
	space := e.Space(t, "nt-retry")
	a, _ := agentrun.AgentsBySrv.Load(e.Srv)
	agents := a.(*agents)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	agents.mu.Lock()
	agents.conversations()["0e0b1d0a-0000-4000-8000-000000000001"] = &agentConv{ID: "0e0b1d0a-0000-4000-8000-000000000001", Title: "Plan the retry", Agent: walkthrough.AgentClaude,
		Scope: "nt-retry", Root: space, Messages: []agentrun.AgentMessage{}}
	agents.running["0e0b1d0a-0000-4000-8000-000000000001"] = &agentrun.WalkJob{ID: "turn-1", Kind: "agent", Cancel: cancel, Changed: make(chan struct{})}
	agents.mu.Unlock()
	testkit.WriteFile(t, filepath.Join(e.Tickets, ".fail-nt-retry"), "ticket: nt-retry not cleaned: web: uncommitted changes\n")
	todo := testkit.Decode[tickets.TodoResult](t, tickets.PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-retry", "stopBusy": true}))
	stopped = []tickettool.Belonging{{Kind: tickets.EndJobs, What: "1 running job", Names: []string{"Agent tab: Plan the retry"}, Goes: true, Live: true, Busy: true, Note: "stopped"}}
	if todo.OK || ctx.Err() == nil || !reflect.DeepEqual(todo.Ended, stopped) {
		t.Errorf("Back to To Do = %+v, answer %v", todo, ctx.Err())
	}
}

// The ticket tool's clean may go through and leave files in the space: the workspace stays, and so
// does its state, unsaved edits of a file still there among it, the outcome saying why; once the space
// is gone, a clean again ends it.
func TestCleanKeepsTheWorkspaceStateWhileTheSpaceStays(t *testing.T) {
	x := tickets.NewEndEnv(t)
	space := x.Space("PROJ-1")
	script := strings.Replace(testkit.StandInCloseOut, `	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, `	rm -rf "${spaces:?}/${2:?}/web"
	printf '%s cleaned:\n  web: remove worktree\n' "$2"
	if [ -e "$spaces/$2" ]; then echo "ticket: files left in $spaces/$2: $(ls -A "$spaces/$2")" >&2; fi ;;`, 1)
	script = strings.Replace(script, "dir=@DIR@ log=@LOG@\n", "dir=@DIR@ log=@LOG@ spaces=@SPACES@\n", 1)
	textx.WriteScript(t, x.Srv.Cfg.TicketCLI, script, "@DIR@", x.Tickets, "@LOG@", x.CLILog, "@SPACES@", x.Spaces)
	notes := filepath.Join(space, "NOTES.md")
	testkit.WriteFile(t, notes, "plan\n")
	text := "plan\n- the retry backs off\n"
	if err := x.Drafts.Store.Put(server.DraftMeta{Project: "proj-1", Path: notes, Base: "new", Updated: time.Now(), Size: len(text)}, []byte(text)); err != nil {
		t.Fatal(err)
	}
	endEnvChat(x, t, "PROJ-1", "Why does PROJ-1 retry?", false)

	res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	why := "its workspace stays: ticket clean left files in it"
	for _, kind := range []string{tickets.EndChats, tickets.EndDrafts} {
		if b, _ := tickettool.EndOf(res.Ended, kind); !res.OK || b.Goes || b.Why != why {
			t.Errorf("%s: %+v", kind, b)
		}
	}
	if len(x.Drafts.Store.Within(space)) != 1 || len(endAgents(x).OfWorkspace(space)) != 1 {
		t.Fatalf("the workspace's state went: drafts %v, conversations %v", x.Drafts.Store.Within(space), endAgents(x).OfWorkspace(space))
	}

	if err := os.RemoveAll(space); err != nil {
		t.Fatal(err)
	}
	res = testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if b, _ := tickettool.EndOf(res.Ended, tickets.EndDrafts); !res.OK || !b.Goes || len(x.Drafts.Store.Within(space)) != 0 || len(endAgents(x).OfWorkspace(space)) != 0 {
		t.Errorf("once the space went: %+v", res.Ended)
	}
}

// endAgents is the Agent tab of an end env's server, keeping its conversations in the env's config.
func endAgents(x *tickets.EndEnv) *agents {
	a := agentsOf(x.Srv)
	a.dir = filepath.Join(x.Cfg, "agent")
	return a
}
