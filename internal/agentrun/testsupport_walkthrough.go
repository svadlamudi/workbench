//go:build darwin || linux

package agentrun

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
)

// SSEEvent is an event of the stream, with its id.
type SSEEvent struct {
	ID int       `json:"-"`
	Ev WalkEvent `json:"-"`
}

// ParseSSE reads server-sent events: id and data lines, a blank line ending each event.
func ParseSSE(t *testing.T, body string) []SSEEvent {
	t.Helper()
	var events []SSEEvent
	var cur SSEEvent
	for line := range strings.SplitSeq(body, "\n") {
		switch {
		case strings.HasPrefix(line, "id: "):
			cur.ID, _ = strconv.Atoi(strings.TrimPrefix(line, "id: "))
		case strings.HasPrefix(line, "data: "):
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &cur.Ev); err != nil {
				t.Fatalf("bad event %q: %v", line, err)
			}
		case line == "" && cur.Ev.Type != "":
			events = append(events, cur)
			cur = SSEEvent{}
		}
	}
	return events
}

func EventsOf(events []SSEEvent, typ string) []WalkEvent {
	var out []WalkEvent
	for _, e := range events {
		if e.Ev.Type == typ {
			out = append(out, e.Ev)
		}
	}
	return out
}

func TextOf(events []SSEEvent) string {
	var b strings.Builder
	for _, e := range EventsOf(events, "text") {
		b.WriteString(e.Delta)
	}
	return b.String()
}

func StatusesOf(events []SSEEvent) []string {
	var out []string
	for _, e := range EventsOf(events, "status") {
		out = append(out, e.Text)
	}
	return out
}
