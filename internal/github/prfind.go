//go:build darwin || linux

package github

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/keys"
	"github.com/svadlamudi/workbench/internal/ledger"
	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

const (
	prFindFirst     = "50" // PRs each search reads
	prFindBranches  = 4    // a ticket's branches searched for PRs stacked on them
	MaxWorkspacePRs = 40   // PRs a workspace's PRs tool lists
)

// prFindFields are what a search reads of a PR.
const prFindFields = `nodes { ... on PullRequest { url title headRefName baseRefName } }`

// prFound is what a search found of a ticket's PRs, or why it could not search.
type prFound struct {
	PRs   []PRFoundPR
	Error string
}

// PRFoundPR is an open PR of yours a search found: its address, title, head branch and base branch.
type PRFoundPR struct {
	URL, Title, Head, Base string
}

// PRHead is a workspace PR's head branch and the branch it merges into, where known: GET
// /api/prs/workspace's heads, by which the PRs tool groups them.
type PRHead struct {
	Branch string `json:"branch"`
	Base   string `json:"base,omitempty"`
}

// findKey is what a ticket's search is kept by: its key and the branches searched.
func findKey(key string, branches []string) string {
	return strings.Join(append([]string{key}, branches...), "\n")
}

// ticketBranches are the branches a ticket's ledger entry records, each once, sorted, at most
// prFindBranches.
func ticketBranches(repos map[string]ledger.LedgerRepo) []string {
	var out []string
	for _, name := range slices.Sorted(maps.Keys(repos)) {
		if b := repos[name].Branch; b != "" && !slices.Contains(out, b) && len(out) < prFindBranches {
			out = append(out, b)
		}
	}
	slices.Sort(out)
	return out
}

// FindArgs is the gh call searching GitHub for key's PRs: by key for a Jira key, and those stacked on
// each of branches; the searches go as typed fields, never into the query.
func FindArgs(key string, branches []string) []string {
	var vars, searches []string
	args := []string{"gh", "api", "graphql"}
	add := func(alias, q string) {
		vars = append(vars, "$"+alias+": String!")
		searches = append(searches, fmt.Sprintf("  %s: search(type: ISSUE, query: $%s, first: %s) { %s }", alias, alias, prFindFirst, prFindFields))
		args = append(args, "-f", alias+"="+q)
	}
	if !keys.IsNoTicketKey(key) {
		add("named", `is:pr is:open archived:false author:@me "`+key+`" sort:updated-desc`)
	}
	for i, b := range branches {
		add(fmt.Sprintf("stacked%d", i), "is:pr is:open archived:false author:@me base:"+b)
	}
	query := fmt.Sprintf("query(%s) {\n  rateLimit { cost remaining resetAt }\n%s\n}", strings.Join(vars, ", "), strings.Join(searches, "\n"))
	return slices.Insert(args, 3, "-f", "query="+query)
}

// findResponse is what gh api graphql prints for FindArgs' query: each search by its alias.
type findResponse struct {
	Data   map[string]findSearch `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

type findSearch struct {
	Cost      *int `json:"cost"`
	Remaining int  `json:"remaining"`
	ResetAt   string
	Nodes     []*struct {
		URL         string `json:"url"`
		Title       string `json:"title"`
		HeadRefName string `json:"headRefName"`
		BaseRefName string `json:"baseRefName"`
	} `json:"nodes"`
}

// queryFound searches GitHub for the PRs of the ticket and branches findKey made into k, in a PR
// slot, unless GitHub's budget is low.
func (p *PROps) queryFound(k string) prFound {
	parts := strings.Split(k, "\n")
	key, branches := parts[0], parts[1:]
	p.Slots <- struct{}{}
	defer func() { <-p.Slots }()
	if rate, low := p.Budget(p.Now()); low {
		return prFound{Error: BudgetWords(rate)}
	}
	ctx, cancel := context.WithTimeout(context.Background(), p.Timeout)
	defer cancel()
	stdout, stderr, err := p.Run(ctx, FindArgs(key, branches))
	res, parseErr := httpx.DecodeLoose[findResponse](bytes.TrimSpace(stdout))
	switch {
	case ctx.Err() != nil:
		return prFound{Error: fmt.Sprintf("gh timed out after %s", p.Timeout)}
	case parseErr == nil && res.Data != nil:
		if r, ok := res.Data["rateLimit"]; ok && r.Cost != nil {
			p.NoteRate(InboxRate{Cost: *r.Cost, Remaining: r.Remaining, ResetAt: r.ResetAt})
		}
		out := prFound{PRs: []PRFoundPR{}}
		for _, alias := range slices.Sorted(maps.Keys(res.Data)) {
			for _, n := range res.Data[alias].Nodes {
				if n != nil && keys.ValidPRURL(n.URL) {
					out.PRs = append(out.PRs, PRFoundPR{URL: n.URL, Title: n.Title, Head: n.HeadRefName, Base: n.BaseRefName})
				}
			}
		}
		p.mu.Lock()
		p.lastFound[k] = out
		p.mu.Unlock()
		return out
	}
	gqlErr := ErrNoGHAnswer
	if parseErr == nil && len(res.Errors) > 0 && res.Errors[0].Message != "" {
		gqlErr = errors.New(res.Errors[0].Message)
	}
	return prFound{Error: GHFailure(InboxHost, gqlErr, stderr, err)}
}

// StackPRFinder finds the PRs whose head is one of a stack group's branches (stackprs.go).
type StackPRFinder interface {
	FindStackPRs(ctx context.Context, branches []string) string
	KeptStackPRs(branches []string) []PRFoundPR
}

// StackPRsOf is the server's stacks, as the PRs of a stack group are found; the stacks set it.
var StackPRsOf func(s *serverpkg.Server) StackPRFinder

// find searches GitHub for a ticket's PRs, unless what was kept is good still (PRCache); for a stack
// group, the PRs whose head is one of its branches (stackprs.go).
func (p *PROps) find(ctx context.Context, w PRWorkspace) prFound {
	if w.Stack != "" {
		return prFound{Error: StackPRsOf(p.o.S).FindStackPRs(ctx, ticketBranches(w.Repos))}
	}
	return p.found.Get(ctx, findKey(w.Key, ticketBranches(w.Repos)), false)
}

// keptFound is what the last search that worked found of a ticket's PRs, however long ago, without
// asking GitHub; for a stack group, of its branches' PRs.
func (p *PROps) keptFound(w PRWorkspace) []PRFoundPR {
	if w.Stack != "" {
		return StackPRsOf(p.o.S).KeptStackPRs(ticketBranches(w.Repos))
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.lastFound[findKey(w.Key, ticketBranches(w.Repos))].PRs
}

// StackMatcher tells whether a PR of yours is a stack group's for its workspace: its head is one of
// the group's branches, unless the ledger records it for another ticket than the group's, key.
func StackMatcher(key string, branches []string, claims map[string]string) func(url, title, head, base string) bool {
	return func(url, _, head, _ string) bool {
		if owner, ok := claims[strings.ToLower(url)]; ok && owner != key {
			return false
		}
		return head != "" && slices.Contains(branches, head)
	}
}

// workspaceMatcher tells whether an open PR of yours, by its address, title, head branch and base
// branch, is key's for its workspace: stacked on one of its branches; or, for a Jira key, its head
// branch naming key (KeyToken), or its title's first key in upper case being key. A PR the ledger
// records for another ticket (claims: the ticket of each PR it records, by address in lower case) is
// that ticket's.
func workspaceMatcher(key string, branches []string, claims map[string]string) func(url, title, head, base string) bool {
	names := KeyToken(key)
	return func(url, title, head, base string) bool {
		if owner, ok := claims[strings.ToLower(url)]; ok && owner != key {
			return false
		}
		switch {
		case base != "" && slices.Contains(branches, base):
			return true
		case keys.IsNoTicketKey(key):
			return false
		case names(head):
			return true
		}
		return names(title) && cmp.Or(keys.DashKeyRe.FindString(title), key) == key
	}
}

// orderPRs groups a workspace's PRs by head branch, the ticket's own branches first and then the
// others by name, each group by address, keeping at most MaxWorkspacePRs.
func orderPRs(prs []string, heads map[string]PRHead, branches []string) []string {
	rank := func(u string) (int, string) {
		b := heads[u].Branch
		if i := slices.Index(branches, b); i >= 0 {
			return i, ""
		}
		return len(branches), b
	}
	out := slices.Clone(prs)
	slices.SortStableFunc(out, func(a, b string) int {
		ra, na := rank(a)
		rb, nb := rank(b)
		return cmp.Or(cmp.Compare(ra, rb), strings.Compare(na, nb), ComparePRs(a, b))
	})
	return out[:min(len(out), MaxWorkspacePRs)]
}

// ComparePRs orders PR addresses by repo, then number.
func ComparePRs(a, b string) int {
	_, oa, ra, na := keys.PRParts(a)
	_, ob, rb, nb := keys.PRParts(b)
	return cmp.Or(strings.Compare(strings.ToLower(oa+"/"+ra), strings.ToLower(ob+"/"+rb)), cmp.Compare(na, nb))
}

// KeyToken reports whether a PR's title or head branch names key as a whole token, in any case: no
// letter or digit on either side of it, so that PROJ-12 is not found in PROJ-123.
func KeyToken(key string) func(s string) bool {
	re := regexp.MustCompile(`(?i)(?:^|[^A-Za-z0-9])` + regexp.QuoteMeta(key) + `(?:[^A-Za-z0-9]|$)`)
	return re.MatchString
}
