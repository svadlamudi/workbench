//go:build darwin || linux

package tickets

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// standInLockTicket plays the ticket tool tix's commands of the dev env dev's lock as tix answers them:
// DEMO-7 holds the lock and DEMO-8 and DEMO-9 wait for it, and DEMO-7 waits too once revoked, unless
// revoked to none, parked when revoked to parked, and resumes then; DEMO-8 and DEMO-9 park and resume.
// It logs each call's arguments, one per line, then ----.
const standInLockTicket = `#!/bin/sh
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> @LOG@; rm -f "$rec"
case "$1 $2 $3 $5" in
"lock revoke DEMO-7 none") echo "dev lock: revoked from DEMO-7; handed to DEMO-8. DEMO-7 leaves the queue, as its session is gone." ;;
"lock revoke DEMO-7 parked") echo "dev lock: revoked from DEMO-7; handed to DEMO-8. DEMO-7 is parked in the queue, apart from the line, until the user resumes it; its session must stop using dev now." ;;
"lock revoke DEMO-7 "*) echo "dev lock: revoked from DEMO-7; handed to DEMO-8. DEMO-7 is queued again at #2 of 2 ($5), its place kept until 2026-10-20T21:30:00Z; its session must stop using dev now, and wait for the lock again." ;;
"lock revoke "*) echo "tix: $3 does not hold the dev lock (DEMO-7 since 2026-10-20T20:00:00Z, expires 2026-10-20T21:30:00Z (deploy + test) [active])" >&2; exit 1 ;;
"queue move DEMO-8 " | "queue move DEMO-9 ") echo "dev queue: $3 is #$4 of 2" ;;
"queue remove DEMO-7 " | "queue remove DEMO-8 " | "queue remove DEMO-9 ") echo "dev queue: $3 removed; 1 waiting" ;;
"queue settle  ") echo "dev lock: handed to DEMO-8, first in the queue" ;;
"queue park DEMO-8 " | "queue park DEMO-9 ") echo "dev queue: $3 parked, apart from the line, until ticket queue resume $3" ;;
"queue resume DEMO-7 "* | "queue resume DEMO-8 "* | "queue resume DEMO-9 "*) echo "dev queue: $3 resumed, back in line at #2 of 2 ($5)" ;;
"queue "*) echo "tix: $3 is not in the dev queue" >&2; exit 1 ;;
*) echo "tix: unknown command $1" >&2; exit 1 ;;
esac
`

// The servers the tests build never nudge of their own: their dispatchers would read the user's ledger
// and type into the user's terminals where a test's config leaves the defaults. newLockEnv's nudge, on
// its own ledger and terminals, when its tests run dispatchOnce.
func init() { devEnvNudges = false }

// devEnvOn gives a review env the example profile's dev env, dev, and a ticket tool, tix, that plays
// its lock's commands (standInLockTicket); the tests run its dispatcher themselves.
func devEnvOn(t *testing.T, e *review.ReviewEnv) {
	t.Helper()
	terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) {
		configpkg.WithExampleProfile(t, c)
		c.TicketCLI = filepath.Join(e.Root, "bin", "tix")
	})
	textx.WriteScript(t, e.Srv.Cfg.TicketCLI, standInLockTicket, "@LOG@", e.CLILog)
	TicketOpsOf(e.Srv).devEnv.StopDispatch()
}

// newLockEnv is a review env with the dev env dev (devEnvOn), its terminals on a private tmux server,
// and whose idle hand-overs and queued notices the tests nudge and try again themselves
// (dispatchOnce).
func newLockEnv(t *testing.T) (*review.ReviewEnv, *terminal.TmuxCtl) {
	t.Helper()
	e := review.NewReviewEnv(t)
	devEnvOn(t, e)
	TicketOpsOf(e.Srv).devEnv.nudges = true
	return e, e.ScreenTerminals(t)
}

// revokeOf is the notice of a revoke of key's lock the env's sessions are told.
func revokeOf(e *review.ReviewEnv, key, reason string, conditional bool) string {
	return revokeText(e.Srv.Cfg.EffectiveDevEnv(), e.Srv.Cfg.ToolName(), key, reason, conditional)
}

// nudgeOf is the notice of an idle hand-over the env's sessions are told.
func nudgeOf(e *review.ReviewEnv, lock *ledger.DevEnvLock, conditional bool) string {
	return nudgeText(e.Srv.Cfg.EffectiveDevEnv(), e.Srv.Cfg.ToolName(), lock, conditional)
}

// revoke sends POST /api/devenv/revoke, to "" leaving it out.
func revoke(t *testing.T, e *review.ReviewEnv, key, to string) devEnvRevoked {
	t.Helper()
	body := map[string]any{"key": key}
	if to != "" {
		body["to"] = to
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/devenv/revoke", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("revoke %v: %d %s", body, rec.Code, rec.Body)
	}
	return testkit.Decode[devEnvRevoked](t, rec)
}

// noticeRows sums up notices for comparing: session, state and detail.
func noticeRows(ns []ledger.DevEnvNotice) []string {
	var out []string
	for _, n := range ns {
		out = append(out, n.Ticket+" "+n.Session+" "+n.State+": "+n.Detail)
	}
	return out
}

// The routes run the tool's commands as they are, for tickets the ledger lacks too, and answer what it
// says; a revoke the tool refuses tells nobody, and one that went through is recorded in the journal.
func TestDevEnvRoutes(t *testing.T) {
	e := review.NewReviewEnv(t)
	devEnvOn(t, e)
	for _, tc := range []struct {
		path string
		body map[string]any
	}{
		{"/api/devenv/revoke", map[string]any{"key": "../DEMO-7"}},
		{"/api/devenv/revoke", map[string]any{"key": "DEMO-7", "to": "middle"}},
		{"/api/devenv/revoke", map[string]any{"key": "DEMO-7", "to": "0"}},
		{"/api/devenv/revoke", map[string]any{"key": "DEMO-7", "to": -1}},
		{"/api/devenv/queue/move", map[string]any{"key": "DEMO-8"}},
		{"/api/devenv/queue/move", map[string]any{"key": "DEMO-8", "pos": 1.5}},
		{"/api/devenv/queue/move", map[string]any{"key": "DEMO-8", "pos": 0}},
		{"/api/devenv/queue/move", map[string]any{"key": "-x", "pos": 1}},
		{"/api/devenv/queue/remove", map[string]any{"key": ""}},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", tc.path, tc.body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s %v: %d %s, want 400", tc.path, tc.body, rec.Code, rec.Body)
		}
	}
	for _, tc := range []struct {
		path   string
		body   map[string]any
		ok     bool
		output string
	}{
		{"/api/devenv/queue/move", map[string]any{"key": "DEMO-9", "pos": 1}, true, "dev queue: DEMO-9 is #1 of 2"},
		{"/api/devenv/queue/move", map[string]any{"key": "DEMO-1", "pos": "3"}, false, "tix: DEMO-1 is not in the dev queue"},
		{"/api/devenv/queue/remove", map[string]any{"key": "DEMO-8"}, true, "dev queue: DEMO-8 removed; 1 waiting"},
		{"/api/devenv/queue/remove", map[string]any{"key": "DEMO-1"}, false, "tix: DEMO-1 is not in the dev queue"},
	} {
		rec := testkit.Call(t, e.Mux, "POST", tc.path, tc.body)
		if got := testkit.Decode[map[string]any](t, rec); rec.Code != http.StatusOK || got["ok"] != tc.ok || got["output"] != tc.output {
			t.Errorf("%s %v: %d %v", tc.path, tc.body, rec.Code, got)
		}
	}
	if res := revoke(t, e, "DEMO-8", ""); res.OK || res.Notice != nil || !strings.HasPrefix(res.Output, "tix: DEMO-8 does not hold the dev lock (DEMO-7 since") {
		t.Errorf("a revoke the tool refuses: %+v", res)
	}
	res := revoke(t, e, "DEMO-7", "")
	if !res.OK || !strings.HasSuffix(res.Output, "#2 of 2 (back), its place kept until 2026-10-20T21:30:00Z; its session must stop using dev now, and wait for the lock again.") ||
		res.Notice == nil || res.Notice.State != noticeNone || res.Notice.Outside || res.Notice.Detail != "DEMO-7 has no live Claude session in Workbench's terminals to tell" ||
		res.Notice.Text != revokeOf(e, "DEMO-7", "", false) || res.Notice.Sessions == nil || len(res.Notice.Sessions) != 0 {
		t.Errorf("a revoke with no session to tell: %+v, notice %+v", res, res.Notice)
	}
	revoke(t, e, "DEMO-7", "front")
	revoke(t, e, "DEMO-7", "2")
	want := []string{"queue move DEMO-9 1", "queue move DEMO-1 3", "queue remove DEMO-8", "queue remove DEMO-1", "lock revoke DEMO-8 --to back",
		"lock revoke DEMO-7 --to back", "lock revoke DEMO-7 --to front", "lock revoke DEMO-7 --to 2"}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls:\n%q\nwant %q", calls, want)
	}
	month := filepath.Join(journal.JournalDir(e.Srv.Cfg), time.Now().UTC().Format("2006-01")+".jsonl")
	if lines := strings.Split(strings.TrimSpace(testkit.ReadText(t, month)), "\n"); len(lines) != 3 || !strings.HasSuffix(lines[0], `"kind":"lock","key":"DEMO-7","to":"revoked"}`) {
		t.Errorf("the journal: %q", lines)
	}
}

// The notice has the session wait again in the window the lock was taken in, as its reason names it,
// and redo it: capture the baseline again, or redeploy and redo the tests (the fallback window: any
// other reason, or none), the commands those of the ticket tool tix. Told to sessions that may not
// have been using dev, it says only the one that was acts on it. Its goldens hold it for the example
// profile and for a dev env of a name alone.
func TestDevEnvRevokeText(t *testing.T) {
	t.Parallel()
	cfg := configpkg.WithExampleProfile(t, &configpkg.Config{TicketCLI: "/home/me/bin/tix"})
	env := cfg.EffectiveDevEnv()
	deploy := "The user took the dev lock from DEMO-7. Stop deploying and testing on dev now. " +
		"Wait for the lock again in the background (`tix lock DEMO-7 --wait forever --reason \"deploy + test\"`), then redeploy your build and redo the affected tests."
	before := "The user took the dev lock from DEMO-7. Stop capturing the baseline on dev now. " +
		"Wait for the lock again in the background (`tix lock DEMO-7 --wait forever --reason \"baseline\"`), then capture the baseline again."
	only := " Only the session of DEMO-7 that was using dev does this; any other carries on, and does not wait for the lock."
	for _, tc := range []struct {
		reason      string
		conditional bool
		want        string
	}{
		{"deploy + test", false, deploy},
		{"", false, deploy},
		{"a test of the fix", false, deploy},
		{"baseline", false, before},
		{"Baseline, from origin/main", false, before},
		{"deploy + test", true, deploy + only},
		{"baseline", true, before + only},
	} {
		if got := revokeText(env, "tix", "DEMO-7", tc.reason, tc.conditional); got != tc.want {
			t.Errorf("reason %q, conditional %v:\n got %s\nwant %s", tc.reason, tc.conditional, got, tc.want)
		}
	}
	for form, cfg := range noticeConfigs(t) {
		var b strings.Builder
		for _, reason := range []string{"deploy + test", "baseline", ""} {
			for _, conditional := range []bool{false, true} {
				fmt.Fprintf(&b, "reason %q, conditional %v:\n%s\n", reason, conditional, revokeText(cfg.EffectiveDevEnv(), cfg.ToolName(), "PROJ-1031", reason, conditional))
			}
		}
		testkit.CheckGolden(t, "prompts/revoke."+form+".golden", b.String())
	}
}

// noticeConfigs are the configs the notices' goldens render: the example profile's dev env
// (configured), and one of a name alone (default), each with the ticket tool tix.
func noticeConfigs(t *testing.T) map[string]*configpkg.Config {
	t.Helper()
	tix := "/home/me/bin/tix"
	named := &configpkg.Config{DevEnv: &configpkg.DevEnvConfig{Name: "dev"}, TicketCLI: tix, Builtin: &configpkg.SettingDefaults{}}
	return map[string]*configpkg.Config{"configured": configpkg.WithExampleProfile(t, &configpkg.Config{TicketCLI: tix}), "default": named}
}

// A revoke tells the ticket's own sessions as Send Now types a round: into a claude at work, which runs
// it once its turn ends, and into an idle one; never into a claude terminal of its workspace that is
// no ticket session, nor into another ticket's. Told to two, the notice says only the one that was
// using dev acts on it.
func TestDevEnvRevokeTellsTheTicketsSessions(t *testing.T) {
	e, tc := newLockEnv(t)
	_, working := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "busy.txt", terminal.ClaudeBusy, time.Now())
	_, idle := e.Drawn(t, tc, "DEMO-7-2", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, time.Now())
	_, adhoc := e.Drawn(t, tc, "DEMO-7-3", "", e.WS, "idle.txt", terminal.ClaudeIdle, time.Now())
	_, other := e.Drawn(t, tc, "DEMO-8-1", "DEMO-8", filepath.Join(e.Spaces, "DEMO-8"), "idle.txt", terminal.ClaudeIdle, time.Now())
	res := revoke(t, e, "DEMO-7", "")
	want := []string{"DEMO-7 DEMO-7-2 delivered: typed into its idle claude",
		"DEMO-7 DEMO-7-claude delivered: typed while it works: Claude Code runs it once its turn ends"}
	if n := res.Notice; !res.OK || n.State != noticeDelivered || n.Outside || n.Text != revokeOf(e, "DEMO-7", "", true) || !slices.Equal(noticeRows(n.Sessions), want) ||
		n.Detail != "DEMO-7-2: typed into its idle claude; DEMO-7-claude: typed while it works: Claude Code runs it once its turn ends" {
		t.Fatalf("notice %+v\n got %q\nwant %q", n, noticeRows(n.Sessions), want)
	}
	for _, path := range []string{working, idle} {
		if got := testkit.TypedLines(t, path, 1); got[0] != revokeOf(e, "DEMO-7", "", true) {
			t.Errorf("%s got %q", filepath.Base(path), got[0])
		}
	}
	testkit.NothingTyped(t, adhoc, "a claude terminal of the workspace")
	testkit.NothingTyped(t, other, "another ticket's session")
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, want) {
		t.Errorf("the notices the dashboard lists: %q", got)
	}
}

// A session waiting for an answer gets the notice queued, as one does while a submit or a round goes to
// the ticket's session; the dispatcher types it once the session can take it and nobody typed into its
// terminal lately. GET /api/dashboard lists the notices.
func TestDevEnvRevokeNoticeQueues(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	res := revoke(t, e, "DEMO-7", "")
	if n := res.Notice; n.State != noticeQueued || n.Detail != "DEMO-7-claude: queued while it waits for an answer (permission prompt)" {
		t.Fatalf("notice %+v", n)
	}
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, []string{"DEMO-7 DEMO-7-claude queued: queued while it waits for an answer (permission prompt)"}) {
		t.Fatalf("after a try while it still asks: %q", got)
	}

	// The user answers, and its claude works on: a terminal typed into just now waits a while.
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "busy.txt", terminal.ClaudeBusy, clock.Now())
	terminal.InputLogOf(e.Srv).Note("DEMO-7-claude", clock.Now())
	clock.Add(10 * time.Second)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, []string{"DEMO-7 DEMO-7-claude queued: queued, as it got input 10s ago"}) {
		t.Fatalf("after input: %q", got)
	}
	testkit.NothingTyped(t, typed, "a terminal typed into")
	clock.Add(review.ReviewQuiet)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, []string{"DEMO-7 DEMO-7-claude delivered: typed while it works: Claude Code runs it once its turn ends"}) {
		t.Fatalf("once quiet: %q", got)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != revokeOf(e, "DEMO-7", "", false) {
		t.Errorf("claude got %q", got[0])
	}

	// A submit holding the ticket's session queues the next notice; the dashboard lists both.
	e.O.ClaimSubmit("DEMO-7", "a submit of DEMO-7 is running")
	if res := revoke(t, e, "DEMO-7", ""); res.Notice.State != noticeQueued || res.Notice.Detail != "DEMO-7-claude: queued while a submit of DEMO-7 is running" {
		t.Errorf("a revoke during a submit: %+v", res.Notice)
	}
	e.O.ReleaseSubmit("DEMO-7")
	rec := testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil)
	got := testkit.Decode[struct {
		DevEnv *ledger.DevEnvState `json:"devEnv"`
	}](t, rec)
	if got.DevEnv == nil || !slices.Equal(noticeRows(got.DevEnv.Notices), []string{"DEMO-7 DEMO-7-claude queued: queued while a submit of DEMO-7 is running"}) {
		t.Errorf("the dashboard's notices: %+v", got.DevEnv)
	}
}

// devEnvLockOf writes dev.lock: the ticket holding the lock for the window reason, until an hour from
// now, granted while it was only handed to it in its turn.
func devEnvLockOf(t *testing.T, e *review.ReviewEnv, now time.Time, key, reason string, granted bool) {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.lock"), fmt.Sprintf(`{"ticket":%q,"reason":%q,"since":%q,"expires":%q,"granted":%v}`,
		key, reason, timex.RFC3339(now), timex.RFC3339(now.Add(time.Hour)), granted))
}

// A queued notice is dropped once its ticket took the lock up again, its session rightly at work on
// dev, and once its session ended, but not while the lock is only handed to the ticket in its turn,
// its session not yet told; one settled long ago is no longer listed.
func TestDevEnvRevokeNoticeDropped(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	e.Drawn(t, tc, "DEMO-7-2", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	if res := revoke(t, e, "DEMO-7", ""); res.Notice.State != noticeQueued || len(res.Notice.Sessions) != 2 {
		t.Fatalf("notice %+v", res.Notice)
	}
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-2"))
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	devEnvLockOf(t, e, clock.Now(), "DEMO-7", "deploy + test", true)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	handed := []string{"DEMO-7 DEMO-7-2 dropped: dropped, as its session ended", "DEMO-7 DEMO-7-claude queued: queued while it waits for an answer (permission prompt)"}
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(slices.Sorted(slices.Values(got)), handed) {
		t.Errorf("with the lock handed to DEMO-7: notices %q, want %q", got, handed)
	}
	devEnvLockOf(t, e, clock.Now(), "DEMO-7", "deploy + test", false)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	want := []string{"DEMO-7 DEMO-7-2 dropped: dropped, as its session ended", "DEMO-7 DEMO-7-claude dropped: dropped, as DEMO-7 holds the dev lock again"}
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(slices.Sorted(slices.Values(got)), want) {
		t.Errorf("notices %q, want %q", got, want)
	}
	clock.Add(noticeShown + time.Second)
	if got := TicketOpsOf(e.Srv).devEnvNotices(); len(got) != 0 {
		t.Errorf("notices settled long ago: %q", noticeRows(got))
	}
}

// outsideClaudeOf registers a live claude on DEMO-7 that runs outside Workbench's terminals.
func outsideClaudeOf(t *testing.T, e *review.ReviewEnv) int {
	t.Helper()
	pid, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.Srv.Cfg.ClaudeSessionsDir, pid, ledger.ClaudeProc{PID: pid, SessionID: "0e0b1d0a-0000-4000-8000-000000000009", ProcStart: start,
		Kind: "interactive", Status: terminal.ClaudeIdle, Name: "DEMO-7", CWD: "/elsewhere"})
	return pid
}

// A claude on the ticket outside Workbench's terminals is the user's to tell: the answer says so, with
// the notice to paste.
func TestDevEnvRevokeNoticeOutside(t *testing.T) {
	e, _ := newLockEnv(t)
	pid := outsideClaudeOf(t, e)
	res := revoke(t, e, "DEMO-7", "")
	if n := res.Notice; n.State != noticeNone || !n.Outside || len(n.Sessions) != 0 || n.Text != revokeOf(e, "DEMO-7", "", false) ||
		n.Detail != fmt.Sprintf("claude (pid %d) runs DEMO-7 outside Workbench's terminals, in /elsewhere: tell it yourself", pid) {
		t.Errorf("notice %+v", n)
	}
}

// Told its own session in the terminals, with another claude on the ticket outside them, the notice is
// delivered, and the answer says the one outside is still the user's to tell: two sessions heard of
// it, so it says only the one that was using dev acts on it.
func TestDevEnvRevokeNoticeDeliveredAndOutside(t *testing.T) {
	e, tc := newLockEnv(t)
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, time.Now())
	pid := outsideClaudeOf(t, e)
	res := revoke(t, e, "DEMO-7", "")
	if n := res.Notice; n.State != noticeDelivered || !n.Outside || n.Text != revokeOf(e, "DEMO-7", "", true) ||
		n.Detail != fmt.Sprintf("DEMO-7-claude: typed into its idle claude; claude (pid %d) runs DEMO-7 outside Workbench's terminals, in /elsewhere: tell it yourself", pid) {
		t.Errorf("notice %+v", n)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != revokeOf(e, "DEMO-7", "", true) {
		t.Errorf("claude got %q", got[0])
	}
}

// A lock taken in the before-evidence window has the session wait again in that window and capture
// the baseline again, rather than redeploy.
func TestDevEnvRevokeNoticeWindow(t *testing.T) {
	e, tc := newLockEnv(t)
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, time.Now())
	devEnvLockOf(t, e, time.Now(), "DEMO-7", "baseline", false)
	res := revoke(t, e, "DEMO-7", "")
	want := revokeOf(e, "DEMO-7", "baseline", false)
	if n := res.Notice; n.State != noticeDelivered || n.Text != want {
		t.Errorf("notice %+v", n)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != want {
		t.Errorf("claude got %q, want %q", got[0], want)
	}
}

// Handed the lock in its turn while its session waits for an answer, the ticket's notice still goes
// once the session can take it: the notice's wait takes that lock up.
func TestDevEnvRevokeNoticeHandedOver(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	if res := revoke(t, e, "DEMO-7", "front"); res.Notice.State != noticeQueued {
		t.Fatalf("notice %+v", res.Notice)
	}
	devEnvLockOf(t, e, clock.Now(), "DEMO-7", "deploy + test", true)
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, clock.Now())
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, []string{"DEMO-7 DEMO-7-claude delivered: typed into its idle claude"}) {
		t.Errorf("notices %q", got)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != revokeOf(e, "DEMO-7", "", false) {
		t.Errorf("claude got %q", got[0])
	}
}

// With no session of its own in the terminals, the ticket's notice goes where Send Now would type: a
// claude tagged with its key, then one tagged with no ticket on a conversation the ledger registered
// to it, never another ticket's. The answer says they are not its ticket session, and the notice that
// only the one that was using dev acts on it.
func TestDevEnvRevokeNoticeOtherSessions(t *testing.T) {
	e, tc := newLockEnv(t)
	_, tagged := e.Drawn(t, tc, "talk-1", "", e.WS, "idle.txt", terminal.ClaudeIdle, time.Now())
	terminal.MustTmux(t, tc, "set-option", "-t", terminal.TargetPane("talk-1"), "@cb_ticket", "DEMO-7")
	res := revoke(t, e, "DEMO-7", "")
	if n := res.Notice; n.State != noticeDelivered || n.Text != revokeOf(e, "DEMO-7", "", true) ||
		n.Detail != "talk-1, a claude on DEMO-7 but not its ticket session: typed into its idle claude" {
		t.Errorf("a claude tagged with the ticket: notice %+v", n)
	}
	if got := testkit.TypedLines(t, tagged, 1); got[0] != revokeOf(e, "DEMO-7", "", true) {
		t.Errorf("talk-1 got %q", got[0])
	}
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("talk-1"))

	testkit.WriteFile(t, filepath.Join(e.Tickets, "sessions", testkit.ReviewConv), "DEMO-7\n")
	_, registered := e.Drawn(t, tc, "talk-2", "", e.WS, "idle.txt", terminal.ClaudeIdle, time.Now())
	_, other := e.Drawn(t, tc, "DEMO-8-1", "DEMO-8", filepath.Join(e.Spaces, "DEMO-8"), "idle.txt", terminal.ClaudeIdle, time.Now())
	res = revoke(t, e, "DEMO-7", "")
	if n := res.Notice; n.State != noticeDelivered || n.Detail != "talk-2, a claude on DEMO-7 but not its ticket session: typed into its idle claude" {
		t.Errorf("a claude on a conversation registered to the ticket: notice %+v", n)
	}
	testkit.TypedLines(t, registered, 1)
	testkit.NothingTyped(t, other, "another ticket's session")
}

// Remove drops the notices still queued for the ticket, as its session is to wait no more, and says
// which; a session that can take the notice later is not told. A Remove with none queued answers as
// the CLI does.
func TestDevEnvRemoveDropsTheQueuedNotice(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	if res := revoke(t, e, "DEMO-7", ""); res.Notice.State != noticeQueued {
		t.Fatalf("notice %+v", res.Notice)
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/devenv/queue/remove", map[string]any{"key": "DEMO-7"})
	got := testkit.Decode[map[string]any](t, rec)
	if rec.Code != http.StatusOK || got["ok"] != true || got["output"] != "dev queue: DEMO-7 removed; 1 waiting" || fmt.Sprint(got["dropped"]) != "[DEMO-7-claude]" {
		t.Errorf("remove: %d %v", rec.Code, got)
	}
	dropped := []string{"DEMO-7 DEMO-7-claude dropped: dropped, as the user took DEMO-7 out of the dev queue"}
	if rows := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(rows, dropped) {
		t.Errorf("notices %q", rows)
	}
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, clock.Now())
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	testkit.NothingTyped(t, typed, "a session whose ticket the user took out of the queue")
	rec = testkit.Call(t, e.Mux, "POST", "/api/devenv/queue/remove", map[string]any{"key": "DEMO-8"})
	if got := testkit.Decode[map[string]any](t, rec); got["ok"] != true || got["dropped"] != nil {
		t.Errorf("a remove with no notice queued: %v", got)
	}
}

// idleGrantOf writes dev.lock as the CLI hands it to key in its turn while its wait is not running:
// granted and idle, since at, for LockGrantIdle.
func idleGrantOf(t *testing.T, e *review.ReviewEnv, at time.Time, key, reason string) *ledger.DevEnvLock {
	t.Helper()
	l := &ledger.DevEnvLock{Ticket: key, Reason: reason, Since: timex.RFC3339(at), Expires: timex.RFC3339(at.Add(server.LockGrantIdle)), Granted: true, Idle: true}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.lock"), fmt.Sprintf(`{"ticket":%q,"reason":%q,"since":%q,"expires":%q,"granted":true,"idle":true}`,
		key, reason, l.Since, l.Expires))
	return l
}

// nudgeRows sums up the nudges listed for comparing, as noticeRows does.
func nudgeRows(ns []ledger.DevEnvNotice) []string {
	return noticeRows(slices.DeleteFunc(slices.Clone(ns), func(n ledger.DevEnvNotice) bool { return n.Kind != noticeNudge }))
}

// The nudge says whose the lock is since when, in UTC, to confirm it with the rejoin command within the
// minutes the hand-over lasts, then to go on in the window it waited for; told to more than one
// session, only the one waiting for the lock acts on it. Its goldens hold it for the example profile
// and for a dev env of a name alone.
func TestDevEnvNudgeText(t *testing.T) {
	t.Parallel()
	cfg := configpkg.WithExampleProfile(t, &configpkg.Config{TicketCLI: "/home/me/bin/tix"})
	env := cfg.EffectiveDevEnv()
	lock := func(reason, since, expires string) *ledger.DevEnvLock {
		return &ledger.DevEnvLock{Ticket: "PROJ-1024", Reason: reason, Since: since, Expires: expires, Granted: true, Idle: true}
	}
	deploy := "The dev lock is PROJ-1024's now (granted 20:51 UTC). Confirm it with `tix lock PROJ-1024` within 15 minutes and go on with your deploy and tests."
	for _, tc := range []struct {
		lock        *ledger.DevEnvLock
		conditional bool
		want        string
	}{
		{lock("deploy + test", "2026-10-20T20:51:21Z", "2026-10-20T21:06:21Z"), false, deploy},
		{lock("", "2026-10-20T20:51:21Z", "2026-10-20T21:06:21Z"), false, deploy},
		{lock("Baseline, from origin/main", "2026-10-20T20:51:21Z", "2026-10-20T21:06:21Z"), false,
			"The dev lock is PROJ-1024's now (granted 20:51 UTC). Confirm it with `tix lock PROJ-1024` within 15 minutes and go on with your baseline."},
		{lock("deploy + test", "2026-10-20T20:51:21Z", "2026-10-20T20:52:21Z"), false,
			"The dev lock is PROJ-1024's now (granted 20:51 UTC). Confirm it with `tix lock PROJ-1024` within 1 minute and go on with your deploy and tests."},
		{lock("deploy + test", "2026-10-20T20:51:21Z", "soon"), false, deploy},
		{lock("deploy + test", "", "2026-10-20T21:06:21Z"), false,
			"The dev lock is PROJ-1024's now. Confirm it with `tix lock PROJ-1024` within 15 minutes and go on with your deploy and tests."},
		{lock("deploy + test", "2026-10-20T20:51:21Z", "2026-10-20T21:06:21Z"), true,
			deploy + " Only the session of PROJ-1024 that waits for the dev lock does this; any other carries on."},
	} {
		if got := nudgeText(env, "tix", tc.lock, tc.conditional); got != tc.want {
			t.Errorf("%+v, conditional %v:\n got %s\nwant %s", tc.lock, tc.conditional, got, tc.want)
		}
	}
	for form, cfg := range noticeConfigs(t) {
		var b strings.Builder
		for _, reason := range []string{"deploy + test", "baseline", ""} {
			for _, conditional := range []bool{false, true} {
				l := lock(reason, "2026-10-20T20:51:21Z", "2026-10-20T21:06:21Z")
				fmt.Fprintf(&b, "reason %q, conditional %v:\n%s\n", reason, conditional, nudgeText(cfg.EffectiveDevEnv(), cfg.ToolName(), l, conditional))
			}
		}
		testkit.CheckGolden(t, "prompts/nudge."+form+".golden", b.String())
	}
}

// A lock the CLI handed to DEMO-7 while its wait was not running has its session told by the
// dispatcher, as a revoke's notice is typed, once per hand-over: the next look types nothing more,
// and a later hand-over is told again. A hand-over to a waiter whose wait runs, or a lock taken up
// (idle without granted, as a CLI from before idle hand-overs leaves one), is told nothing.
func TestDevEnvNudgesAnIdleHandOverOnce(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, clock.Now())
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.lock"), fmt.Sprintf(`{"ticket":"DEMO-7","reason":"deploy + test","since":%q,"expires":%q,"granted":true}`,
		timex.RFC3339(clock.Now()), timex.RFC3339(clock.Now().Add(5*time.Minute))))
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.lock"), fmt.Sprintf(`{"ticket":"DEMO-7","reason":"deploy + test","since":%q,"expires":%q,"idle":true}`,
		timex.RFC3339(clock.Now()), timex.RFC3339(clock.Now().Add(time.Hour))))
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	testkit.NothingTyped(t, typed, "a hand-over to a waiter whose wait runs, and a lock taken up")

	lock := idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := testkit.TypedLines(t, typed, 1); got[0] != nudgeOf(e, lock, false) {
		t.Fatalf("claude got %q, want %q", got[0], nudgeOf(e, lock, false))
	}
	told := []string{"DEMO-7 DEMO-7-claude delivered: typed into its idle claude"}
	first := TicketOpsOf(e.Srv).devEnvNotices()
	if got := nudgeRows(first); !slices.Equal(got, told) || first[0].At != lock.Since || first[0].Text != nudgeOf(e, lock, false) {
		t.Fatalf("the nudges listed: %q, %+v", got, first)
	}

	clock.Add(review.ReviewQuiet)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if again := TicketOpsOf(e.Srv).devEnvNotices(); !slices.Equal(again, first) {
		t.Errorf("the same hand-over nudged again: %+v", again)
	}

	clock.Add(time.Minute)
	later := idleGrantOf(t, e, clock.Now(), "DEMO-7", "baseline")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := testkit.TypedLines(t, typed, 2); len(got) != 2 || got[1] != nudgeOf(e, later, false) {
		t.Errorf("a later hand-over: claude got %q", got)
	}
	if got := TicketOpsOf(e.Srv).devEnvNotices(); len(got) != 1 || got[0].At != later.Since || got[0].State != noticeDelivered {
		t.Errorf("the later nudge takes the earlier one's place: %+v", got)
	}
}

// A session waiting for an answer gets the nudge queued; a queued nudge is dropped once its
// hand-over was taken up, ran out, went to another ticket or went free, or once its session ended.
func TestDevEnvNudgeQueuesAndDrops(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	queued := []string{"DEMO-7 DEMO-7-claude queued: queued while it waits for an answer (permission prompt)"}
	grant := func() *ledger.DevEnvLock {
		t.Helper()
		clock.Add(time.Minute)
		l := idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
		TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
		if got := nudgeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, queued) {
			t.Fatalf("a nudge for a session asking: %q", got)
		}
		return l
	}
	expect := func(what, why string) {
		t.Helper()
		TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
		if got := nudgeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, []string{"DEMO-7 DEMO-7-claude dropped: " + why}) {
			t.Errorf("%s: %q", what, got)
		}
	}

	l := grant()
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.lock"), fmt.Sprintf(`{"ticket":"DEMO-7","reason":"deploy + test","since":%q,"expires":%q}`,
		l.Since, timex.RFC3339(clock.Now().Add(90*time.Minute))))
	expect("taken up", "dropped, as DEMO-7 took the dev lock up")

	grant()
	clock.Add(server.LockGrantIdle)
	expect("its hand-over ran out", "dropped, as the hand-over to DEMO-7 ran out")

	grant()
	devEnvLockOf(t, e, clock.Now(), "DEMO-8", "deploy + test", true)
	expect("passed on", "dropped, as the hand-over to DEMO-7 ended")

	grant()
	if err := os.Remove(filepath.Join(e.Tickets, "dev.lock")); err != nil {
		t.Fatal(err)
	}
	expect("gone free", "dropped, as the hand-over to DEMO-7 ended")

	grant()
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	expect("its session ended", "dropped, as its session ended")
}

// A nudge no session in the terminals could take is kept, saying why, with its text for the user:
// no live Claude session of the ticket there, or a claude on it outside them. GET /api/dashboard
// lists it as a nudge of no session.
func TestDevEnvNudgeNoSessionToTell(t *testing.T) {
	e, _ := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	lock := idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := TicketOpsOf(e.Srv).devEnvNotices(); len(got) != 1 || got[0].Kind != noticeNudge || got[0].Session != "" || got[0].State != noticeNone ||
		got[0].Detail != "DEMO-7 has no live Claude session in Workbench's terminals to tell" || got[0].Text != nudgeOf(e, lock, false) || got[0].At != lock.Since {
		t.Errorf("no session to tell: %+v", got)
	}

	pid := outsideClaudeOf(t, e)
	clock.Add(time.Minute)
	lock = idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	got := TicketOpsOf(e.Srv).devEnvNotices()
	if len(got) != 1 || got[0].State != noticeNone || got[0].Text != nudgeOf(e, lock, false) ||
		got[0].Detail != fmt.Sprintf("claude (pid %d) runs DEMO-7 outside Workbench's terminals, in /elsewhere: tell it yourself", pid) {
		t.Errorf("a claude outside the terminals: %+v", got)
	}
	data := testkit.Call(t, e.Mux, "GET", "/api/dashboard", nil).Body.String()
	if !strings.Contains(data, `"notices":[{"kind":"nudge","ticket":"DEMO-7","session":"","state":"none","detail":"claude (pid`) ||
		!strings.Contains(data, `"text":"The dev lock is DEMO-7's now (granted `) {
		t.Errorf("the dashboard's notices: %s", data)
	}
}

// Taking the lock from DEMO-7 drops the nudge still queued for its session, as the revoke's notice
// tells it what to do now.
func TestDevEnvRevokeDropsTheNudge(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	if res := revoke(t, e, "DEMO-7", ""); res.Notice.State != noticeQueued {
		t.Fatalf("notice %+v", res.Notice)
	}
	want := []string{"DEMO-7 DEMO-7-claude dropped: dropped, as the user took the dev lock from DEMO-7",
		"DEMO-7 DEMO-7-claude queued: queued while it waits for an answer (permission prompt)"}
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, want) {
		t.Errorf("notices %q, want %q", got, want)
	}
}

// The nudge comes from the dispatcher at any moment, so that even its first try waits for a terminal
// someone typed into lately, as a notice tried again does: it never lands in a reply typed but not
// sent. It is typed once the terminal was quiet for a while.
func TestDevEnvNudgeWaitsForInput(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, clock.Now())
	terminal.InputLogOf(e.Srv).Note("DEMO-7-claude", clock.Now())
	clock.Add(2 * time.Second)
	lock := idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := nudgeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, []string{"DEMO-7 DEMO-7-claude queued: queued, as it got input 2s ago"}) {
		t.Fatalf("a nudge for a terminal typed into 2s ago: %q", got)
	}
	testkit.NothingTyped(t, typed, "a terminal typed into 2s ago")
	clock.Add(review.ReviewQuiet)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := testkit.TypedLines(t, typed, 1); got[0] != nudgeOf(e, lock, false) {
		t.Errorf("once quiet, claude got %q", got[0])
	}
}

// A nudge tried while the terminals cannot be listed has told nobody yet: the next look tries again,
// rather than give up on the hand-over.
func TestDevEnvNudgeTriesAgainWhenTheTerminalsCannotBeListed(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "idle.txt", terminal.ClaudeIdle, clock.Now())
	if err := e.O.Term.Ready(); err != nil {
		t.Fatal(err)
	}
	failing := filepath.Join(e.Root, "bin", "tmux-failing")
	textx.WriteScript(t, failing, "#!/bin/sh\necho 'lost server' >&2\nexit 1\n")
	broken := *tc
	broken.Bin = failing
	e.O.Term.Tmux = &broken
	lock := idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := TicketOpsOf(e.Srv).devEnvNotices(); len(got) != 0 {
		t.Fatalf("a nudge tried with no terminals listed: %q", noticeRows(got))
	}
	e.O.Term.Tmux = tc
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := testkit.TypedLines(t, typed, 1); got[0] != nudgeOf(e, lock, false) {
		t.Errorf("at the next look, claude got %q", got[0])
	}
	if got := nudgeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, []string{"DEMO-7 DEMO-7-claude delivered: typed into its idle claude"}) {
		t.Errorf("the nudges listed: %q", got)
	}
}

// A nudge that told no session, a claude on the ticket running outside the terminals, stops asking the
// user to tell it once its hand-over ran out, and so does one whose typing failed.
func TestDevEnvNudgeToldNobodyDroppedOnceItsHandOverEnds(t *testing.T) {
	e, _ := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	outsideClaudeOf(t, e)
	lock := idleGrantOf(t, e, clock.Now(), "DEMO-7", "deploy + test")
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := TicketOpsOf(e.Srv).devEnvNotices(); len(got) != 1 || got[0].State != noticeNone {
		t.Fatalf("a nudge for a claude outside the terminals: %+v", got)
	}
	TicketOpsOf(e.Srv).devEnv.keep(ledger.DevEnvNotice{Kind: noticeNudge, Ticket: "DEMO-7", Session: "DEMO-7-2", State: noticeFailed, Detail: "typed, but its Enter failed: press Enter in its terminal",
		At: lock.Since, Updated: timex.RFC3339(clock.Now())})
	clock.Add(time.Minute)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := TicketOpsOf(e.Srv).devEnvNotices(); len(got) != 2 || got[0].State != noticeNone || got[1].State != noticeFailed {
		t.Fatalf("while the hand-over lasts, the user still tells them: %q", noticeRows(got))
	}
	clock.Add(server.LockGrantIdle)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	want := []string{"DEMO-7  dropped: dropped, as the hand-over to DEMO-7 ran out", "DEMO-7 DEMO-7-2 dropped: dropped, as the hand-over to DEMO-7 ran out"}
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, want) {
		t.Errorf("once it ran out: %q, want %q", got, want)
	}
}

// writeLockQueue writes dev.queue: DEMO-8 waiting since an hour ago, its wait not running for half an
// hour (ended), passed over too with passed.
func writeLockQueue(t *testing.T, e *review.ReviewEnv, now time.Time, passed bool) {
	t.Helper()
	at := func(d time.Duration) string { return timex.RFC3339(now.Add(d)) }
	extra := ""
	if passed {
		extra = fmt.Sprintf(`,"passed":%q`, at(-30*time.Minute))
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-8","reason":"deploy + test","since":%q,"seen":%q,"ended":%q%s}]`,
		at(-time.Hour), at(-30*time.Minute), at(-30*time.Minute), extra))
}

// A lock that ran out while a ticket waits whose wait is not running, kept only by its session, which
// polls no more to pass it on: the dispatcher has the CLI do it, once per lock, again only a while
// later; never for a lock still held, nor for a queue of tickets passed over or parked alone, nor at its
// first look after a gap longer than the grace, the machine most likely asleep and the waiters yet to
// poll.
func TestDevEnvPassesOnALockRunOut(t *testing.T) {
	e, _ := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	settles := func() int {
		return len(slices.DeleteFunc(testkit.Joined(testkit.Invocations(t, e.CLILog)), func(c string) bool { return c != "queue settle" }))
	}
	writeLockQueue(t, e, clock.Now(), false)
	devEnvLockOf(t, e, clock.Now(), "DEMO-7", "deploy + test", false)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if n := settles(); n != 0 {
		t.Fatalf("a lock still held: %d calls", n)
	}
	clock.Add(time.Hour)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if n := settles(); n != 0 {
		t.Fatalf("the first look after an hour without one: %d calls", n)
	}
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if n := settles(); n != 1 {
		t.Fatalf("a lock run out: %d calls, want 1", n)
	}
	clock.Add(passOnRetry)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if n := settles(); n != 2 {
		t.Errorf("still run out a while later: %d calls, want 2", n)
	}
	writeLockQueue(t, e, clock.Now(), true)
	clock.Add(passOnRetry)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if n := settles(); n != 2 {
		t.Errorf("only a ticket passed over waits: %d calls, want 2", n)
	}
	writeParkQueue(t, e, clock.Now(), time.Minute, time.Minute)
	clock.Add(passOnRetry)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if n := settles(); n != 2 {
		t.Errorf("only tickets parked wait: %d calls, want 2", n)
	}
}

// A pass-on that fails is logged once, naming the dev env as the user's settings do.
func TestDevEnvPassOnFailureNamesTheDevEnv(t *testing.T) {
	e, _ := newLockEnv(t)
	clock := e.Clock()
	logs := testkit.CaptureSlog(t)
	textx.WriteScript(t, e.Srv.Cfg.TicketCLI, "#!/bin/sh\necho 'queue: cannot settle' >&2\nexit 1\n")
	writeLockQueue(t, e, clock.Now(), false)
	devEnvLockOf(t, e, clock.Now(), "DEMO-7", "deploy + test", false)
	clock.Add(time.Hour)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	if got := logs.String(); !strings.Contains(got, `msg="cannot pass the dev lock on"`) || !strings.Contains(got, "queue: cannot settle") {
		t.Errorf("the log:\n%s", got)
	}
}

// Releasing the lock of a holder whose session is gone takes it out of the queue rather than queue it
// again: the route records the revoke, tells nobody and drops the ticket's queued notices.
func TestDevEnvRevokeOfAHolderWhoseSessionIsGone(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	if res := revoke(t, e, "DEMO-7", ""); res.Notice.State != noticeQueued {
		t.Fatalf("notice %+v", res.Notice)
	}
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	res := revoke(t, e, "DEMO-7", revokeToNone)
	if !res.OK || res.Notice != nil || res.Output != "dev lock: revoked from DEMO-7; handed to DEMO-8. DEMO-7 leaves the queue, as its session is gone." {
		t.Errorf("a revoke to none: %+v", res)
	}
	want := []string{"DEMO-7 DEMO-7-claude dropped: dropped, as the user took the dev lock from DEMO-7, whose session is gone"}
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, want) {
		t.Errorf("notices %q, want %q", got, want)
	}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, []string{"lock revoke DEMO-7 --to back", "lock revoke DEMO-7 --to none"}) {
		t.Errorf("ticket calls %q", calls)
	}
	month := filepath.Join(journal.JournalDir(e.Srv.Cfg), time.Now().UTC().Format("2006-01")+".jsonl")
	if lines := strings.Split(strings.TrimSpace(testkit.ReadText(t, month)), "\n"); len(lines) != 2 || !strings.HasSuffix(lines[1], `"kind":"lock","key":"DEMO-7","to":"revoked"}`) {
		t.Errorf("the journal: %q", lines)
	}
}

// The dispatcher reads the config as the Settings page writes it, under the server's lock, so that
// a save while it runs is no data race: go test -race fails this without the lock.
func TestDevEnvDispatchReadsTheConfigUnderTheLock(t *testing.T) { // not parallel: NewReviewEnv sets a package variable
	e := review.NewReviewEnv(t)
	q := &devEnvOps{o: TicketOpsOf(e.Srv).devEnv.o, nudges: true} // nudging: it reads the config each time
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 20 {
			q.dispatchOnce(t.Context())
		}
	}()
	for range 20 {
		terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) { c.DevEnv = &configpkg.DevEnvConfig{} }) // no dev env: each look ends there
	}
	<-done
}

// Without a dev env the dispatcher looks at nothing else: not its notices, nor the clock a test moves
// after the routes start (go test -race fails this when it does).
func TestDevEnvDispatchWithoutADevEnvReadsNoClock(t *testing.T) { // not parallel: NewReviewEnv sets a package variable
	e := review.NewReviewEnv(t)
	q := &devEnvOps{o: TicketOpsOf(e.Srv).devEnv.o} // not nudging: it reads its notices' times only with a dev env
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 20 {
			q.dispatchOnce(t.Context())
		}
	}()
	for range 20 {
		e.Clock()
	}
	<-done
}

// Without a dev env the routes answer 503 naming the setting, and run nothing: dev_env.name, or
// ticket_cli without a ticket tool to take its lock with. The dispatcher reads and passes on nothing,
// a lock run out with a ticket waiting for it left as it is.
func TestDevEnvRoutesWithoutADevEnv(t *testing.T) {
	e := review.NewReviewEnv(t)
	devEnvOn(t, e)
	terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) { c.DevEnv = &configpkg.DevEnvConfig{} })
	routes := map[string]map[string]any{"/api/devenv/revoke": {"key": "DEMO-7"}, "/api/devenv/queue/move": {"key": "DEMO-8", "pos": 1},
		"/api/devenv/queue/remove": {"key": "DEMO-8"}, "/api/devenv/queue/park": {"key": "DEMO-8"}, "/api/devenv/queue/resume": {"key": "DEMO-8"}}
	for path, body := range routes {
		if rec := testkit.Call(t, e.Mux, "POST", path, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set dev_env.name") {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	clock := e.Clock()
	devEnvLockOf(t, e, clock.Now().Add(-2*time.Hour), "DEMO-7", "deploy + test", false)
	writeLockQueue(t, e, clock.Now(), false)
	TicketOpsOf(e.Srv).devEnv.nudges = true
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) { c.Builtin, c.TicketCLI = &configpkg.SettingDefaults{}, "" })
	for path, body := range routes {
		if rec := testkit.Call(t, e.Mux, "POST", path, body); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "set ticket_cli") {
			t.Errorf("%s without a ticket tool: %d %s", path, rec.Code, rec.Body)
		}
	}
	if calls := testkit.Invocations(t, e.CLILog); len(calls) != 0 {
		t.Errorf("the tool ran: %q", testkit.Joined(calls))
	}
}

// The notices of a park, a resume and a revoke that parks have the session wait on in the window it
// waits for, the commands those of the ticket tool tix: parked, a waiter keeping its wait running and
// the holder, which has none, waiting for the lock again, either started again whenever it ends, never
// requeueing, removing or resuming the ticket itself; resumed, waiting in line. Told to sessions that
// may not be the one waiting, they say only that one acts on them. Their goldens hold them for the
// example profile and for a dev env of a name alone.
func TestDevEnvParkTexts(t *testing.T) {
	t.Parallel()
	cfg := configpkg.WithExampleProfile(t, &configpkg.Config{TicketCLI: "/home/me/bin/tix"})
	env := cfg.EffectiveDevEnv()
	wait := "in the background (`tix lock DEMO-8 --wait forever --reason \"deploy + test\"`), starting the wait again whenever it ends: DEMO-8 gets no turn until the user resumes it. "
	never := "do not requeue, remove or resume DEMO-8 yourself."
	park := parkText(env, "tix", "DEMO-8", "deploy + test", false)
	if !strings.HasPrefix(park, "The user parked DEMO-8 in the dev queue, apart from the line. Keep its wait for the lock running "+wait) ||
		!strings.Contains(park, never) || strings.Contains(park, "Only the session") {
		t.Errorf("park: %s", park)
	}
	if got := parkText(env, "tix", "DEMO-8", "deploy + test", true); got != park+" Only the session of DEMO-8 that waits for the dev lock does this; any other carries on." {
		t.Errorf("park, conditional: %s", got)
	}
	revoked := parkedRevokeText(env, "tix", "DEMO-8", "deploy + test", false)
	if !strings.HasPrefix(revoked, "The user took the dev lock from DEMO-8 and parked DEMO-8 in its queue, apart from the line. Stop deploying and testing on dev now. "+
		"Wait for the lock again "+wait) || strings.Contains(revoked, "Keep its wait") || !strings.Contains(revoked, never) ||
		!strings.HasSuffix(revoked, "Once the lock is DEMO-8's, redeploy your build and redo the affected tests.") {
		t.Errorf("a revoke that parks, to a holder with no wait running: %s", revoked)
	}
	resume := resumeText(env, "tix", "DEMO-8", "baseline", false)
	if !strings.HasPrefix(resume, "The user resumed DEMO-8 in the dev queue: it is back in line, and gets the lock in its turn. Keep its wait for the lock running "+
		"in the background (`tix lock DEMO-8 --wait forever --reason \"baseline\"`), starting it again if it ended, and once the lock is DEMO-8's, ") {
		t.Errorf("resume: %s", resume)
	}
	texts := []struct {
		name string
		text func(*configpkg.DevEnvConfig, string, string, string, bool) string
	}{{"park", parkText}, {"resume", resumeText}, {"revoke to parked", parkedRevokeText}}
	for form, cfg := range noticeConfigs(t) {
		var b strings.Builder
		for _, x := range texts {
			for _, reason := range []string{"deploy + test", "baseline", ""} {
				for _, conditional := range []bool{false, true} {
					fmt.Fprintf(&b, "%s, reason %q, conditional %v:\n%s\n", x.name, reason, conditional, x.text(cfg.EffectiveDevEnv(), cfg.ToolName(), "PROJ-1031", reason, conditional))
				}
			}
		}
		testkit.CheckGolden(t, "prompts/park."+form+".golden", b.String())
	}
}

// parkCall sends POST /api/devenv/queue/park or /resume (verb), to "" leaving it out.
func parkCall(t *testing.T, e *review.ReviewEnv, verb, key, to string) devEnvRevoked {
	t.Helper()
	body := map[string]any{"key": key}
	if to != "" {
		body["to"] = to
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/devenv/queue/"+verb, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("%s %v: %d %s", verb, body, rec.Code, rec.Body)
	}
	return testkit.Decode[devEnvRevoked](t, rec)
}

// writeParkQueue writes dev.queue: DEMO-8 waiting for the window deploy + test and DEMO-9 for the
// baseline, each parked since parked ago unless 0.
func writeParkQueue(t *testing.T, e *review.ReviewEnv, now time.Time, parked8, parked9 time.Duration) {
	t.Helper()
	at := func(d time.Duration) string { return timex.RFC3339(now.Add(-d)) }
	mark := func(d time.Duration) string {
		if d == 0 {
			return ""
		}
		return fmt.Sprintf(`,"parked":%q`, at(d))
	}
	testkit.WriteFile(t, filepath.Join(e.Tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-8","reason":"deploy + test","since":%q,"seen":%q%s},`+
		`{"ticket":"DEMO-9","reason":"baseline","since":%q,"seen":%q%s}]`, at(time.Hour), at(0), mark(parked8), at(time.Hour), at(0), mark(parked9)))
}

// Park and resume run the tool's commands as they are, refusing a bad key or place; once one went
// through for a ticket in line, or parked, its sessions are told (none here: the notice says so, for
// the user to give), in the window the ticket waits for; parking a ticket parked already, resuming one
// in line, or a command the tool refused tells nobody. A revoke to parked tells the holder's sessions
// to stop using dev and wait on, parked.
func TestDevEnvParkAndResume(t *testing.T) {
	e := review.NewReviewEnv(t)
	devEnvOn(t, e)
	for _, tc := range []struct {
		path string
		body map[string]any
	}{
		{"/api/devenv/queue/park", map[string]any{"key": "../DEMO-8"}},
		{"/api/devenv/queue/park", map[string]any{"key": ""}},
		{"/api/devenv/queue/resume", map[string]any{"key": "-x"}},
		{"/api/devenv/queue/resume", map[string]any{"key": "DEMO-8", "to": "middle"}},
		{"/api/devenv/queue/resume", map[string]any{"key": "DEMO-8", "to": "0"}},
		{"/api/devenv/queue/resume", map[string]any{"key": "DEMO-8", "to": "none"}},
		{"/api/devenv/queue/resume", map[string]any{"key": "DEMO-8", "to": "parked"}},
		{"/api/devenv/revoke", map[string]any{"key": "DEMO-7", "to": "park"}},
	} {
		if rec := testkit.Call(t, e.Mux, "POST", tc.path, tc.body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s %v: %d %s, want 400", tc.path, tc.body, rec.Code, rec.Body)
		}
	}
	now := time.Now()
	writeParkQueue(t, e, now, 0, 10*time.Minute)
	none := "DEMO-8 has no live Claude session in Workbench's terminals to tell"
	res := parkCall(t, e, "park", "DEMO-8", "")
	if n := res.Notice; !res.OK || res.Output != "dev queue: DEMO-8 parked, apart from the line, until ticket queue resume DEMO-8" || n == nil ||
		n.State != noticeNone || n.Detail != none || n.Text != parkText(e.Srv.Cfg.EffectiveDevEnv(), "tix", "DEMO-8", "deploy + test", false) {
		t.Errorf("a park: %+v, notice %+v", res, res.Notice)
	}
	if res := parkCall(t, e, "park", "DEMO-9", ""); !res.OK || res.Notice != nil {
		t.Errorf("a park of a ticket parked already: %+v", res)
	}
	if res := parkCall(t, e, "park", "DEMO-1", ""); res.OK || res.Notice != nil || res.Output != "tix: DEMO-1 is not in the dev queue" {
		t.Errorf("a park the tool refuses: %+v", res)
	}
	res = parkCall(t, e, "resume", "DEMO-9", "front")
	if n := res.Notice; !res.OK || res.Output != "dev queue: DEMO-9 resumed, back in line at #2 of 2 (front)" || n == nil ||
		n.Text != resumeText(e.Srv.Cfg.EffectiveDevEnv(), "tix", "DEMO-9", "baseline", false) {
		t.Errorf("a resume: %+v, notice %+v", res, res.Notice)
	}
	if res := parkCall(t, e, "resume", "DEMO-8", ""); !res.OK || res.Notice != nil {
		t.Errorf("a resume of a ticket in line: %+v", res)
	}
	devEnvLockOf(t, e, now, "DEMO-7", "deploy + test", false)
	res = revoke(t, e, "DEMO-7", "parked")
	if n := res.Notice; !res.OK || !strings.Contains(res.Output, "DEMO-7 is parked in the queue") || n == nil ||
		n.Text != parkedRevokeText(e.Srv.Cfg.EffectiveDevEnv(), "tix", "DEMO-7", "deploy + test", false) {
		t.Errorf("a revoke to parked: %+v, notice %+v", res, res.Notice)
	}
	want := []string{"queue park DEMO-8", "queue park DEMO-9", "queue park DEMO-1", "queue resume DEMO-9 --to front", "queue resume DEMO-8 --to back",
		"lock revoke DEMO-7 --to parked"}
	if calls := testkit.Joined(testkit.Invocations(t, e.CLILog)); !slices.Equal(calls, want) {
		t.Errorf("ticket calls:\n%q\nwant %q", calls, want)
	}
}

// A park is typed into the ticket's session as a revoke is; one queued while the session waits for an
// answer is dropped once the user resumes the ticket, whose own notice then waits its turn, and that
// one is dropped once the ticket took the lock up.
func TestDevEnvParkNoticeDeliveredQueuedAndDropped(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	ctx := context.Background()
	writeParkQueue(t, e, clock.Now(), 0, 0)
	_, typed := e.Drawn(t, tc, "DEMO-8-1", "DEMO-8", filepath.Join(e.Spaces, "DEMO-8"), "idle.txt", terminal.ClaudeIdle, clock.Now())
	res := parkCall(t, e, "park", "DEMO-8", "")
	if n := res.Notice; n.State != noticeDelivered || !slices.Equal(noticeRows(n.Sessions), []string{"DEMO-8 DEMO-8-1 delivered: typed into its idle claude"}) {
		t.Fatalf("notice %+v", n)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != parkText(e.Srv.Cfg.EffectiveDevEnv(), "tix", "DEMO-8", "deploy + test", false) {
		t.Errorf("claude got %q", got[0])
	}

	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-8-1"))
	e.Drawn(t, tc, "DEMO-8-1", "DEMO-8", filepath.Join(e.Spaces, "DEMO-8"), "permission.txt", terminal.ClaudeWaiting, clock.Now())
	writeParkQueue(t, e, clock.Now(), 0, 0)
	if res := parkCall(t, e, "park", "DEMO-8", ""); res.Notice.State != noticeQueued {
		t.Fatalf("a park while the session asks: %+v", res.Notice)
	}
	writeParkQueue(t, e, clock.Now(), time.Minute, 0)
	if res := parkCall(t, e, "resume", "DEMO-8", ""); res.Notice.State != noticeQueued {
		t.Fatalf("a resume while the session asks: %+v", res.Notice)
	}
	want := []string{"DEMO-8 DEMO-8-1 dropped: dropped, as the user resumed DEMO-8 in the dev queue",
		"DEMO-8 DEMO-8-1 queued: queued while it waits for an answer (permission prompt)"}
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, want) {
		t.Fatalf("notices %q\nwant %q", got, want)
	}
	devEnvLockOf(t, e, clock.Now(), "DEMO-8", "deploy + test", false)
	writeParkQueue(t, e, clock.Now(), 0, 0)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(ctx)
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); got[1] != "DEMO-8 DEMO-8-1 dropped: dropped, as DEMO-8 holds the dev lock" {
		t.Errorf("once DEMO-8 took the lock up: %q", got)
	}
}

// A park's notice no longer applies once its ticket is back in line or out of the queue; a resume's
// once its ticket took the lock up, was parked again or left the queue, but not while the lock is only
// handed to it in its turn; a revoke's to parked as a revoke's.
func TestDevEnvParkNoticesMoot(t *testing.T) {
	t.Parallel()
	parked := ledger.DevEnvWaiter{Ticket: "DEMO-8", Parked: "2026-10-20T20:00:00Z"}
	inLine := ledger.DevEnvWaiter{Ticket: "DEMO-8"}
	held := func(granted bool) *ledger.DevEnvLock {
		return &ledger.DevEnvLock{Ticket: "DEMO-8", Since: "2026-10-20T20:00:00Z", State: ledger.LockActive, Granted: granted}
	}
	park, resume, revoked := ledger.DevEnvNotice{Kind: noticePark, Ticket: "DEMO-8"}, ledger.DevEnvNotice{Kind: noticeResume, Ticket: "DEMO-8"}, ledger.DevEnvNotice{Kind: noticeRevoke, Ticket: "DEMO-8"}
	for _, tc := range []struct {
		n    ledger.DevEnvNotice
		s    *ledger.DevEnvState
		want string
	}{
		{park, &ledger.DevEnvState{Queue: []ledger.DevEnvWaiter{parked}}, ""},
		{park, &ledger.DevEnvState{Queue: []ledger.DevEnvWaiter{inLine}}, "dropped, as DEMO-8 is no longer parked in the dev queue"},
		{park, nil, "dropped, as DEMO-8 is no longer parked in the dev queue"},
		{resume, &ledger.DevEnvState{Queue: []ledger.DevEnvWaiter{inLine}}, ""},
		{resume, &ledger.DevEnvState{Lock: held(true)}, ""},
		{resume, &ledger.DevEnvState{Lock: held(false)}, "dropped, as DEMO-8 holds the dev lock"},
		{resume, &ledger.DevEnvState{Queue: []ledger.DevEnvWaiter{parked}}, "dropped, as DEMO-8 is parked in the dev queue again"},
		{resume, &ledger.DevEnvState{Queue: []ledger.DevEnvWaiter{{Ticket: "DEMO-9"}}}, "dropped, as DEMO-8 is no longer in the dev queue"},
		{revoked, &ledger.DevEnvState{Queue: []ledger.DevEnvWaiter{parked}}, ""},
		{revoked, &ledger.DevEnvState{Lock: held(false)}, "dropped, as DEMO-8 holds the dev lock again"},
	} {
		if got := moot(tc.n, tc.s, "dev"); got != tc.want {
			t.Errorf("%s in %+v: %q, want %q", tc.n.Kind, tc.s, got, tc.want)
		}
	}
}

// Park… on the holder while its session waits for an answer queues the notice of the revoke that parks
// it. Resumed before that session heard of it, the ticket's session is told the revoke as one in line
// hears it, in place of both: to stop using dev and to wait for the lock again, and never after that
// that it is parked.
func TestDevEnvResumeAfterAQueuedParkedRevoke(t *testing.T) {
	e, tc := newLockEnv(t)
	clock := e.Clock()
	devEnvLockOf(t, e, clock.Now(), "DEMO-7", "deploy + test", false)
	e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "permission.txt", terminal.ClaudeWaiting, clock.Now())
	if res := revoke(t, e, "DEMO-7", "parked"); res.Notice == nil || res.Notice.State != noticeQueued {
		t.Fatalf("a revoke to parked while the session asks: %+v", res.Notice)
	}
	queue := filepath.Join(e.Tickets, "dev.queue")
	devEnvLockOf(t, e, clock.Now(), "DEMO-8", "deploy + test", true)
	testkit.WriteFile(t, queue, fmt.Sprintf(`[{"ticket":"DEMO-7","reason":"deploy + test","since":%[1]q,"seen":%[1]q,"parked":%[1]q}]`, timex.RFC3339(clock.Now())))

	// The user answers the session, which works on, and resumes DEMO-7.
	terminal.MustTmux(t, tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	_, typed := e.Drawn(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, "busy.txt", terminal.ClaudeBusy, clock.Now())
	terminal.InputLogOf(e.Srv).Note("DEMO-7-claude", clock.Now())
	inLine := revokeOf(e, "DEMO-7", "deploy + test", false)
	if res := parkCall(t, e, "resume", "DEMO-7", ""); !res.OK || res.Notice == nil || res.Notice.State != noticeDelivered || res.Notice.Text != inLine {
		t.Fatalf("the resume: %+v", res.Notice)
	}
	testkit.WriteFile(t, queue, fmt.Sprintf(`[{"ticket":"DEMO-7","reason":"deploy + test","since":%[1]q,"seen":%[1]q}]`, timex.RFC3339(clock.Now())))
	clock.Add(review.ReviewQuiet + time.Second)
	TicketOpsOf(e.Srv).devEnv.dispatchOnce(context.Background())
	if got := testkit.TypedLines(t, typed, 1); !slices.Equal(got, []string{inLine}) {
		t.Errorf("the session was told %q, want only %q", got, inLine)
	}
	want := []string{"DEMO-7 DEMO-7-claude delivered: typed while it works: Claude Code runs it once its turn ends"}
	if got := noticeRows(TicketOpsOf(e.Srv).devEnvNotices()); !slices.Equal(got, want) {
		t.Errorf("notices %q, want %q", got, want)
	}
}

// A server with no dev env at its start runs the dispatcher all the same, idle: a dev env that appears
// while it runs, as one the ticket plugin's config gives, is dispatched with no restart.
func TestDevEnvDispatcherIdlesWithoutDevEnv(t *testing.T) {
	e := review.NewReviewEnv(t)
	q := TicketOpsOf(e.Srv).devEnv
	q.nudges = true
	if e.Srv.Cfg.EffectiveDevEnv() != nil || !q.dispatching {
		t.Fatalf("no dev env: dev env %+v, dispatching %v", e.Srv.Cfg.EffectiveDevEnv(), q.dispatching)
	}
	q.dispatchOnce(context.Background())
	if !q.looked.IsZero() {
		t.Error("the dispatcher looked at a lock with no dev env")
	}
	devEnvOn(t, e)
	q.nudges = true
	q.dispatchOnce(context.Background())
	if q.looked.IsZero() {
		t.Error("the dispatcher did not look at the lock of the dev env that appeared")
	}
}
