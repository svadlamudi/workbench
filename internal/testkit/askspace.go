//go:build darwin || linux

package testkit

import (
	"os/exec"
	"strings"
	"testing"
	"time"
)

// AskspaceClock is when the tests' spaces are made: Monday, October 19, 09:30 in New York.
var AskspaceClock = time.Date(2026, 10, 19, 9, 30, 0, 0, time.FixedZone("EDT", -4*60*60))

// AskspaceRefs lists a repo's refs, each "<ref>=<commit>", or "<ref>=-><ref>" for a symbolic one.
func AskspaceRefs(t *testing.T, dir string) []string {
	t.Helper()
	out, err := exec.Command("git", "-C", dir, "for-each-ref", "--format=%(refname)=%(if)%(symref)%(then)->%(symref)%(else)%(objectname)%(end)").Output()
	if err != nil {
		t.Fatal(err)
	}
	return strings.Fields(string(out))
}
