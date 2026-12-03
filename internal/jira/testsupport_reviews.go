//go:build darwin || linux

package jira

import (
	"net/http"

	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// LowJira stands in for the ticket routes where a package's tests do not link them: the ticket tool
// and the Jira state over it.
type LowJira struct {
	*tickettool.TicketTool
	Jira *JiraOps `json:"-"`
}

func (l LowJira) JiraState() *JiraOps { return l.Jira }

// registerLowJira gives server s a ticket tool and its Jira state, and the Jira routes on mux, as the
// ticket routes would, without them.
func registerLowJira(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	tool := tickettool.NewTicketTool(s)
	l := LowJira{TicketTool: tool, Jira: NewJiraOps(tool)}
	tickettool.TicketsBySrv.Store(s, l)
	l.Jira.Routes(mux)
}
