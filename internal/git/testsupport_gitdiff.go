package git

import (
	"fmt"
	"strings"
	"testing"
)

// RunsString formats line runs without their IDs, as "[{kind start end} ...]".
func RunsString(changes []LineChange) string {
	runs := []string{}
	for _, c := range changes {
		runs = append(runs, fmt.Sprintf("{%s %d %d}", c.Kind, c.Start, c.End))
	}
	return "[" + strings.Join(runs, " ") + "]"
}

func RevParse(t *testing.T, dir, rev string) string {
	t.Helper()
	out, err := GitOutput(dir, "rev-parse", "--verify", rev)
	if err != nil {
		t.Fatalf("rev-parse %s: %v", rev, err)
	}
	return strings.TrimSpace(string(out))
}
