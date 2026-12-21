package agentrun

import (
	"context"
	"testing"
)

// A read-only run takes the read and search tools alone: any other, a shell or an editor or the web,
// is refused before claude starts.
func TestRunTextReadOnly(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		tools []string
		want  string
	}{
		{[]string{"Bash"}, `"Bash" is no read-only tool`},
		{[]string{"Read", "Edit"}, `"Edit" is no read-only tool`},
		{[]string{"Grep", "WebFetch"}, `"WebFetch" is no read-only tool`},
		{[]string{"read"}, `"read" is no read-only tool`},
		{[]string{"Glob", "mcp__x__y"}, `"mcp__x__y" is no read-only tool`},
	} {
		_, err := RunText(context.Background(), nil, nil, nil, t.TempDir(), TextCall{Tools: c.tools, Prompt: "p"})
		if err == nil || err.Error() != c.want {
			t.Errorf("tools %q: %v, want %s", c.tools, err, c.want)
		}
	}
}
