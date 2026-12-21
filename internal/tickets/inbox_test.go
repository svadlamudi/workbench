//go:build darwin || linux

package tickets

import (
	"net/http"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// gh runs in one of the ticket routes' PR slots, so that the drawer and the inbox never run more
// than prWorkers gh calls together.
func TestInboxRunsGHInTheTicketRoutesSlots(t *testing.T) {
	t.Parallel()
	s := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-inbox-" + textx.RandomHex(4), TicketsDir: t.TempDir()})
	mux := http.NewServeMux()
	s.Routes(mux, http.NotFoundHandler())
	v, ok := github.InboxBySrv.Load(s)
	if !ok {
		t.Fatal("no inbox")
	}
	ib := v.(*github.InboxOps)
	clock := &testkit.InboxClock{T: testkit.InboxNow}
	fake := &testkit.InboxFake{Answers: map[string]testkit.InboxAnswer{}, Called: make(chan struct{}, 1)}
	ib.Now, ib.Loc, ib.Run, ib.FreshWait = clock.Now, testkit.InboxZone, fake.Run, 20*time.Millisecond
	t.Cleanup(func() { github.InboxWait(ib) })
	slots := ticketExtrasOf(s).(*TicketOps).prs.Slots
	for range cap(slots) {
		slots <- struct{}{}
	}
	if p := testkit.Decode[github.InboxPayload](t, testkit.Call(t, mux, "GET", "/api/inbox?fresh=1", nil)); !p.Refreshing || fake.Count() != 0 {
		t.Fatalf("with every slot taken: refreshing %v, %d calls", p.Refreshing, fake.Count())
	}
	<-slots
	<-fake.Called
	github.InboxWait(ib)
	if n := fake.Count(); n != 1 {
		t.Errorf("%d calls once a slot was free", n)
	}
	for range cap(slots) - 1 {
		<-slots
	}
}
