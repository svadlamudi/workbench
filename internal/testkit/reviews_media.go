//go:build darwin || linux

package testkit

import (
	"testing"
)

// MediaPNG is DEMO-7's after capture in these tests: a 200×100 PNG of one grey.
func MediaPNG(t *testing.T) []byte { return EncodePNG(t, AnnotateBase(200, 100)) }
