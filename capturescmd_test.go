//go:build darwin || linux

package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// capturesEnv is the example profile's config file (testConfig) whose spaces_dir holds the spaces of
// PROJ-1024 and AB-12, whose ledger has them and PROJ-1036, which has no space, and a folder of
// captures to move from, as artifact_dirs holds those of before captures moved to the spaces; qa is
// PROJ-1024's folder of captures, in its docs folder.
type capturesEnv struct {
	t                              *testing.T
	dir, spaces, tickets, from, qa string
	cfg                            *config
}

func newCapturesEnv(t *testing.T) *capturesEnv {
	t.Helper()
	cfg := testConfig(t)
	dir := filepath.Dir(filepath.Dir(cfg.path))
	e := &capturesEnv{t: t, dir: dir, spaces: cfg.spacesDir(), tickets: cfg.ticketsDir(), from: filepath.Join(dir, "captures"), cfg: cfg}
	e.qa = filepath.Join(e.spaces, "PROJ-1024", cfg.spaceDocsFolder(), spaceCapturesFolder)
	for _, d := range []string{filepath.Join(e.spaces, "PROJ-1024", "web"), filepath.Join(e.spaces, "AB-12", "app"), e.from} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []string{"PROJ-1024", "AB-12", "PROJ-1036"} {
		writeFile(t, filepath.Join(e.tickets, key+".json"), fmt.Sprintf(`{"key": %q, "status": "implementing"}`, key))
	}
	return e
}

// capture writes a capture name in the folder to move from, modified at.
func (e *capturesEnv) capture(name string, at time.Time) string {
	e.t.Helper()
	path := filepath.Join(e.from, name)
	writeStamped(e.t, path, "bytes of "+name, at)
	return path
}

// run runs `workbench captures args…` with the env's config, as WORKBENCH_CONFIG names it.
func (e *capturesEnv) run(args ...string) walkCmdRun {
	e.t.Helper()
	var out, errOut bytes.Buffer
	env := map[string]string{agentConfigEnv: e.cfg.path, "HOME": e.dir}
	code := capturesCmd{getenv: func(k string) string { return env[k] }, out: &out, errOut: &errOut}.run(args)
	return walkCmdRun{code, out.String(), errOut.String()}
}

// names are the names of the files in dir, sorted.
func names(t *testing.T, dir string) []string {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	var out []string
	for _, e := range ents {
		out = append(out, e.Name())
	}
	return out
}

// The command moves a ticket's captures, the folder's regular files named for it as the Artifacts
// listing names them, into its space's <docs folder>/qa, made for them, each as it was, a key named
// twice counting once; it leaves every other file: another type, another ticket's, a link, a folder.
func TestCapturesCmdMoves(t *testing.T) {
	e := newCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	for _, n := range []string{"proj-1024_before_invoice.png", "proj-1024_after_invoice.png", "PROJ-1024_live_flow.webm", "proj1024_after_old.jpg"} {
		e.capture(n, at)
	}
	stay := []string{"proj-1024_notes.txt", "proj-10240_after_x.png", "proj-1024_after_x.svg", "ab-12_after_x.png"}
	for _, n := range stay {
		e.capture(n, at)
	}
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere.png"), filepath.Join(e.from, "proj-1024_after_link.png")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(e.from, "proj-1024_after_dir.png"), 0o755); err != nil {
		t.Fatal(err)
	}

	r := e.run("PROJ-1024", "--from", e.from, "PROJ-1024")
	if r.code != capturesExitOK || r.out != "PROJ-1024: 4 captures moved\n" || r.errOut != "" {
		t.Fatalf("%+v", r)
	}
	moved := []string{"PROJ-1024_live_flow.webm", "proj-1024_after_invoice.png", "proj-1024_before_invoice.png", "proj1024_after_old.jpg"}
	if got := names(t, e.qa); !slices.Equal(got, moved) {
		t.Errorf("the space's qa holds %q, want %q", got, moved)
	}
	if fi, err := os.Stat(filepath.Join(e.qa, "proj-1024_after_invoice.png")); err != nil || !fi.ModTime().Equal(at) ||
		readText(t, filepath.Join(e.qa, "proj-1024_after_invoice.png")) != "bytes of proj-1024_after_invoice.png" {
		t.Errorf("a capture moved: %v %v", fi, err)
	}
	want := append(slices.Clone(stay), "proj-1024_after_dir.png", "proj-1024_after_link.png")
	slices.Sort(want)
	if got := names(t, e.from); !slices.Equal(got, want) {
		t.Errorf("the folder holds %q, want %q", got, want)
	}
	if r := e.run("PROJ-1024", "--from="+e.from); r.code != capturesExitOK || r.out != "PROJ-1024: no captures in "+e.from+"\n" {
		t.Errorf("run again: %+v", r)
	}
}

// --dry-run lists what would move, and a clash it would skip, moving nothing and making no folder.
func TestCapturesCmdDryRun(t *testing.T) {
	e := newCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.capture("proj-1024_before_invoice.png", at)
	e.capture("proj-1024_after_invoice.png", at)
	r := e.run("--dry-run", "PROJ-1024", "--from", e.from)
	want := "PROJ-1024: 2 captures would move into " + e.qa + "\n  proj-1024_after_invoice.png\n  proj-1024_before_invoice.png\n"
	if r.code != capturesExitOK || r.out != want || r.errOut != "" {
		t.Errorf("%+v\nwant out %q", r, want)
	}
	if exists(filepath.Dir(e.qa)) || len(names(t, e.from)) != 2 {
		t.Error("a dry run moved a capture or made a folder")
	}

	writeFile(t, filepath.Join(e.qa, "proj-1024_after_invoice.png"), "taken again")
	r = e.run("PROJ-1024", "--from", e.from, "--dry-run")
	want = "PROJ-1024: 1 capture would move into " + e.qa + ", 1 skipped (exists)\n  proj-1024_after_invoice.png (exists)\n  proj-1024_before_invoice.png\n"
	if r.code != capturesExitOK || r.out != want {
		t.Errorf("with a clash: %+v\nwant out %q", r, want)
	}
}

// A capture whose name the space's qa holds already is skipped and reported, never replacing the one
// there, and stays where it was.
func TestCapturesCmdSkipsAClash(t *testing.T) {
	e := newCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.capture("proj-1024_before_invoice.png", at)
	clash := e.capture("proj-1024_after_invoice.png", at)
	writeFile(t, filepath.Join(e.qa, "proj-1024_after_invoice.png"), "taken again")
	r := e.run("PROJ-1024", "--from", e.from)
	if r.code != capturesExitOK || r.out != "PROJ-1024: 1 capture moved, 1 skipped (exists)\n" {
		t.Errorf("%+v", r)
	}
	if readText(t, filepath.Join(e.qa, "proj-1024_after_invoice.png")) != "taken again" || !exists(clash) {
		t.Error("the clash replaced the capture in the space's qa, or left the folder")
	}
	if !exists(filepath.Join(e.qa, "proj-1024_before_invoice.png")) {
		t.Error("the other capture did not move")
	}
}

// A capture that cannot move is said, and left where it was; the command exits 1.
func TestCapturesCmdFails(t *testing.T) {
	e := newCapturesEnv(t)
	src := e.capture("proj-1024_after_invoice.png", time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC))
	if err := os.MkdirAll(e.qa, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(e.qa, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(e.qa, 0o700) })
	r := e.run("PROJ-1024", "--from", e.from)
	if r.code != capturesExitFailed || r.out != "PROJ-1024: 0 captures moved, 1 failed\n" ||
		!strings.HasPrefix(r.errOut, "PROJ-1024: cannot move proj-1024_after_invoice.png: ") {
		t.Errorf("%+v", r)
	}
	if !exists(src) {
		t.Error("the capture left the folder")
	}
}

// --all moves the captures of every ledger ticket with a space, a line for each that has some; one
// without a space is left alone.
func TestCapturesCmdAll(t *testing.T) {
	e := newCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.capture("proj-1024_after_invoice.png", at)
	e.capture("ab-12_before_flyout.png", at)
	e.capture("ab-12_after_flyout.png", at)
	e.capture("proj-1036_after_x.png", at)
	r := e.run("--all", "--from", e.from)
	if r.code != capturesExitOK || r.out != "AB-12: 2 captures moved\nPROJ-1024: 1 capture moved\n" || r.errOut != "" {
		t.Errorf("%+v", r)
	}
	if got := names(t, e.from); !slices.Equal(got, []string{"proj-1036_after_x.png"}) {
		t.Errorf("the folder holds %q", got)
	}
	if r := e.run("--all", "--from", e.from); r.code != capturesExitOK || r.out != "no captures of a ticket with a workspace in "+e.from+"\n" {
		t.Errorf("nothing left: %+v", r)
	}
}

// A ticket without a space, a key of no ticket and a space whose docs folder is a link are refused, the
// other tickets' captures moving all the same; bad arguments and a folder that is not one are refused
// before anything moves.
func TestCapturesCmdRefuses(t *testing.T) {
	e := newCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.capture("proj-1024_after_invoice.png", at)
	e.capture("proj-1036_after_x.png", at)
	r := e.run("PROJ-1036", "proj-1024", "PROJ-1024", "--from", e.from)
	if r.code != capturesExitRefused || r.out != "PROJ-1024: 1 capture moved\n" ||
		r.errOut != "PROJ-1036: no workspace at "+filepath.Join(e.spaces, "PROJ-1036")+"\nproj-1024: not a ticket's key\n" {
		t.Errorf("%+v", r)
	}
	if !exists(filepath.Join(e.from, "proj-1036_after_x.png")) {
		t.Error("the capture of a ticket without a space moved")
	}

	linked := filepath.Join(e.spaces, "AB-12", e.cfg.spaceDocsFolder())
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere"), linked); err != nil {
		t.Fatal(err)
	}
	e.capture("ab-12_after_flyout.png", at)
	if r := e.run("AB-12", "--from", e.from); r.code != capturesExitRefused || r.errOut != "AB-12: "+linked+" is "+errNotOwnFolder.Error()+"\n" {
		t.Errorf("a docs folder that is a link: %+v", r)
	}

	file := filepath.Join(e.dir, "file.png")
	writeFile(t, file, "x")
	for _, c := range []struct {
		args []string
		says string
	}{
		{[]string{"PROJ-1024"}, "captures: name the folder to move them from: --from <folder>"},
		{[]string{"--from", e.from}, "captures: name the tickets, by their keys, or --all"},
		{[]string{"PROJ-1024", "--all", "--from", e.from}, "captures: name the tickets or --all, not both"},
		{[]string{"PROJ-1024", "--from"}, "captures: --from needs a folder"},
		{[]string{"PROJ-1024", "--frm", e.from}, "captures: unknown option --frm"},
		{[]string{"PROJ-1024", "--from", file}, "captures: " + file + " is not a folder"},
		{[]string{"PROJ-1024", "--from", filepath.Join(e.dir, "missing")}, "captures: " + filepath.Join(e.dir, "missing") + " is not a folder"},
	} {
		r := e.run(c.args...)
		if r.code != capturesExitRefused || r.out != "" || !strings.HasPrefix(r.errOut, c.says+"\n") {
			t.Errorf("%q: %+v, want it to say %q", c.args, r, c.says)
		}
	}
	if !exists(filepath.Join(e.from, "ab-12_after_flyout.png")) {
		t.Error("a refused run moved a capture")
	}
}

// The subcommands and the flags that read the config stop at a profile a start refuses: `workbench
// captures` moves nothing into the built-in docs folder, -print-config and -print-prompt print no
// built-in settings.
func TestSubcommandsStopAtABrokenProfile(t *testing.T) {
	e := newCapturesEnv(t)
	src := e.capture("proj-1024_after_invoice.png", time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC))
	data, err := os.ReadFile(e.cfg.profileFile)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, e.cfg.profileFile, strings.Replace(string(data), "{", `{"space_docs_folder": "notes",`, 1)+",")
	r := e.run("PROJ-1024", "--from", e.from)
	if r.code != capturesExitRefused || r.out != "" || !strings.Contains(r.errOut, "cannot read the config") || !strings.Contains(r.errOut, e.cfg.profileFile) {
		t.Errorf("captures: %+v", r)
	}
	if !exists(src) || exists(filepath.Join(e.spaces, "PROJ-1024", "ticket-docs", spaceCapturesFolder)) {
		t.Error("captures moved a capture with the profile left out")
	}
	var out bytes.Buffer
	if code := runPrintConfig(e.cfg.path, &out); code != 1 || out.Len() != 0 {
		t.Errorf("-print-config: %d %q", code, out.String())
	}
	if code := runPrintPrompt(e.cfg.path, "ticket", &out); code != 1 || out.Len() != 0 {
		t.Errorf("-print-prompt: %d %q", code, out.String())
	}
}

// --help prints the usage, reading no config.
func TestCapturesCmdHelp(t *testing.T) {
	for _, help := range []string{"--help", "-h"} {
		var out, errOut bytes.Buffer
		c := capturesCmd{getenv: func(string) string { return "" }, out: &out, errOut: &errOut}
		if code := c.run([]string{help}); code != capturesExitOK || out.String() != capturesCmdUsage+"\n" || errOut.String() != "" {
			t.Errorf("%s: %d %q %q", help, code, out.String(), errOut.String())
		}
	}
}
