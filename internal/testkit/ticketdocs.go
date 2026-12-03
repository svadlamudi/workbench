//go:build darwin || linux

package testkit

import (
	"os"
	"testing"
)

func Symlink(t *testing.T, target, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
}
