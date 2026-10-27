package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeLSP is the gopls end of an lspClient's pipes. It records every message Workbench sends,
// answers requests from results (keyed by method; null otherwise) and sends notifications back.
type fakeLSP struct {
	t        *testing.T
	toClient io.Writer
	wmu      sync.Mutex
	msgs     chan rpcMsg
	mu       sync.Mutex
	results  map[string]any
	hold     map[string]chan struct{} // a request of the method waits for the channel before it is answered
}

func newFakeLSP(t *testing.T, hooks lspHooks, results map[string]any) (*lspClient, *fakeLSP) {
	t.Helper()
	fromClient, clientIn := io.Pipe()
	clientOut, toClient := io.Pipe()
	l := newLSPClient(t.TempDir(), clientIn, hooks)
	close(l.ready)
	f := &fakeLSP{t: t, toClient: toClient, msgs: make(chan rpcMsg, 1024), results: results, hold: map[string]chan struct{}{}}
	go l.readLoop(bufio.NewReader(clientOut))
	go f.serve(bufio.NewReader(fromClient))
	t.Cleanup(func() {
		clientIn.Close()
		toClient.Close()
	})
	return l, f
}

func (f *fakeLSP) setResult(method string, v any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.results == nil {
		f.results = map[string]any{}
	}
	f.results[method] = v
}

// holdRequests makes requests of method wait until the returned func runs.
func (f *fakeLSP) holdRequests(method string) func() {
	ch := make(chan struct{})
	f.mu.Lock()
	f.hold[method] = ch
	f.mu.Unlock()
	return func() { close(ch) }
}

func (f *fakeLSP) serve(r *bufio.Reader) {
	for {
		length := -1
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			line = strings.TrimSpace(line)
			if line == "" && length >= 0 {
				break
			}
			if v, ok := strings.CutPrefix(line, "Content-Length:"); ok {
				length, _ = strconv.Atoi(strings.TrimSpace(v))
			}
		}
		body := make([]byte, length)
		if _, err := io.ReadFull(r, body); err != nil {
			return
		}
		var m rpcMsg
		if json.Unmarshal(body, &m) != nil {
			continue
		}
		f.msgs <- m
		if m.ID != nil {
			f.mu.Lock()
			res, hold := f.results[m.Method], f.hold[m.Method]
			f.mu.Unlock()
			go func() {
				if hold != nil {
					<-hold
				}
				f.write(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": res})
			}()
		}
	}
}

func (f *fakeLSP) write(v any) {
	data, _ := json.Marshal(v)
	f.wmu.Lock()
	defer f.wmu.Unlock()
	fmt.Fprintf(f.toClient, "Content-Length: %d\r\n\r\n%s", len(data), data)
}

func (f *fakeLSP) notify(method string, params any) {
	f.write(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
}

// expect returns the params of the next message Workbench sent, which must be method.
func (f *fakeLSP) expect(method string) map[string]any {
	f.t.Helper()
	select {
	case m := <-f.msgs:
		if m.Method != method {
			f.t.Fatalf("got %s %s, want %s", m.Method, m.Params, method)
		}
		var params map[string]any
		_ = json.Unmarshal(m.Params, &params)
		return params
	case <-time.After(5 * time.Second):
		f.t.Fatalf("no %s", method)
	}
	return nil
}

// drain discards what Workbench sends until it pauses.
func (f *fakeLSP) drain() {
	for {
		select {
		case <-f.msgs:
		case <-time.After(100 * time.Millisecond):
			return
		}
	}
}

// quiet fails if Workbench sends anything within a moment.
func (f *fakeLSP) quiet() {
	f.t.Helper()
	select {
	case m := <-f.msgs:
		f.t.Fatalf("unexpected %s %s", m.Method, m.Params)
	case <-time.After(100 * time.Millisecond):
	}
}

// lspDoc returns the version and text of a didOpen or didChange, and its document's URI.
func lspDoc(params map[string]any) (int, string, string) {
	td, _ := params["textDocument"].(map[string]any)
	version, _ := td["version"].(float64)
	uri, _ := td["uri"].(string)
	if text, ok := td["text"].(string); ok {
		return int(version), text, uri
	}
	changes, _ := params["contentChanges"].([]any)
	if len(changes) != 1 {
		return int(version), "", uri
	}
	text, _ := changes[0].(map[string]any)["text"].(string)
	return int(version), text, uri
}

func expectLSPDoc(t *testing.T, f *fakeLSP, method string, version int, text string) {
	t.Helper()
	if v, got, _ := lspDoc(f.expect(method)); v != version || got != text {
		t.Fatalf("%s: version %d %q, want %d %q", method, v, got, version, text)
	}
}

func expectLSPURI(t *testing.T, f *fakeLSP, method, path string) {
	t.Helper()
	if _, _, uri := lspDoc(f.expect(method)); uri != pathToURI(path) {
		t.Fatalf("%s of %s, want %s", method, uri, pathToURI(path))
	}
}

// hookBuffers is a buffer hook for an lspClient without a project.
type hookBuffers struct {
	mu sync.Mutex
	m  map[string]bufferSnap
}

func (b *hookBuffers) set(path, owner, text string, version int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.m == nil {
		b.m = map[string]bufferSnap{}
	}
	b.m[path] = bufferSnap{[]byte(text), owner, version, contentHash([]byte(text))}
}

func (b *hookBuffers) drop(path string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.m, path)
}

func (b *hookBuffers) get(path string) (bufferSnap, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	s, ok := b.m[path]
	return s, ok
}

// labelled is one diagnostics payload as the hook received it.
type labelled struct {
	path, owner string
	label       int
	hash        string
	n           int
}

func diagnosticsHook(got chan<- labelled) func(*lspClient, string, string, int, string, []json.RawMessage) {
	return func(_ *lspClient, path, owner string, label int, hash string, d []json.RawMessage) {
		got <- labelled{path, owner, label, hash, len(d)}
	}
}

func nextLabelled(t *testing.T, got <-chan labelled) labelled {
	t.Helper()
	select {
	case d := <-got:
		return d
	case <-time.After(5 * time.Second):
		t.Fatal("no diagnostics")
	}
	return labelled{}
}

func noLabelled(t *testing.T, got <-chan labelled) {
	t.Helper()
	select {
	case d := <-got:
		t.Fatalf("unexpected diagnostics %+v", d)
	case <-time.After(100 * time.Millisecond):
	}
}

var oneDiag = []map[string]any{{"range": lspRange{}, "severity": 1, "message": "boom"}}

func TestLSP_SyncsBuffersAndDiskInOrder(t *testing.T) {
	var bufs hookBuffers
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get}, nil)
	path := filepath.Join(t.TempDir(), "a.go")
	writeFile(t, path, "package a\n")

	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n")
	_ = l.sync(path)
	f.quiet()

	bufs.set(path, "A", "package a // typing\n", 7)
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didChange", 2, "package a // typing\n")
	_ = l.sync(path)
	f.quiet()
	bufs.set(path, "A", "package a // typing more\n", 8)
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didChange", 3, "package a // typing more\n")

	// A Claude session editing the file leaves the buffer alone
	writeFile(t, path, "package a // claude\n")
	_ = l.sync(path)
	f.quiet()

	// Without the buffer gopls mirrors the disk again
	bufs.drop(path)
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didChange", 4, "package a // claude\n")
}

// Content gopls already has is relabelled, not sent again, and its diagnostics take the new label.
func TestLSP_RelabelsContentGoplsHas(t *testing.T) {
	var bufs hookBuffers
	got := make(chan labelled, 10)
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get, diagnostics: diagnosticsHook(got)}, nil)
	path := filepath.Join(t.TempDir(), "a.go")
	writeFile(t, path, "package a\n")
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n")

	bufs.set(path, "A", "package a\n", 4) // typed and undone: the buffer is the file
	_ = l.sync(path)
	f.quiet()
	if doc, _ := l.docOf(path); doc.disk || doc.owner != "A" || doc.label != 4 || doc.version != 1 {
		t.Fatalf("doc = %+v", doc)
	}
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(path), "version": 1, "diagnostics": oneDiag})
	if d := nextLabelled(t, got); d.owner != "A" || d.label != 4 || d.hash != contentHash([]byte("package a\n")) {
		t.Errorf("diagnostics = %+v", d)
	}

	bufs.drop(path)
	_ = l.sync(path) // the disk's stat differs from the buffer's (none), the content doesn't
	f.quiet()
	if doc, _ := l.docOf(path); !doc.disk || doc.owner != "" || doc.label != 0 {
		t.Fatalf("doc = %+v", doc)
	}
}

func TestLSP_ConcurrentSyncsKeepVersionOrder(t *testing.T) {
	var bufs hookBuffers
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get}, nil)
	dir := t.TempDir()
	var wg sync.WaitGroup
	for i := range 20 {
		path := filepath.Join(dir, fmt.Sprintf("f%d.go", i%4))
		bufs.set(path, "A", fmt.Sprintf("package a // %d\n", i), i+1)
		wg.Go(func() { _ = l.sync(path) })
	}
	wg.Wait()
	last := map[string]int{}
	for {
		select {
		case m := <-f.msgs:
			var p map[string]any
			_ = json.Unmarshal(m.Params, &p)
			v, _, uri := lspDoc(p)
			if v != last[uri]+1 {
				t.Fatalf("%s: version %d after %d", uri, v, last[uri])
			}
			last[uri] = v
		case <-time.After(100 * time.Millisecond):
			if len(last) != 4 {
				t.Fatalf("documents %v", last)
			}
			return
		}
	}
}

func TestLSP_LabelsDiagnostics(t *testing.T) {
	var bufs hookBuffers
	got := make(chan labelled, 10)
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get, diagnostics: diagnosticsHook(got)}, nil)
	dir := t.TempDir()
	a, b, c := filepath.Join(dir, "a.go"), filepath.Join(dir, "b.go"), filepath.Join(dir, "c.go")
	writeFile(t, a, "package a\n")
	writeFile(t, b, "package a\n")

	bufs.set(a, "A", "package a // v7\n", 7)
	_ = l.sync(a) // gopls version 1
	f.expect("textDocument/didOpen")
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(a), "version": 1, "diagnostics": oneDiag})
	if d := nextLabelled(t, got); d.path != a || d.owner != "A" || d.label != 7 || d.hash != contentHash([]byte("package a // v7\n")) || d.n != 1 {
		t.Errorf("buffer: %+v", d)
	}

	bufs.set(a, "A", "package a // v8\n", 8)
	_ = l.sync(a) // gopls version 2
	f.expect("textDocument/didChange")
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(a), "version": 1, "diagnostics": oneDiag}) // stale
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(a), "diagnostics": oneDiag})               // from before the open
	_ = l.sync(b)
	f.expect("textDocument/didOpen")
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(b), "version": 1, "diagnostics": []any{}})
	if d := nextLabelled(t, got); d.path != b || d.owner != "" || d.label != 0 || d.hash != contentHash([]byte("package a\n")) {
		t.Errorf("disk document (the stale ones must be dropped): %+v", d)
	}
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(c), "diagnostics": oneDiag})
	if d := nextLabelled(t, got); d.path != c || d.label != 0 || d.hash != "" || d.n != 1 {
		t.Errorf("unopened file: %+v", d)
	}
}

// After a close, late diagnostics of the document's versions describe text gopls no longer has: they
// must not pass for the file on disk.
func TestLSP_DropsDiagnosticsOfClosedDocuments(t *testing.T) {
	var bufs hookBuffers
	got := make(chan labelled, 10)
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get, diagnostics: diagnosticsHook(got)}, nil)
	dir := t.TempDir()
	gone := filepath.Join(dir, "gone.go")
	writeFile(t, gone, "package a\n")
	_ = l.sync(gone)
	f.expect("textDocument/didOpen")
	if err := os.Remove(gone); err != nil {
		t.Fatal(err)
	}
	if err := l.sync(gone); err == nil {
		t.Fatal("syncing a deleted file succeeded")
	}
	expectLSPURI(t, f, "textDocument/didClose", gone)
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(gone), "version": 1, "diagnostics": oneDiag})
	noLabelled(t, got)

	// The same for a document evicted to make room
	first := filepath.Join(dir, "d0.go")
	for i := range maxOpenDocs + 1 {
		path := filepath.Join(dir, fmt.Sprintf("d%d.go", i))
		writeFile(t, path, "package a\n")
		_ = l.sync(path)
		if i == maxOpenDocs {
			expectLSPURI(t, f, "textDocument/didClose", first)
		}
		f.expect("textDocument/didOpen")
	}
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(first), "version": 1, "diagnostics": oneDiag})
	noLabelled(t, got)
	f.notify("textDocument/publishDiagnostics", map[string]any{"uri": pathToURI(first), "diagnostics": oneDiag})
	if d := nextLabelled(t, got); d.path != first || d.label != 0 || d.hash != "" {
		t.Errorf("diagnostics gopls computed from the disk: %+v", d)
	}
}

func TestLSP_EvictsOnlyDiskDocuments(t *testing.T) {
	var bufs hookBuffers
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get}, nil)
	dir := t.TempDir()
	buf := filepath.Join(dir, "buf.go")
	bufs.set(buf, "A", "package a\n", 1)
	_ = l.sync(buf)
	f.expect("textDocument/didOpen")
	first := filepath.Join(dir, "d0.go")
	for i := range maxOpenDocs {
		path := filepath.Join(dir, fmt.Sprintf("d%d.go", i))
		writeFile(t, path, "package a\n")
		_ = l.sync(path)
		if i == maxOpenDocs-1 {
			expectLSPURI(t, f, "textDocument/didClose", first)
		}
		f.expect("textDocument/didOpen")
	}
	if !l.isOpen(buf) || l.isOpen(first) {
		t.Error("the buffer was evicted")
	}
}

// With every open document a buffer, a new one stays open too instead of being evicted at once, so
// Workbench's bookkeeping keeps matching what gopls has open.
func TestLSP_NoEvictionWhenEveryDocumentIsABuffer(t *testing.T) {
	var bufs hookBuffers
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get}, nil)
	dir := t.TempDir()
	for i := range maxOpenDocs {
		path := filepath.Join(dir, fmt.Sprintf("b%d.go", i))
		bufs.set(path, "A", "package a\n", 1)
		_ = l.sync(path)
		f.expect("textDocument/didOpen")
	}
	disk := filepath.Join(dir, "disk.go")
	writeFile(t, disk, "package a\n")
	_ = l.sync(disk)
	expectLSPURI(t, f, "textDocument/didOpen", disk)
	f.quiet()
	if !l.isOpen(disk) {
		t.Fatal("the new document was evicted at once")
	}
	writeFile(t, disk, "package a // changed\n")
	_ = l.sync(disk)
	expectLSPDoc(t, f, "textDocument/didChange", 2, "package a // changed\n") // not a second didOpen
}

// Versions never repeat for a URI, so diagnostics of a closed document's versions can't pass for a
// reopened one's.
func TestLSP_VersionsContinueAfterAClose(t *testing.T) {
	l, f := newFakeLSP(t, lspHooks{}, nil)
	path := filepath.Join(t.TempDir(), "a.go")
	writeFile(t, path, "package a\n")
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n")
	writeFile(t, path, "package a // 2\n")
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didChange", 2, "package a // 2\n")
	_ = os.Remove(path)
	_ = l.sync(path)
	f.expect("textDocument/didClose")
	writeFile(t, path, "package a // back\n")
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didOpen", 3, "package a // back\n")
}

// Formatting holds text of its own in gopls: other syncs of the file wait, eviction skips it, and
// the file gets back its buffer or disk content afterwards.
func TestLSP_TransientHoldsAndRestores(t *testing.T) {
	var bufs hookBuffers
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get}, nil)
	dir := t.TempDir()
	path := filepath.Join(dir, "a.go")
	writeFile(t, path, "package a\n")
	bufs.set(path, "A", "package a // mine\n", 3)
	_ = l.sync(path)
	expectLSPDoc(t, f, "textDocument/didOpen", 1, "package a // mine\n")

	tr, err := l.transient(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if err := tr.set([]byte("package a // formatting\n")); err != nil {
		t.Fatal(err)
	}
	expectLSPDoc(t, f, "textDocument/didChange", 2, "package a // formatting\n")
	if doc, _ := l.docOf(path); doc.owner != "" || doc.label != 0 || doc.disk {
		t.Errorf("transient doc = %+v", doc)
	}
	var synced atomic.Bool
	done := make(chan struct{})
	go func() {
		bufs.set(path, "A", "package a // typed meanwhile\n", 4)
		_ = l.sync(path)
		synced.Store(true)
		close(done)
	}()
	for i := range maxOpenDocs + 1 { // filling the open documents doesn't evict the held one
		other := filepath.Join(dir, fmt.Sprintf("o%d.go", i))
		writeFile(t, other, "package a\n")
		_ = l.sync(other)
	}
	if synced.Load() {
		t.Fatal("a sync of the held file did not wait")
	}
	f.drain() // the others' didOpen and didClose
	if !l.isOpen(path) {
		t.Fatal("the held document was evicted")
	}
	tr.release()
	<-done
	expectLSPDoc(t, f, "textDocument/didChange", 3, "package a // typed meanwhile\n")
	f.quiet()
}

// gopls keeps an open document's text whatever happens to the file, so before a request every open
// document of a file that changed on disk (a Claude session's edit) gets the new text, and one of a
// deleted file is closed, even when the request is about another file.
func TestLSP_RefreshesOpenDocumentsChangedOnDisk(t *testing.T) {
	var bufs hookBuffers
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get}, nil)
	dir := t.TempDir()
	a, b, c, d := filepath.Join(dir, "a.go"), filepath.Join(dir, "b.go"), filepath.Join(dir, "c.go"), filepath.Join(dir, "d.go")
	for _, path := range []string{a, b, c, d} {
		writeFile(t, path, "package a\n")
		_ = l.sync(path)
		f.expect("textDocument/didOpen")
	}
	bufs.set(d, "A", "package a // unsaved\n", 2)
	_ = l.sync(d)
	f.expect("textDocument/didChange")

	writeFile(t, b, "package a // edited by claude\n")
	writeFile(t, d, "package a // claude, under a buffer\n") // the buffer stays
	if err := os.Remove(c); err != nil {
		t.Fatal(err)
	}
	if err := l.call(t.Context(), a, "textDocument/hover", textDocPos(a, 0, 0), nil); err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for range 2 {
		select {
		case m := <-f.msgs:
			var p map[string]any
			_ = json.Unmarshal(m.Params, &p)
			_, text, uri := lspDoc(p)
			got[uriToPath(uri)] = m.Method + " " + text
		case <-time.After(5 * time.Second):
			t.Fatalf("refreshes so far: %v", got)
		}
	}
	if got[b] != "textDocument/didChange package a // edited by claude\n" || got[c] != "textDocument/didClose " {
		t.Errorf("refreshes = %v", got)
	}
	f.expect("textDocument/hover")
	f.quiet()
}

func TestLSP_SavedAndClosed(t *testing.T) {
	var bufs hookBuffers
	l, f := newFakeLSP(t, lspHooks{buffer: bufs.get}, nil)
	dir := t.TempDir()
	a := filepath.Join(dir, "a.go")
	bufs.set(a, "A", "package a\n", 3)
	_ = l.sync(a)
	f.expect("textDocument/didOpen")

	l.saved(a, contentHash([]byte("package a\n")), false)
	f.expect("textDocument/didSave")
	l.saved(a, contentHash([]byte("package a // other\n")), false)
	if ch := f.expect("workspace/didChangeWatchedFiles")["changes"].([]any)[0].(map[string]any); ch["type"] != 2.0 {
		t.Errorf("changed: %v", ch)
	}
	l.saved(filepath.Join(dir, "new.go"), "x", true)
	if ch := f.expect("workspace/didChangeWatchedFiles")["changes"].([]any)[0].(map[string]any); ch["type"] != 1.0 {
		t.Errorf("created: %v", ch)
	}
}

// The stopped hook runs once, at shutdown or when the process exits, whichever comes first.
func TestLSP_StoppedOnce(t *testing.T) {
	var n atomic.Int32
	l, _ := newFakeLSP(t, lspHooks{stopped: func(*lspClient) { n.Add(1) }}, nil)
	l.stopped()
	l.stopped()
	if n.Load() != 1 {
		t.Errorf("stopped ran %d times", n.Load())
	}
}
