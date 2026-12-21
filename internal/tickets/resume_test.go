package tickets

import (
	"net/http"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// Resume brings a stopped ticket's agent back on the conversation it had, with no prompt: in its
// dead pane, and in a new ticket session once its terminal was ended from outside. A claude that
// runs is left as it is, and a ticket with no conversation kept says so and starts none.
func TestTicketsResume(t *testing.T) {
	t.Parallel()
	s := newSubmitEnv(t).profiled(t)
	settings := `{"teammateMode":"in-process"}`
	resume := func(body map[string]any) (int, map[string]any) {
		t.Helper()
		rec := testkit.Call(t, s.Mux, "POST", "/api/tickets/resume", body)
		return rec.Code, testkit.Decode[map[string]any](t, rec)
	}

	if code, got := resume(map[string]any{"key": "DEMO-8"}); code != http.StatusConflict || got["error"] != "no-session" {
		t.Errorf("no conversation kept: %d %v", code, got)
	}
	if list, err := s.O.Term.Sessions(); err != nil || len(list) != 0 {
		t.Errorf("a session started for a ticket with nothing to resume: %+v, %v", list, err)
	}

	s.transcript(t, submitPane)
	s.session(t, "DEMO-7-claude", "DEMO-7", submitPane, "/bin/sh", "-c", "exit 0")
	if !testkit.Eventually(5*time.Second, func() bool { return s.pane(t, "DEMO-7-claude", "#{pane_dead}") == "1" }) {
		t.Fatal("the pane did not die")
	}
	code, got := resume(map[string]any{"key": "DEMO-7"})
	if code != http.StatusOK || got["mode"] != tickettool.SubmitResumed || got["name"] != "DEMO-7-claude" {
		t.Fatalf("dead pane: %d %v", code, got)
	}
	if args := s.claudeArgs(t); !slices.Equal(args, []string{"--resume", submitPane, "-n", "DEMO-7-claude", "--permission-mode", "auto", "--settings", settings}) {
		t.Errorf("claude ran with %q", args)
	}

	if !testkit.Eventually(5*time.Second, func() bool { return s.pane(t, "DEMO-7-claude", "#{pane_dead}") == "0" }) {
		t.Fatal("the pane did not come back")
	}
	if code, got := resume(map[string]any{"key": "DEMO-7"}); code != http.StatusOK || got["mode"] != tickettool.SubmitLive || got["name"] != "DEMO-7-claude" {
		t.Errorf("running already: %d %v", code, got)
	}

	terminal.MustTmux(t, s.tc, "kill-session", "-t", terminal.TargetSession("DEMO-7-claude"))
	_ = os.Remove(s.record)
	code, got = resume(map[string]any{"key": "DEMO-7", "cols": 100, "rows": 30})
	if code != http.StatusOK || got["mode"] != tickettool.SubmitResumed || got["name"] != "DEMO-7-1" {
		t.Fatalf("terminal gone: %d %v", code, got)
	}
	if args := s.claudeArgs(t); !slices.Equal(args, []string{"--resume", submitOld, "-n", "DEMO-7-1", "--permission-mode", "auto", "--settings", settings}) {
		t.Errorf("claude ran with %q", args)
	}

	s.O.ClaimSubmit("DEMO-7", "a submit of DEMO-7 is running")
	if code, got := resume(map[string]any{"key": "DEMO-7"}); code != http.StatusConflict || got["error"] != "submitting" {
		t.Errorf("while a submit runs: %d %v", code, got)
	}
	s.O.ReleaseSubmit("DEMO-7")
	if rec := testkit.Call(t, s.Mux, "POST", "/api/tickets/resume", map[string]any{"key": "DEMO-9"}); rec.Code != http.StatusNotFound {
		t.Errorf("unknown ticket: %d %s", rec.Code, rec.Body)
	}
}

// A ticket's resume takes the mode its conversation was explicitly started with, whatever Settings
// says by then; one started on Settings' mode takes Settings' as it is at the resume.
func TestTicketsResumeKeepsAnExplicitMode(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, pick, want string
	}{
		{"started on Settings' mode", "", "acceptEdits"},
		{"started with plan picked", "plan", "plan"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := newSubmitEnv(t).profiled(t)
			s.transcript(t, submitPane)
			terminal.KeepPick(t, s.O.Term, submitPane, tc.pick)
			s.O.S.Cfg.TicketDefaults.PermissionMode = "acceptEdits"
			s.session(t, "DEMO-7-claude", "DEMO-7", submitPane, "/bin/sh", "-c", "exit 0")
			if !testkit.Eventually(5*time.Second, func() bool { return s.pane(t, "DEMO-7-claude", "#{pane_dead}") == "1" }) {
				t.Fatal("the pane did not die")
			}
			if rec := testkit.Call(t, s.Mux, "POST", "/api/tickets/resume", map[string]any{"key": "DEMO-7"}); rec.Code != http.StatusOK {
				t.Fatalf("resume: %d %s", rec.Code, rec.Body)
			}
			if args := s.claudeArgs(t); !slices.Equal(args, []string{"--resume", submitPane, "-n", "DEMO-7-claude", "--permission-mode", tc.want, "--settings", `{"teammateMode":"in-process"}`}) {
				t.Errorf("claude ran with %q", args)
			}
		})
	}
}
