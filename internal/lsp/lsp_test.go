package lsp

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// labelled is one diagnostics payload as the hook received it.
type labelled struct {
	path, owner string
	label       int
	hash        string
	n           int
}

func diagnosticsHook(got chan<- labelled) func(*LSPClient, string, string, int, string, []json.RawMessage) {
	return func(_ *LSPClient, path, owner string, label int, hash string, d []json.RawMessage) {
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

func TestLSP_SyncsBuffersAndDiskInOrder(t *testing.T) {
	var bufs HookBuffers
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get}, nil)
	path := filepath.Join(t.TempDir(), "a.go")
	testkit.WriteFile(t, path, "package a\n")

	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n")
	_ = l.Sync(path)
	f.Quiet()

	bufs.Set(path, "A", "package a // typing\n", 7)
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a // typing\n")
	_ = l.Sync(path)
	f.Quiet()
	bufs.Set(path, "A", "package a // typing more\n", 8)
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didChange", 3, "package a // typing more\n")

	// A Claude session editing the file leaves the buffer alone
	testkit.WriteFile(t, path, "package a // claude\n")
	_ = l.Sync(path)
	f.Quiet()

	// Without the buffer gopls mirrors the disk again
	bufs.drop(path)
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didChange", 4, "package a // claude\n")
}

// Content gopls already has is relabelled, not sent again, and its diagnostics take the new label.
func TestLSP_RelabelsContentGoplsHas(t *testing.T) {
	var bufs HookBuffers
	got := make(chan labelled, 10)
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get, Diagnostics: diagnosticsHook(got)}, nil)
	path := filepath.Join(t.TempDir(), "a.go")
	testkit.WriteFile(t, path, "package a\n")
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n")

	bufs.Set(path, "A", "package a\n", 4) // typed and undone: the buffer is the file
	_ = l.Sync(path)
	f.Quiet()
	if doc, _ := l.DocOf(path); doc.disk || doc.Owner != "A" || doc.Label != 4 || doc.version != 1 {
		t.Fatalf("doc = %+v", doc)
	}
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(path), "version": 1, "diagnostics": OneDiag})
	if d := nextLabelled(t, got); d.owner != "A" || d.label != 4 || d.hash != ContentHash([]byte("package a\n")) {
		t.Errorf("diagnostics = %+v", d)
	}

	bufs.drop(path)
	_ = l.Sync(path) // the disk's stat differs from the buffer's (none), the content doesn't
	f.Quiet()
	if doc, _ := l.DocOf(path); !doc.disk || doc.Owner != "" || doc.Label != 0 {
		t.Fatalf("doc = %+v", doc)
	}
}

func TestLSP_ConcurrentSyncsKeepVersionOrder(t *testing.T) {
	var bufs HookBuffers
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get}, nil)
	dir := t.TempDir()
	var wg sync.WaitGroup
	for i := range 20 {
		path := filepath.Join(dir, fmt.Sprintf("f%d.go", i%4))
		bufs.Set(path, "A", fmt.Sprintf("package a // %d\n", i), i+1)
		wg.Go(func() { _ = l.Sync(path) })
	}
	wg.Wait()
	last := map[string]int{}
	for {
		select {
		case m := <-f.Msgs:
			var p map[string]any
			_ = json.Unmarshal(m.Params, &p)
			v, _, uri := testkit.LSPDoc(p)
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
	var bufs HookBuffers
	got := make(chan labelled, 10)
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get, Diagnostics: diagnosticsHook(got)}, nil)
	dir := t.TempDir()
	a, b, c := filepath.Join(dir, "a.go"), filepath.Join(dir, "b.go"), filepath.Join(dir, "c.go")
	testkit.WriteFile(t, a, "package a\n")
	testkit.WriteFile(t, b, "package a\n")

	bufs.Set(a, "A", "package a // v7\n", 7)
	_ = l.Sync(a) // gopls version 1
	f.Expect("textDocument/didOpen")
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(a), "version": 1, "diagnostics": OneDiag})
	if d := nextLabelled(t, got); d.path != a || d.owner != "A" || d.label != 7 || d.hash != ContentHash([]byte("package a // v7\n")) || d.n != 1 {
		t.Errorf("buffer: %+v", d)
	}

	bufs.Set(a, "A", "package a // v8\n", 8)
	_ = l.Sync(a) // gopls version 2
	f.Expect("textDocument/didChange")
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(a), "version": 1, "diagnostics": OneDiag}) // stale
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(a), "diagnostics": OneDiag})               // from before the open
	_ = l.Sync(b)
	f.Expect("textDocument/didOpen")
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(b), "version": 1, "diagnostics": []any{}})
	if d := nextLabelled(t, got); d.path != b || d.owner != "" || d.label != 0 || d.hash != ContentHash([]byte("package a\n")) {
		t.Errorf("disk document (the stale ones must be dropped): %+v", d)
	}
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(c), "diagnostics": OneDiag})
	if d := nextLabelled(t, got); d.path != c || d.label != 0 || d.hash != "" || d.n != 1 {
		t.Errorf("unopened file: %+v", d)
	}
}

// After a close, late diagnostics of the document's versions describe text gopls no longer has: they
// must not pass for the file on disk.
func TestLSP_DropsDiagnosticsOfClosedDocuments(t *testing.T) {
	var bufs HookBuffers
	got := make(chan labelled, 10)
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get, Diagnostics: diagnosticsHook(got)}, nil)
	dir := t.TempDir()
	gone := filepath.Join(dir, "gone.go")
	testkit.WriteFile(t, gone, "package a\n")
	_ = l.Sync(gone)
	f.Expect("textDocument/didOpen")
	if err := os.Remove(gone); err != nil {
		t.Fatal(err)
	}
	if err := l.Sync(gone); err == nil {
		t.Fatal("syncing a deleted file succeeded")
	}
	ExpectLSPURI(t, f, "textDocument/didClose", gone)
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(gone), "version": 1, "diagnostics": OneDiag})
	noLabelled(t, got)

	// The same for a document evicted to make room
	first := filepath.Join(dir, "d0.go")
	for i := range maxOpenDocs + 1 {
		path := filepath.Join(dir, fmt.Sprintf("d%d.go", i))
		testkit.WriteFile(t, path, "package a\n")
		_ = l.Sync(path)
		if i == maxOpenDocs {
			ExpectLSPURI(t, f, "textDocument/didClose", first)
		}
		f.Expect("textDocument/didOpen")
	}
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(first), "version": 1, "diagnostics": OneDiag})
	noLabelled(t, got)
	f.Notify("textDocument/publishDiagnostics", map[string]any{"uri": PathToURI(first), "diagnostics": OneDiag})
	if d := nextLabelled(t, got); d.path != first || d.label != 0 || d.hash != "" {
		t.Errorf("diagnostics gopls computed from the disk: %+v", d)
	}
}

func TestLSP_EvictsOnlyDiskDocuments(t *testing.T) {
	var bufs HookBuffers
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get}, nil)
	dir := t.TempDir()
	buf := filepath.Join(dir, "buf.go")
	bufs.Set(buf, "A", "package a\n", 1)
	_ = l.Sync(buf)
	f.Expect("textDocument/didOpen")
	first := filepath.Join(dir, "d0.go")
	for i := range maxOpenDocs {
		path := filepath.Join(dir, fmt.Sprintf("d%d.go", i))
		testkit.WriteFile(t, path, "package a\n")
		_ = l.Sync(path)
		if i == maxOpenDocs-1 {
			ExpectLSPURI(t, f, "textDocument/didClose", first)
		}
		f.Expect("textDocument/didOpen")
	}
	if !l.IsOpen(buf) || l.IsOpen(first) {
		t.Error("the buffer was evicted")
	}
}

// With every open document a buffer, a new one stays open too instead of being evicted at once, so
// Workbench's bookkeeping keeps matching what gopls has open.
func TestLSP_NoEvictionWhenEveryDocumentIsABuffer(t *testing.T) {
	var bufs HookBuffers
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get}, nil)
	dir := t.TempDir()
	for i := range maxOpenDocs {
		path := filepath.Join(dir, fmt.Sprintf("b%d.go", i))
		bufs.Set(path, "A", "package a\n", 1)
		_ = l.Sync(path)
		f.Expect("textDocument/didOpen")
	}
	disk := filepath.Join(dir, "disk.go")
	testkit.WriteFile(t, disk, "package a\n")
	_ = l.Sync(disk)
	ExpectLSPURI(t, f, "textDocument/didOpen", disk)
	f.Quiet()
	if !l.IsOpen(disk) {
		t.Fatal("the new document was evicted at once")
	}
	testkit.WriteFile(t, disk, "package a // changed\n")
	_ = l.Sync(disk)
	ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a // changed\n") // not a second didOpen
}

// Versions never repeat for a URI, so diagnostics of a closed document's versions can't pass for a
// reopened one's.
func TestLSP_VersionsContinueAfterAClose(t *testing.T) {
	l, f := NewFakeLSP(t, LSPHooks{}, nil)
	path := filepath.Join(t.TempDir(), "a.go")
	testkit.WriteFile(t, path, "package a\n")
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a\n")
	testkit.WriteFile(t, path, "package a // 2\n")
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a // 2\n")
	_ = os.Remove(path)
	_ = l.Sync(path)
	f.Expect("textDocument/didClose")
	testkit.WriteFile(t, path, "package a // back\n")
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didOpen", 3, "package a // back\n")
}

// Formatting holds text of its own in gopls: other syncs of the file wait, eviction skips it, and
// the file gets back its buffer or disk content afterwards.
func TestLSP_TransientHoldsAndRestores(t *testing.T) {
	var bufs HookBuffers
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get}, nil)
	dir := t.TempDir()
	path := filepath.Join(dir, "a.go")
	testkit.WriteFile(t, path, "package a\n")
	bufs.Set(path, "A", "package a // mine\n", 3)
	_ = l.Sync(path)
	ExpectLSPDoc(t, f, "textDocument/didOpen", 1, "package a // mine\n")

	tr, err := l.Transient(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if err := tr.Set([]byte("package a // formatting\n")); err != nil {
		t.Fatal(err)
	}
	ExpectLSPDoc(t, f, "textDocument/didChange", 2, "package a // formatting\n")
	if doc, _ := l.DocOf(path); doc.Owner != "" || doc.Label != 0 || doc.disk {
		t.Errorf("transient doc = %+v", doc)
	}
	var synced atomic.Bool
	done := make(chan struct{})
	go func() {
		bufs.Set(path, "A", "package a // typed meanwhile\n", 4)
		_ = l.Sync(path)
		synced.Store(true)
		close(done)
	}()
	for i := range maxOpenDocs + 1 { // filling the open documents doesn't evict the held one
		other := filepath.Join(dir, fmt.Sprintf("o%d.go", i))
		testkit.WriteFile(t, other, "package a\n")
		_ = l.Sync(other)
	}
	if synced.Load() {
		t.Fatal("a sync of the held file did not wait")
	}
	f.drain() // the others' didOpen and didClose
	if !l.IsOpen(path) {
		t.Fatal("the held document was evicted")
	}
	tr.Release()
	<-done
	ExpectLSPDoc(t, f, "textDocument/didChange", 3, "package a // typed meanwhile\n")
	f.Quiet()
}

func TestLSP_SavedAndClosed(t *testing.T) {
	var bufs HookBuffers
	l, f := NewFakeLSP(t, LSPHooks{Buffer: bufs.Get}, nil)
	dir := t.TempDir()
	a := filepath.Join(dir, "a.go")
	bufs.Set(a, "A", "package a\n", 3)
	_ = l.Sync(a)
	f.Expect("textDocument/didOpen")

	l.Saved(a, ContentHash([]byte("package a\n")), false)
	f.Expect("textDocument/didSave")
	l.Saved(a, ContentHash([]byte("package a // other\n")), false)
	if ch := f.Expect("workspace/didChangeWatchedFiles")["changes"].([]any)[0].(map[string]any); ch["type"] != 2.0 {
		t.Errorf("changed: %v", ch)
	}
	l.Saved(filepath.Join(dir, "new.go"), "x", true)
	if ch := f.Expect("workspace/didChangeWatchedFiles")["changes"].([]any)[0].(map[string]any); ch["type"] != 1.0 {
		t.Errorf("created: %v", ch)
	}
}

// The stopped hook runs once, at shutdown or when the process exits, whichever comes first.
func TestLSP_StoppedOnce(t *testing.T) {
	var n atomic.Int32
	l, _ := NewFakeLSP(t, LSPHooks{Stopped: func(*LSPClient) { n.Add(1) }}, nil)
	l.Stopped()
	l.Stopped()
	if n.Load() != 1 {
		t.Errorf("stopped ran %d times", n.Load())
	}
}
