//go:build darwin || linux

package tickets

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// The batch resume as the server binds it: the server's tracker, the ticket routes' terminals and
// claude --resume on a real tmux server. A conversation cut off mid-turn, resumed with carry on,
// starts on the carry-on prompt as claude's last argument, and its row settles, learned from the job.
func TestRestartJobOnTheTerminals(t *testing.T) {
	t.Parallel()
	s := newSubmitEnv(t)
	space := filepath.Join(s.Spaces, "DEMO-7")
	if err := os.MkdirAll(space, 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(s.Srv.Cfg.ClaudeProjectsDir, "-conv", submitOld+".jsonl"), strings.Join(rjCut(space), "\n")+"\n")
	tr := terminal.RestartWith(t, s.Srv, terminal.RestartRecord{Boot: 7, Sessions: []terminal.RestartSession{
		{ID: submitOld, Name: "DEMO-7-claude", Ticket: "DEMO-7", Role: terminal.TicketRole, Workspace: space, Cwd: space}}})
	w := &jobWatch{js: activity.JobsOf(s.Srv), ended: make(chan string, 4)}
	w.js.Settled(func(id string) { w.ended <- id })
	rec := testkit.Call(t, s.Mux, "POST", "/api/restart/resume", map[string]any{"boot": 7, "ids": []string{submitOld}, "carry": true})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("start: %d %s", rec.Code, rec.Body.String())
	}
	got := w.wait(t, testkit.Decode[startAnswer](t, rec).Job.ID)
	if got.State != activity.StateDone || got.Text != "Resumed 1 session" || got.Also != "1 told to carry on" {
		t.Errorf("ended %s %q %q", got.State, got.Text, got.Also)
	}
	args := s.claudeArgs(t)
	if !slices.Contains(args, submitOld) || args[len(args)-1] != terminal.CarryOnPrompt {
		t.Errorf("claude's arguments %q: want --resume %s and the carry-on prompt last", args, submitOld)
	}
	row := tr.Record().Sessions[0]
	if row.Resumed == "" || row.How != "job" || row.ResumedAs == "" {
		t.Errorf("row %+v, want settled by the job", row)
	}
	if rec := tr.Record(); rec.Answer != "resume" || rec.Job != got.ID {
		t.Errorf("record answered %q, job %q", rec.Answer, rec.Job)
	}
}
