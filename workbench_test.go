package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func serverWith(cfg *config) *server {
	return &server{cfg: cfg, projects: map[string]*project{}}
}

func TestAllowedHost(t *testing.T) {
	s := serverWith(&config{Listen: "127.0.0.1:7878", Hosts: []string{"devbox", "Code.Example.com:8443"}})
	for host, want := range map[string]bool{
		"127.0.0.1:7878": true, "localhost:7878": true, "LOCALHOST:7878": true, "[::1]:7878": true,
		"devbox": true, "devbox:7878": true, "DevBox:7878": true, "code.example.com:8443": true,
		"": false, "localhost:9999": false, "127.0.0.1": false, "localhost": false, "evil.example:7878": false,
		"127.0.0.1.nip.io:7878": false, "devbox:9999": false, "code.example.com": false, "code.example.com:7878": false,
	} {
		if got := s.allowedHost(host); got != want {
			t.Errorf("allowedHost(%q) = %v, want %v", host, got, want)
		}
	}
}

func TestAllowedHost_PrintedLinks(t *testing.T) {
	s := serverWith(&config{Listen: "127.0.0.1:7878", PublicURL: "http://DevBox.lan:7878/"})
	if !s.allowedHost("devbox.lan:7878") {
		t.Error("public_url host refused")
	}
	name, err := os.Hostname()
	if err != nil {
		t.Skip(err)
	}
	s = serverWith(&config{Listen: "0.0.0.0:7878"})
	if !s.allowedHost(strings.ToLower(name)+":7878") || !s.allowedHost("localhost:7878") || s.allowedHost("evil.example:7878") {
		t.Errorf("listening on all interfaces: %v", s.hostNames())
	}
}

func TestAllowedOrigin(t *testing.T) {
	s := serverWith(&config{Listen: "127.0.0.1:7878", Hosts: []string{"devbox"}})
	for origin, want := range map[string]bool{
		"http://127.0.0.1:7878": true, "http://localhost:7878": true, "http://[::1]:7878": true, "https://devbox": true,
		"": false, "null": false, "127.0.0.1:7878": false, "http://localhost:3000": false, "http://evil.example": false,
		"ws://127.0.0.1:7878": false, "file://": false, "http://127.0.0.1:7878/x": false, "http://localhost:7878?q": false,
		"http://u@localhost:7878": false,
	} {
		if got := s.allowedOrigin(origin); got != want {
			t.Errorf("allowedOrigin(%q) = %v, want %v", origin, got, want)
		}
	}
}

func TestLoopbackListen(t *testing.T) {
	for listen, want := range map[string]bool{
		"127.0.0.1:7878": true, "localhost:7878": true, "[::1]:7878": true, "127.0.0.2:7878": true,
		"": false, ":7878": false, "0.0.0.0:7878": false, "[::]:7878": false, "192.168.1.5:7878": false, "devbox:7878": false,
	} {
		if got := serverWith(&config{Listen: listen}).loopbackListen(); got != want {
			t.Errorf("loopbackListen(%q) = %v, want %v", listen, got, want)
		}
	}
}

// discoveredPaths lists the paths of the server's discovered projects, sorted.
func discoveredPaths(s *server) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var paths []string
	for _, p := range s.projects {
		if p.cfg.Auto {
			paths = append(paths, p.cfg.Path)
		}
	}
	slices.Sort(paths)
	return paths
}

// Ticket workspaces become projects whatever the discover globs say, so a ticket's workspace tab opens
// once its session creates the space, and closes when ticket clean removes it.
func TestDiscoverFindsTicketSpaces(t *testing.T) {
	root := t.TempDir()
	spaces, src := filepath.Join(root, "ws"), filepath.Join(root, "src")
	for _, dir := range []string{"ws/KEY-1/web", "ws/KEY-2", "ws/.trash", "ws/HIDDEN-3", "src/app"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFile(t, filepath.Join(spaces, "notes.txt"), "not a space")
	s := serverWith(&config{SpacesDir: spaces, Discover: []string{filepath.Join(src, "*"), filepath.Join(spaces, "*")},
		Hidden: []string{filepath.Join(spaces, "HIDDEN-3")}})
	s.discover()
	want := []string{filepath.Join(src, "app"), filepath.Join(spaces, "KEY-1"), filepath.Join(spaces, "KEY-2")}
	if got := discoveredPaths(s); !slices.Equal(got, want) {
		t.Fatalf("discovered %v, want %v", got, want)
	}
	s.cfg.Discover = []string{filepath.Join(src, "*")} // the README's kind of globs, which do not reach into the spaces
	if err := os.RemoveAll(filepath.Join(spaces, "KEY-2")); err != nil {
		t.Fatal(err)
	}
	s.discover()
	want = []string{filepath.Join(src, "app"), filepath.Join(spaces, "KEY-1")}
	if got := discoveredPaths(s); !slices.Equal(got, want) {
		t.Fatalf("after KEY-2 went: discovered %v, want %v", got, want)
	}
}

func TestRoutesRunRegistrars(t *testing.T) {
	saved := routeRegistrars
	t.Cleanup(func() { routeRegistrars = saved })
	routeRegistrars = append(slices.Clone(saved), func(s *server, mux *http.ServeMux) {
		mux.HandleFunc("GET /api/probe", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, "registered") })
	})
	_, mux, _ := newTestServer(t)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/api/probe", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "registered") {
		t.Fatalf("code = %d, body = %s", rec.Code, rec.Body)
	}
}

// routes runs the features' starters once every registrar ran, the last one added too.
func TestRoutesStartFeaturesOnceEveryRouteIsRegistered(t *testing.T) {
	savedRegistrars, savedStarters := routeRegistrars, featureStarters
	t.Cleanup(func() { routeRegistrars, featureStarters = savedRegistrars, savedStarters })
	var ran []string
	featureStarters = append(slices.Clone(savedStarters), func(*server) { ran = append(ran, "started") })
	routeRegistrars = append(slices.Clone(savedRegistrars), func(*server, *http.ServeMux) { ran = append(ran, "registered") })
	newTestServer(t)
	if !slices.Equal(ran, []string{"registered", "started"}) {
		t.Errorf("ran %q", ran)
	}
}

// standInShell writes a login shell standing in for the user's, which runs -lc's script with /bin/sh
// and reads no profile, and answers its path.
func standInShell(t *testing.T, dir, body string) string {
	t.Helper()
	path := filepath.Join(dir, "sh")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// The start probe looks for twg and gh on the login PATH: a tool it does not find turns its feature
// off; twg_cli spares the look for twg; a probe that fails or does not answer in time leaves both on.
func TestProbeTools(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	for _, tool := range []string{"twg", "gh"} {
		writeFile(t, filepath.Join(bin, tool), "#!/bin/sh\nexit 0\n")
		if err := os.Chmod(filepath.Join(bin, tool), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	shell := standInShell(t, dir, `shift; script=$1; shift; echo "$@" >> "$HOME/asked"; exec /bin/sh -c "$script" "$@"`)
	withPath := []string{"PATH=" + bin + ":/usr/bin:/bin", "HOME=" + dir}
	without := []string{"PATH=/usr/bin:/bin", "HOME=" + dir}
	for _, tc := range []struct {
		name         string
		twgCLI       string
		env          []string
		jira, github bool
		found        *toolsFound
		asked        string
	}{
		{"both found", "", withPath, true, true, &toolsFound{twg: true, gh: true}, "sh twg gh"},
		{"neither found", "", without, false, false, &toolsFound{}, "sh twg gh"},
		{"twg_cli set", "/opt/twg", without, true, false, &toolsFound{twg: true}, "sh gh"},
	} {
		os.Remove(filepath.Join(dir, "asked"))
		c := &config{path: filepath.Join(dir, "config.json"), LoginShell: shell, TwgCLI: tc.twgCLI}
		logs := captureSlog(t)
		probeTools(c, tc.env, 10*time.Second)
		if !reflect.DeepEqual(c.tools, tc.found) || c.jiraOn() != tc.jira || c.githubOn() != tc.github {
			t.Errorf("%s: found %+v, Jira %v, GitHub %v", tc.name, c.tools, c.jiraOn(), c.githubOn())
		}
		if said := logs.String(); !tc.github && (!strings.Contains(said, `msg="gh is not on the login PATH: GitHub is off" shell="`+shell+` -l"`) || !strings.Contains(said, "login_shell")) {
			t.Errorf("%s: the log does not name the shell it looked with:\n%s", tc.name, said)
		}
		if asked := strings.TrimSpace(readText(t, filepath.Join(dir, "asked"))); asked != tc.asked {
			t.Errorf("%s: asked about %q, want %q", tc.name, asked, tc.asked)
		}
	}
	for name, body := range map[string]string{"timed out": "sleep 5", "failed": "exit 1"} {
		c := &config{path: filepath.Join(dir, "config.json"), LoginShell: standInShell(t, t.TempDir(), body)}
		start := time.Now()
		probeTools(c, without, 300*time.Millisecond)
		if c.tools != nil || !c.jiraOn() || !c.githubOn() || time.Since(start) > 3*time.Second {
			t.Errorf("%s: found %+v, Jira %v, GitHub %v after %s", name, c.tools, c.jiraOn(), c.githubOn(), time.Since(start))
		}
	}
	if bare := (&config{}); bare.jiraOn() || !bare.githubOn() || !(&config{TwgCLI: "/opt/twg"}).jiraOn() {
		t.Error("a server of no config file: Jira only with twg_cli, GitHub on")
	}
}
