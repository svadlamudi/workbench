package git

import (
	"bytes"
	"fmt"
	"hash/fnv"
	"io"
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
	MaxBranches      = 200
	maxOldLines      = 200 // removed lines sent per change, for showing the old code
	// GitNoHooks is git's -c that turns its hooks off, for every git command Workbench runs: a
	// status or a diff that refreshes the index runs post-index-change, a checkout post-checkout, and
	// in an ask space's worktree, with a core.hooksPath relative to the worktree such as husky's,
	// those hooks would be files the PR commits.
	GitNoHooks = "core.hooksPath=" + os.DevNull
)

var (
	// DefaultBases are used when no base is chosen, or the chosen one does not exist. The one HEAD
	// forked from most recently wins, so a stale local main doesn't count upstream work as changes;
	// on a tie the first one names the base.
	DefaultBases = []string{"origin/main", "origin/master", "main", "master"}
	hunkRe       = regexp.MustCompile(`(?m)^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)
)

// LineChange is a run of changed lines in the working file, 0-based and inclusive. For "del",
// Start is the line the deleted lines were below (-1 for the top of the file).
type LineChange struct {
	Kind     string   `json:"kind"` // "add", "mod" or "del"
	Start    int      `json:"start"`
	End      int      `json:"end"`
	ID       string   `json:"id"`                 // follows the change's content, so a review mark survives edits elsewhere
	Old      []string `json:"old,omitempty"`      // the removed lines, for "mod" and "del"
	OldStart int      `json:"oldStart,omitempty"` // 0-based line of Old in the base
	OldMore  int      `json:"oldMore,omitempty"`  // removed lines left out of Old
}

// FileDiff is how one file differs from the base.
type FileDiff struct {
	Path      string       `json:"path"`   // absolute
	Rel       string       `json:"rel"`    // relative to the project
	Status    string       `json:"status"` // "A" (added or untracked) or "M"
	Changes   []LineChange `json:"changes"`
	Repo      string       `json:"repo"`                // the repo's directory relative to the project, "" for the root
	Untracked bool         `json:"untracked,omitempty"` // not known to git yet
}

// RepoInfo is one repo of a project and what its changes are against.
type RepoInfo struct {
	Path   string `json:"path"`            // relative to the project, "" for the root
	Base   string `json:"base"`            // e.g. "origin/main"; "HEAD" without a default base, "" before the first commit
	Branch string `json:"branch"`          // the checked-out branch, or a short commit when detached
	Dirty  bool   `json:"dirty"`           // tracked files have uncommitted changes, as of the last index (the tree's ★)
	Ahead  int    `json:"ahead,omitempty"` // commits on HEAD since it forked from the default base, whatever the base asked for
	Commit string `json:"-"`               // the commit its changes are against, which Base names: WalkDiff diffs against it
}

// DeletedFile is a file the base has and the working tree has not.
type DeletedFile struct {
	Repo string `json:"repo"` // the repo's directory relative to the project, "" for the root
	Rel  string `json:"rel"`  // relative to the project
	Path string `json:"path"` // absolute, where the file was
}

// repoChanges are the changed files of one repo, by path relative to it, and the deleted ones,
// against Commit, which Base names.
type repoChanges struct {
	Base    string
	Commit  string // what they are against: where HEAD forked from Base, or HEAD
	Files   map[string]*FileDiff
	Deleted []string
}

// ProjectChanges are the changed files of all repos in a project, sorted by path, and every repo,
// changed or not. Deleted files are listed apart, sorted by path: files holds those that can be
// opened. Indexing marks a change set made before the project's first index found its repos, so
// empty for now.
type ProjectChanges struct {
	Base     string        `json:"base"`
	Files    []*FileDiff   `json:"files"`
	Repos    []RepoInfo    `json:"repos"`
	Deleted  []DeletedFile `json:"deleted"`
	Indexing bool          `json:"indexing,omitempty"`
}

// GitRepoChanges diffs the repo at dir against where HEAD forked from base, including uncommitted
// edits and untracked files, and lists the files deleted since. It returns nil outside a repo or
// before the first commit.
func GitRepoChanges(dir, base string) *repoChanges {
	commit, label := GitBase(dir, base)
	if commit == "" {
		return nil
	}
	rc := &repoChanges{Base: label, Commit: commit, Files: map[string]*FileDiff{}}
	index := CopyIndex(dir)
	defer index.Remove()

	// Changed and deleted files, and their line runs, from one diff: its raw part lists them (a rename
	// is both, as --no-renames lists it), its -U0 patch has the runs. One walk of the tree, where a
	// --name-status diff and a patch took two.
	var deleted []string
	if out, err := gitOutputEnv(dir, index.Env, "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--raw", "-p", "-z", "-U0", commit); err == nil {
		raw, patch := splitRawPatch(string(out))
		for _, e := range raw {
			switch e.status {
			case "A":
				rc.Files[e.rel] = &FileDiff{Status: "A", Changes: []LineChange{}}
			case "M", "T":
				rc.Files[e.rel] = &FileDiff{Status: "M", Changes: []LineChange{}}
			case "D":
				deleted = append(deleted, e.rel)
			}
		}
		if len(rc.Files) > 0 && len(patch) <= maxDiffSize {
			for path, changes := range parsePatch(patch) {
				if d, ok := rc.Files[filepath.FromSlash(path)]; ok {
					d.Changes = changes
				}
			}
		}
	}

	// Untracked files are entirely new
	if out, err := gitOutputEnv(dir, index.Env, "ls-files", "-o", "--exclude-standard", "-z"); err == nil {
		for _, f := range strings.Split(string(out), "\x00") {
			if f == "" || strings.HasSuffix(f, "/") { // a trailing slash is a nested repo
				continue
			}
			rel := filepath.FromSlash(f)
			d := &FileDiff{Status: "A", Changes: []LineChange{}, Untracked: true}
			if n, id := UntrackedLines(filepath.Join(dir, rel)); n > 0 {
				d.Changes = append(d.Changes, LineChange{Kind: "add", Start: 0, End: n - 1, ID: id})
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

// rawEntry is one file of a diff's raw part: its status letter and its path, relative to the repo.
type rawEntry struct{ status, rel string }

// splitRawPatch splits the output of diff --raw -p -z into its raw part's files and its patch. Each
// raw file is ":<modes> <shas> <status>" and its path, each ending in a NUL; an empty field (two NULs:
// no path is empty) ends the raw part, and the patch follows as -p writes it without -z.
func splitRawPatch(out string) (raw []rawEntry, patch string) {
	head := out
	if i := strings.Index(out, "\x00\x00"); i >= 0 {
		head, patch = out[:i+1], out[i+2:]
	}
	fields := strings.Split(head, "\x00")
	for i := 0; i+1 < len(fields); i += 2 {
		meta := fields[i]
		if !strings.HasPrefix(meta, ":") {
			break
		}
		raw = append(raw, rawEntry{status: meta[strings.LastIndexByte(meta, ' ')+1:], rel: filepath.FromSlash(fields[i+1])})
	}
	return raw, patch
}

// GitBase returns the commit to diff against: where HEAD forked from base if this repo has it,
// else the most recent fork point from the default bases, else HEAD. Both results are empty
// outside a repo.
func GitBase(dir, base string) (commit, label string) {
	if base != "" && !strings.HasPrefix(base, "-") {
		if c := forkPoint(dir, base); c != "" {
			return c, base
		}
	}
	for _, b := range DefaultBases {
		c := mergeBase(dir, b)
		if c == "" || c == commit {
			continue
		}
		if commit == "" || IsAncestor(dir, commit, c) {
			commit, label = c, b
		}
	}
	if commit != "" {
		return commit, label
	}
	if _, err := GitOutput(dir, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); err == nil {
		return "HEAD", "HEAD"
	}
	return "", ""
}

// forkPoint is mergeBase for a base from the request. It first checks that the base names a
// commit, after --end-of-options, as a second guard besides GitBase refusing a leading "-".
func forkPoint(dir, ref string) string {
	if _, err := GitOutput(dir, "rev-parse", "--verify", "--quiet", "--end-of-options", ref+"^{commit}"); err != nil {
		return ""
	}
	return mergeBase(dir, ref)
}

// mergeBase returns where HEAD forked from ref, or "" if the repo has no such commit, HEAD is
// unborn or the histories are unrelated. A missing ref fails merge-base as it fails rev-parse, so
// the default bases, which can't be options, need no separate check.
func mergeBase(dir, ref string) string {
	out, err := GitOutput(dir, "merge-base", "HEAD", ref)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// IsAncestor reports whether commit a is an ancestor of commit b.
func IsAncestor(dir, a, b string) bool {
	_, err := GitOutput(dir, "merge-base", "--is-ancestor", a, b)
	return err == nil
}

// CommitsSince counts the commits on HEAD that commit, as GitBase answers it, lacks; 0 without one.
func CommitsSince(dir, commit string) int {
	if commit == "" {
		return 0
	}
	out, err := GitOutput(dir, "rev-list", "--count", commit+"..HEAD")
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(strings.TrimSpace(string(out)))
	return n
}

// GitBranches lists local branches, then remote ones, each sorted by name.
func GitBranches(dir string) []string {
	out, err := GitOutput(dir, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes")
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

// GitOutput runs git in dir, its hooks off (GitNoHooks); pathspecs are literal, so file names like
// "[id].tsx" match exactly.
func GitOutput(dir string, args ...string) ([]byte, error) {
	return gitOutputEnv(dir, nil, args...)
}

// gitOutputEnv is GitOutput with env added to the server's environment.
func gitOutputEnv(dir string, env []string, args ...string) ([]byte, error) {
	cmd := exec.Command("git", append([]string{"-c", GitNoHooks, "--literal-pathspecs", "-C", dir}, args...)...)
	if env != nil {
		cmd.Env = append(os.Environ(), env...)
	}
	return cmd.Output()
}

// IndexCopy is a private copy of a repo's index for the git commands that diff against the work
// tree. Such a diff refreshes the index it reads under its index.lock, optional locks off or not,
// so on the repo's own index it could make the user's git fail; the copy takes the refresh instead.
// Env has git read the copy; nil, when there is none, has git read the repo's own index.
type IndexCopy struct {
	Env  []string
	path string
}

// CopyIndex copies the index of the repo at dir, a linked worktree's own in one. The copy keeps the
// index's modification time, which git compares the files' with to tell a file edited in the same
// instant the index was written, whose size and time alone say nothing.
func CopyIndex(dir string) *IndexCopy {
	out, err := GitOutput(dir, "rev-parse", "--git-path", "index")
	if err != nil {
		return &IndexCopy{}
	}
	src := strings.TrimSpace(string(out))
	if !filepath.IsAbs(src) {
		src = filepath.Join(dir, src)
	}
	in, err := os.Open(src)
	if err != nil {
		return &IndexCopy{}
	}
	defer in.Close()
	fi, err := in.Stat()
	if err != nil {
		return &IndexCopy{}
	}
	f, err := os.CreateTemp("", "workbench-index-")
	if err != nil {
		return &IndexCopy{}
	}
	c := &IndexCopy{Env: []string{"GIT_INDEX_FILE=" + f.Name(), "GIT_OPTIONAL_LOCKS=0"}, path: f.Name()}
	_, copyErr := io.Copy(f, in)
	if closeErr := f.Close(); copyErr != nil || closeErr != nil || os.Chtimes(c.path, fi.ModTime(), fi.ModTime()) != nil {
		c.Remove()
		return &IndexCopy{}
	}
	return c
}

// Remove deletes the copy.
func (c *IndexCopy) Remove() {
	if c.path != "" {
		_ = os.Remove(c.path)
	}
}

// parsePatch splits a multi-file -U0 patch into line runs per new path. Splitting takes the newline
// ending every file's last line but the patch's last one, so each file's part gets it back: its last
// change's ID must not depend on whether another file follows.
func parsePatch(patch string) map[string][]LineChange {
	res := map[string][]LineChange{}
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
func parseHunks(diff string) []LineChange {
	changes := []LineChange{}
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
		c := LineChange{Kind: "mod", Start: start - 1, End: start + newCount - 2, ID: id}
		switch {
		case newCount == 0:
			c = LineChange{Kind: "del", Start: start - 1, End: start - 1, ID: id}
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

// UntrackedLines counts the lines of a file and hashes its content. A file too large to read is
// one line, with an ID from its size and modification time.
func UntrackedLines(path string) (int, string) {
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
