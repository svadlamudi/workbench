package asks

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/httpx"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/timex"
)

// Ask states.
const (
	StateOpen     = "open"
	StateAnswered = "answered"
	StateObsolete = "obsolete"
)

// Kinds are the kinds of ask an agent may raise.
var Kinds = []string{"question", "decision", "gate", "handoff", "drafts", "signin", "devenv-turn", "round-error", "blocked", "turn", "waiting", "inbox"}

const (
	storeFolder  = "asks"
	storeFile    = "asks.json"
	storeMaxSize = 1 << 20
	textMax      = 4000
	explainerMax = 64 << 10
	optionsMax   = 9
	questionsMax = 6
)

// storeData is a workspace's asks file.
type storeData struct {
	Workspace string `json:"workspace"`
	Asks      []Ask  `json:"asks"`
}

// Store keeps the asks agents raise (`workbench ask set`): a ticket space's in
// <space>/<docs folder>/asks/asks.json, so they go with the space, another workspace's in
// <config dir>/asks/.
type Store struct {
	S   *serverpkg.Server
	Now func() time.Time
	mu  sync.Mutex
}

var stores serverpkg.PerServer // *serverpkg.Server -> *Store

// StoreOf is the server's ask store.
func StoreOf(s *serverpkg.Server) *Store {
	st, _ := stores.LoadOrStore(s, &Store{S: s, Now: time.Now})
	return st.(*Store)
}

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerStore)
	Sources = append(Sources, func(s *serverpkg.Server) []Ask { return StoreOf(s).List() })
}

func registerStore(s *serverpkg.Server, mux *http.ServeMux) {
	st := StoreOf(s)
	mux.HandleFunc("POST /api/asks/set", st.handleSet)
	mux.HandleFunc("POST /api/asks/done", func(w http.ResponseWriter, r *http.Request) { st.handleState(w, r, StateAnswered) })
	mux.HandleFunc("POST /api/asks/obsolete", func(w http.ResponseWriter, r *http.Request) { st.handleState(w, r, StateObsolete) })
}

// Workspace checks a workspace path: a project's, or a ticket space.
func (st *Store) Workspace(dir string) (string, error) {
	if !filepath.IsAbs(dir) || len(dir) > 4096 || textx.HasControlChar(dir) {
		return "", errors.New("workspace must be an absolute path")
	}
	ws := filepath.Clean(dir)
	if p, _ := st.S.ProjectAt(ws); p == nil && st.keyOf(ws) == "" {
		return "", fmt.Errorf("%s is neither a project nor a ticket workspace", ws)
	}
	return ws, nil
}

func (st *Store) keyOf(ws string) string {
	key := filepath.Base(ws)
	if filepath.Dir(ws) != filepath.Clean(st.S.Cfg.EffectiveSpacesDir()) || spaces.TicketSpace(st.S.Cfg, key) == "" {
		return ""
	}
	return key
}

func (st *Store) configFolder() string {
	return filepath.Join(filepath.Dir(st.S.Cfg.Path), storeFolder)
}

func (st *Store) file(ws string) string {
	if key := st.keyOf(ws); key != "" {
		return filepath.Join(spaces.TicketSpace(st.S.Cfg, key), st.S.Cfg.EffectiveSpaceDocsFolder(), storeFolder, storeFile)
	}
	sum := sha256.Sum256([]byte(ws))
	return filepath.Join(st.configFolder(), textx.Slugify(filepath.Base(ws))+"-"+hex.EncodeToString(sum[:])[:10]+".json")
}

// files are every asks file there is.
func (st *Store) files() []string {
	cfg := st.S.Cfg
	found, _ := filepath.Glob(filepath.Join(cfg.EffectiveSpacesDir(), "*", cfg.EffectiveSpaceDocsFolder(), storeFolder, storeFile))
	more, _ := filepath.Glob(filepath.Join(st.configFolder(), "*.json"))
	return append(found, more...)
}

func readStore(file string) (storeData, error) {
	var d storeData
	data, err := os.ReadFile(file)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return d, nil
	case err != nil:
		return d, err
	case len(data) > storeMaxSize:
		return d, fmt.Errorf("%s is more than %d bytes", file, storeMaxSize)
	}
	err = json.Unmarshal(data, &d)
	return d, err
}

func writeStore(file string, d storeData) error {
	if len(d.Asks) == 0 {
		if err := os.Remove(file); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return err
	}
	return fsx.WriteFileAtomic(file, append(data, '\n'))
}

// List is every open or obsolete ask of every workspace; answered ones are left out.
func (st *Store) List() []Ask {
	st.mu.Lock()
	defer st.mu.Unlock()
	out := []Ask{}
	for _, f := range st.files() {
		d, err := readStore(f)
		if err != nil {
			continue
		}
		for _, a := range d.Asks {
			if a.State != StateAnswered {
				a.Workspace = d.Workspace
				out = append(out, a)
			}
		}
	}
	return out
}

// Set adds an ask to a workspace, or replaces the one of its id.
func (st *Store) Set(ws string, a Ask) (Ask, error) {
	if err := checkAsk(&a); err != nil {
		return a, err
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	file := st.file(ws)
	d, err := readStore(file)
	if err != nil {
		return a, err
	}
	d.Workspace = ws
	if a.ID == "" {
		a.ID = "s-" + textx.RandomHex(6)
	}
	if a.Since == "" {
		a.Since = timex.RFC3339(st.Now())
	}
	a.Workspace, a.State, a.ObsoleteWhy = ws, StateOpen, ""
	if a.Key == "" {
		a.Key = st.keyOf(ws)
	}
	if a.Delivery == "" {
		a.Delivery = "message"
	}
	if i := slices.IndexFunc(d.Asks, func(x Ask) bool { return x.ID == a.ID }); i >= 0 {
		d.Asks[i] = a
	} else {
		d.Asks = append(d.Asks, a)
	}
	return a, writeStore(file, d)
}

// Mark changes an ask's state, found by id in any workspace: answered or obsolete (with why);
// removed when remove.
func (st *Store) Mark(id, state, why string, remove bool) (Ask, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	for _, f := range st.files() {
		d, err := readStore(f)
		if err != nil {
			continue
		}
		i := slices.IndexFunc(d.Asks, func(x Ask) bool { return x.ID == id })
		if i < 0 {
			continue
		}
		a := d.Asks[i]
		if remove {
			d.Asks = slices.Delete(d.Asks, i, i+1)
		} else {
			a.State, a.ObsoleteWhy = state, strings.TrimSpace(why)
			d.Asks[i] = a
		}
		a.Workspace = d.Workspace
		return a, writeStore(f, d)
	}
	return Ask{}, fmt.Errorf("no ask %q", id)
}

func checkAsk(a *Ask) error {
	a.Title = strings.TrimSpace(a.Title)
	switch {
	case a.Title == "":
		return errors.New("an ask needs a title")
	case !slices.Contains(Kinds, a.Kind):
		return fmt.Errorf("kind must be one of %s", strings.Join(Kinds, ", "))
	case a.ID != "" && !idRe(a.ID):
		return errors.New("bad id")
	case len(a.Title)+len(a.Detail)+len(a.Context)+len(a.Ref)+len(a.AskedBy) > textMax:
		return fmt.Errorf("its text is more than %d bytes", textMax)
	case len(a.Explainer) > explainerMax:
		return fmt.Errorf("the explainer is more than %d bytes", explainerMax)
	case len(a.Options) > optionsMax || len(a.Questions) > questionsMax:
		return fmt.Errorf("at most %d options and %d questions", optionsMax, questionsMax)
	}
	return nil
}

func idRe(id string) bool {
	if len(id) > 64 {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.' || c == ':') {
			return false
		}
	}
	return true
}

func (st *Store) handleSet(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Workspace string `json:"workspace"`
		Ask       Ask    `json:"ask"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, storeMaxSize)).Decode(&in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	ws, err := st.Workspace(in.Workspace)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	a, err := st.Set(ws, in.Ask)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"ask": a})
}

func (st *Store) handleState(w http.ResponseWriter, r *http.Request, state string) {
	var in struct {
		ID  string `json:"id"`
		Why string `json:"why"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("bad JSON body: %w", err))
		return
	}
	a, err := st.Mark(in.ID, state, in.Why, false)
	if err != nil {
		httpx.HTTPErr(w, http.StatusNotFound, err)
		return
	}
	httpx.WriteJSON(w, map[string]any{"ask": a})
}
