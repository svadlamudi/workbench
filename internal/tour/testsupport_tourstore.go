//go:build darwin || linux

package tour

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// walkStoreEnv is a config dir and a spaces_dir holding ticket PROJ-1024's space, for where
// walkthroughs are kept, a ticket space's docs folder the example profile's.
type walkStoreEnv struct {
	t                         *testing.T
	dir, Spaces, Space, Walks string            `json:"-"` // walks: the space's docs folder's walkthroughs
	Docs                      string            `json:"-"` // a space's docs folder, as space_docs_folder names it
	CfgWalks, CfgTours        string            `json:"-"` // the config dir's walkthroughs and tours
	Cfg                       *configpkg.Config `json:"-"`
}

func NewWalkStoreEnv(t *testing.T) *walkStoreEnv {
	t.Helper()
	dir := testkit.RealTempDir(t)
	e := &walkStoreEnv{t: t, dir: dir, Spaces: filepath.Join(dir, "ws"), Space: filepath.Join(dir, "ws", "PROJ-1024"),
		CfgWalks: filepath.Join(dir, "cfg", "walkthroughs"), CfgTours: filepath.Join(dir, "cfg", "tours")}
	e.Cfg = &configpkg.Config{Path: filepath.Join(dir, "cfg", "config.json"), SpacesDir: e.Spaces, SpaceDocsFolder: "ticket-docs"}
	e.Docs = e.Cfg.EffectiveSpaceDocsFolder()
	e.Walks = filepath.Join(e.Space, e.Docs, SpaceWalkFolder)
	if err := os.MkdirAll(filepath.Join(e.Space, "web"), 0o755); err != nil {
		t.Fatal(err)
	}
	return e
}

// move moves into PROJ-1024's space what the config dir holds of its walkthroughs, as walkMoveOnce
// does the first time.
func (e *walkStoreEnv) move() {
	walkMove(e.Cfg, walkSpace{"proj-1024", e.Space, e.Walks}, ConfigWalkEntries(e.Cfg)["proj-1024"])
}

// WalkRecord writes to path the record of a walkthrough of project id at root, of target, generated
// and last written at.
func WalkRecord(t *testing.T, path, id, root string, target WalkTarget, at time.Time) WalkMeta {
	t.Helper()
	tr := &Tour{Title: "Walk of " + id, Project: id, Steps: []TourStep{{Title: "main", File: "main.go", Lines: "1"}}}
	m := WalkMeta{Project: id, Path: root, TourID: "tour-" + id, Tour: tr, Encoded: EncodeTour(tr), GeneratedAt: at.UTC(), Fingerprint: "f",
		SessionID: testkit.TestSessionID, WalkTarget: target}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteStamped(t, path, string(data), at)
	return m
}

// WalkEntry writes to dir the Walkthroughs list's entry id of project, created and last written at.
func WalkEntry(t *testing.T, dir, id, project string, at time.Time) savedTour {
	t.Helper()
	st := savedTour{ID: id, Title: "Tour " + id, Project: project, Steps: 1, Created: at.UTC(), Encoded: "enc-" + id}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteStamped(t, filepath.Join(dir, id+".json"), string(data), at)
	return st
}

// ReadRecord reads the walkthrough record at path.
func ReadRecord(t *testing.T, path string) WalkMeta {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var m WalkMeta
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	return m
}
