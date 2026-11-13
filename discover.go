package main

import (
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

const discoverInterval = 10 * time.Second

// defaultDiscover lists the globs whose matching directories become projects automatically,
// e.g. "~/src/*". Empty by default; set "discover" in the config file. The ticket workspaces in
// spaces_dir are discovered either way.
var defaultDiscover = []string{}

func expandHome(p string) string {
	if p == "~" {
		return os.Getenv("HOME")
	}
	if rest, ok := strings.CutPrefix(p, "~/"); ok {
		return filepath.Join(os.Getenv("HOME"), rest)
	}
	return p
}

func (s *server) discoverLoop() {
	for {
		s.discover()
		time.Sleep(discoverInterval)
	}
}

// discover adds a project for each directory matching the discover globs and for each ticket
// workspace, <spaces_dir>/<KEY>, which the workbench opens as a tab once its session creates it, and
// moves into a ticket's workspace it adds what the config dir still holds of its walkthroughs
// (walkMoveInto). A ticket's stack, <spaces_dir>/<KEY>-stack, is no project while the ticket's space is
// there: each of its groups is one instead (stackGroups), <KEY>-stack/<group>, which the ticket's tab
// switches to. It drops auto projects whose directory disappeared.
func (s *server) discover() {
	found := map[string]string{} // the name of each project found, by its path
	for _, pattern := range s.cfg.Discover {
		matches, _ := filepath.Glob(expandHome(pattern))
		for _, m := range matches {
			if discoverable(m) {
				found[filepath.Clean(m)] = filepath.Base(m)
			}
		}
	}
	if spaces := s.cfg.spacesDir(); filepath.IsAbs(spaces) {
		spaces = filepath.Clean(spaces)
		ents, _ := os.ReadDir(spaces)
		for _, e := range ents {
			if m := filepath.Join(spaces, e.Name()); discoverable(m) {
				found[m] = e.Name()
			}
		}
		for path := range found {
			key, isStack := strings.CutSuffix(filepath.Base(path), stackSuffix)
			if !isStack || filepath.Dir(path) != spaces || !discoverable(filepath.Join(spaces, key)) {
				continue
			}
			delete(found, path)
			for _, g := range stackGroups(spaces, key) {
				_, found[g.Path] = stackGroupProject(key, g.Group)
			}
		}
	}
	s.mu.Lock()
	known := map[string]bool{}
	for id, p := range s.projects {
		if _, ok := found[p.cfg.Path]; p.cfg.Auto && (!ok || slices.Contains(s.cfg.Hidden, p.cfg.Path)) {
			slog.Info("dropping discovered project", "id", id, "path", p.cfg.Path)
			p.stop()
			delete(s.projects, id)
			continue
		}
		known[p.cfg.Path] = true
	}
	added := map[string]string{}
	for path, name := range found {
		if known[path] || slices.Contains(s.cfg.Hidden, path) {
			continue
		}
		idBase := name
		if st, ok := stackOf(s.cfg.spacesDir(), path); ok && st.Path == path {
			idBase, _ = stackGroupProject(st.Key, st.Group)
		}
		pc := &projectConfig{ID: s.uniqueID(idBase), Name: name, Path: path, Auto: true}
		s.projects[pc.ID] = newProject(pc, s)
		added[pc.ID] = path
	}
	s.mu.Unlock()
	walkMoveInto(s.cfg, added)
}

// discoverable reports whether a found path can be a project: a directory, not a hidden one.
func discoverable(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir() && !strings.HasPrefix(filepath.Base(path), ".")
}

// uniqueID must be called with s.mu held.
func (s *server) uniqueID(name string) string {
	id := slugify(name)
	for i := 2; s.projects[id] != nil; i++ {
		id = slugify(name) + "-" + strconv.Itoa(i)
	}
	return id
}
