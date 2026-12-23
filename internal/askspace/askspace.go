//go:build darwin || linux

package askspace

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/activity"
	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	gitpkg "github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	spacespkg "github.com/svadlamudi/workbench/internal/spaces"
	"github.com/svadlamudi/workbench/internal/terminal"
	"github.com/svadlamudi/workbench/internal/textx"
	"github.com/svadlamudi/workbench/internal/tickettool"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/writes"
)

// The ask space routes make workspaces to ask questions in, beside the ticket and task spaces of
// spaces_dir, each a folder of detached worktrees of the user's main clones (<clones_dir>/<repo>,
// the clones the ticket routes know):
//   - a PR space, <spaces_dir>/pr-<repo>-<n>/<repo>, at the head of pull request n of the repo,
//     fetched into the clone as refs/workbench/pr/<n>, a ref no fetch of origin's branches touches
//     or prunes. Its changes are compared with its fork, the commit where the head left the PR's
//     base (origin/<base>, or once merged the merge commit's first parent), found as it is opened
//     and kept in its marker, so that the Changes view, a review tab and a walkthrough show the
//     PR's diff while origin/<base> moves on, the PR merged into it too;
//   - the main space, <spaces_dir>/main/<repo>, at each chosen clone's freshly fetched origin/main
//     (the branch origin's HEAD names), to ask how the code works now;
//   - a review space, <spaces_dir>/review-<key>/<repo>-<n>, a worktree per pull request of a ticket,
//     each fetched and compared with its own fork as a PR space's is (reviewspace.go).
//
// Opening one again brings it up to date: a PR space to the PR's latest head, the main space's
// worktrees to the new origin/main, each worktree only while that loses nothing (clean, detached,
// with no commits of its own); one that would lose something stays as it is, and the answer says
// so. Discovery makes the folder a workspace; the page opens it beside its agent, which reads it as
// it reads any workspace, with read-only tools. .workbench-askspace.json at a space's root says
// what it is; a folder without it is none, and the routes leave it alone.
//   - GET /api/askspaces/pr?url= looks a pull request up for the page's confirm dialog: its repo,
//     title, state and base, the clone and the space it gets, and whether that exists already.
//   - POST /api/askspaces {kind: "pr", url}, {kind: "main", repos} or {kind: "review", key, urls}
//     makes or refreshes a space.
//   - GET /api/askspaces lists the ask spaces Workbench has as workspaces.
//   - GET /api/askspaces/repos names the main clones a main space may hold.
//   - POST /api/askspaces/remove {path, force} cleans a space up: git worktree remove of each of
//     its worktrees, then its folder; refused while one has uncommitted changes or commits no ref
//     holds, or the folder holds anything else, unless forced.
//   - POST /api/askspaces/cleanup {paths, dryRun} is the review board's Clean up of review and PR
//     spaces (askspacecleanup.go): their idle terminals and what else they leave end, then each is
//     removed as /remove removes it, never forced.
//
// gh runs only to read a pull request (gh pr view), so a PR space and a review space take GitHub on
// (503 while it is off), and git, through the user's login shell as the ticket routes run it and with
// its hooks off, only fetches into a clone and adds, moves and removes the worktrees of a space and
// its PRs' refs. Nothing outside <spaces_dir>/pr-*/, <spaces_dir>/review-*/ and <spaces_dir>/main/ is
// written but the fetched refs and the worktrees' records in the clones, and the journal's line. Without clones_dir there are no main
// clones, so no space to make.

const (
	askspaceRemote    = "origin"
	askspaceMainRef   = "main"              // the branch a main space follows when origin's HEAD names none
	askspacePRRefs    = "refs/workbench/pr" // a clone's PR heads, <askspacePRRefs>/<n>: refs no fetch of origin's branches updates or prunes
	maxAskspaceRepos  = 20
	askspaceGHTimeout = 30 * time.Second
)

// The marker and the PR refs of the spaces made before the rename to Workbench, which are read,
// protected and cleaned up as AskspaceMarker and askspacePRRefs are.
const (
	legacyNameAskspacePRRefs = "refs/codebrowse/pr"
)

// askspaceMarkers are the names a space's marker may have, its own and the one of before the rename.
var askspaceMarkers = []string{spacespkg.AskspaceMarker, spacespkg.LegacyNameAskspaceMarker}

// askspaceLeftovers are what the space's own sessions and the Finder leave in its folder: Claude
// Code's .claude (the settings it was allowed there, its scheduled tasks' lock) and .DS_Store. They
// go with the folder, unforced, as they mean nothing once it is gone.
var askspaceLeftovers = []string{".claude", ".DS_Store"}

// What became of a worktree a space asked for.
const (
	AskspaceAdded   = "created" // added to the space
	AskspaceMoved   = "updated" // moved to the new head
	askspaceCurrent = "current" // at the head already
	askspaceKept    = "kept"    // left as it is, its note saying why
	askspaceFailed  = "failed"  // neither added nor brought up to date, its note saying why
)

// The journal's lines of an ask space (journal.go's format): kind askspace, to one of these.
const (
	askspaceJournalKind = "askspace"
	askspaceCreated     = "created"
	askspaceRefreshed   = "refreshed"
	askspaceRemoved     = "removed"
)

var (
	// askspaceOidRe is a commit's id as gh and git print it, SHA-1 or SHA-256.
	askspaceOidRe = regexp.MustCompile(`^[0-9a-f]{40}(?:[0-9a-f]{24})?$`)
	// askspaceStates are the states gh gives a pull request.
	askspaceStates = []string{"OPEN", "CLOSED", gitpkg.AskspaceMerged}
	// errAskspaceTimeout is a program cut off at its time limit.
	errAskspaceTimeout = errors.New("timed out")
)

func init() {
	serverpkg.RouteRegistrars = append(serverpkg.RouteRegistrars, registerAskspaces)
	serverpkg.WorkspaceBaseHooks = append(serverpkg.WorkspaceBaseHooks, askspaceBase)
}

// registerAskspaces adds the ask space routes where terminals are allowed: they run gh and git
// through the login shell, as the ticket routes do.
func registerAskspaces(s *serverpkg.Server, mux *http.ServeMux) {
	if !s.TerminalsAllowed() {
		return
	}
	a := NewAskspaces(s)
	askspacesBySrv.Store(s, a)
	a.jobs = activity.JobsOf(s)
	a.jobs.Kind(openJobName, a.openKind())
	mux.HandleFunc("GET /api/askspaces/pr", a.Handle(a.handleLookup))
	mux.HandleFunc("POST /api/askspaces", a.Handle(a.handleOpen))
	mux.HandleFunc("GET /api/askspaces", a.Handle(a.handleList))
	mux.HandleFunc("GET /api/askspaces/repos", a.Handle(a.handleRepos))
	mux.HandleFunc("POST /api/askspaces/remove", a.Handle(a.handleRemove))
	mux.HandleFunc("POST /api/askspaces/cleanup", a.Handle(a.handleCleanup))
	mux.HandleFunc("POST /api/workspaces/cleanup", a.Handle(a.handleWorkspaceCleanup))
	mux.HandleFunc("POST /api/askspaces/review/run", a.Handle(a.handleRunReviewer))
	mux.HandleFunc("POST /api/askspaces/watch", a.Handle(a.handleWatch))
	mux.HandleFunc("GET /api/askspaces/watch", a.Handle(a.handleWatchList))
	newReviewAdds(a).register(mux)
	if every := s.Cfg.EffectiveWatchPRFeedback(); every > 0 {
		stop := make(chan struct{})
		go a.watchLoop(every, stop)
		s.OnStop(func(time.Time) { close(stop) })
	}
}

// Askspaces makes, refreshes and removes a server's ask spaces.
type Askspaces struct {
	S   *serverpkg.Server `json:"-"`
	now func() time.Time

	mu    sync.Mutex
	busy  map[string]bool // the folder names of the spaces being made, refreshed or removed
	watch *spaceWatcher   // the review space watcher (watch.go), made on first use
	jobs  *activity.Jobs  // the server's job runner: a dialog's open runs on it (openjob.go)
}

func NewAskspaces(s *serverpkg.Server) *Askspaces {
	return &Askspaces{S: s, now: time.Now, busy: map[string]bool{}}
}

// Handle refuses cross-origin requests itself too, as the ticket routes do: the routes fetch into
// the user's clones and remove worktrees.
func (a *Askspaces) Handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := terminal.TermCrossOrigin.Check(r); err != nil {
			askspaceFail(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// Ops is the server's ticket routes, whose clones directory, login shell and environment the ask
// spaces use; nil without them.
func (a *Askspaces) Ops() *tickettool.TicketTool { return tickettool.TicketToolOf(a.S) }

func (a *Askspaces) Claim(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.busy[name] {
		return false
	}
	a.busy[name] = true
	return true
}

func (a *Askspaces) Release(name string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.busy, name)
}

// ---- what a space is ----

// AskspaceResult is what became of a worktree a space asked for, as POST /api/askspaces answers.
type AskspaceResult struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Head    string `json:"head,omitempty"` // the commit it is at now
	Outcome string `json:"outcome"`        // created, updated, current, kept or failed
	Note    string `json:"note,omitempty"` // why it was kept or failed
}

// askspaceAnswer is what POST /api/askspaces answers: the space, whether the request made it, and
// what became of each worktree asked for.
type askspaceAnswer struct {
	spacespkg.AskspaceMark
	Path    string           `json:"path"`
	Project string           `json:"project"` // the workspace's project, once discovery found it
	New     bool             `json:"new"`
	Results []AskspaceResult `json:"results"`
}

// AskspaceListed is a space as GET /api/askspaces lists it.
type AskspaceListed struct {
	spacespkg.AskspaceMark
	Path    string `json:"path"`
	Project string `json:"project"`
}

// askspaceBase is the base of the PR space at root (WorkspaceBaseHooks): its fork, labelled with
// the PR's base, origin/<base>. Only a PR space's marker names one, never a file a repo commits:
// "" for any other root, and for a space whose fork git found none of.
func askspaceBase(s *serverpkg.Server, root string) (string, string) {
	if m, ok := spacespkg.AskspaceRoot(s.Cfg.EffectiveSpacesDir(), root); ok && m.Kind == spacespkg.AskspaceKindPR && askspaceOidRe.MatchString(m.Fork) {
		return m.Fork, m.Base
	}
	return "", ""
}

// askspaceWriteMark writes a space's marker whole, in place of a marker of before the rename too.
func askspaceWriteMark(root string, m spacespkg.AskspaceMark) error {
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	if err := fsx.WriteFileAtomic(filepath.Join(root, spacespkg.AskspaceMarker), append(data, '\n')); err != nil {
		return err
	}
	if err := os.Remove(filepath.Join(root, spacespkg.LegacyNameAskspaceMarker)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// ---- names ----

// askspaceBranch reports whether name is a branch name git takes that is safe as its argument: no
// leading dash, dot or slash, no "..", no empty part, no part starting with a dot or ending in
// .lock, no trailing dot.
func askspaceBranch(name string) bool {
	if !gitpkg.AskspaceBranchRe.MatchString(name) || strings.Contains(name, "..") || strings.HasSuffix(name, ".") {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

// ---- programs ----

// runLogin runs argv through the user's login shell as the ticket routes run programs, with their
// environment, in which git and gh never prompt; it answers the program's stdout and stderr.
func (a *Askspaces) runLogin(ctx context.Context, timeout time.Duration, argv ...string) ([]byte, []byte, error) {
	o := a.Ops()
	if o == nil {
		return nil, nil, errors.New("gh and git run with the ticket routes, which this server lacks")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := o.Command(ctx, argv...)
	cmd.Env = append(slices.Clone(cmd.Env), "GIT_TERMINAL_PROMPT=0", "GH_PROMPT_DISABLED=1")
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		err = fmt.Errorf("%s %w after %s", argv[0], errAskspaceTimeout, timeout)
	}
	return stdout.Bytes(), stderr.Bytes(), err
}

// Git runs a git command that changes something in dir through the login shell: a fetch, a
// worktree's add, checkout or removal, a ref's removal. Its hooks are off (GitNoHooks): a checkout
// of the PR's tree must not run a hook the clone has, nor one the PR commits. Its error is git's
// last line on stderr, or its time limit.
func (a *Askspaces) Git(ctx context.Context, dir string, args ...string) error {
	_, stderr, err := a.runLogin(ctx, AskspaceGitTimeout, append([]string{"git", "-c", gitpkg.GitNoHooks, "-C", dir}, args...)...)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, errAskspaceTimeout):
		return err
	}
	return errors.New(askspaceLastLine(string(stderr), err))
}

// askspaceLastLine is the last line a failed program wrote on stderr, where git puts its error after
// its progress, else what err says.
func askspaceLastLine(stderr string, err error) string {
	lines := strings.Split(strings.TrimSpace(stderr), "\n")
	return textx.TextSnippet(cmp.Or(strings.TrimSpace(lines[len(lines)-1]), err.Error()))
}

// askspaceGHPR is what gh pr view answers of a pull request.
type askspaceGHPR struct {
	Number      int    `json:"number"`
	Title       string `json:"title"`
	State       string `json:"state"`
	BaseRefName string `json:"baseRefName"`
	HeadRefOid  string `json:"headRefOid"`
	Author      *struct {
		Login string `json:"login"`
		Name  string `json:"name"`
	} `json:"author"` // gh's author: the GitHub login, and the name on the profile, "" for none
	MergeCommit *struct {
		Oid string `json:"oid"`
	} `json:"mergeCommit"` // a merged PR's: the merge commit, the squash or the last commit rebased onto the base
}

// mergedBy is the commit a merged pull request went into its base with, whose first parent is the
// base as it was then; "" for one not merged, and for one whose merge commit is its head (pushed
// onto the base as it was), which tells nothing of the base.
func (pr askspaceGHPR) mergedBy() string {
	if pr.State != gitpkg.AskspaceMerged || pr.MergeCommit == nil || !askspaceOidRe.MatchString(pr.MergeCommit.Oid) || pr.MergeCommit.Oid == pr.HeadRefOid {
		return ""
	}
	return pr.MergeCommit.Oid
}

// viewPR reads a pull request with gh pr view, which only reads: its number, title, state, base
// branch, head, author and merge commit. A base branch git could not take as an argument is refused.
func (a *Askspaces) viewPR(ctx context.Context, t spacespkg.AskspaceTarget) (askspaceGHPR, error) {
	stdout, stderr, err := a.runLogin(ctx, askspaceGHTimeout, "gh", "pr", "view", t.URL, "--json", "number,title,state,baseRefName,headRefOid,author,mergeCommit")
	if errors.Is(err, errAskspaceTimeout) {
		return askspaceGHPR{}, fmt.Errorf("gh cannot read %s: %w", t.Ref(), err)
	}
	var pr askspaceGHPR
	if jerr := json.Unmarshal(bytes.TrimSpace(stdout), &pr); jerr != nil || pr.Number == 0 {
		if err == nil {
			err = github.ErrNoGHAnswer
		}
		return askspaceGHPR{}, fmt.Errorf("gh cannot read %s: %s", t.Ref(), github.GHFailure(t.Host, github.ErrNoGHAnswer, stderr, err))
	}
	switch {
	case pr.Number != t.Number:
		return askspaceGHPR{}, fmt.Errorf("gh answered pull request %d for %s", pr.Number, t.Ref())
	case !askspaceBranch(pr.BaseRefName):
		return askspaceGHPR{}, fmt.Errorf("%s's base branch %q is no branch name Workbench fetches", t.Ref(), pr.BaseRefName)
	case !askspaceOidRe.MatchString(pr.HeadRefOid):
		return askspaceGHPR{}, fmt.Errorf("gh gave %s no head commit", t.Ref())
	}
	if !slices.Contains(askspaceStates, pr.State) {
		pr.State = ""
	}
	pr.Title = github.AskspaceLine(pr.Title, github.MaxAskspaceTitle)
	if pr.Author != nil {
		pr.Author.Login, pr.Author.Name = github.AskspaceLine(pr.Author.Login, github.MaxAskspaceTitle), github.AskspaceLine(pr.Author.Name, github.MaxAskspaceTitle)
	}
	return pr, nil
}

// ---- clones ----

// clones are the main clones the ticket routes know, as Create Workspace offers them.
func (a *Askspaces) clones() []string {
	if o := a.Ops(); o != nil {
		return o.MainClones()
	}
	return []string{}
}

// cloneFor finds the user's clone of a pull request's repo: the main clone named as the repo, in any
// letter case, whose origin is that repo. 404 without one, 409 for one whose origin is another repo,
// so that a PR is never fetched from where it is not.
func (a *Askspaces) cloneFor(ctx context.Context, t spacespkg.AskspaceTarget) (string, int, error) {
	src, clones := tickettool.ClonesFolder(a.S), a.clones()
	i := slices.IndexFunc(clones, func(c string) bool { return strings.EqualFold(c, t.Repo) })
	switch {
	case i < 0 && src == "":
		return "", http.StatusNotFound, fmt.Errorf("no clone of %s: %w", t.Repo, ErrNoClones)
	case i < 0:
		return "", http.StatusNotFound, fmt.Errorf("no clone of %s under %s: clone it there first", t.Repo, fsx.TildePath(src))
	}
	clone := filepath.Join(src, clones[i])
	origin, err := tickettool.GitRead(ctx, clone, "config", "--get", "remote."+askspaceRemote+".url")
	if err != nil || origin == "" {
		return "", http.StatusConflict, fmt.Errorf("%s has no %s remote to fetch %s from", fsx.TildePath(clone), askspaceRemote, t.Ref())
	}
	switch got, err := keys.RepoSlug(origin); {
	case err != nil:
		return "", http.StatusConflict, fmt.Errorf("the %s of %s is no GitHub repo, so it has no %s", askspaceRemote, fsx.TildePath(clone), t.Ref())
	case !strings.EqualFold(got, t.Slug()):
		return "", http.StatusConflict, fmt.Errorf("the %s of %s is %s, not %s", askspaceRemote, fsx.TildePath(clone), got, t.Slug())
	}
	return clone, 0, nil
}

// fetch fetches refspecs of origin into clone.
func (a *Askspaces) fetch(ctx context.Context, clone string, specs ...string) error {
	if err := a.Git(ctx, clone, append([]string{"fetch", "--quiet", "--no-tags", askspaceRemote}, specs...)...); err != nil {
		return fmt.Errorf("cannot fetch into %s: %w", fsx.TildePath(clone), err)
	}
	return nil
}

// askspaceBranchSpec is the refspec fetching branch of origin as refs/remotes/origin/<branch>.
func askspaceBranchSpec(branch string) string {
	return "+refs/heads/" + branch + ":refs/remotes/" + askspaceRemote + "/" + branch
}

// AskspacePRRef is the ref a clone holds pull request n's head at, refs/workbench/pr/<n>.
func AskspacePRRef(n int) string { return askspacePRRefs + "/" + strconv.Itoa(n) }

// fetchPR fetches a pull request's head into clone as its ref (AskspacePRRef), with what its fork is
// found from: its base branch, as refs/remotes/origin/<base>, or once merged its merge commit, by
// its id, as the base branch may be gone. It answers the head and the fork, the commit where the
// head left the base (the merge commit's first parent then), which the PR's changes are compared
// with; "" when git finds none, as for unrelated histories.
func (a *Askspaces) fetchPR(ctx context.Context, clone string, n int, pr askspaceGHPR) (head, fork string, err error) {
	pull := AskspacePRRef(n)
	spec := "+refs/pull/" + strconv.Itoa(n) + "/head:" + pull
	base := "refs/remotes/" + askspaceRemote + "/" + pr.BaseRefName
	if merge := pr.mergedBy(); merge != "" {
		base = merge + "^1"
		err = a.fetch(ctx, clone, spec, merge)
	} else {
		err = a.fetch(ctx, clone, askspaceBranchSpec(pr.BaseRefName), spec)
	}
	if err != nil {
		return "", "", err
	}
	if head = askspaceCommit(ctx, clone, pull); head == "" {
		return "", "", fmt.Errorf("the fetch gave %s no commit at %s", fsx.TildePath(clone), pull)
	}
	if out, err := tickettool.GitRead(ctx, clone, "merge-base", head, base); err == nil && askspaceOidRe.MatchString(out) {
		fork = out
	}
	return head, fork, nil
}

// askspaceCommit is the commit ref names in dir, "" when it names none.
func askspaceCommit(ctx context.Context, dir, ref string) string {
	out, err := tickettool.GitRead(ctx, dir, "rev-parse", "--verify", "--quiet", "--end-of-options", ref+"^{commit}")
	if err != nil || !askspaceOidRe.MatchString(out) {
		return ""
	}
	return out
}

// askspaceDefaultBranch is the branch origin's HEAD names in clone, else main.
func askspaceDefaultBranch(ctx context.Context, clone string) string {
	ref, err := tickettool.GitRead(ctx, clone, "symbolic-ref", "--quiet", "refs/remotes/"+askspaceRemote+"/HEAD")
	if b, ok := strings.CutPrefix(ref, "refs/remotes/"+askspaceRemote+"/"); err == nil && ok && askspaceBranch(b) {
		return b
	}
	return askspaceMainRef
}

// ---- worktrees ----

// placeTree puts the worktree dir of clone at commit. A space without it gets it added. One there
// already is moved while that loses nothing: it is a worktree of clone, clean, detached and at was
// (where Workbench put it last, which a force push leaves behind) or behind commit; else it stays
// as it is, the result saying why.
func (a *Askspaces) placeTree(ctx context.Context, clone, dir, commit, was string) AskspaceResult {
	res := AskspaceResult{Name: filepath.Base(clone), Path: dir}
	if _, err := os.Lstat(dir); errors.Is(err, fs.ErrNotExist) {
		if err := a.addTree(ctx, clone, dir, commit); err != nil {
			res.Outcome, res.Note = askspaceFailed, err.Error()
			return res
		}
		res.Outcome, res.Head = AskspaceAdded, commit
		return res
	}
	head, why := a.treeState(ctx, clone, dir)
	res.Head = head
	switch {
	case why != "":
		res.Outcome, res.Note = askspaceKept, why
	case head == commit:
		res.Outcome = askspaceCurrent
	case head != was && !gitpkg.IsAncestor(dir, head, commit):
		res.Outcome, res.Note = askspaceKept, "has commits of its own"
	default:
		if err := a.Git(ctx, dir, "checkout", "--quiet", "--detach", commit); err != nil {
			res.Outcome, res.Note = askspaceFailed, "cannot be moved: "+err.Error()
			return res
		}
		res.Outcome, res.Head = AskspaceMoved, commit
	}
	return res
}

// treeState is where the worktree dir of clone is, and why it may not move: no worktree of clone,
// uncommitted changes (untracked files among them, as git worktree remove counts them) or a branch
// checked out; why is "" for one that may.
func (a *Askspaces) treeState(ctx context.Context, clone, dir string) (head, why string) {
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() || AskspaceCommonDir(ctx, dir) != AskspaceReal(filepath.Join(clone, ".git")) {
		return "", "is no worktree of " + fsx.TildePath(clone)
	}
	head = askspaceCommit(ctx, dir, "HEAD")
	status, err := tickettool.GitRead(ctx, dir, "status", "--porcelain")
	switch {
	case err != nil || head == "":
		return head, "cannot be read by git"
	case status != "":
		return head, "has uncommitted changes"
	}
	if branch, err := tickettool.GitRead(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil && branch != "" {
		return head, "is on branch " + branch
	}
	return head, ""
}

// addTree adds the worktree dir of clone, detached at commit. A worktree deleted by hand that clone
// still records at dir is cleared first: git worktree remove of a missing worktree drops its record
// alone.
func (a *Askspaces) addTree(ctx context.Context, clone, dir, commit string) error {
	if askspaceRecorded(ctx, clone, dir) {
		if err := a.Git(ctx, clone, "worktree", "remove", dir); err != nil {
			return fmt.Errorf("%s still records a worktree at %s: %w", fsx.TildePath(clone), fsx.TildePath(dir), err)
		}
	}
	if err := a.Git(ctx, clone, "worktree", "add", "--quiet", "--detach", dir, commit); err != nil {
		return fmt.Errorf("cannot add the worktree: %w", err)
	}
	return nil
}

// askspaceRecorded reports whether clone records a worktree at dir.
func askspaceRecorded(ctx context.Context, clone, dir string) bool {
	out, err := tickettool.GitRead(ctx, clone, "worktree", "list", "--porcelain")
	if err != nil {
		return false
	}
	want := AskspaceReal(filepath.Dir(dir))
	for line := range strings.SplitSeq(out, "\n") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok && (filepath.Clean(p) == filepath.Clean(dir) ||
			filepath.Base(p) == filepath.Base(dir) && AskspaceReal(filepath.Dir(p)) == want) {
			return true
		}
	}
	return false
}

// dropTree removes a worktree a space was just given, when the space fails after all.
func (a *Askspaces) dropTree(ctx context.Context, clone, dir string) {
	if _, err := os.Lstat(dir); err != nil {
		return
	}
	if err := a.Git(ctx, clone, "worktree", "remove", "--force", dir); err != nil {
		slog.Warn("cannot remove the worktree of a space left half made", "path", dir, "error", err)
	}
}

// ---- making and refreshing ----

// askspaceRequest is what POST /api/askspaces takes.
type askspaceRequest struct {
	Kind     string   `json:"kind"`
	URL      string   `json:"url"`
	Repos    []string `json:"repos"`
	Key      string   `json:"key"`            // a review space's ticket
	URLs     []string `json:"urls"`           // a review space's pull requests
	Guidance string   `json:"guidance"`       // a review space's, optional: what its reviewer is told to mind
	Job      bool     `json:"job,omitempty"`  // run it as a job, answered 202 {job} at once (openjob.go)
	Run      bool     `json:"run,omitempty"`  // a review space's job: start its reviewer once it is made
	Cols     int      `json:"cols,omitempty"` // the reviewer's terminal
	Rows     int      `json:"rows,omitempty"`
}

// handleOpen is POST /api/askspaces {kind: "pr", url}, {kind: "main", repos} or {kind: "review", key,
// urls} (reviewspace.go): makes the space, or
// brings the one there up to date, and answers it with what became of each worktree asked for
// (askspaceAnswer). 400 for bad input, 404 for a PR whose repo has no clone, 409 for a clone whose
// origin is another repo, a folder of the space's name that is none, or a space being made,
// refreshed or removed meanwhile, 502 when gh or git failed (a main space answers 200 while one of
// its worktrees was placed, its results saying which failed). A space made in the request that
// fails is removed again.
func (a *Askspaces) handleOpen(w http.ResponseWriter, r *http.Request) {
	in, err := readAskspaceRequest(r)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	spaces := a.S.Cfg.EffectiveSpacesDir()
	if !filepath.IsAbs(spaces) || !fsx.IsDir(spaces) {
		askspaceFail(w, http.StatusBadGateway, fmt.Errorf("spaces_dir %s is not a directory", spaces))
		return
	}
	if in.Job && a.jobs != nil {
		a.startOpen(w, in, spaces)
		return
	}
	ctx := context.WithoutCancel(r.Context())
	switch in.Kind {
	case spacespkg.AskspaceKindPR:
		a.openPR(ctx, w, spaces, in.URL)
		return
	case spacespkg.AskspaceKindReview:
		a.openReview(ctx, w, spaces, in.Key, in.URLs, in.Guidance)
		return
	}
	repos, err := askspaceRepos(in.Repos, a.clones(), tickettool.ClonesFolder(a.S))
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	a.openMain(ctx, w, spaces, repos)
}

// readAskspaceRequest reads a request as JSON: a kind of pr, main or review.
func readAskspaceRequest(r *http.Request) (askspaceRequest, error) {
	var in askspaceRequest
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		return in, err
	}
	if in.Kind != spacespkg.AskspaceKindPR && in.Kind != spacespkg.AskspaceKindMain && in.Kind != spacespkg.AskspaceKindReview {
		return in, fmt.Errorf("bad kind %q: pr, main or review", in.Kind)
	}
	return in, nil
}

// askspaceRepos checks the repos a main space asks for: 1 to maxAskspaceRepos main clones, those in
// src, each once, no two whose worktrees would share a folder.
func askspaceRepos(repos, clones []string, src string) ([]string, error) {
	out, dirs := []string{}, map[string]string{}
	for _, repo := range repos {
		repo = strings.TrimSpace(repo)
		switch {
		case repo == "" || slices.Contains(out, repo):
			continue
		case !slices.Contains(clones, repo):
			return nil, NoClone(repo, src)
		case dirs[spacespkg.AskspaceSlug(repo)] != "":
			return nil, fmt.Errorf("%s and %s would share the folder %s", dirs[spacespkg.AskspaceSlug(repo)], repo, spacespkg.AskspaceSlug(repo))
		}
		dirs[spacespkg.AskspaceSlug(repo)] = repo
		out = append(out, repo)
	}
	switch {
	case len(out) == 0:
		return nil, errors.New("pick a repo")
	case len(out) > maxAskspaceRepos:
		return nil, fmt.Errorf("%d repos, at most %d", len(out), maxAskspaceRepos)
	}
	return out, nil
}

// openPR makes or refreshes the PR space of a pull request: gh reads it, its head and what its fork
// is found from are fetched into the clone (fetchPR), and its worktree is put at the head; its
// marker records the PR, its base and its fork. 503 while GitHub is off.
func (a *Askspaces) openPR(ctx context.Context, w http.ResponseWriter, spaces, rawURL string) {
	t, err := spacespkg.AskspaceTargetOf(rawURL)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if !a.S.Cfg.GithubOn() {
		askspaceFail(w, http.StatusServiceUnavailable, github.ErrGitHubOff)
		return
	}
	name := t.Name()
	if !a.Claim(name) {
		askspaceFail(w, http.StatusConflict, fmt.Errorf("%s is being made, refreshed or removed", name))
		return
	}
	defer a.Release(name)
	root := filepath.Join(spaces, name)
	mark, exists, err := a.existing(spaces, root, spacespkg.AskspaceKindPR)
	if err == nil && exists && !strings.EqualFold(mark.URL, t.URL) {
		err = fmt.Errorf("%s is the space of %s, not of %s", fsx.TildePath(root), mark.URL, t.URL)
	}
	if err != nil {
		askspaceFail(w, http.StatusConflict, err)
		return
	}
	clone, code, err := a.cloneFor(ctx, t)
	if err != nil {
		askspaceFail(w, code, err)
		return
	}
	pr, head, fork, err := a.readPR(ctx, clone, t)
	if err != nil {
		askspaceFail(w, http.StatusBadGateway, err)
		return
	}
	now := timex.RFC3339(a.now())
	if !exists {
		mark = spacespkg.AskspaceMark{Kind: spacespkg.AskspaceKindPR, Created: now, Trees: []spacespkg.AskspaceTree{}}
		if err := a.makeRoot(root, mark); err != nil {
			askspaceFail(w, http.StatusBadGateway, err)
			return
		}
	} else {
		mark.Refreshed = now
	}
	mark.URL, mark.Repo, mark.Number, mark.Title, mark.State = t.URL, t.Slug(), t.Number, pr.Title, pr.State
	mark.Base, mark.Fork = askspaceRemote+"/"+pr.BaseRefName, fork
	dir := filepath.Join(root, spacespkg.AskspaceSlug(t.Repo))
	was := ""
	if cur := mark.Tree(filepath.Base(clone)); cur != nil {
		was = cur.Head
	}
	res := a.placeTree(ctx, clone, dir, head, was)
	if res.Outcome == askspaceFailed && !exists {
		a.dropRoot(ctx, root, map[string]string{dir: clone})
		askspaceFail(w, http.StatusBadGateway, fmt.Errorf("the PR space was not made: %s", res.Note))
		return
	}
	if res.Outcome != askspaceFailed && res.Outcome != askspaceKept {
		mark.SetTree(spacespkg.AskspaceTree{Name: filepath.Base(clone), Dir: filepath.Base(dir), Branch: pr.BaseRefName, Head: res.Head})
	}
	a.finish(w, root, mark, !exists, []AskspaceResult{res})
}

// readPR reads pull request t with gh and fetches it into clone (viewPR, fetchPR): what a PR space,
// and each pull request of a review space, gets before its worktree is placed.
func (a *Askspaces) readPR(ctx context.Context, clone string, t spacespkg.AskspaceTarget) (pr askspaceGHPR, head, fork string, err error) {
	if pr, err = a.viewPR(ctx, t); err != nil {
		return askspaceGHPR{}, "", "", err
	}
	head, fork, err = a.fetchPR(ctx, clone, t.Number, pr)
	return pr, head, fork, err
}

// openMain makes or refreshes the main space: for each repo, its default branch is fetched into its
// clone and its worktree put at origin's commit of it. The worktrees there for other repos stay.
func (a *Askspaces) openMain(ctx context.Context, w http.ResponseWriter, spaces string, repos []string) {
	if !a.Claim(spacespkg.AskspaceMainName) {
		askspaceFail(w, http.StatusConflict, errors.New("the main space is being made, refreshed or removed"))
		return
	}
	defer a.Release(spacespkg.AskspaceMainName)
	root := filepath.Join(spaces, spacespkg.AskspaceMainName)
	mark, exists, err := a.existing(spaces, root, spacespkg.AskspaceKindMain)
	if err != nil {
		askspaceFail(w, http.StatusConflict, err)
		return
	}
	now := timex.RFC3339(a.now())
	if !exists {
		mark = spacespkg.AskspaceMark{Kind: spacespkg.AskspaceKindMain, Created: now, Trees: []spacespkg.AskspaceTree{}}
		if err := a.makeRoot(root, mark); err != nil {
			askspaceFail(w, http.StatusBadGateway, err)
			return
		}
	} else {
		mark.Refreshed = now
	}
	src := tickettool.ClonesFolder(a.S)
	results := make([]AskspaceResult, 0, len(repos))
	added := map[string]string{} // worktree → clone, of those this request added
	placed := false
	for _, repo := range repos {
		clone, dir := filepath.Join(src, repo), filepath.Join(root, spacespkg.AskspaceSlug(repo))
		branch := askspaceDefaultBranch(ctx, clone)
		res := AskspaceResult{Name: repo, Path: dir, Outcome: askspaceFailed}
		if err := a.fetch(ctx, clone, askspaceBranchSpec(branch)); err != nil {
			res.Note = err.Error()
		} else if commit := askspaceCommit(ctx, clone, "refs/remotes/"+askspaceRemote+"/"+branch); commit == "" {
			res.Note = "the fetch gave it no commit at " + askspaceRemote + "/" + branch
		} else {
			was := ""
			if cur := mark.Tree(repo); cur != nil {
				was = cur.Head
			}
			res = a.placeTree(ctx, clone, dir, commit, was)
		}
		switch res.Outcome {
		case AskspaceAdded:
			added[dir] = clone
			fallthrough
		case AskspaceMoved, askspaceCurrent:
			placed = true
			mark.SetTree(spacespkg.AskspaceTree{Name: repo, Dir: filepath.Base(dir), Branch: branch, Head: res.Head})
		}
		results = append(results, res)
	}
	if !exists && !placed {
		a.dropRoot(ctx, root, added)
		askspaceFail(w, http.StatusBadGateway, fmt.Errorf("the main space was not made: %s", askspaceProblems(results)))
		return
	}
	a.finish(w, root, mark, !exists, results)
}

// existing reads the space at root: its mark, and whether it is there. A folder of its name that is
// no space of that kind is an error: the routes never touch it.
func (a *Askspaces) existing(spaces, root, kind string) (spacespkg.AskspaceMark, bool, error) {
	if _, err := os.Lstat(root); errors.Is(err, fs.ErrNotExist) {
		return spacespkg.AskspaceMark{}, false, nil
	}
	m, ok := spacespkg.AskspaceRoot(spaces, root)
	if !ok || m.Kind != kind {
		return spacespkg.AskspaceMark{}, false, fmt.Errorf("%s exists and is no space Workbench made: move it away first", fsx.TildePath(root))
	}
	return m, true, nil
}

// makeRoot makes a space's folder with its marker, before its worktrees: a space whose request
// stopped half way is a space all the same, which opening it again completes.
func (a *Askspaces) makeRoot(root string, m spacespkg.AskspaceMark) error {
	if err := os.Mkdir(root, 0o755); err != nil {
		return fmt.Errorf("cannot make %s: %w", fsx.TildePath(root), err)
	}
	if err := askspaceWriteMark(root, m); err != nil {
		a.removeAll(root)
		return fmt.Errorf("cannot make %s: %w", fsx.TildePath(root), err)
	}
	return nil
}

// dropRoot removes a space made in a request that failed: the worktrees it was given, then its
// folder.
func (a *Askspaces) dropRoot(ctx context.Context, root string, trees map[string]string) {
	for dir, clone := range trees {
		a.dropTree(ctx, clone, dir)
	}
	a.removeAll(root)
}

func (a *Askspaces) removeAll(root string) {
	if err := os.RemoveAll(root); err != nil {
		slog.Warn("cannot remove a space left half made", "path", root, "error", err)
	}
}

// finish records a space made or refreshed: its marker, the journal's line, and discovery, which
// makes a new folder a workspace at once; then it answers the space.
func (a *Askspaces) finish(w http.ResponseWriter, root string, mark spacespkg.AskspaceMark, created bool, results []AskspaceResult) {
	if err := askspaceWriteMark(root, mark); err != nil {
		slog.Warn("cannot record the space", "path", root, "error", err)
	}
	to := askspaceRefreshed
	if created {
		to = askspaceCreated
	}
	a.record(to, root, mark)
	a.S.Discover()
	httpx.WriteJSON(w, askspaceAnswer{AskspaceMark: mark, Path: root, Project: a.ProjectOf(root), New: created, Results: results})
}

// askspaceProblems lists why worktrees failed: "api: cannot fetch…; web: …".
func askspaceProblems(results []AskspaceResult) string {
	var out []string
	for _, r := range results {
		if r.Note != "" {
			out = append(out, r.Name+": "+r.Note)
		}
	}
	return strings.Join(out, "; ")
}

// ProjectOf is the id of the project at path, "" for none.
func (a *Askspaces) ProjectOf(path string) string {
	a.S.Mu.Lock()
	defer a.S.Mu.Unlock()
	for id, p := range a.S.Projects {
		if p.Cfg.Path == path {
			return id
		}
	}
	return ""
}

// ---- looking a PR up ----

// askspaceLookup is what GET /api/askspaces/pr answers of a pull request.
type askspaceLookup struct {
	URL      string `json:"url"`
	Ref      string `json:"ref"`  // repo#n
	Repo     string `json:"repo"` // as gh names it
	Number   int    `json:"number"`
	Title    string `json:"title"`
	State    string `json:"state"`
	Base     string `json:"base"`     // the ref its changes are compared with, origin/<base branch>
	Head     string `json:"head"`     // its head on GitHub
	Clone    string `json:"clone"`    // the clone it is fetched into
	Path     string `json:"path"`     // its space
	Worktree string `json:"worktree"` // its worktree there
	Exists   bool   `json:"exists"`   // the space is there: opening it refreshes it
	Kept     string `json:"kept"`     // why its worktree there would stay as it is, "" when it may move
}

// handleLookup is GET /api/askspaces/pr?url=: the pull request as gh reads it, its clone, and its
// space (askspaceLookup), for the page to confirm. 400 for a bad link, 404 for a repo without a
// clone, 409 for a clone whose origin is another repo or a folder of the space's name that is none,
// 502 when gh cannot read it, 503 while GitHub is off.
func (a *Askspaces) handleLookup(w http.ResponseWriter, r *http.Request) {
	t, err := spacespkg.AskspaceTargetOf(r.URL.Query().Get("url"))
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if !a.S.Cfg.GithubOn() {
		askspaceFail(w, http.StatusServiceUnavailable, github.ErrGitHubOff)
		return
	}
	ctx := r.Context()
	spaces := a.S.Cfg.EffectiveSpacesDir()
	root := filepath.Join(spaces, t.Name())
	mark, exists, err := a.existing(spaces, root, spacespkg.AskspaceKindPR)
	if err == nil && exists && !strings.EqualFold(mark.URL, t.URL) {
		err = fmt.Errorf("%s is the space of %s, not of %s", fsx.TildePath(root), mark.URL, t.URL)
	}
	if err != nil {
		askspaceFail(w, http.StatusConflict, err)
		return
	}
	clone, code, err := a.cloneFor(ctx, t)
	if err != nil {
		askspaceFail(w, code, err)
		return
	}
	pr, err := a.viewPR(ctx, t)
	if err != nil {
		askspaceFail(w, http.StatusBadGateway, err)
		return
	}
	out := askspaceLookup{URL: t.URL, Ref: t.Ref(), Repo: t.Slug(), Number: t.Number, Title: pr.Title, State: pr.State,
		Base: askspaceRemote + "/" + pr.BaseRefName, Head: pr.HeadRefOid, Clone: clone, Path: root, Worktree: filepath.Join(root, spacespkg.AskspaceSlug(t.Repo)), Exists: exists}
	if exists {
		if _, err := os.Lstat(out.Worktree); err == nil {
			_, out.Kept = a.treeState(ctx, clone, out.Worktree)
		}
	}
	httpx.WriteJSON(w, out)
}

// ---- listing ----

// handleList is GET /api/askspaces: the workspaces that are ask spaces (AskspaceRoot), by path, each
// with its mark. Their workspace tabs get the ask mark and open in the agent layout, and a PR
// space's Changes view compares with its base.
func (a *Askspaces) handleList(w http.ResponseWriter, r *http.Request) {
	a.S.Mu.Lock()
	roots := make([]AskspaceListed, 0, len(a.S.Projects))
	for id, p := range a.S.Projects {
		roots = append(roots, AskspaceListed{Path: p.Cfg.Path, Project: id})
	}
	a.S.Mu.Unlock()
	spaces := a.S.Cfg.EffectiveSpacesDir()
	out := []AskspaceListed{}
	for _, l := range roots {
		if m, ok := spacespkg.AskspaceRoot(spaces, l.Path); ok {
			l.AskspaceMark = m
			out = append(out, l)
		}
	}
	slices.SortFunc(out, func(x, y AskspaceListed) int { return strings.Compare(x.Path, y.Path) })
	reviewSpaceAuthors(a.S, out)
	httpx.WriteJSON(w, out)
}

// handleRepos is GET /api/askspaces/repos {repos}: the main clones a main space may hold, as Create
// Workspace offers them.
func (a *Askspaces) handleRepos(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, map[string][]string{"repos": a.clones()})
}

// ---- cleaning up ----

// askspaceRemoval is what POST /api/askspaces/remove takes.
type askspaceRemoval struct {
	Path   string `json:"path"`
	Force  bool   `json:"force"`
	DryRun bool   `json:"dryRun"`
}

// askspaceRemovalPlan is a dry run's answer, and what a refusal names: the terminals that end with
// the space, why it is left alone whatever is asked (refused), what of it is at work and what its
// worktrees would lose (both only Force gets past), its worktrees, and what else ends with it (its
// review with the drafts never published among them).
type askspaceRemovalPlan struct {
	Path       string                 `json:"path"`
	Sessions   []string               `json:"sessions"`
	Refused    string                 `json:"refused,omitempty"`
	AtWork     string                 `json:"atWork,omitempty"`
	Waiting    bool                   `json:"waiting,omitempty"` // what is at work only waits for the user: no Force needed to end it
	Blocked    string                 `json:"blocked,omitempty"`
	Trees      []string               `json:"trees"`
	Belongings []tickettool.Belonging `json:"belongings"`
}

// askspaceHeld is a worktree of a space being removed: its folder, its clone ("" when git cannot
// tell, a clone gone since), whether it has uncommitted changes, and whether its commit is one no
// branch, remote ref or PR ref (askspacePRRefs, legacyNameAskspacePRRefs) holds, which removing it
// would lose.
type askspaceHeld struct {
	dir, clone    string
	dirty, unheld bool
}

// handleRemove is POST /api/askspaces/remove {path, force}: cleans the ask space at path up. Each of
// its worktrees goes with git worktree remove (--force when forced), then the ref of its PR's head in
// its clone (a PR space's, each of a review space's) unless another space holds that PR's worktree
// still, then the folder. Without force it answers 409 {error, dirty, commits,
// unreadable, others} and removes nothing while a worktree has uncommitted changes or commits no
// ref holds, or git cannot read it (its clone gone), or the folder holds anything but its
// worktrees, marker and leftovers (askspaceLeftovers); forced, those go too. 400 for a path that is no ask space, 409 while the
// space is being made, refreshed or removed, 502 when git failed (what was removed until then stays
// removed). It answers {path}, with killed naming the terminals it ended.
//
// Every clean-up shares one preflight (preflight): the space's terminals end with it, by name, and one
// at work holds it back (409 {error, atWork, sessions}) until Force, which ends that too, but for
// agents that only wait for the user (waiting), which the dialog names and ends as asked; a terminal
// also working outside the space refuses it whatever is asked. dryRun answers the plan
// (askspaceRemovalPlan) and removes nothing.
func (a *Askspaces) handleRemove(w http.ResponseWriter, r *http.Request) {
	var in askspaceRemoval
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	spaces := a.S.Cfg.EffectiveSpacesDir()
	root := filepath.Clean(in.Path)
	mark, ok := spacespkg.AskspaceRoot(spaces, root)
	if !filepath.IsAbs(in.Path) || !ok {
		askspaceFail(w, http.StatusBadRequest, fmt.Errorf("%s is no ask space", in.Path))
		return
	}
	name := filepath.Base(root)
	if !a.Claim(name) {
		askspaceFail(w, http.StatusConflict, fmt.Errorf("%s is being made, refreshed or removed", name))
		return
	}
	defer a.Release(name)
	ctx := context.WithoutCancel(r.Context())
	pre := a.preflight(ctx, name, root)
	held, others := a.holdings(ctx, root)
	b := askspaceBlocksOf(held, others)
	if in.DryRun {
		plan := askspaceRemovalPlan{Path: root, Sessions: askspaceList(pre.names), Refused: pre.refused, AtWork: pre.atWork, Waiting: pre.waiting, Trees: []string{}, Belongings: []tickettool.Belonging{}}
		for _, h := range held {
			plan.Trees = append(plan.Trees, filepath.Base(h.dir))
		}
		if b.any() {
			plan.Blocked = b.text()
		}
		if pre.end != nil {
			plan.Belongings = append(plan.Belongings, pre.end.Preview(true)...)
		}
		httpx.WriteJSON(w, plan)
		return
	}
	switch {
	case pre.refused != "":
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]any{"error": pre.refused, "refused": true})
		return
	case pre.atWork != "" && !pre.waiting && !in.Force:
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]any{"error": pre.atWork + ": Force ends it too", "atWork": true, "sessions": askspaceList(pre.names)})
		return
	case !in.Force && b.any():
		httpx.WriteJSONCode(w, http.StatusConflict, map[string]any{"error": b.text(),
			"dirty": askspaceList(b.dirty), "commits": askspaceList(b.unheld), "unreadable": askspaceList(b.unreadable), "others": askspaceList(b.others)})
		return
	}
	res := tickettool.CleanResult{Steps: []writes.CLIStep{}, Killed: []string{}}
	if pre.ender != nil && !pre.ender.KillNamed(pre.names, &res) {
		askspaceFail(w, http.StatusBadGateway, fmt.Errorf("cannot end its terminals, so nothing was removed: %s", textx.BlockedText(res.Steps[len(res.Steps)-1].Output)))
		return
	}
	if err := a.removeSpace(ctx, root, mark, held, in.Force); err != nil {
		askspaceFail(w, http.StatusBadGateway, err)
		return
	}
	if pre.end != nil {
		pre.end.End(ctx, &res)
	}
	out := map[string]any{"path": root}
	if len(res.Killed) > 0 {
		out["killed"] = res.Killed
	}
	httpx.WriteJSON(w, out)
}

// askspaceBlocks is what holds a space's removal back but for force: the names of its worktrees with
// uncommitted changes, with commits no ref holds and that git cannot read, and what else its folder
// holds.
type askspaceBlocks struct {
	dirty, unheld, unreadable, others []string
}

func askspaceBlocksOf(held []askspaceHeld, others []string) askspaceBlocks {
	b := askspaceBlocks{others: others}
	for _, h := range held {
		switch name := filepath.Base(h.dir); {
		case h.clone == "":
			b.unreadable = append(b.unreadable, name)
		case h.dirty:
			b.dirty = append(b.dirty, name)
		case h.unheld:
			b.unheld = append(b.unheld, name)
		}
	}
	return b
}

func (b askspaceBlocks) any() bool {
	return len(b.dirty)+len(b.unheld)+len(b.unreadable)+len(b.others) > 0
}

func (b askspaceBlocks) text() string {
	return askspaceBlocked(b.dirty, b.unheld, b.unreadable, b.others)
}

// removeSpace removes the space at root, whose worktrees are held: each with git worktree remove
// (forced when asked), then the ref of its PR's head unless another space holds that PR's worktree
// still, then the folder; then it records the removal and discovers the workspaces again. What was
// removed before an error stays removed.
func (a *Askspaces) removeSpace(ctx context.Context, root string, mark spacespkg.AskspaceMark, held []askspaceHeld, force bool) error {
	spaces := a.S.Cfg.EffectiveSpacesDir()
	for _, h := range held {
		if err := a.removeTree(ctx, h, force); err != nil {
			return err
		}
		for _, n := range mark.PrsOf(filepath.Base(h.dir)) {
			if !a.prRefHeld(spaces, root, h.clone, n) {
				a.dropPRRef(ctx, h.clone, n)
			}
		}
	}
	if err := askspaceRemoveRoot(root, force); err != nil {
		return fmt.Errorf("the worktrees are gone, but not %s: %w", fsx.TildePath(root), err)
	}
	a.record(askspaceRemoved, root, mark)
	a.S.Discover()
	return nil
}

// holdings sorts what a space's folder holds: its worktrees (real folders whose .git is a file), and
// the names of anything else but its marker and leftovers (askspaceLeftovers).
func (a *Askspaces) holdings(ctx context.Context, root string) ([]askspaceHeld, []string) {
	var held []askspaceHeld
	var others []string
	ents, _ := os.ReadDir(root)
	for _, e := range ents {
		dir := filepath.Join(root, e.Name())
		if slices.Contains(askspaceMarkers, e.Name()) || slices.Contains(askspaceLeftovers, e.Name()) {
			continue
		}
		if dotGit, err := os.Lstat(filepath.Join(dir, ".git")); !e.IsDir() || err != nil || !dotGit.Mode().IsRegular() {
			others = append(others, e.Name())
			continue
		}
		h := askspaceHeld{dir: dir}
		if common := AskspaceCommonDir(ctx, dir); filepath.Base(common) == ".git" {
			h.clone = filepath.Dir(common)
		}
		status, err := tickettool.GitRead(ctx, dir, "status", "--porcelain")
		h.dirty = err != nil || status != ""
		holder, err := tickettool.GitRead(ctx, dir, "for-each-ref", "--contains", "HEAD", "--count=1", "--format=%(refname)", "refs/heads", "refs/remotes", askspacePRRefs, legacyNameAskspacePRRefs)
		h.unheld = err != nil || holder == ""
		held = append(held, h)
	}
	return held, others
}

// removeTree removes a worktree of a space with git worktree remove in its clone, forced when asked;
// one whose clone git cannot tell any more is removed as a folder, forced only.
func (a *Askspaces) removeTree(ctx context.Context, h askspaceHeld, force bool) error {
	if h.clone == "" {
		if err := os.RemoveAll(h.dir); err != nil {
			return fmt.Errorf("cannot remove %s: %w", fsx.TildePath(h.dir), err)
		}
		return nil
	}
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	if err := a.Git(ctx, h.clone, append(args, h.dir)...); err != nil {
		return fmt.Errorf("cannot remove the worktree %s: %w", fsx.TildePath(h.dir), err)
	}
	return nil
}

// dropPRRef removes pull request n's ref (AskspacePRRef) from clone once the PR space's worktree is
// gone, which it was fetched for, and the ref a space made before the rename had. A clone git cannot
// tell any more has none to remove; a ref that cannot go stays, logged, the space removed all the same.
func (a *Askspaces) dropPRRef(ctx context.Context, clone string, n int) {
	if clone == "" || n < 1 || n > spacespkg.MaxAskspacePR {
		return
	}
	for _, ref := range []string{AskspacePRRef(n), legacyNameAskspacePRRefs + "/" + strconv.Itoa(n)} {
		if err := a.Git(ctx, clone, "update-ref", "-d", ref); err != nil {
			slog.Warn("cannot remove the ref of a PR space removed", "clone", clone, "ref", ref, "error", err)
		}
	}
}

// askspaceRemoveRoot removes a space's folder once its worktrees are gone: whatever it holds when
// forced, else its marker and the folder, which must hold nothing else by then; a folder that does
// keeps its marker, so that it stays the space it was.
func askspaceRemoveRoot(root string, force bool) error {
	if force {
		return os.RemoveAll(root)
	}
	for _, name := range fsx.DirNames(root) {
		if !slices.Contains(askspaceMarkers, name) && !slices.Contains(askspaceLeftovers, name) {
			return fmt.Errorf("it holds %s", name)
		}
	}
	for _, name := range askspaceLeftovers {
		if err := os.RemoveAll(filepath.Join(root, name)); err != nil {
			return err
		}
	}
	for _, name := range askspaceMarkers {
		if err := os.Remove(filepath.Join(root, name)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return os.Remove(root)
}

// askspaceBlocked says why a space was not removed without force.
func askspaceBlocked(dirty, unheld, unreadable, others []string) string {
	var why []string
	if len(dirty) > 0 {
		why = append(why, spacespkg.TaskspaceJoin(dirty)+" "+askspaceHas(len(dirty))+" uncommitted changes")
	}
	if len(unheld) > 0 {
		why = append(why, spacespkg.TaskspaceJoin(unheld)+" "+askspaceHas(len(unheld))+" commits no branch holds")
	}
	if len(unreadable) > 0 {
		why = append(why, "git cannot read "+spacespkg.TaskspaceJoin(unreadable))
	}
	if len(others) > 0 {
		why = append(why, "the folder also holds "+spacespkg.TaskspaceJoin(others))
	}
	return strings.Join(why, ", and ") + ": Force removes them too"
}

// askspaceHas is "has" for one, "have" for more.
func askspaceHas(n int) string {
	if n == 1 {
		return "has"
	}
	return "have"
}

// askspaceList is names as a JSON list, [] for none.
func askspaceList(names []string) []string {
	if names == nil {
		return []string{}
	}
	return names
}

// ---- the journal ----

// record appends the journal's line of a space made, refreshed or removed: kind askspace, its path,
// a PR space's pull request and a review space's ticket. A server without a config file keeps no
// journal; a line that cannot be written is logged.
func (a *Askspaces) record(to, path string, mark spacespkg.AskspaceMark) {
	line := journal.JournalLine{At: timex.RFC3339(a.now()), Kind: askspaceJournalKind, To: to, Path: path, URL: mark.URL}
	if mark.Key != "" {
		line.Key = &mark.Key
	}
	if err := journal.JournalAppend(journal.JournalDir(a.S.Cfg), line); err != nil {
		slog.Warn("cannot write the journal's line", "kind", askspaceJournalKind, "path", path, "error", err)
	}
}

// askspaceFail answers an error as JSON, {error}, logging those of the server's side as HTTPErr does.
func askspaceFail(w http.ResponseWriter, code int, err error) {
	if code >= http.StatusInternalServerError {
		slog.Warn("request failed", "code", code, "error", err)
	}
	httpx.WriteJSONCode(w, code, map[string]string{"error": err.Error()})
}

// handleRunReviewer is POST /api/askspaces/review/run {path, cols, rows}: starts the reviewer of the
// review space at path, a terminal session of the space running claude at its root on the review_prs
// operation's message (or the re-check's), with the space's guidance after it, named as a Claude session of the workspace is (<project>-<n>), and answers
// {name}. 400 for a path that is no review space, 409 for one with no pull request yet, 500 when the
// operation cannot word its message (its prompt file gone or wrong) or tmux fails, 503 without the
// terminals.
func (a *Askspaces) handleRunReviewer(w http.ResponseWriter, r *http.Request) {
	var in askspaceRun
	if err := httpx.AskspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	name, code, err := a.runReviewer(in)
	if err != nil {
		askspaceFail(w, code, err)
		return
	}
	httpx.WriteJSON(w, map[string]string{"name": name})
}

// runReviewer starts the reviewer handleRunReviewer starts: the terminal session's name, else the
// status that says why it could not, and why.
func (a *Askspaces) runReviewer(in askspaceRun) (string, int, error) {
	root := filepath.Clean(in.Path)
	mark, ok := spacespkg.AskspaceRoot(a.S.Cfg.EffectiveSpacesDir(), root)
	if !filepath.IsAbs(in.Path) || !ok || mark.Kind != spacespkg.AskspaceKindReview {
		return "", http.StatusBadRequest, fmt.Errorf("%s is no review space", in.Path)
	}
	if len(mark.PRs) == 0 {
		return "", http.StatusConflict, fmt.Errorf("%s holds no pull request to review yet", filepath.Base(root))
	}
	msg, err := a.S.Cfg.ReviewPRsMessage(mark.Key, root, mark.Title, mark.PRs)
	switch in.Mode {
	case "", "first":
	case "recheck":
		msg, err = recheckMessage(root, mark)
	default:
		return "", http.StatusBadRequest, fmt.Errorf("mode %q is not first or recheck", in.Mode)
	}
	if err != nil {
		return "", http.StatusInternalServerError, err
	}
	msg = reviewerGuidance(msg, mark.Guidance)
	o := a.Ops()
	if o == nil || o.Term == nil {
		return "", http.StatusServiceUnavailable, errors.New("the reviewer runs in a terminal, and this server has none")
	}
	name, err := o.Term.StartClaude(root, msg, in.Cols, in.Rows)
	if err != nil {
		return "", http.StatusInternalServerError, err
	}
	a.noteReviewer(root, name)
	return name, 0, nil
}

// openReview makes or refreshes the review space of ticket key with the pull requests urls: those it
// holds already and those asked for, each read with gh, fetched into the clone of its repo and its
// worktree put at its head, its marker entry recording its base and fork. Every repo must have its
// clone before anything is fetched (404, or 409 for a clone of another repo). A PR that fails stays
// out of the marker, its result saying why; a space made in the request none of whose worktrees was
// placed is removed again (502). 503 while GitHub is off. Guidance, when given, is kept on the space
// for every run of its reviewer (reviewerGuidance); none keeps what it had.
func (a *Askspaces) openReview(ctx context.Context, w http.ResponseWriter, spaces, rawKey string, urls []string, guidance string) {
	key, err := askspaceRevKey(rawKey)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	guidance, err = askspaceGuidance(guidance)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	asked, err := askspaceRevTargets(urls)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if !a.S.Cfg.GithubOn() {
		askspaceFail(w, http.StatusServiceUnavailable, github.ErrGitHubOff)
		return
	}
	name := askspaceRevName(key)
	if !a.Claim(name) {
		askspaceFail(w, http.StatusConflict, fmt.Errorf("%s is being made, refreshed or removed", name))
		return
	}
	defer a.Release(name)
	root := filepath.Join(spaces, name)
	mark, exists, err := a.existing(spaces, root, spacespkg.AskspaceKindReview)
	if err == nil && exists && !strings.EqualFold(mark.Key, key) {
		err = fmt.Errorf("%s is the review space of %s, not of %s", fsx.TildePath(root), mark.Key, key)
	}
	if err != nil {
		askspaceFail(w, http.StatusConflict, err)
		return
	}
	targets, err := askspaceRevAll(mark.PRs, asked)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	clones := make([]string, len(targets))
	for i, t := range targets {
		clone, code, err := a.cloneFor(ctx, t)
		if err != nil {
			askspaceFail(w, code, err)
			return
		}
		clones[i] = clone
	}
	now := timex.RFC3339(a.now())
	if !exists {
		mark = spacespkg.AskspaceMark{Kind: spacespkg.AskspaceKindReview, Key: key, Created: now, Trees: []spacespkg.AskspaceTree{}}
		if err := a.makeRoot(root, mark); err != nil {
			askspaceFail(w, http.StatusBadGateway, err)
			return
		}
	} else {
		mark.Refreshed = now
	}
	results := make([]AskspaceResult, 0, len(targets))
	added := map[string]string{} // worktree → clone, of those this request added
	placed := false
	for i, t := range targets {
		res, ok := a.placeReviewPR(ctx, &mark, root, clones[i], t)
		if res.Outcome == AskspaceAdded {
			added[res.Path] = clones[i]
		}
		placed = placed || ok
		results = append(results, res)
	}
	if !exists && !placed {
		a.dropRoot(ctx, root, added)
		askspaceFail(w, http.StatusBadGateway, fmt.Errorf("the review space was not made: %s", askspaceProblems(results)))
		return
	}
	if exists {
		a.forgetPushesReached(root, mark)
	}
	first := ""
	if len(mark.PRs) > 0 {
		first = mark.PRs[0].Title
	}
	if j := jira.JiraOpsOf(a.S); j != nil && keys.JiraKeyRe.MatchString(key) {
		mark.Title = cmp.Or(j.KnownSummary(key), mark.Title)
	}
	mark.Title = github.AskspaceLine(cmp.Or(mark.Title, first), github.MaxAskspaceTitle)
	mark.Guidance = cmp.Or(guidance, mark.Guidance)
	a.finish(w, root, mark, !exists, results)
}

// placeReviewPR reads pull request t, fetches it into clone and puts its worktree in the review space
// at root at its head, as a PR space's (readPR, placeTree), recording it in mark: its entry in prs,
// added once its worktree was placed and brought up to date with what gh and the fetch found whether
// its worktree moved or was kept (one whose fetch failed keeps the entry it had), its head the commit
// the worktree is at (a kept one's where it was put before), and its tree. ok reports a worktree at
// the PR's head.
func (a *Askspaces) placeReviewPR(ctx context.Context, mark *spacespkg.AskspaceMark, root, clone string, t spacespkg.AskspaceTarget) (AskspaceResult, bool) {
	dir := filepath.Join(root, t.Dir())
	pr, head, fork, err := a.readPR(ctx, clone, t)
	if err != nil {
		return AskspaceResult{Name: t.Dir(), Path: dir, Outcome: askspaceFailed, Note: err.Error()}, false
	}
	was := ""
	if cur := mark.TreeAt(t.Dir()); cur != nil {
		was = cur.Head
	}
	res := a.placeTree(ctx, clone, dir, head, was)
	res.Name = t.Dir()
	ok := res.Outcome == AskspaceAdded || res.Outcome == AskspaceMoved || res.Outcome == askspaceCurrent
	i := slices.IndexFunc(mark.PRs, func(p config.AskspaceReviewPR) bool { return p.Dir == t.Dir() })
	if !ok && i < 0 {
		return res, false
	}
	entry := config.AskspaceReviewPR{URL: t.URL, Repo: t.Slug(), Number: t.Number, Title: pr.Title, State: pr.State,
		Base: askspaceRemote + "/" + pr.BaseRefName, Fork: fork, Dir: t.Dir(), Head: res.Head}
	if pr.Author != nil {
		entry.Author, entry.AuthorName = pr.Author.Login, pr.Author.Name
	}
	if !ok {
		entry.Head = mark.PRs[i].Head // kept or failed: its worktree is where it was
	}
	if i < 0 {
		mark.PRs = append(mark.PRs, entry)
	} else {
		mark.PRs[i] = entry
	}
	if ok {
		mark.PutTree(spacespkg.AskspaceTree{Name: filepath.Base(clone), Dir: t.Dir(), Branch: pr.BaseRefName, Head: res.Head})
	}
	return res, ok
}

// prRefHeld reports whether a space of spaces other than root holds a worktree of clone at pull
// request n, a PR space or a review space, whose ref of the PR's head a clean up of root then leaves.
func (a *Askspaces) prRefHeld(spaces, root, clone string, n int) bool {
	name := filepath.Base(clone)
	for _, entry := range fsx.DirNames(spaces) {
		other := filepath.Join(spaces, entry)
		m, ok := spacespkg.AskspaceRoot(spaces, other)
		if other == root || !ok {
			continue
		}
		for _, t := range m.Trees {
			if t.Name == name && slices.Contains(m.PrsOf(t.Dir), n) {
				return true
			}
		}
	}
	return false
}

// AskspaceCommonDir is the git directory of the clone whose worktree dir is, "" for none.
func AskspaceCommonDir(ctx context.Context, dir string) string {
	out, err := tickettool.GitRead(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil || !filepath.IsAbs(out) {
		return ""
	}
	return AskspaceReal(out)
}

// AskspaceReal is path with its symlinks resolved, as it is when it has none or does not exist.
func AskspaceReal(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	return filepath.Clean(path)
}

// NoClone refuses repo, none of the main clones in src: clones_dir, "" when it is unset.
func NoClone(repo, src string) error {
	if src == "" {
		return fmt.Errorf("%s is no clone: %w", repo, ErrNoClones)
	}
	return fmt.Errorf("%s is no clone under %s", repo, fsx.TildePath(src))
}

// AskspaceGitTimeout bounds each git command: a fetch, or a checkout of a large repo.
const AskspaceGitTimeout = 3 * time.Minute

// ErrNoClones refuses what takes a main clone while clones_dir is unset.
var ErrNoClones = errors.New("Workbench knows no main clones: set clones_dir to the folder that holds them")
