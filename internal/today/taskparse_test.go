//go:build darwin || linux

package today

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// tidyCtx is the context the checks of TidyText run in: Monday, October 19, with the board's
// PROJ-1003, the To Do issue PROJ-20 and the inbox's api#175 of PROJ-1031 as candidates.
func tidyCtx(current *tidyCurrent) TidyContext {
	return TidyContext{Day: "2026-10-19", Text: testkit.TidyText, Current: current, Cands: TidyCandidates{
		Keys: map[string]bool{"PROJ-1003": true, "PROJ-20": true, "PROJ-1031": true},
		Urls: map[string]bool{"https://github.com/acme/api/pull/175": true}}}
}

// Each field of an answer is checked, and what does not hold is dropped: a due date of a bad shape
// or before today, a ticket or pull request neither a candidate nor written, a link not written, an
// unknown kind. The links written that the answer left out are added.
func TestTidyCheck(t *testing.T) {
	c := tidyCtx(nil)
	if _, err := c.Check(TidyAnswer{Title: " \n\t"}); err == nil {
		t.Error("an answer without a title was taken")
	}
	got, err := c.Check(TidyAnswer{Title: "  Get the RFC\ndoc  ", Kind: "Code", Note: "next Wednesday\nis Oct 28."})
	if err != nil || got.Title != "Get the RFC doc" || got.Kind != "code" || got.Note != "next Wednesday is Oct 28." {
		t.Errorf("title, kind and note: %+v, %v", got, err)
	}
	if got, _ := c.Check(TidyAnswer{Title: strings.Repeat("word ", 150)}); len([]rune(got.Title)) > tidyMaxTitle || strings.HasSuffix(got.Title, " ") {
		t.Errorf("a long title kept %d characters", len([]rune(got.Title)))
	}
	if got, _ := c.Check(TidyAnswer{Title: "t", Kind: "chore"}); got.Kind != "" {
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
	written := TidyContext{Day: "2026-10-19", Text: "Check nt-flaky-test and PROJ-1010 on https://github.com/o/r/pull/7", Cands: TidyCandidates{}}
	if written.ticket("nt-flaky-test") != "nt-flaky-test" || written.ticket("proj-1010") != "PROJ-1010" || written.pr("https://github.com/o/r/pull/7") == "" {
		t.Error("a ticket or pull request written in the text was dropped")
	}

	rs := c.resources([]TidyResource{
		{Kind: "link", URL: "https://docs.example.com/rfc"},
		{Kind: "link", Title: "Invented", URL: "https://evil.example.com/x"},
		{Kind: "link", URL: "ftp://docs.example.com/rfc"},
		{Kind: "LINK", Title: "again", URL: "https://docs.example.com/rfc"},
		{Kind: "note", Text: "  ask legal first\nthen draft "},
		{Kind: "note", Title: "long", Text: strings.Repeat("x", tidyMaxNote+1)},
		{Kind: "file", Title: "x"},
	}, "https://github.com/acme/api/pull/175")
	want := []TidyResource{{Kind: TidyLink, Title: "docs.example.com/rfc", URL: "https://docs.example.com/rfc"},
		{Kind: TidyNote, Title: "ask legal first", Text: "ask legal first\nthen draft"}}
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
	quoted := TidyContext{Day: "2026-10-19", Text: `Read "see https://x.example/a"`}
	if rs := quoted.resources([]TidyResource{{Kind: "note", Text: "see https://x.example/a"}}, ""); len(rs) != 1 || rs[0].Kind != TidyNote {
		t.Errorf("a link in a note: %+v", rs)
	}
}

// An edit keeps what the answer gets wrong of the task as it stands: its own due date, even past,
// its ticket and pull request; "" still clears them. Its files leave room for fewer links.
func TestTidyCheckEdit(t *testing.T) {
	current := &tidyCurrent{Text: "Approve or park PROJ-1016", Due: "2026-10-10", Ref: TidyRef{Ticket: "PROJ-1016", PR: "https://github.com/o/r/pull/1"}}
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
	current.Resources = []TidyResource{{Kind: TidyLink, Title: "the RFC", URL: "https://docs.example.com/old-rfc"}}
	keep := TidyContext{Day: "2026-10-19", Text: "no deadline", Current: current}
	if rs := keep.resources([]TidyResource{{Kind: "link", Title: "the RFC", URL: "https://docs.example.com/old-rfc"},
		{Kind: "link", URL: "https://docs.example.com/other"}}, ""); len(rs) != 1 || rs[0].URL != "https://docs.example.com/old-rfc" || rs[0].Title != "the RFC" {
		t.Errorf("an edit's own link: %+v", rs)
	}
	if rs := keep.resources(nil, ""); len(rs) != 0 {
		t.Errorf("a link the answer dropped came back: %+v", rs)
	}
	current.Resources = nil
	for range 29 {
		current.Resources = append(current.Resources, TidyResource{Kind: tidyFile, Title: "f"})
	}
	if rs := c.resources([]TidyResource{{Kind: "note", Text: "a"}, {Kind: "note", Text: "b"}}, ""); len(rs) != 1 {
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
		if got, err := TidyDecode(text); err != nil || got.Title != "A" || got.Due != "2026-10-28" || got.Resources != nil || got.Kind != "" {
			t.Errorf("%s: %+v, %v", name, got, err)
		}
	}
	for _, text := range []string{"I would rather not.", "} {", `{"title": `} {
		if _, err := TidyDecode(text); err == nil {
			t.Errorf("%q decoded", text)
		}
	}
}

// The prompt gives today, its time and zone, day_start and the days to come, then the candidates,
// quoted, the task an edit rewrites without its files, and the text, each fenced.
func TestTidyPrompt(t *testing.T) {
	loc := todayLoc(t)
	cands := TidyCandidates{Tickets: []TidyCandidate{{Ref: "PROJ-1003", Title: "SAML «support»\nscoping"}},
		Prs: []TidyCandidate{{Ref: "https://github.com/acme/api/pull/175", Title: strings.Repeat("long ", 40)}}}
	current := &tidyCurrent{Text: "Old", Due: "2026-10-20", Resources: []TidyResource{{Kind: TidyLink, Title: "d", URL: "https://d.example"},
		{Kind: tidyFile, Title: "secret.pdf"}}}
	got := TidyPrompt(todayNow.In(loc), "2026-10-19", "08:00", cands, current, "Get it\x00 done")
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
	if i := slices.Index(args, "--tools"); i < 0 || args[i+1] != "" || !slices.Contains(args, "--no-session-persistence") || testkit.ArgAfter(args, "--model") != "claude-haiku-5-5" ||
		testkit.ArgAfter(args, "--effort") != "low" || testkit.ArgAfter(args, "--system-prompt") != TidyRules || testkit.ArgAfter(args, "--permission-mode") != "dontAsk" ||
		!slices.Contains(args, "--strict-mcp-config") || slices.Contains(args, "--allowedTools") || slices.Contains(args, "--append-system-prompt") ||
		args[len(args)-2] != "--" || args[len(args)-1] != "p" {
		t.Errorf("args %q", args)
	}
}
