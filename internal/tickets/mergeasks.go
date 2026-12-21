//go:build darwin || linux

package tickets

import (
	"fmt"

	"github.com/svadlamudi/workbench/internal/asks"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// mergeasks.go: a stopped merge run asks the user what next (GET /api/asks), until it is retried. Its
// id is merge:<KEY>. "Send to the agent" is POST /api/tickets/merge/send {key}, which types the
// failure into the ticket's agent to fix; "Retry" is POST /api/tickets/merge/retry {key}.

const MergeAskPrefix = "merge:"

func init() { asks.Sources = append(asks.Sources, mergeRunAsks) }

func mergeRunAsks(s *serverpkg.Server) []asks.Ask {
	m := mergeRunsOf(s)
	if m == nil {
		return nil
	}
	return m.asks()
}

// asks are the asks of the failed runs, one per ticket.
func (m *mergeRuns) asks() []asks.Ask {
	var out []asks.Ask
	for _, r := range m.all() {
		if r.Failed != nil {
			out = append(out, mergeAsk(r, m.space(r.Key)))
		}
	}
	return out
}

// mergeAsk is the ask of a failed run, its workspace at space.
func mergeAsk(r MergeRun, space string) asks.Ask {
	at := prName(r.Failed.URL)
	detail := fmt.Sprintf("%d of %d merged; the run waits at %s until you retry.", r.merged(), len(r.Steps), at)
	if r.Failed.Sent != "" {
		detail += " Sent to the agent at " + r.Failed.Sent + "."
	}
	return asks.Ask{
		ID:        MergeAskPrefix + r.Key,
		Workspace: space,
		Key:       r.Key,
		Kind:      "blocked",
		Title:     "Merge stopped: " + r.Failed.Reason,
		Detail:    detail,
		AskedBy:   "merge run",
		Since:     r.Failed.At,
		Ref:       r.Failed.URL,
		Context:   fmt.Sprintf("merge run · %s · %d of %d merged", at, r.merged(), len(r.Steps)),
		Options: []asks.Option{
			{Label: "Send to the agent", Detail: "the agent gets the failure to fix and push", Recommended: true},
			{Label: "Retry", Detail: "merge again from " + at},
		},
		State:    "open",
		Delivery: "message",
	}
}
