package ledger

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

func ticketKeys(tickets []LedgerTicket) []string {
	var keys []string
	for _, t := range tickets {
		keys = append(keys, t.Key)
	}
	return keys
}

func TestLedgerRead(t *testing.T) {
	dir := testkit.CopyTickets(t, "/ws")
	var l Ledger
	tickets := l.Read(dir)
	if got, want := ticketKeys(tickets), []string{"DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4"}; !slices.Equal(got, want) {
		t.Fatalf("keys = %v, want %v", got, want)
	}
	if d1 := tickets[0]; d1.Title != "Add the widget" || d1.Repos["web"].Worktree != "/ws/DEMO-1/web" || len(d1.Sessions) != 4 ||
		d1.Deploy["dev"] == nil || d1.Deploy["dev"].Apps[0] != "web" {
		t.Errorf("DEMO-1 = %+v", d1)
	}
	if d2 := tickets[1]; d2.JiraSync == nil || d2.JiraSync.Resolved != "" || d2.Repos["web"].CI != "red" {
		t.Errorf("DEMO-2 = %+v", d2)
	}
}

func TestLedgerReadKeepsTheLastGoodParse(t *testing.T) {
	dir := testkit.CopyTickets(t, "/ws")
	var l Ledger
	l.Read(dir)
	path := filepath.Join(dir, "DEMO-1.json")
	for _, torn := range []string{`{"key": "DEMO-1", "ti`, ""} { // `ticket` truncates, then writes
		testkit.WriteFile(t, path, torn)
		if tickets := l.Read(dir); tickets[0].Key != "DEMO-1" || tickets[0].Title != "Add the widget" {
			t.Errorf("after a torn write %q: %+v", torn, tickets[0])
		}
	}
	testkit.WriteFile(t, path, `{"key": "DEMO-1", "title": "Renamed", "status": "verifying"}`)
	if tickets := l.Read(dir); tickets[0].Title != "Renamed" {
		t.Errorf("after the write: %+v", tickets[0])
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := ticketKeys(l.Read(dir)); got[0] != "DEMO-2" {
		t.Errorf("after removing DEMO-1: %v", got)
	}
}

func TestLedgerDevEnv(t *testing.T) {
	dir := testkit.CopyTickets(t, "/ws")
	var l Ledger
	s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil)
	if s == nil || s.Deployed == nil || s.Deployed.Ticket != "DEMO-1" || s.Lock == nil || s.Lock.State != "active" || s.Lock.Reason != "trying the widget" {
		t.Fatalf("dev = %+v", s)
	}
	if s := l.DevEnv(dir, "dev", testkit.LedgerNow.Add(time.Hour), nil); s.Lock.State != "expired" {
		t.Errorf("an hour later: %+v", s.Lock)
	}
	if s := l.DevEnv(t.TempDir(), "dev", testkit.LedgerNow, nil); s != nil {
		t.Errorf("no files: %+v", s)
	}
	if s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil); s.Queue == nil || len(s.Queue) != 0 || s.Lock.Granted || s.Lock.Hold() != LockActive {
		t.Errorf("no dev.queue is an empty queue, and a lock file of before the queue reads as before: %+v %+v", s.Queue, s.Lock)
	}
	if s := l.DevEnv(dir, "qa", testkit.LedgerNow, nil); s != nil {
		t.Errorf("the files of another dev env: %+v", s)
	}
	testkit.WriteFile(t, filepath.Join(dir, "qa.lock"), `{"ticket": "DEMO-2", "reason": "deploy + test", "since": "2026-10-15T11:30:00Z", "expires": "2026-10-15T13:00:00Z"}`)
	if s := l.DevEnv(dir, "qa", testkit.LedgerNow, nil); s == nil || s.Deployed != nil || s.Lock == nil || s.Lock.Ticket != "DEMO-2" {
		t.Errorf("the dev env qa reads qa.lock alone: %+v", s)
	}
}

// A waiter the user parked is alive whatever its polls, as the CLI never drops it, and out of the
// numbering, as it is out of the line; it says since when it is parked, and whether it lives as one
// in line must, which the CLI resumes it only while it does.
func TestLedgerDevEnvQueueParked(t *testing.T) {
	dir := t.TempDir()
	var l Ledger
	seen := func(ago time.Duration) string { return timex.RFC3339(testkit.LedgerNow.Add(-ago)) }
	testkit.WriteFile(t, filepath.Join(dir, "dev.queue"), fmt.Sprintf(`[{"ticket":"A-1","since":%q,"seen":%q,"parked":%q},`+
		`{"ticket":"A-2","since":%q,"seen":%q},{"ticket":"A-3","since":%q,"seen":%q,"parked":%q}]`,
		seen(time.Hour), seen(time.Hour), seen(50*time.Minute), seen(40*time.Minute), seen(0), seen(30*time.Minute), seen(0), seen(time.Minute)))
	s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil)
	if want := []string{`A-1 "" alive=true #-`, `A-2 "" alive=true #1`, `A-3 "" alive=true #-`}; !slices.Equal(WaiterRows(s.Queue), want) {
		t.Fatalf("queue %q, want %q", WaiterRows(s.Queue), want)
	}
	if s.Place("A-1") != 0 || s.Place("A-2") != 1 || s.Parked("A-1") != seen(50*time.Minute) || s.Parked("A-2") != "" || s.Parked("B-1") != "" ||
		(*DevEnvState)(nil).Parked("A-1") != "" {
		t.Errorf("places %d %d, parked %q %q", s.Place("A-1"), s.Place("A-2"), s.Parked("A-1"), s.Parked("A-2"))
	}
	if s.Queue[0].Polling || !s.Queue[2].Polling {
		t.Errorf("a parked waiter's wait runs as it polls: %+v", s.Queue)
	}
	if s.Queue[0].Lives || !s.Queue[1].Lives || !s.Queue[2].Lives {
		t.Errorf("a parked waiter lives as one in line must only while it polls, its place is kept or its ticket has a live session: %+v", s.Queue)
	}
	s = l.DevEnv(dir, "dev", testkit.LedgerNow, LiveTickets{"A-1": true})
	if !s.Queue[0].Lives || !s.Queue[0].Alive {
		t.Errorf("A-1 with a live session: %+v", s.Queue[0])
	}
}

// dev.queue reads as the CLI reads it: the entries naming a ticket, once each, the live ones (polled
// within LockQueueGrace) numbered in order, the holder of an active lock left out; a file caught
// being written keeps the last good parse, and a missing one is an empty queue.
func TestLedgerDevEnvQueue(t *testing.T) {
	dir := t.TempDir()
	var l Ledger
	seen := func(ago time.Duration) string { return timex.RFC3339(testkit.LedgerNow.Add(-ago)) }
	queue := filepath.Join(dir, "dev.queue")
	testkit.WriteFile(t, queue, fmt.Sprintf(`[{"ticket":"A-1","reason":"deploy + test","since":%q,"seen":%q},`+
		`{"ticket":"A-2","reason":"","since":%q,"seen":%q},{"ticket":"","seen":%q},{"ticket":5},`+
		`{"ticket":"A-3","reason":"baseline","since":%q,"seen":%q},{"ticket":"A-1","reason":"again","seen":%q},`+
		`{"ticket":"A-4","since":%q,"seen":"not a time"}]`,
		seen(time.Hour), seen(3*time.Second), seen(50*time.Minute), seen(LockQueueGrace+time.Second), seen(0),
		seen(40*time.Minute), seen(LockQueueGrace), seen(0), seen(30*time.Minute)))
	s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil)
	want := []string{`A-1 "deploy + test" alive=true #1`, `A-2 "" alive=false #-`, `A-3 "baseline" alive=true #2`, `A-4 "" alive=false #-`}
	if s == nil || s.Lock != nil || s.Deployed != nil || !slices.Equal(WaiterRows(s.Queue), want) {
		t.Fatalf("a queue alone: %+v\n got %q\nwant %q", s, WaiterRows(s.Queue), want)
	}
	if s.Place("A-3") != 2 || s.Place("A-2") != 0 || s.Place("B-1") != 0 || (*DevEnvState)(nil).Place("A-1") != 0 {
		t.Errorf("places: A-3 %d, A-2 %d", s.Place("A-3"), s.Place("A-2"))
	}

	// The lock handed to A-3, while the CLI has yet to replace the queue it leaves: it waits no more.
	testkit.WriteFile(t, filepath.Join(dir, "dev.lock"), fmt.Sprintf(`{"ticket":"A-3","reason":"baseline","since":%q,"expires":%q,"granted":true}`,
		seen(0), timex.RFC3339(testkit.LedgerNow.Add(5*time.Minute))))
	s = l.DevEnv(dir, "dev", testkit.LedgerNow, nil)
	if !s.Lock.Granted || s.Lock.State != LockActive || s.Lock.Hold() != LockPending || slices.ContainsFunc(s.Queue, func(w DevEnvWaiter) bool { return w.Ticket == "A-3" }) {
		t.Errorf("a lock handed over: %+v, queue %q", s.Lock, WaiterRows(s.Queue))
	}
	if s := l.DevEnv(dir, "dev", testkit.LedgerNow.Add(10*time.Minute), nil); s.Lock.Hold() != LockExpired || s.Place("A-3") != 0 || !slices.ContainsFunc(s.Queue, func(w DevEnvWaiter) bool { return w.Ticket == "A-3" }) {
		t.Errorf("a hand-over nobody took up: %+v, queue %q", s.Lock, WaiterRows(s.Queue))
	}

	for _, torn := range []string{`[{"ticket":"A-9","seen":`, "", " \n"} {
		testkit.WriteFile(t, queue, torn)
		if s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil); s.Place("A-1") != 1 || len(s.Queue) != 3 {
			t.Errorf("after a torn write %q: %q", torn, WaiterRows(s.Queue))
		}
	}
	testkit.WriteFile(t, queue, `{"not": "an array"}`)
	if s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil); len(s.Queue) != 0 {
		t.Errorf("a queue that is no array: %q", WaiterRows(s.Queue))
	}
	if err := os.Remove(queue); err != nil {
		t.Fatal(err)
	}
	if s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil); s.Queue == nil || len(s.Queue) != 0 || s.Lock == nil {
		t.Errorf("after the queue emptied: %+v", s)
	}
}

// The holder a revoke queued again keeps its place while kept lasts, polled or not, as the CLI keeps
// it; once kept passed, it lives by its polls alone, and kept reads "".
func TestLedgerDevEnvQueueKept(t *testing.T) {
	dir := t.TempDir()
	var l Ledger
	at := func(d time.Duration) string { return timex.RFC3339(testkit.LedgerNow.Add(d)) }
	testkit.WriteFile(t, filepath.Join(dir, "dev.queue"), fmt.Sprintf(`[{"ticket":"A-1","since":%q,"seen":%q,"kept":%q},`+
		`{"ticket":"A-2","since":%q,"seen":%q,"kept":%q},{"ticket":"A-3","since":%q,"seen":%q,"kept":%q},{"ticket":"A-4","since":%q,"seen":%q}]`,
		at(-time.Hour), at(-time.Hour), at(time.Minute),
		at(-time.Hour), at(-time.Hour), at(-time.Second),
		at(-time.Hour), at(-time.Second), at(-time.Second),
		at(-time.Hour), at(-time.Second)))
	s := l.DevEnv(dir, "dev", testkit.LedgerNow, nil)
	want := []string{`A-1 "" alive=true #1`, `A-2 "" alive=false #-`, `A-3 "" alive=true #2`, `A-4 "" alive=true #3`}
	kept := []string{s.Queue[0].Kept, s.Queue[1].Kept, s.Queue[2].Kept, s.Queue[3].Kept}
	if got := WaiterRows(s.Queue); !slices.Equal(got, want) || !slices.Equal(kept, []string{at(time.Minute), "", "", ""}) {
		t.Errorf("got %q, kept %q\nwant %q", got, kept, want)
	}
}

// A waiter whose wait is not running keeps its place while its ticket has a live Claude session, as
// the CLI keeps it: polling only while it polled within LockQueueGrace and neither ran out nor waits
// again after a revoke; alive while it polled, is kept or has a session; its place numbered among the
// live ones, passed over or not. With no sessions known (nil), the heartbeats alone decide.
func TestLedgerDevEnvQueueSessions(t *testing.T) {
	dir := t.TempDir()
	var l Ledger
	at := func(d time.Duration) string { return timex.RFC3339(testkit.LedgerNow.Add(d)) }
	testkit.WriteFile(t, filepath.Join(dir, "dev.queue"), fmt.Sprintf(`[{"ticket":"A-1","since":%q,"seen":%q},`+
		`{"ticket":"A-2","since":%q,"seen":%q,"ended":%q},{"ticket":"A-3","since":%q,"seen":%q,"ended":%q},`+
		`{"ticket":"A-4","since":%q,"seen":%q,"ended":%q,"passed":%q},{"ticket":"A-5","since":%q,"seen":%q},`+
		`{"ticket":"A-6","since":%q,"seen":%q,"kept":%q}]`,
		at(-time.Hour), at(-time.Second),
		at(-time.Hour), at(-time.Minute), at(-time.Minute),
		at(-time.Hour), at(-time.Hour), at(-50*time.Minute),
		at(-time.Hour), at(-20*time.Minute), at(-5*time.Minute), at(-5*time.Minute),
		at(-time.Hour), at(-time.Hour),
		at(-time.Hour), at(-time.Hour), at(time.Hour)))
	rows := func(s *DevEnvState) []string {
		var out []string
		for i, w := range s.Queue {
			out = append(out, fmt.Sprintf("%s polling=%v session=%v passed=%v", WaiterRows(s.Queue)[i], w.Polling, w.Session, w.Passed != ""))
		}
		return out
	}
	got := rows(l.DevEnv(dir, "dev", testkit.LedgerNow, LiveTickets{"A-3": true, "A-4": true, "A-9": true}))
	want := []string{`A-1 "" alive=true #1 polling=true session=false passed=false`, `A-2 "" alive=true #2 polling=false session=false passed=false`,
		`A-3 "" alive=true #3 polling=false session=true passed=false`, `A-4 "" alive=true #4 polling=false session=true passed=true`,
		`A-5 "" alive=false #- polling=false session=false passed=false`, `A-6 "" alive=true #5 polling=false session=false passed=false`}
	if !slices.Equal(got, want) {
		t.Errorf("with sessions:\n got %q\nwant %q", got, want)
	}
	got = rows(l.DevEnv(dir, "dev", testkit.LedgerNow, nil))
	want = []string{`A-1 "" alive=true #1 polling=true session=false passed=false`, `A-2 "" alive=true #2 polling=false session=false passed=false`,
		`A-3 "" alive=false #- polling=false session=false passed=false`, `A-4 "" alive=false #- polling=false session=false passed=true`,
		`A-5 "" alive=false #- polling=false session=false passed=false`, `A-6 "" alive=true #3 polling=false session=false passed=false`}
	if !slices.Equal(got, want) {
		t.Errorf("no sessions known:\n got %q\nwant %q", got, want)
	}
}

// A lock handed over while its waiter's wait was not running is idle while it is granted: idle with no
// granted, as a CLI from before idle hand-overs leaves a lock it took up, is no idle hand-over, and
// neither is one that ran out.
func TestLedgerDevEnvIdleGrant(t *testing.T) {
	dir := t.TempDir()
	var l Ledger
	lock := func(fields string) *DevEnvLock {
		testkit.WriteFile(t, filepath.Join(dir, "dev.lock"), fmt.Sprintf(`{"ticket":"B-1","reason":"deploy + test","since":%q,"expires":%q%s}`,
			timex.RFC3339(testkit.LedgerNow.Add(-time.Minute)), timex.RFC3339(testkit.LedgerNow.Add(14*time.Minute)), fields))
		return l.DevEnv(dir, "dev", testkit.LedgerNow, nil).Lock
	}
	if k := lock(`,"granted":true,"idle":true`); !k.Idle || !k.IdleGrant() || k.Hold() != LockPending {
		t.Errorf("an idle hand-over: %+v", k)
	}
	if k := lock(`,"idle":true`); k.Idle || k.IdleGrant() || k.Hold() != LockActive {
		t.Errorf("idle with no granted, taken up by an older CLI: %+v", k)
	}
	if k := lock(`,"granted":true`); k.Idle || k.IdleGrant() {
		t.Errorf("a hand-over to a waiter whose wait runs: %+v", k)
	}
	lock(`,"granted":true,"idle":true`)
	if k := l.DevEnv(dir, "dev", testkit.LedgerNow.Add(15*time.Minute), nil).Lock; k.IdleGrant() || k.Hold() != LockExpired {
		t.Errorf("an idle hand-over that ran out: %+v", k)
	}
}

// The tickets with a live Claude session, as the CLI's live_tickets tells them: a session registered
// to a ticket is that one's alone, wherever it works; one registered to none is the ticket's whose
// space it works in, or a worktree its ledger records, or below either; a main checkout (a worktree
// directly in the main clones' dir) is no ticket's, and neither is a path that only starts like a
// space or a worktree, nor a worktree path that is not absolute.
func TestLiveTicketsOf(t *testing.T) {
	tickets := []LedgerTicket{
		{Key: "A-1", Repos: map[string]LedgerRepo{"web": {Worktree: "/u/src/web"}}},
		{Key: "A-2", Repos: map[string]LedgerRepo{"web": {Worktree: "/u/wt/A-2-web"}, "worker": {Worktree: "wt/A-2-worker"}}},
		{Key: "A-3"},
		{Key: "A-4", Repos: map[string]LedgerRepo{"web": {Worktree: "/u/src/ws/B-4/web"}}},
	}
	procs := []ClaudeProc{
		{SessionID: "s1", CWD: "/u/src/web/web"},
		{SessionID: "s2", CWD: "/u/wt/A-2-web/web"},
		{SessionID: "s3", CWD: "/elsewhere"},
		{SessionID: "s4", CWD: "/u/src/ws/B-1"},
		{SessionID: "s5", CWD: "/u/src/ws"},
		{SessionID: "s6", CWD: "/u/src/ws-old/D-1"},
		{SessionID: "s7", CWD: "/u/wt/A-2-web-old"},
		{SessionID: "s8", CWD: "wt/A-2-worker"},
		{SessionID: "s9", CWD: "/u/src/ws/C-1/web/web"},
		{SessionID: "s10", CWD: "/u/src/ws/C-2/web"},
		{SessionID: "s11", CWD: "/u/src/ws/B-4/web/web"},
	}
	registered := map[string]string{"s3": "A-3", "s10": "B-3", "s11": "B-4"}
	got := LiveTicketsOf(procs, registered, tickets, "/u/src/ws", "/u/src/")
	if want := (LiveTickets{"A-2": true, "A-3": true, "B-1": true, "B-3": true, "B-4": true, "C-1": true}); !maps.Equal(got, want) {
		t.Errorf("got %v, want %v: a session registered to B-3 keeps nothing of C-2's space it works in, nor one registered to B-4 of A-4's worktree in B-4's space", got, want)
	}
	if got := LiveTicketsOf(procs, registered, tickets, "/u/src/ws", ""); !got["A-1"] {
		t.Errorf("with no main clones' dir, no worktree is a main checkout: %v", got)
	}
	delete(registered, "s11")
	if got := LiveTicketsOf(procs, registered, tickets, "/u/src/ws", "/u/src"); !got["A-4"] || !got["B-4"] {
		t.Errorf("registered to none, a session in A-4's worktree in B-4's space is both tickets': %v", got)
	}
	if got := LiveTicketsOf(nil, map[string]string{"s3": "A-3"}, tickets, "/u/src/ws", "/u/src"); len(got) != 0 {
		t.Errorf("no live session: %v", got)
	}
}

func TestLedgerRegistered(t *testing.T) {
	dir := testkit.CopyTickets(t, "/ws")
	var l Ledger
	// an empty file and a key that would leave the ledger dir are skipped
	want := map[string]string{"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa": "DEMO-2"}
	if got := l.Registered(dir); !maps.Equal(got, want) {
		t.Errorf("registered = %v, want %v", got, want)
	}
}

func TestLedgerHook(t *testing.T) {
	dir := t.TempDir()
	state := filepath.Join(dir, ".state")
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-1", "passed"), "aaa\n", testkit.LedgerNow.Add(-2*time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-1", "blocked"), "bbb\n", testkit.LedgerNow.Add(-time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-1", "blocked.reason"), "DEMO-1 worktree checks failed. Fix these, or say why a finding doesn't apply:\n\n"+
		"## [web] golangci-lint\n- web/a.ts:3 [Rule 5] hoist the literal\n- web/b.ts:9 second\n", testkit.LedgerNow.Add(-time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-1", "started"), "ccc Stop\n", testkit.LedgerNow.Add(-time.Minute))
	testkit.WriteStamped(t, filepath.Join(dir, "DEMO-1.paused"), "", testkit.LedgerNow)
	// DEMO-2: a block older than the last pass, and a check killed at the hook timeout
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-2", "blocked"), "ddd\n", testkit.LedgerNow.Add(-3*time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-2", "passed"), "eee\n", testkit.LedgerNow.Add(-2*time.Hour))
	testkit.WriteStamped(t, filepath.Join(state, "DEMO-2", "started"), "eee Stop\n", testkit.LedgerNow.Add(-hookTimeout-time.Second))
	var l Ledger
	h := l.Hook(dir, "DEMO-1", testkit.LedgerNow)
	if !h.Paused || !h.Checking || h.BlockedAt == nil || *h.BlockedAt != timex.RFC3339(testkit.LedgerNow.Add(-time.Hour)) ||
		h.BlockedSummary != "web/a.ts:3 [Rule 5] hoist the literal" || h.PassedAt == nil || *h.PassedAt != timex.RFC3339(testkit.LedgerNow.Add(-2*time.Hour)) {
		t.Errorf("DEMO-1 = %+v", h)
	}
	if h := l.Hook(dir, "DEMO-2", testkit.LedgerNow); h.Paused || h.Checking || h.BlockedAt != nil || h.BlockedSummary != "" || h.PassedAt == nil {
		t.Errorf("DEMO-2 = %+v", h)
	}
	if h := l.Hook(dir, "..", testkit.LedgerNow); h != (HookState{}) {
		t.Errorf("unsafe key = %+v", h)
	}
}

func TestTicketColumn(t *testing.T) {
	for status, want := range map[string]string{
		"research": "in-progress", "implementing": "in-progress", "verifying": "in-progress", "starting": "in-progress",
		"awaiting-review": "awaiting-review", "pr-open": "in-review", "in-review": "in-review", "parked": "parked", "todo": "todo",
		"merged": "done", "done": "done", "": "in-progress", "new-status": "in-progress",
	} {
		if got := TicketColumn(status); got != want {
			t.Errorf("ticketColumn(%q) = %q, want %q", status, got, want)
		}
	}
}

func TestFirstFinding(t *testing.T) {
	for reason, want := range map[string]string{
		"KEY worktree checks failed:\n\n## [worker] go test\n--- FAIL: TestX\n- a finding\n": "a finding",
		"KEY worktree checks failed:\n\n## [worker] go build ./... failed\nerror output\n":   "[worker] go build ./... failed",
		"": "",
	} {
		if got, _ := firstFinding([]byte(reason)); got != want {
			t.Errorf("firstFinding(%q) = %q, want %q", reason, got, want)
		}
	}
}
