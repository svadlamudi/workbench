package cli

import (
	"testing"

	// The review subcommand on a review space reads its PRs' bases through the hooks askspace registers.
	_ "github.com/svadlamudi/workbench/internal/askspace"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }
