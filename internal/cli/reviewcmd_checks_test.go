//go:build darwin || linux

package cli

import (
	"strings"
	"testing"
)

func TestReviewCmdChecksArgs(t *testing.T) {
	a, err := parseReviewCmd([]string{"PROJ-12", "--checks", "checks.json"})
	if err != nil || a.checks != "checks.json" {
		t.Fatalf("--checks: %+v %v", a, err)
	}
	if _, err := parseReviewCmd([]string{"PROJ-12", "--checks", "-", "--comments", "-"}); err == nil || !strings.Contains(err.Error(), "stdin") {
		t.Errorf("two options reading stdin: %v", err)
	}
	if a, err := parseReviewCmd([]string{"PROJ-12", "--verdicts=v.json"}); err != nil || a.verdicts != "v.json" {
		t.Errorf("--verdicts: %+v %v", a, err)
	}
	if _, err := parseReviewCmd([]string{"PROJ-12", "--checks", "-", "--verdicts", "-"}); err == nil {
		t.Error("--checks and --verdicts both reading stdin")
	}
	if _, err := parseReviewCmd([]string{"PROJ-12", "--checks"}); err == nil {
		t.Error("--checks without a file")
	}
}
