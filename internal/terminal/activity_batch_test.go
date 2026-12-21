//go:build darwin || linux

package terminal

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"

	"github.com/svadlamudi/workbench/internal/testkit"
)

const (
	batchFirst  = "11111111-1111-4111-8111-111111111111"
	batchSecond = "22222222-2222-4222-8222-222222222222"
)

func batchLine(tool, description string) string {
	return `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"` + tool + `","input":{"description":"` + description + `"}}]}}` + "\n"
}

func activityBatch(t *testing.T, e *detailEnv, specs ...string) (int, []SessionActivity) {
	t.Helper()
	q := url.Values{"s": specs}
	rec := httptest.NewRecorder()
	handleActivity(e.sd, nil, rec, httptest.NewRequest("GET", "/api/sessions/activity?"+q.Encode(), nil))
	var got struct {
		Sessions []SessionActivity `json:"sessions"`
	}
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, got.Sessions
}

func TestActivityBatch_EverySessionInOneAnswer(t *testing.T) {
	e := newDetailEnv(t, "127.0.0.1:7878")
	testkit.WriteFile(t, filepath.Join(e.projects, "-src-web", batchFirst+".jsonl"), batchLine("Bash", "Run gates"))
	testkit.WriteFile(t, filepath.Join(e.projects, "-src-web", batchSecond+".jsonl"), batchLine("Read", "the plan"))
	unknown := "33333333-3333-4333-8333-333333333333"

	code, got := activityBatch(t, e, batchSecond+"~", batchFirst, unknown+"~")
	if code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	type row struct{ id, name, line string }
	want := []row{{batchSecond, "", "Read the plan"}, {batchFirst, "", "Bash Run gates"}, {unknown, "", ""}}
	if len(got) != len(want) {
		t.Fatalf("%d sessions, want %d: %+v", len(got), len(want), got)
	}
	for i, w := range want {
		if g := (row{got[i].ID, got[i].Name, got[i].LastLine}); g != w {
			t.Errorf("session %d: %+v, want %+v", i, g, w)
		}
	}
}

func TestActivityBatch_Rejects(t *testing.T) {
	e := newDetailEnv(t, "127.0.0.1:7878")
	many := make([]string, activityBatchMax+1)
	for i := range many {
		many[i] = batchFirst
	}
	for name, specs := range map[string][]string{
		"an empty session":    {batchFirst, "~"},
		"an id that is none":  {"../../etc/passwd~"},
		"a name that is none": {"~bad name;rm"},
		"too many sessions":   many,
	} {
		if code, _ := activityBatch(t, e, specs...); code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", name, code)
		}
	}
}

func TestActivity_OneSessionAnswerKeepsItsShape(t *testing.T) {
	e := newDetailEnv(t, "127.0.0.1:7878")
	testkit.WriteFile(t, filepath.Join(e.projects, "-src-web", batchFirst+".jsonl"), batchLine("Bash", "Run gates"))
	rec := httptest.NewRecorder()
	handleActivity(e.sd, nil, rec, httptest.NewRequest("GET", "/api/sessions/activity?id="+batchFirst, nil))
	var a map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
		t.Fatal(err)
	}
	if _, batch := a["sessions"]; batch || string(a["lastLine"]) != `"Bash Run gates"` {
		t.Errorf("answer %s", rec.Body.String())
	}
}
