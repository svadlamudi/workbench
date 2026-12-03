//go:build darwin || linux

package review

import (
	"context"
	"testing"

	"github.com/svadlamudi/workbench/internal/github"
)

// watchedFeedback reads the env's ticket's PR feedback as the watch does.
func (e *ReviewEnv) watchedFeedback(t *testing.T) []github.PRFeedback {
	t.Helper()
	fb, err := github.PROpsOf(e.Srv).WorkspaceFeedback(context.Background(), e.WS, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	return fb.PRs
}
