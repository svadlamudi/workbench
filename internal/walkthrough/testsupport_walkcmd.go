//go:build darwin || linux

package walkthrough

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"time"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// Serve serves the env's Workbench on a port of its own, which its config listens on, and writes the
// config file: the login, the projects and, unless noWalks, the walkthrough routes, behind the
// server's guards as Workbench serves them.
func (e *TicketWalkEnv) Serve(noWalks bool) {
	e.T.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		e.T.Fatal(err)
	}
	e.Cfg.Listen = l.Addr().String()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /login", e.S.HandleLogin)
	mux.HandleFunc("GET /api/projects", e.S.HandleProjects)
	if !noWalks {
		e.Wt.Routes(mux)
	}
	srv := httptest.NewUnstartedServer(e.S.Handler(mux))
	srv.Listener.Close()
	srv.Listener = l
	srv.Start()
	e.T.Cleanup(srv.Close)
	config.WriteTestConfig(e.T, e.Cfg)
}

// Said waits until the command running in the background wrote text to out.
func (e *TicketWalkEnv) Said(out *testkit.SyncBuffer, text string) {
	e.T.Helper()
	if !testkit.Eventually(20*time.Second, func() bool { return strings.Contains(out.String(), text) }) {
		e.T.Fatalf("it never said %q, only %q", text, out.String())
	}
}
