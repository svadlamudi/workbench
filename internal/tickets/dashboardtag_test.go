package tickets

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/svadlamudi/workbench/internal/ledger"
)

// A poll naming the last answer's ETag gets 304 with no body while nothing the board shows changed,
// and the new answer once something did.
func TestDashboardPollWithNothingNewIs304(t *testing.T) {
	t.Parallel()
	e := DemoEnv(t)
	get := func(tag string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/dashboard", nil)
		if tag != "" {
			req.Header.Set("If-None-Match", tag)
		}
		rec := httptest.NewRecorder()
		e.d.handle(rec, req)
		return rec
	}
	first := get("")
	tag := first.Header().Get("ETag")
	if first.Code != http.StatusOK || tag == "" || first.Body.Len() == 0 {
		t.Fatalf("first poll: %d, ETag %q, %d bytes", first.Code, tag, first.Body.Len())
	}
	if again := get(tag); again.Code != http.StatusNotModified || again.Body.Len() != 0 || again.Header().Get("ETag") != tag {
		t.Fatalf("a poll with nothing new: %d, %d bytes, ETag %q; want 304, no body, %q", again.Code, again.Body.Len(), again.Header().Get("ETag"), tag)
	}
	if err := os.MkdirAll(e.ws("DEMO-7"), 0o755); err != nil {
		t.Fatal(err)
	}
	changed := get(tag)
	if changed.Code != http.StatusOK || changed.Header().Get("ETag") == tag {
		t.Fatalf("a poll after a new workspace: %d, ETag %q; want 200 under a new tag", changed.Code, changed.Header().Get("ETag"))
	}
	var body DashPayload
	if err := json.Unmarshal(changed.Body.Bytes(), &body); err != nil || body.GeneratedAt == "" {
		t.Fatalf("the new answer: %v, generatedAt %q", err, body.GeneratedAt)
	}
}

// The tag leaves out when the payload was built and when each waiter last polled, and nothing else.
func TestDashPayloadSaidLeavesOutBuildTimes(t *testing.T) {
	t.Parallel()
	base := func() *DashPayload {
		return &DashPayload{GeneratedAt: "2026-12-01T10:00:00Z", DevEnv: &ledger.DevEnvState{Queue: []ledger.DevEnvWaiter{{Ticket: "KEY-1", Seen: "2026-12-01T09:59:58Z", Polling: true}}}}
	}
	cases := []struct {
		name   string
		change func(*DashPayload)
		same   bool
	}{
		{"built later", func(p *DashPayload) { p.GeneratedAt = "2026-12-01T10:00:03Z" }, true},
		{"a waiter polled again", func(p *DashPayload) { p.DevEnv.Queue[0].Seen = "2026-12-01T10:00:01Z" }, true},
		{"a waiter stopped polling", func(p *DashPayload) { p.DevEnv.Queue[0].Polling = false }, false},
		{"a ticket held", func(p *DashPayload) { p.Held = []string{"KEY-1"} }, false},
	}
	said := func(p *DashPayload) string {
		b, err := json.Marshal(p.said())
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p := base()
			c.change(p)
			if got := said(p) == said(base()); got != c.same {
				t.Errorf("said the same = %v, want %v", got, c.same)
			}
			if p.GeneratedAt == "" || p.DevEnv.Queue[0].Seen == "" {
				t.Errorf("said changed the payload itself: %+v", p)
			}
		})
	}
}
