//go:build darwin || linux

package review

import (
	"context"
	"slices"
	"strings"

	serverpkg "github.com/svadlamudi/workbench/internal/server"
)

// What the review board's background adds (askspace's reviewadd.go) read through the review list:
// a pull request's row, as GET /api/prs/reviews/extra reads it, and the PRs of a ticket the list holds.

// ReadPRRows reads the rows of the pull requests urls as GET /api/prs/reviews/extra does, from what
// is kept within its time to live, else from GitHub: the rows found, why the read failed ("" when it
// did not), and false without the review list's routes. A link GitHub has no PR for has no row.
func ReadPRRows(ctx context.Context, s *serverpkg.Server, urls []string) ([]ReviewsPR, string, bool) {
	v, ok := ReviewListsBySrv.Load(s)
	if !ok {
		return nil, "", false
	}
	rl := v.(*ReviewListOps)
	_, asked, err := reviewsExtraAsk("", strings.Join(urls, ","))
	if err != nil {
		return nil, err.Error(), true
	}
	if !rl.S.Cfg.GithubOn() || len(asked) == 0 {
		return []ReviewsPR{}, "", true
	}
	ctx, cancel := context.WithTimeout(ctx, reviewsExtraWait)
	defer cancel()
	failure := rl.readExtra(ctx, nil, asked)
	return rl.extraRows(nil, asked), failure, true
}

// ReviewListURLs are the open pull requests of the review list of s on the card of key, as
// reviewsutil.cardKey puts them: by their ticket, or with card "parent" by a sub-task's parent. A
// review space of a pasted ticket holds them too, as the board's Start review asks for them
// (reviewsutil.spaceRequest).
func ReviewListURLs(s *serverpkg.Server, key, card string) []string {
	v, ok := ReviewListsBySrv.Load(s)
	if !ok || key == "" {
		return nil
	}
	rl := v.(*ReviewListOps)
	rl.loadOnce.Do(rl.loadCache)
	var out []string
	for _, pr := range rl.answer().PRs {
		on := pr.Key
		if card == "parent" && pr.Ticket != nil && pr.Ticket.Parent != nil && pr.Ticket.Parent.Key != "" && !pr.Ticket.Parent.Epic {
			on = pr.Ticket.Parent.Key
		}
		if on == key && pr.URL != "" && !slices.Contains(out, pr.URL) {
			out = append(out, pr.URL)
		}
	}
	return out
}
