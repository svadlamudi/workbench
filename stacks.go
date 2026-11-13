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

// stackSuffix ends the name of a ticket's stack folder, <KEY>-stack.
const stackSuffix = "-stack"

// stackLeadKeyRe is a Jira-like key that starts a branch's name, with the dash after it.
var stackLeadKeyRe = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[0-9]+-`)

// stackRef is a stack group: its ticket's key, the ticket's space (parent), the group's folder name
// and its path, <spaces>/<KEY>-stack/<Group>.
type stackRef struct{ Key, Parent, Group, Path string }

// stackGroupDir is a group of a stack: its folder name, path and the folders of its worktrees, sorted.
type stackGroupDir struct {
	Group string
	Path  string
	Repos []string
}

// stackInfo is what GET /api/projects says of a group's project: its ticket's key and space, and the
// group.
type stackInfo struct {
	Key    string `json:"key"`
	Parent string `json:"parent"`
	Group  string `json:"group"`
}

// stackOf says whether path, a project's path or anything under it, is in a stack group,
// <spaces>/<KEY>-stack/<group>[/...], while the ticket's space, <spaces>/<KEY>, is a folder: without
// it the stack's folder is a workspace of its own and has no groups. Paths are taken as written.
func stackOf(spaces, path string) (st stackRef, ok bool) {
	if !filepath.IsAbs(spaces) || !filepath.IsAbs(path) {
		return stackRef{}, false
	}
	spaces = filepath.Clean(spaces)
	rel, err := filepath.Rel(spaces, filepath.Clean(path))
	if err != nil || !filepath.IsLocal(rel) {
		return stackRef{}, false
	}
	parts := strings.Split(rel, string(filepath.Separator))
	if len(parts) < 2 {
		return stackRef{}, false
	}
	key, isStack := strings.CutSuffix(parts[0], stackSuffix)
	if !isStack || !stackKeyName(key) || strings.HasPrefix(parts[1], ".") || !stackIsDir(filepath.Join(spaces, key)) {
		return stackRef{}, false
	}
	return stackRef{Key: key, Parent: filepath.Join(spaces, key), Group: parts[1], Path: filepath.Join(spaces, parts[0], parts[1])}, true
}

// stackKeyName reports whether a folder name can be a ticket's whose stack sits beside it: a name of
// its own, not hidden.
func stackKeyName(key string) bool {
	return key != "" && !strings.HasPrefix(key, ".")
}

// stackTicketPath is path, or for a path in a ticket's stack, <spaces>/<KEY>-stack or anything under
// it while <spaces>/<KEY> is a folder, the ticket's space: what the code that tells a path's ticket by
// the space it is in takes, so that a stack group's sessions, reviews and prompts are its ticket's.
func stackTicketPath(spaces, path string) string {
	if sr, ok := stackOf(spaces, path); ok {
		return sr.Parent
	}
	if !filepath.IsAbs(spaces) || !filepath.IsAbs(path) {
		return path
	}
	if clean := filepath.Clean(path); filepath.Dir(clean) == filepath.Clean(spaces) {
		if key, ok := strings.CutSuffix(filepath.Base(clean), stackSuffix); ok && stackKeyName(key) && stackIsDir(filepath.Join(spaces, key)) {
			return filepath.Join(filepath.Dir(clean), key)
		}
	}
	return path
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

// stackRepos are the folders of dir holding a worktree or a clone, sorted.
func stackRepos(dir string) []string {
	ents, _ := os.ReadDir(dir)
	var out []string
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, e.Name(), ".git")); err == nil {
			out = append(out, e.Name())
		}
	}
	return out
}

// stackIsDir reports whether path is a folder, through a link too.
func stackIsDir(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.IsDir()
}

// naturalCompare orders names as people count: runs of digits by their number (G2 before G10), the
// rest by its bytes, and names equal so far by their bytes.
func naturalCompare(a, b string) int {
	for i, j := 0, 0; i < len(a) && j < len(b); {
		da, db := isDigit(a[i]), isDigit(b[j])
		if da && db {
			ei, ej := digitsEnd(a, i), digitsEnd(b, j)
			na, nb := strings.TrimLeft(a[i:ei], "0"), strings.TrimLeft(b[j:ej], "0")
			if c := cmp.Or(cmp.Compare(len(na), len(nb)), strings.Compare(na, nb)); c != 0 {
				return c
			}
			i, j = ei, ej
			continue
		}
		if a[i] != b[j] {
			return cmp.Compare(a[i], b[j])
		}
		i, j = i+1, j+1
	}
	return cmp.Or(cmp.Compare(len(a), len(b)), strings.Compare(a, b))
}

func isDigit(c byte) bool { return '0' <= c && c <= '9' }

func digitsEnd(s string, i int) int {
	for i < len(s) && isDigit(s[i]) {
		i++
	}
	return i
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

// stackInfoOf is what GET /api/projects says of the project at path: its group's, for a group's own
// folder; nil for any other project.
func stackInfoOf(spaces, path string) *stackInfo {
	if st, ok := stackOf(spaces, path); ok && st.Path == filepath.Clean(path) {
		return &stackInfo{Key: st.Key, Parent: st.Parent, Group: st.Group}
	}
	return nil
}

// stackGroupProject is the project discovery makes of a group: its id's and name's base, from the
// stack folder's name and the group's.
func stackGroupProject(key, group string) (idBase, name string) {
	return key + stackSuffix + "-" + group, key + stackSuffix + "/" + group
}
