package server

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

	"github.com/svadlamudi/workbench/internal/httpx"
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
	draftTempRe      = regexp.MustCompile(`^\.[0-9a-f]{64}\.draft\..*\.cbsave$`) // ReplaceFile's, left by a crash
)

func init() {
	RouteRegistrars = append(RouteRegistrars, registerDrafts)
}

// DraftsBySrv holds each server's drafts, which a ticket's clean takes those of its space from.
var DraftsBySrv PerServer // *server -> *drafts

// registerDrafts adds the draft routes where editing is allowed (they take what PUT /api/file
// takes) and the server has a config file, whose directory keeps the drafts.
func registerDrafts(s *Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() || s.Cfg.Path == "" {
		return
	}
	d := &Drafts{S: s, Store: NewDraftStore(filepath.Join(filepath.Dir(s.Cfg.Path), "drafts"))}
	DraftsBySrv.Store(s, d)
	mux.HandleFunc("GET /api/drafts", d.handle(d.handleList))
	mux.HandleFunc("PUT /api/drafts", d.handle(d.handlePut))
	mux.HandleFunc("DELETE /api/drafts", d.handle(d.handleDelete))
	mux.HandleFunc("GET /api/drafts/text", d.handle(d.handleText))
}

// Drafts serves a server's drafts.
type Drafts struct {
	S     *Server     `json:"-"`
	Store *draftStore `json:"-"`
}

// handle refuses cross-origin requests itself too, whatever wraps the server's handler: the routes
// keep what pages send.
func (d *Drafts) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := draftCrossOrigin.Check(r); err != nil {
			httpx.HTTPErr(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// ---- the store

// DraftMeta describes a draft, as its header line on disk does.
type DraftMeta struct {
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
	index map[string]DraftMeta // by draftKey; nil until loaded
}

func NewDraftStore(dir string) *draftStore {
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
func (st *draftStore) load() map[string]DraftMeta {
	if st.index != nil {
		return st.index
	}
	st.index = map[string]DraftMeta{}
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
func readDraftHeader(path string) (DraftMeta, error) {
	f, err := os.Open(path)
	if err != nil {
		return DraftMeta{}, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return DraftMeta{}, err
	}
	line, err := bufio.NewReaderSize(f, draftHeaderMax).ReadSlice('\n')
	if err != nil {
		return DraftMeta{}, fmt.Errorf("no header: %w", err)
	}
	m, err := parseDraftHeader(line)
	if err == nil && int64(len(line)+m.Size) != fi.Size() {
		err = errors.New("torn: the size does not match")
	}
	return m, err
}

func parseDraftHeader(line []byte) (DraftMeta, error) {
	var m DraftMeta
	if err := json.Unmarshal(line, &m); err != nil {
		return m, err
	}
	if m.Project == "" || !filepath.IsAbs(m.Path) || !draftBaseRe.MatchString(m.Base) || m.Size < 0 {
		return m, errors.New("bad header")
	}
	return m, nil
}

// Put writes a draft over the one of its project and path, then prunes.
func (st *draftStore) Put(m DraftMeta, text []byte) error {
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
	if _, err := ReplaceFile(st.file(key), data, 0o600, func() error { return nil }); err != nil {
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

// Del deletes the draft of a project's path; with client, only when that client wrote it. It reports
// whether it deleted one.
func (st *draftStore) Del(project, path, client string) bool {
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
func (st *draftStore) list(project string) []DraftMeta {
	st.mu.Lock()
	defer st.mu.Unlock()
	var res []DraftMeta
	for _, m := range st.load() {
		if m.Project == project {
			res = append(res, m)
		}
	}
	slices.SortFunc(res, func(a, b DraftMeta) int { return strings.Compare(a.Path, b.Path) })
	return res
}

// Within lists the drafts of the files inside dir, of any project, by path.
func (st *draftStore) Within(dir string) []DraftMeta {
	st.mu.Lock()
	defer st.mu.Unlock()
	var res []DraftMeta
	for _, m := range st.load() {
		if strings.HasPrefix(m.Path, dir+string(filepath.Separator)) {
			res = append(res, m)
		}
	}
	slices.SortFunc(res, func(a, b DraftMeta) int { return strings.Compare(a.Path, b.Path) })
	return res
}

// text returns a draft and its text; fs.ErrNotExist when there is none.
func (st *draftStore) text(project, path string) (DraftMeta, []byte, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	key := draftKey(project, path)
	if _, ok := st.load()[key]; !ok {
		return DraftMeta{}, nil, fs.ErrNotExist
	}
	data, err := os.ReadFile(st.file(key))
	if err != nil {
		return DraftMeta{}, nil, err
	}
	line, text, ok := bytes.Cut(data, []byte("\n"))
	if !ok {
		return DraftMeta{}, nil, errors.New("draft without a header")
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

func draftView(m DraftMeta, text *string) draftInfo {
	live := m.Client != "" && time.Since(clientSeenAt(m.Client)) < draftLiveFor
	return draftInfo{Path: m.Path, Base: m.Base, Client: m.Client, Updated: m.Updated, Size: m.Size, Live: live, Text: text}
}

// handlePut keeps the body as the draft of path. Parameters come from the URL only, as for PUT
// /api/file.
func (d *Drafts) handlePut(w http.ResponseWriter, r *http.Request) {
	if !editableBody(r) {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("send the content as a text/plain body with the parameters in the URL"))
		return
	}
	q := r.URL.Query()
	p, err := d.S.editProject(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	client, err := requestClient(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	clean, _, err := d.S.writablePath(p, q.Get("path"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	base := q.Get("base")
	if !draftBaseRe.MatchString(base) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad base: want the hash of the content the edits were made on, or new"))
		return
	}
	text, code, err := readTextBody(w, r)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	m := DraftMeta{Project: p.Cfg.ID, Path: clean, Base: base, Client: client, Updated: d.Store.now(), Size: len(text)}
	if err := d.Store.Put(m, text); err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	httpx.WriteJSON(w, draftView(m, nil))
}

// handleList lists a project's drafts. A draft outside the project's directory is left out, one of a
// project id since given to another directory, unless it is of a document of docs_dir or of a ticket
// space's docs folder, which every workspace edits (sharedDoc).
func (d *Drafts) handleList(w http.ResponseWriter, r *http.Request) {
	p, err := d.S.editProject(r.URL.Query())
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	res := []draftInfo{}
	for _, m := range d.Store.list(p.Cfg.ID) {
		if strings.HasPrefix(m.Path, p.Cfg.Path+string(filepath.Separator)) || d.S.sharedDoc(m.Path) {
			res = append(res, draftView(m, nil))
		}
	}
	httpx.WriteJSON(w, res)
}

func (d *Drafts) handleText(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p, err := d.S.editProject(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	path := q.Get("path")
	if !filepath.IsAbs(path) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("path must be absolute"))
		return
	}
	m, text, err := d.Store.text(p.Cfg.ID, filepath.Clean(path))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		httpx.HTTPErr(w, http.StatusNotFound, errors.New("no draft"))
		return
	case err != nil:
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	s := string(text)
	httpx.WriteJSON(w, draftView(m, &s))
}

func (d *Drafts) handleDelete(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p, err := d.S.editProject(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	client := q.Get("client")
	if client != "" && !clientIDRe.MatchString(client) {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad client id"))
		return
	}
	paths := q["path"]
	if len(paths) == 0 {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("missing path"))
		return
	}
	for _, path := range paths {
		if !filepath.IsAbs(path) {
			httpx.HTTPErr(w, http.StatusBadRequest, errors.New("path must be absolute"))
			return
		}
	}
	deleted := false
	for _, path := range paths {
		deleted = d.Store.Del(p.Cfg.ID, filepath.Clean(path), client) || deleted
	}
	httpx.WriteJSON(w, map[string]bool{"ok": deleted})
}
