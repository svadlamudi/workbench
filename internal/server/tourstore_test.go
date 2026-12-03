//go:build darwin || linux

package server

import (
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tour"
)

// discover moves into each ticket space it adds what the config dir holds of its walkthroughs, so that
// `ticket clean`, removing a space whose walkthroughs nothing read since, takes them with it rather
// than leave them in the config dir and the list. Another workspace's stay.
func TestDiscoverMovesWalkthroughsIntoSpaces(t *testing.T) {
	e := tour.NewWalkStoreEnv(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	other, ask := filepath.Join(e.Spaces, "PROJ-1025"), filepath.Join(e.Spaces, "pr-web-7")
	for _, d := range []string{other, ask} {
		if err := os.MkdirAll(filepath.Join(d, "web"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	tour.WalkRecord(t, filepath.Join(e.CfgWalks, "proj-1024.json"), "proj-1024", e.Space, tour.WalkTarget{}, at)
	tour.WalkEntry(t, e.CfgTours, "a-proj-1024", "proj-1024", at)
	tour.WalkEntry(t, e.CfgTours, "b-proj-1025", "proj-1025", at.Add(time.Minute))
	tour.WalkEntry(t, e.CfgTours, "c-web", "web", at.Add(2*time.Minute))
	tour.WalkEntry(t, e.CfgTours, "d-pr", "pr-web-7", at.Add(3*time.Minute))

	ServerWith(e.Cfg).Discover()
	for _, f := range []string{filepath.Join(e.Walks, "changes.json"), filepath.Join(e.Walks, "tours", "a-proj-1024.json"),
		filepath.Join(other, e.Docs, "walkthroughs", "tours", "b-proj-1025.json")} {
		if !testkit.Exists(f) {
			t.Errorf("%s is not in its space", f)
		}
	}
	for _, id := range []string{"c-web", "d-pr"} {
		if !testkit.Exists(filepath.Join(e.CfgTours, id+".json")) {
			t.Errorf("another workspace's %s moved", id)
		}
	}

	if err := os.RemoveAll(e.Space); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, st := range tour.ListTours(e.Cfg) {
		ids = append(ids, st.ID)
	}
	if !slices.Equal(ids, []string{"d-pr", "c-web", "b-proj-1025"}) {
		t.Errorf("the list once PROJ-1024's space is gone: %q", ids)
	}
	if testkit.Exists(filepath.Join(e.CfgWalks, "proj-1024.json")) || testkit.Exists(filepath.Join(e.CfgTours, "a-proj-1024.json")) {
		t.Error("the space gone, its walkthroughs stayed in the config dir")
	}
}

// The Walkthroughs list holds the config dir's entries and each ticket space's, newest first, an entry
// both hold once; a space gone takes its entries with it. Deleting an entry removes it where it is.
func TestListToursOfSpaces(t *testing.T) {
	e := tour.NewWalkStoreEnv(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	other := filepath.Join(e.Spaces, "nt-wiki-tidy")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	tour.WalkEntry(t, e.CfgTours, "a-web", "web", at)
	tour.WalkEntry(t, filepath.Join(e.Walks, "tours"), "b-proj", "proj-1024", at.Add(time.Minute))
	tour.WalkEntry(t, filepath.Join(e.Walks, "tours"), "c-both", "proj-1024", at.Add(2*time.Minute))
	tour.WalkEntry(t, e.CfgTours, "c-both", "proj-1024", at.Add(2*time.Minute))
	tour.WalkEntry(t, filepath.Join(other, e.Docs, "walkthroughs", "tours"), "d-wiki", "nt-wiki-tidy", at.Add(3*time.Minute))
	tour.WalkEntry(t, filepath.Join(e.Spaces, "pr-web-7", e.Docs, "walkthroughs", "tours"), "e-pr", "pr-web-7", at.Add(4*time.Minute))
	ids := func() []string {
		var out []string
		for _, st := range tour.ListTours(e.Cfg) {
			out = append(out, st.ID)
		}
		return out
	}
	if got := ids(); !slices.Equal(got, []string{"d-wiki", "c-both", "b-proj", "a-web"}) {
		t.Errorf("the list: %q", got)
	}

	s := ServerWith(e.Cfg)
	del := func(id string) int {
		return testkit.Call(t, http.HandlerFunc(s.handleDeleteTour), "DELETE", "/api/tours?id="+id, nil).Code
	}
	if code := del("c-both"); code != http.StatusOK || testkit.Exists(filepath.Join(e.Walks, "tours", "c-both.json")) || testkit.Exists(filepath.Join(e.CfgTours, "c-both.json")) {
		t.Errorf("deleting an entry both held: %d", code)
	}
	if code := del("b-proj"); code != http.StatusOK || testkit.Exists(filepath.Join(e.Walks, "tours", "b-proj.json")) {
		t.Errorf("deleting a space's entry: %d", code)
	}
	if code := del("b-proj"); code != http.StatusNotFound {
		t.Errorf("deleting it again: %d", code)
	}
	if err := os.RemoveAll(other); err != nil {
		t.Fatal(err)
	}
	if got := ids(); !slices.Equal(got, []string{"a-web"}) {
		t.Errorf("once the space is gone: %q", got)
	}
}
