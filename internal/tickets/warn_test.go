package tickets

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/tickettool"
)

func TestWarnFoldsIdenticalLines(t *testing.T) {
	jq := "jq: parse error: Unfinished JSON term at EOF at line 36, column 5452"
	full := make([]string, maxWarnings)
	for i := range full {
		full[i] = fmt.Sprintf("warning %d", i)
	}
	for _, tc := range []struct {
		name  string
		calls [][]string
		want  []string
	}{
		{"one line", [][]string{{"Jira is slow"}}, []string{"Jira is slow"}},
		{"blank lines and spaces dropped", [][]string{{"", "  Jira is slow  ", "\t"}}, []string{"Jira is slow"}},
		{"the same line twice in one call", [][]string{{jq, jq}}, []string{jq + " ×2"}},
		{"4 then 8 of the same line over two calls, as a refresh's stderr gives them", [][]string{
			slices.Repeat([]string{jq}, 4), slices.Repeat([]string{jq}, 8)}, []string{jq + " ×12"}},
		{"different lines keep their order, each folded where it first came", [][]string{
			{"a", "b", "a"}, {"c", "b", "b"}}, []string{"a ×2", "b ×3", "c"}},
		{"surrounding space does not make a line differ", [][]string{{"a", " a "}}, []string{"a ×2"}},
		{"a line that only begins like another stays apart", [][]string{{"a", "a ×2"}}, []string{"a", "a ×2"}},
		{"a long line folds on what is kept of it", [][]string{{strings.Repeat("x", 400), strings.Repeat("x", 300)}},
			[]string{strings.Repeat("x", 280) + "… ×2"}},
		{"a repeat still counts once the list is full", [][]string{full, {"warning 3", "one more"}},
			append(append(slices.Clone(full[:3]), "warning 3 ×2"), full[4:]...)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			o := &TicketOps{TicketTool: &tickettool.TicketTool{}, refresh: &TicketRefresh{}}
			for _, lines := range tc.calls {
				o.warn(lines...)
			}
			if got := o.refresh.Warnings; !slices.Equal(got, tc.want) {
				t.Errorf("warnings\n got %q\nwant %q", got, tc.want)
			}
		})
	}
}
