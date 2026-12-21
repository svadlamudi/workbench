//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"maps"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/tour"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// GET /api/dashboard notes on each awaiting-review ticket how the walkthrough of its workspace's
// changes stands, and on no other ticket.
func TestDashboardNotesTheWalkthroughOfATicketAwaitingReview(t *testing.T) {
	t.Parallel()
	e := walkthrough.NewTicketWalkEnv(t)
	walkthrough.WalksBySrv.Store(e.S, e.Wt)
	t.Cleanup(func() { walkthrough.WalksBySrv.Delete(e.S) })
	e.Status("WT-1", keys.StatusAwaitingReview)
	e.Status("WT-2", keys.StatusAwaitingReview)
	j, _ := e.Wt.Start(e.Project("WT-1"), walkthrough.WalkGenerate, tour.WalkTarget{}, func(ctx context.Context, j *agentrun.WalkJob) agentrun.WalkEvent {
		run, _ := walkthrough.WalkRequest{}.Run()
		return e.Wt.Generate(ctx, j, e.Project("WT-1"), run, nil)
	})
	agentrun.WaitJob(t, j)
	d := NewDashboard(e.S)
	d.panes = func(context.Context, string) ([]board.TmuxPane, error) { return nil, nil }
	d.hostTable = func(context.Context) (string, error) { return "", nil }
	d.started = func(context.Context, []int, time.Time) map[int]time.Time { return nil }
	notes := func() map[string]string {
		out := map[string]string{}
		for _, t := range d.Build(context.Background(), time.Now(), dashDays).Tickets {
			out[t.Key] = t.Walkthrough
		}
		return out
	}
	if got := notes(); !maps.Equal(got, map[string]string{"WT-1": walkthrough.WalkNoteReady, "WT-2": ""}) {
		t.Errorf("notes %v", got)
	}
	e.Status("WT-1", keys.StatusImplementing)
	if got := notes(); got["WT-1"] != "" {
		t.Errorf("a ticket in progress: %q", got["WT-1"])
	}
	var payload struct {
		Tickets []map[string]any `json:"tickets"`
	}
	e.Status("WT-1", keys.StatusAwaitingReview)
	data, _ := json.Marshal(d.Build(context.Background(), time.Now(), dashDays))
	if err := json.Unmarshal(data, &payload); err != nil {
		t.Fatal(err)
	}
	for _, tk := range payload.Tickets {
		if _, has := tk["walkthrough"]; has != (tk["key"] == "WT-1") {
			t.Errorf("%v: walkthrough %v", tk["key"], tk["walkthrough"])
		}
	}
}
