package server

import (
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tour"
)

const discoverInterval = 10 * time.Second

func (s *Server) DiscoverLoop() {
	for {
		s.Discover()
		time.Sleep(discoverInterval)
	}
}

// Discover adds a project for each directory matching the discover globs and for each ticket
// workspace, <spaces_dir>/<KEY>, which the workbench opens as a tab once its session creates it, and
// moves into a ticket's workspace it adds what the config dir still holds of its walkthroughs
// (WalkMoveInto). A ticket's stack, <spaces_dir>/<KEY>-stack, is no project while the ticket's space is
// there: each of its groups is one instead (StackGroups), <KEY>-stack/<group>, which the ticket's tab
// switches to. It drops auto projects whose directory disappeared.
func (s *Server) Discover() {
	found := map[string]string{} // the name of each project found, by its path
	for _, pattern := range s.Cfg.Discover {
		matches, _ := filepath.Glob(fsx.ExpandHome(pattern))
		for _, m := range matches {
			if discoverable(m) {
				found[filepath.Clean(m)] = filepath.Base(m)
			}
		}
	}
	if spaces := s.Cfg.EffectiveSpacesDir(); filepath.IsAbs(spaces) {
		spaces = filepath.Clean(spaces)
		ents, _ := os.ReadDir(spaces)
		for _, e := range ents {
			if m := filepath.Join(spaces, e.Name()); discoverable(m) {
				found[m] = e.Name()
			}
		}
		for path := range found {
			key, isStack := strings.CutSuffix(filepath.Base(path), ledger.StackSuffix)
			if !isStack || filepath.Dir(path) != spaces || !discoverable(filepath.Join(spaces, key)) {
				continue
			}
			delete(found, path)
			for _, g := range ledger.StackGroups(spaces, key) {
				_, found[g.Path] = stackGroupProject(key, g.Group)
			}
		}
	}
	s.Mu.Lock()
	known := map[string]bool{}
	for id, p := range s.Projects {
		if _, ok := found[p.Cfg.Path]; p.Cfg.Auto && (!ok || slices.Contains(s.Cfg.Hidden, p.Cfg.Path)) {
			slog.Info("dropping discovered project", "id", id, "path", p.Cfg.Path)
			p.Stop()
			delete(s.Projects, id)
			continue
		}
		known[p.Cfg.Path] = true
	}
	added := map[string]string{}
	for path, name := range found {
		if known[path] || slices.Contains(s.Cfg.Hidden, path) {
			continue
		}
		idBase := name
		if st, ok := ledger.StackOf(s.Cfg.EffectiveSpacesDir(), path); ok && st.Path == path {
			idBase, _ = stackGroupProject(st.Key, st.Group)
		}
		pc := &config.ProjectConfig{ID: s.uniqueID(idBase), Name: name, Path: path, Auto: true}
		s.Projects[pc.ID] = NewProject(pc, s)
		added[pc.ID] = path
	}
	s.Mu.Unlock()
	tour.WalkMoveInto(s.Cfg, added)
}

// discoverable reports whether a found path can be a project: a directory, not a hidden one.
func discoverable(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir() && !shelved(filepath.Base(path))
}

// shelved names a folder that holds no workspace of its own: a hidden one, or one set aside the way
// archive and _archive folders keep finished workspaces.
func shelved(name string) bool {
	return strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_") || strings.EqualFold(name, "archive")
}

// uniqueID must be called with s.mu held.
func (s *Server) uniqueID(name string) string {
	id := textx.Slugify(name)
	for i := 2; s.Projects[id] != nil; i++ {
		id = textx.Slugify(name) + "-" + strconv.Itoa(i)
	}
	return id
}

// stackGroupProject is the project discovery makes of a group: its id's and name's base, from the
// stack folder's name and the group's.
func stackGroupProject(key, group string) (idBase, name string) {
	return key + ledger.StackSuffix + "-" + group, key + ledger.StackSuffix + "/" + group
}
