package main

// stacks.go: a ticket's stack. A ticket session may split a big ticket into a stack, a folder beside
// the ticket's space, <spaces_dir>/<KEY>-stack, holding groups, each a folder of worktrees all on one
// branch (<KEY>-stack/G4/<repo>), whose PRs target main or chain on another group's branch. While the
// ticket's space is there, discovery makes each group a workspace of its own (discover.go) in place of
// the stack's folder, and the ticket's workspace switches between them; a group's PRs, ticket, agent
// and walkthroughs are its ticket's, its Changes compared with the branch its PR is stacked on.
// GET /api/stacks (stackprs.go) tells where each group is at.

import (
	"cmp"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// stackLeadKeyRe is a Jira-like key that starts a branch's name, with the dash after it.
var stackLeadKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+-`)

// stackGroupDir is a group of a stack: its folder name, path and the folders of its worktrees, sorted.
type stackGroupDir struct {
	Group string
	Path  string
	Repos []string
}

// stackGroups lists the groups of key's stack, <spaces>/<key>-stack, in natural order (G2 before
// G10): its folders, not hidden, holding at least one worktree or clone, a folder whose .git is a file
// or a folder. A folder of logs or plain folders is no group.
func stackGroups(spaces, key string) []stackGroupDir {
	if !stackKeyName(key) {
		return nil
	}
	root := filepath.Join(spaces, key+stackSuffix)
	ents, _ := os.ReadDir(root)
	var out []stackGroupDir
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		g := stackGroupDir{Group: e.Name(), Path: filepath.Join(root, e.Name())}
		if g.Repos = stackRepos(g.Path); len(g.Repos) > 0 {
			out = append(out, g)
		}
	}
	slices.SortFunc(out, func(a, b stackGroupDir) int { return naturalCompare(a.Group, b.Group) })
	return out
}

// stackName is what a group is called: its branch without its owner's prefix (me/) and the key that
// starts it, KEY's, another Jira-like key's, or the no-ticket prefix nt-<KEY's letters and digits>;
// the group's folder name when that leaves nothing or the group has no one branch.
func stackName(key, group, branch string) string {
	name := branch
	if _, rest, ok := strings.Cut(name, "/"); ok {
		name = rest
	}
	nt := noTicketPrefix + nonSlug.ReplaceAllString(strings.ToLower(key), "") + "-"
	switch {
	case len(name) > len(key) && strings.EqualFold(name[:len(key)+1], key+"-"):
		name = name[len(key)+1:]
	case strings.HasPrefix(name, nt):
		name = name[len(nt):]
	default:
		name = strings.TrimPrefix(name, stackLeadKeyRe.FindString(name))
	}
	return cmp.Or(name, group)
}

// stackKeyHint is the first Jira-like key a group's branch names that is not its ticket's: the ticket
// a group split off would go to; "" for none.
func stackKeyHint(key, branch string) string {
	for _, k := range dashKeyRe.FindAllString(branch, -1) {
		if k != key {
			return k
		}
	}
	return ""
}
