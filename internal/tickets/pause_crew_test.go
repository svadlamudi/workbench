//go:build darwin || linux

package tickets

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSetHold(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := SetHold(dir, "PROJ-12", true); err != nil || !Held(dir, "PROJ-12") {
		t.Fatalf("on: %v, held %v", err, Held(dir, "PROJ-12"))
	}
	if err := SetHold(dir, "PROJ-12", false); err != nil || Held(dir, "PROJ-12") {
		t.Fatalf("off: %v, held %v", err, Held(dir, "PROJ-12"))
	}
	if err := SetHold(dir, "PROJ-12", false); err != nil {
		t.Errorf("off twice: %v", err)
	}
	if err := SetHold(dir, "../x", true); err == nil {
		t.Error("bad key accepted")
	}
}

func TestHeldKeys(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if got := HeldKeys(dir); len(got) != 0 {
		t.Errorf("none held: %v", got)
	}
	for _, k := range []string{"PROJ-14", "PROJ-12"} {
		if err := SetHold(dir, k, true); err != nil {
			t.Fatal(err)
		}
	}
	if got := strings.Join(HeldKeys(dir), ","); got != "PROJ-12,PROJ-14" {
		t.Errorf("held %q", got)
	}
}

func TestHandlePause(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	post := func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/tickets/pause", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handlePause(dir, w, r)
		return w
	}
	if w := post(`{"key":"PROJ-12","on":true}`); w.Code != 200 || !strings.Contains(w.Body.String(), `"held":true`) {
		t.Errorf("on: %d %s", w.Code, w.Body)
	}
	if w := post(`{"key":"PROJ-12","on":false}`); w.Code != 200 || !strings.Contains(w.Body.String(), `"held":false`) {
		t.Errorf("off: %d %s", w.Code, w.Body)
	}
	if w := post(`{"key":"a/b"}`); w.Code != 400 {
		t.Errorf("bad key: %d", w.Code)
	}
}

func TestBriefOptionsStartLines(t *testing.T) {
	t.Parallel()
	got := briefOptions("## Options\n\n- Repos: api, web\n- QA env: sandbox\n- Permission mode: auto\n- Stop after: research\n- QA env: prod\n")
	want := briefLaunch{repos: "api, web", qaEnv: "sandbox", permissionMode: "auto", stopAfter: "research"}
	if got != want {
		t.Errorf("%+v, want %+v", got, want)
	}
	if got := briefOptions("## Options\n\n- Repos: ../x\n- Permission mode: yolo\n"); got != (briefLaunch{}) {
		t.Errorf("bad values kept: %+v", got)
	}
}
