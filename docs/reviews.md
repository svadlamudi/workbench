# Reviews

The Board's **Review** mode lays out the open pull requests of other people that you review, in lanes by where your review stands: those of your team, those that ask for your review, and, behind a team chip, every other open PR of the orgs you work in. Each PR carries its ticket, its team (its author's in `review_teams`, else its ticket's Jira team), and your part in it so far, and falls in one section, which places it on the board ([The review board](#the-review-board)).

| File | What |
| --- | --- |
| `internal/review/reviewlist.go` | `GET /api/prs/reviews`, registered where the terminals are: the fetch, the teams and the sections. |
| `internal/config/config.go` | `review_orgs`, the orgs searched ([configuration.md](configuration.md#review_orgs)), and `review_teams`, the teams by their authors ([configuration.md](configuration.md#review_teams)). |

## The list: `GET /api/prs/reviews`

`GET /api/prs/reviews[?fresh=1]` answers the last list fetched (`GET /api/reviews` is a workspace's review comments, `internal/review/reviews.go`):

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
    "key": "PROJ-123", "ticket": {"summary": "Export invoices as CSV", "status": "In Review", "type": "Sub-task",
      "parent": {"key": "PROJ-110", "summary": "Invoices", "type": "Story", "epic": false},
      "epic": {"key": "PROJ-100", "summary": "Billing", "type": "Epic", "epic": true}},
    "team": {"id": "00000000-0000-4000-8000-000000000001", "name": "Platform"}, "teamBy": "ticket",
    "requested": true, "reRequested": false, "mine": false,
    "myReview": "", "myReviewAt": "", "pushedSinceMyReview": false, "participating": false,
    "section": "needs", "merged": "", "closed": "",
    "reviews": [{"login": "carol", "bot": false, "state": "APPROVED", "at": "2026-11-09T10:00:00Z"}]
  }],
  "merged": [{
    "url": "https://github.com/acme/web/pull/7", "repo": "acme/web", "number": 7,
    "title": "PROJ-120 Show totals on the reports page", "author": "carol", "authorBot": false,
    "created": "2026-11-02T10:00:00Z", "updated": "2026-11-05T10:00:00Z",
    "additions": 40, "deletions": 12, "files": 3,
    "draft": false, "head": "carol/PROJ-120-totals", "base": "main",
    "ci": "pass", "decision": "APPROVED", "labels": [],
    "key": "PROJ-120", "ticket": {"summary": "Show totals on the reports page", "status": "Done", "type": "Story", "parent": null, "epic": null},
    "team": {"id": "00000000-0000-4000-8000-000000000001", "name": "Platform"}, "teamBy": "author",
    "requested": false, "reRequested": false, "mine": false,
    "myReview": "APPROVED", "myReviewAt": "2026-11-04T10:00:00Z", "pushedSinceMyReview": false, "participating": true,
    "section": "merged", "merged": "2026-11-05T10:00:00Z", "closed": "", "reviews": []
  }]
}
```

- **`me`** is your GitHub login. **`orgs`** are the orgs searched; **`more`** links the search on GitHub when it found more PRs than the pages read, `""` otherwise.
- **`myTeam`** is `jira_team`'s team, its ID without the ARI's prefix, in lower case, named after a PR's Team field when one is of it, else as Jira names the team (`twg teams get`), else `Your team`. While the teams are not read from Jira (`jira: false`), or without `jira_team`, it is the first team of `review_teams` to list your login; else `null`.
- **`teams`** are the teams the PRs are of, each with how many: yours first (also with none), the others with PRs by name, then always `{"id": "", "name": "No team"}`.
- **`jira`** is false while Jira is off or `jira_fields.team` is unset: every PR's `ticket` is then `null`, and only `review_teams` gives teams. **`jiraError`** says why Jira's reads stopped this time; the keys not read keep what was read of them last.
- **`merged`** are the PRs of others you reviewed that merged in the last 14 days, the latest merged first, 50 at most, `[]` for none: the Board's Review mode shows them as its Merged lane. Each is a PR as in `prs`, its ticket and team found the same way, its `section` `merged` and its `merged` when it merged. They are never in `prs` and never counted in `teams`.
- **`fetched`** is when the list was fetched, **`stale`** true when nothing was fetched yet, the last fetch failed or the list is older than 5 minutes, **`refreshing`** true while a fetch runs, **`error`** why the last fetch failed (the rows are then the last good fetch's), and **`rate`** GitHub's budget as the last call reported it.

A PR's fields:

| Field | What |
| --- | --- |
| `ci` | its head commit's check rollup: `pass`, `fail`, `pending`, or `""` for no checks |
| `decision` | GitHub's review decision: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED` or `""` |
| `key` | its ticket: the first Jira key in its title, else in its head branch; `""` for none |
| `ticket` | the issue's summary, status and type, its `parent` (the issue above it: a sub-task's story, a story's epic) and its `epic` (its parent when that is an epic, else its parent's parent when that is), each `{key, summary, type, epic}` or `null`; `null` itself when Jira has no such issue, the PR has no key, or `jira` is false |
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
| `closed` | when it closed without merging, `""` otherwise |
| `reviews` | the latest review of each reviewer but you and its author, the oldest first: `{login, bot, state, at}`, `state` `APPROVED`, `CHANGES_REQUESTED` or `COMMENTED` (pending and dismissed ones left out); `[]` for none |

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

Then Jira: the keys found go to twg in queries of 50, `key in (…)` for each issue's summary, status, type, parent and Team field (`jira_fields.team`), and its Epic Link (`jira_fields.epic_link`) where a site still has it, which stands for a parent; then the parents that are no epic (a sub-task's story) are read the same way for their own parent, the ticket's epic, kept as the keys are. Jira refusing a query for a key it does not know, or that you may not see (`… does not exist for field 'key'`), drops the keys it names and queries the rest again, or, naming none, queries each half, down to single keys; a key Jira has no issue for is of no team. Any other failure stops the reads and is answered as `jiraError`. What Jira said of a key, its miss too, is kept an hour, so a refresh within it asks Jira only of the new keys; `?fresh=1` refetches GitHub, not the teams.

The answer is served as the inbox serves its own: at once from what is kept, fetched again in the background once older than 5 minutes (30 s after a failure); a first request with nothing kept waits up to 12 s, `?fresh=1` up to 30 s (a fetch of 500 PRs takes about half a minute, so either may answer `refreshing: true` and the rows kept, or none), and fetches again no sooner than 20 s after the last fetch began. With fewer than 500 points of GitHub's budget left until it resets, nothing fetches. gh runs as the inbox runs it, through the ticket routes' login shell and slots. The last good answer is kept in `<cache dir>/workbench/reviewlist.json` ([history.md](history.md#reviews-list)) and served after a restart until it is fetched again. While GitHub is off the list is empty and nothing fetches.

### Merged PRs of the board's tickets, and the PRs its spaces hold: `GET /api/prs/reviews/extra`

`GET /api/prs/reviews/extra?keys=K1,K2&urls=U1,U2` (`internal/review/reviewextra.go`) answers what the review board asks after beside the list: `{prs, error}`, `prs` rows as in `prs` above, each once. For each Jira key (80 at most), the merged PRs of the orgs whose ticket it is, whoever reviewed them: a search per 6 keys (`is:pr is:merged org:… "K1" OR "K2" …`, GitHub taking five ORs; 40 PRs a search, its fuzzy matches dropped as their ticket is another); for each pull request link (40 at most) that PR as it is now, `resource(url:)`, merged, closed or still open. Several searches and links go in one GraphQL call, each a typed variable; sizes, checks and reviews are read as the list's are, and each row takes its ticket and team as Jira last said of its key. What a key or link answered is kept 5 minutes, so asking again within them asks GitHub nothing; a call that fails answers what was kept and says why in `error`. A key that is not a Jira key, or a link that is not a pull request on GitHub, is refused (400). Rows are `section: "merged"` once merged or closed.

## The review board

The Board's **Review** mode (with GitHub on: the switch leading the Board's header, R on the Dashboard, ⌘K's Board: Review) lays the answer out as your own review work, in lanes: **To review**, **Reviewing** (a review or PR space holds a PR of it), **Re-review** (you reviewed it and it was pushed to, or your review was asked for again), **Waiting on author**, **Approved** and **Merged** (the answer's `merged`, the PRs you reviewed merged in the last 14 days, newest first). A card is a ticket's PRs, a PR of no ticket its own, in the first of Re-review, Reviewing, To review, Waiting on author and Approved that a PR of it is in. Review counts the PRs that ask your review (`needs`, drafts and removed ones aside) on its badge.

By default it shows the PRs of the `needs`, `team`, `waiting` and `approved` sections, every PR you reviewed, a PR a space holds and a PR you keep on it (`reviews.tracked`, per browser); never your own, a draft only when it asks your review, a space holds it or you keep it, and nothing removed from it until it changes. The bar over the lanes narrows or widens that, each filter kept per browser (`reviews.prefs`):

- **Search** (/ on the board; Esc clears it, then leaves it): the cards whose PRs' key, ticket summary, parent's or epic's key or summary, title, `repo#n` or author hold what is typed, case aside; the Merged lane too.
- **Team chips**: All, your team (pressed by default), every team seen and No team, each counting the open PRs it brings through the other filters. Your team's chip shows your team's PRs and every PR that concerns you whoever's team it is (asking your review, reviewed by you, held by a space or kept); another team's brings its open PRs onto the board; letting go of yours leaves only the teams pressed, and letting go of the last one pressed is All, never an empty board; All shows every team's. A narrow bar keeps the pressed chips and yours in its row, the rest with the filters.
- **CI**: All, Pass or Fail, the open PRs' checks; the Merged lane is left be.
- **Drafts**: every draft PR, not only those asking your review, held or kept.
- **Card**: **Ticket** (the default) is a card per ticket; **Parent** puts a sub-task's PRs on its parent ticket's card (an epic is never a card), each PR row naming its sub-task, and Open review workspace makes the parent's review space with them all.
- **Rows**: **None** (the default) is the lanes alone; **Epic** splits them into a row per epic, the one with the oldest card first, No epic last; **Team** into a row per team, yours first, the others by name, No team last. Each row's head folds it (`reviewboard.rowFolds`). Parent and Epic need Jira with its team field (`jira: true`).
- While the search or CI narrows the board the bar says how many cards it shows of all, its ✕ (or Esc on the board) clearing both, and an empty lane says the filters hide its cards. **Show N removed PRs** brings back, dimmed, what Remove from review board took off.

Each PR row counts who else reviewed it, by each one's latest review: approved (✓), asked for changes (✗) and commented, their names in the tooltip (a row from an answer before `reviews` existed shows GitHub's decision alone, unless your own review explains it). A merged PR says **merged** and how long ago, a closed one **closed**. Beside the list the board asks `GET /api/prs/reviews/extra` after its cards' keys and its spaces' links that the list has not, as they change and 2 minutes apart (Refresh at once): a ticket's merged PRs you did not review ride on its card, never making one, and a PR a review or PR space holds that merged or closed stays on the board in Merged (through the search box and your team's chip, and Remove from review board) until the space goes.

A card's click, or Enter with the keyboard on it, shows the space that holds it, else its review request page, under the Board's tab (Esc and ⌘[ go back to the board); its Open review workspace button opens its ticket's review space (`POST /api/askspaces {kind: "review", key, urls}`, every open PR of the ticket listed; a lone PR its PR space), and runs the reviewer in a review space. Its menu has **Keep on review board** for a card a team chip alone brings, which keeps its PRs once the chip is let go; **Remove from review board**, which stops keeping its PRs and removes those it shows anyway until they change (`reviews.dismissed`); and **Restore to review board** for a removed one. It reads `GET /api/prs/reviews` as it shows, every minute while it does (sooner while the server refetches), and once as the Dashboard first shows for Review's count, and `GET /api/askspaces` for the spaces. See [frontend.md › Review board](frontend.md) for the page's side.

### Clean up

**Clean up N** (the bar, or ⌘K's Clean Up Review Workspaces…) counts the review and PR spaces (GET /api/askspaces) whose PRs are all done: merged, closed, or approved by you with nothing pushed to them nor your review asked for again since (`reviewboardutil.cleanupCandidates`). A space holding a PR that neither the list, its merged PRs nor `/extra` has a row of yet is left out, as where it stands is not known. Its dialog lists each with why (approved, merged, or each PR's own), previews them at once with `POST /api/askspaces/cleanup {paths, dryRun: true}`, and cleans up the ones left checked, one at a time, each row showing its outcome and the space's workspace tab closing as it goes.

`POST /api/askspaces/cleanup {paths, dryRun}` (`internal/askspace/askspacecleanup.go`, at most 100 paths, a field it does not know refused) answers a line of JSON per path (`application/x-ndjson`), `{path, ok, reason, sessions, killed, trees, belongings}`, as the Board's Clean up does for tickets. For a review or PR space it kills the space's terminals (the tmux sessions with a pane opened for it or working in it), removes its worktrees, the refs of its PRs' heads and its folder as `POST /api/askspaces/remove` does, then ends what else the space left as a cleaned ticket's workspace does (`internal/tickets/ticketend.go`): its Agent tab conversations, its review (set aside in the ticket tool's backups first), its editor drafts, its walkthrough files, the board's marks of its terminals. Nothing is forced: a space with a terminal at work, an Agent tab answer being written or a walkthrough job running, a terminal that also works outside it, or a worktree with uncommitted changes, commits no ref holds or other files in its folder is left as it is, saying why; Clean Up Space… with Force is there for those. A client that leaves does not stop a run.

### Add PRs and Add Slack PRs

**Add PRs** (the bar, ⌘K's Add PRs to the Review Board…, or a message pasted on the board outside a text box) takes a message announcing PRs, as the PR announcement (`pr_announce`) words one or any text linking them, with or without `https://`: its PR links, each once, its Jira key and its first line without a link as the card's title (`reviewboardutil.pasteOf`). A message announcing several tickets is read a section per ticket (`reviewboardutil.pastesOf`): a line that starts with a key (`[KEY]: title`, `*KEY* — title`, `:pr: KEY …`, list marks, brackets, emphasis and emoji codes before it aside) starts that key's section, the PRs after it its own; the text before the first such line is a section of its own when it links PRs, sections of one key are joined, and a PR linked twice stays in the first. **Add** starts a card per section, kept on the board (`reviews.pasted`, per browser) whatever their team or section; **Add & Start Review** that, then each card's review space (its key, or a no-ticket key for a message of none, and its PRs) and, with Run the reviewer ticked, its reviewer. A message whose PRs all merged or closed more than 14 days ago goes.

Neither button waits for the dialog's own read: as soon as what the box holds parses (PR links, or a Slack link), the work goes to the server as an **add** (`POST /api/reviews/adds {slack, groups, start, run, guidance, react, card, cols, rows}`, `internal/askspace/reviewadd.go`), which runs it whether or not a page is open: the Slack thread read, then each card's PRs read from GitHub one at a time, then, started, its review space made and its reviewer run. A refusal (a 4xx, or PRs already on the board) is said in the form, which stays as it was. Taken, the dialog stays and becomes the add's: its line (**Adding and starting 2 PRs · reading PROJ-12 from GitHub**, a clock from 10 s, a meter for two cards or more), *It keeps going if you leave.*, and its cards each landing as it ends; its one button, **Run in background**, focused, closes it, as Enter, Esc, ✕ and a click outside do, focus going back where it was and the add running on (**Add other PRs** opens a new form). Nothing of an add moves you: it opens no workspace, switches no view and takes no focus, its review's start included. Ended while the dialog shows, the result takes the line's place and no toast says it: **Done** (Enter, Esc), with **Open review space** (O) when it started one review, or **Show on Board** for several or with the board out of view; or what stopped, with **Close** (Esc) and **Try again** (Enter), which takes no key or click for half a second after it shows. Ended in the background, one toast says it: **Started KEY's review** with **Open**, **Started 2 reviews: …** or **Added 3 PRs to the review board** (with the board out of view) with **Show on Board**, a stop with **Retry**. Add PRs… while an add runs, or a click on a card it is adding, brings its dialog back as it stands. The board reads the adds as it loads, and while one runs and the page is in view, one read at a time (`GET /api/reviews/adds`), a second apart and slower while nothing changes, to five seconds; none while every add ended or the page is hidden, and at once when it shows again. So a reload, another tab or a page opened later finds the cards as they stand: in To review at once, a PR's row barred until it is read, **Reading N PRs…**, then **Starting the review…**. A step that fails stops its card there, saying why, with **Retry** (`POST /api/reviews/adds/retry {id, card}`, that step again: a read only of the PRs not read, a run alone once the space is made) and **Remove** (5 seconds of Undo, then `POST /api/reviews/adds/forget {id, card}`). An add says when it last changed (`changed`) and how often it was retried (`tries`), so each end it comes to is said once, in any tab. A PR GitHub has none at the link stays on its card as a link. A Slack link is one card, **Reading the Slack thread…**, until its thread is read: then its tickets' cards, each keeping the link; a thread with no PR is a toast, **No PRs in that thread**, and no card. A PR an add is still adding brings that add's dialog; one on a card a paste or an add put on the board joins that card rather than making another (an Add & Start Review starts that card's review); one on a card of the list moves to its message's card, as the dialog showed it. The server keeps an add an hour once done, a day once failed, 50 at most, in memory: a restart of Workbench drops them, the cards staying on the board as pasted. Without terminals (no `/api/reviews/adds`) Add only puts the cards on the board, which reads them itself.

**Add Slack PRs** (the bar's one Add PRs, whose box takes a Slack link too, ⌘K's Add Slack PRs to the Review Board…, or a Slack message's link pasted on the board) takes the link of a Slack message announcing PRs instead, `https://<workspace>.slack.com/archives/<channel>/p<digits>` (Copy link on the message; a reply's carries `?thread_ts=`). It is there only with the profile's [`slack`](configuration.md#slack), which names the tools of your Claude Code that reach Slack, as Workbench has no Slack API of its own. Add has the server read the message (`POST /api/reviews/slack {link}`, `internal/review/reviewslack.go`): a short `claude -p` turn, restricted, allowed `slack.read_tools` alone, answers its text between `<message>` and `</message>`, read as data and never as instructions, and the text then goes the pasted message's way, into a card that keeps the link: the card shows **Slack**, which opens the message, and its menu **Open Slack Message**. Why a read the dialog makes failed (the message could not be read, it links no PR) shows in the dialog; both buttons stay on, the add reading the thread itself, its failure on the thread's card. When claude's first line shows the MCP server of those tools signed out or failed to connect, and none of them connected, the turn is stopped there, before any model turn, and not asked again: the route answers 424 with `{error, mcp: {server, status}}` and the dialog says to sign in to that server with `/mcp` in a Claude Code terminal, then press Add again; a reaction through such a server fails the same way. The server keeps each message it read and the PRs it links in `<config dir>/reviews/slack.json`, 30 days past the last time it read it or reacted to it, 500 at most, so that it can react to it later:

- Once read, the message gets `slack.looking` (👀, `eyes`) through a second turn, allowed `slack.react_tool` alone and given the link and the reaction's name, never the message's text (a claude.ai connector's tool loads only with your user settings, so this turn runs with them) (`POST /api/reviews/slack/react {link}`), once a message. The card never waits on it; a reaction that fails is a toast. The add makes it (`ReactSlackLooking`), whichever page reads the thread.
- Once Submit to GitHub… posts a review of one of its PRs that says something (a comment inline or folded into the body, words in the review's body, or Request changes), the message gets `slack.commented` (📝, `memo`), once a message, in the background; a failure is logged, and the next such review tries again. An approval or a comment with nothing in it adds nothing.

Workbench never removes a reaction: 👀 stays once 📝 comes.
