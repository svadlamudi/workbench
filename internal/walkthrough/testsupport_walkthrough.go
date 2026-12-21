//go:build darwin || linux

package walkthrough

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tour"
)

// WalkEnv serves the walkthrough routes for project "proj": a repo on branch me/T-1 with main.go
// changed since main and util.go untracked. testdata/walkthrough/claude.sh plays claude, and
// codex.sh codex.
type WalkEnv struct {
	t               *testing.T
	Dir, Root       string `json:"-"`
	log, pids, gate string
	cutMu           sync.Mutex
	cut             bool       // the next turn is cut off at its gate (CutAtGate)
	held            []*os.File // the gates opened to hold a stand-in there, closed as the test ends
	stopCut         chan struct{}
	Cfg             *configpkg.Config `json:"-"`
	Wt              *Walkthroughs     `json:"-"`
	Mux             *http.ServeMux    `json:"-"`
	sessionID       string            // of the last generation, once generate ran
}

func NewWalkEnv(t *testing.T, env ...string) *WalkEnv {
	t.Helper()
	testkit.GitEnv(t)
	dir := testkit.RealTempDir(t)
	e := &WalkEnv{t: t, Dir: dir, Root: filepath.Join(dir, "proj"), log: filepath.Join(dir, "claude.log"),
		pids: filepath.Join(dir, "claude.pids"), gate: filepath.Join(dir, "gate")}
	testkit.WriteFile(t, filepath.Join(e.Root, "main.go"), testkit.WalkMainBase)
	testkit.Git(t, e.Root, "init", "-q", "-b", "main")
	testkit.Git(t, e.Root, "add", "-A")
	testkit.Git(t, e.Root, "commit", "-q", "-m", "init")
	testkit.Git(t, e.Root, "checkout", "-q", "-b", "me/T-1")
	testkit.WriteFile(t, filepath.Join(e.Root, "main.go"), testkit.WalkMainNew)
	testkit.WriteFile(t, filepath.Join(e.Root, "util.go"), testkit.WalkUtil)
	script, err := filepath.Abs(filepath.Join("testdata", "walkthrough", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	e.Cfg = &configpkg.Config{Listen: "127.0.0.1:7878", Path: filepath.Join(dir, "cfg", "config.json"), SpacesDir: filepath.Join(dir, "ws"),
		WalkthroughCmd: []string{"/bin/sh", script}, CodexCmd: []string{"/bin/sh", filepath.Join(filepath.Dir(script), "codex.sh")},
		Examples: &configpkg.ExamplesConfig{File: "api/server.go"}}
	s := server.ServerWith(e.Cfg)
	p := server.NewProject(&configpkg.ProjectConfig{ID: "proj", Name: "proj", Path: e.Root}, s)
	s.Projects["proj"] = p
	t.Cleanup(p.Stop)
	e.Wt = newWalkthroughs(s)
	e.Wt.launch = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	e.Wt.Env = append([]string{"PATH=/usr/bin:/bin", "HOME=" + dir, "WT_LOG=" + e.log, "WT_PIDS=" + e.pids, "WT_GATE=" + e.gate}, env...)
	e.Wt.expiry = e.expiry
	e.Mux = http.NewServeMux()
	e.Wt.Routes(e.Mux)
	stop := make(chan struct{})
	t.Cleanup(func() { // after stopJobs: the stand-ins held at their gates are gone by then
		close(stop)
		e.cutMu.Lock()
		defer e.cutMu.Unlock()
		for _, f := range e.held {
			f.Close()
		}
	})
	e.stopCut = stop
	t.Cleanup(e.stopJobs) // runs before the temporary directories go
	return e
}

// CutAtGate makes the gate and has the next turn cut off at its time limit once the stand-in waits
// there, its conversation begun: the cut follows the stand-in, however slow the machine, where a
// short time limit could pass before it began. The error still names the turn's time limit.
func (e *WalkEnv) CutAtGate() {
	e.t.Helper()
	e.MakeGate()
	e.cutMu.Lock()
	e.cut = true
	e.cutMu.Unlock()
}

// expiry is the walkthroughs' expiry: the turn after CutAtGate expires once the gate has its reader,
// which opening it for writing tells (it fails while none has it open), the stand-in held there till
// the test ends. A gate removed first expires nothing.
func (e *WalkEnv) expiry() <-chan struct{} {
	e.cutMu.Lock()
	defer e.cutMu.Unlock()
	if !e.cut {
		return nil
	}
	e.cut = false
	at, gate, stop := make(chan struct{}), e.gate, e.stopCut
	go func() {
		for {
			f, err := os.OpenFile(gate, os.O_WRONLY|syscall.O_NONBLOCK, 0)
			if err == nil {
				e.cutMu.Lock()
				e.held = append(e.held, f)
				e.cutMu.Unlock()
				close(at)
				return
			}
			if !errors.Is(err, syscall.ENXIO) {
				return
			}
			select {
			case <-stop:
				return
			case <-time.After(2 * time.Millisecond):
			}
		}
	}()
	return at
}

// stopJobs cancels the jobs still running and waits for them to end.
func (e *WalkEnv) stopJobs() {
	e.Wt.Mu.Lock()
	var running []*agentrun.WalkJob
	for _, j := range e.Wt.Running {
		running = append(running, j)
	}
	e.Wt.Mu.Unlock()
	for _, j := range running {
		j.Cancel()
		if !testkit.Eventually(10*time.Second, func() bool { _, _, done, _ := j.Since(0); return done }) {
			e.t.Errorf("job %s did not end", j.ID)
		}
	}
}

// Post sends a JSON body to a walkthrough route.
func (e *WalkEnv) Post(route string, body any) *httptest.ResponseRecorder {
	e.t.Helper()
	return testkit.Call(e.t, e.Mux, "POST", "/api/walkthrough/"+route, body)
}

// start starts a generation and returns its job.
func (e *WalkEnv) start(force bool) string {
	e.t.Helper()
	rec := e.Post("generate", map[string]any{"project": "proj", "force": force})
	if rec.Code != http.StatusAccepted {
		e.t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	ref := testkit.Decode[map[string]string](e.t, rec)
	if ref["kind"] != WalkGenerate || ref["job"] == "" {
		e.t.Fatalf("generate answered %v", ref)
	}
	return ref["job"]
}

// generate makes the project's walkthrough and returns the job's events.
func (e *WalkEnv) generate() []agentrun.SSEEvent {
	e.t.Helper()
	events := e.Events(e.start(true), "")
	if done := events[len(events)-1].Ev; done.OK == nil || !*done.OK {
		e.t.Fatalf("generation failed: %+v", done)
	}
	e.sessionID = testkit.ArgAfter(e.Calls()[0], "--session-id")
	return events
}

// Events reads a job's event stream until it ends, sending lastID as Last-Event-ID; a job still
// running when it ends after 30s fails the test.
func (e *WalkEnv) Events(job, lastID string) []agentrun.SSEEvent {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req := httptest.NewRequest("GET", "/api/walkthrough/events?"+url.Values{"job": {job}}.Encode(), nil).WithContext(ctx)
	if lastID != "" {
		req.Header.Set("Last-Event-ID", lastID)
	}
	rec := httptest.NewRecorder()
	e.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("events: code %d, %s", rec.Code, rec.Body)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/event-stream" {
		e.t.Fatalf("content type %q", ct)
	}
	events := agentrun.ParseSSE(e.t, rec.Body.String())
	if len(events) == 0 || events[len(events)-1].Ev.Type != "done" {
		e.t.Fatalf("the stream did not end with done:\n%s", rec.Body)
	}
	return events
}

func (e *WalkEnv) current() (int, WalkCurrent) {
	e.t.Helper()
	return e.CurrentOf("proj", tour.WalkTarget{})
}

// CurrentOf is a project's walkthrough of target as GET /api/walkthrough/current answers it.
func (e *WalkEnv) CurrentOf(project string, target tour.WalkTarget) (int, WalkCurrent) {
	e.t.Helper()
	q := url.Values{"project": {project}, "mode": {target.Mode}, "conversation": {target.Conversation}, "answer": {target.Answer}}
	rec := testkit.Call(e.t, e.Mux, "GET", "/api/walkthrough/current?"+q.Encode(), nil)
	var cur WalkCurrent
	if rec.Code == http.StatusOK {
		cur = testkit.Decode[WalkCurrent](e.t, rec)
	} else if body := rec.Body.String(); rec.Code == http.StatusNoContent && body != "" {
		e.t.Fatalf("204 body %q", body)
	}
	return rec.Code, cur
}

// Calls reads the stand-in's log: the directory (cwd=...) and the arguments of each call.
func (e *WalkEnv) Calls() [][]string {
	e.t.Helper()
	data, err := os.ReadFile(e.log)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		e.t.Fatal(err)
	}
	var calls [][]string
	for rec := range strings.SplitSeq(strings.TrimSuffix(string(data), "\x1e"), "\x1e") {
		calls = append(calls, strings.Split(strings.TrimSuffix(rec, "\x1f"), "\x1f"))
	}
	return calls
}

// Release lets the stand-in waiting at its gate go on, and removes the gate for later runs.
func (e *WalkEnv) Release() {
	e.t.Helper()
	if err := os.WriteFile(e.gate, []byte("go\n"), 0o600); err != nil {
		e.t.Fatal(err)
	}
	if err := os.Remove(e.gate); err != nil {
		e.t.Fatal(err)
	}
}

func (e *WalkEnv) MakeGate() {
	e.t.Helper()
	if err := syscall.Mkfifo(e.gate, 0o600); err != nil {
		e.t.Fatal(err)
	}
}

// lastJob is the id of the job that started last.
func (wt *Walkthroughs) lastJob(t *testing.T) string {
	t.Helper()
	wt.Mu.Lock()
	defer wt.Mu.Unlock()
	if len(wt.jobs) != 1 {
		t.Fatalf("%d jobs, want 1", len(wt.jobs))
	}
	for id := range wt.jobs {
		return id
	}
	return ""
}
