package transcript

import (
	_ "embed"
	"os"
	"path/filepath"
	"testing"
)

//go:embed testdata/askuser.jsonl
var askFixture string

const askAnswered = `{"type":"user","timestamp":"2026-12-10T09:05:00Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"Per account; Honour Retry-After"}]}}` + "\n"

const planAsk = `{"type":"assistant","timestamp":"2026-12-10T10:00:00Z","message":{"id":"m2","content":[{"type":"tool_use","id":"tu2","name":"ExitPlanMode","input":{"plan":"1. Add the retry\n2. Test it"}}]}}` + "\n"

func writeTranscript(t *testing.T, text string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "s.jsonl")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func fixture(t *testing.T) string {
	t.Helper()
	return askFixture
}

func TestPendingAskReadsEveryQuestion(t *testing.T) {
	p, err := PendingAskOf(writeTranscript(t, fixture(t)))
	if err != nil || p == nil {
		t.Fatalf("pending: %+v, %v", p, err)
	}
	if p.Tool != "AskUserQuestion" || p.ToolUseID != "tu1" || p.At != "2026-12-10T09:01:01Z" || len(p.Questions) != 2 {
		t.Fatalf("ask: %+v", p)
	}
	q := p.Questions[1]
	if q.Header != "Back-off" || len(q.Options) != 2 || q.Options[0].Label != "Honour Retry-After" || q.Options[1].Description != "1, 2, 4, 8 s." {
		t.Errorf("second question: %+v", q)
	}
}

func TestPendingAskEndsWithItsAnswer(t *testing.T) {
	cases := map[string]struct {
		text string
		want string
	}{
		"answered":      {fixture(t) + askAnswered, ""},
		"typed instead": {fixture(t) + `{"type":"user","message":{"role":"user","content":"never mind"}}` + "\n", ""},
		"plan approval": {fixture(t) + askAnswered + planAsk, "ExitPlanMode"},
		"no ask":        {`{"type":"user","message":{"content":"hi"}}` + "\n", ""},
		"moved on":      {fixture(t) + `{"type":"assistant","message":{"id":"m9","content":[{"type":"text","text":"later"}]}}` + "\n", ""},
	}
	for name, c := range cases {
		p := LastPendingAsk([]byte(c.text))
		got := ""
		if p != nil {
			got = p.Tool
		}
		if got != c.want {
			t.Errorf("%s: got %q, want %q", name, got, c.want)
		}
	}
	if p := LastPendingAsk([]byte(fixture(t) + askAnswered + planAsk)); p == nil || p.Plan != "1. Add the retry\n2. Test it" {
		t.Errorf("plan: %+v", p)
	}
}
