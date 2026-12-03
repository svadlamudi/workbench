package ledger

import (
	"fmt"
)

// WaiterRows sums up the queue for comparing: ticket, reason, alive and place.
func WaiterRows(ws []DevEnvWaiter) []string {
	var out []string
	for _, w := range ws {
		pos := "-"
		if w.Pos != nil {
			pos = fmt.Sprint(*w.Pos)
		}
		out = append(out, fmt.Sprintf("%s %q alive=%v #%s", w.Ticket, w.Reason, w.Alive, pos))
	}
	return out
}
