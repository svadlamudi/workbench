package walkthrough

import (
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// A finished walkthrough's events stay readable for keep, on a timer that holds them weakly: the
// walkthroughs of a test whose generation ended go with its test, not keep later.
func TestWalkthroughsGoWhileAJobIsKept(t *testing.T) {
	if !testkit.Gone(t, "a generation ended", func(t *testing.T) *Walkthroughs {
		e := NewWalkEnv(t)
		e.generate()
		return e.Wt
	}) {
		t.Error("the walkthroughs stay after their test")
	}
}
