//go:build darwin || linux

package terminal

import (
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestSanitizePaste(t *testing.T) {
	for in, want := range map[string]string{
		"a\r\n\tb\x1b[201~c\x07\u009bd": "a\n\tb[201~cd",
		"old\rmac\rends":                "old\nmac\nends",
		"bad\xffutf8\x00":               "bad�utf8",
		"é 🚀  ":                         "é 🚀  ",
		"\x1b\x1b\r":                    "\n",
	} {
		if got := SanitizePaste(in); got != want {
			t.Errorf("sanitizePaste(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPasteCommands(t *testing.T) {
	want := func(paste string) [][]string {
		return [][]string{
			{"if-shell", "-F", "-t", "=s-claude-1:", "#{pane_in_mode}", "send-keys -t =s-claude-1: -X cancel"},
			{"if-shell", "-F", "-t", "=s-claude-1:", "#{&&:#{bracket_paste_flag},#{!:#{pane_in_mode}}}",
				paste, "delete-buffer -b cbpaste-1 ; display-message -p -t =s-claude-1: 'cb-nopaste #{pane_in_mode}'"},
		}
	}
	if got := pasteCommands("s-claude-1", "cbpaste-1", true); !reflect.DeepEqual(got, want("paste-buffer -p -r -S -d -b cbpaste-1 -t =s-claude-1:")) {
		t.Errorf("tmux 3.7 and later: got %q", got)
	}
	if got := pasteCommands("s-claude-1", "cbpaste-1", false); !reflect.DeepEqual(got, want("paste-buffer -p -r -d -b cbpaste-1 -t =s-claude-1:")) {
		t.Errorf("older tmux: got %q", got)
	}
}

// paste-buffer -S came with tmux 3.7, which started rewriting control characters in pastes.
func TestTmuxVersionAtLeast(t *testing.T) {
	for v, want := range map[string]bool{
		"tmux 3.7b\n": true, "tmux 3.7": true, "tmux 3.10": true, "tmux 4.0": true, "tmux next-3.8": true,
		"tmux master": true, "tmux openbsd-7.6": true, "": true,
		"tmux 3.6b": false, "tmux 3.4": false, "tmux 2.9a": false, "tmux next-3.6": false,
	} {
		if got := tmuxVersionAtLeast(v, 3, 7); got != want {
			t.Errorf("tmuxVersionAtLeast(%q, 3, 7) = %v, want %v", v, got, want)
		}
	}
}

// PasteRaw asks each tmux binary for its version once.
func TestPasteRaw(t *testing.T) {
	for version, want := range map[string]bool{"tmux 3.4": false, "tmux 3.7b": true} {
		dir := t.TempDir()
		bin, runs := filepath.Join(dir, "tmux"), filepath.Join(dir, "runs")
		script := "#!/bin/sh\necho \"$@\" >> '" + runs + "'\necho '" + version + "'\n"
		if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		tm := &Terminals{Tmux: &TmuxCtl{Bin: bin, Socket: "cbt-unused", conf: os.DevNull, dir: dir}}
		for range 2 {
			if got := tm.PasteRaw(); got != want {
				t.Errorf("%s: pasteRaw() = %v, want %v", version, got, want)
			}
		}
		if data, _ := os.ReadFile(runs); strings.Count(string(data), "-V") != 1 {
			t.Errorf("%s: tmux ran as %q, want -V once", version, data)
		}
	}
}

// The text lands as one bracketed paste with its line feeds and tabs, cleaned of anything that
// could end the paste, and nothing presses Enter after it.
func TestSessionsAPI_Paste(t *testing.T) {
	tm, mux := NewTestTerminals(t, &configpkg.Config{})
	log := StartDumper(t, tm, "ws-claude-1", "bp")
	text := "worker/db/m.go:12-13\n```go\nfunc f() {\r\n\tx := \"é\" // \x1b[201~ q\x07\n}\n```\n"
	rec := testkit.Call(t, mux, "POST", "/api/sessions/paste", map[string]any{"name": "ws-claude-1", "text": text})
	if rec.Code != http.StatusOK {
		t.Fatalf("paste: %d %s", rec.Code, rec.Body)
	}
	want := "\x1b[200~" + "worker/db/m.go:12-13\n```go\nfunc f() {\n\tx := \"é\" // [201~ q\n}\n```\n" + "\x1b[201~" + "END1"
	if got := TypedThen(t, tm, "ws-claude-1", log, "END1"); got != want {
		t.Errorf("the program read\n%q\nwant\n%q", got, want)
	}
	if InputLogOf(tm.S).At("ws-claude-1").IsZero() {
		t.Error("the paste is not noted as input to the session")
	}
	if left := PasteBuffersLeft(t, tm); left != "" {
		t.Errorf("buffers left behind: %q", left)
	}

	// A wheel scroll in the browser leaves the pane in copy mode: the paste leaves it and still
	// brackets (tmux would otherwise read copy mode's flags and paste bare lines, each an Enter).
	_ = os.Truncate(log, 0)
	MustTmux(t, tm.Tmux, "copy-mode", "-t", TargetPane("ws-claude-1"))
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/paste", map[string]any{"name": "ws-claude-1", "text": "a\nb"}); rec.Code != http.StatusOK {
		t.Fatalf("paste in copy mode: %d %s", rec.Code, rec.Body)
	}
	if got := TypedThen(t, tm, "ws-claude-1", log, "END2"); got != "\x1b[200~a\nb\x1b[201~END2" {
		t.Errorf("paste in copy mode: the program read %q", got)
	}
	if mode := MustTmux(t, tm.Tmux, "display-message", "-p", "-t", TargetPane("ws-claude-1"), "#{pane_in_mode}"); mode != "0" {
		t.Errorf("still in a mode: %s", mode)
	}
}

// A program that does not take pastes gets nothing typed: 409, and no buffer stays behind.
func TestSessionsAPI_PasteRefused(t *testing.T) {
	tm, mux := NewTestTerminals(t, &configpkg.Config{})
	log := StartDumper(t, tm, "ws-sh-1", "nobp")
	rec := testkit.Call(t, mux, "POST", "/api/sessions/paste", map[string]any{"name": "ws-sh-1", "text": "first line\nsecond line\n"})
	if res := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict || res["reason"] != "nobracket" {
		t.Errorf("paste into a program without bracketed paste: %d %v", rec.Code, res)
	}
	if got := TypedThen(t, tm, "ws-sh-1", log, "END"); got != "END" {
		t.Errorf("the program read %q, want only the sentinel", got)
	}
	if !InputLogOf(tm.S).At("ws-sh-1").IsZero() {
		t.Error("a paste refused is noted as input to the session")
	}
	if left := PasteBuffersLeft(t, tm); left != "" {
		t.Errorf("buffers left behind: %q", left)
	}

	err := tm.Tmux.NewSession(NewSessionCmd{Name: "ws-claude-2", Dir: t.TempDir(), Cols: 80, Rows: 24,
		Argv: []string{"/bin/sh", "-c", "exit 0"}, Tags: [][2]string{{"@cb_kind", keys.SessionClaude}}, KeepDead: true})
	if err != nil {
		t.Fatal(err)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		return MustTmux(t, tm.Tmux, "display-message", "-p", "-t", TargetPane("ws-claude-2"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}
	rec = testkit.Call(t, mux, "POST", "/api/sessions/paste", map[string]any{"name": "ws-claude-2", "text": "x"})
	if res := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusConflict || res["reason"] != "dead" {
		t.Errorf("paste into a dead pane: %d %v", rec.Code, res)
	}

	for _, tc := range []struct {
		name string
		body any
		code int
	}{
		{"no such session", map[string]any{"name": "nosuch", "text": "x"}, http.StatusNotFound},
		{"bad name", map[string]any{"name": "a.b", "text": "x"}, http.StatusBadRequest},
		{"nothing left after cleaning", map[string]any{"name": "ws-sh-1", "text": "\x1b\x07"}, http.StatusBadRequest},
		{"too long", map[string]any{"name": "ws-sh-1", "text": strings.Repeat("x", maxPaste+1)}, http.StatusRequestEntityTooLarge},
	} {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions/paste", tc.body); rec.Code != tc.code {
			t.Errorf("%s: %d %s, want %d", tc.name, rec.Code, rec.Body, tc.code)
		}
	}
	if rec := testkit.Call(t, mux, "POST", "/api/sessions/paste?name=ws-sh-1&text=x", nil); rec.Code != http.StatusUnsupportedMediaType {
		t.Errorf("not JSON: %d %s", rec.Code, rec.Body)
	}
	if got := TypedThen(t, tm, "ws-sh-1", log, "END2"); got != "ENDEND2" {
		t.Errorf("refused requests typed into the program: %q", got)
	}
}
