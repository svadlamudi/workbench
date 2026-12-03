package main

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"
)

// fakeAgentHost stands in for the Agent tab where a package's tests do not link it: it runs the
// text turns the features below ask for, as launch and env start claude, and keeps the costs noted.
// It holds no conversations.
type fakeAgentHost struct {
	s           *server
	launch, env []string

	mu    sync.Mutex
	costs []float64
}

// useFakeAgentHost makes a fake Agent tab server s's, in place of any it has.
func useFakeAgentHost(s *server) *fakeAgentHost {
	f := &fakeAgentHost{s: s, launch: []string{"/bin/sh", "-c", `exec "$@"`, "sh"}}
	agentsBySrv.Store(s, f)
	return f
}

// tidied is how many costs were noted.
func (f *fakeAgentHost) tidied() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.costs)
}

func (f *fakeAgentHost) ofWorkspace(string) []agentSummary { return nil }

func (f *fakeAgentHost) stopTurns([]string) {}

func (f *fakeAgentHost) drop([]string) {}

func (f *fakeAgentHost) noteTidy(_ time.Time, cost float64) {
	if cost <= 0 {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.costs = append(f.costs, cost)
}

func (f *fakeAgentHost) textRun(ctx context.Context, c textCall) (walkResult, error) {
	return runText(ctx, f.s.cfg, f.launch, f.env, f.tidyDir(), c)
}

func (f *fakeAgentHost) tidyDir() string { return tidyDirOf(f.s.cfg) }

func (f *fakeAgentHost) answered(string, string, string) (agentAnswered, int, error) {
	return agentAnswered{}, http.StatusServiceUnavailable, errNoAgentTab
}

func (f *fakeAgentHost) convScope(string) (writeScope, bool) { return writeScope{}, false }

func (f *fakeAgentHost) runningIn(func(string) bool) []string { return nil }

func (f *fakeAgentHost) applyWrite(w http.ResponseWriter, _ *http.Request, _ string, _ func(context.Context, []byte) writeDone) {
	writeFailure(w, http.StatusServiceUnavailable, "", errNoAgentTab)
}

func (f *fakeAgentHost) clock() time.Time { return time.Now() }

func (f *fakeAgentHost) baseEnv() []string { return f.env }

func (f *fakeAgentHost) launcher() []string { return f.launch }

var errNoAgentTab = errors.New("no Agent tab in these tests")
