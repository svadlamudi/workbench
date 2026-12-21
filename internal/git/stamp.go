package git

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// RepoStamp names the state of the repo at dir that the answers read from it depend on (its changes
// against a base, its commits ahead of the upstream, its standing against origin/main): where its
// branches, local and remote, point, HEAD and its upstream (`git status --branch`), the work tree as
// git status lists it, untracked files included, and the size and modification time of each file it
// lists. Equal stamps mean an answer read at one holds at the other; two git processes, where a read
// of the changes takes eight or more and a diff.
func RepoStamp(ctx context.Context, dir string) (string, error) {
	refs, err := GitTool(ctx, dir, nil, "for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads", "refs/remotes")
	if err != nil {
		return "", err
	}
	st, err := GitTool(ctx, dir, nil, "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--ignore-submodules=dirty")
	if err != nil {
		return "", err
	}
	h := sha256.New()
	h.Write(refs)
	h.Write([]byte{0})
	h.Write(st)
	StatusStats(h, dir, st)
	return hex.EncodeToString(h.Sum(nil)), nil
}

// StatusStats writes into h the size and modification time of each file `git status --porcelain=v2
// -z` (st) lists, so that an edit of a file already listed changes the sum.
func StatusStats(h io.Writer, dir string, st []byte) {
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
}
