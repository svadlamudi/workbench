//go:build darwin || linux

package tickets

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/transcript"
)

const (
	rjA = "3f2a9c1e-0000-4000-8000-00000000000a"
	rjB = "3f2a9c1e-0000-4000-8000-00000000000b"
	rjC = "3f2a9c1e-0000-4000-8000-00000000000c"
	rjD = "3f2a9c1e-0000-4000-8000-00000000000d" // has no transcript
	rjX = "3f2a9c1e-0000-4000-8000-0000000000ff" // of no row
)

// restartJobEnv is a server whose batch resume runs on stand-ins: the tracker, the ledger's
// tickets, the submit slots held, and a starter that records what it was asked and answers from
// a map of errors by conversation id.
type restartJobEnv struct {
	e       *jira.TicketEnv
	tracker *standInRestart
	watch   *jobWatch

	mu      sync.Mutex
	started []terminal.Resume
	refuse  map[string]error  // conversation id -> what the starter answers
	held    map[string]string // ticket -> who holds its submit slot
	gate    chan struct{}     // non-nil: the starter waits on it
	ready   error
}

func newRestartJobEnv(t *testing.T) *restartJobEnv {
	t.Helper()
	e := jira.NewTicketEnv(t)
	r := &restartJobEnv{e: e, tracker: &standInRestart{}, refuse: map[string]error{}, held: map[string]string{}}
	projects := e.Srv.Cfg.ClaudeProjectsDir
	view := &restartView{tilde: func(s string) string { return s }}
	restartOpsBySrv.Store(e.Srv, &restartOps{
		jobs: activity.JobsOf(e.Srv), tracker: r.tracker,
		ready: func() error { r.mu.Lock(); defer r.mu.Unlock(); return r.ready },
		claim: func(key, what string) (string, bool) {
			r.mu.Lock()
			defer r.mu.Unlock()
			if held, ok := r.held[key]; ok {
				return held, false
			}
			r.held[key] = what
			return "", true
		},
		release: func(key string) { r.mu.Lock(); defer r.mu.Unlock(); delete(r.held, key) },
		knows:   func(key string) bool { return key == "PROJ-1" || key == "PROJ-2" },
		start:   r.start,
		reader: func() *restartBuild {
			var tr transcript.Transcripts
			tr.Begin(projects)
			return view.build(&tr, nil)
		},
	})
	r.watch = &jobWatch{js: activity.JobsOf(e.Srv), ended: make(chan string, 16)}
	r.watch.js.Settled(func(id string) { r.watch.ended <- id })
	web := filepath.Join(e.Root, "web")
	if err := os.MkdirAll(web, 0o755); err != nil {
		t.Fatal(err)
	}
	r.tracker.set(restartRecord(
		terminal.RestartSession{ID: rjA, Name: "PROJ-1-1", Ticket: "PROJ-1", Role: "ticket", Cwd: web},
		terminal.RestartSession{ID: rjB, Name: "PROJ-2-1", Ticket: "PROJ-2", Role: "ticket", Cwd: web},
		terminal.RestartSession{ID: rjC, Name: "scratch-1", Role: "adhoc", Workspace: "/ws/scratch", Cwd: web},
		terminal.RestartSession{ID: rjD, Name: "PROJ-3-1", Ticket: "PROJ-3", Role: "ticket", Cwd: web},
	))
	r.conversation(t, rjA, rjCut(web)...)
	r.conversation(t, rjB, rjIdle(web)...)
	r.conversation(t, rjC, rjIdle(web)...)
	return r
}

func rjCut(dir string) []string {
	return []string{rvPrompt(dir, "Run the suite", "2026-10-15T11:20:00Z"), rvToolUse(dir, "m1", "Bash", `{"command":"go test ./..."}`, "2026-10-15T11:21:00Z")}
}

func rjIdle(dir string) []string {
	return []string{rvPrompt(dir, "Add the table", "2026-10-15T11:20:00Z"), rvReply(dir, "m1", "The table is in.", "2026-10-15T11:22:00Z"), rvTurnEnded(0, "2026-10-15T11:22:00Z")}
}

func (r *restartJobEnv) conversation(t *testing.T, id string, lines ...string) {
	t.Helper()
	testkit.WriteStamped(t, filepath.Join(r.e.Srv.Cfg.ClaudeProjectsDir, "-web", id+".jsonl"), strings.Join(lines, "\n")+"\n", testkit.DashNow.Add(-time.Hour))
}

func (r *restartJobEnv) start(c terminal.Resume, _, _ int) (string, error) {
	r.mu.Lock()
	gate := r.gate
	r.started = append(r.started, c)
	err := r.refuse[c.ID]
	r.mu.Unlock()
	if gate != nil {
		<-gate
	}
	if err != nil {
		return "", err
	}
	return "s-" + c.ID[len(c.ID)-1:], nil
}

// starts lists the conversations the starter was asked for, with the prompt each got.
func (r *restartJobEnv) starts() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, c := range r.started {
		out = append(out, c.ID[len(c.ID)-1:]+" "+c.Prompt)
	}
	return out
}

func (r *restartJobEnv) post(t *testing.T, body map[string]any) (int, string) {
	t.Helper()
	rec := testkit.Call(t, r.e.Mux, "POST", "/api/restart/resume", body)
	return rec.Code, strings.TrimSpace(rec.Body.String())
}

// resume starts a batch resume of ids and waits for it to end.
func (r *restartJobEnv) resume(t *testing.T, carry bool, ids ...string) activity.Record {
	t.Helper()
	rec := testkit.Call(t, r.e.Mux, "POST", "/api/restart/resume", map[string]any{"boot": 1760529600, "ids": ids, "carry": carry})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("start: %d %s", rec.Code, rec.Body.String())
	}
	return r.watch.wait(t, testkit.Decode[startAnswer](t, rec).Job.ID)
}

func (r *restartJobEnv) retry(t *testing.T, id string) (int, string) {
	t.Helper()
	rec := testkit.Call(t, r.e.Mux, "POST", "/api/activity/"+id+"/retry", map[string]any{})
	return rec.Code, rec.Body.String()
}

func rjParts(r activity.Record) []string {
	var out []string
	for _, p := range r.Job.Parts {
		out = append(out, strings.TrimSpace(p.Key[len(p.Key)-1:]+" "+p.State+" "+p.Text+" "+p.Error))
	}
	return out
}

func TestRestartJobRuns(t *testing.T) {
	for _, tc := range []struct {
		name   string
		ids    []string
		carry  bool
		refuse map[string]error
		held   map[string]string
		state  string
		text   string
		also   string
		parts  []string
		starts []string
	}{
		{name: "three, all fine", ids: []string{rjA, rjB, rjC}, state: "done", text: "Resumed 3 sessions",
			parts:  []string{"a done Resumed in s-a", "b done Resumed in s-b", "c done Resumed in s-c"},
			starts: []string{"a ", "b ", "c "}},
		{name: "carry on: one cut, one idle", ids: []string{rjA, rjB}, carry: true, state: "done", text: "Resumed 2 sessions", also: "1 told to carry on",
			parts:  []string{"a done Resumed in s-a, told to carry on", "b done Resumed in s-b"},
			starts: []string{"a " + restartCarryPrompt, "b "}},
		{name: "carry off", ids: []string{rjA, rjB}, state: "done", text: "Resumed 2 sessions",
			parts: []string{"a done Resumed in s-a", "b done Resumed in s-b"}, starts: []string{"a ", "b "}},
		{name: "the page says cut, the server reads idle", ids: []string{rjB}, carry: true, state: "done", text: "Resumed 1 session",
			parts: []string{"b done Resumed in s-b"}, starts: []string{"b "}},
		{name: "directory gone between the build and the job", ids: []string{rjA, rjB, rjC},
			refuse: map[string]error{rjB: &terminal.ResumeRefusal{Reason: terminal.NoDirectory, Dir: "/gone/api"}},
			state:  "failed", text: "2 of 3 resumed", also: "PROJ-2: Its directory is gone: /gone/api; nothing left that a retry can resume",
			parts:  []string{"a done Resumed in s-a", "b failed Its directory is gone: /gone/api no-directory", "c done Resumed in s-c"},
			starts: []string{"a ", "b ", "c "}},
		{name: "no conversation", ids: []string{rjA, rjB}, refuse: map[string]error{rjA: &terminal.ResumeRefusal{Reason: terminal.NoConversation}},
			state: "failed", text: "1 of 2 resumed", also: "PROJ-1: No conversation to resume; nothing left that a retry can resume",
			parts:  []string{"a failed No conversation to resume no-conversation", "b done Resumed in s-b"},
			starts: []string{"a ", "b "}},
		{name: "one already live", ids: []string{rjA, rjC}, refuse: map[string]error{rjC: &terminal.OnConversation{Name: "scratch-4"}},
			state: "done", text: "Resumed 2 sessions",
			parts:  []string{"a done Resumed in s-a", "c done Already running in scratch-4 live"},
			starts: []string{"a ", "c "}},
		{name: "the ticket's submit slot is held", ids: []string{rjA, rjC}, held: map[string]string{"PROJ-1": "PROJ-1's review is being sent"},
			state: "failed", text: "1 of 2 resumed", also: "PROJ-1: PROJ-1's review is being sent",
			parts:  []string{"a failed PROJ-1's review is being sent busy", "c done Resumed in s-c"},
			starts: []string{"c "}},
		{name: "an id of no row beside one that resumes", ids: []string{rjX, rjA}, state: "failed", text: "1 of 2 resumed",
			also:   "3f2a9c1e-0000-4000-8000-0000000000ff: Not one of this restart's sessions",
			parts:  []string{"f failed Not one of this restart's sessions error", "a done Resumed in s-a"},
			starts: []string{"a "}},
		{name: "two failures", ids: []string{rjA, rjB, rjC}, refuse: map[string]error{rjA: &terminal.ResumeRefusal{Reason: terminal.NoConversation},
			rjC: &terminal.ResumeRefusal{Reason: terminal.NoConversation}}, state: "failed", text: "1 of 3 resumed",
			also:   "PROJ-1: No conversation to resume and 1 more; nothing left that a retry can resume",
			parts:  []string{"a failed No conversation to resume no-conversation", "b done Resumed in s-b", "c failed No conversation to resume no-conversation"},
			starts: []string{"a ", "b ", "c "}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRestartJobEnv(t)
			for id, err := range tc.refuse {
				r.refuse[id] = err
			}
			for key, who := range tc.held {
				r.held[key] = who
			}
			got := r.resume(t, tc.carry, tc.ids...)
			if string(got.State) != tc.state || got.Text != tc.text || got.Also != tc.also {
				t.Errorf("ended %s %q %q, want %s %q %q", got.State, got.Text, got.Also, tc.state, tc.text, tc.also)
			}
			if p := rjParts(got); !slices.Equal(p, tc.parts) {
				t.Errorf("parts\n got  %q\n want %q", p, tc.parts)
			}
			if s := r.starts(); !slices.Equal(s, tc.starts) {
				t.Errorf("starts %q, want %q", s, tc.starts)
			}
			if got.Job.N != len(tc.ids)-strings.Count(strings.Join(tc.parts, "\n"), " failed ") || got.Job.Of != len(tc.ids) {
				t.Errorf("count %d of %d", got.Job.N, got.Job.Of)
			}
		})
	}
}

// The start answers the restart (resume) and keeps the job on its record; the resumed rows settle,
// learned from the job.
func TestRestartJobAnswersAndSettles(t *testing.T) {
	r := newRestartJobEnv(t)
	got := r.resume(t, false, rjA, rjC)
	rec := r.tracker.Record()
	if rec.Answer != "resume" || rec.Answered == "" || rec.Job != got.ID {
		t.Errorf("record answered %q %q, job %q, want resume and %s", rec.Answered, rec.Answer, rec.Job, got.ID)
	}
	var settled []string
	for _, s := range rec.Sessions {
		settled = append(settled, s.ID[len(s.ID)-1:]+" "+s.ResumedAs+" "+s.How)
	}
	if want := []string{"a s-a job", "b  ", "c s-c job", "d  "}; !slices.Equal(settled, want) {
		t.Errorf("rows %q, want %q", settled, want)
	}
}

func TestRestartJobRefusals(t *testing.T) {
	for _, tc := range []struct {
		name  string
		body  map[string]any
		ready error
		code  int
		says  string
	}{
		{name: "no ids", body: map[string]any{"boot": 1760529600, "ids": []string{}}, code: 400, says: "name the conversations"},
		{name: "an id that is not a UUID", body: map[string]any{"boot": 1760529600, "ids": []string{rjA, "PROJ-1"}}, code: 400, says: "not a claude session id"},
		{name: "another restart's boot", body: map[string]any{"boot": 1760000000, "ids": []string{rjA}}, code: 409, says: `{"error":"stale"}`},
		{name: "ids of no stopped row that can resume", body: map[string]any{"boot": 1760529600, "ids": []string{rjX, rjD}}, code: 409, says: `{"error":"nothing"}`},
		{name: "tmux not ready", body: map[string]any{"boot": 1760529600, "ids": []string{rjA}}, ready: errTmuxOff, code: 503, says: "tmux is not installed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRestartJobEnv(t)
			r.ready = tc.ready
			code, body := r.post(t, tc.body)
			if code != tc.code || !strings.Contains(body, tc.says) {
				t.Errorf("%d %s, want %d saying %q", code, body, tc.code, tc.says)
			}
			if rec := r.tracker.Record(); rec.Answered != "" || rec.Job != "" {
				t.Errorf("a refused start answered the restart: %+v", rec)
			}
		})
	}
}

var errTmuxOff = &testError{"tmux is not installed"}

type testError struct{ s string }

func (e *testError) Error() string { return e.s }

// Every row settled already: nothing to resume.
func TestRestartJobNothingWhenSettled(t *testing.T) {
	r := newRestartJobEnv(t)
	r.tracker.Resumed(rjA, "PROJ-1-2", "route")
	if code, body := r.post(t, map[string]any{"boot": 1760529600, "ids": []string{rjA}}); code != 409 || body != `{"error":"nothing"}` {
		t.Errorf("%d %s, want 409 nothing", code, body)
	}
}

// A second tab's POST while the job runs gets the running job back, its own ids ignored: one job,
// no session started twice.
func TestRestartJobSecondTabJoins(t *testing.T) {
	r := newRestartJobEnv(t)
	r.gate = make(chan struct{})
	rec := testkit.Call(t, r.e.Mux, "POST", "/api/restart/resume", map[string]any{"boot": 1760529600, "ids": []string{rjA, rjB}})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("first: %d %s", rec.Code, rec.Body.String())
	}
	firstID := testkit.Decode[startAnswer](t, rec).Job.ID
	rec = testkit.Call(t, r.e.Mux, "POST", "/api/restart/resume", map[string]any{"boot": 1760529600, "ids": []string{rjC, rjB}})
	second := testkit.Decode[startAnswer](t, rec).Job
	if rec.Code != http.StatusAccepted || second.ID != firstID {
		t.Errorf("second: %d %s, want 202 and job %s", rec.Code, second.ID, firstID)
	}
	close(r.gate)
	r.watch.wait(t, firstID)
	if s := r.starts(); !slices.Equal(s, []string{"a ", "b "}) {
		t.Errorf("starts %q, want a and b once", s)
	}
	running := 0
	_, _, records := activity.Of(r.e.Srv).List()
	for _, x := range records {
		if x.Job != nil && x.Job.Name == restartJobName {
			running++
		}
	}
	if running != 1 {
		t.Errorf("%d jobs, want 1", running)
	}
}

// Retry runs only the parts not done, with the kept carry; a row resumed meanwhile counts as done.
func TestRestartJobRetry(t *testing.T) {
	r := newRestartJobEnv(t)
	r.held["PROJ-1"] = "PROJ-1's review is being sent"
	r.refuse[rjC] = errTmuxOff
	first := r.resume(t, true, rjA, rjB, rjC)
	if first.Text != "1 of 3 resumed" || !first.Can.Retry {
		t.Fatalf("first: %q retry %v", first.Text, first.Can.Retry)
	}
	delete(r.held, "PROJ-1")
	delete(r.refuse, rjC)
	r.tracker.Resumed(rjC, "scratch-2", "route")
	if code, body := r.retry(t, first.ID); code != http.StatusAccepted {
		t.Fatalf("retry: %d %s", code, body)
	}
	got := r.watch.wait(t, first.ID)
	if got.State != activity.StateDone || got.Text != "Resumed 3 sessions" || got.Also != "1 told to carry on" {
		t.Errorf("ended %s %q %q", got.State, got.Text, got.Also)
	}
	want := []string{"a done Resumed in s-a, told to carry on", "b done Resumed in s-b", "c done Already resumed"}
	if p := rjParts(got); !slices.Equal(p, want) {
		t.Errorf("parts %q, want %q", p, want)
	}
	if s := r.starts(); !slices.Equal(s, []string{"b ", "c ", "a " + restartCarryPrompt}) {
		t.Errorf("starts %q", s)
	}
}

func TestRestartJobNoRetry(t *testing.T) {
	for _, tc := range []struct {
		name    string
		refuse  map[string]error
		another bool
		why     string
	}{
		{name: "every failure a refusal", refuse: map[string]error{rjA: &terminal.ResumeRefusal{Reason: terminal.NoConversation},
			rjB: &terminal.ResumeRefusal{Reason: terminal.NoDirectory, Dir: "/gone"}}, why: "nothing left that a retry can resume"},
		{name: "another restart since", refuse: map[string]error{rjA: errTmuxOff}, another: true, why: "another restart happened since"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRestartJobEnv(t)
			for id, err := range tc.refuse {
				r.refuse[id] = err
			}
			got := r.resume(t, false, rjA, rjB, rjC)
			if tc.another {
				r.tracker.set(&terminal.RestartRecord{Boot: 1760600000, Sessions: []terminal.RestartSession{{ID: rjA}}})
			}
			code, body := r.retry(t, got.ID)
			if code != http.StatusConflict || !strings.Contains(body, tc.why) {
				t.Errorf("retry: %d %s, want 409 saying %q", code, body, tc.why)
			}
			if !tc.another && (got.Can.Retry || !strings.Contains(got.Also, tc.why)) {
				t.Errorf("its record offers retry %v, says %q", got.Can.Retry, got.Also)
			}
		})
	}
}

// Not now in one tab, then in another: answered once, 200 both times; another restart's boot is
// stale.
func TestRestartAnswer(t *testing.T) {
	r := newRestartJobEnv(t)
	for i := range 2 {
		rec := testkit.Call(t, r.e.Mux, "POST", "/api/restart/answer", map[string]any{"boot": 1760529600, "answer": "not-now"})
		if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"ok":true}` {
			t.Errorf("answer %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	if rec := r.tracker.Record(); rec.Answer != "not-now" || rec.Answered != "2026-10-15T12:00:30Z" {
		t.Errorf("answered %q %q", rec.Answered, rec.Answer)
	}
	r.resume(t, false, rjA)
	if rec := r.tracker.Record(); rec.Answer != "not-now" {
		t.Errorf("a later resume changed the answer to %q", rec.Answer)
	}
	for _, tc := range []struct {
		body map[string]any
		code int
		says string
	}{
		{body: map[string]any{"boot": 1760000000, "answer": "not-now"}, code: 409, says: `{"error":"stale"}`},
		{body: map[string]any{"boot": 1760529600, "answer": "resume"}, code: 400, says: "only not-now"},
	} {
		rec := testkit.Call(t, r.e.Mux, "POST", "/api/restart/answer", tc.body)
		if rec.Code != tc.code || !strings.Contains(rec.Body.String(), tc.says) {
			t.Errorf("%v: %d %s, want %d saying %q", tc.body, rec.Code, rec.Body.String(), tc.code, tc.says)
		}
	}
}

// A turn that stopped long before the restart is not told to carry on, though it reads tool-pending:
// the job reads the row's end from the record as the dialog does. One that ran up to the end is.
func TestRestartJobStaleTurnNotCarried(t *testing.T) {
	for _, tc := range []struct {
		name, seen, also string
		starts           []string
	}{
		{name: "its last entry 5 days before the end", seen: "2026-10-20T11:21:00Z", starts: []string{"a "}},
		{name: "its last entry 20s before the end", seen: "2026-10-15T11:21:20Z", also: "1 told to carry on", starts: []string{"a " + restartCarryPrompt}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRestartJobEnv(t)
			rec := r.tracker.Record()
			rec.Sessions[0].Seen = tc.seen
			r.tracker.set(rec)
			got := r.resume(t, true, rjA)
			if string(got.State) != "done" || got.Also != tc.also {
				t.Errorf("ended %s %q %q, want done and also %q", got.State, got.Text, got.Also, tc.also)
			}
			if s := r.starts(); !slices.Equal(s, tc.starts) {
				t.Errorf("starts %q, want %q", s, tc.starts)
			}
		})
	}
}

// Three conversations of one ticket, resumed one at a time on the real tracker, a sample taken after
// the first one's session is up and before the second's: each of the three runs. A fresh session of
// the ticket sampled then settles the two still to come as replaced, and the job resumes them all
// the same, each row then settled as its own.
func TestRestartJobTicketRowsEachRun(t *testing.T) {
	for _, tc := range []struct {
		name  string
		fresh bool
		rows  []string
	}{
		{name: "the job's first session live at the sample", rows: []string{"PROJ-1-1 job s-a", "PROJ-1-2 job s-b", "PROJ-1-3 job s-c"}},
		{name: "a fresh session of the ticket live too", fresh: true, rows: []string{"PROJ-1-1 job s-a", "PROJ-1-2 job s-b", "PROJ-1-3 job s-c"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRestartJobEnv(t)
			web := filepath.Join(r.e.Root, "web")
			rec := restartRecord(
				terminal.RestartSession{ID: rjA, Name: "PROJ-1-1", Ticket: "PROJ-1", Role: "ticket", Cwd: web},
				terminal.RestartSession{ID: rjB, Name: "PROJ-1-2", Ticket: "PROJ-1", Role: "ticket", Cwd: web},
				terminal.RestartSession{ID: rjC, Name: "PROJ-1-3", Ticket: "PROJ-1", Role: "ticket", Cwd: web})
			var live []terminal.RestartSession
			if tc.fresh {
				live = append(live, terminal.RestartSession{ID: rjX, Name: "PROJ-1-9", Ticket: "PROJ-1", Role: "ticket"})
			}
			tracker := terminal.RestartSampled(*rec, func() []terminal.RestartSession { return live })
			got, _ := restartOpsBySrv.Load(r.e.Srv)
			ops := got.(*restartOps)
			ops.tracker = tracker
			ops.start = func(c terminal.Resume, cols, rows int) (string, error) {
				if c.ID == rjB {
					tracker.Sample(context.Background())
				}
				name, err := r.start(c, cols, rows)
				live = append(live, terminal.RestartSession{ID: c.ID, Name: name, Ticket: c.Ticket, Role: c.Role})
				return name, err
			}
			job := r.resume(t, false, rjA, rjB, rjC)
			if string(job.State) != "done" || job.Text != "Resumed 3 sessions" {
				t.Errorf("ended %s %q", job.State, job.Text)
			}
			if parts := rjParts(job); !slices.Equal(parts, []string{"a done Resumed in s-a", "b done Resumed in s-b", "c done Resumed in s-c"}) {
				t.Errorf("parts %q", parts)
			}
			if s := r.starts(); !slices.Equal(s, []string{"a ", "b ", "c "}) {
				t.Errorf("starts %q, want all three", s)
			}
			var rows []string
			for _, s := range tracker.Record().Sessions {
				rows = append(rows, s.Name+" "+s.How+" "+s.ResumedAs)
			}
			if !slices.Equal(rows, tc.rows) {
				t.Errorf("rows %q, want %q", rows, tc.rows)
			}
		})
	}
}
