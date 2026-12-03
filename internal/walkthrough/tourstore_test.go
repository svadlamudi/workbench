//go:build darwin || linux

package walkthrough

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/agentrun"
	"github.com/svadlamudi/workbench/internal/tour"
)

// A ticket's walkthrough is kept in its space alone, its record and its entry of the Walkthroughs
// list, so that removing the space's docs folder, as `ticket clean` removes the space, takes it away.
func TestTicketWalkthroughGoesWithItsSpace(t *testing.T) {
	e := NewTicketWalkEnv(t)
	p := e.Project("WT-1")
	run, err := WalkRequest{}.Run()
	if err != nil {
		t.Fatal(err)
	}
	j, _ := e.Wt.Start(p, WalkGenerate, tour.WalkTarget{}, func(ctx context.Context, j *agentrun.WalkJob) agentrun.WalkEvent {
		return e.Wt.Generate(ctx, j, p, run, nil)
	})
	if done := agentrun.WaitJob(t, j); done.OK == nil || !*done.OK {
		t.Fatalf("the generation: %+v", done)
	}
	walks := filepath.Join(e.Spaces, "WT-1", e.Cfg.EffectiveSpaceDocsFolder(), "walkthroughs")
	if m := tour.ReadRecord(t, filepath.Join(walks, "changes.json")); m.Path != p.Cfg.Path || m.Tour == nil {
		t.Errorf("the record in the space: %+v", m)
	}
	entries, _ := filepath.Glob(filepath.Join(walks, "tours", "*.json"))
	if len(entries) != 1 {
		t.Errorf("the space's entries of the list: %q", entries)
	}
	for _, d := range []string{"walkthroughs", "tours"} {
		if ents, _ := os.ReadDir(filepath.Join(e.Dir, "cfg", d)); len(ents) != 0 {
			t.Errorf("the config dir's %s holds %v", d, ents)
		}
	}
	if tours := tour.ListTours(e.Cfg); len(tours) != 1 || tours[0].Project != p.Cfg.ID {
		t.Errorf("the list: %+v", tours)
	}
	if cur := e.Current(e.Wt, "WT-1"); cur == nil || cur.Stale {
		t.Fatalf("current: %+v", cur)
	}

	if err := os.RemoveAll(filepath.Join(e.Spaces, "WT-1", e.Cfg.EffectiveSpaceDocsFolder())); err != nil {
		t.Fatal(err)
	}
	if cur := e.Current(e.Wt, "WT-1"); cur != nil {
		t.Errorf("current once the docs folder is gone: %+v", cur)
	}
	if tours := tour.ListTours(e.Cfg); len(tours) != 0 {
		t.Errorf("the list once the docs folder is gone: %+v", tours)
	}
}
