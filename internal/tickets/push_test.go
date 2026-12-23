package tickets

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
)

func gitRun(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=alex", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false"}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// newPushEnv is a ticket PROJ-12 whose repo api is a clone of a bare origin with one unpushed commit
// on branch PROJ-12.
func newPushEnv(t *testing.T) (e *jira.TicketEnv, clone string) {
	t.Helper()
	e = jira.NewTicketEnv(t)
	origin, clone := filepath.Join(e.Root, "origin.git"), filepath.Join(e.Root, "wt", "api")
	gitRun(t, e.Root, "init", "-q", "--bare", "-b", "main", origin)
	gitRun(t, e.Root, "clone", "-q", origin, clone)
	testkit.WriteFile(t, filepath.Join(clone, "a.txt"), "a\n")
	gitRun(t, clone, "add", "a.txt")
	gitRun(t, clone, "commit", "-qm", "first")
	gitRun(t, clone, "push", "-q", "origin", "HEAD:main")
	gitRun(t, clone, "checkout", "-qb", "PROJ-12")
	testkit.WriteFile(t, filepath.Join(clone, "b.txt"), "b\n")
	gitRun(t, clone, "add", "b.txt")
	gitRun(t, clone, "commit", "-qm", "lint fix")
	testkit.WriteFile(t, filepath.Join(e.Tickets, "PROJ-12.json"), `{"key": "PROJ-12", "title": "Ship it", "status": "in-review", "started": "2026-12-01", `+
		`"updated": "2026-12-10T09:00:00Z", "completed": null, "repos": {"api": {"branch": "PROJ-12", "worktree": "`+clone+`", "pr": "https://github.com/acme/api/pull/7"}}, "sessions": {}, "deploy": {}}`)
	return e, clone
}

// push pushes as Push's confirm does: a refusal answers its status and no record; a job started (202)
// answers once it ended, with its record.
func push(t *testing.T, e *jira.TicketEnv, body map[string]any) (int, *activity.Record, []byte) {
	t.Helper()
	js, ended := activity.JobsOf(e.Srv), settledOf(e)
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/push", body)
	if rec.Code != http.StatusAccepted {
		return rec.Code, nil, rec.Body.Bytes()
	}
	id := testkit.Decode[struct {
		Job activity.Record `json:"job"`
	}](t, rec).Job.ID
	return rec.Code, waitEnded(t, js, ended, id), rec.Body.Bytes()
}

// retryPush is Retry of a push's record, answering it once it ended again.
func retryPush(t *testing.T, e *jira.TicketEnv, id string) *activity.Record {
	t.Helper()
	js, ended := activity.JobsOf(e.Srv), settledOf(e)
	if rec := testkit.Call(t, e.Mux, "POST", "/api/activity/"+id+"/retry", nil); rec.Code >= 300 {
		t.Fatalf("retry: %d %s", rec.Code, rec.Body)
	}
	return waitEnded(t, js, ended, id)
}

// settledOf has the env's job runner tell the channel it answers each job that ends, from now on.
func settledOf(e *jira.TicketEnv) chan string {
	ended := make(chan string, 8)
	activity.JobsOf(e.Srv).Settled(func(id string) {
		select {
		case ended <- id:
		default:
		}
	})
	return ended
}

func waitEnded(t *testing.T, js *activity.Jobs, ended chan string, id string) *activity.Record {
	t.Helper()
	for {
		select {
		case got := <-ended:
			if got != id {
				continue
			}
			r, _, err := js.Get(id)
			if err != nil {
				t.Fatal(err)
			}
			return &r
		case <-time.After(time.Minute):
			t.Fatalf("the push %s never ended", id)
		}
	}
}

func resultOf[T any](t *testing.T, r *activity.Record) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(r.Job.Result, &v); err != nil {
		t.Fatalf("its result: %v: %s", err, r.Job.Result)
	}
	return v
}

// jobLine is what a job's record says, as its line and the list show it.
type jobLine struct {
	Kind, Name, Key, State, Text string
	Place                        activity.Place
	Go                           string
	Stop, Retry                  bool
	Usually                      int64
}

func lineOf(r activity.Record) jobLine {
	l := jobLine{Kind: r.Kind, Key: r.Key, State: r.State, Text: r.Text, Stop: r.Can.Stop, Retry: r.Can.Retry}
	if r.Job != nil {
		l.Name, l.Usually = r.Job.Name, r.Job.Usually
	}
	if r.Place != nil {
		l.Place = *r.Place
	}
	if r.Go != nil {
		l.Go = r.Go.Label + " " + r.Go.View + " " + string(r.Go.Args)
	}
	return l
}

type pushAnswer struct {
	OK    bool   `json:"ok"`
	Error string `json:"error"`
	Repos []struct {
		Name    string `json:"name"`
		Ahead   int    `json:"ahead"`
		Pushed  bool   `json:"pushed"`
		Dirty   bool   `json:"dirty"`
		Done    bool   `json:"done"`
		Commits []struct {
			SHA     string `json:"sha"`
			Subject string `json:"subject"`
		} `json:"commits"`
	} `json:"repos"`
}

func TestAheadAndPush(t *testing.T) {
	t.Parallel()
	e, clone := newPushEnv(t)
	rec := testkit.Call(t, e.Mux, "GET", "/api/workspace/ahead?key=PROJ-12", nil)
	got := testkit.Decode[pushAnswer](t, rec)
	if rec.Code != http.StatusOK || len(got.Repos) != 1 || got.Repos[0].Name != "api" || got.Repos[0].Ahead != 1 || got.Repos[0].Pushed {
		t.Fatalf("ahead: %d %s", rec.Code, rec.Body)
	}
	if cs := got.Repos[0].Commits; len(cs) != 1 || cs[0].Subject != "lint fix" || len(cs[0].SHA) < 7 {
		t.Fatalf("ahead lists the commit a push sends: %s", rec.Body)
	}
	code, r, raw := push(t, e, map[string]any{"key": "PROJ-12", "repos": []string{"api"}})
	if code != http.StatusAccepted || r.State != activity.StateDone {
		t.Fatalf("push: %d %s", code, raw)
	}
	if got = resultOf[pushAnswer](t, r); !got.OK || !got.Repos[0].Done || got.Repos[0].Ahead != 0 || !got.Repos[0].Pushed {
		t.Fatalf("pushed: %s", r.Job.Result)
	}
	if remote := gitRun(t, clone, "ls-remote", "origin", "PROJ-12"); remote == "" {
		t.Fatalf("origin has no PROJ-12 branch")
	}
}

func TestPushRefusesDirtyTreeAndUnknownRepo(t *testing.T) {
	t.Parallel()
	e, clone := newPushEnv(t)
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/push", map[string]any{"key": "PROJ-12", "repos": []string{"web"}})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "web is not a repo of PROJ-12") {
		t.Errorf("unknown repo: %d %s", rec.Code, rec.Body)
	}
	if err := os.WriteFile(filepath.Join(clone, "a.txt"), []byte("edited\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = testkit.Call(t, e.Mux, "POST", "/api/tickets/push", map[string]any{"key": "PROJ-12", "repos": []string{"api"}})
	got := testkit.Decode[pushAnswer](t, rec)
	if rec.Code != http.StatusConflict || got.OK || !strings.Contains(got.Error, "uncommitted changes") {
		t.Fatalf("dirty: %d %s", rec.Code, rec.Body)
	}
	if remote := gitRun(t, clone, "ls-remote", "origin", "PROJ-12"); remote != "" {
		t.Fatalf("the dirty tree was pushed: %s", remote)
	}
}

// A push that checks out answers 202 with its job (tickets.push): about its ticket on the PRs pane,
// Open going to its workspace's PRs tab, saying what it pushes, with no Stop; each repo a part landing
// as it ends. Done, "Pushed api: CI runs
// again"; failed, "Not pushed: api: <why>" with Retry, which pushes again from its kept request.
func TestPushJob(t *testing.T) {
	t.Parallel()
	e, clone := newPushEnv(t)
	origin := filepath.Join(e.Root, "origin.git")
	if err := os.Rename(origin, origin+".away"); err != nil {
		t.Fatal(err)
	}
	space := filepath.Join(e.Spaces, "PROJ-12")
	if err := os.MkdirAll(space, 0o755); err != nil {
		t.Fatal(err)
	}
	ended := settledOf(e)
	rec := testkit.Call(t, e.Mux, "POST", "/api/tickets/push", map[string]any{"key": "PROJ-12", "repos": []string{"api"}})
	started := testkit.Decode[struct {
		Job    activity.Record `json:"job"`
		Joined bool            `json:"joined"`
	}](t, rec)
	want := jobLine{Kind: activity.KindJob, Name: pushJobName, Key: "PROJ-12", State: started.Job.State, Text: "Pushing api", Place: activity.Place{View: "prs", Ref: "PROJ-12"},
		Go: `Open PRs workspace {"pane":"prs","path":"` + space + `"}`, Usually: (10 * time.Second).Milliseconds()}
	if got := lineOf(started.Job); rec.Code != http.StatusAccepted || got != want || started.Joined {
		t.Fatalf("started: %d %+v\nwant 202 %+v", rec.Code, got, want)
	}
	failed := waitEnded(t, activity.JobsOf(e.Srv), ended, started.Job.ID)
	parts := failed.Job.Parts
	if failed.State != activity.StateFailed || !strings.HasPrefix(failed.Text, "Not pushed: api: ") || !failed.Can.Retry || failed.Can.Stop ||
		len(parts) != 1 || parts[0].Key != "api" || parts[0].State != "failed" || parts[0].Error == "" || resultOf[pushAnswer](t, failed).OK {
		t.Fatalf("an origin gone: %+v %s", lineOf(*failed), failed.Job.Result)
	}
	if err := os.Rename(origin+".away", origin); err != nil {
		t.Fatal(err)
	}
	done := retryPush(t, e, failed.ID)
	parts = done.Job.Parts
	if done.State != activity.StateDone || done.Text != "Pushed api: CI runs again" || len(parts) != 1 || parts[0].State != "done" || parts[0].Text != "pushed" {
		t.Errorf("retried: %+v %+v", lineOf(*done), parts)
	}
	if remote := gitRun(t, clone, "ls-remote", "origin", "PROJ-12"); remote == "" {
		t.Error("the retry did not push")
	}
}

// The same ticket's push asked again while one runs joins it: 200, the running job's record, joined;
// one push is made.
func TestPushJoins(t *testing.T) {
	t.Parallel()
	e, clone := newPushEnv(t)
	release := filepath.Join(e.Root, "release")
	testkit.WriteFile(t, filepath.Join(clone, ".git", "hooks", "pre-push"), "#!/bin/sh\nwhile [ ! -e '"+release+"' ]; do sleep 0.05; done\n")
	if err := os.Chmod(filepath.Join(clone, ".git", "hooks", "pre-push"), 0o755); err != nil {
		t.Fatal(err)
	}
	ended := settledOf(e)
	type started struct {
		Job    activity.Record `json:"job"`
		Joined bool            `json:"joined"`
	}
	body := map[string]any{"key": "PROJ-12", "repos": []string{"api"}}
	first := testkit.Call(t, e.Mux, "POST", "/api/tickets/push", body)
	second := testkit.Call(t, e.Mux, "POST", "/api/tickets/push", body)
	a, b := testkit.Decode[started](t, first), testkit.Decode[started](t, second)
	testkit.WriteFile(t, release, "")
	if got, want := []any{first.Code, a.Joined, second.Code, b.Joined, b.Job.ID == a.Job.ID}, []any{http.StatusAccepted, false, http.StatusOK, true, true}; !slices.Equal(got, want) {
		t.Fatalf("pushed twice: %v; want %v", got, want)
	}
	if a.Job.Go != nil {
		t.Errorf("a ticket without a workspace has Open %+v", *a.Job.Go)
	}
	if r := waitEnded(t, activity.JobsOf(e.Srv), ended, a.Job.ID); r.State != activity.StateDone {
		t.Errorf("the push ended %s: %s", r.State, r.Text)
	}
}
