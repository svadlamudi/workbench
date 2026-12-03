package lsp

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// FakeLSP is the gopls end of an LSPClient's pipes. It records every message Workbench sends,
// answers requests from results (keyed by method; null otherwise) and sends notifications back.
type FakeLSP struct {
	t        *testing.T
	toClient io.Writer
	wmu      sync.Mutex
	Msgs     chan rpcMsg `json:"-"`
	mu       sync.Mutex
	results  map[string]any
	hold     map[string]chan struct{} // a request of the method waits for the channel before it is answered
}

func NewFakeLSP(t *testing.T, hooks LSPHooks, results map[string]any) (*LSPClient, *FakeLSP) {
	t.Helper()
	fromClient, clientIn := io.Pipe()
	clientOut, toClient := io.Pipe()
	l := newLSPClient(t.TempDir(), clientIn, hooks)
	close(l.Ready)
	f := &FakeLSP{t: t, toClient: toClient, Msgs: make(chan rpcMsg, 1024), results: results, hold: map[string]chan struct{}{}}
	go l.readLoop(bufio.NewReader(clientOut))
	go f.serve(bufio.NewReader(fromClient))
	t.Cleanup(func() {
		clientIn.Close()
		toClient.Close()
	})
	return l, f
}

func (f *FakeLSP) SetResult(method string, v any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.results == nil {
		f.results = map[string]any{}
	}
	f.results[method] = v
}

// HoldRequests makes requests of method wait until the returned func runs.
func (f *FakeLSP) HoldRequests(method string) func() {
	ch := make(chan struct{})
	f.mu.Lock()
	f.hold[method] = ch
	f.mu.Unlock()
	return func() { close(ch) }
}

func (f *FakeLSP) serve(r *bufio.Reader) {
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
		f.Msgs <- m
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

func (f *FakeLSP) write(v any) {
	data, _ := json.Marshal(v)
	f.wmu.Lock()
	defer f.wmu.Unlock()
	fmt.Fprintf(f.toClient, "Content-Length: %d\r\n\r\n%s", len(data), data)
}

func (f *FakeLSP) Notify(method string, params any) {
	f.write(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
}

// Expect returns the params of the next message Workbench sent, which must be method.
func (f *FakeLSP) Expect(method string) map[string]any {
	f.t.Helper()
	select {
	case m := <-f.Msgs:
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
func (f *FakeLSP) drain() {
	for {
		select {
		case <-f.Msgs:
		case <-time.After(100 * time.Millisecond):
			return
		}
	}
}

// Quiet fails if Workbench sends anything within a moment.
func (f *FakeLSP) Quiet() {
	f.t.Helper()
	select {
	case m := <-f.Msgs:
		f.t.Fatalf("unexpected %s %s", m.Method, m.Params)
	case <-time.After(100 * time.Millisecond):
	}
}

func ExpectLSPDoc(t *testing.T, f *FakeLSP, method string, version int, text string) {
	t.Helper()
	if v, got, _ := testkit.LSPDoc(f.Expect(method)); v != version || got != text {
		t.Fatalf("%s: version %d %q, want %d %q", method, v, got, version, text)
	}
}

func ExpectLSPURI(t *testing.T, f *FakeLSP, method, path string) {
	t.Helper()
	if _, _, uri := testkit.LSPDoc(f.Expect(method)); uri != PathToURI(path) {
		t.Fatalf("%s of %s, want %s", method, uri, PathToURI(path))
	}
}

// HookBuffers is a buffer hook for an LSPClient without a project.
type HookBuffers struct {
	mu sync.Mutex
	m  map[string]BufferSnap
}

func (b *HookBuffers) Set(path, owner, text string, version int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.m == nil {
		b.m = map[string]BufferSnap{}
	}
	b.m[path] = BufferSnap{[]byte(text), owner, version, ContentHash([]byte(text))}
}

func (b *HookBuffers) drop(path string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.m, path)
}

func (b *HookBuffers) Get(path string) (BufferSnap, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	s, ok := b.m[path]
	return s, ok
}

var OneDiag = []map[string]any{{"range": LSPRange{}, "severity": 1, "message": "boom"}}
