package agent

import (
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

// A finished turn stays readable for keep, on a timer that holds it weakly: the agents of a test whose
// turn ended go with its test, not keep later.
func TestAgentsGoWhileATurnIsKept(t *testing.T) {
	if !testkit.Gone(t, "a turn ended", func(t *testing.T) *agents {
		e := newAgentsEnv(t)
		v := e.create()
		turn := e.ask(v.ID, "hello")
		e.stream(v.ID, turn.Turn)
		return e.a
	}) {
		t.Error("the agents stay after their test")
	}
}
