package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/lsp"
	"github.com/svadlamudi/workbench/internal/textx"
)

const (
	NewFileBase       = "new" // the base of a save that creates its file
	formatTimeout     = 10 * time.Second
	maxStatPaths      = 200
	maxDiagWait       = 25 * time.Second
	bufferIdleLimit   = 2 * time.Minute // how long a client's buffers outlive the last request naming it
	clientForgetAfter = time.Hour
	editReapInterval  = 15 * time.Second
	maxDiffLines      = 400 // beyond this many changed lines a format's edits replace one block
)

var (
	utf8BOM     = []byte("\xef\xbb\xbf")
	errConflict = errors.New("file changed on disk")
	clientIDRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

	// saveMu serializes saves, so two saves with the same base can't both pass the check.
	saveMu sync.Mutex
	// saveReindexDelay is how long a save waits for more saves before re-indexing the project, so the
	// tree's dirty marks and the status version (which makes the UI reload the changes) catch up.
	saveReindexDelay = 2 * time.Second

	editStates     sync.Map // project root -> *editState
	clientsSeen    sync.Map // client id -> *atomic.Int64, UnixNano of the last request naming it
	editReaperOnce sync.Once
)

func init() {
	RouteRegistrars = append(RouteRegistrars, registerEditing)
	lsp.LSPHooksFor = func(root string) lsp.LSPHooks { return editOf(root).hooks() }
}

// registerEditing adds the editing routes. Saving a file is as good as running code (a Makefile, a
// git hook), so the routes that change files or what gopls sees exist only where terminals do: when
// only this machine can reach the server or the config allows remote terminals. Watching files and
// diagnostics stays available to read-only setups.
func registerEditing(s *Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/stat", s.handleStat)
	mux.HandleFunc("GET /api/diagnostics", s.handleDiagnostics)
	if !s.TerminalsAllowed() {
		slog.Info("editing disabled: listen is not a loopback address and allow_remote_terminals is off", "listen", s.Cfg.Listen)
		return
	}
	mux.HandleFunc("PUT /api/file", s.handleSave)
	mux.HandleFunc("POST /api/buffer", s.handleBuffer)
	mux.HandleFunc("DELETE /api/buffer", s.handleCloseBuffer)
	mux.HandleFunc("POST /api/format", s.handleFormat)
	editReaperOnce.Do(func() { go reapEdits() })
}

// ---- editing state ----

// editState is Workbench's editing state for one project root: clients' unsaved buffers, which
// client's view of them gopls has, and gopls's diagnostics. gopls holds one copy of each file, so it
// has the view of the client that asked last: that client's buffers, and the disk for files only
// other clients have buffers of. A dead browser tab's buffers therefore never reach another tab's
// answers, and they expire bufferIdleLimit after its last request. The state lives outside the
// project, keyed by root, because a gopls finds its hooks by root.
type editState struct {
	root  string
	diags *diagStore

	mu      sync.Mutex
	buffers map[string]map[string]*lsp.BufferSnap // path -> client -> its unsaved content of path
	view    string                                // the client whose view gopls should have
	shown   string                                // the view shownTo was last given in full
	shownTo *lsp.LSPClient
	current *lsp.LSPClient // the root's running gopls, the only one whose diagnostics count
	reindex *time.Timer

	viewMu sync.Mutex // held while a gopls is given the view, so requests wait for it
}

func editOf(root string) *editState {
	if st, ok := editStates.Load(root); ok {
		return st.(*editState)
	}
	st, _ := editStates.LoadOrStore(root, &editState{root: root, diags: newDiagStore(), buffers: map[string]map[string]*lsp.BufferSnap{}})
	return st.(*editState)
}

func (p *Project) editing() *editState {
	return editOf(p.Cfg.Path)
}

func (st *editState) hooks() lsp.LSPHooks {
	return lsp.LSPHooks{Buffer: st.want, Ensure: st.ensureView, Diagnostics: st.publish, Started: st.started, Stopped: st.stopped}
}

// want returns the buffer gopls should have of path: the view client's, if it has one.
func (st *editState) want(path string) (lsp.BufferSnap, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if b := st.buffers[path][st.view]; b != nil {
		return *b, true
	}
	return lsp.BufferSnap{}, false
}

// has reports whether client's buffer of path is at version.
func (st *editState) has(client, path string, version int) bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	b := st.buffers[path][client]
	return b != nil && b.Version == version
}

// setBuffer records client's content of path at version, replacing the one it had. A client sends
// one upload of a file at a time, so the last to arrive is its latest; versions alone can't tell,
// since a file closed and opened again in the same page starts over at version 1.
func (st *editState) setBuffer(client, path string, version int, text []byte) {
	st.mu.Lock()
	defer st.mu.Unlock()
	bs := st.buffers[path]
	if bs == nil {
		bs = map[string]*lsp.BufferSnap{}
		st.buffers[path] = bs
	}
	bs[client] = &lsp.BufferSnap{Text: text, Owner: client, Version: version, Hash: lsp.ContentHash(text)}
}

// dropBuffers forgets the buffers of path ("" for every file) that drop picks. It returns whether it
// dropped any, and the paths whose content in gopls's view changed, which need a sync.
func (st *editState) dropBuffers(path string, drop func(owner string, b *lsp.BufferSnap) bool) (dropped bool, resync []string) {
	st.mu.Lock()
	defer st.mu.Unlock()
	paths := []string{path}
	if path == "" {
		paths = slices.Collect(maps.Keys(st.buffers))
	}
	for _, path := range paths {
		bs := st.buffers[path]
		for owner, b := range bs {
			if drop(owner, b) {
				delete(bs, owner)
				dropped = true
				if owner == st.view || owner == st.shown {
					resync = append(resync, path)
				}
			}
		}
		if bs != nil && len(bs) == 0 {
			delete(st.buffers, path)
		}
	}
	return dropped, resync
}

// closeBuffer drops client's buffer of path unless it is newer than upTo (0: whatever its version),
// and gives gopls the file on disk at once, so no query sees the discarded text.
func (st *editState) closeBuffer(client, path string, upTo int) bool {
	dropped, resync := st.dropBuffers(path, func(owner string, b *lsp.BufferSnap) bool {
		return owner == client && (upTo <= 0 || b.Version <= upTo)
	})
	st.syncPaths(resync)
	return dropped
}

// closeClient drops every buffer of client.
func (st *editState) closeClient(client string) bool {
	dropped, resync := st.dropBuffers("", func(owner string, _ *lsp.BufferSnap) bool { return owner == client })
	st.syncPaths(resync)
	return dropped
}

// expire drops the buffers of clients not heard from for bufferIdleLimit: a browser tab that
// crashed or lost its network never says goodbye.
func (st *editState) expire(now time.Time) {
	_, resync := st.dropBuffers("", func(owner string, _ *lsp.BufferSnap) bool { return now.Sub(clientSeenAt(owner)) > bufferIdleLimit })
	st.syncPaths(resync)
}

// setView makes client's view the one gopls should have: its buffers, and the disk for files only
// other clients have buffers of. Requests give it to gopls (ensureView) before they reach it.
func (st *editState) setView(client string) {
	st.mu.Lock()
	st.view = client
	st.mu.Unlock()
}

// ensureView gives the ready gopls l the view: it syncs the files whose content differs between the
// view and the one l had, or every file of the view for a gopls that never had one (just started).
// Requests wait for each other here, so none reaches gopls while a view is half given.
func (st *editState) ensureView(l *lsp.LSPClient) {
	st.viewMu.Lock()
	defer st.viewMu.Unlock()
	for {
		st.mu.Lock()
		view, shown, to := st.view, st.shown, st.shownTo
		if to == l && shown == view {
			st.mu.Unlock()
			return
		}
		var paths []string
		for path, bs := range st.buffers {
			if bs[view] != nil || to == l && bs[shown] != nil {
				paths = append(paths, path)
			}
		}
		st.mu.Unlock()
		sort.Strings(paths)
		for _, path := range paths {
			// want reads the view as it is now, so a view changed meanwhile only takes another round
			if _, mine := st.want(path); goplsFile(path) && (mine || l.IsOpen(path)) {
				_ = l.Sync(path)
			}
		}
		st.mu.Lock()
		st.shown, st.shownTo = view, l
		st.mu.Unlock()
	}
}

// gopls returns the root's gopls when it is ready for syncs.
func (st *editState) gopls() *lsp.LSPClient {
	st.mu.Lock()
	l := st.current
	st.mu.Unlock()
	if l == nil || l.IsDead() || !l.IsReady() {
		return nil
	}
	return l
}

// syncPaths re-syncs open documents whose content in the view changed.
func (st *editState) syncPaths(paths []string) {
	l := st.gopls()
	if l == nil {
		return
	}
	for _, path := range paths {
		if goplsFile(path) && l.IsOpen(path) {
			_ = l.Sync(path)
		}
	}
}

// started makes l the root's gopls. Once it is initialized it gets the view's buffers even if no
// request comes (a restart after a crash, the idle reaper or max_gopls), so their diagnostics do.
func (st *editState) started(l *lsp.LSPClient) {
	st.mu.Lock()
	st.current = l
	st.diags.clear() // a previous gopls's; the new one publishes its own
	st.mu.Unlock()
	go func() {
		<-l.Ready
		if l.InitErr == nil {
			st.ensureView(l)
		}
	}()
}

func (st *editState) stopped(l *lsp.LSPClient) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.current == l {
		st.current = nil
		st.diags.clear()
	}
}

// publish stores diagnostics of the root's running gopls. A file's diagnostics depend on the other
// files too, so they are tagged with the client whose buffers gopls had (none: the disk alone), and
// a client keeps the markers it has rather than show diagnostics of another client's unsaved edits.
func (st *editState) publish(l *lsp.LSPClient, path, owner string, label int, hash string, diags []json.RawMessage) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.current != l {
		return
	}
	view := owner
	if view == "" && st.shownTo == l {
		for _, bs := range st.buffers {
			if bs[st.shown] != nil {
				view = st.shown
				break
			}
		}
	}
	st.diags.put(path, owner, label, hash, view, diags)
}

// touch keeps alive the clients whose buffers of paths a diagnostics poll names (touch=): only the
// polling client's when it names itself, else every client's with a buffer of one of them.
func (st *editState) touch(client string, paths []string) {
	var owners []string
	st.mu.Lock()
	for _, path := range paths {
		for owner := range st.buffers[filepath.Clean(path)] {
			if client == "" || owner == client {
				owners = append(owners, owner)
			}
		}
	}
	st.mu.Unlock()
	for _, owner := range owners {
		noteClient(owner)
	}
}

// afterSave updates gopls after path was saved with content of hash by client at version (0: its
// latest). The save supersedes the client's buffers up to that version and any buffer holding the
// saved content; gopls then mirrors the file again, and gets a didSave when its copy is the saved
// content. wrote is false for a save that found the content already on disk.
func (st *editState) afterSave(p *Project, client, path string, version int, hash string, created, wrote bool) {
	_, resync := st.dropBuffers(path, func(owner string, b *lsp.BufferSnap) bool {
		return owner == client && (version == 0 || b.Version <= version) || b.Hash == hash
	})
	if l := st.gopls(); l != nil && goplsFile(path) {
		if l.IsOpen(path) || len(resync) > 0 {
			_ = l.Sync(path)
		}
		if wrote {
			l.Saved(path, hash, created)
		}
	}
	if wrote {
		st.reindexSoon(p)
	}
}

// reindexSoon re-indexes the project saveReindexDelay after the last call.
func (st *editState) reindexSoon(p *Project) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.reindex != nil {
		st.reindex.Stop()
	}
	st.reindex = time.AfterFunc(saveReindexDelay, p.reindex)
}

// noteClient notes that client made a request now.
func noteClient(client string) {
	now := time.Now().UnixNano()
	v, ok := clientsSeen.Load(client)
	if !ok {
		v, _ = clientsSeen.LoadOrStore(client, new(atomic.Int64))
	}
	v.(*atomic.Int64).Store(now)
}

func clientSeenAt(client string) time.Time {
	if v, ok := clientsSeen.Load(client); ok {
		return time.Unix(0, v.(*atomic.Int64).Load())
	}
	return time.Time{}
}

// reapEdits expires idle clients' buffers.
func reapEdits() {
	for range time.Tick(editReapInterval) {
		now := time.Now()
		editStates.Range(func(_, v any) bool {
			v.(*editState).expire(now)
			return true
		})
		clientsSeen.Range(func(k, v any) bool {
			if now.Sub(time.Unix(0, v.(*atomic.Int64).Load())) > clientForgetAfter {
				clientsSeen.Delete(k)
			}
			return true
		})
	}
}

// ---- requests ----

// editProject returns the project q names, like server.project, but reads only the URL: parsing a form
// would consume the body of a save.
func (s *Server) editProject(q url.Values) (*Project, error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	p := s.Projects[q.Get("project")]
	if p == nil {
		return nil, errors.New("unknown project")
	}
	p.StartIndexing()
	return p, nil
}

// requestClient returns the client id q names: random per browser page, so Workbench tells pages apart.
// A request without one is client "".
func requestClient(q url.Values) (string, error) {
	c := q.Get("client")
	if c != "" && !clientIDRe.MatchString(c) {
		return "", errors.New("bad client id")
	}
	noteClient(c)
	return c, nil
}

// clientVersion reads a client version from the first of names present; 0 when none is.
func clientVersion(q url.Values, names ...string) (int, error) {
	for _, name := range names {
		if v := q.Get(name); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return 0, fmt.Errorf("bad %s", name)
			}
			return n, nil
		}
	}
	return 0, nil
}

// prepareDoc readies a gopls request about path. A request at v, the client's version of its
// unsaved buffer, needs Workbench to hold that buffer of that client, else 409 and the client sends
// its buffer again before retrying. A request without v says the client shows the file on disk, so
// a buffer it left behind goes. Either way gopls gets the client's view before the request reaches
// it (LSPClient.call).
func (s *Server) prepareDoc(w http.ResponseWriter, r *http.Request, p *Project, path string) bool {
	q := r.URL.Query()
	client, err := requestClient(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return false
	}
	v, err := clientVersion(q, "v")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return false
	}
	st := p.editing()
	if goplsFile(path) {
		if v > 0 && !st.has(client, path, v) {
			httpx.WriteJSONAs(w, http.StatusConflict, map[string]string{"error": "buffer out of date"})
			return false
		}
		if v == 0 {
			st.closeBuffer(client, path, 0)
		}
	}
	st.setView(client)
	return true
}

// goplsText returns the content gopls has of path for the request's project: the unsaved buffer of the
// client whose view it has, else the file on disk.
func (s *Server) goplsText(r *http.Request, path string) ([]byte, error) {
	if p, err := s.editProject(r.URL.Query()); err == nil {
		if b, ok := p.editing().want(path); ok {
			return b.Text, nil
		}
	}
	return os.ReadFile(path)
}

// semanticRequest builds /api/semantic's gopls request: the whole file's tokens or, given start and
// end (0-based lines, end exclusive), a range's. gopls refuses whole-file tokens for files over 100
// KB but serves ranges of them. Lines past the end of the text gopls has are clamped to it.
func (s *Server) semanticRequest(r *http.Request, path string) (string, map[string]any, error) {
	params := map[string]any{"textDocument": map[string]any{"uri": lsp.PathToURI(path)}}
	q := r.URL.Query()
	if q.Get("start") == "" && q.Get("end") == "" {
		return "textDocument/semanticTokens/full", params, nil
	}
	start, serr := strconv.Atoi(q.Get("start"))
	end, eerr := strconv.Atoi(q.Get("end"))
	if serr != nil || eerr != nil || start < 0 || end < start {
		return "", nil, errors.New("bad range: want 0 <= start <= end")
	}
	text, err := s.goplsText(r, path)
	if err != nil {
		return "", nil, err
	}
	last := bytes.Count(text, []byte("\n")) + 1 // the furthest line gopls takes
	params["range"] = lsp.LSPRange{Start: lsp.LSPPos{Line: min(start, last), Character: 0}, End: lsp.LSPPos{Line: min(end, last), Character: 0}}
	return "textDocument/semanticTokens/range", params, nil
}

// editMeta fills in what an editor needs to edit a text file GET /api/file returns.
func (s *Server) editMeta(p *Project, path string, data []byte, resp *fileResp) {
	resp.Hash, resp.EOL, resp.BOM = lsp.ContentHash(data), eolOf(data), bytes.HasPrefix(data, utf8BOM)
	if !s.TerminalsAllowed() {
		resp.ReadOnly = "editing is off: Workbench listens beyond this machine and allow_remote_terminals is off"
	} else if _, _, err := s.writablePath(p, path); err != nil {
		resp.ReadOnly = err.Error()
	} else {
		resp.Writable = true
	}
	if isGoFile(path) {
		resp.Generated = generatedGo(data)
		resp.ImportPath = goImportPath(path)
	}
}

// ---- saving ----

// savedFile is a file on disk as a save sees it; Hash is "" when it doesn't exist or is too large to
// have been loaded.
type savedFile struct {
	Path      string `json:"path"`
	Exists    bool   `json:"exists"`
	Hash      string `json:"hash"`
	Stamp     string `json:"stamp,omitempty"`
	Mtime     int64  `json:"mtime,omitempty"`
	Size      int64  `json:"size"`
	Unchanged bool   `json:"unchanged,omitempty"` // the file already had the content, so nothing was written
}

// handleSave writes the request body as the new content of path. Parameters come from the URL only.
// base is the hash of the content the client loaded, or "new" to create the file. When the file on
// disk is no longer that content, say because a Claude session edited it, the save writes nothing and
// answers 409 with the file's current state. The content replaces the file through a temporary file,
// an fsync and a rename in the same directory, keeping its mode, so gopls, git or a running tool
// never read half of it.
func (s *Server) handleSave(w http.ResponseWriter, r *http.Request) {
	if !editableBody(r) {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("send the content as a text/plain body with the parameters in the URL"))
		return
	}
	q := r.URL.Query()
	p, err := s.editProject(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	client, err := requestClient(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	clean, real, err := s.writablePath(p, q.Get("path"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	base := q.Get("base")
	if base == "" {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("missing base"))
		return
	}
	version, err := clientVersion(q, "version", "v")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	data, code, err := readTextBody(w, r)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}

	saveMu.Lock()
	cur, old, mode, err := diskState(real)
	if err != nil {
		saveMu.Unlock()
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	cur.Path = clean
	if base == NewFileBase && cur.Exists || base != NewFileBase && cur.Hash != base {
		saveMu.Unlock()
		httpx.WriteJSONAs(w, http.StatusConflict, cur)
		return
	}
	if bytes.HasPrefix(old, utf8BOM) && !bytes.HasPrefix(data, utf8BOM) {
		data = append(slices.Clip(utf8BOM), data...) // Monaco's getValue() drops the BOM
	}
	hash := lsp.ContentHash(data)
	if cur.Exists && hash == cur.Hash {
		saveMu.Unlock()
		p.editing().afterSave(p, client, clean, version, hash, false, false)
		cur.Unchanged = true
		httpx.WriteJSON(w, cur)
		return
	}
	if !cur.Exists {
		mode = newFileMode(filepath.Dir(real))
	}
	fi, err := ReplaceFile(real, data, mode, func() error {
		if now, _, _, err := diskState(real); err != nil || now.Exists != cur.Exists || now.Hash != cur.Hash {
			return errConflict
		}
		return nil
	})
	if errors.Is(err, errConflict) {
		now, _, _, _ := diskState(real)
		saveMu.Unlock()
		now.Path = clean
		httpx.WriteJSONAs(w, http.StatusConflict, now)
		return
	}
	saveMu.Unlock()
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	slog.Info("saved file", "project", p.Cfg.ID, "path", real, "bytes", len(data))
	p.editing().afterSave(p, client, clean, version, hash, !cur.Exists, true)
	noteReviewEdit(s, p.Cfg.Path, clean)
	// What was written, not a fresh look at the disk: an edit landing right after the rename must
	// still differ from the client's base and stamp.
	httpx.WriteJSON(w, savedFile{Path: clean, Exists: true, Hash: hash, Stamp: fileStamp(fi), Mtime: fi.ModTime().UnixMilli(), Size: fi.Size()})
}

// writablePath checks that path may be written for project p: with symlinks resolved it lies in p's
// root or is a document of docs_dir or of a ticket space's docs (sharedDoc), neither in GOROOT or the
// module cache (read-only even inside a project) nor in a .git directory, and this user may write it
// and its directory. Containment compares file identities and .git is matched in any letter case,
// since macOS file systems ignore case: /proj/.GIT/config is /proj/.git/config there. It returns the
// clean path, which names the file in buffers and gopls, and the real one to write, so a save keeps
// symlinks. A new file resolves through its directory.
func (s *Server) writablePath(p *Project, path string) (clean, real string, err error) {
	if !filepath.IsAbs(path) {
		return "", "", errors.New("path must be absolute")
	}
	clean = filepath.Clean(path)
	if InGitDir(clean) {
		return "", "", errors.New("inside .git")
	}
	real, err = filepath.EvalSymlinks(clean)
	if errors.Is(err, fs.ErrNotExist) {
		if _, lerr := os.Lstat(clean); lerr == nil {
			return "", "", errors.New("dangling symlink")
		}
		dir, derr := filepath.EvalSymlinks(filepath.Dir(clean))
		if errors.Is(derr, fs.ErrNotExist) {
			return "", "", errors.New("the directory does not exist")
		}
		if derr != nil {
			return "", "", derr
		}
		real, err = filepath.Join(dir, filepath.Base(clean)), nil
	}
	if err != nil {
		return "", "", err
	}
	if InGitDir(real) {
		return "", "", errors.New("inside .git")
	}
	if len(s.ReadRoots) > 0 && sameOrBelow(real, s.ReadRoots[0]) {
		return "", "", errors.New("in GOROOT")
	}
	if len(s.ReadRoots) > 1 && sameOrBelow(real, s.ReadRoots[1]) {
		return "", "", errors.New("in the module cache")
	}
	if !sameOrBelow(real, p.Cfg.Path) && !s.sharedDoc(real) {
		return "", "", errors.New("outside the project")
	}
	if fi, err := os.Lstat(real); err == nil {
		if !fi.Mode().IsRegular() {
			return "", "", errors.New("not a regular file")
		}
		if !canWrite(real) {
			return "", "", errors.New("the file is read-only")
		}
	}
	if !canWrite(filepath.Dir(real)) {
		return "", "", errors.New("the directory is read-only")
	}
	return clean, real, nil
}

// InGitDir reports whether a component of path is .git, in any letter case and ignoring trailing
// dots and spaces (which Windows drops).
func InGitDir(path string) bool {
	for _, c := range strings.Split(filepath.ToSlash(path), "/") {
		if strings.EqualFold(strings.TrimRight(c, ". "), ".git") {
			return true
		}
	}
	return false
}

// sameOrBelow reports whether path is dir or lies below it. It compares file identities, so a path naming
// dir in other letter case or through another alias still counts; path's own symlinks must be
// resolved already, and it may not exist yet.
func sameOrBelow(path, dir string) bool {
	if dir == "" {
		return false
	}
	di, err := os.Stat(dir)
	if err != nil {
		return false
	}
	for p := path; ; {
		if fi, err := os.Stat(p); err == nil && os.SameFile(fi, di) {
			return true
		}
		parent := filepath.Dir(p)
		if parent == p {
			return false
		}
		p = parent
	}
}

// diskState reads the file a save replaces; a missing file is no error.
func diskState(path string) (savedFile, []byte, fs.FileMode, error) {
	fi, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return savedFile{}, nil, 0, nil
	}
	if err != nil {
		return savedFile{}, nil, 0, err
	}
	if !fi.Mode().IsRegular() {
		return savedFile{}, nil, 0, errors.New("not a regular file")
	}
	st := savedFile{Exists: true, Stamp: fileStamp(fi), Mtime: fi.ModTime().UnixMilli(), Size: fi.Size()}
	if fi.Size() > git.MaxFileSize {
		return st, nil, fi.Mode().Perm(), nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return savedFile{}, nil, 0, err
	}
	st.Hash = lsp.ContentHash(data)
	return st, data, fi.Mode().Perm(), nil
}

// newFileMode is the mode of a new file in dir: readable like the directory, writable by its owner
// only, never executable (0644 in a 0755 directory, 0600 in a 0700 one).
func newFileMode(dir string) fs.FileMode {
	fi, err := os.Stat(dir)
	if err != nil {
		return 0o644
	}
	return fi.Mode().Perm() & 0o644
}

// ReplaceFile writes data to path through a temporary file in the same directory, an fsync and a
// rename, so readers see the old or the new content, never a mix, and a crash leaves one of them.
// check runs just before the rename and can still call it off. It returns the new file's info (a
// rename keeps the inode and mtime).
func ReplaceFile(path string, data []byte, mode fs.FileMode, check func() error) (fs.FileInfo, error) {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*.cbsave")
	if err != nil {
		return nil, err
	}
	defer os.Remove(f.Name()) // fails harmlessly once renamed
	_, err = f.Write(data)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	var fi fs.FileInfo
	if err == nil {
		fi, err = f.Stat()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = check()
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		return nil, err
	}
	syncDir(filepath.Dir(path))
	return fi, nil
}

// ---- stat ----

// statEntry is a file's stamp, for clients polling for files that changed on disk.
type statEntry struct {
	Path   string `json:"path"`
	Exists bool   `json:"exists"`
	Stamp  string `json:"stamp,omitempty"`
	Mtime  int64  `json:"mtime,omitempty"`
	Size   int64  `json:"size"`
}

// handleStat reports the stamp of each path (path repeats; paths takes several per value, separated
// by newlines), so a client polls cheaply and reloads only the files that changed. Paths must lie
// in a project, GOROOT or the module cache, or be documents of docs_dir or of a ticket space's docs
// folder, like the files GET /api/file serves, whether or not they exist.
func (s *Server) handleStat(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if _, err := s.editProject(q); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if _, err := requestClient(q); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	paths := statPaths(q)
	if len(paths) > maxStatPaths {
		httpx.HTTPErr(w, http.StatusBadRequest, fmt.Errorf("at most %d paths", maxStatPaths))
		return
	}
	roots := s.readableRoots()
	res := []statEntry{}
	for _, path := range paths {
		if !filepath.IsAbs(path) || (!roots.allow(path) && !s.sharedDoc(path)) {
			httpx.HTTPErr(w, http.StatusForbidden, fmt.Errorf("path outside of projects: %s", path))
			return
		}
		e := statEntry{Path: path}
		if fi, err := os.Stat(path); err == nil {
			e = statEntry{Path: path, Exists: true, Stamp: fileStamp(fi), Mtime: fi.ModTime().UnixMilli(), Size: fi.Size()}
		}
		res = append(res, e)
	}
	httpx.WriteJSON(w, res)
}

// statPaths collects the paths of a stat request. A paths value may also list several, separated by
// newlines, or by commas as URLSearchParams writes an array (absolute paths, so a comma followed by
// a slash starts the next one).
func statPaths(q url.Values) []string {
	paths := slices.Clone(q["path"])
	for _, v := range q["paths"] {
		for _, line := range strings.Split(v, "\n") {
			for i := strings.Index(line, ",/"); i >= 0; i = strings.Index(line, ",/") {
				paths = append(paths, line[:i])
				line = line[i+1:]
			}
			if line != "" {
				paths = append(paths, line)
			}
		}
	}
	return paths
}

// readRootSet is the resolved roots files may be read from.
type readRootSet []string

func (s *Server) readableRoots() readRootSet {
	var roots readRootSet
	for _, root := range append(slices.Clone(s.ReadRoots), s.projectPaths()...) {
		if root == "" {
			continue
		}
		if rr, err := filepath.EvalSymlinks(root); err == nil {
			roots = append(roots, rr)
		}
	}
	return roots
}

func (s *Server) projectPaths() []string {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	roots := make([]string, 0, len(s.Projects))
	for _, p := range s.Projects {
		roots = append(roots, p.Cfg.Path)
	}
	return roots
}

// allow reports whether path lies in one of the roots once resolved; a path that does not exist
// resolves through its deepest existing ancestor.
func (roots readRootSet) allow(path string) bool {
	real, err := resolveExisting(path)
	if err != nil {
		return false
	}
	for _, root := range roots {
		if real == root || strings.HasPrefix(real, root+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

func resolveExisting(path string) (string, error) {
	var tail []string
	for p := filepath.Clean(path); ; {
		real, err := filepath.EvalSymlinks(p)
		if err == nil {
			return filepath.Join(append([]string{real}, tail...)...), nil
		}
		parent := filepath.Dir(p)
		if !errors.Is(err, fs.ErrNotExist) || parent == p {
			return "", err
		}
		tail = append([]string{filepath.Base(p)}, tail...)
		p = parent
	}
}

// ---- buffers ----

// handleBuffer takes a client's unsaved content of path (the raw body) at its version v, for gopls
// to see instead of the file on disk. A client sends its whole buffer, debounced, while its editor
// is dirty, one request at a time per file, and deletes the buffer once the editor is clean again.
// Only files gopls reads are kept.
func (s *Server) handleBuffer(w http.ResponseWriter, r *http.Request) {
	if !editableBody(r) {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("send the content as a text/plain body with the parameters in the URL"))
		return
	}
	q := r.URL.Query()
	p, err := s.editProject(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	client, err := requestClient(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	clean, _, err := s.writablePath(p, q.Get("path"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	v, err := clientVersion(q, "v", "version")
	if err != nil || v <= 0 {
		httpx.HTTPErr(w, http.StatusBadRequest, errors.New("bad version: want v > 0, the editor's version id"))
		return
	}
	data, code, err := readTextBody(w, r)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	if !goplsFile(clean) {
		httpx.WriteJSON(w, map[string]any{"version": v, "kept": false})
		return
	}
	l, err := p.gopls()
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	st := p.editing()
	st.setBuffer(client, clean, v, data)
	st.setView(client)
	if l.IsReady() { // else gopls gets the view once it is initialized (started)
		st.ensureView(l)
		_ = l.Sync(clean)
	}
	httpx.WriteJSON(w, map[string]any{"version": v, "kept": true})
}

// handleCloseBuffer drops the client's buffers of path (repeated), or all of them with all=1, so a
// page going away closes its buffers in one keepalive request; with all=1 and no project, in every
// project. gopls reads those files from disk again at once. With v, a buffer newer than v stays.
func (s *Server) handleCloseBuffer(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	client, err := requestClient(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	upTo, err := clientVersion(q, "v", "version")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	all := q.Get("all") == "1"
	var paths []string
	for _, path := range q["path"] {
		if !filepath.IsAbs(path) {
			httpx.HTTPErr(w, http.StatusBadRequest, errors.New("path must be absolute"))
			return
		}
		paths = append(paths, filepath.Clean(path))
	}
	var states []*editState
	if q.Get("project") == "" && all {
		for _, root := range s.projectPaths() {
			states = append(states, editOf(root))
		}
	} else {
		p, err := s.editProject(q)
		if err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		states = append(states, p.editing())
	}
	closed := false
	for _, st := range states {
		if all {
			closed = st.closeClient(client) || closed
		}
		for _, path := range paths {
			closed = st.closeBuffer(client, path, upTo) || closed
		}
	}
	httpx.WriteJSON(w, map[string]bool{"ok": closed})
}

// ---- formatting ----

type textEdit struct {
	Range   lsp.LSPRange `json:"range"`
	NewText string       `json:"newText"`
}

// formatResp holds the edits that format a buffer. Edits is one batch of edits to the request's
// text, for Monaco's pushEditOperations; Steps are gopls's own edits, where each step applies to the
// text the one before produced. Hash is the formatted text's, to check the result against.
type formatResp struct {
	Version int          `json:"version"`
	Edits   []textEdit   `json:"edits"`
	Steps   [][]textEdit `json:"steps"`
	Hash    string       `json:"hash"`
	Error   string       `json:"error,omitempty"` // a step that failed (a syntax error, say); the others still apply
}

// handleFormat computes the edits that organize the imports of a Go buffer (the raw body, at the
// client's version v) and gofmt it, like format on save in VS Code. It writes nothing: the client
// applies the edits as one undo step if its editor is still at v, and then saves.
func (s *Server) handleFormat(w http.ResponseWriter, r *http.Request) {
	if !editableBody(r) {
		httpx.HTTPErr(w, http.StatusUnsupportedMediaType, errors.New("send the content as a text/plain body with the parameters in the URL"))
		return
	}
	q := r.URL.Query()
	p, err := s.editProject(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	client, err := requestClient(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	clean, _, err := s.writablePath(p, q.Get("path"))
	if err != nil {
		httpx.HTTPErr(w, http.StatusForbidden, err)
		return
	}
	version, err := clientVersion(q, "v", "version")
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	text, code, err := readTextBody(w, r)
	if err != nil {
		httpx.HTTPErr(w, code, err)
		return
	}
	if !isGoFile(clean) {
		httpx.WriteJSON(w, formatResp{Version: version, Edits: []textEdit{}, Steps: [][]textEdit{}, Hash: lsp.ContentHash(text)})
		return
	}
	l, err := p.gopls()
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, err)
		return
	}
	p.editing().setView(client)
	ctx, cancel := reqCtx(r, formatTimeout)
	defer cancel()
	httpx.WriteJSON(w, formatGo(ctx, l, clean, text, version))
}

// formatGo runs gopls's organize imports, then gopls's formatting on the result. gopls holds the text
// being formatted in the meantime, while other syncs of the file wait; afterwards the file gets back
// the content of the view, so no client's buffer is overwritten.
func formatGo(ctx context.Context, l *lsp.LSPClient, path string, text []byte, version int) formatResp {
	res := formatResp{Version: version, Edits: []textEdit{}, Steps: [][]textEdit{}, Hash: lsp.ContentHash(text)}
	if bytes.IndexByte(text, '\r') >= 0 {
		// gofmt writes LF, so it would rewrite every line, and Monaco can't address the CRs to remove
		res.Error = "not formatted: the file has CRLF line endings"
		return res
	}
	t, err := l.Transient(ctx, path)
	if err != nil {
		res.Error = "format: " + err.Error()
		return res
	}
	defer t.Release()
	orig := text
	var errs []string
	if err := t.Set(text); err != nil {
		res.Error = "format: " + err.Error()
		return res
	}
	step := func(edits []textEdit) bool {
		if len(edits) == 0 {
			return false
		}
		next, err := applyEdits(text, edits)
		if err != nil {
			errs = append(errs, err.Error())
			return false
		}
		res.Steps = append(res.Steps, edits)
		text = next
		return true
	}
	uri := lsp.PathToURI(path)
	var actions []struct {
		Kind string         `json:"kind"`
		Edit *workspaceEdit `json:"edit"`
	}
	params := map[string]any{"textDocument": map[string]any{"uri": uri}, "range": lsp.LSPRange{},
		"context": map[string]any{"diagnostics": []any{}, "only": []string{"source.organizeImports"}, "triggerKind": 1}}
	if err := l.Request(ctx, "textDocument/codeAction", params, &actions); err != nil {
		errs = append(errs, "organize imports: "+err.Error())
	}
	for _, a := range actions {
		if a.Kind == "source.organizeImports" && a.Edit != nil {
			if step(a.Edit.editsOf(path)) {
				if err := t.Set(text); err != nil {
					errs = append(errs, "format: "+err.Error())
				}
			}
			break
		}
	}
	var edits []textEdit
	params = map[string]any{"textDocument": map[string]any{"uri": uri}, "options": map[string]any{"tabSize": 4, "insertSpaces": false}}
	if err := l.Request(ctx, "textDocument/formatting", params, &edits); err != nil {
		errs = append(errs, "format: "+err.Error())
	}
	step(edits)
	res.Edits = lineEdits(orig, text)
	res.Hash = lsp.ContentHash(text)
	res.Error = strings.Join(errs, "; ")
	return res
}

type workspaceEdit struct {
	Changes         map[string][]textEdit `json:"changes"`
	DocumentChanges []struct {
		TextDocument *struct {
			URI string `json:"uri"`
		} `json:"textDocument"`
		Edits []textEdit `json:"edits"`
	} `json:"documentChanges"`
}

// editsOf returns the edits of the file at path.
func (e *workspaceEdit) editsOf(path string) []textEdit {
	var res []textEdit
	for uri, edits := range e.Changes {
		if lsp.URIToPath(uri) == path {
			res = append(res, edits...)
		}
	}
	for _, dc := range e.DocumentChanges {
		if dc.TextDocument != nil && lsp.URIToPath(dc.TextDocument.URI) == path {
			res = append(res, dc.Edits...)
		}
	}
	return res
}

// applyEdits applies LSP text edits (0-based lines, UTF-16 columns, ranges into the original text)
// to text. Edits at the same position apply in their order.
func applyEdits(text []byte, edits []textEdit) ([]byte, error) {
	starts := []int{0}
	for i, c := range text {
		if c == '\n' {
			starts = append(starts, i+1)
		}
	}
	offset := func(p lsp.LSPPos) (int, error) {
		if p.Line < 0 || p.Line >= len(starts) || p.Character < 0 {
			return 0, fmt.Errorf("position %d:%d outside the text", p.Line, p.Character)
		}
		i, end := starts[p.Line], len(text)
		if p.Line+1 < len(starts) {
			end = starts[p.Line+1] - 1
		}
		for units := 0; units < p.Character && i < end; {
			r, size := utf8.DecodeRune(text[i:])
			units += utf16.RuneLen(r)
			i += size
		}
		return i, nil
	}
	type span struct {
		start, end int
		text       string
	}
	spans := make([]span, len(edits))
	for k, e := range edits {
		start, err := offset(e.Range.Start)
		if err != nil {
			return nil, err
		}
		end, err := offset(e.Range.End)
		if err != nil {
			return nil, err
		}
		if end < start {
			return nil, errors.New("edit ends before it starts")
		}
		spans[k] = span{start, end, e.NewText}
	}
	sort.SliceStable(spans, func(i, j int) bool { return spans[i].start < spans[j].start })
	var out bytes.Buffer
	last := 0
	for _, sp := range spans {
		if sp.start < last {
			return nil, errors.New("overlapping edits")
		}
		out.Write(text[last:sp.start])
		out.WriteString(sp.text)
		last = sp.end
	}
	out.Write(text[last:])
	return out.Bytes(), nil
}

// lineEdits returns edits that turn a into b, a run of whole lines each, as positions in a. When
// more than maxDiffLines lines differ, one edit replaces the block between the common start and end.
func lineEdits(a, b []byte) []textEdit {
	al, bl := splitAfterEOL(a), splitAfterEOL(b)
	pre := 0
	for pre < len(al) && pre < len(bl) && al[pre] == bl[pre] {
		pre++
	}
	suf := 0
	for suf < len(al)-pre && suf < len(bl)-pre && al[len(al)-1-suf] == bl[len(bl)-1-suf] {
		suf++
	}
	x, y := al[pre:len(al)-suf], bl[pre:len(bl)-suf]
	hunks := myersLines(x, y)
	if hunks == nil {
		hunks = [][4]int{{0, len(x), 0, len(y)}}
	}
	pos := func(i int) lsp.LSPPos {
		if i < len(al) || len(al) == 0 || strings.HasSuffix(al[len(al)-1], "\n") {
			return lsp.LSPPos{Line: i, Character: 0}
		}
		return lsp.LSPPos{Line: len(al) - 1, Character: utf16Len(al[len(al)-1])}
	}
	edits := []textEdit{}
	for _, h := range hunks {
		edits = append(edits, textEdit{lsp.LSPRange{Start: pos(pre + h[0]), End: pos(pre + h[1])}, strings.Join(y[h[2]:h[3]], "")})
	}
	return edits
}

// splitAfterEOL splits text after each line break, keeping them.
func splitAfterEOL(text []byte) []string {
	var lines []string
	for len(text) > 0 {
		i := bytes.IndexByte(text, '\n') + 1
		if i == 0 {
			i = len(text)
		}
		lines = append(lines, string(text[:i]))
		text = text[i:]
	}
	return lines
}

// myersLines returns the runs of lines that differ between a and b, as {aStart, aEnd, bStart, bEnd},
// using Myers' algorithm; nil when more than maxDiffLines lines differ.
func myersLines(a, b []string) [][4]int {
	n, m := len(a), len(b)
	if n+m == 0 {
		return [][4]int{}
	}
	limit := min(n+m, maxDiffLines)
	off := limit + 1 // v[off+k] is the furthest x reached on diagonal k
	v := make([]int, 2*limit+3)
	var trace [][]int // trace[d] is v before round d
	for d := 0; d <= limit; d++ {
		trace = append(trace, slices.Clone(v))
		for k := -d; k <= d; k += 2 {
			var x int
			if k == -d || k != d && v[off+k-1] < v[off+k+1] {
				x = v[off+k+1]
			} else {
				x = v[off+k-1] + 1
			}
			y := x - k
			for x < n && y < m && a[x] == b[y] {
				x++
				y++
			}
			v[off+k] = x
			if x >= n && y >= m {
				return myersHunks(trace, off, d, n, m)
			}
		}
	}
	return nil
}

// myersHunks walks a Myers trace back from (n, m) and joins adjacent edits into runs.
func myersHunks(trace [][]int, off, d, n, m int) [][4]int {
	type edit struct {
		del  bool // a deletion of a[x]; else an insertion of b[y]
		x, y int
	}
	var edits []edit
	x, y := n, m
	for ; d > 0; d-- {
		v := trace[d]
		k := x - y
		prevK := k - 1
		if k == -d || k != d && v[off+k-1] < v[off+k+1] {
			prevK = k + 1
		}
		prevX := v[off+prevK]
		prevY := prevX - prevK
		for x > prevX && y > prevY {
			x, y = x-1, y-1
		}
		edits = append(edits, edit{del: x != prevX, x: prevX, y: prevY})
		x, y = prevX, prevY
	}
	slices.Reverse(edits)
	hunks := [][4]int{}
	for _, e := range edits {
		ex, ey := e.x, e.y+1
		if e.del {
			ex, ey = e.x+1, e.y
		}
		if h := len(hunks) - 1; h >= 0 && hunks[h][1] == e.x && hunks[h][3] == e.y {
			hunks[h][1], hunks[h][3] = ex, ey
		} else {
			hunks = append(hunks, [4]int{e.x, ex, e.y, ey})
		}
	}
	return hunks
}

// ---- diagnostics ----

// diagStore keeps the latest diagnostics gopls published for each file of a root. Every change gets
// the next sequence number, so a client asks for what changed since the last number it saw, and can
// wait for it (a long poll). The epoch changes with every Workbench process, so a client that
// outlived a restart starts over instead of waiting for numbers it already saw.
type diagStore struct {
	mu      sync.Mutex
	epoch   string
	seq     int64
	files   map[string]*diagFile
	changed chan struct{} // closed and replaced on every change
}

// diagFile is gopls's diagnostics of one file, for the content they were computed for: the buffer of
// client at its version, or with version 0 the file on disk. hash is that content's; it is empty
// when gopls read a file it did not have open itself. view is the client whose unsaved buffers gopls
// had meanwhile, empty when it had none.
type diagFile struct {
	Path        string            `json:"path"`
	Version     int               `json:"version"`
	Client      string            `json:"client,omitempty"`
	Hash        string            `json:"hash,omitempty"`
	View        string            `json:"view,omitempty"`
	Diagnostics []json.RawMessage `json:"diagnostics"` // LSP Diagnostic objects as gopls sent them
	seq         int64
}

type diagResult struct {
	Epoch string     `json:"epoch"`
	Seq   int64      `json:"seq"`
	Reset bool       `json:"reset,omitempty"` // forget all diagnostics shown so far; files lists all current ones
	Files []diagFile `json:"files"`
}

func newDiagStore() *diagStore {
	return &diagStore{epoch: textx.RandomHex(4), files: map[string]*diagFile{}, changed: make(chan struct{})}
}

func (d *diagStore) put(path, client string, version int, hash, view string, diags []json.RawMessage) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.seq++
	d.files[path] = &diagFile{Path: path, Version: version, Client: client, Hash: hash, View: view, Diagnostics: diags, seq: d.seq}
	close(d.changed)
	d.changed = make(chan struct{})
}

// clear empties every file's diagnostics, for a gopls that stopped or was replaced.
func (d *diagStore) clear() {
	d.mu.Lock()
	defer d.mu.Unlock()
	n := 0
	for _, f := range d.files {
		if len(f.Diagnostics) > 0 {
			d.seq++
			f.Version, f.Client, f.Hash, f.View, f.Diagnostics, f.seq = 0, "", "", "", []json.RawMessage{}, d.seq
			n++
		}
	}
	if n > 0 {
		close(d.changed)
		d.changed = make(chan struct{})
	}
}

// since returns the files that changed after seq (path filters to one file), and a channel closed at
// the next change. A client starting over (seq 0, or another epoch) gets every file with diagnostics.
func (d *diagStore) since(epoch string, seq int64, path string) (diagResult, <-chan struct{}) {
	d.mu.Lock()
	defer d.mu.Unlock()
	res := diagResult{Epoch: d.epoch, Seq: d.seq, Files: []diagFile{}}
	if epoch != d.epoch {
		res.Reset, seq = epoch != "", 0
	}
	for _, f := range d.files {
		if f.seq > seq && (path == "" || f.Path == path) && (seq > 0 || len(f.Diagnostics) > 0) {
			res.Files = append(res.Files, *f)
		}
	}
	sort.Slice(res.Files, func(i, j int) bool { return res.Files[i].Path < res.Files[j].Path })
	return res, d.changed
}

// handleDiagnostics answers what changed since the client's seq, waiting up to wait seconds for a
// change when nothing did. A client skips entries whose view is another client's; it applies the
// others to a model with unsaved edits when client and version are its own, and to a clean one when
// hash is the content it loaded (no hash: version 0). The poll keeps the polling client's buffers
// alive, or with touch= (repeated) and no client, those of the paths it names.
func (s *Server) handleDiagnostics(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p, err := s.editProject(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	client, err := requestClient(q)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	st := p.editing()
	st.touch(client, q["touch"])
	defer noteClient(client) // a long poll keeps its client alive
	seq, _ := strconv.ParseInt(q.Get("since"), 10, 64)
	wait, _ := strconv.Atoi(q.Get("wait"))
	timer := time.NewTimer(min(time.Duration(max(wait, 0))*time.Second, maxDiagWait))
	defer timer.Stop()
	d := st.diags
	for {
		res, changed := d.since(q.Get("epoch"), seq, q.Get("path"))
		if len(res.Files) > 0 || res.Reset || wait <= 0 {
			httpx.WriteJSON(w, res)
			return
		}
		select {
		case <-changed:
		case <-timer.C:
			httpx.WriteJSON(w, res)
			return
		case <-r.Context().Done():
			return
		}
	}
}

// ---- helpers ----

// editableBody reports whether a request body is content the editing routes take: text/plain in UTF-8,
// application/octet-stream or untyped. Form bodies in particular are refused: parsing a form would
// read the body as parameters, and a save would write an empty file.
func editableBody(r *http.Request) bool {
	ct := r.Header.Get("Content-Type")
	if ct == "" {
		return true
	}
	mt, params, err := mime.ParseMediaType(ct)
	if err != nil {
		return false
	}
	switch mt {
	case "text/plain":
		cs := params["charset"]
		return cs == "" || strings.EqualFold(cs, "utf-8") || strings.EqualFold(cs, "utf8")
	case "application/octet-stream":
		return true
	}
	return false
}

// readTextBody reads a request body holding a file's content: at most MaxFileSize bytes of text.
func readTextBody(w http.ResponseWriter, r *http.Request) ([]byte, int, error) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, git.MaxFileSize))
	var tooBig *http.MaxBytesError
	switch {
	case errors.As(err, &tooBig):
		return nil, http.StatusRequestEntityTooLarge, fmt.Errorf("content is larger than %d bytes", git.MaxFileSize)
	case err != nil:
		return nil, http.StatusBadRequest, err
	case !isTextData(data):
		return nil, http.StatusBadRequest, errors.New("content is not UTF-8 text")
	}
	return data, 0, nil
}

// isTextData reports whether data is shown, and can be saved, as text: valid UTF-8 with no NUL byte near
// the start, the rule GET /api/file applies.
func isTextData(data []byte) bool {
	return utf8.Valid(data) && bytes.IndexByte(data[:min(len(data), 8000)], 0) < 0
}

// eolOf names a text's line breaks as Monaco sees them: "lf", "crlf", "mixed", or "" without any. A
// lone CR is a line break to Monaco too. Monaco turns all of a mixed file's line breaks into its most
// common one, so saving such a file rewrites the others.
func eolOf(data []byte) string {
	crlf := bytes.Count(data, []byte("\r\n"))
	lf := bytes.Count(data, []byte("\n")) - crlf
	cr := bytes.Count(data, []byte("\r")) - crlf
	switch {
	case crlf+lf+cr == 0:
		return ""
	case cr > 0 || crlf > 0 && lf > 0:
		return "mixed"
	case crlf > 0:
		return "crlf"
	}
	return "lf"
}

// goplsFile reports whether gopls reads path: Go files and the module files.
func goplsFile(path string) bool {
	switch filepath.Base(path) {
	case "go.mod", "go.work", "go.sum":
		return true
	}
	return isGoFile(path)
}

// generatedGo reports whether Go source carries the "Code generated ... DO NOT EDIT." marker before
// its package clause, like isGenerated.
func generatedGo(data []byte) bool {
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 64*1024), 64*1024)
	for i := 0; i < 40 && sc.Scan(); i++ {
		line := sc.Text()
		if generatedRe.MatchString(line) {
			return true
		}
		if strings.HasPrefix(line, "package ") {
			return false
		}
	}
	return false
}

// importPath returns the import path of the package of the Go file at path, from the nearest go.mod
// above it, or "" outside a module. GOROOT's packages are the std module's, imported without it.
func goImportPath(path string) string {
	pkg := filepath.Dir(path)
	for dir := pkg; ; dir = filepath.Dir(dir) {
		if m, ok := git.ReadGoMod(filepath.Join(dir, "go.mod")); ok {
			rel, err := filepath.Rel(dir, pkg)
			switch {
			case err != nil:
				return ""
			case rel == ".":
				return m[0]
			case m[0] == "std":
				return filepath.ToSlash(rel)
			}
			return m[0] + "/" + filepath.ToSlash(rel)
		}
		if dir == filepath.Dir(dir) {
			return ""
		}
	}
}

// noteReviewEdit tells a server's reviews that a save wrote path in the project at root, so that
// the next review round names it among the reviewer's own edits.
func noteReviewEdit(s *Server, root, path string) {
	if rv := ReviewsOf(s); rv != nil {
		rv.Edited(root, path)
	}
}
