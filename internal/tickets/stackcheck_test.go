//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// checkScript is the profile command of the build check's tests, the same for every repo. It logs
// "start <group> <repo>" and "end <group> <repo>" to $HOME/log (the group "base" in the throwaway
// worktree of the fork), and between them waits on $HOME/gate-<group> while that is a FIFO, until
// the test writes it. Then $HOME/fail-<group>-<repo> makes it print two compile errors and exit 1,
// $HOME/fail-all exit 2 anywhere, and $HOME/write-<group> leave built.out behind.
const checkScript = `#!/bin/sh
g=$(basename "$(dirname "$PWD")"); r=$(basename "$PWD")
case $g in G*) ;; *) g=base ;; esac
echo "start $g $r" >>"$HOME/log"
[ -p "$HOME/gate-$g" ] && read x <"$HOME/gate-$g"
echo "end $g $r" >>"$HOME/log"
[ -e "$HOME/fail-$g-$r" ] && { echo "building $r"; echo "$r/cache.go:44:4: c.mu undefined"; echo "$r/cache.go:45:10: c.mu undefined"; exit 1; }
[ -e "$HOME/fail-all" ] && { echo "broken everywhere"; exit 2; }
[ -e "$HOME/write-$g" ] && touch built.out
echo "ok $g $r"
`

// checkEnv is a break-up env whose repos' build check is checkScript, its results kept in a folder
// of its own, as beside the config.
type checkEnv struct {
	*breakupEnv
	sc *stackChecks
}

func newCheckEnv(t *testing.T) *checkEnv {
	t.Helper()
	e := &checkEnv{breakupEnv: newBreakupEnv(t)}
	script := filepath.Join(e.Root, "check.sh")
	textx.WriteScript(t, script, checkScript)
	e.Srv.Cfg.Checks = map[string]string{"api": script, "web": script}
	e.sc = stackChecksOf(e.Srv)
	e.sc.dir = filepath.Join(e.Root, "config", stackCheckDir)
	// a test that fails with a check still running leaves no command behind: its groups are stopped
	t.Cleanup(func() { e.sc.stop(time.Now().Add(10 * time.Second)) })
	return e
}

// threeGroups are the pieces of the tests: G1 and G2 change api, G3 web.
var threeGroups = []any{piece("Add the token cache", "api/cache.go"), piece("Add the store", "api/store.go"), piece("Show cache hits", "web/ui.js")}

// create breaks the workspace up into pieces in mode, and answers the check Create started.
func (e *checkEnv) create(t *testing.T, mode string, pieces ...any) string {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup", map[string]any{"ws": e.space, "mode": mode, "pieces": pieces})
	got := testkit.Decode[struct {
		breakupAnswer
		Check string `json:"check"`
	}](t, rec)
	if rec.Code != http.StatusOK || got.Check == "" {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	return got.Check
}

// wait waits for the check job to end, and answers its step events that ended a command, in order.
func (e *checkEnv) wait(t *testing.T, job string) []stackCheckStep {
	t.Helper()
	j := e.sc.job(job)
	if j == nil {
		t.Fatalf("no job %s", job)
	}
	select {
	case <-j.done:
	case <-time.After(60 * time.Second):
		t.Fatal("the check never ended")
	}
	_, events, _, _ := j.Since(0)
	var out []stackCheckStep
	for _, raw := range events {
		var ev struct {
			Type string         `json:"type"`
			Data stackCheckStep `json:"data"`
		}
		if json.Unmarshal(raw, &ev) == nil && ev.Type == "step" && ev.Data.State != checkRun {
			out = append(out, ev.Data)
		}
	}
	return out
}

// checks are the groups' results as GET /api/stacks gives them, by group, and the check running.
func (e *checkEnv) checks(t *testing.T) (map[string]*stackCheckView, string) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "GET", "/api/stacks?ws="+e.space, nil)
	got := testkit.Decode[stackAnswer](t, rec)
	out := map[string]*stackCheckView{}
	for _, g := range got.Groups {
		out[g.ID] = g.Check
	}
	return out, got.CheckJob
}

// words are a group's results as "<repo> <state>[ <reason>]", a repo each.
func words(v *stackCheckView) []string {
	if v == nil {
		return nil
	}
	var out []string
	for _, r := range v.Repos {
		out = append(out, strings.TrimSpace(r.Repo+" "+r.State+" "+r.Reason))
	}
	slices.Sort(out)
	return out
}

func (e *checkEnv) log(t *testing.T) []string {
	t.Helper()
	data, _ := os.ReadFile(filepath.Join(e.Root, "log"))
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

// waitLog waits until the log has line.
func (e *checkEnv) waitLog(t *testing.T, line string) {
	t.Helper()
	for end := time.Now().Add(30 * time.Second); !slices.Contains(e.log(t), line); {
		if time.Now().After(end) {
			t.Fatalf("the log never said %q: %q", line, e.log(t))
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// gate makes checkScript wait in group's commands until the returned func opens it, once.
func (e *checkEnv) gate(t *testing.T, group string) (open func()) {
	t.Helper()
	path := filepath.Join(e.Root, "gate-"+group)
	if err := syscall.Mkfifo(path, 0o600); err != nil {
		t.Fatal(err)
	}
	return func() {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			f, err := os.OpenFile(path, os.O_WRONLY, 0)
			if err == nil {
				_, err = f.WriteString("go\n")
				f.Close()
			}
			done <- err
		}()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(30 * time.Second):
			t.Fatalf("no command read the gate of %s", group)
		}
		os.Remove(path)
	}
}

func (e *checkEnv) mark(t *testing.T, name string) {
	testkit.WriteFile(t, filepath.Join(e.Root, name), "")
}

// Which command checks a repo: the profile's, or off; else what the repo holds, go.mod, package.json
// (its typecheck, else its build, by its lock file's package manager, and none without node_modules),
// Cargo.toml; else none.
func TestStackCheckCommand(t *testing.T) {
	t.Parallel()
	const pkg = `{"scripts": {"typecheck": "tsc --noEmit", "build": "vite build"}}`
	const buildOnly = `{"scripts": {"build": "vite build", "test": "vitest"}}`
	for _, tc := range []struct {
		name   string
		repo   string
		files  []string // a name, then its content
		dirs   []string
		checks map[string]string
		cmd    string
		reason string
	}{
		{"go.mod", "api", []string{"go.mod", "module x\n"}, nil, nil, "go build -o /dev/null ./... && go vet ./...", ""},
		{"typecheck, npm", "web", []string{"package.json", pkg}, []string{"node_modules"}, nil, "npm run typecheck", ""},
		{"build, pnpm", "web", []string{"package.json", buildOnly, "pnpm-lock.yaml", ""}, []string{"node_modules"}, nil, "pnpm run build", ""},
		{"yarn", "web", []string{"package.json", pkg, "yarn.lock", ""}, []string{"node_modules"}, nil, "yarn run typecheck", ""},
		{"bun", "web", []string{"package.json", pkg, "bun.lock", ""}, []string{"node_modules"}, nil, "bun run typecheck", ""},
		{"bun's binary lock", "web", []string{"package.json", pkg, "bun.lockb", ""}, []string{"node_modules"}, nil, "bun run typecheck", ""},
		{"no node_modules", "web", []string{"package.json", pkg}, nil, nil, "", "dependencies not installed"},
		{"neither script", "web", []string{"package.json", `{"scripts": {"test": "vitest"}}`}, []string{"node_modules"}, nil, "", "no build command"},
		{"package.json unread", "web", []string{"package.json", `{`}, []string{"node_modules"}, nil, "", "no build command"},
		{"Cargo.toml", "core", []string{"Cargo.toml", ""}, nil, nil, "cargo check --all-targets", ""},
		{"nothing", "docs", []string{"README", ""}, nil, nil, "", "no build command"},
		{"go.mod a folder", "api", nil, []string{"go.mod"}, nil, "", "no build command"},
		{"the profile's", "API", []string{"go.mod", ""}, nil, map[string]string{"api": "make typecheck"}, "make typecheck", ""},
		{"off", "web", []string{"package.json", pkg}, []string{"node_modules"}, map[string]string{"web": "off"}, "", "turned off in checks"},
	} {
		dir := t.TempDir()
		for i := 0; i < len(tc.files); i += 2 {
			testkit.WriteFile(t, filepath.Join(dir, tc.files[i]), tc.files[i+1])
		}
		for _, d := range tc.dirs {
			if err := os.Mkdir(filepath.Join(dir, d), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		if cmd, reason := stackCheckCommand(tc.checks, tc.repo, dir); cmd != tc.cmd || reason != tc.reason {
			t.Errorf("%s: %q, %q; want %q, %q", tc.name, cmd, reason, tc.cmd, tc.reason)
		}
	}
}

// A command's exit code decides: 0 builds, any other does not, the output's last lines kept, and the
// whole output for GET /api/stacks/check/output; the base passing, a failure is the group's own.
func TestStackCheckPassAndFail(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.mark(t, "fail-G1-api")
	steps := e.wait(t, e.create(t, "stacked", threeGroups...))
	got := map[string]string{}
	for _, s := range steps {
		got[s.Group] = s.State + " " + strconv.Itoa(s.Code) + " " + s.Tail
	}
	want := map[string]string{
		"G1": "fail 1 building api\napi/cache.go:44:4: c.mu undefined\napi/cache.go:45:10: c.mu undefined",
		"G2": "pass 0 ok G2 api",
		"G3": "pass 0 ok G3 web",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("steps %q, want %q", got, want)
	}
	views, job := e.checks(t)
	if job != "" || views["G1"].State != checkFail || views["G2"].State != checkPass || views["G1"].Stale || views["G1"].Repos[0].Head == "" {
		t.Errorf("results %+v %+v, the check running %q", views["G1"], views["G2"], job)
	}
	rec := testkit.Call(t, e.Mux, "GET", "/api/stacks/check/output?"+urlValues("root", e.stack, "group", "G1", "repo", "api"), nil)
	want1 := "G1 api: does not build\n$ " + e.Srv.Cfg.Checks["api"] + "\nexit 1 · "
	if body := rec.Body.String(); rec.Code != http.StatusOK || !strings.HasPrefix(body, want1) || !strings.HasSuffix(body, "s\n\nbuilding api\napi/cache.go:44:4: c.mu undefined\napi/cache.go:45:10: c.mu undefined\n") {
		t.Errorf("output: %d %q, want it to start %q", rec.Code, body, want1)
	}
	if rec := testkit.Call(t, e.Mux, "GET", "/api/stacks/check/output?"+urlValues("root", e.stack, "group", "G9", "repo", "api"), nil); rec.Code != http.StatusNotFound {
		t.Errorf("a group with no output: %d", rec.Code)
	}
}

func urlValues(kv ...string) string {
	var parts []string
	for i := 0; i < len(kv); i += 2 {
		parts = append(parts, kv[i]+"="+kv[i+1])
	}
	return strings.Join(parts, "&")
}

// Stacked, the groups are checked one at a time in stack order, on after a failure; the repo's first
// failure checks its fork once.
func TestStackCheckStackedOrder(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.mark(t, "fail-G1-api")
	e.wait(t, e.create(t, "stacked", threeGroups...))
	want := []string{"start G1 api", "end G1 api", "start base api", "end base api", "start G2 api", "end G2 api", "start G3 web", "end G3 web"}
	if got := e.log(t); !slices.Equal(got, want) {
		t.Errorf("log %q, want %q", got, want)
	}
}

// Separate, two groups run at once (check_parallel), never three: the third starts once one ends.
func TestStackCheckSeparateTwoAtOnce(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	open1, open2, open3 := e.gate(t, "G1"), e.gate(t, "G2"), e.gate(t, "G3")
	job := e.create(t, "separate", threeGroups...)
	e.waitLog(t, "start G1 api")
	e.waitLog(t, "start G2 api")
	open1()
	e.waitLog(t, "start G3 web")
	open2()
	open3()
	e.wait(t, job)
	log := e.log(t)
	if first := slices.Sorted(slices.Values(log[:2])); !slices.Equal(first, []string{"start G1 api", "start G2 api"}) || !slices.Equal(log[2:4], []string{"end G1 api", "start G3 web"}) {
		t.Errorf("log %q: want G1 and G2 started, then G1's end before G3's start", log)
	}
	at, most := 0, 0
	for _, line := range log {
		if strings.HasPrefix(line, "start ") {
			at++
		} else {
			at--
		}
		most = max(most, at)
	}
	if most != 2 {
		t.Errorf("%d commands ran at once, want 2: %q", most, log)
	}
}

// A command past its time is ended, its process group and all, and reads timed out, not failed.
func TestStackCheckTimeout(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	within, pass := toldDeadlines() // the command's time runs out once both its processes run, however slow the machine
	e.sc.within, e.sc.grace = within, 200*time.Millisecond
	stubborn := filepath.Join(e.Root, "stubborn.sh")
	never := filepath.Join(e.Root, "never")
	if err := syscall.Mkfifo(never, 0o600); err != nil {
		t.Fatal(err)
	}
	textx.WriteScript(t, stubborn, `#!/bin/sh
sh -c 'trap "" TERM; echo $$ >"$HOME/child"; read x <"$HOME/never"' &
trap "" TERM
echo $$ >"$HOME/leader"
read x <"$HOME/never"
`)
	e.Srv.Cfg.Checks = map[string]string{"api": stubborn}
	// a run that fails leaves no process behind for the next: the ones the script wrote are killed
	t.Cleanup(func() {
		for _, name := range []string{"leader", "child"} {
			if b, err := os.ReadFile(filepath.Join(e.Root, name)); err == nil && t.Failed() {
				if pid, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil && pid > 1 {
					syscall.Kill(pid, syscall.SIGKILL)
				}
			}
		}
	})
	job := e.create(t, "separate", piece("Add the token cache", "api/cache.go"))
	for _, name := range []string{"leader", "child"} {
		written := func() bool { // the redirect makes the file before echo writes the pid
			b, err := os.ReadFile(filepath.Join(e.Root, name))
			_, aerr := strconv.Atoi(strings.TrimSpace(string(b)))
			return err == nil && aerr == nil
		}
		if !testkit.Eventually(30*time.Second, written) {
			t.Fatalf("the %s never wrote its pid", name)
		}
	}
	pass()
	steps := e.wait(t, job)
	if len(steps) != 1 || steps[0].State != checkTimeout {
		t.Fatalf("steps %+v, want one timed out", steps)
	}
	for _, name := range []string{"leader", "child"} {
		pid, err := strconv.Atoi(strings.TrimSpace(testkit.ReadText(t, filepath.Join(e.Root, name))))
		if err != nil {
			t.Fatal(err)
		}
		for end := time.Now().Add(10 * time.Second); syscall.Kill(pid, 0) == nil; time.Sleep(5 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("the %s, %d, is still there", name, pid)
			}
		}
	}
}

// Stop ends the command running, which reads stopped; the groups not reached read not checked; those
// done keep their results.
func TestStackCheckStop(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.gate(t, "G2")
	job := e.create(t, "stacked", threeGroups...)
	e.waitLog(t, "start G2 api")
	if rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/check/cancel", map[string]string{"job": job}); rec.Code != http.StatusOK {
		t.Fatalf("cancel: %d %s", rec.Code, rec.Body)
	}
	e.wait(t, job)
	views, _ := e.checks(t)
	got := map[string][]string{"G1": words(views["G1"]), "G2": words(views["G2"]), "G3": words(views["G3"])}
	want := map[string][]string{"G1": {"api pass"}, "G2": {"api stopped"}, "G3": {"web skip stopped before it ran"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("results %q, want %q", got, want)
	}
}

// The first failure of a repo runs its command on the fork, once, in a worktree it removes: failing
// there as well, the repo's failures read base; passing there, they stay failures.
func TestStackCheckBase(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.mark(t, "fail-all")
	e.wait(t, e.create(t, "stacked", threeGroups...))
	views, _ := e.checks(t)
	got := map[string][]string{"G1": words(views["G1"]), "G2": words(views["G2"]), "G3": words(views["G3"])}
	want := map[string][]string{"G1": {"api base"}, "G2": {"api base"}, "G3": {"web base"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("results %q, want %q", got, want)
	}
	n := 0
	for _, line := range e.log(t) {
		if line == "start base api" {
			n++
		}
	}
	if n != 1 {
		t.Errorf("the fork of api was checked %d times, want once: %q", n, e.log(t))
	}
	if list := testkit.GitOut(t, filepath.Join(e.stack, "G1", "api"), "worktree", "list"); strings.Contains(list, "workbench-check-base") {
		t.Errorf("the fork's worktree stays:\n%s", list)
	}
}

// A command that writes files into the worktree is named with them; the files stay.
func TestStackCheckLeavesFiles(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.mark(t, "write-G1")
	steps := e.wait(t, e.create(t, "separate", piece("Add the token cache", "api/cache.go")))
	if len(steps) != 1 || steps[0].State != checkPass || !slices.Equal(steps[0].Left, []string{"built.out"}) {
		t.Errorf("steps %+v, want a pass that left built.out", steps)
	}
	if !testkit.Exists(filepath.Join(e.stack, "G1", "api", "built.out")) {
		t.Error("Workbench removed what the command wrote")
	}
}

// Create answers while the check's first command still waits.
func TestStackCheckCreateDoesNotWait(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	open1 := e.gate(t, "G1")
	answered := make(chan string, 1)
	go func() {
		rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/breakup", map[string]any{"ws": e.space, "mode": "stacked", "pieces": threeGroups})
		var got struct {
			Check string `json:"check"`
		}
		json.Unmarshal(rec.Body.Bytes(), &got)
		answered <- got.Check
	}()
	var job string
	select {
	case job = <-answered:
	case <-time.After(30 * time.Second):
		open1()
		t.Fatal("Create waited for the check")
	}
	e.waitLog(t, "start G1 api")
	if _, running := e.checks(t); running != job {
		t.Errorf("the check running %q, want %q", running, job)
	}
	if rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/check", map[string]any{"root": e.stack}); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), job) {
		t.Errorf("a second check: %d %s, want 409 naming %s", rec.Code, rec.Body, job)
	}
	open1()
	e.wait(t, job)
}

// A result is for the commit it checked: a commit in the group makes it stale. Re-run checks the
// groups named alone, the others' results kept.
func TestStackCheckStaleAndRerun(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.wait(t, e.create(t, "stacked", threeGroups...))
	before, _ := e.checks(t)
	g1api := filepath.Join(e.stack, "G1", "api")
	testkit.WriteFile(t, filepath.Join(g1api, "fix.go"), "package api\n")
	testkit.Git(t, g1api, "add", "fix.go")
	testkit.Git(t, g1api, "commit", "-q", "-m", "fix")
	after, _ := e.checks(t)
	if !after["G1"].Stale || after["G2"].Stale || after["G3"].Stale {
		t.Errorf("stale: G1 %v G2 %v G3 %v, want G1 alone", after["G1"].Stale, after["G2"].Stale, after["G3"].Stale)
	}
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/check", map[string]any{"root": e.stack, "groups": []string{"G1"}})
	var started struct {
		Job string `json:"job"`
	}
	json.Unmarshal(rec.Body.Bytes(), &started)
	if rec.Code != http.StatusAccepted || started.Job == "" {
		t.Fatalf("re-run: %d %s", rec.Code, rec.Body)
	}
	steps := e.wait(t, started.Job)
	again, _ := e.checks(t)
	if len(steps) != 1 || steps[0].Group != "G1" || again["G1"].Stale || !again["G2"].At.Equal(before["G2"].At) {
		t.Errorf("re-run steps %+v; G1 stale %v; G2 at %v, was %v", steps, again["G1"].Stale, again["G2"].At, before["G2"].At)
	}
	for _, body := range []map[string]any{{"root": e.space}, {"root": e.stack, "groups": []string{"G7"}}, {"root": "stack"}} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/check", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%v: %d %s, want 400", body, rec.Code, rec.Body)
		}
	}
}

// The results are kept beside the config, and read again by a Workbench started afresh.
func TestStackCheckResultsSurviveARestart(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.mark(t, "fail-G1-api")
	e.wait(t, e.create(t, "stacked", threeGroups...))
	before, _ := e.checks(t)
	if !testkit.Exists(filepath.Join(e.Root, "config", "stackchecks", "ACME-12.json")) || !testkit.Exists(filepath.Join(e.Root, "config", "stackchecks", "ACME-12", "G1.api.log")) {
		t.Fatal("no results kept beside the config")
	}
	fresh := newStackChecks(e.Srv)
	fresh.dir = e.sc.dir
	stackChecksBySrv.Store(e.Srv, fresh)
	after, _ := e.checks(t)
	if !reflect.DeepEqual(before, after) {
		t.Errorf("after a restart %+v, was %+v", after, before)
	}
	if _, out, ok := stackChecksOf(e.Srv).output("ACME-12", "G1", "api"); !ok || !strings.Contains(string(out), "c.mu undefined") {
		t.Errorf("output after a restart: %v %q", ok, out)
	}
}

// Stopping Workbench stops the check running.
func TestStackCheckStopsWithWorkbench(t *testing.T) {
	t.Parallel()
	e := newCheckEnv(t)
	e.gate(t, "G1")
	job := e.create(t, "stacked", threeGroups...)
	e.waitLog(t, "start G1 api")
	e.Srv.StopFeatures(time.Now().Add(30 * time.Second))
	steps := e.wait(t, job)
	if len(steps) != 3 || steps[0].State != checkStopped || steps[1].Reason != checkWasStop || steps[2].Reason != checkWasStop {
		t.Errorf("steps %+v, want G1 stopped and the rest not run", steps)
	}
}
