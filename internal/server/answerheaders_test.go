package server

import (
	"bufio"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Every /api answer carries the stamps as it starts, whatever the handler does: JSON, nothing, a
// bare status, a stream, a refusal. A page is not stamped, and a WebSocket's takeover still works.
func TestAnswerHeadersStampEveryAPIAnswer(t *testing.T) {
	n := 0
	stamps := []func(*Server, http.Header){func(_ *Server, h http.Header) { n++; h.Set("X-Probe-Rev", fmt.Sprint(n)) }}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/json", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, `{"ok":true}`) })
	mux.HandleFunc("/api/empty", func(w http.ResponseWriter, r *http.Request) {})
	mux.HandleFunc("/api/status", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusConflict) })
	mux.HandleFunc("/api/stream", func(w http.ResponseWriter, r *http.Request) {
		_ = http.NewResponseController(w).Flush()
		fmt.Fprint(w, "line\n")
	})
	mux.HandleFunc("/page", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "<p>") })
	mux.HandleFunc("/api/upgrade", func(w http.ResponseWriter, r *http.Request) {
		conn, brw, err := http.NewResponseController(w).Hijack()
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer conn.Close()
		_, _ = brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: probe\r\n\r\nhello\n")
		_ = brw.Flush()
	})
	ts := httptest.NewServer(stampAnswers(&Server{}, stamps, mux))
	t.Cleanup(ts.Close)

	cases := []struct {
		path    string
		code    int
		stamped bool
	}{
		{path: "/api/json", code: 200, stamped: true},
		{path: "/api/empty", code: 200, stamped: true},
		{path: "/api/status", code: 409, stamped: true},
		{path: "/api/stream", code: 200, stamped: true},
		{path: "/page", code: 200, stamped: false},
	}
	for _, c := range cases {
		t.Run(c.path, func(t *testing.T) {
			res, err := ts.Client().Get(ts.URL + c.path)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			if res.StatusCode != c.code || (res.Header.Get("X-Probe-Rev") != "") != c.stamped {
				t.Errorf("%d stamped %q, want %d stamped %v", res.StatusCode, res.Header.Get("X-Probe-Rev"), c.code, c.stamped)
			}
		})
	}
	t.Run("upgrade", func(t *testing.T) {
		conn, err := net.Dial("tcp", strings.TrimPrefix(ts.URL, "http://"))
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		fmt.Fprint(conn, "GET /api/upgrade HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: probe\r\n\r\n")
		r := bufio.NewReader(conn)
		status, _ := r.ReadString('\n')
		for line, _ := r.ReadString('\n'); line != "\r\n" && line != ""; line, _ = r.ReadString('\n') {
		}
		body, _ := r.ReadString('\n')
		if !strings.Contains(status, "101") || body != "hello\n" {
			t.Errorf("upgrade answered %q then %q", status, body)
		}
	})
}
