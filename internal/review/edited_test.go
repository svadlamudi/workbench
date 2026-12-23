//go:build darwin || linux

package review

import (
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/terminal"
)

// A comment sent and then edited keeps when its words changed (Z7-24), so its card can say "edited"
// beside when it went; a draft's edit, or a sent one resolved, is no such edit.
func TestReviewSentCommentEdited(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	sent := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.OK || res.Round != 1 {
		t.Fatalf("round 1 = %+v", res)
	}
	draft := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Not sent."})
	clock.Add(time.Minute)
	if c := e.Update(t, map[string]any{"workspace": e.WS, "id": draft.ID, "body": "Still not sent."}); !c.Edited.IsZero() {
		t.Errorf("a draft edited: %v", c.Edited)
	}
	if c := e.Update(t, map[string]any{"workspace": e.WS, "id": sent.ID, "body": "Log once."}); !c.Edited.IsZero() {
		t.Errorf("a sent comment saved with the same words: %v", c.Edited)
	}
	c := e.Update(t, map[string]any{"workspace": e.WS, "id": sent.ID, "body": "Log once, at info."})
	if c.Edited.IsZero() || !c.Edited.Equal(c.Updated) || c.Round != 1 {
		t.Fatalf("a sent comment edited: %+v", c)
	}
	clock.Add(time.Minute)
	if r := e.Update(t, map[string]any{"workspace": e.WS, "id": sent.ID, "status": "resolved"}); !r.Edited.Equal(c.Edited) {
		t.Errorf("resolved, edited moved from %v to %v", c.Edited, r.Edited)
	}
}
