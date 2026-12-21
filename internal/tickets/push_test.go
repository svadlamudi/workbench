package tickets

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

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
	rec = testkit.Call(t, e.Mux, "POST", "/api/tickets/push", map[string]any{"key": "PROJ-12", "repos": []string{"api"}})
	got = testkit.Decode[pushAnswer](t, rec)
	if rec.Code != http.StatusOK || !got.OK || !got.Repos[0].Done || got.Repos[0].Ahead != 0 || !got.Repos[0].Pushed {
		t.Fatalf("push: %d %s", rec.Code, rec.Body)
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
