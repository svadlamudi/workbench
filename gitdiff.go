package main

import (
	"bytes"
	"fmt"
	"hash/fnv"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

const (
	maxDiffSize      = 8 << 20 // larger diffs list the changed files, without line runs
	maxUntrackedRead = 1 << 20 // larger untracked files are not read to count their lines
	maxBranches      = 200
	maxOldLines      = 200 // removed lines sent per change, for showing the old code
	// gitNoHooks is git's -c that turns its hooks off, for every git command Workbench runs: a
	// status or a diff that refreshes the index runs post-index-change, a checkout post-checkout, and
	// in an ask space's worktree, with a core.hooksPath relative to the worktree such as husky's,
	// those hooks would be files the PR commits.
	gitNoHooks = "core.hooksPath=" + os.DevNull
)

var (
	// defaultBases are used when no base is chosen, or the chosen one does not exist. The one HEAD
	// forked from most recently wins, so a stale local main doesn't count upstream work as changes;
	// on a tie the first one names the base.
	defaultBases = []string{"origin/main", "origin/master", "main", "master"}
	hunkRe       = regexp.MustCompile(`(?m)^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)
)

// lineChange is a run of changed lines in the working file, 0-based and inclusive. For "del",
// Start is the line the deleted lines were below (-1 for the top of the file).
type lineChange struct {
	Kind     string   `json:"kind"` // "add", "mod" or "del"
	Start    int      `json:"start"`
	End      int      `json:"end"`
	ID       string   `json:"id"`                 // follows the change's content, so a review mark survives edits elsewhere
	Old      []string `json:"old,omitempty"`      // the removed lines, for "mod" and "del"
	OldStart int      `json:"oldStart,omitempty"` // 0-based line of Old in the base
	OldMore  int      `json:"oldMore,omitempty"`  // removed lines left out of Old
}

// fileDiff is how one file differs from the base.
type fileDiff struct {
	Path      string       `json:"path"`   // absolute
	Rel       string       `json:"rel"`    // relative to the project
	Status    string       `json:"status"` // "A" (added or untracked) or "M"
	Changes   []lineChange `json:"changes"`
	Repo      string       `json:"repo"`                // the repo's directory relative to the project, "" for the root
	Untracked bool         `json:"untracked,omitempty"` // not known to git yet
}

// repoInfo is one repo of a project and what its changes are against.
type repoInfo struct {
	Path   string `json:"path"`            // relative to the project, "" for the root
	Base   string `json:"base"`            // e.g. "origin/main"; "HEAD" without a default base, "" before the first commit
	Branch string `json:"branch"`          // the checked-out branch, or a short commit when detached
	Dirty  bool   `json:"dirty"`           // tracked files have uncommitted changes, as of the last index (the tree's ★)
	Ahead  int    `json:"ahead,omitempty"` // commits on HEAD since it forked from the default base, whatever the base asked for
	commit string // the commit its changes are against, which Base names: walkDiff diffs against it
}

// deletedFile is a file the base has and the working tree has not.
type deletedFile struct {
	Repo string `json:"repo"` // the repo's directory relative to the project, "" for the root
	Rel  string `json:"rel"`  // relative to the project
	Path string `json:"path"` // absolute, where the file was
}

// repoChanges are the changed files of one repo, by path relative to it, and the deleted ones,
// against Commit, which Base names.
type repoChanges struct {
	Base    string
	Commit  string // what they are against: where HEAD forked from Base, or HEAD
	Files   map[string]*fileDiff
	Deleted []string
}

// projectChanges are the changed files of all repos in a project, sorted by path, and every repo,
// changed or not. Deleted files are listed apart, sorted by path: files holds those that can be
// opened. Indexing marks a change set made before the project's first index found its repos, so
// empty for now.
type projectChanges struct {
	Base     string        `json:"base"`
	Files    []*fileDiff   `json:"files"`
	Repos    []repoInfo    `json:"repos"`
	Deleted  []deletedFile `json:"deleted"`
	Indexing bool          `json:"indexing,omitempty"`
}

// changes collects the changes of every repo in the project against base; "" compares with the base
// a feature names for the repo (server.workspaceRepoBases: a review space's PR's fork) or for the
// workspace (server.workspaceBase: a PR space's fork from its PR's base), answered under that base's
// label, else with the default bases. Each repo also says how many commits its HEAD has since it
// forked from the default base.
func (p *project) changes(base string) *projectChanges {
	label := ""
	var named map[string]namedBase
	if base == "" {
		base, label = p.srv.workspaceBase(p.cfg.Path)
		named = p.srv.workspaceRepoBases(p.cfg.Path)
	}
	p.mu.RLock()
	repos := make([]repoInfo, 0, len(p.git))
	for rel, g := range p.git {
		repos = append(repos, repoInfo{Path: rel, Dirty: g.Dirty})
	}
	p.mu.RUnlock()
	sort.Slice(repos, func(i, j int) bool { return repos[i].Path < repos[j].Path }) // the root repo ("") first, so it names the base
	pc := &projectChanges{Files: []*fileDiff{}, Repos: repos, Deleted: []deletedFile{}}
	for i := range repos {
		repo := &repos[i]
		dir := filepath.Join(p.cfg.Path, repo.Path)
		repo.Branch = gitBranch(dir)
		rbase, rlabel := base, label
		if nb, ok := named[repo.Path]; ok {
			rbase, rlabel = nb.Base, nb.Label
		}
		rc := gitRepoChanges(dir, rbase)
		if rc == nil {
			continue
		}
		repo.Base, repo.commit = rc.Base, rc.Commit
		if rlabel != "" && rc.Base == rbase {
			repo.Base = rlabel
		}
		fork := rc.Commit
		if rbase != "" {
			fork, _ = gitBase(dir, "")
		}
		repo.Ahead = commitsSince(dir, fork)
		if pc.Base == "" {
			pc.Base = repo.Base
		}
		for frel, d := range rc.Files {
			d.Repo = repo.Path
			d.Rel = filepath.Join(repo.Path, frel)
			d.Path = filepath.Join(p.cfg.Path, d.Rel)
			pc.Files = append(pc.Files, d)
		}
		for _, frel := range rc.Deleted {
			rel := filepath.Join(repo.Path, frel)
			pc.Deleted = append(pc.Deleted, deletedFile{Repo: repo.Path, Rel: rel, Path: filepath.Join(p.cfg.Path, rel)})
		}
	}
	sort.Slice(pc.Files, func(i, j int) bool { return pc.Files[i].Rel < pc.Files[j].Rel })
	sort.Slice(pc.Deleted, func(i, j int) bool { return pc.Deleted[i].Rel < pc.Deleted[j].Rel })
	return pc
}

// branches lists the branches of all repos in the project, the root repo's first.
func (p *project) branches() []string {
	p.mu.RLock()
	repos := make([]string, 0, len(p.git))
	for rel := range p.git {
		repos = append(repos, rel)
	}
	p.mu.RUnlock()
	sort.Strings(repos)
	seen := map[string]bool{}
	res := []string{}
	for _, rel := range repos {
		for _, b := range gitBranches(filepath.Join(p.cfg.Path, rel)) {
			if !seen[b] && len(res) < maxBranches {
				seen[b] = true
				res = append(res, b)
			}
		}
	}
	return res
}

// gitRepoChanges diffs the repo at dir against where HEAD forked from base, including uncommitted
// edits and untracked files, and lists the files deleted since. It returns nil outside a repo or
// before the first commit.
func gitRepoChanges(dir, base string) *repoChanges {
	commit, label := gitBase(dir, base)
	if commit == "" {
		return nil
	}
	rc := &repoChanges{Base: label, Commit: commit, Files: map[string]*fileDiff{}}

	// Changed and deleted files; a rename is both, as --no-renames lists it
	var deleted []string
	if out, err := gitOutput(dir, "diff", "--name-status", "-z", "--no-renames", commit); err == nil {
		fields := strings.Split(string(out), "\x00")
		for i := 0; i+1 < len(fields); i += 2 {
			rel := filepath.FromSlash(fields[i+1])
			switch fields[i] {
			case "A":
				rc.Files[rel] = &fileDiff{Status: "A", Changes: []lineChange{}}
			case "M", "T":
				rc.Files[rel] = &fileDiff{Status: "M", Changes: []lineChange{}}
			case "D":
				deleted = append(deleted, rel)
			}
		}
	}

	// Line runs, from one patch for the whole repo
	if len(rc.Files) > 0 {
		out, err := gitOutput(dir, "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "-U0", commit)
		if err == nil && len(out) <= maxDiffSize {
			for path, changes := range parsePatch(string(out)) {
				if d, ok := rc.Files[filepath.FromSlash(path)]; ok {
					d.Changes = changes
				}
			}
		}
	}

	// Untracked files are entirely new
	if out, err := gitOutput(dir, "ls-files", "-o", "--exclude-standard", "-z"); err == nil {
		for _, f := range strings.Split(string(out), "\x00") {
			if f == "" || strings.HasSuffix(f, "/") { // a trailing slash is a nested repo
				continue
			}
			rel := filepath.FromSlash(f)
			d := &fileDiff{Status: "A", Changes: []lineChange{}, Untracked: true}
			if n, id := untrackedLines(filepath.Join(dir, rel)); n > 0 {
				d.Changes = append(d.Changes, lineChange{Kind: "add", Start: 0, End: n - 1, ID: id})
			}
			rc.Files[rel] = d
		}
	}

	// A file deleted from the index only is still there, untracked
	for _, rel := range deleted {
		if rc.Files[rel] == nil {
			rc.Deleted = append(rc.Deleted, rel)
		}
	}
	return rc
}

// gitBase returns the commit to diff against: where HEAD forked from base if this repo has it,
// else the most recent fork point from the default bases, else HEAD. Both results are empty
// outside a repo.
func gitBase(dir, base string) (commit, label string) {
	if base != "" && !strings.HasPrefix(base, "-") {
		if c := forkPoint(dir, base); c != "" {
			return c, base
		}
	}
	for _, b := range defaultBases {
		c := mergeBase(dir, b)
		if c == "" || c == commit {
			continue
		}
		if commit == "" || isAncestor(dir, commit, c) {
			commit, label = c, b
		}
	}
	if commit != "" {
		return commit, label
	}
	if _, err := gitOutput(dir, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); err == nil {
		return "HEAD", "HEAD"
	}
	return "", ""
}

// forkPoint is mergeBase for a base from the request. It first checks that the base names a
// commit, after --end-of-options, as a second guard besides gitBase refusing a leading "-".
func forkPoint(dir, ref string) string {
	if _, err := gitOutput(dir, "rev-parse", "--verify", "--quiet", "--end-of-options", ref+"^{commit}"); err != nil {
		return ""
	}
	return mergeBase(dir, ref)
}

// mergeBase returns where HEAD forked from ref, or "" if the repo has no such commit, HEAD is
// unborn or the histories are unrelated. A missing ref fails merge-base as it fails rev-parse, so
// the default bases, which can't be options, need no separate check.
func mergeBase(dir, ref string) string {
	out, err := gitOutput(dir, "merge-base", "HEAD", ref)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// isAncestor reports whether commit a is an ancestor of commit b.
func isAncestor(dir, a, b string) bool {
	_, err := gitOutput(dir, "merge-base", "--is-ancestor", a, b)
	return err == nil
}

// commitsSince counts the commits on HEAD that commit, as gitBase answers it, lacks; 0 without one.
func commitsSince(dir, commit string) int {
	if commit == "" {
		return 0
	}
	out, err := gitOutput(dir, "rev-list", "--count", commit+"..HEAD")
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(strings.TrimSpace(string(out)))
	return n
}

// gitBranches lists local branches, then remote ones, each sorted by name.
func gitBranches(dir string) []string {
	out, err := gitOutput(dir, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes")
	if err != nil {
		return nil
	}
	var local, remote []string
	for _, ref := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		switch {
		case strings.HasPrefix(ref, "refs/heads/"):
			local = append(local, strings.TrimPrefix(ref, "refs/heads/"))
		case strings.HasPrefix(ref, "refs/remotes/") && !strings.HasSuffix(ref, "/HEAD"):
			remote = append(remote, strings.TrimPrefix(ref, "refs/remotes/"))
		}
	}
	sort.Strings(local)
	sort.Strings(remote)
	return append(local, remote...)
}

// gitOutput runs git in dir, its hooks off (gitNoHooks); pathspecs are literal, so file names like
// "[id].tsx" match exactly.
func gitOutput(dir string, args ...string) ([]byte, error) {
	return exec.Command("git", append([]string{"-c", gitNoHooks, "--literal-pathspecs", "-C", dir}, args...)...).Output()
}

// parsePatch splits a multi-file -U0 patch into line runs per new path. Splitting takes the newline
// ending every file's last line but the patch's last one, so each file's part gets it back: its last
// change's ID must not depend on whether another file follows.
func parsePatch(patch string) map[string][]lineChange {
	res := map[string][]lineChange{}
	for _, chunk := range strings.Split(patch, "\ndiff --git ") {
		i := strings.Index(chunk, "\n+++ b/")
		if i < 0 {
			continue // deleted or binary
		}
		line := chunk[i+len("\n+++ b/"):]
		if j := strings.IndexByte(line, '\n'); j >= 0 {
			line = line[:j]
		}
		res[strings.TrimSuffix(line, "\t")] = parseHunks(strings.TrimSuffix(chunk, "\n") + "\n")
	}
	return res
}

// parseHunks turns the hunk headers of a -U0 diff into changed line runs, with the lines they removed.
// Each run's ID hashes the hunk's removed and added lines, numbered when the same hunk occurs more
// than once in the file.
func parseHunks(diff string) []lineChange {
	changes := []lineChange{}
	seen := map[string]int{}
	locs := hunkRe.FindAllStringSubmatchIndex(diff, -1)
	for k, loc := range locs {
		m := hunkRe.FindStringSubmatch(diff[loc[0]:loc[1]])
		body := diff[loc[1]:]
		if k+1 < len(locs) {
			body = diff[loc[1]:locs[k+1][0]]
		}
		if i := strings.IndexByte(body, '\n'); i >= 0 {
			body = body[i+1:] // the rest of the header line names the enclosing function, which may change
		} else {
			body = ""
		}
		var removed []string
		for _, l := range strings.Split(body, "\n") {
			if strings.HasPrefix(l, "-") {
				removed = append(removed, l[1:])
			}
		}
		id := contentID(body)
		seen[id]++
		if n := seen[id]; n > 1 {
			id += "-" + strconv.Itoa(n)
		}
		count := func(s string) int {
			if s == "" {
				return 1
			}
			n, _ := strconv.Atoi(s)
			return n
		}
		oldCount := count(m[2])
		oldStart, _ := strconv.Atoi(m[1])
		start, _ := strconv.Atoi(m[3])
		newCount := count(m[4])
		c := lineChange{Kind: "mod", Start: start - 1, End: start + newCount - 2, ID: id}
		switch {
		case newCount == 0:
			c = lineChange{Kind: "del", Start: start - 1, End: start - 1, ID: id}
		case oldCount == 0:
			c.Kind = "add"
		}
		if len(removed) > 0 {
			c.OldStart = oldStart - 1
			if len(removed) > maxOldLines {
				c.OldMore = len(removed) - maxOldLines
				removed = removed[:maxOldLines]
			}
			c.Old = removed
		}
		changes = append(changes, c)
	}
	return changes
}

// untrackedLines counts the lines of a file and hashes its content. A file too large to read is
// one line, with an ID from its size and modification time.
func untrackedLines(path string) (int, string) {
	fi, err := os.Stat(path)
	if err != nil || fi.Size() == 0 {
		return 0, ""
	}
	if fi.Size() > maxUntrackedRead {
		return 1, contentID(fmt.Sprint(fi.Size(), fi.ModTime().UnixNano()))
	}
	content, err := os.ReadFile(path)
	if err != nil || len(content) == 0 {
		return 0, ""
	}
	n := bytes.Count(content, []byte("\n"))
	if content[len(content)-1] != '\n' {
		n++
	}
	return n, contentID(string(content))
}

// contentID is a short hash identifying a change by its content.
func contentID(s string) string {
	h := fnv.New64a()
	h.Write([]byte(s))
	return strconv.FormatUint(h.Sum64(), 36)
}
