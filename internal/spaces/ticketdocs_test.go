//go:build darwin || linux

package spaces

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// docsEnv is a config of scratch folders: spaces_dir, docs_dir and artifact_dirs (captures), and the
// spaces' docs folder, ticket-docs.
type docsEnv struct {
	cfg                       *configpkg.Config
	spaces, docsDir, captures string
}

func newDocsEnv(t *testing.T) docsEnv {
	t.Helper()
	root := testkit.RealTempDir(t)
	e := docsEnv{spaces: filepath.Join(root, "ws"), docsDir: filepath.Join(root, "docs"), captures: filepath.Join(root, "captures")}
	for _, dir := range []string{e.spaces, e.docsDir, e.captures} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.cfg = &configpkg.Config{SpacesDir: e.spaces, DocsDir: e.docsDir, ArtifactDirs: []string{e.captures}, SpaceDocsFolder: "ticket-docs"}
	return e
}

// space makes key's space with a worktree in it, and its docs folder when docs.
func (e docsEnv) space(t *testing.T, key string, docs bool) string {
	t.Helper()
	space := filepath.Join(e.spaces, key)
	testkit.WriteFile(t, filepath.Join(space, "web", "README"), "a worktree\n")
	if docs {
		if err := os.Mkdir(filepath.Join(space, e.cfg.EffectiveSpaceDocsFolder()), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return space
}

// A ticket's docs are read from its space's docs folder (space_docs_folder), then docs_dir, and its
// captures from the docs folder's qa, then artifact_dirs, while the space and those folders are its
// own: no link, no git work tree at the space's root, no ask or task space; a ticket without a space
// reads docs_dir and artifact_dirs alone.
func TestTicketDocFolders(t *testing.T) {
	e := newDocsEnv(t)
	folder := e.cfg.EffectiveSpaceDocsFolder()
	type folders struct {
		space, docs, captures, refused string
		docDirs, captureDirs           []string
	}
	of := func(key string) folders {
		var f folders
		f.space, f.docs, f.docDirs = TicketSpace(e.cfg, key), SpaceDocsDir(e.cfg, key), TicketDocDirs(e.cfg, key)
		f.captures, f.refused = SpaceCapturesDir(e.cfg, key)
		dirs, space, refused := CaptureDirs(e.cfg, key)
		if space != "" && space != f.captures || refused != f.refused {
			t.Errorf("%s: captureDirs names %q, refused %q; spaceCapturesDir %q, %q", key, space, refused, f.captures, f.refused)
		}
		f.captureDirs = dirs
		return f
	}
	alone := folders{docDirs: []string{e.docsDir}, captureDirs: []string{e.captures}}
	same := func(key string, got, want folders) {
		t.Helper()
		if got.space != want.space || got.docs != want.docs || got.captures != want.captures || got.refused != want.refused ||
			!slices.Equal(got.docDirs, want.docDirs) || !slices.Equal(got.captureDirs, want.captureDirs) {
			t.Errorf("%s:\n got %+v\nwant %+v", key, got, want)
		}
	}

	same("no space", of("PROJ-1"), alone)

	fresh := e.space(t, "PROJ-2", false)
	qa := filepath.Join(fresh, folder, configpkg.SpaceCapturesFolder)
	same("a space with no docs yet", of("PROJ-2"), folders{space: fresh, captures: qa, docDirs: []string{e.docsDir}, captureDirs: []string{qa, e.captures}})

	space := e.space(t, "nt-fix-login", true)
	docs, qa := filepath.Join(space, folder), filepath.Join(space, folder, configpkg.SpaceCapturesFolder)
	same("a space with docs", of("nt-fix-login"), folders{space: space, docs: docs, captures: qa, docDirs: []string{docs, e.docsDir}, captureDirs: []string{qa, e.captures}})

	linked := e.space(t, "PROJ-3", false)
	testkit.Symlink(t, e.docsDir, filepath.Join(linked, folder))
	same("a docs folder that is a link", of("PROJ-3"), folders{space: linked, captures: filepath.Join(linked, folder, configpkg.SpaceCapturesFolder),
		refused: filepath.Join(linked, folder), docDirs: []string{e.docsDir}, captureDirs: []string{e.captures}})

	links := e.space(t, "PROJ-4", true)
	testkit.Symlink(t, e.captures, filepath.Join(links, folder, configpkg.SpaceCapturesFolder))
	same("a qa that is a link", of("PROJ-4"), folders{space: links, docs: filepath.Join(links, folder),
		captures: filepath.Join(links, folder, configpkg.SpaceCapturesFolder), refused: filepath.Join(links, folder, configpkg.SpaceCapturesFolder),
		docDirs: []string{filepath.Join(links, folder), e.docsDir}, captureDirs: []string{e.captures}})

	testkit.Symlink(t, space, filepath.Join(e.spaces, "PROJ-5"))
	same("a space that is a link", of("PROJ-5"), alone)

	repo := e.space(t, "PROJ-6", true)
	testkit.WriteFile(t, filepath.Join(repo, ".git"), "gitdir: elsewhere\n")
	same("a space that is a git work tree", of("PROJ-6"), alone)

	for _, name := range []string{"main", "pr-web-12", "task-tidy-up", "nt-1"} {
		e.space(t, name, true)
		same("the space "+name+", no ticket's", of(name), alone)
	}
	for _, key := range []string{"", ".", "..", "../ws/PROJ-2", "PROJ-2/web"} {
		same("key "+key, of(key), alone)
	}

	e.cfg.DocsDir = docs
	if got := TicketDocDirs(e.cfg, "nt-fix-login"); !slices.Equal(got, []string{docs}) {
		t.Errorf("docs_dir in the space: %q", got)
	}
}

// A name in several docs folders is the first folder's; folders, links and missing folders hold
// nothing, and hide nothing.
func TestDocEntries(t *testing.T) {
	e := newDocsEnv(t)
	docs := filepath.Join(e.space(t, "PROJ-1", true), e.cfg.EffectiveSpaceDocsFolder())
	testkit.WriteFile(t, filepath.Join(docs, "PROJ-1-review.md"), "the space's\n")
	testkit.WriteFile(t, filepath.Join(e.docsDir, "PROJ-1-review.md"), "docs_dir's\n")
	testkit.WriteFile(t, filepath.Join(e.docsDir, "PROJ-1-old-plan.md"), "docs_dir's only\n")
	if err := os.Mkdir(filepath.Join(docs, "PROJ-1-export-plan.md"), 0o755); err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.docsDir, "PROJ-1-export-plan.md"), "behind a folder of its name\n")
	testkit.Symlink(t, filepath.Join(e.docsDir, "PROJ-1-old-plan.md"), filepath.Join(docs, "PROJ-1-link.md"))

	var got []string
	for _, d := range DocEntries([]string{docs, filepath.Join(e.spaces, "missing"), e.docsDir}) {
		got = append(got, strings.TrimPrefix(d.Path(), filepath.Dir(e.spaces)+"/"))
	}
	want := []string{"ws/PROJ-1/ticket-docs/PROJ-1-review.md", "docs/PROJ-1-export-plan.md", "docs/PROJ-1-old-plan.md"}
	if !slices.Equal(got, want) {
		t.Errorf("entries %q, want %q", got, want)
	}
	for name, want := range map[string]string{"PROJ-1-review.md": filepath.Join(docs, "PROJ-1-review.md"),
		"PROJ-1-old-plan.md": filepath.Join(e.docsDir, "PROJ-1-old-plan.md"), "PROJ-1-link.md": "", "PROJ-1-gone.md": ""} {
		if got := FindTicketDoc(e.cfg, "PROJ-1", name); got != want {
			t.Errorf("findTicketDoc(%s) = %q, want %q", name, got, want)
		}
	}
}

// A new doc goes to its ticket's space, its docs folder made there as needed, but never a space itself;
// a ticket without one, or whose docs folder is a link or a file, writes to docs_dir, made unless it is
// there: the built-in one with its parents, one the settings name only in a folder that is there.
func TestNewDocsDir(t *testing.T) {
	e := newDocsEnv(t)
	folder := e.cfg.EffectiveSpaceDocsFolder()
	space := e.space(t, "PROJ-1", false)
	if dir, err := NewDocsDir(e.cfg, "PROJ-1"); err != nil || dir != filepath.Join(space, folder) || !OwnDir(dir) {
		t.Errorf("a space without a docs folder: %q, %v", dir, err)
	}
	if dir, err := NewDocsDir(e.cfg, "PROJ-1"); err != nil || dir != filepath.Join(space, folder) {
		t.Errorf("again: %q, %v", dir, err)
	}
	if dir, err := NewDocsDir(e.cfg, "PROJ-2"); err != nil || dir != e.docsDir {
		t.Errorf("no space: %q, %v", dir, err)
	}
	if _, err := os.Lstat(filepath.Join(e.spaces, "PROJ-2")); !os.IsNotExist(err) {
		t.Errorf("a space was made: %v", err)
	}
	testkit.Symlink(t, e.captures, filepath.Join(e.space(t, "PROJ-3", false), folder))
	testkit.WriteFile(t, filepath.Join(e.space(t, "PROJ-4", false), folder), "a file\n")
	for _, key := range []string{"PROJ-3", "PROJ-4", "main"} {
		if dir, err := NewDocsDir(e.cfg, key); err != nil || dir != e.docsDir {
			t.Errorf("%s: %q, %v", key, dir, err)
		}
	}
	if ents, _ := os.ReadDir(e.captures); len(ents) != 0 {
		t.Errorf("something was made through the link: %v", ents)
	}

	e.cfg.DocsDir = filepath.Join(e.spaces, "docs")
	if dir, err := NewDocsDir(e.cfg, "PROJ-2"); err != nil || dir != e.cfg.DocsDir || !OwnDir(dir) {
		t.Errorf("without docs_dir: %q, %v", dir, err)
	}
	e.cfg.DocsDir = filepath.Join(e.spaces, "missing", "docs")
	if _, err := NewDocsDir(e.cfg, "PROJ-2"); err == nil || !strings.HasPrefix(err.Error(), "cannot make docs_dir "+e.cfg.DocsDir+": ") {
		t.Errorf("a docs_dir in a folder that is not there: %v", err)
	}
	if _, err := os.Stat(filepath.Join(e.spaces, "missing")); !os.IsNotExist(err) {
		t.Errorf("the folder of docs_dir was made: %v", err)
	}
	t.Setenv("XDG_DATA_HOME", filepath.Join(e.spaces, "data"))
	e.cfg.DocsDir = ""
	if dir, err := NewDocsDir(e.cfg, "PROJ-2"); err != nil || dir != filepath.Join(e.spaces, "data", "workbench", "docs") || !OwnDir(dir) {
		t.Errorf("the built-in docs_dir: %q, %v", dir, err)
	}
	e.cfg.DocsDir = filepath.Join(e.spaces, "notes")
	testkit.WriteFile(t, e.cfg.DocsDir, "a file\n")
	if _, err := NewDocsDir(e.cfg, "PROJ-2"); err == nil || !strings.HasPrefix(err.Error(), "cannot make docs_dir "+e.cfg.DocsDir+": ") {
		t.Errorf("a file in docs_dir's place: %v", err)
	}
	if dir, err := NewDocsDir(e.cfg, "PROJ-1"); err != nil || dir != filepath.Join(space, folder) {
		t.Errorf("a space without docs_dir: %q, %v", dir, err)
	}
}
