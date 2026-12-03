//go:build darwin || linux

package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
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
	askspacePRPrefix  = "pr-"                      // a PR space's folder, pr-<repo>-<n>
	askspaceMainName  = "main"                     // the main space's folder
	askspaceMarker    = ".workbench-askspace.json" // at a space's root: what the space is, which makes the folder one
	askspaceKindMain  = "main"
	askspaceRemote    = "origin"
	askspaceMainRef   = "main"              // the branch a main space follows when origin's HEAD names none
	askspacePRRefs    = "refs/workbench/pr" // a clone's PR heads, <askspacePRRefs>/<n>: refs no fetch of origin's branches updates or prunes
	askspaceMerged    = "MERGED"            // gh's state of a merged pull request
	maxAskspaceBody   = 16 << 10
	maxAskspaceRepos  = 20
	maxAskspaceSlug   = 60       // characters of a repo's name in a folder name
	maxAskspaceMarker = 64 << 10 // bytes of a marker read
	maxAskspacePR     = 999999999
	askspaceGHTimeout = 30 * time.Second
)

// The marker and the PR refs of the spaces made before the rename to Workbench, which are read,
// protected and cleaned up as askspaceMarker and askspacePRRefs are.
const (
	legacyNameAskspaceMarker = ".codebrowse-askspace.json"
	legacyNameAskspacePRRefs = "refs/codebrowse/pr"
)

// askspaceMarkers are the names a space's marker may have, its own and the one of before the rename.
var askspaceMarkers = []string{askspaceMarker, legacyNameAskspaceMarker}

// askspaceLeftovers are what the space's own sessions and the Finder leave in its folder: Claude
// Code's .claude (the settings it was allowed there, its scheduled tasks' lock) and .DS_Store. They
// go with the folder, unforced, as they mean nothing once it is gone.
var askspaceLeftovers = []string{".claude", ".DS_Store"}

// What became of a worktree a space asked for.
const (
	askspaceAdded   = "created" // added to the space
	askspaceMoved   = "updated" // moved to the new head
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
	// askspacePRNameRe is a PR space's folder name: pr-<repo>-<n>, its repo's name in kebab case.
	askspacePRNameRe = regexp.MustCompile(`^pr-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{1,9}$`)
	// askspaceRevNameRe is a review space's folder name: review-<key>, its ticket's key in lower case.
	askspaceRevNameRe = regexp.MustCompile(`^review-[a-z0-9]+(?:-[a-z0-9]+)*$`)
	// askspaceOidRe is a commit's id as gh and git print it, SHA-1 or SHA-256.
	askspaceOidRe = regexp.MustCompile(`^[0-9a-f]{40}(?:[0-9a-f]{24})?$`)
	// askspaceBranchRe is a branch name that is safe as git's argument; askspaceBranch checks the
	// rest of git's rules.
	askspaceBranchRe = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$`)
	// askspaceStates are the states gh gives a pull request.
	askspaceStates = []string{"OPEN", "CLOSED", askspaceMerged}
	// errAskspaceTimeout is a program cut off at its time limit.
	errAskspaceTimeout = errors.New("timed out")
)

func init() {
	routeRegistrars = append(routeRegistrars, registerAskspaces)
	workspaceBaseHooks = append(workspaceBaseHooks, askspaceBase)
}

// registerAskspaces adds the ask space routes where terminals are allowed: they run gh and git
// through the login shell, as the ticket routes do.
func registerAskspaces(s *server, mux *http.ServeMux) {
	if !s.terminalsAllowed() {
		return
	}
	a := newAskspaces(s)
	mux.HandleFunc("GET /api/askspaces/pr", a.handle(a.handleLookup))
	mux.HandleFunc("POST /api/askspaces", a.handle(a.handleOpen))
	mux.HandleFunc("GET /api/askspaces", a.handle(a.handleList))
	mux.HandleFunc("GET /api/askspaces/repos", a.handle(a.handleRepos))
	mux.HandleFunc("POST /api/askspaces/remove", a.handle(a.handleRemove))
	mux.HandleFunc("POST /api/askspaces/cleanup", a.handle(a.handleCleanup))
	mux.HandleFunc("POST /api/askspaces/review/run", a.handle(a.handleRunReviewer))
}

// askspaces makes, refreshes and removes a server's ask spaces.
type askspaces struct {
	s   *server
	now func() time.Time

	mu   sync.Mutex
	busy map[string]bool // the folder names of the spaces being made, refreshed or removed
}

func newAskspaces(s *server) *askspaces {
	return &askspaces{s: s, now: time.Now, busy: map[string]bool{}}
}

// handle refuses cross-origin requests itself too, as the ticket routes do: the routes fetch into
// the user's clones and remove worktrees.
func (a *askspaces) handle(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := termCrossOrigin.Check(r); err != nil {
			askspaceFail(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

// ops is the server's ticket routes, whose clones directory, login shell and environment the ask
// spaces use; nil without them.
func (a *askspaces) ops() *ticketOps {
	if o, ok := ticketsBySrv.Load(a.s); ok {
		return o.(*ticketOps)
	}
	return nil
}

func (a *askspaces) claim(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.busy[name] {
		return false
	}
	a.busy[name] = true
	return true
}

func (a *askspaces) release(name string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.busy, name)
}

// ---- what a space is ----

// askspaceMark is what an ask space's marker says of it, and what GET /api/askspaces lists.
type askspaceMark struct {
	Kind      string             `json:"kind"`
	URL       string             `json:"url,omitempty"`    // a PR space's pull request
	Repo      string             `json:"repo,omitempty"`   // its repo as gh names it: OWNER/REPO, HOST/OWNER/REPO off github.com
	Number    int                `json:"number,omitempty"` // its number
	Title     string             `json:"title,omitempty"`
	State     string             `json:"state,omitempty"` // OPEN, CLOSED or MERGED, as gh read it last
	Base      string             `json:"base,omitempty"`  // its base branch as origin's ref, origin/<base branch>, which names its fork
	Fork      string             `json:"fork,omitempty"`  // the commit its changes are compared with: where its head left the base, found as it was opened last
	Key       string             `json:"key,omitempty"`   // a review space's ticket
	PRs       []askspaceReviewPR `json:"prs,omitempty"`   // a review space's pull requests, each with its worktree
	Trees     []askspaceTree     `json:"trees"`
	Created   string             `json:"created"`
	Refreshed string             `json:"refreshed,omitempty"`
}

// askspaceResult is what became of a worktree a space asked for, as POST /api/askspaces answers.
type askspaceResult struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Head    string `json:"head,omitempty"` // the commit it is at now
	Outcome string `json:"outcome"`        // created, updated, current, kept or failed
	Note    string `json:"note,omitempty"` // why it was kept or failed
}

// askspaceAnswer is what POST /api/askspaces answers: the space, whether the request made it, and
// what became of each worktree asked for.
type askspaceAnswer struct {
	askspaceMark
	Path    string           `json:"path"`
	Project string           `json:"project"` // the workspace's project, once discovery found it
	New     bool             `json:"new"`
	Results []askspaceResult `json:"results"`
}

// askspaceListed is a space as GET /api/askspaces lists it.
type askspaceListed struct {
	askspaceMark
	Path    string `json:"path"`
	Project string `json:"project"`
}

// askspaceKindOf is the kind of space a folder name may hold: pr for pr-<repo>-<n>, main for main,
// review for review-<key>, "" for any other name.
func askspaceKindOf(name string) string {
	switch {
	case name == askspaceMainName:
		return askspaceKindMain
	case askspacePRNameRe.MatchString(name):
		return askspaceKindPR
	case askspaceRevNameRe.MatchString(name):
		return askspaceKindReview
	}
	return ""
}

// askspaceRoot reports whether root is an ask space of spaces (spaces_dir): a real folder directly
// in it, named pr-<repo>-<n>, review-<key> or main, holding a marker of that kind as a plain file. Only such a
// folder is refreshed or removed.
func askspaceRoot(spaces, root string) (askspaceMark, bool) {
	if root == "" || spaces == "" || filepath.Dir(root) != filepath.Clean(spaces) {
		return askspaceMark{}, false
	}
	kind := askspaceKindOf(filepath.Base(root))
	if dir, err := os.Lstat(root); kind == "" || err != nil || !dir.IsDir() {
		return askspaceMark{}, false
	}
	m, err := askspaceReadMark(root)
	return m, err == nil && m.Kind == kind
}

// askspacePR reports whether root is a PR space or a review space of spaces (askspaceRoot), whose
// code is the PRs' authors': a walkthrough's claude runs no git there (walkthrough.go).
func askspacePR(spaces, root string) bool {
	m, ok := askspaceRoot(spaces, root)
	return ok && (m.Kind == askspaceKindPR || m.Kind == askspaceKindReview)
}

// askspaceBase is the base of the PR space at root (workspaceBaseHooks): its fork, labelled with
// the PR's base, origin/<base>. Only a PR space's marker names one, never a file a repo commits:
// "" for any other root, and for a space whose fork git found none of.
func askspaceBase(s *server, root string) (string, string) {
	if m, ok := askspaceRoot(s.cfg.spacesDir(), root); ok && m.Kind == askspaceKindPR && askspaceOidRe.MatchString(m.Fork) {
		return m.Fork, m.Base
	}
	return "", ""
}

// askspaceReadMark reads the marker at a space's root, else the one of a space made before the rename:
// fs.ErrNotExist when the folder has neither, an error for one that is no plain file or holds no mark.
func askspaceReadMark(root string) (askspaceMark, error) {
	path := filepath.Join(root, askspaceMarker)
	fi, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		path = filepath.Join(root, legacyNameAskspaceMarker)
		fi, err = os.Lstat(path)
	}
	if err != nil {
		return askspaceMark{}, err
	}
	if !fi.Mode().IsRegular() {
		return askspaceMark{}, fmt.Errorf("%s is no plain file", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return askspaceMark{}, err
	}
	defer f.Close()
	var m askspaceMark
	if err := json.NewDecoder(io.LimitReader(f, maxAskspaceMarker)).Decode(&m); err != nil {
		return askspaceMark{}, fmt.Errorf("%s: %w", path, err)
	}
	if m.Trees == nil {
		m.Trees = []askspaceTree{}
	}
	return m, nil
}

// askspaceWriteMark writes a space's marker whole, in place of a marker of before the rename too.
func askspaceWriteMark(root string, m askspaceMark) error {
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(filepath.Join(root, askspaceMarker), append(data, '\n')); err != nil {
		return err
	}
	if err := os.Remove(filepath.Join(root, legacyNameAskspaceMarker)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// tree is the worktree of the clone named name in m, nil for none.
func (m *askspaceMark) tree(name string) *askspaceTree {
	for i := range m.Trees {
		if m.Trees[i].Name == name {
			return &m.Trees[i]
		}
	}
	return nil
}

// setTree records where a worktree was put: its entry replaced, or added in the clones' order.
func (m *askspaceMark) setTree(t askspaceTree) {
	if cur := m.tree(t.Name); cur != nil {
		*cur = t
		return
	}
	m.Trees = append(m.Trees, t)
	slices.SortFunc(m.Trees, func(x, y askspaceTree) int { return strings.Compare(x.Name, y.Name) })
}

// ---- names ----

// askspaceSlug is a repo's name in a folder name: lower-case ASCII letters and digits in kebab case,
// at most maxAskspaceSlug characters; "" for a name without any. web/askspaceutil.js spells it alike.
func askspaceSlug(name string) string {
	s := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if len(s) > maxAskspaceSlug {
		s = strings.TrimRight(s[:maxAskspaceSlug], "-")
	}
	return s
}

// askspaceBranch reports whether name is a branch name git takes that is safe as its argument: no
// leading dash, dot or slash, no "..", no empty part, no part starting with a dot or ending in
// .lock, no trailing dot.
func askspaceBranch(name string) bool {
	if !askspaceBranchRe.MatchString(name) || strings.Contains(name, "..") || strings.HasSuffix(name, ".") {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

// askspaceTarget is the pull request a PR space is for, as its web address names it.
type askspaceTarget struct {
	url, host, owner, repo string
	number                 int
}

// askspaceTargetOf reads a pull request's web address, https://HOST/OWNER/REPO/pull/N, as the ticket
// routes take one, its number from 1 to maxAskspacePR and its repo's name holding a letter or a
// digit; url is the address rebuilt from those parts.
func askspaceTargetOf(raw string) (askspaceTarget, error) {
	raw = strings.TrimSpace(raw)
	if !validPRURL(raw) {
		return askspaceTarget{}, fmt.Errorf("not a pull request link: %q, want https://github.com/OWNER/REPO/pull/N", raw)
	}
	host, owner, repo, number := prParts(raw)
	switch {
	case number < 1 || number > maxAskspacePR:
		return askspaceTarget{}, fmt.Errorf("bad pull request number in %q", raw)
	case !ghName(owner) || !ghName(repo) || askspaceSlug(repo) == "":
		return askspaceTarget{}, fmt.Errorf("bad repo in %q", raw)
	}
	t := askspaceTarget{host: host, owner: owner, repo: repo, number: number}
	t.url = "https://" + host + "/" + owner + "/" + repo + "/pull/" + strconv.Itoa(number)
	return t, nil
}

// name is the PR space's folder name, pr-<repo>-<n>.
func (t askspaceTarget) name() string {
	return askspacePRPrefix + askspaceSlug(t.repo) + "-" + strconv.Itoa(t.number)
}

// ref names the pull request as the page does: repo#n.
func (t askspaceTarget) ref() string { return t.repo + "#" + strconv.Itoa(t.number) }

// slug is the PR's repo as repoSlug spells a remote: OWNER/REPO, HOST/OWNER/REPO off github.com.
func (t askspaceTarget) slug() string {
	if t.host == "github.com" {
		return t.owner + "/" + t.repo
	}
	return t.host + "/" + t.owner + "/" + t.repo
}

// ---- programs ----

// runLogin runs argv through the user's login shell as the ticket routes run programs, with their
// environment, in which git and gh never prompt; it answers the program's stdout and stderr.
func (a *askspaces) runLogin(ctx context.Context, timeout time.Duration, argv ...string) ([]byte, []byte, error) {
	o := a.ops()
	if o == nil {
		return nil, nil, errors.New("gh and git run with the ticket routes, which this server lacks")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := o.command(ctx, argv...)
	cmd.Env = append(slices.Clone(cmd.Env), "GIT_TERMINAL_PROMPT=0", "GH_PROMPT_DISABLED=1")
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		err = fmt.Errorf("%s %w after %s", argv[0], errAskspaceTimeout, timeout)
	}
	return stdout.Bytes(), stderr.Bytes(), err
}

// git runs a git command that changes something in dir through the login shell: a fetch, a
// worktree's add, checkout or removal, a ref's removal. Its hooks are off (gitNoHooks): a checkout
// of the PR's tree must not run a hook the clone has, nor one the PR commits. Its error is git's
// last line on stderr, or its time limit.
func (a *askspaces) git(ctx context.Context, dir string, args ...string) error {
	_, stderr, err := a.runLogin(ctx, askspaceGitTimeout, append([]string{"git", "-c", gitNoHooks, "-C", dir}, args...)...)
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
	return textSnippet(cmp.Or(strings.TrimSpace(lines[len(lines)-1]), err.Error()))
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
	if pr.State != askspaceMerged || pr.MergeCommit == nil || !askspaceOidRe.MatchString(pr.MergeCommit.Oid) || pr.MergeCommit.Oid == pr.HeadRefOid {
		return ""
	}
	return pr.MergeCommit.Oid
}

// viewPR reads a pull request with gh pr view, which only reads: its number, title, state, base
// branch, head, author and merge commit. A base branch git could not take as an argument is refused.
func (a *askspaces) viewPR(ctx context.Context, t askspaceTarget) (askspaceGHPR, error) {
	stdout, stderr, err := a.runLogin(ctx, askspaceGHTimeout, "gh", "pr", "view", t.url, "--json", "number,title,state,baseRefName,headRefOid,author,mergeCommit")
	if errors.Is(err, errAskspaceTimeout) {
		return askspaceGHPR{}, fmt.Errorf("gh cannot read %s: %w", t.ref(), err)
	}
	var pr askspaceGHPR
	if jerr := json.Unmarshal(bytes.TrimSpace(stdout), &pr); jerr != nil || pr.Number == 0 {
		if err == nil {
			err = errNoGHAnswer
		}
		return askspaceGHPR{}, fmt.Errorf("gh cannot read %s: %s", t.ref(), ghFailure(t.host, errNoGHAnswer, stderr, err))
	}
	switch {
	case pr.Number != t.number:
		return askspaceGHPR{}, fmt.Errorf("gh answered pull request %d for %s", pr.Number, t.ref())
	case !askspaceBranch(pr.BaseRefName):
		return askspaceGHPR{}, fmt.Errorf("%s's base branch %q is no branch name Workbench fetches", t.ref(), pr.BaseRefName)
	case !askspaceOidRe.MatchString(pr.HeadRefOid):
		return askspaceGHPR{}, fmt.Errorf("gh gave %s no head commit", t.ref())
	}
	if !slices.Contains(askspaceStates, pr.State) {
		pr.State = ""
	}
	pr.Title = askspaceLine(pr.Title, maxAskspaceTitle)
	if pr.Author != nil {
		pr.Author.Login, pr.Author.Name = askspaceLine(pr.Author.Login, maxAskspaceTitle), askspaceLine(pr.Author.Name, maxAskspaceTitle)
	}
	return pr, nil
}

// ---- clones ----

// clones are the main clones the ticket routes know, as Create Workspace offers them.
func (a *askspaces) clones() []string {
	if o := a.ops(); o != nil {
		return o.mainClones()
	}
	return []string{}
}

// cloneFor finds the user's clone of a pull request's repo: the main clone named as the repo, in any
// letter case, whose origin is that repo. 404 without one, 409 for one whose origin is another repo,
// so that a PR is never fetched from where it is not.
func (a *askspaces) cloneFor(ctx context.Context, t askspaceTarget) (string, int, error) {
	src, clones := clonesFolder(a.s), a.clones()
	i := slices.IndexFunc(clones, func(c string) bool { return strings.EqualFold(c, t.repo) })
	switch {
	case i < 0 && src == "":
		return "", http.StatusNotFound, fmt.Errorf("no clone of %s: %w", t.repo, errNoClones)
	case i < 0:
		return "", http.StatusNotFound, fmt.Errorf("no clone of %s under %s: clone it there first", t.repo, tildePath(src))
	}
	clone := filepath.Join(src, clones[i])
	origin, err := gitRead(ctx, clone, "config", "--get", "remote."+askspaceRemote+".url")
	if err != nil || origin == "" {
		return "", http.StatusConflict, fmt.Errorf("%s has no %s remote to fetch %s from", tildePath(clone), askspaceRemote, t.ref())
	}
	switch got, err := repoSlug(origin); {
	case err != nil:
		return "", http.StatusConflict, fmt.Errorf("the %s of %s is no GitHub repo, so it has no %s", askspaceRemote, tildePath(clone), t.ref())
	case !strings.EqualFold(got, t.slug()):
		return "", http.StatusConflict, fmt.Errorf("the %s of %s is %s, not %s", askspaceRemote, tildePath(clone), got, t.slug())
	}
	return clone, 0, nil
}

// fetch fetches refspecs of origin into clone.
func (a *askspaces) fetch(ctx context.Context, clone string, specs ...string) error {
	if err := a.git(ctx, clone, append([]string{"fetch", "--quiet", "--no-tags", askspaceRemote}, specs...)...); err != nil {
		return fmt.Errorf("cannot fetch into %s: %w", tildePath(clone), err)
	}
	return nil
}

// askspaceBranchSpec is the refspec fetching branch of origin as refs/remotes/origin/<branch>.
func askspaceBranchSpec(branch string) string {
	return "+refs/heads/" + branch + ":refs/remotes/" + askspaceRemote + "/" + branch
}

// askspacePRRef is the ref a clone holds pull request n's head at, refs/workbench/pr/<n>.
func askspacePRRef(n int) string { return askspacePRRefs + "/" + strconv.Itoa(n) }

// fetchPR fetches a pull request's head into clone as its ref (askspacePRRef), with what its fork is
// found from: its base branch, as refs/remotes/origin/<base>, or once merged its merge commit, by
// its id, as the base branch may be gone. It answers the head and the fork, the commit where the
// head left the base (the merge commit's first parent then), which the PR's changes are compared
// with; "" when git finds none, as for unrelated histories.
func (a *askspaces) fetchPR(ctx context.Context, clone string, n int, pr askspaceGHPR) (head, fork string, err error) {
	pull := askspacePRRef(n)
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
		return "", "", fmt.Errorf("the fetch gave %s no commit at %s", tildePath(clone), pull)
	}
	if out, err := gitRead(ctx, clone, "merge-base", head, base); err == nil && askspaceOidRe.MatchString(out) {
		fork = out
	}
	return head, fork, nil
}

// askspaceCommit is the commit ref names in dir, "" when it names none.
func askspaceCommit(ctx context.Context, dir, ref string) string {
	out, err := gitRead(ctx, dir, "rev-parse", "--verify", "--quiet", "--end-of-options", ref+"^{commit}")
	if err != nil || !askspaceOidRe.MatchString(out) {
		return ""
	}
	return out
}

// askspaceDefaultBranch is the branch origin's HEAD names in clone, else main.
func askspaceDefaultBranch(ctx context.Context, clone string) string {
	ref, err := gitRead(ctx, clone, "symbolic-ref", "--quiet", "refs/remotes/"+askspaceRemote+"/HEAD")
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
func (a *askspaces) placeTree(ctx context.Context, clone, dir, commit, was string) askspaceResult {
	res := askspaceResult{Name: filepath.Base(clone), Path: dir}
	if _, err := os.Lstat(dir); errors.Is(err, fs.ErrNotExist) {
		if err := a.addTree(ctx, clone, dir, commit); err != nil {
			res.Outcome, res.Note = askspaceFailed, err.Error()
			return res
		}
		res.Outcome, res.Head = askspaceAdded, commit
		return res
	}
	head, why := a.treeState(ctx, clone, dir)
	res.Head = head
	switch {
	case why != "":
		res.Outcome, res.Note = askspaceKept, why
	case head == commit:
		res.Outcome = askspaceCurrent
	case head != was && !isAncestor(dir, head, commit):
		res.Outcome, res.Note = askspaceKept, "has commits of its own"
	default:
		if err := a.git(ctx, dir, "checkout", "--quiet", "--detach", commit); err != nil {
			res.Outcome, res.Note = askspaceFailed, "cannot be moved: "+err.Error()
			return res
		}
		res.Outcome, res.Head = askspaceMoved, commit
	}
	return res
}

// treeState is where the worktree dir of clone is, and why it may not move: no worktree of clone,
// uncommitted changes (untracked files among them, as git worktree remove counts them) or a branch
// checked out; why is "" for one that may.
func (a *askspaces) treeState(ctx context.Context, clone, dir string) (head, why string) {
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() || askspaceCommonDir(ctx, dir) != askspaceReal(filepath.Join(clone, ".git")) {
		return "", "is no worktree of " + tildePath(clone)
	}
	head = askspaceCommit(ctx, dir, "HEAD")
	status, err := gitRead(ctx, dir, "status", "--porcelain")
	switch {
	case err != nil || head == "":
		return head, "cannot be read by git"
	case status != "":
		return head, "has uncommitted changes"
	}
	if branch, err := gitRead(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil && branch != "" {
		return head, "is on branch " + branch
	}
	return head, ""
}

// addTree adds the worktree dir of clone, detached at commit. A worktree deleted by hand that clone
// still records at dir is cleared first: git worktree remove of a missing worktree drops its record
// alone.
func (a *askspaces) addTree(ctx context.Context, clone, dir, commit string) error {
	if askspaceRecorded(ctx, clone, dir) {
		if err := a.git(ctx, clone, "worktree", "remove", dir); err != nil {
			return fmt.Errorf("%s still records a worktree at %s: %w", tildePath(clone), tildePath(dir), err)
		}
	}
	if err := a.git(ctx, clone, "worktree", "add", "--quiet", "--detach", dir, commit); err != nil {
		return fmt.Errorf("cannot add the worktree: %w", err)
	}
	return nil
}

// askspaceRecorded reports whether clone records a worktree at dir.
func askspaceRecorded(ctx context.Context, clone, dir string) bool {
	out, err := gitRead(ctx, clone, "worktree", "list", "--porcelain")
	if err != nil {
		return false
	}
	want := askspaceReal(filepath.Dir(dir))
	for line := range strings.SplitSeq(out, "\n") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok && (filepath.Clean(p) == filepath.Clean(dir) ||
			filepath.Base(p) == filepath.Base(dir) && askspaceReal(filepath.Dir(p)) == want) {
			return true
		}
	}
	return false
}

// dropTree removes a worktree a space was just given, when the space fails after all.
func (a *askspaces) dropTree(ctx context.Context, clone, dir string) {
	if _, err := os.Lstat(dir); err != nil {
		return
	}
	if err := a.git(ctx, clone, "worktree", "remove", "--force", dir); err != nil {
		slog.Warn("cannot remove the worktree of a space left half made", "path", dir, "error", err)
	}
}

// ---- making and refreshing ----

// askspaceRequest is what POST /api/askspaces takes.
type askspaceRequest struct {
	Kind  string   `json:"kind"`
	URL   string   `json:"url"`
	Repos []string `json:"repos"`
	Key   string   `json:"key"`  // a review space's ticket
	URLs  []string `json:"urls"` // a review space's pull requests
}

// handleOpen is POST /api/askspaces {kind: "pr", url}, {kind: "main", repos} or {kind: "review", key,
// urls} (reviewspace.go): makes the space, or
// brings the one there up to date, and answers it with what became of each worktree asked for
// (askspaceAnswer). 400 for bad input, 404 for a PR whose repo has no clone, 409 for a clone whose
// origin is another repo, a folder of the space's name that is none, or a space being made,
// refreshed or removed meanwhile, 502 when gh or git failed (a main space answers 200 while one of
// its worktrees was placed, its results saying which failed). A space made in the request that
// fails is removed again.
func (a *askspaces) handleOpen(w http.ResponseWriter, r *http.Request) {
	in, err := readAskspaceRequest(r)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	spaces := a.s.cfg.spacesDir()
	if !filepath.IsAbs(spaces) || !isDir(spaces) {
		askspaceFail(w, http.StatusBadGateway, fmt.Errorf("spaces_dir %s is not a directory", spaces))
		return
	}
	ctx := context.WithoutCancel(r.Context())
	switch in.Kind {
	case askspaceKindPR:
		a.openPR(ctx, w, spaces, in.URL)
		return
	case askspaceKindReview:
		a.openReview(ctx, w, spaces, in.Key, in.URLs)
		return
	}
	repos, err := askspaceRepos(in.Repos, a.clones(), clonesFolder(a.s))
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	a.openMain(ctx, w, spaces, repos)
}

// readAskspaceRequest reads a request as JSON: a kind of pr, main or review.
func readAskspaceRequest(r *http.Request) (askspaceRequest, error) {
	var in askspaceRequest
	if err := askspaceDecode(r, &in); err != nil {
		return in, err
	}
	if in.Kind != askspaceKindPR && in.Kind != askspaceKindMain && in.Kind != askspaceKindReview {
		return in, fmt.Errorf("bad kind %q: pr, main or review", in.Kind)
	}
	return in, nil
}

// askspaceDecode reads a request's JSON body, at most maxAskspaceBody bytes, into v.
func askspaceDecode(r *http.Request, v any) error {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return errors.New("send the request as JSON")
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, maxAskspaceBody)).Decode(v); err != nil {
		return fmt.Errorf("bad JSON body: %w", err)
	}
	return nil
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
			return nil, noClone(repo, src)
		case dirs[askspaceSlug(repo)] != "":
			return nil, fmt.Errorf("%s and %s would share the folder %s", dirs[askspaceSlug(repo)], repo, askspaceSlug(repo))
		}
		dirs[askspaceSlug(repo)] = repo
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
func (a *askspaces) openPR(ctx context.Context, w http.ResponseWriter, spaces, rawURL string) {
	t, err := askspaceTargetOf(rawURL)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if !a.s.cfg.githubOn() {
		askspaceFail(w, http.StatusServiceUnavailable, errGitHubOff)
		return
	}
	name := t.name()
	if !a.claim(name) {
		askspaceFail(w, http.StatusConflict, fmt.Errorf("%s is being made, refreshed or removed", name))
		return
	}
	defer a.release(name)
	root := filepath.Join(spaces, name)
	mark, exists, err := a.existing(spaces, root, askspaceKindPR)
	if err == nil && exists && !strings.EqualFold(mark.URL, t.url) {
		err = fmt.Errorf("%s is the space of %s, not of %s", tildePath(root), mark.URL, t.url)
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
	now := rfc3339(a.now())
	if !exists {
		mark = askspaceMark{Kind: askspaceKindPR, Created: now, Trees: []askspaceTree{}}
		if err := a.makeRoot(root, mark); err != nil {
			askspaceFail(w, http.StatusBadGateway, err)
			return
		}
	} else {
		mark.Refreshed = now
	}
	mark.URL, mark.Repo, mark.Number, mark.Title, mark.State = t.url, t.slug(), t.number, pr.Title, pr.State
	mark.Base, mark.Fork = askspaceRemote+"/"+pr.BaseRefName, fork
	dir := filepath.Join(root, askspaceSlug(t.repo))
	was := ""
	if cur := mark.tree(filepath.Base(clone)); cur != nil {
		was = cur.Head
	}
	res := a.placeTree(ctx, clone, dir, head, was)
	if res.Outcome == askspaceFailed && !exists {
		a.dropRoot(ctx, root, map[string]string{dir: clone})
		askspaceFail(w, http.StatusBadGateway, fmt.Errorf("the PR space was not made: %s", res.Note))
		return
	}
	if res.Outcome != askspaceFailed && res.Outcome != askspaceKept {
		mark.setTree(askspaceTree{Name: filepath.Base(clone), Dir: filepath.Base(dir), Branch: pr.BaseRefName, Head: res.Head})
	}
	a.finish(w, root, mark, !exists, []askspaceResult{res})
}

// readPR reads pull request t with gh and fetches it into clone (viewPR, fetchPR): what a PR space,
// and each pull request of a review space, gets before its worktree is placed.
func (a *askspaces) readPR(ctx context.Context, clone string, t askspaceTarget) (pr askspaceGHPR, head, fork string, err error) {
	if pr, err = a.viewPR(ctx, t); err != nil {
		return askspaceGHPR{}, "", "", err
	}
	head, fork, err = a.fetchPR(ctx, clone, t.number, pr)
	return pr, head, fork, err
}

// openMain makes or refreshes the main space: for each repo, its default branch is fetched into its
// clone and its worktree put at origin's commit of it. The worktrees there for other repos stay.
func (a *askspaces) openMain(ctx context.Context, w http.ResponseWriter, spaces string, repos []string) {
	if !a.claim(askspaceMainName) {
		askspaceFail(w, http.StatusConflict, errors.New("the main space is being made, refreshed or removed"))
		return
	}
	defer a.release(askspaceMainName)
	root := filepath.Join(spaces, askspaceMainName)
	mark, exists, err := a.existing(spaces, root, askspaceKindMain)
	if err != nil {
		askspaceFail(w, http.StatusConflict, err)
		return
	}
	now := rfc3339(a.now())
	if !exists {
		mark = askspaceMark{Kind: askspaceKindMain, Created: now, Trees: []askspaceTree{}}
		if err := a.makeRoot(root, mark); err != nil {
			askspaceFail(w, http.StatusBadGateway, err)
			return
		}
	} else {
		mark.Refreshed = now
	}
	src := clonesFolder(a.s)
	results := make([]askspaceResult, 0, len(repos))
	added := map[string]string{} // worktree → clone, of those this request added
	placed := false
	for _, repo := range repos {
		clone, dir := filepath.Join(src, repo), filepath.Join(root, askspaceSlug(repo))
		branch := askspaceDefaultBranch(ctx, clone)
		res := askspaceResult{Name: repo, Path: dir, Outcome: askspaceFailed}
		if err := a.fetch(ctx, clone, askspaceBranchSpec(branch)); err != nil {
			res.Note = err.Error()
		} else if commit := askspaceCommit(ctx, clone, "refs/remotes/"+askspaceRemote+"/"+branch); commit == "" {
			res.Note = "the fetch gave it no commit at " + askspaceRemote + "/" + branch
		} else {
			was := ""
			if cur := mark.tree(repo); cur != nil {
				was = cur.Head
			}
			res = a.placeTree(ctx, clone, dir, commit, was)
		}
		switch res.Outcome {
		case askspaceAdded:
			added[dir] = clone
			fallthrough
		case askspaceMoved, askspaceCurrent:
			placed = true
			mark.setTree(askspaceTree{Name: repo, Dir: filepath.Base(dir), Branch: branch, Head: res.Head})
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
func (a *askspaces) existing(spaces, root, kind string) (askspaceMark, bool, error) {
	if _, err := os.Lstat(root); errors.Is(err, fs.ErrNotExist) {
		return askspaceMark{}, false, nil
	}
	m, ok := askspaceRoot(spaces, root)
	if !ok || m.Kind != kind {
		return askspaceMark{}, false, fmt.Errorf("%s exists and is no space Workbench made: move it away first", tildePath(root))
	}
	return m, true, nil
}

// makeRoot makes a space's folder with its marker, before its worktrees: a space whose request
// stopped half way is a space all the same, which opening it again completes.
func (a *askspaces) makeRoot(root string, m askspaceMark) error {
	if err := os.Mkdir(root, 0o755); err != nil {
		return fmt.Errorf("cannot make %s: %w", tildePath(root), err)
	}
	if err := askspaceWriteMark(root, m); err != nil {
		a.removeAll(root)
		return fmt.Errorf("cannot make %s: %w", tildePath(root), err)
	}
	return nil
}

// dropRoot removes a space made in a request that failed: the worktrees it was given, then its
// folder.
func (a *askspaces) dropRoot(ctx context.Context, root string, trees map[string]string) {
	for dir, clone := range trees {
		a.dropTree(ctx, clone, dir)
	}
	a.removeAll(root)
}

func (a *askspaces) removeAll(root string) {
	if err := os.RemoveAll(root); err != nil {
		slog.Warn("cannot remove a space left half made", "path", root, "error", err)
	}
}

// finish records a space made or refreshed: its marker, the journal's line, and discovery, which
// makes a new folder a workspace at once; then it answers the space.
func (a *askspaces) finish(w http.ResponseWriter, root string, mark askspaceMark, created bool, results []askspaceResult) {
	if err := askspaceWriteMark(root, mark); err != nil {
		slog.Warn("cannot record the space", "path", root, "error", err)
	}
	to := askspaceRefreshed
	if created {
		to = askspaceCreated
	}
	a.record(to, root, mark)
	a.s.discover()
	writeJSON(w, askspaceAnswer{askspaceMark: mark, Path: root, Project: a.projectOf(root), New: created, Results: results})
}

// askspaceProblems lists why worktrees failed: "api: cannot fetch…; web: …".
func askspaceProblems(results []askspaceResult) string {
	var out []string
	for _, r := range results {
		if r.Note != "" {
			out = append(out, r.Name+": "+r.Note)
		}
	}
	return strings.Join(out, "; ")
}

// projectOf is the id of the project at path, "" for none.
func (a *askspaces) projectOf(path string) string {
	a.s.mu.Lock()
	defer a.s.mu.Unlock()
	for id, p := range a.s.projects {
		if p.cfg.Path == path {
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
func (a *askspaces) handleLookup(w http.ResponseWriter, r *http.Request) {
	t, err := askspaceTargetOf(r.URL.Query().Get("url"))
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if !a.s.cfg.githubOn() {
		askspaceFail(w, http.StatusServiceUnavailable, errGitHubOff)
		return
	}
	ctx := r.Context()
	spaces := a.s.cfg.spacesDir()
	root := filepath.Join(spaces, t.name())
	mark, exists, err := a.existing(spaces, root, askspaceKindPR)
	if err == nil && exists && !strings.EqualFold(mark.URL, t.url) {
		err = fmt.Errorf("%s is the space of %s, not of %s", tildePath(root), mark.URL, t.url)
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
	out := askspaceLookup{URL: t.url, Ref: t.ref(), Repo: t.slug(), Number: t.number, Title: pr.Title, State: pr.State,
		Base: askspaceRemote + "/" + pr.BaseRefName, Head: pr.HeadRefOid, Clone: clone, Path: root, Worktree: filepath.Join(root, askspaceSlug(t.repo)), Exists: exists}
	if exists {
		if _, err := os.Lstat(out.Worktree); err == nil {
			_, out.Kept = a.treeState(ctx, clone, out.Worktree)
		}
	}
	writeJSON(w, out)
}

// ---- listing ----

// handleList is GET /api/askspaces: the workspaces that are ask spaces (askspaceRoot), by path, each
// with its mark. Their workspace tabs get the ask mark and open in the agent layout, and a PR
// space's Changes view compares with its base.
func (a *askspaces) handleList(w http.ResponseWriter, r *http.Request) {
	a.s.mu.Lock()
	roots := make([]askspaceListed, 0, len(a.s.projects))
	for id, p := range a.s.projects {
		roots = append(roots, askspaceListed{Path: p.cfg.Path, Project: id})
	}
	a.s.mu.Unlock()
	spaces := a.s.cfg.spacesDir()
	out := []askspaceListed{}
	for _, l := range roots {
		if m, ok := askspaceRoot(spaces, l.Path); ok {
			l.askspaceMark = m
			out = append(out, l)
		}
	}
	slices.SortFunc(out, func(x, y askspaceListed) int { return strings.Compare(x.Path, y.Path) })
	reviewSpaceAuthors(a.s, out)
	writeJSON(w, out)
}

// handleRepos is GET /api/askspaces/repos {repos}: the main clones a main space may hold, as Create
// Workspace offers them.
func (a *askspaces) handleRepos(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string][]string{"repos": a.clones()})
}

// ---- cleaning up ----

// askspaceRemoval is what POST /api/askspaces/remove takes.
type askspaceRemoval struct {
	Path  string `json:"path"`
	Force bool   `json:"force"`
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
// removed). It answers {path}.
func (a *askspaces) handleRemove(w http.ResponseWriter, r *http.Request) {
	var in askspaceRemoval
	if err := askspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	spaces := a.s.cfg.spacesDir()
	root := filepath.Clean(in.Path)
	mark, ok := askspaceRoot(spaces, root)
	if !filepath.IsAbs(in.Path) || !ok {
		askspaceFail(w, http.StatusBadRequest, fmt.Errorf("%s is no ask space", in.Path))
		return
	}
	name := filepath.Base(root)
	if !a.claim(name) {
		askspaceFail(w, http.StatusConflict, fmt.Errorf("%s is being made, refreshed or removed", name))
		return
	}
	defer a.release(name)
	ctx := context.WithoutCancel(r.Context())
	held, others := a.holdings(ctx, root)
	b := askspaceBlocksOf(held, others)
	if !in.Force && b.any() {
		writeJSONCode(w, http.StatusConflict, map[string]any{"error": b.text(),
			"dirty": askspaceList(b.dirty), "commits": askspaceList(b.unheld), "unreadable": askspaceList(b.unreadable), "others": askspaceList(b.others)})
		return
	}
	if err := a.removeSpace(ctx, root, mark, held, in.Force); err != nil {
		askspaceFail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, map[string]string{"path": root})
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
func (a *askspaces) removeSpace(ctx context.Context, root string, mark askspaceMark, held []askspaceHeld, force bool) error {
	spaces := a.s.cfg.spacesDir()
	for _, h := range held {
		if err := a.removeTree(ctx, h, force); err != nil {
			return err
		}
		for _, n := range mark.prsOf(filepath.Base(h.dir)) {
			if !a.prRefHeld(spaces, root, h.clone, n) {
				a.dropPRRef(ctx, h.clone, n)
			}
		}
	}
	if err := askspaceRemoveRoot(root, force); err != nil {
		return fmt.Errorf("the worktrees are gone, but not %s: %w", tildePath(root), err)
	}
	a.record(askspaceRemoved, root, mark)
	a.s.discover()
	return nil
}

// holdings sorts what a space's folder holds: its worktrees (real folders whose .git is a file), and
// the names of anything else but its marker and leftovers (askspaceLeftovers).
func (a *askspaces) holdings(ctx context.Context, root string) ([]askspaceHeld, []string) {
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
		if common := askspaceCommonDir(ctx, dir); filepath.Base(common) == ".git" {
			h.clone = filepath.Dir(common)
		}
		status, err := gitRead(ctx, dir, "status", "--porcelain")
		h.dirty = err != nil || status != ""
		holder, err := gitRead(ctx, dir, "for-each-ref", "--contains", "HEAD", "--count=1", "--format=%(refname)", "refs/heads", "refs/remotes", askspacePRRefs, legacyNameAskspacePRRefs)
		h.unheld = err != nil || holder == ""
		held = append(held, h)
	}
	return held, others
}

// removeTree removes a worktree of a space with git worktree remove in its clone, forced when asked;
// one whose clone git cannot tell any more is removed as a folder, forced only.
func (a *askspaces) removeTree(ctx context.Context, h askspaceHeld, force bool) error {
	if h.clone == "" {
		if err := os.RemoveAll(h.dir); err != nil {
			return fmt.Errorf("cannot remove %s: %w", tildePath(h.dir), err)
		}
		return nil
	}
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	if err := a.git(ctx, h.clone, append(args, h.dir)...); err != nil {
		return fmt.Errorf("cannot remove the worktree %s: %w", tildePath(h.dir), err)
	}
	return nil
}

// dropPRRef removes pull request n's ref (askspacePRRef) from clone once the PR space's worktree is
// gone, which it was fetched for, and the ref a space made before the rename had. A clone git cannot
// tell any more has none to remove; a ref that cannot go stays, logged, the space removed all the same.
func (a *askspaces) dropPRRef(ctx context.Context, clone string, n int) {
	if clone == "" || n < 1 || n > maxAskspacePR {
		return
	}
	for _, ref := range []string{askspacePRRef(n), legacyNameAskspacePRRefs + "/" + strconv.Itoa(n)} {
		if err := a.git(ctx, clone, "update-ref", "-d", ref); err != nil {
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
	for _, name := range dirNames(root) {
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
		why = append(why, taskspaceJoin(dirty)+" "+askspaceHas(len(dirty))+" uncommitted changes")
	}
	if len(unheld) > 0 {
		why = append(why, taskspaceJoin(unheld)+" "+askspaceHas(len(unheld))+" commits no branch holds")
	}
	if len(unreadable) > 0 {
		why = append(why, "git cannot read "+taskspaceJoin(unreadable))
	}
	if len(others) > 0 {
		why = append(why, "the folder also holds "+taskspaceJoin(others))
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
func (a *askspaces) record(to, path string, mark askspaceMark) {
	line := journalLine{At: rfc3339(a.now()), Kind: askspaceJournalKind, To: to, Path: path, URL: mark.URL}
	if mark.Key != "" {
		line.Key = &mark.Key
	}
	if err := journalAppend(journalDir(a.s.cfg), line); err != nil {
		slog.Warn("cannot write the journal's line", "kind", askspaceJournalKind, "path", path, "error", err)
	}
}

// askspaceFail answers an error as JSON, {error}, logging those of the server's side as httpErr does.
func askspaceFail(w http.ResponseWriter, code int, err error) {
	if code >= http.StatusInternalServerError {
		slog.Warn("request failed", "code", code, "error", err)
	}
	writeJSONCode(w, code, map[string]string{"error": err.Error()})
}

// prsOf are the numbers of the pull requests whose head the worktree in the folder dir of m was
// fetched for: a PR space's PR, a review space's PR of that folder, none for the main space.
func (m *askspaceMark) prsOf(dir string) []int {
	switch m.Kind {
	case askspaceKindPR:
		if m.Number > 0 {
			return []int{m.Number}
		}
	case askspaceKindReview:
		for _, pr := range m.PRs {
			if pr.Dir == dir && pr.Number > 0 {
				return []int{pr.Number}
			}
		}
	}
	return nil
}

// putTree records where a review space's worktree was put: its entry by folder replaced, or added in
// the folders' order, as two pull requests of one repo have worktrees of one clone.
func (m *askspaceMark) putTree(t askspaceTree) {
	if cur := m.treeAt(t.Dir); cur != nil {
		*cur = t
		return
	}
	m.Trees = append(m.Trees, t)
	slices.SortFunc(m.Trees, func(x, y askspaceTree) int { return strings.Compare(x.Dir, y.Dir) })
}

// treeAt is the worktree of m in the folder dir, nil for none.
func (m *askspaceMark) treeAt(dir string) *askspaceTree {
	for i := range m.Trees {
		if m.Trees[i].Dir == dir {
			return &m.Trees[i]
		}
	}
	return nil
}

// dir is the worktree folder of the pull request in a review space: <repo>-<n>.
func (t askspaceTarget) dir() string { return askspaceSlug(t.repo) + "-" + strconv.Itoa(t.number) }

// handleRunReviewer is POST /api/askspaces/review/run {path, cols, rows}: starts the reviewer of the
// review space at path, a terminal session of the space running claude at its root on the review_prs
// operation's message, named as a Claude session of the workspace is (<project>-<n>), and answers
// {name}. 400 for a path that is no review space, 409 for one with no pull request yet, 500 when the
// operation cannot word its message (its prompt file gone or wrong) or tmux fails, 503 without the
// terminals.
func (a *askspaces) handleRunReviewer(w http.ResponseWriter, r *http.Request) {
	var in askspaceRun
	if err := askspaceDecode(r, &in); err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	root := filepath.Clean(in.Path)
	mark, ok := askspaceRoot(a.s.cfg.spacesDir(), root)
	if !filepath.IsAbs(in.Path) || !ok || mark.Kind != askspaceKindReview {
		askspaceFail(w, http.StatusBadRequest, fmt.Errorf("%s is no review space", in.Path))
		return
	}
	if len(mark.PRs) == 0 {
		askspaceFail(w, http.StatusConflict, fmt.Errorf("%s holds no pull request to review yet", filepath.Base(root)))
		return
	}
	msg, err := a.s.cfg.reviewPRsMessage(mark.Key, root, mark.Title, mark.PRs)
	if err != nil {
		askspaceFail(w, http.StatusInternalServerError, err)
		return
	}
	o := a.ops()
	if o == nil || o.term == nil {
		askspaceFail(w, http.StatusServiceUnavailable, errors.New("the reviewer runs in a terminal, and this server has none"))
		return
	}
	name, err := o.term.startClaude(root, msg, in.Cols, in.Rows)
	if err != nil {
		askspaceFail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, map[string]string{"name": name})
}

// openReview makes or refreshes the review space of ticket key with the pull requests urls: those it
// holds already and those asked for, each read with gh, fetched into the clone of its repo and its
// worktree put at its head, its marker entry recording its base and fork. Every repo must have its
// clone before anything is fetched (404, or 409 for a clone of another repo). A PR that fails stays
// out of the marker, its result saying why; a space made in the request none of whose worktrees was
// placed is removed again (502). 503 while GitHub is off.
func (a *askspaces) openReview(ctx context.Context, w http.ResponseWriter, spaces, rawKey string, urls []string) {
	key, err := askspaceRevKey(rawKey)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	asked, err := askspaceRevTargets(urls)
	if err != nil {
		askspaceFail(w, http.StatusBadRequest, err)
		return
	}
	if !a.s.cfg.githubOn() {
		askspaceFail(w, http.StatusServiceUnavailable, errGitHubOff)
		return
	}
	name := askspaceRevName(key)
	if !a.claim(name) {
		askspaceFail(w, http.StatusConflict, fmt.Errorf("%s is being made, refreshed or removed", name))
		return
	}
	defer a.release(name)
	root := filepath.Join(spaces, name)
	mark, exists, err := a.existing(spaces, root, askspaceKindReview)
	if err == nil && exists && !strings.EqualFold(mark.Key, key) {
		err = fmt.Errorf("%s is the review space of %s, not of %s", tildePath(root), mark.Key, key)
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
	now := rfc3339(a.now())
	if !exists {
		mark = askspaceMark{Kind: askspaceKindReview, Key: key, Created: now, Trees: []askspaceTree{}}
		if err := a.makeRoot(root, mark); err != nil {
			askspaceFail(w, http.StatusBadGateway, err)
			return
		}
	} else {
		mark.Refreshed = now
	}
	results := make([]askspaceResult, 0, len(targets))
	added := map[string]string{} // worktree → clone, of those this request added
	placed := false
	for i, t := range targets {
		res, ok := a.placeReviewPR(ctx, &mark, root, clones[i], t)
		if res.Outcome == askspaceAdded {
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
	first := ""
	if len(mark.PRs) > 0 {
		first = mark.PRs[0].Title
	}
	if o := a.ops(); o != nil && jiraKeyRe.MatchString(key) {
		mark.Title = cmp.Or(o.jira.knownSummary(key), mark.Title)
	}
	mark.Title = askspaceLine(cmp.Or(mark.Title, first), maxAskspaceTitle)
	a.finish(w, root, mark, !exists, results)
}

// placeReviewPR reads pull request t, fetches it into clone and puts its worktree in the review space
// at root at its head, as a PR space's (readPR, placeTree), recording it in mark: its entry in prs,
// added once its worktree was placed and brought up to date with what gh and the fetch found whether
// its worktree moved or was kept (one whose fetch failed keeps the entry it had), its head the commit
// the worktree is at (a kept one's where it was put before), and its tree. ok reports a worktree at
// the PR's head.
func (a *askspaces) placeReviewPR(ctx context.Context, mark *askspaceMark, root, clone string, t askspaceTarget) (askspaceResult, bool) {
	dir := filepath.Join(root, t.dir())
	pr, head, fork, err := a.readPR(ctx, clone, t)
	if err != nil {
		return askspaceResult{Name: t.dir(), Path: dir, Outcome: askspaceFailed, Note: err.Error()}, false
	}
	was := ""
	if cur := mark.treeAt(t.dir()); cur != nil {
		was = cur.Head
	}
	res := a.placeTree(ctx, clone, dir, head, was)
	res.Name = t.dir()
	ok := res.Outcome == askspaceAdded || res.Outcome == askspaceMoved || res.Outcome == askspaceCurrent
	i := slices.IndexFunc(mark.PRs, func(p askspaceReviewPR) bool { return p.Dir == t.dir() })
	if !ok && i < 0 {
		return res, false
	}
	entry := askspaceReviewPR{URL: t.url, Repo: t.slug(), Number: t.number, Title: pr.Title, State: pr.State,
		Base: askspaceRemote + "/" + pr.BaseRefName, Fork: fork, Dir: t.dir(), Head: res.Head}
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
		mark.putTree(askspaceTree{Name: filepath.Base(clone), Dir: t.dir(), Branch: pr.BaseRefName, Head: res.Head})
	}
	return res, ok
}

// prRefHeld reports whether a space of spaces other than root holds a worktree of clone at pull
// request n, a PR space or a review space, whose ref of the PR's head a clean up of root then leaves.
func (a *askspaces) prRefHeld(spaces, root, clone string, n int) bool {
	name := filepath.Base(clone)
	for _, entry := range dirNames(spaces) {
		other := filepath.Join(spaces, entry)
		m, ok := askspaceRoot(spaces, other)
		if other == root || !ok {
			continue
		}
		for _, t := range m.Trees {
			if t.Name == name && slices.Contains(m.prsOf(t.Dir), n) {
				return true
			}
		}
	}
	return false
}
