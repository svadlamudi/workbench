package main

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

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

func dirNames(dir string) []string {
	ents, _ := os.ReadDir(dir)
	names := make([]string, len(ents))
	for i, e := range ents {
		names[i] = e.Name()
	}
	return names
}

func expandHome(p string) string {
	if p == "~" {
		return os.Getenv("HOME")
	}
	if rest, ok := strings.CutPrefix(p, "~/"); ok {
		return filepath.Join(os.Getenv("HOME"), rest)
	}
	return p
}

func isDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}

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

// pathInside reports whether path is dir or lies inside it; both are clean absolute paths.
func pathInside(dir, path string) bool {
	return path == dir || strings.HasPrefix(path, strings.TrimSuffix(dir, string(filepath.Separator))+string(filepath.Separator))
}

// tildePath shows a path in the home directory as ~/….
func tildePath(path string) string {
	home := strings.TrimSuffix(os.Getenv("HOME"), "/")
	if rest, ok := strings.CutPrefix(path, home+"/"); ok && home != "" {
		return "~/" + rest
	}
	return path
}

func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // fails harmlessly once renamed
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// writeNewFile writes a file that must not exist yet, whole or not at all: a temporary file in the
// same directory, linked to the name, which fails with fs.ErrExist rather than replace a file.
func writeNewFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Chmod(0o644)
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if err = os.Link(f.Name(), path); err == nil || errors.Is(err, fs.ErrExist) {
		return err
	}
	// A file system without hard links: create the file exclusively instead.
	g, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, err = g.Write(data)
	if cerr := g.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path)
	}
	return err
}

type cachedFile[T any] struct {
	size  int64
	mtime time.Time
	val   T
	used  bool
}

// fileCache keeps the last good parse of small files other programs rewrite in place. An unchanged
// size and mtime reuse the parse; a file that fails to parse (caught mid-write) keeps its previous
// value until it parses again.
type fileCache[T any] struct {
	m map[string]*cachedFile[T]
}

func (c *fileCache[T]) load(path string, decode func([]byte) (T, error)) (T, bool) {
	var zero T
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() {
		delete(c.m, path)
		return zero, false
	}
	if c.m == nil {
		c.m = map[string]*cachedFile[T]{}
	}
	e := c.m[path]
	if e != nil && e.size == fi.Size() && e.mtime.Equal(fi.ModTime()) {
		e.used = true
		return e.val, true
	}
	data, err := os.ReadFile(path)
	if err == nil {
		var v T
		if v, err = decode(data); err == nil {
			c.m[path] = &cachedFile[T]{size: fi.Size(), mtime: fi.ModTime(), val: v, used: true}
			return v, true
		}
	}
	if e != nil {
		e.used = true
		return e.val, true
	}
	return zero, false
}

// sweep forgets the files not loaded since the last sweep.
func (c *fileCache[T]) sweep() {
	for path, e := range c.m {
		if !e.used {
			delete(c.m, path)
		}
		e.used = false
	}
}

// linkFile makes a hard link: a variable, so that tests move a file as across file systems.
var linkFile = os.Link
