# Your setup: in depth

Every detail of what the [Your setup guide](../setup.md) shows step by step.

How Workbench fits your workflow: the profile that describes your team, the ticket tool that keeps your ledger, the skills your ticket sessions work with, the settings, and the token Jira writes need.

## Your setup: the profile

Workbench keeps two files in `~/.config/workbench/`:

- **`config.json`**, the machine and the state: where Workbench listens, its password, your projects, and this machine's paths (your clones, the workspaces, the ticket ledger, your shell, your ticket tool). Workbench creates it on its first start and writes its state back as it changes, key by key.
- **`profile/profile.json`**, your workflow: your Jira workflow's statuses and fields, the dev environment your tickets share, what a ticket's Claude session is asked to do at each step, the repos that keep small commits, the words of the PR announcement. Workbench never writes it, so it can live in a repo of your own.

A setting may sit in either file, except the server's and the state's keys (`listen`, `public_url`, `password`, `secret`, `projects`, `discover`, `hidden`, `hosts`, `allow_remote_terminals`, `tmux_socket`, `max_gopls`, `day_start`, `profile_dir`), which belong in `config.json` alone: in `profile.json` they stop the start. Where both files set a key, `config.json` wins, key by key at the top level; a block such as `operations`, `dev_env` or `jira_workflow` is replaced whole, never merged. To start from the example profile, that of a fictional team (Jira project `PROJ`, repos `api`, `web` and `worker`, a dev environment `dev`, a ticket tool `tix`):

```sh
cp -r examples/profile ~/.config/workbench/profile
# edit ~/.config/workbench/profile/profile.json for your team, and merge the keys of
# examples/profile/config-additions.json, changed to your paths, into ~/.config/workbench/config.json
~/.local/bin/workbench -check-config   # ok, or each problem with its file and key
make restart                           # in the checkout: rebuilds and restarts the service
```

Run by hand from `make build`, stop `./workbench` and start it again instead.

Its `operations` name the [ticket plugin](../../ticket-plugin.md)'s skills (`/ticket:ticket`, `/ticket:commit`, `/ticket:draft-pr`, `/ticket:pull-main`, `/ticket:board`): keep them with the plugin installed ([Install the ticket plugin](#install-the-ticket-plugin)). Without it, delete `operations`, or an entry of it, and Workbench types its built-in prompts instead, which need no skill. `prompts/` holds a template for each operation, `pull-main.md` among them: use one only once you have read it against its operation under [The skills](#the-skills).

Then wire in your own tools:

- **Your tracker**: Jira, through the `twg` CLI on your login PATH (or `twg_cli`). `jira_workflow` names your statuses (where a start, a move into review and a merge take an issue, and the way forward between them), `jira_fields` your site's Team and Epic Link fields, and `jira_rest` the token a start moves issues onto their board with ([Jira writes](#jira-writes)). Without twg the Jira features stay off.
- **Your ticket tool**: the [ticket plugin](../../ticket-plugin.md)'s `ticket`, which Workbench finds while `ticket_cli` is left out, or `ticket_cli`, a program of your own that keeps the ledger of your tickets in `tickets_dir` and takes the commands [docs/contracts.md](../../contracts.md) lists (`board --refresh`, `start`, `set`, `repo`, `space`, `clean`, `archive`, and the lock's). Without one the Board shows your sessions and Jira's To Do lane, and ticket sessions still run, keeping no ledger: the session waits in its terminal for your approval, and the features that need the ledger are off.
- **Your skills or prompts**: `operations` says how a ticket's Claude session is asked to start the work, act on an approval, address a review round or PR feedback, and pull in the latest main: a skill such as the ticket plugin's `/ticket:ticket`, a prompt of your own (inline, or a file such as `@prompts/pull-main.md`), or nothing, for Workbench's built-in prompt, which does the job with git, gh and your ticket tool alone. `workbench -print-prompt ticket` prints what Workbench would type with your settings.
- **A dev environment's lock**: `dev_env` names the one environment your tickets deploy to in turn, and the commands their sessions take its lock with; the Queue view follows the lock.
- **The PR announcement**: `pr_announce` words the PRs tab's Copy PR list, which copies a ticket's PRs in the order they merge in, to post them in a chat.
- **Slack**: `slack` names the tools of your Claude Code that read a Slack message and add a reaction to it, which turns on the review board's Add Slack PRs: a message announcing PRs, by its link, becomes a card, and gets 👀 as it does and 📝 once a review of one of its PRs comments.

[docs/configuration.md](../../configuration.md) has every key with its default and what it does, which features each turns on, the operations and their built-in prompts; [docs/contracts.md](../../contracts.md) what Workbench expects of the ticket tool, the ledger, the lock and a ticket's documents; [examples/profile/README.md](../../../examples/profile/README.md) the example.

## Your workflow: the ticket tool and the skills

Two pieces run the ticket workflow: a **ticket tool**, a program that keeps the ledger of your tickets, and, optionally, **skills**, the Claude Code slash commands a ticket's session is asked to run at each step. The [ticket plugin](../../ticket-plugin.md), in this repository's [`plugin/`](../../../plugin/README.md), is both: install it, or write your own. This section says how to install the plugin, then what each piece must do, in enough detail for you, or an agent, to write them. [docs/contracts.md](../../contracts.md) is the full contract.

| You want | You need |
| --- | --- |
| The editor, review of a branch, terminals, the agents, walkthroughs | nothing more than [Requirements](install.md#requirements) |
| Ask spaces (a PR's, or the latest main's) and Ask a Question on them | `clones_dir`, holding a clone of each repo, its `origin` the GitHub repo |
| Jira's To Do lane, issue details, Jira following your tickets | `twg`, and `jira_workflow` in the profile; `jira_rest` for a start to move an issue onto its board |
| Ticket sessions: a Claude session per ticket, typed its prompt, its review rounds and PR feedback | Claude Code and tmux. Without a ticket tool there is no ledger: the session works in worktrees it makes itself, and you approve in its terminal |
| The Board's ticket lanes, workspaces made by Create Workspace, Approve's commit and draft PRs, Pull in latest main, no-ticket items, Clean Up | the ticket plugin, whose config gives the folders; or a ticket tool of your own (`ticket_cli`), and `tickets_dir`, `spaces_dir` and `clones_dir` |
| Ticket sessions that work your team's way (its tests, its QA environment, its commit style) | the ticket plugin's skills with your team's pack, or a skill or a prompt per operation of your own; without one, Workbench's built-in prompt does the job with git, gh, twg and the ticket tool |
| The Queue of a shared dev environment | the ticket tool's lock commands, and `dev_env` |

### Install the ticket plugin

```sh
claude plugin marketplace add https://github.com/svadlamudi/workbench
claude plugin install ticket@workbench
```

Then, in a Claude Code session, `/ticket:setup` writes the plugin's own config (`~/.config/ticket/config.json`: your branch prefix, your clones' folder, your team pack, Workbench's address), checks git, jq, gh, twg, wtg and Workbench and says what each one missing turns off, installs `~/.local/bin/ticket` for your terminal, and prints the settings that point Workbench at the plugin:

- **The tool.** Leave `ticket_cli` out of both files: Workbench runs the `bin/ticket` of the plugin's install, which it finds in `<claude_config_dir>/plugins/installed_plugins.json` each time, as every update installs in a folder of its own ([configuration.md › `ticket_cli`](../../configuration.md#ticket_cli)). `-check-config` names it, and `-print-config` gives it the source `plugin`.
- **The folders.** Leave them out too. The tool keeps its own settings, and Workbench takes from them what its files leave unset: `tickets_dir` its `tickets_dir`, `spaces_dir` its `spaces_dir`, `clones_dir` its `src_dir`, `docs_dir` its `docs_dir`, `ticket_cwd` its `session_dir`, `space_docs_folder` its `space.docs`, `space_local_files` its `space.local_files`, `granular_repos` the repos it marks `granular`, and `dev_env`'s name its `dev_env.name` ([configuration.md › From the ticket plugin](../../configuration.md#from-the-ticket-plugin)). A value you set wins. `-check-config` lists what it took.
- **The skills.** `operations`: `{"ticket": "/ticket:ticket", "approve": ["/ticket:commit", "/ticket:draft-pr"], "pull_main": "/ticket:pull-main", "board": "/ticket:board"}`. Leave `review_round` and `pr_feedback` out: the built-in rounds hand their protocol to `/ticket:ticket`'s Review rounds.

A team pack, a plugin of your team's own, adds its repos and their checks, its QA environment, the skills of its reviewer and QA, and the text its sessions read; without one the plugin runs on its defaults and built-in steps ([docs/ticket-plugin.md](../../ticket-plugin.md) has every key, the team packs and the fallbacks).

The rest of this section is for writing your own tool or skills instead.

### The ticket tool

`ticket_cli` names the program, in any language. Workbench reads the ledger's files itself and changes them only by running the tool's commands. The tool must:

- **Keep its own settings.** Workbench passes it no folder: it runs `<ticket_cli> <command> <args…>` through the login shell, from the home folder, with stdin empty. The tool's settings must name the same folders as Workbench's `tickets_dir`, `spaces_dir`, `clones_dir` and `docs_dir`.
- **Keep the ledger** in `tickets_dir`: a `<KEY>.json` per ticket (its fields are in [contracts.md › A ticket](../../contracts.md#a-ticket)), `sessions/<session id>` holding the key that a Claude session works on, and `archive/` for archived tickets. Write a ticket's file whole (a temporary file renamed over it) where you can: Workbench copes with one rewritten in place, keeping its last good read of a file caught half written, but the dev env's lock and queue files must be replaced whole. The tool must cope with Workbench and the ticket sessions running it at the same time.
- **Answer like a CLI.** Exit 0 on success. On failure, exit non-zero with the reason on the first line, which Workbench shows in a toast. Finish within 3 minutes.
- **Take a Jira key (`PROJ-123`) or a no-ticket item's key (`nt-export-csv`)** wherever a command takes `KEY`.

The commands, in the order worth writing them:

| Command | What it must do |
| --- | --- |
| `start KEY [--title T] [--jira REF] [--session ID]` | Create the ticket's entry in status `research`, or leave an existing one alone (it is idempotent), and register the Claude session `ID` to it (`sessions/<ID>`). |
| `set KEY status S` | Set one of the ten statuses: `todo`, `research`, `implementing`, `verifying`, `awaiting-review`, `pr-open`, `in-review`, `merged`, `done`, `parked`. Bump `updated`, and set `completed` on `done`. |
| `set KEY next TEXT`, `set KEY review partial` | Set the ticket's next step (`""` clears it), and mark draft PRs that cover only part of the work. |
| `space KEY REPO… [--base REF]` | Make `<spaces_dir>/<KEY>` with a git worktree of each repo's clone in `clones_dir`, on a new branch for the ticket from a fresh `origin/main` (or `REF`), and record each repo's `branch` and `worktree`. Run again, it adds repos. |
| `repo KEY REPO [--branch B] [--pr URL] [--commit SHA]` | Record a repo's branch, PR or commit. |
| `board`, `board --json`, `ls` | Print the tickets, changing nothing. List these in `ticket_reads` so that the Dashboard's agent may run them. |
| `board --refresh` | For each ticket: read its PRs' state and CI with `gh` and its issue with `twg` (into `jira_sync`), then move a ticket whose PRs all merged to `merged`, and one in `pr-open` whose PRs are all out of draft to `in-review`. It leaves a ticket with `review: partial` as it is. Warnings go to stderr, a line each. |
| `clean KEY [--reset] [--dry-run] [--force]` | Remove a finished ticket's workspace, worktrees and local branches, its docs folder with them, and its session registrations (`sessions/<id>` naming it), never the main clones. A clean of a finished no-ticket item deletes its brief too, and one of a ticket parked in the dev env's queue its parked place. Refuse to lose work (uncommitted or unpushed changes): a dry run prints what it would do, then the line `but is blocked by:` and a reason per line. `--force` saves what blocks it under `.backups/`, then goes ahead. `--reset` is for a ticket going back to To Do: it also deletes its unmerged branches (never on origin), releases its dev env lock, and moves a no-ticket item's brief found in the docs folder back to `docs_dir`. |
| `archive KEY` | Move the ticket's file into `archive/`. |
| `lock`, `unlock`, `queue …`, `lock revoke …` | Only with `dev_env`: the shared dev env's lock and its queue, as [contracts.md › The dev env's lock](../../contracts.md#3-the-dev-envs-lock) says. |

To check it, use a key nothing else uses, such as `PROJ-9999`, and a repo of `clones_dir`, `api` here:

1. Set `ticket_cli` and `tickets_dir`, run `~/.local/bin/workbench -check-config` and restart Workbench.
2. `<ticket_cli> start PROJ-9999 --title "Try the board" --session test-session`: the ticket shows in the Board's Research lane, and `<tickets_dir>/sessions/test-session` holds `PROJ-9999`.
3. `<ticket_cli> space PROJ-9999 api`: `<spaces_dir>/PROJ-9999/api` is a worktree on a new branch, and the ticket's file records its `branch` and `worktree`.
4. `<ticket_cli> set PROJ-9999 status implementing`: the card moves to Implementing. Press Refresh: `board --refresh` runs without an error.
5. `<ticket_cli> set PROJ-9999 status done`, `<ticket_cli> clean PROJ-9999 --dry-run`, then `<ticket_cli> clean PROJ-9999` and `<ticket_cli> archive PROJ-9999`: the workspace, the branch and `sessions/test-session` are gone, the main clone untouched, and the card leaves the Board.

`features.ticketTool` in `/api/profile` only says there is a ticket tool, `ticket_cli` or the plugin's, not that it works: these steps do.

### The skills

Each entry of the profile's `operations` is a skill (`"/ticket"`, or a plugin's, such as `"/ticket:ticket"`), a prompt template (inline, or `"@prompts/<name>.md"`), or left out, and then Workbench types its built-in prompt. **No skill is required.** Write one where your team works differently from the built-in prompt.

To write one, start from Workbench's built-in prompt. `~/.local/bin/workbench -print-prompt <operation>` prints what Workbench would type with your settings: the built-in prompt only while `operations` leaves that operation out, and with `ticket` set to a skill, `review_round` and `pr_feedback` hand their rounds to that skill. So print it before you add the operation to `operations`, or take the entry out while you print it. A skill that does at least what that prompt asks, your team's way, works with Workbench. Every skill:

- **Runs in the ticket's Claude session**, a claude in one of Workbench's tmux terminals, with your own Claude Code settings. Install it where that claude finds it: `~/.claude/skills/<name>/SKILL.md`, or a plugin.
- **Runs the ticket tool by its full path**, as the sessions may not have it on their PATH.
- **Keeps the ticket's documents** in `<spaces_dir>/<KEY>/<space_docs_folder>/` (`ticket-docs` by default), named as [contracts.md › Ticket docs](../../contracts.md#4-ticket-docs-and-captures) says: the plan `<KEY>-<topic>-plan.md`, a QA report per run `<KEY>-qa-<N>.md`, the hand-off `<KEY>-review.md`, and the screenshots in `qa/` as `<key>_before_<state>.png` and `<key>_after_<state>.png`. The Plan, Artifacts and Ticket tabs read them by these names.
- **Leaves to Workbench the statuses that follow its own messages**: `pr-open` after an approval of everything, `implementing` after a review round, and `in-review` after Ready for review.
- **Never commits** the docs folder or the files of `space_local_files`.

#### `ticket`: do the ticket's work, up to review

- **Typed as** the session's first message: `/ticket PROJ-123` (or `/ticket nt-export-csv`). A blank line and `Review effort: light|medium|high|max` may follow, then a blank line and the user's extra instructions.
- **Must:**
  1. Read the issue (`twg jira workitem get KEY --full -o json`), or a no-ticket item's brief, `<docs_dir>/<key>-brief.md`, which holds its acceptance criteria. Never edit the brief.
  2. Register: `<ticket_cli> start KEY --title "<summary>" --session <its session id>`. A prompt template gets the id as `{session_id}`; a skill can find it in Claude Code's registry, `~/.claude/sessions/<pid>.json` (`sessionId`), for the claude process that runs it.
  3. Research, then write the plan with acceptance criteria `R-01`, `R-02`… Unless the change is trivial, run `set KEY next "gate: <the open questions>"`, ask for approval with AskUserQuestion, build nothing before the answer, then run `set KEY next ""`. An answer `Read review round N first: <file>` hands over a round to address first.
  4. Run `space KEY <repo>…`, then `set KEY status implementing`: write a failing test first, then the change, then run each repo's build, linters and tests.
  5. Run `set KEY status verifying`, then verify every criterion on a running build. Save before and after screenshots and write a QA report per run: the title `# KEY QA <N>`, a plain `Verdict: PASS|FAIL|UNVERIFIED` line, and a `## Criteria` table with `ID` and `Verdict` columns. With `dev_env`, deploy only while holding the lock.
  6. Write the hand-off, run `workbench walkthrough KEY --wait`, then `set KEY status awaiting-review`, and stop.
- **Must not:** commit, push, open PRs or write to Jira or GitHub before an approval.
- **Review rounds:** the built-in `review_round` and `pr_feedback` hand their rounds to this skill (in the words [configuration.md › What Workbench types](../../configuration.md#what-workbench-types) quotes), so give it a "Review rounds" section. A round before the hand-off revises the plan while there's no code yet, or takes each comment as a change request, then answers each comment in the hand-off's `Review round N` section if the hand-off is written by then, else in its report of the round, keeping the status. A round after it addresses every comment, writes a new QA report, adds a `Review round N` section to the hand-off answering each comment, runs `workbench walkthrough KEY --wait` again, and sets `awaiting-review` again. Either way it builds on the reviewer's own edits, never reverting them, and commits nothing.
- **With `fresh_rounds`**, a round starts a new conversation on this skill, so it must pick a ticket up from its docs, its worktrees and the ledger (`workbench review KEY --rounds` lists the rounds before).

#### `approve`: commit and open draft PRs

- **Typed as** one message naming 1 to 4 skills in order, such as `/commit` then `/draft-pr`: `PROJ-123 has been reviewed and approved. Run /commit PROJ-123, then /draft-pr PROJ-123.` With an approval file: `… round 3: read <path>, then run …`. A partial approval says `approved in part, round 3 (covers api)`.
- **The commit skill must:** commit each worktree with changes, in small commits in `granular_repos` and one per repo elsewhere, the key first in the message. Do what the approval file says: commit only its `## Files` for a partial approval, and amend or add a follow-up commit where it says so. Record each commit with `repo KEY <repo> --commit <sha>`.
- **The PR skill must:** push (`git push -u origin HEAD`, with `--force-with-lease --force-if-includes` where it amended; never to main, never forced otherwise, stopping at a refused push), open a **draft** PR with `gh pr create --draft` for each repo that has none, its body from the hand-off, and for a repo that has one update its body (`gh pr edit --body-file`) when the change no longer matches it. Record each with `repo KEY <repo> --pr <url>`. Add an `Approval round N` section to the hand-off when there is an approval file.
- **Must not:** set the status (Workbench sets `pr-open`), or mark a PR ready for review (that's yours, from the PRs tab).

#### `review_round`: address your review comments

- **Typed as** `/S PROJ-123 <feedback file>`. The file, `<KEY>-feedback-<N>.md`, says what the round covers, the comments by kind (plan, code, captures, reports), the reviewer's own edits to keep, and the files still under review.
- **Must:** address every comment and build on the reviewer's edits. Revise a commented plan in place, with a line per change under `## Revisions`. Leave the files still under review alone. Then act as the `ticket` skill's Review rounds say: before the hand-off, keep the status and answer each comment in the hand-off if it's written, else in the report of the round; after it, verify again in a new QA report, add `Review round N` to the hand-off, run `workbench walkthrough KEY --wait` again, and set `awaiting-review`.
- **Must not:** commit or push, or revert the reviewer's own edits.

#### `pr_feedback`: address the comments the PRs got on GitHub

- **Typed as** `/S PROJ-123 <feedback file>`: the round's file quotes the reviewers' comments, a section per PR.
- **Must:** change the code where a comment asks, verify, add `Review round N` to the hand-off answering each comment, run the walkthrough again, and set `awaiting-review`.
- **Must not:** commit or push (that waits for an approval), or write anything to GitHub: no reply, review, resolve, reaction, label, or edit of a PR's title or body. Answering reviewers stays yours.

#### `pull_main`: bring the branches up to date

- **Typed as** `/S PROJ-123 <choices>`, the choices a word per repo, sorted: `api=rebase,push web=merge worker=skip`. The strategies are `rebase`, `squash` (a rebase into one commit), `merge`, `update` (fast-forward a branch with no commits of its own) and `skip`. `,push` pushes once done.
- **Must:** check each named worktree is on the ticket's branch with nothing in progress, then `git fetch origin main`, stash the uncommitted work (never `space_local_files` or the docs), and apply the strategy. Resolve conflicts by what both sides meant, reading the plan and the hand-off, or put the repo back and say what decision it needs. Bring the stash back at the end, still uncommitted. Run the repo's quick checks (its build, and the tests of the packages the branch changes) before any push, and push only where `,push` asks (`--force-with-lease --force-if-includes` after a rebase or squash; never a new branch on origin). Record the head of each repo it rebased, squashed or merged with `repo KEY <repo> --commit <sha>` (not one it updated), and, once the hand-off is written, add a dated entry under `Main pulled in` at its end.
- **Must not:** touch a repo the choices don't name.

#### `review_prs`: review someone else's pull requests

- **Typed as** `/S <PR link> <PR link>…`, then a blank line and the drafts note, in a review space's own Claude session ([askspaces.md › Run Reviewer](../../askspaces.md#run-reviewer)).
- **Must:** learn what the change should do from the Jira issue and each PR's description and discussion (`gh pr view <link> --comments`), and read each diff and the code around it. Report the findings, most severe first, each as `<folder>/<file>:<line>`, then a verdict per PR. Leave them as draft comments with `workbench review <space> --author reviewer --comments <file>`, as the drafts note says.
- **Must not:** change a file of the space, or write to GitHub or Jira. You post the drafts you pick.

#### `board`: print the board

- **Never typed.** The agents name it as the command that prints the board, so it is a skill or nothing. It should print the ledger's tickets by status with their PRs and next steps, as `<ticket_cli> board` does.

### Optional: a ticket check

A ticket check, such as a Claude Code Stop hook that reviews a session's work as its turn ends, can show on the ticket's card through files in `<tickets_dir>/.state/<KEY>/`: `started`, `passed`, `blocked` and `blocked.reason` ([contracts.md › The ticket check](../../contracts.md#6-the-ticket-check)). Without them nothing shows.

## Configuration

The config file is `~/.config/workbench/config.json`. It is created on first start; restart the service after editing it or the profile.

```json
{
  "listen": "127.0.0.1:7878",
  "password": "generated-on-first-start",
  "secret": "generated-on-first-start",
  "projects": [
    { "id": "myproject", "name": "myproject", "path": "/home/me/code/myproject" }
  ],
  "discover": ["~/code/*", "~/work"],
  "hidden": []
}
```

| Key | Meaning |
| --- | --- |
| `public_url` | Base URL used in links printed by `workbench tour`, for example `http://devbox:7878`. Defaults to the hostname plus the listen port. |
| `listen` | Address to listen on. The default only accepts local connections. To reach it from another machine, prefer an SSH tunnel (see [Security](../security.md)); to listen on `0.0.0.0:7878` instead, also list the name or address you will type in `hosts`, and set `allow_remote_terminals` if you want terminals, editing, the ticket features and the agents, which it otherwise turns off. |
| `password` | Login password. Changing it logs out all sessions. |
| `secret` | HMAC key for the session cookie. Don't share it. |
| `projects` | Projects added by hand, through the UI or this file. |
| `discover` | Globs. Every matching directory becomes a project; this is checked every 10s. Ticket workspaces in `spaces_dir` are discovered too, whatever the globs say. |
| `hidden` | Discovered directories you removed from the project list. |
| `hosts` | More names the server answers to, besides `127.0.0.1`, `localhost` and `[::1]` on the listen port and the `public_url` host. A name without a port means the listen port, for example `devbox`. |
| `max_gopls` | How many gopls processes run at once (default 3). |
| `allow_remote_terminals` | Allow terminals when `listen` is not a loopback address. Off by default: a terminal turns the password into shell access. |
| `tmux_socket` | The terminals' tmux `-L` socket name (default `workbench`, or the old one while a server still answers there: see [Renamed from codebrowse](install.md#renamed-from-codebrowse)). |
| `day_start` | When a day starts, local time, `HH:MM` from `00:00` to `11:59` (default `08:00`); Today's settings change it. |
| `profile_dir` | The profile's folder, by default `profile` beside this file: see [Your setup: the profile](#your-setup-the-profile). |

These keys of the server and the state go in `config.json` alone. The settings of the folders and the ticket tool (`login_shell`, `clones_dir`, `spaces_dir`, `ticket_cwd`, `tickets_dir`, `docs_dir`, `artifact_dirs`, `ticket_cli`, `ticket_reads`, `refresh_every`), of Jira (`twg_cli`, `jira_todo_jql`, `jira_workflow`, `jira_fields`, `jira_team`, `jira_rest`), of the ticket sessions and their workspaces (`operations`, `dev_env`, `granular_repos`, `space_docs_folder`, `space_local_files`, `brief_ref`), of the agents (their Claude Code plugins, `agent_plugins`, and `claude_config_dir`), of Remote Control, which keeps `claude remote-control` running for claude.ai/code and the Claude app (`remote_control`), the walkthroughs and Today's tidying of tasks (`task_model`), and of the wording are in [docs/configuration.md](../../configuration.md), with `workbench -check-config`, which checks the config and the profile without starting, and `workbench -print-config`, which prints every setting in effect and where it comes from.

Resource use:
- **Indexing:** a project is not indexed until you first open it, and stops re-indexing after 30 minutes without use.
- **gopls:**
  - At most 3 gopls processes run at once (`max_gopls`), each capped with `GOMEMLIMIT=2GiB`.
  - An idle gopls process exits after 45 minutes.
  - A large `go.work` can use 1-2 GB.

### Jira writes

Move to In Progress writes to Jira before a ticket's session starts: it assigns the issue, sets its team, moves it onto its board and moves it to the start status. Assign to me writes too, without starting anything: it assigns the issue to you, taking it over from its assignee once you agree, and sets its team when it has none. Moving a ticket to the merged lane writes too: it moves the issue to the merged status (`jira_workflow.merged_status`), a transition at a time, and so does a refresh for the merged tickets Jira lags behind, and Move Jira to the merged status; moving one to the review lane, or Ready for review on its last draft PR, moves the issue to the review status the same way, and so does a refresh for the tickets it moves into review. twg makes all of that but the move onto the board: since twg 1.3.8, which dropped `twg api`, no twg command moves an issue onto a board. **Moving an issue onto a board needs `jira_rest` since twg 1.3.8**: with it set, Workbench makes that move itself, over Jira's REST API, signed in with a classic Atlassian API token that the macOS Keychain holds, or that a command of yours prints; the board lookup (`twg jira board query`), the backlog check (`twg jira board backlog query`), the assignment and the transition stay on twg. Without it, a start whose issue is in its board's backlog stops at the board step, the issue assigned to you already, and its error says to set `jira_rest` up; once it is, Start Session takes up where it stopped. Setting it up with the Keychain takes three steps, on the Mac Workbench runs on:

1. Create the token at [id.atlassian.com › Security › API tokens](https://id.atlassian.com/manage-profile/security/api-tokens), signed in as the account you use Jira with: **Create API token** (a classic one, not **Create API token with scopes**), a name such as `workbench` and an expiry date, then copy it.
2. Store it in your login keychain as the item `workbench-jira` of that account's email, from the clipboard, which keeps it out of your shell history, then empty the clipboard. Don't paste it at `security`'s own prompt (`-w` with nothing after it): that prompt keeps 128 characters, and a classic token is longer.

   ```sh
   security add-generic-password -U -a you@example.com -s workbench-jira -w "$(pbpaste)"
   pbcopy < /dev/null
   ```

   `-U` replaces the item: once that token expires or is revoked, store the new one the same way.
3. Add `jira_rest` to the config, with your Jira site's host name, the same email and the item's service name, and restart Workbench:

   ```json
   "jira_rest": {"site": "example.atlassian.net", "email": "you@example.com", "keychain": "workbench-jira"}
   ```

Workbench reads the token only when a start moves an issue onto its board, with `/usr/bin/security find-generic-password -s workbench-jira -a you@example.com -w` (no shell, 5 s at most; an item made as above lets `security` read it without asking), and keeps it in memory 10 minutes at most. It sends it to `site` alone, over HTTPS, as Basic auth with the email (`POST https://<site>/rest/agile/1.0/board/<id>/issue`, redirects not followed), and never logs it or puts it in an answer or an error. A missing item, or a token Jira refuses (401), fails the step with `the Jira API token in Keychain item workbench-jira is missing or no longer valid: …` (saying so when the token is 128 characters long, as `security`'s prompt cuts one); store a new token (step 2) and start again, which reads the item again. A 403 is Jira refusing the token's account, not the token: the step fails with `jira_rest's account you@example.com may not move issues onto this board, which takes Jira's Schedule Issues permission in its project: …` and Jira's message, the token is kept, and a new token cannot help; that account needs the permission.

Elsewhere, or to keep the token in a password manager, set `token_command` in place of `keychain`: an argv Workbench runs without a shell, in the environment of the programs it runs, with `{site}` and `{email}` filled into each element and `~` expanded in the first, whose output, trimmed, is the token. A program named without a slash is looked for on that environment's PATH: `~/.local/bin`, then the PATH Workbench started with, then `~/go/bin` (not your login shell's, which is never read for it); give its full path otherwise. It gets 5 seconds, a process group of its own that goes whole at the deadline, children and all, and its token is kept as the Keychain's is. A program that ran and failed, or printed nothing, fails the step with `the Jira API token that jira_rest.token_command prints is missing or no longer valid: …` and what it printed on its standard error, never the token; one that could not be run, with `could not read the Jira API token that jira_rest.token_command prints: …` and why:

```json
"jira_rest": {"site": "example.atlassian.net", "email": "you@example.com", "token_command": ["~/bin/jira-token", "{site}", "{email}"]}
```

The Agent tab's Jira cards write too, each only when you press its Apply (see **Jira and GitHub from the agent**), all through twg with its own credentials, none needing `jira_rest`: `twg jira workitem create --space=… --type=… --summary=… --yes -o json`, `update --id=…`, a transition Jira offers from where the issue is (listed, then made by its id, as the board's moves are, rather than `update --status`, which would pick between a status and a transition named alike itself), `comment create` and `link workitem`, each value joined to its option, as twg takes its own options (`-o`, `-p`, `-s`, `-u` and the rest) wherever they stand, so that a summary such as `-o json is broken` stays the summary. A card names the people, teams and custom fields it sets by what twg reads of them (`twg user get`, `twg teams get`, `field create-metadata`), kept an hour. twg 1.3.8's create takes `--yes` ("Confirm destructive action") and its help says nowhere when it asks; Workbench runs twg with no terminal, where a confirmation could only fail, so your Apply is that confirmation.
