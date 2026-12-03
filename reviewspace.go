//go:build darwin || linux

package main

import (
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// A review space is the ask space of a ticket's pull requests, other people's to review:
// <spaces_dir>/review-<key in lower case>/, holding a detached worktree per PR at its head, in the
// folder <repo>-<n> (askspaceSlug of the repo's name, then its number). Each PR is read, fetched
// into the user's clone of its repo and placed as a PR space's is (readPR, placeTree), and its
// changes are compared with its own fork, kept in the marker's prs (workspaceRepoBaseHooks: the
// Changes view, GET /api/file/base, the agent's snapshot and a walkthrough's diff). Its code is the
// PRs' authors': walkthroughs run no git there and its agent only reads, as in a PR space
// (askspacePR).
//   - POST /api/askspaces {kind: "review", key, urls} makes it, or brings the one there up to date:
//     the PRs it holds already and those asked for, a PR not there yet added.
//   - POST /api/askspaces/review/run {path, cols, rows} starts the reviewer: a terminal session
//     running claude at the space's root, never in a worktree (whose .claude/ and .mcp.json are the
//     PR's), on the review_prs operation's message (operations.go).

func init() {
	workspaceRepoBaseHooks = append(workspaceRepoBaseHooks, askspaceReviewBases)
}

// askspaceRevName is the folder of the review space of ticket key: review-<key in lower case>.
func askspaceRevName(key string) string { return askspaceRevPrefix + strings.ToLower(key) }

// askspaceRevKey checks a review space's ticket: a Jira key or a no-ticket key, whose folder name is
// one askspaceKindOf takes.
func askspaceRevKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if !jiraKeyRe.MatchString(key) && !isNoTicketKey(key) || !askspaceRevNameRe.MatchString(askspaceRevName(key)) || len(key) > 64 {
		return "", fmt.Errorf("bad ticket key %q: a Jira key such as ABC-12, or nt-<slug>", raw)
	}
	return key, nil
}

// askspaceRevTargets checks the pull requests a review space asks for: 1 to maxAskspacePRs links, as a
// PR space takes one, each once (as rebuilt), no two whose worktrees would share a folder.
func askspaceRevTargets(urls []string) ([]askspaceTarget, error) {
	var out []askspaceTarget
	dirs := map[string]string{}
	for _, raw := range urls {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		t, err := askspaceTargetOf(raw)
		if err != nil {
			return nil, err
		}
		switch had := dirs[t.dir()]; {
		case strings.EqualFold(had, t.url):
			continue
		case had != "":
			return nil, fmt.Errorf("%s and %s would share the folder %s", had, t.url, t.dir())
		}
		dirs[t.dir()] = t.url
		out = append(out, t)
	}
	switch {
	case len(out) == 0:
		return nil, errors.New("give the ticket's pull requests: 1 or more links")
	case len(out) > maxAskspacePRs:
		return nil, fmt.Errorf("%d pull requests, at most %d", len(out), maxAskspacePRs)
	}
	return out, nil
}

// askspaceRevAll are the pull requests a review space brings up to date: those its marker lists, in
// its order, then those asked for that it has not, at most maxAskspacePRs.
func askspaceRevAll(held []askspaceReviewPR, asked []askspaceTarget) ([]askspaceTarget, error) {
	var out []askspaceTarget
	dirs := map[string]bool{}
	for _, pr := range held {
		if t, err := askspaceTargetOf(pr.URL); err == nil && !dirs[t.dir()] {
			dirs[t.dir()] = true
			out = append(out, t)
		}
	}
	for _, t := range asked {
		if !dirs[t.dir()] {
			dirs[t.dir()] = true
			out = append(out, t)
		}
	}
	if len(out) > maxAskspacePRs {
		return nil, fmt.Errorf("the space would hold %d pull requests, at most %d", len(out), maxAskspacePRs)
	}
	return out, nil
}

// askspaceReviewBases are the bases of the review space at root (workspaceRepoBaseHooks): each PR's
// worktree compared with the PR's fork, labelled with its base, origin/<base>; nil for any other
// root. Only the marker names them, never a file a repo commits; a PR whose fork git found none of
// keeps the default bases.
func askspaceReviewBases(s *server, root string) map[string]namedBase {
	m, ok := askspaceRoot(s.cfg.spacesDir(), root)
	if !ok || m.Kind != askspaceKindReview {
		return nil
	}
	out := map[string]namedBase{}
	for _, pr := range m.PRs {
		if askspaceOidRe.MatchString(pr.Fork) && askspaceSlugDir(pr.Dir) {
			out[pr.Dir] = namedBase{Base: pr.Fork, Label: pr.Base}
		}
	}
	return out
}

// askspaceSlugDir reports whether dir is a worktree's folder name a review space gives: kebab case,
// ending in the PR's number.
func askspaceSlugDir(dir string) bool {
	i := strings.LastIndexByte(dir, '-')
	n, err := strconv.Atoi(dir[i+1:])
	return i > 0 && err == nil && n > 0 && askspaceSlug(dir) == dir
}

// reviewSpacePR maps a review space's workspace-relative file path ("api-175/pkg/x.go") to its PR: the
// marker's entry whose worktree holds it, and the file's path in the repo, with slashes
// ("pkg/x.go"). An absolute path inside root is taken too. ok is false for a root that is no review
// space of spaces, a path outside every PR's worktree, or the worktree's folder itself.
func reviewSpacePR(spaces, root, file string) (pr askspaceReviewPR, inRepo string, ok bool) {
	m, isSpace := askspaceRoot(spaces, root)
	if !isSpace || m.Kind != askspaceKindReview {
		return askspaceReviewPR{}, "", false
	}
	if filepath.IsAbs(file) {
		rel, err := filepath.Rel(root, file)
		if err != nil {
			return askspaceReviewPR{}, "", false
		}
		file = rel
	}
	clean := path.Clean(filepath.ToSlash(file))
	dir, rest, cut := strings.Cut(clean, "/")
	if !cut || rest == "" || dir == ".." || strings.HasPrefix(clean, "/") {
		return askspaceReviewPR{}, "", false
	}
	i := slices.IndexFunc(m.PRs, func(p askspaceReviewPR) bool { return p.Dir == dir })
	if i < 0 {
		return askspaceReviewPR{}, "", false
	}
	return m.PRs[i], rest, true
}

// reviewSpacePRs is a review space's ticket key and PRs, from its marker, in its order; false for a
// root that is no review space of spaces (askspaceRoot).
func reviewSpacePRs(spaces, root string) (key string, prs []askspaceReviewPR, ok bool) {
	m, isSpace := askspaceRoot(spaces, root)
	if !isSpace || m.Kind != askspaceKindReview {
		return "", nil, false
	}
	return m.Key, slices.Clone(m.PRs), true
}

// reviewSpaceAuthors gives the PRs of the review spaces listed that name no author (their spaces made
// before Workbench kept it) the author the review list holds for them: what its last fetch read or
// its cache kept, never fetched for. They stay without one when the review list has no such PR.
func reviewSpaceAuthors(s *server, listed []askspaceListed) {
	var authors map[string]string
	for i := range listed {
		for j := range listed[i].PRs {
			pr := &listed[i].PRs[j]
			if pr.Author != "" {
				continue
			}
			if authors == nil {
				authors = reviewListAuthors(s)
			}
			pr.Author = authors[reviewsPRKey(pr.Repo, pr.Number)]
		}
	}
}

// ---- the reviewer

// askspaceRun is what POST /api/askspaces/review/run takes.
type askspaceRun struct {
	Path string `json:"path"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

const askspaceKindReview = "review"

const askspaceRevPrefix = "review-" // a review space's folder, review-<key in lower case>

const maxAskspacePRs = 40 // pull requests of a review space
