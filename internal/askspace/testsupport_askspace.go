//go:build darwin || linux

package askspace

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// AskspaceEnv is a server with a spaces_dir, a config file's directory and the ask space routes, the
// ticket routes' login shell and clones directory pointed at the test's: main clones under src whose
// origin is a repo on GitHub, which each clone's url.insteadOf sends to a bare repo under remotes,
// and a stand-in for gh answering from answers.
type AskspaceEnv struct {
	Root, src, Spaces, cfgDir, remotes, work, answers, ghLog string            `json:"-"`
	Srv                                                      *serverpkg.Server `json:"-"`
	As                                                       *Askspaces        `json:"-"`
	Mux                                                      *http.ServeMux    `json:"-"`
}

func NewAskspaceEnv(t *testing.T) *AskspaceEnv {
	t.Helper()
	testkit.GitEnv(t)
	root := testkit.RealTempDir(t)
	e := &AskspaceEnv{Root: root, src: filepath.Join(root, "src"), Spaces: filepath.Join(root, "ws"), cfgDir: filepath.Join(root, "cfg"),
		remotes: filepath.Join(root, "remotes"), work: filepath.Join(root, "work"), answers: filepath.Join(root, "answers"), ghLog: filepath.Join(root, "gh.log"),
		Mux: http.NewServeMux()}
	for _, dir := range []string{e.src, e.Spaces, e.cfgDir, e.remotes, e.work, e.answers} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	bin := filepath.Join(root, "bin")
	script, err := os.ReadFile(filepath.Join("testdata", "askspace", "gh.sh"))
	if err != nil {
		t.Fatal(err)
	}
	textx.WriteScript(t, filepath.Join(bin, "gh"), string(script), "@LOG@", e.ghLog, "@DIR@", e.answers)
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	e.Srv = serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", SpacesDir: e.Spaces, Path: filepath.Join(e.cfgDir, "config.json")})
	o := tickettool.NewTicketTool(e.Srv)
	o.Login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	o.Env = []string{"PATH=" + bin + ":" + filepath.Dir(gitPath) + ":/usr/bin:/bin", "HOME=" + root, "GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1"}
	o.SrcDir = e.src
	tickettool.TicketsBySrv.Store(e.Srv, o)
	t.Cleanup(func() { tickettool.TicketsBySrv.Delete(e.Srv) })
	e.As = NewAskspaces(e.Srv)
	e.As.now = func() time.Time { return testkit.AskspaceClock }
	e.Mux.HandleFunc("GET /api/askspaces/pr", e.As.Handle(e.As.handleLookup))
	e.Mux.HandleFunc("POST /api/askspaces", e.As.Handle(e.As.handleOpen))
	e.Mux.HandleFunc("GET /api/askspaces", e.As.Handle(e.As.handleList))
	e.Mux.HandleFunc("GET /api/askspaces/repos", e.As.Handle(e.As.handleRepos))
	e.Mux.HandleFunc("POST /api/askspaces/remove", e.As.Handle(e.As.handleRemove))
	e.Mux.HandleFunc("POST /api/askspaces/cleanup", e.As.Handle(e.As.handleCleanup))
	e.Mux.HandleFunc("POST /api/workspaces/cleanup", e.As.Handle(e.As.handleWorkspaceCleanup))
	return e
}

// Repo makes the repo name on GitHub, owner acme, as a working repo under work holding one commit
// on branch, pushed to a bare repo under remotes whose HEAD names branch, and the user's clone of
// it under src, whose origin is https://github.com/acme/<name>.git.
func (e *AskspaceEnv) Repo(t *testing.T, name, branch string) (work, clone string) {
	t.Helper()
	work, bare, clone := filepath.Join(e.work, name), filepath.Join(e.remotes, name+".git"), filepath.Join(e.src, name)
	testkit.Git(t, e.work, "init", "-q", "-b", branch, work)
	testkit.WriteFile(t, filepath.Join(work, "README.md"), "# "+name+"\n")
	testkit.WriteFile(t, filepath.Join(work, "main.go"), "package main\n\nfunc main() {}\n")
	testkit.Git(t, work, "add", "-A")
	testkit.Git(t, work, "commit", "-q", "-m", "init")
	testkit.Git(t, e.remotes, "init", "-q", "--bare", "-b", branch, bare)
	testkit.Git(t, work, "push", "-q", bare, branch)
	testkit.Git(t, e.src, "clone", "-q", bare, clone)
	github := "https://github.com/acme/" + name + ".git"
	testkit.Git(t, clone, "remote", "set-url", "origin", github)
	testkit.Git(t, clone, "config", "url."+bare+".insteadOf", github)
	return work, clone
}

// Push pushes a commit of work to a ref of name's bare repo, as GitHub keeps refs/pull/<n>/head.
func (e *AskspaceEnv) Push(t *testing.T, name, work, commit, ref string) {
	t.Helper()
	testkit.Git(t, work, "push", "-q", "--force", filepath.Join(e.remotes, name+".git"), commit+":"+ref)
}

// PR has the gh stand-in answer pull request n of acme/<name>, open: its title, base branch and head.
func (e *AskspaceEnv) PR(t *testing.T, name string, n int, title, base, head string) string {
	t.Helper()
	return e.answerPR(t, name, n, map[string]any{"title": title, "state": "OPEN", "baseRefName": base, "headRefOid": head, "mergeCommit": nil})
}

// Merged has the gh stand-in answer pull request n of acme/<name> as merged into base by the commit
// merge.
func (e *AskspaceEnv) Merged(t *testing.T, name string, n int, base, head, merge string) string {
	t.Helper()
	return e.answerPR(t, name, n, map[string]any{"title": "Merged", "state": gitpkg.AskspaceMerged, "baseRefName": base, "headRefOid": head,
		"mergeCommit": map[string]string{"oid": merge}})
}

// answerPR has the gh stand-in answer pull request n of acme/<name> with fields, its number and link
// added.
func (e *AskspaceEnv) answerPR(t *testing.T, name string, n int, fields map[string]any) string {
	t.Helper()
	link := "https://github.com/acme/" + name + "/pull/" + strconv.Itoa(n)
	fields["number"], fields["url"] = n, link
	data, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(e.answers, "pr-"+strconv.Itoa(n)+".json"), string(data))
	return link
}

func (e *AskspaceEnv) Open(t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.Mux, "POST", "/api/askspaces", body)
}

func (e *AskspaceEnv) lookup(t *testing.T, link string) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.Mux, "GET", "/api/askspaces/pr?"+url.Values{"url": {link}}.Encode(), nil)
}

func (e *AskspaceEnv) Remove(t *testing.T, path string, force bool) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, e.Mux, "POST", "/api/askspaces/remove", map[string]any{"path": path, "force": force})
}

// Journal reads the journal's lines of October 2026.
func (e *AskspaceEnv) Journal(t *testing.T) []map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(e.cfgDir, "journal", "2026-10.jsonl"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var lines []map[string]any
	for line := range strings.SplitSeq(strings.TrimSuffix(string(data), "\n"), "\n") {
		var v map[string]any
		if err := json.Unmarshal([]byte(line), &v); err != nil {
			t.Fatalf("journal line %q: %v", line, err)
		}
		lines = append(lines, v)
	}
	return lines
}

// ghCalls are the gh stand-in's calls, each its arguments.
func (e *AskspaceEnv) ghCalls(t *testing.T) [][]string {
	t.Helper()
	return testkit.Invocations(t, e.ghLog)
}

func AskspaceAnswerOf(t *testing.T, rec *httptest.ResponseRecorder) askspaceAnswer {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	return testkit.Decode[askspaceAnswer](t, rec)
}

// AskspaceChanged is what a space's Changes view lists with no base asked for: the base it shows,
// then the names of the files changed.
func AskspaceChanged(t *testing.T, e *AskspaceEnv, a askspaceAnswer) string {
	t.Helper()
	p := e.Srv.Projects[a.Project]
	if p == nil {
		t.Fatalf("no project for %s", a.Path)
	}
	p.Index()
	pc := p.Changes("")
	var files []string
	for _, f := range pc.Files {
		files = append(files, filepath.Base(f.Rel))
	}
	return pc.Base + ": " + strings.Join(files, " ")
}
