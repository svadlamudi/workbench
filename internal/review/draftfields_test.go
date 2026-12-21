//go:build darwin || linux

package review

import (
	"net/http"
	"slices"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

func TestDraftFieldsRoundTrip(t *testing.T) {
	e := NewReviewEnv(t)
	line := func(fields map[string]any) map[string]any {
		body := map[string]any{"workspace": e.WS, "file": "web/main.go", "side": "new", "start": 6, "end": 6, "body": "Log once."}
		for k, v := range fields {
			body[k] = v
		}
		return body
	}
	c := e.Comment(t, line(map[string]any{"author": "reviewer", "triage": "you", "reason": "product call", "severity": "blocking"}))
	if c.Triage != "you" || c.Reason != "product call" || c.Severity != "blocking" || c.Out || c.TriagedBy != "" {
		t.Fatalf("created = %+v", c)
	}
	if nit := e.Comment(t, line(map[string]any{"author": "reviewer", "triage": "fyi", "severity": "nit"})); !nit.Out {
		t.Errorf("a nit is left out by default: %+v", nit)
	}
	if kept := e.Comment(t, line(map[string]any{"severity": "nit", "out": false})); kept.Out {
		t.Errorf("a nit asked in stays in: %+v", kept)
	}

	c = e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "body": "Log once, at info."})
	if c.Body != "Log once, at info." || c.Original != "Log once." {
		t.Errorf("the user's edit keeps the agent's words: %+v", c)
	}
	c = e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "body": "Log once, at debug."})
	if c.Original != "Log once." {
		t.Errorf("a second edit keeps the first words: %q", c.Original)
	}
	c = e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "triage": "agent", "out": true, "seen": true})
	if c.Triage != "agent" || c.TriagedBy != "you" || !c.Out || !c.Seen {
		t.Errorf("moved by the user: %+v", c)
	}
	c = e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "restore": true})
	if c.Body != "Log once." || c.Original != "" {
		t.Errorf("restored: %+v", c)
	}
	c = e.Update(t, map[string]any{"workspace": e.WS, "id": c.ID, "resolution": map[string]any{"did": " Logged once ", "evidence": []string{"TestLog", " "}, "verified": true}})
	if r := c.Resolution; r == nil || r.Did != "Logged once" || !slices.Equal(r.Evidence, []string{"TestLog"}) || !r.Verified {
		t.Errorf("resolution = %+v", c.Resolution)
	}
	if got := CommentOf(t, e.Get(t, e.WS), c.ID); got.Resolution == nil || got.Triage != "agent" {
		t.Errorf("kept = %+v", got)
	}

	for _, bad := range []map[string]any{{"triage": "later"}, {"severity": "huge"}, {"reason": "taste"}} {
		if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments", line(bad)); rec.Code != http.StatusBadRequest {
			t.Errorf("create %v: %d %s", bad, rec.Code, rec.Body)
		}
		bad["workspace"], bad["id"] = e.WS, c.ID
		if rec := testkit.Call(t, e.Mux, "POST", "/api/reviews/comments/update", bad); rec.Code != http.StatusBadRequest {
			t.Errorf("update %v: %d %s", bad, rec.Code, rec.Body)
		}
	}
}

func TestDraftLeftOut(t *testing.T) {
	cases := map[string]struct {
		c    ReviewComment
		want bool
	}{
		"draft out":       {ReviewComment{Out: true, Status: ReviewDraft}, true},
		"draft in":        {ReviewComment{Status: ReviewDraft}, false},
		"outdated draft":  {ReviewComment{Out: true, Status: ReviewOutdated}, true},
		"sent stays sent": {ReviewComment{Out: true, Status: ReviewSubmitted, Round: 2}, false},
	}
	for name, tc := range cases {
		if got := tc.c.leftOut(); got != tc.want {
			t.Errorf("%s: leftOut = %v", name, got)
		}
	}
}
