package review

import (
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestSplitOutcomeHead(t *testing.T) {
	const body = "## Round 2\n\n- export.go:71: streamed the rows."
	cases := []struct {
		name, text, body string
		head             outcomeHead
		err              string
	}{
		{name: "an outcome written before the head existed is all body", text: body, body: body},
		{name: "a text that opens with a rule is all body", text: "---\n\nSome prose: with a colon\n\n---\n" + body, body: "---\n\nSome prose: with a colon\n\n---\n" + body},
		{name: "an unclosed head is all body", text: "---\nsummary: x\n" + body, body: "---\nsummary: x\n" + body},
		{name: "a block of keys it does not know is all body", text: "---\ntitle: x\n---\n" + body, body: "---\ntitle: x\n---\n" + body},
		{
			name: "the summary, the checks with the failing test named, the QA verdict and the commits",
			text: "---\nsummary: Streamed the export; one web test still fails\ncheck: go test ./... | pass | 42 passed | 14s\ncheck: vitest | FAILED | names the month (src/export.test.ts)\n" +
				"ci: build | running\nqa: pass | 4 of 4 criteria\ncommits: 4c1e2a9..9f0b1d2\nlater: a key of a newer Workbench\n---\n\n" + body,
			body: body,
			head: outcomeHead{Summary: "Streamed the export; one web test still fails", Commits: "4c1e2a9..9f0b1d2", Results: []RoundResult{
				{Name: "go test ./...", Kind: "test", State: "pass", Summary: "42 passed", Took: "14s"},
				{Name: "vitest", Kind: "test", State: "fail", Summary: "names the month (src/export.test.ts)"},
				{Name: "build", Kind: "ci", State: "run"},
				{Name: "QA", Kind: "qa", State: "pass", Summary: "4 of 4 criteria"},
			}},
		},
		{name: "commits one per line", text: "---\ncommit: 4c1e2a9 Stream the rows\ncommit: 9f0b1d2 Close the writer\n---\n" + body, body: body, head: outcomeHead{Commits: "4c1e2a9 Stream the rows, 9f0b1d2 Close the writer"}},
		{name: "a head alone", text: "---\nsummary: Nothing to do\n---", body: "", head: outcomeHead{Summary: "Nothing to do"}},
		{name: "a check with no state is refused", text: "---\ncheck: go test\n---\n" + body, err: "name | pass, fail or run | summary"},
		{name: "a QA line with no verdict is refused", text: "---\nqa: looked fine\n---\n" + body, err: "has no verdict"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, head, err := splitOutcomeHead(c.text)
			if c.err != "" {
				if err == nil || !strings.Contains(err.Error(), c.err) {
					t.Fatalf("error = %v, want one with %q", err, c.err)
				}
				return
			}
			if err != nil || got != c.body || !reflect.DeepEqual(head, c.head) {
				t.Errorf("body %q head %+v err %v, want body %q head %+v", got, head, err, c.body, c.head)
			}
		})
	}
}

// A round's outcome keeps the head of the agent's file as data and the rest as its note; an outcome
// with no head, as every one written before, is kept as it was.
func TestRoundOutcomeKeepsItsHead(t *testing.T) {
	e := NewReviewEnv(t)
	e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); res.Round != 1 {
		t.Fatalf("round 1: %+v", res)
	}
	post := func(body map[string]any) (int, RoundOutcome) {
		t.Helper()
		body["workspace"], body["round"] = e.WS, 1
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/outcome", body)
		if rec.Code != http.StatusOK {
			return rec.Code, RoundOutcome{}
		}
		out := e.Get(t, e.WS).Rounds[0].Outcome
		if out == nil {
			t.Fatalf("no outcome kept: %s", rec.Body)
		}
		return rec.Code, *out
	}
	if _, out := post(map[string]any{"outcome": "## Round 1\n\nLogged once."}); out.Text != "## Round 1\n\nLogged once." || out.Summary != "" || out.Commits != "" || out.Results != nil {
		t.Errorf("an outcome with no head: %+v", out)
	}
	const withHead = "---\nsummary: Logged once; the web test fails\ncheck: go test | pass | 12 passed\ncheck: vitest | fail | logs once (main.test.ts)\nqa: fail | the log shows twice\ncommits: 1a2b3c4..5d6e7f8\n---\n## Round 1\n\nLogged once."
	_, out := post(map[string]any{"outcome": withHead})
	want := []RoundResult{{Name: "go test", Kind: "test", State: "pass", Summary: "12 passed"}, {Name: "vitest", Kind: "test", State: "fail", Summary: "logs once (main.test.ts)"}, {Name: "QA", Kind: "qa", State: "fail", Summary: "the log shows twice"}}
	if out.Text != "## Round 1\n\nLogged once." || out.Summary != "Logged once; the web test fails" || out.Commits != "1a2b3c4..5d6e7f8" || !reflect.DeepEqual(out.Results, want) {
		t.Errorf("an outcome with a head: %+v", out)
	}
	json := []map[string]any{{"name": "vitest", "state": "pass", "summary": "13 passed"}}
	if _, out := post(map[string]any{"results": json}); out.Summary != "Logged once; the web test fails" || out.Text == "" || len(out.Results) != 1 || out.Results[0].Summary != "13 passed" {
		t.Errorf("results alone keep the text and its head: %+v", out)
	}
	if _, out := post(map[string]any{"outcome": withHead, "results": json}); len(out.Results) != 1 || out.Results[0].Name != "vitest" {
		t.Errorf("results sent as JSON stand in for the head's checks: %+v", out.Results)
	}
	if code, _ := post(map[string]any{"outcome": "---\ncheck: go test\n---\ntext"}); code != http.StatusBadRequest {
		t.Errorf("a check with no state: %d", code)
	}
}
