//go:build darwin || linux

package tickets

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"

	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
)

// splitEnv is a ticket env with ACME-12's space and stack: the env's clones api and web, the space's
// worktrees on me/ACME-12, group G3 (api on me/ACME-12-token-cache) and G4 (api and web on
// me/ACME-12-widget-sync, with a go.work naming them and the space's api), and a logs folder
// holding no worktree. ACME-12's ledger entry points its api at G4's.
type splitEnv struct {
	*jira.TicketEnv
	Space, stack, g3, G4 string `json:"-"`
	settled              chan string
	refused              map[string]any // the body of the last refusal SplitJob met
}

func NewSplitEnv(t *testing.T) *splitEnv {
	t.Helper()
	e := &splitEnv{TicketEnv: jira.NewTicketEnv(t), settled: make(chan string, 16)}
	activity.JobsOf(e.Srv).Settled(func(id string) { e.settled <- id })
	e.Space, e.stack = filepath.Join(e.Spaces, "ACME-12"), filepath.Join(e.Spaces, "ACME-12-stack")
	e.g3, e.G4 = filepath.Join(e.stack, "G3"), filepath.Join(e.stack, "G4")
	for _, repo := range []string{"api", "web"} {
		clone := filepath.Join(e.Src, repo)
		testkit.Git(t, clone, "worktree", "add", "-q", "-b", "me/ACME-12", filepath.Join(e.Space, repo))
		testkit.Git(t, clone, "worktree", "add", "-q", "-b", "me/ACME-12-widget-sync", filepath.Join(e.G4, repo))
	}
	testkit.Git(t, filepath.Join(e.Src, "api"), "worktree", "add", "-q", "-b", "me/ACME-12-token-cache", filepath.Join(e.g3, "api"))
	testkit.WriteFile(t, filepath.Join(e.stack, "logs", "run.log"), "x\n")
	testkit.WriteFile(t, filepath.Join(e.G4, "go.work"), "go 1.25\n\nuse (\n\t"+filepath.Join(e.G4, "api")+"\n\t"+filepath.Join(e.G4, "web")+
		" // the UI\n\t"+filepath.Join(e.Space, "api")+"\n)\n")
	testkit.WriteFile(t, filepath.Join(e.G4, "go.work.sum"), "example.com/a v1.0.0 h1:aaa=\n")
	testkit.WriteFile(t, filepath.Join(e.Tickets, "ACME-12.json"), `{"key": "ACME-12", "status": "implementing", "repos": {`+
		`"api": {"branch": "me/ACME-12-widget-sync", "worktree": "`+filepath.Join(e.G4, "api")+`", "pr": "https://github.com/example/api/pull/250", "state": "OPEN"},`+
		`"web": {"branch": "me/ACME-12", "worktree": "`+filepath.Join(e.Space, "web")+`"}}}`)
	textx.WriteScript(t, filepath.Join(e.Bin, "gh"), testkit.StandInStackGH, "@DIR@", e.Root)
	e.Srv.Cfg.DocsDir = filepath.Join(e.Root, "docs")
	return e
}

// pr has gh list a PR for a branch of example/<repo>.
func (e *splitEnv) pr(t *testing.T, repo, branch, url, state string) {
	t.Helper()
	testkit.WriteFile(t, filepath.Join(e.Root, "gh", "example_"+repo+"@"+strings.ReplaceAll(branch, "/", "_")),
		`[{"number":1,"url":"`+url+`","state":"`+state+`","mergedAt":null,"updatedAt":"2026-11-01T00:00:00Z"}]`)
}

// Split splits as the dialog does, and answers as the route did before a split was a job: a refusal
// as it came; a job started, once it ended, 200 with its result when done, 502 when it failed.
func (e *splitEnv) Split(t *testing.T, body map[string]any) (int, stackSplitAnswer, map[string]any) {
	t.Helper()
	code, r := e.SplitJob(t, body)
	if r == nil {
		raw, _ := json.Marshal(e.refused)
		var ans stackSplitAnswer
		_ = json.Unmarshal(raw, &ans)
		return code, ans, e.refused
	}
	var ans stackSplitAnswer
	var raw map[string]any
	if err := json.Unmarshal(r.Job.Result, &ans); err != nil {
		t.Fatalf("a split's result: %v: %s", err, r.Job.Result)
	}
	_ = json.Unmarshal(r.Job.Result, &raw)
	if r.State == activity.StateDone {
		return http.StatusOK, ans, raw
	}
	return http.StatusBadGateway, ans, raw
}

// SplitJob starts a split and, when it starts a job (202), waits for it to end and answers its record;
// a refusal answers its status and no record, its body kept as Split answers it.
func (e *splitEnv) SplitJob(t *testing.T, body map[string]any) (int, *activity.Record) {
	t.Helper()
	rec := testkit.Call(t, e.Mux, "POST", "/api/stacks/split", body)
	if rec.Code != http.StatusAccepted {
		e.refused = testkit.Decode[map[string]any](t, rec)
		return rec.Code, nil
	}
	start := testkit.Decode[struct {
		Job activity.Record `json:"job"`
	}](t, rec)
	r := e.waitJob(t, start.Job.ID)
	return rec.Code, &r
}

// waitJob waits for the job id to end and answers its record.
func (e *splitEnv) waitJob(t *testing.T, id string) activity.Record {
	t.Helper()
	for {
		select {
		case got := <-e.settled:
			if got != id {
				continue
			}
			r, _, err := activity.JobsOf(e.Srv).Get(id)
			if err != nil {
				t.Fatal(err)
			}
			return r
		case <-time.After(time.Minute):
			t.Fatalf("the split's job %s never ended", id)
		}
	}
}
