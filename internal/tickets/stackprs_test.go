//go:build darwin || linux

package tickets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	configpkg "github.com/svadlamudi/workbench/internal/config"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/github"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/review"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/testkit"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tour"
)

// The branches of ACME-12's stack in these tests: G1's, G2's stacked on it, and G3's, another
// ticket's.
const (
	stkToken   = "me/ACME-12-token-cache"
	stkWidget  = "me/ACME-12-widget-sync"
	stkRestore = "me/ACME-9-restore-id"
	stkPR1     = "https://github.com/acme/api/pull/251"
	stkPR2     = "https://github.com/acme/api/pull/252"
	stkParent  = "https://github.com/acme/api/pull/200"
)

// stackGH plays gh for the stack searches: it answers each search by the head branch it names, from
// prs, and fails those of the branches in fail. A call that is no read-only gh api graphql query fails
// the test.
type stackGH struct {
	t     *testing.T
	mu    sync.Mutex
	asked []string
	prs   map[string][]stackPR
	fail  map[string]bool
	hold  chan struct{} // when set, each call waits for it to close
}

func (g *stackGH) run(_ context.Context, argv []string) ([]byte, []byte, error) {
	if g.hold != nil {
		<-g.hold
	}
	if len(argv) < 4 || !slices.Equal(argv[:3], []string{"gh", "api", "graphql"}) {
		g.t.Errorf("gh called with %q", argv)
	}
	branch := ""
	for _, a := range argv {
		if strings.Contains(strings.ToLower(a), "mutation") {
			g.t.Errorf("a gh call holds a mutation: %q", a)
		}
		if q, ok := strings.CutPrefix(a, "q="); ok {
			if !strings.HasPrefix(q, "is:pr author:@me head:") {
				g.t.Errorf("search %q", q)
			}
			branch, _, _ = strings.Cut(strings.TrimPrefix(q, "is:pr author:@me head:"), " ")
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.asked = append(g.asked, branch)
	if g.fail[branch] {
		return nil, []byte("error connecting to api.github.com"), errors.New("exit status 1")
	}
	type node struct {
		URL         string `json:"url"`
		Title       string `json:"title"`
		State       string `json:"state"`
		IsDraft     bool   `json:"isDraft"`
		HeadRefName string `json:"headRefName"`
		BaseRefName string `json:"baseRefName"`
	}
	nodes := []any{map[string]any{}, node{URL: "https://github.com/acme/api/pull/999", Title: "a head that only starts so", State: "OPEN", HeadRefName: branch + "-more", BaseRefName: "main"}}
	for _, pr := range g.prs[branch] {
		nodes = append(nodes, node{URL: pr.URL, Title: pr.Title, State: pr.State, IsDraft: pr.Draft, HeadRefName: pr.Head, BaseRefName: pr.Base})
	}
	out, _ := json.Marshal(map[string]any{"data": map[string]any{
		"rateLimit": map[string]any{"cost": 1, "remaining": 4900, "resetAt": "2026-10-20T16:00:00Z"},
		"search":    map[string]any{"nodes": nodes}}})
	return out, nil, nil
}

func (g *stackGH) calls() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.asked)
}

func (g *stackGH) set(branch string, prs ...stackPR) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.prs[branch] = prs
}

// stackEnv is a server with the ticket routes, its gh a stackGH, on a clock of its own, and ACME-12's
// space with an api worktree on me/ACME-12, its ledger entry recording PR 200, and its stack: G1 on
// stkToken, pushed and one commit ahead of it; G2 on stkWidget, from G1's, with a file not committed;
// G3 on stkRestore, never pushed; and logs, no group.
type stackEnv struct {
	root, spaces, parent, stack, tickets string
	srv                                  *serverpkg.Server
	mux                                  *http.ServeMux
	gh                                   *stackGH
	clock                                *testkit.InboxClock
}

func newStackEnv(t *testing.T) *stackEnv {
	t.Helper()
	testkit.GitEnv(t)
	root := testkit.RealTempDir(t)
	e := &stackEnv{root: root, spaces: filepath.Join(root, "ws"), tickets: filepath.Join(root, "tickets"), mux: http.NewServeMux(),
		gh: &stackGH{t: t, prs: map[string][]stackPR{}, fail: map[string]bool{}}, clock: &testkit.InboxClock{T: testkit.FeedbackNow}}
	e.parent, e.stack = filepath.Join(e.spaces, "ACME-12"), filepath.Join(e.spaces, "ACME-12-stack")
	origin := testkit.NewRepo(t, map[string]string{"main.go": "package main\n"})
	clone := filepath.Join(root, "clones", "api")
	testkit.Git(t, root, "clone", "-q", origin, clone)
	commit := func(dir, file, subject string) {
		testkit.WriteFile(t, filepath.Join(dir, file), subject+"\n")
		testkit.Git(t, dir, "add", "-A")
		testkit.Git(t, dir, "commit", "-q", "-m", subject)
	}
	testkit.Git(t, clone, "worktree", "add", "-q", "-b", "me/ACME-12", filepath.Join(e.parent, "api"))
	g1, g2, g3 := filepath.Join(e.stack, "G1", "api"), filepath.Join(e.stack, "G2", "api"), filepath.Join(e.stack, "G3", "api")
	testkit.Git(t, clone, "worktree", "add", "-q", "-b", stkToken, g1)
	commit(g1, "cache.go", "Cache the token")
	testkit.Git(t, g1, "push", "-q", "-u", "origin", stkToken)
	commit(g1, "cache2.go", "Cache it again")
	testkit.Git(t, clone, "worktree", "add", "-q", "-b", stkWidget, g2, stkToken)
	commit(g2, "widget.go", "Sync the widgets")
	testkit.WriteFile(t, filepath.Join(g2, "scratch.txt"), "not committed\n")
	testkit.Git(t, clone, "worktree", "add", "-q", "-b", stkRestore, g3, "main")
	testkit.MkDirs(t, filepath.Join(e.stack, "logs"), filepath.Join(e.spaces, "BETA-1"))
	testkit.WriteFile(t, filepath.Join(e.tickets, "ACME-12.json"), fmt.Sprintf(`{"key": "ACME-12", "title": "Widgets", "status": "pr-open", "repos": {
  "api": {"branch": "me/ACME-12", "worktree": %q, "pr": %q}}}`+"\n", filepath.Join(e.parent, "api"), stkParent))

	e.gh.set(stkToken, stackPR{URL: stkPR1, Title: "Cache the token", State: "OPEN", Base: "main", Head: stkToken})
	e.gh.set(stkWidget, stackPR{URL: stkPR2, Title: "Sync the widgets", State: "OPEN", Draft: true, Base: stkToken, Head: stkWidget})
	e.srv = serverpkg.ServerWith(&configpkg.Config{Listen: "127.0.0.1:7878", TmuxSocket: "cbt-stk-" + textx.RandomHex(4), TicketsDir: e.tickets, SpacesDir: e.spaces})
	e.srv.Routes(e.mux, http.NotFoundHandler())
	serverpkg.ReviewsOf(e.srv).(*review.Reviews).StopDispatch()
	p := ticketExtrasOf(e.srv).(*TicketOps).prs
	p.Run, p.Now = e.gh.run, e.clock.Now
	e.srv.Discover()
	return e
}

func (e *stackEnv) group(g string) string { return filepath.Join(e.stack, g) }

func (e *stackEnv) stacks(t *testing.T, ws string) stackAnswer {
	t.Helper()
	rec := testkit.Call(t, e.mux, "GET", "/api/stacks?"+url.Values{"ws": {ws}}.Encode(), nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/stacks %s: %d %s", ws, rec.Code, rec.Body)
	}
	return testkit.Decode[stackAnswer](t, rec)
}

func groupIDs(groups []stackGroup) []string {
	var out []string
	for _, g := range groups {
		out = append(out, g.ID)
	}
	return out
}

func prURLs(prs []stackPR) []string {
	out := []string{}
	for _, pr := range prs {
		out = append(out, pr.URL)
	}
	return out
}

func TestStacksRoute(t *testing.T) {
	t.Parallel()
	e := newStackEnv(t)
	for ws, code := range map[string]int{
		e.parent: http.StatusOK, filepath.Join(e.group("G2"), "api", "widget.go"): http.StatusOK, e.group("G1"): http.StatusOK,
		filepath.Join(e.spaces, "BETA-1"): http.StatusNotFound, e.root: http.StatusNotFound, filepath.Join(e.stack, "logs"): http.StatusOK,
		e.stack: http.StatusOK, e.stack + "/": http.StatusOK, filepath.Join(e.spaces, "BETA-1-stack"): http.StatusNotFound,
		"ws/ACME-12": http.StatusBadRequest, "": http.StatusBadRequest,
	} {
		rec := testkit.Call(t, e.mux, "GET", "/api/stacks?"+url.Values{"ws": {ws}}.Encode(), nil)
		if rec.Code != code {
			t.Errorf("%q: %d %s, want %d", ws, rec.Code, rec.Body, code)
		}
		if code != http.StatusOK {
			if got := testkit.Decode[map[string]string](t, rec); rec.Header().Get("Content-Type") != "application/json" || got["error"] == "" {
				t.Errorf("%q: refused as %q %+v, want JSON with an error", ws, rec.Header().Get("Content-Type"), got)
			}
		}
	}
	calls := e.gh.calls()
	if calls != 3 {
		t.Errorf("%d searches, want one per branch", calls)
	}

	a := e.stacks(t, filepath.Join(e.group("G2"), "api"))
	if a.Key != "ACME-12" || a.Parent != e.parent || a.ParentProject != "acme-12" || a.Root != e.stack || !a.GitHub || a.Error != "" {
		t.Errorf("the stack: %+v", a)
	}
	if got := groupIDs(a.Groups); !slices.Equal(got, []string{"G1", "G2", "G3"}) || e.gh.calls() != calls {
		t.Fatalf("groups %q, %d searches", got, e.gh.calls())
	}
	g1, g2, g3 := a.Groups[0], a.Groups[1], a.Groups[2]
	r1 := g1.Repos[0]
	if g1.Project != "acme-12-stack-g1" || g1.Path != e.group("G1") || g1.Branch != stkToken || g1.Name != "token-cache" || g1.KeyHint != "" || g1.Dirty ||
		r1.Repo != "api" || r1.Path != filepath.Join(e.group("G1"), "api") || r1.Branch != stkToken || !r1.Upstream || r1.Ahead != 1 || r1.Behind != 0 ||
		r1.Subject != "Cache it again" || len(r1.Head) < 7 || r1.Committed == "" || r1.Dirty {
		t.Errorf("G1: %+v", g1)
	}
	if _, err := time.Parse(time.RFC3339, r1.Committed); err != nil {
		t.Errorf("committed %q: %v", r1.Committed, err)
	}
	if !slices.Equal(prURLs(g1.PRs), []string{stkPR1}) || g1.On != "" || g1.OnMerged {
		t.Errorf("G1's PRs: %+v on %q", g1.PRs, g1.On)
	}
	if g2.Name != "widget-sync" || !g2.Dirty || !g2.Repos[0].Dirty || g2.Repos[0].Upstream || g2.On != "G1" || g2.OnBranch != stkToken || g2.OnMerged ||
		len(g2.PRs) != 1 || g2.PRs[0] != (stackPR{URL: stkPR2, Repo: "api", Number: 252, Title: "Sync the widgets", State: "OPEN", Draft: true, Base: stkToken, Head: stkWidget}) {
		t.Errorf("G2: %+v", g2)
	}
	if g3.Name != "restore-id" || g3.KeyHint != "ACME-9" || len(g3.PRs) != 0 || g3.On != "" || g3.OnBranch != "" || g3.Repos[0].Upstream {
		t.Errorf("G3: %+v", g3)
	}

	e.clock.Advance(github.PRTTL)
	e.gh.set(stkToken, stackPR{URL: stkPR1, Title: "Cache the token", State: "MERGED", Base: "main", Head: stkToken})
	if a := e.stacks(t, e.parent); !a.Groups[1].OnMerged || a.Groups[1].On != "G1" || e.gh.calls() != calls+3 {
		t.Errorf("G1 merged: G2 %+v, %d searches", a.Groups[1], e.gh.calls())
	}

	e.clock.Advance(github.PRTTL)
	e.gh.fail[stkRestore] = true
	a = e.stacks(t, e.parent)
	if !strings.Contains(a.Error, "api.github.com") || len(a.Groups) != 3 || len(a.Groups[1].PRs) != 1 || a.Groups[2].Repos[0].Branch != stkRestore {
		t.Errorf("a search failed: %+v", a)
	}

	calls = e.gh.calls()
	e.clock.Advance(github.PRTTL)
	e.srv.Cfg.Tools = &configpkg.ToolsFound{Twg: true}
	a = e.stacks(t, e.parent)
	if a.GitHub || a.Error != "" || len(a.Groups) != 3 || len(a.Groups[0].PRs) != 0 || a.Groups[1].On != "" || a.Groups[0].Repos[0].Ahead != 1 || e.gh.calls() != calls {
		t.Errorf("GitHub off: %+v, %d searches", a, e.gh.calls()-calls)
	}
}

func TestChainGroups(t *testing.T) {
	t.Parallel()
	repo := func(b string) []stackRepo { return []stackRepo{{Repo: "api", Branch: b}} }
	pr := func(state, base, head string) stackPR { return stackPR{State: state, Base: base, Head: head} }
	groups := []stackGroup{
		{ID: "G1", Repos: repo("a"), PRs: []stackPR{pr("MERGED", "main", "a"), pr("CLOSED", "main", "a")}},
		{ID: "G2", Repos: repo("b"), PRs: []stackPR{pr("OPEN", "gone", "b"), pr("MERGED", "x", "b"), pr("OPEN", "a", "b")}},
		{ID: "G3", Repos: repo("c"), PRs: []stackPR{pr("OPEN", "b", "c")}},
		{ID: "G4", Repos: repo("d"), PRs: []stackPR{pr("MERGED", "c", "d")}},
		{ID: "G5", Repos: repo("e"), PRs: []stackPR{pr("OPEN", "e", "e"), pr("OPEN", "master", "e")}},
		{ID: "G6", Repos: repo("f"), PRs: []stackPR{pr("OPEN", "main", "f"), pr("OPEN", "gone", "f")}},
		{ID: "G7", Repos: repo("g"), PRs: []stackPR{pr("OPEN", "still-open", "g")}},
		{ID: "G8", Repos: repo("h"), PRs: []stackPR{pr("MERGED", "old", "h")}},
		{ID: "G9", Repos: repo("i"), PRs: []stackPR{pr("OPEN", "unread", "i")}},
	}
	if got := strayBases(groups); !slices.Equal(got, []string{"gone", "still-open", "unread"}) {
		t.Errorf("strayBases = %q", got)
	}
	chainGroups(groups, map[string][]stackPR{
		"gone":       {pr("MERGED", "main", "gone"), pr("CLOSED", "main", "gone")},
		"still-open": {pr("MERGED", "main", "still-open"), pr("OPEN", "main", "still-open")},
		"old":        {pr("MERGED", "main", "old")},
	})
	want := map[string]struct {
		on, onBranch string
		merged       bool
	}{"G1": {"", "", false}, "G2": {"G1", "a", true}, "G3": {"G2", "b", false}, "G4": {"G3", "c", false}, "G5": {"", "", false},
		"G6": {"", "gone", true}, "G7": {"", "still-open", false}, "G8": {"", "old", false}, "G9": {"", "unread", false}}
	for _, g := range groups {
		if w := want[g.ID]; g.On != w.on || g.OnBranch != w.onBranch || g.OnMerged != w.merged {
			t.Errorf("%s: on %q %q merged %v, want %q %q %v", g.ID, g.On, g.OnBranch, g.OnMerged, w.on, w.onBranch, w.merged)
		}
	}
}

// Once the group a group's PR is stacked on is split off, its branch is no group's: the group is on
// that branch, one more search reads that branch's PRs, and it needs a retarget once they merged.
func TestStacksOnABranchSplitOff(t *testing.T) {
	t.Parallel()
	e := newStackEnv(t)
	moved := filepath.Join(e.spaces, "ACME-15", "api")
	testkit.MkDirs(t, filepath.Dir(moved))
	testkit.Git(t, filepath.Join(e.root, "clones", "api"), "worktree", "move", filepath.Join(e.group("G1"), "api"), moved)
	a := e.stacks(t, e.parent)
	if got := groupIDs(a.Groups); !slices.Equal(got, []string{"G2", "G3"}) || e.gh.calls() != 3 || a.Error != "" {
		t.Fatalf("groups %q, %d searches, error %q", got, e.gh.calls(), a.Error)
	}
	if g2 := a.Groups[0]; g2.On != "" || g2.OnBranch != stkToken || g2.OnMerged || !slices.Equal(prURLs(g2.PRs), []string{stkPR2}) {
		t.Errorf("G2 on G1's branch, open: %+v", g2)
	}
	e.clock.Advance(github.PRTTL)
	e.gh.set(stkToken, stackPR{URL: stkPR1, Title: "Cache the token", State: "MERGED", Base: "main", Head: stkToken})
	if g2 := e.stacks(t, e.parent).Groups[0]; g2.On != "" || g2.OnBranch != stkToken || !g2.OnMerged || e.gh.calls() != 6 {
		t.Errorf("G2 on G1's branch, merged: %+v, %d searches", g2, e.gh.calls())
	}
}

func TestGroupPRs(t *testing.T) {
	t.Parallel()
	repos := []stackRepo{{Repo: "api", Branch: "b"}, {Repo: "web", Branch: "b2"}}
	found := []stackPR{
		{URL: "u1", Repo: "api", Head: "b"}, {URL: "u2", Repo: "Web", Head: "b2"}, {URL: "u3", Repo: "api", Head: "b2"},
		{URL: "u4", Repo: "docs", Head: "b"}, {URL: "u5", Repo: "docs", Head: "z"}, {URL: "u1", Repo: "api", Head: "b"},
	}
	if got := prURLs(groupPRs(repos, found)); !slices.Equal(got, []string{"u1", "u2", "u4"}) {
		t.Errorf("groupPRs = %q", got)
	}
}

// A stack group is a workspace of its ticket on GitHub: its PRs are those whose head is its branch,
// found by searching for its branch, never the ticket's other PRs; the ticket's space keeps its own.
func TestStackGroupPRScoping(t *testing.T) {
	t.Parallel()
	e := newStackEnv(t)
	workspace := func(ws, query string) github.PRWorkspace {
		t.Helper()
		rec := testkit.Call(t, e.mux, "GET", "/api/prs/workspace?"+url.Values{"ws": {ws}}.Encode()+query, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s%s: %d %s", ws, query, rec.Code, rec.Body)
		}
		return testkit.Decode[github.PRWorkspace](t, rec)
	}
	g2 := e.group("G2")
	if got := workspace(g2, ""); got.Kind != github.PRWorkspaceTicket || got.Key != "ACME-12" || got.Stack != "G2" || len(got.PRs) != 0 || e.gh.calls() != 0 {
		t.Fatalf("before a search: %+v, %d searches", got, e.gh.calls())
	}
	got := workspace(g2, "&find=1")
	if !slices.Equal(got.PRs, []string{stkPR2}) || got.Heads[stkPR2] != (github.PRHead{Branch: stkWidget, Base: stkToken}) || got.FindErr != "" || e.gh.calls() != 1 || got.Title != "Widgets" {
		t.Errorf("find: %+v, %d searches", got, e.gh.calls())
	}
	if got := workspace(g2, ""); !slices.Equal(got.PRs, []string{stkPR2}) || e.gh.calls() != 1 {
		t.Errorf("without find: %q, %d searches", got.PRs, e.gh.calls())
	}
	if got := workspace(e.parent, ""); !slices.Equal(got.PRs, []string{stkParent}) || got.Stack != "" {
		t.Errorf("the ticket's space: %+v", got)
	}
	if got := workspace(filepath.Join(g2, "api"), ""); got.Kind != "" {
		t.Errorf("a folder of a group: %+v", got)
	}

	ledger := map[string]ledgerpkg.LedgerRepo{"api": {Branch: stkWidget, PR: stkPR2}, "web": {Branch: "me/ACME-12", PR: stkParent}}
	repos := github.StackLedgerRepos(g2, ledger)
	if r := repos["api"]; len(repos) != 1 || r != (ledgerpkg.LedgerRepo{Branch: stkWidget, Worktree: filepath.Join(g2, "api"), PR: stkPR2}) {
		t.Errorf("the group's repos: %+v", repos)
	}

	match := github.StackMatcher("ACME-12", []string{stkWidget}, map[string]string{strings.ToLower(stkPR1): "ACME-9"})
	for _, c := range []struct {
		url, head string
		want      bool
	}{{stkPR2, stkWidget, true}, {stkPR1, stkWidget, false}, {stkPR2, stkToken, false}, {stkPR2, "", false}} {
		if got := match(c.url, "", c.head, ""); got != c.want {
			t.Errorf("match(%s, %s) = %v", c.url, c.head, got)
		}
	}
}

// A group's repo whose open PR is stacked on another branch is compared with origin/<that branch>,
// from what the last search kept: the first Changes request waits for no search.
func TestStackRepoBases(t *testing.T) {
	t.Parallel()
	e := newStackEnv(t)
	g1, g2 := e.group("G1"), e.group("G2")
	e.gh.hold = make(chan struct{}) // the search the first request starts cannot finish before it answers
	first := make(chan map[string]serverpkg.NamedBase, 1)
	go func() { first <- e.srv.WorkspaceRepoBases(g2) }()
	select {
	case got := <-first:
		if got != nil {
			t.Errorf("before a search: %+v", got)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("the first request waited for its search")
	}
	close(e.gh.hold)
	st := stacksOf(e.srv)
	for _, b := range []string{stkWidget, stkToken} {
		st.searches().Get(context.Background(), b, false)
	}
	want := map[string]serverpkg.NamedBase{"api": {Base: "origin/" + stkToken, Label: "origin/" + stkToken}}
	if got := e.srv.WorkspaceRepoBases(g2); len(got) != 1 || got["api"] != want["api"] {
		t.Errorf("G2's bases: %+v", got)
	}
	for _, root := range []string{g1, e.parent, filepath.Join(g2, "api")} {
		if got := e.srv.WorkspaceRepoBases(root); got != nil {
			t.Errorf("%s's bases: %+v", root, got)
		}
	}
	commit, label := gitpkg.GitBase(filepath.Join(g2, "api"), "origin/"+stkToken)
	out, err := exec.Command("git", "-C", filepath.Join(g2, "api"), "rev-parse", "origin/"+stkToken).Output()
	if err != nil || commit != strings.TrimSpace(string(out)) || label != "origin/"+stkToken {
		t.Errorf("G2's fork %s %s, want origin's %s (%v)", commit, label, out, err)
	}

	e.srv.Cfg.Tools = &configpkg.ToolsFound{}
	if got := e.srv.WorkspaceRepoBases(g2); got != nil {
		t.Errorf("GitHub off: %+v", got)
	}
}

// A stack group's walkthroughs are kept in its ticket's space, a folder per group, and listed.
func TestStackGroupWalkPlace(t *testing.T) {
	t.Parallel()
	e := tour.NewWalkStoreEnv(t)
	group := filepath.Join(e.Spaces, "PROJ-1024-stack", "G2")
	testkit.MkStackRepo(t, filepath.Join(group, "api"), false)
	dir := filepath.Join(e.Walks, tour.WalkStacks, "G2")
	want := tour.WalkPlace{Changes: filepath.Join(dir, tour.WalkChangesFile), Code: filepath.Join(dir, tour.WalkCodeFolder), Tours: filepath.Join(dir, tour.WalkToursFolder), Space: e.Space}
	place, err := tour.WalkPlaceOf(e.Cfg, "proj-1024-stack-g2", group)
	if err != nil || place != want {
		t.Fatalf("walkPlaceOf = %+v %v, want %+v", place, err, want)
	}
	if err := place.Mkdir(place.Tours); err != nil {
		t.Fatal(err)
	}
	tour.WalkEntry(t, place.Tours, "g2-walk", "proj-1024-stack-g2", time.Date(2026, 10, 21, 9, 30, 0, 0, time.UTC))
	if got := tour.ListTours(e.Cfg); len(got) != 1 || got[0].ID != "g2-walk" {
		t.Errorf("the list: %+v", got)
	}
	if err := os.RemoveAll(e.Space); err != nil {
		t.Fatal(err)
	}
	if place, err := tour.WalkPlaceOf(e.Cfg, "proj-1024-stack-g2", group); err != nil || place.Space != "" {
		t.Errorf("the ticket's space gone: %+v %v", place, err)
	}
}
