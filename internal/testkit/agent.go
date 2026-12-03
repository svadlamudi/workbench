//go:build darwin || linux

package testkit

import (
	"slices"
	"strings"
)

// ValuesAfter are the arguments following flag up to the next flag.
func ValuesAfter(args []string, flag string) []string {
	i := slices.Index(args, flag)
	if i < 0 {
		return nil
	}
	var out []string
	for _, a := range args[i+1:] {
		if strings.HasPrefix(a, "--") {
			break
		}
		out = append(out, a)
	}
	return out
}
