# An example profile

A profile tells Workbench how your team works: your ticket tool and the commands it reads, the shared
dev environment your tickets deploy to in turn, your Jira workflow and fields, what to ask a ticket's
Claude session to do at each step, and how to announce a ticket's PRs. This one is for a fictional
team, Acme: Jira project `PROJ` on `example.atlassian.net`, repos `api`, `web`, `worker` and others
under `acme`, a dev environment named `dev`, a ticket tool called `tix`, the skills of the
[ticket plugin](../../docs/ticket-plugin.md), and the workflow To Do → In Progress → In Review →
Ready to Ship, then Released.

| File | What it holds |
| --- | --- |
| `profile.json` | the workflow's settings, each with a value |
| `config-additions.json` | the machine's paths, the shell and the Jira token's command, which belong in `config.json` |
| `prompts/` | prompt templates, a starting point for each operation done without a skill |
| `texts/` | a text that replaces a built-in one, by its ID (`ui.status_exited.md`); `ui.review_auto.md` … `ui.review_max.md` would word the tips of the Review row's stops as `/ticket:ticket` runs each review effort, and `ui.plan_auto.md` … `ui.plan_max.md` the Plan row's as it plans at each plan effort |

## Use it

1. Copy the folder beside your config: `cp -r examples/profile ~/.config/workbench/profile`.
2. Edit `profile.json` for your team, and merge the keys of `config-additions.json` into
   `~/.config/workbench/config.json`, changed to your paths; then delete `config-additions.json`
   from the copy. Its `jira_rest.token_command` names a script of yours that prints your Jira API
   token; on a Mac, a Keychain item can hold the token instead (docs/guide/setup.md › Jira writes). Its
   `ticket_cli` names a ticket tool of Acme's own, `~/bin/tix`: with the ticket plugin, leave it
   out, with `clones_dir`, `spaces_dir`, `tickets_dir`, `ticket_cwd` and `docs_dir`, and Workbench
   runs the plugin's `ticket` and takes those folders from its config. The profile's
   `space_docs_folder`, `granular_repos` and `dev_env` win over the plugin's; delete them to take its. Its `operations` name the ticket plugin's skills:
   install the plugin (`claude plugin install ticket@workbench`, then `/ticket:setup`), or delete
   `operations`, or an entry of it, to have Workbench type its built-in prompts, which need no skill. Its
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

Each operation is a skill (a slash command, such as `"/ticket:ticket"`), a prompt template (inline,
or `"@prompts/<name>.md"`), or left out, and then Workbench types its built-in prompt, which does the
job without any skill. `approve` takes a list of skills, run in order. Here the skills are the ticket
plugin's: a ticket starts on `/ticket:ticket`, an approval runs `/ticket:commit` then
`/ticket:draft-pr`, Pull in latest main types `/ticket:pull-main` with the key and the choices, and
review rounds and PR feedback are left to the built-in prompts, which hand them to `/ticket:ticket`'s
Review rounds; `/ticket:board` is only named to the agents. A session started with a review effort
other than Auto gets the line `Review effort: light` (or `medium`, `high`, `max`) after
`/ticket:ticket PROJ-123`, which `/ticket:ticket` acts on, and plan options under it, `Plan effort: max` and `Planner: codex at xhigh`;
a prompt places them itself with `{review}`, `{plan}` and `{planner}`.
To use a prompt of `prompts/` in place of a skill, point its operation at it, as in
`"pull_main": "@prompts/pull-main.md"`.

Every key, its default and what it does: [docs/configuration.md](../../docs/configuration.md). What
Workbench expects of a ticket tool, the ledger and the lock files: [docs/contracts.md](../../docs/contracts.md).
