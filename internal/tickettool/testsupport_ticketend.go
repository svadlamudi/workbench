//go:build darwin || linux

package tickettool

import (
	"slices"
)

// EndOf is the belonging of kind in bs, and whether there is one.
func EndOf(bs []Belonging, kind string) (Belonging, bool) {
	i := slices.IndexFunc(bs, func(b Belonging) bool { return b.Kind == kind })
	if i < 0 {
		return Belonging{}, false
	}
	return bs[i], true
}
