//go:build darwin || linux

package tickets

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/git"
)

// Splitting a file's changes across groups (docs/hunks design, sections 1 and 2): a change is one hunk
// of the pinned -U0 diff (breakupHunks); a group's copy of a split file is the fork's blob with its
// chosen changes laid in, written by breakupBuild, never patched.

const (
	breakupSplitMaxChanges = 200     // changes of a file it splits
	breakupSplitMaxBytes   = 1 << 20 // bytes of a file, before or after, it splits
	breakupSplitMaxBlock   = 2000    // lines of one change of a file it splits
	breakupNoSHA           = "0000000000000000000000000000000000000000"
)

// The reasons a file moves whole, as GET /api/stacks/breakup's whole says them.
const (
	breakupWholeDeleted  = "deleted"
	breakupWholeBinary   = "binary"
	breakupWholeSymlink  = "symlink"
	breakupWholeModule   = "submodule"
	breakupWholeMode     = "mode changed"
	breakupWholeTooLarge = "too large to split"
	breakupWholeRebuild  = "not rebuilt exactly"
	breakupWholeOne      = "one change"
	breakupWholeReplace  = "one change that replaces lines"
)

// breakupEntry is a changed file's two sides as git diff --raw tells them: modes and blobs, the zero
// id for a side the file is missing on.
type breakupEntry struct{ oldMode, newMode, oldSHA, newSHA string }

// breakupSplit is what splitting a file takes: its entry, its blobs before and after, its changes,
// and whether they may be dealt out (splittable: two or more, or one that can be cut).
type breakupSplit struct {
	entry      breakupEntry
	base, snap []byte
	hunks      []breakupHunk
	splittable bool
}

// breakupRaw reads git diff --raw between fork and tree into each file's entry, by its path in the repo.
func breakupRaw(ctx context.Context, dir, fork, tree string) (map[string]breakupEntry, error) {
	out, err := git.GitTool(ctx, dir, nil, "diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-ext-diff", fork, tree)
	if err != nil {
		return nil, err
	}
	entries := map[string]breakupEntry{}
	recs := strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00")
	for i := 0; i+1 < len(recs); i += 2 {
		f := strings.Fields(strings.TrimPrefix(recs[i], ":"))
		if len(f) < 4 {
			continue
		}
		entries[recs[i+1]] = breakupEntry{oldMode: f[0], newMode: f[1], oldSHA: f[2], newSHA: f[3]}
	}
	return entries, nil
}

// breakupBlobs reads blobs by id from a repo with one git cat-file --batch, skipping any over max
// bytes; an id it cannot read is missing from the answer.
func breakupBlobs(ctx context.Context, dir string, ids []string, max int64) (map[string][]byte, error) {
	out := map[string][]byte{}
	if len(ids) == 0 {
		return out, nil
	}
	cmd := git.GitToolCmd(ctx, dir, "cat-file", "--batch")
	cmd.Stdin = strings.NewReader(strings.Join(ids, "\n") + "\n")
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	r := bufio.NewReader(pipe)
	for range ids {
		head, err := r.ReadString('\n')
		if err != nil {
			break
		}
		f := strings.Fields(head)
		if len(f) != 3 {
			continue // "<id> missing"
		}
		size, err := strconv.ParseInt(f[2], 10, 64)
		if err != nil {
			break
		}
		body := make([]byte, size+1)
		if _, err := io.ReadFull(r, body); err != nil {
			break
		}
		if f[1] == "blob" && size <= max {
			out[f[0]] = body[:size]
		}
	}
	_ = cmd.Wait()
	return out, nil
}

// breakupSplits reads, for each of src's changed files, whether it can be split: its hunks and, when
// it moves whole, why. A file splits when it is text, changed or added (not deleted, a symlink, a
// submodule or with its mode changed), at most breakupSplitMaxBytes on both sides, with at most
// breakupSplitMaxChanges changes of at most breakupSplitMaxBlock lines each, two of them or one that
// can be cut; and when laying every change onto the fork's blob gives the snapshot's blob exactly.
func breakupSplits(ctx context.Context, src *breakupSource, diffs map[string]breakupFileDiff) error {
	entries, err := breakupRaw(ctx, src.dir, src.fork, src.tree)
	if err != nil {
		return err
	}
	var ids []string
	for _, f := range src.files {
		e := entries[strings.TrimPrefix(f.Path, src.repo+"/")]
		if f.Binary || f.Status == "D" || e.newSHA == "" {
			continue
		}
		for _, id := range []string{e.oldSHA, e.newSHA} {
			if id != breakupNoSHA {
				ids = append(ids, id)
			}
		}
	}
	blobs, err := breakupBlobs(ctx, src.dir, ids, breakupSplitMaxBytes)
	if err != nil {
		return err
	}
	src.splits = map[string]*breakupSplit{}
	for i := range src.files {
		f := &src.files[i]
		e := entries[strings.TrimPrefix(f.Path, src.repo+"/")]
		fd, ok := diffs[f.Path]
		sp := &breakupSplit{entry: e, hunks: fd.Hunks}
		f.Whole = breakupWholeReason(*f, e, fd, ok)
		if f.Whole == "" {
			var okBase, okSnap bool
			sp.base, okBase = blobs[e.oldSHA]
			if e.oldSHA == breakupNoSHA {
				sp.base, okBase = nil, true
			}
			sp.snap, okSnap = blobs[e.newSHA]
			switch {
			case !okBase || !okSnap:
				f.Whole = breakupWholeTooLarge
			case !bytes.Equal(breakupBuild(sp.base, sp.snap, sp.hunks, breakupAll(len(sp.hunks))), sp.snap):
				f.Whole = breakupWholeRebuild
			}
		}
		if f.Whole == "" && len(sp.hunks) == 1 && sp.hunks[0].Lines == 0 {
			f.Whole = breakupWholeOne
			if sp.hunks[0].Add > 0 && sp.hunks[0].Del > 0 {
				f.Whole = breakupWholeReplace
			}
		}
		if f.Whole != "" {
			for k := range fd.Hunks {
				fd.Hunks[k].Lines = 0 // it moves whole: nothing of it is cut
			}
		}
		if f.Whole == "" && len(sp.hunks) > 0 {
			sp.splittable = true
			src.splits[f.Path] = sp
			f.Hunks = sp.hunks
		}
	}
	return nil
}

// breakupWholeReason is why a file moves whole whatever its changes, "" when they may say otherwise.
func breakupWholeReason(f breakupFile, e breakupEntry, fd breakupFileDiff, read bool) string {
	switch {
	case f.Status == "D":
		return breakupWholeDeleted
	case e.oldMode == "120000" || e.newMode == "120000":
		return breakupWholeSymlink
	case e.oldMode == "160000" || e.newMode == "160000":
		return breakupWholeModule
	case f.Binary:
		return breakupWholeBinary
	case f.Status == "T" || e.oldMode != "000000" && e.oldMode != e.newMode:
		return breakupWholeMode
	case !read || len(fd.Hunks) > breakupSplitMaxChanges:
		return breakupWholeTooLarge
	}
	for _, h := range fd.Hunks {
		if h.Old[1] > breakupSplitMaxBlock || h.New[1] > breakupSplitMaxBlock {
			return breakupWholeTooLarge
		}
	}
	return ""
}

// breakupPick is what a group takes of one change: nothing, all of it, or (lines set) the lines whose
// flags are on, counted from 1 (lines[0] unused), of a change that can be cut.
type breakupPick struct {
	all   bool
	lines []bool
}

func (p breakupPick) none() bool { return !p.all && !slices.Contains(p.lines, true) }

// breakupAll picks all of n changes.
func breakupAll(n int) []breakupPick {
	out := make([]breakupPick, n)
	for i := range out {
		out[i].all = true
	}
	return out
}

// breakupLines splits text into its lines, each with its own ending, the last without one when the
// text has none.
func breakupLines(text []byte) [][]byte {
	var out [][]byte
	for len(text) > 0 {
		i := bytes.IndexByte(text, '\n')
		if i < 0 {
			out = append(out, text)
			break
		}
		out = append(out, text[:i+1])
		text = text[i+1:]
	}
	return out
}

// breakupBuild lays the picked changes onto base: each change's old lines are replaced by its new
// lines, read from snap; of a change cut, an added block keeps only its picked lines and a removed
// block removes only its picked lines. The bytes pass through untouched: line endings, a missing
// final newline, text that is not UTF-8.
func breakupBuild(base, snap []byte, hunks []breakupHunk, picks []breakupPick) []byte {
	old, now := breakupLines(base), breakupLines(snap)
	var out bytes.Buffer
	at := 0
	for i, h := range hunks {
		start := h.Old[0]
		if h.Old[1] > 0 {
			start--
		}
		start = min(max(start, at), len(old))
		end := min(start+h.Old[1], len(old))
		for _, l := range old[at:start] {
			out.Write(l)
		}
		removed := old[start:end]
		var added [][]byte
		if h.New[1] > 0 {
			from := min(max(h.New[0]-1, 0), len(now))
			added = now[from:min(from+h.New[1], len(now))]
		}
		p := picks[i]
		switch {
		case p.all:
			for _, l := range added {
				out.Write(l)
			}
		case p.none():
			for _, l := range removed {
				out.Write(l)
			}
		case h.Del == 0: // lines of an added block
			for k, l := range added {
				if k+1 < len(p.lines) && p.lines[k+1] {
					out.Write(l)
				}
			}
		default: // lines of a removed block: the picked ones go
			for k, l := range removed {
				if k+1 >= len(p.lines) || !p.lines[k+1] {
					out.Write(l)
				}
			}
		}
		at = end
	}
	for _, l := range old[at:] {
		out.Write(l)
	}
	return out.Bytes()
}

// breakupRef is a request's name of a change: its id, and of a change cut its first and last line,
// counted from 1 (both 0: the whole change).
type breakupRef struct {
	id       string
	from, to int
}

// breakupParseRef reads "<id>" or "<id>:<from>-<to>".
func breakupParseRef(s string) (breakupRef, error) {
	id, rng, cut := strings.Cut(s, ":")
	if id == "" || len(id) > 40 {
		return breakupRef{}, fmt.Errorf("%q is no change's id", s)
	}
	if !cut {
		return breakupRef{id: id}, nil
	}
	a, b, ok := strings.Cut(rng, "-")
	from, err1 := strconv.Atoi(a)
	to, err2 := strconv.Atoi(b)
	if !ok || err1 != nil || err2 != nil || from < 1 || to < from {
		return breakupRef{}, fmt.Errorf("%q names no lines: write <id>:<from>-<to>, from 1", s)
	}
	return breakupRef{id: id, from: from, to: to}, nil
}

// breakupRefs writes picks back as a request names them: each change whole by its id, each run of a
// cut change's picked lines as <id>:<from>-<to>, a run of all its lines as its id; touching runs are one.
func breakupRefs(hunks []breakupHunk, picks []breakupPick) []string {
	var out []string
	for i, h := range hunks {
		p := picks[i]
		if p.all {
			out = append(out, h.ID)
			continue
		}
		for from := 1; from < len(p.lines); from++ {
			if !p.lines[from] {
				continue
			}
			to := from
			for to+1 < len(p.lines) && p.lines[to+1] {
				to++
			}
			if from == 1 && to == h.Lines {
				out = append(out, h.ID)
			} else {
				out = append(out, fmt.Sprintf("%s:%d-%d", h.ID, from, to))
			}
			from = to
		}
	}
	return out
}

// breakupUnion is picks a and b together, a change whole when it is whole in either or every line of
// it is picked in the two.
func breakupUnion(hunks []breakupHunk, a, b []breakupPick) []breakupPick {
	out := make([]breakupPick, len(hunks))
	for i, h := range hunks {
		if a[i].all || b[i].all {
			out[i].all = true
			continue
		}
		if a[i].lines == nil && b[i].lines == nil {
			continue
		}
		lines := make([]bool, h.Lines+1)
		every := true
		for k := 1; k <= h.Lines; k++ {
			lines[k] = k < len(a[i].lines) && a[i].lines[k] || k < len(b[i].lines) && b[i].lines[k]
			every = every && lines[k]
		}
		if every {
			out[i].all = true
		} else {
			out[i].lines = lines
		}
	}
	return out
}

// breakupEvery says whether picks take every change of a file whole.
func breakupEvery(picks []breakupPick) bool {
	for _, p := range picks {
		if !p.all {
			return false
		}
	}
	return true
}

// breakupIndex builds trees in a scratch index of a repo, so that its own index and files are never
// touched: read starts it from a tree, set puts entries in or takes paths out, write gives the tree.
type breakupIndex struct {
	ctx  context.Context
	dir  string
	file string
}

func newBreakupIndex(ctx context.Context, dir string) (*breakupIndex, error) {
	f, err := os.CreateTemp("", "workbench-breakup-build-*")
	if err != nil {
		return nil, err
	}
	f.Close()
	os.Remove(f.Name())
	return &breakupIndex{ctx: ctx, dir: dir, file: f.Name()}, nil
}

func (x *breakupIndex) close() { os.Remove(x.file) }

func (x *breakupIndex) git(stdin []byte, args ...string) (string, error) {
	cmd := git.GitToolCmd(x.ctx, x.dir, args...)
	cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+x.file)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", git.AsGitError(err, stderr.String())
	}
	return strings.TrimSpace(string(out)), nil
}

// hashObject writes content as a blob of the repo, as it is: no filter, no line ending changed.
func (x *breakupIndex) hashObject(content []byte) (string, error) {
	return x.git(content, "hash-object", "-w", "--no-filters", "--stdin")
}

// tree builds start with the entries changed: path (in the repo) to "<mode> <blob>", or "" to take it
// out.
func (x *breakupIndex) tree(start string, entries map[string]string) (string, error) {
	if _, err := x.git(nil, "read-tree", start); err != nil {
		return "", err
	}
	var in bytes.Buffer
	for _, path := range slices.Sorted(maps.Keys(entries)) {
		if e := entries[path]; e != "" {
			mode, blob, _ := strings.Cut(e, " ")
			fmt.Fprintf(&in, "%s %s\t%s\x00", mode, blob, path)
		} else {
			fmt.Fprintf(&in, "0 %s\t%s\x00", breakupNoSHA, path)
		}
	}
	if in.Len() > 0 {
		if _, err := x.git(in.Bytes(), "update-index", "-z", "--index-info"); err != nil {
			return "", err
		}
	}
	return x.git(nil, "write-tree")
}

// breakupConflicts says whether two copies of a file made from one base conflict when merged, as git
// merge-file would merge the second PR after the first.
func breakupConflicts(ctx context.Context, base, ours, theirs []byte) (bool, error) {
	dir, err := os.MkdirTemp("", "workbench-breakup-merge-")
	if err != nil {
		return false, err
	}
	defer os.RemoveAll(dir)
	names := []string{filepath.Join(dir, "ours"), filepath.Join(dir, "base"), filepath.Join(dir, "theirs")}
	for i, b := range [][]byte{ours, base, theirs} {
		if err := os.WriteFile(names[i], b, 0o600); err != nil {
			return false, err
		}
	}
	cmd := git.GitToolCmd(ctx, dir, append([]string{"merge-file", "-p", "--quiet"}, names...)...)
	cmd.Stdout = io.Discard
	err = cmd.Run()
	var exit *exec.ExitError
	switch {
	case err == nil:
		return false, nil
	case errors.As(err, &exit) && exit.ExitCode() > 0 && exit.ExitCode() < 128:
		return true, nil
	}
	return false, err
}
