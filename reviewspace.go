//go:build darwin || linux

package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// A review space is the ask space of a ticket's pull requests, other people's to review:
// <spaces_dir>/review-<key in lower case>/, holding a detached worktree per PR at its head, in the
// folder <repo>-<n> (askspaceSlug of the repo's name, then its number). Each PR is read, fetched
// into the user's clone of its repo and placed as a PR space's is (readPR, placeTree), and its
// changes are compared with its own fork, kept in the marker's prs (workspaceRepoBaseHooks: the
// Changes view, GET /api/file/base, the agent's snapshot and a walkthrough's diff). Its code is the
// PRs' authors': walkthroughs run no git there and its agent only reads, as in a PR space
// (askspacePR).
//   - POST /api/askspaces {kind: "review", key, urls} makes it, or brings the one there up to date:
//     the PRs it holds already and those asked for, a PR not there yet added.
//   - POST /api/askspaces/review/run {path, cols, rows} starts the reviewer: a terminal session
//     running claude at the space's root, never in a worktree (whose .claude/ and .mcp.json are the
//     PR's), on the review_prs operation's message (operations.go).

func init() {
	workspaceRepoBaseHooks = append(workspaceRepoBaseHooks, askspaceReviewBases)
}

// askspaceReviewPR is a pull request of a review space, as its marker's prs list it.
type askspaceReviewPR struct {
	URL    string `json:"url"`
	Repo   string `json:"repo"` // as gh names it: OWNER/REPO, HOST/OWNER/REPO off github.com
	Number int    `json:"number"`
	Title  string `json:"title"`
	State  string `json:"state"`          // OPEN, CLOSED or MERGED, as gh read it last
	Base   string `json:"base"`           // its base branch as origin's ref, origin/<base branch>
	Fork   string `json:"fork,omitempty"` // the commit its changes are compared with, as a PR space's fork
	Dir    string `json:"dir"`            // its worktree's folder in the space, <repo>-<n>
	Head   string `json:"head"`           // the commit its worktree was put at last: its head as fetched then

	// Its author as gh read it last: the GitHub login, and the name on its profile, "" for none.
	// A space made before Workbench kept them lists the login the review list read (handleList).
	Author     string `json:"author,omitempty"`
	AuthorName string `json:"authorName,omitempty"`
}

// askspaceRevName is the folder of the review space of ticket key: review-<key in lower case>.
func askspaceRevName(key string) string { return askspaceRevPrefix + strings.ToLower(key) }

// askspaceRevKey checks a review space's ticket: a Jira key or a no-ticket key, whose folder name is
// one askspaceKindOf takes.
func askspaceRevKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if !jiraKeyRe.MatchString(key) && !isNoTicketKey(key) || !askspaceRevNameRe.MatchString(askspaceRevName(key)) || len(key) > 64 {
		return "", fmt.Errorf("bad ticket key %q: a Jira key such as ABC-12, or nt-<slug>", raw)
	}
	return key, nil
}

// dir is the worktree folder of the pull request in a review space: <repo>-<n>.
func (t askspaceTarget) dir() string { return askspaceSlug(t.repo) + "-" + strconv.Itoa(t.number) }

// askspaceRevTargets checks the pull requests a review space asks for: 1 to maxAskspacePRs links, as a
// PR space takes one, each once (as rebuilt), no two whose worktrees would share a folder.
func askspaceRevTargets(urls []string) ([]askspaceTarget, error) {
	var out []askspaceTarget
	dirs := map[string]string{}
	for _, raw := range urls {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		t, err := askspaceTargetOf(raw)
		if err != nil {
			return nil, err
		}
		switch had := dirs[t.dir()]; {
		case strings.EqualFold(had, t.url):
			continue
		case had != "":
			return nil, fmt.Errorf("%s and %s would share the folder %s", had, t.url, t.dir())
		}
		dirs[t.dir()] = t.url
		out = append(out, t)
	}
	switch {
	case len(out) == 0:
		return nil, errors.New("give the ticket's pull requests: 1 or more links")
	case len(out) > maxAskspacePRs:
		return nil, fmt.Errorf("%d pull requests, at most %d", len(out), maxAskspacePRs)
	}
	return out, nil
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

// askspaceRevAll are the pull requests a review space brings up to date: those its marker lists, in
// its order, then those asked for that it has not, at most maxAskspacePRs.
func askspaceRevAll(held []askspaceReviewPR, asked []askspaceTarget) ([]askspaceTarget, error) {
	var out []askspaceTarget
	dirs := map[string]bool{}
	for _, pr := range held {
		if t, err := askspaceTargetOf(pr.URL); err == nil && !dirs[t.dir()] {
			dirs[t.dir()] = true
			out = append(out, t)
		}
	}
	for _, t := range asked {
		if !dirs[t.dir()] {
			dirs[t.dir()] = true
			out = append(out, t)
		}
	}
	if len(out) > maxAskspacePRs {
		return nil, fmt.Errorf("the space would hold %d pull requests, at most %d", len(out), maxAskspacePRs)
	}
	return out, nil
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

// treeAt is the worktree of m in the folder dir, nil for none.
func (m *askspaceMark) treeAt(dir string) *askspaceTree {
	for i := range m.Trees {
		if m.Trees[i].Dir == dir {
			return &m.Trees[i]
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

// askspaceReviewBases are the bases of the review space at root (workspaceRepoBaseHooks): each PR's
// worktree compared with the PR's fork, labelled with its base, origin/<base>; nil for any other
// root. Only the marker names them, never a file a repo commits; a PR whose fork git found none of
// keeps the default bases.
func askspaceReviewBases(s *server, root string) map[string]namedBase {
	m, ok := askspaceRoot(s.cfg.spacesDir(), root)
	if !ok || m.Kind != askspaceKindReview {
		return nil
	}
	out := map[string]namedBase{}
	for _, pr := range m.PRs {
		if askspaceOidRe.MatchString(pr.Fork) && askspaceSlugDir(pr.Dir) {
			out[pr.Dir] = namedBase{Base: pr.Fork, Label: pr.Base}
		}
	}
	return out
}

// askspaceSlugDir reports whether dir is a worktree's folder name a review space gives: kebab case,
// ending in the PR's number.
func askspaceSlugDir(dir string) bool {
	i := strings.LastIndexByte(dir, '-')
	n, err := strconv.Atoi(dir[i+1:])
	return i > 0 && err == nil && n > 0 && askspaceSlug(dir) == dir
}

// reviewSpacePR maps a review space's workspace-relative file path ("api-175/pkg/x.go") to its PR: the
// marker's entry whose worktree holds it, and the file's path in the repo, with slashes
// ("pkg/x.go"). An absolute path inside root is taken too. ok is false for a root that is no review
// space of spaces, a path outside every PR's worktree, or the worktree's folder itself.
func reviewSpacePR(spaces, root, file string) (pr askspaceReviewPR, inRepo string, ok bool) {
	m, isSpace := askspaceRoot(spaces, root)
	if !isSpace || m.Kind != askspaceKindReview {
		return askspaceReviewPR{}, "", false
	}
	if filepath.IsAbs(file) {
		rel, err := filepath.Rel(root, file)
		if err != nil {
			return askspaceReviewPR{}, "", false
		}
		file = rel
	}
	clean := path.Clean(filepath.ToSlash(file))
	dir, rest, cut := strings.Cut(clean, "/")
	if !cut || rest == "" || dir == ".." || strings.HasPrefix(clean, "/") {
		return askspaceReviewPR{}, "", false
	}
	i := slices.IndexFunc(m.PRs, func(p askspaceReviewPR) bool { return p.Dir == dir })
	if i < 0 {
		return askspaceReviewPR{}, "", false
	}
	return m.PRs[i], rest, true
}

// reviewSpacePRs is a review space's ticket key and PRs, from its marker, in its order; false for a
// root that is no review space of spaces (askspaceRoot).
func reviewSpacePRs(spaces, root string) (key string, prs []askspaceReviewPR, ok bool) {
	m, isSpace := askspaceRoot(spaces, root)
	if !isSpace || m.Kind != askspaceKindReview {
		return "", nil, false
	}
	return m.Key, slices.Clone(m.PRs), true
}

// reviewSpaceAuthors gives the PRs of the review spaces listed that name no author (their spaces made
// before Workbench kept it) the author the review list holds for them: what its last fetch read or
// its cache kept, never fetched for. They stay without one when the review list has no such PR.
func reviewSpaceAuthors(s *server, listed []askspaceListed) {
	var authors map[string]string
	for i := range listed {
		for j := range listed[i].PRs {
			pr := &listed[i].PRs[j]
			if pr.Author != "" {
				continue
			}
			if authors == nil {
				authors = reviewListAuthors(s)
			}
			pr.Author = authors[reviewsPRKey(pr.Repo, pr.Number)]
		}
	}
}

// ---- the reviewer

// reviewPRLines are a review space's pull requests as the reviewer's message names them.
func reviewPRLines(prs []askspaceReviewPR) []reviewPRLine {
	out := make([]reviewPRLine, len(prs))
	for i, pr := range prs {
		repo := pr.Repo[strings.LastIndexByte(pr.Repo, '/')+1:]
		out[i] = reviewPRLine{url: pr.URL, ref: repo + "#" + strconv.Itoa(pr.Number), title: pr.Title, dir: pr.Dir, base: pr.Base, fork: pr.Fork}
	}
	return out
}

// reviewPRsMessage is what the reviewer of the review space at space is told, ticket key's pull
// requests prs (title the space's): the review_prs operation's message (operations.go's reviewPRs).
func (c *config) reviewPRsMessage(key, space, title string, prs []askspaceReviewPR) (string, error) {
	return c.reviewPRs(keyOf(key), space, title, reviewPRLines(prs))
}

// askspaceRun is what POST /api/askspaces/review/run takes.
type askspaceRun struct {
	Path string `json:"path"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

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

// startClaude starts an ad-hoc Claude session of the workspace at root, as POST /api/sessions does
// one, working at root and starting on prompt; it answers the session's name. Its launch, which holds
// the prompt, is not kept: a resume continues its conversation with --resume.
func (tm *terminals) startClaude(root, prompt string, cols, rows int) (string, error) {
	if err := tm.ready(); err != nil {
		return "", err
	}
	if cols <= 0 || rows <= 0 {
		cols, rows = termSize("", "")
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	base, ticket := tm.sessionBase(root)
	name, err := tm.adhocName(sessionClaude, base, kindSuffix[sessionClaude])
	if err != nil {
		return "", err
	}
	id := newUUID()
	argv := withArgs(adhocArgv(sessionClaude, name, id, tm.shell, tm.claude, tm.codex), promptArgs(prompt)...)
	n := newSessionCmd{name: name, dir: root, cols: cols, rows: rows, env: agentEnv, argv: argv,
		tags: sessionTags(root, ticket, sessionClaude, adhocRole, id, nil), keepDead: true}
	if err := tm.tmux.newSession(n); err != nil {
		return "", err
	}
	return name, nil
}
