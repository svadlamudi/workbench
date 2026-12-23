package askspace

import (
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/asks"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// cleanupasks.go: a clean up the watcher tried and was refused asks the user what blocks it (GET
// /api/asks), once per space however often the watcher tries again, until a clean up goes or the
// space is gone. Its id is review-cleanup:<space root>. The ask names the obstruction and how to
// look at it and retry; nothing here forces a clean up.

const CleanupAskPrefix = "review-cleanup:"

// askspacesBySrv is each server's ask spaces, for the asks.
var askspacesBySrv serverpkg.PerServer

func init() { asks.Sources = append(asks.Sources, cleanupAsks) }

func cleanupAsks(s *serverpkg.Server) []asks.Ask {
	a, ok := askspacesBySrv.Load(s)
	if !ok {
		return nil
	}
	return a.(*Askspaces).cleanupAsks()
}

// cleanupAsks are the asks of the spaces whose clean up the watcher was refused, by space.
func (a *Askspaces) cleanupAsks() []asks.Ask {
	states := a.watchStates()
	live := a.reviewSpaceRoots()
	roots := make([]string, 0, len(states))
	for root, st := range states {
		if _, ok := live[root]; ok && st.Blocked != "" && !st.Cleaned {
			roots = append(roots, root)
		}
	}
	slices.Sort(roots)
	out := make([]asks.Ask, 0, len(roots))
	for _, root := range roots {
		out = append(out, cleanupAsk(root, live[root].Key, states[root]))
	}
	return out
}

// cleanupAsk is the ask of a space at root, of ticket key, whose clean up was refused as st says.
func cleanupAsk(root, key string, st SpaceWatch) asks.Ask {
	name := filepath.Base(root)
	reason := strings.TrimRight(strings.TrimSpace(st.Blocked), ".")
	how := "Open the space to see what is left, then retry the clean up there."
	switch {
	case st.AtWork:
		how = "Answer or stop that terminal, then retry the clean up in the space. Force does not end a terminal at work."
	case st.Drafts > 0:
		how = "Publish or drop them in the space; Clean up… there shows what goes with it."
	}
	since := ""
	if !st.BlockedAt.IsZero() {
		since = st.BlockedAt.Format(time.RFC3339)
	}
	return asks.Ask{
		ID:        CleanupAskPrefix + root,
		Workspace: root,
		Key:       key,
		Kind:      "blocked",
		Title:     "Clean up of " + name + " stopped: " + reason,
		Detail:    "Its PRs are merged or closed, but the clean up did not go: " + reason + ". " + how,
		AskedBy:   "review watcher",
		Since:     since,
		Context:   "review watcher · clean up refused · never forced",
		State:     "open",
		Delivery:  "message",
	}
}
