//go:build darwin || linux

package agent

import (
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/today"
)

// tidyEnv is an agents env whose claude is testdata/taskparse/claude.sh, with a ledger, a to-do lane
// and testdata/taskparse's inbox to take candidates from.
func tidyEnv(t *testing.T, env ...string) *agentsEnv {
	t.Helper()
	e := newAgentsEnv(t, env...)
	script, err := filepath.Abs(filepath.Join("testdata", "taskparse", "claude.sh"))
	if err != nil {
		t.Fatal(err)
	}
	e.cfg.AgentCmd = []string{"/bin/sh", script}
	e.a.loc = time.UTC
	testkit.WriteFile(t, filepath.Join(e.cfg.TicketsDir, "PROJ-1003.json"), `{"key": "PROJ-1003", "title": "SAML support scoping", "status": "research", "updated": "2026-10-16T12:00:00Z"}`)
	e.a.todoCache, e.a.inboxCache = filepath.Join(e.dir, "cache", "todo.json"), filepath.Join(e.dir, "cache", "inbox.json")
	testkit.WriteFile(t, e.a.todoCache, `{"checked": "2026-10-16T12:00:00Z", "ok": true, "issues": [{"key": "PROJ-20", "summary": "Bulk export"}]}`)
	testkit.WriteFile(t, e.a.inboxCache, testkit.ReadText(t, filepath.Join("testdata", "taskparse", "inbox.json")))
	if err := os.MkdirAll(filepath.Join(e.dir, "cfg"), 0o700); err != nil {
		t.Fatal(err)
	}
	return e
}

// The route asks claude with no tools, task_model at low effort, in the config file's directory,
// and answers what holds of its answer; a failure answers 502, and every call's cost counts in the
// spend, kept across a restart.
func TestTidyRoute(t *testing.T) {
	e := tidyEnv(t)
	rec := testkit.Call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": testkit.TidyText})
	if rec.Code != http.StatusOK {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	got := testkit.Decode[today.TidyAnswer](t, rec)
	want := today.TidyAnswer{Title: "Get the RFC doc for SAML support scoping", Due: "2026-10-28", Ref: today.TidyRef{Ticket: "PROJ-1003"},
		Resources: []today.TidyResource{{Kind: today.TidyLink, Title: "docs.example.com/rfc", URL: "https://docs.example.com/rfc"},
			{Kind: today.TidyNote, Title: "ask legal first", Text: "ask legal first"},
			{Kind: today.TidyLink, Title: "github.com/acme/api/pull/175", URL: "https://github.com/acme/api/pull/175"}},
		Kind: "research", Note: "next Wednesday is Oct 28."}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("answered %+v\nwant %+v", got, want)
	}
	if !strings.Contains(rec.Body.String(), `"resources":[`) || !strings.Contains(rec.Body.String(), `"kind":"research"`) {
		t.Errorf("the answer's JSON: %s", rec.Body)
	}
	args := e.calls()[0]
	if args[0] != "cwd="+filepath.Join(e.dir, "cfg") || testkit.ArgAfter(args, "--model") != "claude-haiku-5-5" || testkit.ArgAfter(args, "--effort") != "low" {
		t.Errorf("ran %q", args)
	}
	prompt := args[len(args)-1]
	for _, want := range []string{"Today is Friday 2026-10-16;", "PROJ-1003: «SAML support scoping»", "PROJ-20: «Bulk export»",
		"https://github.com/acme/api/pull/175: «PROJ-1031: Export invoices as CSV»", "<text>\n" + testkit.TidyText + "\n</text>"} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, prompt)
		}
	}
	if s := e.briefing("2026-10-16").Spend; s != (agentSpend{TodayUSD: 0.003, WeekUSD: 0.003}) {
		t.Errorf("spend after a tidy %+v", s)
	}

	// failures answer 502, their cost counted
	for stream, want := range map[string]string{"prose": "holds no JSON object", "error": "claude failed: API Error: 529 overloaded"} {
		e.a.env = append(e.a.env, "TP_STREAM="+stream)
		rec := testkit.Call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": "x"})
		if rec.Code != http.StatusBadGateway || !strings.Contains(testkit.Decode[map[string]string](t, rec)["error"], want) {
			t.Errorf("%s: code %d, %s", stream, rec.Code, rec.Body)
		}
		e.a.env = e.a.env[:len(e.a.env)-1]
	}
	if s := e.briefing("2026-10-16").Spend; s.TodayUSD != 0.006 || s.TurnsToday != 0 {
		t.Errorf("spend after the failures %+v", s)
	}
	e.a.env, e.a.tidyTimeout = append(e.a.env, "TP_STREAM=slow"), 300*time.Millisecond
	start := time.Now()
	if rec := testkit.Call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": "x"}); rec.Code != http.StatusBadGateway ||
		!strings.Contains(rec.Body.String(), "did not finish within 300ms") || time.Since(start) > 10*time.Second {
		t.Errorf("a slow answer: code %d, %s", rec.Code, rec.Body)
	}
	e.a.env = e.a.env[:len(e.a.env)-1]

	// kept across a restart; costs older than the week pruned from tidy.jsonl
	path := filepath.Join(e.dir, "cfg", "agent", today.TidyCostsFile)
	if lines := strings.Count(testkit.ReadText(t, path), "\n"); lines != 3 {
		t.Errorf("tidy.jsonl holds %d lines", lines)
	}
	if err := os.WriteFile(path, []byte(`{"at":"2026-10-01T12:00:00Z","costUSD":5}`+"\n"+testkit.ReadText(t, path)), 0o600); err != nil {
		t.Fatal(err)
	}
	restarted := e.agents()
	restarted.loc = time.UTC
	restarted.mu.Lock()
	s := restarted.spend(agentNow)
	restarted.mu.Unlock()
	if s.TodayUSD != 0.006 || s.WeekUSD != 0.006 || strings.Contains(testkit.ReadText(t, path), `"costUSD":5`) {
		t.Errorf("after a restart: %+v; tidy.jsonl:\n%s", s, testkit.ReadText(t, path))
	}

	// requests refused before claude runs
	runs := len(e.calls())
	for name, body := range map[string]any{
		"no day":        map[string]any{"text": "x"},
		"two days on":   map[string]any{"day": "2026-10-18", "text": "x"},
		"no text":       map[string]any{"day": "2026-10-16", "text": " \n "},
		"too long":      map[string]any{"day": "2026-10-16", "text": strings.Repeat("x", today.TidyMaxText+1)},
		"a NUL":         map[string]any{"day": "2026-10-16", "text": "a\x00b"},
		"current typed": map[string]any{"day": "2026-10-16", "text": "x", "current": "the task"},
	} {
		if rec := testkit.Call(t, e.mux, "POST", "/api/today/tasks/parse", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: code %d, %s", name, rec.Code, rec.Body)
		}
	}
	e.a.maxTidying = 0
	if rec := testkit.Call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": "x"}); rec.Code != http.StatusTooManyRequests {
		t.Errorf("at the cap: code %d", rec.Code)
	}
	if len(e.calls()) != runs {
		t.Errorf("a refused request ran claude")
	}
}
