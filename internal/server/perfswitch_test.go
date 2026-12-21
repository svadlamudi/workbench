package server

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func postPerf(t *testing.T, mux *http.ServeMux, body string, headers map[string]string) int {
	t.Helper()
	req := httptest.NewRequest("POST", "/api/perf/switch", strings.NewReader(body))
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec.Code
}

func perfLines(t *testing.T, path string) []map[string]any {
	t.Helper()
	f, err := os.Open(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []map[string]any
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var m map[string]any
		if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
			t.Fatalf("line %q: %v", sc.Text(), err)
		}
		out = append(out, m)
	}
	return out
}

func TestPerfSwitch_AppendsOneLinePerRecord(t *testing.T) {
	t.Setenv("XDG_DATA_HOME", t.TempDir())
	mux := http.NewServeMux()
	registerPerf(nil, mux)
	for _, tc := range []struct {
		name    string
		body    string
		headers map[string]string
		code    int
		lines   int
	}{
		{"a record", `{"to": "/ws/KEY-1", "total": 412,
  "phases": {"header": 80}}`, map[string]string{"Sec-Fetch-Site": "same-origin"}, 204, 1},
		{"another", `{"to":"/ws/KEY-2","total":90}`, nil, 204, 2},
		{"not an object", `[1, 2]`, nil, 400, 2},
		{"not JSON", `{"to":`, nil, 400, 2},
		{"another site's page", `{"to":"/ws/KEY-3"}`, map[string]string{"Sec-Fetch-Site": "cross-site"}, 403, 2},
		{"too long", `{"pad":"` + strings.Repeat("x", 70<<10) + `"}`, nil, 413, 2},
	} {
		if got := postPerf(t, mux, tc.body, tc.headers); got != tc.code {
			t.Errorf("%s: status %d, want %d", tc.name, got, tc.code)
		}
		if got := len(perfLines(t, PerfLog())); got != tc.lines {
			t.Errorf("%s: %d lines, want %d", tc.name, got, tc.lines)
		}
	}
	lines := perfLines(t, PerfLog())
	if lines[0]["to"] != "/ws/KEY-1" || lines[0]["total"] != 412.0 || lines[1]["to"] != "/ws/KEY-2" {
		t.Errorf("lines %v, want KEY-1 (412 ms) then KEY-2", lines)
	}
	if info, err := os.Stat(PerfLog()); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("log mode %v (%v), want 0600", info.Mode().Perm(), err)
	}
}

func TestPerfSwitch_StartsOverPastTheLimit(t *testing.T) {
	t.Setenv("XDG_DATA_HOME", t.TempDir())
	old := perfLogMax
	perfLogMax = 100
	t.Cleanup(func() { perfLogMax = old })
	mux := http.NewServeMux()
	registerPerf(nil, mux)
	// each line is 41 bytes with its newline: two fit in 100, the third starts a new file
	for i, want := range []struct{ now, before int }{{1, 0}, {2, 0}, {1, 2}, {2, 2}, {1, 2}} {
		if code := postPerf(t, mux, `{"to":"/ws/KEY-1","pad":"xxxxxxxxxxxxx"}`, nil); code != 204 {
			t.Fatalf("post %d: status %d", i, code)
		}
		if now, before := len(perfLines(t, PerfLog())), len(perfLines(t, PerfLog()+".1")); now != want.now || before != want.before {
			t.Errorf("after post %d: %d lines now and %d before, want %d and %d", i+1, now, before, want.now, want.before)
		}
	}
}
