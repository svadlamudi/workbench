//go:build darwin || linux

package tickets

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"path/filepath"
	"slices"
	"strings"

	"github.com/svadlamudi/workbench/internal/config"
	"github.com/svadlamudi/workbench/internal/fsx"
	"github.com/svadlamudi/workbench/internal/github"
	"github.com/svadlamudi/workbench/internal/httpx"
	"github.com/svadlamudi/workbench/internal/jira"
	"github.com/svadlamudi/workbench/internal/journal"
	"github.com/svadlamudi/workbench/internal/keys"
	ledgerpkg "github.com/svadlamudi/workbench/internal/ledger"
	"github.com/svadlamudi/workbench/internal/timex"
	"github.com/svadlamudi/workbench/internal/writes"
)

// POST /api/tickets/track puts a Jira issue on the board without a session or a space, as the
// board's Track on board does for work Jira has in progress, or in review already: the ticket tool
// records the ticket, the open PRs of yours that are its, and the status they put it in. Jira and
// GitHub are only read, GitHub while it is on, and no terminal starts. A track that stopped after
// `start` left the ticket in the ledger, which the next track takes up, recording what that one left
// out.

// Why POST /api/tickets/track leaves an issue off the board, as its 409's error says, beside
// todoSubmitting while the ticket's submit slot is held.
const (
	trackTracked = "tracked" // the ledger has it already, and not as a track left unfinished
	trackDone    = "done"    // Jira has it done, or in the merged status, merged and waiting for a release
	trackEpic    = "epic"    // an epic, whose children are the work: the Board shows it as a section, not a card
)

const (
	trackFields      = "summary,status,issuetype" // what tracking reads of the issue in Jira
	trackSearchFirst = "10"                       // the PRs the search on GitHub reads
)

// trackMatch is how a PR of yours names the ticket it might be tracked for, the stronger the later.
type trackMatch int

const (
	matchNone   trackMatch = iota // not its PR: the PR names it nowhere, or is another ticket's
	matchTitle                    // its title names the ticket, and its head branch no ticket
	matchBranch                   // its head branch names the ticket, as a ticket's branches do
)

// trackStatuses are the statuses a tracked ticket may be asked to take when no open PR of yours is
// found: the working lanes' past research, and review's.
var trackStatuses = []string{keys.StatusImplementing, keys.StatusVerifying, keys.StatusAwaitingReview, keys.StatusInReview, keys.StatusPROpen}

// trackSearchQuery finds the open PRs of yours a search names, with what tracking records of each;
// gh search prs reads no head branch.
const trackSearchQuery = `query($q: String!) {
  search(type: ISSUE, query: $q, first: ` + trackSearchFirst + `) {
    nodes { ... on PullRequest { url title isDraft headRefName repository { name } } }
  }
}`

// trackedPR is an open PR of a tracked ticket: its address, its repository's name, as the ledger
// names a ticket's repos, and whether it is a draft.
type trackedPR struct {
	URL    string     `json:"url"`
	Repo   string     `json:"repo"`
	Draft  bool       `json:"draft"`
	branch string     // its head branch; "" when the inbox kept none
	match  trackMatch // how it names the ticket
}

// trackResult is what POST /api/tickets/track did: the status the ticket takes, its PRs, its steps,
// in order, up to the first that failed, and whether the ledger has the ticket, as it does once
// `start` went through, now or in a track before.
type trackResult struct {
	OK      bool             `json:"ok"`
	Key     string           `json:"key"`
	Status  string           `json:"status"`
	PRs     []trackedPR      `json:"prs"`
	Steps   []writes.CLIStep `json:"steps"`
	OnBoard bool             `json:"onBoard"`
}

// trackSearchResponse is what gh api graphql prints for trackSearchQuery.
type trackSearchResponse struct {
	Data *struct {
		Search struct {
			Nodes []*struct {
				URL         string `json:"url"`
				Title       string `json:"title"`
				IsDraft     bool   `json:"isDraft"`
				HeadRefName string `json:"headRefName"`
				Repository  struct {
					Name string `json:"name"`
				} `json:"repository"`
			} `json:"nodes"`
		} `json:"search"`
	} `json:"data"`
	Errors []struct {
		Message string `json:"message"`
	} `json:"errors"`
}

// handleTrack is POST /api/tickets/track {key, status?}. A Jira key (else 400, an nt- key naming no
// issue) the ledger lacks, or has as a track left unfinished (trackUnfinished; else 409 {error:
// "tracked", detail}), whose issue is no epic (else 409 {error: "epic", detail}) and Jira has
// neither done nor in the merged status (else 409 {error: "done", detail}, the issue leaving the To
// Do lane, which is fetched again; 502 when twg cannot read it), goes on the board with its open PRs
// (trackPRs; 502 when the search on GitHub fails) in the status they give it, else in status, one of
// trackStatuses when given (else 400), else implementing (trackStatus). It answers {ok, key,
// status, prs: [{url, repo, draft}], steps, onBoard}, ok once every step went through. The reads
// come first and change nothing, so a refusal comes at once; then it waits for the CLI lock, holds
// it throughout and looks at the ledger again under it; 409 {error: "submitting", detail} while a
// submit, review round, close-out or move holds the ticket's submit slot, which the run holds.
func (o *TicketOps) handleTrack(w http.ResponseWriter, r *http.Request) {
	v, err := httpx.RequestValues(r)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	key, asked := strings.TrimSpace(v.Get("key")), v.Get("status")
	if err := trackable(key, asked); err != nil {
		httpx.HTTPErr(w, http.StatusBadRequest, err)
		return
	}
	if _, refused := o.refuseTracked(w, key); refused {
		return
	}
	issue, err := o.Jira.GetIssue(r.Context(), key, trackFields)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, err)
		return
	}
	if issue.IssueType.Epic() {
		httpx.WriteJSONCode(w, http.StatusConflict, TodoRefusal{Reason: trackEpic, Detail: key + " is an epic: track its children"})
		return
	}
	if why := issueFinished(o.S.Cfg.EffectiveJiraWorkflow(), key, issue.Status); why != "" {
		o.Jira.DropTodo(key)
		o.Jira.Changed(key)
		httpx.WriteJSONCode(w, http.StatusConflict, TodoRefusal{Reason: trackDone, Detail: why})
		return
	}
	prs, err := o.trackPRs(r.Context(), key)
	if err != nil {
		httpx.HTTPErr(w, http.StatusBadGateway, fmt.Errorf("cannot look up the PRs of %s: %w", key, err))
		return
	}
	if !o.WaitCLI(w, r) {
		return
	}
	defer o.UnlockCLI()
	left, refused := o.refuseTracked(w, key) // again: a refresh, a start or another track may have added it meanwhile
	if refused {
		return
	}
	if held, free := o.ClaimSubmit(key, key+" is being tracked"); !free {
		httpx.WriteJSONCode(w, http.StatusConflict, TodoRefusal{Reason: todoSubmitting, Detail: held})
		return
	}
	defer o.ReleaseSubmit(key)
	title := cmp.Or(issue.Summary, o.Jira.KnownSummary(key))
	ctx := context.WithoutCancel(r.Context()) // a client that leaves does not stop it halfway
	httpx.WriteJSON(w, o.track(ctx, key, title, trackStatus(asked, prs), prs, left))
}

// trackable checks what POST /api/tickets/track is asked: a Jira key, which an nt- key is not, and a
// status of trackStatuses, or none.
func trackable(key, status string) error {
	switch {
	case strings.HasPrefix(key, config.NoTicketPrefix):
		return fmt.Errorf("%s has no Jira issue to track", key)
	case !keys.JiraKeyRe.MatchString(key) || !keys.TicketKeyRe.MatchString(key):
		return fmt.Errorf("%q is not a Jira key", key)
	case status != "" && !slices.Contains(trackStatuses, status):
		return fmt.Errorf("bad status %q, want one of %s", status, strings.Join(trackStatuses, ", "))
	}
	return nil
}

// refuseTracked answers a key the ledger has with 409 {error: "tracked"}, a ledger file caught being
// written counting as one, and a ledger that cannot be read with its error, reporting it refused.
// Answering nothing, it gives the ledger's entry of a track left unfinished (trackUnfinished), which
// the run takes up again, else nil for a key the ledger lacks.
func (o *TicketOps) refuseTracked(w http.ResponseWriter, key string) (left *ledgerpkg.LedgerTicket, refused bool) {
	t, code, err := o.LedgerEntry(key)
	switch {
	case code == http.StatusNotFound:
		return nil, false
	case err == nil && o.trackUnfinished(t):
		return &t, false
	case err == nil || code == http.StatusConflict:
		httpx.WriteJSONCode(w, http.StatusConflict, TodoRefusal{Reason: trackTracked, Detail: key + " is on the board already"})
	default:
		httpx.HTTPErr(w, code, err)
	}
	return nil, true
}

// trackUnfinished reports whether a ticket of the ledger is one a track left unfinished, stopped
// after `start`, which the next track takes up: in research, as the start records it, with
// no session, worktree or space, so that no work on it started.
func (o *TicketOps) trackUnfinished(t ledgerpkg.LedgerTicket) bool {
	return t.Status == keys.StatusResearch && len(t.Sessions) == 0 && !fsx.IsDir(filepath.Join(o.S.Cfg.EffectiveSpacesDir(), t.Key)) &&
		!slices.ContainsFunc(slices.Collect(maps.Values(t.Repos)), func(r ledgerpkg.LedgerRepo) bool { return r.Worktree != "" })
}

// issueFinished says why Jira has an issue finished, "" when it has not: done, or in the workflow's
// merged status, merged and waiting for a release.
func issueFinished(w config.Workflow, key string, status *jira.TwgStatus) string {
	if status.Category() != config.CategoryDone && !w.IsMerged(status.Label()) {
		return ""
	}
	return fmt.Sprintf("%s is %s in Jira", key, cmp.Or(status.Label(), config.CategoryDone))
}

// trackStatus is the status a tracked ticket takes. With open PRs of yours, the one `board --refresh`
// gives a ticket with open PRs, pr-open while one is a draft, else in-review, whatever was
// asked: the next refresh would move it there anyway. Without any, the status asked for, else
// implementing.
func trackStatus(asked string, prs []trackedPR) string {
	switch {
	case len(prs) == 0:
		return cmp.Or(asked, keys.StatusImplementing)
	case slices.ContainsFunc(prs, func(p trackedPR) bool { return p.Draft }):
		return keys.StatusPROpen
	}
	return keys.StatusInReview
}

// trackPRs finds the open PRs of yours that are key's (trackMatcher): first among those the PR inbox
// fetched last (InboxMine), then, when that finds none or holds nothing fresh, with one search on
// GitHub (searchPRs); none while GitHub is off. The ledger records one PR a repo, so a repo keeps the
// PR updated last of those whose head branch names key, else of those whose title does; they come
// sorted by repo.
func (o *TicketOps) trackPRs(ctx context.Context, key string) ([]trackedPR, error) {
	var l ledgerpkg.Ledger
	match := trackMatcher(key, github.InboxIndex(l.Read(o.S.Cfg.EffectiveTicketsDir())).ByURL)
	var found []trackedPR
	if rows, ok := github.InboxMine(o.S); ok {
		for _, r := range rows {
			if m := match(r.URL, r.Title, r.Branch); m != matchNone {
				found = append(found, trackedPR{URL: r.URL, Repo: github.RepoWithoutOwner(r.Repo), Draft: r.Draft, branch: r.Branch, match: m})
			}
		}
	}
	if len(found) == 0 && o.S.Cfg.GithubOn() {
		var err error
		if found, err = o.searchPRs(ctx, key, match); err != nil {
			return nil, err
		}
	}
	return onePerRepo(found), nil
}

// trackMatcher tells how a PR of yours, by its address, title and head branch, names key: by its
// branch when that names key (KeyToken); else by its title when the branch names no ticket and the
// title names key, its first Jira key in upper case being key or none, as the PR inbox tells a PR's
// ticket (join). A PR the ledger records for another ticket (claims: the ticket of each PR it
// records, by address in lower case) is not key's, nor one on another ticket's branch.
func trackMatcher(key string, claims map[string]string) func(url, title, branch string) trackMatch {
	names := github.KeyToken(key)
	return func(url, title, branch string) trackMatch {
		if owner, ok := claims[strings.ToLower(url)]; ok && owner != key {
			return matchNone
		}
		switch {
		case names(branch):
			return matchBranch
		case keys.DashKeyRe.MatchString(branch) || github.InboxBranchNT(branch) != "":
			return matchNone
		case names(title) && cmp.Or(keys.DashKeyRe.FindString(title), key) == key:
			return matchTitle
		}
		return matchNone
	}
}

// onePerRepo keeps one PR of each repo, of those with an address and a repo name the tool can record:
// the first of the best match, sorted by repo.
func onePerRepo(prs []trackedPR) []trackedPR {
	ranked := slices.Clone(prs)
	slices.SortStableFunc(ranked, func(a, b trackedPR) int { return cmp.Compare(b.match, a.match) })
	out := []trackedPR{}
	for _, p := range ranked {
		if keys.ValidPRURL(p.URL) && keys.GHName(p.Repo) && !slices.ContainsFunc(out, func(q trackedPR) bool { return q.Repo == p.Repo }) {
			out = append(out, p)
		}
	}
	slices.SortFunc(out, func(a, b trackedPR) int { return strings.Compare(a.Repo, b.Repo) })
	return out
}

// trackSearchArgs is the gh call searching your open PRs for key, updated last first; the search goes
// as a typed field, never into the query.
func trackSearchArgs(key string) []string {
	return []string{"gh", "api", "graphql", "-f", "query=" + trackSearchQuery,
		"-f", `q=is:pr is:open archived:false author:@me "` + key + `" sort:updated-desc`}
}

// searchPRs searches GitHub for your open PRs naming key, with one read-only gh api graphql call run
// as the PR drawer runs gh, in one of its slots, keeping those that are key's (match): the search
// also finds a key in a PR's body or comments.
func (o *TicketOps) searchPRs(ctx context.Context, key string, match func(url, title, branch string) trackMatch) ([]trackedPR, error) {
	p := o.prs
	select {
	case p.Slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-p.Slots }()
	ctx, cancel := context.WithTimeout(ctx, p.Timeout)
	defer cancel()
	stdout, stderr, err := p.Run(ctx, trackSearchArgs(key))
	res, parseErr := httpx.DecodeLoose[trackSearchResponse](bytes.TrimSpace(stdout))
	switch {
	case ctx.Err() != nil:
		return nil, fmt.Errorf("gh timed out after %s", p.Timeout)
	case parseErr == nil && res.Data != nil:
		var found []trackedPR
		for _, n := range res.Data.Search.Nodes {
			if n == nil {
				continue
			}
			if m := match(n.URL, n.Title, n.HeadRefName); m != matchNone {
				found = append(found, trackedPR{URL: n.URL, Repo: n.Repository.Name, Draft: n.IsDraft, branch: n.HeadRefName, match: m})
			}
		}
		return found, nil
	}
	gqlErr := github.ErrNoGHAnswer
	if parseErr == nil && len(res.Errors) > 0 && res.Errors[0].Message != "" {
		gqlErr = errors.New(res.Errors[0].Message)
	}
	return nil, errors.New(github.GHFailure(github.InboxHost, gqlErr, stderr, err))
}

// track records a Jira issue on the board, under the CLI lock and the ticket's submit slot, which
// the caller holds, stopping at the first step that fails:
//  1. `start KEY --title T`, with no session, which records it in status research, unless a track
//     left it unfinished (left, its ledger entry): then the ledger has it already;
//  2. `repo KEY REPO --pr URL --branch B` for each of its PRs the ledger does not record, the branch
//     where known;
//  3. `set KEY status S`.
//
// Once the ticket is in the ledger, whatever came after, Workbench notes it was tracked (tracked).
func (o *TicketOps) track(ctx context.Context, key, title, status string, prs []trackedPR, left *ledgerpkg.LedgerTicket) trackResult {
	res := trackResult{Key: key, Status: status, PRs: prs, Steps: []writes.CLIStep{}, OnBoard: left != nil}
	run := func(args ...string) bool {
		st := o.RunCLI(ctx, args...)
		res.Steps = append(res.Steps, st)
		return st.OK()
	}
	var recorded map[string]ledgerpkg.LedgerRepo
	if left != nil {
		recorded = left.Repos
	} else {
		start := []string{"start", key}
		if title != "" {
			start = append(start, "--title", title)
		}
		if res.OnBoard = run(start...); !res.OnBoard {
			return res
		}
		defer o.tracked(key)
	}
	for _, pr := range prs {
		if strings.EqualFold(recorded[pr.Repo].PR, pr.URL) {
			continue
		}
		repo := []string{"repo", key, pr.Repo, "--pr", pr.URL}
		if pr.branch != "" {
			repo = append(repo, "--branch", pr.branch)
		}
		if !run(repo...) {
			return res
		}
	}
	res.OK = run("set", key, "status", status)
	return res
}

// tracked is what follows a Jira issue put in the ledger, best effort: the journal's ticket line of
// to tracked, the issue as read forgotten, and the To Do lane without it until its next fetch, so
// that the card the next poll shows is not on To Do too. The dashboard reads the ledger afresh on
// every poll.
func (o *TicketOps) tracked(key string) {
	line := journal.JournalLine{At: timex.RFC3339(o.Now()), Kind: journal.JournalKindTicket, Key: journal.JournalStr(key), To: journalTracked}
	if err := journal.JournalAppend(journal.JournalDir(o.S.Cfg), line); err != nil {
		slog.Warn("cannot write to the journal", "ticket", key, "error", err)
	}
	o.Jira.Forget(key)
	o.Jira.DropTodo(key)
}

const journalTracked = "tracked" // a Jira issue put on the board with no session, which tells it apart from a ticket started
