//go:build darwin || linux

package tickets

import (
	"encoding/json"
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

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// ConfigWalks finds only the walkthrough files of the workspace asked about: the records whose
// directory is its space, never the auto walkthrough's state, and its project's entries of the list.
func TestConfigWalks(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	cfg := &configpkg.Config{Path: filepath.Join(dir, "config.json")}
	space := "/spaces/PROJ-1"
	testkit.WriteFile(t, filepath.Join(dir, "walkthroughs", "proj-1.json"), `{"path": "/spaces/PROJ-1"}`)
	testkit.WriteFile(t, filepath.Join(dir, "walkthroughs", "proj-1", "c-a.json"), `{"path": "/spaces/PROJ-1"}`)
	testkit.WriteFile(t, filepath.Join(dir, "walkthroughs", "proj-12.json"), `{"path": "/spaces/PROJ-12"}`)
	testkit.WriteFile(t, filepath.Join(dir, "walkthroughs", walkthrough.WalkAutoFile), `{"path": "/spaces/PROJ-1"}`)
	testkit.WriteFile(t, filepath.Join(dir, "tours", "a.json"), `{"project": "proj-1", "encoded": "x"}`)
	testkit.WriteFile(t, filepath.Join(dir, "tours", "b.json"), `{"project": "proj-12", "encoded": "x"}`)
	got := ConfigWalks(cfg, space, "proj-1")
	want := []string{filepath.Join(dir, "tours", "a.json"), filepath.Join(dir, "walkthroughs", "proj-1.json"), filepath.Join(dir, "walkthroughs", "proj-1", "c-a.json")}
	if !slices.Equal(got, want) {
		t.Errorf("configWalks = %v\nwant %v", got, want)
	}
	if got := ConfigWalks(&configpkg.Config{}, space, "proj-1"); got != nil {
		t.Errorf("without a config file: %v", got)
	}
}

// RegisteredTo reads the ledger's registrations by their first line, the key exactly.
func TestRegisteredTo(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	testkit.WriteFile(t, filepath.Join(dir, "sessions", "a"), "PROJ-1\n")
	testkit.WriteFile(t, filepath.Join(dir, "sessions", "b"), "PROJ-12\n")
	testkit.WriteFile(t, filepath.Join(dir, "sessions", "c"), "PROJ-1")
	if err := os.Mkdir(filepath.Join(dir, "sessions", "d"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := RegisteredTo(dir, "PROJ-1"); !slices.Equal(got, []string{"a", "c"}) {
		t.Errorf("registeredTo = %v", got)
	}
	if got := RegisteredTo(filepath.Join(dir, "none"), "PROJ-1"); got != nil {
		t.Errorf("without sessions/: %v", got)
	}
}

// A claude on the ticket outside Workbench's terminals is listed, and never ended: Clean Up says so
// and leaves it running, and the Board's Clean up leaves the ticket alone, as it did before.
func TestCleanNeverEndsAClaudeOutside(t *testing.T) {
	t.Parallel()
	x := NewEndEnv(t)
	pid, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, x.Srv.Cfg.ClaudeSessionsDir, pid, ledger.ClaudeProc{PID: pid, SessionID: "0e0b1d0a-0000-4000-8000-000000000042", ProcStart: start,
		Kind: "interactive", Status: terminal.ClaudeIdle, Name: "PROJ-1", CWD: x.Space("PROJ-1")})
	want := tickettool.Belonging{Kind: endOutside, What: "a claude outside its terminals", Why: "Workbench never ends it: end it where it runs",
		Names: []string{fmt.Sprintf("claude (pid %d) works on PROJ-1 outside Workbench, in ~/ws/PROJ-1", pid)}}

	if l := TicketEnvCleanup(x.TicketEnv, t, map[string]any{"keys": []any{"PROJ-1"}})[0]; l.OK || !strings.Contains(l.Reason, fmt.Sprintf("claude (pid %d) works on PROJ-1", pid)) {
		t.Errorf("the Board's Clean up = %+v", l)
	}
	preview := testkit.Decode[CleanPreview](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
	if i := slices.IndexFunc(preview.Belongings, func(b tickettool.Belonging) bool { return b.Kind == endOutside }); i < 0 || !reflect.DeepEqual(preview.Belongings[i], want) {
		t.Errorf("preview = %+v", preview.Belongings)
	}
	res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if i := slices.IndexFunc(res.Ended, func(b tickettool.Belonging) bool { return b.Kind == endOutside }); !res.OK || i < 0 || !reflect.DeepEqual(res.Ended[i], want) {
		t.Errorf("clean = %+v", res)
	}
	if err := syscall.Kill(pid, 0); err != nil {
		t.Errorf("the claude outside was ended: %v", err)
	}
}

// A review's count words what it holds as one thing, its comments then its rounds, with no comma that
// would break a list of what went.
func TestReviewCountWhat(t *testing.T) {
	t.Parallel()
	for c, want := range map[review.ReviewCount]string{
		{Comments: 3, Drafts: 1, Rounds: 2, Queued: 1}: "a review of 3 comments (1 draft) and 2 rounds (1 queued)",
		{Comments: 1}: "a review of 1 comment",
		{Rounds: 2}:   "a review of 2 rounds",
	} {
		if got := c.What(); got != want {
			t.Errorf("%+v: %q, want %q", c, got, want)
		}
	}
}

// lockCalls are the ticket tool's calls that changed the dev env's lock or its queue.
func lockCalls(t *testing.T, log string) []string {
	return slices.DeleteFunc(testkit.Joined(testkit.Invocations(t, log)), func(c string) bool { return !strings.HasPrefix(c, "lock ") && !strings.HasPrefix(c, "queue ") })
}

// A claude on the ticket in a terminal that is none of its own, outside its space and not tagged with
// it, is listed where it works, as the Board's Clean up words it, and keeps the dev env lock it may
// still use: Clean Up gives the lock up under it neither without End sessions nor with it, which
// leaves that terminal alone.
func TestCleanKeepsTheLockOfAClaudeInAnotherTerminal(t *testing.T) {
	t.Parallel()
	x := NewEndEnv(t)
	x.DevLock(t, "PROJ-1", "PROJ-2")
	if err := x.Tc.NewSession(terminal.NewSessionCmd{Name: "notes-sh", Dir: x.Root, Cols: 80, Rows: 24, Argv: testkit.Sleeper}); err != nil {
		t.Fatal(err)
	}
	pid := terminal.PanePID(t, x.Tc, "notes-sh")
	ledger.WriteProc(t, x.Srv.Cfg.ClaudeSessionsDir, pid, ledger.ClaudeProc{PID: pid, SessionID: "0e0b1d0a-0000-4000-8000-000000000042", ProcStart: testkit.ProcStartOf(t, pid),
		Kind: "interactive", Status: terminal.ClaudeBusy, Name: "PROJ-1", CWD: x.Root})
	where := fmt.Sprintf("claude (pid %d) works on PROJ-1 in notes-sh, in %s", pid, x.O.Tilde(x.Root))
	keeps := tickettool.Belonging{Kind: EndDevEnv, What: "its hold on the dev lock", Why: "a claude on PROJ-1 outside its terminals runs on and may still use dev"}

	if l := TicketEnvCleanup(x.TicketEnv, t, map[string]any{"keys": []any{"PROJ-1"}, "dryRun": true})[0]; l.OK || l.Reason != where {
		t.Errorf("the Board's Clean up = %+v", l)
	}
	preview := testkit.Decode[CleanPreview](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
	if b, _ := tickettool.EndOf(preview.Belongings, endOutside); b.Goes || !slices.Equal(b.Names, []string{where}) {
		t.Errorf("the preview's claude elsewhere = %+v", b)
	}
	if b, _ := tickettool.EndOf(preview.Belongings, EndDevEnv); !reflect.DeepEqual(b, keeps) {
		t.Errorf("the preview's dev env = %+v\nwant %+v", b, keeps)
	}
	for _, end := range []bool{false, true} {
		res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": end}))
		if b, _ := tickettool.EndOf(res.Ended, EndDevEnv); !res.OK || !reflect.DeepEqual(b, keeps) {
			t.Errorf("End sessions %v: clean = %+v", end, res)
		}
	}
	if calls := lockCalls(t, x.CLILog); len(calls) > 0 {
		t.Errorf("the lock went under the claude of PROJ-1 in notes-sh: %q", calls)
	}
	if names := x.SessionNames(t); !slices.Equal(names, []string{"notes-sh"}) {
		t.Errorf("sessions left: %v", names)
	}
}

// A claude on the ticket outside Workbench keeps the dev env lock it may still use, End sessions or
// not, though nothing of the ticket in Workbench is live.
func TestCleanKeepsTheLockOfAClaudeOutside(t *testing.T) {
	t.Parallel()
	x := NewEndEnv(t)
	x.DevLock(t, "PROJ-1", "PROJ-2")
	pid, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, x.Srv.Cfg.ClaudeSessionsDir, pid, ledger.ClaudeProc{PID: pid, SessionID: "0e0b1d0a-0000-4000-8000-000000000043", ProcStart: start,
		Kind: "interactive", Status: terminal.ClaudeBusy, Name: "PROJ-1", CWD: x.Space("PROJ-1")})
	for _, end := range []bool{false, true} {
		res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": end}))
		if b, _ := tickettool.EndOf(res.Ended, EndDevEnv); !res.OK || b.Goes || b.Why != "a claude on PROJ-1 outside its terminals runs on and may still use dev" {
			t.Errorf("End sessions %v: clean = %+v", end, res)
		}
	}
	if calls := lockCalls(t, x.CLILog); len(calls) > 0 {
		t.Errorf("the lock went under the claude of PROJ-1 outside Workbench: %q", calls)
	}
}

// A terminal working in the ticket's space but not tagged with it is among the terminals Clean Up
// lists and ends with End sessions, as Back to To Do's are, named as working in its space; without End
// sessions it runs on, and so does the dev env lock it may still use.
func TestCleanEndsATerminalWorkingInTheSpace(t *testing.T) {
	t.Parallel()
	for _, end := range []bool{false, true} {
		x := NewEndEnv(t)
		x.DevLock(t, "PROJ-1", "PROJ-2")
		if err := x.Tc.NewSession(terminal.NewSessionCmd{Name: "notes-sh", Dir: filepath.Join(x.Space("PROJ-1"), "web"), Cols: 80, Rows: 24, Argv: testkit.Sleeper}); err != nil {
			t.Fatal(err)
		}
		preview := testkit.Decode[CleanPreview](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
		if b, _ := tickettool.EndOf(preview.Belongings, EndTerminals); !slices.Equal(preview.Sessions, []string{"notes-sh"}) ||
			!slices.Equal(b.Names, []string{"notes-sh (working in its space)"}) || !b.Busy {
			t.Errorf("preview: sessions %v, belongings %+v", preview.Sessions, preview.Belongings)
		}
		res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": end}))
		terms, _ := tickettool.EndOf(res.Ended, EndTerminals)
		dev, _ := tickettool.EndOf(res.Ended, EndDevEnv)
		if !res.OK || terms.Goes != end || dev.Goes != end || end != slices.Equal(res.Killed, []string{"notes-sh"}) {
			t.Errorf("End sessions %v: clean = %+v", end, res)
		}
		if revoked := slices.Equal(lockCalls(t, x.CLILog), []string{"lock revoke PROJ-1 --to none"}); revoked != end {
			t.Errorf("End sessions %v: lock calls %q", end, lockCalls(t, x.CLILog))
		}
		if running := slices.Contains(x.SessionNames(t), "notes-sh"); running == end {
			t.Errorf("End sessions %v: notes-sh runs on %v", end, running)
		}
	}
}

// Cleaning a ticket drops the board's marks of the terminals it ends alone: neither the mark of
// another ticket's terminal the board listed working in its space, nor those of its own terminals left
// running without End sessions.
func TestCleanDropsOnlyTheMarksOfTheTerminalsItEnds(t *testing.T) {
	t.Parallel()
	x := NewEndEnv(t)
	x.Terminal(t, x.Tc, "PROJ-1-sh-1", "PROJ-1", keys.SessionShell, testkit.TestShell(t)...)
	x.Terminal(t, x.Tc, "PROJ-2-sh-1", "PROJ-2", keys.SessionShell, testkit.TestShell(t)...)
	now := timex.RFC3339(time.Now())
	x.Sb.Mu.Lock()
	x.Sb.Load()
	x.Sb.Listed = map[string]terminal.SessionInfo{"tmux:PROJ-2-sh-1": {Name: "PROJ-2-sh-1", Cwd: filepath.Join(x.Space("PROJ-1"), "web")}}
	for _, id := range []string{"tmux:PROJ-1-sh-1", "tmux:PROJ-2-sh-1"} {
		x.Sb.Marks[id] = terminal.SessionEntry{SessionMark: terminal.SessionMark{State: terminal.SessionParked, At: now}}
	}
	x.Sb.Mu.Unlock()
	marks := func() []string {
		x.Sb.Mu.Lock()
		defer x.Sb.Mu.Unlock()
		return slices.Sorted(maps.Keys(x.Sb.Marks))
	}

	res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
	if b, _ := tickettool.EndOf(res.Ended, EndMarks); !res.OK || b.Goes || b.Why != EndKeptMarks || !slices.Equal(marks(), []string{"tmux:PROJ-1-sh-1", "tmux:PROJ-2-sh-1"}) {
		t.Errorf("without End sessions: marks %v, outcome %+v", marks(), res.Ended)
	}
	res = testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if b, _ := tickettool.EndOf(res.Ended, EndMarks); !res.OK || !b.Goes || !slices.Equal(b.Names, []string{"tmux:PROJ-1-sh-1"}) || !slices.Equal(marks(), []string{"tmux:PROJ-2-sh-1"}) {
		t.Errorf("with End sessions: marks %v, outcome %+v", marks(), res.Ended)
	}
	if names := x.SessionNames(t); !slices.Equal(names, []string{"PROJ-2-sh-1"}) {
		t.Errorf("sessions left: %v", names)
	}
}

// Back to To Do reads the dev env lock again once `clean --reset` went through, and gives up what the
// reset left of it, as when the lock stayed busy: the outcome says the lock went once its command did,
// and that it stayed, and why, when that failed too.
func TestTodoGivesUpTheLockTheResetLeft(t *testing.T) {
	t.Parallel()
	for _, refused := range []bool{false, true} {
		e := review.NewTodoEnv(t)
		terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) { c.DevEnv = &configpkg.DevEnvConfig{Name: "dev"} })
		script := strings.Replace(testkit.StandInTodo, `	printf '%s cleaned:\n%s\n' "$2" "$plan"`, `	printf '%s cleaned:\n%s\n' "$2" "$plan"
	echo "dev: the lock stayed busy, so run ticket unlock $2 and ticket queue remove $2"`, 1)
		script = strings.Replace(script, `*) echo "ticket: unknown command $1" >&2; exit 1 ;;`, `lock)
	if [ -e "$dir/.refuse-lock" ]; then echo 'ticket: the dev lock stayed busy' >&2; exit 1; fi
	rm -f "$dir/dev.lock"; echo "dev lock: revoked from $3; free" ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;`, 1)
		textx.WriteScript(t, e.Srv.Cfg.TicketCLI, script, "@DIR@", e.Tickets, "@LOG@", e.CLILog, "@SPACES@", e.Spaces)
		if refused {
			testkit.WriteFile(t, filepath.Join(e.Tickets, ".refuse-lock"), "")
		}
		e.Entry(t, "nt-retry", keys.StatusImplementing, `{}`)
		e.Space(t, "nt-retry")
		lock := filepath.Join(e.Tickets, "dev.lock")
		testkit.WriteFile(t, lock, fmt.Sprintf(`{"ticket": "nt-retry", "reason": "deploy + test", "since": %q, "expires": %q}`, timex.RFC3339(testkit.TodoNow), timex.RFC3339(testkit.TodoNow.Add(time.Hour))))

		rec := PostTodo(e.TicketEnv, t, map[string]any{"key": "nt-retry"})
		res := testkit.Decode[TodoResult](t, rec)
		dev, _ := tickettool.EndOf(res.Ended, EndDevEnv)
		_, err := os.Stat(lock)
		switch {
		case rec.Code != http.StatusOK || !res.OK:
			t.Fatalf("refused %v: %d %+v", refused, rec.Code, res)
		case !slices.Contains(testkit.Joined(testkit.Invocations(t, e.CLILog)), "lock revoke nt-retry --to none"):
			t.Errorf("refused %v: the lock the reset left was not given up: %q", refused, testkit.Joined(testkit.Invocations(t, e.CLILog)))
		case !refused && (err == nil || !reflect.DeepEqual(dev, tickettool.Belonging{Kind: EndDevEnv, What: "its hold on the dev lock", Goes: true, Note: "given up, the lock passing to the next waiter"})):
			t.Errorf("the lock: %v, outcome %+v", err, dev)
		case refused && (err != nil || dev.Goes || dev.Why != "ticket lock revoke nt-retry --to none failed: the dev lock stayed busy"):
			t.Errorf("the refused lock: %v, outcome %+v", err, dev)
		}
	}
}

// The clean step names a parked place in the queue as one, which it gives up as a waiter's, and a
// waiter's place as the line counts it, without the parked that the ticket tool leaves where they were
// in its queue.
func TestTicketEndParkedPlace(t *testing.T) {
	t.Parallel()
	x := NewEndEnv(t)
	now := timex.RFC3339(time.Now().UTC())
	testkit.WriteFile(t, filepath.Join(x.Tickets, "dev.lock"), fmt.Sprintf(`{"ticket": "PROJ-1", "reason": "deploy + test", "since": %q, "expires": %q}`,
		now, timex.RFC3339(time.Now().UTC().Add(time.Hour))))
	testkit.WriteFile(t, filepath.Join(x.Tickets, "dev.queue"), fmt.Sprintf(`[{"ticket": "PROJ-2", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q, "parked": %[1]q},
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
		e.devEnv, e.place = TicketOpsOf(x.Srv).devEnvOf("dev", key)
		if got := e.devEnvWhat(); got != want {
			t.Errorf("%s: %q, want %q", key, got, want)
		}
	}
}

// Clean Up gives up a parked place in the queue whatever runs on, as the ticket tool's clean, a plain
// one of a finished ticket too, takes it out: the preview says so, and once the tool took it out nothing
// else runs; a tool from before parking leaves it, and it goes as a waiter's place does.
func TestCleanGivesUpAParkedPlace(t *testing.T) {
	t.Parallel()
	for _, toolTakesIt := range []bool{true, false} {
		x := NewEndEnv(t)
		script := strings.Replace(testkit.ReadText(t, x.Srv.Cfg.TicketCLI), `	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`,
			`	[ ! -e "$dir/dev.queue.cleaned" ] || mv "$dir/dev.queue.cleaned" "$dir/dev.queue"
	printf '%s cleaned:\n  nothing to remove\n' "$2" ;;`, 1)
		textx.WriteScript(t, x.Srv.Cfg.TicketCLI, script)
		x.Terminal(t, x.Tc, "PROJ-1-sh-1", "PROJ-1", keys.SessionShell, testkit.Sleeper...)
		now := timex.RFC3339(time.Now().UTC())
		waiting := fmt.Sprintf(`{"ticket": "PROJ-2", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q}`, now)
		testkit.WriteFile(t, filepath.Join(x.Tickets, "dev.queue"), fmt.Sprintf(`[{"ticket": "PROJ-1", "reason": "deploy + test", "since": %[1]q, "seen": %[1]q, "parked": %[1]q}, %[2]s]`, now, waiting))
		if toolTakesIt {
			testkit.WriteFile(t, filepath.Join(x.Tickets, "dev.queue.cleaned"), "["+waiting+"]")
		}

		preview := testkit.Decode[CleanPreview](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "dryRun": true}))
		want := tickettool.Belonging{Kind: EndDevEnv, What: "its parked place in the dev lock's queue", Goes: true, Note: "clean gives it up"}
		if b, _ := tickettool.EndOf(preview.Belongings, EndDevEnv); !reflect.DeepEqual(b, want) {
			t.Errorf("tool takes it %v: the preview, with a terminal of PROJ-1 running: %+v", toolTakesIt, b)
		}
		res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1"}))
		calls := []string{"clean PROJ-1 --dry-run", "clean PROJ-1"}
		want.Note = "given up by clean"
		if !toolTakesIt {
			want.Note, calls = "given up, its wait ending", append(calls, "queue remove PROJ-1")
		}
		if b, _ := tickettool.EndOf(res.Ended, EndDevEnv); !res.OK || !reflect.DeepEqual(b, want) {
			t.Errorf("tool takes it %v: the outcome %+v", toolTakesIt, b)
		}
		if got := testkit.Joined(testkit.Invocations(t, x.CLILog)); !slices.Equal(got, calls) {
			t.Errorf("tool takes it %v: ticket calls %q, want %q", toolTakesIt, got, calls)
		}
	}
}

// Cleaning a ticket up forgets the permission modes its conversations were picked with: the one its
// killed terminal was on and the others its ledger keeps. Another ticket's stay.
func TestCleanForgetsTheTicketsModePicks(t *testing.T) {
	t.Parallel()
	x := NewEndEnv(t)
	const (
		terminalConv = "61616161-6161-4161-8161-616161616161" // PROJ-1's terminal is on it
		ledgerConv   = "62626262-6262-4262-8262-626262626262" // PROJ-1's ledger keeps it
		otherConv    = "63636363-6363-4363-8363-636363636363" // PROJ-2's ledger keeps it
	)
	for key, conv := range map[string]string{"PROJ-1": ledgerConv, "PROJ-2": otherConv} {
		path := filepath.Join(x.Tickets, key+".json")
		var ticket map[string]any
		if err := json.Unmarshal([]byte(testkit.ReadString(t, path)), &ticket); err != nil {
			t.Fatal(err)
		}
		ticket["sessions"] = map[string]any{conv: map[string]any{"last_active": ""}}
		testkit.WriteJSONFile(t, path, ticket)
	}
	if err := x.Tc.NewSession(terminal.NewSessionCmd{Name: "PROJ-1-1", Dir: x.Space("PROJ-1"), Cols: 80, Rows: 24, Argv: testkit.Sleeper,
		Tags: terminal.SessionTags(x.Space("PROJ-1"), "PROJ-1", keys.SessionClaude, terminal.TicketRole, terminalConv, nil)}); err != nil {
		t.Fatal(err)
	}
	for _, conv := range []string{terminalConv, ledgerConv, otherConv} {
		terminal.KeepPick(t, x.O.Term, conv, "plan")
	}
	res := testkit.Decode[tickettool.CleanResult](t, testkit.Call(t, x.Mux, "POST", "/api/tickets/clean", map[string]any{"key": "PROJ-1", "killSessions": true}))
	if !res.OK {
		t.Fatalf("clean: %+v", res)
	}
	var got []bool
	for _, conv := range []string{terminalConv, ledgerConv, otherConv} {
		got = append(got, x.O.Term.SessionMode(conv) == "plan")
	}
	if want := []bool{false, false, true}; !slices.Equal(got, want) {
		t.Errorf("picks kept (its terminal's, its ledger's, PROJ-2's): %v, want %v", got, want)
	}
}
