//go:build darwin || linux

package textx

import (
	"os"
	"strings"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// WriteScript writes an executable script, its placeholders (pairs of name, path) filled in quoted.
func WriteScript(t *testing.T, path, script string, placeholders ...string) {
	t.Helper()
	for i := 0; i < len(placeholders); i += 2 {
		script = strings.ReplaceAll(script, placeholders[i], DashQuote(placeholders[i+1]))
	}
	testkit.WriteFile(t, path, script)
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
}
