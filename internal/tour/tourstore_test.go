//go:build darwin || linux

package tour

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// A ticket's space keeps its walkthroughs in its docs folder's walkthroughs: the record of the
// walkthrough of its changes, each walkthrough of code's, and its entries of the Walkthroughs list.
// Another workspace keeps them in the config dir: an ask space, a project of a ticket's name outside
// spaces_dir, a space that is a git work tree, and a space whose docs folder or walkthroughs is a
// link.
func TestWalkPlace(t *testing.T) {
	e := NewWalkStoreEnv(t)
	code := WalkTarget{Mode: WalkModeCode, Conversation: "c1", Answer: "a1"}
	inSpace := WalkPlace{Changes: filepath.Join(e.Walks, "changes.json"), Code: filepath.Join(e.Walks, "code"), Tours: filepath.Join(e.Walks, "tours"), Space: e.Space}
	if got, err := WalkPlaceOf(e.Cfg, "proj-1024", e.Space); err != nil || got != inSpace {
		t.Errorf("the space's place: %+v, %v", got, err)
	}
	if path, err := WalkMetaPath(e.Cfg, "proj-1024", e.Space, code); err != nil || path != filepath.Join(e.Walks, "code", "c1-a1.json") {
		t.Errorf("a walkthrough of code's record in the space: %q, %v", path, err)
	}

	gitSpace := filepath.Join(e.Spaces, "PROJ-1025")
	testkit.WriteFile(t, filepath.Join(gitSpace, ".git", "HEAD"), "ref: refs/heads/main\n")
	linked := filepath.Join(e.Spaces, "PROJ-1026")
	if err := os.MkdirAll(filepath.Join(linked, "web"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere"), filepath.Join(linked, e.Docs)); err != nil {
		t.Fatal(err)
	}
	linkedWalks := filepath.Join(e.Spaces, "PROJ-1027")
	if err := os.MkdirAll(filepath.Join(linkedWalks, e.Docs), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere"), filepath.Join(linkedWalks, e.Docs, "walkthroughs")); err != nil {
		t.Fatal(err)
	}
	for id, root := range map[string]string{"web": filepath.Join(e.dir, "web"), "pr-web-7": filepath.Join(e.Spaces, "pr-web-7"),
		"proj-1028": filepath.Join(e.dir, "PROJ-1028"), "proj-1025": gitSpace, "proj-1026": linked, "proj-1027": linkedWalks} {
		want := WalkPlace{Changes: filepath.Join(e.CfgWalks, id+".json"), Code: filepath.Join(e.CfgWalks, id), Tours: e.CfgTours}
		if got, err := WalkPlaceOf(e.Cfg, id, root); err != nil || got != want {
			t.Errorf("%s at %s: %+v, %v; want the config dir's", id, root, got, err)
		}
	}
	for _, id := range []string{"../x", ".auto", ""} {
		if _, err := WalkPlaceOf(e.Cfg, id, e.Space); err == nil {
			t.Errorf("project id %q has a place", id)
		}
	}
	if testkit.Exists(filepath.Join(e.Space, e.Docs)) {
		t.Error("finding the place made the space's docs folder")
	}
}

// The first time a ticket space's walkthroughs are read, what the config dir holds of them moves
// into its docs folder's walkthroughs and the config dir keeps nothing of them: the record of the
// walkthrough of its changes, each walkthrough of code's, and the project's entries of the
// Walkthroughs list. A record of another directory under the project's id, and another project's
// entry, stay. The move is logged once; run again, it moves nothing.
func TestWalkMoveIntoTheSpace(t *testing.T) {
	e := NewWalkStoreEnv(t)
	logs := testkit.CaptureSlog(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	code := WalkTarget{Mode: WalkModeCode, Conversation: "c1", Answer: "a1"}
	changes := WalkRecord(t, filepath.Join(e.CfgWalks, "proj-1024.json"), "proj-1024", e.Space, WalkTarget{}, at)
	WalkRecord(t, filepath.Join(e.CfgWalks, "proj-1024", "c1-a1.json"), "proj-1024", e.Space, code, at)
	other := filepath.Join(e.CfgWalks, "proj-1024", "c2-a2.json")
	WalkRecord(t, other, "proj-1024", filepath.Join(e.dir, "PROJ-1024"), WalkTarget{Mode: WalkModeCode, Conversation: "c2", Answer: "a2"}, at)
	WalkEntry(t, e.CfgTours, "20261021-093000-walk", "proj-1024", at)
	WalkEntry(t, e.CfgTours, "20261020-120000-older", "proj-1024", at.Add(-time.Hour))
	WalkEntry(t, e.CfgTours, "20261021-100000-web", "web", at)

	m, err := LoadWalkMeta(e.Cfg, "proj-1024", e.Space, WalkTarget{})
	if err != nil || m.Path != e.Space || m.Encoded != changes.Encoded {
		t.Fatalf("the record read: %+v, %v", m, err)
	}
	for _, f := range []string{"changes.json", "code/c1-a1.json", "tours/20261021-093000-walk.json", "tours/20261020-120000-older.json"} {
		if !testkit.Exists(filepath.Join(e.Walks, f)) {
			t.Errorf("%s is not in the space", f)
		}
	}
	for _, f := range []string{"walkthroughs/proj-1024.json", "walkthroughs/proj-1024/c1-a1.json", "tours/20261021-093000-walk.json", "tours/20261020-120000-older.json"} {
		if testkit.Exists(filepath.Join(e.dir, "cfg", f)) {
			t.Errorf("%s stayed in the config dir", f)
		}
	}
	if !testkit.Exists(other) || !testkit.Exists(filepath.Join(e.CfgTours, "20261021-100000-web.json")) {
		t.Error("a record of another directory, or another project's entry, moved")
	}
	if fi, err := os.Stat(filepath.Join(e.Walks, "changes.json")); err != nil || !fi.ModTime().Equal(at) {
		t.Errorf("the record moved: %v, %v; want its modification time kept", fi, err)
	}
	if m, err := LoadWalkMeta(e.Cfg, "proj-1024", e.Space, code); err != nil || m.Conversation != "c1" {
		t.Errorf("the walkthrough of code: %+v, %v", m, err)
	}
	if n := strings.Count(logs.String(), "moved the walkthroughs of a ticket's space into it"); n != 1 {
		t.Fatalf("the move logged %d times:\n%s", n, logs)
	}

	e.move()
	if n := strings.Count(logs.String(), "moved the walkthroughs"); n != 1 {
		t.Errorf("run again, the move logged %d times", n)
	}
	if testkit.Exists(filepath.Join(e.Walks, ".backups")) || !testkit.Exists(other) {
		t.Error("run again, the move set something aside or moved another directory's record")
	}
}

// A ticket's space that is gone, as `ticket clean` and Back to To Do remove one, keeps no walkthrough
// elsewhere: one saved or recorded once it is gone, as by a generation that ends meanwhile, is
// refused rather than written to the config dir, and a place found while the space was there makes
// no folder of it again.
func TestWalkOfASpaceGone(t *testing.T) {
	e := NewWalkStoreEnv(t)
	place, err := WalkPlaceOf(e.Cfg, "proj-1024", e.Space)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(e.Space); err != nil {
		t.Fatal(err)
	}
	if err := place.Mkdir(place.Tours); err == nil || testkit.Exists(e.Space) {
		t.Errorf("a place found before the space went: %v; the space made again: %v", err, testkit.Exists(e.Space))
	}
	tr := &Tour{Title: "Walk", Project: "proj-1024", Steps: []TourStep{{Title: "main", File: "main.go", Lines: "1"}}}
	if _, err := SaveTour(e.Cfg, e.Space, tr, EncodeTour(tr)); err == nil || !strings.Contains(err.Error(), "is gone") {
		t.Errorf("saving a walkthrough of the space gone: %v", err)
	}
	m := &WalkMeta{Project: "proj-1024", Path: e.Space, Tour: tr, Encoded: EncodeTour(tr), GeneratedAt: time.Now().UTC()}
	if err := SaveWalkMeta(e.Cfg, m); err == nil {
		t.Error("recorded a walkthrough of the space gone")
	}
	for _, d := range []string{e.CfgWalks, e.CfgTours} {
		if ents, _ := os.ReadDir(d); len(ents) != 0 {
			t.Errorf("the config dir's %s holds %v", filepath.Base(d), ents)
		}
	}
	if testkit.Exists(e.Space) || len(ListTours(e.Cfg)) != 0 {
		t.Errorf("the space made again: %v; the list: %+v", testkit.Exists(e.Space), ListTours(e.Cfg))
	}
}

// A record or an entry both places hold keeps the newer in the space, by when it was generated or
// created, else by its modification time, and the other is set aside in the space's .backups, beside
// what was set aside before, never deleted.
func TestWalkMoveKeepsTheNewer(t *testing.T) {
	e := NewWalkStoreEnv(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	code := WalkTarget{Mode: WalkModeCode, Conversation: "c1", Answer: "a1"}
	WalkRecord(t, filepath.Join(e.Walks, "changes.json"), "proj-1024", e.Space, WalkTarget{}, at)
	newer := WalkRecord(t, filepath.Join(e.CfgWalks, "proj-1024.json"), "proj-1024", e.Space, WalkTarget{}, at.Add(time.Hour))
	WalkRecord(t, filepath.Join(e.Walks, "code", "c1-a1.json"), "proj-1024", e.Space, code, at.Add(time.Hour))
	WalkRecord(t, filepath.Join(e.CfgWalks, "proj-1024", "c1-a1.json"), "proj-1024", e.Space, code, at)
	WalkEntry(t, filepath.Join(e.Walks, "tours"), "t1", "proj-1024", at)
	WalkEntry(t, e.CfgTours, "t1", "proj-1024", at)
	testkit.WriteStamped(t, filepath.Join(e.CfgTours, "t1.json"), testkit.ReadText(t, filepath.Join(e.CfgTours, "t1.json")), at.Add(-time.Minute))
	testkit.WriteFile(t, filepath.Join(e.Walks, ".backups", "tours", "t1.json"), "set aside before\n")

	e.move()
	if m := ReadRecord(t, filepath.Join(e.Walks, "changes.json")); !m.GeneratedAt.Equal(newer.GeneratedAt) {
		t.Errorf("the changes' record kept is of %v, want the config dir's newer one", m.GeneratedAt)
	}
	if m := ReadRecord(t, filepath.Join(e.Walks, ".backups", "changes.json")); !m.GeneratedAt.Equal(at) {
		t.Errorf("the space's older record set aside is of %v", m.GeneratedAt)
	}
	if m := ReadRecord(t, filepath.Join(e.Walks, "code", "c1-a1.json")); !m.GeneratedAt.Equal(at.Add(time.Hour)) {
		t.Errorf("the walkthrough of code kept is of %v, want the space's newer one", m.GeneratedAt)
	}
	if !testkit.Exists(filepath.Join(e.Walks, ".backups", "code", "c1-a1.json")) {
		t.Error("the config dir's older walkthrough of code was not set aside")
	}
	if got := testkit.ReadText(t, filepath.Join(e.Walks, ".backups", "tours", "t1.json")); got != "set aside before\n" {
		t.Errorf("what was set aside before became %q", got)
	}
	if !testkit.Exists(filepath.Join(e.Walks, ".backups", "tours", "t1-2.json")) || !testkit.Exists(filepath.Join(e.Walks, "tours", "t1.json")) {
		t.Error("the entry both held: the older not set aside beside the earlier one, or the newer gone")
	}
	for _, f := range []string{filepath.Join(e.CfgWalks, "proj-1024.json"), filepath.Join(e.CfgWalks, "proj-1024"), filepath.Join(e.CfgTours, "t1.json")} {
		if testkit.Exists(f) {
			t.Errorf("%s stayed in the config dir", f)
		}
	}
}

// MoveFile never replaces a file. Across file systems it copies, keeping the mode and the
// modification time, then removes the source; a source it cannot remove takes the copy back, so that
// the file stays in one place.
func TestMoveFile(t *testing.T) {
	dir := testkit.RealTempDir(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	src, dst := filepath.Join(dir, "from", "a.png"), filepath.Join(dir, "to", "a.png")
	testkit.WriteStamped(t, src, "png bytes", at)
	testkit.WriteFile(t, filepath.Join(dir, "to", "taken.png"), "there before")
	if err := fsx.MoveFile(src, filepath.Join(dir, "to", "taken.png")); !errors.Is(err, fs.ErrExist) || !testkit.Exists(src) {
		t.Fatalf("onto a file: %v; the source there: %v", err, testkit.Exists(src))
	}
	if got := testkit.ReadText(t, filepath.Join(dir, "to", "taken.png")); got != "there before" {
		t.Errorf("the file there became %q", got)
	}

	fsx.LinkFile = func(string, string) error { return &os.LinkError{Op: "link", Err: syscall.EXDEV} }
	t.Cleanup(func() { fsx.LinkFile = os.Link })
	if err := os.Chmod(src, 0o640); err != nil {
		t.Fatal(err)
	}
	if err := fsx.MoveFile(src, dst); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(dst)
	if err != nil || fi.Mode().Perm() != 0o640 || !fi.ModTime().Equal(at) || testkit.ReadText(t, dst) != "png bytes" || testkit.Exists(src) {
		t.Errorf("copied across file systems: %v %v; the source left: %v", fi, err, testkit.Exists(src))
	}

	stuck := filepath.Join(dir, "stuck")
	testkit.WriteStamped(t, filepath.Join(stuck, "b.png"), "b", at)
	if err := os.Chmod(stuck, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(stuck, 0o700) })
	if err := fsx.MoveFile(filepath.Join(stuck, "b.png"), filepath.Join(dir, "to", "b.png")); err == nil {
		t.Fatal("moved a file it could not remove")
	}
	if !testkit.Exists(filepath.Join(stuck, "b.png")) || testkit.Exists(filepath.Join(dir, "to", "b.png")) {
		t.Error("a source it could not remove: the file is not in one place")
	}
}
