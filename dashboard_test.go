package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

var dashNow = ledgerNow

// Session ids of the synthetic Claude dir.
const sidA = "11111111-1111-4111-8111-111111111111" // live, busy after its turn ended: workflows still run
const sidB = "22222222-2222-4222-8222-222222222222" // live, waiting, in DEMO-1's tmux pane
const sidC = "33333333-3333-4333-8333-333333333333" // live, idle with a background shell
const sidD = "44444444-4444-4444-8444-444444444444" // live, idle after an interrupt, started from a shell pane
const sidE = "55555555-5555-4555-8555-555555555555" // exited in DEMO-3's pane
const sidF = "66666666-6666-4666-8666-666666666666" // launching in NEW-9's pane
const sidG = "77777777-7777-4777-8777-777777777777" // DEMO-1's earlier session, later resumed as sidH
const sidH = "88888888-8888-4888-8888-888888888888"
const sidJ = "99999999-9999-4999-8999-999999999999" // DEMO-1's session without a transcript
const sidK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" // registered to DEMO-2 in sessions/ only
const sidL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" // a launch the ledger never heard of, with no transcript

// dashEnv is a synthetic Claude dir, ticket ledger and spaces dir, with the tmux panes, their screens
// (by pane id; another pane's cannot be read) and the process start times a test sets. screenReads
// lists the panes whose screen the dashboard read.
type dashEnv struct {
	root, sessions, projects, tickets, spaces string
	srv                                       *server
	d                                         *dashboard
	panes                                     []tmuxPane
	screens                                   map[string]string
	screenReads                               []string
	starts                                    map[int]time.Time
}

func newDashEnv(t *testing.T) *dashEnv {
	t.Helper()
	root := t.TempDir()
	e := &dashEnv{root: root, sessions: filepath.Join(root, "claude", "sessions"),
		projects: filepath.Join(root, "claude", "projects"), spaces: filepath.Join(root, "ws")}
	for _, dir := range []string{e.sessions, e.projects, e.spaces} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.tickets = copyTickets(t, e.spaces)
	e.srv = &server{cfg: &config{TmuxSocket: "cbt-test", ClaudeSessionsDir: e.sessions, ClaudeProjectsDir: e.projects,
		TicketsDir: e.tickets, SpacesDir: e.spaces}, projects: map[string]*project{}}
	e.d = newDashboard(e.srv)
	e.d.panes = func(context.Context, string) ([]tmuxPane, error) { return slices.Clone(e.panes), nil }
	e.d.screen = func(_ context.Context, _, paneID string) (string, error) {
		e.screenReads = append(e.screenReads, paneID)
		if screen, ok := e.screens[paneID]; ok {
			return screen, nil
		}
		return "", errors.New("can't find pane: " + paneID)
	}
	e.d.hostTable = func(context.Context) (string, error) { return "", nil }
	e.d.started = func(_ context.Context, pids []int, _ time.Time) map[int]time.Time {
		out := map[int]time.Time{}
		for _, pid := range pids {
			if at, ok := e.starts[pid]; ok {
				out[pid] = at
			}
		}
		return out
	}
	return e
}

// transcript installs a fixture as the transcript of session id, last written at mtime.
func (e *dashEnv) transcript(t *testing.T, fixture, id string, mtime time.Time) {
	t.Helper()
	data, err := os.ReadFile(fixtureTranscript(fixture))
	if err != nil {
		t.Fatal(err)
	}
	writeStamped(t, filepath.Join(e.projects, "-src-web", id+".jsonl"), string(data), mtime)
}

func (e *dashEnv) build(days int) *dashPayload {
	e.d.mu.Lock()
	defer e.d.mu.Unlock()
	return e.d.build(context.Background(), dashNow, days)
}

func (e *dashEnv) ws(key string) string { return filepath.Join(e.spaces, key) }

// profiled gives the env's server the example profile's settings and a ticket tool, tix: its dev env
// dev, whose files (dev.json, dev.lock) the ledger has, and its Jira workflow.
func (e *dashEnv) profiled(t *testing.T) *dashEnv {
	t.Helper()
	withExampleProfile(t, e.srv.cfg)
	e.srv.cfg.TicketCLI = filepath.Join(e.root, "bin", "tix")
	return e
}

// demoEnv fills the env: four live Claude processes, transcripts, hook state, two ticket spaces, two
// projects and the panes of the terminals' tmux server, for a server of the example profile (profiled).
func demoEnv(t *testing.T) *dashEnv {
	t.Helper()
	e := newDashEnv(t)
	for _, dir := range []string{"DEMO-1/web", "DEMO-1/worker", "DEMO-3/worker", ".trash"} {
		if err := os.MkdirAll(filepath.Join(e.spaces, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFile(t, filepath.Join(e.spaces, "README.md"), "not a space")
	e.srv.projects["demo-1"] = newProject(&projectConfig{ID: "demo-1", Name: "DEMO-1", Path: e.ws("DEMO-1"), Auto: true}, e.srv)
	e.srv.projects["proj"] = newProject(&projectConfig{ID: "proj", Name: "proj", Path: filepath.Join(e.root, "proj")}, e.srv)

	ms := func(d time.Duration) int64 { return dashNow.Add(-d).UnixMilli() }
	pidA, startA := startSleeper(t)
	pidB, startB := startSleeper(t)
	pidC, startC := startSleeper(t)
	shell, pidD, startD := startShellChild(t)
	writeProc(t, e.sessions, pidA, claudeProc{PID: pidA, SessionID: sidA, CWD: filepath.Join(e.root, "src", "web"),
		ProcStart: startA, Kind: "interactive", Name: "web-1", Status: claudeBusy, StatusUpdatedAt: ms(8 * time.Minute)})
	writeProc(t, e.sessions, pidB, claudeProc{PID: pidB, SessionID: sidB, CWD: filepath.Join(e.root, "src", "web"),
		ProcStart: startB, Kind: "interactive", Name: "DEMO-1", Status: claudeWaiting, WaitingFor: "permission prompt",
		Tmux: "DEMO-1-claude:@1.%3", StatusUpdatedAt: ms(time.Minute)})
	writeProc(t, e.sessions, pidC, claudeProc{PID: pidC, SessionID: sidC, CWD: filepath.Join(e.root, "proj", "sub"),
		ProcStart: startC, Kind: "bg", Status: claudeShell, Tmux: "gone:@9.%99", StatusUpdatedAt: ms(2 * time.Minute)})
	writeProc(t, e.sessions, pidD, claudeProc{PID: pidD, SessionID: sidD, CWD: filepath.Join(e.root, "elsewhere"),
		ProcStart: startD, Kind: "interactive", Status: claudeIdle, StatusUpdatedAt: ms(29 * time.Minute)})
	writeFile(t, filepath.Join(e.sessions, fmt.Sprintf("%d.0123abcd.key", pidA)), "key-file-secret")

	e.transcript(t, "ended.jsonl", sidA, dashNow.Add(-9*time.Minute))
	e.transcript(t, "asking.jsonl", sidB, dashNow.Add(-5*time.Minute))
	e.transcript(t, "interrupted.jsonl", sidD, dashNow.Add(-30*time.Minute))
	e.transcript(t, "tool-pending.jsonl", sidE, dashNow.Add(-20*time.Minute))
	e.transcript(t, "parallel.jsonl", sidG, dashNow.Add(-26*time.Hour))
	e.transcript(t, "responding.jsonl", sidK, dashNow.Add(-100*time.Hour))

	state := filepath.Join(e.tickets, ".state")
	writeStamped(t, filepath.Join(state, "DEMO-1", "passed"), "aaa\n", dashNow.Add(-3*time.Hour))
	writeStamped(t, filepath.Join(state, "DEMO-1", "blocked"), "bbb\n", dashNow.Add(-time.Hour))
	writeStamped(t, filepath.Join(state, "DEMO-1", "blocked.reason"), "DEMO-1 worktree checks failed:\n\n## [web] lint\n- web/a.ts:3 hoist the literal\n", dashNow.Add(-time.Hour))
	writeStamped(t, filepath.Join(state, "DEMO-3", "blocked"), "ccc\n", dashNow.Add(-26*time.Hour)) // a merged ticket's history

	sec := func(d time.Duration) int64 { return dashNow.Add(-d).Unix() }
	exit1 := 1
	e.panes = []tmuxPane{
		{Socket: "cbt-test", Session: "DEMO-1-claude", PaneID: "%3", Kind: "claude", Role: "ticket", Ticket: "DEMO-1",
			Workspace: e.ws("DEMO-1"), ClaudeSession: sidB, Command: "claude", Title: "✳ DEMO-1", Activity: sec(time.Minute), active: true},
		{Socket: "cbt-test", Session: "DEMO-3-claude", PaneID: "%4", Kind: "claude", Role: "ticket", Ticket: "DEMO-3",
			Workspace: e.ws("DEMO-3"), ClaudeSession: sidE, Command: "claude", Dead: true, DeadStatus: &exit1, DeadTime: sec(10 * time.Minute), active: true},
		{Socket: "cbt-test", Session: "NEW-9-claude", PaneID: "%5", Kind: "claude", Role: "ticket", Ticket: "NEW-9",
			Workspace: e.ws("NEW-9"), ClaudeSession: sidF, Command: "sh", Created: sec(2 * time.Second), active: true},
		{Socket: "cbt-test", Session: "demo-1-sh-1", PaneID: "%6", Kind: "shell", Role: "adhoc", Workspace: e.ws("DEMO-1"),
			Command: "sh", Activity: sec(10 * time.Minute), active: true},
		{Socket: "cbt-test", Session: "demo-1-sh-1", PaneID: "%9", Kind: "shell", Role: "adhoc", Workspace: e.ws("DEMO-1"), Command: "vim"},
		{Socket: "cbt-test", Session: "demo-1-codex-1", PaneID: "%7", Kind: "codex", Role: "adhoc", Workspace: e.ws("DEMO-1"),
			Command: "codex", Activity: sec(time.Second)},
		{Socket: "cbt-test", Session: "adhoc-sh-1", PaneID: "%8", Kind: "shell", PanePID: shell, Command: "sh", active: true},
	}
	return e.profiled(t)
}

func sessionRow(id, agent, state, detail, ticket, from, workspace string) string {
	return strings.Join([]string{id, agent, state, detail, ticket, from, workspace}, " | ")
}

func sessionRows(ss []*dashSession) []string {
	var rows []string
	for _, s := range ss {
		rows = append(rows, sessionRow(s.ID, s.Agent, s.State, s.Detail, s.Ticket, s.TicketFrom, s.Workspace))
	}
	return rows
}

func findSession(ss []*dashSession, id string) *dashSession {
	for _, s := range ss {
		if s.ID == id {
			return s
		}
	}
	return nil
}

func findTicket(ts []*dashTicket, key string) *dashTicket {
	for _, t := range ts {
		if t.Key == key {
			return t
		}
	}
	return nil
}

func TestDashboardSessions(t *testing.T) {
	e := demoEnv(t)
	got := e.build(dashDays)
	want := []string{
		sessionRow(sidB, "claude", dashWaiting, "permission prompt", "DEMO-1", "tmux", e.ws("DEMO-1")),
		sessionRow("tmux:demo-1-codex-1", "codex", dashWorking, "output", "DEMO-1", "inferred", e.ws("DEMO-1")),
		sessionRow(sidA, "claude", dashWorking, "background: 2 workflows", "DEMO-1", "ledger", e.ws("DEMO-1")),
		sessionRow(sidF, "claude", dashStarting, "launching", "NEW-9", "tmux", e.ws("NEW-9")),
		sessionRow(sidC, "claude", dashIdle, "background shell", "", "", filepath.Join(e.root, "proj")),
		sessionRow("tmux:demo-1-sh-1", "shell", dashIdle, "shell", "DEMO-1", "inferred", e.ws("DEMO-1")),
		sessionRow(sidD, "claude", dashIdle, "interrupted", "", "", ""),
		sessionRow(sidE, "claude", dashExited, "exit 1", "DEMO-3", "ledger", e.ws("DEMO-3")),
	}
	if rows := sessionRows(got.Sessions); !slices.Equal(rows, want) {
		t.Fatalf("sessions:\n%s\nwant:\n%s", strings.Join(rows, "\n"), strings.Join(want, "\n"))
	}
	b := findSession(got.Sessions, sidB) // joined by the tmux field Claude records
	if b.Tmux == nil || b.Tmux.PaneID != "%3" || b.Attach != "tmux -L cbt-test attach -t =DEMO-1-claude" ||
		b.RuntimeID != "" || b.Transcript.Turn != turnAsking || b.Status != claudeWaiting || b.WaitingFor != "permission prompt" ||
		b.Since != rfc3339(dashNow.Add(-time.Minute)) || b.Resume != "" {
		t.Errorf("B = %+v", b)
	}
	if a := findSession(got.Sessions, sidA); a.Tmux != nil || a.Attach != "" || a.RuntimeID != "rt-ended" || a.Kind != "interactive" ||
		a.Transcript.Title != "DEMO-1 widget work" || a.LastActive != rfc3339(dashNow.Add(-8*time.Minute)) {
		t.Errorf("A = %+v", a)
	}
	if c := findSession(got.Sessions, sidC); c.Tmux != nil || c.Kind != "bg" || c.Transcript != nil {
		t.Errorf("C = %+v", c)
	}
	if d := findSession(got.Sessions, sidD); d.Tmux == nil || d.Tmux.Session != "adhoc-sh-1" { // joined through its parent shell
		t.Errorf("D = %+v", d)
	}
	if e := findSession(got.Sessions, sidE); e.Resume != "claude --resume "+sidE || e.Transcript.Turn != turnTool ||
		e.Since != rfc3339(dashNow.Add(-10*time.Minute)) || e.Attach != "tmux -L cbt-test attach -t =DEMO-3-claude" {
		t.Errorf("E = %+v", e)
	}
	if f := findSession(got.Sessions, sidF); f.Since != rfc3339(dashNow.Add(-2*time.Second)) || f.Transcript != nil {
		t.Errorf("F = %+v", f)
	}
	if sh := findSession(got.Sessions, "tmux:demo-1-sh-1"); sh.Tmux.PaneID != "%6" {
		t.Errorf("the shell session shows pane %s, want the active %%6", sh.Tmux.PaneID)
	}
}

func TestDashboardTickets(t *testing.T) {
	e := demoEnv(t)
	got := e.build(dashDays)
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
		d1.LastActivity != rfc3339(dashNow.Add(-time.Second)) {
		t.Errorf("DEMO-1 = %+v", d1)
	}
	if want := (dashTicketSpace{Path: e.ws("DEMO-1"), Exists: true, Repos: []string{"web", "worker"}, ProjectID: "demo-1"}); !reflect.DeepEqual(d1.Space, want) {
		t.Errorf("DEMO-1 space = %+v", d1.Space)
	}
	if r := d1.Repos; len(r) != 2 || r[0].Name != "web" || !r[0].WorktreeExists || !r[0].InSpace || r[1].Name != "worker" || r[1].WorktreeExists {
		t.Errorf("DEMO-1 repos = %+v", r)
	}
	// G was resumed as H, which has no transcript of its own; J has none either.
	wantSessions := []string{sidB, "tmux:demo-1-codex-1", sidA, "tmux:demo-1-sh-1", sidG, sidJ}
	if ids := dashSessionIDs(d1.Sessions); !slices.Equal(ids, wantSessions) {
		t.Errorf("DEMO-1 sessions = %v, want %v", ids, wantSessions)
	}
	if g := findSession(d1.Sessions, sidG); g.State != dashExited || g.Detail != "process gone" || g.Resume != "claude --resume "+sidG ||
		g.RuntimeID != sidH || g.TicketFrom != "ledger" || g.LastActive != rfc3339(dashNow.Add(-26*time.Hour)) {
		t.Errorf("G = %+v", g)
	}
	if j := findSession(d1.Sessions, sidJ); j.Detail != "no transcript" || j.Resume != "" || j.LastActive != "2026-10-12T09:00:00Z" {
		t.Errorf("J = %+v", j)
	}

	if n9 := findTicket(got.Tickets, "NEW-9"); n9.Status != "starting" || n9.Column != "in-progress" || n9.Space.Exists ||
		n9.JiraURL != nil || len(n9.Flags) != 0 || !slices.Equal(dashSessionIDs(n9.Sessions), []string{sidF}) {
		t.Errorf("NEW-9 = %+v", n9)
	}

	d3 := findTicket(got.Tickets, "DEMO-3") // merged: its old block and red checks no longer matter
	if !slices.Equal(d3.Flags, []string{"jira-mismatch", "cleanup"}) || d3.JiraURL != nil || d3.Mismatch != "board merged, Jira still In Progress" ||
		d3.Hook.BlockedAt == nil || !slices.Equal(dashSessionIDs(d3.Sessions), []string{sidE}) {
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
	if ids := dashSessionIDs(d2.Sessions); !slices.Equal(ids, []string{sidK}) || d2.Sessions[0].Resume != "claude --resume "+sidK {
		t.Errorf("DEMO-2 sessions = %v", ids)
	}

	if got.DoneOlder != 1 {
		t.Errorf("doneOlder = %d, want 1 for DEMO-4, done in January", got.DoneOlder)
	}
	if all := e.build(dashMaxDays); findTicket(all.Tickets, "DEMO-4") == nil || all.DoneOlder != 0 {
		t.Errorf("DEMO-4, done in January, is missing from the full list (doneOlder %d)", all.DoneOlder)
	}
	// DEMO-3, merged yesterday, is left out of today's list without counting: the Done lane never shows it
	if today := e.build(0); findTicket(today.Tickets, "DEMO-3") != nil || today.DoneOlder != 1 {
		t.Errorf("days=0: DEMO-3 listed %v, doneOlder = %d, want 1", findTicket(today.Tickets, "DEMO-3") != nil, today.DoneOlder)
	}
}

func TestDashboardSourcesAndSecrets(t *testing.T) {
	e := demoEnv(t)
	got := e.build(dashDays)
	want := []dashSpace{{Key: "DEMO-1", Path: e.ws("DEMO-1"), ProjectID: "demo-1"}, {Key: "DEMO-3", Path: e.ws("DEMO-3")}}
	if !reflect.DeepEqual(got.Spaces, want) {
		t.Errorf("spaces = %+v", got.Spaces)
	}
	if got.DevEnv == nil || got.DevEnv.Deployed.Ticket != "DEMO-1" || got.DevEnv.Lock.State != "active" {
		t.Errorf("dev = %+v", got.DevEnv)
	}
	// The ledger's .jira-untracked.json is the ticket CLI's own: the untracked work comes from the
	// To Do lane, which a dashboard without the ticket routes has none of.
	if got.Untracked != nil || got.GeneratedAt != rfc3339(dashNow) {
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
	for id, p := range e.srv.projects {
		if !p.lastUsed().IsZero() {
			t.Errorf("project %s was touched: the dashboard must not start indexing", id)
		}
	}
}

// A dead pane whose transcript a live process (say, a resume in another terminal) has open keeps its
// own id, so ids stay unique.
func TestDashboardDeadPaneOfALiveTranscript(t *testing.T) {
	e := newDashEnv(t)
	pid, start := startSleeper(t)
	writeProc(t, e.sessions, pid, claudeProc{PID: pid, SessionID: sidE, ProcStart: start, Kind: "interactive", Status: claudeIdle})
	e.transcript(t, "tool-pending.jsonl", sidE, dashNow.Add(-time.Minute))
	e.panes = []tmuxPane{{Socket: "cbt-test", Session: "DEMO-3-claude", PaneID: "%1", Kind: "claude", ClaudeSession: sidE, Dead: true}}
	got := e.build(dashDays)
	want := []string{
		sessionRow(sidE, "claude", dashIdle, "your turn", "DEMO-3", "ledger", e.ws("DEMO-3")),
		sessionRow("tmux:DEMO-3-claude", "claude", dashExited, "exited", "DEMO-3", "ledger", e.ws("DEMO-3")),
	}
	if rows := sessionRows(got.Sessions); !slices.Equal(rows, want) {
		t.Errorf("sessions:\n%s\nwant:\n%s", strings.Join(rows, "\n"), strings.Join(want, "\n"))
	}
	if d3 := findTicket(got.Tickets, "DEMO-3"); !slices.Equal(dashSessionIDs(d3.Sessions), []string{sidE, "tmux:DEMO-3-claude"}) {
		t.Errorf("DEMO-3 sessions = %v", dashSessionIDs(d3.Sessions))
	}
	if pane := findSession(got.Sessions, "tmux:DEMO-3-claude"); pane.Resume != "" || pane.Transcript == nil {
		t.Errorf("the dead pane offers %q, transcript %v", pane.Resume, pane.Transcript)
	}
}

// The dashboard shows what the terminals run, transcripts and workspaces, so it exists only where the
// terminals do: on loopback, or with allow_remote_terminals.
func TestRegisterDashboard_OnlyWhereTerminalsAre(t *testing.T) {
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
		registerDashboard(serverWith(&config{Listen: tc.listen, AllowRemoteTerminals: tc.allow}), mux)
		_, pattern := mux.Handler(httptest.NewRequest("GET", "/api/dashboard", nil))
		if got := pattern == "GET /api/dashboard"; got != tc.want {
			t.Errorf("listen %q, allow_remote_terminals %v: registered = %v, want %v", tc.listen, tc.allow, got, tc.want)
		}
	}
}

// Resume is offered only for a conversation that exists: a claude quit before its first prompt left
// no transcript, and `claude --resume` of it fails.
func TestDashboardResumeNeedsATranscript(t *testing.T) {
	e := newDashEnv(t)
	e.transcript(t, "ended.jsonl", sidA, dashNow.Add(-time.Hour))
	exit0 := 0
	e.panes = []tmuxPane{
		{Socket: "cbt-test", Session: "talked-claude-1", PaneID: "%1", Kind: "claude", Role: "adhoc", ClaudeSession: sidA,
			Dead: true, DeadStatus: &exit0, active: true},
		{Socket: "cbt-test", Session: "quiet-claude-1", PaneID: "%2", Kind: "claude", Role: "adhoc", ClaudeSession: sidL,
			Dead: true, DeadStatus: &exit0, active: true},
	}
	got := e.build(dashDays)
	if s := findSession(got.Sessions, sidA); s == nil || s.State != dashExited || s.Resume != "claude --resume "+sidA {
		t.Errorf("the session with a conversation: %+v", s)
	}
	if s := findSession(got.Sessions, sidL); s == nil || s.State != dashExited || s.Resume != "" || s.Attach == "" {
		t.Errorf("the session without one: %+v", s)
	}
}

// A dead pane has no current path, so its session takes the directory from its transcript, where
// claude --resume finds the conversation: the board can tell it lives outside its ticket's
// workspace and offer Move. A dead pane that still names its path keeps that.
func TestDashboardDeadPaneTakesTheTranscriptsDirectory(t *testing.T) {
	e := newDashEnv(t)
	e.transcript(t, "conversation.jsonl", sidA, dashNow.Add(-time.Hour))
	exit0 := 0
	e.panes = []tmuxPane{{Socket: "cbt-test", Session: "DEMO-3-claude-5", PaneID: "%1", Kind: "claude", Role: "adhoc", Ticket: "DEMO-3",
		ClaudeSession: sidA, Dead: true, DeadStatus: &exit0, active: true}}
	if s := findSession(e.build(dashDays).Sessions, sidA); s == nil || s.CWD != "/src/web" || s.Resume != "claude --resume "+sidA {
		t.Errorf("the dead pane's session: %+v", s)
	}
	e.panes[0].CWD = filepath.Join(e.root, "elsewhere")
	if s := findSession(e.build(dashDays).Sessions, sidA); s == nil || s.CWD != filepath.Join(e.root, "elsewhere") {
		t.Errorf("a dead pane naming its path: %+v", s)
	}
}

// A claude that has not registered 20 s after it started is stopped at a prompt of its own, such as
// the folder trust dialog, so it waits for the user.
func TestDashboardClaudeStuckBeforeRegistering(t *testing.T) {
	e := newDashEnv(t)
	sec := func(d time.Duration) int64 { return dashNow.Add(-d).Unix() }
	e.panes = []tmuxPane{
		{Socket: "cbt-test", Session: "fresh-claude-1", PaneID: "%1", Kind: "claude", Role: "adhoc", ClaudeSession: sidF,
			Command: "claude", Created: sec(5 * time.Second), active: true},
		{Socket: "cbt-test", Session: "stuck-claude-1", PaneID: "%2", Kind: "claude", Role: "adhoc", ClaudeSession: sidL,
			Command: "claude", Created: sec(time.Minute), active: true},
	}
	got := e.build(dashDays)
	want := []string{
		sessionRow(sidL, "claude", dashWaiting, "check the terminal", "", "", ""),
		sessionRow(sidF, "claude", dashStarting, "launching", "", "", ""),
	}
	if rows := sessionRows(got.Sessions); !slices.Equal(rows, want) {
		t.Fatalf("sessions:\n%s\nwant:\n%s", strings.Join(rows, "\n"), strings.Join(want, "\n"))
	}
	if s := findSession(got.Sessions, sidL); s.Since != rfc3339(dashNow.Add(-time.Minute)) {
		t.Errorf("waiting since %s", s.Since)
	}

	// The pane's process tells when its claude started; Resume respawns a pane long after the session began
	e.panes[1].PanePID, e.panes[1].Created = 4242, sec(time.Hour)
	e.starts = map[int]time.Time{4242: dashNow.Add(-3 * time.Second)}
	if s := findSession(e.build(dashDays).Sessions, sidL); s.State != dashStarting || s.Since != rfc3339(dashNow.Add(-3*time.Second)) {
		t.Errorf("a respawned claude: %s %q since %s", s.State, s.Detail, s.Since)
	}
}

// A claude whose registry entry is stale, its transcript showing a turn closed since with nothing
// left running, shows what its own pane's screen shows, since that turn, the screen read again only
// after screenKept. The registry's status stands without a read for an entry whose transcript shows
// its turn running, a question asked, or workflows left running, for a fresh entry, and for one
// joined to a pane by its conversation's tag alone.
func TestDashboardStaleRegistry(t *testing.T) {
	e := newDashEnv(t)
	ms := func(d time.Duration) int64 { return dashNow.Add(-d).UnixMilli() }
	type live struct {
		id, status, waitingFor, transcript, pane string
		age                                      time.Duration
		ownPane                                  bool // its pane's process is the claude; else the entry's tmux field names %1, or the pane is tagged with its conversation alone
	}
	lives := []live{
		{sidA, claudeBusy, "", "closed.jsonl", "%1", 21 * time.Hour, false},
		{sidB, claudeBusy, "", "closed.jsonl", "%2", time.Minute, true},
		{sidC, claudeBusy, "", "closed.jsonl", "%3", time.Hour, false},
		{sidD, claudeWaiting, "permission prompt", "closed.jsonl", "%4", time.Hour, true},
		{sidE, claudeBusy, "", "ended.jsonl", "%5", 21 * time.Hour, true},
		{sidF, claudeBusy, "", "tool-pending.jsonl", "%6", 21 * time.Hour, true},
		{sidG, claudeWaiting, "permission prompt", "asking.jsonl", "%7", time.Hour, true},
	}
	idle := screenFixture(t, "idle.txt")
	e.screens = map[string]string{}
	for _, l := range lives {
		pid, start := startSleeper(t)
		p := claudeProc{PID: pid, SessionID: l.id, ProcStart: start, Kind: "interactive", Status: l.status, WaitingFor: l.waitingFor,
			StatusUpdatedAt: ms(l.age)}
		pane := tmuxPane{Socket: "cbt-test", Session: "claude-" + l.pane[1:], PaneID: l.pane, PanePID: pid, Kind: "claude", ClaudeSession: l.id, active: true}
		switch {
		case l.ownPane:
		case l.pane == "%1":
			p.Tmux, pane.PanePID = pane.Session+":@1."+l.pane, 0
		default:
			pane.PanePID = 1
		}
		writeProc(t, e.sessions, pid, p)
		e.transcript(t, l.transcript, l.id, dashNow.Add(-time.Minute))
		e.panes = append(e.panes, pane)
		e.screens[l.pane] = idle
	}
	e.screens["%4"] = screenFixture(t, "busy.txt")
	closedAt := "2026-10-15T11:57:00Z" // closed.jsonl's turn_duration
	got := e.build(dashDays)
	if a := findSession(got.Sessions, sidA); a == nil || a.State != dashIdle || a.Detail != "your turn" || a.Status != claudeBusy || a.Since != closedAt {
		t.Errorf("a stale busy entry over an idle screen: %+v", a)
	}
	for _, id := range []string{sidB, sidC} {
		if s := findSession(got.Sessions, id); s == nil || s.State != dashWorking {
			t.Errorf("%s shows %+v, want the registry's busy", id, s)
		}
	}
	if d := findSession(got.Sessions, sidD); d == nil || d.State != dashWorking || d.WaitingFor != "" || d.Since != closedAt {
		t.Errorf("a stale waiting entry over a busy screen: %+v", d)
	}
	if s := findSession(got.Sessions, sidE); s == nil || s.State != dashWorking || s.Detail != "background: 2 workflows" || s.Since != rfc3339(dashNow.Add(-21*time.Hour)) {
		t.Errorf("a busy entry whose turn left workflows running: %+v", s)
	}
	if s := findSession(got.Sessions, sidF); s == nil || s.State != dashWorking || s.Detail != "running Bash" {
		t.Errorf("a busy entry whose turn runs: %+v", s)
	}
	if s := findSession(got.Sessions, sidG); s == nil || s.State != dashWaiting || s.Detail != "permission prompt" || s.WaitingFor != "permission prompt" {
		t.Errorf("a waiting entry whose question is open: %+v", s)
	}
	slices.Sort(e.screenReads)
	if !slices.Equal(e.screenReads, []string{"%1", "%4"}) {
		t.Errorf("screens read: %q, want those of the stale entries' own panes", e.screenReads)
	}

	e.screens["%1"], e.screens["%4"] = screenFixture(t, "question.txt"), idle
	e.build(dashDays)
	if len(e.screenReads) != 2 {
		t.Errorf("read again within screenKept: %q", e.screenReads)
	}
	e.d.mu.Lock()
	got = e.d.build(context.Background(), dashNow.Add(screenKept), dashDays)
	e.d.mu.Unlock()
	if a := findSession(got.Sessions, sidA); a.State != dashWaiting || a.Detail != detailCheckTerminal || a.WaitingFor != detailCheckTerminal {
		t.Errorf("a stale busy entry over a question: %+v", a)
	}
	if d := findSession(got.Sessions, sidD); d.State != dashIdle || d.WaitingFor != "" {
		t.Errorf("a stale waiting entry over an idle screen: %+v", d)
	}
}

// The dashboard retags a Claude pane whose claude moved to another conversation, calling tmux only
// then, and only for the pane's own process: a claude started inside the pane is another one.
func TestDashboardRetagsMovedConversations(t *testing.T) {
	e := newDashEnv(t)
	var calls []string
	e.d.retag = func(session, id string) error { calls = append(calls, session+" "+id); return nil }
	pidA, startA := startSleeper(t)
	pidC, startC := startSleeper(t)
	pidD, startD := startSleeper(t)
	writeProc(t, e.sessions, pidA, claudeProc{PID: pidA, SessionID: sidB, ProcStart: startA, Kind: "interactive", Status: claudeIdle})
	writeProc(t, e.sessions, pidC, claudeProc{PID: pidC, SessionID: sidC, ProcStart: startC, Kind: "interactive", Status: claudeIdle})
	writeProc(t, e.sessions, pidD, claudeProc{PID: pidD, SessionID: sidD, ProcStart: startD, Kind: "interactive", Status: claudeIdle,
		Tmux: "nested-claude-1:@1.%3"})
	e.panes = []tmuxPane{
		{Socket: "cbt-test", Session: "moved-claude-1", PaneID: "%1", PanePID: pidA, Kind: "claude", ClaudeSession: sidA, active: true},
		{Socket: "cbt-test", Session: "same-claude-1", PaneID: "%2", PanePID: pidC, Kind: "claude", ClaudeSession: sidC, active: true},
		{Socket: "cbt-test", Session: "nested-claude-1", PaneID: "%3", PanePID: 1, Kind: "claude", ClaudeSession: sidE, active: true},
	}
	got := e.build(dashDays)
	if want := []string{"moved-claude-1 " + sidB}; !slices.Equal(calls, want) {
		t.Fatalf("retagged %q, want %q", calls, want)
	}
	if s := findSession(got.Sessions, sidB); s == nil || s.Tmux == nil || s.Tmux.Session != "moved-claude-1" || s.Tmux.ClaudeSession != sidB {
		t.Errorf("the moved session: %+v", s)
	}
	if s := findSession(got.Sessions, sidD); s == nil || s.Tmux == nil || s.Tmux.ClaudeSession != sidE {
		t.Errorf("the nested claude: %+v", s)
	}

	calls, e.panes[0].ClaudeSession = nil, sidB // what tmux lists from now on
	e.build(dashDays)
	if len(calls) != 0 {
		t.Errorf("retagged %q with the tags in agreement", calls)
	}

	e.panes[0].ClaudeSession = sidA
	e.d.retag = func(string, string) error { return errors.New("tmux set-option: no such session") }
	if s := findSession(e.build(dashDays).Sessions, sidB); s.Tmux.ClaudeSession != sidA {
		t.Errorf("after a failed retag the pane shows %s", s.Tmux.ClaudeSession)
	}
}

// The stand-in for a ticket the ledger does not have yet says "starting" only while its session can
// still get the ticket's workflow going.
func TestDashboardPlaceholderTicketStatus(t *testing.T) {
	e := demoEnv(t)
	if n9 := findTicket(e.build(dashDays).Tickets, "NEW-9"); n9 == nil || n9.Status != "starting" {
		t.Fatalf("NEW-9 while its session launches: %+v", n9)
	}
	exit1 := 1
	for i := range e.panes {
		if e.panes[i].Session == "NEW-9-claude" {
			e.panes[i].Dead, e.panes[i].DeadStatus, e.panes[i].DeadTime = true, &exit1, dashNow.Add(-time.Minute).Unix()
		}
	}
	n9 := findTicket(e.build(dashDays).Tickets, "NEW-9")
	if n9 == nil || n9.Status != "session exited" || n9.Column != "in-progress" || len(n9.Sessions) != 1 || n9.Sessions[0].State != dashExited {
		t.Errorf("NEW-9 after its session exited: %+v", n9)
	}
}

func TestDashboardHandler(t *testing.T) {
	e := newDashEnv(t).profiled(t)
	e.srv.cfg.TmuxSocket = fmt.Sprintf("cbt-names-dash-%d-%d", os.Getpid(), time.Now().UnixNano()) // no server runs there
	e.srv.cfg.Listen = "127.0.0.1:7878"
	mux := http.NewServeMux()
	registerDashboard(e.srv, mux)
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

// Builds share the caches under the lock; responses are written after it, from values no later build
// changes (go test -race checks).
func TestDashboardConcurrentRequests(t *testing.T) {
	e := demoEnv(t)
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
	turn := func(turn, tool string, workflows, agents int) *transcriptInfo {
		return &transcriptInfo{Turn: turn, PendingTool: tool, PendingWorkflows: workflows, PendingAgents: agents}
	}
	for _, tc := range []struct {
		status, waitingFor string
		ti                 *transcriptInfo
		checking           bool
		state, detail      string
	}{
		{claudeWaiting, "permission prompt", nil, false, dashWaiting, "permission prompt"},
		{claudeWaiting, "", nil, false, dashWaiting, "needs input"},
		{claudeShell, "", turn(turnEnded, "", 0, 0), false, dashIdle, "background shell"},
		{claudeIdle, "", turn(turnInterrupted, "", 0, 0), false, dashIdle, "interrupted"},
		{claudeIdle, "", turn(turnEnded, "", 0, 0), false, dashIdle, "your turn"},
		{claudeIdle, "", nil, false, dashIdle, "your turn"},
		{claudeBusy, "", nil, false, dashWorking, ""},
		{claudeBusy, "", turn(turnEnded, "", 2, 0), true, dashWorking, "background: 2 workflows"},
		{claudeBusy, "", turn(turnEnded, "", 1, 1), false, dashWorking, "background: 1 workflow, 1 agent"},
		{claudeBusy, "", turn(turnEnded, "", 0, 3), false, dashWorking, "background: 3 agents"},
		{claudeBusy, "", turn(turnEnded, "", 0, 0), true, dashWorking, "ticket check running"},
		{claudeBusy, "", turn(turnEnded, "", 0, 0), false, dashWorking, "stop hook or background task"},
		{claudeBusy, "", turn(turnTool, "Bash", 0, 0), false, dashWorking, "running Bash"},
		{claudeBusy, "", turn(turnResponding, "", 0, 0), false, dashWorking, "responding"},
		{"compacting", "", nil, false, dashWorking, "compacting"},
	} {
		state, detail := claudeState(&claudeProc{Status: tc.status, WaitingFor: tc.waitingFor}, tc.ti, tc.checking)
		if state != tc.state || detail != tc.detail {
			t.Errorf("%s %+v checking=%v: %s %q, want %s %q", tc.status, tc.ti, tc.checking, state, detail, tc.state, tc.detail)
		}
	}
}

func TestPaneState(t *testing.T) {
	now := dashNow
	code, signal := 2, 9
	fresh, stuck, old := now.Add(-launchWait), now.Add(-launchWait-time.Second), now.Add(-time.Hour)
	for _, tc := range []struct {
		pane          tmuxPane
		ti            *transcriptInfo
		launched      time.Time
		state, detail string
	}{
		{tmuxPane{Kind: "claude", Dead: true, DeadStatus: &code}, nil, old, dashExited, "exit 2"},
		{tmuxPane{Kind: "shell", Dead: true, DeadSignal: &signal}, nil, old, dashExited, "signal 9"},
		{tmuxPane{Kind: "codex", Dead: true}, nil, old, dashExited, "exited"},
		{tmuxPane{Kind: "claude"}, nil, time.Time{}, dashStarting, "launching"},
		{tmuxPane{Kind: "claude"}, nil, fresh, dashStarting, "launching"},
		{tmuxPane{Kind: "claude"}, nil, stuck, dashWaiting, "check the terminal"},
		{tmuxPane{Role: "ticket"}, nil, fresh, dashStarting, "launching"},
		{tmuxPane{Role: "ticket"}, nil, stuck, dashWaiting, "check the terminal"},
		{tmuxPane{Kind: "ticket"}, nil, fresh, dashStarting, "launching"},
		{tmuxPane{Kind: "claude"}, &transcriptInfo{Turn: turnAsking, PendingTool: "AskUserQuestion"}, fresh, dashWaiting, "input needed"},
		{tmuxPane{Kind: "claude"}, &transcriptInfo{Turn: turnEnded}, fresh, dashIdle, "your turn"},
		{tmuxPane{Kind: "claude"}, &transcriptInfo{Turn: turnTool, PendingTool: "Bash"}, fresh, dashWorking, "running Bash"},
		{tmuxPane{Kind: "claude"}, &transcriptInfo{Turn: turnTool, PendingTool: "Bash"}, stuck, dashWaiting, "check the terminal"}, // resumed, at the trust dialog
		{tmuxPane{Kind: "codex", Activity: now.Add(-time.Second).Unix()}, nil, old, dashWorking, "output"},
		{tmuxPane{Kind: "codex", Activity: now.Add(-time.Minute).Unix()}, nil, old, dashIdle, "no recent output"},
		{tmuxPane{Kind: "shell", Command: "sh"}, nil, old, dashIdle, "shell"},
		{tmuxPane{Command: "-sh"}, nil, old, dashIdle, "shell"},
		{tmuxPane{Kind: "shell", Command: "make"}, nil, old, dashWorking, "running make"},
	} {
		if state, detail := paneState(&tc.pane, tc.ti, now, tc.launched); state != tc.state || detail != tc.detail {
			t.Errorf("%+v %+v launched %s: %s %q, want %s %q", tc.pane, tc.ti, tc.launched, state, detail, tc.state, tc.detail)
		}
	}
}

func TestTicketOf(t *testing.T) {
	b := &dashBuild{spacesDir: "/ws", known: map[string]bool{"DEMO-1": true, "PROJ-1003": true},
		ledgerKeys: map[string]string{"s1": "DEMO-1"}}
	for _, tc := range []struct {
		s         dashSession
		key, from string
	}{
		{dashSession{ID: "s1", Tmux: &tmuxPane{Ticket: "OTHER-2"}}, "DEMO-1", "ledger"},
		{dashSession{ID: "x", Transcript: &transcriptInfo{RuntimeID: "s1"}}, "DEMO-1", "ledger"},
		{dashSession{ID: "x", Tmux: &tmuxPane{Ticket: "OTHER-2"}}, "OTHER-2", "tmux"},
		{dashSession{CWD: "/ws/PROJ-1003/web/web"}, "PROJ-1003", "inferred"},
		{dashSession{CWD: "/src/web/.claude/worktrees/DEMO-1"}, "DEMO-1", "inferred"},
		{dashSession{Tmux: &tmuxPane{Workspace: "/ws/DEMO-1"}}, "DEMO-1", "inferred"},
		{dashSession{CWD: "/ws/OTHER-2"}, "", ""},
		{dashSession{CWD: "/src/ws/DEMO-1"}, "", ""},
		{dashSession{Transcript: &transcriptInfo{Title: "Fix UTF-8 output for DEMO-1"}}, "DEMO-1", "inferred"},
		{dashSession{Transcript: &transcriptInfo{Title: "UTF-8 and SHA-256 everywhere"}}, "", ""},
	} {
		if key, from := b.ticketOf(&tc.s); key != tc.key || from != tc.from {
			t.Errorf("%+v: %q %q, want %q %q", tc.s, key, from, tc.key, tc.from)
		}
	}
}

func TestParseTmuxPanes(t *testing.T) {
	line := func(vals map[string]string) string {
		parts := make([]string, len(tmuxPaneFields))
		for i, f := range tmuxPaneFields {
			parts[i] = vals[f]
		}
		return strings.Join(parts, "\x1f")
	}
	out := line(map[string]string{"session_name": "DEMO-1-claude", "pane_id": "%3", "pane_pid": "4242",
		"pane_current_command": "claude", "pane_current_path": "/src/web", "pane_title": "✳ DEMO-1", "pane_dead": "0",
		"window_bell_flag": "1", "window_activity": "1792000000", "session_attached": "1", "session_created": "1791990000",
		"window_active": "1", "pane_active": "1", "@cb_workspace": "/ws/DEMO-1", "@cb_ticket": "DEMO-1", "@cb_kind": "claude",
		"@cb_role": "ticket", "@cb_claude_session": sidB}) + "\n" +
		line(map[string]string{"session_name": "gone", "pane_id": "%4", "pane_pid": "4243", "pane_current_command": "sh",
			"pane_dead": "1", "pane_dead_status": "3", "pane_dead_time": "1792000100", "window_active": "1", "pane_active": "0"}) + "\n" +
		"a line without the fields\n"
	three := 3
	want := []tmuxPane{
		{Socket: "cbt-x", Session: "DEMO-1-claude", PaneID: "%3", Workspace: "/ws/DEMO-1", Ticket: "DEMO-1", Kind: "claude",
			Role: "ticket", ClaudeSession: sidB, PanePID: 4242, Command: "claude", CWD: "/src/web", Title: "✳ DEMO-1",
			Bell: true, Activity: 1792000000, Attached: 1, Created: 1791990000, active: true},
		{Socket: "cbt-x", Session: "gone", PaneID: "%4", PanePID: 4243, Command: "sh", Dead: true, DeadStatus: &three, DeadTime: 1792000100},
	}
	if got := parseTmuxPanes("cbt-x", out); !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
}

// TestListTmuxPanes runs a private tmux server, as the terminals do, with no UTF-8 locale, as under
// launchd, and then reads it with a PATH that lacks tmux, as launchd's may: the panes and their
// screens are read with the terminals' tmux (findTmux).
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
		cmd.Env = tmuxClientEnv()
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("tmux %v: %v\n%s", args, err, out)
		}
	}
	ctx := context.Background()
	if panes, err := listTmuxPanes(ctx, socket); panes != nil || err != nil {
		t.Fatalf("with no server: %v, %v", panes, err)
	}
	t.Cleanup(func() {
		cmd := exec.Command("tmux", "-L", socket, "kill-server")
		cmd.Env = tmuxClientEnv()
		_ = cmd.Run()
		_ = os.Remove(filepath.Join("/tmp", fmt.Sprintf("tmux-%d", os.Getuid()), socket))
	})
	tmux("new-session", "-d", "-s", "T-1-claude", "-x", "80", "-y", "24", "--", "sleep", "30")
	for _, opt := range [][2]string{{"@cb_kind", "claude"}, {"@cb_ticket", "T-1"}, {"@cb_workspace", "/ws/T-1"},
		{"@cb_role", "ticket"}, {"@cb_claude_session", sidF}} {
		tmux("set-option", "-t", "=T-1-claude:", opt[0], opt[1])
	}
	tmux("select-pane", "-t", "=T-1-claude:", "-T", "✳ Résumé")
	tmux("set-option", "-wg", "remain-on-exit", "on")
	tmux("set-hook", "-g", "pane-died", "wait-for -S pane-died")
	tmux("new-session", "-d", "-s", "gone", "--", "sh", "-c", "exit 3")
	tmux("wait-for", "pane-died")

	panes, err := listTmuxPanes(ctx, socket)
	if err != nil || len(panes) != 2 {
		t.Fatalf("panes = %+v, %v", panes, err)
	}
	if p := panes[0]; p.Session != "T-1-claude" || p.Kind != "claude" || p.Ticket != "T-1" || p.Workspace != "/ws/T-1" ||
		p.Role != "ticket" || p.ClaudeSession != sidF || p.Title != "✳ Résumé" || p.PanePID <= 1 || p.Dead ||
		!strings.HasPrefix(p.PaneID, "%") || p.Socket != socket || p.Created == 0 || !p.active {
		t.Errorf("live pane = %+v", p)
	}
	if p := panes[1]; p.Session != "gone" || !p.Dead || p.DeadStatus == nil || *p.DeadStatus != 3 || p.DeadTime == 0 {
		t.Errorf("dead pane = %+v", p)
	}

	t.Setenv("PATH", t.TempDir())
	if findTmux() != "" {
		if again, err := listTmuxPanes(ctx, socket); err != nil || len(again) != 2 {
			t.Errorf("with no tmux on PATH: panes = %+v, %v", again, err)
		}
		if _, err := captureTmuxPane(ctx, socket, panes[0].PaneID); err != nil {
			t.Errorf("with no tmux on PATH: %v", err)
		}
	}
}

func TestAttachHint(t *testing.T) {
	for _, tc := range []struct{ socket, session, want string }{
		{"workbench", "PROJ-1003-claude", "tmux -L workbench attach -t =PROJ-1003-claude"},
		{"my socket", "it's", `tmux -L 'my socket' attach -t '=it'\''s'`},
	} {
		if got := attachHint(tc.socket, tc.session); got != tc.want {
			t.Errorf("attachHint(%q, %q) = %s, want %s", tc.socket, tc.session, got, tc.want)
		}
	}
}

func dashSessionIDs(ss []*dashSession) []string {
	var ids []string
	for _, s := range ss {
		ids = append(ids, s.ID)
	}
	return ids
}

// awaiting-review has a board column of its own, and a payload without the ticket routes has no
// To Do lane.
func TestDashboardAwaitingReview(t *testing.T) {
	e := newDashEnv(t)
	writeFile(t, filepath.Join(e.tickets, "DEMO-7.json"), `{"key": "DEMO-7", "status": "awaiting-review", "updated": "2026-10-15T11:00:00Z"}`)
	got := e.build(dashDays)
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
	e := newDashEnv(t).profiled(t)
	at := func(d time.Duration) string { return rfc3339(dashNow.Add(d)) }
	writeFile(t, filepath.Join(e.tickets, "dev.lock"), fmt.Sprintf(`{"ticket":"DEMO-2","reason":"deploy + test","since":%q,"expires":%q,"granted":true}`,
		at(-time.Minute), at(4*time.Minute)))
	writeFile(t, filepath.Join(e.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-3","reason":"","since":%q,"seen":%q},`+
		`{"ticket":"DEMO-1","reason":"baseline","since":%q,"seen":%q}]`, at(-time.Hour), at(-time.Hour), at(-30*time.Minute), at(-2*time.Second)))
	got := e.build(dashDays)
	for key, want := range map[string]struct {
		lock  string
		queue int
	}{"DEMO-2": {lockPending, 0}, "DEMO-1": {"", 1}, "DEMO-3": {"", 0}} {
		if tk := findTicket(got.Tickets, key); tk == nil || tk.DevEnvLock != want.lock || tk.DevEnvQueue != want.queue {
			t.Errorf("%s: %+v, want lock %q, place %d", key, tk, want.lock, want.queue)
		}
	}
	if q := waiterRows(got.DevEnv.Queue); !slices.Equal(q, []string{`DEMO-3 "" alive=false #-`, `DEMO-1 "baseline" alive=true #1`}) || !got.DevEnv.Lock.Granted {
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
	e := newDashEnv(t).profiled(t)
	at := func(d time.Duration) string { return rfc3339(dashNow.Add(d)) }
	writeFile(t, filepath.Join(e.tickets, "dev.lock"), fmt.Sprintf(`{"ticket":"DEMO-2","reason":"deploy + test","since":%q,"expires":%q}`, at(-time.Minute), at(time.Hour)))
	writeFile(t, filepath.Join(e.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-3","reason":"","since":%q,"seen":%q,"parked":%q},`+
		`{"ticket":"DEMO-1","reason":"baseline","since":%q,"seen":%q}]`, at(-time.Hour), at(-time.Hour), at(-50*time.Minute), at(-30*time.Minute), at(-2*time.Second)))
	got := e.build(dashDays)
	for key, want := range map[string]struct {
		queue  int
		parked string
	}{"DEMO-3": {0, at(-50 * time.Minute)}, "DEMO-1": {1, ""}} {
		if tk := findTicket(got.Tickets, key); tk == nil || tk.DevEnvQueue != want.queue || tk.DevEnvParked != want.parked {
			t.Errorf("%s: %+v, want place %d, parked %q", key, tk, want.queue, want.parked)
		}
	}
	if q := waiterRows(got.DevEnv.Queue); !slices.Equal(q, []string{`DEMO-3 "" alive=true #-`, `DEMO-1 "baseline" alive=true #1`}) {
		t.Errorf("queue %q", q)
	}
}

// The holder's session as the board's sessions say it: DEMO-1's own session in the terminals, waiting
// for a permission, before its other claude at work; a ticket whose only claude runs outside the
// terminals has that one, and that one before a side claude of the ticket waiting in the terminals once
// the ledger registered it to the ticket; one with none left is gone, since its last claude ended.
func TestDashboardDevEnvHolder(t *testing.T) {
	e := demoEnv(t)
	at := func(d time.Duration) string { return rfc3339(dashNow.Add(d)) }
	lock := func(key string) {
		writeFile(t, filepath.Join(e.tickets, "dev.lock"), fmt.Sprintf(`{"ticket":%q,"reason":"deploy + test","since":%q,"expires":%q}`, key, at(-time.Hour), at(time.Hour)))
	}
	lock("DEMO-1")
	got := e.build(dashDays).DevEnv.Lock.Session
	if want := (devEnvHolder{State: dashWaiting, Detail: "permission prompt", Since: at(-time.Minute), ID: sidB, Name: "DEMO-1-claude", Tmux: "DEMO-1-claude"}); got == nil || *got != want {
		t.Errorf("DEMO-1's own session: %+v, want %+v", got, want)
	}

	pid, start := startSleeper(t)
	writeProc(t, e.sessions, pid, claudeProc{PID: pid, SessionID: "d2d2d2d2-0000-4000-8000-000000000002", CWD: e.ws("DEMO-2"), ProcStart: start,
		Kind: "interactive", Name: "outside-2", Status: claudeBusy, StatusUpdatedAt: dashNow.Add(-3 * time.Minute).UnixMilli()})
	lock("DEMO-2")
	if got := e.build(dashDays).DevEnv.Lock.Session; got == nil || got.State != dashWorking || got.Name != "outside-2" || got.Tmux != "" || got.Since != at(-3*time.Minute) {
		t.Errorf("DEMO-2's claude outside the terminals: %+v", got)
	}
	e.panes = append(e.panes, tmuxPane{Socket: "cbt-test", Session: "DEMO-2-side", PaneID: "%10", Kind: "claude", Role: "adhoc", Ticket: "DEMO-2",
		Workspace: e.ws("DEMO-2"), Command: "claude", Created: dashNow.Add(-time.Hour).Unix(), active: true})
	if got := e.build(dashDays).DevEnv.Lock.Session; got == nil || got.State != dashWaiting || got.Tmux != "DEMO-2-side" {
		t.Errorf("a side claude of DEMO-2 waiting, its claude outside not registered to it: %+v", got)
	}
	writeFile(t, filepath.Join(e.tickets, "sessions", "d2d2d2d2-0000-4000-8000-000000000002"), "DEMO-2\n")
	if got := e.build(dashDays).DevEnv.Lock.Session; got == nil || got.State != dashWorking || got.Name != "outside-2" {
		t.Errorf("DEMO-2's session registered to it, outside the terminals, before its side claude waiting: %+v", got)
	}

	lock("DEMO-3")
	if got := e.build(dashDays).DevEnv.Lock.Session; got == nil || *got != (devEnvHolder{State: holderGone, Since: at(-10 * time.Minute)}) {
		t.Errorf("DEMO-3, its claude's pane dead for 10 minutes: %+v", got)
	}
}

// A waiter whose wait is not running keeps its place while its ticket has a live Claude session, as
// the CLI tells them: registered to it, or working in its space; its place is numbered among the
// live waiters, passed over or not.
func TestDashboardDevEnvQueueKeptBySession(t *testing.T) {
	e := newDashEnv(t).profiled(t)
	at := func(d time.Duration) string { return rfc3339(dashNow.Add(d)) }
	registered, start := startSleeper(t)
	writeProc(t, e.sessions, registered, claudeProc{PID: registered, SessionID: "e3e3e3e3-0000-4000-8000-000000000003", CWD: "/elsewhere", ProcStart: start, Kind: "interactive"})
	writeFile(t, filepath.Join(e.tickets, "sessions", "e3e3e3e3-0000-4000-8000-000000000003"), "DEMO-3\n")
	inSpace, start := startSleeper(t)
	writeProc(t, e.sessions, inSpace, claudeProc{PID: inSpace, SessionID: "e4e4e4e4-0000-4000-8000-000000000004", CWD: filepath.Join(e.ws("DEMO-2"), "web"), ProcStart: start, Kind: "bg"})
	writeFile(t, filepath.Join(e.tickets, "dev.queue"), fmt.Sprintf(`[{"ticket":"DEMO-3","reason":"","since":%q,"seen":%q,"ended":%q},`+
		`{"ticket":"DEMO-9","reason":"","since":%q,"seen":%q},{"ticket":"DEMO-2","reason":"","since":%q,"seen":%q,"ended":%q,"passed":%q}]`,
		at(-time.Hour), at(-time.Hour), at(-50*time.Minute), at(-time.Hour), at(-time.Hour), at(-30*time.Minute), at(-20*time.Minute), at(-10*time.Minute), at(-10*time.Minute)))
	got := e.build(dashDays)
	if q := waiterRows(got.DevEnv.Queue); !slices.Equal(q, []string{`DEMO-3 "" alive=true #1`, `DEMO-9 "" alive=false #-`, `DEMO-2 "" alive=true #2`}) {
		t.Errorf("queue %q", q)
	}
	if w := got.DevEnv.Queue[2]; !w.Session || w.Polling || w.Passed != at(-10*time.Minute) || w.Ended != at(-10*time.Minute) || findTicket(got.Tickets, "DEMO-2").DevEnvQueue != 2 {
		t.Errorf("DEMO-2, passed over, kept by its session: %+v", w)
	}
}

// A finished ticket without a completed date is listed whatever the window, as `ticket board` lists
// it, and counts in no doneOlder.
func TestDashboardFinishedWithoutCompleted(t *testing.T) {
	e := newDashEnv(t)
	writeFile(t, filepath.Join(e.tickets, "DEMO-8.json"), `{"key": "DEMO-8", "status": "merged", "completed": null, "updated": "2026-01-15T11:00:00Z"}`)
	writeFile(t, filepath.Join(e.tickets, "DEMO-9.json"), `{"key": "DEMO-9", "status": "done", "updated": "2026-01-15T11:00:00Z"}`)
	for _, days := range []int{dashDays, 0} {
		got := e.build(days)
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
	e := newDashEnv(t)
	writeFile(t, filepath.Join(e.tickets, "nt-fix-login.json"), `{"key": "nt-fix-login", "title": "Fix the login redirect", "status": "parked",
		"jira": "notes/nt-fix-login-brief.md", "updated": "2026-10-15T09:00:00Z"}`)
	writeFile(t, filepath.Join(e.tickets, "nt-odd.json"), `{"key": "nt-odd", "status": "research", "jira": "https://example.atlassian.net/browse/nt-odd",
		"jira_sync": {"status": "Done", "category": "done", "summary": "Not this"}}`)
	e.panes = []tmuxPane{{Socket: "cbt-test", Session: "nt-new-1", PaneID: "%1", PanePID: 4242, Ticket: "nt-new", Kind: "claude", Role: "ticket",
		Workspace: e.ws("nt-new"), Command: "claude", Created: dashNow.Unix(), Activity: dashNow.Unix(), active: true}}
	tickets := e.build(dashDays).Tickets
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
	w := exampleWorkflow(t)
	if u := untrackedIn(nil, nil, w); u != nil {
		t.Errorf("before the first fetch: %+v", u)
	}
	review := todoIssue{Key: "DEMO-7", Summary: "Fix the chip", Status: "In Review", Category: categoryInProgress, Type: "Bug",
		Updated: "2026-10-19T12:00:00Z", URL: "https://example.atlassian.net/browse/DEMO-7", Parent: &issueParent{Key: "DEMO-1", Summary: "Board", Type: "Epic"}}
	working := todoIssue{Key: "DEMO-9", Summary: "Track on board", Status: "In Progress", Category: categoryInProgress, Type: "Story"}
	lane := &jiraTodo{Checked: "2026-10-19T12:00:06Z", OK: false, Error: "twg: the token expired", Issues: []todoIssue{
		{Key: "DEMO-8", Summary: "Not started", Status: "To Do", Category: categoryNew},
		review,
		{Key: "DEMO-10", Summary: "Unknown status"},
		{Key: "DEMO-1", Summary: "Board", Status: "In Progress", Category: categoryInProgress, Type: "Epic"},
		{Key: "DEMO-2", Summary: "Initiative of old", Status: "In Progress", Category: categoryInProgress, Type: "Feature"},
		{Key: "DEMO-11", Summary: "Merged", Status: "Ready to Ship", Category: categoryInProgress, Type: "Task"},
		working,
	}}
	epics := []*dashEpic{{Key: "DEMO-1"}, {Key: "DEMO-2"}}
	want := &untrackedWork{Checked: lane.Checked, Issues: []todoIssue{review, working}}
	if got := untrackedIn(lane, epics, w); !reflect.DeepEqual(got, want) {
		t.Errorf("untracked:\n%+v\nwant:\n%+v", got, want)
	}
	if got := untrackedIn(lane, nil, w); !slices.Equal(untrackedKeys(got), []string{"DEMO-7", "DEMO-2", "DEMO-9"}) {
		t.Errorf("before the epics were read: %v", untrackedKeys(got))
	}
	generic := (&config{builtin: &settingDefaults{}}).jiraWorkflow()
	if got := untrackedIn(lane, epics, generic); !slices.Equal(untrackedKeys(got), []string{"DEMO-7", "DEMO-11", "DEMO-9"}) {
		t.Errorf("without a merged status: %v", untrackedKeys(got))
	}
	data, err := json.Marshal(untrackedIn(&jiraTodo{Checked: lane.Checked, Issues: lane.Issues[:1]}, epics, w))
	if err != nil || !strings.Contains(string(data), `"issues":[]`) {
		t.Errorf("none in progress: %s, %v", data, err)
	}
}

// A merged ticket whose issue Jira has in the workflow's staged status is in the staged column; with no
// staged status there is no such column.
func TestDashboardStagingColumn(t *testing.T) {
	w := exampleWorkflow(t)
	staged := &jiraSync{Status: "Released", Category: "indeterminate"}
	for _, tc := range []struct {
		name string
		t    ledgerTicket
		want string
	}{
		{"merged, Jira Released", ledgerTicket{Status: statusMerged, JiraSync: staged}, columnStaging},
		{"merged, Jira released", ledgerTicket{Status: statusMerged, JiraSync: &jiraSync{Status: " released"}}, columnStaging},
		{"merged, Jira Ready to Ship", ledgerTicket{Status: statusMerged, JiraSync: &jiraSync{Status: "Ready to Ship"}}, "done"},
		{"merged, Jira not read", ledgerTicket{Status: statusMerged}, "done"},
		{"done, Jira Released", ledgerTicket{Status: statusDone, JiraSync: staged}, "done"},
		{"in review, Jira Released", ledgerTicket{Status: "in-review", JiraSync: staged}, "in-review"},
	} {
		if got := boardColumn(tc.t, w); got != tc.want {
			t.Errorf("%s: boardColumn = %q, want %q", tc.name, got, tc.want)
		}
	}
	generic := (&config{builtin: &settingDefaults{}}).jiraWorkflow()
	if got := boardColumn(ledgerTicket{Status: statusMerged, JiraSync: staged}, generic); got != "done" {
		t.Errorf("no staged status: boardColumn = %q", got)
	}
}

// Without a dev env the dashboard reads none of its files: no lock, queue or deploy.
func TestDashboardWithoutADevEnv(t *testing.T) {
	e := demoEnv(t)
	e.srv.cfg.DevEnv = &devEnvConfig{}
	got := e.build(dashDays)
	if d1 := findTicket(got.Tickets, "DEMO-1"); got.DevEnv != nil || d1.Deploy != nil || d1.DevEnvLock != "" || d1.DevEnvQueue != 0 {
		t.Errorf("dev env %+v, DEMO-1 deploy %+v, lock %q", got.DevEnv, d1.Deploy, d1.DevEnvLock)
	}
}

func TestSandboxOf(t *testing.T) {
	cases := []struct {
		name string
		in   *ledgerSandbox
		want *dashSandbox
	}{
		{name: "none", in: nil, want: nil},
		{name: "no id", in: &ledgerSandbox{State: "created"}, want: nil},
		{name: "apps sorted, console kept", in: &ledgerSandbox{ID: "e1", State: "created", Expires: "2026-10-22T10:00:00Z",
			ConsoleURL: "https://e1-web.example.test", Label: "full",
			Deployed: map[string]ledgerSandboxDeploy{"web": {Commit: "bbb", At: "t2"}, "api": {Commit: "aaa + uncommitted", At: "t1"}}},
			want: &dashSandbox{ID: "e1", State: "created", Expires: "2026-10-22T10:00:00Z", URL: "https://e1-web.example.test", Label: "full",
				Deployed: []dashSandboxDeploy{{App: "api", Commit: "aaa + uncommitted", At: "t1"}, {App: "web", Commit: "bbb", At: "t2"}}}},
		{name: "no build yet, script url dropped", in: &ledgerSandbox{ID: "e2", State: "creating", ConsoleURL: "javascript:alert(1)"},
			want: &dashSandbox{ID: "e2", State: "creating", Deployed: []dashSandboxDeploy{}}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := sandboxOf(ledgerTicket{Key: "PROJ-1", Sandbox: c.in}); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("sandboxOf = %+v, want %+v", got, c.want)
			}
		})
	}
}
