//go:build darwin || linux

package github

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

func newMergeEnv(t *testing.T) (call func(body map[string]any) (*httptest.ResponseRecorder, [][]string), keep func(state string, draft bool), offGitHub func(), ws string) {
	t.Helper()
	e, log, ws := NewReadyEnv(t)
	merging := strings.Replace(testkit.StandInGHWrites, "*) echo", "'pr merge') echo \"✓ Merged pull request $6#$4\" >&2 ;;\n*) echo", 1)
	textx.WriteScript(t, filepath.Join(e.Bin, "gh"), merging, "@LOG@", log, "@TMP@", e.Root)
	call = func(body map[string]any) (*httptest.ResponseRecorder, [][]string) {
		before := len(testkit.StandInCalls(t, log))
		rec := testkit.Call(t, e.Mux, "POST", "/api/github/pr/merge", body)
		return rec, testkit.ArgsOf(testkit.StandInCalls(t, log)[before:])
	}
	keep = func(state string, draft bool) { TicketEnvKeepRow(e, ReadyRow(state, draft)) }
	offGitHub = func() { e.Srv.Cfg.Tools = &config.ToolsFound{Twg: true} }
	return call, keep, offGitHub, ws
}

func mergeBody(ws string, change map[string]any) map[string]any {
	body := map[string]any{"ws": ws, "repo": "example/worker", "number": 8, "method": "squash"}
	for k, v := range change {
		if v == nil {
			delete(body, k)
		} else {
			body[k] = v
		}
	}
	return body
}

func TestPRMergeRefusesWithoutPermission(t *testing.T) {
	call, keep, _, ws := newMergeEnv(t)
	keep("OPEN", false)
	for _, c := range []struct {
		change map[string]any
		error  string
	}{
		{map[string]any{"ws": "rel/T-8"}, "ws must be a workspace's absolute path"},
		{map[string]any{"repo": "evil/repo"}, "evil/repo is neither"},
		{map[string]any{"repo": "example/infra", "number": 175}, "is not one of this workspace's pull requests"},
		{map[string]any{"method": "octopus"}, `method "octopus" is not squash, merge or rebase`},
		{map[string]any{"force": true}, "unknown field"},
	} {
		rec, calls := call(mergeBody(ws, c.change))
		if msg := testkit.Decode[map[string]any](t, rec)["error"]; rec.Code != http.StatusBadRequest || !strings.Contains(msg.(string), c.error) || len(calls) != 0 {
			t.Errorf("%v: %d %s, gh %q; want 400 naming %q", c.change, rec.Code, rec.Body, calls, c.error)
		}
	}
	for _, c := range []struct {
		state string
		draft bool
		error string
	}{
		{"OPEN", true, "example/worker#8 is a draft: mark it ready for review first"},
		{"MERGED", false, "example/worker#8 is merged: only an open pull request can be merged"},
	} {
		keep(c.state, c.draft)
		rec, calls := call(mergeBody(ws, nil))
		if got := testkit.Decode[map[string]string](t, rec); rec.Code != http.StatusBadRequest || got["error"] != c.error || len(calls) != 0 {
			t.Errorf("%s draft=%v: %d %s, gh %q", c.state, c.draft, rec.Code, rec.Body, calls)
		}
	}
}

func TestPRMergeGitHubOff(t *testing.T) {
	call, keep, off, ws := newMergeEnv(t)
	keep("OPEN", false)
	off()
	rec, calls := call(mergeBody(ws, nil))
	if rec.Code != http.StatusServiceUnavailable || len(calls) != 0 {
		t.Errorf("GitHub off: %d %s, gh %q", rec.Code, rec.Body, calls)
	}
}

func TestPRMergeRunsGh(t *testing.T) {
	call, keep, _, ws := newMergeEnv(t)
	for method, flag := range map[string]string{"squash": "--squash", "rebase": "--rebase", "": "--squash"} {
		keep("OPEN", false)
		rec, calls := call(mergeBody(ws, map[string]any{"method": method}))
		got := testkit.Decode[map[string]any](t, rec)
		want := []string{"pr", "merge", flag, "8", "-R", "example/worker"}
		if rec.Code != http.StatusOK || got["merged"] != true || len(calls) != 1 || !slices.Equal(calls[0], want) {
			t.Errorf("method %q: %d %s, gh %q; want %q", method, rec.Code, rec.Body, calls, want)
		}
	}
}
