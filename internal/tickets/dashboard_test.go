package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/jira"
	keyspkg "github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
	transcriptpkg "github.com/svadlamudi/workbench/internal/transcript"
)

const sidH = "88888888-8888-4888-8888-888888888888"
const sidJ = "99999999-9999-4999-8999-999999999999" // DEMO-1's session without a transcript
const sidL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" // a launch the ledger never heard of, with no transcript

func sessionRow(id, agent, state, detail, ticket, from, workspace string) string {
	return strings.Join([]string{id, agent, state, detail, ticket, from, workspace}, " | ")
}

func sessionRows(ss []*board.DashSession) []string {
	var rows []string
	for _, s := range ss {
		rows = append(rows, sessionRow(s.ID, s.Agent, s.State, s.Detail, s.Ticket, s.TicketFrom, s.Workspace))
	}
	return rows
}

func findSession(ss []*board.DashSession, id string) *board.DashSession {
	for _, s := range ss {
		if s.ID == id {
			return s
		}
	}
	return nil
}

func findTicket(ts []*board.DashTicket, key string) *board.DashTicket {
	for _, t := range ts {
		if t.Key == key {
			return t
		}
	}
	return nil
}

func TestDashboardSessions(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	got := e.Build(dashDays)
	want := []string{
		sessionRow(testkit.SidB, "claude", keyspkg.DashWaiting, "permission prompt", "DEMO-1", "tmux", e.ws("DEMO-1")),
		sessionRow("tmux:demo-1-codex-1", "codex", keyspkg.DashWorking, "output", "DEMO-1", "inferred", e.ws("DEMO-1")),
		sessionRow(testkit.SidF, "claude", keyspkg.DashStarting, "launching", "NEW-9", "tmux", e.ws("NEW-9")),
		sessionRow(testkit.SidC, "claude", keyspkg.DashIdle, "background shell", "", "", filepath.Join(e.root, "proj")),
		sessionRow(testkit.SidA, "claude", keyspkg.DashIdle, "background: 2 workflows", "DEMO-1", "ledger", e.ws("DEMO-1")),
		sessionRow("tmux:demo-1-sh-1", "shell", keyspkg.DashIdle, "shell", "DEMO-1", "inferred", e.ws("DEMO-1")),
		sessionRow(testkit.SidD, "claude", keyspkg.DashIdle, "interrupted", "", "", ""),
		sessionRow(testkit.SidE, "claude", keyspkg.DashExited, "exit 1", "DEMO-3", "ledger", e.ws("DEMO-3")),
	}
	if rows := sessionRows(got.Sessions); !slices.Equal(rows, want) {
		t.Fatalf("sessions:\n%s\nwant:\n%s", strings.Join(rows, "\n"), strings.Join(want, "\n"))
	}
	b := findSession(got.Sessions, testkit.SidB) // joined by the tmux field Claude records
	if b.Tmux == nil || b.Tmux.PaneID != "%3" || b.Attach != "tmux -L cbt-test attach -t =DEMO-1-claude" ||
		b.RuntimeID != "" || b.Transcript.Turn != transcriptpkg.TurnAsking || b.Status != terminal.ClaudeWaiting || b.WaitingFor != "permission prompt" ||
		b.Since != timex.RFC3339(testkit.DashNow.Add(-time.Minute)) || b.Resume != "" {
		t.Errorf("B = %+v", b)
	}
	if a := findSession(got.Sessions, testkit.SidA); a.Tmux != nil || a.Attach != "" || a.RuntimeID != "rt-ended" || a.Kind != "interactive" ||
		a.Transcript.Title != "DEMO-1 widget work" || a.LastActive != timex.RFC3339(testkit.DashNow.Add(-8*time.Minute)) {
		t.Errorf("A = %+v", a)
	}
	if c := findSession(got.Sessions, testkit.SidC); c.Tmux != nil || c.Kind != "bg" || c.Transcript != nil {
		t.Errorf("C = %+v", c)
	}
	if d := findSession(got.Sessions, testkit.SidD); d.Tmux == nil || d.Tmux.Session != "adhoc-sh-1" { // joined through its parent shell
		t.Errorf("D = %+v", d)
	}
	if e := findSession(got.Sessions, testkit.SidE); e.Resume != "claude --resume "+testkit.SidE || e.Transcript.Turn != transcriptpkg.TurnTool ||
		e.Since != timex.RFC3339(testkit.DashNow.Add(-10*time.Minute)) || e.Attach != "tmux -L cbt-test attach -t =DEMO-3-claude" {
		t.Errorf("E = %+v", e)
	}
	if f := findSession(got.Sessions, testkit.SidF); f.Since != timex.RFC3339(testkit.DashNow.Add(-2*time.Second)) || f.Transcript != nil {
		t.Errorf("F = %+v", f)
	}
	if sh := findSession(got.Sessions, "tmux:demo-1-sh-1"); sh.Tmux.PaneID != "%6" {
		t.Errorf("the shell session shows pane %s, want the active %%6", sh.Tmux.PaneID)
	}
}

func TestDashboardTickets(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	got := e.Build(dashDays)
	var keys []string
	for _, tk := range got.Tickets {
		keys = append(keys, tk.Key)
	}
	if want := []string{"DEMO-1", "NEW-9", "DEMO-3", "DEMO-2"}; !slices.Equal(keys, want) { // by last activity
		t.Fatalf("tickets = %v, want %v", keys, want)
	}

	d1 := findTicket(got.Tickets, "DEMO-1")
	if !slices.Equal(d1.Flags, []string{"needs-you", "hook-blocked"}) || d1.JiraURL == nil || d1.Column != "in-progress" ||
		d1.Deploy == nil || !d1.Deploy.OnDevEnv || d1.DevEnvLock != "active" || d1.Hook.BlockedSummary != "web/a.ts:3 hoist the literal" ||
		d1.LastActivity != timex.RFC3339(testkit.DashNow.Add(-time.Second)) {
		t.Errorf("DEMO-1 = %+v", d1)
	}
	if want := (board.DashTicketSpace{Path: e.ws("DEMO-1"), Exists: true, Repos: []string{"web", "worker"}, ProjectID: "demo-1"}); !reflect.DeepEqual(d1.Space, want) {
		t.Errorf("DEMO-1 space = %+v", d1.Space)
	}
	if r := d1.Repos; len(r) != 2 || r[0].Name != "web" || !r[0].WorktreeExists || !r[0].InSpace || r[1].Name != "worker" || r[1].WorktreeExists {
		t.Errorf("DEMO-1 repos = %+v", r)
	}
	// G was resumed as H, which has no transcript of its own; J has none either.
	wantSessions := []string{testkit.SidB, "tmux:demo-1-codex-1", testkit.SidA, "tmux:demo-1-sh-1", testkit.SidG, sidJ}
	if ids := dashSessionIDs(d1.Sessions); !slices.Equal(ids, wantSessions) {
		t.Errorf("DEMO-1 sessions = %v, want %v", ids, wantSessions)
	}
	if g := findSession(d1.Sessions, testkit.SidG); g.State != keyspkg.DashExited || g.Detail != "process gone" || g.Resume != "claude --resume "+testkit.SidG ||
		g.RuntimeID != sidH || g.TicketFrom != "ledger" || g.LastActive != timex.RFC3339(testkit.DashNow.Add(-26*time.Hour)) {
		t.Errorf("G = %+v", g)
	}
	if j := findSession(d1.Sessions, sidJ); j.Detail != "no transcript" || j.Resume != "" || j.LastActive != "2026-10-12T09:00:00Z" {
		t.Errorf("J = %+v", j)
	}

	if n9 := findTicket(got.Tickets, "NEW-9"); n9.Status != "starting" || n9.Column != "in-progress" || n9.Space.Exists ||
		n9.JiraURL != nil || len(n9.Flags) != 0 || !slices.Equal(dashSessionIDs(n9.Sessions), []string{testkit.SidF}) {
		t.Errorf("NEW-9 = %+v", n9)
	}

	d3 := findTicket(got.Tickets, "DEMO-3") // merged: its old block and red checks no longer matter
	if !slices.Equal(d3.Flags, []string{"jira-mismatch", "cleanup"}) || d3.JiraURL != nil || d3.Mismatch != "board merged, Jira still In Progress" ||
		d3.Hook.BlockedAt == nil || !slices.Equal(dashSessionIDs(d3.Sessions), []string{testkit.SidE}) {
		t.Errorf("DEMO-3 = %+v", d3)
	}
	if r := d3.Repos[0]; !r.WorktreeExists || !r.InSpace || r.PR == nil || r.PR.Number != 9 || r.PR.State != "MERGED" || *r.PR.MergedAt != "2026-10-14T14:00:00Z" {
		t.Errorf("DEMO-3 repo = %+v, pr %+v", r, r.PR)
	}

	d2 := findTicket(got.Tickets, "DEMO-2")
	if !slices.Equal(d2.Flags, []string{"ci-red", "review-stale"}) || d2.Title != "Rename the button" || d2.Deploy != nil ||
		d2.Repos[0].PR.Number != 7 || d2.Repos[0].WorktreeExists {
		t.Errorf("DEMO-2 = %+v", d2)
	}
	if ids := dashSessionIDs(d2.Sessions); !slices.Equal(ids, []string{testkit.SidK}) || d2.Sessions[0].Resume != "claude --resume "+testkit.SidK {
		t.Errorf("DEMO-2 sessions = %v", ids)
	}

	if got.DoneOlder != 1 {
		t.Errorf("doneOlder = %d, want 1 for DEMO-4, done in January", got.DoneOlder)
	}
	if all := e.Build(dashMaxDays); findTicket(all.Tickets, "DEMO-4") == nil || all.DoneOlder != 0 {
		t.Errorf("DEMO-4, done in January, is missing from the full list (doneOlder %d)", all.DoneOlder)
	}
	// DEMO-3, merged yesterday, is left out of today's list without counting: the Done lane never shows it
	if today := e.Build(0); findTicket(today.Tickets, "DEMO-3") != nil || today.DoneOlder != 1 {
		t.Errorf("days=0: DEMO-3 listed %v, doneOlder = %d, want 1", findTicket(today.Tickets, "DEMO-3") != nil, today.DoneOlder)
	}
}

// A folder of the spaces dir named after a ledger ticket is marked so, whether the Board lists the
// ticket or not (DEMO-4, done in January, is past its days): the client routes its Clean Up to the
// ticket's own. A key-named folder with no ledger entry, and an ask space, are not marked.
func TestDashboardSpacesMarkLedgerTickets(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	for _, dir := range []string{"DEMO-4/web", "DEMO-9/web"} {
		if err := os.MkdirAll(filepath.Join(e.spaces, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	got := e.Build(dashDays)
	marked := map[string]bool{}
	for _, s := range got.Spaces {
		marked[s.Key] = s.Ticket
	}
	want := map[string]bool{"DEMO-1": true, "DEMO-3": true, "DEMO-4": true, "DEMO-9": false}
	if !reflect.DeepEqual(marked, want) || findTicket(got.Tickets, "DEMO-4") != nil {
		t.Errorf("marked = %v, want %v; DEMO-4 listed %v", marked, want, findTicket(got.Tickets, "DEMO-4") != nil)
	}
}

func TestDashboardSourcesAndSecrets(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	got := e.Build(dashDays)
	want := []dashSpace{{Key: "DEMO-1", Path: e.ws("DEMO-1"), ProjectID: "demo-1", Ticket: true}, {Key: "DEMO-3", Path: e.ws("DEMO-3"), Ticket: true}}
	if !reflect.DeepEqual(got.Spaces, want) {
		t.Errorf("spaces = %+v", got.Spaces)
	}
	if got.DevEnv == nil || got.DevEnv.Deployed.Ticket != "DEMO-1" || got.DevEnv.Lock.State != "active" {
		t.Errorf("dev = %+v", got.DevEnv)
	}
	// The ledger's .jira-untracked.json is the ticket CLI's own: the untracked work comes from the
	// To Do lane, which a dashboard without the ticket routes has none of.
	if got.Untracked != nil || got.GeneratedAt != timex.RFC3339(testkit.DashNow) {
		t.Errorf("untracked = %+v, generatedAt = %s", got.Untracked, got.GeneratedAt)
	}
	data, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"messagingSocketPath", "claude-messaging.sock", "key-file-secret"} {
		if strings.Contains(string(data), secret) {
			t.Errorf("the payload holds %q", secret)
		}
	}
	for id, p := range e.Srv.Projects {
		if !p.LastUsed().IsZero() {
			t.Errorf("project %s was touched: the dashboard must not start indexing", id)
		}
	}
}

// A dead pane whose transcript a live process (say, a resume in another terminal) has open keeps its
// own id, so ids stay unique.
func TestDashboardDeadPaneOfALiveTranscript(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	pid, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.sessions, pid, ledger.ClaudeProc{PID: pid, SessionID: testkit.SidE, ProcStart: start, Kind: "interactive", Status: terminal.ClaudeIdle})
	e.transcript(t, "tool-pending.jsonl", testkit.SidE, testkit.DashNow.Add(-time.Minute))
	e.panes = []board.TmuxPane{{Socket: "cbt-test", Session: "DEMO-3-claude", PaneID: "%1", Kind: "claude", ClaudeSession: testkit.SidE, Dead: true}}
	got := e.Build(dashDays)
	want := []string{
		sessionRow(testkit.SidE, "claude", keyspkg.DashIdle, "your turn", "DEMO-3", "ledger", e.ws("DEMO-3")),
		sessionRow("tmux:DEMO-3-claude", "claude", keyspkg.DashExited, "exited", "DEMO-3", "ledger", e.ws("DEMO-3")),
	}
	if rows := sessionRows(got.Sessions); !slices.Equal(rows, want) {
		t.Errorf("sessions:\n%s\nwant:\n%s", strings.Join(rows, "\n"), strings.Join(want, "\n"))
	}
	if d3 := findTicket(got.Tickets, "DEMO-3"); !slices.Equal(dashSessionIDs(d3.Sessions), []string{testkit.SidE, "tmux:DEMO-3-claude"}) {
		t.Errorf("DEMO-3 sessions = %v", dashSessionIDs(d3.Sessions))
	}
	if pane := findSession(got.Sessions, "tmux:DEMO-3-claude"); pane.Resume != "" || pane.Transcript == nil {
		t.Errorf("the dead pane offers %q, transcript %v", pane.Resume, pane.Transcript)
	}
}

// The dashboard shows what the terminals run, transcripts and workspaces, so it exists only where the
// terminals do: on loopback, or with allow_remote_terminals.
func TestRegisterDashboard_OnlyWhereTerminalsAre(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		listen string
		allow  bool
		want   bool
	}{
		{"127.0.0.1:7878", false, true},
		{"localhost:7878", false, true},
		{"[::1]:7878", false, true},
		{"0.0.0.0:7878", false, false},
		{"192.168.1.5:7878", false, false},
		{"0.0.0.0:7878", true, true},
		{"", false, false},
	} {
		mux := http.NewServeMux()
		registerDashboard(server.ServerWith(&configpkg.Config{Listen: tc.listen, AllowRemoteTerminals: tc.allow}), mux)
		_, pattern := mux.Handler(httptest.NewRequest("GET", "/api/dashboard", nil))
		if got := pattern == "GET /api/dashboard"; got != tc.want {
			t.Errorf("listen %q, allow_remote_terminals %v: registered = %v, want %v", tc.listen, tc.allow, got, tc.want)
		}
	}
}

// Resume is offered only for a conversation that exists: a claude quit before its first prompt left
// no transcript, and `claude --resume` of it fails.
func TestDashboardResumeNeedsATranscript(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	e.transcript(t, "ended.jsonl", testkit.SidA, testkit.DashNow.Add(-time.Hour))
	exit0 := 0
	e.panes = []board.TmuxPane{
		{Socket: "cbt-test", Session: "talked-claude-1", PaneID: "%1", Kind: "claude", Role: "adhoc", ClaudeSession: testkit.SidA,
			Dead: true, DeadStatus: &exit0, Active: true},
		{Socket: "cbt-test", Session: "quiet-claude-1", PaneID: "%2", Kind: "claude", Role: "adhoc", ClaudeSession: sidL,
			Dead: true, DeadStatus: &exit0, Active: true},
	}
	got := e.Build(dashDays)
	if s := findSession(got.Sessions, testkit.SidA); s == nil || s.State != keyspkg.DashExited || s.Resume != "claude --resume "+testkit.SidA {
		t.Errorf("the session with a conversation: %+v", s)
	}
	if s := findSession(got.Sessions, sidL); s == nil || s.State != keyspkg.DashExited || s.Resume != "" || s.Attach == "" {
		t.Errorf("the session without one: %+v", s)
	}
}

// A dead pane has no current path, so its session takes the directory from its transcript, where
// claude --resume finds the conversation: the board can tell it lives outside its ticket's
// workspace and offer Move. A dead pane that still names its path keeps that.
func TestDashboardDeadPaneTakesTheTranscriptsDirectory(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	e.transcript(t, "conversation.jsonl", testkit.SidA, testkit.DashNow.Add(-time.Hour))
	exit0 := 0
	e.panes = []board.TmuxPane{{Socket: "cbt-test", Session: "DEMO-3-claude-5", PaneID: "%1", Kind: "claude", Role: "adhoc", Ticket: "DEMO-3",
		ClaudeSession: testkit.SidA, Dead: true, DeadStatus: &exit0, Active: true}}
	if s := findSession(e.Build(dashDays).Sessions, testkit.SidA); s == nil || s.CWD != "/src/web" || s.Resume != "claude --resume "+testkit.SidA {
		t.Errorf("the dead pane's session: %+v", s)
	}
	e.panes[0].CWD = filepath.Join(e.root, "elsewhere")
	if s := findSession(e.Build(dashDays).Sessions, testkit.SidA); s == nil || s.CWD != filepath.Join(e.root, "elsewhere") {
		t.Errorf("a dead pane naming its path: %+v", s)
	}
}

// A claude that has not registered 20 s after it started is stopped at a prompt of its own, such as
// the folder trust dialog, so it waits for the user.
func TestDashboardClaudeStuckBeforeRegistering(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	sec := func(d time.Duration) int64 { return testkit.DashNow.Add(-d).Unix() }
	e.panes = []board.TmuxPane{
		{Socket: "cbt-test", Session: "fresh-claude-1", PaneID: "%1", Kind: "claude", Role: "adhoc", ClaudeSession: testkit.SidF,
			Command: "claude", Created: sec(5 * time.Second), Active: true},
		{Socket: "cbt-test", Session: "stuck-claude-1", PaneID: "%2", Kind: "claude", Role: "adhoc", ClaudeSession: sidL,
			Command: "claude", Created: sec(time.Minute), Active: true},
	}
	got := e.Build(dashDays)
	want := []string{
		sessionRow(sidL, "claude", keyspkg.DashWaiting, "check the terminal", "", "", ""),
		sessionRow(testkit.SidF, "claude", keyspkg.DashStarting, "launching", "", "", ""),
	}
	if rows := sessionRows(got.Sessions); !slices.Equal(rows, want) {
		t.Fatalf("sessions:\n%s\nwant:\n%s", strings.Join(rows, "\n"), strings.Join(want, "\n"))
	}
	if s := findSession(got.Sessions, sidL); s.Since != timex.RFC3339(testkit.DashNow.Add(-time.Minute)) {
		t.Errorf("waiting since %s", s.Since)
	}

	// The pane's process tells when its claude started; Resume respawns a pane long after the session began
	e.panes[1].PanePID, e.panes[1].Created = 4242, sec(time.Hour)
	e.starts = map[int]time.Time{4242: testkit.DashNow.Add(-3 * time.Second)}
	if s := findSession(e.Build(dashDays).Sessions, sidL); s.State != keyspkg.DashStarting || s.Since != timex.RFC3339(testkit.DashNow.Add(-3*time.Second)) {
		t.Errorf("a respawned claude: %s %q since %s", s.State, s.Detail, s.Since)
	}
}

// A claude whose registry entry is stale, its transcript showing a turn closed since with nothing
// left running, shows what its own pane's screen shows, since that turn, the screen read again only
// after ScreenKept. The registry's status stands without a read for an entry whose transcript shows
// its turn running, a question asked, or workflows left running, for a fresh entry, and for one
// joined to a pane by its conversation's tag alone.
func TestDashboardStaleRegistry(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	ms := func(d time.Duration) int64 { return testkit.DashNow.Add(-d).UnixMilli() }
	type live struct {
		id, status, waitingFor, transcript, pane string
		age                                      time.Duration
		ownPane                                  bool // its pane's process is the claude; else the entry's tmux field names %1, or the pane is tagged with its conversation alone
	}
	lives := []live{
		{testkit.SidA, terminal.ClaudeBusy, "", "closed.jsonl", "%1", 21 * time.Hour, false},
		{testkit.SidB, terminal.ClaudeBusy, "", "closed.jsonl", "%2", time.Minute, true},
		{testkit.SidC, terminal.ClaudeBusy, "", "closed.jsonl", "%3", time.Hour, false},
		{testkit.SidD, terminal.ClaudeWaiting, "permission prompt", "closed.jsonl", "%4", time.Hour, true},
		{testkit.SidE, terminal.ClaudeBusy, "", "ended.jsonl", "%5", 21 * time.Hour, true},
		{testkit.SidF, terminal.ClaudeBusy, "", "tool-pending.jsonl", "%6", 21 * time.Hour, true},
		{testkit.SidG, terminal.ClaudeWaiting, "permission prompt", "asking.jsonl", "%7", time.Hour, true},
	}
	idle := testkit.ScreenFixture(t, "idle.txt")
	e.screens = map[string]string{}
	for _, l := range lives {
		pid, start := testkit.StartSleeper(t)
		p := ledger.ClaudeProc{PID: pid, SessionID: l.id, ProcStart: start, Kind: "interactive", Status: l.status, WaitingFor: l.waitingFor,
			StatusUpdatedAt: ms(l.age)}
		pane := board.TmuxPane{Socket: "cbt-test", Session: "claude-" + l.pane[1:], PaneID: l.pane, PanePID: pid, Kind: "claude", ClaudeSession: l.id, Active: true}
		switch {
		case l.ownPane:
		case l.pane == "%1":
			p.Tmux, pane.PanePID = pane.Session+":@1."+l.pane, 0
		default:
			pane.PanePID = 1
		}
		ledger.WriteProc(t, e.sessions, pid, p)
		e.transcript(t, l.transcript, l.id, testkit.DashNow.Add(-time.Minute))
		e.panes = append(e.panes, pane)
		e.screens[l.pane] = idle
	}
	e.screens["%4"] = testkit.ScreenFixture(t, "busy.txt")
	closedAt := "2026-10-15T11:57:00Z" // closed.jsonl's turn_duration
	got := e.Build(dashDays)
	if a := findSession(got.Sessions, testkit.SidA); a == nil || a.State != keyspkg.DashIdle || a.Detail != "your turn" || a.Status != terminal.ClaudeBusy || a.Since != closedAt {
		t.Errorf("a stale busy entry over an idle screen: %+v", a)
	}
	for _, id := range []string{testkit.SidB, testkit.SidC} {
		if s := findSession(got.Sessions, id); s == nil || s.State != keyspkg.DashWorking {
			t.Errorf("%s shows %+v, want the registry's busy", id, s)
		}
	}
	if d := findSession(got.Sessions, testkit.SidD); d == nil || d.State != keyspkg.DashWorking || d.WaitingFor != "" || d.Since != closedAt {
		t.Errorf("a stale waiting entry over a busy screen: %+v", d)
	}
	if s := findSession(got.Sessions, testkit.SidE); s == nil || s.State != keyspkg.DashIdle || s.Detail != "background: 2 workflows" || s.Since != timex.RFC3339(testkit.DashNow.Add(-21*time.Hour)) {
		t.Errorf("a busy entry whose turn left workflows running: %+v", s)
	}
	if s := findSession(got.Sessions, testkit.SidF); s == nil || s.State != keyspkg.DashWorking || s.Detail != "running Bash" {
		t.Errorf("a busy entry whose turn runs: %+v", s)
	}
	if s := findSession(got.Sessions, testkit.SidG); s == nil || s.State != keyspkg.DashWaiting || s.Detail != "permission prompt" || s.WaitingFor != "permission prompt" {
		t.Errorf("a waiting entry whose question is open: %+v", s)
	}
	slices.Sort(e.screenReads)
	if !slices.Equal(e.screenReads, []string{"%1", "%4"}) {
		t.Errorf("screens read: %q, want those of the stale entries' own panes", e.screenReads)
	}

	e.screens["%1"], e.screens["%4"] = testkit.ScreenFixture(t, "question.txt"), idle
	e.Build(dashDays)
	if len(e.screenReads) != 2 {
		t.Errorf("read again within screenKept: %q", e.screenReads)
	}
	e.d.Mu.Lock()
	got = e.d.Build(context.Background(), testkit.DashNow.Add(terminal.ScreenKept), dashDays)
	e.d.Mu.Unlock()
	if a := findSession(got.Sessions, testkit.SidA); a.State != keyspkg.DashWaiting || a.Detail != detailCheckTerminal || a.WaitingFor != detailCheckTerminal {
		t.Errorf("a stale busy entry over a question: %+v", a)
	}
	if d := findSession(got.Sessions, testkit.SidD); d.State != keyspkg.DashIdle || d.WaitingFor != "" {
		t.Errorf("a stale waiting entry over an idle screen: %+v", d)
	}
}

// The dashboard retags a Claude pane whose claude moved to another conversation, calling tmux only
// then, and only for the pane's own process: a claude started inside the pane is another one.
func TestDashboardRetagsMovedConversations(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	var calls []string
	e.d.retag = func(session, id string) error { calls = append(calls, session+" "+id); return nil }
	pidA, startA := testkit.StartSleeper(t)
	pidC, startC := testkit.StartSleeper(t)
	pidD, startD := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.sessions, pidA, ledger.ClaudeProc{PID: pidA, SessionID: testkit.SidB, ProcStart: startA, Kind: "interactive", Status: terminal.ClaudeIdle})
	ledger.WriteProc(t, e.sessions, pidC, ledger.ClaudeProc{PID: pidC, SessionID: testkit.SidC, ProcStart: startC, Kind: "interactive", Status: terminal.ClaudeIdle})
	ledger.WriteProc(t, e.sessions, pidD, ledger.ClaudeProc{PID: pidD, SessionID: testkit.SidD, ProcStart: startD, Kind: "interactive", Status: terminal.ClaudeIdle,
		Tmux: "nested-claude-1:@1.%3"})
	e.panes = []board.TmuxPane{
		{Socket: "cbt-test", Session: "moved-claude-1", PaneID: "%1", PanePID: pidA, Kind: "claude", ClaudeSession: testkit.SidA, Active: true},
		{Socket: "cbt-test", Session: "same-claude-1", PaneID: "%2", PanePID: pidC, Kind: "claude", ClaudeSession: testkit.SidC, Active: true},
		{Socket: "cbt-test", Session: "nested-claude-1", PaneID: "%3", PanePID: 1, Kind: "claude", ClaudeSession: testkit.SidE, Active: true},
	}
	got := e.Build(dashDays)
	if want := []string{"moved-claude-1 " + testkit.SidB}; !slices.Equal(calls, want) {
		t.Fatalf("retagged %q, want %q", calls, want)
	}
	if s := findSession(got.Sessions, testkit.SidB); s == nil || s.Tmux == nil || s.Tmux.Session != "moved-claude-1" || s.Tmux.ClaudeSession != testkit.SidB {
		t.Errorf("the moved session: %+v", s)
	}
	if s := findSession(got.Sessions, testkit.SidD); s == nil || s.Tmux == nil || s.Tmux.ClaudeSession != testkit.SidE {
		t.Errorf("the nested claude: %+v", s)
	}

	calls, e.panes[0].ClaudeSession = nil, testkit.SidB // what tmux lists from now on
	e.Build(dashDays)
	if len(calls) != 0 {
		t.Errorf("retagged %q with the tags in agreement", calls)
	}

	e.panes[0].ClaudeSession = testkit.SidA
	e.d.retag = func(string, string) error { return errors.New("tmux set-option: no such session") }
	if s := findSession(e.Build(dashDays).Sessions, testkit.SidB); s.Tmux.ClaudeSession != testkit.SidA {
		t.Errorf("after a failed retag the pane shows %s", s.Tmux.ClaudeSession)
	}
}

// The stand-in for a ticket the ledger does not have yet says "starting" only while its session can
// still get the ticket's workflow going.
func TestDashboardPlaceholderTicketStatus(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	if n9 := findTicket(e.Build(dashDays).Tickets, "NEW-9"); n9 == nil || n9.Status != "starting" {
		t.Fatalf("NEW-9 while its session launches: %+v", n9)
	}
	exit1 := 1
	for i := range e.panes {
		if e.panes[i].Session == "NEW-9-claude" {
			e.panes[i].Dead, e.panes[i].DeadStatus, e.panes[i].DeadTime = true, &exit1, testkit.DashNow.Add(-time.Minute).Unix()
		}
	}
	n9 := findTicket(e.Build(dashDays).Tickets, "NEW-9")
	if n9 == nil || n9.Status != "session exited" || n9.Column != "in-progress" || len(n9.Sessions) != 1 || n9.Sessions[0].State != keyspkg.DashExited {
		t.Errorf("NEW-9 after its session exited: %+v", n9)
	}
}

// A review space's session is the review board's: no ticket stands in for the space's folder, which
// sessions started there before were tagged with, and the session carries the space's kind.
func TestDashboardAskspaceSessionsHaveNoTicket(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	testkit.WriteFile(t, filepath.Join(e.ws("review-abc-12"), spacespkg.AskspaceMarker), testkit.RvSpaceMarker)
	e.panes = append(e.panes, board.TmuxPane{Socket: "cbt-test", Session: "review-abc-12-1", PaneID: "%10", Kind: "claude", Role: "adhoc",
		Ticket: "review-abc-12", Workspace: e.ws("review-abc-12"), Command: "sh", Created: testkit.DashNow.Add(-2 * time.Second).Unix(), Active: true})
	got := e.Build(dashDays)
	if r := findTicket(got.Tickets, "review-abc-12"); r != nil {
		t.Errorf("the review space is on the board as a ticket: %+v", r)
	}
	var s *board.DashSession
	for _, x := range got.Sessions {
		if x.Tmux != nil && x.Tmux.Session == "review-abc-12-1" {
			s = x
		}
	}
	if s == nil || s.Askspace != spacespkg.AskspaceKindReview || s.Ticket != "" || s.TicketFrom != "" || s.Workspace != e.ws("review-abc-12") {
		t.Errorf("the review space's session: %+v", s)
	}
	if n9 := findTicket(got.Tickets, "NEW-9"); n9 == nil || n9.Status != "starting" {
		t.Errorf("a ticket space's session still stands in for its ticket: %+v", n9)
	}
}

func TestDashboardHandler(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t).profiled(t)
	e.Srv.Cfg.TmuxSocket = fmt.Sprintf("cbt-names-dash-%d-%d", os.Getpid(), time.Now().UnixNano()) // no server runs there
	e.Srv.Cfg.Listen = "127.0.0.1:7878"
	mux := http.NewServeMux()
	registerDashboard(e.Srv, mux)
	serve := func(method, target string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, target, nil))
		return rec
	}
	rec := serve("GET", "/api/dashboard?days=7")
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("code = %d, content type %q, body = %s", rec.Code, rec.Header().Get("Content-Type"), rec.Body)
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"generatedAt", "devEnv", "sessions", "tickets", "doneOlder", "untracked", "spaces", "refresh"} {
		if _, ok := body[key]; !ok {
			t.Errorf("no %q in %s", key, rec.Body)
		}
	}
	if string(body["sessions"]) != "[]" || string(body["spaces"]) != "[]" {
		t.Errorf("sessions = %s, spaces = %s", body["sessions"], body["spaces"])
	}
	// The dashboard's route alone, without the ticket routes: no refresh, and no local resources either.
	var tickets []map[string]json.RawMessage
	if err := json.Unmarshal(body["tickets"], &tickets); err != nil || len(tickets) == 0 {
		t.Fatalf("tickets = %s, %v", body["tickets"], err)
	}
	if string(body["refresh"]) != "null" || string(tickets[0]["local"]) != "null" {
		t.Errorf("refresh = %s, local = %s", body["refresh"], tickets[0]["local"])
	}
	for _, days := range []string{"abc", "-1", "99999"} {
		if rec := serve("GET", "/api/dashboard?days="+days); rec.Code != http.StatusBadRequest {
			t.Errorf("days=%s: code = %d, want 400", days, rec.Code)
		}
	}
	if rec := serve("POST", "/api/dashboard"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST: code = %d, want 405", rec.Code)
	}
}

// GET /api/dashboard sends a ticket's live sessions once, at the top, the ticket naming each by its
// id, and the ledger's exited ones (in no top-level row) whole; a reader of the JSON gets each ticket
// its sessions back, the listed ones the very top-level ones (perf r36).
func TestDashboardTicketSessionsByID(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	body, err := json.Marshal(e.Build(dashDays))
	if err != nil {
		t.Fatal(err)
	}
	var wire struct {
		Tickets []struct {
			Key      string            `json:"key"`
			Sessions []json.RawMessage `json:"sessions"`
		} `json:"tickets"`
	}
	if err := json.Unmarshal(body, &wire); err != nil {
		t.Fatal(err)
	}
	sent := map[string][]string{} // an id as sent, a whole session as {id}
	for _, tk := range wire.Tickets {
		for _, raw := range tk.Sessions {
			var id string
			if json.Unmarshal(raw, &id) != nil {
				var whole struct{ ID string }
				if err := json.Unmarshal(raw, &whole); err != nil {
					t.Fatal(err)
				}
				id = "{" + whole.ID + "}"
			}
			sent[tk.Key] = append(sent[tk.Key], id)
		}
	}
	want := map[string][]string{
		"DEMO-1": {testkit.SidB, "tmux:demo-1-codex-1", testkit.SidA, "tmux:demo-1-sh-1", "{" + testkit.SidG + "}", "{" + sidJ + "}"},
		"NEW-9":  {testkit.SidF},
		"DEMO-3": {testkit.SidE},
		"DEMO-2": {"{" + testkit.SidK + "}"},
	}
	if !maps.EqualFunc(sent, want, slices.Equal) {
		t.Errorf("ticket sessions as sent = %v, want %v", sent, want)
	}

	var got DashPayload
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}
	for _, tk := range got.Tickets {
		gotIDs, wantIDs := dashSessionIDs(tk.Sessions), []string{}
		for _, id := range want[tk.Key] {
			wantIDs = append(wantIDs, strings.Trim(id, "{}"))
		}
		if !slices.Equal(gotIDs, wantIDs) || slices.ContainsFunc(tk.Sessions, func(s *board.DashSession) bool { return s.State == "" }) {
			t.Errorf("%s read back: sessions %v, want %v, each with its state", tk.Key, gotIDs, wantIDs)
		}
	}
	demo1 := findTicket(got.Tickets, "DEMO-1")
	if demo1 == nil || demo1.Sessions[0] != findSession(got.Sessions, testkit.SidB) {
		t.Errorf("DEMO-1's first session read back is not the top-level %s", testkit.SidB)
	}
}

// GET /api/dashboard says how long each part of its build took (Server-Timing), in order, so that the
// switch-timing recorder can say where a slow build went (perf r35).
func TestDashboardServerTiming(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	rec := httptest.NewRecorder()
	e.d.handle(rec, httptest.NewRequest("GET", "/api/dashboard", nil))
	got := rec.Header().Get("Server-Timing")
	var names []string
	for part := range strings.SplitSeq(got, ", ") {
		name, dur, ok := strings.Cut(part, ";dur=")
		if _, err := strconv.ParseFloat(dur, 64); !ok || err != nil {
			t.Errorf("part %q of %q has no duration", part, got)
		}
		names = append(names, name)
	}
	if want := []string{"lock", "ledger", "spaces", "procs", "panes", "sessions", "devenv", "tickets", "extras"}; !slices.Equal(names, want) {
		t.Errorf("Server-Timing parts = %v, want %v", names, want)
	}
}

// Builds share the caches under the lock; responses are written after it, from values no later build
// changes (go test -race checks).
func TestDashboardConcurrentRequests(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	done := make(chan int)
	for range 8 {
		go func() {
			rec := httptest.NewRecorder()
			e.d.handle(rec, httptest.NewRequest("GET", "/api/dashboard", nil))
			done <- rec.Code
		}()
	}
	for range 8 {
		if code := <-done; code != http.StatusOK {
			t.Errorf("code = %d", code)
		}
	}
}

func TestClaudeState(t *testing.T) {
	t.Parallel()
	turn := func(turn, tool string, workflows, agents int) *board.TranscriptInfo {
		return &board.TranscriptInfo{Turn: turn, PendingTool: tool, PendingWorkflows: workflows, PendingAgents: agents}
	}
	team := func(turn string, teammates, agents int) *board.TranscriptInfo {
		return &board.TranscriptInfo{Turn: turn, PendingTeammates: teammates, PendingAgents: agents}
	}
	for _, tc := range []struct {
		status, waitingFor string
		ti                 *board.TranscriptInfo
		checking           bool
		state, detail      string
	}{
		{terminal.ClaudeWaiting, "permission prompt", nil, false, keyspkg.DashWaiting, "permission prompt"},
		{terminal.ClaudeWaiting, "", nil, false, keyspkg.DashWaiting, "needs input"},
		{terminal.ClaudeShell, "", turn(transcriptpkg.TurnEnded, "", 0, 0), false, keyspkg.DashIdle, "background shell"},
		{terminal.ClaudeIdle, "", turn(transcriptpkg.TurnInterrupted, "", 0, 0), false, keyspkg.DashIdle, "interrupted"},
		{terminal.ClaudeIdle, "", turn(transcriptpkg.TurnEnded, "", 0, 0), false, keyspkg.DashIdle, "your turn"},
		{terminal.ClaudeIdle, "", nil, false, keyspkg.DashIdle, "your turn"},
		// a lead whose turn ended while its teammates (in process: the registry does not count them) or
		// background agents work: the turn's end is its answer, idle, what runs named as background work
		// (bgagent-turn; a session mid-turn below stays working)
		{terminal.ClaudeIdle, "", team(transcriptpkg.TurnEnded, 3, 0), false, keyspkg.DashIdle, "background: 3 teammates"},
		{terminal.ClaudeIdle, "", team(transcriptpkg.TurnEnded, 1, 2), false, keyspkg.DashIdle, "background: 1 teammate, 2 agents"},
		{terminal.ClaudeIdle, "", team(transcriptpkg.TurnEnded, 0, 1), false, keyspkg.DashIdle, "background: 1 agent"},
		{terminal.ClaudeIdle, "", team(transcriptpkg.TurnInterrupted, 2, 0), false, keyspkg.DashIdle, "interrupted"},
		{terminal.ClaudeWaiting, "permission prompt", team(transcriptpkg.TurnEnded, 2, 0), false, keyspkg.DashWaiting, "permission prompt"},
		{terminal.ClaudeBusy, "", team(transcriptpkg.TurnEnded, 2, 0), true, keyspkg.DashIdle, "background: 2 teammates"},
		{terminal.ClaudeBusy, "", team(transcriptpkg.TurnTool, 2, 0), false, keyspkg.DashWorking, "running a tool"},
		{terminal.ClaudeBusy, "", nil, false, keyspkg.DashWorking, ""},
		{terminal.ClaudeBusy, "", turn(transcriptpkg.TurnEnded, "", 2, 0), true, keyspkg.DashIdle, "background: 2 workflows"},
		{terminal.ClaudeBusy, "", turn(transcriptpkg.TurnEnded, "", 1, 1), false, keyspkg.DashIdle, "background: 1 workflow, 1 agent"},
		{terminal.ClaudeBusy, "", turn(transcriptpkg.TurnEnded, "", 0, 3), false, keyspkg.DashIdle, "background: 3 agents"},
		{terminal.ClaudeBusy, "", turn(transcriptpkg.TurnEnded, "", 0, 0), true, keyspkg.DashWorking, "ticket check running"},
		{terminal.ClaudeBusy, "", turn(transcriptpkg.TurnEnded, "", 0, 0), false, keyspkg.DashWorking, "stop hook or background task"},
		{terminal.ClaudeBusy, "", turn(transcriptpkg.TurnTool, "Bash", 0, 0), false, keyspkg.DashWorking, "running Bash"},
		{terminal.ClaudeBusy, "", turn(transcriptpkg.TurnResponding, "", 0, 0), false, keyspkg.DashWorking, "responding"},
		{"compacting", "", nil, false, keyspkg.DashWorking, "compacting"},
	} {
		state, detail := claudeState(&ledger.ClaudeProc{Status: tc.status, WaitingFor: tc.waitingFor}, tc.ti, tc.checking)
		if state != tc.state || detail != tc.detail {
			t.Errorf("%s %+v checking=%v: %s %q, want %s %q", tc.status, tc.ti, tc.checking, state, detail, tc.state, tc.detail)
		}
	}
}

func TestPaneState(t *testing.T) {
	t.Parallel()
	now := testkit.DashNow
	code, signal := 2, 9
	fresh, stuck, old := now.Add(-launchWait), now.Add(-launchWait-time.Second), now.Add(-time.Hour)
	for _, tc := range []struct {
		pane          board.TmuxPane
		ti            *board.TranscriptInfo
		launched      time.Time
		state, detail string
	}{
		{board.TmuxPane{Kind: "claude", Dead: true, DeadStatus: &code}, nil, old, keyspkg.DashExited, "exit 2"},
		{board.TmuxPane{Kind: "shell", Dead: true, DeadSignal: &signal}, nil, old, keyspkg.DashExited, "signal 9"},
		{board.TmuxPane{Kind: "codex", Dead: true}, nil, old, keyspkg.DashExited, "exited"},
		{board.TmuxPane{Kind: "claude"}, nil, time.Time{}, keyspkg.DashStarting, "launching"},
		{board.TmuxPane{Kind: "claude"}, nil, fresh, keyspkg.DashStarting, "launching"},
		{board.TmuxPane{Kind: "claude"}, nil, stuck, keyspkg.DashWaiting, "check the terminal"},
		{board.TmuxPane{Role: "ticket"}, nil, fresh, keyspkg.DashStarting, "launching"},
		{board.TmuxPane{Role: "ticket"}, nil, stuck, keyspkg.DashWaiting, "check the terminal"},
		{board.TmuxPane{Kind: "ticket"}, nil, fresh, keyspkg.DashStarting, "launching"},
		{board.TmuxPane{Kind: "claude"}, &board.TranscriptInfo{Turn: transcriptpkg.TurnAsking, PendingTool: "AskUserQuestion"}, fresh, keyspkg.DashWaiting, "input needed"},
		{board.TmuxPane{Kind: "claude"}, &board.TranscriptInfo{Turn: transcriptpkg.TurnEnded}, fresh, keyspkg.DashIdle, "your turn"},
		{board.TmuxPane{Kind: "claude"}, &board.TranscriptInfo{Turn: transcriptpkg.TurnEnded, PendingAgents: 2}, fresh, keyspkg.DashIdle, "background: 2 agents"},
		{board.TmuxPane{Kind: "claude"}, &board.TranscriptInfo{Turn: transcriptpkg.TurnEnded, PendingTeammates: 2, PendingWorkflows: 1}, fresh, keyspkg.DashIdle, "background: 2 teammates, 1 workflow"},
		{board.TmuxPane{Kind: "claude"}, &board.TranscriptInfo{Turn: transcriptpkg.TurnTool, PendingTool: "Bash"}, fresh, keyspkg.DashWorking, "running Bash"},
		{board.TmuxPane{Kind: "claude"}, &board.TranscriptInfo{Turn: transcriptpkg.TurnTool, PendingTool: "Bash"}, stuck, keyspkg.DashWaiting, "check the terminal"}, // resumed, at the trust dialog
		{board.TmuxPane{Kind: "codex", Activity: now.Add(-time.Second).Unix()}, nil, old, keyspkg.DashWorking, "output"},
		{board.TmuxPane{Kind: "codex", Activity: now.Add(-time.Minute).Unix()}, nil, old, keyspkg.DashIdle, "no recent output"},
		{board.TmuxPane{Kind: "shell", Command: "sh"}, nil, old, keyspkg.DashIdle, "shell"},
		{board.TmuxPane{Command: "-sh"}, nil, old, keyspkg.DashIdle, "shell"},
		{board.TmuxPane{Kind: "shell", Command: "make"}, nil, old, keyspkg.DashWorking, "running make"},
	} {
		if state, detail := paneState(&tc.pane, tc.ti, now, tc.launched); state != tc.state || detail != tc.detail {
			t.Errorf("%+v %+v launched %s: %s %q, want %s %q", tc.pane, tc.ti, tc.launched, state, detail, tc.state, tc.detail)
		}
	}
}

func TestTicketOf(t *testing.T) {
	t.Parallel()
	b := &DashBuild{SpacesDir: "/ws", Known: map[string]bool{"DEMO-1": true, "PROJ-1003": true},
		ledgerKeys: map[string]string{"s1": "DEMO-1"}}
	for _, tc := range []struct {
		s         board.DashSession
		key, from string
	}{
		{board.DashSession{ID: "s1", Tmux: &board.TmuxPane{Ticket: "OTHER-2"}}, "DEMO-1", "ledger"},
		{board.DashSession{ID: "x", Transcript: &board.TranscriptInfo{RuntimeID: "s1"}}, "DEMO-1", "ledger"},
		{board.DashSession{ID: "x", Tmux: &board.TmuxPane{Ticket: "OTHER-2"}}, "OTHER-2", "tmux"},
		{board.DashSession{CWD: "/ws/PROJ-1003/web/web"}, "PROJ-1003", "inferred"},
		{board.DashSession{CWD: "/src/web/.claude/worktrees/DEMO-1"}, "DEMO-1", "inferred"},
		{board.DashSession{Tmux: &board.TmuxPane{Workspace: "/ws/DEMO-1"}}, "DEMO-1", "inferred"},
		{board.DashSession{CWD: "/ws/OTHER-2"}, "", ""},
		{board.DashSession{CWD: "/src/ws/DEMO-1"}, "", ""},
		{board.DashSession{Transcript: &board.TranscriptInfo{Title: "Fix UTF-8 output for DEMO-1"}}, "DEMO-1", "inferred"},
		{board.DashSession{Transcript: &board.TranscriptInfo{Title: "UTF-8 and SHA-256 everywhere"}}, "", ""},
	} {
		if key, from := b.TicketOf(&tc.s); key != tc.key || from != tc.from {
			t.Errorf("%+v: %q %q, want %q %q", tc.s, key, from, tc.key, tc.from)
		}
	}
}

func TestParseTmuxPanes(t *testing.T) {
	t.Parallel()
	line := func(vals map[string]string) string {
		parts := make([]string, len(terminal.TmuxPaneFields))
		for i, f := range terminal.TmuxPaneFields {
			parts[i] = vals[f]
		}
		return strings.Join(parts, "\x1f")
	}
	out := line(map[string]string{"session_name": "DEMO-1-claude", "pane_id": "%3", "pane_pid": "4242",
		"pane_current_command": "claude", "pane_current_path": "/src/web", "pane_title": "✳ DEMO-1", "pane_dead": "0",
		"window_bell_flag": "1", "window_activity": "1792000000", "session_attached": "1", "session_created": "1791990000",
		"window_active": "1", "pane_active": "1", "@cb_workspace": "/ws/DEMO-1", "@cb_ticket": "DEMO-1", "@cb_kind": "claude",
		"@cb_role": "ticket", "@cb_claude_session": testkit.SidB}) + "\n" +
		line(map[string]string{"session_name": "gone", "pane_id": "%4", "pane_pid": "4243", "pane_current_command": "sh",
			"pane_dead": "1", "pane_dead_status": "3", "pane_dead_time": "1792000100", "window_active": "1", "pane_active": "0"}) + "\n" +
		"a line without the fields\n"
	three := 3
	want := []board.TmuxPane{
		{Socket: "cbt-x", Session: "DEMO-1-claude", PaneID: "%3", Workspace: "/ws/DEMO-1", Ticket: "DEMO-1", Kind: "claude",
			Role: "ticket", ClaudeSession: testkit.SidB, PanePID: 4242, Command: "claude", CWD: "/src/web", Title: "✳ DEMO-1",
			Bell: true, Activity: 1792000000, Attached: 1, Created: 1791990000, Active: true},
		{Socket: "cbt-x", Session: "gone", PaneID: "%4", PanePID: 4243, Command: "sh", Dead: true, DeadStatus: &three, DeadTime: 1792000100},
	}
	if got := terminal.ParseTmuxPanes("cbt-x", out); !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
}

// TestListTmuxPanes runs a private tmux server, as the terminals do, with no UTF-8 locale, as under
// launchd, and then reads it with a PATH that lacks tmux, as launchd's may: the panes and their
// screens are read with the terminals' tmux (FindTmux).
func TestListTmuxPanes(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux is not installed")
	}
	t.Setenv("LC_ALL", "C")
	socket := fmt.Sprintf("cbt-names-dash-%d-%d", os.Getpid(), time.Now().UnixNano())
	tmux := func(args ...string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "tmux", append([]string{"-u", "-f", os.DevNull, "-L", socket}, args...)...)
		cmd.Env = terminal.TmuxClientEnv()
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("tmux %v: %v\n%s", args, err, out)
		}
	}
	ctx := context.Background()
	if panes, err := terminal.ListTmuxPanes(ctx, socket); panes != nil || err != nil {
		t.Fatalf("with no server: %v, %v", panes, err)
	}
	t.Cleanup(func() {
		cmd := exec.Command("tmux", "-L", socket, "kill-server")
		cmd.Env = terminal.TmuxClientEnv()
		_ = cmd.Run()
		_ = os.Remove(filepath.Join("/tmp", fmt.Sprintf("tmux-%d", os.Getuid()), socket))
	})
	tmux("new-session", "-d", "-s", "T-1-claude", "-x", "80", "-y", "24", "--", "sleep", "30")
	for _, opt := range [][2]string{{"@cb_kind", "claude"}, {"@cb_ticket", "T-1"}, {"@cb_workspace", "/ws/T-1"},
		{"@cb_role", "ticket"}, {"@cb_claude_session", testkit.SidF}} {
		tmux("set-option", "-t", "=T-1-claude:", opt[0], opt[1])
	}
	tmux("select-pane", "-t", "=T-1-claude:", "-T", "✳ Résumé")
	tmux("set-option", "-wg", "remain-on-exit", "on")
	tmux("set-hook", "-g", "pane-died", "wait-for -S pane-died")
	tmux("new-session", "-d", "-s", "gone", "--", "sh", "-c", "exit 3")
	tmux("wait-for", "pane-died")

	panes, err := terminal.ListTmuxPanes(ctx, socket)
	if err != nil || len(panes) != 2 {
		t.Fatalf("panes = %+v, %v", panes, err)
	}
	if p := panes[0]; p.Session != "T-1-claude" || p.Kind != "claude" || p.Ticket != "T-1" || p.Workspace != "/ws/T-1" ||
		p.Role != "ticket" || p.ClaudeSession != testkit.SidF || p.Title != "✳ Résumé" || p.PanePID <= 1 || p.Dead ||
		!strings.HasPrefix(p.PaneID, "%") || p.Socket != socket || p.Created == 0 || !p.Active {
		t.Errorf("live pane = %+v", p)
	}
	if p := panes[1]; p.Session != "gone" || !p.Dead || p.DeadStatus == nil || *p.DeadStatus != 3 || p.DeadTime == 0 {
		t.Errorf("dead pane = %+v", p)
	}

	t.Setenv("PATH", t.TempDir())
	if terminal.FindTmux() != "" {
		if again, err := terminal.ListTmuxPanes(ctx, socket); err != nil || len(again) != 2 {
			t.Errorf("with no tmux on PATH: panes = %+v, %v", again, err)
		}
		if _, err := captureTmuxPane(ctx, socket, panes[0].PaneID); err != nil {
			t.Errorf("with no tmux on PATH: %v", err)
		}
	}
}

func TestAttachHint(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ socket, session, want string }{
		{"workbench", "PROJ-1003-claude", "tmux -L workbench attach -t =PROJ-1003-claude"},
		{"my socket", "it's", `tmux -L 'my socket' attach -t '=it'\''s'`},
	} {
		if got := attachHint(tc.socket, tc.session); got != tc.want {
			t.Errorf("attachHint(%q, %q) = %s, want %s", tc.socket, tc.session, got, tc.want)
		}
	}
}

func dashSessionIDs(ss []*board.DashSession) []string {
	var ids []string
	for _, s := range ss {
		ids = append(ids, s.ID)
	}
	return ids
}

// awaiting-review has a board column of its own, and a payload without the ticket routes has no
// To Do lane.
func TestDashboardAwaitingReview(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	testkit.WriteFile(t, filepath.Join(e.tickets, "DEMO-7.json"), `{"key": "DEMO-7", "status": "awaiting-review", "updated": "2026-10-15T11:00:00Z"}`)
	got := e.Build(dashDays)
	if d7 := findTicket(got.Tickets, "DEMO-7"); d7 == nil || d7.Status != "awaiting-review" || d7.Column != "awaiting-review" || len(d7.Flags) != 0 {
		t.Errorf("DEMO-7 = %+v", d7)
	}
	if got.Todo != nil {
		t.Errorf("todo = %+v", got.Todo)
	}
}

// A ticket holding a lock handed over to it holds it pending until its session takes it up; a
// ticket waiting for the lock has its place in the queue while its waiter polls, and none once that
// stopped, as the payload's queue says.
func TestDashboardDevEnvQueue(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t).profiled(t)
	at := func(d time.Duration) string { return timex.RFC3339(testkit.DashNow.Add(d)) }
	testkit.WriteFile(t, filepath.Join(e.tickets, "dev.lock"), fmt.Sprintf(`{"ticket":"DEMO-2","reason":"deploy + test","since":%q,"expires":%q,"granted":true}`,
		at(-time.Minute), at(4*time.Minute)))
	testkit.WriteFile(t, filepath.Join(e.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-3","reason":"","since":%q,"seen":%q},`+
		`{"ticket":"DEMO-1","reason":"baseline","since":%q,"seen":%q}]`, at(-time.Hour), at(-time.Hour), at(-30*time.Minute), at(-2*time.Second)))
	got := e.Build(dashDays)
	for key, want := range map[string]struct {
		lock  string
		queue int
	}{"DEMO-2": {ledger.LockPending, 0}, "DEMO-1": {"", 1}, "DEMO-3": {"", 0}} {
		if tk := findTicket(got.Tickets, key); tk == nil || tk.DevEnvLock != want.lock || tk.DevEnvQueue != want.queue {
			t.Errorf("%s: %+v, want lock %q, place %d", key, tk, want.lock, want.queue)
		}
	}
	if q := ledger.WaiterRows(got.DevEnv.Queue); !slices.Equal(q, []string{`DEMO-3 "" alive=false #-`, `DEMO-1 "baseline" alive=true #1`}) || !got.DevEnv.Lock.Granted {
		t.Errorf("dev = %+v, queue %q", got.DevEnv, q)
	}
	data, err := json.Marshal(got.DevEnv)
	if err != nil || !strings.Contains(string(data), `"granted":true,"idle":false,"state":"active","session":{"state":"gone"}},"queue":[{"ticket":"DEMO-3","reason":"","since":"2026-10-15T11:00:00Z",`+
		`"seen":"2026-10-15T11:00:00Z","kept":"","ended":"","passed":"","parked":"","session":false,"polling":false,"lives":false,"alive":false,"pos":null}`) ||
		strings.Contains(string(data), "notices") {
		t.Errorf("JSON %s, %v", data, err)
	}
}

// A ticket the user parked in the queue has no place there, whatever its waiter's polls, and its card
// says since when it is parked; the waiters behind it are numbered as though it were not there.
func TestDashboardDevEnvQueueParked(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t).profiled(t)
	at := func(d time.Duration) string { return timex.RFC3339(testkit.DashNow.Add(d)) }
	testkit.WriteFile(t, filepath.Join(e.tickets, "dev.lock"), fmt.Sprintf(`{"ticket":"DEMO-2","reason":"deploy + test","since":%q,"expires":%q}`, at(-time.Minute), at(time.Hour)))
	testkit.WriteFile(t, filepath.Join(e.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-3","reason":"","since":%q,"seen":%q,"parked":%q},`+
		`{"ticket":"DEMO-1","reason":"baseline","since":%q,"seen":%q}]`, at(-time.Hour), at(-time.Hour), at(-50*time.Minute), at(-30*time.Minute), at(-2*time.Second)))
	got := e.Build(dashDays)
	for key, want := range map[string]struct {
		queue  int
		parked string
	}{"DEMO-3": {0, at(-50 * time.Minute)}, "DEMO-1": {1, ""}} {
		if tk := findTicket(got.Tickets, key); tk == nil || tk.DevEnvQueue != want.queue || tk.DevEnvParked != want.parked {
			t.Errorf("%s: %+v, want place %d, parked %q", key, tk, want.queue, want.parked)
		}
	}
	if q := ledger.WaiterRows(got.DevEnv.Queue); !slices.Equal(q, []string{`DEMO-3 "" alive=true #-`, `DEMO-1 "baseline" alive=true #1`}) {
		t.Errorf("queue %q", q)
	}
}

// The holder's session as the board's sessions say it: DEMO-1's own session in the terminals, waiting
// for a permission, before its other claude at work; a ticket whose only claude runs outside the
// terminals has that one, and that one before a side claude of the ticket waiting in the terminals once
// the ledger registered it to the ticket; one with none left is gone, since its last claude ended.
func TestDashboardDevEnvHolder(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	at := func(d time.Duration) string { return timex.RFC3339(testkit.DashNow.Add(d)) }
	lock := func(key string) {
		testkit.WriteFile(t, filepath.Join(e.tickets, "dev.lock"), fmt.Sprintf(`{"ticket":%q,"reason":"deploy + test","since":%q,"expires":%q}`, key, at(-time.Hour), at(time.Hour)))
	}
	lock("DEMO-1")
	got := e.Build(dashDays).DevEnv.Lock.Session
	if want := (ledger.DevEnvHolder{State: keyspkg.DashWaiting, Detail: "permission prompt", Since: at(-time.Minute), ID: testkit.SidB, Name: "DEMO-1-claude", Tmux: "DEMO-1-claude"}); got == nil || *got != want {
		t.Errorf("DEMO-1's own session: %+v, want %+v", got, want)
	}

	pid, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.sessions, pid, ledger.ClaudeProc{PID: pid, SessionID: "d2d2d2d2-0000-4000-8000-000000000002", CWD: e.ws("DEMO-2"), ProcStart: start,
		Kind: "interactive", Name: "outside-2", Status: terminal.ClaudeBusy, StatusUpdatedAt: testkit.DashNow.Add(-3 * time.Minute).UnixMilli()})
	lock("DEMO-2")
	if got := e.Build(dashDays).DevEnv.Lock.Session; got == nil || got.State != keyspkg.DashWorking || got.Name != "outside-2" || got.Tmux != "" || got.Since != at(-3*time.Minute) {
		t.Errorf("DEMO-2's claude outside the terminals: %+v", got)
	}
	e.panes = append(e.panes, board.TmuxPane{Socket: "cbt-test", Session: "DEMO-2-side", PaneID: "%10", Kind: "claude", Role: "adhoc", Ticket: "DEMO-2",
		Workspace: e.ws("DEMO-2"), Command: "claude", Created: testkit.DashNow.Add(-time.Hour).Unix(), Active: true})
	if got := e.Build(dashDays).DevEnv.Lock.Session; got == nil || got.State != keyspkg.DashWaiting || got.Tmux != "DEMO-2-side" {
		t.Errorf("a side claude of DEMO-2 waiting, its claude outside not registered to it: %+v", got)
	}
	testkit.WriteFile(t, filepath.Join(e.tickets, "sessions", "d2d2d2d2-0000-4000-8000-000000000002"), "DEMO-2\n")
	if got := e.Build(dashDays).DevEnv.Lock.Session; got == nil || got.State != keyspkg.DashWorking || got.Name != "outside-2" {
		t.Errorf("DEMO-2's session registered to it, outside the terminals, before its side claude waiting: %+v", got)
	}

	lock("DEMO-3")
	if got := e.Build(dashDays).DevEnv.Lock.Session; got == nil || *got != (ledger.DevEnvHolder{State: ledger.HolderGone, Since: at(-10 * time.Minute)}) {
		t.Errorf("DEMO-3, its claude's pane dead for 10 minutes: %+v", got)
	}
}

// A waiter whose wait is not running keeps its place while its ticket has a live Claude session, as
// the CLI tells them: registered to it, or working in its space; its place is numbered among the
// live waiters, passed over or not.
func TestDashboardDevEnvQueueKeptBySession(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t).profiled(t)
	at := func(d time.Duration) string { return timex.RFC3339(testkit.DashNow.Add(d)) }
	registered, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.sessions, registered, ledger.ClaudeProc{PID: registered, SessionID: "e3e3e3e3-0000-4000-8000-000000000003", CWD: "/elsewhere", ProcStart: start, Kind: "interactive"})
	testkit.WriteFile(t, filepath.Join(e.tickets, "sessions", "e3e3e3e3-0000-4000-8000-000000000003"), "DEMO-3\n")
	inSpace, start := testkit.StartSleeper(t)
	ledger.WriteProc(t, e.sessions, inSpace, ledger.ClaudeProc{PID: inSpace, SessionID: "e4e4e4e4-0000-4000-8000-000000000004", CWD: filepath.Join(e.ws("DEMO-2"), "web"), ProcStart: start, Kind: "bg"})
	testkit.WriteFile(t, filepath.Join(e.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-3","reason":"","since":%q,"seen":%q,"ended":%q},`+
		`{"ticket":"DEMO-9","reason":"","since":%q,"seen":%q},{"ticket":"DEMO-2","reason":"","since":%q,"seen":%q,"ended":%q,"passed":%q}]`,
		at(-time.Hour), at(-time.Hour), at(-50*time.Minute), at(-time.Hour), at(-time.Hour), at(-30*time.Minute), at(-20*time.Minute), at(-10*time.Minute), at(-10*time.Minute)))
	got := e.Build(dashDays)
	if q := ledger.WaiterRows(got.DevEnv.Queue); !slices.Equal(q, []string{`DEMO-3 "" alive=true #1`, `DEMO-9 "" alive=false #-`, `DEMO-2 "" alive=true #2`}) {
		t.Errorf("queue %q", q)
	}
	if w := got.DevEnv.Queue[2]; !w.Session || w.Polling || w.Passed != at(-10*time.Minute) || w.Ended != at(-10*time.Minute) || findTicket(got.Tickets, "DEMO-2").DevEnvQueue != 2 {
		t.Errorf("DEMO-2, passed over, kept by its session: %+v", w)
	}
}

// A finished ticket without a completed date is listed whatever the window, as `ticket board` lists
// it, and counts in no doneOlder.
func TestDashboardFinishedWithoutCompleted(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	testkit.WriteFile(t, filepath.Join(e.tickets, "DEMO-8.json"), `{"key": "DEMO-8", "status": "merged", "completed": null, "updated": "2026-01-15T11:00:00Z"}`)
	testkit.WriteFile(t, filepath.Join(e.tickets, "DEMO-9.json"), `{"key": "DEMO-9", "status": "done", "updated": "2026-01-15T11:00:00Z"}`)
	for _, days := range []int{dashDays, 0} {
		got := e.Build(days)
		for _, key := range []string{"DEMO-8", "DEMO-9"} {
			if tk := findTicket(got.Tickets, key); tk == nil || tk.Column != "done" {
				t.Errorf("days=%d: %s = %+v", days, key, tk)
			}
		}
		if got.DoneOlder != 1 {
			t.Errorf("days=%d: doneOlder = %d, want 1 for DEMO-4, done in January", days, got.DoneOlder)
		}
	}
}

// An nt- ticket is marked noTicket and has no Jira link or Jira state, even where its ledger entry
// says otherwise; so is the stand-in for one whose session Workbench launched.
func TestDashboardNoTicket(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	testkit.WriteFile(t, filepath.Join(e.tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "title": "Fix the login redirect", "status": "parked",
		"jira": "notes/nt-fix-login-brief.md", "updated": "2026-10-15T09:00:00Z"}`)
	testkit.WriteFile(t, filepath.Join(e.tickets, "nt-odd.json"), `{"key": "nt-odd", "status": "research", "jira": "https://example.atlassian.net/browse/nt-odd",
		"jira_sync": {"status": "Done", "category": "done", "summary": "Not this"}}`)
	e.panes = []board.TmuxPane{{Socket: "cbt-test", Session: "nt-new-1", PaneID: "%1", PanePID: 4242, Ticket: "nt-new", Kind: "claude", Role: "ticket",
		Workspace: e.ws("nt-new"), Command: "claude", Created: testkit.DashNow.Unix(), Activity: testkit.DashNow.Unix(), Active: true}}
	tickets := e.Build(dashDays).Tickets
	for _, tc := range []struct{ key, title, column string }{
		{"nt-fix-login", "Fix the login redirect", "parked"},
		{"nt-odd", "", "in-progress"},
		{"nt-new", "", "in-progress"},
	} {
		tk := findTicket(tickets, tc.key)
		if tk == nil || !tk.NoTicket || tk.JiraURL != nil || tk.Jira != nil || tk.Mismatch != "" || slices.Contains(tk.Flags, "jira-mismatch") ||
			tk.Title != tc.title || tk.Column != tc.column {
			t.Errorf("%s: %+v", tc.key, tk)
		}
	}
	if demo := findTicket(tickets, "DEMO-1"); demo == nil || demo.NoTicket || demo.JiraURL == nil {
		t.Errorf("a Jira ticket: %+v", demo)
	}
	data, err := json.Marshal(findTicket(tickets, "nt-fix-login"))
	if err != nil || !strings.Contains(string(data), `"jiraUrl":null,"noTicket":true`) {
		t.Errorf("JSON %s, %v", data, err)
	}
}

// A ticket whose agent never ran sends "sessions":[], not null: the page reads an empty list as
// never run, and null as a session that stopped.
func TestDashboardTicketWithoutSessions(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	testkit.WriteFile(t, filepath.Join(e.tickets, "DEMO-7.json"), `{"key": "DEMO-7", "status": "research", "updated": "2026-10-15T09:00:00Z"}`)
	testkit.WriteFile(t, filepath.Join(e.tickets, "DEMO-6.json"), `{"key": "DEMO-6", "status": "research", "updated": "2026-10-15T09:00:00Z", "sessions": {}}`)
	tickets := e.Build(dashDays).Tickets
	for _, key := range []string{"DEMO-7", "DEMO-6"} {
		data, err := json.Marshal(findTicket(tickets, key))
		if err != nil || !strings.Contains(string(data), `"sessions":[]`) {
			t.Errorf("%s: JSON %s, %v", key, data, err)
		}
	}
}

// untrackedKeys is the keys of the untracked work, in its order.
func untrackedKeys(u *untrackedWork) []string {
	var keys []string
	for _, i := range u.Issues {
		keys = append(keys, i.Key)
	}
	return keys
}

// The untracked work is the To Do lane's issues Jira has in progress, whole and in the lane's order,
// as of the lane's fetch: an issue Open in Jira, or of no category, is not one, nor an epic, which
// the Board shows as its section, by its type or as an epic it lists whatever its type is called, nor
// one in the workflow's merged status, Ready to Ship; a lane that failed to fetch again gives the last
// good issues it kept. Without a merged status, an issue in any status Jira has in progress is one.
func TestUntrackedOf(t *testing.T) {
	t.Parallel()
	w := configpkg.ExampleWorkflow(t)
	if u := untrackedIn(nil, nil, w); u != nil {
		t.Errorf("before the first fetch: %+v", u)
	}
	review := jira.TodoIssue{Key: "DEMO-7", Summary: "Fix the chip", Status: "In Review", Category: jira.CategoryInProgress, Type: "Bug",
		Updated: "2026-10-19T12:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-7", Parent: &board.IssueParent{Key: "DEMO-1", Summary: "Board", Type: "Epic"}}
	working := jira.TodoIssue{Key: "DEMO-9", Summary: "Track on board", Status: "In Progress", Category: jira.CategoryInProgress, Type: "Story"}
	lane := &jira.JiraTodo{Checked: "2026-10-19T12:00:06Z", OK: false, Error: "twg: the token expired", Issues: []jira.TodoIssue{
		{Key: "DEMO-8", Summary: "Not started", Status: "To Do", Category: jira.CategoryNew},
		review,
		{Key: "DEMO-10", Summary: "Unknown status"},
		{Key: "DEMO-1", Summary: "Board", Status: "In Progress", Category: jira.CategoryInProgress, Type: "Epic"},
		{Key: "DEMO-2", Summary: "Initiative of old", Status: "In Progress", Category: jira.CategoryInProgress, Type: "Feature"},
		{Key: "DEMO-11", Summary: "Merged", Status: "Ready to Ship", Category: jira.CategoryInProgress, Type: "Task"},
		working,
	}}
	epics := []*jira.DashEpic{{Key: "DEMO-1"}, {Key: "DEMO-2"}}
	want := &untrackedWork{Checked: lane.Checked, Issues: []jira.TodoIssue{review, working}}
	if got := untrackedIn(lane, epics, w); !reflect.DeepEqual(got, want) {
		t.Errorf("untracked:\n%+v\nwant:\n%+v", got, want)
	}
	if got := untrackedIn(lane, nil, w); !slices.Equal(untrackedKeys(got), []string{"DEMO-7", "DEMO-2", "DEMO-9"}) {
		t.Errorf("before the epics were read: %v", untrackedKeys(got))
	}
	generic := (&configpkg.Config{Builtin: &configpkg.SettingDefaults{}}).EffectiveJiraWorkflow()
	if got := untrackedIn(lane, epics, generic); !slices.Equal(untrackedKeys(got), []string{"DEMO-7", "DEMO-11", "DEMO-9"}) {
		t.Errorf("without a merged status: %v", untrackedKeys(got))
	}
	data, err := json.Marshal(untrackedIn(&jira.JiraTodo{Checked: lane.Checked, Issues: lane.Issues[:1]}, epics, w))
	if err != nil || !strings.Contains(string(data), `"issues":[]`) {
		t.Errorf("none in progress: %s, %v", data, err)
	}
}

// A merged ticket whose issue Jira has in the workflow's staged status is in the staged column; with no
// staged status there is no such column.
func TestDashboardStagingColumn(t *testing.T) {
	t.Parallel()
	w := configpkg.ExampleWorkflow(t)
	staged := &ledger.JiraSync{Status: "Released", Category: "indeterminate"}
	for _, tc := range []struct {
		name string
		t    ledger.LedgerTicket
		want string
	}{
		{"merged, Jira Released", ledger.LedgerTicket{Status: keyspkg.StatusMerged, JiraSync: staged}, ledger.ColumnStaging},
		{"merged, Jira released", ledger.LedgerTicket{Status: keyspkg.StatusMerged, JiraSync: &ledger.JiraSync{Status: " released"}}, ledger.ColumnStaging},
		{"merged, Jira Ready to Ship", ledger.LedgerTicket{Status: keyspkg.StatusMerged, JiraSync: &ledger.JiraSync{Status: "Ready to Ship"}}, "done"},
		{"merged, Jira not read", ledger.LedgerTicket{Status: keyspkg.StatusMerged}, "done"},
		{"done, Jira Released", ledger.LedgerTicket{Status: keyspkg.StatusDone, JiraSync: staged}, "done"},
		{"in review, Jira Released", ledger.LedgerTicket{Status: "in-review", JiraSync: staged}, "in-review"},
	} {
		if got := configpkg.BoardColumn(tc.t, w); got != tc.want {
			t.Errorf("%s: boardColumn = %q, want %q", tc.name, got, tc.want)
		}
	}
	generic := (&configpkg.Config{Builtin: &configpkg.SettingDefaults{}}).EffectiveJiraWorkflow()
	if got := configpkg.BoardColumn(ledger.LedgerTicket{Status: keyspkg.StatusMerged, JiraSync: staged}, generic); got != "done" {
		t.Errorf("no staged status: boardColumn = %q", got)
	}
}

// Without a dev env the dashboard reads none of its files: no lock, queue or deploy.
func TestDashboardWithoutADevEnv(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	terminal.SetConfig(t, e.Srv, func(c *configpkg.Config) { c.DevEnv = &configpkg.DevEnvConfig{} })
	got := e.Build(dashDays)
	if d1 := findTicket(got.Tickets, "DEMO-1"); got.DevEnv != nil || d1.Deploy != nil || d1.DevEnvLock != "" || d1.DevEnvQueue != 0 {
		t.Errorf("dev env %+v, DEMO-1 deploy %+v, lock %q", got.DevEnv, d1.Deploy, d1.DevEnvLock)
	}
}

func TestSandboxOf(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		in   *ledger.LedgerSandbox
		want *board.DashSandbox
	}{
		{name: "none", in: nil, want: nil},
		{name: "no id", in: &ledger.LedgerSandbox{State: "created"}, want: nil},
		{name: "apps sorted, console kept", in: &ledger.LedgerSandbox{ID: "e1", State: "created", Expires: "2026-10-22T10:00:00Z",
			ConsoleURL: "https://e1-web.example.test", Label: "full",
			Deployed: map[string]ledger.LedgerSandboxDeploy{"web": {Commit: "bbb", At: "t2"}, "api": {Commit: "aaa + uncommitted", At: "t1"}}},
			want: &board.DashSandbox{ID: "e1", State: "created", Expires: "2026-10-22T10:00:00Z", URL: "https://e1-web.example.test", Label: "full",
				Deployed: []board.DashSandboxDeploy{{App: "api", Commit: "aaa + uncommitted", At: "t1"}, {App: "web", Commit: "bbb", At: "t2"}}}},
		{name: "no build yet, script url dropped", in: &ledger.LedgerSandbox{ID: "e2", State: "creating", ConsoleURL: "javascript:alert(1)"},
			want: &board.DashSandbox{ID: "e2", State: "creating", Deployed: []board.DashSandboxDeploy{}}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := sandboxOf(ledger.LedgerTicket{Key: "PROJ-1", Sandbox: c.in}); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("sandboxOf = %+v, want %+v", got, c.want)
			}
		})
	}
}

// A session's helpers go beside its background detail, named where its transcript names them; a
// background shell, or any other detail, has none (bg-hold-approve).
func TestSessionHelpers(t *testing.T) {
	ti := &board.TranscriptInfo{Turn: transcriptpkg.TurnEnded, PendingTeammates: 2, Teammates: []string{"fable-handoff", "fable-ops-skills"}, PendingWorkflows: 1}
	want := []board.Helper{{Name: "fable-handoff", Kind: board.HelperTeammate}, {Name: "fable-ops-skills", Kind: board.HelperTeammate}, {Kind: board.HelperWorkflow}}
	_, detail := claudeState(&ledger.ClaudeProc{Status: terminal.ClaudeIdle}, ti, false)
	if got := helpersOf(detail, ti); detail != "background: 2 teammates, 1 workflow" || !slices.Equal(got, want) {
		t.Errorf("%q: %+v", detail, got)
	}
	for _, detail := range []string{"background shell", "", "running Bash"} {
		if got := helpersOf(detail, ti); got != nil {
			t.Errorf("%q: %+v", detail, got)
		}
	}
}
