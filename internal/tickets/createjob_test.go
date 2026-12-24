//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// startAnswer is a start route's 202 {job}, or its {job, joined}.
type startAnswer struct {
	Job    activity.Record `json:"job"`
	Joined bool            `json:"joined"`
}

// jobWatch hears the env's jobs end.
type jobWatch struct {
	js    *activity.Jobs
	ended chan string
}

func (m *moveEnv) jobs(t *testing.T) *jobWatch {
	t.Helper()
	w := &jobWatch{js: activity.JobsOf(m.Srv), ended: make(chan string, 16)}
	w.js.Settled(func(id string) { w.ended <- id })
	return w
}

// wait waits for job id to end and answers its record.
func (w *jobWatch) wait(t *testing.T, id string) activity.Record {
	t.Helper()
	for {
		select {
		case got := <-w.ended:
			if got != id {
				continue
			}
			r, _, err := w.js.Get(id)
			if err != nil {
				t.Fatal(err)
			}
			return r
		case <-time.After(60 * time.Second):
			t.Fatalf("job %s never ended", id)
		}
	}
}

func createdOf(t *testing.T, r activity.Record) workspaceCreated {
	t.Helper()
	var res workspaceCreated
	if r.Job == nil || json.Unmarshal(r.Job.Result, &res) != nil {
		t.Fatalf("no result in %+v", r)
	}
	return res
}

func (m *moveEnv) post(t *testing.T, body map[string]any) (int, startAnswer, string) {
	t.Helper()
	rec := testkit.Call(t, m.Mux, "POST", "/api/sessions/workspace", body)
	if rec.Code != http.StatusAccepted && rec.Code != http.StatusOK {
		return rec.Code, startAnswer{}, rec.Body.String()
	}
	return rec.Code, testkit.Decode[startAnswer](t, rec), ""
}

// Create Workspace answers at once with its job, running while the ticket CLI is held by another
// command: the same conversation's Create joins it, another job on its ticket is refused, and Stop
// ends it before its first step, nothing made.
func TestCreateWorkspaceJobJoinsRefusesAndStops(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	jobs := m.jobs(t)
	const unwritten = "5ab0b1d0-0000-4000-8000-0000000000ff"
	m.O.CLI <- struct{}{} // another ticket command runs
	code, got, _ := m.post(t, map[string]any{"id": unwritten, "ticket": "DEMO-8", "repos": []string{"web"}})
	if code != http.StatusAccepted || got.Job.State != activity.StateRunning || got.Job.Text != "Making DEMO-8's workspace" || got.Job.Key != "DEMO-8" || !got.Job.Can.Stop {
		t.Fatalf("the start: %d %+v", code, got.Job)
	}
	id := got.Job.ID
	if !testkit.Eventually(30*time.Second, func() bool { r, _, _ := jobs.js.Get(id); return r.Job.Step == "waiting for another ticket command" }) {
		t.Fatal("it never said it waits for the ticket CLI")
	}

	code, again, _ := m.post(t, map[string]any{"id": unwritten, "ticket": "DEMO-8", "repos": []string{"web"}})
	if code != http.StatusOK || !again.Joined || again.Job.ID != id {
		t.Errorf("the same conversation's Create again: %d %+v", code, again)
	}
	code, _, body := m.post(t, map[string]any{"id": submitNew, "ticket": "DEMO-8", "repos": []string{"web"}})
	if code != http.StatusConflict || !strings.Contains(body, "DEMO-8 is busy: making DEMO-8's workspace") {
		t.Errorf("another conversation's Create on the same ticket: %d %s", code, body)
	}

	if _, err := jobs.js.Stop(id); err != nil {
		t.Fatal(err)
	}
	r := jobs.wait(t, id)
	if r.State != activity.StateStopped || r.Text != "Stopped before anything was made" || !r.Seen || r.Can.Retry != true {
		t.Errorf("stopped while it waited: %s %q seen %v retry %v", r.State, r.Text, r.Seen, r.Can.Retry)
	}
	<-m.O.CLI
	if got := testkit.Invocations(t, m.CLILog); len(got) != 0 {
		t.Errorf("a stopped Create ran %q", got)
	}
}

// Retry runs a failed Create again from its kept request: a no-ticket item made the first time is not
// made again, its workspace made under the same record.
func TestCreateWorkspaceJobRetry(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	m.Srv.Cfg.DocsDir, m.Srv.Cfg.BriefRef = filepath.Join(m.Root, "docs"), "notes/{key}-brief.md"
	m.O.IdleWait = 50 * time.Millisecond // the claude it resumes never registers: its move times out, at once
	jobs := m.jobs(t)
	m.conversation(t, submitNew, filepath.Join(m.clones, "api"))
	fails := filepath.Join(m.Tickets, ".space-fails")
	testkit.WriteFile(t, fails, "")
	_, got, _ := m.post(t, map[string]any{"id": submitNew, "title": "Tidy the export copy", "repos": []string{"docs"}})
	key := "nt-tidy-the-export-copy"
	r := jobs.wait(t, got.Job.ID)
	if r.State != activity.StateFailed || r.Key != key || !strings.HasPrefix(r.Text, "Not made: ") || !strings.Contains(r.Text, "cannot add the worktrees") || !r.Can.Retry || r.Also != key+" is on the board" {
		t.Fatalf("the space step failed: %s %q %q %q retry %v", r.State, r.Key, r.Text, r.Also, r.Can.Retry)
	}
	if err := os.Remove(fails); err != nil {
		t.Fatal(err)
	}
	rec := testkit.Call(t, m.Mux, "POST", "/api/activity/"+r.ID+"/retry", nil)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("retry: %d %s", rec.Code, rec.Body.String())
	}
	r = jobs.wait(t, r.ID)
	res := createdOf(t, r)
	var cmds []string
	for _, st := range res.Steps {
		cmds = append(cmds, st.Cmd)
	}
	if r.State != activity.StateDone || !res.OK || res.Key != key || !slices.Equal(cmds, []string{"ticket space " + key + " docs", "ticket start " + key + " --session " + submitNew}) {
		t.Errorf("the retry: %s %q %+v %q", r.State, r.Text, res, cmds)
	}
	if res.Conflict == nil || res.Conflict.Reason != "timeout" {
		t.Errorf("the retry's move: %+v, want the timeout conflict", res.Conflict)
	}
}

// A new item is named, for the job's line, as soon as its key is chosen: before its first step runs.
func TestCreateWorkspaceNamesItsItemFirst(t *testing.T) {
	t.Parallel()
	m := newMoveEnv(t)
	m.Srv.Cfg.DocsDir, m.Srv.Cfg.BriefRef = filepath.Join(m.Root, "docs"), "notes/{key}-brief.md"
	o := ticketExtrasOf(m.Srv).(*TicketOps)
	if err := o.LockCLI(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer o.UnlockCLI()
	var heard []string
	res := o.createWorkspace(context.Background(), workspaceInput{id: submitNew, title: "Tidy the export copy", repos: []string{"docs"}},
		func(step string) { heard = append(heard, "step: "+step) }, func(key string) { heard = append(heard, "named: "+key) })
	if !res.OK || len(heard) < 2 || heard[0] != "named: nt-tidy-the-export-copy" || !strings.HasPrefix(heard[1], "step: ") {
		t.Errorf("heard %q, made %+v", heard, res)
	}
}
