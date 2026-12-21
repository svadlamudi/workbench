# Your setup

Wire Workbench into how your team works: a profile for your workflow, the ticket plugin or a ticket tool of your own that keeps your ledger, optionally skills for your sessions, and the token Jira writes need. [In depth](in-depth/setup.md) has every detail.

| You want | You need |
| --- | --- |
| The editor, review of a branch, terminals, the agents, walkthroughs | nothing more than [Requirements](install.md#requirements) |
| Ask spaces (a PR's, or the latest main's) and Ask a Question on them | `clones_dir`, holding a clone of each repo, its `origin` the GitHub repo |
| Jira's To Do lane, issue details, Jira following your tickets | `twg`, and `jira_workflow` in the profile; `jira_rest` for a start to move an issue onto its board |
| Ticket sessions: a Claude session per ticket, typed its prompt, its review rounds and PR feedback | Claude Code and tmux. Without a ticket tool there is no ledger: the session works in worktrees it makes itself, and you approve in its terminal |
| The Board's ticket lanes, workspaces made by Create Workspace, Approve's commit and draft PRs, Pull in latest main, no-ticket items, Clean Up | the [ticket plugin](../ticket-plugin.md), whose config gives the folders; or a ticket tool of your own (`ticket_cli`), and `tickets_dir`, `spaces_dir` and `clones_dir` |
| Ticket sessions that work your team's way (its tests, its QA environment, its commit style) | the ticket plugin's skills with your team's pack, or a skill or a prompt per operation of your own; without one, Workbench's built-in prompt does the job with git, gh, twg and the ticket tool |
| The Queue of a shared dev environment | the ticket tool's lock commands, and `dev_env` |

## Your setup: the profile

Workbench keeps two files in `~/.config/workbench/`: **`config.json`**, this machine's settings and state, which it creates and writes; and **`profile/profile.json`**, your team's workflow, which it never writes, so it can live in a repo your team shares.

1. Copy the example profile in:

   ```sh
   cp -r examples/profile ~/.config/workbench/profile
   ```

2. Edit `profile/profile.json` for your team: your Jira statuses and fields (`jira_workflow`, `jira_fields`), your dev environment (`dev_env`), the repos that keep small commits (`granular_repos`), and the PR announcement (`pr_announce`).
3. Its `operations` name the [ticket plugin](../ticket-plugin.md)'s skills: keep them with the plugin installed ([Install the ticket plugin](#install-the-ticket-plugin)). Without it, delete `operations`, or the entries of skills you don't have: Workbench then types its built-in prompts, which need no skill.
4. Merge the keys of `examples/profile/config-additions.json` into `config.json`, changed to your paths: your clones (`clones_dir`), the workspaces (`spaces_dir`), the ledger (`tickets_dir`), your docs (`docs_dir`) and your ticket tool (`ticket_cli`). With the ticket plugin, leave all five out: Workbench runs its tool and takes the folders from its config.
5. Check it: `~/.local/bin/workbench -check-config` prints ok, or each problem with its file and key.
6. Restart: `make restart` in the checkout.

## Your workflow: the ticket tool and the skills

Two pieces run the ticket workflow: a **ticket tool**, a program that keeps the ledger of your tickets, and, optionally, **skills**, the Claude Code slash commands a ticket's session runs at each step. The [ticket plugin](../ticket-plugin.md), in this repository's [`plugin/`](../../plugin/README.md), is both. Install it, or write your own.

### Install the ticket plugin

1. Install it in Claude Code:

   ```sh
   claude plugin marketplace add https://github.com/svadlamudi/workbench
   claude plugin install ticket@workbench
   ```

   It needs git and jq, and wtg for ticket workspaces: `go install github.com/geoffamey/wtg@latest`. wtg's config must name the plugin's folders: its `discovery.root_dir` the plugin's `src_dir`, and its `spaces.root_dir` the plugin's `spaces_dir`.

2. Run `/ticket:setup` in a Claude Code session: it writes the plugin's config, checks what it needs, and prints the settings for Workbench.
3. Leave `ticket_cli` and the folders (`tickets_dir`, `spaces_dir`, `clones_dir`, `docs_dir`, `ticket_cwd`) out of `config.json` and the profile: Workbench runs the plugin's `ticket`, wherever an update puts it, and takes the folders from the plugin's config, with its workspace docs folder, the repos it marks granular and its dev env's name.
4. Name the plugin's skills in the profile's `operations`, as the example profile does: `/ticket:ticket`, `/ticket:commit` and `/ticket:draft-pr`, `/ticket:pull-main` and `/ticket:board`.
5. Check it: `~/.local/bin/workbench -check-config` names the plugin's tool and the settings it takes from the plugin's config. Restart Workbench.

Your team's repos and their checks, its QA environment and its reviewer come from a team pack, a plugin of your team's own: [Team packs](../ticket-plugin.md#team-packs).

### Or write your own

Write the ticket tool, the skills or both where your team works differently.

#### The ticket tool

`ticket_cli` names the program, in any language. Workbench reads the ledger's files and changes them only through the tool's commands. The tool keeps its own settings, naming the same folders as Workbench's; exits 0 on success, or non-zero with the reason on the first line; finishes within 3 minutes; and takes a Jira key (`PROJ-123`) or a no-ticket key (`nt-export-csv`) wherever a command takes `KEY`. Its commands, in the order worth writing them:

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
| `lock`, `unlock`, `queue …`, `lock revoke …` | Only with `dev_env`: the shared dev env's lock and its queue, as [contracts.md › The dev env's lock](../contracts.md#3-the-dev-envs-lock) says. |

To check it, with a key nothing else uses and a repo of `clones_dir`:

1. Set `ticket_cli` and `tickets_dir`, run `~/.local/bin/workbench -check-config` and restart Workbench.
2. `<ticket_cli> start PROJ-9999 --title "Try the board" --session test-session`: the ticket shows in the Board's Research lane.
3. `<ticket_cli> space PROJ-9999 api`: `<spaces_dir>/PROJ-9999/api` is a worktree on a new branch.
4. `<ticket_cli> set PROJ-9999 status implementing`: the card moves to Implementing. Press **Refresh**: `board --refresh` runs without an error.

[docs/contracts.md](../contracts.md) has the ledger's fields and the lock's protocol.

#### The skills

**No skill is required**: each entry of the profile's `operations` is a skill (`"/ticket"`), a prompt template (`"@prompts/<name>.md"`), or left out, and then Workbench types its built-in prompt. Write a skill where your team works differently.

1. Print what Workbench types today: `~/.local/bin/workbench -print-prompt <operation>`.
2. Write the skill from it, in `~/.claude/skills/<name>/SKILL.md` or a plugin: it runs in the ticket's Claude session, with your own Claude Code settings.
3. Name it in the profile's `operations`, and restart Workbench.

| Operation | Typed | The skill must |
| --- | --- | --- |
| `ticket` | when a session starts: `/ticket PROJ-123` | research, plan, implement, verify with before and after screenshots, write the hand-off and the walkthrough, set `awaiting-review` and stop; never commit or push |
| `approve` | on an approval: `Run /commit PROJ-123, then /draft-pr PROJ-123.` | commit each worktree and open a draft PR per repo |
| `review_round` | on a review round: `/S PROJ-123 <feedback file>` | address every comment, revise the plan in place, and hand off again; never commit |
| `pr_feedback` | on Send to agent from the PRs tab | change the code the reviewers ask for and hand off again; never write to GitHub |
| `pull_main` | on Pull in latest main: `/S PROJ-123 api=rebase,push web=merge` | apply each repo's strategy, resolving conflicts by the plan |
| `review_prs` | on Run Reviewer in a review space | review the PRs and leave the findings as draft comments |
| `board` | from the Agent tab | print the board |

[In depth › The skills](in-depth/setup.md#the-skills) says what each must do, step by step.

## First launch

On a machine whose `config.json` has no `setup_done`, Workbench opens a five-step setup over the app:

1. **Connect** lists what it found: git, the GitHub CLI and its login, Claude Code, Codex, the ticket plugin, and Jira. **Connect Jira…** asks for your site, email and an API token, checks them against Jira, keeps the token in the login Keychain (item `workbench-jira`) and writes `jira_rest` for you, the same as [Jira writes](#jira-writes) below. Your clones and workspaces folders are shown read-only; they come from the profile or the ticket plugin.
2. **How it works**: a ticket's eight stages, start to merge, the four where you act, and what reaches your team and when.
3. **Agents**: the agent, planning depth, where QA tests, permissions and how many review passes a new ticket session starts with. They are written to `ticket_defaults`.
4. **Look & keys**: theme, density, text size and keymap, applied as you pick them. Settings has the rest: the interface text size from 12 to 18 (also ⌘+ / ⌘− / ⌘0), and the editor's and the terminal's own sizes when they should not follow it.
5. **Ready** sums up the picks; **Open Home** saves them and opens Home.

**Skip the rest: use the defaults** finishes at once with the defaults it names. Everything here is in Settings later (the gear), and **Run Setup Again** (⌘K) opens it again.

With no workspaces yet, Home offers four ways to start, what happens when you start, and **Open the sample workspace**: a finished ticket, `PROJ-12`, in two small repos, `api` and `web`, under your spaces folder. Nothing in it is real: Workbench refuses every write to GitHub, Jira or Slack that names it. Remove it as a project when you are done with it.

## Settings

The gear opens Settings, a page over the app: Connections, Agents, Look & keys, Workspaces, Layout, Today, Projects and Advanced, with a search box over all of them. Each row says where its value comes from: `default`, `config` (the file shown in its tooltip), `profile` or `plugin`. A `profile` or `plugin` value is read-only here; change it where it lives. A change applies as you make it, except for the rows marked **applies on restart**. Layout's rows can be set per workspace from the workspace's menu (**Workspace settings…**); Settings › Layout counts those overrides and resets them.

## Configuration

`config.json` is created on the first start; restart Workbench after editing it or the profile. The keys you most often set:

| Key | Meaning |
| --- | --- |
| `listen` | address to listen on, `127.0.0.1:7878` by default; prefer an SSH tunnel to listening on others ([Security](security.md)) |
| `public_url` | the base URL of the links `workbench tour` prints, such as `http://devbox:7878` |
| `discover` | globs whose folders become projects, such as `~/code/*` |
| `max_gopls` | how many gopls processes run at once (3) |
| `day_start` | when Today's day starts (`08:00`) |
| `refresh_every` | how often the Board refreshes by itself |

[docs/configuration.md](../configuration.md) has every key, its default and the features it turns on.

### Jira writes

Move to In Progress, Assign to me and moving a ticket to the merged lane write to Jira through its REST API, with an API token of yours:

1. Create a classic API token at [id.atlassian.com › Security › API tokens](https://id.atlassian.com/manage-profile/security/api-tokens) (**Create API token**, not the one with scopes), and copy it.
2. Store it in your login keychain from the clipboard, then empty the clipboard:

   ```sh
   security add-generic-password -U -a you@example.com -s workbench-jira -w "$(pbpaste)"
   pbcopy < /dev/null
   ```

3. Add `jira_rest` to the config and restart Workbench:

   ```json
   "jira_rest": {"site": "example.atlassian.net", "email": "you@example.com", "keychain": "workbench-jira"}
   ```

Off macOS, or with a password manager, set `token_command` in place of `keychain`: [In depth › Jira writes](in-depth/setup.md#jira-writes).
