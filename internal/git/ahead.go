package git

import (
	"context"
	"errors"
	"strconv"
	"strings"
)

// Ahead is how a worktree's branch stands against its upstream: the commits a push would send.
// Without an upstream, Ahead counts the commits no remote branch has, and Pushed is false.
type Ahead struct {
	Branch   string `json:"branch"`
	Upstream string `json:"upstream,omitempty"`
	Ahead    int    `json:"ahead"`
	Pushed   bool   `json:"pushed"`
	Dirty    bool   `json:"dirty"`
}

var ErrDetached = errors.New("HEAD is detached: no branch to push")

// AheadOf reads how the worktree at dir stands against its upstream from one git status, which names
// the branch, its upstream and the commits between them, and lists the changed tracked files; a
// branch with no upstream, or one whose upstream is gone, takes a second process to count the
// commits no remote branch has.
func AheadOf(ctx context.Context, dir string) (Ahead, error) {
	out, err := GitTool(ctx, dir, nil, "status", "--porcelain=v2", "--branch", "--untracked-files=no")
	if err != nil {
		return Ahead{}, err
	}
	var a Ahead
	for _, line := range strings.Split(string(out), "\n") {
		switch {
		case strings.HasPrefix(line, "# branch.head "):
			a.Branch = strings.TrimPrefix(line, "# branch.head ")
		case strings.HasPrefix(line, "# branch.upstream "):
			a.Upstream = strings.TrimPrefix(line, "# branch.upstream ")
		case strings.HasPrefix(line, "# branch.ab "):
			a.Pushed = true
			ahead, _, _ := strings.Cut(strings.TrimPrefix(line, "# branch.ab +"), " ")
			a.Ahead, _ = strconv.Atoi(ahead)
		case line != "" && !strings.HasPrefix(line, "#"):
			a.Dirty = true
		}
	}
	if a.Branch == "(detached)" {
		return Ahead{}, ErrDetached
	}
	if a.Pushed {
		return a, nil
	}
	a.Upstream = ""
	n, err := GitTool(ctx, dir, nil, "rev-list", "--count", "HEAD", "--not", "--remotes")
	if err != nil {
		return a, err
	}
	a.Ahead, _ = strconv.Atoi(strings.TrimSpace(string(n)))
	return a, nil
}

// Commit is a commit as a push lists it: its short sha and subject.
type Commit struct {
	SHA     string `json:"sha"`
	Subject string `json:"subject"`
}

// CommitsAhead lists the newest max commits a push of the worktree at dir would send, newest first:
// those past its upstream when pushed, else those no remote branch has.
func CommitsAhead(ctx context.Context, dir string, pushed bool, max int) ([]Commit, error) {
	not := []string{"--not", "--remotes"}
	if pushed {
		not = []string{"--not", "@{upstream}"}
	}
	out, err := GitTool(ctx, dir, nil, append([]string{"log", "--format=%h%x1f%s", "-n", strconv.Itoa(max), "HEAD"}, not...)...)
	if err != nil {
		return nil, err
	}
	var cs []Commit
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if sha, subject, ok := strings.Cut(line, "\x1f"); ok {
			cs = append(cs, Commit{SHA: sha, Subject: subject})
		}
	}
	return cs, nil
}

// Push sends the branch to its upstream, or to origin under its own name, setting it as upstream,
// when it has none. A tree with uncommitted changes to tracked files is refused.
func Push(ctx context.Context, dir string) (Ahead, string, error) {
	a, err := AheadOf(ctx, dir)
	if err != nil {
		return a, "", err
	}
	if a.Dirty {
		return a, "", errors.New(a.Branch + " has uncommitted changes: commit or stash them first")
	}
	args := []string{"push"}
	if !a.Pushed {
		args = []string{"push", "--set-upstream", "origin", a.Branch}
	}
	cmd := GitToolCmd(ctx, dir, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return a, string(out), AsGitError(err, string(out))
	}
	after, err := AheadOf(ctx, dir)
	if err != nil {
		after = a
	}
	return after, strings.TrimSpace(string(out)), nil
}
