package server

import (
	"testing"
	"time"
)

// EditSetReindexDelay changes saveReindexDelay for one test.
func EditSetReindexDelay(t *testing.T, d time.Duration) {
	old := saveReindexDelay
	saveReindexDelay = d
	t.Cleanup(func() { saveReindexDelay = old })
}
