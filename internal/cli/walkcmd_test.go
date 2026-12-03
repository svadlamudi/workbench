//go:build darwin || linux

package cli

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/agentrun"
	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tour"
	"github.com/svadlamudi/workbench/internal/walkthrough"
)

// run runs `workbench walkthrough args…` as a ticket workflow does, its config the env's file, which
// WORKBENCH_CONFIG names, unless config names another; it never prints a password.
func ticketWalkEnvRun(e *walkthrough.TicketWalkEnv, config string, args ...string) testkit.WalkCmdRun {
	e.T.Helper()
	return <-ticketWalkEnvBackground(e, config, &testkit.SyncBuffer{}, args...)
}

// background runs the command as run does, in the background, writing its output to out as it goes:
// the channel answers how it went once it ended.
func ticketWalkEnvBackground(e *walkthrough.TicketWalkEnv, config string, out *testkit.SyncBuffer, args ...string) <-chan testkit.WalkCmdRun {
	var errOut testkit.SyncBuffer
	env := map[string]string{configpkg.AgentConfigEnv: e.Cfg.Path, "HOME": e.Dir}
	if config != "" {
		env[configpkg.AgentConfigEnv] = config
	}
	ran := make(chan testkit.WalkCmdRun, 1)
	go func() {
		c := walkCmd{getenv: func(k string) string { return env[k] }, out: out, errOut: &errOut, retry: 20 * time.Millisecond}
		r := testkit.WalkCmdRun{Code: c.run(args), Out: out.String(), ErrOut: errOut.String()}
		if strings.Contains(r.Out+r.ErrOut, e.Cfg.Password) || strings.Contains(r.Out+r.ErrOut, "wrong-password") {
			e.T.Errorf("it printed a password: %+v", r)
		}
		ran <- r
	}()
	return ran
}

// The command has the running Workbench write the walkthrough of a ticket's changes, as the
// Walkthrough tab's Generate does, and with --wait follows it to its end; once written, it is current
// and the command writes none, named by the ticket's key or by a path in its workspace.
func TestWalkCmdWritesTheWalkthrough(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	if r := ticketWalkEnvRun(e, "", "WT-1", "--wait"); r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: ready, 3 steps" {
		t.Fatalf("--wait: %+v", r)
	}
	cur := e.Current(e.Wt, "WT-1")
	if cur == nil || cur.Stale || cur.Agent != walkthrough.AgentClaude || cur.Model != "" || cur.Effort != "" {
		t.Fatalf("the walkthrough written: %+v", cur)
	}
	if ran := e.Ran(); len(ran) != 1 || ran[0] != filepath.Join(e.Spaces, "WT-1") {
		t.Errorf("claude ran in %q", ran)
	}
	for _, target := range []string{"WT-1", filepath.Join(e.Spaces, "WT-1"), filepath.Join(e.Spaces, "WT-1", "app")} {
		if r := ticketWalkEnvRun(e, "", target, "--wait"); r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: already current, 3 steps" {
			t.Errorf("%s once written: %+v", target, r)
		}
	}
	if n := len(e.Ran()); n != 1 {
		t.Errorf("claude ran %d times", n)
	}
}

// The command reads the config as Workbench does, the profile beside it included: the spaces_dir the
// profile sets is where it finds the ticket's workspace, and without the profile there is none.
func TestWalkCmdReadsTheProfile(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	dir := filepath.Join(e.Dir, "profiled")
	path := filepath.Join(dir, "config.json")
	testkit.WriteJSONFile(t, path, map[string]any{"listen": e.Cfg.Listen, "password": e.Cfg.Password, "secret": e.Cfg.Secret})
	testkit.WriteJSONFile(t, filepath.Join(dir, "profile", "profile.json"), map[string]any{"spaces_dir": e.Spaces})
	if r := ticketWalkEnvRun(e, path, "WT-1", "--wait"); r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: ready, 3 steps" {
		t.Fatalf("spaces_dir from the profile: %+v", r)
	}
	if err := os.RemoveAll(filepath.Join(dir, "profile")); err != nil {
		t.Fatal(err)
	}
	if r := ticketWalkEnvRun(e, path, "WT-1"); r.Code != walkExitRefused || !strings.Contains(r.Last(), "WT-1 has no workspace at") {
		t.Errorf("without the profile: %+v", r)
	}
}

// Without --wait the command starts the walkthrough and says so; one being written it leaves to run,
// and with --wait waits for it, then finds it current.
func TestWalkCmdBeingWritten(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	e.MakeGate()
	if r := ticketWalkEnvRun(e, "", "WT-1"); r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: writing it; its Walkthrough tab shows the progress" {
		t.Fatalf("a start: %+v", r)
	}
	if r := ticketWalkEnvRun(e, "", "WT-1"); r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: being written; its Walkthrough tab shows the progress" {
		t.Errorf("being written: %+v", r)
	}
	out := &testkit.SyncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.Said(out, "walkthrough of WT-1: being written; waiting for it")
	e.Release()
	if r := <-waited; r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: already current, 3 steps" {
		t.Errorf("--wait for the one being written: %+v", r)
	}
	if n := len(e.Ran()); n != 1 {
		t.Errorf("claude ran %d times", n)
	}
}

// A walkthrough being written of the changes as they stood before the session's last edit, as the
// tab's Generate began it, --wait follows to its end, then has Workbench write the walkthrough of the
// changes as they are, which it reports ready.
func TestWalkCmdAfterARunOfEarlierChanges(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	e.MakeGate()
	mux := http.NewServeMux()
	e.Wt.Routes(mux)
	rec := testkit.Call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.Project("WT-1").Cfg.ID})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the tab's Generate: code %d, %s", rec.Code, rec.Body)
	}
	tab := e.Wt.Job(testkit.Decode[map[string]string](t, rec)["job"])
	reading := func() bool {
		_, events, _, _ := tab.Since(0)
		return slices.ContainsFunc(events, func(ev []byte) bool { return bytes.Contains(ev, []byte("is reading the changes")) })
	}
	if !testkit.Eventually(10*time.Second, reading) {
		t.Fatal("the tab's run never read the changes")
	}
	testkit.WriteFile(t, filepath.Join(e.Spaces, "WT-1", "app", "util.go"), testkit.WalkUtil+"\n// shout is loud.\n")
	out := &testkit.SyncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.Said(out, "walkthrough of WT-1: being written; waiting for it")
	e.Release()
	if r := <-waited; r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: ready, 3 steps" || !strings.Contains(r.Out, "walkthrough of WT-1: writing it; waiting for it") {
		t.Errorf("--wait: %+v", r)
	}
	if cur := e.Current(e.Wt, "WT-1"); cur == nil || cur.Stale {
		t.Errorf("the walkthrough reported ready: %+v", cur)
	}
	if n := len(e.Ran()); n != 2 {
		t.Errorf("claude ran %d times, want the tab's run and the command's", n)
	}
}

// A run of the changes another began that fails ends --wait as a run of the command's own would: exit
// 1, with why, and nothing written in its place.
func TestWalkCmdAfterAFailedRun(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	release := make(chan struct{})
	tab, _ := e.Wt.Start(e.Project("WT-1"), walkthrough.WalkGenerate, tour.WalkTarget{}, func(ctx context.Context, _ *agentrun.WalkJob) agentrun.WalkEvent {
		<-release
		return walkthrough.WalkFailed(errors.New("the stand-in run of the tab"))
	})
	out := &testkit.SyncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.Said(out, "walkthrough of WT-1: being written; waiting for it")
	close(release)
	agentrun.WaitJob(t, tab)
	if r := <-waited; r.Code != walkExitFailed || r.Last() != "walkthrough of WT-1: failed: the stand-in run of the tab" {
		t.Errorf("%+v", r)
	}
	if n := len(e.Ran()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
}

// A walkthrough of code being written in the workspace holds the change walkthrough back: without
// --wait the command is refused, with it the command waits for that one, then writes its own.
func TestWalkCmdAfterAWalkthroughOfCode(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	release := make(chan struct{})
	code, _ := e.Wt.Start(e.Project("WT-1"), walkthrough.WalkGenerate, tour.WalkTarget{Mode: tour.WalkModeCode, Conversation: "c1", Answer: "a1"},
		func(ctx context.Context, _ *agentrun.WalkJob) agentrun.WalkEvent {
			<-release
			return walkthrough.WalkFailed(errors.New("the stand-in walkthrough of code"))
		})
	if r := ticketWalkEnvRun(e, "", "WT-1"); r.Code != walkExitRefused || r.Last() != "walkthrough of WT-1: a walkthrough of code is being written in its workspace; run this again once it ends" {
		t.Errorf("without --wait: %+v", r)
	}
	out := &testkit.SyncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.Said(out, "walkthrough of WT-1: a walkthrough of code is being written in its workspace; waiting for it")
	close(release)
	agentrun.WaitJob(t, code)
	if r := <-waited; r.Code != walkExitReady || r.Last() != "walkthrough of WT-1: ready, 3 steps" {
		t.Errorf("--wait: %+v", r)
	}
}

// A run that fails ends the command with exit 1 and what went wrong.
func TestWalkCmdFailed(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t, "WT_GENERATE=crash")
	e.Serve(false)
	r := ticketWalkEnvRun(e, "", "WT-1", "--wait")
	if r.Code != walkExitFailed || !strings.HasPrefix(r.Last(), "walkthrough of WT-1: failed: claude ended without an answer") ||
		!strings.Contains(r.Last(), "unknown option --frobnicate") {
		t.Errorf("%+v", r)
	}
}

// --wait gives up after --timeout with exit 3, the run going on in Workbench.
func TestWalkCmdTimesOut(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	e.MakeGate()
	r := ticketWalkEnvRun(e, "", "WT-1", "--wait", "--timeout", "2s")
	if r.Code != walkExitTimedOut || r.Last() != "walkthrough of WT-1: still being written after 2s; it goes on in Workbench" {
		t.Errorf("%+v", r)
	}
	j := e.Wt.RunningJob(e.Project("WT-1").Cfg.ID, walkthrough.WalkGenerate)
	if j == nil {
		t.Fatal("the run stopped with the command")
	}
	e.Release()
	if done := agentrun.WaitJob(t, j); done.OK == nil || !*done.OK {
		t.Errorf("the run once released: %+v", done)
	}
}

// The command is refused, exit 2, writing nothing and running nothing, for anything but a ticket's
// workspace with changes, a Workbench that answers at the config's listen address and writes
// walkthroughs, and the config's password.
func TestWalkCmdRefuses(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(false)
	testkit.WriteFile(t, filepath.Join(e.Spaces, "pr-web-12", "web", "README.md"), "# web\n")
	elsewhere := t.TempDir()
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	down := closed.Addr().String()
	closed.Close()
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	stranger := other.Listener.Addr().String()
	configFile := func(name string, change func(c *configpkg.Config)) string {
		c := &configpkg.Config{Listen: e.Cfg.Listen, Password: e.Cfg.Password, Secret: e.Cfg.Secret, SpacesDir: e.Spaces, TicketsDir: e.Tickets,
			Path: filepath.Join(e.Dir, "configs", name+".json")}
		change(c)
		configpkg.WriteTestConfig(t, c)
		return c.Path
	}
	usage := "usage: workbench walkthrough <KEY or workspace path> [--wait] [--timeout <duration>]"
	for _, c := range []struct {
		name, config string
		args         []string
		says         string
	}{
		{"no changes", "", []string{"WT-2", "--wait"}, "walkthrough of WT-2: no changes to walk through"},
		{"no workspace", "", []string{"WT-404"}, "walkthrough: WT-404 has no workspace at " + filepath.Join(e.Spaces, "WT-404")},
		{"not a ticket's workspace", "", []string{elsewhere}, "walkthrough: " + elsewhere + " is neither a ticket's key nor a path in a ticket's workspace in " + e.Spaces},
		{"a PR space", "", []string{filepath.Join(e.Spaces, "pr-web-12")}, "walkthrough: " + filepath.Join(e.Spaces, "pr-web-12") +
			" is neither a ticket's key nor a path in a ticket's workspace in " + e.Spaces},
		{"no target", "", nil, usage},
		{"two targets", "", []string{"WT-1", "WT-2"}, usage},
		{"an unknown option", "", []string{"WT-1", "--frobnicate"}, usage},
		{"a timeout of no duration", "", []string{"WT-1", "--timeout", "soon"}, usage},
		{"a timeout without its duration", "", []string{"WT-1", "--timeout"}, usage},
		{"no Workbench", configFile("down", func(c *configpkg.Config) { c.Listen = down }), []string{"WT-1", "--wait"},
			"walkthrough: no Workbench answers at " + down + ", the listen address of " + filepath.Join(e.Dir, "configs", "down.json")},
		{"another server", configFile("stranger", func(c *configpkg.Config) { c.Listen = stranger }), []string{"WT-1"},
			"walkthrough: what answers at " + stranger + ", the listen address of " + filepath.Join(e.Dir, "configs", "stranger.json") +
				", is no Workbench: its login answered 404 Not Found"},
		{"a wrong password", configFile("wrong", func(c *configpkg.Config) { c.Password = "wrong-password" }), []string{"WT-1"},
			"walkthrough: Workbench at " + e.Cfg.Listen + " refused the password of " + filepath.Join(e.Dir, "configs", "wrong.json")},
		{"no password", configFile("nopass", func(c *configpkg.Config) { c.Password = "" }), []string{"WT-1"},
			"walkthrough: " + filepath.Join(e.Dir, "configs", "nopass.json") + " has no password: Workbench writes one as it first starts"},
		{"no config", filepath.Join(e.Dir, "configs", "missing.json"), []string{"WT-1"},
			"walkthrough: " + filepath.Join(e.Dir, "configs", "missing.json") + " has no password: Workbench writes one as it first starts"},
	} {
		t.Run(c.name, func(t *testing.T) {
			before, _ := os.ReadFile(cmp.Or(c.config, e.Cfg.Path))
			r := ticketWalkEnvRun(e, c.config, c.args...)
			if r.Code != walkExitRefused || !strings.Contains(r.Out+r.ErrOut, c.says) {
				t.Errorf("%+v, want it to say %q", r, c.says)
			}
			if after, _ := os.ReadFile(cmp.Or(c.config, e.Cfg.Path)); !bytes.Equal(before, after) {
				t.Errorf("the config changed:\n%s", after)
			}
		})
	}
	if n := len(e.Ran()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
	if _, err := os.Stat(filepath.Join(e.Dir, "configs", "walkthroughs")); err == nil {
		t.Error("the command wrote a walkthrough record")
	}
}

// --help prints the usage and exits 0, asking nothing of Workbench.
func TestWalkCmdHelp(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	for _, help := range []string{"--help", "-h"} {
		if r := ticketWalkEnvRun(e, filepath.Join(e.Dir, "configs", "none.json"), help); r.Code != walkExitReady || r.Out != walkCmdUsage+"\n" || r.ErrOut != "" {
			t.Errorf("%s: %+v", help, r)
		}
	}
}

// A Workbench that writes no walkthroughs, listening beyond this machine without
// allow_remote_terminals, refuses the command.
func TestWalkCmdWithoutWalkthroughs(t *testing.T) {
	e := walkthrough.NewTicketWalkEnv(t)
	e.Serve(true)
	r := ticketWalkEnvRun(e, "", "WT-1")
	if r.Code != walkExitRefused || !strings.Contains(r.Last(), "walkthrough of WT-1: Workbench at "+e.Cfg.Listen+" writes no walkthroughs") {
		t.Errorf("%+v", r)
	}
}
