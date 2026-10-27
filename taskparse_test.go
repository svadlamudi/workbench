//go:build darwin || linux

package main

import (
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// tidyText is a task as typed, with a ticket, a link, a pull request of the inbox and a quoted note.
const tidyText = `Get rfc doc for saml by next wednesday proj-1003 https://docs.example.com/rfc, see https://github.com/acme/api/pull/175. "ask legal first"`

// tidyCtx is the context the checks of tidyText run in: Monday, October 19, with the board's
// PROJ-1003, the To Do issue PROJ-20 and the inbox's api#175 of PROJ-1031 as candidates.
func tidyCtx(current *tidyCurrent) tidyContext {
	return tidyContext{day: "2026-10-19", text: tidyText, current: current, cands: tidyCandidates{
		keys: map[string]bool{"PROJ-1003": true, "PROJ-20": true, "PROJ-1031": true},
		urls: map[string]bool{"https://github.com/acme/api/pull/175": true}}}
}

// Each field of an answer is checked, and what does not hold is dropped: a due date of a bad shape
// or before today, a ticket or pull request neither a candidate nor written, a link not written, an
// unknown kind. The links written that the answer left out are added.
func TestTidyCheck(t *testing.T) {
	c := tidyCtx(nil)
	if _, err := c.check(tidyAnswer{Title: " \n\t"}); err == nil {
		t.Error("an answer without a title was taken")
	}
	got, err := c.check(tidyAnswer{Title: "  Get the RFC\ndoc  ", Kind: "Code", Note: "next Wednesday\nis Oct 28."})
	if err != nil || got.Title != "Get the RFC doc" || got.Kind != "code" || got.Note != "next Wednesday is Oct 28." {
		t.Errorf("title, kind and note: %+v, %v", got, err)
	}
	if got, _ := c.check(tidyAnswer{Title: strings.Repeat("word ", 150)}); len([]rune(got.Title)) > tidyMaxTitle || strings.HasSuffix(got.Title, " ") {
		t.Errorf("a long title kept %d characters", len([]rune(got.Title)))
	}
	if got, _ := c.check(tidyAnswer{Title: "t", Kind: "chore"}); got.Kind != "" {
		t.Errorf("kind chore became %q", got.Kind)
	}
	for due, want := range map[string]string{"2026-10-28": "2026-10-28", "2026-10-19T15:00": "2026-10-19T15:00", " 2026-10-20 ": "2026-10-20",
		"2026-10-18": "", "2026-02-30": "", "2026-10-28T25:00": "", "next wed": "", "2026-10-28T15:00:00": "", "": ""} {
		if got := c.due(due); got != want {
			t.Errorf("due %q became %q, want %q", due, got, want)
		}
	}
	for ticket, want := range map[string]string{"proj-1003": "PROJ-1003", "PROJ-1031": "PROJ-1031", "PROJ-20": "PROJ-20", "PROJ-1048": "",
		"nt-flaky-test": "", "drop table": "", "": ""} {
		if got := c.ticket(ticket); got != want {
			t.Errorf("ticket %q became %q, want %q", ticket, got, want)
		}
	}
	for pr, want := range map[string]string{"https://github.com/acme/api/pull/175": "https://github.com/acme/api/pull/175",
		"https://github.com/acme/api/pull/216": "", "javascript:alert(1)": "", "": ""} {
		if got := c.pr(pr); got != want {
			t.Errorf("pr %q became %q, want %q", pr, got, want)
		}
	}
	// a ticket or pull request written in the text needs no candidate
	written := tidyContext{day: "2026-10-19", text: "Check nt-flaky-test and PROJ-1010 on https://github.com/o/r/pull/7", cands: tidyCandidates{}}
	if written.ticket("nt-flaky-test") != "nt-flaky-test" || written.ticket("proj-1010") != "PROJ-1010" || written.pr("https://github.com/o/r/pull/7") == "" {
		t.Error("a ticket or pull request written in the text was dropped")
	}

	rs := c.resources([]tidyResource{
		{Kind: "link", URL: "https://docs.example.com/rfc"},
		{Kind: "link", Title: "Invented", URL: "https://evil.example.com/x"},
		{Kind: "link", URL: "ftp://docs.example.com/rfc"},
		{Kind: "LINK", Title: "again", URL: "https://docs.example.com/rfc"},
		{Kind: "note", Text: "  ask legal first\nthen draft "},
		{Kind: "note", Title: "long", Text: strings.Repeat("x", tidyMaxNote+1)},
		{Kind: "file", Title: "x"},
	}, "https://github.com/acme/api/pull/175")
	want := []tidyResource{{Kind: tidyLink, Title: "docs.example.com/rfc", URL: "https://docs.example.com/rfc"},
		{Kind: tidyNote, Title: "ask legal first", Text: "ask legal first\nthen draft"}}
	if !reflect.DeepEqual(rs, want) {
		t.Errorf("resources %+v, want %+v", rs, want)
	}
	// the links written that the answer left out are added, but the pull request's
	if rs := c.resources(nil, "https://github.com/acme/api/pull/175"); !reflect.DeepEqual(rs, want[:1]) {
		t.Errorf("the written links: %+v", rs)
	}
	if rs := c.resources(nil, ""); len(rs) != 2 || rs[1].URL != "https://github.com/acme/api/pull/175" {
		t.Errorf("without a pull request: %+v", rs)
	}
	// a link inside a note's text stays in the note
	quoted := tidyContext{day: "2026-10-19", text: `Read "see https://x.example/a"`}
	if rs := quoted.resources([]tidyResource{{Kind: "note", Text: "see https://x.example/a"}}, ""); len(rs) != 1 || rs[0].Kind != tidyNote {
		t.Errorf("a link in a note: %+v", rs)
	}
}

// An edit keeps what the answer gets wrong of the task as it stands: its own due date, even past,
// its ticket and pull request; "" still clears them. Its files leave room for fewer links.
func TestTidyCheckEdit(t *testing.T) {
	current := &tidyCurrent{Text: "Approve or park PROJ-1016", Due: "2026-10-10", Ref: tidyRef{Ticket: "PROJ-1016", PR: "https://github.com/o/r/pull/1"}}
	c := tidyCtx(current)
	for due, want := range map[string]string{"2026-10-10": "2026-10-10", "garbage": "2026-10-10", "2026-10-11": "2026-10-10", "": "", "2026-10-23": "2026-10-23"} {
		if got := c.due(due); got != want {
			t.Errorf("an edit's due %q became %q, want %q", due, got, want)
		}
	}
	if c.ticket("PROJ-1016") != "PROJ-1016" || c.ticket("PROJ-1048") != "PROJ-1016" || c.ticket("") != "" || c.ticket("PROJ-1003") != "PROJ-1003" {
		t.Error("an edit's ticket")
	}
	if c.pr("https://github.com/o/r/pull/1") != current.Ref.PR || c.pr("https://github.com/o/r/pull/2") != current.Ref.PR || c.pr("") != "" {
		t.Error("an edit's pull request")
	}
	// a text that only says what to change keeps the task's links, which a text never written in may
	// not add
	current.Resources = []tidyResource{{Kind: tidyLink, Title: "the RFC", URL: "https://docs.example.com/old-rfc"}}
	keep := tidyContext{day: "2026-10-19", text: "no deadline", current: current}
	if rs := keep.resources([]tidyResource{{Kind: "link", Title: "the RFC", URL: "https://docs.example.com/old-rfc"},
		{Kind: "link", URL: "https://docs.example.com/other"}}, ""); len(rs) != 1 || rs[0].URL != "https://docs.example.com/old-rfc" || rs[0].Title != "the RFC" {
		t.Errorf("an edit's own link: %+v", rs)
	}
	if rs := keep.resources(nil, ""); len(rs) != 0 {
		t.Errorf("a link the answer dropped came back: %+v", rs)
	}
	current.Resources = nil
	for range 29 {
		current.Resources = append(current.Resources, tidyResource{Kind: tidyFile, Title: "f"})
	}
	if rs := c.resources([]tidyResource{{Kind: "note", Text: "a"}, {Kind: "note", Text: "b"}}, ""); len(rs) != 1 {
		t.Errorf("29 files leave room for %d", len(rs))
	}
	current.Due, current.Ref.Ticket = "someday", "not a key"
	if c.due("garbage") != "" || c.ticket("PROJ-1048") != "" {
		t.Error("an edit kept its own bad due date or ticket")
	}
}

// The answer's JSON is found alone, fenced or amid prose; a field of another type is left empty.
func TestTidyDecode(t *testing.T) {
	for name, text := range map[string]string{
		"alone":  `{"title": "A", "due": "2026-10-28"}`,
		"fenced": "Here it is:\n```json\n{\"title\": \"A\", \"due\": \"2026-10-28\"}\n```\nDone.",
		"typed":  `{"title": "A", "due": "2026-10-28", "resources": "none", "kind": 3}`,
	} {
		if got, err := tidyDecode(text); err != nil || got.Title != "A" || got.Due != "2026-10-28" || got.Resources != nil || got.Kind != "" {
			t.Errorf("%s: %+v, %v", name, got, err)
		}
	}
	for _, text := range []string{"I would rather not.", "} {", `{"title": `} {
		if _, err := tidyDecode(text); err == nil {
			t.Errorf("%q decoded", text)
		}
	}
}

// The prompt gives today, its time and zone, day_start and the days to come, then the candidates,
// quoted, the task an edit rewrites without its files, and the text, each fenced.
func TestTidyPrompt(t *testing.T) {
	loc := todayLoc(t)
	cands := tidyCandidates{tickets: []tidyCandidate{{ref: "PROJ-1003", title: "SAML «support»\nscoping"}},
		prs: []tidyCandidate{{ref: "https://github.com/acme/api/pull/175", title: strings.Repeat("long ", 40)}}}
	current := &tidyCurrent{Text: "Old", Due: "2026-10-20", Resources: []tidyResource{{Kind: tidyLink, Title: "d", URL: "https://d.example"},
		{Kind: tidyFile, Title: "secret.pdf"}}}
	got := tidyPrompt(todayNow.In(loc), "2026-10-19", "08:00", cands, current, "Get it\x00 done")
	for _, want := range []string{
		"Today is Monday 2026-10-19; the time is 09:12 (EDT, UTC-04:00); the user's days start at 08:00.\n",
		"The days to come: Tue 2026-10-20, Wed 2026-10-21, ", "Mon 2026-11-02.\n",
		"<tickets>\nPROJ-1003: «SAML support scoping»\n</tickets>",
		"<prs>\nhttps://github.com/acme/api/pull/175: «long long ",
		`<current>` + "\n" + `{"text":"Old","due":"2026-10-20","ref":{"ticket":"","pr":""},"resources":[{"kind":"link","title":"d","url":"https://d.example"}]}` + "\n</current>",
		"<text>\nGet it done\n</text>\n",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "secret.pdf") || strings.Contains(got, "\x00") {
		t.Errorf("the prompt:\n%s", got)
	}
	args := tidyArgs("claude-haiku-5-5", "p")
	if i := slices.Index(args, "--tools"); i < 0 || args[i+1] != "" || !slices.Contains(args, "--no-session-persistence") || argAfter(args, "--model") != "claude-haiku-5-5" ||
		argAfter(args, "--effort") != "low" || argAfter(args, "--system-prompt") != tidyRules || argAfter(args, "--permission-mode") != "dontAsk" ||
		!slices.Contains(args, "--strict-mcp-config") || slices.Contains(args, "--allowedTools") || slices.Contains(args, "--append-system-prompt") ||
		args[len(args)-2] != "--" || args[len(args)-1] != "p" {
		t.Errorf("args %q", args)
	}
}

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
	writeFile(t, filepath.Join(e.cfg.TicketsDir, "PROJ-1003.json"), `{"key": "PROJ-1003", "title": "SAML support scoping", "status": "research", "updated": "2026-10-16T12:00:00Z"}`)
	e.a.todoCache, e.a.inboxCache = filepath.Join(e.dir, "cache", "todo.json"), filepath.Join(e.dir, "cache", "inbox.json")
	writeFile(t, e.a.todoCache, `{"checked": "2026-10-16T12:00:00Z", "ok": true, "issues": [{"key": "PROJ-20", "summary": "Bulk export"}]}`)
	writeFile(t, e.a.inboxCache, readText(t, filepath.Join("testdata", "taskparse", "inbox.json")))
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
	rec := call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": tidyText})
	if rec.Code != http.StatusOK {
		t.Fatalf("code %d, %s", rec.Code, rec.Body)
	}
	got := decode[tidyAnswer](t, rec)
	want := tidyAnswer{Title: "Get the RFC doc for SAML support scoping", Due: "2026-10-28", Ref: tidyRef{Ticket: "PROJ-1003"},
		Resources: []tidyResource{{Kind: tidyLink, Title: "docs.example.com/rfc", URL: "https://docs.example.com/rfc"},
			{Kind: tidyNote, Title: "ask legal first", Text: "ask legal first"},
			{Kind: tidyLink, Title: "github.com/acme/api/pull/175", URL: "https://github.com/acme/api/pull/175"}},
		Kind: "research", Note: "next Wednesday is Oct 28."}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("answered %+v\nwant %+v", got, want)
	}
	if !strings.Contains(rec.Body.String(), `"resources":[`) || !strings.Contains(rec.Body.String(), `"kind":"research"`) {
		t.Errorf("the answer's JSON: %s", rec.Body)
	}
	args := e.calls()[0]
	if args[0] != "cwd="+filepath.Join(e.dir, "cfg") || argAfter(args, "--model") != "claude-haiku-5-5" || argAfter(args, "--effort") != "low" {
		t.Errorf("ran %q", args)
	}
	prompt := args[len(args)-1]
	for _, want := range []string{"Today is Friday 2026-10-16;", "PROJ-1003: «SAML support scoping»", "PROJ-20: «Bulk export»",
		"https://github.com/acme/api/pull/175: «PROJ-1031: Export invoices as CSV»", "<text>\n" + tidyText + "\n</text>"} {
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
		rec := call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": "x"})
		if rec.Code != http.StatusBadGateway || !strings.Contains(decode[map[string]string](t, rec)["error"], want) {
			t.Errorf("%s: code %d, %s", stream, rec.Code, rec.Body)
		}
		e.a.env = e.a.env[:len(e.a.env)-1]
	}
	if s := e.briefing("2026-10-16").Spend; s.TodayUSD != 0.006 || s.TurnsToday != 0 {
		t.Errorf("spend after the failures %+v", s)
	}
	e.a.env, e.a.tidyTimeout = append(e.a.env, "TP_STREAM=slow"), 300*time.Millisecond
	start := time.Now()
	if rec := call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": "x"}); rec.Code != http.StatusBadGateway ||
		!strings.Contains(rec.Body.String(), "did not finish within 300ms") || time.Since(start) > 10*time.Second {
		t.Errorf("a slow answer: code %d, %s", rec.Code, rec.Body)
	}
	e.a.env = e.a.env[:len(e.a.env)-1]

	// kept across a restart; costs older than the week pruned from tidy.jsonl
	path := filepath.Join(e.dir, "cfg", "agent", tidyCostsFile)
	if lines := strings.Count(readText(t, path), "\n"); lines != 3 {
		t.Errorf("tidy.jsonl holds %d lines", lines)
	}
	if err := os.WriteFile(path, []byte(`{"at":"2026-10-01T12:00:00Z","costUSD":5}`+"\n"+readText(t, path)), 0o600); err != nil {
		t.Fatal(err)
	}
	restarted := e.agents()
	restarted.loc = time.UTC
	restarted.mu.Lock()
	s := restarted.spend(agentNow)
	restarted.mu.Unlock()
	if s.TodayUSD != 0.006 || s.WeekUSD != 0.006 || strings.Contains(readText(t, path), `"costUSD":5`) {
		t.Errorf("after a restart: %+v; tidy.jsonl:\n%s", s, readText(t, path))
	}

	// requests refused before claude runs
	runs := len(e.calls())
	for name, body := range map[string]any{
		"no day":        map[string]any{"text": "x"},
		"two days on":   map[string]any{"day": "2026-10-18", "text": "x"},
		"no text":       map[string]any{"day": "2026-10-16", "text": " \n "},
		"too long":      map[string]any{"day": "2026-10-16", "text": strings.Repeat("x", tidyMaxText+1)},
		"a NUL":         map[string]any{"day": "2026-10-16", "text": "a\x00b"},
		"current typed": map[string]any{"day": "2026-10-16", "text": "x", "current": "the task"},
	} {
		if rec := call(t, e.mux, "POST", "/api/today/tasks/parse", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: code %d, %s", name, rec.Code, rec.Body)
		}
	}
	e.a.maxTidying = 0
	if rec := call(t, e.mux, "POST", "/api/today/tasks/parse", map[string]any{"day": "2026-10-16", "text": "x"}); rec.Code != http.StatusTooManyRequests {
		t.Errorf("at the cap: code %d", rec.Code)
	}
	if len(e.calls()) != runs {
		t.Errorf("a refused request ran claude")
	}
}
