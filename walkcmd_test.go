//go:build darwin || linux

package main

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
	"sync"
	"testing"
	"time"
)

// walkCmdRun is how a run of `workbench walkthrough` went: its exit code and what it printed.
type walkCmdRun struct {
	code        int
	out, errOut string
}

// last is the run's last line, on either stream.
func (r walkCmdRun) last() string {
	lines := strings.Split(strings.TrimSpace(r.out+r.errOut), "\n")
	return lines[len(lines)-1]
}

// serve serves the env's Workbench on a port of its own, which its config listens on, and writes the
// config file: the login, the projects and, unless noWalks, the walkthrough routes, behind the
// server's guards as Workbench serves them.
func (e *ticketWalkEnv) serve(noWalks bool) {
	e.t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		e.t.Fatal(err)
	}
	e.cfg.Listen = l.Addr().String()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /login", e.s.handleLogin)
	mux.HandleFunc("GET /api/projects", e.s.handleProjects)
	if !noWalks {
		e.wt.routes(mux)
	}
	srv := httptest.NewUnstartedServer(e.s.handler(mux))
	srv.Listener.Close()
	srv.Listener = l
	srv.Start()
	e.t.Cleanup(srv.Close)
	writeTestConfig(e.t, e.cfg)
}

// run runs `workbench walkthrough args…` as a ticket workflow does, its config the env's file, which
// WORKBENCH_CONFIG names, unless config names another; it never prints a password.
func ticketWalkEnvRun(e *ticketWalkEnv, config string, args ...string) walkCmdRun {
	e.t.Helper()
	return <-ticketWalkEnvBackground(e, config, &syncBuffer{}, args...)
}

// background runs the command as run does, in the background, writing its output to out as it goes:
// the channel answers how it went once it ended.
func ticketWalkEnvBackground(e *ticketWalkEnv, config string, out *syncBuffer, args ...string) <-chan walkCmdRun {
	var errOut syncBuffer
	env := map[string]string{agentConfigEnv: e.cfg.path, "HOME": e.dir}
	if config != "" {
		env[agentConfigEnv] = config
	}
	ran := make(chan walkCmdRun, 1)
	go func() {
		c := walkCmd{getenv: func(k string) string { return env[k] }, out: out, errOut: &errOut, retry: 20 * time.Millisecond}
		r := walkCmdRun{c.run(args), out.String(), errOut.String()}
		if strings.Contains(r.out+r.errOut, e.cfg.Password) || strings.Contains(r.out+r.errOut, "wrong-password") {
			e.t.Errorf("it printed a password: %+v", r)
		}
		ran <- r
	}()
	return ran
}

// syncBuffer is a buffer a command running in the background writes while the test reads it.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// said waits until the command running in the background wrote text to out.
func (e *ticketWalkEnv) said(out *syncBuffer, text string) {
	e.t.Helper()
	if !eventually(20*time.Second, func() bool { return strings.Contains(out.String(), text) }) {
		e.t.Fatalf("it never said %q, only %q", text, out.String())
	}
}

// The command has the running Workbench write the walkthrough of a ticket's changes, as the
// Walkthrough tab's Generate does, and with --wait follows it to its end; once written, it is current
// and the command writes none, named by the ticket's key or by a path in its workspace.
func TestWalkCmdWritesTheWalkthrough(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	if r := ticketWalkEnvRun(e, "", "WT-1", "--wait"); r.code != walkExitReady || r.last() != "walkthrough of WT-1: ready, 3 steps" {
		t.Fatalf("--wait: %+v", r)
	}
	cur := e.current(e.wt, "WT-1")
	if cur == nil || cur.Stale || cur.Agent != agentClaude || cur.Model != "" || cur.Effort != "" {
		t.Fatalf("the walkthrough written: %+v", cur)
	}
	if ran := e.ran(); len(ran) != 1 || ran[0] != filepath.Join(e.spaces, "WT-1") {
		t.Errorf("claude ran in %q", ran)
	}
	for _, target := range []string{"WT-1", filepath.Join(e.spaces, "WT-1"), filepath.Join(e.spaces, "WT-1", "app")} {
		if r := ticketWalkEnvRun(e, "", target, "--wait"); r.code != walkExitReady || r.last() != "walkthrough of WT-1: already current, 3 steps" {
			t.Errorf("%s once written: %+v", target, r)
		}
	}
	if n := len(e.ran()); n != 1 {
		t.Errorf("claude ran %d times", n)
	}
}

// The command reads the config as Workbench does, the profile beside it included: the spaces_dir the
// profile sets is where it finds the ticket's workspace, and without the profile there is none.
func TestWalkCmdReadsTheProfile(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	dir := filepath.Join(e.dir, "profiled")
	path := filepath.Join(dir, "config.json")
	writeJSONFile(t, path, map[string]any{"listen": e.cfg.Listen, "password": e.cfg.Password, "secret": e.cfg.Secret})
	writeJSONFile(t, filepath.Join(dir, "profile", "profile.json"), map[string]any{"spaces_dir": e.spaces})
	if r := ticketWalkEnvRun(e, path, "WT-1", "--wait"); r.code != walkExitReady || r.last() != "walkthrough of WT-1: ready, 3 steps" {
		t.Fatalf("spaces_dir from the profile: %+v", r)
	}
	if err := os.RemoveAll(filepath.Join(dir, "profile")); err != nil {
		t.Fatal(err)
	}
	if r := ticketWalkEnvRun(e, path, "WT-1"); r.code != walkExitRefused || !strings.Contains(r.last(), "WT-1 has no workspace at") {
		t.Errorf("without the profile: %+v", r)
	}
}

// Without --wait the command starts the walkthrough and says so; one being written it leaves to run,
// and with --wait waits for it, then finds it current.
func TestWalkCmdBeingWritten(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	e.makeGate()
	if r := ticketWalkEnvRun(e, "", "WT-1"); r.code != walkExitReady || r.last() != "walkthrough of WT-1: writing it; its Walkthrough tab shows the progress" {
		t.Fatalf("a start: %+v", r)
	}
	if r := ticketWalkEnvRun(e, "", "WT-1"); r.code != walkExitReady || r.last() != "walkthrough of WT-1: being written; its Walkthrough tab shows the progress" {
		t.Errorf("being written: %+v", r)
	}
	out := &syncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.said(out, "walkthrough of WT-1: being written; waiting for it")
	e.release()
	if r := <-waited; r.code != walkExitReady || r.last() != "walkthrough of WT-1: already current, 3 steps" {
		t.Errorf("--wait for the one being written: %+v", r)
	}
	if n := len(e.ran()); n != 1 {
		t.Errorf("claude ran %d times", n)
	}
}

// A walkthrough being written of the changes as they stood before the session's last edit, as the
// tab's Generate began it, --wait follows to its end, then has Workbench write the walkthrough of the
// changes as they are, which it reports ready.
func TestWalkCmdAfterARunOfEarlierChanges(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	e.makeGate()
	mux := http.NewServeMux()
	e.wt.routes(mux)
	rec := call(t, mux, "POST", "/api/walkthrough/generate", map[string]any{"project": e.project("WT-1").cfg.ID})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("the tab's Generate: code %d, %s", rec.Code, rec.Body)
	}
	tab := e.wt.job(decode[map[string]string](t, rec)["job"])
	reading := func() bool {
		_, events, _, _ := tab.since(0)
		return slices.ContainsFunc(events, func(ev []byte) bool { return bytes.Contains(ev, []byte("is reading the changes")) })
	}
	if !eventually(10*time.Second, reading) {
		t.Fatal("the tab's run never read the changes")
	}
	writeFile(t, filepath.Join(e.spaces, "WT-1", "app", "util.go"), walkUtil+"\n// shout is loud.\n")
	out := &syncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.said(out, "walkthrough of WT-1: being written; waiting for it")
	e.release()
	if r := <-waited; r.code != walkExitReady || r.last() != "walkthrough of WT-1: ready, 3 steps" || !strings.Contains(r.out, "walkthrough of WT-1: writing it; waiting for it") {
		t.Errorf("--wait: %+v", r)
	}
	if cur := e.current(e.wt, "WT-1"); cur == nil || cur.Stale {
		t.Errorf("the walkthrough reported ready: %+v", cur)
	}
	if n := len(e.ran()); n != 2 {
		t.Errorf("claude ran %d times, want the tab's run and the command's", n)
	}
}

// A run of the changes another began that fails ends --wait as a run of the command's own would: exit
// 1, with why, and nothing written in its place.
func TestWalkCmdAfterAFailedRun(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	release := make(chan struct{})
	tab, _ := e.wt.start(e.project("WT-1"), walkGenerate, walkTarget{}, func(ctx context.Context, _ *walkJob) walkEvent {
		<-release
		return walkFailed(errors.New("the stand-in run of the tab"))
	})
	out := &syncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.said(out, "walkthrough of WT-1: being written; waiting for it")
	close(release)
	waitJob(t, tab)
	if r := <-waited; r.code != walkExitFailed || r.last() != "walkthrough of WT-1: failed: the stand-in run of the tab" {
		t.Errorf("%+v", r)
	}
	if n := len(e.ran()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
}

// A walkthrough of code being written in the workspace holds the change walkthrough back: without
// --wait the command is refused, with it the command waits for that one, then writes its own.
func TestWalkCmdAfterAWalkthroughOfCode(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	release := make(chan struct{})
	code, _ := e.wt.start(e.project("WT-1"), walkGenerate, walkTarget{Mode: walkModeCode, Conversation: "c1", Answer: "a1"},
		func(ctx context.Context, _ *walkJob) walkEvent {
			<-release
			return walkFailed(errors.New("the stand-in walkthrough of code"))
		})
	if r := ticketWalkEnvRun(e, "", "WT-1"); r.code != walkExitRefused || r.last() != "walkthrough of WT-1: a walkthrough of code is being written in its workspace; run this again once it ends" {
		t.Errorf("without --wait: %+v", r)
	}
	out := &syncBuffer{}
	waited := ticketWalkEnvBackground(e, "", out, "WT-1", "--wait")
	e.said(out, "walkthrough of WT-1: a walkthrough of code is being written in its workspace; waiting for it")
	close(release)
	waitJob(t, code)
	if r := <-waited; r.code != walkExitReady || r.last() != "walkthrough of WT-1: ready, 3 steps" {
		t.Errorf("--wait: %+v", r)
	}
}

// A run that fails ends the command with exit 1 and what went wrong.
func TestWalkCmdFailed(t *testing.T) {
	e := newTicketWalkEnv(t, "WT_GENERATE=crash")
	e.serve(false)
	r := ticketWalkEnvRun(e, "", "WT-1", "--wait")
	if r.code != walkExitFailed || !strings.HasPrefix(r.last(), "walkthrough of WT-1: failed: claude ended without an answer") ||
		!strings.Contains(r.last(), "unknown option --frobnicate") {
		t.Errorf("%+v", r)
	}
}

// --wait gives up after --timeout with exit 3, the run going on in Workbench.
func TestWalkCmdTimesOut(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	e.makeGate()
	r := ticketWalkEnvRun(e, "", "WT-1", "--wait", "--timeout", "2s")
	if r.code != walkExitTimedOut || r.last() != "walkthrough of WT-1: still being written after 2s; it goes on in Workbench" {
		t.Errorf("%+v", r)
	}
	j := e.wt.runningJob(e.project("WT-1").cfg.ID, walkGenerate)
	if j == nil {
		t.Fatal("the run stopped with the command")
	}
	e.release()
	if done := waitJob(t, j); done.OK == nil || !*done.OK {
		t.Errorf("the run once released: %+v", done)
	}
}

// The command is refused, exit 2, writing nothing and running nothing, for anything but a ticket's
// workspace with changes, a Workbench that answers at the config's listen address and writes
// walkthroughs, and the config's password.
func TestWalkCmdRefuses(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(false)
	writeFile(t, filepath.Join(e.spaces, "pr-web-12", "web", "README.md"), "# web\n")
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
	configFile := func(name string, change func(c *config)) string {
		c := &config{Listen: e.cfg.Listen, Password: e.cfg.Password, Secret: e.cfg.Secret, SpacesDir: e.spaces, TicketsDir: e.tickets,
			path: filepath.Join(e.dir, "configs", name+".json")}
		change(c)
		writeTestConfig(t, c)
		return c.path
	}
	usage := "usage: workbench walkthrough <KEY or workspace path> [--wait] [--timeout <duration>]"
	for _, c := range []struct {
		name, config string
		args         []string
		says         string
	}{
		{"no changes", "", []string{"WT-2", "--wait"}, "walkthrough of WT-2: no changes to walk through"},
		{"no workspace", "", []string{"WT-404"}, "walkthrough: WT-404 has no workspace at " + filepath.Join(e.spaces, "WT-404")},
		{"not a ticket's workspace", "", []string{elsewhere}, "walkthrough: " + elsewhere + " is neither a ticket's key nor a path in a ticket's workspace in " + e.spaces},
		{"a PR space", "", []string{filepath.Join(e.spaces, "pr-web-12")}, "walkthrough: " + filepath.Join(e.spaces, "pr-web-12") +
			" is neither a ticket's key nor a path in a ticket's workspace in " + e.spaces},
		{"no target", "", nil, usage},
		{"two targets", "", []string{"WT-1", "WT-2"}, usage},
		{"an unknown option", "", []string{"WT-1", "--frobnicate"}, usage},
		{"a timeout of no duration", "", []string{"WT-1", "--timeout", "soon"}, usage},
		{"a timeout without its duration", "", []string{"WT-1", "--timeout"}, usage},
		{"no Workbench", configFile("down", func(c *config) { c.Listen = down }), []string{"WT-1", "--wait"},
			"walkthrough: no Workbench answers at " + down + ", the listen address of " + filepath.Join(e.dir, "configs", "down.json")},
		{"another server", configFile("stranger", func(c *config) { c.Listen = stranger }), []string{"WT-1"},
			"walkthrough: what answers at " + stranger + ", the listen address of " + filepath.Join(e.dir, "configs", "stranger.json") +
				", is no Workbench: its login answered 404 Not Found"},
		{"a wrong password", configFile("wrong", func(c *config) { c.Password = "wrong-password" }), []string{"WT-1"},
			"walkthrough: Workbench at " + e.cfg.Listen + " refused the password of " + filepath.Join(e.dir, "configs", "wrong.json")},
		{"no password", configFile("nopass", func(c *config) { c.Password = "" }), []string{"WT-1"},
			"walkthrough: " + filepath.Join(e.dir, "configs", "nopass.json") + " has no password: Workbench writes one as it first starts"},
		{"no config", filepath.Join(e.dir, "configs", "missing.json"), []string{"WT-1"},
			"walkthrough: " + filepath.Join(e.dir, "configs", "missing.json") + " has no password: Workbench writes one as it first starts"},
	} {
		t.Run(c.name, func(t *testing.T) {
			before, _ := os.ReadFile(cmp.Or(c.config, e.cfg.path))
			r := ticketWalkEnvRun(e, c.config, c.args...)
			if r.code != walkExitRefused || !strings.Contains(r.out+r.errOut, c.says) {
				t.Errorf("%+v, want it to say %q", r, c.says)
			}
			if after, _ := os.ReadFile(cmp.Or(c.config, e.cfg.path)); !bytes.Equal(before, after) {
				t.Errorf("the config changed:\n%s", after)
			}
		})
	}
	if n := len(e.ran()); n != 0 {
		t.Errorf("claude ran %d times", n)
	}
	if _, err := os.Stat(filepath.Join(e.dir, "configs", "walkthroughs")); err == nil {
		t.Error("the command wrote a walkthrough record")
	}
}

// --help prints the usage and exits 0, asking nothing of Workbench.
func TestWalkCmdHelp(t *testing.T) {
	e := newTicketWalkEnv(t)
	for _, help := range []string{"--help", "-h"} {
		if r := ticketWalkEnvRun(e, filepath.Join(e.dir, "configs", "none.json"), help); r.code != walkExitReady || r.out != walkCmdUsage+"\n" || r.errOut != "" {
			t.Errorf("%s: %+v", help, r)
		}
	}
}

// A Workbench that writes no walkthroughs, listening beyond this machine without
// allow_remote_terminals, refuses the command.
func TestWalkCmdWithoutWalkthroughs(t *testing.T) {
	e := newTicketWalkEnv(t)
	e.serve(true)
	r := ticketWalkEnvRun(e, "", "WT-1")
	if r.code != walkExitRefused || !strings.Contains(r.last(), "walkthrough of WT-1: Workbench at "+e.cfg.Listen+" writes no walkthroughs") {
		t.Errorf("%+v", r)
	}
}
