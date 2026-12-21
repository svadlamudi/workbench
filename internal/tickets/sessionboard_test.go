//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/timex"
)

// The dashboard lists the marks with the sessions, after dropping those of the sessions that came
// back; a server without a board lists none.
func TestDashboardSessionBoard(t *testing.T) {
	t.Parallel()
	e := newDashEnv(t)
	e.Srv.Cfg.Listen, e.Srv.Cfg.Path = "127.0.0.1:7878", filepath.Join(e.root, "cfg", "config.json")
	if got := e.Build(dashDays).SessionBoard; got != nil {
		t.Fatalf("a server without a board lists %v", got)
	}
	mux := http.NewServeMux()
	terminal.RegisterSessionBoard(e.Srv, mux)
	sb := terminal.SessionMarksOf(e.Srv).(*terminal.SessionBoard)
	sb.Now = func() time.Time { return testkit.DashNow }
	sec := func(d time.Duration) int64 { return testkit.DashNow.Add(d).Unix() }
	e.panes = []board.TmuxPane{{Socket: "cbt-test", Session: "adhoc-sh-1", PaneID: "%1", Kind: "shell", Command: "sh", CWD: e.root, Activity: sec(-time.Hour), Active: true}}
	if got := e.Build(dashDays).SessionBoard; got == nil || len(got) != 0 {
		t.Fatalf("no marks yet: %#v", got)
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/board", map[string]string{"id": "tmux:adhoc-sh-1", "state": terminal.SessionDismissed}); rec.Code != http.StatusOK {
		t.Fatalf("dismiss: %d %s", rec.Code, rec.Body)
	}
	data, err := json.Marshal(e.Build(dashDays))
	if err != nil {
		t.Fatal(err)
	}
	if want := `"sessionBoard":{"tmux:adhoc-sh-1":{"state":"dismissed","at":"` + timex.RFC3339(testkit.DashNow) + `"}}`; !strings.Contains(string(data), want) {
		t.Errorf("payload has no %s", want)
	}

	// a tmux that fails lists no shell, which loses no mark however long ago its session was seen
	e.d.panes = func(context.Context, string) ([]board.TmuxPane, error) { return nil, errors.New("tmux timed out") }
	sb.Mu.Lock()
	sb.Marks["tmux:adhoc-sh-1"] = terminal.SessionEntry{SessionMark: terminal.BoardMark(terminal.SessionDismissed, testkit.DashNow), Seen: timex.RFC3339(testkit.DashNow.Add(-31 * 24 * time.Hour))}
	sb.Mu.Unlock()
	if got := e.Build(dashDays).SessionBoard; len(got) != 1 {
		t.Errorf("marks after tmux failed: %v", got)
	}
	e.d.panes = func(context.Context, string) ([]board.TmuxPane, error) { return slices.Clone(e.panes), nil }
	e.panes[0].Activity = sec(time.Second) // output after it was dismissed: it comes back
	if got := e.Build(dashDays).SessionBoard; len(got) != 0 {
		t.Errorf("marks after the shell's output: %v", got)
	}
	data, _ = os.ReadFile(filepath.Join(e.root, "cfg", journal.JournalDirName, testkit.DashNow.Format("2006-01")+".jsonl"))
	if lines := strings.Split(strings.TrimSpace(string(data)), "\n"); len(lines) != 2 || !strings.Contains(lines[1], `"to":"restored","name":"adhoc-sh-1"`) {
		t.Errorf("journal:\n%s", data)
	}
}
