//go:build darwin || linux

package walkthrough

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/tour"
)

// TicketWalkEnv is a Workbench with ticket workspaces, for the walkthroughs of tickets: in its spaces
// dir WT-1's repo app has main.go changed on branch me/WT-1 since main and util.go not in git yet, and
// WT-2's repo app has no change; its ledger has both, implementing. testdata/walkthrough/claude.sh plays
// claude with its ticket stream, which waits at its gate while gate is a FIFO.
type TicketWalkEnv struct {
	T                               *testing.T        `json:"-"`
	Dir, Spaces, Tickets, log, gate string            `json:"-"`
	env                             []string          // the stand-in's environment
	Cfg                             *configpkg.Config `json:"-"`
	S                               *serverpkg.Server `json:"-"`
	Wt                              *Walkthroughs     `json:"-"`
}

func NewTicketWalkEnv(t *testing.T, env ...string) *TicketWalkEnv {
	t.Helper()
	testkit.GitEnv(t)
	dir := testkit.RealTempDir(t)
	e := &TicketWalkEnv{T: t, Dir: dir, Spaces: filepath.Join(dir, "ws"), Tickets: filepath.Join(dir, "tickets"),
		log: filepath.Join(dir, "claude.log"), gate: filepath.Join(dir, "gate")}
	e.space("WT-1", true)
	e.space("WT-2", false)
	e.Status("WT-1", keys.StatusImplementing)
	e.Status("WT-2", keys.StatusImplementing)
	script, err := filepath.Abs(filepath.Join("testdata", "walkthrough", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	e.Cfg = &configpkg.Config{Listen: "127.0.0.1:7878", Password: "walk-test-password-7f3a9c", Secret: "walk-test-secret", SpacesDir: e.Spaces, TicketsDir: e.Tickets,
		TicketCLI: filepath.Join(dir, "bin", "tix"), SpaceDocsFolder: "ticket-docs",
		ClaudeSessionsDir: filepath.Join(dir, "claude", "sessions"), ClaudeProjectsDir: filepath.Join(dir, "claude", "projects"),
		TmuxSocket: "cbt-walk-" + textx.RandomHex(4), WalkthroughCmd: []string{"/bin/sh", script}, Path: filepath.Join(dir, "cfg", "config.json")}
	e.S = serverpkg.ServerWith(e.Cfg)
	e.S.Discover()
	t.Cleanup(e.stopProjects)
	e.env = append([]string{"PATH=/usr/bin:/bin", "HOME=" + dir, "WT_LOG=" + e.log, "WT_GATE=" + e.gate, "WT_GENERATE=ticket"}, env...)
	e.Wt = e.walkthroughs()
	return e
}

// space makes ticket key's workspace, <spaces>/<key>, with its repo app on branch me/<key> since main:
// main.go changed and util.go not in git yet when changed is set, else no change.
func (e *TicketWalkEnv) space(key string, changed bool) {
	e.T.Helper()
	repo := filepath.Join(e.Spaces, key, "app")
	testkit.WriteFile(e.T, filepath.Join(repo, "main.go"), testkit.WalkMainBase)
	testkit.Git(e.T, repo, "init", "-q", "-b", "main")
	testkit.Git(e.T, repo, "add", "-A")
	testkit.Git(e.T, repo, "commit", "-q", "-m", "init")
	testkit.Git(e.T, repo, "checkout", "-q", "-b", "me/"+key)
	if changed {
		testkit.WriteFile(e.T, filepath.Join(repo, "main.go"), testkit.WalkMainNew)
		testkit.WriteFile(e.T, filepath.Join(repo, "util.go"), testkit.WalkUtil)
	}
}

// Status writes ticket key's ledger file in status.
func (e *TicketWalkEnv) Status(key, status string) {
	e.T.Helper()
	testkit.WriteFile(e.T, filepath.Join(e.Tickets, key+".json"), fmt.Sprintf(`{"key": %q, "title": "Ticket %s", "status": %q, "updated": %q, "started": "2026-10-20"}`,
		key, key, status, timex.RFC3339(time.Now())))
}

// walkthroughs is a server's walkthroughs over the env, its runs started by sh rather than the login
// shell, with the stand-in's environment; the jobs still running stop as the test ends.
func (e *TicketWalkEnv) walkthroughs() *Walkthroughs {
	wt := newWalkthroughs(e.S)
	wt.launch = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	wt.Env = e.env
	e.T.Cleanup(func() { stopWalkJobs(e.T, wt) })
	return wt
}

func (e *TicketWalkEnv) stopProjects() {
	for _, p := range e.S.Projects {
		p.Stop()
	}
}

// stopWalkJobs cancels the jobs of wt still running and waits for them to end.
func stopWalkJobs(t *testing.T, wt *Walkthroughs) {
	wt.Mu.Lock()
	running := slices.Collect(maps.Values(wt.Running))
	wt.Mu.Unlock()
	for _, j := range running {
		j.Cancel()
		if !testkit.Eventually(10*time.Second, func() bool { _, _, done, _ := j.Since(0); return done }) {
			t.Errorf("job %s did not end", j.ID)
		}
	}
}

// Project is the server's project of ticket key's workspace.
func (e *TicketWalkEnv) Project(key string) *serverpkg.Project {
	e.T.Helper()
	e.S.Mu.Lock()
	defer e.S.Mu.Unlock()
	for _, p := range e.S.Projects {
		if p.Cfg.Path == filepath.Join(e.Spaces, key) {
			return p
		}
	}
	e.T.Fatalf("no project of %s", key)
	return nil
}

// Ran is the directories the stand-in claude ran in, in order, of the runs whose record it wrote
// whole: one cut off in the middle of it would run into the next.
func (e *TicketWalkEnv) Ran() []string {
	e.T.Helper()
	data, err := os.ReadFile(e.log)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		e.T.Fatal(err)
	}
	recs := strings.Split(string(data), "\x1e")
	var dirs []string
	for _, rec := range recs[:len(recs)-1] {
		cwd, _, _ := strings.Cut(rec, "\x1f")
		dirs = append(dirs, strings.TrimPrefix(cwd, "cwd="))
	}
	return dirs
}

// MakeGate has the stand-in wait at its gate until release.
func (e *TicketWalkEnv) MakeGate() {
	e.T.Helper()
	if err := syscall.Mkfifo(e.gate, 0o600); err != nil {
		e.T.Fatal(err)
	}
}

// Release lets the stand-in waiting at its gate go on, and removes the gate for later runs.
func (e *TicketWalkEnv) Release() {
	e.T.Helper()
	if err := os.WriteFile(e.gate, []byte("go\n"), 0o600); err != nil {
		e.T.Fatal(err)
	}
	if err := os.Remove(e.gate); err != nil {
		e.T.Fatal(err)
	}
}

// Current is the walkthrough of the changes of ticket key's workspace as wt has it, nil without one.
func (e *TicketWalkEnv) Current(wt *Walkthroughs, key string) *WalkCurrent {
	e.T.Helper()
	cur, err := wt.current(context.Background(), e.Project(key), tour.WalkTarget{})
	if err != nil {
		e.T.Fatal(err)
	}
	return cur
}

// settle waits until the fallback's generation, if any, ended and the fallback took it in.
func (e *TicketWalkEnv) settle(a *WalkAuto) {
	e.T.Helper()
	idle := func() bool {
		a.Mu.Lock()
		defer a.Mu.Unlock()
		return a.job == nil
	}
	if !testkit.Eventually(20*time.Second, idle) {
		e.T.Fatal("the fallback's generation did not end")
	}
}

// AutoState is the fallback's state as its file keeps it.
func (e *TicketWalkEnv) AutoState() WalkAutoState {
	e.T.Helper()
	var st WalkAutoState
	data, err := os.ReadFile(filepath.Join(e.Dir, "cfg", "walkthroughs", WalkAutoFile))
	if err != nil {
		e.T.Fatal(err)
	}
	if err := json.Unmarshal(data, &st); err != nil {
		e.T.Fatal(err)
	}
	return st
}

// look has the fallback look at its queue once, and waits for the generation it started.
func (e *TicketWalkEnv) look(a *WalkAuto) {
	e.T.Helper()
	a.look(context.Background())
	e.settle(a)
}
