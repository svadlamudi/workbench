//go:build darwin || linux

package config

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// ReviewOperations are the review tests' operations, the example profile's: /ticket, whose Review
// rounds the built-in rounds defer to, and /commit and /draft-pr to approve.
var ReviewOperations = OperationsConfig{Ticket: OpValue{Text: "/ticket"}, Approve: OpValue{Skills: []string{"/commit", "/draft-pr"}}}

// CheckPromptGoldens renders a builder's cases under the example profile and under no profile at all,
// each against its golden: testdata/prompts/<id>.configured.golden and <id>.default.golden.
func CheckPromptGoldens(t *testing.T, id string, cases func(c *Config) []testkit.PromptCase) {
	t.Helper()
	for _, setup := range []string{"configured", "default"} {
		c := BareConfig(t)
		if setup == "configured" {
			c = ExampleConfig(t)
		}
		var b strings.Builder
		for i, pc := range cases(c) {
			msg, err := pc.Render()
			if err != nil {
				t.Fatalf("%s, %s: %v", id, pc.What, err)
			}
			if i > 0 {
				b.WriteString("\n")
			}
			b.WriteString("# " + pc.What + "\n" + msg + "\n")
		}
		testkit.CheckGolden(t, filepath.Join("prompts", id+"."+setup+".golden"), b.String())
	}
}
