//go:build darwin || linux

package testkit

import (
	"path/filepath"
	"strings"
	"testing"
)

// DemoPlan is DEMO-7's plan in these tests, DEMO-7-login-plan.md: requirements, an approach under a
// heading of its own (lines 12-14), steps, a criteria table and its known gaps.
var DemoPlan = strings.Join([]string{
	"# DEMO-7 — Log in with slog", // 1
	"",
	"## Requirements",
	"",
	"- R-01: Log the start with slog.", // 5
	"- R-02: Currency shows a fixed value.",
	"",
	"## Approach",
	"",
	"### Where the log goes", // 10
	"",
	"Log the start in `main.go` with `slog.Info`, as `worker/api.go` logs", // 12
	"its requests (`api.go:12`), and keep `fmt` out of the",
	"package.",
	"",
	"## Steps", // 16
	"",
	"1. Add the slog import.",
	"2. Replace the Println.", // 19
	"3. Run the tests.",
	"",
	"## Criteria",
	"",
	"| ID | Criterion | Test |",
	"|---|---|---|", // 25
	"| R-01 | Logs with slog | unit |",
	"| R-02 | Fixed currency | screenshot |",
	"",
	"## Known gaps",
	"", // 30
	"- None.",
	"",
}, "\n")

const DemoPlanName = "DEMO-7-login-plan.md"

// AsDemo is a doc of the testdata's PROJ-1024 as DEMO-7's.
func AsDemo(t *testing.T, name string) string {
	t.Helper()
	return strings.NewReplacer("PROJ-1024", "DEMO-7", "proj-1024", "demo-7").Replace(ReadText(t, filepath.Join("testdata", "artifacts", name)))
}
