package agentrun

import (
	"context"
	"net/http"
	"sync"
	"time"

	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/writes"
)

// FakeAgentHost stands in for the Agent tab where a package's tests do not link it: it runs the
// text turns the features below ask for, as launch and env start claude, and keeps the costs noted.
// It holds no conversations.
type FakeAgentHost struct {
	s           *serverpkg.Server
	launch, Env []string `json:"-"`

	mu    sync.Mutex
	costs []float64
}

// UseFakeAgentHost makes a fake Agent tab server s's, in place of any it has.
func UseFakeAgentHost(s *serverpkg.Server) *FakeAgentHost {
	f := &FakeAgentHost{s: s, launch: []string{"/bin/sh", "-c", `exec "$@"`, "sh"}}
	AgentsBySrv.Store(s, f)
	return f
}

// Tidied is how many costs were noted.
func (f *FakeAgentHost) Tidied() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.costs)
}

func (f *FakeAgentHost) OfWorkspace(string) []AgentSummary { return nil }

func (f *FakeAgentHost) StopTurns([]string) {}

func (f *FakeAgentHost) Drop([]string) {}

func (f *FakeAgentHost) NoteTidy(_ time.Time, cost float64) {
	if cost <= 0 {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.costs = append(f.costs, cost)
}

func (f *FakeAgentHost) TextRun(ctx context.Context, c TextCall) (WalkResult, error) {
	return RunText(ctx, f.s.Cfg, f.launch, f.Env, f.TidyDir(), c)
}

func (f *FakeAgentHost) TidyDir() string { return TidyDirOf(f.s.Cfg) }

func (f *FakeAgentHost) Answered(string, string, string) (AgentAnswered, int, error) {
	return AgentAnswered{}, http.StatusServiceUnavailable, testkit.ErrNoAgentTab
}

func (f *FakeAgentHost) ConvScope(string) (writes.WriteScope, bool) {
	return writes.WriteScope{}, false
}

func (f *FakeAgentHost) RunningIn(func(string) bool) []string { return nil }

func (f *FakeAgentHost) ApplyWrite(w http.ResponseWriter, _ *http.Request, _ string, _ func(context.Context, []byte) writes.WriteDone) {
	writes.WriteFailure(w, http.StatusServiceUnavailable, "", testkit.ErrNoAgentTab)
}

func (f *FakeAgentHost) Clock() time.Time { return time.Now() }

func (f *FakeAgentHost) BaseEnv() []string { return f.Env }

func (f *FakeAgentHost) Launcher() []string { return f.launch }

// StandInJob is a running job of id, kind and project that no program runs, with the context its
// run would have: cancelling the job cancels the context and ends the job, as a real job's run
// emits done once cancelled, so that StopJobs returns at once rather than at its deadline.
func StandInJob(id, kind, project string) (*WalkJob, context.Context) {
	ctx, cancel := context.WithCancel(context.Background())
	j := &WalkJob{ID: id, Kind: kind, Project: project, Changed: make(chan struct{})}
	j.Cancel = func() {
		cancel()
		j.Emit(WalkEvent{Type: "done"})
	}
	return j, ctx
}
