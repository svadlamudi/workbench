package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/lsp"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// gopls keeps an open document's text whatever happens to the file, so before a request every open
// document of a file that changed on disk (a Claude session's edit) gets the new text, and one of a
// deleted file is closed, even when the request is about another file.
func TestLSP_RefreshesOpenDocumentsChangedOnDisk(t *testing.T) {
	var bufs lsp.HookBuffers
	l, f := lsp.NewFakeLSP(t, lsp.LSPHooks{Buffer: bufs.Get}, nil)
	dir := t.TempDir()
	a, b, c, d := filepath.Join(dir, "a.go"), filepath.Join(dir, "b.go"), filepath.Join(dir, "c.go"), filepath.Join(dir, "d.go")
	for _, path := range []string{a, b, c, d} {
		testkit.WriteFile(t, path, "package a\n")
		_ = l.Sync(path)
		f.Expect("textDocument/didOpen")
	}
	bufs.Set(d, "A", "package a // unsaved\n", 2)
	_ = l.Sync(d)
	f.Expect("textDocument/didChange")

	testkit.WriteFile(t, b, "package a // edited by claude\n")
	testkit.WriteFile(t, d, "package a // claude, under a buffer\n") // the buffer stays
	if err := os.Remove(c); err != nil {
		t.Fatal(err)
	}
	if err := l.Call(t.Context(), a, "textDocument/hover", textDocPos(a, 0, 0), nil); err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for range 2 {
		select {
		case m := <-f.Msgs:
			var p map[string]any
			_ = json.Unmarshal(m.Params, &p)
			_, text, uri := testkit.LSPDoc(p)
			got[lsp.URIToPath(uri)] = m.Method + " " + text
		case <-time.After(5 * time.Second):
			t.Fatalf("refreshes so far: %v", got)
		}
	}
	if got[b] != "textDocument/didChange package a // edited by claude\n" || got[c] != "textDocument/didClose " {
		t.Errorf("refreshes = %v", got)
	}
	f.Expect("textDocument/hover")
	f.Quiet()
}
