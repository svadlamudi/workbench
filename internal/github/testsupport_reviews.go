//go:build darwin || linux

package github

import (
	"net/http"
	"testing"
	"time"

	jirapkg "github.com/svadlamudi/workbench/internal/jira"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// lowTickets is LowJira with the PR state too.
type lowTickets struct {
	jirapkg.LowJira
	prs *PROps
}

func (l lowTickets) PRState() *PROps { return l.prs }

// RegisterLowTickets gives server s a ticket tool, its PR and Jira state, and their routes on mux, as
// the ticket routes would, without them.
func RegisterLowTickets(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	tool := tickettool.NewTicketTool(s)
	l := lowTickets{LowJira: jirapkg.LowJira{TicketTool: tool, Jira: jirapkg.NewJiraOps(tool)}, prs: NewPROps(tool)}
	l.prs.Jira, l.prs.Merges, l.prs.Reviews = l.Jira, &MergeNotes{Now: time.Now}, &MergeNotes{Now: time.Now}
	tickettool.TicketsBySrv.Store(s, l)
	l.Jira.Routes(mux)
	l.prs.Routes(mux)
}

// NewTicketEnv is jira's ticket env with the PR state too, where the ticket routes are not linked.
func NewTicketEnv(t *testing.T) *jirapkg.TicketEnv {
	t.Helper()
	e := jirapkg.NewTicketEnv(t)
	if PROpsOf(e.Srv) != nil {
		return e
	}
	low, ok := tickettool.TicketsBySrv.Load(e.Srv)
	if lj, isLow := low.(jirapkg.LowJira); ok && isLow {
		l := lowTickets{LowJira: lj, prs: NewPROps(lj.TicketTool)}
		l.prs.Jira, l.prs.Merges, l.prs.Reviews = l.Jira, &MergeNotes{Now: time.Now}, &MergeNotes{Now: time.Now}
		tickettool.TicketsBySrv.Store(e.Srv, l)
		l.prs.Routes(e.Mux)
	}
	return e
}
