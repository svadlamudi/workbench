//go:build darwin || linux

package testkit

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// main.go of DEMO-7's web repo, as its base commit has it and as its branch changed it.
const (
	ReviewBaseGo = "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"hi\")\n}\n"
	ReviewNewGo  = "package main\n\nimport \"log/slog\"\n\nfunc main() {\n\tslog.Info(\"hi\")\n\tslog.Info(\"bye\")\n}\n"
)

// The conversation of DEMO-7's Claude session in the submit tests.
const ReviewConv = "7e0b1d0a-0000-4000-8000-000000000007"

// PromptCase is a message a golden of testdata/prompts holds: the case it is, and how it renders.
type PromptCase struct {
	What   string                 `json:"-"`
	Render func() (string, error) `json:"-"`
}

// StandInReviewTicket plays the ticket CLI: it logs each call's arguments (one per line, then ----)
// and acts out `ticket set KEY status S` on the ledger copy; `ticket set KEY next TEXT` and `ticket
// set KEY review R` are logged.
const StandInReviewTicket = `#!/bin/sh
dir=@DIR@ log=@LOG@
rec=$(mktemp) && { printf '%s\n' "$@"; echo ----; } > "$rec" && cat "$rec" >> "$log"; rm -f "$rec"
case "$1 $3" in
"set status") sed "s/\"status\": \"[a-z-]*\"/\"status\": \"$4\"/" "$dir/$2.json" > "$dir/$2.tmp" && mv "$dir/$2.tmp" "$dir/$2.json" ;;
"set next" | "set review") ;;
*) echo "ticket: unknown command $1" >&2; exit 1 ;;
esac
echo "$2: $3=$4"
`

// TypedText waits for a reader to write what was typed into it.
func TypedText(t *testing.T, path string) string {
	t.Helper()
	var data []byte
	if !Eventually(5*time.Second, func() bool { data, _ = os.ReadFile(path); return len(data) > 0 }) {
		t.Fatalf("nothing was typed into %s", filepath.Base(path))
	}
	return strings.TrimSuffix(string(data), "\n")
}
