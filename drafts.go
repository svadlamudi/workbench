package main

import (
	"bufio"
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// Drafts are the editor's unsaved buffers kept on the server, so a browser crash, a reload or a
// Workbench restart loses no edits (hot exit). While a file has unsaved edits the page writes its
// buffer here, debounced, and deletes it once the file is saved or clean again; a page opening the
// file later puts the draft back into its editor as unsaved edits.
//   - PUT /api/drafts?project&path&base&client: the buffer as a text/plain body, with the limits and
//     path checks of PUT /api/file; base is the hash of the content the edits were made on, or
//     "new". The last writer wins.
//   - DELETE /api/drafts?project&path&client: deletes the drafts of path (repeated); with client,
//     only one that client wrote, so a newer draft of another page stays.
//   - GET /api/drafts?project: [{path, base, client, updated, size, live}], live while the client
//     that wrote the draft is heard from (its page is open).
//   - GET /api/drafts/text?project&path: one draft as the list has it, plus its text.
//
// Each draft is one file, <config dir>/drafts/<key>.draft: a JSON header line, then the text,
// replaced through a temporary file. At most draftMaxCount drafts holding draftMaxTotal bytes are
// kept, the ones updated longest ago going first. The routes exist where editing does.

const (
	draftMaxCount  = 500
	draftMaxTotal  = 256 << 20
	draftLiveFor   = 10 * time.Second // a client heard from this recently has its page open
	draftHeaderMax = 64 << 10         // a header line: a path of PATH_MAX, JSON-escaped, fits
	draftExt       = ".draft"
)

var (
	draftCrossOrigin = http.NewCrossOriginProtection()
	draftBaseRe      = regexp.MustCompile(`^(new|[0-9a-f]{64})$`)
	draftNameRe      = regexp.MustCompile(`^[0-9a-f]{64}\.draft$`)
	draftTempRe      = regexp.MustCompile(`^\.[0-9a-f]{64}\.draft\..*\.cbsave$`) // replaceFile's, left by a crash
)

func init() {
	routeRegistrars = append(routeRegistrars, registerDrafts)
}

// draftsBySrv holds each server's drafts, which a ticket's clean takes those of its space from.
var draftsBySrv sync.Map // *server -> *drafts

// registerDrafts adds the draft routes where editing is allowed (they take what PUT /api/file
// takes) and the server has a config file, whose directory keeps the drafts.
func registerDrafts(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() || s.cfg.path == "" {
		return
	}
	d := &drafts{s: s, store: newDraftStore(filepath.Join(filepath.Dir(s.cfg.path), "drafts"))}
	draftsBySrv.Store(s, d)
	mux.HandleFunc("GET /api/drafts", d.handle(d.handleList))
	mux.HandleFunc("PUT /api/drafts", d.handle(d.handlePut))
	mux.HandleFunc("DELETE /api/drafts", d.handle(d.handleDelete))
	mux.HandleFunc("GET /api/drafts/text", d.handle(d.handleText))
}

// drafts serves a server's drafts.
type drafts struct {
	s     *server
	store *draftStore
}

// handle refuses cross-origin requests itself too, whatever wraps the server's handler: the routes
// keep what pages send.
func (d *drafts) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := draftCrossOrigin.Check(r); err != nil {
			httpErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// ---- the store

// draftMeta describes a draft, as its header line on disk does.
type draftMeta struct {
	Project string    `json:"project"`
	Path    string    `json:"path"`
	Base    string    `json:"base"`
	Client  string    `json:"client"`
	Updated time.Time `json:"updated"`
	Size    int       `json:"size"`
}

// draftStore keeps drafts in a directory, indexed in memory once their headers were read.
type draftStore struct {
	dir                string
	now                func() time.Time
	maxCount, maxTotal int

	mu    sync.Mutex
	index map[string]draftMeta // by draftKey; nil until loaded
}

func newDraftStore(dir string) *draftStore {
	return &draftStore{dir: dir, now: time.Now, maxCount: draftMaxCount, maxTotal: draftMaxTotal}
}

// draftKey names the draft of a project's file: a plain file name, whatever the path.
func draftKey(project, path string) string {
	sum := sha256.Sum256([]byte(project + "\x00" + path))
	return hex.EncodeToString(sum[:])
}

func (st *draftStore) file(key string) string {
	return filepath.Join(st.dir, key+draftExt)
}

// load reads the headers of the drafts on disk, once. A draft that does not parse or match its
// file, and a temporary file a crash left, are removed. The caller holds st.mu.
func (st *draftStore) load() map[string]draftMeta {
	if st.index != nil {
		return st.index
	}
	st.index = map[string]draftMeta{}
	ents, _ := os.ReadDir(st.dir)
	for _, e := range ents {
		name, path := e.Name(), filepath.Join(st.dir, e.Name())
		if draftTempRe.MatchString(name) {
			_ = os.Remove(path)
			continue
		}
		if !draftNameRe.MatchString(name) {
			continue
		}
		m, err := readDraftHeader(path)
		if err == nil && draftKey(m.Project, m.Path)+draftExt != name {
			err = errors.New("the header names another file")
		}
		if err != nil {
			slog.Warn("removing a broken draft", "file", path, "error", err)
			_ = os.Remove(path)
			continue
		}
		st.index[strings.TrimSuffix(name, draftExt)] = m
	}
	return st.index
}

// readDraftHeader reads a draft's header line and checks it against the file's size.
func readDraftHeader(path string) (draftMeta, error) {
	f, err := os.Open(path)
	if err != nil {
		return draftMeta{}, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return draftMeta{}, err
	}
	line, err := bufio.NewReaderSize(f, draftHeaderMax).ReadSlice('\n')
	if err != nil {
		return draftMeta{}, fmt.Errorf("no header: %w", err)
	}
	m, err := parseDraftHeader(line)
	if err == nil && int64(len(line)+m.Size) != fi.Size() {
		err = errors.New("torn: the size does not match")
	}
	return m, err
}

func parseDraftHeader(line []byte) (draftMeta, error) {
	var m draftMeta
	if err := json.Unmarshal(line, &m); err != nil {
		return m, err
	}
	if m.Project == "" || !filepath.IsAbs(m.Path) || !draftBaseRe.MatchString(m.Base) || m.Size < 0 {
		return m, errors.New("bad header")
	}
	return m, nil
}

// put writes a draft over the one of its project and path, then prunes.
func (st *draftStore) put(m draftMeta, text []byte) error {
	header, err := json.Marshal(m)
	if err != nil {
		return err
	}
	data := make([]byte, 0, len(header)+1+len(text))
	data = append(append(append(data, header...), '\n'), text...)
	st.mu.Lock()
	defer st.mu.Unlock()
	idx := st.load()
	if err := os.MkdirAll(st.dir, 0o700); err != nil {
		return err
	}
	key := draftKey(m.Project, m.Path)
	if _, err := replaceFile(st.file(key), data, 0o600, func() error { return nil }); err != nil {
		return err
	}
	idx[key] = m
	st.prune(key)
	return nil
}

// prune removes the drafts updated longest ago while there are more than maxCount or they hold more
// than maxTotal bytes, keep (the draft just written) aside. The caller holds st.mu.
func (st *draftStore) prune(keep string) {
	total := 0
	for _, m := range st.index {
		total += m.Size
	}
	over := func() bool { return len(st.index) > st.maxCount || total > st.maxTotal }
	if !over() {
		return
	}
	keys := slices.SortedFunc(maps.Keys(st.index), func(a, b string) int {
		return cmp.Or(st.index[a].Updated.Compare(st.index[b].Updated), strings.Compare(a, b))
	})
	for _, k := range keys {
		if !over() {
			break
		}
		if k != keep {
			total -= st.index[k].Size
			st.remove(k)
		}
	}
}

// remove deletes a draft. The caller holds st.mu.
func (st *draftStore) remove(key string) {
	delete(st.index, key)
	if err := os.Remove(st.file(key)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		slog.Warn("cannot delete a draft", "file", st.file(key), "error", err)
	}
}

// del deletes the draft of a project's path; with client, only when that client wrote it. It reports
// whether it deleted one.
func (st *draftStore) del(project, path, client string) bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	key := draftKey(project, path)
	m, ok := st.load()[key]
	if !ok || client != "" && m.Client != client {
		return false
	}
	st.remove(key)
	return true
}

// list returns a project's drafts by path.
func (st *draftStore) list(project string) []draftMeta {
	st.mu.Lock()
	defer st.mu.Unlock()
	var res []draftMeta
	for _, m := range st.load() {
		if m.Project == project {
			res = append(res, m)
		}
	}
	slices.SortFunc(res, func(a, b draftMeta) int { return strings.Compare(a.Path, b.Path) })
	return res
}

// within lists the drafts of the files inside dir, of any project, by path.
func (st *draftStore) within(dir string) []draftMeta {
	st.mu.Lock()
	defer st.mu.Unlock()
	var res []draftMeta
	for _, m := range st.load() {
		if strings.HasPrefix(m.Path, dir+string(filepath.Separator)) {
			res = append(res, m)
		}
	}
	slices.SortFunc(res, func(a, b draftMeta) int { return strings.Compare(a.Path, b.Path) })
	return res
}

// text returns a draft and its text; fs.ErrNotExist when there is none.
func (st *draftStore) text(project, path string) (draftMeta, []byte, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	key := draftKey(project, path)
	if _, ok := st.load()[key]; !ok {
		return draftMeta{}, nil, fs.ErrNotExist
	}
	data, err := os.ReadFile(st.file(key))
	if err != nil {
		return draftMeta{}, nil, err
	}
	line, text, ok := bytes.Cut(data, []byte("\n"))
	if !ok {
		return draftMeta{}, nil, errors.New("draft without a header")
	}
	m, err := parseDraftHeader(line)
	if err == nil && m.Size != len(text) {
		err = errors.New("torn draft: the size does not match")
	}
	return m, text, err
}

// ---- routes

// draftInfo is a draft as the routes answer it.
type draftInfo struct {
	Path    string    `json:"path"`
	Base    string    `json:"base"`
	Client  string    `json:"client"`
	Updated time.Time `json:"updated"`
	Size    int       `json:"size"`
	Live    bool      `json:"live"`
	Text    *string   `json:"text,omitempty"`
}

func draftView(m draftMeta, text *string) draftInfo {
	live := m.Client != "" && time.Since(clientSeenAt(m.Client)) < draftLiveFor
	return draftInfo{Path: m.Path, Base: m.Base, Client: m.Client, Updated: m.Updated, Size: m.Size, Live: live, Text: text}
}

// handlePut keeps the body as the draft of path. Parameters come from the URL only, as for PUT
// /api/file.
func (d *drafts) handlePut(w http.ResponseWriter, r *http.Request) {
	if !editableBody(r) {
		httpErr(w, http.StatusUnsupportedMediaType, errors.New("send the content as a text/plain body with the parameters in the URL"))
		return
	}
	q := r.URL.Query()
	p, err := d.s.editProject(q)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	client, err := requestClient(q)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	clean, _, err := d.s.writablePath(p, q.Get("path"))
	if err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	base := q.Get("base")
	if !draftBaseRe.MatchString(base) {
		httpErr(w, http.StatusBadRequest, errors.New("bad base: want the hash of the content the edits were made on, or new"))
		return
	}
	text, code, err := readTextBody(w, r)
	if err != nil {
		httpErr(w, code, err)
		return
	}
	m := draftMeta{Project: p.cfg.ID, Path: clean, Base: base, Client: client, Updated: d.store.now(), Size: len(text)}
	if err := d.store.put(m, text); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, draftView(m, nil))
}

// handleList lists a project's drafts. A draft outside the project's directory is left out, one of a
// project id since given to another directory, unless it is of a document of docs_dir or of a ticket
// space's docs folder, which every workspace edits (sharedDoc).
func (d *drafts) handleList(w http.ResponseWriter, r *http.Request) {
	p, err := d.s.editProject(r.URL.Query())
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	res := []draftInfo{}
	for _, m := range d.store.list(p.cfg.ID) {
		if strings.HasPrefix(m.Path, p.cfg.Path+string(filepath.Separator)) || d.s.sharedDoc(m.Path) {
			res = append(res, draftView(m, nil))
		}
	}
	writeJSON(w, res)
}

func (d *drafts) handleText(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p, err := d.s.editProject(q)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	path := q.Get("path")
	if !filepath.IsAbs(path) {
		httpErr(w, http.StatusBadRequest, errors.New("path must be absolute"))
		return
	}
	m, text, err := d.store.text(p.cfg.ID, filepath.Clean(path))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		httpErr(w, http.StatusNotFound, errors.New("no draft"))
		return
	case err != nil:
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	s := string(text)
	writeJSON(w, draftView(m, &s))
}

func (d *drafts) handleDelete(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p, err := d.s.editProject(q)
	if err != nil {
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	client := q.Get("client")
	if client != "" && !clientIDRe.MatchString(client) {
		httpErr(w, http.StatusBadRequest, errors.New("bad client id"))
		return
	}
	paths := q["path"]
	if len(paths) == 0 {
		httpErr(w, http.StatusBadRequest, errors.New("missing path"))
		return
	}
	for _, path := range paths {
		if !filepath.IsAbs(path) {
			httpErr(w, http.StatusBadRequest, errors.New("path must be absolute"))
			return
		}
	}
	deleted := false
	for _, path := range paths {
		deleted = d.store.del(p.cfg.ID, filepath.Clean(path), client) || deleted
	}
	writeJSON(w, map[string]bool{"ok": deleted})
}
