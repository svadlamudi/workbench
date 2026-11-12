# History

Workbench and the ticket tool keep the history of your work in plain files: what moved on the board and when, the reviews you sent, the sessions you ran, your daily task lists, the overseer's briefings, the task spaces and the ask spaces. This page lists every durable store, where it lives, its format and how long it is kept, and ends with [jq recipes](#recipes) for the usual questions, so that you, or an agent, can analyze past work from the files alone.

## Where things are

The paths below use these names. Each comes from the settings: `config.json` (`~/.config/workbench/config.json` unless Workbench runs with `-config`), or the profile beside it, `profile/profile.json`, for the keys it may set (see [configuration.md](configuration.md)). `<data>` is `$XDG_DATA_HOME/workbench`, else `~/.local/share/workbench`.

| Name | Default | Setting |
| --- | --- | --- |
| `<config dir>` | `~/.config/workbench` | the directory of the config file |
| `<tickets_dir>` | `<data>/tickets` | `tickets_dir` |
| `<docs_dir>` | `<data>/docs`, made as the first doc or image is kept there | `docs_dir` |
| `<spaces_dir>` | `<data>/spaces` | `spaces_dir` |
| `<docs folder>` | `ticket-docs` | `space_docs_folder`: a ticket space's folder of its docs, `<spaces_dir>/<KEY>/<docs folder>` |
| `<env>` | none | `dev_env.name`: the shared dev environment whose lock the ticket sessions take, when there is one |
| `<cache dir>` | `~/.cache`, or `$XDG_CACHE_HOME` when set | |

The examples use the folders of the example profile (`examples/profile`): the clones in `~/code`, the spaces in `~/code/spaces`, a dev env named `dev`, and the Jira workflow To Do → In Progress → In Review → Ready to Ship, then Released.

Times are RFC 3339 in UTC (`2026-10-19T14:02:11Z`) unless a field says it is a local date (`2026-10-19`).

## The stores

| Store | Path | Written by | Format | Kept |
| --- | --- | --- | --- | --- |
| [Ticket ledger](#ticket-ledger) | `<tickets_dir>/<KEY>.json` | the ticket tool | JSON, one file per ticket | until the tool's `archive KEY` |
| [Ledger archive](#ticket-ledger) | `<tickets_dir>/archive/<KEY>.json`, `<KEY>.<yyyymmddHHMMSS>.json` | the tool's `archive KEY` | as the ledger | for good |
| [Dev env lock](#ticket-ledger) | `<tickets_dir>/<env>.json`, `<env>.lock`, `<env>.queue` | the ticket tool | JSON | replaced with every change |
| [Journal](#journal) | `<config dir>/journal/<YYYY-MM>.jsonl` | Workbench | JSON lines, one file per UTC month | for good |
| [Task lists](#task-lists) | `<config dir>/today/<YYYY-MM-DD>.tasks.json` | Workbench | JSON, one file per day | for good |
| [Task files](#task-lists) | `<config dir>/today/files/<task id>/<resource id>-<name>` | Workbench | the bytes uploaded | for good |
| [Briefings](#briefings) | `<config dir>/today/briefings/<YYYY-MM-DD>.md` | Workbench | Markdown | for good |
| [Reviews](#reviews) | `<config dir>/reviews/<sha256 of the workspace>.json` | Workbench | JSON, one file per workspace | the 200 updated last |
| [Review feedback](#reviews) | `<spaces_dir>/<KEY>/<docs folder>/<KEY>-feedback-<N>.md`, else `<docs_dir>/<KEY>-feedback-<N>.md` | Workbench | Markdown | in a space, until the tool's `clean KEY` removes it; in `<docs_dir>`, for good |
| [Plans and hand-offs](#plans-and-hand-offs) | `<spaces_dir>/<KEY>/<docs folder>/<KEY>-*.md`, else `<docs_dir>/<KEY>-*.md`; `<docs_dir>/nt-<slug>-brief.md` | ticket sessions | Markdown | as the review feedback |
| [Agent chats](#agent-chats) | `<config dir>/agent/<id>.json` | Workbench | JSON, one file per conversation | 50 per scope, 200 in all; 200 messages each |
| [Tidy costs](#agent-chats) | `<config dir>/agent/tidy.jsonl` | Workbench | JSON lines, `{at, costUSD}` | the last 7 days |
| [Task spaces](#task-spaces) | `<spaces_dir>/task-<slug>/` | Workbench | `TASK.md`, `notes/`, `resources/` | until you delete them |
| [Ask spaces](#ask-spaces) | `<spaces_dir>/pr-<repo>-<n>/`, `<spaces_dir>/main/` | Workbench | worktrees, `.workbench-askspace.json` | until Clean Up Space |
| [Parked sessions](#parked-sessions) | `<config dir>/sessions-board.json` | Workbench | JSON, `{<session id>: {state, at, seen}}` | a mark until its session shows activity or is restored, or 30 days after the Board last listed it |
| [GitHub inbox](#github-inbox) | `<cache dir>/workbench/inbox.json` | Workbench | the last `GET /api/inbox` | replaced by each fetch |
| [Reviews list](#reviews-list) | `<cache dir>/workbench/reviewlist.json` | Workbench | the last good `GET /api/prs/reviews` | replaced by each fetch |
| [GitHub history](#github-history) | `<cache dir>/workbench/history.json` | Workbench | JSON, `{login, from, to, fetchedAt, merged, reviews}` | the last 401 days |
| [Merge notes](#merge-notes) | `<cache dir>/workbench/jira-merge.json` | Workbench | JSON, `{<KEY>: {leave, reached, tries, error, at}}` | a note while its ticket is merged, at most |
| [Review notes](#merge-notes) | `<cache dir>/workbench/jira-review.json` | Workbench | as the merge notes | a note while its ticket is in review, at most |

Claude Code keeps its own: `~/.claude/history.jsonl` holds every prompt you typed (`display`, `timestamp` in milliseconds, `project`, `sessionId`), and `~/.claude/projects/<project>/<session id>.jsonl` each conversation's transcript. They hold your prompts' text; Workbench reads only counts from them and never copies the text anywhere.

## Ticket ledger

The ticket tool (`ticket_cli`) keeps one file per ticket, as [contracts.md](contracts.md) describes it field by field. It rewrites a file in place on every change, so a file holds only current values; the journal records how they changed.

```jsonc
{
  "key": "PROJ-123",                    // a Jira key, or nt-<slug> for work with no Jira issue
  "title": "Export invoices as CSV",
  "jira": "https://example.atlassian.net/browse/PROJ-123", // for an nt- key, its brief as brief_ref names it (the brief's path unless set)
  "status": "awaiting-review",          // todo research implementing verifying awaiting-review pr-open in-review merged done parked
  "started": "2026-10-12",              // a local date
  "updated": "2026-10-19T14:02:11Z",    // every change, and every Stop hook of its session, moves it
  "completed": "2026-10-20",            // a local date, set by status merged or done; null otherwise
  "next": "review round 1 (api): the CSV's header row",
  "notes": "",
  "review": "",                         // "partial" while the draft PRs cover the part of the change approved
  "repos": {"api": {"branch": "…", "worktree": "…", "pr": "https://github.com/…/pull/12", "commit": "…",
                    "state": "OPEN", "ci": "green", "merged_at": null}},
  "sessions": {"<Claude session id>": {"last_active": "…"}},  // never pruned
  "deploy": {"dev": {"apps": ["api", "web"], "at": "…"}},     // by the dev env's name
  "ci": "green",                        // the worst of its PRs' checks; unknown when gh failed
  "jira_sync": {"status": "In Progress", "category": "indeterminate", "resolved": "", "summary": "…", "checked": "…"}
}
```

Beside the tickets, with a dev env (`dev_env.name`, `dev` here): `dev.json` (what was deployed to it last: `ticket`, `apps`, `at`), `dev.lock` (who holds its lock: `ticket`, `reason`, `since`, `expires`, and `granted: true` while it was handed to the first waiter and its session has not taken it up yet, with `idle: true` beside it when that waiter's wait was not running), `dev.queue` (the tickets waiting for the lock, a JSON array in the order they get it: `ticket`, `reason`, `since` when it joined, `seen` when its waiter last polled, a waiter not seen for 180 s having died unless its ticket has a live Claude session, on the holder a revoke queued again `kept`, until when its place is kept without polling, `ended` when its wait ran out and `passed` when the lock handed to it lapsed, which its waiter's next wait drops; no file is an empty queue); `sessions/<session id>` (the ticket key a Claude session registered for), and the ticket check's `.state/<KEY>/` and `<KEY>.paused`. The other dot-files are the tool's own, but `.backups/`, where Workbench also sets aside the review of a ticket taken back to To Do. The tool's `archive KEY` moves a finished ticket's file to `archive/`, with a timestamp in its name when the plain name is taken; the archive is never pruned.

## Journal

The journal is the history of every work item: one JSON object per line, appended to the file of the event's UTC month, never rewritten or pruned. Fields a line's kind does not use are left out; readers skip a torn last line (Workbench stopped mid-write) and ignore fields they do not know.

| kind | Written | Fields | `to` |
| --- | --- | --- | --- |
| `baseline` | when the watcher starts without a state, or after a gap | `approx` after a gap | |
| `status` | the ledger watcher | `key`, `from`, `to` | the ticket's status |
| `next` | the ledger watcher | `key`, `to` | the next step's text |
| `pr` | the ledger watcher | `key`, `repo`, `url`, `from`, `to` | `OPEN`, `MERGED`, `CLOSED` |
| `ci` | the ledger watcher | `key`, `repo`, `url`, `from`, `to` | `green`, `red`, `running`, `none`, `unknown` |
| `deploy` | the ledger watcher, while there is a dev env | `key`, `apps` | |
| `lock` | the ledger watcher, while there is a dev env; the Queue view's Release (`POST /api/devenv/revoke`) | `key`, `to` | `taken` (a ticket took the lock, took it again, extended it after it expired, or took up the lock handed to it), `granted` (the lock seen handed to the first waiter, not taken up yet), `expired`, `released` (let go, or handed on to the next waiter before it ran out), `lapsed` (handed to a waiter whose session did not take it up in time, and passed on, or let go free); Release's `revoked`, which the watcher's `released` of that lock, and the ticket's `queue` line `joined`, go with |
| `queue` | the ledger watcher, while there is a dev env | `key`, `to`, `pos` (the place among the live waiters as the watcher saw it, 1 next; none for a dead waiter) | `joined`, `passed` (back at its back, passed over until its session takes the lock up again with the rejoin command, `dev_env.rejoin_cmd`, as its hand-over lapsed while its Claude session lived), `moved` (its place among the others changed, as Release, ↑/↓ or a drag on the Queue view change it), `removed` (it left the queue without the lock: taken out, dropped once its waiter stopped polling with no live Claude session, or gone back to To Do); a ticket that leaves the queue holding the lock got its turn, which the `lock` lines tell |
| `jira` | the ledger watcher | `key`, `from`, `to` | the Jira status |
| `jira-merge` | a refresh, for each merged ticket whose issue it took to the merged status (`jira_workflow.merged_status`) or could not, and each ticket in review whose issue it took to the review status (`review_status`) or could not | `key`, `from` and `to` (the issue's status as Jira said it first and last), and `text` (what it did) or `error` (why the issue is not there) | the Jira status |
| `ticket` | the ledger watcher; Back to To Do (`POST /api/tickets/todo`); Track on board (`POST /api/tickets/track`) | `key`, `to` | `added`, `archived`, `removed`; Back to To Do's `todo`, which tells a ticket taken back to To Do apart from a finished one: an `archived` line (a Jira ticket) or a `status` line to `todo` (a no-ticket item) goes with it; Track on board's `tracked`, which tells a Jira issue put on the board with no session apart from a ticket started: the watcher's `added` line follows it |
| `review` | the review watcher | `key` (the ticket, `""` outside a ticket workspace), `to`, `round`, `path` (the workspace) | `sent`, `approved` |
| `session` | the session watcher; the Board, for a session of no ticket parked, dismissed or restored | `key` (the ticket, or `""`), `to`, `agent` (`claude`, `codex`, `shell`), `id` (a Claude session's conversation), `name`, `cwd`; the Board's lines have `key` `""`, `name` and `cwd`, no `agent` or `id` | `started`, `ended`; the Board's `parked`, `dismissed`, `restored` |
| `task` | the task routes | `key` (the task id), `day`, `to`, `text`, and as they apply `from`, `due`, `ref`, `work`, `resource` | see below |
| `briefing` | when a briefing finishes | `day`, `model`, `cost` (USD), `path` (its text) | |
| `taskspace` | when Work on this starts a task's work | `to`, `task` (the task id), `day`, `work`, and `key` (a code task's no-ticket item) or `path` (a task space) | `created` |
| `askspace` | when an ask space is made, brought up to date or cleaned up | `to`, `path` (the space), `url` (a PR space's pull request), `key` (a review space's ticket) | `created`, `refreshed`, `removed` |

```jsonc
{"at":"2026-10-19T14:02:11Z","kind":"status","key":"PROJ-123","from":"implementing","to":"awaiting-review"}
{"at":"2026-10-19T15:40:00Z","kind":"pr","key":"PROJ-123","repo":"api","url":"https://github.com/acme/api/pull/12","from":"","to":"OPEN"}
{"at":"2026-10-19T16:30:02Z","kind":"deploy","key":"PROJ-123","apps":["api","web"]}
{"at":"2026-10-19T16:31:13Z","kind":"queue","key":"PROJ-131","to":"joined","pos":2}
{"at":"2026-10-19T17:02:11Z","kind":"lock","key":"PROJ-123","to":"released"}
{"at":"2026-10-19T17:02:11Z","kind":"lock","key":"PROJ-128","to":"granted"}
{"at":"2026-10-19T17:02:40Z","kind":"jira-merge","key":"PROJ-123","from":"In Progress","to":"Ready to Ship","text":"PROJ-123: In Progress → In Review → Ready to Ship"}
{"at":"2026-10-19T20:52:19Z","kind":"review","key":"PROJ-123","to":"sent","round":1,"path":"/Users/me/code/spaces/PROJ-123"}
{"at":"2026-10-19T13:00:20Z","kind":"session","key":"PROJ-123","to":"started","agent":"claude","id":"3f0c1d2e-…","name":"PROJ-123-5","cwd":"/Users/me/code/spaces/PROJ-123"}
{"at":"2026-10-19T13:04:41Z","kind":"session","key":"","to":"parked","name":"web-sh-1","cwd":"/Users/me/code/web"}
{"at":"2026-10-19T13:30:00Z","kind":"askspace","url":"https://github.com/acme/api/pull/175","to":"created","path":"/Users/me/code/spaces/pr-api-175"}
{"at":"2026-10-19T13:12:00Z","kind":"task","key":"t3f9a01c","day":"2026-10-19","to":"added","text":"Answer bob on api#175","due":"2026-10-21","ref":{"ticket":"PROJ-130","pr":"https://github.com/acme/api/pull/175"}}
{"at":"2026-10-20T03:55:10Z","kind":"baseline","approx":true}
```

The watcher looks every 30 seconds, whether or not a page is open, and keeps what it saw last in `journal/state.json`. Its times:

- A status or next change takes the ticket's `updated` when that moved since the last look (the ticket tool stamps it with the change), else the time of the look; a deploy takes its own time, a PR that merged its `merged_at`, a lock taken or handed over its `since`, a lock released as it was handed on, or lapsed, the new holder's `since` (a lapse that let the lock go free the time of the look), an expired one its `expires`, a ticket joining the queue its `since` and one passed over its `passed`; the rest the time of the look, at most 30 seconds late. A lock handed over and taken up within one look reads as `taken`; the queue's changes within one look read as where they ended.
- After a gap (Workbench was stopped, or the machine slept, for more than two minutes) it writes a `baseline` with `approx: true`, and the ledger changes it then finds are `approx` too: they happened at some point in the gap. A session start takes the time the process or terminal started, so it stays exact; an end seen after a gap is `approx`. Today reads such a line's time as unknown: a ticket first seen after a gap has no start of the journal's (the ledger's `started` day stands in), and a hold or a wait of the dev env's lock that ended in the gap ends, on Today's timeline, at the last line written before it.
- A ledger folder that is not there is an empty one while the watcher has seen no ticket yet, as on a fresh install, whose sessions and reviews it records all the same. A look that cannot read the ledger (a folder it may not read, or one gone once it held tickets) is ignored, with a warning, until a look can; one that loses more than half the tickets at once with none of them in `archive/` is ignored until the next look agrees.
- `session` lines cover each live Claude process of Claude's session registry, from its start to its end, and each of Workbench's terminals running something other than claude (codex, a shell). Pair a `started` with the next `ended` of the same `agent` and `id` (Claude) or `name` (terminals). The Board's `parked`, `dismissed` and `restored` lines have no `agent`, so they never pair with them; `restored` is written when you restore a session, and also when one parked or dismissed showed activity since and came back by itself.

A `task` line's `to` says what changed: `added` (with its `due` and `ref`), `updated` (the text, `from` the old one, and the `ref`), `due` (`from` the old date, `due` the new, `""` for none), `done`, `undone`, `work` (where it is being worked on), `resource` (a link, note or file `added` or `deleted`, in `resource.op`), `deleted` and `restored` (the whole task), and `carried` (over to `day`, `from` the earlier day). Moves and dismissed suggestions are not recorded.

## Task lists

One file per day, `<config dir>/today/<YYYY-MM-DD>.tasks.json`, replaced through a temporary file on every change and never pruned. A day's unfinished tasks carry over, with their ids, to the next day's first read; the earlier file stays as that day left it, so each file is a snapshot of its day. A file that does not parse is renamed `<name>.bad`.

```jsonc
{
  "day": "2026-10-19",
  "items": [{
    "id": "t3f9a01c", "text": "Answer bob on api#175, rebase",
    "ref": {"ticket": "PROJ-130", "pr": "https://github.com/acme/api/pull/175"},
    "source": "suggested",                  // typed, suggested or agent
    "suggestion": "pr:https://github.com/acme/api/pull/175",
    "done": false, "doneAt": "", "created": "2026-10-19T12:20:00Z",
    "carriedFrom": "2026-10-16", "carried": 1, // the day it was first planned for; how many times it carried over
    "due": "2026-10-21T15:00",              // a day, or a day and a local time; absent when none
    "resources": [{"id": "r1a2b3c4", "kind": "file", "title": "plan.pdf",
                   "file": {"name": "plan.pdf", "size": 52011, "type": "application/pdf"}, "added": "…"}],
    "work": {"kind": "research", "path": "/Users/me/code/spaces/task-csv-export-rfc", "started": "…"}  // absent when none
  }],
  "hidden": ["gate:PROJ-127"],              // suggestions dismissed that day
  "carriedFrom": "2026-10-16",              // the day the open items came from
  "updated": "2026-10-19T13:02:11Z"
}
```

A file resource's bytes are `<config dir>/today/files/<task id>/<resource id>-<sanitized name>`. They stay when the resource or its task is deleted, as an older day's list may still name them.

## Briefings

Each finished briefing of the overseer is saved as `<config dir>/today/briefings/<YYYY-MM-DD>.md`, and a `briefing` line in the journal gives its model and cost. The conversation it came from is an [agent chat](#agent-chats) of the `today` scope.

## Reviews

A workspace's code review is one file, `<config dir>/reviews/<sha256 of the workspace path>.json`; the 200 updated last are kept. It holds `workspace`, `round` (the one being drafted), `comments` (each with `file`, `side`, `start`, `end`, `body`, `status`: draft, submitted, resolved or outdated, `round`, `created`, `updated`) and `rounds` (each with `n`, `verdict`: changes or approved, `submitted`, `summary`, `comments`, `feedback`, `scope` when it covered part of the review, an approval's `updates`, `delivered`/`deliveredAt` once its prompt reached the agent, and `queuedAt`, `attempts` and `lastError` while it waits to). Each round's feedback is also `<KEY>-feedback-<N>.md` in the ticket's docs folder, `<spaces_dir>/<KEY>/<docs folder>`, or in `<docs_dir>` for a ticket without a space (a workspace of no ticket's in `<docs_dir>`, named after the workspace), an approval's `<KEY>-approval-<N>.md` beside it when it has more to say than that everything is approved, and the journal keeps a `review` line per round, so rounds outlive a pruned review file.

## Plans and hand-offs

Ticket sessions write their plans, QA reports and review hand-offs to the ticket's docs folder, `<spaces_dir>/<KEY>/<docs folder>/<KEY>-*.md` (the hand-off is `<KEY>-review.md`), which goes with the space when the ticket tool cleans it up; a ticket without a space keeps them in `<docs_dir>`. A no-ticket item's brief is `<docs_dir>/nt-<slug>-brief.md`, which outlives the space: title, acceptance criteria, guidance. Their modification times say when they were last updated. [contracts.md](contracts.md) has the names and shapes of these docs.

## Agent chats

Each conversation of the Agent tab is `<config dir>/agent/<id>.json`: `title`, `created`, `updated`, `agent`, `model`, `effort`, `scope` (`board`, `today`, or a workspace's project id), `root`, and `messages`, each with `role` (user, assistant, or applied for what became of a proposal), `text`, `at`, and for answers the tool calls made and, when claude reported them, `costUSD`, `durationMs` and `turns`. Briefing chats also have `kind: "briefing"` and their `day`. Each scope keeps the 50 conversations updated last, 200 in all, and each conversation its latest 200 messages. What tidying each typed task cost is `<config dir>/agent/tidy.jsonl`, a line `{at, costUSD}` a task, the last 7 days', which the overseer's spend adds up.

## Task spaces

Work on this ▸ for a research or other task makes `<spaces_dir>/task-<slug>/`: `TASK.md` (the title, kind, due date, instructions and resources, and a footer naming the task's id and day), `resources/` (copies of the task's files) and `notes/` (what its agent saved). The task's `work` names the folder, and a `taskspace` line in the journal says when it was made. A code task becomes a no-ticket item instead, `nt-<slug>`, in the ledger.

## Ask spaces

An ask space is a folder in `spaces_dir` holding detached worktrees of your main clones, those in `clones_dir`: `pr-<repo>-<n>/<repo>` at a pull request's head, `review-<key>/<repo>-<n>` at each of a ticket's pull requests' heads (its marker's `key` and `prs` naming them), or `main/<repo>` at a repo's latest main. Its `.workbench-askspace.json` says what it is (`kind`, and for a PR space `url`, `repo`, `number`, `title`, `state`, `base`, and `fork`, the commit its changes are compared with), each worktree with the commit Workbench put it at (`trees`), `created` and `refreshed`; a PR space's clone holds the PR's head as `refs/workbench/pr/<n>` until Clean Up Space removes it. The folder stays until Clean Up Space removes it, and the journal's `askspace` lines say when each was made, brought up to date and removed. See [askspaces.md](askspaces.md).

## Parked sessions

`<config dir>/sessions-board.json` holds the sessions of no ticket the Board parked or dismissed, by session id (a Claude conversation's id, or `tmux:<name>` for a terminal): `{"state": "parked", "at": "…", "seen": "…"}`, `at` when it was marked and `seen` when the Board last listed the session (kept to within a day). It is replaced through a temporary file on every change. A mark goes when its session shows activity after `at`, when it is restored, and 30 days after the Board last listed its session. The journal's `session` lines of key `""` record each park, dismiss and restore, the comeback by activity included; a mark that goes after 30 days writes none.

## Merge notes

With a merged status in the Jira workflow (`jira_workflow.merged_status`, Ready to Ship here), `<cache dir>/workbench/jira-merge.json` holds what the refresh keeps of the merged tickets whose issue it is to take to that status in Jira, by ticket key: `{"leave": true, "at": "…"}` once you moved the ticket to the merged lane choosing to leave Jira as it is, as the refresh then leaves it too; `{"reached": true, "at": "…"}` once the issue was in the merged status, or past it, since the ticket merged (a move there went through, or a refresh read it there), so that the refresh leaves an issue moved back from there, by QA reopening it say, as it is; or `{"tries": 2, "error": "…", "at": "…"}`, its tries at the issue that failed in a row, why the last did and when; after 3 the refresh tries no more. It is replaced through a temporary file on every change, and read again whenever it changed. A note goes once its ticket is no longer merged, as a refresh sees it or the journal's watcher, which writes a `status` line from `merged` later than the note, through the ticket tool too; a move on the board and Move Jira to the merged status start it afresh, and a try that goes through, or a refresh that reads the issue in the merged status or past it, makes it `reached` (a choice to leave Jira as it is stays then). A server without a config file keeps the notes in memory.

With a review status (`review_status`, In Review here), `<cache dir>/workbench/jira-review.json` holds the review notes, alike, of the tickets in review whose issue the refresh is to take to that status: `leave` once you moved the ticket to the in-review lane choosing to leave Jira as it is, `reached` once the issue was at the review status, or past it, since the ticket came into review (a walk there went through, a move's, Ready for review's or a refresh's, or a refresh read it there), else the tries that failed in a row, Ready for review's among them; after 3 the refresh tries no more. A note goes once a refresh finds its ticket out of review, or moved into review anew, and a move on the board, or Ready for review moving the ticket from pr-open, starts it afresh; the journal's watcher leaves these notes alone.

## GitHub inbox

`<cache dir>/workbench/inbox.json` is the last successful `GET /api/inbox`: your open PRs and their reasons, review requests, replies to your reviews, and eight days of `activity` (PRs you opened, merged or closed, and your latest review of others'). Each fetch replaces it, so it is a recent view, not history; the journal's `pr` lines and the ledger keep the lasting record of your own PRs, and the [GitHub history](#github-history) keeps its merges and reviews as it rolls forward.

## Reviews list

`<cache dir>/workbench/reviewlist.json` is the last good `GET /api/prs/reviews`: the open PRs of the orgs you review in, with their tickets' teams and your part in each, and the PRs of others you reviewed merged in the last 14 days ([reviews.md](reviews.md)). Each fetch replaces it; it is a recent view, never history.

## GitHub history

`<cache dir>/workbench/history.json` is what `GET /api/today/history` reads of GitHub, the history in numbers of Today's How am I doing?: your PRs merged and the reviews you gave of others' PRs, from the inbox's activity as it rolls forward and from a backfill of its own (read-only `gh api graphql` searches, back to 179 days by default and up to 400).

```jsonc
{
  "login": "you",                     // whose: another login's history starts afresh, a fetch begun for the old one keeping nothing
  "from": "2026-04-24T12:00:00Z",     // GitHub was read whole from here…
  "to": "2026-10-20T23:00:52Z",       // …to here: a day in between counts whole, a past day it ends in partway not
  "fetchedAt": "2026-10-20T23:00:52Z", // when the backfill's last fetch began; the next reads from a day before it
  "merged": [{"url": "https://github.com/…/pull/175", "title": "…", "mergedAt": "2026-10-20T18:07:42Z"}],  // once each by url
  "reviews": [{"url": "https://github.com/…/pull/206", "title": "…", "author": "…", "submittedAt": "2026-10-20T22:13:47Z", "state": "APPROVED"}]  // once each by url and time
}
```

It is replaced through a temporary file whenever it changes, and what happened more than 401 days ago goes. Workbench reads it once, on the first ask; deleting it while Workbench is stopped has the backfill read everything again.

## Recipes

The journal files can end in a torn line; read them through `fromjson?` so it is skipped:

```sh
J=~/.config/workbench/journal
journal() { for f in "$J"/*.jsonl; do jq -cR 'fromjson? // empty' "$f"; done; }
L=$(workbench -print-config | jq -r '.tickets_dir.value')   # the ledger, tickets_dir
```

**What did I work on last month?** Tickets with events in September, busiest first:

```sh
journal | jq -r 'select(.at | startswith("2026-09")) | select(.key and .kind != "task") | .key' | sort | uniq -c | sort -rn
```

Tickets finished that month, from the ledger and its archive:

```sh
jq -r 'select((.completed // "") | startswith("2026-09")) | [.key, .status, .completed, .title] | @tsv' \
  "$L"/*.json "$L"/archive/*.json
```

**How long did tickets sit in review?** Hours from entering awaiting-review or in-review to the next status change (`now` for one still there):

```sh
journal | jq -rs '
  [ .[] | select(.kind == "status") ] | group_by(.key)[] | sort_by(.at) as $ev
  | range(0; $ev | length) as $i | $ev[$i] | select(.to == "awaiting-review" or .to == "in-review")
  | ($ev[$i + 1] // null) as $next
  | [.key, .to, .at, ($next.at // "now"), ((($next.at // (now | todate)) | fromdate) - (.at | fromdate)) / 3600 | tostring] | @tsv'
```

**How many review rounds did each ticket take?**

```sh
journal | jq -rs '[ .[] | select(.kind == "review") ] | group_by(.key)[] | [.[0].key, length, (map(select(.to == "approved")) | length)] | @tsv'
```

**How many hours did sessions run, per ticket?**

```sh
journal | jq -rs '
  [ .[] | select(.kind == "session") ] | group_by([.agent, .id // .name])[] | sort_by(.at)
  | [ range(0; length - 1) as $i | select(.[$i].to == "started" and .[$i + 1].to == "ended")
      | {key: .[$i].key, h: (((.[$i + 1].at | fromdate) - (.[$i].at | fromdate)) / 3600)} ][]
  | [.key // "", (.h | tostring)] | @tsv'
```

**How many PRs did I review, and merge?** Distinct PRs reviewed per UTC date, and PRs merged per month, from the GitHub history:

```sh
H=~/.cache/workbench/history.json
jq -r '[.reviews[] | {day: .submittedAt[0:10], url}] | unique | group_by(.day)[] | [.[0].day, length] | @tsv' "$H"
jq -r '.merged | group_by(.mergedAt[0:7])[] | [.[0].mergedAt[0:7], length] | @tsv' "$H"
```

**How did my task lists go?** Done of planned per day, tasks that kept slipping, and deadlines missed:

```sh
T=~/.config/workbench/today
jq -r '[.day, ([.items[] | select(.done)] | length), (.items | length)] | @tsv' "$T"/*.tasks.json
jq -r '.day as $d | .items[] | select(.carried >= 3 and (.done | not)) | [$d, .id, .carried, .carriedFrom, .text] | @tsv' "$T"/*.tasks.json
jq -r '.day as $d | .items[] | select((.due // "") != "" and .due[0:10] < $d and (.done | not)) | [$d, .due, .text] | @tsv' "$T"/*.tasks.json
```

**What did the overseer cost?** Briefings by month, and every answer of the Agent tab:

```sh
journal | jq -rs '[ .[] | select(.kind == "briefing") ] | group_by(.at[0:7])[] | [.[0].at[0:7], (map(.cost // 0) | add | tostring)] | @tsv'
jq -r '.messages[] | select(.role == "assistant" and .costUSD) | [.at, .costUSD] | @tsv' ~/.config/workbench/agent/*.json
```

**How long from start to done?** Calendar days per ticket, from the ledger's local dates:

```sh
jq -r 'select(.completed != null and .started != null)
  | [.key, (((.completed + "T00:00:00Z" | fromdate) - (.started + "T00:00:00Z" | fromdate)) / 86400)] | @tsv' \
  "$L"/*.json "$L"/archive/*.json
```
