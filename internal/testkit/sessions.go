//go:build darwin || linux

package testkit

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const TestSessionID = "0f8fad5b-d9cb-469f-a165-70867728950e"

// RealTempDir is t.TempDir with symlinks resolved, as tmux reports a pane's directory.
func RealTempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

// TestShell is a shell that reads no rc files and keeps no history, zsh -f, so tests neither depend
// on nor write to the user's shell setup and history.
func TestShell(t *testing.T) []string {
	t.Helper()
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("no zsh")
	}
	return []string{zsh, "-f", "-i"}
}

// ClaudeStandIn is a harmless stand-in for the command running claude: it appends its arguments
// and the colour settings it got to a file, then waits, or exits with the given status.
func ClaudeStandIn(t *testing.T, exit string) (cmd []string, record string) {
	t.Helper()
	record = filepath.Join(t.TempDir(), "claude-runs")
	end := "exec sleep 300"
	if exit != "" {
		end = "exit " + exit
	}
	script := `printf '%s\n' "$@" "env $COLORTERM $CLAUDE_CODE_TMUX_TRUECOLOR" ---- >> "$0"; ` + end
	return []string{"/bin/sh", "-c", script, record}, record
}

// Runs returns the runs a stand-in recorded, each its arguments one per line.
func Runs(record string) []string {
	data, _ := os.ReadFile(record)
	list := strings.Split(string(data), "----\n")
	return list[:len(list)-1]
}

// WriteTranscript makes claude's transcript of conversation id, as if claude had written it.
func WriteTranscript(t *testing.T, projects, id string) {
	t.Helper()
	dir := filepath.Join(projects, "-Users-x-src-web")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, id+".jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

// Call sends a request to mux; a non-nil body goes as JSON.
func Call(t *testing.T, mux http.Handler, method, target string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var req *http.Request
	if body == nil {
		req = httptest.NewRequest(method, target, nil)
	} else {
		data, _ := json.Marshal(body)
		req = httptest.NewRequest(method, target, strings.NewReader(string(data)))
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func Decode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("code %d, body %q: %v", rec.Code, rec.Body, err)
	}
	return v
}

// FakeClaude is a harmless ticket_command: it appends its arguments to a file, then waits, or
// exits with the given status.
func FakeClaude(t *testing.T, exit string) (cmd []string, record string) {
	t.Helper()
	record = filepath.Join(t.TempDir(), "runs")
	end := "exec sleep 300"
	if exit != "" {
		end = "exit " + exit
	}
	script := `rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$0"; rm -f "$rec"; ` + end
	return []string{"/bin/sh", "-c", script, record, "{key}", "{session_id}", "{prompt}"}, record
}
