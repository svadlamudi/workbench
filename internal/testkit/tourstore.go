//go:build darwin || linux

package testkit

import (
	"os"
)

// Exists reports whether path is there, as lstat finds it.
func Exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}
