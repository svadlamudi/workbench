package terminal

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestToolDetailKeepsAQuestionWholeAndCutsTheRest(t *testing.T) {
	long := strings.Repeat("Should the cursor move to the jobs table? ", 12) + "\nOr ride in the payload?"
	input := func(v any) json.RawMessage {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	cases := []struct {
		name, tool string
		input      any
		want       string
	}{
		{"a question is whole, every line", "AskUserQuestion", map[string]any{"questions": []any{map[string]any{"question": long}}}, strings.TrimSpace(long)},
		{"a command is its description's first line", "Bash", map[string]any{"description": "List the rounds\nmore", "command": "ls"}, "List the rounds"},
		{"a file", "Read", map[string]any{"file_path": "api/export.go"}, "api/export.go"},
	}
	cut := toolDetail("Bash", input(map[string]any{"command": strings.Repeat("x", convDetail+50)}))
	if n := len([]rune(cut)); n > convDetail+1 || !strings.HasSuffix(cut, "…") {
		t.Errorf("a long command is %d runes ending %q, want it cut at %d with an ellipsis", n, cut[len(cut)-3:], convDetail)
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := toolDetail(c.tool, input(c.input)); got != c.want {
				t.Errorf("toolDetail(%s) = %q, want %q", c.tool, got, c.want)
			}
		})
	}
}
