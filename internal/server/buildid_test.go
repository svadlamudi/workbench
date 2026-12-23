package server

import (
	"net"
	"net/http"
	"runtime/debug"
	"testing"
	"testing/fstest"
)

// The build id moves with any web file's path or bytes and with the commit, and with nothing else:
// the same files and commit, read again or in another order of the build's settings, give the same id.
func TestBuildIDMovesWithTheWebAndTheCommit(t *testing.T) {
	web := func(files map[string]string) fstest.MapFS {
		fsys := fstest.MapFS{}
		for name, body := range files {
			fsys[name] = &fstest.MapFile{Data: []byte(body)}
		}
		return fsys
	}
	built := func(settings ...string) *debug.BuildInfo {
		info := &debug.BuildInfo{}
		for i := 0; i < len(settings); i += 2 {
			info.Settings = append(info.Settings, debug.BuildSetting{Key: settings[i], Value: settings[i+1]})
		}
		return info
	}
	base := map[string]string{"index.html": "<p>", "app.js": "go()", "vendor/m/m.js": "m"}
	id := func(t *testing.T, files map[string]string, info *debug.BuildInfo) string {
		t.Helper()
		got, err := BuildID(web(files), info)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	same := id(t, base, built("vcs.revision", "abc", "vcs.modified", "false"))
	for _, c := range []struct {
		name  string
		files map[string]string
		info  *debug.BuildInfo
		moves bool
	}{
		{name: "the same files and commit", files: base, info: built("vcs.revision", "abc", "vcs.modified", "false")},
		{name: "settings in another order, others besides", files: base, info: built("vcs.modified", "false", "GOOS", "linux", "vcs.revision", "abc", "vcs.time", "2026-12-23")},
		{name: "a file's bytes", files: map[string]string{"index.html": "<p>", "app.js": "go();", "vendor/m/m.js": "m"}, info: built("vcs.revision", "abc", "vcs.modified", "false"), moves: true},
		{name: "a file added", files: map[string]string{"index.html": "<p>", "app.js": "go()", "vendor/m/m.js": "m", "new.js": ""}, info: built("vcs.revision", "abc", "vcs.modified", "false"), moves: true},
		{name: "a file renamed, the order kept", files: map[string]string{"index.html": "<p>", "apps.js": "go()", "vendor/m/m.js": "m"}, info: built("vcs.revision", "abc", "vcs.modified", "false"), moves: true},
		{name: "bytes moved between files", files: map[string]string{"index.html": "<p>go", "app.js": "()", "vendor/m/m.js": "m"}, info: built("vcs.revision", "abc", "vcs.modified", "false"), moves: true},
		{name: "another commit", files: base, info: built("vcs.revision", "abd", "vcs.modified", "false"), moves: true},
		{name: "the commit with changes", files: base, info: built("vcs.revision", "abc", "vcs.modified", "true"), moves: true},
		{name: "no commit recorded", files: base, info: built(), moves: true},
		{name: "no build info", files: base, info: nil, moves: true},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := id(t, c.files, c.info)
			if len(got) != 16 || (got != same) != c.moves {
				t.Errorf("id %q against %q: moved %v, want %v", got, same, got != same, c.moves)
			}
		})
	}
	if a, b := id(t, base, nil), id(t, base, built()); a != b {
		t.Errorf("no build info %q and none recorded %q differ", a, b)
	}
	if a, b := id(t, map[string]string{"a": "1", "b": "2"}, nil), id(t, map[string]string{"a": "1b\x002"}, nil); a == b {
		t.Errorf("two files and one whose bytes spell both share the id %q", a)
	}
}

// Every answer through Workbench's handler tells the build, a page's, an /api one's and a refusal's
// alike: X-WB-Build and Server-Timing's wb-build. A server that could not tell its build tells nothing.
func TestHandler_TellsTheBuild(t *testing.T) {
	s, ts := guardedServer(t)
	_, port, _ := net.SplitHostPort(s.Cfg.Listen)
	for _, c := range []struct {
		build, method, path string
		hdr                 map[string]string
		code                int
	}{
		{build: "0123456789abcdef", method: "GET", path: "/api/probe", hdr: loggedIn(s), code: http.StatusOK},
		{build: "0123456789abcdef", method: "GET", path: "/", code: http.StatusFound},
		{build: "0123456789abcdef", method: "GET", path: "/api/probe", code: http.StatusUnauthorized},
		{build: "0123456789abcdef", method: "POST", path: "/api/probe", hdr: map[string]string{"Sec-Fetch-Site": "cross-site"}, code: http.StatusForbidden},
		{build: "0123456789abcdef", method: "GET", path: "/api/probe", hdr: map[string]string{"Host": "rebind.example:" + port}, code: http.StatusMisdirectedRequest},
		{build: "", method: "GET", path: "/api/probe", hdr: loggedIn(s), code: http.StatusOK},
	} {
		s.Build = c.build
		res := send(t, ts, c.method, c.path, "", c.hdr)
		want, timing := c.build, ""
		if c.build != "" {
			timing = `wb-build;desc="` + c.build + `"`
		}
		if got := res.Header.Get("X-WB-Build"); res.StatusCode != c.code || got != want || res.Header.Get("Server-Timing") != timing {
			t.Errorf("%s %s build %q: %d, X-WB-Build %q, Server-Timing %q; want %d, %q, %q", c.method, c.path, c.build, res.StatusCode, got, res.Header.Get("Server-Timing"), c.code, want, timing)
		}
	}
}
