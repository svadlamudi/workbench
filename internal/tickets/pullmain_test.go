//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/tickettool"
)

// mainTestBranch is the branch of PM-1, the ticket of the tests of Pull in latest main.
const mainTestBranch = "me/PM-1"

// mainEnv is a review env with ticket PM-1's space, ws/PM-1, whose repos are worktrees on
// me/PM-1 of the user's clones under src. Each clone's origin is a repo on GitHub, which its
// url.insteadOf sends to a bare repo under remotes; a clone of that under up moves origin's main on,
// as other people's pull requests merge. The ticket routes' login shell runs git with none of the
// user's config. Its settings are the example profile's granular_repos and space_local_files (with a
// lint binary besides), and the pull_main operation's skill /pull-main.
type mainEnv struct {
	*review.ReviewEnv
	pm                      *pullMain
	space, src, remotes, up string
	repos                   map[string]ledger.LedgerRepo
}

func newMainEnv(t *testing.T) *mainEnv {
	t.Helper()
	e := review.NewReviewEnv(t)
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	e.O.Env = []string{"PATH=" + filepath.Dir(gitPath) + ":/usr/bin:/bin", "HOME=" + e.Root, "GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_CONFIG_NOSYSTEM=1"}
	pm, _ := pullMainsBySrv.Load(e.Srv)
	m := &mainEnv{ReviewEnv: e, pm: pm.(*pullMain), space: filepath.Join(e.Spaces, "PM-1"), src: filepath.Join(e.Root, "src"), remotes: filepath.Join(e.Root, "remotes"),
		up: filepath.Join(e.Root, "up"), repos: map[string]ledger.LedgerRepo{}}
	m.pm.StopDispatch() // the tests type the queued pulls themselves (dispatchOnce)
	cfg := e.Srv.Cfg
	cfg.Operations.PullMain = configpkg.OpValue{Text: "/pull-main"}
	cfg.GranularRepos = []string{"api", "jobs", "search", "media"}
	cfg.SpaceLocalFiles = []string{"web/node_modules", "go.work", "go.work.sum", "custom-lint", "ticket-docs/"}
	for _, dir := range []string{m.space, m.src, m.remotes, m.up} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return m
}

// repo makes PM-1's repo name, on GitHub as acme/<origin>: the bare repo, its main holding one
// commit; the user's clone of it under src; and the ticket's worktree of the clone in the space, on
// me/PM-1 from origin/main, which the ledger records (writeLedger). It answers the worktree.
func (m *mainEnv) repo(t *testing.T, name, origin string) string {
	t.Helper()
	bare, up, clone, wt := filepath.Join(m.remotes, origin+".git"), filepath.Join(m.up, origin), filepath.Join(m.src, name), filepath.Join(m.space, name)
	testkit.Git(t, m.remotes, "init", "-q", "--bare", "-b", "main", bare)
	testkit.Git(t, m.up, "init", "-q", "-b", "main", up)
	testkit.WriteFile(t, filepath.Join(up, "README.md"), "# "+origin+"\n")
	testkit.Git(t, up, "add", "-A")
	testkit.Git(t, up, "commit", "-q", "-m", "init")
	testkit.Git(t, up, "remote", "add", "origin", bare)
	testkit.Git(t, up, "push", "-q", "origin", "main")
	testkit.Git(t, m.src, "clone", "-q", bare, clone)
	github := "https://github.com/acme/" + origin + ".git"
	testkit.Git(t, clone, "remote", "set-url", "origin", github)
	testkit.Git(t, clone, "config", "url."+bare+".insteadOf", github)
	testkit.Git(t, clone, "worktree", "add", "-q", "--no-track", "-b", mainTestBranch, wt, "origin/main")
	m.repos[name] = ledger.LedgerRepo{Branch: mainTestBranch, Worktree: wt}
	return wt
}

// mainCommits commits n changes to file in dir, a line each.
func mainCommits(t *testing.T, dir, file, what string, n int) {
	t.Helper()
	path := filepath.Join(dir, file)
	for i := range n {
		data, _ := os.ReadFile(path)
		testkit.WriteFile(t, path, fmt.Sprintf("%s%s %d\n", data, what, i+1))
		testkit.Git(t, dir, "add", "--", file)
		testkit.Git(t, dir, "commit", "-q", "-m", fmt.Sprintf("%s %d", what, i+1))
	}
}

// moveMain merges n changes to file into origin's main, as other people's pull requests do.
func (m *mainEnv) moveMain(t *testing.T, origin, file string, n int) {
	t.Helper()
	up := filepath.Join(m.up, origin)
	mainCommits(t, up, file, "upstream", n)
	testkit.Git(t, up, "push", "-q", "origin", "main")
}

// mergePR merges the ticket's branch on origin into origin's main, as GitHub merges its pull request:
// with a merge commit, after which main holds the branch, or squashed into a commit of main's own,
// which leaves the branch's commits out of main.
func (m *mainEnv) mergePR(t *testing.T, origin string, squash bool) {
	t.Helper()
	up := filepath.Join(m.up, origin)
	testkit.Git(t, up, "fetch", "-q", "origin", mainTestBranch)
	if squash {
		testkit.Git(t, up, "merge", "-q", "--squash", "FETCH_HEAD")
		testkit.Git(t, up, "commit", "-q", "-m", "Squashed "+mainTestBranch)
	} else {
		testkit.Git(t, up, "merge", "-q", "--no-ff", "--no-edit", "FETCH_HEAD")
	}
	testkit.Git(t, up, "push", "-q", "origin", "main")
}

// pushBranch pushes the ticket's branch of a worktree to origin, as an approval's session does.
func pushBranch(t *testing.T, wt string) {
	t.Helper()
	testkit.Git(t, wt, "push", "-q", "-u", "origin", mainTestBranch)
}

// writeLedger writes PM-1's ledger entry with the repos made.
func (m *mainEnv) writeLedger(t *testing.T) {
	t.Helper()
	data, err := json.Marshal(map[string]any{"key": "PM-1", "title": "Pull me in", "status": "implementing", "repos": m.repos})
	if err != nil {
		t.Fatal(err)
	}
	testkit.WriteFile(t, filepath.Join(m.Tickets, "PM-1.json"), string(data)+"\n")
}

// status asks GET /api/workspace/main-status of PM-1's space, with query's values besides.
func (m *mainEnv) status(t *testing.T, query url.Values) mainStatus {
	t.Helper()
	q := url.Values{"workspace": {m.space}}
	for k, v := range query {
		q[k] = v
	}
	rec := testkit.Call(t, m.Mux, "GET", "/api/workspace/main-status?"+q.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("main-status %v: %d %s", q, rec.Code, rec.Body)
	}
	return testkit.Decode[mainStatus](t, rec)
}

func (m *mainEnv) pull(t *testing.T, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return testkit.Call(t, m.Mux, "POST", "/api/workspace/pull-main", body)
}

// shortMain is origin/main of a clone, as git abbreviates it there.
func shortMain(t *testing.T, clone string) string {
	t.Helper()
	out, err := gitpkg.GitOutput(clone, "rev-parse", "--short", "refs/remotes/origin/main")
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(out))
}

// gitPathOf is where git keeps name for the worktree dir.
func gitPathOf(t *testing.T, dir, name string) string {
	t.Helper()
	out, err := gitpkg.GitOutput(dir, "rev-parse", "--path-format=absolute", "--git-path", name)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(out))
}

// quietStatus is git status --porcelain of dir run as Workbench reads one, without writing the index.
func quietStatus(t *testing.T, dir string) string {
	t.Helper()
	cmd := exec.Command("git", "-C", dir, "status", "--porcelain")
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// The offers of a repo of each kind: a branch with commits of its own, pushed or not, one with two,
// one with none, and one left alone or up to date.
var (
	offersSkip          = []mainOffer{{Strategy: mainSkip}}
	offersUpdate        = []mainOffer{{Strategy: mainUpdate}, {Strategy: mainSkip}}
	offersCommit        = []mainOffer{{Strategy: mainRebase}, {Strategy: mainMerge}, {Strategy: mainSkip}}
	offersCommitPushed  = []mainOffer{{Strategy: mainRebase, Push: mainForcePush}, {Strategy: mainMerge, Push: mainPlainPush}, {Strategy: mainSkip}}
	offersCommits       = []mainOffer{{Strategy: mainRebase}, {Strategy: mainSquash}, {Strategy: mainMerge}, {Strategy: mainSkip}}
	offersCommitsPushed = []mainOffer{{Strategy: mainRebase, Push: mainForcePush}, {Strategy: mainSquash, Push: mainForcePush}, {Strategy: mainMerge, Push: mainPlainPush}, {Strategy: mainSkip}}
)

// The status of each repo the ledger records: how far its branch and origin/main went apart, as the
// last fetch left origin/main and after a fetch, its uncommitted files but the space's own, whether it
// was pushed and its PR, and the strategies Pull in offers it, its row starting, once it is behind, on
// rebase in a repo not in granular_repos, on merge in one of them (named so by origin's repo on GitHub),
// on update for a branch with no commit of its own, and up to date on skip. A repo the pull leaves
// alone says why. The fetch updates origin/main alone: never a branch, its files or its index, nor the
// ref of origin's branch that a lease compares with.
func TestMainStatus(t *testing.T) {
	m := newMainEnv(t)
	const pr = "https://github.com/acme/web/pull/255"
	web := m.repo(t, "web", "web")
	mainCommits(t, web, "work.txt", "web work", 1)
	pushBranch(t, web)
	m.repos["web"] = ledger.LedgerRepo{Branch: mainTestBranch, Worktree: web, PR: pr}
	m.moveMain(t, "web", "main.txt", 3)

	api := m.repo(t, "api", "api")
	mainCommits(t, api, "work.txt", "api work", 2)
	pushBranch(t, api)
	m.moveMain(t, "api", "main.txt", 2)

	docs := m.repo(t, "docs", "docs")
	m.moveMain(t, "docs", "web/app.js", 1)
	testkit.Git(t, filepath.Join(m.src, "docs"), "fetch", "-q", "origin")
	testkit.Git(t, docs, "merge", "-q", "--ff-only", "origin/main")
	testkit.WriteFile(t, filepath.Join(docs, "README.md"), "# docs, edited\n")
	testkit.WriteFile(t, filepath.Join(docs, "notes.md"), "notes\n")
	for _, f := range []string{"go.work", "go.work.sum", "custom-lint", "ticket-docs/PM-1-plan.md"} {
		testkit.WriteFile(t, filepath.Join(docs, f), "local\n")
	}
	if err := os.Symlink(m.Root, filepath.Join(docs, "web", "node_modules")); err != nil {
		t.Fatal(err)
	}
	m.moveMain(t, "docs", "main.txt", 1)

	jobs := m.repo(t, "jobs", "jobs")
	mainCommits(t, jobs, "work.txt", "jobs work", 1)
	pushBranch(t, jobs)

	tools := m.repo(t, "tools", "media")
	mainCommits(t, tools, "work.txt", "tools work", 1)
	m.moveMain(t, "media", "main.txt", 1)

	worker := m.repo(t, "worker", "worker")
	testkit.Git(t, worker, "checkout", "-q", "-b", "other")
	m.moveMain(t, "worker", "main.txt", 1)

	infra := m.repo(t, "infra", "infra")
	mainCommits(t, infra, "same.txt", "ours", 1)
	m.moveMain(t, "infra", "same.txt", 1)
	testkit.Git(t, filepath.Join(m.src, "infra"), "fetch", "-q", "origin")
	if out, err := exec.Command("git", "-C", infra, "rebase", "origin/main").CombinedOutput(); err == nil {
		t.Fatalf("infra's rebase did not stop at its conflict: %s", out)
	}

	gone := filepath.Join(m.space, "gone")
	m.repos["gone"] = ledger.LedgerRepo{Branch: mainTestBranch, Worktree: gone}
	m.repos["my notes"] = ledger.LedgerRepo{Branch: mainTestBranch, Worktree: docs}
	m.writeLedger(t)

	// Someone else pushes to web's branch: only a fetch of the branch would tell the clone.
	theirs := filepath.Join(m.up, "web")
	testkit.Git(t, theirs, "fetch", "-q", "origin", mainTestBranch)
	testkit.Git(t, theirs, "checkout", "-q", "-b", "theirs", "FETCH_HEAD")
	mainCommits(t, theirs, "theirs.txt", "theirs", 1)
	testkit.Git(t, theirs, "push", "-q", "origin", "theirs:"+mainTestBranch)
	testkit.Git(t, theirs, "checkout", "-q", "main")
	lease := gitpkg.RevParse(t, filepath.Join(m.src, "web"), "refs/remotes/origin/"+mainTestBranch)
	heads := map[string]string{}
	for _, name := range []string{"web", "api", "docs", "jobs", "tools", "worker"} {
		heads[name] = gitpkg.RevParse(t, m.repos[name].Worktree, "HEAD")
	}
	docsStatus, index := quietStatus(t, docs), gitPathOf(t, docs, "index")
	indexBefore, err := os.Stat(index)
	if err != nil {
		t.Fatal(err)
	}

	before := m.status(t, url.Values{"fetch": {"0"}})
	if before.Fetched || before.FetchedAt != "" || before.ReposBehind != 0 {
		t.Errorf("before a fetch: fetched %v at %q, %d repos behind", before.Fetched, before.FetchedAt, before.ReposBehind)
	}
	for _, r := range before.Repos {
		if r.Default != mainSkip {
			t.Errorf("as the last fetch left origin/main, %s starts on %s", r.Name, r.Default)
		}
	}
	if r := reposOf(before.Repos)["web"]; !reflect.DeepEqual(r.Offers, offersCommitPushed) {
		t.Errorf("web up to date as the last fetch left it offers %v", r.Offers)
	}

	got := m.status(t, nil)
	want := mainStatus{Workspace: m.space, Key: "PM-1", Title: "Pull me in", Fetched: true, FetchedAt: got.FetchedAt,
		GranularRepos: []string{"api", "jobs", "search", "media"}, ReposBehind: 4, Repos: []mainRepo{
			{Name: "api", Worktree: api, Branch: mainTestBranch, Granular: true, Ahead: 2, Behind: 2, OriginMain: shortMain(t, filepath.Join(m.src, "api")),
				Uncommitted: []string{}, Pushed: true, Offers: offersCommitsPushed, Default: mainMerge},
			{Name: "docs", Worktree: docs, Branch: mainTestBranch, Behind: 1, OriginMain: shortMain(t, filepath.Join(m.src, "docs")),
				Uncommitted: []string{"README.md", "notes.md"}, Offers: offersUpdate, Default: mainUpdate},
			{Name: "gone", Worktree: gone, Uncommitted: []string{}, Offers: offersSkip, Default: mainSkip, Note: gone + " is gone"},
			{Name: "infra", Worktree: infra, Uncommitted: []string{}, Offers: offersSkip, Default: mainSkip, Note: "a rebase is in progress"},
			{Name: "jobs", Worktree: jobs, Branch: mainTestBranch, Granular: true, Ahead: 1, OriginMain: shortMain(t, filepath.Join(m.src, "jobs")),
				Uncommitted: []string{}, Pushed: true, Offers: offersCommitPushed, Default: mainSkip},
			{Name: "my notes", Worktree: docs, Uncommitted: []string{}, Offers: offersSkip, Default: mainSkip, Note: "its name cannot go in /pull-main's arguments"},
			{Name: "tools", Worktree: tools, Branch: mainTestBranch, Granular: true, Ahead: 1, Behind: 1, OriginMain: shortMain(t, filepath.Join(m.src, "tools")),
				Uncommitted: []string{}, Offers: offersCommit, Default: mainMerge},
			{Name: "web", Worktree: web, Branch: mainTestBranch, Ahead: 1, Behind: 3, OriginMain: shortMain(t, filepath.Join(m.src, "web")),
				Uncommitted: []string{}, Pushed: true, PR: pr, Offers: offersCommitPushed, Default: mainRebase},
			{Name: "worker", Worktree: worker, Branch: "other", Uncommitted: []string{}, Offers: offersSkip, Default: mainSkip, Note: "on other, not " + mainTestBranch},
		}}
	if !reflect.DeepEqual(got, want) {
		gotJSON, _ := json.MarshalIndent(got, "", "  ")
		wantJSON, _ := json.MarshalIndent(want, "", "  ")
		t.Fatalf("after a fetch:\n%s\nwant\n%s", gotJSON, wantJSON)
	}
	if _, err := time.Parse(time.RFC3339, got.FetchedAt); err != nil {
		t.Errorf("fetchedAt %q: %v", got.FetchedAt, err)
	}

	if now := gitpkg.RevParse(t, filepath.Join(m.src, "web"), "refs/remotes/origin/"+mainTestBranch); now != lease {
		t.Errorf("the fetch moved web's ref of origin's %s, which its lease compares with", mainTestBranch)
	}
	for name, head := range heads {
		if now := gitpkg.RevParse(t, m.repos[name].Worktree, "HEAD"); now != head {
			t.Errorf("the fetch moved %s's HEAD from %s to %s", name, head, now)
		}
		if _, err := os.Stat(gitPathOf(t, m.repos[name].Worktree, "FETCH_HEAD")); err == nil {
			t.Errorf("the fetch wrote %s's FETCH_HEAD", name)
		}
	}
	if now := quietStatus(t, docs); now != docsStatus {
		t.Errorf("docs' files changed:\n%s\nwas\n%s", now, docsStatus)
	}
	if indexAfter, err := os.Stat(index); err != nil || !indexAfter.ModTime().Equal(indexBefore.ModTime()) {
		t.Errorf("docs' index was written: %v", err)
	}

	again := m.status(t, url.Values{"fetch": {"0"}})
	if again.Fetched || again.FetchedAt != got.FetchedAt || !reflect.DeepEqual(again.Repos, got.Repos) || again.ReposBehind != 4 {
		t.Errorf("as the last fetch left origin/main: %+v", again)
	}

	// granular_repos names the repos whose row starts on merge rather than rebase, whatever their case.
	m.Srv.Cfg.GranularRepos = []string{"Web"}
	swapped := reposOf(m.status(t, url.Values{"fetch": {"0"}}).Repos)
	for name, want := range map[string]string{"web": mainMerge, "api": mainRebase, "tools": mainRebase, "docs": mainUpdate, "jobs": mainSkip} {
		if r := swapped[name]; r.Default != want {
			t.Errorf("with granular_repos [Web], %s starts on %s, want %s", name, r.Default, want)
		}
	}
	if !reflect.DeepEqual(swapped["api"].Offers, offersCommitsPushed) || !swapped["web"].Granular || swapped["api"].Granular {
		t.Errorf("with granular_repos [Web]: web %+v, api %+v", swapped["web"], swapped["api"])
	}
}

// A branch carrying a merge of origin/main, from an earlier pull that chose merge, counts its own
// commits without it: what a rebase replays, and squash is offered from two of them. The merges are
// counted apart.
func TestMainStatusMerges(t *testing.T) {
	m := newMainEnv(t)
	for name, own := range map[string]int{"web": 1, "api": 2} {
		wt := m.repo(t, name, name)
		mainCommits(t, wt, "work.txt", name+" work", own)
		pushBranch(t, wt)
		m.moveMain(t, name, "main.txt", 1)
		testkit.Git(t, filepath.Join(m.src, name), "fetch", "-q", "origin")
		testkit.Git(t, wt, "merge", "-q", "--no-edit", "origin/main")
		pushBranch(t, wt)
		m.moveMain(t, name, "main.txt", 1)
	}
	m.writeLedger(t)
	got := reposOf(m.status(t, nil).Repos)
	for _, want := range []mainRepo{
		{Name: "web", Ahead: 1, Merges: 1, Behind: 1, Pushed: true, Offers: offersCommitPushed, Default: mainRebase},
		{Name: "api", Granular: true, Ahead: 2, Merges: 1, Behind: 1, Pushed: true, Offers: offersCommitsPushed, Default: mainMerge},
	} {
		r := got[want.Name]
		if r.Ahead != want.Ahead || r.Merges != want.Merges || r.Behind != want.Behind || r.Pushed != want.Pushed || r.Granular != want.Granular ||
			!reflect.DeepEqual(r.Offers, want.Offers) || r.Default != want.Default {
			t.Errorf("%s: %+v\nwant %+v", want.Name, r, want)
		}
	}
}

// A repo whose PR is merged starts on skip, offered what it would be otherwise: origin/main holds the
// branch whose PR the ledger records, as after a merge commit, before a refresh read the PR's state;
// or the ledger's state says it merged, as after a squash, which leaves the branch's commits out of
// main. A branch with no PR and no commit of its own still starts on update, and one whose PR is open
// on rebase, or on merge in a repo of granular_repos. Each counts among the repos a pull can move, and
// a merged one can still be updated or merged.
func TestMainStatusPRMerged(t *testing.T) {
	m := newMainEnv(t)
	opened := func(name string, commits int, state string) {
		wt := m.repo(t, name, name)
		mainCommits(t, wt, "work.txt", name+" work", commits)
		pushBranch(t, wt)
		m.repos[name] = ledger.LedgerRepo{Branch: mainTestBranch, Worktree: wt, PR: "https://github.com/acme/" + name + "/pull/318", State: state}
	}
	opened("web", 1, ledgerPROpen)
	m.mergePR(t, "web", false)
	m.moveMain(t, "web", "main.txt", 2)
	opened("api", 2, ledgerPRMerged)
	m.mergePR(t, "api", true)
	m.moveMain(t, "api", "main.txt", 1)
	opened("worker", 1, ledgerPROpen)
	m.moveMain(t, "worker", "main.txt", 1)
	opened("jobs", 1, ledgerPROpen)
	m.moveMain(t, "jobs", "main.txt", 1)
	m.repo(t, "docs", "docs")
	m.moveMain(t, "docs", "main.txt", 1)
	m.writeLedger(t)

	st := m.status(t, nil)
	got := reposOf(st.Repos)
	for _, want := range []mainRepo{
		{Name: "web", Behind: 3, Pushed: true, PRMerged: true, Offers: offersUpdate, Default: mainSkip},
		{Name: "api", Granular: true, Ahead: 2, Behind: 2, Pushed: true, PRMerged: true, Offers: offersCommitsPushed, Default: mainSkip},
		{Name: "worker", Ahead: 1, Behind: 1, Pushed: true, Offers: offersCommitPushed, Default: mainRebase},
		{Name: "jobs", Granular: true, Ahead: 1, Behind: 1, Pushed: true, Offers: offersCommitPushed, Default: mainMerge},
		{Name: "docs", Behind: 1, Offers: offersUpdate, Default: mainUpdate},
	} {
		r := got[want.Name]
		if r.Ahead != want.Ahead || r.Behind != want.Behind || r.Pushed != want.Pushed || r.Granular != want.Granular || r.PRMerged != want.PRMerged ||
			!reflect.DeepEqual(r.Offers, want.Offers) || r.Default != want.Default || r.Note != "" {
			t.Errorf("%s: %+v\nwant %+v", want.Name, r, want)
		}
	}
	if st.ReposBehind != 5 {
		t.Errorf("%d repos a pull can move, want 5", st.ReposBehind)
	}
	if c := checkChoices(st, map[string]review.MainChoice{"web": {Strategy: mainUpdate}, "api": {Strategy: mainMerge, Push: true}}); c != nil {
		t.Errorf("an update and a merge of the merged repos: %+v", c)
	}
	if c := checkChoices(st, map[string]review.MainChoice{"web": {Strategy: mainSkip}, "api": {Strategy: mainSkip}}); c == nil || c.Reason != conflictAllSkipped {
		t.Errorf("every repo skipped: %+v", c)
	}
	rec := testkit.Call(t, m.Mux, "GET", "/api/workspace/main-status?"+url.Values{"workspace": {m.space}, "fetch": {"0"}}.Encode(), nil)
	if body := rec.Body.String(); strings.Count(body, `"prMerged":true`) != 2 || strings.Contains(body, `"prMerged":false`) {
		t.Errorf("prMerged as the status answers it: %s", body)
	}
}

// A branch with nothing origin/main lacks is a merged PR only where origin/main also holds its ref of
// origin, the PR's head as the last push left it, and the ledger does not say the PR closed. A branch
// started again from origin/main while its PR is open, or after it closed, starts on update as any
// branch with no commit of its own. Once GitHub deleted a merged branch and a fetch pruned its ref of
// origin, HEAD alone tells.
func TestMainStatusPRMergedByOrigin(t *testing.T) {
	m := newMainEnv(t)
	opened := func(name, state string) string {
		wt := m.repo(t, name, name)
		mainCommits(t, wt, "work.txt", name+" work", 1)
		pushBranch(t, wt)
		m.repos[name] = ledger.LedgerRepo{Branch: mainTestBranch, Worktree: wt, PR: "https://github.com/acme/" + name + "/pull/318", State: state}
		return wt
	}
	web := opened("web", ledgerPROpen)
	testkit.Git(t, web, "reset", "-q", "--hard", mainRef)
	m.moveMain(t, "web", "main.txt", 2)
	api := opened("api", ledgerPRClosed)
	testkit.Git(t, api, "push", "-q", "origin", "--delete", mainTestBranch)
	testkit.Git(t, api, "reset", "-q", "--hard", mainRef)
	m.moveMain(t, "api", "main.txt", 1)
	opened("worker", ledgerPROpen)
	m.mergePR(t, "worker", false)
	testkit.Git(t, filepath.Join(m.up, "worker"), "push", "-q", "origin", "--delete", mainTestBranch)
	testkit.Git(t, filepath.Join(m.src, "worker"), "fetch", "-q", "--prune", "origin")
	m.moveMain(t, "worker", "main.txt", 1)
	m.writeLedger(t)

	st := m.status(t, nil)
	got := reposOf(st.Repos)
	for _, want := range []mainRepo{
		{Name: "web", Behind: 2, Pushed: true, Offers: offersUpdate, Default: mainUpdate},
		{Name: "api", Granular: true, Behind: 1, Pushed: true, Offers: offersUpdate, Default: mainUpdate},
		{Name: "worker", Behind: 2, Pushed: true, PRMerged: true, Offers: offersUpdate, Default: mainSkip},
	} {
		r := got[want.Name]
		if r.Ahead != want.Ahead || r.Merges != want.Merges || r.Behind != want.Behind || r.Pushed != want.Pushed || r.Granular != want.Granular ||
			r.PRMerged != want.PRMerged || !reflect.DeepEqual(r.Offers, want.Offers) || r.Default != want.Default || r.Note != "" {
			t.Errorf("%s: %+v\nwant %+v", want.Name, r, want)
		}
	}
	if st.ReposBehind != 3 {
		t.Errorf("%d repos a pull can move, want 3", st.ReposBehind)
	}
}

// A fetch that fails, or runs out of time, says why on its repo, whose status stays as the last fetch
// left origin/main.
func TestMainStatusFetchFails(t *testing.T) {
	saved := mainFetchTimeout
	mainFetchTimeout = 500 * time.Millisecond
	t.Cleanup(func() { mainFetchTimeout = saved })
	m := newMainEnv(t)
	web := m.repo(t, "web", "web")
	mainCommits(t, web, "work.txt", "work", 1)
	m.moveMain(t, "web", "main.txt", 2)
	clone := filepath.Join(m.src, "web")
	testkit.Git(t, clone, "config", "--unset", "url."+filepath.Join(m.remotes, "web.git")+".insteadOf")
	testkit.Git(t, clone, "config", "url."+filepath.Join(m.remotes, "missing.git")+".insteadOf", "https://github.com/acme/web.git")
	api := m.repo(t, "api", "api")
	mainCommits(t, api, "work.txt", "work", 1)
	m.moveMain(t, "api", "main.txt", 1)
	testkit.Git(t, filepath.Join(m.src, "api"), "config", "remote.origin.uploadpack", "sleep 30; git-upload-pack")
	m.writeLedger(t)

	start := time.Now()
	st := m.status(t, nil)
	if took := time.Since(start); took > 15*time.Second {
		t.Errorf("the status took %s", took)
	}
	repos := reposOf(st.Repos)
	if r := repos["web"]; !strings.Contains(r.FetchError, "does not appear to be a git repository") || r.Behind != 0 || r.Ahead != 1 || r.Default != mainSkip {
		t.Errorf("a fetch that failed: %+v", r)
	}
	if r := repos["api"]; r.FetchError != "timed out after 500ms" || r.Behind != 0 || r.Default != mainSkip {
		t.Errorf("a fetch that ran out of time: %+v", r)
	}
	if !st.Fetched || st.FetchedAt != "" || st.ReposBehind != 0 {
		t.Errorf("the status of fetches that all failed: %+v", st)
	}
}

// The routes answer for a ticket's workspace alone: a project's, a task space, an ask space and what
// is no workspace are refused, and so is a bad fetch; no other site may ask for a pull.
func TestMainStatusRefusals(t *testing.T) {
	m := newMainEnv(t)
	m.writeLedger(t)
	task, ask := filepath.Join(m.Spaces, "task-notes"), filepath.Join(m.Spaces, "main")
	for _, dir := range []string{task, ask} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ name, workspace, fetch string }{
		{"a project of no ticket", m.Proj, ""},
		{"a task space", task, ""},
		{"the main space", ask, ""},
		{"a space of no ticket", filepath.Join(m.Spaces, "PM-9"), ""},
		{"a relative path", "ws/PM-1", ""},
		{"a bad fetch", m.space, "maybe"},
	} {
		q := url.Values{"workspace": {tc.workspace}}
		if tc.fetch != "" {
			q.Set("fetch", tc.fetch)
		}
		if rec := testkit.Call(t, m.Mux, "GET", "/api/workspace/main-status?"+q.Encode(), nil); rec.Code != http.StatusBadRequest {
			t.Errorf("GET, %s: %d %s", tc.name, rec.Code, rec.Body)
		}
		if tc.fetch != "" {
			continue
		}
		if rec := m.pull(t, map[string]any{"workspace": tc.workspace, "repos": rebaseWeb}); rec.Code != http.StatusBadRequest {
			t.Errorf("POST, %s: %d %s", tc.name, rec.Code, rec.Body)
		}
	}
	if rec := testkit.Call(t, m.Mux, "GET", "/api/workspace/main-status?"+url.Values{"workspace": {m.Proj}}.Encode(), nil); !strings.Contains(rec.Body.String(), "no ticket's workspace") {
		t.Errorf("a project of no ticket: %s", rec.Body)
	}

	req := httptest.NewRequest("POST", "/api/workspace/pull-main", strings.NewReader(`{"workspace": "`+m.space+`", "repos": {}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	m.Mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("a cross-site POST: code %d", rec.Code)
	}
}

// rebaseWeb is the choices of a pull rebasing web, pushing nothing.
var rebaseWeb = map[string]any{"web": map[string]any{"strategy": "rebase"}}

// newBehindEnv is a main env whose ticket's web repo, never pushed, is a commit ahead of
// origin/main and two behind it, as a fetch found.
func newBehindEnv(t *testing.T) *mainEnv {
	t.Helper()
	m := newMainEnv(t)
	web := m.repo(t, "web", "web")
	mainCommits(t, web, "work.txt", "work", 1)
	m.moveMain(t, "web", "main.txt", 2)
	m.writeLedger(t)
	if st := m.status(t, nil); st.ReposBehind != 1 {
		t.Fatalf("web is not behind: %+v", st)
	}
	return m
}

// Pull in types the message naming each repo's choice into the ticket's idle claude, and leaves the
// ticket as it is: the session records what it does.
func TestPullMainTyped(t *testing.T) {
	m := newBehindEnv(t)
	tc, _ := m.Terminals(t)
	_, typed := m.Reader(t, tc, "PM-1-claude", "PM-1", m.space, terminal.ClaudeIdle)
	if st := m.status(t, url.Values{"fetch": {"0"}}); st.Session != "PM-1-claude" {
		t.Errorf("the session a pull goes to: %q", st.Session)
	}
	rec := m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb, "cols": 100, "rows": 30})
	want := mainPullSent{OK: true, Key: "PM-1", Prompt: "/pull-main PM-1 web=rebase", Delivered: tickettool.SubmitTyped, Session: "PM-1-claude"}
	if got := testkit.Decode[mainPullSent](t, rec); rec.Code != http.StatusOK || got != want {
		t.Fatalf("pull: %d %+v\nwant %+v", rec.Code, got, want)
	}
	if got := testkit.TypedText(t, typed); got != want.Prompt {
		t.Errorf("claude got %q", got)
	}
	if calls := testkit.Invocations(t, m.CLILog); len(calls) != 0 {
		t.Errorf("the ticket changed: %q", testkit.Joined(calls))
	}
}

// newChoicesEnv is a main env whose ticket has a repo of each kind, as a fetch found them: web, a
// commit pushed with its PR, 2 behind; api, of granular_repos, 3 commits pushed, 1 behind; infra, 2
// commits never pushed, 1 behind; docs, no commit of its own but a file changed, 1 behind; and worker,
// 2 commits pushed, up to date.
func newChoicesEnv(t *testing.T) *mainEnv {
	t.Helper()
	m := newMainEnv(t)
	web := m.repo(t, "web", "web")
	mainCommits(t, web, "work.txt", "web work", 1)
	pushBranch(t, web)
	m.repos["web"] = ledger.LedgerRepo{Branch: mainTestBranch, Worktree: web, PR: "https://github.com/acme/web/pull/255"}
	m.moveMain(t, "web", "main.txt", 2)
	api := m.repo(t, "api", "api")
	mainCommits(t, api, "work.txt", "api work", 3)
	pushBranch(t, api)
	m.moveMain(t, "api", "main.txt", 1)
	infra := m.repo(t, "infra", "infra")
	mainCommits(t, infra, "work.txt", "infra work", 2)
	m.moveMain(t, "infra", "main.txt", 1)
	docs := m.repo(t, "docs", "docs")
	testkit.WriteFile(t, filepath.Join(docs, "README.md"), "# docs, edited\n")
	m.moveMain(t, "docs", "main.txt", 1)
	worker := m.repo(t, "worker", "worker")
	mainCommits(t, worker, "work.txt", "worker work", 2)
	pushBranch(t, worker)
	m.writeLedger(t)
	st := m.status(t, nil)
	if got := reposOf(st.Repos); st.ReposBehind != 4 || got["web"].Default != mainRebase || got["api"].Default != mainMerge || got["infra"].Default != mainRebase ||
		got["docs"].Default != mainUpdate || got["worker"].Default != mainSkip {
		t.Fatalf("the repos are not as made: %+v", st.Repos)
	}
	return m
}

// choice is a repo's choice as a request carries it.
func choice(strategy string, push bool) map[string]any {
	return map[string]any{"strategy": strategy, "push": push}
}

// Each choice is checked against its repo as the last fetch left it: Pull in refuses a repo not the
// ticket's, a strategy not offered it (rebase, squash or merge with no commit of the branch's own,
// squash with a single one, update with commits) and Push when done where it is not offered (a branch
// never pushed, update, skip), saying why by repo; it refuses choices missing or of a strategy it does
// not know, and a pull that does nothing, every repo behind skipped and a repo up to date rebased
// without a push. It types nothing then. Choices that fit go as the message naming every repo, those
// left out as skip: a squash and a push of a repo up to date too.
func TestPullMainChoices(t *testing.T) {
	m := newChoicesEnv(t)
	tc, _ := m.Terminals(t)
	_, typed := m.Listener(t, tc, "PM-1-claude", "PM-1", m.space, terminal.ClaudeIdle)

	for _, tc := range []struct {
		name  string
		repos any
		want  string
	}{
		{"no choices", nil, "repos is missing"},
		{"a strategy unknown", map[string]any{"web": choice("rebsae", false)}, `web's strategy "rebsae" is none of rebase, squash, merge, update, skip`},
		{"no strategy", map[string]any{"web": map[string]any{"push": true}}, `web's strategy "" is none of`},
		{"choices of another kind", []string{"web=rebase"}, "bad JSON body"},
	} {
		body := map[string]any{"workspace": m.space}
		if tc.repos != nil {
			body["repos"] = tc.repos
		}
		if rec := m.pull(t, body); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), tc.want) {
			t.Errorf("%s: %d %s", tc.name, rec.Code, rec.Body)
		}
	}

	for _, tc := range []struct {
		name  string
		repos map[string]any
		want  mainConflict
	}{
		{"a repo not the ticket's", map[string]any{"web": choice("rebase", true), "ghost": choice("skip", false)},
			mainConflict{Reason: conflictRefused, Detail: "ghost: it is no repo of PM-1", Repos: map[string]string{"ghost": "it is no repo of PM-1"}}},
		{"squash of a single commit", map[string]any{"web": choice("squash", true)},
			mainConflict{Reason: conflictRefused, Detail: "web: squash is not offered: its branch has a single commit of its own",
				Repos: map[string]string{"web": "squash is not offered: its branch has a single commit of its own"}}},
		{"update of a branch with commits", map[string]any{"api": choice("update", false)},
			mainConflict{Reason: conflictRefused, Detail: "api: update is not offered: its branch has 3 commits of its own",
				Repos: map[string]string{"api": "update is not offered: its branch has 3 commits of its own"}}},
		{"rebase of a branch with no commit of its own", map[string]any{"docs": choice("rebase", false), "web": choice("rebase", false)},
			mainConflict{Reason: conflictRefused, Detail: "docs: rebase is not offered: its branch has no commit of its own",
				Repos: map[string]string{"docs": "rebase is not offered: its branch has no commit of its own"}}},
		{"merge of a branch with no commit of its own, beside choices that fit", map[string]any{"worker": choice("rebase", false), "docs": choice("merge", false), "api": choice("merge", true)},
			mainConflict{Reason: conflictRefused, Detail: "docs: merge is not offered: its branch has no commit of its own",
				Repos: map[string]string{"docs": "merge is not offered: its branch has no commit of its own"}}},
		{"two refused", map[string]any{"worker": choice("update", false), "web": choice("squash", true)},
			mainConflict{Reason: conflictRefused, Detail: "web: squash is not offered: its branch has a single commit of its own; worker: update is not offered: its branch has 2 commits of its own",
				Repos: map[string]string{"web": "squash is not offered: its branch has a single commit of its own", "worker": "update is not offered: its branch has 2 commits of its own"}}},
		{"push of a branch never pushed", map[string]any{"infra": choice("squash", true)},
			mainConflict{Reason: conflictRefused, Detail: "infra: push is not offered: its branch was never pushed",
				Repos: map[string]string{"infra": "push is not offered: its branch was never pushed"}}},
		{"push with update and skip", map[string]any{"docs": choice("update", true), "web": choice("skip", true)},
			mainConflict{Reason: conflictRefused, Detail: "docs: push is not offered with update; web: push is not offered with skip",
				Repos: map[string]string{"docs": "push is not offered with update", "web": "push is not offered with skip"}}},
		{"every repo skipped", map[string]any{"web": choice("skip", false), "api": choice("skip", false)},
			mainConflict{Reason: conflictAllSkipped, Detail: "every repo of PM-1 behind origin/main is skipped: nothing to pull in"}},
		{"none chosen", map[string]any{}, mainConflict{Reason: conflictAllSkipped, Detail: "every repo of PM-1 behind origin/main is skipped: nothing to pull in"}},
		{"a repo up to date rebased without a push", map[string]any{"worker": choice("rebase", false), "web": choice("skip", false)},
			mainConflict{Reason: conflictAllSkipped, Detail: "every repo of PM-1 behind origin/main is skipped: nothing to pull in"}},
	} {
		rec := m.pull(t, map[string]any{"workspace": m.space, "repos": tc.repos})
		if got := testkit.Decode[mainConflict](t, rec); rec.Code != http.StatusConflict || !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %d %+v\nwant %+v", tc.name, rec.Code, got, tc.want)
		}
	}
	testkit.NothingTyped(t, typed, "choices refused")

	sent := []string{"/pull-main PM-1 api=squash,push docs=update infra=merge web=rebase,push worker=skip",
		"/pull-main PM-1 api=skip docs=skip infra=skip web=skip worker=squash",
		"/pull-main PM-1 api=skip docs=skip infra=skip web=skip worker=rebase,push"}
	for i, repos := range []map[string]any{
		{"web": choice("rebase", true), "api": choice("squash", true), "docs": choice("update", false), "infra": choice("merge", false)},
		{"worker": choice("squash", false)},
		{"worker": choice("rebase", true)},
	} {
		// the first one went through Workbench, and Send Now types the others within the quiet after it
		rec := m.pull(t, map[string]any{"workspace": m.space, "repos": repos, "now": i > 0})
		if got := testkit.Decode[mainPullSent](t, rec); rec.Code != http.StatusOK || !got.OK || got.Prompt != sent[i] || got.Delivered != tickettool.SubmitTyped {
			t.Fatalf("choices that fit, %v: %d %+v", repos, rec.Code, got)
		}
	}
	if got := testkit.TypedLines(t, typed, len(sent)); !slices.Equal(got, sent) {
		t.Errorf("claude got %q\nwant %q", got, sent)
	}
}

// The offers of a repo by its state, and the one its row starts on: skip for one whose PR is merged,
// offered what it would be otherwise.
func TestMainOffers(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		r      mainRepo
		offers []mainOffer
		def    string
	}{
		{"left alone", mainRepo{Note: "on other, not " + mainTestBranch, Ahead: 1, Behind: 3, Pushed: true}, offersSkip, mainSkip},
		{"up to date", mainRepo{Ahead: 2, Pushed: true}, offersCommitsPushed, mainSkip},
		{"granular, up to date", mainRepo{Granular: true, Ahead: 1}, offersCommit, mainSkip},
		{"up to date with no commit of its own", mainRepo{}, offersUpdate, mainSkip},
		{"a commit, pushed", mainRepo{Ahead: 1, Behind: 3, Pushed: true}, offersCommitPushed, mainRebase},
		{"a commit, never pushed", mainRepo{Ahead: 1, Behind: 3}, offersCommit, mainRebase},
		{"a commit and its follow-up, pushed", mainRepo{Ahead: 2, Behind: 3, Pushed: true}, offersCommitsPushed, mainRebase},
		{"a commit and its follow-up, never pushed", mainRepo{Ahead: 2, Behind: 3}, offersCommits, mainRebase},
		{"a commit and a merge of main, pushed", mainRepo{Ahead: 1, Merges: 1, Behind: 1, Pushed: true}, offersCommitPushed, mainRebase},
		{"granular, pushed", mainRepo{Granular: true, Ahead: 4, Behind: 2, Pushed: true}, offersCommitsPushed, mainMerge},
		{"granular, a commit never pushed", mainRepo{Granular: true, Ahead: 1, Behind: 2}, offersCommit, mainMerge},
		{"no commit of its own", mainRepo{Behind: 5}, offersUpdate, mainUpdate},
		{"no commit of its own, pushed", mainRepo{Behind: 5, Pushed: true}, offersUpdate, mainUpdate},
		{"granular, no commit of its own", mainRepo{Granular: true, Behind: 5, Pushed: true}, offersUpdate, mainUpdate},
		{"its PR merged into main", mainRepo{Behind: 42, Pushed: true, PRMerged: true}, offersUpdate, mainSkip},
		{"its PR squashed into main", mainRepo{Ahead: 1, Behind: 42, Pushed: true, PRMerged: true}, offersCommitPushed, mainSkip},
		{"granular, its PR squashed into main", mainRepo{Granular: true, Ahead: 2, Behind: 5, Pushed: true, PRMerged: true}, offersCommitsPushed, mainSkip},
		{"its PR merged, up to date", mainRepo{Pushed: true, PRMerged: true}, offersUpdate, mainSkip},
		{"its PR merged, left alone", mainRepo{Note: "a rebase is in progress", Behind: 3, PRMerged: true}, offersSkip, mainSkip},
	} {
		if offers, def := mainOffers(tc.r); !reflect.DeepEqual(offers, tc.offers) || def != tc.def {
			t.Errorf("%s: %v, %s; want %v, %s", tc.name, offers, def, tc.offers, tc.def)
		}
	}
}

// A choice does something when it squashes, rebases, merges or updates a repo behind origin/main, or
// pushes; skip never does.
func TestMainActs(t *testing.T) {
	t.Parallel()
	behind, upToDate := mainRepo{Ahead: 2, Behind: 3, Pushed: true}, mainRepo{Ahead: 2, Pushed: true}
	for _, tc := range []struct {
		name string
		r    mainRepo
		c    review.MainChoice
		want bool
	}{
		{"a rebase of a repo behind", behind, review.MainChoice{Strategy: mainRebase}, true},
		{"a merge of a repo behind", behind, review.MainChoice{Strategy: mainMerge}, true},
		{"an update of a repo behind", mainRepo{Behind: 1}, review.MainChoice{Strategy: mainUpdate}, true},
		{"a skip of a repo behind", behind, review.MainChoice{Strategy: mainSkip}, false},
		{"a rebase of a repo up to date", upToDate, review.MainChoice{Strategy: mainRebase}, false},
		{"a merge of a repo up to date", upToDate, review.MainChoice{Strategy: mainMerge}, false},
		{"an update of a repo up to date", mainRepo{}, review.MainChoice{Strategy: mainUpdate}, false},
		{"a rebase of a repo up to date, pushed", upToDate, review.MainChoice{Strategy: mainRebase, Push: true}, true},
		{"a squash of a repo up to date", upToDate, review.MainChoice{Strategy: mainSquash}, true},
	} {
		if got := tc.r.acts(tc.c); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}

// While the ticket's claude works, Pull in queues the pull with its choices and types nothing; the
// status shows it queued. The dispatcher types it once that claude is idle and its terminal quiet for
// 30 seconds, as it sends a queued review round, and the pull leaves the queue.
func TestPullMainQueuesWhileItWorks(t *testing.T) {
	m := newBehindEnv(t)
	clock := m.Clock()
	tc, _ := m.Terminals(t)
	pid, typed := m.Listener(t, tc, "PM-1-claude", "PM-1", m.space, terminal.ClaudeBusy)
	queuedAt := clock.Now()
	rec := m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})
	got := testkit.Decode[mainPullSent](t, rec)
	busy := tickettool.SubmitConflict{Reason: "busy", Detail: "claude is busy", Name: "PM-1-claude"}
	if rec.Code != http.StatusOK || got.OK || !got.Queued || !got.QueuedAt.Equal(queuedAt) || got.Conflict == nil || *got.Conflict != busy ||
		got.Delivered != "" || got.Session != "PM-1-claude" || got.Prompt != "/pull-main PM-1 web=rebase" {
		t.Fatalf("pull while claude works: %d %+v", rec.Code, got)
	}
	testkit.NothingTyped(t, typed, "a pull while claude works")
	q := m.status(t, url.Values{"fetch": {"0"}}).Queued
	if q == nil || q.Key != "PM-1" || !q.QueuedAt.Equal(queuedAt) || q.Conflict != busy || q.Attempts != 0 || q.Prompt != "/pull-main PM-1 web=rebase" ||
		!reflect.DeepEqual(q.Repos, map[string]review.MainChoice{"web": {Strategy: mainRebase}}) {
		t.Errorf("the status of a queued pull: %+v", q)
	}

	ctx := context.Background()
	clock.Add(time.Minute)
	m.pm.dispatchOnce(ctx)
	testkit.NothingTyped(t, typed, "the dispatcher while claude works")
	m.Register(t, pid, terminal.ClaudeWaiting)
	m.pm.dispatchOnce(ctx)
	testkit.NothingTyped(t, typed, "the dispatcher while claude waits for an answer")
	if q := m.pm.Queued(m.space); q == nil || !q.QueuedAt.Equal(queuedAt) || q.Conflict.Reason != "waiting" {
		t.Errorf("queued while claude waits for an answer: %+v", q)
	}
	m.Register(t, pid, terminal.ClaudeIdle)
	terminal.InputLogOf(m.Srv).Note("PM-1-claude", clock.Now().Add(-10*time.Second))
	m.pm.dispatchOnce(ctx)
	testkit.NothingTyped(t, typed, "the dispatcher 10s after input")
	if calls := testkit.Invocations(t, m.CLILog); len(calls) != 0 {
		t.Fatalf("the ticket changed: %q", testkit.Joined(calls))
	}

	clock.Add(21 * time.Second)
	m.pm.dispatchOnce(ctx)
	if got := testkit.TypedLines(t, typed, 1); got[0] != "/pull-main PM-1 web=rebase" {
		t.Errorf("claude got %q", got[0])
	}
	st := m.status(t, url.Values{"fetch": {"0"}})
	if st.Queued != nil {
		t.Errorf("still queued once typed: %+v", st.Queued)
	}
	if want := (mainLast{Prompt: "/pull-main PM-1 web=rebase", Delivered: tickettool.SubmitTyped, Session: "PM-1-claude", At: clock.Now()}); st.Last == nil || *st.Last != want {
		t.Errorf("how the queued pull left: %+v, want %+v", st.Last, want)
	}
	m.pm.dispatchOnce(ctx)
	if got := testkit.TypedLines(t, typed, 1); len(got) != 1 {
		t.Errorf("typed again: %q", got)
	}
	if calls := testkit.Invocations(t, m.CLILog); len(calls) != 0 {
		t.Errorf("the ticket changed: %q", testkit.Joined(calls))
	}
}

// Pull in again with other choices puts its pull in the queued one's place, queued anew; Send Now
// types the choices it carries into the ticket's claude at work, its screen showing the turn: Claude
// Code runs it once the turn ends, which the answer says (working). The pull leaves the queue.
func TestPullMainSendNow(t *testing.T) {
	m := newBehindEnv(t)
	clock := m.Clock()
	tc := m.ScreenTerminals(t)
	_, typed := m.Drawn(t, tc, "PM-1-claude", "PM-1", m.space, "busy.txt", terminal.ClaudeBusy, time.Now())
	first := clock.Now()
	if got := testkit.Decode[mainPullSent](t, m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})); !got.Queued || got.Conflict == nil || got.Conflict.Reason != "busy" {
		t.Fatalf("pull while claude works: %+v", got)
	}
	clock.Add(time.Minute)
	merge := map[string]any{"web": choice("merge", false)}
	if got := testkit.Decode[mainPullSent](t, m.pull(t, map[string]any{"workspace": m.space, "repos": merge})); !got.Queued || got.QueuedAt.Equal(first) || got.Prompt != "/pull-main PM-1 web=merge" {
		t.Fatalf("another pull while claude works: %+v", got)
	}
	if q := m.pm.Queued(m.space); q == nil || q.Prompt != "/pull-main PM-1 web=merge" || !q.QueuedAt.Equal(first.Add(time.Minute)) {
		t.Fatalf("queued in the first one's place: %+v", q)
	}
	testkit.NothingTyped(t, typed, "a pull while claude works")
	rec := m.pull(t, map[string]any{"workspace": m.space, "repos": merge, "now": true})
	want := mainPullSent{OK: true, Key: "PM-1", Prompt: "/pull-main PM-1 web=merge", Delivered: tickettool.SubmitTyped, Working: true, Session: "PM-1-claude"}
	if got := testkit.Decode[mainPullSent](t, rec); rec.Code != http.StatusOK || !reflect.DeepEqual(got, want) {
		t.Fatalf("Send Now into a claude at work: %d %+v\nwant %+v", rec.Code, got, want)
	}
	if got := testkit.TypedLines(t, typed, 1); got[0] != want.Prompt {
		t.Errorf("claude got %q", got[0])
	}
	if q := m.pm.Queued(m.space); q != nil {
		t.Errorf("still queued once typed: %+v", q)
	}
}

// A claude waiting for an answer takes nothing, the keys answering it, Send Now's neither: the pull
// waits in the queue for it.
func TestPullMainWaitsForAClaudeAsking(t *testing.T) {
	m := newBehindEnv(t)
	tc := m.ScreenTerminals(t)
	_, typed := m.Drawn(t, tc, "PM-1-claude", "PM-1", m.space, "permission.txt", terminal.ClaudeWaiting, time.Now())
	var first time.Time
	for _, now := range []bool{false, true} {
		rec := m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb, "now": now})
		got := testkit.Decode[mainPullSent](t, rec)
		if first.IsZero() {
			first = got.QueuedAt
		}
		if rec.Code != http.StatusOK || got.OK || !got.Queued || got.Conflict == nil || !got.QueuedAt.Equal(first) ||
			*got.Conflict != (tickettool.SubmitConflict{Reason: "waiting", Detail: "permission prompt", Name: "PM-1-claude"}) {
			t.Errorf("a pull into a claude asking, now %v: %d %+v", now, rec.Code, got)
		}
	}
	testkit.NothingTyped(t, typed, "a pull into a claude asking")
}

// A queued pull whose try fails, its conversation's directory gone, stays queued with why, and is
// tried again after RetryDelay: then its conversation is resumed on it. One whose repos are no longer
// behind goes once the status says so, one whose choices no longer fit its repos once the dispatcher
// sees it, and one whose ticket left the ledger too.
func TestPullMainQueueRetriesAndDrops(t *testing.T) {
	m := newBehindEnv(t)
	clock := m.Clock()
	tc, record := m.Terminals(t)
	pid, _ := m.Listener(t, tc, "PM-1-claude", "PM-1", m.space, terminal.ClaudeBusy)
	if got := testkit.Decode[mainPullSent](t, m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})); !got.Queued {
		t.Fatalf("pull while claude works: %+v", got)
	}
	conv := filepath.Join(m.Root, "conv")
	testkit.WriteFile(t, filepath.Join(m.Srv.Cfg.ClaudeProjectsDir, "-conv", testkit.ReviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+testkit.ReviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := syscall.Kill(pid, syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	if !testkit.Eventually(5*time.Second, func() bool {
		return terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane("PM-1-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}

	ctx := context.Background()
	m.pm.dispatchOnce(ctx)
	q := m.pm.Queued(m.space)
	if q == nil || q.Attempts != 1 || !strings.HasPrefix(q.LastError, "no-directory: ") {
		t.Fatalf("after a try that failed: %+v", q)
	}
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	m.pm.dispatchOnce(ctx)
	if q := m.pm.Queued(m.space); q == nil || q.Attempts != 1 {
		t.Fatalf("tried again before retryDelay: %+v", q)
	}
	clock.Add(review.ReviewEvery)
	m.pm.dispatchOnce(ctx)
	if args := waitArgs(t, record); !slices.Equal(args, []string{"--resume", testkit.ReviewConv, "-n", "PM-1-claude", "--permission-mode", "auto", "--settings", terminal.InProcessTeammates, "/pull-main PM-1 web=rebase"}) {
		t.Errorf("claude ran with %q", args)
	}
	if q := m.pm.Queued(m.space); q != nil {
		t.Errorf("still queued once resumed: %+v", q)
	}

	rebase := MainPick{Prompt: "/pull-main PM-1 web=rebase", Repos: map[string]review.MainChoice{"web": {Strategy: mainRebase}}}
	web := m.repos["web"].Worktree
	head := gitpkg.RevParse(t, web, "HEAD")
	m.pm.Enqueue(m.space, "PM-1", rebase, tickettool.SubmitConflict{Reason: "busy"}, clock.Now())
	testkit.Git(t, web, "reset", "-q", "--hard", "origin/main~1")
	m.pm.dispatchOnce(ctx)
	if q := m.pm.Queued(m.space); q != nil {
		t.Errorf("a queued rebase of a branch with no commit of its own: %+v", q)
	}
	testkit.Git(t, web, "reset", "-q", "--hard", head)

	m.pm.Enqueue(m.space, "PM-1", rebase, tickettool.SubmitConflict{Reason: "busy"}, clock.Now())
	if st := m.status(t, url.Values{"fetch": {"0"}}); st.Queued == nil || st.ReposBehind != 1 {
		t.Fatalf("queued again: %+v", st)
	}
	testkit.Git(t, web, "rebase", "-q", "origin/main")
	if st := m.status(t, url.Values{"fetch": {"0"}}); st.Queued != nil || st.ReposBehind != 0 || st.Last == nil || st.Last.Delivered != "" ||
		st.Last.Prompt != rebase.Prompt || !strings.HasPrefix(st.Last.Dropped, conflictUpToDate+": ") || !st.Last.At.Equal(clock.Now()) {
		t.Errorf("a queued pull with nothing behind: %+v, last %+v", st.Queued, st.Last)
	}

	m.pm.Enqueue(m.space, "PM-1", rebase, tickettool.SubmitConflict{Reason: "busy"}, clock.Now())
	if err := os.Remove(filepath.Join(m.Tickets, "PM-1.json")); err != nil {
		t.Fatal(err)
	}
	m.pm.dispatchOnce(ctx)
	if q := m.pm.Queued(m.space); q != nil {
		t.Errorf("a queued pull of a ticket gone from the ledger: %+v", q)
	}
	if l := m.pm.LastOf(m.space); l == nil || l.Dropped != "the ledger no longer has PM-1" {
		t.Errorf("how a queued pull of a ticket gone from the ledger left: %+v", l)
	}
}

// With no claude of the ticket running, Pull in resumes its conversation on the message.
func TestPullMainResumes(t *testing.T) {
	m := newBehindEnv(t)
	tc, record := m.Terminals(t)
	conv := filepath.Join(m.Root, "conv")
	testkit.WriteFile(t, filepath.Join(m.Srv.Cfg.ClaudeProjectsDir, "-conv", testkit.ReviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+testkit.ReviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	m.Session(t, tc, "PM-1-claude", "PM-1", m.space, "/bin/sh", "-c", "exit 0")
	if !testkit.Eventually(5*time.Second, func() bool {
		return terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane("PM-1-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}
	rec := m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})
	want := mainPullSent{OK: true, Key: "PM-1", Prompt: "/pull-main PM-1 web=rebase", Delivered: tickettool.SubmitResumed, Session: "PM-1-claude"}
	if got := testkit.Decode[mainPullSent](t, rec); rec.Code != http.StatusOK || got != want {
		t.Fatalf("pull with a conversation to resume: %d %+v\nwant %+v", rec.Code, got, want)
	}
	if args := waitArgs(t, record); !slices.Equal(args, []string{"--resume", testkit.ReviewConv, "-n", "PM-1-claude", "--permission-mode", "auto", "--settings", terminal.InProcessTeammates, want.Prompt}) {
		t.Errorf("claude ran with %q", args)
	}
}

// A message that starts with a dash, as a prompt's list may, resumes the conversation after "--", so
// that claude takes it for its prompt, not for an option.
func TestPullMainResumesOnADashLedPrompt(t *testing.T) {
	m := newBehindEnv(t)
	m.Srv.Cfg.Operations.PullMain = configpkg.OpValue{Text: "- Pull {choices} into {key}."}
	tc, record := m.Terminals(t)
	conv := filepath.Join(m.Root, "conv")
	testkit.WriteFile(t, filepath.Join(m.Srv.Cfg.ClaudeProjectsDir, "-conv", testkit.ReviewConv+".jsonl"),
		`{"type":"user","cwd":"`+conv+`","sessionId":"`+testkit.ReviewConv+`","message":{"role":"user","content":"hi"}}`+"\n")
	if err := os.MkdirAll(conv, 0o755); err != nil {
		t.Fatal(err)
	}
	m.Session(t, tc, "PM-1-claude", "PM-1", m.space, "/bin/sh", "-c", "exit 0")
	if !testkit.Eventually(5*time.Second, func() bool {
		return terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane("PM-1-claude"), "#{pane_dead}") == "1"
	}) {
		t.Fatal("the pane did not die")
	}
	rec := m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})
	if got := testkit.Decode[mainPullSent](t, rec); rec.Code != http.StatusOK || got.Delivered != tickettool.SubmitResumed || got.Prompt != "- Pull web=rebase into PM-1." {
		t.Fatalf("pull: %d %+v", rec.Code, got)
	}
	if args := waitArgs(t, record); !slices.Equal(args, []string{"--resume", testkit.ReviewConv, "-n", "PM-1-claude", "--permission-mode", "auto", "--settings", terminal.InProcessTeammates, "--", "- Pull web=rebase into PM-1."}) {
		t.Errorf("claude ran with %q", args)
	}
}

// A ticket with no conversation to resume gets a new one, on the message.
func TestPullMainStarts(t *testing.T) {
	m := newBehindEnv(t)
	tc, record := m.Terminals(t)
	rec := m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})
	got := testkit.Decode[mainPullSent](t, rec)
	if rec.Code != http.StatusOK || !got.OK || got.Delivered != tickettool.SubmitStarted || got.Session != "PM-1-1" || got.Prompt != "/pull-main PM-1 web=rebase" {
		t.Fatalf("pull with no conversation: %d %+v", rec.Code, got)
	}
	if ticket := terminal.MustTmux(t, tc, "display-message", "-p", "-t", terminal.TargetPane(got.Session), "#{@cb_ticket}"); ticket != "PM-1" {
		t.Errorf("the new session's ticket: %q", ticket)
	}
	if args := waitArgs(t, record); len(args) != 9 || args[0] != "--session-id" || !terminal.UUIDRe.MatchString(args[1]) || !slices.Equal(args[4:6], []string{"--permission-mode", "auto"}) || args[8] != got.Prompt {
		t.Errorf("claude ran with %q", args)
	}
}

// waitArgs waits for the terminals' claude stand-in to record its arguments.
func waitArgs(t *testing.T, record string) []string {
	t.Helper()
	var data []byte
	if !testkit.Eventually(5*time.Second, func() bool { data, _ = os.ReadFile(record); return len(data) > 0 }) {
		t.Fatal("claude did not start")
	}
	return strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
}

// Pull in refuses while nothing is behind origin/main as the last fetch left it, though origin moved
// since, while a submit or a round of the ticket is being sent, and while the pull_main operation
// cannot word its message: it types nothing and starts nothing.
func TestPullMainRefusals(t *testing.T) {
	m := newMainEnv(t)
	web := m.repo(t, "web", "web")
	mainCommits(t, web, "work.txt", "work", 1)
	m.moveMain(t, "web", "main.txt", 2)
	m.writeLedger(t)
	_, record := m.Terminals(t)

	rec := m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})
	if got := testkit.Decode[mainConflict](t, rec); rec.Code != http.StatusConflict || got.Reason != conflictUpToDate || !strings.Contains(got.Detail, "PM-1") || got.Repos != nil {
		t.Errorf("nothing behind: %d %+v", rec.Code, got)
	}

	m.status(t, nil)
	m.O.ClaimSubmit("PM-1", "a submit of PM-1 is running")
	rec = m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})
	if got := testkit.Decode[tickettool.SubmitConflict](t, rec); rec.Code != http.StatusConflict || got != (tickettool.SubmitConflict{Reason: "submitting", Detail: "a submit of PM-1 is running"}) {
		t.Errorf("while a submit of the ticket runs: %d %+v", rec.Code, got)
	}
	m.O.ReleaseSubmit("PM-1")

	m.Srv.Cfg.Operations.PullMain = configpkg.OpValue{Text: "@prompts/pull-main.md"}
	rec = m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb})
	if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "operations.pull_main names @prompts/pull-main.md") {
		t.Errorf("a pull its operation cannot word: %d %s", rec.Code, rec.Body)
	}
	m.Srv.Cfg.Operations.PullMain = configpkg.OpValue{Text: "/pull-main"}

	if list, err := m.O.Term.Sessions(); err != nil || len(list) != 0 {
		t.Errorf("sessions were started: %+v, %v", list, err)
	}
	if _, err := os.Stat(record); err == nil {
		t.Error("claude was started")
	}

	delete(m.repos, "web")
	m.writeLedger(t)
	rec = m.pull(t, map[string]any{"workspace": m.space, "repos": map[string]any{}})
	if got := testkit.Decode[mainConflict](t, rec); rec.Code != http.StatusConflict || got.Reason != conflictUpToDate || !strings.Contains(got.Detail, "records no repo") {
		t.Errorf("a ticket of no repo: %d %+v", rec.Code, got)
	}
}

// The message names each repo's choice by name, push after the strategy where Push when done is
// checked; a repo whose name is no word of the choices goes unnamed. A pull_main skill takes the
// choices as its arguments; the example profile's prompt file and the built-in word them as they say,
// each rendering as its golden.
func TestPullMainPrompt(t *testing.T) {
	choices := map[string]review.MainChoice{"api": {Strategy: mainMerge, Push: true}, "web": {Strategy: mainRebase, Push: true},
		"worker": {Strategy: mainSkip}, "docs": {Strategy: mainUpdate}, "my notes": {Strategy: mainSkip}, "infra": {Strategy: mainSquash}}
	skill := &configpkg.Config{Operations: &configpkg.OperationsConfig{PullMain: configpkg.OpValue{Text: "/pull-main"}}}
	got, err := pullMainPrompt(skill, "PROJ-1040", choices)
	if want := "/pull-main PROJ-1040 api=merge,push docs=update infra=squash web=rebase,push worker=skip"; err != nil || got != want {
		t.Errorf("got  %s, %v\nwant %s", got, err, want)
	}
	if got, err := pullMainPrompt(skill, "nt-fix-x", nil); err != nil || got != "/pull-main nt-fix-x" {
		t.Errorf("no repo: %q, %v", got, err)
	}
	configpkg.CheckPromptGoldens(t, "pull_main", func(c *configpkg.Config) []testkit.PromptCase {
		return []testkit.PromptCase{
			{What: "five repos and one it cannot name", Render: func() (string, error) { return pullMainPrompt(c, "PROJ-1040", choices) }},
			{What: "no repo, a no-ticket item", Render: func() (string, error) { return pullMainPrompt(c, "nt-fix-x", nil) }},
		}
	})
}

// A repo's uncommitted files are the changed, staged and untracked ones of git status, sorted, but
// for those a ticket's space adds (space_local_files): a path exactly, a folder ending in "/" with what
// it holds; a long list stops at mainMaxUncommitted and counts the rest. A repo's own folder named as
// the docs folder counts unless space_local_files lists it.
func TestUncommittedFiles(t *testing.T) {
	t.Parallel()
	local := []string{"web/node_modules", "go.work", "go.work.sum", "custom-lint", "ticket-docs/"}
	status := " M main.go\x00?? notes.md\x00?? go.work\x00?? go.work.sum\x00?? custom-lint\x00?? ticket-docs/\x00?? web/node_modules\x00" +
		"A  web/new.ts\x00D  old.go\x00 M sub/go.work\x00MM ticket-docs.md\x00 M ticket-docs/PROJ-1-plan.md\x00?? web/node_modules/x/y.js\x00"
	if files, more := uncommittedFiles(status, local); !slices.Equal(files, []string{"main.go", "notes.md", "old.go", "sub/go.work", "ticket-docs.md", "web/new.ts", "web/node_modules/x/y.js"}) ||
		more != 0 {
		t.Errorf("files %q, %d more", files, more)
	}
	if files, _ := uncommittedFiles(status, []string{"go.work"}); !slices.Contains(files, "ticket-docs/") || !slices.Contains(files, "ticket-docs/PROJ-1-plan.md") ||
		slices.Contains(files, "go.work") || !slices.Contains(files, "go.work.sum") {
		t.Errorf("a docs folder space_local_files does not list: %q", files)
	}
	if files, _ := uncommittedFiles(status, nil); len(files) != 13 {
		t.Errorf("no space_local_files: %q", files)
	}
	var long strings.Builder
	for i := range mainMaxUncommitted + 5 {
		fmt.Fprintf(&long, "?? f%03d.go\x00", i)
	}
	if files, more := uncommittedFiles(long.String(), local); len(files) != mainMaxUncommitted || files[0] != "f000.go" || more != 5 {
		t.Errorf("a long list: %d files from %q, %d more", len(files), files[0], more)
	}
	if files, more := uncommittedFiles("", local); files == nil || len(files) != 0 || more != 0 {
		t.Errorf("a clean repo: %q, %d", files, more)
	}
}

// A pull to a claude whose turn ended while its teammates still work waits in the queue for them, as
// a review round does (bg-hold-approve), and goes once they end.
func TestPullMainWaitsForHelpers(t *testing.T) {
	m := newBehindEnv(t)
	clock := m.Clock()
	tc, _ := m.Terminals(t)
	_, typed := m.Listener(t, tc, "PM-1-claude", "PM-1", m.space, terminal.ClaudeIdle)
	conv := filepath.Join(m.Srv.Cfg.ClaudeProjectsDir, "-conv")
	testkit.WriteFile(t, filepath.Join(conv, testkit.ReviewConv+".jsonl"), testkit.ReadText(t, testkit.FixtureTranscript("team.jsonl")))
	src, sub := testkit.FixtureTranscript(filepath.Join("team", "subagents")), filepath.Join(conv, testkit.ReviewConv, "subagents")
	const designer = "agent-adesigner-0123456789abcdef"
	for _, ext := range []string{".jsonl", ".meta.json"} {
		testkit.WriteFile(t, filepath.Join(sub, designer+ext), testkit.ReadText(t, filepath.Join(src, designer+ext)))
	}
	got := testkit.Decode[mainPullSent](t, m.pull(t, map[string]any{"workspace": m.space, "repos": rebaseWeb}))
	if got.OK || !got.Queued || got.Conflict == nil || got.Conflict.Reason != tickettool.ReasonHelpers || got.Conflict.Detail != "1 helper still running: designer" {
		t.Fatalf("pull while a teammate works: %+v %+v", got, got.Conflict)
	}
	testkit.NothingTyped(t, typed, "a pull while a teammate works")

	testkit.AppendTranscript(t, filepath.Join(sub, designer+".jsonl"), `{"isSidechain":true,"type":"assistant","uuid":"end","timestamp":"2026-10-20T09:20:00.000Z","message":{"id":"msg_end","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"Done."}]}}`+"\n")
	clock.Add(time.Minute)
	m.pm.dispatchOnce(context.Background())
	if got := testkit.TypedLines(t, typed, 1); got[0] != "/pull-main PM-1 web=rebase" {
		t.Errorf("claude got %q", got[0])
	}
	if q := m.pm.Queued(m.space); q != nil {
		t.Errorf("still queued once typed: %+v", q)
	}
}
