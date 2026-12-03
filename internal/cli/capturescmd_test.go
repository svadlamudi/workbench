//go:build darwin || linux

package cli

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/testkit"
)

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
	e := NewCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	for _, n := range []string{"proj-1024_before_invoice.png", "proj-1024_after_invoice.png", "PROJ-1024_live_flow.webm", "proj1024_after_old.jpg"} {
		e.Capture(n, at)
	}
	stay := []string{"proj-1024_notes.txt", "proj-10240_after_x.png", "proj-1024_after_x.svg", "ab-12_after_x.png"}
	for _, n := range stay {
		e.Capture(n, at)
	}
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere.png"), filepath.Join(e.From, "proj-1024_after_link.png")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(e.From, "proj-1024_after_dir.png"), 0o755); err != nil {
		t.Fatal(err)
	}

	r := e.Run("PROJ-1024", "--from", e.From, "PROJ-1024")
	if r.Code != capturesExitOK || r.Out != "PROJ-1024: 4 captures moved\n" || r.ErrOut != "" {
		t.Fatalf("%+v", r)
	}
	moved := []string{"PROJ-1024_live_flow.webm", "proj-1024_after_invoice.png", "proj-1024_before_invoice.png", "proj1024_after_old.jpg"}
	if got := names(t, e.qa); !slices.Equal(got, moved) {
		t.Errorf("the space's qa holds %q, want %q", got, moved)
	}
	if fi, err := os.Stat(filepath.Join(e.qa, "proj-1024_after_invoice.png")); err != nil || !fi.ModTime().Equal(at) ||
		testkit.ReadText(t, filepath.Join(e.qa, "proj-1024_after_invoice.png")) != "bytes of proj-1024_after_invoice.png" {
		t.Errorf("a capture moved: %v %v", fi, err)
	}
	want := append(slices.Clone(stay), "proj-1024_after_dir.png", "proj-1024_after_link.png")
	slices.Sort(want)
	if got := names(t, e.From); !slices.Equal(got, want) {
		t.Errorf("the folder holds %q, want %q", got, want)
	}
	if r := e.Run("PROJ-1024", "--from="+e.From); r.Code != capturesExitOK || r.Out != "PROJ-1024: no captures in "+e.From+"\n" {
		t.Errorf("run again: %+v", r)
	}
}

// --dry-run lists what would move, and a clash it would skip, moving nothing and making no folder.
func TestCapturesCmdDryRun(t *testing.T) {
	e := NewCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.Capture("proj-1024_before_invoice.png", at)
	e.Capture("proj-1024_after_invoice.png", at)
	r := e.Run("--dry-run", "PROJ-1024", "--from", e.From)
	want := "PROJ-1024: 2 captures would move into " + e.qa + "\n  proj-1024_after_invoice.png\n  proj-1024_before_invoice.png\n"
	if r.Code != capturesExitOK || r.Out != want || r.ErrOut != "" {
		t.Errorf("%+v\nwant out %q", r, want)
	}
	if testkit.Exists(filepath.Dir(e.qa)) || len(names(t, e.From)) != 2 {
		t.Error("a dry run moved a capture or made a folder")
	}

	testkit.WriteFile(t, filepath.Join(e.qa, "proj-1024_after_invoice.png"), "taken again")
	r = e.Run("PROJ-1024", "--from", e.From, "--dry-run")
	want = "PROJ-1024: 1 capture would move into " + e.qa + ", 1 skipped (exists)\n  proj-1024_after_invoice.png (exists)\n  proj-1024_before_invoice.png\n"
	if r.Code != capturesExitOK || r.Out != want {
		t.Errorf("with a clash: %+v\nwant out %q", r, want)
	}
}

// A capture whose name the space's qa holds already is skipped and reported, never replacing the one
// there, and stays where it was.
func TestCapturesCmdSkipsAClash(t *testing.T) {
	e := NewCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.Capture("proj-1024_before_invoice.png", at)
	clash := e.Capture("proj-1024_after_invoice.png", at)
	testkit.WriteFile(t, filepath.Join(e.qa, "proj-1024_after_invoice.png"), "taken again")
	r := e.Run("PROJ-1024", "--from", e.From)
	if r.Code != capturesExitOK || r.Out != "PROJ-1024: 1 capture moved, 1 skipped (exists)\n" {
		t.Errorf("%+v", r)
	}
	if testkit.ReadText(t, filepath.Join(e.qa, "proj-1024_after_invoice.png")) != "taken again" || !testkit.Exists(clash) {
		t.Error("the clash replaced the capture in the space's qa, or left the folder")
	}
	if !testkit.Exists(filepath.Join(e.qa, "proj-1024_before_invoice.png")) {
		t.Error("the other capture did not move")
	}
}

// A capture that cannot move is said, and left where it was; the command exits 1.
func TestCapturesCmdFails(t *testing.T) {
	e := NewCapturesEnv(t)
	src := e.Capture("proj-1024_after_invoice.png", time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC))
	if err := os.MkdirAll(e.qa, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(e.qa, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(e.qa, 0o700) })
	r := e.Run("PROJ-1024", "--from", e.From)
	if r.Code != capturesExitFailed || r.Out != "PROJ-1024: 0 captures moved, 1 failed\n" ||
		!strings.HasPrefix(r.ErrOut, "PROJ-1024: cannot move proj-1024_after_invoice.png: ") {
		t.Errorf("%+v", r)
	}
	if !testkit.Exists(src) {
		t.Error("the capture left the folder")
	}
}

// --all moves the captures of every ledger ticket with a space, a line for each that has some; one
// without a space is left alone.
func TestCapturesCmdAll(t *testing.T) {
	e := NewCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.Capture("proj-1024_after_invoice.png", at)
	e.Capture("ab-12_before_flyout.png", at)
	e.Capture("ab-12_after_flyout.png", at)
	e.Capture("proj-1036_after_x.png", at)
	r := e.Run("--all", "--from", e.From)
	if r.Code != capturesExitOK || r.Out != "AB-12: 2 captures moved\nPROJ-1024: 1 capture moved\n" || r.ErrOut != "" {
		t.Errorf("%+v", r)
	}
	if got := names(t, e.From); !slices.Equal(got, []string{"proj-1036_after_x.png"}) {
		t.Errorf("the folder holds %q", got)
	}
	if r := e.Run("--all", "--from", e.From); r.Code != capturesExitOK || r.Out != "no captures of a ticket with a workspace in "+e.From+"\n" {
		t.Errorf("nothing left: %+v", r)
	}
}

// A ticket without a space, a key of no ticket and a space whose docs folder is a link are refused, the
// other tickets' captures moving all the same; bad arguments and a folder that is not one are refused
// before anything moves.
func TestCapturesCmdRefuses(t *testing.T) {
	e := NewCapturesEnv(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	e.Capture("proj-1024_after_invoice.png", at)
	e.Capture("proj-1036_after_x.png", at)
	r := e.Run("PROJ-1036", "proj-1024", "PROJ-1024", "--from", e.From)
	if r.Code != CapturesExitRefused || r.Out != "PROJ-1024: 1 capture moved\n" ||
		r.ErrOut != "PROJ-1036: no workspace at "+filepath.Join(e.Spaces, "PROJ-1036")+"\nproj-1024: not a ticket's key\n" {
		t.Errorf("%+v", r)
	}
	if !testkit.Exists(filepath.Join(e.From, "proj-1036_after_x.png")) {
		t.Error("the capture of a ticket without a space moved")
	}

	linked := filepath.Join(e.Spaces, "AB-12", e.Cfg.EffectiveSpaceDocsFolder())
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere"), linked); err != nil {
		t.Fatal(err)
	}
	e.Capture("ab-12_after_flyout.png", at)
	if r := e.Run("AB-12", "--from", e.From); r.Code != CapturesExitRefused || r.ErrOut != "AB-12: "+linked+" is "+spaces.ErrNotOwnFolder.Error()+"\n" {
		t.Errorf("a docs folder that is a link: %+v", r)
	}

	file := filepath.Join(e.dir, "file.png")
	testkit.WriteFile(t, file, "x")
	for _, c := range []struct {
		args []string
		says string
	}{
		{[]string{"PROJ-1024"}, "captures: name the folder to move them from: --from <folder>"},
		{[]string{"--from", e.From}, "captures: name the tickets, by their keys, or --all"},
		{[]string{"PROJ-1024", "--all", "--from", e.From}, "captures: name the tickets or --all, not both"},
		{[]string{"PROJ-1024", "--from"}, "captures: --from needs a folder"},
		{[]string{"PROJ-1024", "--frm", e.From}, "captures: unknown option --frm"},
		{[]string{"PROJ-1024", "--from", file}, "captures: " + file + " is not a folder"},
		{[]string{"PROJ-1024", "--from", filepath.Join(e.dir, "missing")}, "captures: " + filepath.Join(e.dir, "missing") + " is not a folder"},
	} {
		r := e.Run(c.args...)
		if r.Code != CapturesExitRefused || r.Out != "" || !strings.HasPrefix(r.ErrOut, c.says+"\n") {
			t.Errorf("%q: %+v, want it to say %q", c.args, r, c.says)
		}
	}
	if !testkit.Exists(filepath.Join(e.From, "ab-12_after_flyout.png")) {
		t.Error("a refused run moved a capture")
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
