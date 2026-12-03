package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const maxOpenDocs = 40

var goplsSettings = map[string]any{
	"semanticTokens": true,
	"hints": map[string]any{
		"parameterNames":         true,
		"compositeLiteralFields": false,
	},
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcMsg struct {
	JSONRPC string           `json:"jsonrpc"`
	ID      *json.RawMessage `json:"id,omitempty"`
	Method  string           `json:"method,omitempty"`
	Params  json.RawMessage  `json:"params,omitempty"`
	Result  json.RawMessage  `json:"result,omitempty"`
	Error   *rpcError        `json:"error,omitempty"`
}

type fileEvent struct {
	URI  string `json:"uri"`
	Type int    `json:"type"`
}

type legend struct {
	TokenTypes     []string `json:"tokenTypes"`
	TokenModifiers []string `json:"tokenModifiers"`
}

// openDoc is what gopls has of an open document: the file on disk as of stat, a client's unsaved
// buffer, or text Workbench holds there for a moment (formatting).
type openDoc struct {
	version int      // the LSP version; Workbench counts it up with every change it sends
	disk    bool     // the content is the file on disk as of stat
	stat    fileStat // of the file on disk, when disk
	owner   string   // the client whose unsaved buffer the content is; "" for disk or transient content
	label   int      // that client's version of the buffer (Monaco's versionId), 0 otherwise
	hash    string   // contentHash of the content
}

// bufferSnap is a client's unsaved content of a file at one of its versions.
type bufferSnap struct {
	text    []byte
	owner   string // the client's id
	version int    // the client's version of text (Monaco's versionId)
	hash    string // contentHash(text)
}

// lspHooks connect a gopls client to Workbench's editing state for its root (editing.go).
type lspHooks struct {
	buffer      func(path string) (bufferSnap, bool)                                                    // the unsaved content gopls should have instead of the file
	ensure      func(l *lspClient)                                                                      // give the ready gopls every buffer it should have, before a request
	diagnostics func(l *lspClient, path, owner string, label int, hash string, diags []json.RawMessage) // gopls's diagnostics, labelled like openDoc
	started     func(l *lspClient)                                                                      // a gopls started for the root
	stopped     func(l *lspClient)                                                                      // it is shutting down or has exited
}

// lspHooksFor gives a gopls started for root its hooks.
var lspHooksFor = func(root string) lspHooks { return lspHooks{} }

type lspClient struct {
	root   string
	cmd    *exec.Cmd
	in     io.WriteCloser
	wmu    sync.Mutex
	syncMu sync.Mutex // one document sync at a time, so versions reach gopls in order
	docMus sync.Map   // uri -> *sync.Mutex held across a sync, or a transient sequence, of that document
	hooks  lspHooks

	nextID   atomic.Int64
	mu       sync.Mutex
	pending  map[int64]chan *rpcMsg
	opened   map[string]*openDoc
	versions map[string]int // the last LSP version sent per uri, kept after a close so versions never repeat
	pins     map[string]int // transient sequences per uri, whose document must not be evicted
	order    []string
	progress map[string]string
	legend   legend
	lastUsed time.Time
	ready    chan struct{}
	dead     chan struct{}
	initErr  error
	stopOnce sync.Once
}

func newLSPClient(root string, in io.WriteCloser, hooks lspHooks) *lspClient {
	return &lspClient{root: root, in: in, hooks: hooks, pending: map[int64]chan *rpcMsg{}, opened: map[string]*openDoc{},
		versions: map[string]int{}, pins: map[string]int{}, progress: map[string]string{}, lastUsed: time.Now(),
		ready: make(chan struct{}), dead: make(chan struct{})}
}

func startGopls(root string, env ...string) (*lspClient, error) {
	bin, err := exec.LookPath("gopls")
	if err != nil {
		bin = filepath.Join(os.Getenv("HOME"), "go", "bin", "gopls")
	}
	cmd := exec.Command(bin)
	cmd.Dir = root
	cmd.Env = append(append(os.Environ(), "GOMEMLIMIT=2GiB"), env...)
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	slog.Info("started gopls", "root", root, "pid", cmd.Process.Pid)
	l := newLSPClient(root, in, lspHooksFor(root))
	l.cmd = cmd
	go l.readLoop(bufio.NewReaderSize(out, 1<<20))
	go func() {
		_ = cmd.Wait()
		close(l.dead)
		l.mu.Lock()
		for id, ch := range l.pending {
			close(ch)
			delete(l.pending, id)
		}
		l.mu.Unlock()
		l.stopped()
		slog.Info("gopls exited", "root", root)
	}()
	if l.hooks.started != nil {
		l.hooks.started(l)
	}
	go l.initialize()
	return l, nil
}

// stopped tells the hooks, once, that this gopls is going away.
func (l *lspClient) stopped() {
	l.stopOnce.Do(func() {
		if l.hooks.stopped != nil {
			l.hooks.stopped(l)
		}
	})
}

func (l *lspClient) initialize() {
	defer close(l.ready)
	params := map[string]any{
		"processId":             os.Getpid(),
		"rootUri":               pathToURI(l.root),
		"workspaceFolders":      []map[string]string{{"uri": pathToURI(l.root), "name": filepath.Base(l.root)}},
		"initializationOptions": goplsSettings,
		"capabilities": map[string]any{
			"general": map[string]any{"positionEncodings": []string{"utf-16"}},
			"window":  map[string]any{"workDoneProgress": true},
			"workspace": map[string]any{
				"configuration":         true,
				"workspaceFolders":      true,
				"didChangeWatchedFiles": map[string]any{"dynamicRegistration": true},
			},
			"textDocument": map[string]any{
				"synchronization":    map[string]any{"didSave": true},
				"publishDiagnostics": map[string]any{"versionSupport": true, "relatedInformation": true, "codeDescriptionSupport": true, "dataSupport": true, "tagSupport": map[string]any{"valueSet": []int{1, 2}}},
				"formatting":         map[string]any{},
				"codeAction":         map[string]any{"codeActionLiteralSupport": map[string]any{"codeActionKind": map[string]any{"valueSet": []string{"quickfix", "source.organizeImports"}}}},
				"hover":              map[string]any{"contentFormat": []string{"markdown", "plaintext"}},
				"definition":         map[string]any{"linkSupport": true},
				"implementation":     map[string]any{"linkSupport": true},
				"references":         map[string]any{},
				"documentSymbol":     map[string]any{"hierarchicalDocumentSymbolSupport": true},
				"inlayHint":          map[string]any{},
				"semanticTokens": map[string]any{
					"requests":                map[string]any{"full": true, "range": true},
					"tokenTypes":              []string{"namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property", "enumMember", "event", "function", "method", "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator", "label"},
					"tokenModifiers":          []string{"declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary"},
					"formats":                 []string{"relative"},
					"multilineTokenSupport":   false,
					"overlappingTokenSupport": false,
				},
			},
		},
	}
	var res struct {
		Capabilities struct {
			SemanticTokensProvider struct {
				Legend legend `json:"legend"`
			} `json:"semanticTokensProvider"`
		} `json:"capabilities"`
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := l.rawCall(ctx, "initialize", params, &res); err != nil {
		l.initErr = err
		slog.Error("gopls initialize failed", "error", err)
		return
	}
	l.legend = res.Capabilities.SemanticTokensProvider.Legend
	l.notify("initialized", map[string]any{})
}

func (l *lspClient) readLoop(r *bufio.Reader) {
	for {
		length := -1
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			line = strings.TrimSpace(line)
			if line == "" {
				break
			}
			if v, ok := strings.CutPrefix(line, "Content-Length:"); ok {
				length, _ = strconv.Atoi(strings.TrimSpace(v))
			}
		}
		if length < 0 {
			continue
		}
		body := make([]byte, length)
		if _, err := io.ReadFull(r, body); err != nil {
			return
		}
		var m rpcMsg
		if err := json.Unmarshal(body, &m); err != nil {
			continue
		}
		switch {
		case m.Method != "" && m.ID != nil:
			go l.handleRequest(&m)
		case m.Method != "":
			l.handleNotification(&m)
		case m.ID != nil:
			var id int64
			if json.Unmarshal(*m.ID, &id) == nil {
				l.mu.Lock()
				ch := l.pending[id]
				delete(l.pending, id)
				l.mu.Unlock()
				if ch != nil {
					ch <- &m
				}
			}
		}
	}
}

func (l *lspClient) handleRequest(m *rpcMsg) {
	var result any
	switch m.Method {
	case "workspace/configuration":
		var p struct {
			Items []json.RawMessage `json:"items"`
		}
		_ = json.Unmarshal(m.Params, &p)
		cfgs := make([]any, len(p.Items))
		for i := range cfgs {
			cfgs[i] = goplsSettings
		}
		result = cfgs
	case "workspace/workspaceFolders":
		result = []map[string]string{{"uri": pathToURI(l.root), "name": filepath.Base(l.root)}}
	}
	l.write(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": result})
}

func (l *lspClient) handleNotification(m *rpcMsg) {
	switch m.Method {
	case "$/progress":
		var p struct {
			Token json.RawMessage `json:"token"`
			Value struct {
				Kind    string `json:"kind"`
				Title   string `json:"title"`
				Message string `json:"message"`
			} `json:"value"`
		}
		if json.Unmarshal(m.Params, &p) != nil {
			return
		}
		tok := string(p.Token)
		l.mu.Lock()
		switch p.Value.Kind {
		case "begin":
			l.progress[tok] = p.Value.Title
		case "report":
			if t, ok := l.progress[tok]; ok && p.Value.Message != "" {
				l.progress[tok] = strings.SplitN(t, ":", 2)[0] + ": " + p.Value.Message
			}
		case "end":
			delete(l.progress, tok)
		}
		l.mu.Unlock()
	case "window/showMessage", "window/logMessage":
		var p struct {
			Type    int    `json:"type"`
			Message string `json:"message"`
		}
		if json.Unmarshal(m.Params, &p) == nil && p.Type == 1 {
			slog.Warn("gopls", "root", l.root, "message", p.Message)
		}
	case "textDocument/publishDiagnostics":
		l.publishDiagnostics(m.Params)
	}
}

// publishDiagnostics hands gopls's diagnostics to the hooks, labelled with the owner, client version
// and hash of the content they were computed for. gopls publishes an open document's diagnostics
// with its version and a closed file's without one, so a payload naming another version than the
// open document's, or a version of a document since closed, describes content gopls no longer has
// and is dropped; gopls publishes again after every change.
func (l *lspClient) publishDiagnostics(params json.RawMessage) {
	var p struct {
		URI         string            `json:"uri"`
		Version     int               `json:"version"`
		Diagnostics []json.RawMessage `json:"diagnostics"`
	}
	if l.hooks.diagnostics == nil || json.Unmarshal(params, &p) != nil {
		return
	}
	owner, label, hash := "", 0, ""
	l.mu.Lock()
	doc := l.opened[p.URI]
	switch {
	case doc != nil && p.Version == doc.version:
		owner, label, hash = doc.owner, doc.label, doc.hash
	case doc != nil || p.Version != 0:
		l.mu.Unlock()
		return
	}
	l.mu.Unlock()
	if p.Diagnostics == nil {
		p.Diagnostics = []json.RawMessage{}
	}
	l.hooks.diagnostics(l, uriToPath(p.URI), owner, label, hash, p.Diagnostics)
}

func (l *lspClient) write(v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	l.wmu.Lock()
	defer l.wmu.Unlock()
	if _, err := fmt.Fprintf(l.in, "Content-Length: %d\r\n\r\n", len(data)); err != nil {
		return err
	}
	_, err = l.in.Write(data)
	return err
}

func (l *lspClient) notify(method string, params any) {
	_ = l.write(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
}

func (l *lspClient) rawCall(ctx context.Context, method string, params, result any) error {
	id := l.nextID.Add(1)
	ch := make(chan *rpcMsg, 1)
	l.mu.Lock()
	l.pending[id] = ch
	l.mu.Unlock()
	if err := l.write(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		return err
	}
	select {
	case m, ok := <-ch:
		if !ok {
			return fmt.Errorf("gopls exited")
		}
		if m.Error != nil {
			return fmt.Errorf("gopls: %s", m.Error.Message)
		}
		if result != nil && len(m.Result) > 0 {
			return json.Unmarshal(m.Result, result)
		}
		return nil
	case <-ctx.Done():
		l.mu.Lock()
		delete(l.pending, id)
		l.mu.Unlock()
		l.notify("$/cancelRequest", map[string]any{"id": id})
		return ctx.Err()
	}
}

// await waits until gopls is initialized.
func (l *lspClient) await(ctx context.Context) error {
	select {
	case <-l.ready:
	case <-ctx.Done():
		return ctx.Err()
	}
	return l.initErr
}

// call waits for initialization, syncs the document at path (if any) and issues the request.
func (l *lspClient) call(ctx context.Context, path, method string, params, result any) error {
	if err := l.await(ctx); err != nil {
		return err
	}
	l.touch()
	l.ensureView()
	l.refreshDisk(path)
	if path != "" {
		if err := l.sync(path); err != nil {
			return err
		}
	}
	return l.rawCall(ctx, method, params, result)
}

// refreshDisk re-syncs the open documents showing a file on disk that changed since (except, which
// the caller syncs): gopls keeps an open document's text whatever happens to the file, and a Claude
// session edits files Workbench knows nothing of. A stat per open document costs far less than an
// answer computed from a stale file.
func (l *lspClient) refreshDisk(except string) {
	type known struct {
		path string
		stat fileStat
	}
	var docs []known
	skip := pathToURI(except)
	l.mu.Lock()
	for uri, doc := range l.opened {
		if doc.disk && uri != skip {
			docs = append(docs, known{uriToPath(uri), doc.stat})
		}
	}
	l.mu.Unlock()
	for _, d := range docs {
		fi, err := os.Stat(d.path)
		if err != nil || (fileStat{fi.ModTime(), fi.Size()}) != d.stat {
			_ = l.sync(d.path) // re-reads the file, or closes the document of a file now gone
		}
	}
}

// request issues a request about documents the caller synced itself (a transient sequence).
func (l *lspClient) request(ctx context.Context, method string, params, result any) error {
	if err := l.await(ctx); err != nil {
		return err
	}
	l.touch()
	return l.rawCall(ctx, method, params, result)
}

// ensureView gives gopls the unsaved buffers it should have before a request reaches it, so a
// gopls that just started (or a client that just asked after another) gets no answer from the disk.
func (l *lspClient) ensureView() {
	if l.hooks.ensure != nil {
		l.hooks.ensure(l)
	}
}

func (l *lspClient) docMu(uri string) *sync.Mutex {
	mu, _ := l.docMus.LoadOrStore(uri, &sync.Mutex{})
	return mu.(*sync.Mutex)
}

// sync makes gopls's copy of path current: the unsaved buffer the hooks give for it, else the file
// on disk, re-sent when its stat changed. A file gone from disk is closed.
func (l *lspClient) sync(path string) error {
	mu := l.docMu(pathToURI(path))
	mu.Lock()
	defer mu.Unlock()
	return l.syncLocked(path, nil)
}

// syncLocked syncs path, with its docMu held, to transient text, or with nil text to what sync
// gives it. Content gopls already has is only relabelled.
func (l *lspClient) syncLocked(path string, transient []byte) error {
	l.syncMu.Lock()
	defer l.syncMu.Unlock()
	uri := pathToURI(path)
	l.mu.Lock()
	doc := l.opened[uri]
	var cur openDoc
	if doc != nil {
		cur = *doc
	}
	l.mu.Unlock()
	var next openDoc
	var content []byte
	if transient != nil {
		next, content = openDoc{hash: contentHash(transient)}, transient
	} else if b, ok := l.bufferOf(path); ok {
		next, content = openDoc{owner: b.owner, label: b.version, hash: b.hash}, b.text
	} else {
		fi, err := os.Stat(path)
		if errors.Is(err, fs.ErrNotExist) && doc != nil {
			l.closeLocked(uri)
		}
		if err != nil {
			return err
		}
		st := fileStat{fi.ModTime(), fi.Size()}
		if doc != nil && cur.disk && cur.stat == st {
			return nil
		}
		if content, err = os.ReadFile(path); err != nil {
			return err
		}
		next = openDoc{disk: true, stat: st, hash: contentHash(content)}
	}
	l.mu.Lock()
	if doc != nil && cur.hash == next.hash {
		next.version = doc.version
		*doc = next
		l.mu.Unlock()
		return nil
	}
	var closeURI string
	if doc == nil {
		closeURI = l.evictLocked()
		doc = &openDoc{}
		l.opened[uri] = doc
		l.order = append(l.order, uri)
	}
	next.version = l.versions[uri] + 1
	l.versions[uri] = next.version
	*doc = next
	l.mu.Unlock()
	if closeURI != "" {
		l.notify("textDocument/didClose", map[string]any{"textDocument": map[string]any{"uri": closeURI}})
	}
	if cur.version == 0 {
		l.notify("textDocument/didOpen", map[string]any{"textDocument": map[string]any{"uri": uri, "languageId": languageID(path), "version": next.version, "text": string(content)}})
	} else {
		l.notify("textDocument/didChange", map[string]any{"textDocument": map[string]any{"uri": uri, "version": next.version}, "contentChanges": []map[string]any{{"text": string(content)}}})
	}
	return nil
}

// evictLocked forgets the oldest document showing the file on disk once maxOpenDocs are open, and
// returns its URI for a didClose. Buffers and pinned documents stay; with nothing else to evict,
// gopls keeps more documents open. Must be called with l.mu held, before the new document is added.
func (l *lspClient) evictLocked() string {
	if len(l.order) < maxOpenDocs {
		return ""
	}
	for i, uri := range l.order {
		if doc := l.opened[uri]; doc != nil && doc.disk && l.pins[uri] == 0 {
			l.order = append(l.order[:i:i], l.order[i+1:]...)
			delete(l.opened, uri)
			return uri
		}
	}
	return ""
}

// closeLocked closes uri in gopls, with syncMu held.
func (l *lspClient) closeLocked(uri string) {
	l.mu.Lock()
	_, ok := l.opened[uri]
	delete(l.opened, uri)
	l.order = slices.DeleteFunc(l.order, func(u string) bool { return u == uri })
	l.mu.Unlock()
	if ok {
		l.notify("textDocument/didClose", map[string]any{"textDocument": map[string]any{"uri": uri}})
	}
}

func (l *lspClient) bufferOf(path string) (bufferSnap, bool) {
	if l.hooks.buffer == nil {
		return bufferSnap{}, false
	}
	return l.hooks.buffer(path)
}

// transientDoc holds gopls's copy of a document on text of Workbench's choosing for a sequence of
// requests (formatting): other syncs of the document wait, and it is not evicted, until release.
type transientDoc struct {
	l    *lspClient
	path string
	uri  string
	mu   *sync.Mutex
}

func (l *lspClient) transient(ctx context.Context, path string) (*transientDoc, error) {
	if err := l.await(ctx); err != nil {
		return nil, err
	}
	l.touch()
	l.ensureView() // before taking the document: giving the view syncs it too
	t := &transientDoc{l: l, path: path, uri: pathToURI(path), mu: l.docMu(pathToURI(path))}
	t.mu.Lock()
	l.mu.Lock()
	l.pins[t.uri]++
	l.mu.Unlock()
	return t, nil
}

// set gives gopls text as the document's content.
func (t *transientDoc) set(text []byte) error {
	return t.l.syncLocked(t.path, text)
}

// release gives the document back the content sync gives it.
func (t *transientDoc) release() {
	_ = t.l.syncLocked(t.path, nil)
	t.l.mu.Lock()
	if t.l.pins[t.uri]--; t.l.pins[t.uri] <= 0 {
		delete(t.l.pins, t.uri)
	}
	t.l.mu.Unlock()
	t.mu.Unlock()
}

// saved tells gopls that path was written with content of hash: a didSave when its open copy is
// exactly that content, else a watched-file change, so gopls compares the disk with its copy.
func (l *lspClient) saved(path, hash string, created bool) {
	uri := pathToURI(path)
	mu := l.docMu(uri)
	mu.Lock()
	defer mu.Unlock()
	l.syncMu.Lock()
	defer l.syncMu.Unlock()
	l.mu.Lock()
	doc := l.opened[uri]
	same := doc != nil && doc.hash == hash
	l.mu.Unlock()
	if same {
		l.notify("textDocument/didSave", map[string]any{"textDocument": map[string]any{"uri": uri}})
		return
	}
	typ := 2
	if created {
		typ = 1
	}
	l.notify("workspace/didChangeWatchedFiles", map[string]any{"changes": []fileEvent{{URI: uri, Type: typ}}})
}

func (l *lspClient) isOpen(path string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.opened[pathToURI(path)] != nil
}

// docOf returns what gopls has of path, if it is open.
func (l *lspClient) docOf(path string) (openDoc, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if doc := l.opened[pathToURI(path)]; doc != nil {
		return *doc, true
	}
	return openDoc{}, false
}

func (l *lspClient) isReady() bool {
	select {
	case <-l.ready:
		return l.initErr == nil
	default:
		return false
	}
}

func (l *lspClient) touch() {
	l.mu.Lock()
	l.lastUsed = time.Now()
	l.mu.Unlock()
}

func (l *lspClient) idle() time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	return time.Since(l.lastUsed)
}

func (l *lspClient) isDead() bool {
	select {
	case <-l.dead:
		return true
	default:
		return false
	}
}

func (l *lspClient) status() string {
	select {
	case <-l.ready:
	default:
		return "starting"
	}
	if l.initErr != nil {
		return "error: " + l.initErr.Error()
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.progress) == 0 {
		return "ready"
	}
	var titles []string
	for _, t := range l.progress {
		titles = append(titles, t)
	}
	sort.Strings(titles)
	return titles[0]
}

func (l *lspClient) shutdown() {
	l.stopped()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = l.rawCall(ctx, "shutdown", nil, nil)
		l.notify("exit", nil)
		select {
		case <-l.dead:
		case <-time.After(5 * time.Second):
			_ = l.cmd.Process.Kill()
		}
	}()
}

func languageID(path string) string {
	switch filepath.Base(path) {
	case "go.mod":
		return "go.mod"
	case "go.work":
		return "go.work"
	case "go.sum":
		return "go.sum"
	}
	return "go"
}

func pathToURI(path string) string {
	return (&url.URL{Scheme: "file", Path: path}).String()
}

func uriToPath(uri string) string {
	u, err := url.Parse(uri)
	if err != nil {
		return strings.TrimPrefix(uri, "file://")
	}
	return u.Path
}

// contentHash identifies a file's content exactly: the base a save names.
func contentHash(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

type fileStat struct {
	mtime time.Time
	size  int64
}

type lspPos struct {
	Line      int `json:"line"`
	Character int `json:"character"`
}

type lspRange struct {
	Start lspPos `json:"start"`
	End   lspPos `json:"end"`
}
