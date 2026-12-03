//go:build darwin || linux

package testkit

import (
	"os"
	"testing"
)

func ReadString(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
