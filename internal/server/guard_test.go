package server

import (
	"bufio"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// guardedServer serves the routes through s.handler on a real port, which is also the listen port
// the Host check expects. Probe routes answer "ok" for each method, and GET /api/probe/upgrade
// takes over the connection like a WebSocket upgrade, then echoes one line.
func guardedServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	s, mux, _ := NewTestServer(t)
	s.Cfg.Password, s.Cfg.Secret = "pw", "secret"
	for _, method := range []string{"GET", "POST", "DELETE"} {
		mux.HandleFunc(method+" /api/probe", func(w http.ResponseWriter, r *http.Request) { httpx.WriteJSON(w, "ok") })
	}
	mux.HandleFunc("GET /api/probe/upgrade", func(w http.ResponseWriter, r *http.Request) {
		conn, brw, err := http.NewResponseController(w).Hijack()
		if err != nil {
			httpx.HTTPErr(w, http.StatusInternalServerError, err)
			return
		}
		defer conn.Close()
		_, _ = brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: probe\r\n\r\n")
		_ = brw.Flush()
		line, _ := brw.ReadString('\n')
		_, _ = brw.WriteString("echo " + line)
		_ = brw.Flush()
	})
	ts := httptest.NewUnstartedServer(s.Handler(mux))
	s.Cfg.Listen = ts.Listener.Addr().String()
	ts.Start()
	t.Cleanup(ts.Close)
	ts.Client().CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return s, ts
}

// send makes a request to ts and returns the response, without following redirects. A "Host"
// entry in hdr addresses the server by another name; a body is sent as a form.
func send(t *testing.T, ts *httptest.Server, method, path, body string, hdr map[string]string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, ts.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for k, v := range hdr {
		if k == "Host" {
			req.Host = v
		} else {
			req.Header.Set(k, v)
		}
	}
	res, err := ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, res.Body)
	res.Body.Close()
	return res
}

func loggedIn(s *Server) map[string]string {
	return map[string]string{"Cookie": s.cookieName() + "=" + s.SessionToken()}
}

func TestHandler_RefusesForeignHosts(t *testing.T) {
	s, ts := guardedServer(t)
	_, port, _ := net.SplitHostPort(s.Cfg.Listen)
	for host, want := range map[string]int{
		"127.0.0.1:" + port: 200, "localhost:" + port: 200, "[::1]:" + port: 200,
		"rebind.example:" + port: 421, "127.0.0.1.nip.io:" + port: 421, "localhost:1": 421, "localhost": 421,
	} {
		hdr := loggedIn(s)
		hdr["Host"] = host
		if got := send(t, ts, "GET", "/api/probe", "", hdr).StatusCode; got != want {
			t.Errorf("GET /api/probe for %s: code = %d, want %d", host, got, want)
		}
	}
	// The check comes before auth, so it also covers what needs no login: the login page and form
	for _, r := range [][2]string{{"GET", "/"}, {"GET", "/login.html"}, {"POST", "/login"}, {"GET", "/favicon.svg"}, {"POST", "/api/probe"}} {
		if got := send(t, ts, r[0], r[1], "", map[string]string{"Host": "rebind.example:" + port}).StatusCode; got != http.StatusMisdirectedRequest {
			t.Errorf("%s %s for a foreign host: code = %d, want 421", r[0], r[1], got)
		}
	}
}

func TestHandler_CrossOriginProtection(t *testing.T) {
	s, ts := guardedServer(t)
	for _, tc := range []struct {
		method, path string
		hdr          map[string]string
		want         int
	}{
		{"POST", "/api/probe", nil, 200}, // no browser headers, like curl
		{"POST", "/api/probe", map[string]string{"Sec-Fetch-Site": "same-origin"}, 200},
		{"POST", "/api/probe", map[string]string{"Origin": ts.URL}, 200},
		{"POST", "/api/probe", map[string]string{"Sec-Fetch-Site": "same-site"}, 403}, // a page on another port of this machine
		{"POST", "/api/probe", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"POST", "/api/probe", map[string]string{"Origin": "http://127.0.0.1:3000"}, 403}, // a browser without Sec-Fetch-Site
		{"DELETE", "/api/probe", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"POST", "/login", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"GET", "/api/probe", map[string]string{"Sec-Fetch-Site": "cross-site"}, 200}, // reading the answer needs CORS, which is never allowed
	} {
		hdr := loggedIn(s)
		maps.Copy(hdr, tc.hdr)
		if got := send(t, ts, tc.method, tc.path, "", hdr).StatusCode; got != tc.want {
			t.Errorf("%s %s %v: code = %d, want %d", tc.method, tc.path, tc.hdr, got, tc.want)
		}
	}
}

// Every answer forbids framing, so a page on another port of this machine cannot load the logged-in
// app in a frame and steer clicks into it.
func TestHandler_ForbidsFraming(t *testing.T) {
	s, ts := guardedServer(t)
	_, port, _ := net.SplitHostPort(s.Cfg.Listen)
	png := filepath.Join(s.Projects["p"].Cfg.Path, "shot.png")
	testkit.WriteFile(t, png, "\x89PNG\r\n\x1a\nfake")
	raw := "/api/raw?" + url.Values{"project": {"p"}, "path": {png}}.Encode()
	for _, tc := range []struct {
		method, path string
		hdr          map[string]string
		code         int
	}{
		{"GET", "/api/probe", loggedIn(s), http.StatusOK},
		{"GET", raw, loggedIn(s), http.StatusOK},
		{"GET", "/", nil, http.StatusFound},              // to the login page
		{"GET", "/login.html", nil, http.StatusNotFound}, // the test server serves no static files
		{"GET", "/api/probe", nil, http.StatusUnauthorized},
		{"POST", "/api/probe", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
		{"GET", "/api/probe", map[string]string{"Host": "rebind.example:" + port}, http.StatusMisdirectedRequest},
	} {
		res := send(t, ts, tc.method, tc.path, "", tc.hdr)
		csp := res.Header.Values("Content-Security-Policy")
		if res.StatusCode != tc.code || res.Header.Get("X-Frame-Options") != "DENY" || !slices.Contains(csp, "frame-ancestors 'none'") {
			t.Errorf("%s %s: code %d (want %d), X-Frame-Options %q, Content-Security-Policy %q",
				tc.method, tc.path, res.StatusCode, tc.code, res.Header.Get("X-Frame-Options"), csp)
		}
		if tc.path == raw && !slices.Contains(csp, "sandbox") {
			t.Errorf("an image answer lost its sandbox policy: %q", csp)
		}
	}
}

func TestHandler_Login(t *testing.T) {
	_, ts := guardedServer(t)
	if got := send(t, ts, "GET", "/api/probe", "", nil).StatusCode; got != http.StatusUnauthorized {
		t.Fatalf("before login: code = %d, want 401", got)
	}
	// What a browser sends from the login page. The redirect names no fragment, so the browser keeps
	// the one the page posted to, the deep link the user came for.
	res := send(t, ts, "POST", "/login", "password=pw", map[string]string{"Origin": ts.URL, "Sec-Fetch-Site": "same-origin"})
	cookies := res.Cookies()
	if res.StatusCode != http.StatusFound || res.Header.Get("Location") != "/" || len(cookies) != 1 {
		t.Fatalf("login: code = %d, location %q, cookies %v", res.StatusCode, res.Header.Get("Location"), cookies)
	}
	// Strict, so no navigation from another site carries it, to Workbench or to another port of the host
	if c := cookies[0]; c.SameSite != http.SameSiteStrictMode || !c.HttpOnly || c.Path != "/" {
		t.Errorf("cookie %+v", c)
	}
	if got := send(t, ts, "GET", "/api/probe", "", map[string]string{"Cookie": cookies[0].Name + "=" + cookies[0].Value}).StatusCode; got != http.StatusOK {
		t.Errorf("after login: code = %d", got)
	}
}

// The session cookie of before the rename still signs in, and the answer issues it again under the
// new name, so that the rename sends nobody to the login page. A cookie under the new name is not
// issued again, and a wrong old one signs nobody in.
func TestHandler_LegacySessionCookie(t *testing.T) {
	s, ts := guardedServer(t)
	legacy := map[string]string{"Cookie": legacyNameCookie + "=" + s.SessionToken()}
	for _, path := range []string{"/api/probe", "/"} {
		res := send(t, ts, "GET", path, "", legacy)
		cookies := res.Cookies()
		if res.StatusCode == http.StatusFound || res.StatusCode == http.StatusUnauthorized || len(cookies) != 1 {
			t.Fatalf("GET %s with the old cookie: code %d, cookies %v", path, res.StatusCode, cookies)
		}
		if c := cookies[0]; c.Name != s.cookieName() || c.Value != s.SessionToken() || c.SameSite != http.SameSiteStrictMode || !c.HttpOnly || c.Path != "/" {
			t.Errorf("GET %s with the old cookie issued %+v", path, c)
		}
	}
	if res := send(t, ts, "GET", "/api/probe", "", loggedIn(s)); res.StatusCode != http.StatusOK || len(res.Cookies()) != 0 {
		t.Errorf("with the new cookie: code %d, cookies %v", res.StatusCode, res.Cookies())
	}
	wrong := map[string]string{"Cookie": legacyNameCookie + "=" + strings.Repeat("0", 64)}
	if res := send(t, ts, "GET", "/api/probe", "", wrong); res.StatusCode != http.StatusUnauthorized || len(res.Cookies()) != 0 {
		t.Errorf("with a wrong old cookie: code %d, cookies %v", res.StatusCode, res.Cookies())
	}
}

// The login page asks whether the session is still good, so it is answered with or without one; the
// Host check still applies.
func TestHandler_Session(t *testing.T) {
	s, ts := guardedServer(t)
	_, port, _ := net.SplitHostPort(s.Cfg.Listen)
	for _, tc := range []struct {
		hdr  map[string]string
		code int
		body string
	}{
		{nil, http.StatusOK, `{"signedIn":false}`},
		{map[string]string{"Cookie": s.cookieName() + "=" + strings.Repeat("0", 64)}, http.StatusOK, `{"signedIn":false}`},
		{loggedIn(s), http.StatusOK, `{"signedIn":true}`},
		{map[string]string{"Cookie": legacyNameCookie + "=" + s.SessionToken()}, http.StatusOK, `{"signedIn":true}`},
		{map[string]string{"Host": "rebind.example:" + port}, http.StatusMisdirectedRequest, ""},
	} {
		req, err := http.NewRequest("GET", ts.URL+"/api/session", nil)
		if err != nil {
			t.Fatal(err)
		}
		for k, v := range tc.hdr {
			if k == "Host" {
				req.Host = v
			} else {
				req.Header.Set(k, v)
			}
		}
		res, err := ts.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != tc.code || tc.body != "" && strings.TrimSpace(string(body)) != tc.body {
			t.Errorf("%v: code %d, body %s; want %d %s", tc.hdr, res.StatusCode, body, tc.code, tc.body)
		}
	}
}

// Login attempts take turns and a wrong password keeps the turn for the delay, so guesses sent at
// once are still tried one per delay, a right one too. A right password with no wrong one ahead of
// it is not delayed.
func TestHandler_LoginAttemptsTakeTurns(t *testing.T) {
	saved := loginFailDelay
	loginFailDelay = 150 * time.Millisecond
	t.Cleanup(func() { loginFailDelay = saved })
	s, ts := guardedServer(t)
	login := func(password string) (string, error) {
		res, err := ts.Client().PostForm(ts.URL+"/login", url.Values{"password": {password}})
		if err != nil {
			return "", err
		}
		res.Body.Close()
		return res.Header.Get("Location"), nil
	}
	const guesses = 4
	start := time.Now()
	errs := make(chan error, guesses)
	for i := range guesses {
		go func() {
			where, err := login(fmt.Sprint("guess-", i))
			if err == nil && where != "/login.html?failed=1" {
				err = fmt.Errorf("a wrong password went to %q", where)
			}
			errs <- err
		}()
	}
	for range guesses {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	if took := time.Since(start); took < guesses*loginFailDelay {
		t.Errorf("%d wrong passwords sent at once were answered in %s, under one delay (%s) each", guesses, took, loginFailDelay)
	}
	start = time.Now()
	if where, err := login("pw"); err != nil || where != "/" {
		t.Fatalf("the right password: %q, %v", where, err)
	}
	if took := time.Since(start); took >= loginFailDelay {
		t.Errorf("the right password took %s with no wrong one ahead of it", took)
	}

	// Behind a wrong one, the right password waits its turn too: otherwise guesses sent together
	// would learn the right one at once, however long the wrong ones wait.
	go func() { errs <- func() error { _, err := login("wrong"); return err }() }()
	for deadline := time.Now().Add(5 * time.Second); s.loginMu.TryLock(); { // until the wrong one holds the turn
		s.loginMu.Unlock()
		if time.Now().After(deadline) {
			t.Fatal("a wrong password never held the turn")
		}
		time.Sleep(time.Millisecond)
	}
	start = time.Now()
	if where, err := login("pw"); err != nil || where != "/" {
		t.Fatalf("the right password: %q, %v", where, err)
	}
	if took := time.Since(start); took < loginFailDelay/2 {
		t.Errorf("the right password was answered in %s while a wrong one held the turn for %s", took, loginFailDelay)
	}
	if err := <-errs; err != nil {
		t.Fatal(err)
	}
}

func TestHandler_UpgradeTakesOverTheConnection(t *testing.T) {
	s, ts := guardedServer(t)
	conn, err := net.Dial("tcp", s.Cfg.Listen)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	fmt.Fprintf(conn, "GET /api/probe/upgrade HTTP/1.1\r\nHost: %s\r\nConnection: Upgrade\r\nUpgrade: probe\r\nOrigin: %s\r\nCookie: %s=%s\r\n\r\n",
		s.Cfg.Listen, ts.URL, s.cookieName(), s.SessionToken())
	br := bufio.NewReader(conn)
	res, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade: code = %d", res.StatusCode)
	}
	fmt.Fprint(conn, "hi\n")
	if got, _ := br.ReadString('\n'); got != "echo hi\n" {
		t.Fatalf("echo = %q", got)
	}
}

// Z4-13: cookies are kept per host, not per port, so the session cookie is named for the port. Two
// instances on one host, signed in to from one browser, each keep their own session.
func TestHandler_TwoInstancesKeepTheirSessions(t *testing.T) {
	sa, a := guardedServer(t)
	sb, b := guardedServer(t)
	sb.Cfg.Secret = "another secret"
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	browser := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	do := func(ts *httptest.Server, method, path, body string) string {
		req, err := http.NewRequest(method, ts.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", ts.URL)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		if body != "" {
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		res, err := browser.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		got, _ := io.ReadAll(res.Body)
		return strings.TrimSpace(string(got))
	}
	do(a, "POST", "/login", "password=pw")
	do(b, "POST", "/login", "password=pw")
	for _, tc := range []struct {
		name string
		ts   *httptest.Server
	}{{"the first", a}, {"the second", b}} {
		if got := do(tc.ts, "GET", "/api/session", ""); got != `{"signedIn":true}` {
			t.Errorf("%s instance, after both logins: %s", tc.name, got)
		}
	}
	_, pa, _ := net.SplitHostPort(sa.Cfg.Listen)
	_, pb, _ := net.SplitHostPort(sb.Cfg.Listen)
	u, _ := url.Parse(a.URL)
	var names []string
	for _, c := range jar.Cookies(u) {
		names = append(names, c.Name)
	}
	want := []string{"workbench-" + pa, "workbench-" + pb}
	slices.Sort(names)
	slices.Sort(want)
	if !slices.Equal(names, want) {
		t.Errorf("cookies on the host: %v, want %v", names, want)
	}
}

// Z4-13: the cookie every port shared before (workbench) still signs in, once, and is issued again
// under the port's name, so the upgrade sends nobody to the login page.
func TestHandler_SharedSessionCookieMoves(t *testing.T) {
	s, ts := guardedServer(t)
	_, port, _ := net.SplitHostPort(s.Cfg.Listen)
	res := send(t, ts, "GET", "/api/probe", "", map[string]string{"Cookie": "workbench=" + s.SessionToken()})
	cookies := res.Cookies()
	if res.StatusCode != http.StatusOK || len(cookies) != 1 {
		t.Fatalf("with the shared cookie: code %d, cookies %v", res.StatusCode, cookies)
	}
	if c := cookies[0]; c.Name != "workbench-"+port || c.Value != s.SessionToken() || c.SameSite != http.SameSiteStrictMode || !c.HttpOnly || c.Path != "/" {
		t.Errorf("with the shared cookie, issued %+v", c)
	}
}
