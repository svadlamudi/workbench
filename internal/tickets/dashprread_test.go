package tickets

import (
	"testing"

	"github.com/svadlamudi/workbench/internal/board"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

func TestPRReadAddsWhatGitHubLastSaidToTheBoardRow(t *testing.T) {
	t.Parallel()
	srv := &server.Server{}
	ops := &TicketOps{prs: &github.PROps{}}
	ops.prs.Statuses = github.NewPRCache[github.PRStatus](ops.prs, nil, nil, nil)
	keep := func(st github.PRStatus) { ops.prs.Statuses.Kept[st.URL] = github.PRKept[github.PRStatus]{V: st} }
	const base = "https://github.example/acme/web/pull/"
	keep(github.PRStatus{URL: base + "1", State: "OPEN", Title: "Rename the button", ReviewDecision: "CHANGES_REQUESTED", Checks: "green", Mergeable: "MERGEABLE", MergeState: "BLOCKED", FetchedAt: "2026-10-14T14:00:00Z"})
	keep(github.PRStatus{URL: base + "2", State: "OPEN", ApprovedBy: []string{"rev"}, Draft: true, MergeState: "BEHIND"})
	keep(github.PRStatus{URL: base + "3", State: "OPEN", ReviewDecision: "APPROVED"})
	keep(github.PRStatus{URL: base + "4", Error: "gh: not found"})
	tickettool.TicketsBySrv.Store(srv, ops)
	t.Cleanup(func() { tickettool.TicketsBySrv.Delete(srv) })
	b := &DashBuild{dashboard: &dashboard{srv: srv}}

	tests := []struct {
		name string
		url  string
		want board.DashPR
	}{
		{"changes requested, with its title, checks and merge state", base + "1", board.DashPR{URL: base + "1", State: "OPEN", Read: true, ReadAt: "2026-10-14T14:00:00Z", Title: "Rename the button",
			ReviewDecision: "CHANGES_REQUESTED", Checks: "green", Mergeable: "MERGEABLE", MergeState: "BLOCKED"}},
		{"no decision required: a reviewer's approval approves it; a draft behind its base", base + "2", board.DashPR{URL: base + "2", State: "OPEN", Read: true, Draft: true, Approved: true, MergeState: "BEHIND"}},
		{"approved by its decision", base + "3", board.DashPR{URL: base + "3", State: "OPEN", Read: true, ReviewDecision: "APPROVED", Approved: true}},
		{"a read that failed leaves the ledger's row", base + "4", board.DashPR{URL: base + "4", State: "OPEN"}},
		{"never read leaves the ledger's row", base + "5", board.DashPR{URL: base + "5", State: "OPEN"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pr := board.DashPR{URL: tt.url, State: "OPEN"}
			b.prRead(&pr)
			if pr != tt.want {
				t.Errorf("prRead = %+v, want %+v", pr, tt.want)
			}
		})
	}

	tickettool.TicketsBySrv.Delete(srv)
	bare := board.DashPR{URL: base + "1", State: "OPEN"}
	b.prRead(&bare)
	if bare.Read {
		t.Errorf("without the ticket routes prRead = %+v, want the row as it was", bare)
	}
}
