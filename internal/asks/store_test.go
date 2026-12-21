package asks

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/transcript"
)

type askEnv struct {
	srv   *serverpkg.Server
	mux   *http.ServeMux
	space string
	proj  string
}

func newAskEnv(t *testing.T) askEnv {
	t.Helper()
	root := t.TempDir()
	e := askEnv{space: filepath.Join(root, "ws", "PROJ-12"), proj: filepath.Join(root, "api")}
	for _, d := range []string{e.space, e.proj} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.srv = serverpkg.ServerWith(&configpkg.Config{SpacesDir: filepath.Join(root, "ws"), SpaceDocsFolder: "docs"})
	e.srv.Cfg.Path = filepath.Join(root, "config", "config.json")
	e.srv.Projects["api"] = serverpkg.NewProject(&configpkg.ProjectConfig{ID: "api", Name: "api", Path: e.proj}, e.srv)
	StoreOf(e.srv).Now = func() time.Time { return time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC) }
	e.mux = http.NewServeMux()
	registerAsks(e.srv, e.mux)
	registerStore(e.srv, e.mux)
	registerAnswer(e.srv, e.mux)
	saved := Sources
	t.Cleanup(func() { Sources = saved })
	Sources = []Source{func(s *serverpkg.Server) []Ask { return StoreOf(s).List() }}
	return e
}

func (e askEnv) post(t *testing.T, path string, body any) (int, map[string]json.RawMessage) {
	t.Helper()
	data, _ := json.Marshal(body)
	w := httptest.NewRecorder()
	e.mux.ServeHTTP(w, httptest.NewRequest(http.MethodPost, path, bytes.NewReader(data)))
	var out map[string]json.RawMessage
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func (e askEnv) list(t *testing.T) []Ask {
	t.Helper()
	w := httptest.NewRecorder()
	e.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/asks", nil))
	var out struct{ Asks []Ask }
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Asks
}

func askOf(t *testing.T, raw map[string]json.RawMessage) Ask {
	t.Helper()
	var a Ask
	if err := json.Unmarshal(raw["ask"], &a); err != nil {
		t.Fatalf("no ask in %s", raw)
	}
	return a
}

func TestStoreSetDoneObsolete(t *testing.T) {
	e := newAskEnv(t)
	code, out := e.post(t, "/api/asks/set", map[string]any{"workspace": e.space, "ask": Ask{Kind: "decision", Title: "Ship api v1.8 today?", Ref: "R-04", AskedBy: "QA agent",
		Options: []Option{{Label: "Ship it", Recommended: true}, {Label: "Wait"}}}})
	if code != http.StatusOK {
		t.Fatalf("set: %d %s", code, out)
	}
	tag := askOf(t, out)
	if tag.Key != "PROJ-12" || tag.State != StateOpen || tag.Since != "2026-12-10T09:00:00Z" || tag.Delivery != "message" {
		t.Errorf("set: %+v", tag)
	}
	if _, err := os.Stat(filepath.Join(e.space, "docs", "asks", "asks.json")); err != nil {
		t.Errorf("a ticket space keeps its asks in its docs: %v", err)
	}
	_, out = e.post(t, "/api/asks/set", map[string]any{"workspace": e.proj, "ask": Ask{Kind: "signin", Title: "Sign in to the sandbox"}})
	signin := askOf(t, out)
	if got := len(e.list(t)); got != 2 {
		t.Fatalf("listed %d asks, want 2", got)
	}

	if code, _ := e.post(t, "/api/asks/done", map[string]any{"id": signin.ID}); code != http.StatusOK {
		t.Fatalf("done: %d", code)
	}
	if code, out = e.post(t, "/api/asks/obsolete", map[string]any{"id": tag.ID, "why": "plan v2 settled it"}); code != http.StatusOK || askOf(t, out).ObsoleteWhy != "plan v2 settled it" {
		t.Fatalf("obsolete: %d %s", code, out)
	}
	got := e.list(t)
	if len(got) != 1 || got[0].ID != tag.ID || got[0].State != StateObsolete {
		t.Fatalf("after done and obsolete: %+v", got)
	}
	if _, out = e.post(t, "/api/asks/dismiss", map[string]any{"id": tag.ID}); string(out["removed"]) != "true" || len(e.list(t)) != 0 {
		t.Errorf("dismissing an obsolete ask removes it: %s", out)
	}

	for name, body := range map[string]any{
		"no title":      map[string]any{"workspace": e.space, "ask": Ask{Kind: "question"}},
		"unknown kind":  map[string]any{"workspace": e.space, "ask": Ask{Kind: "poll", Title: "x"}},
		"no workspace":  map[string]any{"workspace": "/nowhere", "ask": Ask{Kind: "question", Title: "x"}},
		"relative path": map[string]any{"workspace": "ws", "ask": Ask{Kind: "question", Title: "x"}},
	} {
		if code, _ := e.post(t, "/api/asks/set", body); code != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", name, code)
		}
	}
	if code, _ := e.post(t, "/api/asks/done", map[string]any{"id": "s-missing"}); code != http.StatusNotFound {
		t.Errorf("done of no ask: %d", code)
	}
}

func TestAnswerPicksPickerOrMessage(t *testing.T) {
	picker := "Where does the ceiling live?\n\n❯ 1. Per account\n  2. Global\n\nEnter to select · Esc to cancel\n"
	prompt := "╭────────╮\n│ > │\n╰────────╯\n"
	if !ShowsPicker(picker) || ShowsPicker(prompt) {
		t.Errorf("ShowsPicker: picker %v, prompt %v", ShowsPicker(picker), ShowsPicker(prompt))
	}
	one := Ask{Kind: "question", Title: "Where?", Options: []Option{{Label: "Per account"}, {Label: "Global"}}, Delivery: "picker"}
	two := Ask{Kind: "decision", Questions: []Question{{Text: "Ceiling?", Options: []Option{{Label: "Per account"}, {Label: "Global"}}}, {Text: "Back-off?", Options: []Option{{Label: "Retry-After"}, {Label: "Own"}}}}}
	keys := map[string][]string{
		"one option":     PickerKeys(one, []int{1}),
		"two questions":  PickerKeys(two, []int{0, 1}),
		"approve a plan": PickerKeys(Ask{Kind: "gate"}, []int{0}),
		"keep planning":  PickerKeys(Ask{Kind: "gate"}, []int{1}),
		"nothing chosen": PickerKeys(one, nil),
	}
	want := map[string][]string{
		"one option": {"2"}, "two questions": {"1", "2", "Enter"}, "approve a plan": {"1"}, "keep planning": {"Escape"}, "nothing chosen": {"1"},
	}
	if !reflect.DeepEqual(keys, want) {
		t.Errorf("keys %v, want %v", keys, want)
	}
	msgs := map[string]string{
		"one":      MessageOf([]Ask{one}, []int{1}, ""),
		"batched":  MessageOf([]Ask{two}, []int{0, 0}, ""),
		"two asks": MessageOf([]Ask{one, {Title: "Tag?", Options: []Option{{Label: "Yes"}}}}, []int{0, 0}, ""),
		"own text": MessageOf([]Ask{one}, nil, "Per account, but cap it"),
	}
	wantMsgs := map[string]string{
		"one":      "Answer to “Where?”: Global",
		"batched":  "Decisions: 1) Ceiling?: Per account 2) Back-off?: Retry-After",
		"two asks": "Decisions: 1) Where?: Per account 2) Tag?: Yes",
		"own text": "Re: Where?\nPer account, but cap it",
	}
	if !reflect.DeepEqual(msgs, wantMsgs) {
		t.Errorf("messages %q\nwant %q", msgs, wantMsgs)
	}
}

func TestAnswerWithoutTerminalsFails(t *testing.T) {
	e := newAskEnv(t)
	code, out := e.post(t, "/api/asks/answer", map[string]any{"id": "derived:x", "session": "web-1", "choices": []int{0}})
	if code != http.StatusOK || string(out["status"]) != `"failed"` {
		t.Errorf("answer with no terminals: %d %s", code, out)
	}
	if _, out = e.post(t, "/api/asks/answer", map[string]any{}); string(out["status"]) != `"failed"` {
		t.Errorf("answer of nothing: %s", out)
	}
}

func TestAskOfPendingQuestions(t *testing.T) {
	pa := &transcript.PendingAsk{Tool: "AskUserQuestion", ToolUseID: "tu1", At: "2026-12-10T09:01:01Z", Questions: []transcript.PendingQuestion{
		{Question: "Ceiling?", Options: []transcript.PendingOption{{Label: "Per account", Description: "fair"}, {Label: "Global"}}},
		{Question: "Back-off?", Options: []transcript.PendingOption{{Label: "Retry-After"}}},
	}}
	a := AskOfPending(pa, "sid", "/ws/PROJ-12", "PROJ-12", "proj-12")
	if a.ID != "transcript:sid:tu1" || a.Kind != "decision" || a.Title != "2 decisions: Ceiling?" || len(a.Questions) != 2 || a.Questions[0].Options[0].Detail != "fair" ||
		a.Delivery != "picker" || a.Session != "proj-12" {
		t.Errorf("two questions: %+v", a)
	}
	pa.Questions = pa.Questions[:1]
	if a := AskOfPending(pa, "sid", "", "", ""); a.Kind != "question" || a.Title != "Ceiling?" || len(a.Options) != 2 || a.Questions != nil {
		t.Errorf("one question: %+v", a)
	}
	if a := AskOfPending(&transcript.PendingAsk{Tool: "ExitPlanMode", Plan: "1. do it"}, "sid", "", "", ""); a.Kind != "gate" || a.Explainer != "1. do it" || len(a.Options) != 2 {
		t.Errorf("plan: %+v", a)
	}
	if got := tmuxSession("proj-12:@3.%7"); got != "proj-12" {
		t.Errorf("tmuxSession: %q", got)
	}
}
