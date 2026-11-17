package main

// roundsnap.go: what the code looked like as each review round went out, and what changed after it.
// A round recorded snapshots each git repo of its workspace: a commit of its work tree as it stood,
// staged or not, untracked files git does not ignore among them (those up to roundSnapMaxUntracked
// bytes, at most roundSnapMaxFiles of them), with HEAD as its parent. A shared ref,
// refs/workbench/rounds/<worktree id>/<n>, keeps it from git's garbage collection (a per-worktree ref
// does not: a gc run in the main checkout prunes what only another worktree's refs/worktree/ holds).
// The round keeps the commits by repo (reviewRound.Snapshots), and the refs with the repos' git
// directories (SnapRefs), which a ticket's clean deletes with its review (dropSnapshots) once its
// worktrees are gone. GET /api/reviews/rounds/changes lists the files changed between two rounds'
// snapshots (or from the base, or up to the work tree now), and GET /api/reviews/rounds/file reads a
// file as a round's snapshot (or the base) holds it: the Changes view's diff of rounds and the review
// tab's sides.
//
// The changes are cached per pair of rounds and repo beside the review's file
// (<review>.rounds/<from>-<to>-<repo>.json, never in the workspace, where they would be changes of its
// own): those between two snapshots for good, those up to now while the repo's fingerprint (HEAD, `git
// status` and the size and time of each file it lists) holds. A round recorded works out its changes
// since the round before it (a diff of two commits) as it is snapshot, so the picker finds them ready.
// The cache goes with the review (forget, prune).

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
	"time"
)

const (
	roundRefPrefix        = "refs/workbench/rounds/"
	roundSnapTimeout      = 30 * time.Second
	roundSnapMaxUntracked = 1 << 20 // bytes: a larger untracked file is left out of a snapshot
	roundSnapMaxFiles     = 2000    // untracked files a snapshot takes at most
	roundDiffMaxFiles     = 400     // files a repo's changes list at most
)

// roundSnapEnviron is the environment snapshot commits are made in: a fixed author, so a repo without
// an identity configured makes them too.
func roundSnapEnviron(index string) []string {
	return append(gitToolEnviron(), "GIT_INDEX_FILE="+index,
		"GIT_AUTHOR_NAME=Workbench", "GIT_AUTHOR_EMAIL=workbench@localhost",
		"GIT_COMMITTER_NAME=Workbench", "GIT_COMMITTER_EMAIL=workbench@localhost")
}

// snapGit runs git in dir with a scratch index, input on its standard input.
func snapGit(ctx context.Context, dir, index string, input []byte, args ...string) ([]byte, error) {
	cmd := gitToolCmd(ctx, dir, args...)
	cmd.Env = roundSnapEnviron(index)
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return out, asGitError(err, stderr.String())
	}
	return out, nil
}

// snapshotTree writes the tree of dir's work tree as it stands, into a scratch copy of its index so
// the real one is never touched, and answers it with HEAD ("" before the first commit).
func snapshotTree(ctx context.Context, dir string) (tree, head string, err error) {
	ctx, cancel := context.WithTimeout(ctx, roundSnapTimeout)
	defer cancel()
	out, err := gitTool(ctx, dir, nil, "rev-parse", "--path-format=absolute", "--git-path", "index")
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
	if h, herr := gitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); herr == nil {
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
	if _, err := gitTool(ctx, dir, nil, "update-ref", ref, commit); err != nil {
		return "", err
	}
	return commit, nil
}

// roundRef is the ref that keeps round n's snapshot of the work tree at dir: per worktree, as the
// worktrees of a repo share its refs.
func roundRef(ctx context.Context, dir string, n int) (string, error) {
	out, err := gitTool(ctx, dir, nil, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(strings.TrimSpace(string(out))))
	return roundRefPrefix + hex.EncodeToString(sum[:])[:16] + "/" + strconv.Itoa(n), nil
}

// workspaceRepos lists the git repos of a workspace, their directories in it with slashes ("" for
// its root); none outside a project.
func (rv *reviews) workspaceRepos(ctx context.Context, ws string) []string {
	p := rv.projectAt(ws)
	if p == nil {
		return nil
	}
	p.startIndexing()
	waitFirstIndex(ctx, p, changesIndexWait)
	p.mu.RLock()
	defer p.mu.RUnlock()
	repos := make([]string, 0, len(p.git))
	for rel := range p.git {
		repos = append(repos, filepath.ToSlash(rel))
	}
	return repos
}

// snapRound snapshots each repo of the workspace for round n, just recorded, and keeps the commits
// with the round. A repo that cannot be snapshot is left out, and said in the log: the round goes out
// all the same.
func (rv *reviews) snapRound(ctx context.Context, ws string, n int) {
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
			common, err = gitTool(ctx, dir, nil, "rev-parse", "--path-format=absolute", "--git-common-dir")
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
	rv.mu.Lock()
	defer rv.mu.Unlock()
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
	if err := rv.put(next); err != nil {
		slog.Warn("cannot keep a review round's snapshots", "workspace", ws, "round", n, "error", err)
		return
	}
	if prev := at - 1; prev >= 0 && len(next.Rounds[prev].Snapshots) > 0 {
		from, rounds := next.Rounds[prev].N, next.clone().Rounds
		warm = func() { rv.diffRounds(ctx, ws, rounds, from, n) }
	}
}

// roundCache is the folder caching the changes after each of a workspace's rounds; "" for reviews
// kept in memory alone.
func (rv *reviews) roundCache(ws string) string {
	if rv.dir == "" {
		return ""
	}
	return roundCacheOf(rv.file(ws))
}

// roundCacheOf is the round cache of the review kept in file.
func roundCacheOf(file string) string { return strings.TrimSuffix(file, ".json") + ".rounds" }

// cachedRepoChange is a repo's changes after a round as its cache file keeps them, with the key they
// hold for.
type cachedRepoChange struct {
	Key    string          `json:"key"`
	Change roundRepoChange `json:"change"`
}

func roundCacheFile(dir string, from, to int, repo string) string {
	sum := sha256.Sum256([]byte(repo))
	return filepath.Join(dir, strconv.Itoa(from)+"-"+strconv.Itoa(to)+"-"+hex.EncodeToString(sum[:])[:12]+".json")
}

// workFingerprint sums up a repo's work tree as it stands, cheaply: HEAD, `git status` (staged blobs
// included), and the size and modification time of each file it lists. It changes whenever what a
// snapshot of the work tree would hold does; "" when git cannot tell.
func workFingerprint(ctx context.Context, dir string) string {
	head, _ := gitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", "HEAD")
	st, err := gitTool(ctx, dir, nil, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=dirty")
	if err != nil {
		return ""
	}
	h := sha256.New()
	h.Write(head)
	h.Write(st)
	for _, rec := range strings.Split(string(st), "\x00") {
		path := ""
		switch {
		case strings.HasPrefix(rec, "1 "):
			if f := strings.SplitN(rec, " ", 9); len(f) == 9 {
				path = f[8]
			}
		case strings.HasPrefix(rec, "2 "):
			if f := strings.SplitN(rec, " ", 10); len(f) == 10 {
				path = f[9]
			}
		case strings.HasPrefix(rec, "u "):
			if f := strings.SplitN(rec, " ", 11); len(f) == 11 {
				path = f[10]
			}
		case strings.HasPrefix(rec, "? "):
			path = rec[2:]
		}
		if path == "" {
			continue
		}
		if fi, err := os.Lstat(filepath.Join(dir, filepath.FromSlash(path))); err == nil {
			fmt.Fprintf(h, "\x00%s\x00%d\x00%d", path, fi.Size(), fi.ModTime().UnixNano())
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

// snapRef is a ref keeping a round's snapshot of a repo, with the git directory it is in: the repo's
// common one, which outlives a worktree of it removed.
type snapRef struct {
	Git string `json:"git"`
	Ref string `json:"ref"`
}

// snapRefs lists the refs keeping the snapshots of a workspace's rounds.
func (rv *reviews) snapRefs(ws string) []snapRef {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	var refs []snapRef
	if r := rv.load(ws); r != nil {
		for _, rd := range r.Rounds {
			refs = append(refs, rd.SnapRefs...)
		}
	}
	return refs
}

// dropSnapshots deletes the refs keeping rounds' snapshots, so that git may collect them, and answers
// how many it deleted; one whose git directory is gone went with it, and a ref not Workbench's is left
// alone.
func dropSnapshots(ctx context.Context, refs []snapRef) (dropped int, err error) {
	ctx, cancel := context.WithTimeout(ctx, roundSnapTimeout)
	defer cancel()
	for _, r := range refs {
		if !strings.HasPrefix(r.Ref, roundRefPrefix) || !filepath.IsAbs(r.Git) {
			continue
		}
		if _, serr := os.Stat(r.Git); serr != nil {
			continue
		}
		if _, derr := gitTool(ctx, r.Git, nil, "--git-dir="+r.Git, "update-ref", "-d", r.Ref); derr != nil {
			err = errors.Join(err, fmt.Errorf("%s in %s: %w", r.Ref, r.Git, derr))
			continue
		}
		dropped++
	}
	return dropped, err
}

// roundChanges is what GET /api/reviews/rounds/changes answers: what changed in each repo from
// round From's snapshot (0: the base the Changes view compares with) to round To's (0: the work tree
// now).
type roundChanges struct {
	From  int               `json:"from"`
	To    int               `json:"to"`
	Repos []roundRepoChange `json:"repos"`
	None  string            `json:"none,omitempty"` // why there is nothing to diff: neither round has a snapshot
}

// roundRepoChange is a repo's changes between two rounds.
type roundRepoChange struct {
	Repo  string            `json:"repo"` // its directory in the workspace, with slashes; "" for the root
	From  string            `json:"from"` // the commit the changes are from
	To    string            `json:"to"`   // the one they go to; "" for the work tree now
	Files []roundFileChange `json:"files"`
	Cut   bool              `json:"cut,omitempty"`   // more files than are sent
	Error string            `json:"error,omitempty"` // why it could not be diffed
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
func (rv *reviews) reviewRounds(ws string) []reviewRound {
	rv.mu.Lock()
	defer rv.mu.Unlock()
	if cur := rv.load(ws); cur != nil {
		return cur.clone().Rounds
	}
	return nil
}

// roundNumbered is the round n of rounds, or nil.
func roundNumbered(rounds []reviewRound, n int) *reviewRound {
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
// from (a number, or base) to round to (a number, or now), repo by repo (roundChanges).
func (rv *reviews) handleRoundChanges(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.request(w, r)
	if !ok {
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
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	rounds := rv.reviewRounds(ws)
	for _, n := range []int{from, to} {
		if n != 0 && roundNumbered(rounds, n) == nil {
			httpErr(w, http.StatusNotFound, fmt.Errorf("no round %d", n))
			return
		}
	}
	writeJSON(w, rv.diffRounds(r.Context(), ws, rounds, from, to))
}

// diffRounds diffs the repos round from or round to snapshot (from 0: the base; to 0: the work tree).
func (rv *reviews) diffRounds(ctx context.Context, ws string, rounds []reviewRound, from, to int) roundChanges {
	res := roundChanges{From: from, To: to, Repos: []roundRepoChange{}}
	var a, b map[string]string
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
		return res
	}
	repos := map[string]bool{}
	for repo := range a {
		repos[repo] = true
	}
	for repo := range b {
		repos[repo] = true
	}
	cache := rv.roundCache(ws)
	for _, repo := range slices.Sorted(maps.Keys(repos)) {
		dir := filepath.Join(ws, filepath.FromSlash(repo))
		rc := roundRepoChange{Repo: repo, From: a[repo], To: b[repo], Files: []roundFileChange{}}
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
		if rc.Error == "" {
			rc = cachedDiff(ctx, dir, cache, from, to, rc)
		}
		res.Repos = append(res.Repos, rc)
	}
	return res
}

// repoBase is the commit a repo of a workspace is compared with in the Changes view: where HEAD
// forked from the workspace's base, as GET /api/file/base reads it; "" when it has none.
func (rv *reviews) repoBase(ctx context.Context, ws, repo string) string {
	dir := filepath.Join(ws, filepath.FromSlash(repo))
	base, _ := rv.s.workspaceBase(ws)
	if nb, ok := rv.s.workspaceRepoBases(ws)[filepath.FromSlash(repo)]; ok {
		base = nb.Base
	}
	commit, _ := gitBase(dir, base)
	if commit == "" {
		return ""
	}
	out, err := gitTool(ctx, dir, nil, "rev-parse", "--verify", "--quiet", commit+"^{commit}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// cachedDiff is a repo's changes from round from to round to (rc, its From and To set) from the
// cache when they hold there, else read (diffRepoRound) and cached unless they failed.
func cachedDiff(ctx context.Context, dir, cache string, from, to int, rc roundRepoChange) roundRepoChange {
	key := rc.From + ".." + rc.To
	if rc.To == "" {
		fp := workFingerprint(ctx, dir)
		if fp == "" {
			cache = ""
		}
		key += "now:" + fp
	}
	path := ""
	if cache != "" {
		path = roundCacheFile(cache, from, to, rc.Repo)
		var c cachedRepoChange
		if data, err := os.ReadFile(path); err == nil && json.Unmarshal(data, &c) == nil && c.Key == key && c.Change.Repo == rc.Repo {
			return c.Change
		}
	}
	diffRepoRound(ctx, dir, &rc)
	if path != "" && rc.Error == "" {
		if data, err := json.Marshal(cachedRepoChange{Key: key, Change: rc}); err == nil {
			if err := os.MkdirAll(cache, 0o700); err == nil {
				_ = writeFileAtomic(path, data)
			}
		}
	}
	return rc
}

// diffRepoRound fills a repo's changes from its From commit to its To one, or to the work tree as it
// stands (snapshotTree).
func diffRepoRound(ctx context.Context, dir string, rc *roundRepoChange) {
	ctx, cancel := context.WithTimeout(ctx, roundSnapTimeout)
	defer cancel()
	for _, c := range []string{rc.From, rc.To} {
		if c == "" {
			continue
		}
		if _, err := gitTool(ctx, dir, nil, "cat-file", "-e", c+"^{commit}"); err != nil {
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
	out, err := gitTool(ctx, dir, nil, append(base, "--name-status", "-z", rc.From, to)...)
	if err != nil {
		rc.Error = err.Error()
		return
	}
	prefix := ""
	if repo := rc.Repo; repo != "" {
		prefix = repo + "/"
	}
	fields := strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00")
	for i := 0; i+1 < len(fields); i += 2 {
		if len(rc.Files) == roundDiffMaxFiles {
			rc.Cut = true
			break
		}
		rc.Files = append(rc.Files, roundFileChange{Status: fields[i][:1], Path: fields[i+1], Rel: prefix + fields[i+1]})
	}
	if len(rc.Files) == 0 {
		return
	}
	if num, err := gitTool(ctx, dir, nil, append(base, "--numstat", "-z", rc.From, to)...); err == nil {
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
func (rv *reviews) handleRoundFile(w http.ResponseWriter, r *http.Request) {
	_, ws, ok := rv.request(w, r)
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
		httpErr(w, http.StatusBadRequest, err)
		return
	}
	rel = filepath.ToSlash(rel)
	rounds := rv.reviewRounds(ws)
	res := &fileBaseResp{Path: path, Rel: rel}
	if _, serr := os.Stat(path); serr == nil {
		res.Working = true
	}
	var snaps map[string]string
	if n != 0 {
		rd := roundNumbered(rounds, n)
		if rd == nil {
			httpErr(w, http.StatusNotFound, fmt.Errorf("no round %d", n))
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
		writeJSON(w, res)
		return
	}
	commit, label := snaps[repo], fmt.Sprintf("Round %d", n)
	if n == 0 {
		commit, label = rv.repoBase(r.Context(), ws, repo), "Base"
	}
	if commit == "" {
		res.Reason = noCommitsReason
		writeJSON(w, res)
		return
	}
	res.Repo = &repo
	res.Commit, res.Short, res.Label = commit, commit[:min(8, len(commit))], label
	dir := filepath.Join(ws, filepath.FromSlash(repo))
	ctx, cancel := context.WithTimeout(r.Context(), gitToolTimeout)
	defer cancel()
	entry, err := treeEntry(ctx, dir, commit, strings.TrimPrefix(rel, cmp.Or(repo+"/", "")))
	if repo == "" {
		entry, err = treeEntry(ctx, dir, commit, rel)
	}
	if err != nil {
		res.Reason = "the snapshot is gone from the repo"
		writeJSON(w, res)
		return
	}
	switch entry.kind {
	case "blob":
		res.Exists, res.Size = true, entry.size
	case "commit":
		res.Exists, res.Binary, res.Content = true, true, "Subproject commit "+entry.id
		writeJSON(w, res)
		return
	default:
		writeJSON(w, res)
		return
	}
	if entry.size > fileBaseMax {
		res.Binary, res.Large = true, true
		res.Content = fmt.Sprintf("File too large to display (%d bytes)", entry.size)
		writeJSON(w, res)
		return
	}
	data, err := gitTool(ctx, dir, nil, "cat-file", "blob", entry.id)
	if err != nil {
		httpErr(w, http.StatusInternalServerError, fmt.Errorf("reading %s at %s: %w", rel, res.Short, err))
		return
	}
	if isBinaryBlob(data) {
		res.Binary, res.Content = true, fmt.Sprintf("Binary file (%d bytes)", len(data))
	} else {
		res.Content = string(data)
	}
	writeJSON(w, res)
}
