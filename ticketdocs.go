//go:build darwin || linux

package main

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
)

// A ticket's docs live in its space, beside its worktrees: its plans, QA reports, hand-off and review
// rounds' feedback and approval files in its docs folder, <spaces_dir>/<KEY>/<space_docs_folder>, its
// QA captures in the folder's qa, where the ticket's session saves them, the annotated copies and
// stills of the review's comments on them in the folder's attachments (attachments.go), and its
// walkthroughs in the folder's walkthroughs (tourstore.go), so that `ticket clean` removes them with
// the space. A ticket without a space, or one started before its docs moved there, keeps them in
// docs_dir and its captures in artifact_dirs, /tmp unless set. A no-ticket item's brief stays in
// docs_dir (local.go), as it outlives the space. Workbench reads both, the space's first: a doc of the
// same name in both shows once, as the space has it, and a capture of the space hides one of the same
// name in artifact_dirs. A new doc goes to the space while the ticket has one (newDocsDir), and the
// review rounds are numbered across both folders, so that a ticket in review as its docs move goes on
// from its last round. `workbench captures` (capturescmd.go) moves the captures of before into the
// spaces.

// spaceCapturesFolder is the folder of a space's QA captures, in its docs folder (space_docs_folder).
const spaceCapturesFolder = "qa"

var errNotOwnFolder = errors.New("a link or a file, not a folder of the space's own")

// ownDir reports whether path is a folder itself, rather than a link to one.
func ownDir(path string) bool {
	fi, err := os.Lstat(path)
	return err == nil && fi.IsDir()
}

// ownOrMissing reports whether path is a folder of its own, or nothing yet.
func ownOrMissing(path string) bool {
	fi, err := os.Lstat(path)
	return errors.Is(err, fs.ErrNotExist) || err == nil && fi.IsDir()
}

// ticketSpace is the space of ticket key, <spaces_dir>/<KEY>, while it is a folder of its own rather
// than a link, as `ticket clean` takes it, and no git work tree itself, whose docs folder would be the
// repo's own; "" otherwise, and for a key that is no ticket's (artifactKey), as the ask and task
// spaces of spaces_dir are, which hold no ticket docs.
func ticketSpace(cfg *config, key string) string {
	if !artifactKey(key) {
		return ""
	}
	space := filepath.Join(cfg.spacesDir(), key)
	if _, err := os.Lstat(filepath.Join(space, ".git")); !ownDir(space) || !errors.Is(err, fs.ErrNotExist) {
		return ""
	}
	return space
}

// spaceDocsDir is the folder of key's docs in its space, <space>/<docs folder>, while it is a folder
// of the space's own, which `ticket clean` removes; "" when the ticket has no space, the folder is not
// made yet, or it is a link.
func spaceDocsDir(cfg *config, key string) string {
	space := ticketSpace(cfg, key)
	if space == "" {
		return ""
	}
	if dir := filepath.Join(space, cfg.spaceDocsFolder()); ownDir(dir) {
		return dir
	}
	return ""
}

// spaceCapturesDir is the folder of key's QA captures in its space, <space>/<docs folder>/qa, while
// the ticket has a space, whether or not the folder is made yet; "" for a ticket without a space.
// refused names the one of the docs folder and qa that is a link or a file, which leaves the captures
// unread; "" while both are the space's own folders, or not made yet.
func spaceCapturesDir(cfg *config, key string) (dir, refused string) {
	space := ticketSpace(cfg, key)
	if space == "" {
		return "", ""
	}
	docs := filepath.Join(space, cfg.spaceDocsFolder())
	dir = filepath.Join(docs, spaceCapturesFolder)
	for _, d := range []string{docs, dir} {
		if !ownOrMissing(d) {
			return dir, d
		}
	}
	return dir, ""
}

// spaceAttachmentsDir is the folder of the attachments of key's review in its space, <space>/<docs
// folder>/attachments: the annotated copies and stills of the comments on its captures, while the
// ticket has a space and neither the docs folder nor attachments is a link or a file, whether or not
// they are made yet; "" otherwise, the attachments then going to docs_dir's (attachmentsHomeOf).
func spaceAttachmentsDir(cfg *config, key string) string {
	space := ticketSpace(cfg, key)
	if space == "" {
		return ""
	}
	docs := filepath.Join(space, cfg.spaceDocsFolder())
	dir := filepath.Join(docs, attachmentsFolder)
	if !ownOrMissing(docs) || !ownOrMissing(dir) {
		return ""
	}
	return dir
}

// captureDirs are the folders key's captures are looked for in, in order: its space's <docs
// folder>/qa, space (spaceCapturesDir), unless that is refused, then artifact_dirs.
func captureDirs(cfg *config, key string) (dirs []string, space, refused string) {
	dirs = cfg.artifactDirs()
	if space, refused = spaceCapturesDir(cfg, key); space == "" || refused != "" {
		return dirs, "", refused
	}
	return append([]string{space}, slices.DeleteFunc(dirs, func(d string) bool { return d == space })...), space, ""
}

// ticketDocDirs are the folders key's docs are read from, in order: its space's (spaceDocsDir) when it
// is there, then docs_dir.
func ticketDocDirs(cfg *config, key string) []string {
	docsDir := cfg.docsDir()
	if dir := spaceDocsDir(cfg, key); dir != "" && dir != filepath.Clean(docsDir) {
		return []string{dir, docsDir}
	}
	return []string{docsDir}
}

// docEntry is a regular file of a ticket's docs folders.
type docEntry struct {
	dir string
	fs.DirEntry
}

func (e docEntry) path() string { return filepath.Join(e.dir, e.Name()) }

// docEntries are the regular files of dirs, each name once, the first folder's: a doc of the space
// hides docs_dir's of the same name. A folder missing has none.
func docEntries(dirs []string) []docEntry {
	var out []docEntry
	seen := map[string]bool{}
	for _, dir := range dirs {
		ents, _ := os.ReadDir(dir)
		for _, e := range ents {
			if e.Type().IsRegular() && !seen[e.Name()] {
				seen[e.Name()] = true
				out = append(out, docEntry{dir, e})
			}
		}
	}
	return out
}

// findTicketDoc is the path of key's doc named name in the first of its docs folders holding it as a
// regular file (ticketDocDirs); "" when none does.
func findTicketDoc(cfg *config, key, name string) string {
	for _, e := range docEntries(ticketDocDirs(cfg, key)) {
		if e.Name() == name {
			return e.path()
		}
	}
	return ""
}

// newDocsDir is the folder a new doc of key goes in: its space's docs folder while the ticket has a
// space (ticketSpace), made when the space has none yet, but never the space itself; else docs_dir
// (makeDocsDir). A docs folder of the space that is a link or a file leaves the doc to docs_dir, as
// for a ticket without a space.
func newDocsDir(cfg *config, key string) (string, error) {
	if space := ticketSpace(cfg, key); space != "" {
		dir := filepath.Join(space, cfg.spaceDocsFolder())
		if err := os.Mkdir(dir, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return "", err
		}
		if ownDir(dir) {
			return dir, nil
		}
	}
	return makeDocsDir(cfg)
}

// makeDocsDir is docs_dir, made unless it is there, as the first doc, brief or image kept there makes
// it: the built-in one, in Workbench's data folder, with its parents; one the settings name only in a
// folder that is there, so that a checkout that holds it and is gone (a clone removed) is never made
// again as a stub of a folder.
func makeDocsDir(cfg *config) (string, error) {
	dir := cfg.docsDir()
	mkdir := os.Mkdir
	if cfg.DocsDir == "" && cfg.defaults().DocsPath == "" {
		mkdir = os.MkdirAll
	}
	if err := mkdir(dir, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", fmt.Errorf("cannot make docs_dir %s: %w", dir, err)
	}
	if !isDir(dir) {
		return "", fmt.Errorf("cannot make docs_dir %s: something else is there", dir)
	}
	return dir, nil
}

// isSpaceDocs reports whether folder, its symlinks resolved, is the docs folder of a ticket's space,
// whose Markdown files every workspace opens and edits as it does docs_dir's (sharedDoc): the folder
// that spaceDocsDir names for the ticket of folder's parent, dir being folder as os.Stat found it.
func isSpaceDocs(cfg *config, folder string, dir fs.FileInfo) bool {
	docs := spaceDocsDir(cfg, filepath.Base(filepath.Dir(folder)))
	if docs == "" {
		return false
	}
	fi, err := os.Stat(docs)
	return err == nil && os.SameFile(dir, fi)
}

// linkFile makes a hard link: a variable, so that tests move a file as across file systems.
var linkFile = os.Link

// moveFile moves the regular file src to dst, never replacing a file there (fs.ErrExist): as a rename
// does, by a hard link that fails on a name taken, then src's name removed; where the two are on
// different file systems, or this one makes no hard links, by a copy (copyNewFile). A src it cannot
// remove takes dst away again, so that the file stays where it was, in one place.
func moveFile(src, dst string) error {
	err := linkFile(src, dst)
	if errors.Is(err, fs.ErrExist) {
		return err
	}
	if err != nil {
		if err := copyNewFile(src, dst); err != nil {
			return err
		}
	}
	if err := os.Remove(src); err != nil {
		_ = os.Remove(dst)
		return err
	}
	return nil
}

// copyNewFile copies src to dst, a file it makes (fs.ErrExist for one there), with src's permissions
// and modification time; a copy cut short goes again.
func copyNewFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	fi, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if err == nil {
		err = out.Chmod(fi.Mode().Perm())
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chtimes(dst, fi.ModTime(), fi.ModTime())
	}
	if err != nil {
		_ = os.Remove(dst)
	}
	return err
}
