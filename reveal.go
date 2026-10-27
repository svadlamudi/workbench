package main

// reveal.go: POST /api/reveal, Open In ▸ Finder: shows a project file in the file manager of the
// machine Workbench runs on. That only makes sense, and is only allowed, when the browser runs
// there too: the server listens on loopback only and the request comes from a browser on this
// machine. Like the terminals, it starts a program, so it exists only where terminals are allowed.

import (
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const revealTimeout = 10 * time.Second

func init() {
	routeRegistrars = append(routeRegistrars, registerReveal)
}

func registerReveal(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	mux.HandleFunc("POST /api/reveal", s.handleReveal)
}

// revealCrossOrigin refuses cross-origin requests, whatever wraps the server's handler: the route
// starts a program.
var revealCrossOrigin = http.NewCrossOriginProtection()

// revealCommand opens the file manager showing path; tests replace it.
var revealCommand = func(path string) *exec.Cmd {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", "-R", path)
	case "windows":
		return exec.Command("explorer", "/select,"+path)
	}
	return exec.Command("xdg-open", filepath.Dir(path))
}

// handleReveal is POST /api/reveal?project&path: the file manager opens with the file selected (on
// Linux, its folder). The path must exist inside the project's root, symlinks resolved. With
// CB_REVEAL_DRYRUN=1 in Workbench's environment nothing opens and the answer shows the command,
// for testing a throwaway instance on a desktop someone uses.
func (s *server) handleReveal(w http.ResponseWriter, r *http.Request) {
	if err := revealCrossOrigin.Check(r); err != nil {
		httpErr(w, http.StatusForbidden, err)
		return
	}
	if !s.loopbackListen() || !localBrowser(r) {
		httpErr(w, http.StatusForbidden, errors.New("reveal needs the browser on the machine Workbench runs on, at 127.0.0.1 or localhost"))
		return
	}
	f, ok := s.toolFileOf(w, r)
	if !ok {
		return
	}
	if !f.exists {
		httpErr(w, http.StatusNotFound, errors.New("no such file"))
		return
	}
	cmd := revealCommand(f.path)
	if os.Getenv("CB_REVEAL_DRYRUN") == "1" {
		writeJSON(w, map[string]any{"ok": true, "dryRun": true, "argv": cmd.Args})
		return
	}
	if err := runReveal(cmd, revealTimeout); err != nil {
		httpErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

// runReveal runs the file manager's command and waits for it, at most timeout. Its exit status
// counts except on Windows, where explorer exits 1 when it worked.
func runReveal(cmd *exec.Cmd, timeout time.Duration) error {
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if runtime.GOOS == "windows" {
			return nil
		}
		return err
	case <-time.After(timeout):
		_ = cmd.Process.Kill()
		return errors.New("the file manager did not answer")
	}
}

// proxyHeaders are set by proxies relaying a request; a proxy on this machine makes any browser's
// request come from loopback.
var proxyHeaders = []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Real-Ip"}

// localBrowser reports whether a request comes from a browser on this machine: from a loopback
// address, to the server by a loopback name (127.0.0.1, localhost or [::1]) rather than one of the
// hosts others reach it by, and not relayed by a proxy.
func localBrowser(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
		return false
	}
	for _, h := range proxyHeaders {
		if r.Header.Get(h) != "" {
			return false
		}
	}
	name, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		name = r.Host
	}
	name = strings.ToLower(strings.Trim(name, "[]"))
	ip := net.ParseIP(name)
	return name == "localhost" || ip != nil && ip.IsLoopback()
}
