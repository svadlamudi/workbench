//go:build darwin || linux

package review

import (
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// A reply names the comment sent before that it answers (Z6-06): it is kept with the reply, the next
// round's file says what it answers, and a reply to a draft, or to no comment, is refused.
func TestReviewReplyTo(t *testing.T) {
	e := NewReviewEnv(t)
	clock := e.Clock()
	tc, _ := e.partialTerminals(t)
	e.Listener(t, tc, "DEMO-7-claude", "DEMO-7", e.WS, terminal.ClaudeIdle)
	sent := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."})
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.OK || res.Round != 1 {
		t.Fatalf("round 1 = %+v", res)
	}
	draft := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 7, "end": 7, "body": "Not sent."})
	for _, tc := range []struct{ name, to string }{{"a draft", draft.ID}, {"no comment", "nope"}} {
		rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments", map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Thanks.", "replyTo": tc.to})
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "names no comment sent") {
			t.Errorf("a reply to %s: %d %s", tc.name, rec.Code, rec.Body)
		}
	}
	reply := e.Comment(t, map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Thanks, that works.", "replyTo": sent.ID})
	if reply.ReplyTo != sent.ID {
		t.Fatalf("the reply keeps %q, want %q", reply.ReplyTo, sent.ID)
	}
	clock.Add(31 * time.Second)
	if res := e.Submit(t, map[string]any{"workspace": e.WS, "verdict": "changes"}); !res.OK || res.Round != 2 {
		t.Fatalf("round 2 = %+v", res)
	}
	md := testkit.ReadText(t, filepath.Join(e.Docs, "DEMO-7-feedback-2.md"))
	if want := "_A reply to the earlier comment on these lines and your answer to it._\n"; !strings.Contains(md, want) || strings.Count(md, "A reply to") != 1 {
		t.Errorf("round 2's feedback lacks %q once:\n%s", want, md)
	}
}
