//go:build darwin || linux

package testkit

// Sleeper is a pane program that just waits.
var Sleeper = []string{"/bin/sh", "-c", "exec sleep 300"}

func GetenvFrom(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}
