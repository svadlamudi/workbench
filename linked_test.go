package main

import (
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// Every package under internal/ is linked into the binary: a feature's package registers its routes,
// subcommands and checks from init, so one that main reaches through no import is silently left out.
func TestMainLinksEveryPackage(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatal(err)
	}
	deps := strings.Fields(string(out))
	entries, err := os.ReadDir("internal")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.IsDir() && !slices.Contains(deps, "github.com/svadlamudi/workbench/internal/"+e.Name()) {
			t.Errorf("main does not link internal/%s", e.Name())
		}
	}
}
