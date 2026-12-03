//go:build darwin || linux

package today

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/ledger"
	reviewpkg "github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	ticketspkg "github.com/svadlamudi/workbench/internal/tickets"
	"github.com/svadlamudi/workbench/internal/timex"
)

// journalT0 is the first look of the tests: Monday, October 19, 10:00 in New York.
var journalT0 = time.Date(2026, 10, 19, 14, 0, 0, 0, time.UTC)

// journalEnv is a watcher over a ledger, a review store and sessions it is handed, on a clock of its
// own, of a server whose dev env is dev; lines counts the journal lines the test has seen.
type journalEnv struct {
	t        *testing.T
	j        *journal
	root     string
	tickets  string
	clock    *testkit.InboxClock
	procs    []ledger.ClaudeProc
	procsOK  bool
	panes    []board.TmuxPane
	panesErr error
	seen     int
	touched  int
}

func journalSetup(t *testing.T) *journalEnv {
	t.Helper()
	root := t.TempDir()
	cfg := &configpkg.Config{DevEnv: &configpkg.DevEnvConfig{Name: "dev"}, TicketCLI: filepath.Join(root, "bin", "tix"), Listen: "127.0.0.1:7878",
		Path: filepath.Join(root, "cfg", "config.json"), TicketsDir: filepath.Join(root, "tickets"), SpacesDir: filepath.Join(root, "ws"),
		ClaudeSessionsDir: filepath.Join(root, "claude", "sessions"), TmuxSocket: "cbt-journal-" + textx.RandomHex(4)}
	if err := os.MkdirAll(cfg.TicketsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	e := &journalEnv{t: t, j: journalNew(server.ServerWith(cfg)), root: root, tickets: cfg.TicketsDir, clock: &testkit.InboxClock{T: journalT0}, procsOK: true}
	e.j.now = e.clock.Now
	e.j.procs = func(context.Context, time.Time) ([]ledger.ClaudeProc, bool) { return e.procs, e.procsOK }
	e.j.panes = func(context.Context, string) ([]board.TmuxPane, error) { return e.panes, e.panesErr }
	return e
}

// write writes a file of the ledger dir, giving it a time of its own so the ledger's cache always
// sees the change.
func (e *journalEnv) write(name, content string) {
	e.t.Helper()
	path := filepath.Join(e.tickets, name)
	testkit.WriteFile(e.t, path, content)
	e.touched++
	stamp := journalT0.Add(time.Duration(e.touched) * time.Second)
	if err := os.Chtimes(path, stamp, stamp); err != nil {
		e.t.Fatal(err)
	}
}

func (e *journalEnv) remove(name string) {
	e.t.Helper()
	if err := os.Remove(filepath.Join(e.tickets, name)); err != nil {
		e.t.Fatal(err)
	}
}

func (e *journalEnv) scan() { e.j.scan(context.Background()) }

// all is every journal line, oldest file first.
func (e *journalEnv) all() []string {
	e.t.Helper()
	files, _ := filepath.Glob(filepath.Join(e.j.dir, "*.jsonl"))
	slices.Sort(files)
	var lines []string
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			e.t.Fatal(err)
		}
		lines = append(lines, strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")...)
	}
	return lines
}

// fresh is the lines appended since the last call.
func (e *journalEnv) fresh() []string {
	e.t.Helper()
	all := e.all()
	lines := all[e.seen:]
	e.seen = len(all)
	return lines
}

func (e *journalEnv) expect(what string, want ...string) {
	e.t.Helper()
	if got := e.fresh(); !slices.Equal(got, want) {
		e.t.Errorf("%s:\n got %s\nwant %s", what, strings.Join(got, "\n     "), strings.Join(want, "\n     "))
	}
}

// journalTicketFile is a ledger file as the ticket tool writes it.
func journalTicketFile(key, status, next, updated, extra string) string {
	return fmt.Sprintf(`{"key": %q, "title": "A ticket", "status": %q, "next": %q, "updated": %q, "started": "2026-10-12", "completed": null%s}`,
		key, status, next, updated, extra)
}

func TestJournalStartsWithABaseline(t *testing.T) {
	e := journalSetup(t)
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "implementing", "plan", "2026-10-19T13:00:00Z", ""))
	e.scan()
	e.expect("the first look", `{"at":"2026-10-19T14:00:00Z","kind":"baseline"}`)
	data, err := os.ReadFile(filepath.Join(e.j.dir, journalpkg.JournalState))
	if err != nil {
		t.Fatal(err)
	}
	var st journalpkg.JournalStateFile
	if err := json.Unmarshal(data, &st); err != nil || st.Saved != "2026-10-19T14:00:00Z" || st.Tickets["DEMO-1"].Status != "implementing" {
		t.Errorf("state %+v: %v", st, err)
	}
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("a look with nothing changed")
	if data, _ := os.ReadFile(filepath.Join(e.j.dir, journalpkg.JournalState)); !strings.Contains(string(data), `"saved": "2026-10-19T14:00:30Z"`) {
		t.Errorf("the state was not saved again: %s", data)
	}
	testkit.WriteFile(t, filepath.Join(e.j.dir, journalpkg.JournalState), `{"saved": "2026-10-19T14:00:30Z", "tick`)
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("a broken state: the journal starts over, unsure what it missed", `{"at":"2026-10-19T14:01:00Z","kind":"baseline","approx":true}`)
	if _, err := os.Stat(filepath.Join(e.j.dir, journalpkg.JournalState+".bad")); err != nil {
		t.Errorf("the broken state was not kept aside: %v", err)
	}
}

// Each kind of change of the ledger is a line: a status or next step at the ticket's updated when
// that moved since the last look, a deploy at its own time, a merge at its merge time, the rest when
// seen.
func TestJournalRecordsTheLedgersChanges(t *testing.T) {
	e := journalSetup(t)
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "implementing", "plan", "2026-10-19T13:00:00Z",
		`, "repos": {"api": {"pr": "https://github.com/example/api/pull/189", "state": "OPEN", "ci": "running"}}, "jira_sync": {"status": "In Progress", "category": "indeterminate"}`))
	e.write("DEMO-2.json", journalTicketFile("DEMO-2", "parked", "", "2026-10-18T13:00:00Z", ""))
	e.scan()
	e.fresh()

	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "awaiting-review", "review round 1 (api)", "2026-10-19T14:00:20Z",
		`, "repos": {"api": {"pr": "https://github.com/example/api/pull/189", "state": "OPEN", "ci": "red"},`+
			` "worker": {"pr": "https://github.com/example/worker/pull/9", "state": "OPEN", "ci": "running"}, "web": {"branch": "me/DEMO-1"}},`+
			` "deploy": {"dev": {"apps": ["api", "worker"], "at": "2026-10-19T14:00:10Z"}}, "jira_sync": {"status": "Ready to Ship", "category": "done"}`))
	e.write("nt-tab-order.json", journalTicketFile("nt-tab-order", "research", "", "2026-10-19T14:00:25Z", ""))
	e.write("dev.lock", `{"ticket": "DEMO-1", "reason": "QA", "since": "2026-10-19T14:00:15Z", "expires": "2026-10-19T15:30:00Z"}`)
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("the changes",
		`{"at":"2026-10-19T14:00:20Z","kind":"status","key":"DEMO-1","from":"implementing","to":"awaiting-review"}`,
		`{"at":"2026-10-19T14:00:20Z","kind":"next","key":"DEMO-1","to":"review round 1 (api)"}`,
		`{"at":"2026-10-19T14:00:30Z","kind":"ci","key":"DEMO-1","repo":"api","url":"https://github.com/example/api/pull/189","from":"running","to":"red"}`,
		`{"at":"2026-10-19T14:00:30Z","kind":"pr","key":"DEMO-1","repo":"worker","url":"https://github.com/example/worker/pull/9","from":"","to":"OPEN"}`,
		`{"at":"2026-10-19T14:00:30Z","kind":"ci","key":"DEMO-1","repo":"worker","url":"https://github.com/example/worker/pull/9","from":"","to":"running"}`,
		`{"at":"2026-10-19T14:00:10Z","kind":"deploy","key":"DEMO-1","apps":["api","worker"]}`,
		`{"at":"2026-10-19T14:00:30Z","kind":"jira","key":"DEMO-1","from":"In Progress","to":"Ready to Ship"}`,
		`{"at":"2026-10-19T14:00:30Z","kind":"ticket","key":"nt-tab-order","to":"added"}`,
		`{"at":"2026-10-19T14:00:25Z","kind":"status","key":"nt-tab-order","from":"","to":"research"}`,
		`{"at":"2026-10-19T14:00:15Z","kind":"lock","key":"DEMO-1","to":"taken"}`)

	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "awaiting-review", "merge it", "2026-10-19T14:00:20Z",
		`, "repos": {"api": {"pr": "https://github.com/example/api/pull/189", "state": "MERGED", "ci": "red", "merged_at": "2026-10-19T14:00:40Z"},`+
			` "worker": {"pr": "https://github.com/example/worker/pull/10", "state": "OPEN", "ci": "running"}},`+
			` "deploy": {"dev": {"apps": ["api", "worker"], "at": "2026-10-19T14:00:10Z"}}, "jira_sync": {"status": "Ready to Ship", "category": "done"}`))
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("a merge, another PR for a repo, and a next step changed without updated moving",
		`{"at":"2026-10-19T14:01:00Z","kind":"next","key":"DEMO-1","to":"merge it"}`,
		`{"at":"2026-10-19T14:00:40Z","kind":"pr","key":"DEMO-1","repo":"api","url":"https://github.com/example/api/pull/189","from":"OPEN","to":"MERGED"}`,
		`{"at":"2026-10-19T14:01:00Z","kind":"pr","key":"DEMO-1","repo":"worker","url":"https://github.com/example/worker/pull/10","from":"","to":"OPEN"}`,
		`{"at":"2026-10-19T14:01:00Z","kind":"ci","key":"DEMO-1","repo":"worker","url":"https://github.com/example/worker/pull/10","from":"","to":"running"}`)

	e.clock.Advance(90 * time.Minute)
	e.scan()
	e.expect("a gap of 90 minutes, in which the lock expired",
		`{"at":"2026-10-19T15:31:00Z","kind":"baseline","approx":true}`,
		`{"at":"2026-10-19T15:30:00Z","kind":"lock","key":"DEMO-1","to":"expired","approx":true}`)
	e.write("dev.lock", `{"ticket": "DEMO-1", "reason": "QA", "since": "2026-10-19T15:31:10Z", "expires": "2026-10-19T17:00:00Z"}`)
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("taken again", `{"at":"2026-10-19T15:31:10Z","kind":"lock","key":"DEMO-1","to":"taken"}`)

	e.remove("dev.lock")
	if err := os.MkdirAll(filepath.Join(e.tickets, "archive"), 0o755); err != nil {
		t.Fatal(err)
	}
	e.write("archive/DEMO-1.20261019153200.json", journalTicketFile("DEMO-1", "done", "", "2026-10-19T15:31:40Z", ""))
	e.remove("DEMO-1.json")
	e.remove("nt-tab-order.json")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("archived, removed, released",
		`{"at":"2026-10-19T15:32:00Z","kind":"ticket","key":"DEMO-1","to":"archived"}`,
		`{"at":"2026-10-19T15:32:00Z","kind":"ticket","key":"nt-tab-order","to":"removed"}`,
		`{"at":"2026-10-19T15:32:00Z","kind":"lock","key":"DEMO-1","to":"released"}`)
}

// lockFiles writes the dev lock, the lock's fields given as ticket, since and expires (and granted
// when a fourth is "granted"), "" removing it; and the queue, each waiter ticket@since, polled at the
// clock's time, none removing it, as the ticket CLI deletes an empty one.
func (e *journalEnv) lockFiles(lock []string, waiters ...string) {
	e.t.Helper()
	switch {
	case len(lock) == 0:
		_ = os.Remove(filepath.Join(e.tickets, "dev.lock"))
	default:
		granted := ""
		if len(lock) == 4 {
			granted = `,"granted":true`
		}
		e.write("dev.lock", fmt.Sprintf(`{"ticket":%q,"reason":"QA","since":%q,"expires":%q%s}`, lock[0], lock[1], lock[2], granted))
	}
	if len(waiters) == 0 {
		_ = os.Remove(filepath.Join(e.tickets, "dev.queue"))
		return
	}
	var entries []string
	for _, w := range waiters {
		key, since, _ := strings.Cut(w, "@")
		entries = append(entries, fmt.Sprintf(`{"ticket":%q,"reason":"","since":%q,"seen":%q}`, key, since, timex.RFC3339(e.clock.Now())))
	}
	e.write("dev.queue", "["+strings.Join(entries, ",")+"]")
}

// The dev lock and its queue: a ticket joining it at its place, the lock released and handed to the
// first waiter, who takes it up, a move, a ticket taken out, a lock handed over and taken up between
// two looks, and a revoke, which reads as a release and the holder joining again; the lock passing
// on after it ran out, and the revoke route's own line.
func TestJournalRecordsTheLockQueue(t *testing.T) {
	e := journalSetup(t)
	for _, key := range []string{"DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4"} {
		e.write(key+".json", journalTicketFile(key, "implementing", "", "2026-10-19T13:00:00Z", ""))
	}
	e.lockFiles([]string{"DEMO-1", "2026-10-19T13:50:00Z", "2026-10-19T15:20:00Z"}, "DEMO-2@2026-10-19T13:55:00Z")
	e.scan()
	e.fresh()

	e.lockFiles([]string{"DEMO-1", "2026-10-19T13:50:00Z", "2026-10-19T15:20:00Z"}, "DEMO-2@2026-10-19T13:55:00Z",
		"DEMO-3@2026-10-19T14:00:10Z", "DEMO-4@2026-10-19T14:00:20Z")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("two tickets join the queue, at their places",
		`{"at":"2026-10-19T14:00:10Z","kind":"queue","key":"DEMO-3","to":"joined","pos":2}`,
		`{"at":"2026-10-19T14:00:20Z","kind":"queue","key":"DEMO-4","to":"joined","pos":3}`)

	e.lockFiles([]string{"DEMO-2", "2026-10-19T14:00:40Z", "2026-10-19T14:05:40Z", "granted"}, "DEMO-3@2026-10-19T14:00:10Z", "DEMO-4@2026-10-19T14:00:20Z")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("DEMO-1 releases the lock, handed straight to DEMO-2, the first waiter",
		`{"at":"2026-10-19T14:00:40Z","kind":"lock","key":"DEMO-1","to":"released"}`,
		`{"at":"2026-10-19T14:00:40Z","kind":"lock","key":"DEMO-2","to":"granted"}`)

	e.lockFiles([]string{"DEMO-2", "2026-10-19T14:00:40Z", "2026-10-19T15:31:00Z"}, "DEMO-4@2026-10-19T14:00:20Z", "DEMO-3@2026-10-19T14:00:10Z")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("DEMO-2's session takes it up, and DEMO-4 is moved to the front",
		`{"at":"2026-10-19T14:01:30Z","kind":"lock","key":"DEMO-2","to":"taken"}`,
		`{"at":"2026-10-19T14:01:30Z","kind":"queue","key":"DEMO-4","to":"moved","pos":1}`)

	e.lockFiles([]string{"DEMO-2", "2026-10-19T14:00:40Z", "2026-10-19T15:31:00Z"}, "DEMO-4@2026-10-19T14:00:20Z")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("DEMO-3 taken out of the queue", `{"at":"2026-10-19T14:02:00Z","kind":"queue","key":"DEMO-3","to":"removed"}`)

	e.lockFiles([]string{"DEMO-4", "2026-10-19T14:02:10Z", "2026-10-19T15:32:10Z"})
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("handed to DEMO-4 and taken up between two looks: it got its turn, no removal",
		`{"at":"2026-10-19T14:02:10Z","kind":"lock","key":"DEMO-2","to":"released"}`,
		`{"at":"2026-10-19T14:02:10Z","kind":"lock","key":"DEMO-4","to":"taken"}`)

	e.lockFiles(nil, "DEMO-4@2026-10-19T14:02:50Z")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("a revoke with nobody waiting: the lock goes free and its holder queues again",
		`{"at":"2026-10-19T14:03:00Z","kind":"lock","key":"DEMO-4","to":"released"}`,
		`{"at":"2026-10-19T14:02:50Z","kind":"queue","key":"DEMO-4","to":"joined","pos":1}`)

	e.lockFiles([]string{"DEMO-1", "2026-10-19T14:03:10Z", "2026-10-19T14:03:20Z", "granted"})
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("DEMO-1 was handed the lock, which ran out before it took it up, and DEMO-4 left the queue",
		`{"at":"2026-10-19T14:03:10Z","kind":"lock","key":"DEMO-1","to":"granted"}`,
		`{"at":"2026-10-19T14:03:20Z","kind":"lock","key":"DEMO-1","to":"expired"}`,
		`{"at":"2026-10-19T14:03:30Z","kind":"queue","key":"DEMO-4","to":"removed"}`)
	e.lockFiles([]string{"DEMO-3", "2026-10-19T14:03:40Z", "2026-10-19T14:08:40Z", "granted"})
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("the lapsed hand-over passes on",
		`{"at":"2026-10-19T14:03:40Z","kind":"lock","key":"DEMO-1","to":"lapsed"}`,
		`{"at":"2026-10-19T14:03:40Z","kind":"lock","key":"DEMO-3","to":"granted"}`)

	if err := journalpkg.JournalAppend(e.j.dir, journalpkg.JournalLine{At: "2026-10-19T14:04:05Z", Kind: journalpkg.JournalKindLock, Key: journalpkg.JournalStr("DEMO-3"), To: ticketspkg.JournalRevoked}); err != nil {
		t.Fatal(err)
	}
	e.expect("the revoke route's line", `{"at":"2026-10-19T14:04:05Z","kind":"lock","key":"DEMO-3","to":"revoked"}`)

	// A state saved before the watcher followed the queue starts following it without a line.
	data, err := os.ReadFile(filepath.Join(e.j.dir, journalpkg.JournalState))
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.j.dir, journalpkg.JournalState), strings.Replace(string(data), `"queue": []`, `"queue": null`, 1))
	e.lockFiles(nil, "DEMO-1@2026-10-19T14:04:00Z")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("an old state", `{"at":"2026-10-19T14:04:30Z","kind":"lock","key":"DEMO-3","to":"released"}`)
}

// A hand-over its session did not take up in time lapses: the next ticket command passes the lock on,
// or lets it go free, and the ticket goes to the back of the queue, passed over, while its Claude
// session lives (in its space here), or out of it. Each lapse has its lock line, after the expiry if
// the watcher had not seen it yet; a hand-over let go before it ran out is released.
func TestJournalRecordsALapsedHandOver(t *testing.T) {
	e := journalSetup(t)
	for _, key := range []string{"DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4"} {
		e.write(key+".json", journalTicketFile(key, "implementing", "", "2026-10-19T13:00:00Z", ""))
	}
	sessionIn := func(key string) ledger.ClaudeProc {
		return ledger.ClaudeProc{PID: 4242, SessionID: "f1f1f1f1-0000-4000-8000-0000000000" + key[len(key)-2:], CWD: filepath.Join(e.root, "ws", key), Kind: "interactive"}
	}
	e.procs = []ledger.ClaudeProc{sessionIn("DEMO-2")}
	queue := func(entries ...string) { e.write("dev.queue", "["+strings.Join(entries, ",")+"]") }
	passed := func(key, at string) string {
		return fmt.Sprintf(`{"ticket":%q,"reason":"","since":%q,"seen":"2026-10-19T13:50:00Z","ended":%q,"passed":%q}`, key, at, at, at)
	}
	e.lockFiles([]string{"DEMO-2", "2026-10-19T13:59:50Z", "2026-10-19T14:00:40Z", "granted"})
	queue(`{"ticket":"DEMO-3","reason":"","since":"2026-10-19T13:58:00Z","seen":"2026-10-19T14:00:00Z"}`)
	e.scan()
	e.fresh()

	e.clock.Advance(2 * journalpkg.JournalEvery)
	e.lockFiles([]string{"DEMO-3", "2026-10-19T14:00:50Z", "2026-10-19T14:01:20Z", "granted"})
	queue(passed("DEMO-2", "2026-10-19T14:00:50Z"))
	e.scan()
	e.expect("DEMO-2's hand-over ran out and passed on to DEMO-3; DEMO-2, its session alive, goes to the back, passed over",
		`{"at":"2026-10-19T14:00:40Z","kind":"lock","key":"DEMO-2","to":"expired"}`,
		`{"at":"2026-10-19T14:00:50Z","kind":"lock","key":"DEMO-2","to":"lapsed"}`,
		`{"at":"2026-10-19T14:00:50Z","kind":"lock","key":"DEMO-3","to":"granted"}`,
		`{"at":"2026-10-19T14:00:50Z","kind":"queue","key":"DEMO-2","to":"passed","pos":1}`)

	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("DEMO-3's hand-over runs out, seen", `{"at":"2026-10-19T14:01:20Z","kind":"lock","key":"DEMO-3","to":"expired"}`)
	e.clock.Advance(journalpkg.JournalEvery)
	e.lockFiles([]string{"DEMO-4", "2026-10-19T14:01:40Z", "2026-10-19T15:31:40Z"})
	queue(passed("DEMO-2", "2026-10-19T14:00:50Z"))
	e.scan()
	e.expect("DEMO-4 takes the lock over; DEMO-3 with no session left is out of the queue",
		`{"at":"2026-10-19T14:01:40Z","kind":"lock","key":"DEMO-3","to":"lapsed"}`,
		`{"at":"2026-10-19T14:01:40Z","kind":"lock","key":"DEMO-4","to":"taken"}`)

	e.clock.Advance(journalpkg.JournalEvery)
	e.lockFiles([]string{"DEMO-1", "2026-10-19T14:02:10Z", "2026-10-19T14:07:10Z", "granted"})
	queue(passed("DEMO-2", "2026-10-19T14:00:50Z"))
	e.scan()
	e.fresh()
	e.clock.Advance(journalpkg.JournalEvery)
	e.lockFiles([]string{"DEMO-3", "2026-10-19T14:02:40Z", "2026-10-19T14:03:10Z", "granted"})
	queue(passed("DEMO-2", "2026-10-19T14:00:50Z"))
	e.scan()
	e.expect("DEMO-1's session lets its hand-over go before it ran out",
		`{"at":"2026-10-19T14:02:40Z","kind":"lock","key":"DEMO-1","to":"released"}`,
		`{"at":"2026-10-19T14:02:40Z","kind":"lock","key":"DEMO-3","to":"granted"}`)

	e.procs = append(e.procs, sessionIn("DEMO-3"))
	e.clock.Advance(journalpkg.JournalEvery)
	if err := os.Remove(filepath.Join(e.tickets, "dev.lock")); err != nil {
		t.Fatal(err)
	}
	queue(passed("DEMO-2", "2026-10-19T14:00:50Z"), passed("DEMO-3", "2026-10-19T14:03:20Z"))
	e.scan()
	e.expect("DEMO-3's hand-over lapses with every waiter passed over: the lock goes free, DEMO-3 to the back",
		`{"at":"2026-10-19T14:03:10Z","kind":"lock","key":"DEMO-3","to":"expired"}`,
		`{"at":"2026-10-19T14:03:30Z","kind":"lock","key":"DEMO-3","to":"lapsed"}`,
		`{"at":"2026-10-19T14:03:20Z","kind":"queue","key":"DEMO-3","to":"passed","pos":2}`)
}

// A look that loses most tickets at once, none archived, is ignored until the next agrees; one that
// cannot read the ledger is ignored too.
func TestJournalGuardsAgainstALostLedger(t *testing.T) {
	e := journalSetup(t)
	for _, key := range []string{"DEMO-1", "DEMO-2", "DEMO-3", "DEMO-4"} {
		e.write(key+".json", journalTicketFile(key, "implementing", "", "2026-10-19T13:00:00Z", ""))
	}
	e.scan()
	e.fresh()
	for _, key := range []string{"DEMO-2", "DEMO-3", "DEMO-4"} {
		e.remove(key + ".json")
	}
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("the first look losing three of four")
	for _, key := range []string{"DEMO-2", "DEMO-3", "DEMO-4"} {
		e.write(key+".json", journalTicketFile(key, "implementing", "", "2026-10-19T13:00:00Z", ""))
	}
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("they came back")
	for _, key := range []string{"DEMO-2", "DEMO-3", "DEMO-4"} {
		e.remove(key + ".json")
	}
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("losing them again, the first time")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("the next look agrees",
		`{"at":"2026-10-19T14:02:00Z","kind":"ticket","key":"DEMO-2","to":"removed"}`,
		`{"at":"2026-10-19T14:02:00Z","kind":"ticket","key":"DEMO-3","to":"removed"}`,
		`{"at":"2026-10-19T14:02:00Z","kind":"ticket","key":"DEMO-4","to":"removed"}`)
}

// A tickets dir that does not exist is an empty ledger while the journal has seen no ticket, as on a
// fresh install: its looks go on from the baseline and warn of nothing. Once the journal has seen a
// ticket, a tickets dir gone is a ledger it cannot read, as is one it may not read: it warns of it,
// once, and takes no look.
func TestJournalTakesAMissingLedgerForAnEmptyOne(t *testing.T) {
	logs := testkit.CaptureSlog(t)
	const warning = "journal: cannot read the ticket ledger"
	e := journalSetup(t)
	if err := os.Remove(e.tickets); err != nil {
		t.Fatal(err)
	}
	e.scan()
	e.expect("the first look of a fresh install", `{"at":"2026-10-19T14:00:00Z","kind":"baseline"}`)
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("the next look")
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "research", "", "2026-10-19T14:00:40Z", ""))
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("the ledger's first ticket",
		`{"at":"2026-10-19T14:01:00Z","kind":"ticket","key":"DEMO-1","to":"added"}`,
		`{"at":"2026-10-19T14:00:40Z","kind":"status","key":"DEMO-1","from":"","to":"research"}`)
	if strings.Contains(logs.String(), warning) {
		t.Errorf("a ledger not made yet was warned of:\n%s", logs.String())
	}

	if err := os.RemoveAll(e.tickets); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		e.clock.Advance(journalpkg.JournalEvery)
		e.scan()
	}
	e.expect("two looks at a ledger gone")
	if n := strings.Count(logs.String(), warning); n != 1 {
		t.Errorf("a ledger gone was warned of %d times, want once:\n%s", n, logs.String())
	}
	if data, _ := os.ReadFile(filepath.Join(e.j.dir, journalpkg.JournalState)); !strings.Contains(string(data), `"saved": "2026-10-19T14:01:00Z"`) {
		t.Errorf("a look at a ledger gone was taken: %s", data)
	}

	if os.Geteuid() == 0 {
		return // root reads any folder
	}
	f := journalSetup(t)
	if err := os.Chmod(f.tickets, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(f.tickets, 0o755) })
	before := strings.Count(logs.String(), warning)
	f.scan()
	if n := strings.Count(logs.String(), warning) - before; n != 1 || len(f.all()) != 0 {
		t.Errorf("a ledger it may not read: warned %d times, lines %q", n, f.all())
	}
	if _, err := os.Stat(filepath.Join(f.j.dir, journalpkg.JournalState)); err == nil {
		t.Error("a look at a ledger it may not read was taken")
	}
}

// Lines go to the file of their UTC month, and every file is kept.
func TestJournalFilesLinesByMonthAndKeepsThemAll(t *testing.T) {
	e := journalSetup(t)
	old := filepath.Join(e.j.dir, "2025-01.jsonl")
	testkit.WriteFile(t, old, `{"at":"2025-01-02T10:00:00Z","kind":"baseline"}`+"\n")
	e.clock.Advance(12*24*time.Hour + 10*time.Hour - 10*time.Second)
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "implementing", "", "2026-10-31T23:00:00Z", ""))
	e.scan()
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "verifying", "", "2026-11-01T00:00:05Z", ""))
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	for file, want := range map[string]string{
		"2025-01.jsonl": `{"at":"2025-01-02T10:00:00Z","kind":"baseline"}` + "\n",
		"2026-10.jsonl": `{"at":"2026-10-31T23:59:50Z","kind":"baseline"}` + "\n",
		"2026-11.jsonl": `{"at":"2026-11-01T00:00:05Z","kind":"status","key":"DEMO-1","from":"implementing","to":"verifying"}` + "\n",
	} {
		if data, err := os.ReadFile(filepath.Join(e.j.dir, file)); err != nil || string(data) != want {
			t.Errorf("%s: %q, %v", file, data, err)
		}
	}
}

// journalReview writes a review as the review routes keep it, in the config dir's reviews/.
func journalReview(t *testing.T, e *journalEnv, ws string, rounds ...reviewpkg.ReviewRound) {
	t.Helper()
	data, err := json.Marshal(reviewpkg.Review{Workspace: ws, Round: len(rounds) + 1, Comments: []reviewpkg.ReviewComment{}, Rounds: rounds, Edited: []string{}})
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(ws))
	testkit.WriteFile(t, filepath.Join(e.root, "cfg", "reviews", hex.EncodeToString(sum[:])+".json"), string(data))
}

// Each round of a review is a line, sent or approved, at the time it was submitted; those there on
// the first look are not.
func TestJournalRecordsReviewRounds(t *testing.T) {
	e := journalSetup(t)
	space, other := filepath.Join(e.root, "ws", "DEMO-7"), filepath.Join(e.root, "proj")
	journalReview(t, e, space, reviewpkg.ReviewRound{N: 1, Verdict: journalpkg.VerdictChanges, Submitted: journalT0.Add(-time.Hour)})
	e.scan()
	e.fresh()
	journalReview(t, e, space, reviewpkg.ReviewRound{N: 1, Verdict: journalpkg.VerdictChanges, Submitted: journalT0.Add(-time.Hour)},
		reviewpkg.ReviewRound{N: 2, Verdict: journalpkg.VerdictChanges, Submitted: journalT0.Add(10 * time.Second)},
		reviewpkg.ReviewRound{N: 3, Verdict: journalpkg.VerdictApproved, Submitted: journalT0.Add(20 * time.Second)})
	journalReview(t, e, other, reviewpkg.ReviewRound{N: 1, Verdict: journalpkg.VerdictChanges, Submitted: journalT0.Add(5 * time.Second)})
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("rounds sent and approved",
		`{"at":"2026-10-19T14:00:05Z","kind":"review","key":"","to":"sent","round":1,"path":"`+other+`"}`,
		`{"at":"2026-10-19T14:00:10Z","kind":"review","key":"DEMO-7","to":"sent","round":2,"path":"`+space+`"}`,
		`{"at":"2026-10-19T14:00:20Z","kind":"review","key":"DEMO-7","to":"approved","round":3,"path":"`+space+`"}`)
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("the same rounds again")
}

// Claude processes and Workbench's terminals running something else are lines as they start and
// end; a source that cannot be read keeps what was seen of it.
func TestJournalRecordsSessions(t *testing.T) {
	e := journalSetup(t)
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "implementing", "", "2026-10-19T13:00:00Z", ""))
	e.write("sessions/11111111-1111-4111-8111-111111111111", "DEMO-1\n")
	registered := ledger.ClaudeProc{PID: 100, SessionID: "11111111-1111-4111-8111-111111111111", CWD: "/Users/me/src/web", ProcStart: "Mon Oct 19 13:00:00 2026",
		Kind: "interactive", Name: "web-claude"}
	e.procs = []ledger.ClaudeProc{registered}
	e.scan()
	e.fresh()

	inSpace := ledger.ClaudeProc{PID: 200, SessionID: "22222222-2222-4222-8222-222222222222", CWD: filepath.Join(e.root, "ws", "DEMO-1", "api"),
		ProcStart: "Mon  Oct 19 14:00:20 2026", Kind: "interactive", Tmux: "DEMO-1-2:@1.%3"}
	e.procs = []ledger.ClaudeProc{registered, inSpace}
	e.panes = []board.TmuxPane{
		{Session: "DEMO-1-2", PaneID: "%3", Kind: "claude", Ticket: "DEMO-1", PanePID: 199, Created: journalT0.Unix() + 15},
		{Session: "work", PaneID: "%4", CWD: "/Users/me/src/api", PanePID: 300, Created: journalT0.Unix() + 21, Active: true},
		{Session: "cx", PaneID: "%5", Kind: "codex", Workspace: filepath.Join(e.root, "ws", "DEMO-1"), CWD: filepath.Join(e.root, "ws", "DEMO-1"), PanePID: 301, Created: journalT0.Unix() + 22},
	}
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("sessions started",
		`{"at":"2026-10-19T14:00:20Z","kind":"session","key":"DEMO-1","to":"started","agent":"claude","id":"22222222-2222-4222-8222-222222222222","name":"DEMO-1-2","cwd":"`+inSpace.CWD+`"}`,
		`{"at":"2026-10-19T14:00:22Z","kind":"session","key":"DEMO-1","to":"started","agent":"codex","name":"cx","cwd":"`+filepath.Join(e.root, "ws", "DEMO-1")+`"}`,
		`{"at":"2026-10-19T14:00:21Z","kind":"session","key":"","to":"started","agent":"shell","name":"work","cwd":"/Users/me/src/api"}`)

	e.procs = []ledger.ClaudeProc{inSpace}
	e.panesErr = errors.New("tmux list-panes: exit status 1")
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("a process ended, tmux failing",
		`{"at":"2026-10-19T14:01:00Z","kind":"session","key":"DEMO-1","to":"ended","agent":"claude","id":"11111111-1111-4111-8111-111111111111","name":"web-claude","cwd":"/Users/me/src/web"}`)

	e.procsOK, e.panesErr, e.panes = false, nil, e.panes[:2]
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("a terminal ended, the registry unreadable",
		`{"at":"2026-10-19T14:01:30Z","kind":"session","key":"DEMO-1","to":"ended","agent":"codex","name":"cx","cwd":"`+filepath.Join(e.root, "ws", "DEMO-1")+`"}`)
}

// The routes start the watcher where the terminals are and the config has a file; it looks at once
// and stops with Workbench.
func TestJournalWatcherStartsWithTheRoutes(t *testing.T) {
	saved := journalpkg.JournalWatch
	journalpkg.JournalWatch = true
	t.Cleanup(func() { journalpkg.JournalWatch = saved })
	for _, tc := range []struct {
		listen string
		file   bool
		want   bool
	}{{"127.0.0.1:7878", true, true}, {"127.0.0.1:7878", false, false}, {"0.0.0.0:7878", true, false}} {
		root := t.TempDir()
		cfg := &configpkg.Config{Listen: tc.listen, TicketsDir: filepath.Join(root, "tickets"), SpacesDir: filepath.Join(root, "ws"),
			ClaudeSessionsDir: filepath.Join(root, "claude", "sessions"), TmuxSocket: "cbt-journal-" + textx.RandomHex(4)}
		if tc.file {
			cfg.Path = filepath.Join(root, "cfg", "config.json")
		}
		testkit.WriteFile(t, filepath.Join(cfg.TicketsDir, "DEMO-1.json"), journalTicketFile("DEMO-1", "implementing", "", "2026-10-19T13:00:00Z", ""))
		s := server.ServerWith(cfg)
		startJournal(s)
		s.StopFeatures(time.Now().Add(10 * time.Second))
		_, err := os.Stat(filepath.Join(root, "cfg", journalpkg.JournalDirName, journalpkg.JournalState))
		if (err == nil) != tc.want {
			t.Errorf("listen %s, config file %v: state %v", tc.listen, tc.file, err)
		}
	}
}

// Without a dev env the watcher follows no lock, queue or deploy: their files and the deploys of the
// ledger make no line, and the state keeps none of them.
func TestJournalWithoutADevEnv(t *testing.T) {
	root := t.TempDir()
	cfg := &configpkg.Config{DevEnv: &configpkg.DevEnvConfig{}, TicketCLI: filepath.Join(root, "bin", "tix"), Listen: "127.0.0.1:7878",
		Path: filepath.Join(root, "cfg", "config.json"), TicketsDir: filepath.Join(root, "tickets"), SpacesDir: filepath.Join(root, "ws"),
		ClaudeSessionsDir: filepath.Join(root, "claude", "sessions"), TmuxSocket: "cbt-journal-" + textx.RandomHex(4)}
	e := &journalEnv{t: t, j: journalNew(server.ServerWith(cfg)), root: root, tickets: cfg.TicketsDir, clock: &testkit.InboxClock{T: journalT0}, procsOK: true}
	e.j.now = e.clock.Now
	e.j.procs = func(context.Context, time.Time) ([]ledger.ClaudeProc, bool) { return nil, true }
	e.j.panes = func(context.Context, string) ([]board.TmuxPane, error) { return nil, nil }
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "implementing", "", "2026-10-19T13:00:00Z", ""))
	e.scan()
	e.fresh()
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", "implementing", "", "2026-10-19T13:00:00Z", `, "deploy": {"dev": {"apps": ["api"], "at": "2026-10-19T14:00:10Z"}}`))
	e.write("dev.lock", `{"ticket": "DEMO-1", "reason": "QA", "since": "2026-10-19T14:00:15Z", "expires": "2026-10-19T15:30:00Z"}`)
	e.write("dev.queue", `[{"ticket":"DEMO-2","reason":"","since":"2026-10-19T14:00:16Z","seen":"2026-10-19T14:00:20Z"}]`)
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.expect("a lock taken, a waiter and a deploy")
	var st journalpkg.JournalStateFile
	if err := json.Unmarshal([]byte(testkit.ReadText(t, filepath.Join(e.j.dir, journalpkg.JournalState))), &st); err != nil || st.Lock != nil || st.Queue != nil || st.Tickets["DEMO-1"].DeployAt != "" {
		t.Errorf("state %+v: %v", st, err)
	}
}
