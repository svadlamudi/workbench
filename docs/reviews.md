# Reviews

The Dashboard's **Reviews** view lists the open pull requests of other people that you review: those of your Jira team, those that ask for your review, and, behind a team chip, every other open PR of the orgs you work in. Each PR carries its ticket, its team (its author's in `review_teams`, else its ticket's Jira team), and your part in it so far, and falls in one section.

| File | What |
| --- | --- |
| `reviewlist.go` | `GET /api/prs/reviews`, registered where the terminals are: the fetch, the teams and the sections. |
| `config.go` | `review_orgs`, the orgs searched ([configuration.md](configuration.md#review_orgs)), and `review_teams`, the teams by their authors ([configuration.md](configuration.md#review_teams)). |

## The list: `GET /api/prs/reviews`

`GET /api/prs/reviews[?fresh=1]` answers the last list fetched (`GET /api/reviews` is a workspace's review comments, `reviews.go`):

```json
{
  "me": "alice",
  "myTeam": {"id": "00000000-0000-4000-8000-000000000001", "name": "Platform"},
  "teams": [{"id": "00000000-0000-4000-8000-000000000001", "name": "Platform", "count": 12}, {"id": "", "name": "No team", "count": 3}],
  "fetched": "2026-11-11T10:00:00Z", "stale": false, "refreshing": false, "error": "",
  "jira": true, "jiraError": "",
  "orgs": ["acme"], "more": "",
  "rate": {"cost": 1, "remaining": 4900, "resetAt": "2026-11-11T11:00:00Z", "low": false},
  "prs": [{
    "url": "https://github.com/acme/api/pull/175", "repo": "acme/api", "number": 175,
    "title": "PROJ-123 Export invoices as CSV", "author": "bob", "authorBot": false,
    "created": "2026-11-01T10:00:00Z", "updated": "2026-11-10T10:00:00Z",
    "additions": 120, "deletions": 4, "files": 6,
    "draft": false, "head": "bob/PROJ-123-export", "base": "main",
    "ci": "pass", "decision": "REVIEW_REQUIRED", "labels": ["high"],
    "key": "PROJ-123", "ticket": {"summary": "Export invoices as CSV", "status": "In Review"},
    "team": {"id": "00000000-0000-4000-8000-000000000001", "name": "Platform"}, "teamBy": "ticket",
    "requested": true, "reRequested": false, "mine": false,
    "myReview": "", "myReviewAt": "", "pushedSinceMyReview": false, "participating": false,
    "section": "needs", "merged": ""
  }],
  "merged": [{
    "url": "https://github.com/acme/web/pull/7", "repo": "acme/web", "number": 7,
    "title": "PROJ-120 Show totals on the reports page", "author": "carol", "authorBot": false,
    "created": "2026-11-02T10:00:00Z", "updated": "2026-11-05T10:00:00Z",
    "additions": 40, "deletions": 12, "files": 3,
    "draft": false, "head": "carol/PROJ-120-totals", "base": "main",
    "ci": "pass", "decision": "APPROVED", "labels": [],
    "key": "PROJ-120", "ticket": {"summary": "Show totals on the reports page", "status": "Done"},
    "team": {"id": "00000000-0000-4000-8000-000000000001", "name": "Platform"}, "teamBy": "author",
    "requested": false, "reRequested": false, "mine": false,
    "myReview": "APPROVED", "myReviewAt": "2026-11-04T10:00:00Z", "pushedSinceMyReview": false, "participating": true,
    "section": "merged", "merged": "2026-11-05T10:00:00Z"
  }]
}
```

- **`me`** is your GitHub login. **`orgs`** are the orgs searched; **`more`** links the search on GitHub when it found more PRs than the pages read, `""` otherwise.
- **`myTeam`** is `jira_team`'s team, its ID without the ARI's prefix, in lower case, named after a PR's Team field when one is of it, else as Jira names the team (`twg teams get`), else `Your team`. While the teams are not read from Jira (`jira: false`), or without `jira_team`, it is the first team of `review_teams` to list your login; else `null`.
- **`teams`** are the teams the PRs are of, each with how many: yours first (also with none), the others with PRs by name, then always `{"id": "", "name": "No team"}`.
- **`jira`** is false while Jira is off or `jira_fields.team` is unset: every PR's `ticket` is then `null`, and only `review_teams` gives teams. **`jiraError`** says why Jira's reads stopped this time; the keys not read keep what was read of them last.
- **`merged`** are the PRs of others you reviewed that merged in the last 14 days, the latest merged first, 50 at most, `[]` for none: the Board's Review mode shows them as its Merged lane. Each is a PR as in `prs`, its ticket and team found the same way, its `section` `merged` and its `merged` when it merged. They are never in `prs` and never counted in `teams`, so the Reviews view, which lists `prs` alone, does not show them.
- **`fetched`** is when the list was fetched, **`stale`** true when nothing was fetched yet, the last fetch failed or the list is older than 5 minutes, **`refreshing`** true while a fetch runs, **`error`** why the last fetch failed (the rows are then the last good fetch's), and **`rate`** GitHub's budget as the last call reported it.

A PR's fields:

| Field | What |
| --- | --- |
| `ci` | its head commit's check rollup: `pass`, `fail`, `pending`, or `""` for no checks |
| `decision` | GitHub's review decision: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED` or `""` |
| `key` | its ticket: the first Jira key in its title, else in its head branch; `""` for none |
| `ticket` | the issue's summary and status, `null` when Jira has no such issue, the PR has no key, or `jira` is false |
| `team` | its team, `{"id": "", "name": ""}` for none: see [Teams](#teams) |
| `teamBy` | where `team` came from: `author` (`review_teams`), `ticket` (the issue's Team field), `""` for none |
| `requested` | a request for your review stands, of you or of a GitHub team of yours (not on your own PRs) |
| `reRequested` | that request came after your latest review |
| `mine` | you opened it |
| `myReview`, `myReviewAt` | your latest review: `APPROVED`, `CHANGES_REQUESTED` or `COMMENTED`, and when; `""` for none, a pending or a dismissed one |
| `pushedSinceMyReview` | its head is not the commit your latest review was of |
| `participating` | you reviewed it or commented on it |
| `section` | where it goes, below; `merged` for a row of the answer's `merged` list |
| `merged` | when it merged, `""` for an open PR |

### Sections

Each PR is in the first section whose rule it meets; a draft keeps its section and says `draft: true`.

| `section` | Rule |
| --- | --- |
| `mine` | you opened it |
| `approved` | your latest review approved it, and nothing was pushed nor asked of you again since |
| `waiting` | your latest review commented or asked for changes, and nothing was pushed nor asked of you again since: the author's court |
| `needs` | it asks for your review, directly or through a GitHub team of yours |
| `team` | its `team` is yours |
| `other` | another team's, or of no team |

### Teams

Jira's Team field is often left empty, so a PR's team comes first from its author. `review_teams` ([configuration.md](configuration.md#review_teams)) lists teams and the GitHub logins of their people; a PR whose author it lists is of their team: its ticket's team when that is one of theirs (someone on two teams working on either's ticket), else your team when they are on it, else their first in `review_teams`' order (sorted by key). A PR whose author it does not list is of its ticket's Team field, and of no team without one. A team keyed by a Jira team's ID or ARI is that team, named as a ticket's Team field or `twg teams get` names it, else by its ID; one keyed by a name is the Jira team of that name, ignoring case, when a PR's ticket or `jira_team` names it so in this fetch, else a team of its own, `team:` and the name in lower case, so key a team by its ID to keep its chip the same when none of its tickets is open. Your team's PRs are then your teammates' wherever their tickets sit, and a teammate's PR of a ticket with no team is no longer of no team.

A request that came after your latest review (`reRequested`) takes a PR you approved or commented on back to `needs` though nothing was pushed: the author answered in words and asked again.

### The fetch

A fetch pages through one read-only `gh api graphql` search of every open PR of the orgs (`is:pr is:open archived:false org:…`, the latest updated first), 100 PRs a page and 5 pages at most, stopping early once GitHub's budget is low. The orgs are `review_orgs`, else the owners of the PRs the ledger records, as Today's PR inbox searches; with neither nothing but the PRs that ask for your review is listed, never all of GitHub's. Its first call also searches the PRs that ask for your review (`review-requested:@me`, from any org, with the times of the requests) and those you commented on (`commenter:@me`), and the first 50 PRs of others you reviewed that merged since the day 14 days back, in UTC, from any org, the latest updated first (`is:pr is:merged reviewed-by:@me -author:@me merged:>=<date> sort:updated-desc`), the answer's `merged`. A PR both open searches find is listed once. The merged PRs' sizes and checks are read as the open ones' are. The searches read only what GitHub answers fast: what it computes from git, each PR's size (`additions`, `deletions`, `files`) and its head commit's checks (`ci`), is read by the PRs' node IDs, 25 PRs a call, each page's while the next page is searched, the calls at once in the gh slots, since 100 PRs with them in one search outlast GitHub's 10 s and answer 502. A call that fails is tried again in halves; a half that fails too fails the fetch.

Then Jira: the keys found go to twg in queries of 50, `key in (…)` for each issue's summary, status and Team field (`jira_fields.team`). Jira refusing a query for a key it does not know, or that you may not see (`… does not exist for field 'key'`), drops the keys it names and queries the rest again, or, naming none, queries each half, down to single keys; a key Jira has no issue for is of no team. Any other failure stops the reads and is answered as `jiraError`. What Jira said of a key, its miss too, is kept an hour, so a refresh within it asks Jira only of the new keys; `?fresh=1` refetches GitHub, not the teams.

The answer is served as the inbox serves its own: at once from what is kept, fetched again in the background once older than 5 minutes (30 s after a failure); a first request with nothing kept waits up to 12 s, `?fresh=1` up to 30 s (a fetch of 500 PRs takes about half a minute, so either may answer `refreshing: true` and the rows kept, or none), and fetches again no sooner than 20 s after the last fetch began. With fewer than 500 points of GitHub's budget left until it resets, nothing fetches. gh runs as the inbox runs it, through the ticket routes' login shell and slots. The last good answer is kept in `<cache dir>/workbench/reviewlist.json` ([history.md](history.md#reviews-list)) and served after a restart until it is fetched again. While GitHub is off the list is empty and nothing fetches.

## The review board

The Board's **Review** mode (with GitHub on, the switch leading the Board's header, ⌘K's Board: Review) lays the same answer out as your own review work, in lanes: **To review**, **Reviewing** (a review or PR space holds a PR of it), **Re-review** (you reviewed it and it was pushed to, or your review was asked for again), **Waiting on author**, **Approved** and **Merged** (the answer's `merged`, the PRs you reviewed merged in the last 14 days, newest first). A card is a ticket's PRs, a PR of no ticket its own, in the first of Re-review, Reviewing, To review, Waiting on author and Approved that a PR of it is in. It shows the PRs of Needs your review, Your team, Waiting on author and Approved, every PR you reviewed, a PR a space holds and a PR you tracked with the list's **Add to review board** (`reviews.tracked`, per browser); never your own, a draft only when it asks your review, a space holds it or you tracked it, and nothing the list's Dismiss hid until it changes. The team chips do not narrow it. A card opens its ticket's review space as the list's Open review workspace does, or shows the space that holds it, and runs the reviewer in a review space; **Remove from review board** untracks its PRs and dismisses those it shows anyway, as Dismiss does. It reads the list the view reads, with no fetch of its own, and `GET /api/askspaces` for the spaces. See [frontend.md › Review board](frontend.md) for the page's side.
