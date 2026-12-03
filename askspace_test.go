//go:build darwin || linux

package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// askspaceClock is when the tests' spaces are made: Monday, October 19, 09:30 in New York.
var askspaceClock = time.Date(2026, 10, 19, 9, 30, 0, 0, time.FixedZone("EDT", -4*60*60))

// askspaceEnv is a server with a spaces_dir, a config file's directory and the ask space routes, the
// ticket routes' login shell and clones directory pointed at the test's: main clones under src whose
// origin is a repo on GitHub, which each clone's url.insteadOf sends to a bare repo under remotes,
// and a stand-in for gh answering from answers.
type askspaceEnv struct {
	root, src, spaces, cfgDir, remotes, work, answers, ghLog string
	srv                                                      *server
	as                                                       *askspaces
	mux                                                      *http.ServeMux
}

func newAskspaceEnv(t *testing.T) *askspaceEnv {
	t.Helper()
	gitEnv(t)
	root := realTempDir(t)
	e := &askspaceEnv{root: root, src: filepath.Join(root, "src"), spaces: filepath.Join(root, "ws"), cfgDir: filepath.Join(root, "cfg"),
		remotes: filepath.Join(root, "remotes"), work: filepath.Join(root, "work"), answers: filepath.Join(root, "answers"), ghLog: filepath.Join(root, "gh.log"),
		mux: http.NewServeMux()}
	for _, dir := range []string{e.src, e.spaces, e.cfgDir, e.remotes, e.work, e.answers} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	bin := filepath.Join(root, "bin")
	script, err := os.ReadFile(filepath.Join("testdata", "askspace", "gh.sh"))
	if err != nil {
		t.Fatal(err)
	}
	writeScript(t, filepath.Join(bin, "gh"), string(script), "@LOG@", e.ghLog, "@DIR@", e.answers)
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	e.srv = serverWith(&config{Listen: "127.0.0.1:7878", SpacesDir: e.spaces, path: filepath.Join(e.cfgDir, "config.json")})
	o := newTicketTool(e.srv)
	o.login = []string{"/bin/sh", "-c", `exec "$@"`, "sh"}
	o.env = []string{"PATH=" + bin + ":" + filepath.Dir(gitPath) + ":/usr/bin:/bin", "HOME=" + root, "GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1"}
	o.srcDir = e.src
	ticketsBySrv.Store(e.srv, o)
	t.Cleanup(func() { ticketsBySrv.Delete(e.srv) })
	e.as = newAskspaces(e.srv)
	e.as.now = func() time.Time { return askspaceClock }
	e.mux.HandleFunc("GET /api/askspaces/pr", e.as.handle(e.as.handleLookup))
	e.mux.HandleFunc("POST /api/askspaces", e.as.handle(e.as.handleOpen))
	e.mux.HandleFunc("GET /api/askspaces", e.as.handle(e.as.handleList))
	e.mux.HandleFunc("GET /api/askspaces/repos", e.as.handle(e.as.handleRepos))
	e.mux.HandleFunc("POST /api/askspaces/remove", e.as.handle(e.as.handleRemove))
	e.mux.HandleFunc("POST /api/askspaces/cleanup", e.as.handle(e.as.handleCleanup))
	return e
}

// repo makes the repo name on GitHub, owner acme, as a working repo under work holding one commit
// on branch, pushed to a bare repo under remotes whose HEAD names branch, and the user's clone of
// it under src, whose origin is https://github.com/acme/<name>.git.
func (e *askspaceEnv) repo(t *testing.T, name, branch string) (work, clone string) {
	t.Helper()
	work, bare, clone := filepath.Join(e.work, name), filepath.Join(e.remotes, name+".git"), filepath.Join(e.src, name)
	git(t, e.work, "init", "-q", "-b", branch, work)
	writeFile(t, filepath.Join(work, "README.md"), "# "+name+"\n")
	writeFile(t, filepath.Join(work, "main.go"), "package main\n\nfunc main() {}\n")
	git(t, work, "add", "-A")
	git(t, work, "commit", "-q", "-m", "init")
	git(t, e.remotes, "init", "-q", "--bare", "-b", branch, bare)
	git(t, work, "push", "-q", bare, branch)
	git(t, e.src, "clone", "-q", bare, clone)
	github := "https://github.com/acme/" + name + ".git"
	git(t, clone, "remote", "set-url", "origin", github)
	git(t, clone, "config", "url."+bare+".insteadOf", github)
	return work, clone
}

// askspaceCommitFile commits a file in work and answers the commit.
func askspaceCommitFile(t *testing.T, work, file, content string) string {
	t.Helper()
	writeFile(t, filepath.Join(work, file), content)
	git(t, work, "add", "-A")
	git(t, work, "commit", "-q", "-m", "change "+file)
	return revParse(t, work, "HEAD")
}

// push pushes a commit of work to a ref of name's bare repo, as GitHub keeps refs/pull/<n>/head.
func (e *askspaceEnv) push(t *testing.T, name, work, commit, ref string) {
	t.Helper()
	git(t, work, "push", "-q", "--force", filepath.Join(e.remotes, name+".git"), commit+":"+ref)
}

// pr has the gh stand-in answer pull request n of acme/<name>, open: its title, base branch and head.
func (e *askspaceEnv) pr(t *testing.T, name string, n int, title, base, head string) string {
	t.Helper()
	return e.answerPR(t, name, n, map[string]any{"title": title, "state": "OPEN", "baseRefName": base, "headRefOid": head, "mergeCommit": nil})
}

// merged has the gh stand-in answer pull request n of acme/<name> as merged into base by the commit
// merge.
func (e *askspaceEnv) merged(t *testing.T, name string, n int, base, head, merge string) string {
	t.Helper()
	return e.answerPR(t, name, n, map[string]any{"title": "Merged", "state": askspaceMerged, "baseRefName": base, "headRefOid": head,
		"mergeCommit": map[string]string{"oid": merge}})
}

// answerPR has the gh stand-in answer pull request n of acme/<name> with fields, its number and link
// added.
func (e *askspaceEnv) answerPR(t *testing.T, name string, n int, fields map[string]any) string {
	t.Helper()
	link := "https://github.com/acme/" + name + "/pull/" + strconv.Itoa(n)
	fields["number"], fields["url"] = n, link
	data, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(e.answers, "pr-"+strconv.Itoa(n)+".json"), string(data))
	return link
}

func (e *askspaceEnv) open(t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return call(t, e.mux, "POST", "/api/askspaces", body)
}

func (e *askspaceEnv) lookup(t *testing.T, link string) *httptest.ResponseRecorder {
	t.Helper()
	return call(t, e.mux, "GET", "/api/askspaces/pr?"+url.Values{"url": {link}}.Encode(), nil)
}

func (e *askspaceEnv) remove(t *testing.T, path string, force bool) *httptest.ResponseRecorder {
	t.Helper()
	return call(t, e.mux, "POST", "/api/askspaces/remove", map[string]any{"path": path, "force": force})
}

// journal reads the journal's lines of October 2026.
func (e *askspaceEnv) journal(t *testing.T) []map[string]any {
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
func (e *askspaceEnv) ghCalls(t *testing.T) [][]string {
	t.Helper()
	return invocations(t, e.ghLog)
}

// askspaceRefs lists a repo's refs, each "<ref>=<commit>", or "<ref>=-><ref>" for a symbolic one.
func askspaceRefs(t *testing.T, dir string) []string {
	t.Helper()
	out, err := exec.Command("git", "-C", dir, "for-each-ref", "--format=%(refname)=%(if)%(symref)%(then)->%(symref)%(else)%(objectname)%(end)").Output()
	if err != nil {
		t.Fatal(err)
	}
	return strings.Fields(string(out))
}

// askspaceStatus is a checkout's state: its branch, its commit and its changes.
func askspaceStatus(t *testing.T, dir string) string {
	t.Helper()
	var state []string
	for _, args := range [][]string{{"symbolic-ref", "HEAD"}, {"rev-parse", "HEAD"}, {"status", "--porcelain"}} {
		out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).Output()
		if err != nil {
			t.Fatal(err)
		}
		state = append(state, string(out))
	}
	return strings.Join(state, "")
}

// askspaceWorktrees lists the worktrees a clone records, its own first.
func askspaceWorktrees(t *testing.T, clone string) []string {
	t.Helper()
	out, err := exec.Command("git", "-C", clone, "worktree", "list", "--porcelain").Output()
	if err != nil {
		t.Fatal(err)
	}
	var trees []string
	for line := range strings.SplitSeq(string(out), "\n") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok {
			trees = append(trees, p)
		}
	}
	return trees
}

func askspaceAnswerOf(t *testing.T, rec *httptest.ResponseRecorder) askspaceAnswer {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	return decode[askspaceAnswer](t, rec)
}

// A PR space: the confirm dialog's lookup, then a detached worktree of the clone at the PR's head,
// fetched as refs/workbench/pr/<n> with its base, and its marker naming its fork, the commit its
// changes are compared with when no base is asked for, under its base's name: they are the PR's.
// The journal's line, a project discovery made at once, and nothing else written. Opened again it
// follows the PR's head, even force-pushed, while clean; with uncommitted changes it stays, and says
// so. Cleaning it up is refused while dirty, then forced, and takes the PR's ref with it.
func TestAskspacePR(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")
	fork := revParse(t, work, "main")
	git(t, work, "checkout", "-q", "-b", "feature")
	head := askspaceCommitFile(t, work, "token.go", "package main\n\nfunc refresh() {}\n")
	e.push(t, "widget", work, head, "refs/pull/7/head")
	git(t, work, "checkout", "-q", "main")
	askspaceCommitFile(t, work, "later.go", "package main\n") // main moves on after the PR forked
	e.push(t, "widget", work, "main", "refs/heads/main")
	link := e.pr(t, "widget", 7, "Bound\tthe token\nrefresh", "main", head)
	cloneRefs, cloneStatus := askspaceRefs(t, clone), askspaceStatus(t, clone)

	rec := e.lookup(t, link)
	if rec.Code != http.StatusOK {
		t.Fatalf("lookup: %d %s", rec.Code, rec.Body)
	}
	root := filepath.Join(e.spaces, "pr-widget-7")
	dir := filepath.Join(root, "widget")
	want := askspaceLookup{URL: link, Ref: "widget#7", Repo: "acme/widget", Number: 7, Title: "Bound the token refresh", State: "OPEN", Base: "origin/main",
		Head: head, Clone: clone, Path: root, Worktree: dir}
	if got := decode[askspaceLookup](t, rec); got != want {
		t.Errorf("lookup %+v", got)
	}
	if _, err := os.Lstat(root); !errors.Is(err, fs.ErrNotExist) || !slices.Equal(askspaceRefs(t, clone), cloneRefs) {
		t.Fatalf("the lookup changed something: %v", err)
	}

	a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	created := rfc3339(askspaceClock)
	tree := askspaceTree{Name: "widget", Dir: "widget", Branch: "main", Head: head}
	wantMark := askspaceMark{Kind: "pr", URL: link, Repo: "acme/widget", Number: 7, Title: "Bound the token refresh", State: "OPEN", Base: "origin/main",
		Fork: fork, Trees: []askspaceTree{tree}, Created: created}
	if !reflect.DeepEqual(a, askspaceAnswer{askspaceMark: wantMark, Path: root, Project: "pr-widget-7", New: true,
		Results: []askspaceResult{{Name: "widget", Path: dir, Head: head, Outcome: askspaceAdded}}}) {
		t.Errorf("answer %+v", a)
	}
	if got := revParse(t, dir, "HEAD"); got != head {
		t.Errorf("the worktree is at %s, want the PR's head %s", got, head)
	}
	if _, err := exec.Command("git", "-C", dir, "symbolic-ref", "-q", "HEAD").Output(); err == nil {
		t.Error("the worktree is on a branch, want it detached")
	}
	if m, err := askspaceReadMark(root); err != nil || !reflect.DeepEqual(m, wantMark) {
		t.Errorf("marker %+v, %v", m, err)
	}
	if names := dirNames(root); !slices.Equal(names, []string{askspaceMarker, "widget"}) {
		t.Errorf("the space holds %q", names)
	}
	// The clone gained the PR's ref and origin's main: no other ref changed.
	wantRefs := slices.DeleteFunc(slices.Clone(cloneRefs), func(r string) bool { return strings.HasPrefix(r, "refs/remotes/origin/main=") })
	wantRefs = append(wantRefs, "refs/remotes/origin/main="+revParse(t, work, "main"), "refs/workbench/pr/7="+head)
	gotRefs := askspaceRefs(t, clone)
	slices.Sort(wantRefs)
	slices.Sort(gotRefs)
	if !slices.Equal(gotRefs, wantRefs) {
		t.Errorf("the clone's refs %q, want %q", gotRefs, wantRefs)
	}
	if askspaceStatus(t, clone) != cloneStatus {
		t.Errorf("the clone's checkout changed: %q", askspaceStatus(t, clone))
	}
	p := e.srv.projects["pr-widget-7"]
	if p == nil || p.cfg.Path != root {
		t.Fatalf("no project for the space: %v", e.srv.projects)
	}
	p.index()
	for _, base := range []string{"", "origin/main"} {
		pc := p.changes(base)
		var changed []string
		for _, f := range pc.Files {
			changed = append(changed, f.Rel+" "+f.Status)
		}
		if !slices.Equal(changed, []string{filepath.Join("widget", "token.go") + " A"}) || len(pc.Deleted) != 0 || pc.Base != "origin/main" {
			t.Errorf("changes against %q: %q, deleted %v, base %q: want the PR's alone", base, changed, pc.Deleted, pc.Base)
		}
	}
	if repos := p.changes("").Repos; len(repos) != 1 || repos[0].Base != "origin/main" || repos[0].commit != fork {
		t.Errorf("the worktree is compared with %+v, want its fork %s", repos, fork)
	}
	want0 := map[string]any{"at": created, "kind": "askspace", "to": "created", "path": root, "url": link}
	if lines := e.journal(t); len(lines) != 1 || !reflect.DeepEqual(lines[0], want0) {
		t.Errorf("journal %v", lines)
	}
	for _, c := range e.ghCalls(t) {
		if !slices.Equal(c, []string{"pr", "view", link, "--json", "number,title,state,baseRefName,headRefOid,author,mergeCommit"}) {
			t.Errorf("gh ran %q", c)
		}
	}
	if n := len(e.ghCalls(t)); n != 2 {
		t.Errorf("gh ran %d times, want once for the lookup and once for the start", n)
	}
	if !slices.Equal(dirNames(e.root), []string{"answers", "bin", "cfg", "gh.log", "remotes", "src", "work", "ws"}) || !slices.Equal(dirNames(e.spaces), []string{"pr-widget-7"}) {
		t.Errorf("written outside the space: %q, %q", dirNames(e.root), dirNames(e.spaces))
	}

	// A force push: the PR's new head is no descendant of the old one, and the clean worktree follows it.
	git(t, work, "checkout", "-q", "feature")
	git(t, work, "commit", "-q", "--amend", "-m", "bound the token refresh, take 2")
	head2 := revParse(t, work, "HEAD")
	e.push(t, "widget", work, head2, "refs/pull/7/head")
	e.pr(t, "widget", 7, "Bound the token refresh", "main", head2)
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	if a.New || a.Refreshed != created || len(a.Results) != 1 || a.Results[0] != (askspaceResult{Name: "widget", Path: dir, Head: head2, Outcome: askspaceMoved}) {
		t.Errorf("refresh: %+v", a)
	}
	if got := revParse(t, dir, "HEAD"); got != head2 {
		t.Errorf("after the refresh the worktree is at %s, want %s", got, head2)
	}
	if lines := e.journal(t); len(lines) != 2 || lines[1]["to"] != "refreshed" || lines[1]["url"] != link {
		t.Errorf("journal %v", lines)
	}

	// At the head already: nothing moves.
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	if a.Results[0].Outcome != askspaceCurrent {
		t.Errorf("open at the head: %+v", a.Results)
	}

	// Uncommitted changes: the worktree stays where it is, and the answer says why.
	writeFile(t, filepath.Join(dir, "notes.txt"), "mine\n")
	head3 := askspaceCommitFile(t, work, "token.go", "package main\n\nfunc refresh() { /* v3 */ }\n")
	e.push(t, "widget", work, head3, "refs/pull/7/head")
	e.pr(t, "widget", 7, "Bound the token refresh", "main", head3)
	rec = e.lookup(t, link)
	if l := decode[askspaceLookup](t, rec); !l.Exists || l.Kept != "has uncommitted changes" || l.Head != head3 {
		t.Errorf("lookup of a dirty space: %+v", l)
	}
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	if r := a.Results[0]; r.Outcome != askspaceKept || r.Note != "has uncommitted changes" || r.Head != head2 || revParse(t, dir, "HEAD") != head2 {
		t.Errorf("dirty refresh: %+v", r)
	}
	if m, _ := askspaceReadMark(root); m.Trees[0].Head != head2 {
		t.Errorf("the marker says the worktree is at %s, want %s where it stayed", m.Trees[0].Head, head2)
	}

	// Cleaning up: refused while dirty, then forced.
	rec = e.remove(t, root, false)
	if rec.Code != http.StatusConflict || !reflect.DeepEqual(decode[map[string]any](t, rec)["dirty"], []any{"widget"}) {
		t.Fatalf("remove of a dirty space: %d %s", rec.Code, rec.Body)
	}
	if !isDir(dir) {
		t.Fatal("the refused removal removed the worktree")
	}
	rec = e.remove(t, root, true)
	if rec.Code != http.StatusOK || decode[map[string]string](t, rec)["path"] != root {
		t.Fatalf("forced remove: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Lstat(root); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the space is still there: %v", err)
	}
	if trees := askspaceWorktrees(t, clone); len(trees) != 1 {
		t.Errorf("the clone still records %q", trees)
	}
	if refs := askspaceRefs(t, clone); slices.ContainsFunc(refs, func(r string) bool { return strings.HasPrefix(r, askspacePRRefs+"/") }) {
		t.Errorf("the PR's ref stays: %q", refs)
	}
	if _, ok := e.srv.projects["pr-widget-7"]; ok {
		t.Error("the space is still a project")
	}
	if lines := e.journal(t); len(lines) != 5 || lines[4]["to"] != "removed" || lines[4]["path"] != root || lines[4]["url"] != link {
		t.Errorf("journal %v", lines)
	}
	if askspaceStatus(t, clone) != cloneStatus || !isDir(clone) {
		t.Error("the removal touched the clone's checkout")
	}
}

// A PR against another branch than main is compared with its fork from origin/<its base>, the
// project's default base, so that its changes are its own and not those of the branch; a review
// tab's base version, asked for without a base, is the file at that fork too.
func TestAskspacePRBase(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")
	git(t, work, "checkout", "-q", "-b", "release/2")
	fork := askspaceCommitFile(t, work, "release.go", "package main\n")
	e.push(t, "widget", work, "release/2", "refs/heads/release/2")
	git(t, work, "checkout", "-q", "-b", "fix")
	writeFile(t, filepath.Join(work, "release.go"), "package main\n\n// fixed\n")
	head := askspaceCommitFile(t, work, "fix.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/9/head")
	link := e.pr(t, "widget", 9, "Fix the release", "release/2", head)

	a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	if a.Base != "origin/release/2" || a.Fork != fork {
		t.Errorf("base %q, fork %s, want %s", a.Base, a.Fork, fork)
	}
	if got := revParse(t, clone, "refs/remotes/origin/release/2"); got != revParse(t, work, "release/2") {
		t.Errorf("origin/release/2 is %s", got)
	}
	p := e.srv.projects[a.Project]
	p.index()
	for _, base := range []string{"", a.Base} {
		var changed []string
		for _, f := range p.changes(base).Files {
			changed = append(changed, f.Rel)
		}
		if !slices.Equal(changed, []string{filepath.Join("widget", "fix.go"), filepath.Join("widget", "release.go")}) {
			t.Errorf("changes against %q: %q", base, changed)
		}
	}
	f, err := resolveToolFile(p, filepath.Join(a.Path, "widget", "release.go"))
	if err != nil {
		t.Fatal(err)
	}
	res, err := fileBaseOf(t.Context(), f, true, "")
	if err != nil || res.Content != "package main\n" || res.Commit != fork || res.Label != "origin/release/2" {
		t.Errorf("the base version asked for without a base: %+v, %v", res, err)
	}

	// A fork the clone lacks leaves the default bases, shown by their own name.
	mark, err := askspaceReadMark(a.Path)
	if err != nil {
		t.Fatal(err)
	}
	mark.Fork = strings.Repeat("0f", 20)
	if err := askspaceWriteMark(a.Path, mark); err != nil {
		t.Fatal(err)
	}
	if got := askspaceChanged(t, e, a); got != "origin/main: fix.go release.go" {
		t.Errorf("a fork the clone lacks: %s", got)
	}
}

// askspaceChanged is what a space's Changes view lists with no base asked for: the base it shows,
// then the names of the files changed.
func askspaceChanged(t *testing.T, e *askspaceEnv, a askspaceAnswer) string {
	t.Helper()
	p := e.srv.projects[a.Project]
	if p == nil {
		t.Fatalf("no project for %s", a.Path)
	}
	p.index()
	pc := p.changes("")
	var files []string
	for _, f := range pc.Files {
		files = append(files, filepath.Base(f.Rel))
	}
	return pc.Base + ": " + strings.Join(files, " ")
}

// A merged PR is compared with where its head left its base as the base was when merged, the merge
// commit's first parent, which is fetched by its id: the base branch may be gone. Merged with a
// merge commit, GitHub's default, origin/main holds its head, and a space opened while it was open
// keeps its fork as origin/main moves on; a squash, and a stacked PR whose base branch was deleted
// after its merge, show their own commits too.
func TestAskspaceMergedPR(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")

	fork := revParse(t, work, "main")
	git(t, work, "checkout", "-q", "-b", "feature")
	head := askspaceCommitFile(t, work, "token.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/7/head")
	link := e.pr(t, "widget", 7, "Bound the token refresh", "main", head)
	a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	git(t, work, "checkout", "-q", "main")
	askspaceCommitFile(t, work, "later.go", "package main\n")
	git(t, work, "merge", "-q", "--no-ff", "-m", "Merge pull request #7", "feature")
	e.push(t, "widget", work, "main", "refs/heads/main")
	git(t, clone, "fetch", "-q", "origin")
	if got := askspaceChanged(t, e, a); got != "origin/main: token.go" {
		t.Errorf("opened while open, once merged and fetched: %s", got)
	}
	if diff, _ := walkDiff(t.Context(), a.Path, e.srv.projects[a.Project].changes("").Repos); !strings.Contains(diff, "+++ b/widget/token.go") {
		t.Errorf("the diff a walkthrough and the agent get, once merged and fetched: %q", diff)
	}
	e.merged(t, "widget", 7, "main", head, revParse(t, work, "main"))
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	if got := askspaceChanged(t, e, a); a.State != askspaceMerged || a.Fork != fork || got != "origin/main: token.go" {
		t.Errorf("opened once merged: state %s, fork %s, want %s: %s", a.State, a.Fork, fork, got)
	}

	fork = revParse(t, work, "main")
	git(t, work, "checkout", "-q", "-b", "squashed")
	askspaceCommitFile(t, work, "one.go", "package main\n")
	head = askspaceCommitFile(t, work, "two.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/8/head")
	git(t, work, "checkout", "-q", "main")
	git(t, work, "merge", "-q", "--squash", "squashed")
	git(t, work, "commit", "-q", "-m", "Squashed (#8)")
	e.push(t, "widget", work, "main", "refs/heads/main")
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": e.merged(t, "widget", 8, "main", head, revParse(t, work, "main"))}))
	if got := askspaceChanged(t, e, a); a.Fork != fork || got != "origin/main: one.go two.go" {
		t.Errorf("squashed: fork %s, want %s: %s", a.Fork, fork, got)
	}

	git(t, work, "checkout", "-q", "-b", "stack")
	fork = askspaceCommitFile(t, work, "stack.go", "package main\n")
	git(t, work, "checkout", "-q", "-b", "stacked")
	head = askspaceCommitFile(t, work, "stacked.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/9/head")
	git(t, work, "checkout", "-q", "stack")
	git(t, work, "merge", "-q", "--no-ff", "-m", "Merge pull request #9", "stacked")
	merge := revParse(t, work, "stack")
	git(t, work, "checkout", "-q", "main")
	git(t, work, "merge", "-q", "--no-ff", "-m", "Merge pull request #10", "stack")
	e.push(t, "widget", work, "main", "refs/heads/main") // stack itself is not on origin, deleted after the merge
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": e.merged(t, "widget", 9, "stack", head, merge)}))
	if got := askspaceChanged(t, e, a); a.Base != "origin/stack" || a.Fork != fork || got != "origin/stack: stacked.go" {
		t.Errorf("stacked on a branch gone: base %s, fork %s, want %s: %s", a.Base, a.Fork, fork, got)
	}
}

// The PR's head is fetched into refs/workbench/pr/<n>, which no fetch of origin's branches updates
// or prunes: a branch of origin named pr/<n> stays as it was, and once a fetch --prune of the clone
// ran, a clean space of a fork's PR, whose head no branch of origin holds, cleans up without Force,
// taking its ref along.
func TestAskspacePRRef(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")
	git(t, work, "checkout", "-q", "-b", "pr/7")
	branch := askspaceCommitFile(t, work, "branch.go", "package main\n")
	e.push(t, "widget", work, branch, "refs/heads/pr/7")
	git(t, clone, "fetch", "-q", "origin")
	git(t, work, "checkout", "-q", "-b", "seven", "main")
	head := askspaceCommitFile(t, work, "seven.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/7/head")
	askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": e.pr(t, "widget", 7, "Beside a branch pr/7", "main", head)}))
	if got := revParse(t, clone, "refs/remotes/origin/pr/7"); got != branch {
		t.Errorf("origin's branch pr/7 moved to %s, want %s", got, branch)
	}
	if got := revParse(t, clone, askspacePRRef(7)); got != head {
		t.Errorf("%s is %s, want the PR's head %s", askspacePRRef(7), got, head)
	}

	git(t, work, "checkout", "-q", "-b", "fork", "main")
	head = askspaceCommitFile(t, work, "token.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/8/head")
	a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": e.pr(t, "widget", 8, "From a fork", "main", head)}))
	git(t, clone, "fetch", "-q", "--prune", "origin")
	if rec := e.remove(t, a.Path, false); rec.Code != http.StatusOK {
		t.Fatalf("clean up after a pruning fetch: %d %s", rec.Code, rec.Body)
	}
	refs := askspaceRefs(t, clone)
	if slices.Contains(refs, askspacePRRef(8)+"="+head) || !slices.Contains(refs, askspacePRRef(7)+"="+revParse(t, work, "seven")) ||
		!slices.Contains(refs, "refs/remotes/origin/pr/7="+branch) {
		t.Errorf("the clone's refs after cleaning pr-widget-8 up: %q", refs)
	}
}

// A space made before the rename to Workbench, its marker and its PR's ref under their names of then,
// is a space all the same: a PR space, whose walkthroughs run no git and whose fork is its base, and
// whose head the old ref holds, so that it cleans up without Force, taking its marker and that ref
// along. Opened again, it is brought up to date under the new names, and its clean up takes both refs.
func TestAskspaceLegacyNames(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")
	fork := revParse(t, work, "main")
	legacy := func(n int, head string) askspaceAnswer {
		t.Helper()
		e.push(t, "widget", work, head, "refs/pull/"+strconv.Itoa(n)+"/head")
		a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": e.pr(t, "widget", n, "From a fork", "main", head)}))
		if err := os.Rename(filepath.Join(a.Path, askspaceMarker), filepath.Join(a.Path, legacyNameAskspaceMarker)); err != nil {
			t.Fatal(err)
		}
		git(t, clone, "update-ref", legacyNameAskspacePRRefs+"/"+strconv.Itoa(n), head)
		git(t, clone, "update-ref", "-d", askspacePRRef(n))
		return a
	}
	prRefs := func() []string {
		t.Helper()
		return slices.DeleteFunc(askspaceRefs(t, clone), func(r string) bool {
			return strings.HasPrefix(r, "refs/heads/") || strings.HasPrefix(r, "refs/remotes/")
		})
	}

	git(t, work, "checkout", "-q", "-b", "seven")
	a := legacy(7, askspaceCommitFile(t, work, "seven.go", "package main\n"))
	if !askspacePR(e.spaces, a.Path) {
		t.Error("a PR space of before the rename is no PR space")
	}
	if base, label := askspaceBase(e.srv, a.Path); base != fork || label != "origin/main" {
		t.Errorf("its base is %q (%q), want its fork %s", base, label, fork)
	}
	if rec := e.remove(t, a.Path, false); rec.Code != http.StatusOK {
		t.Fatalf("clean up: %d %s", rec.Code, rec.Body)
	}
	if _, err := os.Lstat(a.Path); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the space is still there: %v", err)
	}
	if refs := prRefs(); len(refs) != 0 {
		t.Errorf("the clean up left %q", refs)
	}

	git(t, work, "checkout", "-q", "-b", "eight", "main")
	head := askspaceCommitFile(t, work, "eight.go", "package main\n")
	a = legacy(8, head)
	refreshed := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": a.URL}))
	if refreshed.New || len(refreshed.Results) != 1 || refreshed.Results[0].Outcome != askspaceCurrent {
		t.Errorf("opened again: %+v", refreshed)
	}
	if names := dirNames(a.Path); !slices.Equal(names, []string{askspaceMarker, "widget"}) {
		t.Errorf("the space holds %q, want the new marker alone beside its worktree", names)
	}
	if refs, want := prRefs(), []string{legacyNameAskspacePRRefs + "/8=" + head, askspacePRRef(8) + "=" + head}; !slices.Equal(refs, want) {
		t.Errorf("the clone's PR refs %q, want %q", refs, want)
	}
	if rec := e.remove(t, a.Path, false); rec.Code != http.StatusOK {
		t.Fatalf("clean up once opened again: %d %s", rec.Code, rec.Body)
	}
	if refs := prRefs(); len(refs) != 0 {
		t.Errorf("the clean up left %q", refs)
	}
}

// No git hook runs on the PR's tree, neither the clone's own (a hook manager's, reading its commands
// from the worktree, would run the PR's) nor one the PR commits under a core.hooksPath relative to
// the worktree (husky's .husky/_): not as the space is made, brought up to date, its changes listed
// (a status or a diff refreshing the index runs post-index-change) or cleaned up. Plain git runs
// them, so they would.
func TestAskspaceNoHooks(t *testing.T) {
	for name, inPR := range map[string]bool{"the clone's hooks": false, "the PR's hooks under a relative core.hooksPath": true} {
		t.Run(name, func(t *testing.T) {
			e := newAskspaceEnv(t)
			work, clone := e.repo(t, "widget", "main")
			log := filepath.Join(e.root, "hooks.log")
			hooks := filepath.Join(clone, ".git", "hooks")
			if inPR {
				git(t, clone, "config", "core.hooksPath", ".husky/_")
				hooks = filepath.Join(work, ".husky", "_")
			}
			writeHooks := func() {
				for _, hook := range []string{"post-checkout", "post-index-change", "reference-transaction"} {
					writeScript(t, filepath.Join(hooks, hook), "#!/bin/sh\necho \"$0\" >> @LOG@\n", "@LOG@", log)
				}
			}
			git(t, work, "checkout", "-q", "-b", "feature")
			if inPR {
				writeHooks()
			}
			head := askspaceCommitFile(t, work, "token.go", "package main\n")
			e.push(t, "widget", work, head, "refs/pull/7/head")
			link := e.pr(t, "widget", 7, "Innocent", "main", head)
			if !inPR {
				writeHooks()
			}
			ran := func(what string) {
				t.Helper()
				if data, err := os.ReadFile(log); err == nil {
					t.Errorf("%s ran %q", what, data)
				}
				_ = os.Remove(log)
			}
			// stale gives a file the PR leaves as it was another time, which a status, or a diff against
			// the fork, then refreshes in the index: before now, so that no entry is racily clean and
			// every refresh writes the index.
			stale := func(by time.Duration) {
				t.Helper()
				earlier := time.Now().Add(-by)
				if err := os.Chtimes(filepath.Join(e.spaces, "pr-widget-7", "widget", "main.go"), earlier, earlier); err != nil {
					t.Fatal(err)
				}
			}

			a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
			ran("making the space")
			head = askspaceCommitFile(t, work, "later.go", "package main\n")
			e.push(t, "widget", work, head, "refs/pull/7/head")
			e.pr(t, "widget", 7, "Innocent", "main", head)
			if r := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link})).Results[0]; r.Outcome != askspaceMoved {
				t.Fatalf("refresh: %+v", r)
			}
			ran("bringing it up to date")
			p := e.srv.projects[a.Project]
			stale(time.Hour)
			p.index()
			stale(2 * time.Hour)
			pc := p.changes("")
			stale(3 * time.Hour)
			walkDiff(t.Context(), a.Path, pc.Repos)
			ran("listing its changes")
			stale(4 * time.Hour)
			git(t, filepath.Join(a.Path, "widget"), "status", "--porcelain")
			if data, err := os.ReadFile(log); err != nil || !strings.Contains(string(data), "post-index-change") {
				t.Fatalf("plain git status ran no hook: %q, %v", data, err)
			}
			_ = os.Remove(log)
			if rec := e.remove(t, a.Path, false); rec.Code != http.StatusOK {
				t.Fatalf("clean up: %d %s", rec.Code, rec.Body)
			}
			ran("cleaning it up")
		})
	}
}

// Only a PR space's marker names a workspace's base: a folder directly in spaces_dir, named as a PR
// space, holding a marker of kind pr whose fork is a commit's id. A folder of that name without a
// marker, a marker elsewhere, the main space's, or a fork that is no commit's id names none.
func TestAskspaceBase(t *testing.T) {
	spaces := realTempDir(t)
	s := serverWith(&config{SpacesDir: spaces})
	fork := strings.Repeat("0f", 20)
	space := func(dir, mark string) string {
		t.Helper()
		if mark == "" {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			return dir
		}
		writeFile(t, filepath.Join(dir, askspaceMarker), mark)
		return dir
	}
	pr := space(filepath.Join(spaces, "pr-widget-7"), `{"kind": "pr", "base": "origin/main", "fork": "`+fork+`"}`)
	if base, label := s.workspaceBase(pr); base != fork || label != "origin/main" {
		t.Errorf("a PR space: %q %q", base, label)
	}
	for _, root := range []string{
		space(filepath.Join(spaces, "pr-widget-8"), ""),
		space(filepath.Join(spaces, "pr-widget-9"), `{"kind": "pr", "base": "origin/main", "fork": "HEAD"}`),
		space(filepath.Join(spaces, "main"), `{"kind": "main", "fork": "`+fork+`"}`),
		space(filepath.Join(spaces, "widget"), `{"kind": "pr", "fork": "`+fork+`"}`),
		space(filepath.Join(realTempDir(t), "pr-widget-7"), `{"kind": "pr", "fork": "`+fork+`"}`),
		filepath.Join(pr, "widget"),
	} {
		if base, label := s.workspaceBase(root); base != "" || label != "" {
			t.Errorf("%s: %q %q", root, base, label)
		}
	}
}

// The main space: a detached worktree of each repo picked at its freshly fetched default branch
// (origin's HEAD: main or master), in one folder. Opened again, a clean worktree follows origin; one
// with uncommitted changes, or with commits of its own, stays, and the answer says so; a repo picked
// later joins the others.
func TestAskspaceMain(t *testing.T) {
	e := newAskspaceEnv(t)
	widget, widgetClone := e.repo(t, "widget", "main")
	gadget, gadgetClone := e.repo(t, "gadget", "master")
	e.repo(t, "gizmo", "main")
	newWidget := askspaceCommitFile(t, widget, "new.go", "package main\n")
	e.push(t, "widget", widget, "main", "refs/heads/main")

	rec := call(t, e.mux, "GET", "/api/askspaces/repos", nil)
	if got := decode[map[string][]string](t, rec)["repos"]; !slices.Equal(got, []string{"gadget", "gizmo", "widget"}) {
		t.Errorf("repos %q", got)
	}
	a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "main", "repos": []string{"widget", " gadget ", "widget"}}))
	root := filepath.Join(e.spaces, "main")
	gadgetHead := revParse(t, gadget, "master")
	wantResults := []askspaceResult{{Name: "widget", Path: filepath.Join(root, "widget"), Head: newWidget, Outcome: askspaceAdded},
		{Name: "gadget", Path: filepath.Join(root, "gadget"), Head: gadgetHead, Outcome: askspaceAdded}}
	wantTrees := []askspaceTree{{Name: "gadget", Dir: "gadget", Branch: "master", Head: gadgetHead}, {Name: "widget", Dir: "widget", Branch: "main", Head: newWidget}}
	if !a.New || a.Project != "main" || a.Kind != "main" || a.Base != "" || !reflect.DeepEqual(a.Results, wantResults) || !reflect.DeepEqual(a.Trees, wantTrees) {
		t.Errorf("answer %+v", a)
	}
	if revParse(t, filepath.Join(root, "widget"), "HEAD") != newWidget || revParse(t, widgetClone, "refs/remotes/origin/main") != newWidget {
		t.Error("the widget worktree is not at the freshly fetched origin/main")
	}
	if a.Fork != "" {
		t.Errorf("the main space has a fork %s: its changes are against the default bases", a.Fork)
	}
	if names := dirNames(root); !slices.Equal(names, []string{askspaceMarker, "gadget", "widget"}) {
		t.Errorf("the space holds %q", names)
	}

	// origin moves on: the clean worktree follows, the dirty one and the one with a commit of its own stay.
	widget2 := askspaceCommitFile(t, widget, "newer.go", "package main\n")
	e.push(t, "widget", widget, "main", "refs/heads/main")
	gadget2 := askspaceCommitFile(t, gadget, "g.go", "package main\n")
	e.push(t, "gadget", gadget, "master", "refs/heads/master")
	writeFile(t, filepath.Join(root, "gadget", "README.md"), "edited\n")
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "main", "repos": []string{"widget", "gadget", "gizmo"}}))
	gizmoHead := revParse(t, filepath.Join(e.src, "gizmo"), "refs/remotes/origin/main")
	wantResults = []askspaceResult{{Name: "widget", Path: filepath.Join(root, "widget"), Head: widget2, Outcome: askspaceMoved},
		{Name: "gadget", Path: filepath.Join(root, "gadget"), Head: gadgetHead, Outcome: askspaceKept, Note: "has uncommitted changes"},
		{Name: "gizmo", Path: filepath.Join(root, "gizmo"), Head: gizmoHead, Outcome: askspaceAdded}}
	if a.New || !reflect.DeepEqual(a.Results, wantResults) {
		t.Errorf("refresh: %+v", a.Results)
	}
	if revParse(t, gadgetClone, "refs/remotes/origin/master") != gadget2 || revParse(t, filepath.Join(root, "gadget"), "HEAD") != gadgetHead {
		t.Error("the dirty gadget worktree moved, or its clone did not fetch")
	}
	git(t, filepath.Join(root, "gadget"), "checkout", "-q", "--", "README.md")
	git(t, filepath.Join(root, "widget"), "commit", "-q", "--allow-empty", "-m", "mine")
	askspaceCommitFile(t, widget, "newest.go", "package main\n")
	e.push(t, "widget", widget, "main", "refs/heads/main")
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "main", "repos": []string{"widget", "gadget"}}))
	if r := a.Results[0]; r.Outcome != askspaceKept || r.Note != "has commits of its own" {
		t.Errorf("a worktree with a commit of its own: %+v", r)
	}
	if r := a.Results[1]; r.Outcome != askspaceMoved || r.Head != gadget2 {
		t.Errorf("the cleaned gadget worktree: %+v", r)
	}
	if m, _ := askspaceReadMark(root); len(m.Trees) != 3 || m.Refreshed != rfc3339(askspaceClock) {
		t.Errorf("marker %+v", m)
	}
	var tos []any
	for _, l := range e.journal(t) {
		if l["path"] != root || l["kind"] != "askspace" || l["url"] != nil {
			t.Errorf("journal line %v", l)
		}
		tos = append(tos, l["to"])
	}
	if !reflect.DeepEqual(tos, []any{"created", "refreshed", "refreshed"}) {
		t.Errorf("journal %v", tos)
	}
	if n := len(e.ghCalls(t)); n != 0 {
		t.Errorf("gh ran %d times for the main space", n)
	}

	// On a branch: the worktree is the user's now, and stays.
	git(t, filepath.Join(root, "gadget"), "switch", "-q", "-c", "mine")
	a = askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "main", "repos": []string{"gadget"}}))
	if r := a.Results[0]; r.Outcome != askspaceKept || r.Note != "is on branch mine" {
		t.Errorf("a worktree on a branch: %+v", r)
	}

	// Cleaning up removes every worktree, but not without force while one holds a commit no ref
	// does; the clones stay.
	git(t, filepath.Join(root, "gadget"), "switch", "-q", "--detach")
	rec = e.remove(t, root, false)
	if got := decode[map[string]any](t, rec); rec.Code != http.StatusConflict || !reflect.DeepEqual(got["commits"], []any{"widget"}) ||
		got["error"] != "widget has commits no branch holds: Force removes them too" {
		t.Fatalf("remove of a worktree with a commit of its own: %d %s", rec.Code, rec.Body)
	}
	if rec = e.remove(t, root, true); rec.Code != http.StatusOK {
		t.Fatalf("forced remove: %d %s", rec.Code, rec.Body)
	}
	for _, clone := range []string{widgetClone, gadgetClone, filepath.Join(e.src, "gizmo")} {
		if trees := askspaceWorktrees(t, clone); len(trees) != 1 {
			t.Errorf("%s still records %q", clone, trees)
		}
	}
	if !slices.Equal(dirNames(e.spaces), []string{}) || !slices.Equal(dirNames(e.src), []string{"gadget", "gizmo", "widget"}) {
		t.Errorf("spaces %q, clones %q", dirNames(e.spaces), dirNames(e.src))
	}
}

// A space deleted by hand leaves its worktree recorded in the clone; opening it again clears that
// record and makes it anew.
func TestAskspaceDeletedByHand(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")
	head := askspaceCommitFile(t, work, "x.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/3/head")
	link := e.pr(t, "widget", 3, "X", "main", head)
	askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	root := filepath.Join(e.spaces, "pr-widget-3")
	if err := os.RemoveAll(root); err != nil {
		t.Fatal(err)
	}
	a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	if !a.New || a.Results[0].Outcome != askspaceAdded || revParse(t, filepath.Join(root, "widget"), "HEAD") != head {
		t.Errorf("made again: %+v", a)
	}
	if trees := askspaceWorktrees(t, clone); len(trees) != 2 || trees[1] != filepath.Join(root, "widget") {
		t.Errorf("the clone records %q", trees)
	}
}

// What the routes refuse, and that a refusal leaves everything as it was.
func TestAskspaceRefusals(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")
	head := askspaceCommitFile(t, work, "x.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/5/head")
	link := e.pr(t, "widget", 5, "X", "main", head)
	_, other := e.repo(t, "other", "main")
	git(t, other, "remote", "set-url", "origin", "git@github.com:elsewhere/other.git")
	e.pr(t, "other", 6, "Y", "main", head)
	e.pr(t, "widget", 8, "Gone", "main", head) // refs/pull/8/head is not on origin
	e.pr(t, "widget", 11, "Odd base", "-x", head)
	e.repo(t, "my_repo", "main")
	e.repo(t, "my-repo", "main")
	squat := filepath.Join(e.spaces, "pr-widget-12")
	writeFile(t, filepath.Join(squat, "mine.txt"), "mine\n")
	e.pr(t, "widget", 12, "Squatted", "main", head)
	refs := askspaceRefs(t, clone)

	for _, c := range []struct {
		name string
		body map[string]any
		code int
		want string
	}{
		{"no kind", map[string]any{"url": link}, http.StatusBadRequest, "bad kind"},
		{"a link that is no PR", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/issues/5"}, http.StatusBadRequest, "not a pull request link"},
		{"a PR's files tab", map[string]any{"kind": "pr", "url": link + "/files"}, http.StatusBadRequest, "not a pull request link"},
		{"no repo to fetch into", map[string]any{"kind": "pr", "url": "https://github.com/acme/nowhere/pull/5"}, http.StatusNotFound, "no clone of nowhere"},
		{"a clone of another repo", map[string]any{"kind": "pr", "url": "https://github.com/acme/other/pull/6"}, http.StatusConflict, "is elsewhere/other, not acme/other"},
		{"a PR gh cannot find", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/404"}, http.StatusBadGateway, "Could not resolve"},
		{"a PR origin lacks", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/8"}, http.StatusBadGateway, "cannot fetch"},
		{"a base branch that reads as an option", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/11"}, http.StatusBadGateway, "no branch name"},
		{"a folder of the space's name that is none", map[string]any{"kind": "pr", "url": "https://github.com/acme/widget/pull/12"}, http.StatusConflict, "is no space Workbench made"},
		{"no repos", map[string]any{"kind": "main", "repos": []string{}}, http.StatusBadRequest, "pick a repo"},
		{"a repo with no clone", map[string]any{"kind": "main", "repos": []string{"widget", "../widget"}}, http.StatusBadRequest, "is no clone"},
		{"two repos in one folder", map[string]any{"kind": "main", "repos": []string{"my_repo", "my-repo"}}, http.StatusBadRequest, "would share the folder my-repo"},
	} {
		rec := e.open(t, c.body)
		if rec.Code != c.code || !strings.Contains(errorOf(t, rec), c.want) {
			t.Errorf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
	}
	if names := dirNames(e.spaces); !slices.Equal(names, []string{"pr-widget-12"}) || !slices.Equal(dirNames(squat), []string{"mine.txt"}) {
		t.Errorf("a refusal made or changed something: %q", names)
	}
	if got := askspaceRefs(t, clone); !slices.Equal(got, refs) {
		t.Errorf("a refusal fetched into the clone: %q", got)
	}
	if lines := e.journal(t); len(lines) != 0 {
		t.Errorf("journal %v", lines)
	}

	// Not JSON, a request of another site, a space being opened meanwhile
	req := httptest.NewRequest("POST", "/api/askspaces", strings.NewReader(`kind=pr`))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("a form: %d", rec.Code)
	}
	req = httptest.NewRequest("POST", "/api/askspaces", strings.NewReader(`{"kind":"pr","url":"`+link+`"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	e.mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("another site's request: %d", rec.Code)
	}
	e.as.claim("pr-widget-5")
	if rec := e.open(t, map[string]any{"kind": "pr", "url": link}); rec.Code != http.StatusConflict || !strings.Contains(errorOf(t, rec), "being made") {
		t.Errorf("while being made: %d %s", rec.Code, rec.Body)
	}
	e.as.release("pr-widget-5")
	if rec := e.lookup(t, "https://github.com/acme/other/pull/6"); rec.Code != http.StatusConflict {
		t.Errorf("lookup of a clone of another repo: %d %s", rec.Code, rec.Body)
	}
}

// While GitHub is off a PR space is refused, its lookup too, 503 before gh would run and with nothing
// fetched or made; a bad link is still a bad link, and a main space, which takes no gh, opens.
func TestAskspaceGitHubOff(t *testing.T) {
	e := newAskspaceEnv(t)
	work, clone := e.repo(t, "widget", "main")
	head := askspaceCommitFile(t, work, "x.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/5/head")
	link := e.pr(t, "widget", 5, "X", "main", head)
	refs := askspaceRefs(t, clone)
	e.srv.cfg.tools = &toolsFound{twg: true}

	for name, rec := range map[string]*httptest.ResponseRecorder{"open": e.open(t, map[string]any{"kind": "pr", "url": link}), "lookup": e.lookup(t, link)} {
		if rec.Code != http.StatusServiceUnavailable || errorOf(t, rec) != errGitHubOff.Error() {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	if rec := e.open(t, map[string]any{"kind": "pr", "url": link + "/files"}); rec.Code != http.StatusBadRequest {
		t.Errorf("a bad link: %d %s", rec.Code, rec.Body)
	}
	if calls := e.ghCalls(t); len(calls) != 0 {
		t.Errorf("gh ran: %q", calls)
	}
	if got := askspaceRefs(t, clone); !slices.Equal(got, refs) || len(dirNames(e.spaces)) != 0 {
		t.Errorf("refs %q, spaces %q", got, dirNames(e.spaces))
	}
	if a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "main", "repos": []string{"widget"}})); a.Path != filepath.Join(e.spaces, "main") {
		t.Errorf("the main space at %s", a.Path)
	}
}

// Without clones_dir there are no main clones: no repo to offer, and neither a PR space nor a main
// space to make, each refusal saying to set clones_dir.
func TestAskspaceWithoutClones(t *testing.T) {
	e := newAskspaceEnv(t)
	work, _ := e.repo(t, "widget", "main")
	head := askspaceCommitFile(t, work, "x.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/5/head")
	link := e.pr(t, "widget", 5, "X", "main", head)
	e.as.ops().srcDir = ""

	if rec := call(t, e.mux, "GET", "/api/askspaces/repos", nil); strings.TrimSpace(rec.Body.String()) != `{"repos":[]}` {
		t.Errorf("repos offered: %d %s", rec.Code, rec.Body)
	}
	for name, c := range map[string]struct {
		body map[string]any
		code int
		want string
	}{
		"a PR space":   {map[string]any{"kind": "pr", "url": link}, http.StatusNotFound, "no clone of widget: " + errNoClones.Error()},
		"a main space": {map[string]any{"kind": "main", "repos": []string{"widget"}}, http.StatusBadRequest, "widget is no clone: " + errNoClones.Error()},
	} {
		if rec := e.open(t, c.body); rec.Code != c.code || errorOf(t, rec) != c.want {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body)
		}
	}
	if names := dirNames(e.spaces); len(names) != 0 {
		t.Errorf("spaces made %q", names)
	}
}

// Cleaning up removes only an ask space: a real folder pr-<repo>-<n> or main directly in spaces_dir
// holding its marker. Without force it refuses a folder holding anything else; forced, it goes whole.
func TestAskspaceRemoveSafety(t *testing.T) {
	e := newAskspaceEnv(t)
	work, _ := e.repo(t, "widget", "main")
	head := askspaceCommitFile(t, work, "x.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/5/head")
	a := askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": e.pr(t, "widget", 5, "X", "main", head)}))
	task := filepath.Join(e.spaces, "task-notes")
	writeFile(t, filepath.Join(task, "TASK.md"), "# notes\n")
	unmarked := filepath.Join(e.spaces, "pr-widget-6")
	writeFile(t, filepath.Join(unmarked, "keep.txt"), "keep\n")
	outside := filepath.Join(e.root, "pr-widget-5")
	writeFile(t, filepath.Join(outside, askspaceMarker), `{"kind":"pr"}`)
	link := filepath.Join(e.spaces, "pr-link-1")
	if err := os.Symlink(a.Path, link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{task, unmarked, outside, link, e.spaces, e.root, a.Path + "/widget", a.Path + "/../pr-widget-6", "pr-widget-5", ""} {
		if rec := e.remove(t, path, true); rec.Code != http.StatusBadRequest {
			t.Errorf("remove %q: %d %s", path, rec.Code, rec.Body)
		}
	}
	for _, path := range []string{filepath.Join(task, "TASK.md"), filepath.Join(unmarked, "keep.txt"), filepath.Join(outside, askspaceMarker), link, filepath.Join(a.Path, "widget", "x.go")} {
		if _, err := os.Lstat(path); err != nil {
			t.Errorf("%s: %v", path, err)
		}
	}

	writeFile(t, filepath.Join(a.Path, "notes.md"), "mine\n")
	rec := e.remove(t, a.Path, false)
	got := decode[map[string]any](t, rec)
	if rec.Code != http.StatusConflict || !reflect.DeepEqual(got["others"], []any{"notes.md"}) || !reflect.DeepEqual(got["dirty"], []any{}) {
		t.Fatalf("remove with a file besides the worktree: %d %s", rec.Code, rec.Body)
	}
	if got["error"] != "the folder also holds notes.md: Force removes them too" {
		t.Errorf("error %q", got["error"])
	}
	if rec := e.remove(t, a.Path, true); rec.Code != http.StatusOK {
		t.Fatalf("forced: %d %s", rec.Code, rec.Body)
	}
	if names := dirNames(e.spaces); !slices.Equal(names, []string{"pr-link-1", "pr-widget-6", "task-notes"}) {
		t.Errorf("spaces left %q", names)
	}
}

// GET /api/askspaces lists the workspaces that are ask spaces, with their marks: neither a task
// space nor a folder named as a space without its marker.
func TestAskspaceList(t *testing.T) {
	e := newAskspaceEnv(t)
	work, _ := e.repo(t, "widget", "main")
	head := askspaceCommitFile(t, work, "x.go", "package main\n")
	e.push(t, "widget", work, head, "refs/pull/5/head")
	link := e.pr(t, "widget", 5, "X", "main", head)
	askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "pr", "url": link}))
	askspaceAnswerOf(t, e.open(t, map[string]any{"kind": "main", "repos": []string{"widget"}}))
	writeFile(t, filepath.Join(e.spaces, "task-notes", "TASK.md"), "# notes\n")
	writeFile(t, filepath.Join(e.spaces, "pr-widget-6", "keep.txt"), "keep\n")
	e.srv.discover()

	rec := call(t, e.mux, "GET", "/api/askspaces", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	var got []string
	for _, l := range decode[[]askspaceListed](t, rec) {
		got = append(got, l.Project+" "+l.Kind+" "+l.Path+" "+l.URL+" "+l.Base)
	}
	want := []string{"main main " + filepath.Join(e.spaces, "main") + "  ", "pr-widget-5 pr " + filepath.Join(e.spaces, "pr-widget-5") + " " + link + " origin/main"}
	if !slices.Equal(got, want) {
		t.Errorf("listed %q", got)
	}
}

// The routes exist where the terminals do.
func TestAskspaceRoutes(t *testing.T) {
	for listen, want := range map[string]int{"127.0.0.1:7878": http.StatusOK, "0.0.0.0:7878": http.StatusNotFound} {
		s := serverWith(&config{Listen: listen, SpacesDir: t.TempDir()})
		mux := http.NewServeMux()
		registerAskspaces(s, mux)
		mux.Handle("/", http.NotFoundHandler())
		if rec := call(t, mux, "GET", "/api/askspaces", nil); rec.Code != want {
			t.Errorf("listening on %s: %d", listen, rec.Code)
		}
	}
}

// The folder names a pull request's space and a repo's worktree take, as web/askspaceutil.js spells
// them too.
func TestAskspaceNames(t *testing.T) {
	var fx struct {
		PRs []struct {
			URL, Name, Ref, Canonical string
		} `json:"prs"`
		Repos []struct {
			Repo, Dir string
		} `json:"repos"`
	}
	data, err := os.ReadFile(filepath.Join("testdata", "askspace", "names.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &fx); err != nil {
		t.Fatal(err)
	}
	for _, c := range fx.PRs {
		pr, err := askspaceTargetOf(c.URL)
		switch {
		case c.Name == "" && err == nil:
			t.Errorf("%q: took it as %s", c.URL, pr.name())
		case c.Name == "":
		case err != nil:
			t.Errorf("%q: %v", c.URL, err)
		case pr.name() != c.Name || pr.ref() != c.Ref || pr.url != cmp.Or(c.Canonical, c.URL) || !askspacePRNameRe.MatchString(pr.name()):
			t.Errorf("%q: %s %s %s", c.URL, pr.name(), pr.ref(), pr.url)
		}
	}
	for _, c := range fx.Repos {
		if got := askspaceSlug(c.Repo); got != c.Dir {
			t.Errorf("%q: %q, want %q", c.Repo, got, c.Dir)
		}
	}
}

// The base branches the routes fetch: names git takes that never read as an option or leave refs/.
func TestAskspaceBranch(t *testing.T) {
	for name, want := range map[string]bool{
		"main": true, "release/2.1": true, "feature/x_y-z": true, "v1.0": true, "_wip": true,
		"": false, "-x": false, ".hidden": false, "/main": false, "main/": false, "a..b": false, "a//b": false, "x.lock": false,
		"a/.b": false, "a/b.lock/c": false, "ends.": false, "has space": false, "a~1": false, "a^": false, "a:b": false, "@{u}": false,
		"refs/../../x": false, strings.Repeat("a", 201): false,
	} {
		if got := askspaceBranch(name); got != want {
			t.Errorf("%q: %v", name, got)
		}
	}
}
