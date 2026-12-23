package activity

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"
)

// shapeOf is a JSON value's shape: each object's keys with their shapes, an array as the shape of its
// first item ("[]" when empty), and "string", "number", "bool" or "null" for the rest.
func shapeOf(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, item := range x {
			out[k] = shapeOf(item)
		}
		return out
	case []any:
		if len(x) == 0 {
			return "[]"
		}
		return []any{shapeOf(x[0])}
	case string:
		return "string"
	case float64:
		return "number"
	case bool:
		return "bool"
	case nil:
		return "null"
	}
	return fmt.Sprintf("%T", v)
}

// shapeText writes a shape as one line, keys in order.
func shapeText(s any) string {
	switch x := s.(type) {
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		parts := make([]string, 0, len(keys))
		for _, k := range keys {
			parts = append(parts, k+": "+shapeText(x[k]))
		}
		return "{" + strings.Join(parts, ", ") + "}"
	case []any:
		return "[" + shapeText(x[0]) + "]"
	}
	return fmt.Sprint(s)
}

// fakeStep is one request of the sequence both sides answer: path and body may name an id an earlier
// step kept ({hold}); advance moves the clock a hold's time first, every hold then due gone out.
type fakeStep struct {
	Name    string `json:"name"`
	Method  string `json:"method"`
	Path    string `json:"path"`
	Body    string `json:"body"`
	Keep    string `json:"keep,omitempty"`
	Advance int64  `json:"advance,omitempty"`
}

type fakeAnswer struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

var keptID = regexp.MustCompile(`\{(\w+)\}`)

// TestActivityFakeAnswers holds notifyfake.js, the store's stand-in in the browser tests, to the store
// itself: the same sequence of requests, every activity route and the statuses a page meets, sent to
// the store's routes and, through test/notifyfake-answers.mjs, to the fake, each answer's status, keys
// and value types alike on both sides. Nothing is kept of either: a change on one side fails here at
// once. Without node the fake is not run, and the test says so.
func TestActivityFakeAnswers(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not on PATH: notifyfake.js is not held to the store")
	}
	hold := `{"key":"PROJ-12","text":"Sending round 2 to the agent","done":"Sent round 2 to the agent","commit":{"method":"POST","url":"/api/probe/ok","body":{"round":2}}`
	steps := []fakeStep{
		{Name: "a hold", Method: "POST", Path: "/api/activity/holds", Keep: "hold",
			Body: hold + `,"also":"api#12","place":{"view":"prs","ref":"/w/PROJ-12"},"go":{"label":"Open","view":"prs","args":{"ws":"/w/PROJ-12"}},"hides":["a-row"]}`},
		{Name: "an undo", Method: "POST", Path: "/api/activity/undos", Keep: "undo",
			Body: `{"key":"PROJ-9","text":"Archived","undone":"Restored PROJ-9","undo":{"method":"POST","url":"/api/probe/ok","body":{"key":"PROJ-9"}}}`},
		{Name: "an undo whose way back is refused", Method: "POST", Path: "/api/activity/undos", Keep: "refused",
			Body: `{"key":"PROJ-9","text":"Archived","undo":{"method":"POST","url":"/api/probe/refuse"}}`},
		{Name: "a result note", Method: "POST", Path: "/api/activity/notes",
			Body: `{"kind":"result","key":"PROJ-12","text":"Pushed edge","also":"CI runs again","go":{"label":"Open","view":"prs"}}`},
		{Name: "a fail note with retry", Method: "POST", Path: "/api/activity/notes", Keep: "fail",
			Body: `{"kind":"fail","key":"PROJ-8","text":"Not cleaned: a terminal is at work","retry":{"method":"POST","url":"/api/probe/ok"}}`},
		{Name: "a fail note whose retry is refused", Method: "POST", Path: "/api/activity/notes", Keep: "failagain",
			Body: `{"kind":"fail","key":"PROJ-8","text":"Not cleaned: a terminal is at work","retry":{"method":"POST","url":"/api/probe/refuse"}}`},
		{Name: "undo an undo", Method: "POST", Path: "/api/activity/{undo}/undo"},
		{Name: "undo an undo, its way back refused", Method: "POST", Path: "/api/activity/{refused}/undo"},
		{Name: "pause a hold", Method: "POST", Path: "/api/activity/holds/{hold}/pause", Body: `{"on":true}`},
		{Name: "undo a hold", Method: "DELETE", Path: "/api/activity/holds/{hold}"},
		{Name: "pause a hold no longer held", Method: "POST", Path: "/api/activity/holds/{hold}/pause", Body: `{"on":true}`},
		{Name: "a hold that goes out", Method: "POST", Path: "/api/activity/holds", Keep: "out", Body: hold + `}`},
		{Name: "a hold whose request is refused", Method: "POST", Path: "/api/activity/holds", Keep: "failed",
			Body: strings.Replace(hold, "/api/probe/ok", "/api/probe/refuse", 1) + `,"failed":"Not all marked ready"}`},
		{Name: "undo a hold gone out", Method: "DELETE", Path: "/api/activity/holds/{out}", Advance: HoldFor.Milliseconds()},
		{Name: "retry a failed hold", Method: "POST", Path: "/api/activity/{failed}/retry"},
		{Name: "retry a fail note", Method: "POST", Path: "/api/activity/{fail}/retry"},
		{Name: "retry a fail note, refused again", Method: "POST", Path: "/api/activity/{failagain}/retry"},
		{Name: "seen", Method: "POST", Path: "/api/activity/seen", Body: `{"ids":["{out}"]}`},
		{Name: "forget", Method: "POST", Path: "/api/activity/forget", Body: `{"ids":["{out}","nothing"]}`},
		{Name: "the list", Method: "GET", Path: "/api/activity"},
		{Name: "a hold of a hold", Method: "POST", Path: "/api/activity/holds",
			Body: hold + `,"commit":{"method":"POST","url":"/api/activity/holds"}}`},
		{Name: "a hold whose request is over size", Method: "POST", Path: "/api/activity/holds",
			Body: hold + `,"commit":{"method":"POST","url":"/api/probe/ok","body":{"pad":"` + strings.Repeat("x", CommitMax) + `"}}}`},
		{Name: "a hold that says nothing", Method: "POST", Path: "/api/activity/holds",
			Body: strings.Replace(hold, "Sending round 2 to the agent", " ", 1) + `}`},
	}

	e := newHoldEnv(t)
	send := map[string]fakeAnswer{}
	for _, what := range []string{"ok", "refuse"} {
		code, _, raw := e.call(t, "POST", "/api/probe/"+what, "")
		send["/api/probe/"+what] = fakeAnswer{Status: code, Body: json.RawMessage(raw)}
	}
	store := make([]fakeAnswer, 0, len(steps))
	ids := map[string]string{}
	fill := func(s string) string {
		return keptID.ReplaceAllStringFunc(s, func(m string) string {
			if id, ok := ids[m[1:len(m)-1]]; ok {
				return id
			}
			return m
		})
	}
	for _, s := range steps {
		if s.Advance > 0 {
			before := map[string]bool{ids["out"]: true, ids["failed"]: true}
			e.clock.Advance(time.Duration(s.Advance) * time.Millisecond)
			for len(before) > 0 {
				select {
				case id := <-e.settled:
					delete(before, id)
				case <-time.After(30 * time.Second):
					t.Fatalf("%s: never settled: %v", s.Name, before)
				}
			}
		}
		code, out, raw := e.call(t, s.Method, fill(s.Path), fill(s.Body))
		if s.Keep != "" && out.Record != nil {
			ids[s.Keep] = out.Record.ID
		}
		store = append(store, fakeAnswer{Status: code, Body: json.RawMessage(raw)})
	}

	in, err := json.Marshal(map[string]any{"steps": steps, "send": send})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "../../test/notifyfake-answers.mjs")
	var stdout, stderr bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(in), &stdout, &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("notifyfake-answers.mjs: %v\n%s", err, stderr.Bytes())
	}
	var fake []fakeAnswer
	if err := json.Unmarshal(stdout.Bytes(), &fake); err != nil || len(fake) != len(steps) {
		t.Fatalf("notifyfake-answers.mjs answered %d of %d steps (%v): %.300s", len(fake), len(steps), err, stdout.Bytes())
	}
	for i, s := range steps {
		got, want := shapeOfRaw(t, s.Name, "the fake", fake[i].Body), shapeOfRaw(t, s.Name, "the store", store[i].Body)
		if fake[i].Status != store[i].Status || got != want {
			t.Errorf("%s:\nthe fake  %d %s\nthe store %d %s", s.Name, fake[i].Status, got, store[i].Status, want)
		}
	}
}

// shapeOfRaw is an answer's shape in words, failing the test for one that is no JSON object, or, from
// the store, an empty one: every route of the store answers something.
func shapeOfRaw(t *testing.T, step, side string, raw []byte) string {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal(raw, &v); err != nil || len(v) == 0 && side == "the store" {
		t.Errorf("%s: %s answered no JSON object (%v): %.200s", step, side, err, raw)
	}
	return shapeText(shapeOf(v))
}
