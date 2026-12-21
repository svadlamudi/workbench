package tickets

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/svadlamudi/workbench/internal/git"
)

// breakupHunkArgs is the one diff call a break-up's hunks come from, pinned so that the user's git
// config cannot move them: every change on its own (-U0), the same algorithm, no renames, external
// diff, textconv, colour, relative paths or other prefixes.
var breakupHunkArgs = []string{"diff", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--diff-algorithm=histogram", "--indent-heuristic", "-U0",
	"--src-prefix=a/", "--dst-prefix=b/", "--no-relative"}

// breakupHunk is one change of a file, as breakupHunkArgs finds it: N its place in the file from 1;
// ID "h" and 10 hex of SHA-256 over the path, the old range and the removed and added lines, which
// stays while other parts of the file change; Old and New the ranges (start, count); Head the
// function or line git names it by; Body its lines.
type breakupHunk struct {
	ID       string
	N        int
	Old, New [2]int
	Add, Del int
	Head     string
	Body     string
}

// breakupFileDiff is one file's diff: its header lines (diff --git to the first hunk) and its hunks.
type breakupFileDiff struct {
	Header string
	Hunks  []breakupHunk
}

var breakupHunkLineRe = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$`)

// breakupHunks reads every changed file's hunks in a repo from fork to tree, by <repo>/<path>, at most
// limit bytes of diff; a file the limit cut is left out.
func breakupHunks(ctx context.Context, dir, repo, fork, tree string, limit int64) (map[string]breakupFileDiff, int64, error) {
	out, cut, err := git.GitToolCapped(ctx, dir, limit, append(append([]string{}, breakupHunkArgs...), fork, tree)...)
	if err != nil {
		return nil, 0, err
	}
	chunks := breakupPatchChunks(repo, string(out))
	if cut {
		last, at := "", -1
		for path := range chunks {
			if i := strings.LastIndex(string(out), "diff --git a/"+strings.TrimPrefix(path, repo+"/")+" "); i > at {
				last, at = path, i
			}
		}
		delete(chunks, last)
	}
	files := make(map[string]breakupFileDiff, len(chunks))
	for path, chunk := range chunks {
		files[path] = breakupParseFile(path, chunk)
	}
	return files, int64(len(out)), nil
}

// breakupParseFile reads one file's part of a -U0 diff into its header and hunks, numbered in order.
func breakupParseFile(path, chunk string) breakupFileDiff {
	var fd breakupFileDiff
	var h *breakupHunk
	var body strings.Builder
	end := func() {
		if h == nil {
			return
		}
		h.Body = body.String()
		var del, add strings.Builder
		for _, l := range strings.SplitAfter(h.Body, "\n") {
			switch {
			case strings.HasPrefix(l, "-"):
				del.WriteString(l[1:])
			case strings.HasPrefix(l, "+"):
				add.WriteString(l[1:])
			}
		}
		sum := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d,%d\x00%s\x00%s", path, h.Old[0], h.Old[1], del.String(), add.String())))
		h.ID = "h" + hex.EncodeToString(sum[:])[:10]
		fd.Hunks = append(fd.Hunks, *h)
		body.Reset()
	}
	for _, l := range strings.SplitAfter(chunk, "\n") {
		if m := breakupHunkLineRe.FindStringSubmatch(strings.TrimSuffix(l, "\n")); m != nil {
			end()
			num := func(s string) int {
				if s == "" {
					return 1
				}
				n, _ := strconv.Atoi(s)
				return n
			}
			h = &breakupHunk{N: len(fd.Hunks) + 1, Old: [2]int{num(m[1]), num(m[2])}, New: [2]int{num(m[3]), num(m[4])}, Head: m[5]}
			continue
		}
		if h == nil {
			fd.Header += l
			continue
		}
		switch {
		case strings.HasPrefix(l, "+"):
			h.Add++
		case strings.HasPrefix(l, "-"):
			h.Del++
		}
		body.WriteString(l)
	}
	end()
	return fd
}

// line is the hunk's header as Claude reads it: its number, its ranges and what git names it by.
func (h breakupHunk) line() string {
	r := func(sign string, x [2]int) string {
		if x[1] == 1 {
			return fmt.Sprintf("%s%d", sign, x[0])
		}
		return fmt.Sprintf("%s%d,%d", sign, x[0], x[1])
	}
	return strings.TrimRight(fmt.Sprintf("#%d @@ %s %s @@ %s", h.N, r("-", h.Old), r("+", h.New), h.Head), " ")
}

// numbered is the file's whole patch with each hunk's header numbered as line shows it.
func (fd breakupFileDiff) numbered() string {
	var b strings.Builder
	b.WriteString(fd.Header)
	for _, h := range fd.Hunks {
		b.WriteString(h.line() + "\n" + h.Body)
	}
	return b.String()
}
