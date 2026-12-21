package review

import (
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestRoundOutcomeAnswersItsComments(t *testing.T) {
	long := strings.Repeat("x", 300)
	cases := []struct {
		name    string
		outcome string // {a} and {b} stand for the two comments' ids
		want    map[string]*DraftResolution
	}{
		{name: "a list entry leading with an id answers that comment", outcome: "## Round 1\n\n- {a} Renamed the flag",
			want: map[string]*DraftResolution{"a": {Did: "Renamed the flag", Round: 1}}},
		{name: "a numbered entry, the id in backticks and a colon, keeps its Markdown", outcome: "1. `{b}`: Logged once, in `main.go`",
			want: map[string]*DraftResolution{"b": {Did: "Logged once, in `main.go`", Round: 1}}},
		{name: "a line with an id and a dash answers it too", outcome: "{a} — Renamed the flag",
			want: map[string]*DraftResolution{"a": {Did: "Renamed the flag", Round: 1}}},
		{name: "each entry answers its own comment", outcome: "- {a} Renamed the flag\n- {b} Declined: the log is needed twice\n- web/main.go:6: done",
			want: map[string]*DraftResolution{"a": {Did: "Renamed the flag", Round: 1}, "b": {Did: "Declined: the log is needed twice", Round: 1}}},
		{name: "an entry with no id sets nothing", outcome: "- web/main.go:6 (Log once.): logged once",
			want: map[string]*DraftResolution{}},
		{name: "the id of no comment sets nothing and is no error", outcome: "- 0000abcd Renamed the flag",
			want: map[string]*DraftResolution{}},
		{name: "an id inside a sentence is not an entry's", outcome: "- Renamed the flag that {a} asked for",
			want: map[string]*DraftResolution{}},
		{name: "a long answer is one line of 200 characters", outcome: "- {a} " + long + "\n  and a second line",
			want: map[string]*DraftResolution{"a": {Did: strings.Repeat("x", 199) + "…", Round: 1}}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := NewReviewEnv(t)
			ids := map[string]string{
				"a": e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."}).ID,
				"b": e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 9, "end": 9, "body": "Name the flag."}).ID,
			}
			if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); res.Round != 1 {
				t.Fatalf("round 1: %+v", res)
			}
			text := strings.NewReplacer("{a}", ids["a"], "{b}", ids["b"]).Replace(c.outcome)
			answers := func() map[string]*DraftResolution {
				t.Helper()
				rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/rounds/outcome", map[string]any{"workspace": e.WS, "round": 1, "outcome": text})
				if rec.Code != http.StatusOK {
					t.Fatalf("outcome: %d %s", rec.Code, rec.Body)
				}
				got := map[string]*DraftResolution{}
				for _, cm := range e.Get(t, e.WS).Comments {
					for name, id := range ids {
						if cm.ID == id && cm.Resolution != nil {
							got[name] = cm.Resolution
						}
					}
				}
				return got
			}
			once := answers()
			if !reflect.DeepEqual(once, c.want) {
				t.Fatalf("answers: got %v, want %v", once, c.want)
			}
			if twice := answers(); !reflect.DeepEqual(twice, once) {
				t.Errorf("recorded again: got %v, want %v", twice, once)
			}
		})
	}
}
