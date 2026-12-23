# Workbench's conventions

Workbench works with tools and files it does not own: a ticket tool and the ledger it keeps, the lock of a shared dev environment, the documents and captures a ticket's Claude session writes, the sessions it types into, and the Claude Code its agents run with their plugins. This document says what Workbench expects of each, so that a ticket tool, a skill or a prompt of yours works with it. The settings that point at them are in [configuration.md](configuration.md).

The examples use the example profile ([`examples/profile`](../examples/profile/README.md)): the ticket tool `tix` (`ticket_cli` `~/bin/tix`), the Jira ticket `PROJ-123` and the no-ticket item `nt-export-csv`, the dev env `dev`, workspaces in `~/code/spaces` and their docs folder `ticket-docs`.

## 1. The ticket tool

The ticket tool keeps the ledger (§2). Workbench reads the ledger's files itself and changes them only through the tool, by the commands below; any program that takes them and keeps those files will do. The [ticket plugin](ticket-plugin.md)'s `ticket` is one, which Workbench runs while `ticket_cli` is left out.

### How Workbench runs it

- **As an argv**: `ticket_cli`, its `~` expanded (or, left out, the installed ticket plugin's `bin/ticket`, looked up in `installed_plugins.json` as §8 says), then the command's words, each an argument of its own that no shell parses, through the login shell so that the programs on your login PATH resolve: `/bin/sh -lc 'exec "$@"' sh /home/me/bin/tix clean PROJ-123 --dry-run`, the shell's name as its `$0`.
- **From the home folder**, with stdin empty, in the environment the terminals get: `HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH` (with `~/.local/bin` first and `~/go/bin` added), `LANG`, `COLORTERM`, and `TMPDIR` and `SSH_AUTH_SOCK` when they are set.
- **With none of its settings.** Neither the commands nor the environment carry a folder of Workbench's, and the ticket sessions run the tool from terminals that carry none either. The tool keeps settings of its own, and they name the same folders as Workbench's (the [ticket plugin](ticket-plugin.md)'s config gives Workbench those it leaves unset: [configuration.md › From the ticket plugin](configuration.md#from-the-ticket-plugin)): the ledger in `tickets_dir`, whose `<KEY>.json` its `start` writes before Workbench reads it back (a start whose entry is not there fails, `… ran, but the ledger has no entry for …`); the workspaces in `spaces_dir`, `<spaces_dir>/<KEY>` made by `space`; the main clones in `clones_dir`, which `space` takes the worktrees of; and `docs_dir`, where `clean --reset` puts a no-ticket item's brief back. Workbench never writes the ledger's files itself.
- **One command at a time.** Workbench runs the tool's commands one after the other, under a lock of its own; the ticket sessions run it meanwhile, so the tool keeps its files consistent under calls side by side.
- **For 3 minutes at most**; then its process group gets SIGTERM, and is killed 10 seconds later.
- **Its exit status** is the step's: 0 succeeds and anything else fails it, showing what the tool printed, its first line in a toast and all of it in a dialog; -1 is a command that could not start, was killed or ran out of time.
- **Its output** is what it prints on stdout and stderr together, in order; but for `board --refresh`, whose stdout is not read and each line of whose stderr is a warning of the refresh.
- **Its name.** Workbench shows the tool's commands by its file name (`tix clean PROJ-123`) and drops a leading `tix: ` from the lines it prints, as it drops the `PROJ-123 not cleaned:` header of a refusal, joining its lines with `; `.

### The commands Workbench runs

| Command | Run by | What it does, and what Workbench reads |
| --- | --- | --- |
| `board --refresh` | Refresh, and the background refresh (`refresh_every`) | Brings every ticket up to date: its PRs' state and CI, its issue's status in Jira (`jira_sync`), and its status, moving a ticket whose PRs all merged to merged, and one in pr-open whose PRs are all out of draft to in-review, but leaving a ticket with `review: partial` as it is. Workbench compares the statuses before and after it to walk the issues of the tickets it moved in Jira. A failure fails the refresh before any walk or close-out. |
| `repo KEY REPO --pr URL [--branch B]` | the refresh, recording a PR it found on GitHub for a ticket's branch; Track on board | records a repo's PR, and its branch |
| `start KEY [--title T] [--jira REF] [--session ID]` | a new no-ticket item (`--title`, `--jira` its brief's reference, `brief_ref`); Track on board (`--title`); Create Workspace (`--title` for a Jira ticket not on the board yet, then `--session` alone) | puts the ticket on the board, in research, or registers the Claude session `ID` to it (`sessions/<ID>`), its other sessions kept |
| `space KEY REPO… [--base REF]` | Create Workspace, naming clones of `clones_dir` | makes the ticket's workspace, `<spaces_dir>/<KEY>`, with a worktree of each repo on the ticket's branch, based on `REF` when it is given, and records each repo's `branch` and `worktree` in the ticket's entry (`repos.<repo>`), which the refresh's PR discovery, Pull in latest main and the PRs tab read: a repo without a recorded branch is not looked for on GitHub; Workbench then expects the folder there |
| `set KEY status S` | the Board's moves and the agents' cards; Submit and an approval (`pr-open`, or `implementing` for part of the work); a review round (`implementing`); Ready for review (`in-review`); the close-out and the Board's Clean up (`done`); a no-ticket item waiting (`todo`) or started (`research`); Track on board | `S` is one of the ten statuses of §2 |
| `set KEY next TEXT` | a review round: `address review round 3`; an approval of part of the work: `commit and open draft PRs for round 3 (covers api)` | the ticket's next step, which the board shows |
| `set KEY review partial` | an approval of part of the work | the ticket's draft PRs cover part of its work: `board --refresh` leaves its status alone |
| `clean KEY [--dry-run] [--force]` | Clean Up, the Board's Clean up of every finished ticket that keeps a workspace, and the refresh's close-out of a merged ticket done in Jira (the last two never forcing, a dry run first) | cleans up a finished ticket, merged or done (Clean Up may mark it done first, and the move to the merged lane & Clean Up moves it there first): removes its workspace, its worktrees and local branches, and its docs folder with them, refusing to lose work (uncommitted or unpushed changes) and leaving the main clones alone. A dry run says what it would do and, when it would refuse, the reasons after a line holding `but is blocked by:`, one per line. `--force` saves what blocks it in `.backups/` (a patch, the untracked files, a bundle of the unpushed commits) and goes ahead. A plain clean of a finished no-ticket item removes its brief too, and of a ticket parked in the dev env's queue its parked place, leaving its hold on the lock and a place in line be. |
| `clean KEY --reset [--dry-run] [--force]` | Back to To Do (a dry run first) | as `clean`, but for a ticket to be started again: its branches go, merged or not, never on origin, its lock of the dev env is released, and a no-ticket item's brief found in the workspace's docs folder goes back to `docs_dir` |
| `archive KEY` | Archive, Clean Up's archive step, Back to To Do of a Jira ticket | moves the ticket's file into `archive/` |
| `lock revoke KEY --to back\|front\|parked\|none\|N`, `queue move KEY POS`, `queue remove KEY`, `queue park KEY`, `queue resume KEY --to back\|front\|N`, `queue settle` | the Queue view and the dev env's dispatcher; a ticket's clean gives up its hold (`lock revoke KEY --to none`) or its place in line (`queue remove KEY`), and its parked place as `queue remove KEY` when the tool's clean left it | §3 |
| each of `ticket_reads` | the dashboard's agent, as its allow rules `Bash(<ticket_cli> <read>)` | reads that change nothing: `tix board`, `tix board --json`, `tix ls`, `tix queue` |

The keys Workbench passes are the ledger's as they are: a Jira key, or a no-ticket item's `nt-` key in lower case (§2).

### The commands a ticket's session runs

The built-in prompts ([configuration.md › Session operations](configuration.md#session-operations)) have a session run the tool by its full path, as a skill of yours may:

| Command | When |
| --- | --- |
| `start KEY --title "<the issue's summary>" --session ID`, or `start KEY --session ID` for a no-ticket item | as the session starts, registering itself to the ticket |
| `set KEY next "gate: <the questions, comma-separated>"` | before it asks for the plan's approval: Today shows the ticket waiting at its gate on those questions |
| `set KEY next ""` | once the plan is approved: clears the gate, so that Today stops asking you to decide it |
| `space KEY <repo>…` | to make the workspace, a worktree of each repo the change touches; again to add a repo |
| `set KEY status implementing`, `set KEY status verifying`, `set KEY status awaiting-review` | as the work moves on; awaiting-review once the hand-off is written, after each review round too |
| `repo KEY <repo> --commit <sha>`, `repo KEY <repo> --pr <url>` | after it committed, pushed and opened a PR: the board shows both |
| the dev env's `wait_cmd`, `rejoin_cmd` and `release_cmd` | around its work on the dev env (§3) |
| `workbench env KEY set <name> …`, `workbench env KEY remove <name>` | optional: as it makes, deploys to or deletes an environment the work runs on, so that the Env tab shows it (§4 › Environments) |

A session leaves to Workbench the statuses that follow Workbench's own messages: pr-open once an approval of everything reached the session, implementing with its `next` once a round asking for changes did (a ticket in research keeps its status and gets the `next` alone), and in-review once Ready for review leaves none of the ticket's open PRs a draft.

## 2. The ledger

`tickets_dir` holds the ledger:

| File | What it is |
| --- | --- |
| `<KEY>.json` | a ticket, below: every `*.json` directly in the folder but the dot-files and the dev env's, each named by the `key` inside it |
| `archive/<KEY>.json`, `archive/<KEY>.<stamp>.json` | the archived tickets, which Today, the history and the agents' cards still read |
| `sessions/<session id>` | the key of the ticket a Claude session is registered to, on its first line: `start --session` writes it and `clean` removes it |
| `<name>.json`, `<name>.lock`, `<name>.queue` | the dev env's, `<name>` its name (§3) |
| `.backups/` | what `clean --force` set aside, named `<KEY>-<YYYYMMDD-HHMMSS>`; a ticket's review that Back to To Do forgets goes beside them, `<KEY>-review-<YYYYMMDD-HHMMSS>.json` |
| `.state/<KEY>/`, `<KEY>.paused` | the ticket check's (§6) |

The tool may rewrite a ticket's file in place: a read that catches one empty or half written goes by the last good parse.

### A ticket

```json
{
  "key": "PROJ-123",
  "title": "Export invoices as CSV",
  "jira": "https://example.atlassian.net/browse/PROJ-123",
  "status": "in-review",
  "started": "2026-10-14",
  "updated": "2026-10-19T12:20:00Z",
  "completed": null,
  "next": "",
  "notes": "",
  "review": "",
  "ci": "green",
  "refreshed": "2026-10-19T12:00:00Z",
  "repos": {
    "api": {"branch": "me/PROJ-123", "worktree": "/home/me/code/spaces/PROJ-123/api", "pr": "https://github.com/acme/api/pull/12",
      "commit": "aaaaaaaaa", "state": "OPEN", "ci": "green", "merged_at": null}
  },
  "sessions": {"11111111-2222-4333-8444-555555555555": {"last_active": "2026-10-19T07:40:00Z"}},
  "deploy": {"dev": {"apps": ["api"], "at": "2026-10-19T11:02:00Z"}},
  "sandbox": {"id": "e1", "state": "created", "expires": "2026-10-22T11:00:00Z", "console_url": "https://e1-web.example.test",
    "label": "full", "deployed": {"api": {"commit": "aaaaaaa + uncommitted", "at": "2026-10-19T11:40:00Z"}}},
  "jira_sync": {"status": "In Review", "category": "indeterminate", "resolved": "", "summary": "Export invoices as CSV", "checked": "2026-10-19T12:00:00Z"}
}
```

| Field | What it is |
| --- | --- |
| `key` | the ticket's key: a Jira key, `PROJ-123`, or a no-ticket item's, `nt-<slug>` |
| `title` | its title |
| `jira` | its issue's browse URL; a no-ticket item's brief reference (`brief_ref`), or other free text |
| `status` | one of the ten statuses below |
| `started`, `completed` | local dates, `YYYY-MM-DD`; `completed` `null` until it is done |
| `updated` | RFC 3339, bumped as the work moves: the board's last activity |
| `next` | its next step, as the tool, its session or Workbench set it; `gate: a, b and c` while a plan waits for approval |
| `notes` | free text |
| `review` | `partial` while its draft PRs cover the part of the work an approval covered, else empty |
| `repos` | by repo: `branch`, `worktree` (its absolute path), `pr` (its URL), `commit`, `state` (`OPEN`, `MERGED` or `CLOSED`), `ci` (`red`, `running`, `green` or `none`), `merged_at` |
| `ci` | the worst of its PRs' checks; `unknown` when they could not be read |
| `refreshed` | when `board --refresh` last refreshed it |
| `sessions` | the Claude sessions registered to it, by session id, each with when its last turn ended (`last_active`); never pruned, so no proof of a live one |
| `deploy` | by dev env name, what it last deployed there: `apps` and `at`, as the tool or a deploy step of yours records it (no command of Workbench's writes it) |
| `sandbox` | optional: the ticket's own ephemeral environment, which the tool makes, deploys to and deletes, so that the ticket needs no dev env lock: `id`, `state` (`creating`, `created`, `error`, or `gone` once the tool finds it deleted or expired) and `expires` as the tool last read them, `console_url` (its web console; the drawer links it when it is http or https), `label` (how it was made, in the tool's words), and `deployed`, by app, the ticket's builds on it (`commit`, `at`). The card's flag and the drawer's Sandbox row show it, and the Agent tab's ticket lines; no command of Workbench's writes it |
| `jira_sync` | its issue as the tool last read it from Jira: `status`, `category` (`new`, `indeterminate` or `done`), `resolved`, `summary`, and `checked`, when it was read, to the second; the refresh closes out only tickets whose issue it read since it started |

### Statuses and lanes

`set KEY status` takes ten statuses, in the board's order:

| Status | Means | Lane |
| --- | --- | --- |
| `todo` | not started, or back in the backlog: a no-ticket item waiting to be started | the to-do lane, after the Jira issues to start |
| `research` | its session researches and plans; the plan's gate | Research |
| `implementing` | it changes the code, or addresses a review round | Implementing |
| `verifying` | it verifies the change on a running build | Verifying |
| `awaiting-review` | its hand-off waits for your review | Awaiting review |
| `pr-open` | approved: its draft PRs are open | the review lane |
| `in-review` | its PRs are out of draft, in review on GitHub | the review lane |
| `merged` | all its PRs merged | the merged lane, or the staged lane while Jira has its issue in `staged_status` |
| `done` | closed out | Done |
| `parked` | set aside | Parked |

A status the board does not know shows in Implementing. The to-do, review, merged and staged lanes are named after your workflow ([configuration.md › `jira_workflow`](configuration.md#jira_workflow)); the ten statuses are Workbench's own, whatever your Jira's.

### Keys

- A Jira key: `^[A-Z][A-Z0-9]+-[0-9]+$`, `PROJ-123`.
- A no-ticket item: `nt-` and a kebab-case slug, in lower case, 57 characters at most, never `nt-` and digits alone (which would read as the Jira key NT-2026): `nt-export-csv`. Workbench makes one from a title, a slug of 40 characters at most, its accents spelled in ASCII, with `-2`, `-3`… where the key is taken.
- Keys name files and folders: no key holds `/`, `\` or NUL, or is `.` or `..`.

## 3. The dev env's lock

With `dev_env` set, the ticket sessions deploy to one shared environment in turn under a lock they take with the ticket tool, first come, first served, and the Dashboard's Queue view shows who holds it and who waits. The tool keeps three files beside the tickets, named after the environment; it replaces the lock and the queue whole (a temporary file renamed), the lock first.

| File | Holds |
| --- | --- |
| `<name>.json` | what runs on the environment: `{"ticket": "PROJ-123", "apps": ["api", "worker"], "at": "2026-10-19T12:55:02Z"}`, which the tool, or a deploy step of yours, writes as a ticket's build goes there (no command of Workbench's writes it, and the built-in prompts record no deploy); Workbench reads it for the Queue view and the journal |
| `<name>.lock` | who holds the lock: `{"ticket", "reason", "since", "expires", "granted", "idle"}` |
| `<name>.queue` | who waits for it, in turn: `[{"ticket", "reason", "since", "seen", "kept", "ended", "passed", "parked"}]` |

**The lock.** `reason` is the window of work it is held for, as a session waited with it (`deploy + test`); `since` and `expires` are RFC 3339. A lock whose `expires` is past counts as run out until the next command of the tool passes it on. Nobody takes the lock by polling first: a release, or a command that finds it run out, hands it to the first live waiter neither passed over nor parked, for 5 minutes, marked `granted`, and that waiter's next poll takes it up, which gives it its full time and drops `granted`. `idle`, with `granted`, marks a lock handed over while the waiter's wait was not running, its ticket keeping its place by a live Claude session: the hand-over then lasts 15 minutes (`grantIdleMinutes`), for that session to take the lock up with `rejoin_cmd`, which drops both, and Workbench tells the session the lock is its own, once per hand-over, giving it the minutes the lock's own times say, else 15. A hand-over not taken up in time passes on: its ticket goes to the back of the queue, `ended` and `passed`, while its session lives, else out of it.

**The queue.** The first entry of each ticket counts, and the holder of a lock not run out waits for nothing. `seen` is when the waiter last polled: its wait runs while it polled within 3 minutes (`queueGraceMinutes`) and neither `ended` (its wait ran out or was stopped between two polls, or the hand-over to it lapsed) nor waits to again after a revoke. It keeps its place while its wait runs, until `kept`, or while its ticket has a live Claude session; a waiter with none of those is dead, and the tool's next command drops it. `kept` is the time until which a revoke keeps the place of the holder it queued again, an hour after the revoke, for its session to hear of the revoke and wait again; its first poll takes the place up, and a lock handed to it meanwhile gets the usual 5 minutes. `passed` marks one the lock was handed to whose session did not take it up in time: it keeps its place, at the back, but the lock goes to the first live waiter not passed over, until its session takes the lock up again with `rejoin_cmd`, or you move it in the Queue view (`queue move` drops `passed`). `parked` (an RFC 3339 time, absent or `""` for a waiter in line) marks one you parked: it is held apart from the line until you resume it, the lock never handed to it (the others take their turns as though it were not there) and the tool never dropping it as dead, polling or not, its session live or not; its polls keep `seen` fresh but never clear `parked`, `rejoin_cmd` never takes the lock for it, and its wait keeps waiting, saying once that you parked it. It has no place, so `queue move` refuses it (resume it first); `queue resume` puts it back in line, at the back unless told otherwise, and any clean of the ticket, a plain one of a finished ticket too, takes it out as `queue remove` does. `queue --json` gives each waiter `parked` (`""` when not), and a parked one `pos: null`, as it is out of the line; `queue` and `board` list the parked apart, after the line.

**A live Claude session** of a ticket is a live session of Claude Code's registry registered to it (`sessions/<id>`), wherever it works; one registered to no ticket is the ticket's whose workspace, or a worktree of whose ledger entry, it works in, a worktree right in `clones_dir` (a main clone) aside.

**The commands.**

| Command | Run by | Does |
| --- | --- | --- |
| `wait_cmd`: `tix lock PROJ-123 --wait forever --reason "deploy + test"` | a session, in the background | waits in the queue, polling, until the lock is its own |
| `rejoin_cmd`: `tix lock PROJ-123` | a session the lock was handed to | takes the lock up |
| `release_cmd`: `tix unlock PROJ-123` | a session whose work there is done | gives the lock back to the next waiter |
| `lock revoke KEY --to back\|front\|none\|N` | Release in the Queue view | the lock goes from its holder to the first waiter, or is free; the holder queues again at the back, at the front (next after the new holder), at place N counted once the lock went, or not at all (`none`, for a holder whose session is gone), its place `kept` for an hour for its session to wait again |
| `lock revoke KEY --to parked` | Park on the holder in the Queue view | as any revoke, the lock going to the first waiter, and the holder waits again, parked |
| `queue park KEY` | Park on a waiter in the Queue view, a Board card's Park in Queue | parks a waiter (refused for a ticket not in the queue; the ticket the lock is being handed to, not yet confirmed, passes it on to the next waiter first); parking one parked already changes nothing |
| `queue resume KEY --to back\|front\|N` | Resume (`back`) and Resume at the front (`front`) in the Queue view, a Board card's Resume in Queue | clears `parked` and puts the ticket back in line, at the back (after those who waited meanwhile), at the front or at place N; a free lock then goes to the first waiter, as after any change; resuming one not parked changes nothing, saying so, and one whose wait is not running while its ticket has no live Claude session is refused, staying parked, as the line would drop it as dead |
| `queue move KEY POS` | ↑/↓ and a drag in the Queue view | moves a waiter to place POS, from 1; one past the end is the back; a waiter passed over is back in line |
| `queue remove KEY` | Remove in the Queue view | takes a waiter out of the queue; its session's wait ends, saying so |
| `queue settle` | Workbench, while a lock ran out or a hand-over lapsed and a waiter neither passed over nor parked is queued | passes the lock on as a waiter's poll would, none polling; asked once per lock, again after a minute |

Each prints a line, which the Queue view shows without its leading `<name> lock: ` or `<name> queue: ` (`dev lock: `, `dev queue: `).

**What Workbench tells a session.** Once Release took the lock from a ticket, each of the ticket's Claude sessions in the terminals is told, in the window its lock was held for:

```text
The user took the dev lock from PROJ-123. Stop deploying and testing on dev now. Wait for the lock again in the background (`tix lock PROJ-123 --wait forever --reason "deploy + test"`), then redeploy your build and redo the affected tests.
```

and once the lock was handed to a ticket whose wait was not running:

```text
The dev lock is PROJ-123's now (granted 14:05 UTC). Confirm it with `tix lock PROJ-123` within 15 minutes and go on with your deploy and tests.
```

Once you parked a waiter, or resumed one, each of its sessions is told so, in the window it waits for, to keep its wait running and never to requeue, remove or resume the ticket itself:

```text
The user parked PROJ-123 in the dev queue, apart from the line. Keep its wait for the lock running in the background (`tix lock PROJ-123 --wait forever --reason "deploy + test"`), starting the wait again whenever it ends: PROJ-123 gets no turn until the user resumes it. Carry on meanwhile with work that does not need dev; do not requeue, remove or resume PROJ-123 yourself. Once the lock is PROJ-123's, go on with your deploy and tests.
```

```text
The user resumed PROJ-123 in the dev queue: it is back in line, and gets the lock in its turn. Keep its wait for the lock running in the background (`tix lock PROJ-123 --wait forever --reason "deploy + test"`), starting it again if it ended, and once the lock is PROJ-123's, go on with your deploy and tests.
```

and Park on the holder tells it what Release does, but that it waits parked, waiting again as a holder has no wait running: `The user took the dev lock from PROJ-123 and parked PROJ-123 in its queue, apart from the line. Stop deploying and testing on dev now. Wait for the lock again in the background (…), starting the wait again whenever it ends: PROJ-123 gets no turn until the user resumes it. …`, ending with the window's `redo`.

The words come from the lock's window ([configuration.md › `dev_env`](configuration.md#dev_env)), the commands from `wait_cmd` and `rejoin_cmd` with the tool's file name as `{cli}`. Told to more than one session, or to sessions that are not the ticket's own, a notice adds that only the session of the ticket that was using the environment (or waits for its lock) acts on it. Workbench types a notice into a claude at work too, which runs it once its turn ends, but never into one waiting for an answer; a nudge, and a notice tried again, also wait for a terminal nobody typed into for 30 seconds. A notice that cannot go now is queued, tried again every 5 seconds, and dropped once it no longer applies: the ticket took the lock up again, the hand-over ended, the ticket left the queue or its session ended; a park's once the ticket is back in line, a resume's once it is parked again. A revoke's still queued when you resume the ticket, which its session has yet to hear, gives way to the revoke as a ticket in line hears it, `The user took the dev lock from PROJ-123. Stop … Wait for the lock again …`, in place of the resume's.

## 4. Ticket docs and captures

A ticket's documents live in its workspace, beside the repos' worktrees, so that `clean` removes them with it:

```text
~/code/spaces/PROJ-123/                  <spaces_dir>/<KEY>
  api/  web/                             a worktree per repo, on the ticket's branch
  ticket-docs/                           space_docs_folder
    PROJ-123-export-plan.md              a plan: <KEY>-<topic>-plan.md, or any other <KEY>-*.md
    PROJ-123-qa-1.md                     a QA run's report, <KEY>-qa-<N>.md
    PROJ-123-review.md                   the hand-off
    PROJ-123-feedback-2.md               a review round's feedback, which Workbench writes
    PROJ-123-approval-3.md               an approval's file, which Workbench writes
    qa/                                  the QA captures
    attachments/                         the annotated copies of the review's comments on captures, which Workbench writes
    walkthroughs/                        the workspace's walkthroughs, which Workbench keeps
```

- **Two folders.** A ticket without a workspace, or one started before its docs moved there, keeps them in `docs_dir`, and its captures in `artifact_dirs`. Workbench reads both, the workspace's first: a file of the same name shows once, as the workspace has it. A new document goes to the workspace's docs folder while the ticket has a workspace, else to `docs_dir`.
- **A no-ticket item's brief** stays in `docs_dir`, `<docs_dir>/<key>-brief.md`, as it outlives the workspace: it comes before the workspace, Back to To Do removes the workspace and keeps it, and `clean` of the finished item removes it.
- **What Workbench leaves alone**: a workspace that is a link or a git work tree itself, and a docs folder, `qa` or `attachments` that is a link, are neither read nor written.

### The documents

| File | Written by | Shape |
| --- | --- | --- |
| `<key>-brief.md` | Workbench, for a new no-ticket item; never over one | `# <title>`, `Key: <key> (no Jira ticket)`, `## Acceptance criteria` with `- R-01: …` lines, `## Guidance`, and `## Options` with `- Model:`, `- Effort:`, `- Review effort:` and `- Plan effort:` (light, medium, high or max; none for Auto), and `- Planner:` (`fable` or `codex`, `at <effort>` after it for a planner's effort, as `- Planner: codex at xhigh`; none for the session), which its session starts with, a start's own winning, its planner with its effort |
| `<KEY>-<topic>-plan.md` | the session | Markdown; the built-in prompts revise it in place for a review, with a line per change in a `## Revisions` section at its end. Every `<KEY>-*.md` that is none of the others is a plan, the newest first: the Plan tab shows them. |
| `<KEY>-qa-<N>.md` | the session, after each verification run, `N` one more than the last, never changing an earlier one | the title `# <KEY> QA <N>`; head lines `Run:`, `Verdict:` (`PASS`, `FAIL` or `UNVERIFIED`), `Started:`, `Finished:`, `Worker:`; `## Build and deploy`, with a table `Repo \| Branch \| Commit \| Built with \| Deployed to \| At (UTC)` and the lines `Environment:` and `Before evidence:`; `## Criteria`, a table with `ID` and `Verdict` columns (and `Criterion`, `Evidence`, `Artifacts` as it has them), a row per criterion (`R-01`); `## Testing notes`; `## Findings`, a table `ID \| Severity \| Finding \| Criterion \| Status \| Artifacts` or `None.`; `## Artifacts`, the captures. A report without its title or its verdict shows as written. |
| `<KEY>-review.md` | the session | the hand-off: what changed in each repo and why, each criterion with its verdict and evidence, the captures, how to see the change, the tests run and what was not; then a `Review round N` section per round answering each comment, an `Approval round N` section per approval, and a dated entry per pull under `Main pulled in` |
| `<KEY>-feedback-<N>.md` | Workbench, for a round asking for changes, and for Send to agent's round of PR feedback | `# Review feedback, round N — <title>`, the workspace, an agent's round's `Reviewer: <author> (agent). …`, `This round covers: …`, the summary, then `## Comments on the plan`, `## Comments` (on code, by file and lines), `## Comments on screenshots and videos`, `## Comments on the QA reports and the hand-off`, the outdated ones of each kind, `## Reviewer edits` to keep, and `## Still being reviewed`; a comment an agent wrote has `_By <author> (agent)._` first under its `###` heading, which keeps naming its place alone; a round of PR feedback has a section per PR, its reviewers' comments quoted |
| `<KEY>-approval-<N>.md` | Workbench, for an approval with a scope, updates or a summary | `# <KEY> approval, round N`, what it approves, `## Files` to commit, `## Commits already on the branch` (amend or follow-up, per repo), `## Summary` |

The rounds are numbered from 1, without a leading zero, across the feedback and approval files of both folders, so that a ticket in review as its docs move goes on from its last round. Outside a ticket, a round's file takes the workspace's name in place of a key, in `docs_dir`.

### Captures

A ticket's QA screenshots and recordings are named for its key in lower case: `<key>_<phase>_[<tags>_]<state>[_<variant>].<ext>`.

- `phase` is `before` or `after`; a capture whose first word is another is shown apart.
- `tags`, between the phase and the state: `r<N>` (a review round), `rerun`, `live`.
- `state` names what it shows, the same words for a before and its after, which make a pair; `variant`, last, is `dark` or `light`.
- `ext` is `png`, `jpg`, `jpeg`, `gif`, `webp`, `mp4` or `webm`, its bytes of its type, 64 MB at most (2 GB for a video). A Jira key of a project of letters only may drop its hyphen, `proj123_`, as older captures did.

For example `proj-123_before_reports_overview.png` and `proj-123_after_r2_reports_overview_dark.png`. The session saves them in the workspace's `<docs folder>/qa`; `workbench captures [KEY… | --all] --from <folder> [--dry-run]` moves those saved elsewhere into it, replacing no file, and prints `PROJ-123: 6 captures moved, 1 skipped (exists)` per ticket; it exits 0 once every ticket's captures moved or were skipped, 1 when a move failed, 2 when it is refused (its arguments, a folder that is none, a key of no ticket, a ticket without a workspace).

### Walkthroughs

A ticket's workspace keeps its walkthroughs in `<docs folder>/walkthroughs/`: `changes.json`, the record of the walkthrough of its changes; `code/<conversation>-<answer>.json`, those of the walkthroughs of code its questions' answers toured; `tours/`, its entries of the Walkthroughs list; `.backups/`, what a move set aside. Any other workspace's are in `<config dir>/walkthroughs/` and `<config dir>/tours/`, and what the config folder still holds of a ticket workspace's moves there once Workbench finds the workspace. The automatic walkthrough (`auto_walkthrough`) keeps the tickets waiting for one in `<config dir>/walkthroughs/.auto.json`.

### Environments

The Env tab beside a workspace shows the environments its work runs on: an ephemeral sandbox, the shared dev env, a local stack, a staging host. The ledger's `sandbox` and the dev env's lock (§2, §3) show there by themselves; anything else, or more of them, a skill or tool tells Workbench of with `workbench env`, which signs in to the running Workbench as `workbench review` does and prints one JSON object:

```
workbench env PROJ-123 set sandbox --kind sandbox --status creating --author tix
workbench env PROJ-123 set sandbox --status ready --url https://e1-web.example.test --expires 2026-12-05T15:00:00Z \
    --link "Mail=https://e1-mail.example.test" --field "Id=e1" --cmd "SSH=ssh e1-api.example.test" --creds-file ~/.cache/tix/PROJ-123-e1.json
workbench env PROJ-123 set sandbox --deployed api=abc1234@main
workbench env PROJ-123 remove sandbox
workbench env ~/src/notes set local --kind local --status running --url http://localhost:8080
```

- The target is a ticket's key, a path in a ticket's workspace, or a path in any of Workbench's projects.
- `<name>` (and `--kind`, `--author` and a deploy's app) are lower-case letters, digits and dashes, starting with a letter, at most 32. An env named as one the ledger tells of, `sandbox` or the dev env's name, lays over it in the tab: what the skill gives wins (a status with its own tone), the ledger filling in the rest, such as the dev env's lock under the hosts and commands a skill adds.
- `set` changes only what it is given. `--link`, `--field`, `--cmd` and `--deployed` replace the item of their label (app), an empty value (`--field Id=`) removing it; `--deployed` stamps the time now. `--clear <field>` empties `kind`, `title`, `status`, `tone`, `url`, `expires`, `note`, `creds`, `links`, `fields`, `commands` or `deployed`; `--replace` starts the env afresh. `--patch <file or ->` reads the whole change as JSON (`{"kind": …, "deployed": [{"app": "api", "commit": "abc1234", "at": "2026-12-04T10:00:00Z"}], "replace": true}`), the options applying after it: a tool that keeps the env's state itself sends it whole, its deploys' own times kept.
- `--tone` is `ok`, `info`, `warn`, `bad` or `dim`; left out, the page guesses it from the status's words (ready, running, created: ok; creating, deploying: info; parked, unknown: warn; failed, error, gone, expired: bad). An env past `--expires` shows as bad.
- Links are http or https. A field never holds a secret: one whose label names a password, token, API key, private key or credential is refused; give a command that prints it instead. Commands are shown, copied, or typed into a new terminal of the workspace for the user to run, never run by Workbench.
- **Logins.** An env never holds a password; it may name the file its tool keeps the environment's logins in, `--creds-file <file>` (`credsFile` in a patch, absolute), whose logins the card shows: each user, its password masked, a click on either copying it, with Show, and Sign in, which copies the password and opens its sign-in page. Workbench reads the file only as the tab asks (`GET /api/envs/creds`), keeps nothing of it, and refuses it unless it is a regular file of the user's, no link, 64 KiB at most, readable by its owner alone (`chmod 600`), outside Workbench's config folder. Its shape, a JSON array or `{"logins": [...]}`:

  ```json
  [{"role": "partner", "email": "p@example.test", "password": "…", "console_url": "https://e1-web.example.test"}]
  ```

  each login's label as `label`, `role` or `name`; its user as `user`, `username`, `email` or `login`; its password as `password`, `pass` or `secret`; its sign-in page as `url`, `login_url` or `console_url` (else the env's URL). Until the tool writes the file the card says where it will be.
- A ticket's space keeps its envs in `<docs folder>/env/envs.json`, which `<tool> clean` removes with the space; another workspace in `<config dir>/envs/`. Workbench writes both; nothing else should.
- The exit code is 0, 1 for a request refused or bad input, 2 for no workspace, no Workbench, or a password refused. A skill should treat a failure as a warning: the environment works without the tab.

## 5. The session protocol

A ticket session is Claude Code in a terminal of Workbench's: a tmux session named `<KEY>-<n>` (`PROJ-123-1`, then `PROJ-123-2`), claude named the same (`-n`), started in `ticket_cwd` on the conversation `--session-id` names, its first message its argument. Workbench tells it what to do in the messages of the operations ([configuration.md › Session operations](configuration.md#session-operations)), and reads what it does from the ledger and the ticket's documents.

### The messages

| Message | Sent | Then Workbench |
| --- | --- | --- |
| the `ticket` operation's: the ticket's work up to its hand-off; for options other than their defaults, then a blank line and a line for each, one under the other: `Review effort: light` (`medium`, `high` or `max`), `Plan effort: light` (`medium`, `high` or `max`), and `Planner: fable` or `Planner: codex`, `at <effort>` after it for the planner's effort (`Planner: codex at xhigh`; never `Planner: session`), each unless its prompt places `{review}`, `{plan}` or `{planner}` (the level, or `auto`; the planner, or `session`); then a blank line and the extra instructions | as the session starts | — |
| the `review_round` operation's: `PROJ-123 review feedback, round 2 (covers api): read <the feedback file> …` | a round asking for changes reaches the session | sets the ticket implementing, `next` `address review round 2` (a ticket in research: the `next` alone) |
| the `approve` operation's: `PROJ-123 has been reviewed and approved …` | an approval reaches it | sets it pr-open, or, for part of the work, implementing with its `next` and `review: partial` |
| the `pr_feedback` operation's: `PROJ-123 review feedback, round 4 (from GitHub: 3 comments on api#7 and web#9): read <the feedback file> …` | Send to agent | sets it implementing, as for a round |
| the `pull_main` operation's, with the repos' choices: `api=rebase,push web=merge worker=skip` | Pull in latest main | — |
| `Read review round 3 first: <file>`, or `Read review rounds 3 and 4 first: <file>, <file>` | not typed: the answer you give a session waiting at its gate, which Copy Answer copies, handing it the rounds queued meanwhile | — |
| the dev env's notices (§3) | Release; a lock handed to a ticket whose wait was not running | — |
| `/cd <spaces_dir>/<KEY>` | Move into a workspace, Create Workspace: Claude Code's own command, typed into an idle claude | — |

**Delivery.** A message goes to the ticket's own Claude session: typed into its claude while it is idle, else on its conversation resumed, else, when the ticket has none, a new conversation (a round sent from the queue never starts one). A message is cleaned of control characters as a paste is (a carriage return becomes a line feed); one of a plain line is typed, then Enter; one of several lines, or with a tab, is pasted as one bracketed paste, then Enter. While the claude works, waits for an answer, is starting, shows a dialog, or its terminal got input through Workbench in the last 30 seconds, or its turn ended with teammates, background agents or workflows still running (a background shell is none of them; conflict `helpers`, its detail naming them), a round, an approval or a pull waits in a queue that is tried every 10 seconds; Send Now types it into a claude at work too, which runs it once its turn ends, but never into one waiting for an answer. A round submitted with `pastHelpers` (Approve anyway) keeps it (`pastHelpers` on the round) and does not wait for the helpers, only for a claude at work. Only helpers of the claude process running now count: a helper whose transcript was last written before the process started (its registry's `startedAt`, else, for a `bg` session, its `procStart`) was another process's, gone with it, and one written since is not, whichever process ended the turn (a teammate in a tmux pane of its own outlives a restart of its lead); a turn that ended before the process started takes with it what only its counts tell (workflows, agents with no transcript of their own). Each session's helpers carry `started` and `wrote`, the last write of their transcript. A claude running outside Workbench's terminals is left alone: what it is to get waits, or is yours to paste.

**The plan's gate.** A session asks for its plan's approval with AskUserQuestion after `set KEY next "gate: …"`, and builds nothing before the answer. A round sent while it waits there is queued, and the answer that hands it over is `Read review round N first: <file>`.

**Review rounds.** The skill of the `ticket` operation, where it takes the rounds (the built-in round hands them to it, in the words [configuration.md › What Workbench types](configuration.md#what-workbench-types) quotes), has a "Review rounds" section for a round before the hand-off and one after it, a first phase that ends at the plan's gate, and leaves the PRs' titles and bodies alone while a round of PR feedback runs. A round's feedback file says what the round covers, the comments by kind and where they are, the reviewer's own edits to keep, and the files still being reviewed, which the session leaves alone. Before the hand-off (the ticket in research, or not yet awaiting review with no hand-off written) the session revises the plan, or takes each comment as a change request, and answers each comment in the hand-off's `Review round N` section once that is written, else in its report of the round. After the hand-off it addresses every comment, verifies again in a new QA report, adds a `Review round N` section to the hand-off answering each comment, and sets the ticket awaiting-review again.

**Approvals.** Approve waits for the hand-off. An approval of everything has the session commit the work, push it and open draft PRs; one of a part, commit only what its file lists and open or update the draft PRs of that part, the ticket staying in review. pr-open means draft PRs: they stay drafts until Ready for review, on the PRs tab or the agent's card, marks one ready (`gh pr ready`), and the ticket moves to in-review once none of its open PRs is a draft. Answering the reviewers on GitHub stays yours, with the PRs tab's Reply and Resolve on each thread: a round of PR feedback has the session change the code and the hand-off, and write nothing to GitHub. In a review space (others' PRs of a ticket, a worktree each) your review comments are drafts of GitHub reviews: Submit to GitHub… posts those you pick as one review per PR, Comment, Approve or Request changes, and no round goes to an agent.

**Pull in latest main.** The choices are a word per repo, sorted, `<repo>=<strategy>[,push]`: `rebase` (each conflict fix folded into the commit being replayed), `squash` (rebase, then squash into one commit with the first one's message), `merge`, `update` (a branch with no commits of its own moved to `origin/main`, its uncommitted work kept) or `skip`; `,push` pushes once done, with `--force-with-lease --force-if-includes` after a rebase or squash. A repo not named is left alone.

**The walkthrough.** Before it moves a ticket to awaiting-review, a session may have the running Workbench write the walkthrough of its changes, so that it is ready for the review:

```sh
workbench walkthrough PROJ-123 --wait
# walkthrough of PROJ-123: writing it; waiting for it…
# walkthrough of PROJ-123: ready, 7 steps
```

It takes a ticket's key or a path in its workspace; reads the config Workbench runs on (`WORKBENCH_CONFIG`, else the default path) without writing it; signs in at its `listen` address with its password, which it never prints; and waits `--timeout` long (10 minutes by default), leaving a run still going then to go on in Workbench. It exits 0 once the walkthrough is ready or already current (without `--wait`, once it is being written), 1 when the run failed, 2 when it is refused (no ticket workspace, no changes, no Workbench answering, a password Workbench refuses) and 3 when `--wait` timed out. The built-in prompts run it as `{walkthrough}`; for a workflow that does not, Workbench writes the walkthrough itself once it sees the ticket come to await review (`auto_walkthrough`).

**Agent review.** An agent reviewing the ticket's changes, a reviewer running in its Claude session say, leaves its comments in the ticket's review as the user leaves theirs, and sends them as a round of its own, recorded, numbered, queued and delivered as the user's rounds are:

```sh
workbench review PROJ-123 --comments comments.json --submit --summary "Two problems in the export."
workbench review PROJ-123 --open                  # every author's comments not resolved, to avoid repeating them
workbench review PROJ-123 --resolve 1a2b3c4d      # its own comments alone, once their fix is verified
```

`workbench review <KEY or workspace path> [--author <name>] [--comments <file or ->] [--submit] [--summary <text> | --summary-file <path>] [--open] [--resolve <id>[,<id>...]] [--round <N> --outcome <file or ->] [--round <N> --results <file or ->] [--rereview-note <file or ->] [--rounds]` takes a ticket's key, a path in its workspace, or a path in another of Workbench's projects, and reads the config, finds Workbench and signs in as `workbench walkthrough` does. `--author` names the agent, `^[a-z][a-z0-9-]{0,31}$`, `reviewer` by default. `--comments` is a JSON array (`-` for stdin), each element what `POST /api/reviews/comments` takes but `workspace` and `author`, which the command sets: `{file, side: new|old, start, end, anchor?, hunk?, body}` on lines of a file, `{kind: "media", media: {key, name, shape, x, y, w?, h?, time?, frame?, still?}, body}` on a QA capture, `{kind: "doc", doc: {key, name, quote?, heading?}, start, end, anchor?, body}` on the plan, a brief, a QA report or the hand-off. They are posted in order; one refused deletes those posted before it and stops the run, naming its index. `--resolve` first checks that every comment it names is the author's, refusing them all otherwise. `--submit` sends the author's drafts, `POST /api/reviews/submit {workspace, verdict: "changes", author, summary}`, refused while the author has none. `--round N --outcome` keeps the Markdown of `--outcome` (`-` for stdin, not with `--comments -`) as what came of round N, `POST /api/reviews/rounds/outcome`, replacing an earlier one; the Rounds tab shows it under the round. An entry of it that leads with a comment's id as `--open` prints it (`- 1a2b3c4d Renamed the flag`) answers that comment: the rest of its line, cut at 200 characters, becomes the comment's `resolution.did` with `resolution.round` N, shown at the comment as the agent's answer; an entry with no id or another id sets nothing. `--rounds` lists the rounds, oldest first, `{n, verdict, author, submitted, summary, feedback, delivered, outcome: {text, at}}`, as a conversation started for a later round ([`fresh_rounds`](configuration.md#fresh_rounds)) reads what the rounds before it came to. `--open` lists the comments not resolved, every author's: `{id, author ("" for the user's), kind (line, media or doc), file, side, start, end, status, round, body, media, doc}` (the capture's and the document's names). It prints one JSON object, `{workspace, key, author, created: [ids], resolved: [ids], round, feedback, delivered, queued, ahead, session, conflict, status, prompt, open, outcome (the round whose outcome it kept), rounds, error, index}`, each as it applies, and exits 0 once all went through (a round queued for a claude at work included), 1 when Workbench refused a request or its input is bad, 2 when it is refused before any (no workspace, no Workbench answering, a password Workbench refuses). The file `--outcome` and `--rereview-note` take may open with a head, a block of `key: value` lines between two `---` lines: `summary:` (one line), `check:` or `ci:` (`name | pass, fail or run | summary | took`, repeated), `qa:` (`state | summary`) and `commits:` (a range, or `commit:` lines). Workbench keeps the head as data beside the text (`outcome.summary`, `outcome.commits`, `outcome.results`; the same on a review's `note`) and the rest as the Markdown; a file without a head is kept whole, and `--results` JSON stands in for the head's checks.

On the routes, `author` is optional on `POST /api/reviews/comments` (all three kinds), `…/comments/update`, `…/comments/delete` and `POST /api/reviews/submit`; none is the user. A comment keeps its author, which no update changes; the user edits, resolves, reopens and deletes any comment, an agent naming itself its own alone (403). A submit with an author must ask for changes (an approval is 400) and carries that agent's drafts and comments still open alone, never the user's drafts, open comments or edits, which wait for the user's round; the round records `author`. The user's submit, without one, carries every author's comments, and holds an approval of everything back while any round asking for changes, an agent's too, has not reached the session.

**A review space's reviewer.** Run Reviewer's session takes the same command to the review space, by its path, `workbench review <spaces_dir>/review-<key> --author reviewer --comments <file>`, each comment's `file` its PR's folder first (`api-175/pkg/x.go`), on the PR's head (`new`) or its fork (`old`); the space is no ticket's workspace, so the command finds it among Workbench's projects, the deepest holding the path, a path in a PR's folder naming the space too. Its comments are drafts for the user, never submitted by it: the user edits them and posts those picked with Submit to GitHub…, the reviewer's beside theirs, each posted resolved with its review's address ([askspaces.md › Run Reviewer](askspaces.md#run-reviewer)).

**Links.** A session that explains code may link to it in Workbench, `http://host:7878/#p=<project>&f=<path>&l=<lines>`, or tour it with `workbench tour` ([Deep links](guide/code.md#deep-links), [Walkthroughs](guide/walkthroughs.md)).

## 6. The ticket check

A ticket check, such as a Stop hook that reviews a session's work as its turn ends, may tell the board how it went through files in `tickets_dir`, which Workbench only reads:

| File | Means |
| --- | --- |
| `.state/<KEY>/started` | a check runs, for 25 minutes at most after the file's time |
| `.state/<KEY>/passed` | the last check passed, at the file's time |
| `.state/<KEY>/blocked` | a check blocked the ticket, counted while it is newer than `passed` |
| `.state/<KEY>/blocked.reason` | why, in Markdown: its first `- ` item, else its first `## ` heading, is the finding the card shows; one of the shape `path/file.go:12 [rule; more tags] what it found` shows as `file.go:12 · rule` |
| `<KEY>.paused` | the checks of the ticket are paused |

A card shows the ticket check blocked or paused, and Today's Who's waiting on me? the block. Without the files nothing shows.

## 7. Fixtures

Workbench's tests and fixtures name no real ticket, person, organization, host or repo. They use this vocabulary, and a new test should too:

| What | Neutral |
| --- | --- |
| Jira site, account, people | `example.atlassian.net`, `you@example.com`, `Jo Example`; `alice`, `bob`, `carol`, `dave`, `Alice Example` |
| Project and keys | `PROJ`, `PROJ-123` and other invented numbers (`PROJ-1001` …); `DEMO-*`, `T-*`; other projects' `OTHER-1`; no-ticket items such as `nt-export-csv` |
| Organization, product | `acme`, an invoicing and reporting app: accounts, invoices, exports, reports |
| Repos | `api`, `web`, `worker`, `lib`, `infra`, `jobs`, `search`, `media`, `gateway`; display names `InfraOps`, `GatewayAPI`; granular repos `api` and `worker` |
| Workflow | To Do → In Progress → In Review → Ready to Ship, then Released: reopen `To Do`, review `In Review`, merged `Ready to Ship`, past and staged `Released` |
| Jira fields and IDs | team `customfield_10100`, Epic Link `customfield_10200`, example `customfield_12345`; team `00000000-0000-4000-8000-000000000001`, "Platform"; account `0123456789abcdef01234567`; transition IDs 10, 20, 30 … along the walk |
| Dev env | `dev`: `dev.json`, `dev.lock`, `dev.queue`, `deploy.dev`; windows "baseline" and "deploy + test" |
| Ticket tool, skills | `tix`; `/ticket`, `/commit`, `/draft-pr`, `/pull-main`, `/board`; the ticket plugin's `ticket`, `/ticket:ticket`, `/ticket:commit`, `/ticket:draft-pr`, `/ticket:pull-main`, `/ticket:board` |
| Claude Code plugins | marketplace `acme-plugins`; `acme-observability` (MCP servers `logs` and `logs-stage`, skill `logs`) and `acme-standards` (skill `styleguide`); the team pack `ticket-acme`; the marketplace `workbench` and its plugin `ticket` |
| Paths, shell | temporary folders in tests, and in prose `~/code`, `~/code/spaces`, `~/notes/docs`, `~/bin/tix`, `~/tickets`, `~/captures`; the docs folder `ticket-docs`; `/bin/sh` |
| Commits, PRs, sessions | repeated hex (`aaaaaaaaa…`, `bbbbbbbbb…`); PRs such as `api#175` and small numbers per repo; session ids such as `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`; titles such as "Export invoices as CSV" and "Show totals on the reports page" |

## 8. Claude Code for the agents

The Agent tab's claude turns that have tools (the board's, Today's, a workspace's, a question's, a task space's) and every walkthrough's run `claude -p` through the login shell, as [configuration.md › What the agents run with](configuration.md#what-the-agents-run-with) says. Workbench counts on these behaviors of Claude Code (2.1.311 is the version they were checked on):

- **`--restricted`** reads none of the user's, a project's or local settings files: no permission rules, hooks, `enabledPlugins`, `additionalDirectories`, `model` or `env` from them, no project skills, project `.mcp.json`, user skills or user-scope MCP servers; the file tools stay in the working folder and the `--add-dir` folders. `--settings` and managed settings still apply, which is how the model settings Workbench forwards reach the turn.
- **`ENABLE_CLAUDEAI_MCP_SERVERS=false`** in the process's environment keeps the claude.ai connectors out, which `--restricted` alone may let in.
- **`CLAUDE_CODE_PLUGIN_DIRS`**, in the process's environment or in the `env` of settings that apply, `--settings`' included, loads the plugins of the folders it names as `--plugin-dir` does, and `CLAUDE_CODE_PROCESS_WRAPPER` starts Claude Code's background processes under a launcher. Claude Code keeps both, and `CLAUDE_CODE_PLUGIN_DIR_WATCH`, out of the personal settings it restricts; Workbench forwards none of them.
- **`--tools`** limits the built-in tools only: every tool of a loaded MCP server is there whatever it says, so the allow rules under `--permission-mode dontAsk` decide which run. **`--strict-mcp-config`** drops every MCP server, a plugin's too, so a turn whose plugins bring servers runs without it.
- **`--plugin-dir <folder>`** loads a plugin for the turn alone, its skills invoked as `<plugin>:<skill>` and its MCP servers' tools named `mcp__plugin_<plugin>_<server>__<tool>`, signed in as the user. A skill that reads its own `references/` needs the plugin's folder as an `--add-dir` too.
- **Skills.** `Skill(<plugin>:<skill>)` allow rules decide which skills may be invoked; any other is refused. Under `dontAsk`, a skill's `allowed-tools` lets its tools run with no allow rule (`Bash` lets any command run), and a `--disallowedTools` rule still beats it: hence the skill filter of `agent_plugins`.
- **`<claude_config_dir>/plugins/installed_plugins.json`** is `{"version": 2, "plugins": {"<name>@<marketplace>": [{"scope": "user", "installPath": "<folder>", "version": "…", "lastUpdated": "<ISO 8601 time>"}]}}`, older versions kept in the cache beside the install; an install or an update rewrites it. Workbench reads it for `agent_plugins` and for the ticket plugin's `bin/ticket`, the user-scope install updated last. A plugin's manifest is `<folder>/.claude-plugin/plugin.json` (it may be a link to a file of the plugin): `name`, and optionally `skills` (a path or a list of them, besides `skills/`), `mcpServers` (the servers, or the path of a file holding `{"mcpServers": {…}}`, besides `.mcp.json`), `hooks` (or `hooks/hooks.json`), `monitors` (or `monitors/monitors.json`: scripts Claude Code arms at a session's start, outside its rules, as it runs hooks), `commands` (a path or a list of them, files or folders, in place of `commands/`, or an object of commands by name, each with its `source` or `content` and its `allowedTools`) and `agents`.
- **Skills' and commands' markdown.** Claude Code splits a frontmatter off as `/^---\s*\n([\s\S]*?)---\s*\n?/` after dropping a byte-order mark: JavaScript's `\s` takes a no-break space, a vertical tab or a lone CR as white space, and the frontmatter ends at the first `---` after its opening, wherever it stands. It runs a `` !` `` and a ```` ```! ```` block of a skill or a command as shell commands as it loads, adding Bash for them, under the skill's `allowed-tools`. It lists a plugin's commands before its skills and invokes the first of a name, so a command named as a skill (`commands/<name>.md`, `commands/<name>/SKILL.md`, a manifest's command of that name) runs in the skill's place.
- **Commands Claude Code runs unasked.** Once `Bash` is among a turn's tools, it allows commands it takes for reads with no allow rule, `git log`, `git show`, `git diff` and many of gh's (`gh pr view`, `gh search code`) among them, and under `acceptEdits` it allows `rm`, `rmdir`, `mv`, `cp`, `sed`, `mkdir` and `touch` in the working folders, and edits and writes in every `--add-dir` folder; a `--disallowedTools` rule beats each.
- A plugin's MCP server that cannot be reached does not hold a turn up: it stays pending.
- **A plugin's `bin/`** is on the Bash tool's PATH while the plugin is enabled, which is how the ticket plugin's skills run `ticket` and `ticket-check` by name; outside Claude Code it is on no PATH.
