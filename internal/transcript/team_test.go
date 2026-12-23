package transcript

import (
	"cmp"
	"github.com/svadlamudi/workbench/internal/timex"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// The team fixture (team.jsonl and team/subagents) is a lead whose turn ended with its stop hook's
// summary, and its members, in the line shapes of a real team session:
//
//	designer  a teammate mid-turn, a Bash call running
//	builder   a teammate whose turn ended
//	reviewer  a teammate whose turn ended, then woken by another teammate's message
//	helper    a teammate waiting on a foreground agent of its own (a4444…)
//	a5555…    a background agent still running; a6666… one finished
var teamNow = time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC)

const (
	designer = "agent-adesigner-0123456789abcdef.jsonl"
	builder  = "agent-abuilder-1123456789abcdef.jsonl"
	reviewer = "agent-areviewer-2123456789abcdef.jsonl"
	helper   = "agent-ahelper-3123456789abcdef.jsonl"
	ownAgent = "agent-a4444444444444444.jsonl"
	bgAgent  = "agent-a5555555555555555.jsonl"
	bgDone   = "agent-a6666666666666666.jsonl"
)

// teamCopy copies the team fixture into a temp dir with each member's transcript last written the
// given minutes before teamNow (members left out: 1 minute), and returns the lead's path.
func teamCopy(t *testing.T, ago map[string]int) string {
	t.Helper()
	dir := t.TempDir()
	lead := filepath.Join(dir, "team.jsonl")
	testkit.WriteFile(t, lead, testkit.ReadText(t, testkit.FixtureTranscript("team.jsonl")))
	src := testkit.FixtureTranscript(filepath.Join("team", "subagents"))
	ents, err := os.ReadDir(src)
	if err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(dir, "team", "subagents")
	for _, e := range ents {
		path := filepath.Join(sub, e.Name())
		testkit.WriteFile(t, path, testkit.ReadText(t, filepath.Join(src, e.Name())))
		at := teamNow.Add(-time.Duration(cmpOr(ago[e.Name()], 1)) * time.Minute)
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	return lead
}

func cmpOr(v, d int) int {
	if v == 0 {
		return d
	}
	return v
}

func teamReader(t *testing.T) *Transcripts {
	c := newTranscripts(t)
	c.Now = func() time.Time { return teamNow }
	return c
}

func TestTeamWorks(t *testing.T) {
	for _, tc := range []struct {
		name      string
		ago       map[string]int // minutes since each member's last write; 1 when left out
		teammates []string
		agents    int
	}{
		{name: "every member written a minute ago", teammates: []string{"designer", "helper", "reviewer"}, agents: 1},
		{name: "a teammate silent for TeamStale exactly", ago: map[string]int{designer: 20}, teammates: []string{"designer", "helper", "reviewer"}, agents: 1},
		{name: "a teammate silent past TeamStale is taken for dead", ago: map[string]int{designer: 21}, teammates: []string{"helper", "reviewer"}, agents: 1},
		{name: "silent, but its own agent writes", ago: map[string]int{helper: 45, ownAgent: 2}, teammates: []string{"designer", "helper", "reviewer"}, agents: 1},
		{name: "silent, and so is its agent", ago: map[string]int{helper: 45, ownAgent: 45, bgAgent: 45, bgDone: 45}, teammates: []string{"designer", "reviewer"}},
		{name: "silent on a Bash call while an agent writes", ago: map[string]int{designer: 45, ownAgent: 2}, teammates: []string{"helper", "reviewer"}, agents: 1},
		{name: "everyone silent for TeamStale exactly", ago: map[string]int{designer: 20, builder: 20, reviewer: 20, helper: 20, ownAgent: 20, bgAgent: 20, bgDone: 20}, teammates: []string{"designer", "helper", "reviewer"}, agents: 1},
		{name: "everyone silent for an hour", ago: map[string]int{designer: 60, builder: 60, reviewer: 60, helper: 60, ownAgent: 60, bgAgent: 60, bgDone: 60}},
	} {
		lead := teamCopy(t, tc.ago)
		ti := teamReader(t).Info(lead)
		if ti == nil || ti.Turn != TurnEnded {
			t.Fatalf("%s: lead %+v", tc.name, ti)
		}
		if !slices.Equal(ti.Teammates, tc.teammates) || ti.PendingTeammates != len(tc.teammates) || ti.PendingAgents != tc.agents {
			t.Errorf("%s: teammates %v (%d), agents %d; want %v, %d", tc.name, ti.Teammates, ti.PendingTeammates, ti.PendingAgents, tc.teammates, tc.agents)
		}
	}
}

// The team is read only once the lead's turn ended: mid-turn the lead works anyway.
func TestTeamOnlyAtTheLeadsTurnEnd(t *testing.T) {
	lead := teamCopy(t, nil)
	testkit.AppendTranscript(t, lead, `{"isSidechain":false,"type":"user","uuid":"t6","timestamp":"2026-10-20T09:05:00.000Z","message":{"role":"user","content":"And the docs"}}`+"\n")
	if ti := teamReader(t).Info(lead); ti.Turn != TurnResponding || ti.PendingTeammates != 0 || ti.Teammates != nil {
		t.Errorf("lead %+v", ti)
	}
}

// A teammate asking the user a question of its own makes it the user's turn, whatever else runs.
func TestTeamAskingTeammate(t *testing.T) {
	lead := teamCopy(t, nil)
	testkit.AppendTranscript(t, filepath.Join(filepath.Dir(lead), "team", "subagents", designer),
		`{"isSidechain":true,"agentId":"adesigner-0123456789abcdef","type":"user","uuid":"r9","timestamp":"2026-10-20T09:09:00.000Z","message":{"role":"user","content":[{"tool_use_id":"toolu_d2","type":"tool_result","content":"ok"}]}}`+"\n"+
			`{"isSidechain":true,"agentId":"adesigner-0123456789abcdef","type":"assistant","uuid":"a9","timestamp":"2026-10-20T09:09:30.000Z","message":{"id":"msg_9","role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_q","name":"AskUserQuestion","input":{"questions":[]}}]}}`+"\n")
	if ti := teamReader(t).Info(lead); ti.Turn != TurnEnded || ti.PendingTeammates != 0 || ti.PendingAgents != 0 {
		t.Errorf("lead %+v", ti)
	}
}

// A lead without a subagents dir, and one whose members have no meta file yet, has no team.
func TestTeamNone(t *testing.T) {
	path := copyTranscript(t, "closed.jsonl")
	if ti := teamReader(t).Info(path); ti.Turn != TurnEnded || ti.PendingTeammates != 0 {
		t.Errorf("no subagents dir: %+v", ti)
	}
	lead := teamCopy(t, nil)
	sub := filepath.Join(filepath.Dir(lead), "team", "subagents")
	metas, _ := filepath.Glob(filepath.Join(sub, "*.meta.json"))
	for _, m := range metas {
		os.Remove(m)
	}
	if ti := teamReader(t).Info(lead); ti.PendingTeammates != 0 || ti.PendingAgents != 0 {
		t.Errorf("no meta files: %+v", ti)
	}
}

// The members are followed as sessions are: a teammate's turn ending, appended to its transcript,
// takes it off the lead's count at the next read, and a summary already returned keeps its count.
func TestTeamFollowsMembers(t *testing.T) {
	lead := teamCopy(t, nil)
	c := teamReader(t)
	first := c.Info(lead)
	path := filepath.Join(filepath.Dir(lead), "team", "subagents", reviewer)
	testkit.AppendTranscript(t, path, `{"isSidechain":true,"agentId":"areviewer-2123456789abcdef","type":"assistant","uuid":"a8","timestamp":"2026-10-20T09:08:30.000Z","message":{"id":"msg_8","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"Answered."}]}}`+"\n")
	at := teamNow.Add(-time.Minute)
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
	c.End()
	c.Begin(t.TempDir())
	next := c.Info(lead)
	if !slices.Equal(next.Teammates, []string{"designer", "helper"}) || !slices.Equal(first.Teammates, []string{"designer", "helper", "reviewer"}) {
		t.Errorf("first %v, next %v", first.Teammates, next.Teammates)
	}
	if _, ok := c.files[path]; !ok {
		t.Error("a member read this build was forgotten")
	}
}

// The team names what it still runs, with since when each began and when it last wrote (a helper
// quiet a while may be stuck): its teammates by name, a background agent by what it was started for
// (bg-hold-approve, bghold-escape).
func TestTeamHelpers(t *testing.T) {
	ti := teamReader(t).Info(teamCopy(t, map[string]int{reviewer: 15}))
	began, wrote := time.Date(2026, 10, 20, 9, 1, 0, 0, time.UTC), teamNow.Add(-time.Minute)
	want := []board.Helper{
		{Name: "Watch the build", Kind: board.HelperAgent, Started: began, Wrote: wrote},
		{Name: "designer", Kind: board.HelperTeammate, Started: began, Wrote: wrote},
		{Name: "helper", Kind: board.HelperTeammate, Started: began, Wrote: wrote},
		{Name: "reviewer", Kind: board.HelperTeammate, Started: began, Wrote: teamNow.Add(-15 * time.Minute)},
	}
	if !slices.EqualFunc(ti.Helpers, want, func(a, b board.Helper) bool {
		return a.Name == b.Name && a.Kind == b.Kind && a.Started.Equal(b.Started) && a.Wrote.Equal(b.Wrote)
	}) {
		t.Errorf("helpers %+v\nwant %+v", ti.Helpers, want)
	}
}

// A conversation as the claude process started at since runs it (bghold-escape, W116): a helper that
// last wrote before since is gone with the process before it (a crash, a restart), and one that wrote
// since is not, whichever process ended the turn; a turn that ended before since takes its counts
// alone with it; a zero since, and a process started before them all, change nothing.
func TestSince(t *testing.T) {
	ti := teamReader(t).Info(teamCopy(t, map[string]int{reviewer: 15}))
	turnAt := timex.ParseRFC3339(ti.TurnAt)
	names := func(ti *board.TranscriptInfo) []string {
		out := []string{}
		for _, h := range Running(ti) {
			out = append(out, h.Kind+":"+cmp.Or(h.Name, "?"))
		}
		return out
	}
	all := []string{"teammate:designer", "teammate:helper", "teammate:reviewer", "agent:Watch the build"}
	for _, c := range []struct {
		name  string
		since time.Time
		want  []string
		mates int
	}{
		{"no process start", time.Time{}, all, 3},
		{"a process older than the turn", turnAt.Add(-time.Hour), all, 3},
		{"restarted after the turn ended and after every helper last wrote", teamNow, []string{}, 0},
		// one rule (W116): a helper that wrote since the process started is kept though the turn
		// ended in the process before (a teammate in a tmux pane of its own outlives a lead restart);
		// the reviewer, quiet since before the restart, is not
		{"restarted after the turn ended, helpers writing since", teamNow.Add(-10 * time.Minute), []string{"teammate:designer", "teammate:helper", "agent:Watch the build"}, 2},
	} {
		got := Since(ti, c.since)
		if n := names(got); !slices.Equal(n, c.want) || got.PendingTeammates != c.mates {
			t.Errorf("%s: running %q (%d teammates), want %q (%d)", c.name, n, got.PendingTeammates, c.want, c.mates)
		}
	}
	// a turn of this process (ended after it started) with a teammate quiet since before it started:
	// that teammate was the dead process's
	cur := *ti
	cur.TurnAt = timex.RFC3339(teamNow)
	got := Since(&cur, teamNow.Add(-10*time.Minute))
	if n := names(got); !slices.Equal(n, []string{"teammate:designer", "teammate:helper", "agent:Watch the build"}) || got.PendingTeammates != 2 || !slices.Equal(got.Teammates, []string{"designer", "helper"}) {
		t.Errorf("a helper quiet since before the process: running %q, teammates %v (%d)", n, got.Teammates, got.PendingTeammates)
	}
	if ti.PendingTeammates != 3 || len(ti.Helpers) != 4 {
		t.Errorf("Since changed the summary it was given: %+v", ti)
	}
}

// Running lists what an ended turn left running, as the dashboard's background detail counts it: the
// team's helpers by name, the agents and workflows it cannot name by kind; a turn not ended, or one
// that left nothing, none.
func TestRunning(t *testing.T) {
	started := time.Date(2026, 10, 20, 9, 1, 0, 0, time.UTC)
	designer := board.Helper{Name: "designer", Kind: board.HelperTeammate, Started: started}
	watch := board.Helper{Name: "Watch the build", Kind: board.HelperAgent, Started: started}
	for _, tc := range []struct {
		name string
		ti   *board.TranscriptInfo
		want []board.Helper
	}{
		{name: "no transcript"},
		{name: "mid-turn", ti: &board.TranscriptInfo{Turn: TurnTool, PendingTeammates: 1, Teammates: []string{"designer"}}},
		{name: "nothing left", ti: &board.TranscriptInfo{Turn: TurnEnded}},
		{name: "the team's, named", ti: &board.TranscriptInfo{Turn: TurnEnded, PendingTeammates: 1, Teammates: []string{"designer"}, PendingAgents: 1, Helpers: []board.Helper{watch, designer}},
			want: []board.Helper{designer, watch}},
		{name: "more agents than the team names, and workflows", ti: &board.TranscriptInfo{Turn: TurnEnded, PendingAgents: 2, PendingWorkflows: 1, Helpers: []board.Helper{watch}},
			want: []board.Helper{watch, {Kind: board.HelperAgent}, {Kind: board.HelperWorkflow}}},
		{name: "teammates with no helper list", ti: &board.TranscriptInfo{Turn: TurnEnded, PendingTeammates: 2, Teammates: []string{"a", "b"}},
			want: []board.Helper{{Name: "a", Kind: board.HelperTeammate}, {Name: "b", Kind: board.HelperTeammate}}},
	} {
		if got := Running(tc.ti); !slices.Equal(got, tc.want) {
			t.Errorf("%s: %+v, want %+v", tc.name, got, tc.want)
		}
	}
}
