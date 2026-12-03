//go:build darwin || linux

package walkthrough

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tour"
)

// Once a ticket comes to await review, the server writes the walkthrough of its workspace's changes
// itself, as the Walkthrough tab's Generate would, its agent's own model and effort, and records the
// change state it wrote it for.
func TestWalkAutoWritesTheWalkthroughOfATicketComeToAwaitReview(t *testing.T) {
	e := NewTicketWalkEnv(t)
	e.Status("WT-1", keys.StatusAwaitingReview)
	a := NewWalkAuto(e.Wt)
	a.Arrived("WT-1")
	if st := e.AutoState(); !slices.Equal(st.Queue, []string{"WT-1"}) {
		t.Fatalf("the ticket come to await review is not kept: %+v", st)
	}
	e.look(a)
	cur := e.Current(e.Wt, "WT-1")
	if cur == nil || cur.Stale || len(cur.Tour.Steps) != 3 || cur.Agent != AgentClaude || cur.Model != "" || cur.Effort != "" {
		t.Fatalf("the walkthrough written: %+v", cur)
	}
	if ran := e.Ran(); !slices.Equal(ran, []string{filepath.Join(e.Spaces, "WT-1")}) {
		t.Errorf("claude ran in %q", ran)
	}
	if st := e.AutoState(); len(st.Queue) != 0 || !maps.Equal(st.Tried, map[string]string{"WT-1": cur.Fingerprint}) {
		t.Errorf("state once written: %+v, the change set %s", st, cur.Fingerprint)
	}

	a.Arrived("WT-1")
	e.look(a)
	if n := len(e.Ran()); n != 1 {
		t.Errorf("the ticket coming again with its walkthrough current: claude ran %d times", n)
	}
	if st := e.AutoState(); len(st.Queue) != 0 {
		t.Errorf("queue %q", st.Queue)
	}

	testkit.WriteFile(t, filepath.Join(e.Spaces, "WT-1", "app", "util.go"), testkit.WalkUtil+"\n// shout is loud.\n")
	a.Arrived("WT-1")
	e.look(a)
	if cur := e.Current(e.Wt, "WT-1"); len(e.Ran()) != 2 || cur == nil || cur.Stale {
		t.Errorf("the ticket coming again with new changes: claude ran %d times, walkthrough %+v", len(e.Ran()), cur)
	}
}

// A walkthrough the fallback could not write is not tried again for the same changes: only a new
// change state is.
func TestWalkAutoTriesOncePerChangeState(t *testing.T) {
	e := NewTicketWalkEnv(t, "WT_GENERATE=crash")
	e.Status("WT-1", keys.StatusAwaitingReview)
	a := NewWalkAuto(e.Wt)
	a.Arrived("WT-1")
	e.look(a)
	if cur := e.Current(e.Wt, "WT-1"); cur != nil || len(e.Ran()) != 1 {
		t.Fatalf("a failed run: claude ran %d times, walkthrough %+v", len(e.Ran()), cur)
	}
	st := e.AutoState()
	if len(st.Queue) != 0 || st.Tried["WT-1"] == "" {
		t.Errorf("state once failed: %+v", st)
	}

	a.Arrived("WT-1")
	e.look(a)
	if n := len(e.Ran()); n != 1 {
		t.Errorf("tried again for the same changes: claude ran %d times", n)
	}

	testkit.WriteFile(t, filepath.Join(e.Spaces, "WT-1", "app", "util.go"), testkit.WalkUtil+"\n// shout is loud.\n")
	a.Arrived("WT-1")
	e.look(a)
	if n := len(e.Ran()); n != 2 {
		t.Errorf("the changes moved on: claude ran %d times, want 2", n)
	}
}

// A ticket that no longer awaits review, has no workspace or no changes, or whose walkthrough is
// current already, leaves the queue with nothing written.
func TestWalkAutoLeavesTicketsThatNeedNoWalkthrough(t *testing.T) {
	e := NewTicketWalkEnv(t)
	e.Status("WT-2", keys.StatusAwaitingReview) // no changes
	e.Status("WT-3", keys.StatusAwaitingReview) // no workspace
	a := NewWalkAuto(e.Wt)
	for _, key := range []string{"WT-1", "WT-2", "WT-3", "WT-9"} { // WT-1 implementing, WT-9 not in the ledger
		a.Arrived(key)
	}
	e.look(a)
	if st := e.AutoState(); len(st.Queue) != 0 || len(st.Tried) != 0 || len(e.Ran()) != 0 {
		t.Fatalf("state %+v, claude ran %d times", st, len(e.Ran()))
	}

	e.Status("WT-1", keys.StatusAwaitingReview)
	j, _ := e.Wt.Start(e.Project("WT-1"), WalkGenerate, tour.WalkTarget{}, func(ctx context.Context, j *agentrun.WalkJob) agentrun.WalkEvent {
		run, _ := WalkRequest{}.Run()
		return e.Wt.Generate(ctx, j, e.Project("WT-1"), run, nil)
	})
	if done := agentrun.WaitJob(t, j); done.OK == nil || !*done.OK {
		t.Fatalf("the tab's generation: %+v", done)
	}
	a.Arrived("WT-1")
	e.look(a)
	if st := e.AutoState(); len(st.Queue) != 0 || len(st.Tried) != 0 || len(e.Ran()) != 1 {
		t.Errorf("a ticket whose walkthrough is current: state %+v, claude ran %d times", st, len(e.Ran()))
	}
}

// Of several tickets come to await review at once, the fallback writes one walkthrough at a time, the
// others waiting their turn in order.
func TestWalkAutoWritesOneAtATime(t *testing.T) {
	e := NewTicketWalkEnv(t)
	e.space("WT-3", true)
	e.S.Discover()
	e.Status("WT-1", keys.StatusAwaitingReview)
	e.Status("WT-3", keys.StatusAwaitingReview)
	e.MakeGate()
	a := NewWalkAuto(e.Wt)
	a.Arrived("WT-1")
	a.Arrived("WT-3")
	a.look(context.Background())
	if !testkit.Eventually(10*time.Second, func() bool { return len(e.Ran()) == 1 }) {
		t.Fatal("no run started")
	}
	a.look(context.Background())
	if n := len(e.Ran()); n != 1 || e.Wt.RunningJob(e.Project("WT-3").Cfg.ID, WalkGenerate) != nil {
		t.Errorf("a second run while the first goes on: claude ran %d times", n)
	}
	if st := e.AutoState(); !slices.Equal(st.Queue, []string{"WT-1", "WT-3"}) {
		t.Errorf("queue while WT-1's walkthrough is written: %q", st.Queue)
	}
	e.Release()
	e.settle(a)
	e.look(a)
	want := []string{filepath.Join(e.Spaces, "WT-1"), filepath.Join(e.Spaces, "WT-3")}
	if ran := e.Ran(); !slices.Equal(ran, want) {
		t.Errorf("claude ran in %q, want %q", ran, want)
	}
	for _, key := range []string{"WT-1", "WT-3"} {
		if cur := e.Current(e.Wt, key); cur == nil || cur.Stale {
			t.Errorf("%s's walkthrough: %+v", key, cur)
		}
	}
	if st := e.AutoState(); len(st.Queue) != 0 || len(st.Tried) != 2 {
		t.Errorf("state %+v", st)
	}
}

// A generation that Workbench's stop cut off leaves its ticket queued, not tried: the next start
// writes its walkthrough.
func TestWalkAutoWritesItAfterARestart(t *testing.T) {
	e := NewTicketWalkEnv(t)
	e.Status("WT-1", keys.StatusAwaitingReview)
	e.MakeGate()
	a := NewWalkAuto(e.Wt)
	a.Arrived("WT-1")
	a.look(context.Background())
	if !testkit.Eventually(10*time.Second, func() bool { return len(e.Ran()) == 1 }) {
		t.Fatal("no run started")
	}
	e.Wt.stop(time.Now().Add(10 * time.Second))
	e.settle(a)
	if st := e.AutoState(); !slices.Equal(st.Queue, []string{"WT-1"}) || len(st.Tried) != 0 {
		t.Fatalf("state once stopped: %+v", st)
	}
	if err := os.Remove(e.gate); err != nil {
		t.Fatal(err)
	}

	wt := e.walkthroughs()
	b := NewWalkAuto(wt)
	e.look(b)
	if cur := e.Current(wt, "WT-1"); cur == nil || cur.Stale || len(e.Ran()) != 2 {
		t.Errorf("after the restart: claude ran %d times, walkthrough %+v", len(e.Ran()), cur)
	}
	if st := e.AutoState(); len(st.Queue) != 0 || st.Tried["WT-1"] == "" {
		t.Errorf("state after the restart: %+v", st)
	}
}

// As it starts, the fallback forgets the tickets it kept whose space is gone, as it forgets those gone
// from the ledger, and keeps the others in their order.
func TestWalkAutoForgetsTicketsWithoutASpace(t *testing.T) {
	e := NewTicketWalkEnv(t)
	e.Status("WT-3", keys.StatusAwaitingReview)
	e.Status("WT-4", keys.StatusAwaitingReview)
	e.space("WT-4", true)
	testkit.WriteFile(t, filepath.Join(e.Dir, "cfg", "walkthroughs", WalkAutoFile),
		`{"queue": ["WT-3", "WT-1", "WT-2"], "tried": {"WT-1": "f1", "WT-2": "f2", "WT-3": "f3", "WT-4": "f4", "WT-9": "f9"}}`)
	if err := os.RemoveAll(filepath.Join(e.Spaces, "WT-2")); err != nil {
		t.Fatal(err)
	}
	a := NewWalkAuto(e.Wt)
	if !slices.Equal(a.State.Queue, []string{"WT-1"}) || !maps.Equal(a.State.Tried, map[string]string{"WT-1": "f1", "WT-4": "f4"}) {
		t.Errorf("state kept: %+v", a.State)
	}
}

// The Walkthrough tab's own Generate runs on alone, one job per workspace: the fallback waits for it,
// then finds the walkthrough current and writes none.
func TestWalkAutoBesideTheTabsGenerate(t *testing.T) {
	e := NewTicketWalkEnv(t)
	e.Status("WT-1", keys.StatusAwaitingReview)
	e.MakeGate()
	mux := http.NewServeMux()
	e.Wt.Routes(mux)
	rec := testkit.Call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.Project("WT-1").Cfg.ID})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the tab's Generate: code %d, %s", rec.Code, rec.Body)
	}
	job := testkit.Decode[map[string]string](t, rec)["job"]
	a := NewWalkAuto(e.Wt)
	a.Arrived("WT-1")
	a.look(context.Background())
	if !testkit.Eventually(10*time.Second, func() bool { return len(e.Ran()) == 1 }) {
		t.Fatal("the tab's run did not start")
	}
	a.Mu.Lock()
	mine := a.job
	a.Mu.Unlock()
	if mine != nil || !slices.Equal(e.AutoState().Queue, []string{"WT-1"}) {
		t.Errorf("the fallback started a job (%v) or dropped the ticket while the tab's runs", mine)
	}
	e.Release()
	agentrun.WaitJob(t, e.Wt.Job(job))
	e.look(a)
	if st := e.AutoState(); len(st.Queue) != 0 || len(st.Tried) != 0 || len(e.Ran()) != 1 {
		t.Errorf("after the tab's run: state %+v, claude ran %d times", st, len(e.Ran()))
	}
}

// auto_walkthrough, true unless false, has the server keep its fallback where it writes walkthroughs
// and has a ticket tool and a config file.
func TestAutoWalkthroughConfig(t *testing.T) {
	for _, c := range []struct {
		json string
		want bool
	}{{`{}`, true}, {`{"auto_walkthrough": true}`, true}, {`{"auto_walkthrough": false}`, false}} {
		path := filepath.Join(t.TempDir(), "config.json")
		testkit.WriteFile(t, path, c.json)
		cfg, err := configpkg.LoadConfigEnv(path, func(string) string { return "" })
		if err != nil || cfg.EffectiveAutoWalkthrough() != c.want {
			t.Errorf("%s: autoWalkthrough %v, %v", c.json, cfg != nil && cfg.EffectiveAutoWalkthrough(), err)
		}
	}
	for _, on := range []bool{true, false} {
		s := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", Path: filepath.Join(t.TempDir(), "config.json"), TicketCLI: "/opt/bin/tix", AutoWalkthrough: &on})
		registerWalkthroughs(s, http.NewServeMux())
		t.Cleanup(func() { s.StopFeatures(time.Now().Add(5 * time.Second)) })
		if got := WalkAutoOf(s) != nil; got != on {
			t.Errorf("auto_walkthrough %v: a fallback %v", on, got)
		}
	}
	noTool := server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", Path: filepath.Join(t.TempDir(), "config.json"), Builtin: &configpkg.SettingDefaults{}})
	registerWalkthroughs(noTool, http.NewServeMux())
	t.Cleanup(func() { noTool.StopFeatures(time.Now().Add(5 * time.Second)) })
	if WalkAutoOf(noTool) != nil || noTool.Features().AutoWalkthrough {
		t.Error("a server without a ticket tool has a fallback")
	}
	if WalkAutoOf(server.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878"})) != nil {
		t.Error("a server without walkthroughs has a fallback")
	}
}

// An awaiting-review ticket's card notes the walkthrough of its workspace's changes: writing while
// one is being written, ready while it is current, nothing once the changes moved on, nor for a
// walkthrough of code.
func TestWalkthroughNote(t *testing.T) {
	e := NewTicketWalkEnv(t)
	id := e.Project("WT-1").Cfg.ID
	if n := e.Wt.Note(id); n != "" {
		t.Errorf("before any walkthrough: %q", n)
	}
	e.MakeGate()
	mux := http.NewServeMux()
	e.Wt.Routes(mux)
	rec := testkit.Call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": id})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("generate: code %d, %s", rec.Code, rec.Body)
	}
	if n := e.Wt.Note(id); n != walkNoteWriting {
		t.Errorf("while it is written: %q", n)
	}
	e.Release()
	agentrun.WaitJob(t, e.Wt.Job(testkit.Decode[map[string]string](t, rec)["job"]))
	if n := e.Wt.Note(id); n != WalkNoteReady {
		t.Errorf("once written: %q", n)
	}

	release := make(chan struct{})
	code, _ := e.Wt.Start(e.Project("WT-1"), WalkGenerate, tour.WalkTarget{Mode: tour.WalkModeCode, Conversation: "c1", Answer: "a1"},
		func(ctx context.Context, _ *agentrun.WalkJob) agentrun.WalkEvent {
			<-release
			return WalkFailed(errors.New("the stand-in walkthrough of code"))
		})
	if n := e.Wt.Note(id); n != WalkNoteReady {
		t.Errorf("while a walkthrough of code is written: %q", n)
	}
	close(release)
	agentrun.WaitJob(t, code)

	testkit.WriteFile(t, filepath.Join(e.Spaces, "WT-1", "app", "util.go"), testkit.WalkUtil+"\n// shout is loud.\n")
	e.Wt.noteFresh = 0
	if !testkit.Eventually(10*time.Second, func() bool { return e.Wt.Note(id) == "" }) {
		t.Errorf("once the changes moved on: %q", e.Wt.Note(id))
	}
	if n := e.Wt.Note("nope"); n != "" {
		t.Errorf("an unknown project: %q", n)
	}
}

// POST /api/walkthrough/generate with changed writes a walkthrough of a workspace's changes alone:
// one without changes is refused, 409 {error}, and nothing runs; changed is no option of a
// walkthrough of code.
func TestWalkthroughGenerateChangedOnly(t *testing.T) {
	e := NewTicketWalkEnv(t)
	mux := http.NewServeMux()
	e.Wt.Routes(mux)
	rec := testkit.Call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.Project("WT-2").Cfg.ID, "changed": true})
	if rec.Code != http.StatusConflict || testkit.Decode[map[string]string](t, rec)["error"] != "no changes to walk through" {
		t.Errorf("a workspace without changes: code %d, %s", rec.Code, rec.Body)
	}
	rec = testkit.Call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.Project("WT-1").Cfg.ID, "changed": true, "mode": tour.WalkModeCode, "conversation": "c1"})
	if rec.Code != http.StatusBadRequest {
		t.Errorf("changed with mode code: code %d, %s", rec.Code, rec.Body)
	}
	if n := len(e.Ran()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
	rec = testkit.Call(t, mux, "POST", "/api/walkthrough/generate?changed=true&project="+e.Project("WT-1").Cfg.ID, nil)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("a workspace with changes: code %d, %s", rec.Code, rec.Body)
	}
	if done := agentrun.WaitJob(t, e.Wt.Job(testkit.Decode[map[string]string](t, rec)["job"])); done.OK == nil || !*done.OK || len(done.Tour.Steps) != 3 {
		t.Errorf("done %+v", done)
	}
}
