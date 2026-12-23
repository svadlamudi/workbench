//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

// A split that checks out answers 202 with its job (stack.split), which says what it does, where it
// lands and where Open goes, has no Stop, and ends done in the split's words or failed in why, with
// Retry; the split's answer is its result.
func TestStackSplitJob(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name       string
		lock       string // a worktree locked, so that its move fails
		group, key string
		ended      string
		text       string
		retry      bool
	}{
		{name: "done", group: "G4", key: "nt-acme12-widget-sync", ended: activity.StateDone, text: "Split G4 off to nt-acme12-widget-sync"},
		{name: "its move failed", lock: "G3", group: "G3", key: "nt-acme12-token-cache", ended: activity.StateFailed, retry: true,
			text: "Not split: api did not move: "},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			e := NewSplitEnv(t)
			if c.lock != "" {
				testkit.Git(t, filepath.Join(e.Src, "api"), "worktree", "lock", filepath.Join(e.stack, c.lock, "api"))
			}
			group, target := filepath.Join(e.stack, c.group), filepath.Join(e.Spaces, c.key)
			rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/split", map[string]any{"ws": e.Space, "group": c.group, "key": c.key})
			started := testkit.Decode[struct {
				Job activity.Record `json:"job"`
			}](t, rec).Job
			path, _ := json.Marshal(map[string]string{"path": target})
			want := jobLine{Kind: activity.KindJob, Name: splitJobName, Key: c.key, State: started.State, Text: "Splitting " + c.group + " off to " + c.key,
				Place: activity.Place{View: "stack", Ref: group}, Go: "Open workspace workspace " + string(path), Usually: (30 * time.Second).Milliseconds()}
			if got := lineOf(started); rec.Code != http.StatusAccepted || got != want || (started.State != "running" && started.State != "queued") {
				t.Fatalf("started: %d %+v\nwant 202 %+v", rec.Code, got, want)
			}
			ended := e.waitJob(t, started.ID)
			var ans stackSplitAnswer
			if err := json.Unmarshal(ended.Job.Result, &ans); err != nil || ans.Key != c.key || ans.Path != target {
				t.Errorf("its result: %v %s", err, ended.Job.Result)
			}
			if got := lineOf(ended); got.State != c.ended || len(got.Text) < len(c.text) || got.Text[:len(c.text)] != c.text || got.Retry != c.retry || got.Stop {
				t.Errorf("ended %+v, want %s %q…, retry %v", got, c.ended, c.text, c.retry)
			}
		})
	}
}

// Retry of a failed split runs it again from its kept request, checked again: the lock gone, it moves
// what is left; what its request keeps names the key it went to, never create, so a retry makes no
// second issue.
func TestStackSplitRetry(t *testing.T) {
	t.Parallel()
	e := NewSplitEnv(t)
	clone, wt := filepath.Join(e.Src, "api"), filepath.Join(e.g3, "api")
	testkit.Git(t, clone, "worktree", "lock", wt)
	code, r := e.SplitJob(t, map[string]any{"ws": e.Space, "group": "G3", "key": "nt-acme12-token-cache", "title": "Token cache"})
	if code != http.StatusAccepted || r.State != activity.StateFailed || !r.Can.Retry {
		t.Fatalf("a split whose move fails: %d %+v", code, r)
	}
	_, kept, _ := activity.Of(e.Srv).Get(r.ID)
	if want := `{"ws":"` + e.Space + `","group":"G3","key":"nt-acme12-token-cache","title":"Token cache","force":false,"create":null}`; kept == nil || string(kept.Body) != want {
		t.Errorf("kept %+v\nwant %s", kept, want)
	}
	testkit.Git(t, clone, "worktree", "unlock", wt)
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+r.ID+"/retry", nil); rec.Code != http.StatusOK && rec.Code != http.StatusAccepted {
		t.Fatalf("retry: %d %s", rec.Code, rec.Body)
	}
	again := e.waitJob(t, r.ID)
	if again.State != activity.StateDone || again.Text != "Split G3 off to nt-acme12-token-cache" || !worktreeAt(t, clone, filepath.Join(e.Spaces, "nt-acme12-token-cache", "api")) {
		t.Errorf("retried: %+v", lineOf(again))
	}
}

// splitKept keeps the key a split resolved to: a create's issue key, never create itself.
func TestSplitKept(t *testing.T) {
	in := stackSplitRequest{WS: "/s/ACME-12", Group: "G4", Create: &jira.JiraCreateRequest{Project: "ACME", Summary: "Widget sync"}, Force: true}
	got := string(splitKept(in, &stackSplit{key: "ACME-31", title: "Widget sync"}))
	if want := `{"ws":"/s/ACME-12","group":"G4","key":"ACME-31","title":"Widget sync","force":true,"create":null}`; got != want {
		t.Errorf("%s\nwant %s", got, want)
	}
}

// A split that went through ends done in its words, what it did not finish after the move its also
// (plain words, then what each step said); news of what it did is no caveat; one that failed says why.
func TestSplitResult(t *testing.T) {
	p := &stackSplit{group: "G1", key: "ACME-9"}
	for _, c := range []struct {
		name       string
		ans        stackSplitAnswer
		text, also string
	}{
		{"clean", stackSplitAnswer{Notes: []string{}}, "Split G1 off to ACME-9", ""},
		{"news only", stackSplitAnswer{Notes: []string{"ended the terminals ACME-12-sh", "left running: walkthrough"}}, "Split G1 off to ACME-9", ""},
		{"a PR not looked up", stackSplitAnswer{Notes: []string{"ended the terminals ACME-12-sh", "api: its PR was not looked up: no remote"}},
			"Split G1 off to ACME-9", "But a PR could not be looked up. api: its PR was not looked up: no remote."},
		{"two steps", stackSplitAnswer{Notes: []string{"tix set ACME-9 notes x failed: tix: bad field", "go.work: no such file", "web: its PR was not looked up: timeout"}},
			"Split G1 off to ACME-9", "But a ticket tool command failed, the Go workspace file was not updated and a PR could not be looked up. tix set ACME-9 notes x failed: tix: bad field. go.work: no such file. web: its PR was not looked up: timeout."},
		{"failed", stackSplitAnswer{Error: "api has changes", Notes: []string{"go.work: no such file"}}, "Not split: api has changes", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := splitResult(p, c.ans)
			if r.Text != c.text || r.Also != c.also {
				t.Errorf("got %q / %q\nwant %q / %q", r.Text, r.Also, c.text, c.also)
			}
		})
	}
}
