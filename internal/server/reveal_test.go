package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestRegisterReveal_OnlyWhereTerminalsAre(t *testing.T) {
	for _, tc := range []struct {
		listen string
		allow  bool
		want   bool
	}{
		{"127.0.0.1:7878", false, true},
		{"[::1]:7878", false, true},
		{"0.0.0.0:7878", false, false},
		{"192.168.1.5:7878", false, false},
		{"0.0.0.0:7878", true, true},
		{"", false, false},
	} {
		mux := http.NewServeMux()
		registerReveal(ServerWith(&configpkg.Config{Listen: tc.listen, AllowRemoteTerminals: tc.allow}), mux)
		if _, pattern := mux.Handler(httptest.NewRequest("POST", "/api/reveal", nil)); (pattern == "POST /api/reveal") != tc.want {
			t.Errorf("listen %q, allow_remote_terminals %v: registered %v, want %v", tc.listen, tc.allow, pattern != "", tc.want)
		}
	}
}

// revealServer serves the reveal route for a server listening on listen, with project p, and
// records what revealCommand is asked to show; the command it runs exits with status exit.
func revealServer(t *testing.T, listen, exit string) (*Server, *http.ServeMux, string, *[]string) {
	t.Helper()
	root := realTempDirForBase(t)
	s := ServerWith(&configpkg.Config{Listen: listen, AllowRemoteTerminals: true, Hosts: []string{"devbox.example"}})
	s.Projects["p"] = NewProject(&configpkg.ProjectConfig{ID: "p", Name: "p", Path: root}, s)
	mux := http.NewServeMux()
	registerReveal(s, mux)
	var shown []string
	old := revealCommand
	revealCommand = func(path string) *exec.Cmd {
		shown = append(shown, path)
		return exec.Command("/bin/sh", "-c", "exit "+exit)
	}
	t.Cleanup(func() { revealCommand = old })
	return s, mux, root, &shown
}

// reveal posts a reveal of path from remote, addressed to 127.0.0.1:7878 unless headers name
// another Host.
func reveal(mux *http.ServeMux, path, remote string, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", "/api/reveal?"+url.Values{"project": {"p"}, "path": {path}}.Encode(), nil)
	req.RemoteAddr = remote
	req.Host = "127.0.0.1:7878"
	for k, v := range headers {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func TestReveal(t *testing.T) {
	s, mux, root, shown := revealServer(t, "127.0.0.1:7878", "0")
	file := filepath.Join(root, "dir", "f.go")
	testkit.WriteFile(t, file, "package dir\n")
	for _, host := range []string{"127.0.0.1:7878", "localhost:7878", "[::1]:7878"} {
		if rec := reveal(mux, file, "127.0.0.1:50000", map[string]string{"Host": host}); rec.Code != http.StatusOK {
			t.Fatalf("reveal at %s: %d %s", host, rec.Code, rec.Body)
		}
	}
	if len(*shown) != 3 || (*shown)[0] != file {
		t.Fatalf("shown %q", *shown)
	}
	outside := filepath.Join(realTempDirForBase(t), "secret.go")
	testkit.WriteFile(t, outside, "package x\n")
	goroot := realTempDirForBase(t)
	testkit.WriteFile(t, filepath.Join(goroot, "src", "fmt", "print.go"), "package fmt\n")
	s.ReadRoots = []string{goroot}
	if err := os.Symlink(filepath.Dir(outside), filepath.Join(root, "escape")); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, path, remote string
		headers            map[string]string
		code               int
	}{
		{"from another machine", file, "192.0.2.7:50000", nil, http.StatusForbidden},
		{"from another site", file, "127.0.0.1:50000", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
		{"by the name others use", file, "127.0.0.1:50000", map[string]string{"Host": "devbox.example"}, http.StatusForbidden},
		{"through a proxy on this machine", file, "127.0.0.1:50000", map[string]string{"X-Forwarded-For": "192.0.2.7"}, http.StatusForbidden},
		{"through a proxy, RFC 7239", file, "[::1]:50000", map[string]string{"Forwarded": "for=192.0.2.7"}, http.StatusForbidden},
		{"outside the project", outside, "127.0.0.1:50000", nil, http.StatusForbidden},
		{"through a symlink to outside", filepath.Join(root, "escape", "secret.go"), "127.0.0.1:50000", nil, http.StatusForbidden},
		{"GOROOT", filepath.Join(goroot, "src", "fmt", "print.go"), "127.0.0.1:50000", nil, http.StatusForbidden},
		{"missing file", filepath.Join(root, "gone.go"), "127.0.0.1:50000", nil, http.StatusNotFound},
		{"relative path", "dir/f.go", "[::1]:50000", nil, http.StatusBadRequest},
	} {
		if rec := reveal(mux, tc.path, tc.remote, tc.headers); rec.Code != tc.code {
			t.Errorf("%s: %d %s, want %d", tc.name, rec.Code, rec.Body, tc.code)
		}
	}
	if len(*shown) != 3 {
		t.Errorf("refused requests ran the file manager: %q", *shown)
	}
}

// A listener others can reach never reveals, even where remote terminals are allowed.
func TestReveal_OnlyOnALoopbackListener(t *testing.T) {
	_, mux, root, shown := revealServer(t, "0.0.0.0:7878", "0")
	testkit.WriteFile(t, filepath.Join(root, "f.go"), "package x\n")
	if rec := reveal(mux, filepath.Join(root, "f.go"), "127.0.0.1:50000", nil); rec.Code != http.StatusForbidden || len(*shown) != 0 {
		t.Fatalf("%d %s, shown %q", rec.Code, rec.Body, *shown)
	}
}

func TestReveal_FailureAndDryRun(t *testing.T) {
	_, mux, root, _ := revealServer(t, "127.0.0.1:7878", "3")
	file := filepath.Join(root, "f.go")
	testkit.WriteFile(t, file, "package x\n")
	if rec := reveal(mux, file, "127.0.0.1:50000", nil); rec.Code != http.StatusInternalServerError {
		t.Errorf("failing file manager: %d %s", rec.Code, rec.Body)
	}
	t.Setenv("CB_REVEAL_DRYRUN", "1")
	rec := reveal(mux, file, "127.0.0.1:50000", nil)
	var res struct {
		OK     bool     `json:"ok"`
		DryRun bool     `json:"dryRun"`
		Argv   []string `json:"argv"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &res) != nil || !res.DryRun || len(res.Argv) == 0 {
		t.Errorf("dry run: %d %s", rec.Code, rec.Body)
	}
}
