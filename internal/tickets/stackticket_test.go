//go:build darwin || linux

package tickets

import (
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestStackTicketPath(t *testing.T) {
	t.Parallel()
	spaces, parent, group := testkit.StackSpaces(t)
	for path, want := range map[string]string{
		group:                                       parent,
		filepath.Join(group, "api", "main.go"):      parent,
		filepath.Join(spaces, "ACME-12-stack"):      parent,
		filepath.Join(spaces, "ACME-12-stack", "x"): parent,
		parent:                       parent,
		filepath.Join(parent, "api"): filepath.Join(parent, "api"),
		filepath.Join(spaces, "BETA-3-stack", "G1"): filepath.Join(spaces, "BETA-3-stack", "G1"),
		filepath.Join(spaces, "BETA-3-stack"):       filepath.Join(spaces, "BETA-3-stack"),
		"/elsewhere/ACME-12-stack/G2":               "/elsewhere/ACME-12-stack/G2",
		"ACME-12-stack/G2":                          "ACME-12-stack/G2",
	} {
		if got := ledger.StackTicketPath(spaces, path); got != want {
			t.Errorf("stackTicketPath(%s) = %s, want %s", path, got, want)
		}
	}
}
