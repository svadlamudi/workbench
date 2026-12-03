//go:build darwin || linux

package terminal

import (
	"time"

	"github.com/svadlamudi/workbench/internal/timex"
)

func BoardMark(state string, at time.Time) SessionMark {
	return SessionMark{State: state, At: timex.RFC3339(at)}
}
