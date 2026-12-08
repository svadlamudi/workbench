# An example profile

A profile tells Workbench how your team works: your ticket tool and the commands it reads, the shared
dev environment your tickets deploy to in turn, your Jira workflow and fields, what to ask a ticket's
Claude session to do at each step, and how to announce a ticket's PRs. This one is for a fictional
team, Acme: Jira project `PROJ` on `example.atlassian.net`, repos `api`, `web`, `worker` and others
under `acme`, a dev environment named `dev`, a ticket tool called `tix`, and the workflow
To Do → In Progress → In Review → Ready to Ship, then Released.

| File | What it holds |
| --- | --- |
| `profile.json` | the workflow's settings, each with a value |
| `config-additions.json` | the machine's paths, the shell and the Jira token's command, which belong in `config.json` |
| `prompts/` | prompt templates: `pull-main.md`, which `profile.json` uses, and a starting point for each other operation |
| `texts/` | a text that replaces a built-in one, by its ID (`ui.status_exited.md`); `ui.review_auto.md` … `ui.review_max.md` would word the tips of the Review row's stops as `/ticket` runs each review effort, and `ui.plan_auto.md` … `ui.plan_max.md` the Plan row's as it plans at each plan effort |

## Use it

1. Copy the folder beside your config: `cp -r examples/profile ~/.config/workbench/profile`.
2. Edit `profile.json` for your team, and merge the keys of `config-additions.json` into
   `~/.config/workbench/config.json`, changed to your paths; then delete `config-additions.json`
   from the copy. Its `jira_rest.token_command` names a script of yours that prints your Jira API
   token; on a Mac, a Keychain item can hold the token instead (docs/guide/setup.md › Jira writes). Its
   `operations` name Acme's skills: unless you have skills of those names, delete `operations`, or
   an entry of it, to have Workbench type its built-in prompts, which need no skill. Its
   `agent_plugins` gives every Claude agent Acme's Claude Code plugin `acme-observability`, whose
   skill and MCP servers read the logs: name the plugins you installed with Claude Code whose tools
   only read, or delete the key. Its `slack` names the claude.ai Slack connector's tools, with
   which the review board's Add Slack PRs reads a Slack message and reacts to it: name the tools your
   Claude Code reaches Slack with (a plugin's must be in `agent_plugins`), or delete the key.
3. Check both: `workbench -check-config` prints `ok`, or each problem with its file and key; then,
   for `agent_plugins`, what each plugin comes to: `acme-observability` shows as left out until you
   install a plugin of that name, or delete the key.
4. Restart Workbench: it reads the profile as it starts.

`workbench -print-config` prints every setting in effect and where it comes from (`default`,
`profile` or `config`); `workbench -print-prompt OP` prints what Workbench types for an operation
(`ticket`, `approve`, `review_round`, `pr_feedback`, `pull_main`), a starting point for a prompt of
your own.

## The operations

Each operation is a skill (a slash command, such as `"/ticket"`), a prompt template (inline, or
`"@prompts/<name>.md"`), or left out, and then Workbench types its built-in prompt, which does the job
without any skill. `approve` takes a list of skills, run in order. Here a ticket starts on `/ticket`,
an approval runs `/commit` then `/draft-pr`, Pull in latest main types `prompts/pull-main.md`, and
review rounds and PR feedback are left to the built-in prompts, which hand them to `/ticket`'s Review
rounds; `/board` is only named to the agents. A session started with a review effort other than Auto
gets the line `Review effort: light` (or `medium`, `high`, `max`) after `/ticket PROJ-123`, which
`/ticket` acts on, and plan options under it, `Plan effort: max` and `Planner: codex at xhigh`; a
prompt places them itself with `{review}`, `{plan}` and `{planner}`. To try another prompt of `prompts/`, point its operation
at it, as in `"review_round": "@prompts/review-round.md"`.

Every key, its default and what it does: [docs/configuration.md](../../docs/configuration.md). What
Workbench expects of a ticket tool, the ledger and the lock files: [docs/contracts.md](../../docs/contracts.md).
