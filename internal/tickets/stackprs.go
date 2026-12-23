//go:build darwin || linux

package tickets

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
)

const (
	stackPRsFirst  = "30" // PRs a branch's search reads
	stackGitAtOnce = 8    // repos whose facts git reads at once
)

// stackPRQuery searches GitHub for PRs, and reads GitHub's budget, read-only.
const stackPRQuery = `query($q: String!) {
  rateLimit { cost remaining resetAt }
  search(type: ISSUE, query: $q, first: ` + stackPRsFirst + `) { nodes { ... on PullRequest { url number title state isDraft headRefName baseRefName } } }
}`

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerStacks)
	serverpkg.WorkspaceRepoBaseHooks = append(serverpkg.WorkspaceRepoBaseHooks, stackRepoBases)
	github.StackPRsOf = func(s *serverpkg.Server) github.StackPRFinder { return stacksOf(s) }
}

func registerStacks(s *serverpkg.Server, mux *http.ServeMux) {
	mux.HandleFunc("GET /api/stacks", stacksOf(s).handleStacks)
}

// stackOps answers a server's stack routes, and keeps what the searches for its groups' PRs found.
type stackOps struct {
	s *serverpkg.Server

	mu   sync.Mutex
	p    *github.PROps               // the PR routes' runner, slots and timeout; nil where the server has none
	prs  *github.PRCache[stackFound] // the searches, by branch
	last map[string]stackFound       // what the last search that worked found, by branch
}

// stacksBySrv holds each server's stackOps.
var stacksBySrv serverpkg.PerServer // *server -> *stackOps

func stacksOf(s *serverpkg.Server) *stackOps {
	if v, ok := stacksBySrv.Load(s); ok {
		return v.(*stackOps)
	}
	v, _ := stacksBySrv.LoadOrStore(s, &stackOps{s: s, last: map[string]stackFound{}})
	return v.(*stackOps)
}

// searches is the cache of the searches for groups' PRs, made once the ticket routes, whose PR
// runner it shares, are there; nil where they are not.
func (st *stackOps) searches() *github.PRCache[stackFound] {
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.prs == nil {
		if o, ok := tickettool.TicketsBySrv.Load(st.s); ok {
			st.p = o.(*TicketOps).prs
			st.prs = github.NewPRCache(st.p, st.query, func(f stackFound) bool { return f.Error != "" }, func(_ string, err error) stackFound {
				return stackFound{Error: "gave up waiting for gh: " + err.Error()}
			})
		}
	}
	return st.prs
}

// stackFound is what a search found of the PRs of a branch, or why it could not search.
type stackFound struct {
	PRs   []stackPR
	Error string
}

// stackPR is a PR of yours a search found: its address, repo's name, number, title, state (OPEN,
// MERGED or CLOSED), whether it is a draft, and its base and head branches.
type stackPR struct {
	URL    string `json:"url"`
	Repo   string `json:"repo"`
	Number int    `json:"number"`
	Title  string `json:"title"`
	State  string `json:"state"`
	Draft  bool   `json:"draft"`
	Base   string `json:"base"`
	Head   string `json:"head"`
}

// stackRepo is a group's worktree as git has it: its branch, head commit, uncommitted changes,
// commits ahead of and behind its upstream, and its last commit's subject and time.
type stackRepo struct {
	Repo      string `json:"repo"`
	Path      string `json:"path"`
	Branch    string `json:"branch"`
	Head      string `json:"head"`
	Dirty     bool   `json:"dirty"`
	Ahead     int    `json:"ahead"`
	Behind    int    `json:"behind"`
	Upstream  bool   `json:"upstream"`
	Subject   string `json:"subject"`
	Committed string `json:"committed"`
	LocalBase string `json:"localBase,omitempty"` // the branch a break-up stacked it on (stackLocalBase)
}

// stackGroup is a group as GET /api/stacks answers it.
type stackGroup struct {
	ID       string          `json:"id"`
	Path     string          `json:"path"`
	Project  string          `json:"project"`
	Branch   string          `json:"branch"`  // its repos' branch; "" when they differ
	Name     string          `json:"name"`    // stackName
	KeyHint  string          `json:"keyHint"` // stackKeyHint
	Dirty    bool            `json:"dirty"`
	Repos    []stackRepo     `json:"repos"`
	PRs      []stackPR       `json:"prs"`
	On       string          `json:"on"`              // the group whose branch one of its PRs is based on; "" for none
	OnBranch string          `json:"onBranch"`        // the branch, not a default one, that PR or another is based on; "" for none
	OnMerged bool            `json:"onMerged"`        // its open PR is based on that group, or that branch, whose PRs all merged
	Check    *stackCheckView `json:"check,omitempty"` // the build check's results (stackcheck.go)
}

// stackAnswer is what GET /api/stacks answers.
type stackAnswer struct {
	Key           string       `json:"key"`
	Parent        string       `json:"parent"`
	ParentProject string       `json:"parentProject"`
	Root          string       `json:"root"`
	GitHub        bool         `json:"github"`
	Error         string       `json:"error"` // why a search for PRs failed
	Groups        []stackGroup `json:"groups"`
	CheckJob      string       `json:"checkJob,omitempty"` // the build check running for the stack
}

// handleStacks is GET /api/stacks?ws=: the stack of the ticket whose space, stack or group ws is, or
// is under; 404 for any other path, and for a ticket with no groups. A refusal is JSON, {"error"}, so
// that the page tells "no stack" from a server without the route.
func (st *stackOps) handleStacks(w http.ResponseWriter, r *http.Request) {
	ws := r.URL.Query().Get("ws")
	if !filepath.IsAbs(ws) || len(ws) > github.ReviewMaxPath || textx.HasControlChar(ws) {
		httpx.WriteJSONCode(w, http.StatusBadRequest, map[string]string{"error": "ws must be a workspace's absolute path"})
		return
	}
	spaces := st.s.Cfg.EffectiveSpacesDir()
	key, ok := stackKeyOf(spaces, ws)
	if !ok {
		httpx.WriteJSONCode(w, http.StatusNotFound, map[string]string{"error": fmt.Sprintf("%s is no ticket's space with a stack", ws)})
		return
	}
	httpx.WriteJSON(w, st.answer(r.Context(), spaces, key))
}

// stackKeyOf is the key of the ticket whose space, stack or stack group path is, or is under
// (StackTicketPath), while it has a stack of at least one group.
func stackKeyOf(spaces, path string) (string, bool) {
	if !filepath.IsAbs(spaces) || !filepath.IsAbs(path) {
		return "", false
	}
	rel, err := filepath.Rel(filepath.Clean(spaces), filepath.Clean(ledger.StackTicketPath(spaces, path)))
	if err != nil || !filepath.IsLocal(rel) {
		return "", false
	}
	key, _, _ := strings.Cut(rel, string(filepath.Separator))
	if !ledger.StackKeyName(key) || !ledger.StackIsDir(filepath.Join(spaces, key)) {
		return "", false
	}
	return key, len(ledger.StackGroups(spaces, key)) > 0
}

// answer reads key's stack: each group's local facts, and, while GitHub is on, its PRs.
func (st *stackOps) answer(ctx context.Context, spaces, key string) stackAnswer {
	spaces = filepath.Clean(spaces)
	dirs := ledger.StackGroups(spaces, key)
	out := stackAnswer{Key: key, Parent: filepath.Join(spaces, key), Root: filepath.Join(spaces, key+ledger.StackSuffix), Groups: make([]stackGroup, len(dirs))}
	ids := st.projectIDs()
	out.ParentProject = ids[out.Parent]
	for i, d := range dirs {
		out.Groups[i] = stackGroup{ID: d.Group, Path: d.Path, Project: ids[d.Path], Repos: make([]stackRepo, len(d.Repos)), PRs: []stackPR{}}
	}
	sem := make(chan struct{}, stackGitAtOnce)
	var wg sync.WaitGroup
	for i, d := range dirs {
		for j, name := range d.Repos {
			wg.Go(func() {
				sem <- struct{}{}
				defer func() { <-sem }()
				out.Groups[i].Repos[j] = stackRepoFacts(ctx, name, filepath.Join(d.Path, name))
			})
		}
	}
	wg.Wait()
	var branches []string
	for i := range out.Groups {
		g := &out.Groups[i]
		g.Branch = sharedBranch(g.Repos)
		g.Name, g.KeyHint = stackName(key, g.ID, g.Branch), stackKeyHint(key, g.Branch)
		for _, r := range g.Repos {
			g.Dirty = g.Dirty || r.Dirty
			if r.Branch != "" && !slices.Contains(branches, r.Branch) {
				branches = append(branches, r.Branch)
			}
		}
	}
	stackChecksOf(st.s).fill(&out)
	c := st.searches()
	out.GitHub = c != nil && st.s.Cfg.GithubOn()
	if !out.GitHub {
		chainLocal(out.Groups)
		return out
	}
	found := make([]stackFound, len(branches))
	for i, b := range branches {
		wg.Go(func() { found[i] = st.search(ctx, c, b) })
	}
	wg.Wait()
	var prs []stackPR
	for _, f := range found {
		out.Error = cmp.Or(out.Error, f.Error)
		prs = append(prs, f.PRs...)
	}
	for i := range out.Groups {
		out.Groups[i].PRs = groupPRs(out.Groups[i].Repos, prs)
	}
	strays := strayBases(out.Groups)
	byBranch := make([]stackFound, len(strays))
	for i, b := range strays {
		wg.Go(func() { byBranch[i] = st.search(ctx, c, b) })
	}
	wg.Wait()
	elsewhere := map[string][]stackPR{}
	for i, b := range strays {
		out.Error = cmp.Or(out.Error, byBranch[i].Error)
		elsewhere[b] = byBranch[i].PRs
	}
	chainGroups(out.Groups, elsewhere)
	chainLocal(out.Groups)
	return out
}

// strayBases are the branches the groups' open PRs are based on that no group has and that are no
// default base: a group split off from the stack, or a branch made outside it; each once.
func strayBases(groups []stackGroup) []string {
	var out []string
	for _, g := range groups {
		for _, pr := range g.PRs {
			if pr.State == "OPEN" && stackChainBase(pr.Base) && stackOwner(groups, -1, pr.Base) < 0 && !slices.Contains(out, pr.Base) {
				out = append(out, pr.Base)
			}
		}
	}
	return out
}

// stackChainBase reports whether a PR based on branch is stacked on another branch: one that is no
// default base (DefaultBases).
func stackChainBase(branch string) bool {
	return branch != "" && !slices.Contains(git.DefaultBases, branch) && !slices.Contains(git.DefaultBases, "origin/"+branch)
}

// stackOwner is the index of the first group but self with a repo on branch; -1 for none.
func stackOwner(groups []stackGroup, self int, branch string) int {
	for j, g := range groups {
		if j != self && slices.ContainsFunc(g.Repos, func(r stackRepo) bool { return r.Branch == branch }) {
			return j
		}
	}
	return -1
}

// projectIDs are the ids of the server's projects, by their path.
func (st *stackOps) projectIDs() map[string]string {
	st.s.Mu.Lock()
	defer st.s.Mu.Unlock()
	out := map[string]string{}
	for id, p := range st.s.Projects {
		out[filepath.Clean(p.Cfg.Path)] = id
	}
	return out
}

// search is what a search found of branch's PRs, one a git branch name may be only: a branch git
// takes for an option, or that a search would read as more than a branch, is searched for never.
func (st *stackOps) search(ctx context.Context, c *github.PRCache[stackFound], branch string) stackFound {
	if !git.AskspaceBranchRe.MatchString(branch) {
		return stackFound{}
	}
	return c.Get(ctx, branch, false)
}

// query searches GitHub for the PRs of yours whose head is branch, in a PR slot, unless GitHub's
// budget is low, and keeps what it found as the last search that worked.
func (st *stackOps) query(branch string) stackFound {
	p := st.p
	p.Slots <- struct{}{}
	defer func() { <-p.Slots }()
	if rate, low := p.Budget(p.Now()); low {
		return stackFound{Error: github.BudgetWords(rate)}
	}
	ctx, cancel := context.WithTimeout(context.Background(), p.Timeout)
	defer cancel()
	stdout, stderr, err := p.Run(ctx, stackSearchArgs(branch))
	res, parseErr := httpx.DecodeLoose[stackSearchResponse](bytes.TrimSpace(stdout))
	switch {
	case ctx.Err() != nil:
		return stackFound{Error: fmt.Sprintf("gh timed out after %s", p.Timeout)}
	case parseErr == nil && res.Data != nil && res.Data.Search != nil:
		if r := res.Data.RateLimit; r != nil && r.Cost != nil {
			p.NoteRate(github.InboxRate{Cost: *r.Cost, Remaining: r.Remaining, ResetAt: r.ResetAt})
		}
		out := stackFound{PRs: []stackPR{}}
		for _, n := range res.Data.Search.Nodes {
			if n == nil || !keys.ValidPRURL(n.URL) || n.HeadRefName != branch {
				continue
			}
			_, _, repo, number := keys.PRParts(n.URL)
			out.PRs = append(out.PRs, stackPR{URL: n.URL, Repo: repo, Number: number, Title: n.Title, State: n.State, Draft: n.IsDraft,
				Base: n.BaseRefName, Head: n.HeadRefName})
		}
		slices.SortFunc(out.PRs, func(a, b stackPR) int { return github.ComparePRs(a.URL, b.URL) })
		st.mu.Lock()
		st.last[branch] = out
		st.mu.Unlock()
		return out
	}
	gqlErr := github.ErrNoGHAnswer
	if parseErr == nil && len(res.Errors) > 0 && res.Errors[0].Message != "" {
		gqlErr = errors.New(res.Errors[0].Message)
	}
	return stackFound{Error: github.GHFailure(github.InboxHost, gqlErr, stderr, err)}
}

// kept is what the last search that worked found of branch's PRs, however long ago, asking GitHub
// nothing; false when none did.
func (st *stackOps) kept(branch string) (stackFound, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	f, ok := st.last[branch]
	return f, ok
}

// stackSearchArgs is the gh call searching GitHub for the PRs of yours whose head is branch, in any
// state; the search goes as a typed field, never into the query.
func stackSearchArgs(branch string) []string {
	return []string{"gh", "api", "graphql", "-f", "query=" + stackPRQuery, "-f", "q=is:pr author:@me head:" + branch + " sort:updated-desc"}
}

// stackSearchResponse is what gh api graphql prints for stackPRQuery.
type stackSearchResponse struct {
	Data *struct {
		RateLimit *struct {
			Cost      *int   `json:"cost"`
			Remaining int    `json:"remaining"`
			ResetAt   string `json:"resetAt"`
		} `json:"rateLimit"`
		Search *struct {
			Nodes []*struct {
				URL         string `json:"url"`
				Title       string `json:"title"`
				State       string `json:"state"`
				IsDraft     bool   `json:"isDraft"`
				HeadRefName string `json:"headRefName"`
				BaseRefName string `json:"baseRefName"`
			} `json:"nodes"`
		} `json:"search"`
	} `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

// groupPRs are the PRs of a group, of those found: each whose head is the branch of one of its repos,
// in that repo where the group has one of its name.
func groupPRs(repos []stackRepo, found []stackPR) []stackPR {
	out := []stackPR{}
	for _, pr := range found {
		i := slices.IndexFunc(repos, func(r stackRepo) bool { return strings.EqualFold(r.Repo, pr.Repo) })
		mine := slices.ContainsFunc(repos, func(r stackRepo) bool { return r.Branch == pr.Head })
		if mine && (i < 0 || repos[i].Branch == pr.Head) && !slices.ContainsFunc(out, func(x stackPR) bool { return x.URL == pr.URL }) {
			out = append(out, pr)
		}
	}
	return out
}

// chainGroups sets on, onBranch and onMerged of each group: on is the first group whose branch is the
// base of one of its open PRs, else of any of its PRs, and onBranch that branch; without one, onBranch
// is the first base of its open PRs, else of any, that no group has and is no default base. onMerged
// says that PR is open and the PRs of its base, the group's or, for a branch no group has, those
// elsewhere names by branch, are, but those closed unmerged, some and all merged.
func chainGroups(groups []stackGroup, elsewhere map[string][]stackPR) {
	for i := range groups {
		g := &groups[i]
		for _, open := range []bool{true, false} {
			for _, pr := range g.PRs {
				if g.On != "" || open && pr.State != "OPEN" {
					continue
				}
				if j := stackOwner(groups, i, pr.Base); j >= 0 {
					g.On, g.OnBranch, g.OnMerged = groups[j].ID, pr.Base, open && allMerged(groups[j].PRs)
				}
			}
		}
		for _, open := range []bool{true, false} {
			for _, pr := range g.PRs {
				if g.OnBranch != "" || open && pr.State != "OPEN" || !stackChainBase(pr.Base) || stackOwner(groups, -1, pr.Base) >= 0 {
					continue
				}
				g.OnBranch, g.OnMerged = pr.Base, open && allMerged(elsewhere[pr.Base])
			}
		}
	}
}

// chainLocal sets on and onBranch of each group with no PR from the branch a break-up stacked one of
// its repos on (stackLocalBase), while a group has that branch: a stack made locally chains before
// its PRs are open, and a PR's base, once there, wins.
func chainLocal(groups []stackGroup) {
	for i := range groups {
		g := &groups[i]
		if g.On != "" || len(g.PRs) > 0 {
			continue
		}
		for _, r := range g.Repos {
			if j := stackOwner(groups, i, r.LocalBase); r.LocalBase != "" && j >= 0 {
				g.On, g.OnBranch = groups[j].ID, r.LocalBase
				break
			}
		}
	}
}

// allMerged reports whether prs, but those closed unmerged, are some, and all merged.
func allMerged(prs []stackPR) bool {
	n := 0
	for _, pr := range prs {
		switch pr.State {
		case "MERGED":
			n++
		case "CLOSED":
		default:
			return false
		}
	}
	return n > 0
}

// sharedBranch is the branch of all of repos, "" when they differ or have none.
func sharedBranch(repos []stackRepo) string {
	if len(repos) == 0 {
		return ""
	}
	for _, r := range repos[1:] {
		if r.Branch != repos[0].Branch {
			return ""
		}
	}
	return repos[0].Branch
}

// stackRepoFacts reads a group's worktree with git, read-only: its branch, upstream and changes from
// git status, its last commit from git log. What git cannot tell stays empty.
func stackRepoFacts(ctx context.Context, name, dir string) stackRepo {
	r := stackRepo{Repo: name, Path: dir}
	ctx, cancel := context.WithTimeout(ctx, git.GitToolTimeout)
	defer cancel()
	if out, err := git.GitTool(ctx, dir, nil, "status", "--porcelain=v2", "--branch", "-z"); err == nil {
		for line := range strings.SplitSeq(string(out), "\x00") {
			switch {
			case strings.HasPrefix(line, "# branch.head "):
				if b := strings.TrimPrefix(line, "# branch.head "); b != "(detached)" {
					r.Branch = b
				}
			case strings.HasPrefix(line, "# branch.upstream "):
				r.Upstream = true
			case strings.HasPrefix(line, "# branch.ab "):
				f := strings.Fields(strings.TrimPrefix(line, "# branch.ab "))
				if len(f) == 2 {
					r.Ahead, _ = strconv.Atoi(strings.TrimPrefix(f[0], "+"))
					r.Behind, _ = strconv.Atoi(strings.TrimPrefix(f[1], "-"))
				}
			case line != "" && !strings.HasPrefix(line, "#") && len(line) > 1 && line[1] == ' ' && strings.ContainsRune("12u?", rune(line[0])):
				r.Dirty = true
			}
		}
	}
	r.LocalBase = stackLocalBase(dir, r.Branch)
	if out, err := git.GitTool(ctx, dir, nil, "log", "-1", "--format=%h%x00%s%x00%cI"); err == nil {
		if f := strings.SplitN(strings.TrimRight(string(out), "\n"), "\x00", 3); len(f) == 3 {
			r.Head, r.Subject = f[0], f[1]
			if t, err := time.Parse(time.RFC3339, f[2]); err == nil {
				r.Committed = timex.RFC3339(t)
			}
		}
	}
	return r
}

// stackRepoBases are the bases of the repos of the stack group at root (WorkspaceRepoBaseHooks): a
// repo whose open PR, as the last search kept it, is based on a branch other than a default base is
// compared with origin/<that branch>; one with no PR that a break-up stacked on another piece's branch
// (stackLocalBase) with that branch; nil for any other root. While GitHub is on it starts a search for
// each branch whose search is not current, for the next request, and waits for none.
func stackRepoBases(s *serverpkg.Server, root string) map[string]serverpkg.NamedBase {
	sr, ok := ledger.StackOf(s.Cfg.EffectiveSpacesDir(), root)
	if !ok || sr.Path != filepath.Clean(root) {
		return nil
	}
	var st *stackOps
	var c *github.PRCache[stackFound]
	if s.Cfg.GithubOn() {
		st = stacksOf(s)
		c = st.searches()
	}
	out := map[string]serverpkg.NamedBase{}
	for _, name := range ledger.StackRepos(sr.Path) {
		dir := filepath.Join(sr.Path, name)
		branch := serverpkg.GitBranch(dir)
		if !git.AskspaceBranchRe.MatchString(branch) {
			continue
		}
		hasPR := false
		if c != nil {
			go c.Get(context.Background(), branch, false)
			f, _ := st.kept(branch)
			for _, pr := range f.PRs {
				if !strings.EqualFold(pr.Repo, name) {
					continue
				}
				hasPR = true
				if base := "origin/" + pr.Base; pr.State == "OPEN" && pr.Base != "" && !slices.Contains(git.DefaultBases, base) {
					out[name] = serverpkg.NamedBase{Base: base, Label: base}
					break
				}
			}
		}
		if _, named := out[name]; !named && !hasPR {
			if base := stackLocalBase(dir, branch); base != "" {
				out[name] = serverpkg.NamedBase{Base: base, Label: base}
			}
		}
	}
	return out
}

// stackLocalBase is the branch a break-up (stackbreakup.go) started branch on, as git config
// branch.<branch>.workbench-base records it, while the repo still has it; "" for none.
func stackLocalBase(dir, branch string) string {
	if !git.AskspaceBranchRe.MatchString(branch) {
		return ""
	}
	out, err := git.GitOutput(dir, "config", "--get", "branch."+branch+"."+breakupBaseConfig)
	base := strings.TrimSpace(string(out))
	if err != nil || !git.AskspaceBranchRe.MatchString(base) {
		return ""
	}
	if _, err := git.GitOutput(dir, "rev-parse", "--verify", "--quiet", "refs/heads/"+base); err != nil {
		return ""
	}
	return base
}

// stackGroupBranches are the branches of the worktrees of a stack group, each once, sorted.
func stackGroupBranches(dir string) []string {
	var out []string
	for _, name := range ledger.StackRepos(dir) {
		if b := serverpkg.GitBranch(filepath.Join(dir, name)); b != "" && !slices.Contains(out, b) {
			out = append(out, b)
		}
	}
	slices.Sort(out)
	return out
}

// KeptStackPRs are the open and merged PRs the last searches that worked found of branches, as the
// PR routes' searches name them, asking GitHub nothing.
func (st *stackOps) KeptStackPRs(branches []string) []github.PRFoundPR {
	var out []github.PRFoundPR
	for _, b := range branches {
		f, _ := st.kept(b)
		for _, pr := range f.PRs {
			if pr.State != "CLOSED" {
				out = append(out, github.PRFoundPR{URL: pr.URL, Title: pr.Title, Head: pr.Head, Base: pr.Base})
			}
		}
	}
	return out
}

// FindStackPRs searches GitHub again for the PRs of branches, unless what was kept is good still,
// and says why one search could not.
func (st *stackOps) FindStackPRs(ctx context.Context, branches []string) string {
	c := st.searches()
	if c == nil {
		return ""
	}
	errs := make([]string, len(branches))
	var wg sync.WaitGroup
	for i, b := range branches {
		wg.Go(func() { errs[i] = st.search(ctx, c, b).Error })
	}
	wg.Wait()
	return cmp.Or(errs...)
}
