//go:build darwin || linux

package agent

import (
	"net/http"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickets"
)

// A terminal working in the group refuses the split, naming it; forced, the terminal is ended and the
// split goes through. An agent's answer running in the group refuses it likewise.
func TestStackSplitBusy(t *testing.T) {
	e := tickets.NewSplitEnv(t)
	tc := terminal.StartTestTmux(t)
	e.O.Term = &terminal.Terminals{S: e.Srv, Tmux: tc, Shell: testkit.TestShell(t), Host: "test-host"}
	if err := tc.NewSession(terminal.NewSessionCmd{Name: "ACME-12-g4", Dir: filepath.Join(e.G4, "api"), Cols: 80, Rows: 24, Argv: []string{"/bin/sleep", "600"}}); err != nil {
		t.Fatal(err)
	}
	if err := tc.NewSession(terminal.NewSessionCmd{Name: "elsewhere", Dir: e.Space, Cols: 80, Rows: 24, Argv: []string{"/bin/sleep", "600"}}); err != nil {
		t.Fatal(err)
	}
	body := map[string]any{"ws": e.Space, "group": "G4", "key": "nt-acme12-widget-sync"}
	code, _, raw := e.Split(t, body)
	if code != http.StatusConflict || raw["busy"] != true || !reflect.DeepEqual(raw["terminals"], []any{"ACME-12-g4"}) || raw["error"] != "G4 is in use: ACME-12-g4" {
		t.Fatalf("busy: %d %v", code, raw)
	}

	a := agentsOf(e.Srv)
	a.mu.Lock()
	if a.convs == nil {
		a.convs = map[string]*agentConv{}
	}
	a.convs["c1"], a.running["c1"] = &agentConv{ID: "c1", Title: "Why the sync", Root: e.G4}, &agentrun.WalkJob{}
	a.mu.Unlock()
	code, _, raw = e.Split(t, body)
	if code != http.StatusConflict || !reflect.DeepEqual(raw["runs"], []any{`the agent's answer in "Why the sync"`}) {
		t.Fatalf("an agent's answer: %d %v", code, raw)
	}
	a.mu.Lock()
	delete(a.running, "c1")
	a.mu.Unlock()

	body["force"] = true
	code, got, _ := e.Split(t, body)
	if code != http.StatusOK || !reflect.DeepEqual(got.Notes, []string{"ended the terminals ACME-12-g4"}) {
		t.Fatalf("forced: %d %+v", code, got)
	}
	if tc.HasSession("ACME-12-g4") || !tc.HasSession("elsewhere") {
		t.Errorf("the group's terminal there %v, the other's %v", tc.HasSession("ACME-12-g4"), tc.HasSession("elsewhere"))
	}
}
