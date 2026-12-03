//go:build darwin || linux

package today

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	journalpkg "github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// The journal's watcher tells the fallback of each ticket it sees come to await review, from another
// status or straight into it, and of none its first look finds there.
func TestJournalTellsTheTicketsComeToAwaitReview(t *testing.T) {
	e := journalSetup(t)
	var told []string
	e.j.awaitingReview = func(key string) { told = append(told, key) }
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", keys.StatusImplementing, "", "2026-10-19T13:00:00Z", ""))
	e.write("DEMO-2.json", journalTicketFile("DEMO-2", keys.StatusAwaitingReview, "", "2026-10-19T13:00:00Z", ""))
	e.scan()
	if len(told) != 0 {
		t.Fatalf("the first look told %q", told)
	}
	e.write("DEMO-1.json", journalTicketFile("DEMO-1", keys.StatusAwaitingReview, "", "2026-10-19T14:00:20Z", ""))
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	e.write("DEMO-3.json", journalTicketFile("DEMO-3", keys.StatusAwaitingReview, "", "2026-10-19T14:00:50Z", ""))
	e.write("DEMO-2.json", journalTicketFile("DEMO-2", keys.StatusPROpen, "", "2026-10-19T14:00:50Z", ""))
	e.clock.Advance(journalpkg.JournalEvery)
	e.scan()
	if !slices.Equal(told, []string{"DEMO-1", "DEMO-3"}) {
		t.Errorf("told %q", told)
	}
}

// The journal's watcher starts once every feature registered its routes, the walkthroughs' fallback
// among them, so that its first look tells the fallback of a ticket that came to await review while
// Workbench was down.
func TestJournalTellsTheFallbackOfATicketComeWhileDown(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	journalNew(e.S).scan(context.Background())
	e.Status("WT-1", keys.StatusAwaitingReview)
	savedRegistrars, savedStarters, savedWatch := serverpkg.RouteRegistrars, serverpkg.FeatureStarters, journalpkg.JournalWatch
	t.Cleanup(func() {
		serverpkg.RouteRegistrars, serverpkg.FeatureStarters, journalpkg.JournalWatch = savedRegistrars, savedStarters, savedWatch
	})
	journalpkg.JournalWatch = true
	serverpkg.FeatureStarters = []func(*serverpkg.Server){startJournal}
	serverpkg.RouteRegistrars = []func(*serverpkg.Server, *http.ServeMux){func(s *serverpkg.Server, _ *http.ServeMux) {
		e.Wt.Auto = walkthrough.NewWalkAuto(e.Wt)
		walkthrough.WalksBySrv.Store(s, e.Wt)
	}}
	e.S.Routes(http.NewServeMux(), http.NotFoundHandler())
	t.Cleanup(func() {
		e.S.StopFeatures(time.Now().Add(10 * time.Second))
		walkthrough.WalksBySrv.Delete(e.S)
	})
	queued := func() bool {
		e.Wt.Auto.Mu.Lock()
		defer e.Wt.Auto.Mu.Unlock()
		return slices.Equal(e.Wt.Auto.State.Queue, []string{"WT-1"})
	}
	if !testkit.Eventually(10*time.Second, queued) {
		t.Errorf("the fallback was told of no ticket: %+v", e.AutoState())
	}
}
