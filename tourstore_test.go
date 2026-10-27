//go:build darwin || linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

// walkStoreEnv is a config dir and a spaces_dir holding ticket PROJ-1024's space, for where
// walkthroughs are kept, a ticket space's docs folder the example profile's.
type walkStoreEnv struct {
	t                         *testing.T
	dir, spaces, space, walks string // walks: the space's docs folder's walkthroughs
	docs                      string // a space's docs folder, as space_docs_folder names it
	cfgWalks, cfgTours        string // the config dir's walkthroughs and tours
	cfg                       *config
}

func newWalkStoreEnv(t *testing.T) *walkStoreEnv {
	t.Helper()
	dir := realTempDir(t)
	e := &walkStoreEnv{t: t, dir: dir, spaces: filepath.Join(dir, "ws"), space: filepath.Join(dir, "ws", "PROJ-1024"),
		cfgWalks: filepath.Join(dir, "cfg", "walkthroughs"), cfgTours: filepath.Join(dir, "cfg", "tours")}
	e.cfg = &config{path: filepath.Join(dir, "cfg", "config.json"), SpacesDir: e.spaces, SpaceDocsFolder: "ticket-docs"}
	e.docs = e.cfg.spaceDocsFolder()
	e.walks = filepath.Join(e.space, e.docs, spaceWalkFolder)
	if err := os.MkdirAll(filepath.Join(e.space, "web"), 0o755); err != nil {
		t.Fatal(err)
	}
	return e
}

// move moves into PROJ-1024's space what the config dir holds of its walkthroughs, as walkMoveOnce
// does the first time.
func (e *walkStoreEnv) move() {
	walkMove(e.cfg, walkSpace{"proj-1024", e.space, e.walks}, configWalkEntries(e.cfg)["proj-1024"])
}

// walkRecord writes to path the record of a walkthrough of project id at root, of target, generated
// and last written at.
func walkRecord(t *testing.T, path, id, root string, target walkTarget, at time.Time) walkMeta {
	t.Helper()
	tr := &tour{Title: "Walk of " + id, Project: id, Steps: []tourStep{{Title: "main", File: "main.go", Lines: "1"}}}
	m := walkMeta{Project: id, Path: root, TourID: "tour-" + id, Tour: tr, Encoded: encodeTour(tr), GeneratedAt: at.UTC(), Fingerprint: "f",
		SessionID: testSessionID, walkTarget: target}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	writeStamped(t, path, string(data), at)
	return m
}

// walkEntry writes to dir the Walkthroughs list's entry id of project, created and last written at.
func walkEntry(t *testing.T, dir, id, project string, at time.Time) savedTour {
	t.Helper()
	st := savedTour{ID: id, Title: "Tour " + id, Project: project, Steps: 1, Created: at.UTC(), Encoded: "enc-" + id}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	writeStamped(t, filepath.Join(dir, id+".json"), string(data), at)
	return st
}

// exists reports whether path is there, as lstat finds it.
func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

// readRecord reads the walkthrough record at path.
func readRecord(t *testing.T, path string) walkMeta {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var m walkMeta
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

// A ticket's space keeps its walkthroughs in its docs folder's walkthroughs: the record of the
// walkthrough of its changes, each walkthrough of code's, and its entries of the Walkthroughs list.
// Another workspace keeps them in the config dir: an ask space, a project of a ticket's name outside
// spaces_dir, a space that is a git work tree, and a space whose docs folder or walkthroughs is a
// link.
func TestWalkPlace(t *testing.T) {
	e := newWalkStoreEnv(t)
	code := walkTarget{Mode: walkModeCode, Conversation: "c1", Answer: "a1"}
	inSpace := walkPlace{changes: filepath.Join(e.walks, "changes.json"), code: filepath.Join(e.walks, "code"), tours: filepath.Join(e.walks, "tours"), space: e.space}
	if got, err := walkPlaceOf(e.cfg, "proj-1024", e.space); err != nil || got != inSpace {
		t.Errorf("the space's place: %+v, %v", got, err)
	}
	if path, err := walkMetaPath(e.cfg, "proj-1024", e.space, code); err != nil || path != filepath.Join(e.walks, "code", "c1-a1.json") {
		t.Errorf("a walkthrough of code's record in the space: %q, %v", path, err)
	}

	gitSpace := filepath.Join(e.spaces, "PROJ-1025")
	writeFile(t, filepath.Join(gitSpace, ".git", "HEAD"), "ref: refs/heads/main\n")
	linked := filepath.Join(e.spaces, "PROJ-1026")
	if err := os.MkdirAll(filepath.Join(linked, "web"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere"), filepath.Join(linked, e.docs)); err != nil {
		t.Fatal(err)
	}
	linkedWalks := filepath.Join(e.spaces, "PROJ-1027")
	if err := os.MkdirAll(filepath.Join(linkedWalks, e.docs), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(e.dir, "elsewhere"), filepath.Join(linkedWalks, e.docs, "walkthroughs")); err != nil {
		t.Fatal(err)
	}
	for id, root := range map[string]string{"web": filepath.Join(e.dir, "web"), "pr-web-7": filepath.Join(e.spaces, "pr-web-7"),
		"proj-1028": filepath.Join(e.dir, "PROJ-1028"), "proj-1025": gitSpace, "proj-1026": linked, "proj-1027": linkedWalks} {
		want := walkPlace{changes: filepath.Join(e.cfgWalks, id+".json"), code: filepath.Join(e.cfgWalks, id), tours: e.cfgTours}
		if got, err := walkPlaceOf(e.cfg, id, root); err != nil || got != want {
			t.Errorf("%s at %s: %+v, %v; want the config dir's", id, root, got, err)
		}
	}
	for _, id := range []string{"../x", ".auto", ""} {
		if _, err := walkPlaceOf(e.cfg, id, e.space); err == nil {
			t.Errorf("project id %q has a place", id)
		}
	}
	if exists(filepath.Join(e.space, e.docs)) {
		t.Error("finding the place made the space's docs folder")
	}
}

// The first time a ticket space's walkthroughs are read, what the config dir holds of them moves
// into its docs folder's walkthroughs and the config dir keeps nothing of them: the record of the
// walkthrough of its changes, each walkthrough of code's, and the project's entries of the
// Walkthroughs list. A record of another directory under the project's id, and another project's
// entry, stay. The move is logged once; run again, it moves nothing.
func TestWalkMoveIntoTheSpace(t *testing.T) {
	e := newWalkStoreEnv(t)
	logs := captureSlog(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	code := walkTarget{Mode: walkModeCode, Conversation: "c1", Answer: "a1"}
	changes := walkRecord(t, filepath.Join(e.cfgWalks, "proj-1024.json"), "proj-1024", e.space, walkTarget{}, at)
	walkRecord(t, filepath.Join(e.cfgWalks, "proj-1024", "c1-a1.json"), "proj-1024", e.space, code, at)
	other := filepath.Join(e.cfgWalks, "proj-1024", "c2-a2.json")
	walkRecord(t, other, "proj-1024", filepath.Join(e.dir, "PROJ-1024"), walkTarget{Mode: walkModeCode, Conversation: "c2", Answer: "a2"}, at)
	walkEntry(t, e.cfgTours, "20261021-093000-walk", "proj-1024", at)
	walkEntry(t, e.cfgTours, "20261020-120000-older", "proj-1024", at.Add(-time.Hour))
	walkEntry(t, e.cfgTours, "20261021-100000-web", "web", at)

	m, err := loadWalkMeta(e.cfg, "proj-1024", e.space, walkTarget{})
	if err != nil || m.Path != e.space || m.Encoded != changes.Encoded {
		t.Fatalf("the record read: %+v, %v", m, err)
	}
	for _, f := range []string{"changes.json", "code/c1-a1.json", "tours/20261021-093000-walk.json", "tours/20261020-120000-older.json"} {
		if !exists(filepath.Join(e.walks, f)) {
			t.Errorf("%s is not in the space", f)
		}
	}
	for _, f := range []string{"walkthroughs/proj-1024.json", "walkthroughs/proj-1024/c1-a1.json", "tours/20261021-093000-walk.json", "tours/20261020-120000-older.json"} {
		if exists(filepath.Join(e.dir, "cfg", f)) {
			t.Errorf("%s stayed in the config dir", f)
		}
	}
	if !exists(other) || !exists(filepath.Join(e.cfgTours, "20261021-100000-web.json")) {
		t.Error("a record of another directory, or another project's entry, moved")
	}
	if fi, err := os.Stat(filepath.Join(e.walks, "changes.json")); err != nil || !fi.ModTime().Equal(at) {
		t.Errorf("the record moved: %v, %v; want its modification time kept", fi, err)
	}
	if m, err := loadWalkMeta(e.cfg, "proj-1024", e.space, code); err != nil || m.Conversation != "c1" {
		t.Errorf("the walkthrough of code: %+v, %v", m, err)
	}
	if n := strings.Count(logs.String(), "moved the walkthroughs of a ticket's space into it"); n != 1 {
		t.Fatalf("the move logged %d times:\n%s", n, logs)
	}

	e.move()
	if n := strings.Count(logs.String(), "moved the walkthroughs"); n != 1 {
		t.Errorf("run again, the move logged %d times", n)
	}
	if exists(filepath.Join(e.walks, ".backups")) || !exists(other) {
		t.Error("run again, the move set something aside or moved another directory's record")
	}
}

// discover moves into each ticket space it adds what the config dir holds of its walkthroughs, so that
// `ticket clean`, removing a space whose walkthroughs nothing read since, takes them with it rather
// than leave them in the config dir and the list. Another workspace's stay.
func TestDiscoverMovesWalkthroughsIntoSpaces(t *testing.T) {
	e := newWalkStoreEnv(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	other, ask := filepath.Join(e.spaces, "PROJ-1025"), filepath.Join(e.spaces, "pr-web-7")
	for _, d := range []string{other, ask} {
		if err := os.MkdirAll(filepath.Join(d, "web"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	walkRecord(t, filepath.Join(e.cfgWalks, "proj-1024.json"), "proj-1024", e.space, walkTarget{}, at)
	walkEntry(t, e.cfgTours, "a-proj-1024", "proj-1024", at)
	walkEntry(t, e.cfgTours, "b-proj-1025", "proj-1025", at.Add(time.Minute))
	walkEntry(t, e.cfgTours, "c-web", "web", at.Add(2*time.Minute))
	walkEntry(t, e.cfgTours, "d-pr", "pr-web-7", at.Add(3*time.Minute))

	serverWith(e.cfg).discover()
	for _, f := range []string{filepath.Join(e.walks, "changes.json"), filepath.Join(e.walks, "tours", "a-proj-1024.json"),
		filepath.Join(other, e.docs, "walkthroughs", "tours", "b-proj-1025.json")} {
		if !exists(f) {
			t.Errorf("%s is not in its space", f)
		}
	}
	for _, id := range []string{"c-web", "d-pr"} {
		if !exists(filepath.Join(e.cfgTours, id+".json")) {
			t.Errorf("another workspace's %s moved", id)
		}
	}

	if err := os.RemoveAll(e.space); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, st := range listTours(e.cfg) {
		ids = append(ids, st.ID)
	}
	if !slices.Equal(ids, []string{"d-pr", "c-web", "b-proj-1025"}) {
		t.Errorf("the list once PROJ-1024's space is gone: %q", ids)
	}
	if exists(filepath.Join(e.cfgWalks, "proj-1024.json")) || exists(filepath.Join(e.cfgTours, "a-proj-1024.json")) {
		t.Error("the space gone, its walkthroughs stayed in the config dir")
	}
}

// A ticket's space that is gone, as `ticket clean` and Back to To Do remove one, keeps no walkthrough
// elsewhere: one saved or recorded once it is gone, as by a generation that ends meanwhile, is
// refused rather than written to the config dir, and a place found while the space was there makes
// no folder of it again.
func TestWalkOfASpaceGone(t *testing.T) {
	e := newWalkStoreEnv(t)
	place, err := walkPlaceOf(e.cfg, "proj-1024", e.space)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(e.space); err != nil {
		t.Fatal(err)
	}
	if err := place.mkdir(place.tours); err == nil || exists(e.space) {
		t.Errorf("a place found before the space went: %v; the space made again: %v", err, exists(e.space))
	}
	tr := &tour{Title: "Walk", Project: "proj-1024", Steps: []tourStep{{Title: "main", File: "main.go", Lines: "1"}}}
	if _, err := saveTour(e.cfg, e.space, tr, encodeTour(tr)); err == nil || !strings.Contains(err.Error(), "is gone") {
		t.Errorf("saving a walkthrough of the space gone: %v", err)
	}
	m := &walkMeta{Project: "proj-1024", Path: e.space, Tour: tr, Encoded: encodeTour(tr), GeneratedAt: time.Now().UTC()}
	if err := saveWalkMeta(e.cfg, m); err == nil {
		t.Error("recorded a walkthrough of the space gone")
	}
	for _, d := range []string{e.cfgWalks, e.cfgTours} {
		if ents, _ := os.ReadDir(d); len(ents) != 0 {
			t.Errorf("the config dir's %s holds %v", filepath.Base(d), ents)
		}
	}
	if exists(e.space) || len(listTours(e.cfg)) != 0 {
		t.Errorf("the space made again: %v; the list: %+v", exists(e.space), listTours(e.cfg))
	}
}

// A record or an entry both places hold keeps the newer in the space, by when it was generated or
// created, else by its modification time, and the other is set aside in the space's .backups, beside
// what was set aside before, never deleted.
func TestWalkMoveKeepsTheNewer(t *testing.T) {
	e := newWalkStoreEnv(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	code := walkTarget{Mode: walkModeCode, Conversation: "c1", Answer: "a1"}
	walkRecord(t, filepath.Join(e.walks, "changes.json"), "proj-1024", e.space, walkTarget{}, at)
	newer := walkRecord(t, filepath.Join(e.cfgWalks, "proj-1024.json"), "proj-1024", e.space, walkTarget{}, at.Add(time.Hour))
	walkRecord(t, filepath.Join(e.walks, "code", "c1-a1.json"), "proj-1024", e.space, code, at.Add(time.Hour))
	walkRecord(t, filepath.Join(e.cfgWalks, "proj-1024", "c1-a1.json"), "proj-1024", e.space, code, at)
	walkEntry(t, filepath.Join(e.walks, "tours"), "t1", "proj-1024", at)
	walkEntry(t, e.cfgTours, "t1", "proj-1024", at)
	writeStamped(t, filepath.Join(e.cfgTours, "t1.json"), readText(t, filepath.Join(e.cfgTours, "t1.json")), at.Add(-time.Minute))
	writeFile(t, filepath.Join(e.walks, ".backups", "tours", "t1.json"), "set aside before\n")

	e.move()
	if m := readRecord(t, filepath.Join(e.walks, "changes.json")); !m.GeneratedAt.Equal(newer.GeneratedAt) {
		t.Errorf("the changes' record kept is of %v, want the config dir's newer one", m.GeneratedAt)
	}
	if m := readRecord(t, filepath.Join(e.walks, ".backups", "changes.json")); !m.GeneratedAt.Equal(at) {
		t.Errorf("the space's older record set aside is of %v", m.GeneratedAt)
	}
	if m := readRecord(t, filepath.Join(e.walks, "code", "c1-a1.json")); !m.GeneratedAt.Equal(at.Add(time.Hour)) {
		t.Errorf("the walkthrough of code kept is of %v, want the space's newer one", m.GeneratedAt)
	}
	if !exists(filepath.Join(e.walks, ".backups", "code", "c1-a1.json")) {
		t.Error("the config dir's older walkthrough of code was not set aside")
	}
	if got := readText(t, filepath.Join(e.walks, ".backups", "tours", "t1.json")); got != "set aside before\n" {
		t.Errorf("what was set aside before became %q", got)
	}
	if !exists(filepath.Join(e.walks, ".backups", "tours", "t1-2.json")) || !exists(filepath.Join(e.walks, "tours", "t1.json")) {
		t.Error("the entry both held: the older not set aside beside the earlier one, or the newer gone")
	}
	for _, f := range []string{filepath.Join(e.cfgWalks, "proj-1024.json"), filepath.Join(e.cfgWalks, "proj-1024"), filepath.Join(e.cfgTours, "t1.json")} {
		if exists(f) {
			t.Errorf("%s stayed in the config dir", f)
		}
	}
}

// moveFile never replaces a file. Across file systems it copies, keeping the mode and the
// modification time, then removes the source; a source it cannot remove takes the copy back, so that
// the file stays in one place.
func TestMoveFile(t *testing.T) {
	dir := realTempDir(t)
	at := time.Date(2026, 10, 20, 19, 45, 11, 0, time.UTC)
	src, dst := filepath.Join(dir, "from", "a.png"), filepath.Join(dir, "to", "a.png")
	writeStamped(t, src, "png bytes", at)
	writeFile(t, filepath.Join(dir, "to", "taken.png"), "there before")
	if err := moveFile(src, filepath.Join(dir, "to", "taken.png")); !errors.Is(err, fs.ErrExist) || !exists(src) {
		t.Fatalf("onto a file: %v; the source there: %v", err, exists(src))
	}
	if got := readText(t, filepath.Join(dir, "to", "taken.png")); got != "there before" {
		t.Errorf("the file there became %q", got)
	}

	linkFile = func(string, string) error { return &os.LinkError{Op: "link", Err: syscall.EXDEV} }
	t.Cleanup(func() { linkFile = os.Link })
	if err := os.Chmod(src, 0o640); err != nil {
		t.Fatal(err)
	}
	if err := moveFile(src, dst); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(dst)
	if err != nil || fi.Mode().Perm() != 0o640 || !fi.ModTime().Equal(at) || readText(t, dst) != "png bytes" || exists(src) {
		t.Errorf("copied across file systems: %v %v; the source left: %v", fi, err, exists(src))
	}

	stuck := filepath.Join(dir, "stuck")
	writeStamped(t, filepath.Join(stuck, "b.png"), "b", at)
	if err := os.Chmod(stuck, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(stuck, 0o700) })
	if err := moveFile(filepath.Join(stuck, "b.png"), filepath.Join(dir, "to", "b.png")); err == nil {
		t.Fatal("moved a file it could not remove")
	}
	if !exists(filepath.Join(stuck, "b.png")) || exists(filepath.Join(dir, "to", "b.png")) {
		t.Error("a source it could not remove: the file is not in one place")
	}
}

// The Walkthroughs list holds the config dir's entries and each ticket space's, newest first, an entry
// both hold once; a space gone takes its entries with it. Deleting an entry removes it where it is.
func TestListToursOfSpaces(t *testing.T) {
	e := newWalkStoreEnv(t)
	at := time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC)
	other := filepath.Join(e.spaces, "nt-wiki-tidy")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	walkEntry(t, e.cfgTours, "a-web", "web", at)
	walkEntry(t, filepath.Join(e.walks, "tours"), "b-proj", "proj-1024", at.Add(time.Minute))
	walkEntry(t, filepath.Join(e.walks, "tours"), "c-both", "proj-1024", at.Add(2*time.Minute))
	walkEntry(t, e.cfgTours, "c-both", "proj-1024", at.Add(2*time.Minute))
	walkEntry(t, filepath.Join(other, e.docs, "walkthroughs", "tours"), "d-wiki", "nt-wiki-tidy", at.Add(3*time.Minute))
	walkEntry(t, filepath.Join(e.spaces, "pr-web-7", e.docs, "walkthroughs", "tours"), "e-pr", "pr-web-7", at.Add(4*time.Minute))
	ids := func() []string {
		var out []string
		for _, st := range listTours(e.cfg) {
			out = append(out, st.ID)
		}
		return out
	}
	if got := ids(); !slices.Equal(got, []string{"d-wiki", "c-both", "b-proj", "a-web"}) {
		t.Errorf("the list: %q", got)
	}

	s := serverWith(e.cfg)
	del := func(id string) int {
		return call(t, http.HandlerFunc(s.handleDeleteTour), "DELETE", "/api/tours?id="+id, nil).Code
	}
	if code := del("c-both"); code != http.StatusOK || exists(filepath.Join(e.walks, "tours", "c-both.json")) || exists(filepath.Join(e.cfgTours, "c-both.json")) {
		t.Errorf("deleting an entry both held: %d", code)
	}
	if code := del("b-proj"); code != http.StatusOK || exists(filepath.Join(e.walks, "tours", "b-proj.json")) {
		t.Errorf("deleting a space's entry: %d", code)
	}
	if code := del("b-proj"); code != http.StatusNotFound {
		t.Errorf("deleting it again: %d", code)
	}
	if err := os.RemoveAll(other); err != nil {
		t.Fatal(err)
	}
	if got := ids(); !slices.Equal(got, []string{"a-web"}) {
		t.Errorf("once the space is gone: %q", got)
	}
}

// A ticket's walkthrough is kept in its space alone, its record and its entry of the Walkthroughs
// list, so that removing the space's docs folder, as `ticket clean` removes the space, takes it away.
func TestTicketWalkthroughGoesWithItsSpace(t *testing.T) {
	e := newTicketWalkEnv(t)
	p := e.project("WT-1")
	run, err := walkRequest{}.run()
	if err != nil {
		t.Fatal(err)
	}
	j, _ := e.wt.start(p, walkGenerate, walkTarget{}, func(ctx context.Context, j *walkJob) walkEvent { return e.wt.generate(ctx, j, p, run, nil) })
	if done := waitJob(t, j); done.OK == nil || !*done.OK {
		t.Fatalf("the generation: %+v", done)
	}
	walks := filepath.Join(e.spaces, "WT-1", e.cfg.spaceDocsFolder(), "walkthroughs")
	if m := readRecord(t, filepath.Join(walks, "changes.json")); m.Path != p.cfg.Path || m.Tour == nil {
		t.Errorf("the record in the space: %+v", m)
	}
	entries, _ := filepath.Glob(filepath.Join(walks, "tours", "*.json"))
	if len(entries) != 1 {
		t.Errorf("the space's entries of the list: %q", entries)
	}
	for _, d := range []string{"walkthroughs", "tours"} {
		if ents, _ := os.ReadDir(filepath.Join(e.dir, "cfg", d)); len(ents) != 0 {
			t.Errorf("the config dir's %s holds %v", d, ents)
		}
	}
	if tours := listTours(e.cfg); len(tours) != 1 || tours[0].Project != p.cfg.ID {
		t.Errorf("the list: %+v", tours)
	}
	if cur := e.current(e.wt, "WT-1"); cur == nil || cur.Stale {
		t.Fatalf("current: %+v", cur)
	}

	if err := os.RemoveAll(filepath.Join(e.spaces, "WT-1", e.cfg.spaceDocsFolder())); err != nil {
		t.Fatal(err)
	}
	if cur := e.current(e.wt, "WT-1"); cur != nil {
		t.Errorf("current once the docs folder is gone: %+v", cur)
	}
	if tours := listTours(e.cfg); len(tours) != 0 {
		t.Errorf("the list once the docs folder is gone: %+v", tours)
	}
}
