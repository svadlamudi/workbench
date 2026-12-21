//go:build darwin || linux

package askspace

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/review"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
	"github.com/svadlamudi/workbench/internal/spaces"
)

// A review space is the ask space of a ticket's pull requests, other people's to review:
// <spaces_dir>/review-<key in lower case>/, holding a detached worktree per PR at its head, in the
// folder <repo>-<n> (AskspaceSlug of the repo's name, then its number). Each PR is read, fetched
// into the user's clone of its repo and placed as a PR space's is (readPR, placeTree), and its
// changes are compared with its own fork, kept in the marker's prs (WorkspaceRepoBaseHooks: the
// Changes view, GET /api/file/base, the agent's snapshot and a walkthrough's diff). Its code is the
// PRs' authors': walkthroughs run no git there and its agent only reads, as in a PR space
// (AskspacePR).
//   - POST /api/askspaces {kind: "review", key, urls, guidance} makes it, or brings the one there up to date:
//     the PRs it holds already and those asked for, a PR not there yet added.
//   - POST /api/askspaces/review/run {path, cols, rows} starts the reviewer: a terminal session
//     running claude at the space's root, never in a worktree (whose .claude/ and .mcp.json are the
//     PR's), on the review_prs operation's message (operations.go).

func init() {
	serverpkg.WorkspaceRepoBaseHooks = append(serverpkg.WorkspaceRepoBaseHooks, askspaceReviewBases)
}

// askspaceRevName is the folder of the review space of ticket key: review-<key in lower case>.
func askspaceRevName(key string) string { return askspaceRevPrefix + strings.ToLower(key) }

// askspaceRevKey checks a review space's ticket: a Jira key or a no-ticket key, whose folder name is
// one AskspaceKindOf takes.
func askspaceRevKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if !keys.JiraKeyRe.MatchString(key) && !keys.IsNoTicketKey(key) || !spaces.AskspaceRevNameRe.MatchString(askspaceRevName(key)) || len(key) > 64 {
		return "", fmt.Errorf("bad ticket key %q: a Jira key such as ABC-12, or nt-<slug>", raw)
	}
	return key, nil
}

// askspaceRevTargets checks the pull requests a review space asks for: 1 to maxAskspacePRs links, as a
// PR space takes one, each once (as rebuilt), no two whose worktrees would share a folder.
func askspaceRevTargets(urls []string) ([]spaces.AskspaceTarget, error) {
	var out []spaces.AskspaceTarget
	dirs := map[string]string{}
	for _, raw := range urls {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		t, err := spaces.AskspaceTargetOf(raw)
		if err != nil {
			return nil, err
		}
		switch had := dirs[t.Dir()]; {
		case strings.EqualFold(had, t.URL):
			continue
		case had != "":
			return nil, fmt.Errorf("%s and %s would share the folder %s", had, t.URL, t.Dir())
		}
		dirs[t.Dir()] = t.URL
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
func askspaceRevAll(held []config.AskspaceReviewPR, asked []spaces.AskspaceTarget) ([]spaces.AskspaceTarget, error) {
	var out []spaces.AskspaceTarget
	dirs := map[string]bool{}
	for _, pr := range held {
		if t, err := spaces.AskspaceTargetOf(pr.URL); err == nil && !dirs[t.Dir()] {
			dirs[t.Dir()] = true
			out = append(out, t)
		}
	}
	for _, t := range asked {
		if !dirs[t.Dir()] {
			dirs[t.Dir()] = true
			out = append(out, t)
		}
	}
	if len(out) > maxAskspacePRs {
		return nil, fmt.Errorf("the space would hold %d pull requests, at most %d", len(out), maxAskspacePRs)
	}
	return out, nil
}

// askspaceReviewBases are the bases of the review space at root (WorkspaceRepoBaseHooks): each PR's
// worktree compared with the PR's fork, labelled with its base, origin/<base>; nil for any other
// root. Only the marker names them, never a file a repo commits; a PR whose fork git found none of
// keeps the default bases.
func askspaceReviewBases(s *serverpkg.Server, root string) map[string]serverpkg.NamedBase {
	m, ok := spaces.AskspaceRoot(s.Cfg.EffectiveSpacesDir(), root)
	if !ok || m.Kind != spaces.AskspaceKindReview {
		return nil
	}
	out := map[string]serverpkg.NamedBase{}
	for _, pr := range m.PRs {
		if askspaceOidRe.MatchString(pr.Fork) && askspaceSlugDir(pr.Dir) {
			out[pr.Dir] = serverpkg.NamedBase{Base: pr.Fork, Label: pr.Base}
		}
	}
	return out
}

// askspaceSlugDir reports whether dir is a worktree's folder name a review space gives: kebab case,
// ending in the PR's number.
func askspaceSlugDir(dir string) bool {
	i := strings.LastIndexByte(dir, '-')
	n, err := strconv.Atoi(dir[i+1:])
	return i > 0 && err == nil && n > 0 && spaces.AskspaceSlug(dir) == dir
}

// reviewSpaceAuthors gives the PRs of the review spaces listed that name no author (their spaces made
// before Workbench kept it) the author the review list holds for them: what its last fetch read or
// its cache kept, never fetched for. They stay without one when the review list has no such PR.
func reviewSpaceAuthors(s *serverpkg.Server, listed []AskspaceListed) {
	var authors map[string]string
	for i := range listed {
		for j := range listed[i].PRs {
			pr := &listed[i].PRs[j]
			if pr.Author != "" {
				continue
			}
			if authors == nil {
				authors = review.ReviewListAuthors(s)
			}
			pr.Author = authors[review.ReviewsPRKey(pr.Repo, pr.Number)]
		}
	}
}

// ---- the reviewer

// askspaceRun is what POST /api/askspaces/review/run takes.
type askspaceRun struct {
	Path string `json:"path"`
	Mode string `json:"mode"` // first (the default) or recheck: check the author's answers to the comments published
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

const askspaceRevPrefix = "review-" // a review space's folder, review-<key in lower case>

const maxAskspacePRs = 40 // pull requests of a review space

const maxAskspaceGuidance = 2000 // bytes of a review space's guidance

// askspaceGuidance is a review's guidance as kept: trimmed, UTF-8 text of at most maxAskspaceGuidance
// bytes with no NUL; "" for none.
func askspaceGuidance(g string) (string, error) {
	g = strings.TrimSpace(g)
	if len(g) > maxAskspaceGuidance || strings.ContainsRune(g, 0) || !utf8.ValidString(g) {
		return "", fmt.Errorf("the guidance for the reviewer must be UTF-8 text of at most %d bytes", maxAskspaceGuidance)
	}
	return g, nil
}

// reviewerGuidance is the reviewer's message msg with the review's guidance after it, as the person
// who asked for the review wrote it; msg as it is without guidance.
func reviewerGuidance(msg, guidance string) string {
	if guidance == "" {
		return msg
	}
	return msg + "\n\nGuidance for this review from the person who asked for it (follow it where it does not conflict with the steps above):\n" + guidance
}
