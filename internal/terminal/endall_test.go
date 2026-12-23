//go:build darwin || linux

package terminal

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// newEndEnv is a workspace with three shells, cb-sh-1 to cb-sh-3, under a tmux that refuses to kill
// the sessions refuse names (as "boom"), and runs every other command as tmux does.
func newEndEnv(t *testing.T, refuse ...string) (*http.ServeMux, string) {
	t.Helper()
	ws := testkit.RealTempDir(t)
	tm, mux := NewTestTerminals(t, &configpkg.Config{})
	tm.S.Projects["cb"] = &server.Project{Cfg: &configpkg.ProjectConfig{ID: "cb", Path: ws}}
	dir := t.TempDir()
	for _, name := range refuse {
		testkit.WriteFile(t, filepath.Join(dir, "refuse"+TargetSession(name)), "")
	}
	stand := filepath.Join(dir, "tmux")
	testkit.WriteFile(t, stand, fmt.Sprintf(`#!/bin/sh
case " $* " in *" kill-session "*)
	for a in "$@"; do [ -f %q/"refuse$a" ] && { echo boom >&2; exit 1; }; done;;
esac
exec %q "$@"
`, dir, tm.Tmux.Bin))
	if err := os.Chmod(stand, 0o755); err != nil {
		t.Fatal(err)
	}
	tm.Tmux.Bin = stand
	for i := 1; i <= 3; i++ {
		if rec := testkit.Call(t, mux, "POST", "/api/sessions", map[string]any{"kind": "shell", "workspace": ws}); rec.Code != http.StatusOK {
			t.Fatalf("a shell: %d %s", rec.Code, rec.Body)
		}
	}
	return mux, ws
}

func sessionNames(t *testing.T, mux http.Handler, ws string) []string {
	t.Helper()
	var names []string
	for _, s := range listSessions(t, mux, ws) {
		names = append(names, s.Name)
	}
	return names
}

// End several ends each session named in turn, as DELETE /api/sessions ends one, and goes on past one
// that fails: 200 when all are ended, one ended already counted done; else 500, the error saying how
// many were ended and why each other was not (one reason when none was, for one reason alike; one
// session's why alone), each session's own answer in sessions.
func TestSessionsEnd(t *testing.T) {
	cases := []struct {
		name   string
		refuse []string
		names  []string
		code   int
		answer endAnswer
		left   []string
	}{
		{name: "two ended", names: []string{"cb-sh-1", "cb-sh-2"}, code: http.StatusOK,
			answer: endAnswer{Sessions: []endedSession{{Name: "cb-sh-1"}, {Name: "cb-sh-2"}}}, left: []string{"cb-sh-3"}},
		{name: "one gone already, counted done", names: []string{"cb-sh-1", "cb-sh-9"}, code: http.StatusOK,
			answer: endAnswer{Sessions: []endedSession{{Name: "cb-sh-1"}, {Name: "cb-sh-9", Gone: true}}}, left: []string{"cb-sh-2", "cb-sh-3"}},
		{name: "one refused, the rest still ended", refuse: []string{"cb-sh-2"}, names: []string{"cb-sh-1", "cb-sh-2", "cb-sh-3"}, code: http.StatusInternalServerError,
			answer: endAnswer{Sessions: []endedSession{{Name: "cb-sh-1"}, {Name: "cb-sh-2", Error: "tmux kill-session: boom"}, {Name: "cb-sh-3"}},
				Error: "2 of 3 ended · cb-sh-2: tmux kill-session: boom"}, left: []string{"cb-sh-2"}},
		{name: "none ended, one reason", refuse: []string{"cb-sh-1", "cb-sh-2"}, names: []string{"cb-sh-1", "cb-sh-2"}, code: http.StatusInternalServerError,
			answer: endAnswer{Sessions: []endedSession{{Name: "cb-sh-1", Error: "tmux kill-session: boom"}, {Name: "cb-sh-2", Error: "tmux kill-session: boom"}},
				Error: "0 of 2 ended · tmux kill-session: boom"}, left: []string{"cb-sh-1", "cb-sh-2", "cb-sh-3"}},
		{name: "one session refused, its why alone", refuse: []string{"cb-sh-2"}, names: []string{"cb-sh-2"}, code: http.StatusInternalServerError,
			answer: endAnswer{Sessions: []endedSession{{Name: "cb-sh-2", Error: "tmux kill-session: boom"}}, Error: "tmux kill-session: boom"},
			left:   []string{"cb-sh-1", "cb-sh-2", "cb-sh-3"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			mux, ws := newEndEnv(t, c.refuse...)
			rec := testkit.Call(t, mux, "POST", "/api/sessions/end", map[string]any{"names": c.names})
			got := testkit.Decode[endAnswer](t, rec)
			if left := sessionNames(t, mux, ws); rec.Code != c.code || got.Error != c.answer.Error || !slices.Equal(got.Sessions, c.answer.Sessions) || !slices.Equal(left, c.left) {
				t.Errorf("%d %s, left %q\nwant %d %+v, left %q", rec.Code, rec.Body, left, c.code, c.answer, c.left)
			}
		})
	}
}

// End several checks the whole request before it ends anything, refusing it whole (400): a JSON
// object of names only, 1 to maxEnd session names Workbench accepts, none twice.
func TestSessionsEndRefusals(t *testing.T) {
	mux, ws := newEndEnv(t)
	many := make([]string, maxEnd+1)
	for i := range many {
		many[i] = fmt.Sprintf("cb-sh-%d", i+1)
	}
	cases := []struct {
		name string
		body any
		want string
	}{
		{"not JSON", "names=cb-sh-1", `send {"names": [...]}: the sessions to end`},
		{"another field", map[string]any{"names": []string{"cb-sh-1"}, "force": true}, `send {"names": [...]}: the sessions to end`},
		{"no names", map[string]any{"names": []string{}}, "name 1 to 64 sessions"},
		{"too many", map[string]any{"names": many}, "name 1 to 64 sessions"},
		{"a name tmux cannot target", map[string]any{"names": []string{"cb-sh-1", "a.b"}}, `"a.b" is not a session name`},
		{"a name twice", map[string]any{"names": []string{"cb-sh-1", "cb-sh-2", "cb-sh-1"}}, "cb-sh-1 is named twice"},
	}
	for _, c := range cases {
		rec := testkit.Call(t, mux, "POST", "/api/sessions/end", c.body)
		if got := testkit.Decode[endAnswer](t, rec); rec.Code != http.StatusBadRequest || got.Error != c.want || got.Sessions != nil {
			t.Errorf("%s: %d %q, want 400 %q", c.name, rec.Code, rec.Body, c.want)
		}
	}
	if left := sessionNames(t, mux, ws); !slices.Equal(left, []string{"cb-sh-1", "cb-sh-2", "cb-sh-3"}) {
		t.Errorf("a refused request ended %q", left)
	}
}
