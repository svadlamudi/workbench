package review

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/git"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/server"
)

const (
	RoundRefPrefix        = "refs/workbench/rounds/"
	roundSnapTimeout      = 30 * time.Second
	roundSnapMaxUntracked = 1 << 20 // bytes: a larger untracked file is left out of a snapshot
	roundSnapMaxFiles     = 2000    // untracked files a snapshot takes at most
	roundDiffMaxFiles     = 400     // files a repo's changes list at most
)

// roundSnapEnviron is the environment snapshot commits are made in: a fixed author, so a repo without
// an identity configured makes them too.
func roundSnapEnviron(index string) []string {
	return append(git.GitToolEnviron(), "GIT_INDEX_FILE="+index,
		"GIT_AUTHOR_NAME=Workbench", "GIT_AUTHOR_EMAIL=workbench@localhost",
		"GIT_COMMITTER_NAME=Workbench", "GIT_COMMITTER_EMAIL=workbench@localhost")
}

// snapGit runs git in dir with a scratch index, input on its standard input.
func snapGit(ctx context.Context, dir, index string, input []byte, args ...string) ([]byte, error) {
	cmd := git.GitToolCmd(ctx, dir, args...)
	cmd.Env = roundSnapEnviron(index)
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return out, git.AsGitError(err, stderr.String())
	}
	return out, nil
}

// snapshotTree writes the tree of dir's work tree as it stands, into a scratch copy of its index so
// the real one is never touched, and answers it with HEAD ("" before the first commit).
func snapshotTree(ctx context.Context, dir string) (tree, head string, err error) {
	ctx, cancel := context.WithTimeout(ctx, roundSnapTimeout)
	defer cancel()
	out, err := git.GitTool(ctx, dir, nil, "rev-parse", "--path-format=absolute", "--git-path", "index")
	if err != nil {
		return "", "", err
	}
	scratch, err := os.CreateTemp("", "workbench-round-index-*")
	if err != nil {
		return "", "", err
	}
	index := scratch.Name()
	defer os.Remove(index)
	real, err := os.Open(strings.TrimSpace(string(out)))
	missing := errors.Is(err, os.ErrNotExist)
	var mtime time.Time
	if err == nil {
		if fi, serr := real.Stat(); serr == nil {
			mtime = fi.ModTime()
		}
		_, err = io.Copy(scratch, real)
		real.Close()
	} else if missing {
		err = nil
	}
	if cerr := scratch.Close(); err == nil {
		err = cerr
	}
	switch {
	case err == nil && missing: // no index yet: git starts one, where an empty file is a broken one
		err = os.Remove(index)
	case err == nil && !mtime.IsZero():
		// the copy keeps the index's time: git takes an entry whose file changed no later than its
		// index was written as racily clean and reads the file, which a copy written now would skip
		err = os.Chtimes(index, mtime, mtime)
	}
	if err != nil {
		return "", "", err
	}
	if h, herr := git.GitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); herr == nil {
		head = strings.TrimSpace(string(h))
	}
	if _, err := snapGit(ctx, dir, index, nil, "add", "--update"); err != nil {
		return "", "", err
	}
	if extra := untrackedToTake(ctx, dir, index); len(extra) > 0 {
		input := []byte(strings.Join(extra, "\x00") + "\x00")
		if _, err := snapGit(ctx, dir, index, input, "add", "--pathspec-from-file=-", "--pathspec-file-nul", "--"); err != nil {
			return "", "", err
		}
	}
	t, err := snapGit(ctx, dir, index, nil, "write-tree")
	if err != nil {
		return "", "", err
	}
	return strings.TrimSpace(string(t)), head, nil
}

// untrackedToTake lists the untracked files of dir git does not ignore that a snapshot takes: those
// up to roundSnapMaxUntracked bytes, the first roundSnapMaxFiles.
func untrackedToTake(ctx context.Context, dir, index string) []string {
	out, err := snapGit(ctx, dir, index, nil, "ls-files", "-z", "--others", "--exclude-standard")
	if err != nil {
		return nil
	}
	var take []string
	for _, rel := range strings.Split(string(out), "\x00") {
		if rel == "" || len(take) == roundSnapMaxFiles {
			continue
		}
		if fi, err := os.Lstat(filepath.Join(dir, filepath.FromSlash(rel))); err == nil && fi.Size() <= roundSnapMaxUntracked {
			take = append(take, rel)
		}
	}
	return take
}

// snapshotCommit commits dir's work tree as it stands (snapshotTree), HEAD its parent, and keeps it
// with ref.
func snapshotCommit(ctx context.Context, dir, ref, message string) (string, error) {
	tree, head, err := snapshotTree(ctx, dir)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, roundSnapTimeout)
	defer cancel()
	args := []string{"commit-tree", "--no-gpg-sign", tree, "-m", message}
	if head != "" {
		args = append(args, "-p", head)
	}
	out, err := snapGit(ctx, dir, os.DevNull, nil, args...)
	if err != nil {
		return "", err
	}
	commit := strings.TrimSpace(string(out))
	if _, err := git.GitTool(ctx, dir, nil, "update-ref", ref, commit); err != nil {
		return "", err
	}
	return commit, nil
}

// roundRef is the ref that keeps round n's snapshot of the work tree at dir: per worktree, as the
// worktrees of a repo share its refs.
func roundRef(ctx context.Context, dir string, n int) (string, error) {
	out, err := git.GitTool(ctx, dir, nil, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(strings.TrimSpace(string(out))))
	return RoundRefPrefix + hex.EncodeToString(sum[:])[:16] + "/" + strconv.Itoa(n), nil
}

// workspaceRepos lists the git repos of a workspace, their directories in it with slashes ("" for
// its root); none outside a project.
func (rv *Reviews) workspaceRepos(ctx context.Context, ws string) []string {
	p := rv.projectAt(ws)
	if p == nil {
		return nil
	}
	p.StartIndexing()
	server.WaitFirstIndex(ctx, p, server.ChangesIndexWait)
	p.Mu.RLock()
	defer p.Mu.RUnlock()
	repos := make([]string, 0, len(p.Git))
	for rel := range p.Git {
		repos = append(repos, filepath.ToSlash(rel))
	}
	return repos
}

// snapRound snapshots each repo of the workspace for round n, just recorded, and keeps the commits
// with the round. A repo that cannot be snapshot is left out, and said in the log: the round goes out
// all the same.
func (rv *Reviews) snapRound(ctx context.Context, ws string, n int) {
	var warm func() // the previous round's changes to cache, once the lock is let go
	defer func() {
		if warm != nil {
			warm()
		}
	}()
	snaps := map[string]string{}
	var refs []snapRef
	for _, repo := range rv.workspaceRepos(ctx, ws) {
		dir := filepath.Join(ws, filepath.FromSlash(repo))
		ref, err := roundRef(ctx, dir, n)
		var common []byte
		if err == nil {
			common, err = git.GitTool(ctx, dir, nil, "rev-parse", "--path-format=absolute", "--git-common-dir")
		}
		if err == nil {
			snaps[repo], err = snapshotCommit(ctx, dir, ref, fmt.Sprintf("Workbench: review round %d of %s", n, ws))
		}
		if err != nil {
			delete(snaps, repo)
			slog.Warn("cannot snapshot a repo for a review round", "workspace", ws, "repo", repo, "round", n, "error", err)
			continue
		}
		refs = append(refs, snapRef{Git: strings.TrimSpace(string(common)), Ref: ref})
	}
	if len(snaps) == 0 {
		return
	}
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	cur := rv.load(ws)
	if cur == nil {
		return
	}
	at := cur.roundAt(n)
	if at < 0 {
		return
	}
	next := cur.clone()
	next.Rounds[at].Snapshots, next.Rounds[at].SnapRefs = snaps, refs
	if err := rv.Put(next); err != nil {
		slog.Warn("cannot keep a review round's snapshots", "workspace", ws, "round", n, "error", err)
		return
	}
	if prev := at - 1; prev >= 0 && len(next.Rounds[prev].Snapshots) > 0 {
		from, rounds := next.Rounds[prev].N, next.clone().Rounds
		warm = func() { rv.diffRounds(ctx, ws, rounds, from, n) }
	}
}

// RoundCache is the folder caching the changes after each of a workspace's rounds; "" for reviews
// kept in memory alone.
func (rv *Reviews) RoundCache(ws string) string {
	if rv.Dir == "" {
		return ""
	}
	return roundCacheOf(rv.File(ws))
}

// roundCacheOf is the round cache of the review kept in file.
func roundCacheOf(file string) string { return strings.TrimSuffix(file, ".json") + ".rounds" }

// cachedRepoChange is a repo's changes after a round as its cache file keeps them, with the key they
// hold for.
type cachedRepoChange struct {
	Key    string          `json:"key"`
	Change roundRepoChange `json:"change"`
}

func RoundCacheFile(dir string, from, to int, repo string) string {
	sum := sha256.Sum256([]byte(repo))
	return filepath.Join(dir, strconv.Itoa(from)+"-"+strconv.Itoa(to)+"-"+hex.EncodeToString(sum[:])[:12]+".json")
}

// workFingerprint sums up a repo's work tree as it stands, cheaply: HEAD, `git status` (staged blobs
// included), and the size and modification time of each file it lists. It changes whenever what a
// snapshot of the work tree would hold does; "" when git cannot tell.
func workFingerprint(ctx context.Context, dir string) string {
	head, _ := git.GitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", "HEAD")
	st, err := git.GitTool(ctx, dir, nil, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=dirty")
	if err != nil {
		return ""
	}
	h := sha256.New()
	h.Write(head)
	h.Write(st)
	git.StatusStats(h, dir, st)
	return hex.EncodeToString(h.Sum(nil))
}

// snapRef is a ref keeping a round's snapshot of a repo, with the git directory it is in: the repo's
// common one, which outlives a worktree of it removed.
type snapRef struct {
	Git string `json:"git"`
	Ref string `json:"ref"`
}

// SnapRefs lists the refs keeping the snapshots of a workspace's rounds.
func (rv *Reviews) SnapRefs(ws string) []snapRef {
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	var refs []snapRef
	if r := rv.load(ws); r != nil {
		for _, rd := range r.Rounds {
			refs = append(refs, rd.SnapRefs...)
		}
	}
	return refs
}

// DropSnapshots deletes the refs keeping rounds' snapshots, so that git may collect them, and answers
// how many it deleted; one whose git directory is gone went with it, and a ref not Workbench's is left
// alone.
func DropSnapshots(ctx context.Context, refs []snapRef) (dropped int, err error) {
	ctx, cancel := context.WithTimeout(ctx, roundSnapTimeout)
	defer cancel()
	for _, r := range refs {
		if !strings.HasPrefix(r.Ref, RoundRefPrefix) || !filepath.IsAbs(r.Git) {
			continue
		}
		if _, serr := os.Stat(r.Git); serr != nil {
			continue
		}
		if _, derr := git.GitTool(ctx, r.Git, nil, "--git-dir="+r.Git, "update-ref", "-d", r.Ref); derr != nil {
			err = errors.Join(err, fmt.Errorf("%s in %s: %w", r.Ref, r.Git, derr))
			continue
		}
		dropped++
	}
	return dropped, err
}

// RoundChanges is what GET /api/reviews/rounds/changes answers: what changed in each repo from
// round From's snapshot (0: the base the Changes view compares with) to round To's (0: the work tree
// now).
type RoundChanges struct {
	From  int               `json:"from"`
	To    int               `json:"to"`
	Repos []roundRepoChange `json:"repos"`
	None  string            `json:"none,omitempty"`  // why there is nothing to diff: neither round has a snapshot
	Error string            `json:"error,omitempty"` // in a batch: why this round cannot be diffed (no such round)
}

// RoundBatch is GET /api/reviews/rounds/changes?rounds=: the changes after each round asked for, in
// the order asked.
type RoundBatch struct {
	Changes []RoundChanges `json:"changes"`
}

// roundRepoChange is a repo's changes between two rounds.
type roundRepoChange struct {
	Repo  string            `json:"repo"` // its directory in the workspace, with slashes; "" for the root
	From  string            `json:"from"` // the commit the changes are from
	To    string            `json:"to"`   // the one they go to; "" for the work tree now
	Files []roundFileChange `json:"files"`
	// Commits are those made between the two sides, newest first: from the head the older snapshot
	// was taken on to the head of the newer (or HEAD now). Nil when they cannot be told.
	Commits []roundCommit `json:"commits"`
	Cut     bool          `json:"cut,omitempty"`   // more files than are sent
	Error   string        `json:"error,omitempty"` // why it could not be diffed
	// Behind says the worktree does not hold the newer side yet (a review space's PR pushed since it
	// was brought up to date): Error says "not up to date".
	Behind bool `json:"behind,omitempty"`
	// Merged says the base branch was merged in (or rebased onto) between the two sides, and what of
	// it is left out of Files and Commits: the ticket's own change is what a round is sized by.
	Merged *roundMerged `json:"merged,omitempty"`
	// upFrom and upTo are where each side forked from the base branch; "" when it cannot be told.
	upFrom, upTo string
}

// roundMerged is what came in from the base branch between two rounds, left out of their changes; or,
// when its part could not be told from the ticket's (Mixed), counted in with them and said so.
type roundMerged struct {
	Base    string `json:"base"`            // the base branch, as the Changes view names it
	Commits int    `json:"commits"`         // its commits that came in
	Files   int    `json:"files"`           // the files only they changed, not listed
	Mixed   bool   `json:"mixed,omitempty"` // the base moved between the two and its changes are in the list
}

// roundCommit is a commit made between two rounds.
type roundCommit struct {
	SHA     string    `json:"sha"`
	Short   string    `json:"short"`
	Subject string    `json:"subject"`
	At      time.Time `json:"at,omitzero"`
}

// roundMaxCommits bounds the commits listed between two rounds.
const roundMaxCommits = 50

// roundCommits lists the commits between a repo's two sides. A snapshot is a commit of the work tree
// whose parent is the HEAD it was taken on, so the commits between two rounds run from the older
// snapshot's parent (snapFrom; the base commit itself otherwise) to the newer one's (to; "" HEAD).
// The base branch's own commits, merged in or rebased onto between the two (upstream: where the newer
// side forked from it, "" for none), are not the round's: the first parents alone are followed, and
// what the base already holds is left out.
func roundCommits(ctx context.Context, dir, from string, snapFrom bool, to, upstream string) []roundCommit {
	a, b := from, "HEAD"
	if snapFrom {
		a = from + "^"
	}
	if to != "" {
		b = to + "^"
	}
	return commitsBetween(ctx, dir, a, b, upstream)
}

// commitsBetween are the commits on b's first parents that a does not hold, newest first, those the
// base branch already holds (upstream: where b forked from it, "" for none) left out; nil when either
// side is not a commit of the repo.
func commitsBetween(ctx context.Context, dir, a, b, upstream string) []roundCommit {
	for _, c := range []string{a, b} {
		if _, err := git.GitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", c+"^{commit}"); err != nil {
			return nil
		}
	}
	args := []string{"log", "--no-color", "--first-parent", "--format=%H%x1f%h%x1f%cI%x1f%s", "-n", strconv.Itoa(roundMaxCommits), b, "^" + a}
	if upstream != "" {
		args = append(args, "^"+upstream)
	}
	out, err := git.GitTool(ctx, dir, nil, args...)
	if err != nil {
		return nil
	}
	commits := []roundCommit{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		f := strings.SplitN(line, "\x1f", 4)
		if len(f) != 4 {
			continue
		}
		at, _ := time.Parse(time.RFC3339, f[2])
		commits = append(commits, roundCommit{SHA: f[0], Short: f[1], At: at, Subject: f[3]})
	}
	return commits
}

// roundFileChange is a file the changes touched.
type roundFileChange struct {
	Path   string `json:"path"`   // in the repo, with slashes
	Rel    string `json:"rel"`    // in the workspace
	Status string `json:"status"` // A, M, D or T
	Adds   int    `json:"adds"`
	Dels   int    `json:"dels"`
	Binary bool   `json:"binary,omitempty"`
}

// reviewRounds is a copy of the rounds of a workspace's review.
func (rv *Reviews) reviewRounds(ws string) []ReviewRound {
	rv.Mu.Lock()
	defer rv.Mu.Unlock()
	if cur := rv.load(ws); cur != nil {
		return cur.clone().Rounds
	}
	return nil
}

// roundNumbered is the round n of rounds, or nil.
func roundNumbered(rounds []ReviewRound, n int) *ReviewRound {
	for i := range rounds {
		if rounds[i].N == n {
			return &rounds[i]
		}
	}
	return nil
}

// roundParam reads a round of a request: a round's number, else 0 for word (base or now) or nothing.
func roundParam(v, word string) (int, error) {
	if v == "" || v == word {
		return 0, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		return 0, fmt.Errorf("bad round %q: a round's number or %s", v, word)
	}
	return n, nil
}

// handleRoundChanges is GET /api/reviews/rounds/changes?workspace&from&to: what changed from round
// from (a number, or base) to round to (a number, or now), repo by repo (RoundChanges).
func (rv *Reviews) handleRoundChanges(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	if list := r.FormValue("rounds"); list != "" {
		ns, err := roundList(list)
		if err != nil {
			httpx.HTTPErr(w, http.StatusBadRequest, err)
			return
		}
		httpx.WriteJSON(w, rv.diffRoundBatch(r.Context(), ws, rv.reviewRounds(ws), ns))
		return
	}
	from, err := roundParam(r.FormValue("from"), "base")
	var to int
	if err == nil {
		to, err = roundParam(r.FormValue("to"), "now")
	}
	if err == nil && from == 0 && to == 0 {
		err = errors.New("from the base to now is the Changes view's own: name a round")
	}
	if err == nil && to != 0 && from >= to {
		err = fmt.Errorf("round %d is not before round %d", from, to)
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	rounds := rv.reviewRounds(ws)
	for _, n := range []int{from, to} {
		if n != 0 && roundNumbered(rounds, n) == nil {
			httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("no round %d", n))
			return
		}
	}
	httpx.WriteJSON(w, rv.diffRounds(r.Context(), ws, rounds, from, to))
}

// roundsAtOnce bounds the rounds one batch asks for.
const roundsAtOnce = 64

// roundList reads the rounds a batch asks for: numbers and ranges, comma-separated ("1,3,5-9"), each
// once, in the order first named, roundsAtOnce at most.
func roundList(v string) ([]int, error) {
	bad := fmt.Errorf("bad rounds %q: round numbers and ranges, as 1,3,5-9, %d at most", v, roundsAtOnce)
	var out []int
	seen := map[int]bool{}
	for part := range strings.SplitSeq(v, ",") {
		lo, hi, isRange := strings.Cut(strings.TrimSpace(part), "-")
		a, err := strconv.Atoi(lo)
		b := a
		if err == nil && isRange {
			b, err = strconv.Atoi(hi)
		}
		if err != nil || a < 1 || b < a || b-a >= roundsAtOnce {
			return nil, bad
		}
		for n := a; n <= b; n++ {
			if !seen[n] {
				seen[n] = true
				out = append(out, n)
			}
		}
		if len(out) > roundsAtOnce {
			return nil, bad
		}
	}
	return out, nil
}

// nextSnapRound is the round after n with a snapshot of the code, the one the changes after round n
// run to; 0 (the work tree now) when there is none.
func nextSnapRound(rounds []ReviewRound, n int) int {
	next := 0
	for _, rd := range rounds {
		if rd.N > n && len(rd.Snapshots) > 0 && (next == 0 || rd.N < next) {
			next = rd.N
		}
	}
	return next
}

// diffRoundBatch diffs, for each round n of ns, round n's snapshot against the next round's with one
// (nextSnapRound; the work tree after the last), as diffRounds does each, all their repos read at
// once (roundWorkers at a time) and each repo's base label and state read once for them all. A
// round there is not answers its error.
func (rv *Reviews) diffRoundBatch(ctx context.Context, ws string, rounds []ReviewRound, ns []int) RoundBatch {
	out := RoundBatch{Changes: make([]RoundChanges, len(ns))}
	type job struct {
		i, j, from, to int
		repo, a, b     string
	}
	var jobs []job
	for i, n := range ns {
		if roundNumbered(rounds, n) == nil {
			out.Changes[i] = RoundChanges{From: n, Repos: []roundRepoChange{}, Error: fmt.Sprintf("no round %d", n)}
			continue
		}
		to := nextSnapRound(rounds, n)
		res, a, b, names := roundPlan(rounds, n, to)
		out.Changes[i] = res
		for j, repo := range names {
			jobs = append(jobs, job{i: i, j: j, from: n, to: to, repo: repo, a: a[repo], b: b[repo]})
		}
	}
	if len(jobs) == 0 {
		return out
	}
	cache, states := rv.RoundCache(ws), &roundStates{}
	sem := make(chan struct{}, min(len(jobs), roundWorkers))
	var wg sync.WaitGroup
	for _, jb := range jobs {
		sem <- struct{}{}
		wg.Go(func() {
			defer func() { <-sem }()
			label := states.label(rv, ws, jb.repo)
			state, ok := states.state(ctx, filepath.Join(ws, filepath.FromSlash(jb.repo)), label, jb.to == 0)
			out.Changes[jb.i].Repos[jb.j] = rv.repoRoundKeyed(ctx, ws, jb.repo, jb.a, jb.b, jb.from, jb.to, cache, label, state, ok)
		})
	}
	wg.Wait()
	return out
}

// roundStates reads each repo's base label and state (roundStateKey) once for the rounds of a batch,
// whoever of them asks first.
type roundStates struct {
	mu   sync.Mutex
	once map[string]*roundStateOnce
}

type roundStateOnce struct {
	once  sync.Once
	label string
	state string
	ok    bool
}

func (rs *roundStates) of(key string) *roundStateOnce {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if rs.once == nil {
		rs.once = map[string]*roundStateOnce{}
	}
	if rs.once[key] == nil {
		rs.once[key] = &roundStateOnce{}
	}
	return rs.once[key]
}

func (rs *roundStates) label(rv *Reviews, ws, repo string) string {
	o := rs.of("label\x00" + repo)
	o.once.Do(func() { o.label = rv.repoBaseLabel(ws, repo) })
	return o.label
}

func (rs *roundStates) state(ctx context.Context, dir, label string, work bool) (string, bool) {
	o := rs.of(fmt.Sprintf("state\x00%s\x00%s\x00%t", dir, label, work))
	o.once.Do(func() { o.state, o.ok = roundStateKey(ctx, dir, label, work) })
	return o.state, o.ok
}

// roundPlan is what a diff of round from to round to reads: the answer to fill in, its Repos one slot
// per repo either round snapshots (names, in order) with the snapshots a and b, or None saying why
// there is nothing to diff.
func roundPlan(rounds []ReviewRound, from, to int) (res RoundChanges, a, b map[string]string, names []string) {
	res = RoundChanges{From: from, To: to, Repos: []roundRepoChange{}}
	if rd := roundNumbered(rounds, from); rd != nil {
		a = rd.Snapshots
	}
	if rd := roundNumbered(rounds, to); rd != nil {
		b = rd.Snapshots
	}
	if len(a) == 0 && len(b) == 0 || from != 0 && len(a) == 0 || to != 0 && len(b) == 0 {
		missing := to
		if from != 0 && len(a) == 0 {
			missing = from
		}
		res.None = fmt.Sprintf("Round %d went out before Workbench kept a snapshot of the code with each round", missing)
		return res, nil, nil, nil
	}
	repos := map[string]bool{}
	for repo := range a {
		repos[repo] = true
	}
	for repo := range b {
		repos[repo] = true
	}
	names = slices.Sorted(maps.Keys(repos))
	res.Repos = make([]roundRepoChange, len(names))
	return res, a, b, names
}

// diffRounds diffs the repos round from or round to snapshot (from 0: the base; to 0: the work tree).
func (rv *Reviews) diffRounds(ctx context.Context, ws string, rounds []ReviewRound, from, to int) RoundChanges {
	res, a, b, names := roundPlan(rounds, from, to)
	if len(names) == 0 {
		return res
	}
	// the repos are read at once, each into its own slot (a review space holds 7 or 8)
	cache := rv.RoundCache(ws)
	sem := make(chan struct{}, min(len(names), roundWorkers))
	var wg sync.WaitGroup
	for i, repo := range names {
		sem <- struct{}{}
		wg.Go(func() {
			defer func() { <-sem }()
			res.Repos[i] = rv.repoRound(ctx, ws, repo, a[repo], b[repo], from, to, cache)
		})
	}
	wg.Wait()
	return res
}

// roundWorkers is how many repos a diff of rounds reads at once.
const roundWorkers = 8

// roundsKept bounds the repos' diffs of rounds kept in memory (Reviews.rounds).
const roundsKept = 512

// repoRound is one repo's changes from round from (snapshot snapFrom) to round to (snapTo; "" for
// the work tree now), kept in memory by what they depend on (roundStateKey): a round's snapshot never
// changes, so the same rounds, HEAD, branch, base and work tree answer the same. While those cannot
// be told it is read each time.
func (rv *Reviews) repoRound(ctx context.Context, ws, repo, snapFrom, snapTo string, from, to int, cache string) roundRepoChange {
	dir := filepath.Join(ws, filepath.FromSlash(repo))
	label := rv.repoBaseLabel(ws, repo)
	state, ok := roundStateKey(ctx, dir, label, to == 0)
	return rv.repoRoundKeyed(ctx, ws, repo, snapFrom, snapTo, from, to, cache, label, state, ok)
}

// repoRoundKeyed is repoRound with the repo's base label and state (roundStateKey) read.
func (rv *Reviews) repoRoundKeyed(ctx context.Context, ws, repo, snapFrom, snapTo string, from, to int, cache, label, state string, ok bool) roundRepoChange {
	if !ok {
		return rv.readRepoRound(ctx, ws, repo, snapFrom, snapTo, from, to, label, cache)
	}
	key := strings.Join([]string{ws, repo, strconv.Itoa(from), strconv.Itoa(to), snapFrom, snapTo, label, state}, "\x00")
	rc, _ := rv.rounds.Do(key, func() (roundRepoChange, error) {
		// shared by whoever asks meanwhile: the first asker going away does not cut it short
		rc := rv.readRepoRound(context.WithoutCancel(ctx), ws, repo, snapFrom, snapTo, from, to, label, cache)
		if rc.Error != "" {
			return rc, errors.New(rc.Error) // not kept: read again next time
		}
		return rc, nil
	})
	return rc
}

// roundStateKey sums up what a repo's diff of rounds depends on besides the rounds' snapshots: HEAD
// and its branch, where the base branch label points (one rev-parse), and with work the work tree as
// it stands (`git status`, and the size and modification time of each file it lists). ok false when
// git cannot tell, as when label names no commit.
func roundStateKey(ctx context.Context, dir, label string, work bool) (string, bool) {
	args := []string{"rev-parse"}
	if label != "" {
		args = append(args, label+"^{commit}")
	}
	refs, err := git.GitTool(ctx, dir, nil, append(args, "HEAD", "--symbolic-full-name", "HEAD")...)
	if err != nil {
		return "", false
	}
	h := sha256.New()
	h.Write(refs)
	if work {
		st, err := git.GitTool(ctx, dir, nil, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=dirty")
		if err != nil {
			return "", false
		}
		h.Write(st)
		git.StatusStats(h, dir, st)
	}
	return hex.EncodeToString(h.Sum(nil)), true
}

// readRepoRound reads one repo's changes between two rounds (see repoRound), its diff from the
// round cache on disk when it holds there (cachedDiff).
func (rv *Reviews) readRepoRound(ctx context.Context, ws, repo, snapFrom, snapTo string, from, to int, label, cache string) roundRepoChange {
	dir := filepath.Join(ws, filepath.FromSlash(repo))
	rc := roundRepoChange{Repo: repo, From: snapFrom, To: snapTo, Files: []roundFileChange{}}
	switch {
	case from == 0:
		rc.From = rv.repoBase(ctx, ws, repo)
	case rc.From == "":
		rc.Error = fmt.Sprintf("round %d has no snapshot of this repo", from)
	}
	if to != 0 && rc.To == "" {
		rc.Error = fmt.Sprintf("round %d has no snapshot of this repo", to)
	}
	if rc.Error == "" && rc.From == "" {
		rc.Error = "the repo has no base commit"
	}
	if rc.Error != "" {
		return rc
	}
	headFrom, headTo := "", "HEAD"
	if from != 0 {
		headFrom = rc.From + "^"
	}
	if rc.To != "" {
		headTo = rc.To + "^"
	}
	rc.upFrom, rc.upTo = forkedFrom(ctx, dir, rc.From, label, headFrom), forkedFrom(ctx, dir, cmp.Or(rc.To, "HEAD"), label, headTo)
	upFrom, upTo := rc.upFrom, rc.upTo
	rc = cachedDiff(ctx, dir, cache, from, to, rc)
	// both heads already in the base (the ticket merged into it, the work tree moved on): the
	// base's own files cannot be told from the ticket's, so the answer says it is mixed
	if rc.Merged == nil && len(rc.Files) > 0 && from != 0 && upFrom == "" && upTo == "" && label != "" && bothInBase(ctx, dir, headFrom, headTo, label) {
		rc.Merged = &roundMerged{Mixed: true}
	}
	if rc.Merged != nil {
		rc.Merged.Base = label
	}
	if rc.Error == "" {
		rc.Commits = roundCommits(ctx, dir, rc.From, from != 0, rc.To, cmp.Or(upTo, upFrom))
	}
	return rc
}

// repoBase is the commit a repo of a workspace is compared with in the Changes view: where HEAD
// forked from the workspace's base, as GET /api/file/base reads it; "" when it has none.
func (rv *Reviews) repoBase(ctx context.Context, ws, repo string) string {
	dir := filepath.Join(ws, filepath.FromSlash(repo))
	base, _ := rv.S.WorkspaceBase(ws)
	if nb, ok := rv.S.WorkspaceRepoBases(ws)[filepath.FromSlash(repo)]; ok {
		base = nb.Base
	}
	commit, _ := git.GitBase(dir, base)
	if commit == "" {
		return ""
	}
	out, err := git.GitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", commit+"^{commit}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// repoBaseLabel names the base branch a repo of a workspace is compared with (GitBase's label).
func (rv *Reviews) repoBaseLabel(ws, repo string) string {
	dir := filepath.Join(ws, filepath.FromSlash(repo))
	base, _ := rv.S.WorkspaceBase(ws)
	if nb, ok := rv.S.WorkspaceRepoBases(ws)[filepath.FromSlash(repo)]; ok {
		base = nb.Base
	}
	_, label := git.GitBase(dir, base)
	if label == "HEAD" {
		return ""
	}
	return label
}

// forkedFrom is where commit forked from the base branch: their merge base; "" when it cannot be told,
// or when the head commit was taken on (head; "" for the base commit itself) is in the base branch
// already (work on the base branch itself, or merged into it): then nothing tells the two apart.
func forkedFrom(ctx context.Context, dir, commit, base, head string) string {
	if commit == "" || base == "" {
		return ""
	}
	out, err := git.GitTool(ctx, dir, nil, "merge-base", "--end-of-options", commit, base)
	if err != nil {
		return ""
	}
	fork := strings.TrimSpace(string(out))
	if head != "" {
		if h, err := git.GitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", head+"^{commit}"); err != nil || strings.TrimSpace(string(h)) == fork {
			return ""
		}
	}
	return fork
}

// bothInBase reports two different heads that are both already in the base branch label, on a work
// tree whose branch is not the base itself (work done on the base is the round's own).
func bothInBase(ctx context.Context, dir, headFrom, headTo, label string) bool {
	rev := func(r string) string {
		out, err := git.GitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", r+"^{commit}")
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	a, b := rev(headFrom), rev(headTo)
	if a == "" || b == "" || a == b {
		return false
	}
	for _, h := range []string{a, b} {
		if _, err := git.GitTool(ctx, dir, nil, "merge-base", "--is-ancestor", h, label); err != nil {
			return false
		}
	}
	cur, err := git.GitTool(ctx, dir, nil, "rev-parse", "--abbrev-ref", "HEAD")
	return err == nil && strings.TrimSpace(string(cur)) != strings.TrimPrefix(label, "origin/")
}

// cachedDiff is a repo's changes from round from to round to (rc, its From and To set) from the
// cache when they hold there, else read (diffRepoRound) and cached unless they failed.
func cachedDiff(ctx context.Context, dir, cache string, from, to int, rc roundRepoChange) roundRepoChange {
	// "v2 ": an answer cached before the base branch was told apart is read again once
	key := "v2 " + rc.From + ".." + rc.To
	if rc.upFrom != "" && rc.upTo != "" && rc.upFrom != rc.upTo {
		key += " base:" + rc.upFrom + ".." + rc.upTo // the base branch came in between: its files are left out
	}
	if rc.To == "" {
		fp := workFingerprint(ctx, dir)
		if fp == "" {
			cache = ""
		}
		key += "now:" + fp
	}
	path := ""
	if cache != "" {
		path = RoundCacheFile(cache, from, to, rc.Repo)
		var c cachedRepoChange
		if data, err := os.ReadFile(path); err == nil && json.Unmarshal(data, &c) == nil && c.Key == key && c.Change.Repo == rc.Repo {
			return c.Change
		}
	}
	diffRepoRound(ctx, dir, &rc)
	if path != "" && rc.Error == "" {
		if data, err := json.Marshal(cachedRepoChange{Key: key, Change: rc}); err == nil {
			if err := os.MkdirAll(cache, 0o700); err == nil {
				_ = fsx.WriteFileAtomic(path, data)
			}
		}
	}
	return rc
}

// diffRepoRound fills a repo's changes from its From commit to its To one, or to the work tree as it
// stands (snapshotTree). When the base branch came in between the two (each side forked from another
// commit of it: upFrom, upTo), the files only the base changed are left out and counted in Merged: a
// file is the ticket's when either side differs there from the base commit it forked from. A file
// both changed stays, with the base's part of its lines. Where the base moved and the two cannot be
// told apart, nothing is left out and Merged says so (Mixed): a size is never the base's unsaid.
func diffRepoRound(ctx context.Context, dir string, rc *roundRepoChange) {
	ctx, cancel := context.WithTimeout(ctx, roundSnapTimeout)
	defer cancel()
	for _, c := range []string{rc.From, rc.To} {
		if c == "" {
			continue
		}
		if _, err := git.GitTool(ctx, dir, nil, "cat-file", "-e", c+"^{commit}"); err != nil {
			rc.Error = "the round's snapshot is gone from the repo"
			return
		}
	}
	to := rc.To
	if to == "" {
		tree, _, err := snapshotTree(ctx, dir)
		if err != nil {
			rc.Error = "cannot read the work tree: " + err.Error()
			return
		}
		to = tree
	}
	base := []string{"-c", "core.quotePath=false", "diff", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv"}
	out, err := git.GitTool(ctx, dir, nil, append(base, "--name-status", "-z", rc.From, to)...)
	if err != nil {
		rc.Error = err.Error()
		return
	}
	prefix := ""
	if repo := rc.Repo; repo != "" {
		prefix = repo + "/"
	}
	var own map[string]bool // the files the ticket changed on either side; nil when the base did not move
	if rc.upFrom != "" && rc.upTo != "" && rc.upFrom != rc.upTo {
		own = map[string]bool{}
		for _, side := range [][2]string{{rc.upFrom, rc.From}, {rc.upTo, to}} {
			names, err := git.GitTool(ctx, dir, nil, append(base, "--name-only", "-z", side[0], side[1])...)
			if err != nil {
				own = nil
				break
			}
			for _, name := range strings.Split(strings.TrimSuffix(string(names), "\x00"), "\x00") {
				own[name] = true
			}
		}
	}
	if own == nil && rc.upFrom != rc.upTo {
		// the base moved, or one side no longer shows where it forked: the list holds the base's changes too
		rc.Merged = &roundMerged{Mixed: true}
	}
	if own != nil {
		rc.Merged = &roundMerged{}
		if n, err := git.GitTool(ctx, dir, nil, "rev-list", "--count", rc.upTo, "^"+rc.upFrom); err == nil {
			rc.Merged.Commits, _ = strconv.Atoi(strings.TrimSpace(string(n)))
		}
	}
	fields := strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00")
	for i := 0; i+1 < len(fields); i += 2 {
		if own != nil && !own[fields[i+1]] {
			rc.Merged.Files++
			continue
		}
		if len(rc.Files) == roundDiffMaxFiles {
			rc.Cut = true
			break
		}
		rc.Files = append(rc.Files, roundFileChange{Status: fields[i][:1], Path: fields[i+1], Rel: prefix + fields[i+1]})
	}
	if len(rc.Files) == 0 {
		return
	}
	if num, err := git.GitTool(ctx, dir, nil, append(base, "--numstat", "-z", rc.From, to)...); err == nil {
		stats := map[string][2]int{}
		binary := map[string]bool{}
		for _, line := range strings.Split(string(num), "\x00") {
			parts := strings.SplitN(line, "\t", 3)
			if len(parts) != 3 {
				continue
			}
			a, aerr := strconv.Atoi(parts[0])
			d, derr := strconv.Atoi(parts[1])
			binary[parts[2]] = aerr != nil || derr != nil
			stats[parts[2]] = [2]int{a, d}
		}
		for i := range rc.Files {
			f := &rc.Files[i]
			f.Adds, f.Dels, f.Binary = stats[f.Path][0], stats[f.Path][1], binary[f.Path]
		}
	}
}

// handleRoundFile is GET /api/reviews/rounds/file?workspace&path&round: a file of the workspace (path
// absolute) as round round's snapshot holds it, or (round base) as the base the Changes view compares
// with: GET /api/file/base's answer, its label naming the round, so the review tab shows a diff of
// two rounds as it shows one against the base. A file the snapshot lacks has exists false; a repo the
// round has no snapshot of, a reason.
func (rv *Reviews) handleRoundFile(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.Request(w, r)
	if !ok {
		return
	}
	n, err := roundParam(r.FormValue("round"), "base")
	path := filepath.Clean(r.FormValue("path"))
	rel, rerr := filepath.Rel(ws, path)
	if err == nil && (!filepath.IsAbs(path) || rerr != nil || !filepath.IsLocal(rel)) {
		err = errors.New("path: a file of the workspace, absolute")
	}
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	rel = filepath.ToSlash(rel)
	rounds := rv.reviewRounds(ws)
	res := &server.FileBaseResp{Path: path, Rel: rel}
	if _, serr := os.Stat(path); serr == nil {
		res.Working = true
	}
	var snaps map[string]string
	if n != 0 {
		rd := roundNumbered(rounds, n)
		if rd == nil {
			httpx.HTTPErr(w, http.StatusNotFound, fmt.Errorf("no round %d", n))
			return
		}
		snaps = rd.Snapshots
	} else {
		snaps = map[string]string{}
		for _, repo := range rv.workspaceRepos(r.Context(), ws) {
			snaps[repo] = ""
		}
	}
	repo, ok := "", false
	for cand := range snaps {
		if (cand == "" || rel == cand || strings.HasPrefix(rel, cand+"/")) && (!ok || len(cand) > len(repo)) {
			repo, ok = cand, true
		}
	}
	if !ok {
		res.Reason = fmt.Sprintf("round %d has no snapshot of its repo", n)
		httpx.WriteJSON(w, res)
		return
	}
	commit, label := snaps[repo], fmt.Sprintf("Round %d", n)
	if n == 0 {
		commit, label = rv.repoBase(r.Context(), ws, repo), "Base"
	}
	if commit == "" {
		res.Reason = server.NoCommitsReason
		httpx.WriteJSON(w, res)
		return
	}
	res.Repo = &repo
	res.Commit, res.Short, res.Label = commit, commit[:min(8, len(commit))], label
	dir := filepath.Join(ws, filepath.FromSlash(repo))
	ctx, cancel := context.WithTimeout(r.Context(), git.GitToolTimeout)
	defer cancel()
	entry, err := server.TreeEntry(ctx, dir, commit, strings.TrimPrefix(rel, cmp.Or(repo+"/", "")))
	if repo == "" {
		entry, err = server.TreeEntry(ctx, dir, commit, rel)
	}
	if err != nil {
		res.Reason = "the snapshot is gone from the repo"
		httpx.WriteJSON(w, res)
		return
	}
	switch entry.Kind {
	case "blob":
		res.Exists, res.Size = true, entry.Size
	case "commit":
		res.Exists, res.Binary, res.Content = true, true, "Subproject commit "+entry.ID
		httpx.WriteJSON(w, res)
		return
	default:
		httpx.WriteJSON(w, res)
		return
	}
	if entry.Size > server.FileBaseMax {
		res.Binary, res.Large = true, true
		res.Content = fmt.Sprintf("File too large to display (%d bytes)", entry.Size)
		httpx.WriteJSON(w, res)
		return
	}
	data, err := git.GitTool(ctx, dir, nil, "cat-file", "blob", entry.ID)
	if err != nil {
		httpx.HTTPErr(w, http.StatusInternalServerError, fmt.Errorf("reading %s at %s: %w", rel, res.Short, err))
		return
	}
	if server.IsBinaryBlob(data) {
		res.Binary, res.Content = true, fmt.Sprintf("Binary file (%d bytes)", len(data))
	} else {
		res.Content = string(data)
	}
	httpx.WriteJSON(w, res)
}
